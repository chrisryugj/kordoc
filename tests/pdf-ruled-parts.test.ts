import { describe, it } from "node:test"
import assert from "node:assert/strict"
import type { IRBlock, IRCell, IRTable } from "../src/types.js"
import { mergeCrossPageTables } from "../src/pdf/table-parts.js"
import { CELL_LINES, TABLE_COLXS, TABLE_ROWYS } from "../src/pdf/table-meta.js"

/** [행, 열, 글, 열 병합, 행 병합] */
type Entry = [number, number, string, number?, number?]
const grid = (rows: number, xs: number[], entries: Entry[]): IRTable => {
  const cols = xs.length - 1
  const cells: IRCell[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ text: "", rowSpan: 1, colSpan: 1 })))
  for (const [r, c, text, colSpan = 1, rowSpan = 1] of entries) cells[r][c] = { text, colSpan, rowSpan }
  const table: IRTable = { rows, cols, cells, hasHeader: true }
  TABLE_COLXS.set(table, xs)
  return table
}
const HEIGHTS = new Map([[1, 842], [2, 842]])
/** 앞 쪽 표는 쪽 바닥에서 끝나고 뒤 쪽 표는 쪽 첫머리에서 시작한다 */
const merge = (prev: IRTable, curr: IRTable, top = 784): IRTable[] => {
  const box = (t: IRTable, page: number, y: number, y2: number): IRBlock => {
    const xs = TABLE_COLXS.get(t)!
    return { type: "table", table: t, pageNumber: page, bbox: { page, x: xs[0], y, width: xs[xs.length - 1] - xs[0], height: y2 - y } }
  }
  const blocks = [box(prev, 1, 66, 760), box(curr, 2, 320, top)]
  mergeCrossPageTables(blocks, HEIGHTS)
  return blocks.map(b => b.table!)
}

// 규제영향분석서: 앞 쪽은 이름표 두 열 뒤가 네 칸, 뒤 쪽은 "대분류 | 소분류" 칸 때문에 열 경계가 다르다
const PX = [58, 106, 200, 314, 409, 428, 543], CX = [58, 106, 199.2, 251.8, 299.6, 442.6, 491, 543]
const prev = (last: Entry[] = [[2, 1, "11.비용편익"], [2, 2, "ㅇ 기존 법령에 따라", 4]]) => grid(3, PX, [
  [0, 0, "규제의 적정성", 1, 3], [0, 1, "10.영향평가", 1, 2], [0, 2, "기술"], [0, 3, "경쟁", 2], [0, 5, "중기"],
  [1, 2, "해당없음"], [1, 3, "해당없음", 2], [1, 5, "해당없음"], ...last])
const body: Entry[] = [[1, 0, "기타", 1, 2], [1, 1, "12.규제일몰제"], [1, 2, "대분류"], [1, 3, "소분류", 4], [2, 1, "13. 우선허용"], [2, 2, "해당 없음", 5]]

describe("열 짜임이 다른 선 표의 쪽 넘김", () => {
  it("갈린 끝 행의 나머지로 시작하면 한 표로 잇는다", () => {
    const [t, ...rest] = merge(prev(), grid(3, CX, [[0, 2, "지정하던 책임자의 요건", 5], ...body]))
    assert.equal(rest.length, 0)
    assert.equal(t.rows, 5)
    // 0.8pt 어긋난 200/199.2 는 한 경계다: 앞 쪽 7개, 뒤 쪽에만 있는 251.8·299.6·442.6·491 을 더해 11개
    assert.equal(t.cols, 10)
    assert.equal(t.cells[0][0].rowSpan, 3)
    assert.equal(t.cells[2][1].text, "11.비용편익")
    assert.match(t.cells[2][2].text, /ㅇ 기존 법령에 따라\s*지정하던 책임자의 요건/)
    assert.equal(t.cells[3][0].text, "기타")
    assert.equal(t.cells[3][0].rowSpan, 2)
    assert.equal(t.cells[4][2].colSpan, 8)
  })
  const upper = () => grid(2, PX, [[0, 0, "규제의 적정성", 1, 2], [0, 1, "10.영향평가", 1, 2], [0, 2, "기술"], [0, 3, "경쟁", 2], [0, 5, "중기"],
    [1, 2, "해당없음"], [1, 3, "해당없음", 2], [1, 5, "해당없음"]])
  /** 첫 행이 글 없이 height pt 인 뒤 조각. 글줄은 11pt */
  const blankFirst = (height: number) => {
    const t = grid(4, CX, [[0, 0, "", 1, 2], [0, 2, "", 5], [1, 1, "11.비용편익"], [1, 2, "ㅇ 비용", 5], ...body.map(([r, ...e]) => [r + 1, ...e] as Entry)])
    TABLE_ROWYS.set(t, [784, 784 - height, 700, 600, 320])
    CELL_LINES.set(t.cells[1][1], [{ y: 740, l: 110, r: 180, h: 11 }])
    return t
  }
  it("글 없는 띠로 시작하면 띠를 버리고 잇는다", () => {
    const [t, ...rest] = merge(upper(), blankFirst(14))
    assert.equal(rest.length, 0)
    assert.equal(t.rows, 5)
    assert.equal(t.cells[0][0].rowSpan, 3)
    assert.equal(t.cells[0][1].rowSpan, 2)
    assert.equal(t.cells[2][1].text, "11.비용편익")
    assert.equal(t.cells[3][0].text, "기타")
  })
  it("글 없는 첫 행이 글 한 줄보다 높으면 띠가 아니다", () => {
    assert.equal(merge(upper(), blankFirst(20)).length, 2)
  })
  it("열 경계가 같은 표도 글 없는 띠는 행으로 남기지 않는다", () => {
    const xs = [40, 100, 300, 555], head: Entry[] = [[0, 0, "상세설명", 1, 2], [0, 1, "구분"], [0, 2, "대상"], [1, 1, "11"], [1, 2, "접근제어"]]
    const next = grid(3, xs, [[0, 0, "", 1, 2], [1, 1, "12"], [1, 2, "열람통제"], [2, 0, "비고"], [2, 1, "수량", 2]])
    TABLE_ROWYS.set(next, [784, 775.2, 700, 320])
    CELL_LINES.set(next.cells[1][1], [{ y: 740, l: 110, r: 120, h: 11 }])
    const [t, ...rest] = merge(grid(2, xs, head), next)
    assert.equal(rest.length, 0)
    assert.deepEqual(t.cells.map(r => r[1].text), ["구분", "11", "12", "수량"])
    assert.equal(t.cells[0][0].rowSpan, 3)
  })
  it("앞 조각 이름표에 글이 없으면 잇지 않는다 (글자를 읽지 못한 PDF)", () => {
    const blind = upper()
    blind.cells[0][0].text = ""
    assert.equal(merge(blind, blankFirst(14)).length, 2)
  })
  it("다음 쪽이 새 행으로 시작하면 행을 합치지 않고 이름표만 늘린다", () => {
    const xs = [40, 100, 160, 300, 400, 555], ys = [40, 100, 160, 300, 350, 400, 555]
    const [t, ...rest] = merge(
      grid(2, xs, [[0, 0, "기획국", 1, 2], [0, 1, "딸기 파티", 1, 2], [0, 2, "딸기"], [0, 3, "B1"], [0, 4, "120,000"], [1, 2, "생크림"], [1, 3, "B2"], [1, 4, "20,000"]]),
      grid(2, ys, [[0, 2, "식사"], [0, 3, "B3", 2], [0, 5, "100,000"], [1, 0, "합계", 3], [1, 3, "3"], [1, 4, "건"], [1, 5, "240,000"]]))
    assert.equal(rest.length, 0)
    assert.deepEqual(t.cells.map(r => r[2].text), ["딸기", "생크림", "식사", ""])
    assert.deepEqual([t.cells[0][0].rowSpan, t.cells[0][1].rowSpan], [3, 3])
  })
  it("첫 칸에 글이 있으면 새 표다", () => {
    assert.equal(merge(prev(), grid(3, CX, [[0, 0, "구분"], [0, 2, "내용", 5], ...body])).length, 2)
  })
  it("첫 행 칸이 앞 표 끝 행과 다른 자리에서 나뉘면 새 표다", () => {
    assert.equal(merge(prev(), grid(3, CX, [[0, 2, "2024년", 2], [0, 4, "2025년", 3], ...body])).length, 2)
  })
  it("앞 표 끝 행의 첫 칸이 세로 병합 이름표가 아니면 빈 첫 칸은 새 표의 머리 칸이다", () => {
    const flat = grid(2, PX, [[0, 0, "구분"], [0, 1, "이름"], [0, 2, "값", 4], [1, 0, "가"], [1, 1, "나"], [1, 2, "다", 4]])
    assert.equal(merge(flat, grid(3, CX, [[0, 1, "이름"], [0, 2, "값", 5], ...body])).length, 2)
  })
  it("오른쪽 끝이 다르면 새 표다", () => {
    assert.equal(merge(prev(), grid(3, [...CX.slice(0, -1), 520], [[0, 2, "지정하던 책임자의 요건", 5], ...body])).length, 2)
  })
  it("뒤 표가 쪽 첫머리에 놓이지 않으면 새 표다", () => {
    assert.equal(merge(prev(), grid(3, CX, [[0, 2, "지정하던 책임자의 요건", 5], ...body]), 600).length, 2)
  })
})
