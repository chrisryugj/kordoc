---
name: verify
description: Verify kordoc's built CLI, JavaScript package, MCP tools, or HTTP API through user-facing commands. Use after changing document parsing, generation, editing, redaction, or the HTTP service, or when collecting a reproducible proof for a bug or release.
---

# Verify kordoc

Use the npm package's CLI as the default entry point. Drive the JavaScript package, MCP server, or HTTP API when the change affects that entry point. Choose a journey in the [feature map](features/README.md).

## Launch

Run the setup and the selected journey in the same dedicated Bash process. Start in the target Git worktree with Node.js 20 or later and `rg` on `PATH`. The HTTP journey needs Node.js 24.15 or later. Use separate worktrees for concurrent builds because `npm run build` writes `dist/`.

```bash
set -euo pipefail
umask 077
export KORDOC_REPO="$(git rev-parse --show-toplevel)"
cd "$KORDOC_REPO"
export KORDOC_NODE="$(command -v node)"
export KORDOC_CLI="$KORDOC_REPO/dist/cli.js"
state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/kordoc/verify"
mkdir -p "$state_dir"
export KORDOC_EVIDENCE="$(mktemp -d "$state_dir/run.XXXXXXXX")"
export KORDOC_WORK="$(mktemp -d "${TMPDIR:-/tmp}/kordoc-verify.XXXXXXXX")"
trap 'rm -rf -- "$KORDOC_WORK"' EXIT
printf 'Evidence: %s\nScratch: %s\n' "$KORDOC_EVIDENCE" "$KORDOC_WORK"

run() {
  local step="$1" dir status=0
  shift
  dir="$KORDOC_EVIDENCE/$step"
  mkdir "$dir" || return
  { printf 'cd %q\n' "$PWD"; printf '%q ' "$@"; printf '\n'; } > "$dir/command.sh"
  "$@" > "$dir/stdout" 2> "$dir/stderr" || status=$?
  printf '%s\n' "$status" > "$dir/exit-code"
  if (( status != 0 )); then printf '%s exited %s. See %s\n' "$step" "$status" "$dir" >&2; fi
  return "$status"
}

# Install locked dependencies in a fresh worktree. This is the CI's CPU-only install.
if [[ ! -d node_modules ]]; then run install env ONNXRUNTIME_NODE_INSTALL=skip npm ci; fi
run revision git rev-parse HEAD
run changes git status --short
run runtime "$KORDOC_NODE" --version
run build npm run build
export KORDOC_OFFLINE=1 KORDOC_NO_HANCOM=1
export KORDOC_ROOT="$KORDOC_WORK" KORDOC_MODEL_CACHE="$KORDOC_WORK/models"
cd "$KORDOC_WORK"
```

## Doctor

Run after building and whenever the CLI appears stale. Confirm that the built CLI reports the worktree's package version and prints its usage. Use the build and revision records to identify the source of the binary.

```bash
run doctor bash -e -c '
  expected=$("$KORDOC_NODE" -p "require(process.argv[1]).version" "$KORDOC_REPO/package.json")
  actual=$("$KORDOC_NODE" "$KORDOC_CLI" --version)
  printf "package=%s\ncli=%s\n" "$expected" "$actual"
  test "$actual" = "$expected"
  help=$("$KORDOC_NODE" "$KORDOC_CLI" --help)
  printf "%s\n" "$help"
  [[ "$help" == *"Usage: kordoc"* ]]
'
```

## Drive

Run the commands for the affected entry points in the feature map. `run <step> <command> [args...]` records one foreground command per step. Use a fresh step name for each command and handle expected nonzero exit codes explicitly. Read `stderr` when a command fails.

The CLI uses direct arguments and exit codes, so drive it in the shell. For MCP, start a fresh stdio child through the SDK helper below. For HTTP, use the [HTTP journey's launch and doctor](features/http-parse.md) with an ephemeral loopback port and a private data directory.

## Evidence

Keep command, stdout, stderr, and exit code together under `$KORDOC_EVIDENCE`. Copy relevant output files there before cleanup. Exercise the public entry point and verify the resulting state, such as reopening a generated file or reading a job result. For dry runs, compare the input and check that the output path stayed absent. If the claim also concerns network calls or other external effects, observe those effects directly.

Use tracked fixtures or synthetic data for shareable evidence. The command log includes arguments and the response may include document contents. Use environment variables for secrets and use a production boundary for any external mock. Record missing fixtures, runtime requirements, and unverified entry points with the attempted command.

## Cleanup

Exit the dedicated Bash process on success or failure. Its trap removes `$KORDOC_WORK`. The HTTP journey stops and waits for the server it started. The MCP client closes its stdio child. Confirm the scratch directory is gone and `$KORDOC_EVIDENCE` still contains the command logs and saved outputs. Keep the worktree's build and dependencies for subsequent runs.

## Helpers

`run` is the Bash function defined in Launch. Invoke the executable MCP helper as `scripts/mcp.mjs <list|tool-request-json> <server-entry> [server-args...]` from the skill directory. A tool request uses the SDK's `name` and `arguments` fields. The [parse journey](features/parse.md) shows the full commands and checks the responses.
