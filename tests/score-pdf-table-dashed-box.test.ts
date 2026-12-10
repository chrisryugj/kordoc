import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { buildClipCellGrids } from "../src/pdf/clip-cells.js"
import type { ClipRect } from "../src/pdf/line-extract.js"
import type { LineSegment } from "../src/pdf/line-types.js"

// 법령 대비표(행정규칙 개정 대비표 PDF) 실측 좌표: 2열 표 칸(178.58~535.39 × 360.57~665.03) 안에 점선으로 두른 각주 상자
// (187.70~527.84 × 463.77~596.83). 한컴은 점선을 0.48pt 조각으로 1.2pt 마다 찍는다 — 조각 하나하나는 획 괘선 길이에 못 미친다
const row: ClipRect[] = [
  { x1: 59.49, x2: 178.58, y1: 360.57, y2: 665.03 },
  { x1: 178.58, x2: 535.39, y1: 360.57, y2: 665.03 },
]
const box: ClipRect = { x1: 187.7, x2: 527.84, y1: 463.77, y2: 596.83 }
function dotted(box: ClipRect): { h: LineSegment[]; v: LineSegment[] } {
  const h: LineSegment[] = [], v: LineSegment[] = []
  for (const y of [box.y1, box.y2]) for (let x = box.x1; x < box.x2; x += 1.2) h.push({ x1: x, y1: y, x2: Math.min(x + 0.48, box.x2), y2: y, lineWidth: 0.36 })
  for (const x of [box.x1, box.x2]) for (let y = box.y1; y < box.y2; y += 1.2) v.push({ x1: x, y1: y, x2: x, y2: Math.min(y + 0.48, box.y2), lineWidth: 0.36 })
  return { h, v }
}
// 표 칸 괘선(획) — 칸 묶음은 실선 표다
const rulesH: LineSegment[] = [665.03, 360.57].map(y => ({ x1: 59.37, y1: y, x2: 535.63, y2: y, lineWidth: 0.36 }))
const rulesV: LineSegment[] = [59.49, 178.58, 535.39].map(x => ({ x1: x, y1: 360.57, x2: x, y2: 665.03, lineWidth: 0.36 }))
const childGrid = (dashes?: { h: LineSegment[]; v: LineSegment[] }) =>
  buildClipCellGrids([...row, box], rulesH, rulesV, 595, 841, [], [], undefined, dashes).grids.find(g => g.clipParent)

describe("표 칸 안 점선 1칸 상자는 칸 안 1×1 표다", () => {
  it("네 변이 점선 조각이면 칸에 든 1×1 격자로 낸다", () => {
    const g = childGrid(dotted(box))
    assert.ok(g)
    assert.equal(g!.cells!.length, 1)
    assert.deepEqual(g!.clipParent, row[1])
  })
  it("테두리 조각이 없으면 종전처럼 상자로 보지 않는다", () => {
    assert.equal(childGrid(), undefined)
  })
  it("두 변만 점선이면(밑줄·윗줄) 상자가 아니다", () => {
    const d = dotted(box)
    assert.equal(childGrid({ h: d.h, v: [] }), undefined)
  })
})
