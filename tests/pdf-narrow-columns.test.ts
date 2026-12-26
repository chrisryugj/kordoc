/**
 * 좁은 열 무리 — 선 격자의 15pt 미만 열은 이웃과 합치되, 20pt 안 열이 다섯 넘게 이어진 무리(점수표 한 자리 숫자 열 14~17pt)는
 * 12pt 까지 열로 둔다. 홀로 좁은 열·OCR 래스터 괘선(조직도 상자 변)은 종전대로 합친다 (table-grid enforceMinWidth).
 * 위아래 끝까지 긋는 괘선 사이에 안쪽 가로선 대부분(3분의 2 넘게)이 끊기는 안쪽 빈 열은 둔다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { buildTableGrids } from "../src/pdf/table-grid.js"
import type { LineSegment } from "../src/pdf/line-types.js"

const h = (y: number, x1: number, x2: number): LineSegment => ({ x1, y1: y, x2, y2: y, lineWidth: 0.5 })
const v = (x: number, y1: number, y2: number): LineSegment => ({ x1: x, y1, x2: x, y2, lineWidth: 0.5 })

describe("좁은 열 무리", () => {
  // 넓은 첫 열(100pt) + 14pt 열 여섯 (평가 기준 별표2 "참여업체수에 따른 배분업체수")
  const xs = [50, 150, 164, 178, 192, 206, 220, 234]
  const horizontals = [100, 120, 140].map(y => h(y, xs[0], xs[xs.length - 1]))
  const verticals = xs.map(x => v(x, 100, 140))

  it("텍스트층 벡터 괘선의 좁은 열 무리는 열마다 선다", () => {
    const grid = buildTableGrids(horizontals, verticals)[0]
    assert.equal(grid.colXs.length - 1, 7)
  })

  it("OCR 래스터 괘선은 종전대로 15pt 미만 열을 합친다", () => {
    const grid = buildTableGrids(horizontals, verticals, false)[0]
    assert.ok(grid.colXs.length - 1 < 7, JSON.stringify(grid.colXs))
  })

  it("안쪽 가로선 대부분이 끊기는 묶음 사이 빈 열은 OCR 괘선이어도 둔다", () => {
    // 왼쪽 묶음(50~150)·오른쪽 묶음(164~300) 행 괘선이 13pt 빈 열(150~164)을 건너지 않는다
    const xs = [50, 100, 150, 164, 230, 300]
    // 머리 괘선(110) 하나는 빈 열을 건너도 된다
    const hs = [h(100, 50, 300), h(140, 50, 300), h(110, 50, 300), ...[120, 130].flatMap(y => [h(y, 50, 150), h(y, 164, 300)])]
    const grid = buildTableGrids(hs, xs.map(x => v(x, 100, 140)), false)[0]
    assert.equal(grid.colXs.length - 1, 5, JSON.stringify(grid.colXs))
  })

  it("홀로 좁은 열은 합친다", () => {
    const lone = [50, 150, 164, 300]
    const grid = buildTableGrids([100, 120, 140].map(y => h(y, 50, 300)), lone.map(x => v(x, 100, 140)))[0]
    assert.equal(grid.colXs.length - 1, 2)
  })

  // 규제영향분석서: "강화 | 5.입법예고 | 날짜" 행의 세로선(324)과 "기술 | 경쟁 | 중기" 행의 세로선(313)이 10.5pt 떨어져 있다
  const rows = [100, 130, 160, 190]
  const staggered = (low: [number, number], high: [number, number]) => [v(50, 100, 190), v(540, 100, 190), v(313, ...low), v(323.5, ...high)]
  const colsOf = (verticals: LineSegment[], ocr = false) => buildTableGrids(rows.map(y => h(y, 50, 540)), verticals, !ocr)[0].colXs.length - 1

  it("서로 다른 행의 칸 경계인 두 세로선은 가까워도 따로 둔다", () => {
    assert.equal(colsOf(staggered([100, 130], [160, 190])), 3)
    assert.equal(colsOf(staggered([100, 130], [130, 190])), 3)
  })
  it("같은 행에 나란한 두 세로선은 종전대로 합친다", () => {
    assert.equal(colsOf(staggered([100, 160], [130, 190])), 2)
  })
  it("가로선에 닿지 않는 세로선은 칸 경계로 보지 않는다", () => {
    assert.equal(colsOf(staggered([100, 130], [166, 184])), 2)
  })
  it("맨 왼쪽 열의 엇갈린 경계는 종전대로 합친다 (문단마다 들여 쓴 틀)", () => {
    const indent = [v(50, 100, 130), v(60.5, 130, 190), v(300, 100, 190), v(540, 100, 190)]
    assert.equal(colsOf(indent), 2)
  })
  it("OCR 래스터 괘선은 엇갈려도 종전대로 합친다", () => {
    assert.equal(colsOf(staggered([100, 130], [160, 190]), true), 2)
  })
})
