# Parse over HTTP

Upload a document to the running service, retrieve parsed text, and replay a queued job with an idempotency key.

## Sub-features

- `http-sync` returns Markdown and blocks from `POST /v1/parse`.
- `http-job` submits a job to `POST /v1/jobs` and reads the completed result from `Location`.
- `http-retry` reuses the same job ID for the same request and returns HTTP 409 when the request changes.

## How to get to it (user POV)

- Start `kordoc serve` with a data directory.
- Submit raw document bytes to `/v1/parse` or `/v1/jobs` using `Content-Type: application/octet-stream`.
- For queued requests, fetch the `Location` URL and send the same `Idempotency-Key` on retry.

## Driving it with Bash and curl

Use Node.js 24.15 or later and curl. Select the Node runtime on `PATH` before running Launch. Use the tracked synthetic HWPX fixture. The loopback server needs no token. The [HTTP API reference](../../../../docs/http-api.md) describes token and deployment settings.

```bash
(
  unset KORDOC_SERVE_TOKEN
  run serve-runtime "$KORDOC_NODE" -e '
    const [major, minor] = process.versions.node.split(".").map(Number)
    if (!(major > 24 || (major === 24 && minor >= 15))) throw Error("serve requires Node.js 24.15+")
  '
  source_file="$KORDOC_REPO/tests/fixtures/textbox-nested/textbox-nested.hwpx"
  launch="$KORDOC_EVIDENCE/serve"
  mkdir "$launch"
  server=("$KORDOC_NODE" "$KORDOC_CLI" serve --host 127.0.0.1 --port 0 --data-dir "$KORDOC_WORK/queue")
  { printf 'cd %q\n' "$PWD"; printf '%q ' "${server[@]}"; printf '\n'; } > "$launch/command.sh"
  "${server[@]}" > "$launch/stdout" 2> "$launch/stderr" &
  server_pid=$!
  stop_server() {
    local code=0
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" || code=$?
    printf '%s\n' "$code" > "$launch/exit-code"
  }
  trap stop_server EXIT

  url=''
  for ((attempt=1; attempt<=100; attempt++)); do
    kill -0 "$server_pid" || break
    url=$(sed -n 's/^\[kordoc\] Listening on \(http:\/\/127\.0\.0\.1:[0-9][0-9]*\)$/\1/p' "$launch/stderr")
    if [[ -n "$url" ]]; then break; fi
    sleep 0.1
  done
  if [[ -z "$url" ]]; then cat "$launch/stderr" >&2; exit 1; fi

  # Doctor. Check the owned listener and the public job route before uploading.
  curl_local=(curl --silent --show-error --noproxy '*' --max-time 20)
  run http-doctor "${curl_local[@]}" --dump-header "$KORDOC_EVIDENCE/doctor.headers" "$url/v1/jobs/00000000-0000-4000-8000-000000000000"
  test "$(awk 'NR==1 {print $2}' "$KORDOC_EVIDENCE/doctor.headers")" = 404
  rg -F 'Job not found.' "$KORDOC_EVIDENCE/http-doctor/stdout"

  upload=("${curl_local[@]}" -H 'Content-Type: application/octet-stream' --data-binary "@$source_file")
  run http-sync "${upload[@]}" --dump-header "$KORDOC_EVIDENCE/sync.headers" "$url/v1/parse?blocks=true"
  test "$(awk 'NR==1 {print $2}' "$KORDOC_EVIDENCE/sync.headers")" = 200

  queued=("${upload[@]}" -H 'Idempotency-Key: verify-parse')
  run http-submit "${queued[@]}" --dump-header "$KORDOC_EVIDENCE/job.headers" "$url/v1/jobs?blocks=true"
  test "$(awk 'NR==1 {print $2}' "$KORDOC_EVIDENCE/job.headers")" = 202
  location=$(awk 'tolower($1)=="location:" {sub(/\r$/, "", $2); print $2}' "$KORDOC_EVIDENCE/job.headers")
  [[ "$location" == /v1/jobs/?* ]]
  run http-retry "${queued[@]}" --dump-header "$KORDOC_EVIDENCE/retry.headers" "$url/v1/jobs?blocks=true"
  test "$(awk 'NR==1 {print $2}' "$KORDOC_EVIDENCE/retry.headers")" = 202
  run http-conflict "${queued[@]}" --dump-header "$KORDOC_EVIDENCE/conflict.headers" "$url/v1/jobs?blocks=false"
  test "$(awk 'NR==1 {print $2}' "$KORDOC_EVIDENCE/conflict.headers")" = 409

  complete=''
  for ((attempt=1; attempt<=100; attempt++)); do
    step="http-job-$attempt"
    run "$step" "${curl_local[@]}" --fail-with-body "$url$location"
    if rg -q '"status"\s*:\s*"failed"' "$KORDOC_EVIDENCE/$step/stdout"; then
      cat "$KORDOC_EVIDENCE/$step/stdout" >&2
      exit 1
    fi
    if rg -q '"status"\s*:\s*"succeeded"' "$KORDOC_EVIDENCE/$step/stdout"; then
      complete="$step"
      break
    fi
    sleep 0.1
  done
  test -n "$complete"
  run http-proof "$KORDOC_NODE" --input-type=module -e '
    import assert from "node:assert/strict"
    import { readFileSync } from "node:fs"
    const dir = process.env.KORDOC_EVIDENCE
    const read = step => JSON.parse(readFileSync(`${dir}/${step}/stdout`, "utf8"))
    const job = read(process.argv[1])
    const jobId = read("http-submit").jobId
    assert.equal(jobId, process.argv[2].split("/").at(-1))
    assert.equal(job.jobId, jobId)
    assert.equal(job.status, "succeeded")
    assert.equal(read("http-retry").jobId, jobId)
    for (const result of [read("http-sync"), job.result]) {
      assert.equal(result.fileType, "hwpx")
      assert.match(result.markdown, /글상자 앞 본문/)
      assert.ok(result.blocks.some(block => block.type === "table"))
    }
    console.log(`Synchronous parse and queued job ${jobId} returned the fixture text and table`)
  ' "$complete" "$location"
)
test "$(cat "$KORDOC_EVIDENCE/serve/exit-code")" = 0
```

## Gotchas

- Each run gets a fresh data directory and a port assigned by the OS. The readiness line appears after the service recovers the queue. The doctor checks the actual job route.
- Capture response headers to distinguish expected HTTP 404 and 409 from curl failures. Check job `status` even when the HTTP code is 200.
- The subshell stops its own server on every exit. Keep the separate `serve` logs when launch or shutdown fails.
