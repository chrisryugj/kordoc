/**
 * 표 높이(sz)를 넘는 여러 행 칸이 행을 정하지 않는 판정(FlowTable.spanCap)은 옛 HWP 형식(5.1 미만) 저장본에만 건다.
 *  - 근거 문서 rhwp task2287 교육과정 지도는 5.0.5.0 저장본이다(한컴 2022 PDF 148쪽: 10행 칸 47708 > sz 46348 의 끝 행이 저장 높이 그대로)
 *  - 5.1 저장본·HWPX 는 한컴이 모자란 만큼 끝 행을 키운다(rhwp issue10286 민원 기준표 한컴 2020 PDF 24쪽: 2행 칸 55875 > sz 40629 가 둘째 행을
 *    31647 → 32167. rhwp issue9817 81734_reason.hwpx 한컴 2020 PDF 1~2쪽: 4행 칸 17906 > sz 11856 이 끝 행을 4282 → 4882, 표가 1쪽에서 갈린다)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { flowTableRows } from "../src/hwp-table-page.js"
import { parseFileHeader } from "../src/hwp5/record.js"
import type { FlowTable, FlowSeg } from "../src/hwp-table-lines.js"

const s = (v: number, vs = 1000): FlowSeg => ({ v, vs, th: vs, sp: 0, hs: 20000 })
const lines = (n: number, step = 1000) => [...Array(n).keys()].map(k => s(k * step))
const cell = (row: number, rowSpan: number, height: number, segs: FlowSeg[]) =>
  ({ row, rowSpan, height, textWidth: 20000, marginT: 0, marginB: 0, header: false, paras: [{ text: "가", segs }] })

describe("sz 를 넘는 여러 행 칸의 끝 행 (spanCap)", () => {
  // tests/hwp-table-move-pages 의 issue10286 꼴에 sz(첫 쪽 몫 6000)를 단 것: 첫·둘째 행 병합 칸 10000 > sz. 표 위 4000, 본문 10000
  const table = (spanCap: boolean): FlowTable => ({
    rows: 3, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 6000, ...(spanCap ? { spanCap } : {}),
    cells: [cell(0, 1, 1000, [s(0)]), cell(0, 2, 10000, [s(0)]), cell(1, 1, 7000, lines(6)), cell(2, 1, 1000, [s(0)])],
  })

  it("기본(5.1 저장본·HWPX)은 sz 를 넘는 칸도 끝 행을 키운다: 둘째 행 9000, 다음 쪽 조각 4000", () => {
    const f = flowTableRows(table(false), 4000, 10000, 0)!
    assert.deepEqual(f.rowPage, [0, 0, 1])
    assert.equal(f.end, 4000 + 1000)
  })

  it("spanCap(옛 형식 저장본)이면 sz 를 넘는 칸은 행을 정하지 않는다: 둘째 행은 제 칸 7000, 다음 쪽 조각은 남은 줄 1000", () => {
    const f = flowTableRows(table(true), 4000, 10000, 0)!
    assert.equal(f.end, 1000 + 1000)
  })

  it("FileHeader 의 부 버전(바이트 34)을 읽는다", () => {
    const d = Buffer.alloc(40)
    d.write("HWP Document File", 0, "utf8")
    d[35] = 5; d[34] = 0; d[33] = 5; d[32] = 0
    assert.equal(parseFileHeader(d).versionMinor, 0)
    d[34] = 1
    assert.equal(parseFileHeader(d).versionMinor, 1)
  })
})
