/**
 * 선 격자 칸 병합이 칸을 겹치게 만들지 않는다. 일러두기 탭 상자(156775701 PDF 2쪽): 탭 양옆 칸은 탭 아래 가로선이 없어 본문까지
 * 세로로 내려오는데, 본문 가운데 칸이 그 자리 위로 오른쪽 열까지 colSpan 을 늘려 같은 자리를 두 칸이 차지했다. 넓어지는 칸이 내려온 칸 자리에 닿으면 내려온 칸을 그 행 앞에서 끊는다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { extractCells } from "../src/pdf/line-detector.js"
import type { LineSegment, TableGrid } from "../src/pdf/line-types.js"

const h = (y: number, x1: number, x2: number): LineSegment => ({ x1, y1: y, x2, y2: y, lineWidth: 0.5 })
const v = (x: number, y1: number, y2: number): LineSegment => ({ x1: x, y1, x2: x, y2, lineWidth: 0.5 })

describe("extractCells 병합 칸 겹침", () => {
  it("탭 상자: 위에서 내려온 칸 자리로 colSpan 을 늘리지 않는다", () => {
    const grid: TableGrid = { rowYs: [784, 762, 740, 59], colXs: [62, 225, 379, 533], bbox: { x1: 62, y1: 59, x2: 533, y2: 784 }, vertexRadius: 1 }
    const horizontals = [h(784, 225, 379), h(762, 62, 225), h(762, 379, 533), h(740, 225, 379), h(59, 62, 533)]
    const verticals = [v(225, 740, 784), v(379, 740, 784), v(62, 59, 762), v(533, 59, 762)]
    const cells = extractCells(grid, horizontals, verticals)
    const seen = new Set<string>()
    for (const c of cells) for (let r = c.row; r < c.row + c.rowSpan; r++) for (let k = c.col; k < c.col + c.colSpan; k++) {
      assert.ok(!seen.has(`${r},${k}`), `단위 칸 ${r},${k} 를 두 칸이 차지: ${JSON.stringify(cells.map(x => [x.row, x.col, x.rowSpan, x.colSpan]))}`)
      seen.add(`${r},${k}`)
    }
    assert.equal(seen.size, 9)
    // 탭 오른쪽 칸(위에서 내려옴)은 탭 아래 행 앞에서 끊기고, 본문 가운데 칸이 오른쪽 열까지 넓어진다
    const body = cells.find(c => c.row === 2 && c.col === 1)!
    assert.equal(body.colSpan, 2)
    assert.equal(cells.find(c => c.row === 1 && c.col === 2)!.rowSpan, 1)
  })
})
