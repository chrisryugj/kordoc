import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { CELL_PAGES, liftCellPages } from "../src/table/layout-frames.js"
import { parse } from "../src/index.js"
import type { IRBlock, IRCell } from "../src/types.js"

const cell = (blocks: IRBlock[]): IRCell => ({ text: blocks.map(b => b.text ?? "").join("\n"), colSpan: 1, rowSpan: 1, blocks })
const table = (rows: IRCell[][], page: number): IRBlock => ({ type: "table", pageNumber: page, table: { rows: rows.length, cols: rows[0].length, cells: rows, hasHeader: false } })

describe("liftCellPages: 칸 안 중첩 표의 행 쪽", () => {
  it("중첩 표 칸 블록도 그 칸의 행 쪽(CELL_PAGES)보다 앞에 두지 않는다", () => {
    const a = cell([{ type: "paragraph", text: "앞 행", pageNumber: 3 }]), b = cell([{ type: "paragraph", text: "뒤 행", pageNumber: 3 }])
    CELL_PAGES.set(a, 3); CELL_PAGES.set(b, 4)
    const outer = cell([table([[a], [b]], 3)])
    CELL_PAGES.set(outer, 3)
    liftCellPages([table([[outer]], 3)])
    assert.deepEqual([a.blocks![0].pageNumber, b.blocks![0].pageNumber], [3, 4])
  })
  it("중첩 표 첫 행 쪽이 표 블록 쪽과 다르면(표가 시작하는 쪽 = 첫 행 쪽이 아니다) 그 행 쪽은 쓰지 않는다", () => {
    const a = cell([{ type: "paragraph", text: "예1)", pageNumber: 1 }]), b = cell([{ type: "paragraph", text: "- 0cm", pageNumber: 1 }])
    CELL_PAGES.set(a, 2); CELL_PAGES.set(b, 2)
    const outer = cell([table([[a], [b]], 1)])
    CELL_PAGES.set(outer, 1)
    liftCellPages([table([[outer]], 1)])
    assert.deepEqual([a.blocks![0].pageNumber, b.blocks![0].pageNumber], [1, 1])
  })
})

describe("rhwp issue5884 nested_row_first_line_height (한컴 PDF 2쪽)", () => {
  const path = "bench/corpus/rhwp/issue5884/nested_row_first_line_height.hwpx"
  it("틀 칸 안 2×2 표 첫 행 \"예1)\" 은 1쪽", { skip: !existsSync(path) }, async () => {
    const r = await parse(readFileSync(path))
    let page: number | undefined
    const walk = (bs: IRBlock[] | undefined) => { for (const x of bs ?? []) { if (x.text?.startsWith("예1)")) page = x.pageNumber; if (x.table) for (const row of x.table.cells) for (const c of row ?? []) walk(c?.blocks) } }
    walk(r.blocks)
    assert.equal(page, 1)
  })
})

describe("rhwp issue6776 78494 가상융합산업 시행령 규제영향분석서 reflowPages (한컴 2020 PDF 74쪽)", () => {
  const path = "bench/corpus/rhwp/issue6776/78494-virtual-convergence-industry-decree.hwpx"
  it("틀 칸 안 4행 중첩 표의 셋째·넷째 행 칸 글은 렌더러가 그린 37쪽", { skip: !existsSync(path) }, async () => {
    const r = await parse(readFileSync(path), { reflowPages: true })
    const pages: Record<string, number | undefined> = {}
    const walk = (bs: IRBlock[] | undefined) => { for (const x of bs ?? []) { if (x.text) for (const k of ["1인 창조기업 경영지원 업무를", "1인 창조기업의 작업 공간"]) if (x.text.startsWith(k)) pages[k] = x.pageNumber; if (x.table) for (const row of x.table.cells) for (const c of row ?? []) walk(c?.blocks) } }
    walk(r.blocks)
    assert.deepEqual(pages, { "1인 창조기업 경영지원 업무를": 37, "1인 창조기업의 작업 공간": 37 })
  })
})
