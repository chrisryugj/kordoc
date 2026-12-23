/**
 * PDF 표 조립 회귀: 쪽마다 되풀이되는 꼬리말 상자(쪽 번호 상자 표)를 사이에 둔 두 표 조각의 쪽 넘김 잇기.
 * 꼬리말 상자 위에 뒤 조각 첫 행이 들어갈 자리가 없을 때만 한 표다 (table-parts filledToFooter).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { mergeCrossPageTables } from "../src/pdf/table-parts.js"
import { TABLE_ROWYS } from "../src/pdf/table-meta.js"
import type { IRBlock, IRTable } from "../src/types.js"
import { grid, clipBlock, PAGE_H } from "./helpers/pdf-table-parts.js"

describe("꼬리말 상자를 사이에 둔 표 조각", () => {
  const X = [58, 296, 534]
  const cards = (a: string, b: string, c: string, d: string): IRTable => grid(4, 2, [[0, 0, a], [0, 1, b], [2, 0, c], [2, 1, d]])
  /** 쪽 번호 상자 — 쪽 아래 여백의 1×3 표 (윗변 68) */
  const footer = (page: number): IRBlock => clipBlock(grid(1, 3, [[0, 0, "-"], [0, 1, String(page)], [0, 2, "-"]]), [59, 200, 400, 525], page, 19, 49)
  /** 앞 조각(밑변 bottom) + 꼬리말 상자 + 뒤 조각(첫 행 높이 20.5) */
  const pages = (bottom: number): { blocks: IRBlock[]; boxes: Set<IRBlock> } => {
    const prev = clipBlock(cards("1장", "2장", "3장", "4장"), X, 1, bottom, 616)
    const curr = clipBlock(cards("5장", "6장", "7장", "8장"), X, 2, 153, 616)
    TABLE_ROWYS.set(curr.table!, [769, 748.5, 461, 440.5, 153])
    const f1 = footer(1), f2 = footer(2)
    return { blocks: [prev, f1, curr, f2], boxes: new Set([f1, f2]) }
  }

  it("앞 조각이 꼬리말 상자 바로 위까지 찼으면 상자를 건너 잇는다", () => {
    const { blocks, boxes } = pages(75)
    mergeCrossPageTables(blocks, PAGE_H, undefined, boxes)
    assert.deepEqual(blocks.map(b => `${b.table!.rows}x${b.table!.cols}`), ["8x2", "1x3", "1x3"])
    assert.equal(blocks[0].table!.cells[4][0].text, "5장")
  })

  it("꼬리말 상자 위에 뒤 조각 첫 행이 들어갈 자리가 남았으면 따로 만든 두 표다", () => {
    const { blocks, boxes } = pages(129)
    mergeCrossPageTables(blocks, PAGE_H, undefined, boxes)
    assert.deepEqual(blocks.map(b => `${b.table!.rows}x${b.table!.cols}`), ["4x2", "1x3", "4x2", "1x3"])
  })

  it("뒤 조각 행 높이를 모르거나 꼬리말 상자를 알려 주지 않으면 종전대로 잇지 않는다", () => {
    const unknown = pages(75)
    TABLE_ROWYS.delete(unknown.blocks[2].table!)
    mergeCrossPageTables(unknown.blocks, PAGE_H, undefined, unknown.boxes)
    assert.equal(unknown.blocks.length, 4)
    const plain = pages(75)
    mergeCrossPageTables(plain.blocks, PAGE_H)
    assert.equal(plain.blocks.length, 4)
  })

  it("꼬리말 상자는 다음 쪽 표의 앞 조각이 되지 않는다", () => {
    const f1 = footer(1)
    const next = clipBlock(grid(2, 3, [[0, 0, "구분"], [0, 1, "내용"], [0, 2, "비고"], [1, 0, "가"]]), [59, 200, 400, 525], 2, 600, 170)
    const blocks = [f1, next]
    mergeCrossPageTables(blocks, PAGE_H, undefined, new Set([f1]))
    assert.equal(blocks.length, 2)
  })
})
