/**
 * 쪽을 걸친 여러 행 칸의 저장 높이에는 쪽 바닥 빈자리가 든다(pagedSpanHeights).
 *
 * 한컴은 칸 나눔 표에서 행째 다음 쪽으로 넘긴 행 앞 쪽의 끝 행을 쪽 바닥까지 늘리고, 그 쪽을 걸친 여러 행 칸의 저장 높이에 그 빈자리까지 적는다.
 * 그래서 저장 높이가 행 합을 넘어도 그 빈자리만큼은 끝 행을 키우지 않는다(rhwp issue6764 1613000 항공교통관제사 보고서 한컴 2020 PDF 149·150쪽:
 * 21행 칸 66402 = 행 합 65888 + 149쪽 바닥 빈자리 518, 끝 행 1282 그대로). 빈자리보다 큰 몫만 끝 행을 키운다. 옛 HWP 형식 저장본(spanCap)은
 * sz 상한이 그 몫을 뺀다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { flowTableRows } from "../src/hwp-table-page.js"
import type { FlowCellInput, FlowTable } from "../src/hwp-table-lines.js"

const seg = { v: 0, vs: 1000, th: 1000, sp: 0, hs: 10000 }
const cell = (row: number, height: number, rowSpan = 1): FlowCellInput =>
  ({ row, rowSpan, height, textWidth: 10000, marginT: 0, marginB: 0, header: false, paras: [{ text: "가", segs: [seg] }] })

/** 본문 10000: 행 0~2(3000 씩)가 첫 쪽 9000 까지, 행 3(2000)은 행째 다음 쪽(첫 쪽 바닥 빈자리 1000). 행 1~4 를 걸친 칸 저장 높이 = 행 합 9000 + extra */
const table = (extra: number, spanCap = false): FlowTable => ({
  rows: 5, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 9000, ...(spanCap ? { spanCap } : {}),
  cells: [cell(0, 3000), cell(1, 3000), cell(2, 3000), cell(3, 2000), cell(4, 1000), cell(1, 9000 + extra, 4)],
})

describe("쪽을 걸친 여러 행 칸의 저장 높이와 쪽 바닥 빈자리", () => {
  it("행 합을 넘는 몫이 걸친 쪽 바닥 빈자리 안이면 끝 행을 키우지 않는다", () => {
    const f = flowTableRows(table(800), 0, 10000, 0)!
    assert.deepEqual(f.rowPage, [0, 0, 0, 1, 1])
    assert.equal(f.end, 2000 + 1000)
  })

  it("빈자리를 넘는 몫만큼 끝 행을 키운다", () => {
    const f = flowTableRows(table(1500), 0, 10000, 0)!
    assert.equal(f.end, 2000 + 1000 + 500)
  })

  it("옛 형식 저장본(spanCap)은 빈자리를 빼지 않는다(sz 상한이 넘는 몫을 뺀다)", () => {
    const f = flowTableRows(table(1500, true), 0, 10000, 0)!
    assert.equal(f.end, 2000 + 1000)
  })
})
