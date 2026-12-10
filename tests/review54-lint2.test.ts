/**
 * 54차 리뷰 lint 남은 몫: 라이브러리 lintBlocks 의 블록 범위 검사, 블록 범위 스키마 한 곳(MCP·워커·CLI·라이브러리),
 * CLI lint-blocks 오류 문구, TILDE_SPACE 의 서식 빈 날짜 칸 "( 년 월 일 ~ 년 월 일)" 오탐
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { Readable, Writable } from "node:stream"
import { lintBlocks } from "../src/hwpx/lint-blocks.js"
import { lintGongmunText } from "../src/hwpx/gongmun-lint.js"
import { runParseWorkerV2 } from "../src/cli/parse-worker-v2.js"
import { KordocError } from "../src/utils.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const cli = (input: string) => spawnSync(process.execPath, ["--import", "tsx", CLI, "lint-blocks", "-"], { input, encoding: "utf8", timeout: 60_000 })
const cell = (row: number, col: number, text = "컨텐츠 기획") => ({ id: `c${row}-${col}`, text, table: { id: "t", row, col } })

/** 워커에 lint_blocks 요청 하나를 보내고 그 응답(ready 줄 뒤)을 받는다 */
async function worker(request: object): Promise<{ result?: { findings: unknown[] }; error?: { code: string; message: string } }> {
  const written: string[] = []
  const output = new Writable({ write(chunk, _enc, cb) { written.push(String(chunk)); cb() } })
  await runParseWorkerV2({ input: Readable.from([JSON.stringify({ id: 1, cmd: "lint_blocks", ...request }) + "\n"]), output })
  const lines = written.join("").split("\n").filter(Boolean).map((l) => JSON.parse(l))
  return lines.find((l) => l.id === 1)
}

describe("54차 lint 남은 몫: 라이브러리 lintBlocks 도 블록 범위를 검사한다", () => {
  it("음수·범위 밖·소수 행·열은 조용히 빠지지 않고 KordocError 로 거절(어느 블록의 무엇인지)", () => {
    for (const [table, path] of [
      [{ id: "t", row: -1, col: 0 }, /blocks\.0\.table\.row/],
      [{ id: "t", row: 0, col: -1 }, /blocks\.0\.table\.col/],
      [{ id: "t", row: 10_001, col: 0 }, /blocks\.0\.table\.row/],
      [{ id: "t", row: 0, col: 1_001 }, /blocks\.0\.table\.col/],
      [{ id: "t", row: 1.5, col: 0 }, /blocks\.0\.table\.row/],
      [{ id: "", row: 0, col: 0 }, /blocks\.0\.table\.id/],
    ] as const) {
      assert.throws(() => lintBlocks([{ id: "a", text: "컨텐츠", table }]), (e: unknown) => e instanceof KordocError && path.test(e.message), JSON.stringify(table))
    }
  })
  it("상한 끝(행 1만·열 1천)은 받고 그 칸 글도 검수한다", () => {
    const r = lintBlocks([cell(0, 0), cell(10_000, 1_000)])
    assert.deepEqual(r.findings.filter((f) => f.rule === "LOANWORD_ERROR").map((f) => f.block), ["c0-0", "c10000-1000"])
  })
})

describe("54차 lint 남은 몫: 블록 범위 스키마 한 곳, 진입점마다 동작은 그대로", () => {
  it("워커: 범위 밖은 INVALID_REQUEST, 모르는 키도 예전처럼 거절(strict)", async () => {
    assert.equal((await worker({ blocks: [cell(-1, 0)] })).error?.code, "INVALID_REQUEST")
    assert.equal((await worker({ blocks: [{ id: "a", text: "가", extra: 1 }] })).error?.code, "INVALID_REQUEST")
    assert.equal((await worker({ blocks: [{ id: "a", text: "가", table: { id: "t", row: 0, col: 0, extra: 1 } }] })).error?.code, "INVALID_REQUEST")
    assert.equal((await worker({ blocks: [cell(0, 0)] })).result?.findings.length, 1)
  })
  it("CLI: 범위 밖은 exit 2, 모르는 키는 예전처럼 버리고 검수", () => {
    const bad = cli(JSON.stringify({ blocks: [cell(0, 1_001)] }))
    assert.equal(bad.status, 2)
    assert.match(bad.stderr, /blocks\.0\.table\.col/)
    const extra = cli(JSON.stringify({ blocks: [{ ...cell(0, 0), extra: 1 }] }))
    assert.equal(extra.status, 0, extra.stderr)
    assert.equal(JSON.parse(extra.stdout).findings.length, 1)
  })
})

describe("54차 lint 남은 몫: CLI lint-blocks 오류 문구", () => {
  it("blocks 없음·JSON 아님·모르는 프리셋은 할 일이 보이는 문구(exit 2)", () => {
    for (const [input, re] of [
      ["{}", /\[kordoc\] 오류: blocks 배열이 없습니다/],
      ["null", /\[kordoc\] 오류: blocks 배열이 없습니다/],
      ["{ blocks: [", /\[kordoc\] 오류: 입력이 JSON 이 아닙니다/],
      [JSON.stringify({ blocks: [], options: { preset: "없는프리셋" } }), /\[kordoc\] 오류: 알 수 없는 프리셋: 없는프리셋/],
    ] as const) {
      const r = cli(input)
      assert.equal(r.status, 2, input)
      assert.match(r.stderr, re, input)
      assert.doesNotMatch(r.stderr, /문서 처리 중 오류/, input)
    }
  })
})

describe("54차 lint 남은 몫: TILDE_SPACE 서식 빈 날짜 칸", () => {
  const tilde = (t: string, parsed = false) => lintGongmunText(t, { parsed }).filter((f) => f.rule === "TILDE_SPACE").map((f) => f.match)
  it("양쪽이 숫자 없는 빈 날짜 칸이면 범위 표기가 아니다(파싱 글·원고 모두)", () => {
    assert.deepEqual(tilde("신고기간 ( 년 월 일 \\~ 년 월 일)", true), [])
    assert.deepEqual(tilde("년 제 기 ( 월 일 \\~ 월 일)", true), [])
    assert.deepEqual(tilde("( 년 월 일 ~ 년 월 일)"), [])
    assert.deepEqual(tilde("근무 시간( 시 분 ~ 시 분)"), [])
  })
  it("한쪽이라도 날짜·낱말이 있으면 그대로 잡는다", () => {
    assert.deepEqual(tilde("계약체결일 \\~ 정년", true), ["~"])
    assert.deepEqual(tilde("2026. 5. 1. ~ 5. 31."), ["~"])
    assert.deepEqual(tilde("( 2026년 5월 1일 ~ 년 월 일)"), ["~"])
    assert.deepEqual(tilde("( 년 월 일 ~ 2026년 5월 31일)"), ["~"])
    assert.deepEqual(tilde("’24. 5. 8. (수) \\~ ‘24. 5. 9. (목)", true), ["~"])
  })
})
