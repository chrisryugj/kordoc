/** OCR 서식의 한 글자 네모 칸 조각 격자 — 숫자가 많아도 차트 글로 풀지 않는다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import { isChartTable, isGlyphBoxGrid } from "../src/pdf/table-roles.js"
import type { LineSegment } from "../src/pdf/line-types.js"
import type { NormItem } from "../src/pdf/text-line.js"
import type { IRBlock, IRTable } from "../src/types.js"

const h = (y: number, x1: number, x2: number): LineSegment => ({ x1, y1: y, x2, y2: y, lineWidth: 0.5 })
const v = (x: number, y1: number, y2: number): LineSegment => ({ x1: x, y1, x2: x, y2, lineWidth: 0.5 })
const word = (text: string, x: number, y: number, fontName = "F", w = 8 * [...text].length): NormItem =>
  ({ text, x, y, w, h: 8, fontSize: 8, fontName, isHidden: false })
const noOps = { fnArray: [], argsArray: [] }
const tableOf = (blocks: IRBlock[]) => blocks.find(b => b.type === "table")?.table
const proseText = (blocks: IRBlock[]) => blocks.filter(b => b.type !== "table").map(b => b.text ?? "").join("|")

describe("OCR 한 글자 네모 칸 조각 격자", () => {
  const grid = (texts: string[][]): IRTable => ({
    rows: texts.length, cols: texts[0].length, hasHeader: false,
    cells: texts.map(row => row.map(text => ({ text, colSpan: 1, rowSpan: 1 }))),
  })
  // 사진 서식에서 주민번호·전화번호·성명 네모 칸 테두리만 격자가 된 조각
  const boxes = grid([
    ["2 8", "", "", "1", "5 1", "", "2"],
    ["1", "0 2", "", "3", "4 5", "6", "7"],
    ["", "", "", "", "", "", ""],
    ["서", "연", "", "", "", "", ""],
  ])
  it("낱글자뿐인 성긴 격자는 네모 칸 조각이다 — 차트 글로 풀지 않는다", () => {
    assert.equal(isGlyphBoxGrid(boxes), true)
  })
  it("네모 칸 조각 격자의 글자는 칸 이름과 같은 행에 남는다 — 차트 문단으로 묶지 않는다", () => {
    const xs = [240, 264, 288, 312, 336, 360], ys = [580, 560, 540, 520, 500]
    const lines = { horizontals: ys.map(y => h(y, 240, 360)), verticals: xs.map(x => v(x, 500, 580)) }
    const items = [word("주민번호", 150, 565, "ocr"), word("연락처", 150, 545, "ocr"), word("성명", 150, 505, "ocr"),
      word("9", 248, 565, "ocr"), word("2", 272, 565, "ocr"), word("0", 248, 545, "ocr"), word("1", 296, 545, "ocr"),
      word("5", 248, 505, "ocr"), word("7", 272, 505, "ocr")]
    const blocks = extractPageBlocksWithLines(items, 1, noOps, 595, 842, lines)
    assert.ok(!blocks.some(b => b.type === "paragraph" && /^9 2 0 1/.test(b.text ?? "")), proseText(blocks))
    const table = tableOf(blocks)
    assert.deepEqual(table?.cells.map(row => row.map(c => c.text)), [["주민번호", "9", "2"], ["연락처", "0", "1"], ["성명", "5", "7"]])
  })
  it("차트 값(여러 자리 수·소수·백분율)이 든 성긴 격자는 네모 칸 조각이 아니다", () => {
    const chart = grid([
      ["3,230", "", "", ""],
      ["", "2.5%", "", ""],
      ["", "", "-6.4", ""],
      ["", "", "", "12.8"],
    ])
    assert.equal(isGlyphBoxGrid(chart), false)
    assert.equal(isChartTable(chart, true), true)
  })
})
