import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { mergeCrossPageTables } from "../src/pdf/table-parts.js"
import { attachRowPages, splitPageTables } from "../src/pdf/table-pages.js"
import { WrapLexicon } from "../src/pdf/line-wrap.js"
import { CLIP_TABLES, TABLE_COLXS } from "../src/pdf/table-meta.js"
import { findRowBlock } from "../src/table/layout-frames.js"
import type { IRBlock, IRCell, IRTable } from "../src/types.js"

function makePageTable(page: number, dataRows: number): IRTable {
  const rows = dataRows + 1
  const cells: IRCell[][] = Array.from({ length: rows }, (_, r) =>
    r === 0
      ? [
          { text: "번호", colSpan: 1, rowSpan: 1 },
          { text: "항목", colSpan: 1, rowSpan: 1 },
          { text: "비고", colSpan: 1, rowSpan: 1 },
        ]
      : [
          { text: `${page}-${r}`, colSpan: 1, rowSpan: 1 },
          { text: `내용 ${page}쪽 ${r}행`, colSpan: 1, rowSpan: 1 },
          { text: `값 ${r}`, colSpan: 1, rowSpan: 1 },
        ],
  )
  return { rows, cols: 3, cells, hasHeader: true }
}

describe("PDF 다쪽 표 병합·분할 및 WrapLexicon 선형 성능 회귀", () => {
  it("200쪽 반복 머리 행 클립 표를 병합하고 쪽별 분할·rowPages 를 정확히 복원한다", () => {
    const pages = 200
    const rowsPerPage = 15
    const colXs = [50, 150, 350, 540]
    const pageHeights = new Map<number, number>()
    const blocks: IRBlock[] = []
    for (let p = 1; p <= pages; p++) {
      pageHeights.set(p, 842)
      const table = makePageTable(p, rowsPerPage)
      CLIP_TABLES.add(table)
      TABLE_COLXS.set(table, colXs)
      blocks.push({
        type: "table",
        table,
        pageNumber: p,
        bbox: { page: p, x: 50, y: 60, width: 490, height: 700 },
      })
    }

    const t0 = performance.now()
    mergeCrossPageTables(blocks, pageHeights)
    assert.equal(blocks.length, 1)
    const merged = blocks[0].table!
    assert.equal(merged.rows, 1 + pages * rowsPerPage)
    assert.equal(merged.cells[0][0].text, "번호")
    assert.equal(merged.cells[1][0].text, "1-1")
    assert.equal(merged.cells[merged.rows - 1][0].text, `${pages}-${rowsPerPage}`)

    const split = splitPageTables(blocks)
    assert.equal(split.length, pages)
    for (let p = 0; p < pages; p++) {
      assert.equal(split[p].pageNumber, p + 1)
      const st = split[p].table!
      assert.equal(st.rows, rowsPerPage + 1)
      assert.equal(st.cells[0][0].text, "번호")
      assert.equal(st.cells[1][0].text, `${p + 1}-1`)
    }

    attachRowPages(blocks, "measured")
    const ranges = merged.rowPages!
    assert.equal(ranges.length, merged.rows)
    assert.deepEqual(ranges[0], { start: 1, end: 1, source: "measured" })
    assert.deepEqual(ranges[1], { start: 1, end: 1, source: "measured" })
    assert.deepEqual(ranges[1 + rowsPerPage], { start: 2, end: 2, source: "measured" })
    assert.deepEqual(ranges[merged.rows - 1], { start: pages, end: pages, source: "measured" })
    assert.ok(performance.now() - t0 < 2000)
  })

  it("findRowBlock 은 end 이후 행을 스캔하지 않고 일치하는 첫 묶음을 찾는다", () => {
    const t = makePageTable(1, 50)
    assert.equal(findRowBlock(t, ["번호|항목|비고"], 5), 0)
    assert.equal(findRowBlock(t, ["1-10|내용1쪽10행|값10"], 5), -1)
    assert.equal(findRowBlock(t, ["1-10|내용1쪽10행|값10"], 15), 10)
  })

  it("WrapLexicon 은 bodyPitch 캐시 무효화와 비트마스크 어휘 증거를 정확히 유지한다", () => {
    const lex = new WrapLexicon()
    lex.addPitch(10, 14)
    lex.addPitch(10, 15)
    lex.addPitch(10, 16)
    assert.equal(lex.bodyPitch(10), undefined)
    lex.addPitch(10, 18)
    assert.equal(lex.bodyPitch(10), 16)
    lex.addPitch(10, 12)
    assert.equal(lex.bodyPitch(10), 15)

    lex.addLine("오늘 공상공무원 제도를 검토한다")
    lex.addLine("개인정보 처리 기준과 주택(아파트) 현황 제3조제1항")
    assert.equal(lex.isWord("공상공무원"), true)
    assert.equal(lex.isWord("오늘"), false)
    assert.equal(lex.evidence("공상", "공무"), "")
    assert.equal(lex.evidence2("공상", "공무"), "")
    assert.equal(lex.evidence("개인정보", "처리"), " ")
    assert.equal(lex.evidence2("개인정보", "처리"), " ")
    assert.equal(lex.joinedWord("개인정보", "처리"), false)
    assert.equal(lex.citationJoins("조"), true)
    lex.addLine("공상 공무 비교")
    assert.equal(lex.evidence2("공상", "공무"), null)
  })
})
