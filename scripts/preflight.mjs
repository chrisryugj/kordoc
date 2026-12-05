#!/usr/bin/env node
/**
 * 외부 PR 사전 검증 명령 (`npm run preflight`).
 *
 * 기본 검증(npm audit, typecheck, test, build)을 순서대로 실행하고,
 * bench/corpus/ 보유 여부에 따라 bench:gate 실행 또는 건너뜀을 알린다.
 * 로컬 git ref 기준으로 upstream/main 최신 여부를 경고로 표시하고,
 * PR 템플릿(.github/PULL_REQUEST_TEMPLATE.md)의 Test Plan 체크 목록을 출력한다.
 */
import { spawnSync } from "node:child_process"
import { readdir } from "node:fs/promises"
import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

// bench/gate-if-corpus.mjs 와 같은 모수 하한
export const CORPUS_MIN = { hwpx: 170, pdf: 25 }

export const DEFAULT_STEPS = [
  { id: "audit", displayCmd: "npm audit --audit-level=low", args: ["audit", "--audit-level=low"] },
  { id: "typecheck", displayCmd: "npm run typecheck", args: ["run", "typecheck"] },
  { id: "test", displayCmd: "npm test", args: ["test"] },
  { id: "build", displayCmd: "npm run build", args: ["run", "build"] },
]

export async function countCorpusFiles(corpusDir) {
  const counts = { hwpx: 0, pdf: 0 }
  async function walk(dir) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        await walk(join(dir, e.name))
      } else {
        const ext = extname(e.name).toLowerCase()
        if (ext === ".hwpx") counts.hwpx++
        else if (ext === ".pdf") counts.pdf++
      }
    }
  }
  await walk(corpusDir)
  return {
    ...counts,
    sufficient: counts.hwpx >= CORPUS_MIN.hwpx && counts.pdf >= CORPUS_MIN.pdf,
  }
}

export function defaultRunNpm(args, cwd) {
  const start = Date.now()
  const r =
    process.platform === "win32"
      ? spawnSync("cmd.exe", ["/d", "/s", "/c", "npm", ...args], { cwd, stdio: "inherit" })
      : spawnSync("npm", args, { cwd, stdio: "inherit" })
  const durationMs = Date.now() - start
  const status = r.error ? 1 : (r.status ?? 1)
  return { status, durationMs, error: r.error ?? null }
}

export function defaultRunGit(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" })
  return {
    status: r.error ? 1 : (r.status ?? 1),
    stdout: (r.stdout ?? "").trim(),
    stderr: (r.stderr ?? "").trim(),
    error: r.error ?? null,
  }
}

export function checkUpstreamStatus({ cwd, runGit = defaultRunGit }) {
  const inside = runGit(["rev-parse", "--is-inside-work-tree"], cwd)
  if (inside.status !== 0 || inside.stdout !== "true") {
    return {
      status: "unavailable",
      ref: null,
      behind: 0,
      ahead: 0,
      fallback: false,
      warning: "git 저장소가 아니어서 upstream 최신 여부를 확인하지 못했습니다.",
    }
  }

  let ref = null
  let fallback = false
  for (const candidate of ["upstream/main", "origin/main"]) {
    const verify = runGit(["rev-parse", "--verify", "--quiet", `refs/remotes/${candidate}`], cwd)
    if (verify.status === 0) {
      ref = candidate
      fallback = candidate !== "upstream/main"
      break
    }
  }

  if (!ref) {
    return {
      status: "no-ref",
      ref: null,
      behind: 0,
      ahead: 0,
      fallback: false,
      warning: "upstream/main (또는 origin/main) ref 를 찾지 못했습니다. git fetch upstream 후 다시 확인하세요.",
    }
  }

  const rev = runGit(["rev-list", "--left-right", "--count", `refs/remotes/${ref}...HEAD`], cwd)
  const parts = rev.stdout.split(/\s+/).filter(Boolean)
  const behind = parts.length >= 2 ? Number.parseInt(parts[0], 10) : Number.NaN
  const ahead = parts.length >= 2 ? Number.parseInt(parts[1], 10) : Number.NaN

  if (rev.status !== 0 || Number.isNaN(behind) || Number.isNaN(ahead)) {
    return {
      status: "unavailable",
      ref,
      behind: 0,
      ahead: 0,
      fallback,
      warning: `${ref} 기준 커밋 차이를 계산하지 못했습니다.`,
    }
  }

  if (behind > 0) {
    return {
      status: "behind",
      ref,
      behind,
      ahead,
      fallback,
      warning: fallback
        ? `현재 브랜치가 ${ref} 보다 ${behind}커밋 뒤처져 있습니다(upstream 원격 없음). 최신 main 과 맞춘 뒤 PR 을 올리세요.`
        : `현재 브랜치가 ${ref} 보다 ${behind}커밋 뒤처져 있습니다. git fetch upstream 후 rebase/merge 를 권장합니다.`,
    }
  }

  return {
    status: "up-to-date",
    ref,
    behind: 0,
    ahead,
    fallback,
    warning: fallback
      ? `upstream 원격이 없어 ${ref} 기준으로 확인했습니다(뒤처짐 없음). 포크 작업이면 upstream 원격을 추가하세요.`
      : null,
  }
}

export function formatDuration(ms) {
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function formatTestPlan(results) {
  return results
    .map((r) => {
      if (r.id === "bench:gate") {
        if (r.status === "passed") {
          return `- [x] (말뭉치가 있을 때) \`npm run bench:gate\`: 통과 (${formatDuration(r.durationMs)})`
        }
        if (r.status === "failed") {
          return `- [ ] (말뭉치가 있을 때) \`npm run bench:gate\`: 실패 (종료 코드 ${r.exitCode})`
        }
        return `- [ ] (말뭉치가 있을 때) \`npm run bench:gate\`: 건너뜀 (${r.reason})`
      }
      if (r.status === "passed") {
        return `- [x] \`${r.displayCmd}\`: 통과 (${formatDuration(r.durationMs)})`
      }
      return `- [ ] \`${r.displayCmd}\`: 실패 (종료 코드 ${r.exitCode})`
    })
    .join("\n")
}

export async function runPreflight({
  rootDir = join(dirname(fileURLToPath(import.meta.url)), ".."),
  steps = DEFAULT_STEPS,
  runNpm = defaultRunNpm,
  runGit = defaultRunGit,
  corpusDir = join(rootDir, "bench", "corpus"),
  log = console.log,
  warn = console.warn,
} = {}) {
  log("=== kordoc preflight ===")

  const upstream = checkUpstreamStatus({ cwd: rootDir, runGit })
  if (upstream.warning) {
    warn(`⚠️  [upstream] ${upstream.warning}`)
  } else {
    log(`✓ [upstream] ${upstream.ref} 기준 최신 (앞선 커밋 ${upstream.ahead}개, 로컬 ref 기준)`)
  }

  const results = []
  for (const step of steps) {
    log(`\n▶ ${step.displayCmd}`)
    const r = await runNpm(step.args, rootDir)
    const passed = r.status === 0
    results.push({
      id: step.id,
      displayCmd: step.displayCmd,
      status: passed ? "passed" : "failed",
      exitCode: r.status,
      durationMs: r.durationMs ?? 0,
    })
    if (passed) {
      log(`✓ ${step.displayCmd} (${formatDuration(r.durationMs ?? 0)})`)
    } else {
      warn(`✗ ${step.displayCmd} 실패 (종료 코드 ${r.status})`)
    }
  }

  const corpus = await countCorpusFiles(corpusDir)
  const buildResult = results.find((r) => r.id === "build")
  if (!corpus.sufficient) {
    const reason = `bench/corpus 없음 또는 모수 부족 (hwpx ${corpus.hwpx}/${CORPUS_MIN.hwpx}, pdf ${corpus.pdf}/${CORPUS_MIN.pdf})`
    warn(`\n⚠️  [bench:gate] ${reason} — bench:gate 를 건너뜁니다.`)
    results.push({
      id: "bench:gate",
      displayCmd: "npm run bench:gate",
      status: "skipped",
      exitCode: 0,
      durationMs: 0,
      reason,
    })
  } else if (buildResult && buildResult.status === "failed") {
    const reason = "build 실패로 건너뜀"
    warn(`\n⚠️  [bench:gate] ${reason}`)
    results.push({
      id: "bench:gate",
      displayCmd: "npm run bench:gate",
      status: "skipped",
      exitCode: 0,
      durationMs: 0,
      reason,
    })
  } else {
    log("\n▶ npm run bench:gate")
    const r = await runNpm(["run", "bench:gate"], rootDir)
    const passed = r.status === 0
    results.push({
      id: "bench:gate",
      displayCmd: "npm run bench:gate",
      status: passed ? "passed" : "failed",
      exitCode: r.status,
      durationMs: r.durationMs ?? 0,
    })
    if (passed) {
      log(`✓ npm run bench:gate (${formatDuration(r.durationMs ?? 0)})`)
    } else {
      warn(`✗ npm run bench:gate 실패 (종료 코드 ${r.status})`)
    }
  }

  const testPlan = formatTestPlan(results)
  const failed = results.filter((r) => r.status === "failed")
  const ok = failed.length === 0

  log("\n--- PR Test Plan 에 붙여 넣을 체크 목록 ---")
  log(testPlan)
  log("-----------------------------------------")

  if (ok) {
    log("\n✓ preflight 통과")
  } else {
    warn(`\n✗ preflight 실패 (${failed.map((f) => f.displayCmd).join(", ")})`)
  }

  return { ok, results, upstream, corpus, testPlan }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url

if (isMain) {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(
      [
        "사용법: npm run preflight",
        "",
        "PR 전 기본 검증(npm audit, typecheck, test, build)을 실행하고,",
        "bench/corpus/ 유무에 따라 bench:gate 를 실행하거나 건너뜁니다.",
        "로컬 git ref 기준으로 upstream/main 뒤처짐을 경고하고 Test Plan 체크 목록을 출력합니다.",
      ].join("\n"),
    )
    process.exit(0)
  }
  const { ok } = await runPreflight()
  process.exit(ok ? 0 : 1)
}
