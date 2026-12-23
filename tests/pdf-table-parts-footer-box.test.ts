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
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"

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

  it("뒤 조각 행 높이를 모르면 종전대로 잇지 않는다", () => {
    const unknown = pages(75)
    TABLE_ROWYS.delete(unknown.blocks[2].table!)
    mergeCrossPageTables(unknown.blocks, PAGE_H, undefined, unknown.boxes)
    assert.equal(unknown.blocks.length, 4)
  })

  it("쪽 번호 상자는 목록으로 알려 주지 않아도(두 쪽만 파싱) 같게 건너 잇는다", () => {
    const plain = pages(75)
    mergeCrossPageTables(plain.blocks, PAGE_H)
    assert.deepEqual(plain.blocks.map(b => `${b.table!.rows}x${b.table!.cols}`), ["8x2", "1x3", "1x3"])
    const roomy = pages(129)
    mergeCrossPageTables(roomy.blocks, PAGE_H)
    assert.equal(roomy.blocks.length, 4)
  })

  it("쪽 번호가 아닌 글의 아래 띠 상자와 쪽 높이를 모르는 호출은 목록 없이 건너 잇지 않는다", () => {
    const named = pages(75)
    named.blocks[1].table!.cells[0][1].text = "질병관리청"
    mergeCrossPageTables(named.blocks, PAGE_H)
    assert.equal(named.blocks.length, 4)
    const blind = pages(75)
    mergeCrossPageTables(blind.blocks)
    assert.equal(blind.blocks.length, 4)
  })

  // 새 표 판정(restartsTable)은 사슬 첫 조각의 첫 행과 견준다. 쪽마다 꼬리말 상자가 끼어도 사슬은 표 첫 쪽까지 거슬러 올라가야 한다
  const H3 = new Map([[1, 842], [2, 842], [3, 842]])
  const rowYs = (b: IRBlock, ys: number[]): IRBlock => { TABLE_ROWYS.set(b.table!, ys); return b }

  it("세 쪽에 걸친 표의 값이 되풀이되는 데이터 행은 꼬리말 상자가 끼어도 표 첫 행과 견준다", () => {
    const xs = [58, 95, 171, 271, 534]
    const f = [footer(1), footer(2), footer(3)]
    const blocks: IRBlock[] = [
      clipBlock(grid(2, 4, [[0, 0, "순번"], [0, 1, "평가항목"], [0, 2, "구분"], [0, 3, "평가방법"], [1, 0, "1"], [1, 1, "정확도"], [1, 2, "1차년도"], [1, 3, "내부평가"]]), xs, 1, 70, 400), f[0],
      rowYs(clipBlock(grid(1, 4, [[0, 0, "3"], [0, 1, "BOM"], [0, 2, "1차년도"], [0, 3, "내부평가"]]), xs, 2, 70, 700), [770, 70]), f[1],
      rowYs(clipBlock(grid(1, 4, [[0, 0, "4"], [0, 1, "검색"], [0, 2, "1차년도"], [0, 3, "내부평가"]]), xs, 3, 600, 200), [800, 600]), f[2],
    ]
    mergeCrossPageTables(blocks, H3, undefined, new Set(f))
    assert.deepEqual(blocks.map(b => `${b.table!.rows}x${b.table!.cols}`), ["4x4", "1x3", "1x3", "1x3"])
  })

  it("서식 되풀이는 꼬리말 상자가 끼어도 앞 서식 첫 행과 견줘 새 표로 둔다", () => {
    const form = (no: string): IRTable => grid(2, 4, [[0, 0, "품목번호"], [0, 1, no], [0, 2, "분류"], [0, 3, "중분류"], [1, 0, "□ 개념", 4]])
    const xs = [60, 150, 300, 360, 530]
    const f = [footer(1), footer(2), footer(3)]
    const blocks: IRBlock[] = [
      clipBlock(form("A-01"), xs, 1, 70, 700), f[0],
      // 앞 서식 끝 조각이 꼬리말 상자 바로 위(남은 자리 20pt)에서 끝나고 다음 서식 첫 행은 30pt 다
      rowYs(clipBlock(grid(2, 1, [[0, 0, "ㅇ 개발내용"], [1, 0, "지원기간"]]), [60, 530], 2, 88, 680), [768, 428, 88]), f[1],
      rowYs(clipBlock(form("A-02"), xs, 3, 70, 700), [770, 740, 70]), f[2],
    ]
    mergeCrossPageTables(blocks, H3, undefined, new Set(f))
    assert.equal(blocks.filter(b => b.table!.cols !== 3).length, 2)
    assert.equal(blocks[3].table!.cells[0][1].text, "A-02")
  })

  it("꼬리말 상자는 다음 쪽 표의 앞 조각이 되지 않는다", () => {
    const f1 = footer(1)
    const next = clipBlock(grid(2, 3, [[0, 0, "구분"], [0, 1, "내용"], [0, 2, "비고"], [1, 0, "가"]]), [59, 200, 400, 525], 2, 600, 170)
    const blocks = [f1, next]
    mergeCrossPageTables(blocks, PAGE_H, undefined, new Set([f1]))
    assert.equal(blocks.length, 2)
  })
})

describe("의료방사선 보도참고자료 카드뉴스 표 (쪽마다 쪽 번호 상자, 한컴 PDF 11쪽)", () => {
  const dir = fileURLToPath(new URL("../bench/corpus/korea-kr-pairs2/", import.meta.url))
  const name = existsSync(dir) ? readdirSync(dir).find(f => f.startsWith("156775838_") && f.endsWith(".pdf")) : undefined
  it("머리말·꼬리말을 남기거나 두 쪽만 파싱해도 7~8쪽 표는 한 표 8×2 다", { skip: !name }, async () => {
    const buf = readFileSync(dir + name)
    for (const opt of [{}, { removeHeaderFooter: false }, { pages: "7-8" }]) {
      const r = await parse(buf, { ocr: false, ...opt })
      assert.ok(r.success)
      if (!r.success) return
      const cards = r.blocks.filter(b => b.type === "table" && b.pageNumber === 7 && b.table!.cells[0][0].text.includes("1장"))
      assert.deepEqual(cards.map(b => `${b.table!.rows}x${b.table!.cols}`), ["8x2"], JSON.stringify(opt))
      // 다음 붙임의 9쪽 표는 꼬리말 상자 위에 자리가 남아 10쪽 표와 따로다
      if (!("pages" in opt)) assert.equal(r.blocks.find(b => b.type === "table" && b.pageNumber === 9)?.table?.rows, 4, JSON.stringify(opt))
    }
  })
})
