/**
 * 줄 캐시 없는 글 칸의 행 높이: 글자 크기로 칸 글 폭에 감은 줄 수와 같은 표 캐시 문단의 줄 간격 비율로 잰다(근거가 없으면 저장 높이).
 *
 * rhwp issue2063 huge_cellbreak_table HWP(한컴 PDF 162쪽): 5,277행 표 가운데 줄 캐시 없는 행 "공무원 후생복지(…)계획수립" 이 칸 폭에 두 줄이라
 * 저장 높이 1500 이 아니라 2582 로 찍힌다. parse 는 저장 높이로 재 32쪽부터 행이 하나씩 당겨져 161쪽이었다(렌더 162쪽).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { cellLines, rowHeights, type FlowTable, type FlowPara } from "../src/hwp-table-lines.js"
import { parse } from "../src/index.js"

const seg = (v: number) => ({ v, vs: 1000, th: 1000, sp: 300, hs: 10000 })
const cell = (row: number, paras: FlowPara[]) => ({ row, rowSpan: 1, height: 1500, textWidth: 10000, marginT: 141, marginB: 141, header: false, paras })
const table = (first: FlowPara): FlowTable => ({
  rows: 2, cellSplit: false, repeatHeader: false, outTop: 0, outBottom: 0, declared: 3000,
  cells: [cell(0, [first]), cell(1, [{ text: "가".repeat(15), segs: [], size: 1000 }])],
})
const heights = (t: FlowTable) => rowHeights(t, t.cells.map(c => cellLines(c, false).lines))

describe("줄 캐시 없는 글 칸의 행 높이", () => {
  it("같은 표 캐시 문단의 줄 간격(130%)으로 감은 두 줄: 1000 + 300 + 1000 + 칸 여백", () => {
    assert.deepEqual(heights(table({ text: "가".repeat(15), segs: [seg(0), seg(1300)] })), [2582, 2582])
  })
  it("줄에 열 글자도 안 드는 좁은 칸은 재지 않는다(저장 높이)", () => {
    // rhwp issue8947 36481164 HWPX 한컴 PDF 2쪽: 칸 글 폭 1178 의 가린 글 "****"(글자 1100)
    const t = table({ text: "가".repeat(15), segs: [seg(0), seg(1300)] })
    t.cells[1] = { ...t.cells[1], textWidth: 1178, paras: [{ text: "****", segs: [], size: 1100 }] }
    assert.deepEqual(heights(t), [2582, 1500])
  })
  it("줄 간격 근거(두 줄 넘는 캐시 문단)가 없으면 저장 높이", () => {
    assert.deepEqual(heights(table({ text: "가", segs: [seg(0)] })), [1500, 1500])
  })
  const doc = fileURLToPath(new URL("../bench/corpus/rhwp/issue2063_huge_cellbreak_table.hwp", import.meta.url))
  it("issue2063 huge_cellbreak_table: 162쪽", { skip: !existsSync(doc) }, async () => {
    const r = await parse(readFileSync(doc))
    assert.ok(r.success)
    if (r.success) assert.equal(r.metadata?.pageCount, 162)
  })
})
