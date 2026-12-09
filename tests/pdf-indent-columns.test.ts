/**
 * 빈 들여쓰기 열과 합쳐 읽힌 칸: 통계표는 하위 항목("논벼"·"밭벼")을 들여 쓰려고 맨 앞에 좁은 빈 열을 두고, 윗 항목 줄("벼")에서는 그 빈 칸과
 * 이름 칸 사이 세로선을 그리지 않는다. 선 격자가 두 칸을 하나로 읽어 "벼" 가 빈 열 자리에 들어갔다(재배면적조사 보도자료, 원본 HWPX 는
 * 빈 칸 + "벼" 칸). 글이 경계 바로 오른쪽에서 시작하고 왼쪽 열이 표 어디서도 글을 갖지 않을 때만 가른다 (indent-columns)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import type { NormItem } from "../src/pdf/text-line.js"
import type { LineSegment } from "../src/pdf/line-types.js"

const item = (text: string, x: number, y: number, w: number, fontSize = 10): NormItem =>
  ({ text, x, y, w, h: fontSize, fontSize, fontName: "F", isHidden: false })
const line = (x1: number, y1: number, x2: number, y2: number): LineSegment => ({ x1, y1, x2, y2, lineWidth: 0.5 })

/** 머리 줄 + 윗 항목 줄 + 하위 항목 두 줄. 빈 열(58~78)과 이름 칸 사이 선은 하위 항목 줄에만 있다 */
function page(label: NormItem, head: NormItem[] = [], indentText?: NormItem) {
  const colXs = [58, 78, 149, 227, 305]
  const rowYs = [495, 460, 435, 411, 387]
  const horizontals = rowYs.map(y => line(58, y, 305, y))
  const verticals = colXs.filter(x => x !== 78).map(x => line(x, 387, x, 495)).concat(line(78, 387, 78, 435))
  const items = [
    ...head,
    item("2024년", 170, 475, 30), item("2025년", 248, 475, 30),
    label, item("697,713", 178, 443, 35), item("677,514", 256, 443, 35),
    item("논벼", 89, 419, 20), item("697,684", 178, 419, 35), item("677,422", 256, 419, 35),
    item("밭벼", 89, 395, 20), item("29", 210, 395, 10), item("92", 288, 395, 10),
    ...(indentText ? [indentText] : []),
  ]
  const blocks = extractPageBlocksWithLines(items, 1, { fnArray: [], argsArray: [] }, 595, 842, { horizontals, verticals })
  const tables = blocks.filter(b => b.type === "table")
  assert.equal(tables.length, 1, JSON.stringify(blocks.map(b => b.type)))
  return tables[0].table!.cells.map(r => r.map(c => c.text))
}

describe("빈 들여쓰기 열과 합쳐 읽힌 칸", () => {
  it("경계 바로 오른쪽에서 시작하는 윗 항목 이름은 이름 칸에 들어간다", () => {
    const rows = page(item("벼", 83, 443, 10))
    assert.deepEqual(rows[1].slice(0, 3), ["", "벼", "697,713"], JSON.stringify(rows))
    assert.deepEqual(rows[2].slice(0, 3), ["", "논벼", "697,684"])
  })

  it("합친 칸 가운데에 놓인 글은 합친 칸 그대로", () => {
    // 58~149 가운데(103.5)에 맞춘 넓은 글: 경계 뒤 여백 안에서 시작해도 원래 두 열에 걸친 칸이다
    const rows = page(item("합계 금액", 82, 443, 43))
    assert.equal(rows[1][0], "합계 금액", JSON.stringify(rows))
  })

  it("왼쪽 열에 글이 있는 표는 들여쓰기 열이 아니다", () => {
    const rows = page(item("벼", 83, 443, 10), [], item("가", 62, 395, 10))
    assert.equal(rows[1][0], "벼", JSON.stringify(rows))
  })
})
