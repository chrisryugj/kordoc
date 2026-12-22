/** 51차 리뷰: 문서 비교 정렬. 작은 수정이 unchanged 로 숨던 것, 큰 문서의 자리 짝짓기, 표 행 삽입의 칸 diff */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { diffBlocks } from "../src/diff/compare.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import type { IRBlock, IRTable } from "../src/types.js"
import { budget } from "./time-budget.js"

const p = (text: string): IRBlock => ({ type: "paragraph", text })
const table = (rows: string[][]): IRTable => ({
  rows: rows.length, cols: rows[0].length, hasHeader: true,
  cells: rows.map(row => row.map(text => ({ text, colSpan: 1, rowSpan: 1 }))),
})
const shape = (cells: { type: string }[][] | undefined) => cells?.map(row => row.map(c => c.type[0]).join("")).join(" | ")

const ARTICLE = "제12조(신청 기한) 보조금을 받으려는 자는 사업 완료일부터 30일 이내에 별지 제3호서식의 정산 보고서에 증빙 서류를 첨부하여 시장에게 제출하여야 한다. 다만, 부득이한 사유가 있는 경우에는 시장의 승인을 받아 기한을 연장할 수 있다."

describe("작은 수정은 unchanged 가 아니다 (글이 같을 때만 unchanged)", () => {
  it("132자 조문의 30일을 60일로 고치면 modified, 유사도는 실제 값 1 − 1/132", () => {
    const after = ARTICLE.replace("30일", "60일")
    const r = diffBlocks([p("제1장 총칙"), p(ARTICLE)], [p("제1장 총칙"), p(after)])
    assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 1, unchanged: 1 })
    const d = r.diffs[1]
    assert.equal(d.type, "modified")
    assert.equal(d.similarity, 1 - 1 / ARTICLE.length)
  })

  it("칸 120개 표에서 숫자 하나 바뀌면 modified 이고 cellDiffs 에 그 칸만 modified", () => {
    const mk = (v: string) => table(Array.from({ length: 30 }, (_, r) => Array.from({ length: 4 }, (_, c) => r === 17 && c === 2 ? v : `${r * 4 + c}${r}.${c}`)))
    const r = diffBlocks([{ type: "table", table: mk("1,234") }], [{ type: "table", table: mk("1,284") }])
    assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 1, unchanged: 0 })
    const changed = r.diffs[0].cellDiffs!.flatMap((row, ri) => row.flatMap((c, ci) => c.type === "unchanged" ? [] : [`${ri},${ci},${c.type}`]))
    assert.deepEqual(changed, ["17,2,modified"])
    assert.ok(r.diffs[0].similarity! < 1)
  })

  it("공백만 다른 문단·표는 그대로 unchanged (HWP·HWPX 공백 차이 흡수)", () => {
    const r = diffBlocks(
      [p("대한민국  헌법 제1조"), { type: "table", table: table([["이름", "홍길동"]]) }],
      [p("대한민국 헌법\n제1조 "), { type: "table", table: table([["이름 ", " 홍길동"]]) }],
    )
    assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 0, unchanged: 2 })
  })

  it("칸 경계만 옮긴 표(이은 글은 같음)도 modified, 유사도는 1 보다 작게", () => {
    const r = diffBlocks([{ type: "table", table: table([["가 나", "다"]]) }], [{ type: "table", table: table([["가", "나 다"]]) }])
    assert.equal(r.stats.modified, 1)
    assert.ok(r.diffs[0].similarity! < 1)
  })

  it("CLI compare: 긴 문단 한 글자만 고친 HWPX 두 개는 차이 있음(exit 1, 변경 1)", { timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-r51-compare-"))
    try {
      const a = join(dir, "a.hwpx"), b = join(dir, "b.hwpx")
      writeFileSync(a, Buffer.from(await markdownToHwpx(`# 규정\n\n${ARTICLE}\n`)))
      writeFileSync(b, Buffer.from(await markdownToHwpx(`# 규정\n\n${ARTICLE.replace("30일", "60일")}\n`)))
      const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
      const run = spawnSync(process.execPath, ["--import", "tsx", cli, "compare", a, b, "--json"], { encoding: "utf8", env: { ...process.env, KORDOC_OFFLINE: "1" } })
      assert.equal(run.status, 1, run.stderr)
      assert.equal(JSON.parse(run.stdout).stats.modified, 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("큰 문서도 같은 글 기준점으로 맞춘다 (자리 짝짓기 폴백 없음)", () => {
  it("3,200문단 맨 앞에 한 문단을 넣으면 added 1·unchanged 3,200", () => {
    const A = Array.from({ length: 3_200 }, (_, i) => p(`제${i + 1}조(목적${i}) 이 규정은 ${i}번째 사항의 처리 절차와 기준을 정함을 목적으로 한다.`))
    const r = diffBlocks(A, [p("부칙 개정 이유: 새로 넣은 머리 문단"), ...A])
    assert.deepEqual(r.stats, { added: 1, removed: 0, modified: 0, unchanged: 3_200 })
    assert.equal(r.diffs[0].type, "added")
  })

  it("15만 블록: 맨 앞 삽입, 흩어진 수정 151곳, 가운데 5개 삭제를 그대로 센다", { timeout: 120_000 }, () => {
    const n = 150_000
    const A = Array.from({ length: n }, (_, i) => p(`${i}번 항목 처리 기준과 절차에 관한 사항을 정한다 ${i % 97}`))
    const B = A.slice()
    for (let k = 1; k < n; k += 997) B[k] = p(`${A[k].text} 고침`)
    B.splice(70_000, 5)
    B.unshift(p("머리 문단"))
    const t0 = performance.now()
    const r = diffBlocks(A, B)
    const ms = performance.now() - t0
    assert.deepEqual(r.stats, { added: 1, removed: 5, modified: 151, unchanged: n - 156 })
    assert.ok(ms < budget(30_000), `${Math.round(ms)}ms`)
  })

  it("편집이 많아(편집 거리 2,000 초과) 유일한 글로 나눠도 짝이 맞다", () => {
    const n = 20_000
    const A = Array.from({ length: n }, (_, i) => p(`${i}번 문단 본문입니다`))
    const B = A.map((b, i) => i % 5 === 0 ? p(`${b.text} 고침`) : b)
    const r = diffBlocks(A, B)
    assert.deepEqual(r.stats, { added: 0, removed: 0, modified: n / 5, unchanged: n - n / 5 })
  })
})

describe("표 칸 diff 는 행부터 맞춘다", () => {
  const A = [["구분", "담당", "기한"], ["예산 편성", "기획팀", "3월"], ["집행 점검", "재무팀", "6월"], ["결산", "회계팀", "12월"]]
  const cellShape = (before: string[][], after: string[][]) =>
    shape(diffBlocks([{ type: "table", table: table(before) }], [{ type: "table", table: table(after) }]).diffs[0].cellDiffs)

  it("가운데 행 삽입은 그 행만 added", () => {
    assert.equal(cellShape(A, [A[0], ["사업 공고", "홍보팀", "2월"], ...A.slice(1)]), "uuu | aaa | uuu | uuu | uuu")
  })

  it("가운데 행 삭제는 그 행만 removed", () => {
    assert.equal(cellShape(A, [A[0], A[1], A[3]]), "uuu | uuu | rrr | uuu")
  })

  it("행 삽입과 다른 행 칸 수정이 함께 있어도 각자 자리에", () => {
    const after = [A[0], ["사업 공고", "홍보팀", "2월"], A[1], ["집행 점검", "재무팀", "7월"], A[3]]
    assert.equal(cellShape(A, after), "uuu | aaa | uuu | uum | uuu")
  })
})
