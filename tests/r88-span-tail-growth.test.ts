/**
 * 표 높이(sz)를 넘는 여러 행 칸의 끝 행 키우기 (통합 브랜치에서 두 판정이 엉킨 곳).
 *  - rowHeights 는 sz 를 넘는 여러 행 칸이 행을 정하지 않게 한다(rhwp task2287 교육과정 지도 한컴 2022 PDF 148쪽: 칸 안 쪽 나눔이 끝 행 앞이라
 *    끝 행은 다음 쪽 맨 위에서 저장 높이 그대로)
 *  - 칸 앞 행들이 한 쪽에 있고 쪽 나눔이 끝 행 안이면 한컴은 모자란 만큼 끝 행을 키운다(rhwp issue10286 민원 기준표 한컴 2020 PDF 24쪽: 2행 칸
 *    55875 > sz 40629 가 갈린 둘째 행을 31647 → 32167). 두 판정이 따로 있을 때는 sz 상한이 이 행 키우기를 막아 23쪽이었다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { flowTableRows } from "../src/hwp-table-page.js"
import { spanTailGrowth, type FlowTable, type FlowSeg } from "../src/hwp-table-lines.js"

const s = (v: number, vs = 1000): FlowSeg => ({ v, vs, th: vs, sp: 0, hs: 20000 })
const lines = (n: number, step = 1000) => [...Array(n).keys()].map(k => s(k * step))
const cell = (row: number, rowSpan: number, height: number, segs: FlowSeg[]) =>
  ({ row, rowSpan, height, textWidth: 20000, marginT: 0, marginB: 0, header: false, paras: [{ text: "가", segs }] })

describe("sz 를 넘는 여러 행 칸의 끝 행", () => {
  it("칸 나눔으로 가른 끝 행은 sz 를 넘는 여러 행 칸이 모자란 만큼 키운다", () => {
    // tests/hwp-table-move-pages 의 issue10286 꼴에 sz(첫 쪽 몫 6000)를 단 것: 첫·둘째 행 병합 칸 10000 > sz 가 둘째 행을 9000 으로 정한다.
    // 표 위 4000, 본문 10000: 둘째 행 이 쪽 몫 5000, 다음 쪽 조각은 4000
    const t: FlowTable = {
      rows: 3, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 6000,
      cells: [cell(0, 1, 1000, [s(0)]), cell(0, 2, 10000, [s(0)]), cell(1, 1, 7000, lines(6)), cell(2, 1, 1000, [s(0)])],
    }
    const f = flowTableRows(t, 4000, 10000, 0)!
    assert.deepEqual(f.rowPage, [0, 0, 1])
    assert.equal(f.end, 4000 + 1000)
  })

  it("칸 안 쪽 나눔이 끝 행 안일 때만 키운다", () => {
    const t: FlowTable = {
      rows: 3, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 6000,
      cells: [cell(0, 1, 5000, [s(0)]), cell(0, 2, 12000, [s(0)]), cell(1, 1, 3000, [s(0)]), cell(2, 1, 2000, [s(0)])],
    }
    const ls = t.cells.map(c => c.paras[0].segs.map(g => [g.v, g.v + g.vs, { para: 0 }] as [number, number, { para: number }]))
    const rowH = [5000, 3000, 2000]
    // 끝 행(둘째 행)을 갈라 다음 쪽으로 이었다: 모자란 4000 만큼 자란다
    assert.deepEqual(spanTailGrowth(t, ls, rowH, [0, 0, 1], [0, 1, 1]), [5000, 7000, 2000])
    // 둘째 행이 다음 쪽에서 시작: 행 사이 나눔
    assert.equal(spanTailGrowth(t, ls, rowH, [0, 1, 1], [0, 1, 1]), null)
    // 쪽 나눔 없음
    assert.equal(spanTailGrowth(t, ls, rowH, [0, 0, 0], [0, 0, 0]), null)
    // sz 안의 칸은 보지 않는다(rowHeights 가 이미 정했다)
    assert.equal(spanTailGrowth({ ...t, declared: 20000 }, ls, rowH, [0, 0, 1], [0, 1, 1]), null)
  })
})
