/**
 * 표 줄 수 상한은 칸 예산으로: 열이 적은 1만 줄 넘는 명부의 마지막 줄이 알림 없이 빠졌다(가린 사본에 그 줄의 개인정보가 남았다)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { buildTable, MAX_ROWS } from "../src/table/builder.js"

const cell = (text: string) => ({ text, colSpan: 1, rowSpan: 1 })

describe("표 줄 수 상한", () => {
  it("열 셋인 1만 1줄 표는 끝 줄까지", () => {
    const rows = Array.from({ length: MAX_ROWS + 1 }, (_, i) => [cell(`${i}`), cell("가온"), cell("010-0000-0000")])
    const t = buildTable(rows)
    assert.equal(t.rows, MAX_ROWS + 1)
    assert.equal(t.cells[MAX_ROWS][0].text, String(MAX_ROWS))
  })
  it("maxRows 를 주면 그 값", () => {
    const rows = Array.from({ length: 30 }, (_, i) => [cell(`${i}`)])
    assert.equal(buildTable(rows, { maxRows: 10 }).rows, 10)
  })
})
