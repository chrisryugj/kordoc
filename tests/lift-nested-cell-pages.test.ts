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
