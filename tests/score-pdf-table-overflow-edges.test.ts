import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { CLIP_CELL_EDGES, recordClipCellEdges } from "../src/pdf/cell-edges.js"
import type { LineSegment, TableGrid } from "../src/pdf/line-types.js"

// 지역보건 혁신방안 보도자료 4쪽 실측 모양: 1칸 틀(58.0~537.9) 안 자식 표의 칸 클립은 틀 오른변 537.9 에서 잘리고 자식 표 자기 테두리는
// 틀 밖 542.5 에 그었다. 자식 표 둘 사이 빈 행(311.3~329.3)은 좌우 테두리가 없다
const parent = { x1: 58.0, y1: 141.4, x2: 537.9, y2: 669.9 }
const rows = [[469.4, 403.6], [329.3, 311.3], [311.3, 242.6]]
const grid: TableGrid = {
  bbox: { x1: 64.5, y1: 242.6, x2: 537.9, y2: 469.4 }, colXs: [64.5, 537.9], rowYs: [469.4, 403.6, 329.3, 311.3, 242.6], vertexRadius: 1,
  clipParent: parent,
  cells: rows.map(([top, bottom], i) => ({ row: i, col: 0, rowSpan: 1, colSpan: 1, bbox: { x1: 64.5, x2: 537.9, y1: bottom, y2: top } })),
}
const v = (x: number, y1: number, y2: number): LineSegment => ({ x1: x, y1, x2: x, y2, lineWidth: 0.36 })
const frame = v(537.9, 141.4, 669.9)
const own = [v(64.5, 329.3, 469.4), v(542.5, 329.3, 469.4), v(64.5, 242.6, 311.3), v(542.5, 242.6, 311.3)]

describe("부모 칸 밖으로 넘쳐 잘린 자식 표의 변", () => {
  it("부모 틀 오른변의 선은 자식 빈 행의 오른변이 아니다", () => {
    recordClipCellEdges([grid], [], [frame, ...own])
    const gap = CLIP_CELL_EDGES.get(grid.cells![1])!
    assert.equal(gap.r, false)
    assert.equal(gap.l, false)
  })
  it("자식 표가 넘치지 않았으면(자기 테두리가 부모 밖에 없으면) 맞닿은 부모 변을 종전처럼 센다", () => {
    const g = { ...grid, cells: grid.cells!.map(c => ({ ...c, bbox: { ...c.bbox } })) }
    recordClipCellEdges([g], [], [frame, ...own.filter(l => l.x1 !== 542.5)])
    assert.equal(CLIP_CELL_EDGES.get(g.cells![1])!.r, true)
  })
})
