/**
 * 엑셀에서 인쇄한 PDF 의 표 (#532) — 칸 글마다 행 전체 폭으로 자르는 클립을 걸어 N행 1열로 보인다. 칸은 괘선이 가른다.
 * 좌표는 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { OPS } from "../src/pdf/ops.js"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import { collapseEvenSpacing, type NormItem } from "../src/pdf/text-line.js"
import { dropRowStripClipGrids } from "../src/pdf/table-grid.js"
import type { LineSegment, TableGrid } from "../src/pdf/line-types.js"

type Rect = { x1: number; y1: number; x2: number; y2: number }
const XS = [50, 170, 290, 410, 530], YS = [720, 700, 680, 660, 640]
const rows = YS.slice(1).map((y, r): Rect => ({ x1: XS[0], y1: y, x2: XS[4], y2: YS[r] }))
const v = (x: number, y1: number, y2: number): LineSegment => ({ x1: x, y1, x2: x, y2, lineWidth: 0.5 })
const grid = (rowYs: number[], colXs: number[], extra: Partial<TableGrid> = {}): TableGrid =>
  ({ rowYs, colXs, bbox: { x1: colXs[0], y1: rowYs[rowYs.length - 1], x2: colXs[colXs.length - 1], y2: rowYs[0] }, vertexRadius: 1, ...extra })

describe("행 전체 폭 클립과 괘선 표 (#532)", () => {
  it("표로 나오고 금액이 제 칸에 든다", () => {
    const text = [["계정", "기초잔액", "증가액", "기말잔액"], ["보조금", "9,638,664,714", "3,519,632,620", "-"], ["구축물", "-", "1,758,515,000", "1,715,527,378"], ["합계", "9,638,664,714", "5,278,147,620", "1,715,527,378"]]
    const items = text.flatMap((row, r) => row.map((t, c): NormItem => ({ text: t, x: XS[c] + 4, y: YS[r + 1] + 6, w: t.length * 6, h: 9, fontSize: 9, fontName: "F", isHidden: false })))
    const ops = { fnArray: [] as number[], argsArray: [] as unknown[][] }
    const rect = (r: Rect, ...end: number[]) => {
      ops.fnArray.push(OPS.constructPath, ...end)
      ops.argsArray.push([[OPS.rectangle], [r.x1, r.y1, r.x2 - r.x1, r.y2 - r.y1]], ...end.map(() => []))
    }
    for (const r of rows) for (let c = 0; c < 4; c++) rect(r, OPS.eoClip, OPS.endPath)
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) rect({ x1: XS[c], y1: YS[r + 1], x2: XS[c + 1], y2: YS[r] }, OPS.stroke)
    const tables = extractPageBlocksWithLines(items, 1, ops, 595, 842).filter(b => b.type === "table").map(b => b.table!)
    assert.equal(tables.length, 1)
    assert.deepEqual(tables[0].cells.map(row => row.map(c => c.text)), text)
  })

  const strips = grid(YS, [50, 530]), lines = grid(YS, XS)
  it("안쪽 세로 괘선이 모든 행을 지나면 행 클립을 버린다", () => {
    assert.deepEqual(dropRowStripClipGrids([strips], [lines], XS.map(x => v(x, 640, 720))), [])
  })
  it("안에 표가 든 틀은 칸이다 — 제목 행에 세로 괘선이 없다", () => {
    assert.deepEqual(dropRowStripClipGrids([strips], [lines], XS.map((x, i) => v(x, 640, i % 4 ? 700 : 720))), [strips])
  })
  it("안쪽에 다른 클립 표를 품었거나, 폭이 다르거나, 선 격자가 두 열이면 그대로 둔다", () => {
    const all = XS.map(x => v(x, 640, 720)), inner = grid([700, 680], [60, 200, 400])
    assert.deepEqual(dropRowStripClipGrids([strips, inner], [lines], all), [strips, inner])
    assert.deepEqual(dropRowStripClipGrids([strips], [grid(YS, [50, 170, 290, 410])], all), [strips])
    assert.deepEqual(dropRowStripClipGrids([strips], [grid(YS, [50, 290, 530])], all), [strips])
  })
})

describe("균등배분 이름과 금액이 한 줄에 온 글 (#532)", () => {
  it("금액과 그 옆에 늘어선 - 는 붙이지 않는다", () => {
    assert.equal(collapseEvenSpacing("국 고 보 조 금 9,638,664,714 3,519,632,620 -"), "국고보조금 9,638,664,714 3,519,632,620 -")
    assert.equal(collapseEvenSpacing("구 축 물 - - 1,758,515,000"), "구축물 - - 1,758,515,000")
  })
  it("금액이 없는 줄은 종전대로 붙인다", () => {
    assert.equal(collapseEvenSpacing("홍 보 담 당 관"), "홍보담당관")
    assert.equal(collapseEvenSpacing("가 - 나 - 다"), "가-나-다")
  })
})
