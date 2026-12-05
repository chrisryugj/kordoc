/**
 * 외부 PR 사전 검증 스크립트(scripts/preflight.mjs) 단위 시험 (#244).
 * 네트워크·원격 저장소·쓰기 가능한 작업 디렉터리에 의존하지 않고 임시 디렉터리와 주입 러너로 검증한다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  CORPUS_MIN,
  DEFAULT_STEPS,
  checkUpstreamStatus,
  countCorpusFiles,
  formatTestPlan,
  runPreflight,
} from "../scripts/preflight.mjs"

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-preflight-test-"))
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }))
}

function makeGitStub(handlers: Record<string, { status: number; stdout?: string; stderr?: string }>) {
  return (args: string[]) => {
    const key = args.join(" ")
    const hit = handlers[key]
    if (!hit) return { status: 1, stdout: "", stderr: "", error: null }
    return { status: hit.status, stdout: hit.stdout ?? "", stderr: hit.stderr ?? "", error: null }
  }
}

describe("countCorpusFiles: 말뭉치 모수 판정", () => {
  it("디렉터리가 없으면 0건·sufficient false", async () => {
    await withTempDir(async (dir) => {
      const res = await countCorpusFiles(join(dir, "missing"))
      assert.deepEqual(res, { hwpx: 0, pdf: 0, sufficient: false })
    })
  })

  it("하위 디렉터리까지 대소문자 구분 없이 세고 모수 하한을 판정한다", async () => {
    await withTempDir(async (dir) => {
      const sub = join(dir, "sub")
      mkdirSync(sub, { recursive: true })
      writeFileSync(join(dir, "a.hwpx"), "")
      writeFileSync(join(sub, "b.HWPX"), "")
      writeFileSync(join(sub, "c.PDF"), "")
      writeFileSync(join(dir, "ignored.txt"), "")

      const under = await countCorpusFiles(dir)
      assert.deepEqual(under, { hwpx: 2, pdf: 1, sufficient: false })

      for (let i = 2; i < CORPUS_MIN.hwpx; i++) writeFileSync(join(dir, `f${i}.hwpx`), "")
      for (let i = 1; i < CORPUS_MIN.pdf; i++) writeFileSync(join(sub, `p${i}.pdf`), "")

      const enough = await countCorpusFiles(dir)
      assert.equal(enough.hwpx, CORPUS_MIN.hwpx)
      assert.equal(enough.pdf, CORPUS_MIN.pdf)
      assert.equal(enough.sufficient, true)
    })
  })
})

describe("checkUpstreamStatus: 로컬 ref 기준 upstream 최신 여부", () => {
  it("upstream/main 기준 최신이면 경고 없음", () => {
    const runGit = makeGitStub({
      "rev-parse --is-inside-work-tree": { status: 0, stdout: "true" },
      "rev-parse --verify --quiet refs/remotes/upstream/main": { status: 0, stdout: "abc" },
      "rev-list --left-right --count refs/remotes/upstream/main...HEAD": { status: 0, stdout: "0\t2" },
    })
    const res = checkUpstreamStatus({ cwd: ".", runGit })
    assert.equal(res.status, "up-to-date")
    assert.equal(res.ref, "upstream/main")
    assert.equal(res.behind, 0)
    assert.equal(res.ahead, 2)
    assert.equal(res.warning, null)
  })

  it("upstream/main 보다 뒤처져 있으면 경고를 반환한다", () => {
    const runGit = makeGitStub({
      "rev-parse --is-inside-work-tree": { status: 0, stdout: "true" },
      "rev-parse --verify --quiet refs/remotes/upstream/main": { status: 0, stdout: "abc" },
      "rev-list --left-right --count refs/remotes/upstream/main...HEAD": { status: 0, stdout: "4\t1" },
    })
    const res = checkUpstreamStatus({ cwd: ".", runGit })
    assert.equal(res.status, "behind")
    assert.equal(res.behind, 4)
    assert.match(res.warning ?? "", /4커밋 뒤처져/)
  })

  it("upstream/main 이 없으면 origin/main 으로 폴백해 안내한다", () => {
    const runGit = makeGitStub({
      "rev-parse --is-inside-work-tree": { status: 0, stdout: "true" },
      "rev-parse --verify --quiet refs/remotes/origin/main": { status: 0, stdout: "abc" },
      "rev-list --left-right --count refs/remotes/origin/main...HEAD": { status: 0, stdout: "0\t1" },
    })
    const res = checkUpstreamStatus({ cwd: ".", runGit })
    assert.equal(res.status, "up-to-date")
    assert.equal(res.ref, "origin/main")
    assert.equal(res.fallback, true)
    assert.match(res.warning ?? "", /origin\/main/)
  })

  it("git 저장소가 아니면 실패하지 않고 경고를 반환한다", () => {
    const runGit = makeGitStub({})
    const res = checkUpstreamStatus({ cwd: ".", runGit })
    assert.equal(res.status, "unavailable")
    assert.ok(res.warning)
  })
})

describe("formatTestPlan: PR 템플릿 형식 체크 목록", () => {
  it("통과·실패·건너뜀 상태를 PR 템플릿 항목 형식으로 출력한다", () => {
    const md = formatTestPlan([
      { id: "audit", displayCmd: "npm audit --audit-level=low", status: "passed", exitCode: 0, durationMs: 420 },
      { id: "typecheck", displayCmd: "npm run typecheck", status: "failed", exitCode: 2, durationMs: 1200 },
      {
        id: "bench:gate",
        displayCmd: "npm run bench:gate",
        status: "skipped",
        exitCode: 0,
        durationMs: 0,
        reason: "bench/corpus 없음 또는 모수 부족 (hwpx 0/170, pdf 0/25)",
      },
    ])
    assert.equal(
      md,
      [
        "- [x] `npm audit --audit-level=low`: 통과 (420ms)",
        "- [ ] `npm run typecheck`: 실패 (종료 코드 2)",
        "- [ ] (말뭉치가 있을 때) `npm run bench:gate`: 건너뜀 (bench/corpus 없음 또는 모수 부족 (hwpx 0/170, pdf 0/25))",
      ].join("\n"),
    )
  })
})

describe("runPreflight: 검증 순서·말뭉치 분기·경고 처리", () => {
  it("말뭉치가 없으면 기본 4단계만 실행하고 bench:gate 는 건너뛴다(upstream 뒤처짐은 경고만)", async () => {
    await withTempDir(async (dir) => {
      const ran: string[][] = []
      const warnings: string[] = []
      const runNpm = (args: string[]) => {
        ran.push(args)
        return { status: 0, durationMs: 100, error: null }
      }
      const runGit = makeGitStub({
        "rev-parse --is-inside-work-tree": { status: 0, stdout: "true" },
        "rev-parse --verify --quiet refs/remotes/upstream/main": { status: 0, stdout: "abc" },
        "rev-list --left-right --count refs/remotes/upstream/main...HEAD": { status: 0, stdout: "2\t1" },
      })

      const out = await runPreflight({
        rootDir: dir,
        corpusDir: join(dir, "no-corpus"),
        runNpm,
        runGit,
        log: () => {},
        warn: (m: string) => warnings.push(m),
      })

      assert.equal(out.ok, true)
      assert.deepEqual(
        ran,
        DEFAULT_STEPS.map((s) => s.args),
      )
      assert.equal(out.results.at(-1)?.status, "skipped")
      assert.match(out.testPlan, /- \[ \] \(말뭉치가 있을 때\) `npm run bench:gate`: 건너뜀/)
      assert.ok(warnings.some((w) => w.includes("2커밋 뒤처져")))
    })
  })

  it("기본 검증 하나가 실패하면 ok false 를 반환하고 실패 항목을 체크하지 않는다", async () => {
    await withTempDir(async (dir) => {
      const runNpm = (args: string[]) => ({
        status: args[1] === "typecheck" ? 1 : 0,
        durationMs: 50,
        error: null,
      })
      const runGit = makeGitStub({
        "rev-parse --is-inside-work-tree": { status: 0, stdout: "true" },
        "rev-parse --verify --quiet refs/remotes/upstream/main": { status: 0, stdout: "abc" },
        "rev-list --left-right --count refs/remotes/upstream/main...HEAD": { status: 0, stdout: "0\t1" },
      })

      const out = await runPreflight({
        rootDir: dir,
        corpusDir: join(dir, "no-corpus"),
        runNpm,
        runGit,
        log: () => {},
        warn: () => {},
      })

      assert.equal(out.ok, false)
      assert.match(out.testPlan, /- \[ \] `npm run typecheck`: 실패 \(종료 코드 1\)/)
      assert.match(out.testPlan, /- \[x\] `npm test`: 통과/)
    })
  })

  it("말뭉치가 충분하면 build 성공 시 bench:gate 를 실행하고, build 실패 시 건너뛴다", async () => {
    await withTempDir(async (dir) => {
      const corpusDir = join(dir, "corpus")
      mkdirSync(corpusDir, { recursive: true })
      for (let i = 0; i < CORPUS_MIN.hwpx; i++) writeFileSync(join(corpusDir, `d${i}.hwpx`), "")
      for (let i = 0; i < CORPUS_MIN.pdf; i++) writeFileSync(join(corpusDir, `p${i}.pdf`), "")

      const runGit = makeGitStub({
        "rev-parse --is-inside-work-tree": { status: 0, stdout: "true" },
        "rev-parse --verify --quiet refs/remotes/upstream/main": { status: 0, stdout: "abc" },
        "rev-list --left-right --count refs/remotes/upstream/main...HEAD": { status: 0, stdout: "0\t0" },
      })

      const ranPass: string[][] = []
      const passOut = await runPreflight({
        rootDir: dir,
        corpusDir,
        runNpm: (args: string[]) => {
          ranPass.push(args)
          return { status: 0, durationMs: 250, error: null }
        },
        runGit,
        log: () => {},
        warn: () => {},
      })
      assert.equal(passOut.ok, true)
      assert.deepEqual(ranPass.at(-1), ["run", "bench:gate"])
      assert.match(passOut.testPlan, /- \[x\] \(말뭉치가 있을 때\) `npm run bench:gate`: 통과/)

      const ranBuildFail: string[][] = []
      const failOut = await runPreflight({
        rootDir: dir,
        corpusDir,
        runNpm: (args: string[]) => {
          ranBuildFail.push(args)
          return { status: args[1] === "build" ? 1 : 0, durationMs: 50, error: null }
        },
        runGit,
        log: () => {},
        warn: () => {},
      })
      assert.equal(failOut.ok, false)
      assert.equal(
        ranBuildFail.some((a) => a[1] === "bench:gate"),
        false,
      )
      assert.match(failOut.testPlan, /- \[ \] \(말뭉치가 있을 때\) `npm run bench:gate`: 건너뜀 \(build 실패로 건너뜀\)/)
    })
  })
})

describe("scripts/preflight.mjs CLI", () => {
  it("--help 는 종료 코드 0 으로 사용법을 출력한다", () => {
    const out = execFileSync(process.execPath, ["scripts/preflight.mjs", "--help"], { encoding: "utf8" })
    assert.match(out, /npm run preflight/)
  })
})
