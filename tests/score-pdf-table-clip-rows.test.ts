import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { buildClipCellGrids } from "../src/pdf/clip-cells.js"
import type { ClipRect } from "../src/pdf/line-extract.js"

// 보도자료 연락처 표 실측 좌표(여성경제활동지원센터 새 이름 공모전): 왼쪽 두 칸 묶음의 행 경계는 601.262, 오른쪽 네 칸은 601.142.
// 원본 HWPX 는 행 3개 — 왼쪽 "고용평등정책관" 은 첫 행, 아래 "경력이음지원과" 는 둘째·셋째 행, 오른쪽 "책임자" 는 첫째·둘째 행.
const xs = [59.488, 121.735, 273.333, 334.14, 390.15, 446.16, 536.112]
const top = 613.968, bottom = 572.374
const rects: ClipRect[] = []
for (let c = 0; c < 6; c++) {
  const mid = c < 2 ? 601.262 : 601.142
  rects.push({ x1: xs[c], x2: xs[c + 1], y1: mid, y2: top }, { x1: xs[c], x2: xs[c + 1], y1: bottom, y2: mid })
}

describe("클립 격자 행 경계는 0.12pt 어긋남도 따로 세운다", () => {
  it("엇갈린 행 경계 둘을 두 행으로 — 왼쪽 칸 묶음과 오른쪽 칸 묶음의 병합이 엇갈린다", () => {
    const { grids } = buildClipCellGrids(rects, [], [], 595, 841)
    assert.equal(grids.length, 1)
    const g = grids[0]
    assert.equal(g.rowYs.length - 1, 3)
    const at = (x: number, y: number) => g.cells!.find(c => !c.filler && c.bbox.x1 <= x && c.bbox.x2 >= x && c.bbox.y1 <= y && c.bbox.y2 >= y)!
    // 왼쪽 위 칸은 첫 행만, 왼쪽 아래 칸은 둘째·셋째 행
    assert.deepEqual([at(80, 610).row, at(80, 610).rowSpan], [0, 1])
    assert.deepEqual([at(80, 580).row, at(80, 580).rowSpan], [1, 2])
    // 오른쪽 위 칸은 첫째·둘째 행, 오른쪽 아래 칸은 셋째 행
    assert.deepEqual([at(300, 610).row, at(300, 610).rowSpan], [0, 2])
    assert.deepEqual([at(300, 580).row, at(300, 580).rowSpan], [2, 1])
  })
  it("같은 경계의 칸마다 좌표 흔들림(0.05pt 안)은 한 행 경계로 묶는다", () => {
    const jitter = rects.map(r => ({ ...r, y1: r.y1 === 601.142 ? 601.25 : r.y1, y2: r.y2 === 601.142 ? 601.25 : r.y2 }))
    const { grids } = buildClipCellGrids(jitter, [], [], 595, 841)
    assert.equal(grids[0].rowYs.length - 1, 2)
  })
})
