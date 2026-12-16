/**
 * 표 논리 행별 원본 쪽 범위 (#373, ParseOptions.rowPages). 쪽 넘김으로 이은 표는 문서 blocks 에 시작 쪽 블록 하나라, 행 하나를 쪽과 함께
 * 인용하려면 쪽별 마크다운과 다시 맞춰 봐야 했다. 이슈 재현 문서(합성 공고문 PDF, 10쪽에서 시작해 19쪽까지 머리 행을 되풀이하는 204행 표)와
 * 같은 모양의 조각을 쪽 넘김 잇기에 넣어 본다: 0부터 센 행 23(광역비교-021)은 11쪽, 102(광역비교-100)는 14쪽, 201(광역장비-26)은 19쪽
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import { blocksToPages } from "../src/page-markdown.js"
import { mergeCrossPageTables } from "../src/pdf/table-parts.js"
import { mergeContinuedCells } from "../src/pdf/cell-continuation.js"
import { attachRowPages, markJoinedPages, splitPageTables, tableRowRanges } from "../src/pdf/table-pages.js"
import { CLIP_TABLES, CONT_PARTS, TABLE_COLXS, recordCellLines } from "../src/pdf/table-meta.js"
import { CELL_EDGES, CELL_PAGES, PAGE_GUESSES, unframeLayoutTables } from "../src/table/layout-frames.js"
import type { IRBlock, IRCell, IRTable, RowPageRange } from "../src/types.js"
import { cells, grid as pdfGrid, makePdf, text } from "./review65-pdf-helpers.js"

function grid(rows: number, cols: number, anchors: Array<[number, number, string, number?, number?]>): IRTable {
  const cells: IRCell[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ text: "", colSpan: 1, rowSpan: 1 })))
  for (const [r, c, text, cs = 1, rs = 1] of anchors) cells[r][c] = { text, colSpan: cs, rowSpan: rs }
  return { rows, cols, cells, hasHeader: rows > 1 }
}

const tableBlock = (table: IRTable, page: number): IRBlock =>
  ({ type: "table", table, pageNumber: page, bbox: { page, x: 50, y: 70, width: 450, height: 630 } })

const clip = (t: IRTable, page: number, xs = [50, 250, 500]): IRBlock => {
  TABLE_COLXS.set(t, xs)
  CLIP_TABLES.add(t)
  return tableBlock(t, page)
}

const span = (x: RowPageRange): string => `${x.start}-${x.end}:${x.source}`

/** 이슈 재현 문서의 행 식별자: 데이터 행 203개 */
const IDS = ["광역장비-25", "광역자문-26", ...Array.from({ length: 198 }, (_, n) => `광역비교-${String(n + 1).padStart(3, "0")}`), "광역장비-26", "광역인증-26", "광역운송-26"]

describe("쪽 넘김으로 이은 표의 행별 쪽 범위 (#373)", () => {
  it("이슈 재현 모양: 10~19쪽 조각(쪽마다 머리 행 되풀이) → 행 23·102·201 은 11·14·19쪽, 머리 행은 처음 쪽", () => {
    // 인쇄본과 같은 쪽별 행 수: 10~18쪽 22행, 19쪽 5행
    const perPage = [22, 22, 22, 22, 22, 22, 22, 22, 22, 5]
    let k = 0
    const blocks = perPage.map((n, i) => {
      const anchors: Array<[number, number, string]> = [[0, 0, "항목"], [0, 1, "행 식별자"]]
      for (let r = 1; r <= n; r++, k++) anchors.push([r, 0, `품목 ${k}`], [r, 1, IDS[k]])
      return clip(grid(n + 1, 2, anchors), 10 + i)
    })
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    const t = blocks[0].table!
    assert.equal(t.rows, 204)
    attachRowPages(blocks, "measured")
    const rp = t.rowPages!
    assert.equal(rp.length, 204)
    const at = (id: string) => t.cells.findIndex(row => row.at(-1)!.text === id)
    assert.deepEqual(["광역비교-021", "광역비교-100", "광역장비-26"].map(id => [at(id), span(rp[at(id)])]),
      [[23, "11-11:measured"], [102, "14-14:measured"], [201, "19-19:measured"]])
    // 머리 행은 한 번, 처음 나온 쪽(되풀이 머리 행은 논리 행이 아니다)
    assert.equal(span(rp[0]), "10-10:measured")
    assert.equal(t.cells.filter(row => row[1].text === "행 식별자").length, 1)
    // 블록 pageNumber 는 시작 쪽 그대로
    assert.equal(blocks[0].pageNumber, 10)
    // 쪽별 마크다운에서 행 식별자가 실린 쪽과 같다
    const pages = blocksToPages(splitPageTables(blocks))!
    for (let r = 1; r < t.rows; r++) {
      const id = t.cells[r][1].text
      assert.deepEqual(pages.filter(p => p.markdown.includes(`| ${id} |`)).map(p => p.pageNumber), [rp[r].start], id)
    }
  })

  // 반복 머리 행 + 본문 행, 선 격자 표 (pdf-table-pages 와 같은 합성 좌표)
  const lines = (cell: IRCell, spec: Array<[number, number, number]>): void =>
    recordCellLines(cell, spec.map(([l, r, y]) => ({ x: l, y, w: r - l, fontSize: 10, h: 10 })))
  /** 2×2 조각: 앞 쪽(1쪽)은 칸 글이 쪽 바닥까지, 뒤 쪽은 쪽 첫머리부터 */
  const part = (page: number, name: string, body: string): IRBlock => {
    const t = grid(2, 2, [[0, 0, "현행"], [0, 1, "개정안"], [1, 0, name], [1, 1, body]])
    TABLE_COLXS.set(t, [50, 250, 500])
    const first = page === 1
    lines(t.cells[1][0], first ? [[60, 180, 100], [60, 180, 80]] : [[60, 180, 700], [60, 180, 680]])
    lines(t.cells[1][1], first ? [[260, 490, 100], [260, 490, 80]] : [[260, 490, 700], [260, 400, 680]])
    return tableBlock(t, page)
  }

  it("한 행 글이 두 쪽에 걸치면 start < end, 쪽별 마크다운은 두 조각", () => {
    const blocks = [part(1, "현행 조문 내용", "기관이 지원하는"), part(2, "현행 조문 내용", "사업의 세부 내용을 검토한다.")]
    mergeCrossPageTables(blocks)
    assert.equal(blocks[0].table!.rows, 2)
    attachRowPages(blocks, "measured")
    assert.deepEqual(blocks[0].table!.rowPages!.map(span), ["1-1:measured", "1-2:measured"])
    assert.deepEqual(splitPageTables(blocks).map(b => b.pageNumber), [1, 2])
  })

  it("세 쪽에 걸친 칸 이어짐(쪽을 넘은 1칸 조각)은 그 행 1~3쪽", () => {
    const prev = grid(2, 1, [[0, 0, "비고"], [1, 0, "1. 1쪽 글"]])
    const p2 = grid(1, 1, [[0, 0, "2. 2쪽 글"]]), p3 = grid(1, 1, [[0, 0, "3. 3쪽 글"]])
    for (const t of [prev, p2, p3]) CLIP_TABLES.add(t)
    for (const t of [p2, p3]) CONT_PARTS.set(t, { x1: 50, x2: 500 })
    const blocks = [tableBlock(prev, 1), tableBlock(p2, 2), tableBlock(p3, 3)]
    mergeContinuedCells(blocks)
    assert.equal(blocks.length, 1)
    attachRowPages(blocks, "measured")
    assert.deepEqual(blocks[0].table!.rowPages!.map(span), ["1-1:measured", "1-3:measured"])
  })

  it("쪼갠 행 다음 쪽 행은 제 쪽 (두 쪽 경계에서 앞 행만 걸친다)", () => {
    const mk = (page: number, b: string): IRBlock => {
      const t = grid(2, 2, [[0, 0, "현행"], [0, 1, "개정안"], [1, 0, "현행 조문 내용"], [1, 1, b]])
      TABLE_COLXS.set(t, [50, 250, 500])
      lines(t.cells[1][0], [[60, 180, page === 1 ? 100 : 700], [60, 180, page === 1 ? 80 : 680]])
      lines(t.cells[1][1], [[260, 490, page === 1 ? 100 : 700], [260, 490, page === 1 ? 80 : 680]])
      return tableBlock(t, page)
    }
    const blocks = [mk(1, "기관이 지원하는"), mk(2, "사업의 세부 내용과"), mk(3, "그 밖의 사항을 검토한다.")]
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    attachRowPages(blocks, "measured")
    assert.deepEqual(blocks[0].table!.rowPages!.map(span), ["1-1:measured", "1-2:measured", "3-3:measured"])
  })

  it("같은 글의 두 행이 1·2쪽에 따로 있으면 행마다 제 쪽", () => {
    const blocks = [
      clip(grid(3, 2, [[0, 0, "항목"], [0, 1, "한도"], [1, 0, "운송"], [1, 1, "5"], [2, 0, "장비"], [2, 1, "10"]]), 1),
      clip(grid(2, 2, [[0, 0, "항목"], [0, 1, "한도"], [1, 0, "장비"], [1, 1, "10"]]), 2),
    ]
    mergeCrossPageTables(blocks)
    assert.deepEqual(blocks[0].table!.cells.map(row => row[0].text), ["항목", "운송", "장비", "장비"])
    attachRowPages(blocks, "measured")
    assert.deepEqual(blocks[0].table!.rowPages!.map(span), ["1-1:measured", "1-1:measured", "1-1:measured", "2-2:measured"])
  })

  it("열 짜임이 다른 조각을 합집합 격자로 이어도 행마다 제 쪽", () => {
    const H = new Map([[1, 842], [2, 842], [3, 842]])
    const at = (t: IRTable, xs: number[], page: number): IRBlock =>
      ({ ...clip(t, page, xs), bbox: { page, x: xs[0], y: 60, width: xs.at(-1)! - xs[0], height: 720 } })
    const blocks = [
      at(grid(2, 3, [[0, 0, "항목"], [0, 1, "한도", 2], [1, 0, "장비"], [1, 1, "10"], [1, 2, "비고"]]), [50, 250, 400, 500], 1),
      at(grid(2, 2, [[0, 0, "항목"], [0, 1, "한도"], [1, 0, "운송"], [1, 1, "20"]]), [50, 250, 500], 2),
      at(grid(2, 2, [[0, 0, "항목"], [0, 1, "한도"], [1, 0, "보관"], [1, 1, "30"]]), [50, 250, 500], 3),
    ]
    mergeCrossPageTables(blocks, H)
    assert.equal(blocks[0].table!.rows, 4)
    attachRowPages(blocks, "measured")
    assert.deepEqual(blocks[0].table!.rowPages!.map(span), ["1-1:measured", "1-1:measured", "2-2:measured", "3-3:measured"])
  })

  it("틀 풀기가 이은 표를 띠로 나눠 새 표로 짜도 띠 표 행마다 제 쪽", () => {
    const FULL = { t: true, b: true, l: true, r: true }, NONE = { t: false, b: false, l: false, r: false }
    const mk = (page: number, rows: string[][]): IRBlock => {
      const t = grid(rows.length, 2, rows.flatMap((row, r) => row.length === 1 ? [[r, 0, row[0], 2] as [number, number, string, number]] : row.map((s, c) => [r, c, s] as [number, number, string])))
      rows.forEach((row, r) => { for (const c of t.cells[r]) CELL_EDGES.set(c, row.length === 1 ? NONE : FULL) })
      return clip(t, page)
    }
    const blocks = [mk(1, [["[별표 4] 설계 기준"], ["항목", "한도"], ["장비", "1"]]), mk(2, [["항목", "한도"], ["운송", "2"], ["보관", "3"]])]
    mergeCrossPageTables(blocks)
    const out = unframeLayoutTables(blocks)
    attachRowPages(out, "measured")
    const bands = out.filter(b => b.table)
    assert.deepEqual(bands.map(b => [b.pageNumber, b.table!.cells.map(row => row[0].text), b.table!.rowPages!.map(span)]),
      [[1, ["항목", "장비", "운송", "보관"], ["1-1:measured", "1-1:measured", "2-2:measured", "2-2:measured"]]])
  })
})

describe("근거 없는 행은 inferred (#373)", () => {
  it("잇기가 행 자리를 맞추지 못한 표(행 수가 앞 조각보다 적다)는 앞 조각 칸 그대로인 행만 근거가 있다", () => {
    const pt = grid(3, 1, [[0, 0, "가"], [1, 0, "나"], [2, 0, "다"]])
    const ct = grid(2, 1, [[0, 0, "라"], [1, 0, "마"]])
    // 행을 줄여 새로 짠 이은 표: 첫 행은 앞 조각 칸 그대로, 둘째 행은 새 칸
    const joined: IRTable = { rows: 2, cols: 1, cells: [[pt.cells[0][0]], [{ text: "나다라마", colSpan: 1, rowSpan: 1 }]], hasHeader: true }
    markJoinedPages(joined, tableBlock(pt, 1), tableBlock(ct, 2))
    assert.deepEqual(tableRowRanges(joined, 1, "measured")!.map(span), ["1-1:measured", "1-1:inferred"])
  })

  it("짐작한 쪽을 물려받은 칸은 다음 잇기에서도 inferred", () => {
    // 2·3쪽 조각이 행 자리를 못 맞춘 채 이어진 표 → 1쪽 조각과 이으면 1쪽 행만 measured
    const p2 = grid(2, 1, [[0, 0, "둘"], [1, 0, "셋"]]), p3 = grid(1, 1, [[0, 0, "넷"]])
    const mid: IRTable = { rows: 1, cols: 1, cells: [[{ text: "둘셋넷", colSpan: 1, rowSpan: 1 }]], hasHeader: false }
    markJoinedPages(mid, tableBlock(p2, 2), tableBlock(p3, 3))
    const p1 = grid(1, 1, [[0, 0, "하나"]])
    const all: IRTable = { rows: 2, cols: 1, cells: [[p1.cells[0][0]], [mid.cells[0][0]]], hasHeader: false }
    markJoinedPages(all, tableBlock(p1, 1), tableBlock(mid, 2))
    assert.deepEqual(tableRowRanges(all, 1, "measured")!.map(span), ["1-1:measured", "2-2:inferred"])
  })

  it("칸이 모두 윗행 세로 병합에 덮인 행은 여러 쪽 표에서 inferred, 한 쪽 표에서는 그 쪽", () => {
    const shape = () => grid(3, 1, [[0, 0, "앞 쪽"], [1, 0, "뒤 쪽 두 행 칸", 1, 2]])
    const multi = shape()
    CELL_PAGES.set(multi.cells[1][0], 2)
    assert.deepEqual(tableRowRanges(multi, 1, "measured")!.map(span), ["1-1:measured", "2-2:measured", "2-2:inferred"])
    assert.deepEqual(tableRowRanges(shape(), 5, "measured")!.map(span), ["5-5:measured", "5-5:measured", "5-5:measured"])
  })

  it("행의 칸 하나라도 짐작 표시가 있으면(쪼갠 꼬리 쪽을 짐작한 칸 등) 그 행은 inferred", () => {
    const t = grid(2, 2, [[0, 0, "가"], [0, 1, "나"], [1, 0, "다"], [1, 1, "라"]])
    CELL_PAGES.set(t.cells[1][0], 2)
    CELL_PAGES.set(t.cells[1][1], 2)
    PAGE_GUESSES.add(t.cells[1][1])
    assert.deepEqual(tableRowRanges(t, 1, "measured")!.map(span), ["1-1:measured", "2-2:inferred"])
  })

  it("표 블록 쪽을 모르면 달지 않는다", () => {
    const blocks: IRBlock[] = [{ type: "table", table: grid(1, 1, [[0, 0, "가"]]) }]
    attachRowPages(blocks, "measured")
    assert.equal(blocks[0].table!.rowPages, undefined)
  })

  it("조판 쪽을 확인하지 못한 쪽(PAGE_BOUNDARY_APPROXIMATE)부터 시작하는 표는 모두 inferred", () => {
    const blocks = [tableBlock(grid(1, 1, [[0, 0, "가"]]), 2), tableBlock(grid(1, 1, [[0, 0, "나"]]), 5)]
    attachRowPages(blocks, "layout", [{ code: "PAGE_BOUNDARY_APPROXIMATE", page: 4, message: "" }])
    assert.deepEqual(blocks.map(b => b.table!.rowPages!.map(span)), [["2-2:layout"], ["5-5:inferred"]])
  })
})

describe("쪽별 마크다운은 행이 놓인 쪽을 따른다 (#373)", () => {
  it("모든 행이 블록 쪽이 아닌 한 쪽에 놓인 표는 그 쪽 항목에 (행별 쪽 범위와 같은 쪽)", () => {
    // HWP·HWPX: 같은 문단의 앞 표가 쪽을 넘겨, 뒤 표는 문단 쪽(2쪽)이 아니라 3쪽에서 시작한다
    const t = grid(2, 2, [[0, 0, "의료기기코드"], [0, 1, "18-0902"], [1, 0, "장비명"], [1, 1, "마취기"]])
    for (const row of t.cells) for (const c of row) CELL_PAGES.set(c, 3)
    const b = tableBlock(t, 2)
    assert.deepEqual(splitPageTables([b]).map(x => x.pageNumber), [3])
    assert.equal(blocksToPages(splitPageTables([b]))!.find(p => p.markdown.includes("18-0902"))!.pageNumber, 3)
    assert.deepEqual(tableRowRanges(t, 2, "layout")!.map(span), ["3-3:layout", "3-3:layout"])
    // 문서 블록은 그대로
    assert.equal(b.pageNumber, 2)
  })

  // 한컴 2024 인쇄본(rhwp 저장소 pdf/issue2439, 10쪽)은 의료기기코드 표 9개가 1~9쪽에 하나씩이다. 이 문서의 조판 캐시는 본문 표 높이를
  // 담지 않아(표 바로 뒤 문단이 표 위쪽에 저장) 프리패스가 표 행 높이로 다시 흘린다: 경고 없이 행별 쪽 범위와 쪽별 마크다운이 인쇄본 쪽
  const ISSUE2439 = fileURLToPath(new URL("../bench/corpus/rhwp/issue2439/issue2439_repeat_table_overlap.hwp", import.meta.url))
  it("issue2439 반복 점검표: 다시 흘린 쪽, 행별 쪽 범위는 layout, 쪽별 마크다운과 같은 쪽", { skip: !existsSync(ISSUE2439) }, async () => {
    const r = await parse(readFileSync(ISSUE2439), { rowPages: true })
    assert.ok(r.success)
    if (!r.success) return
    assert.deepEqual(r.warnings?.filter(w => w.code === "PAGE_BOUNDARY_APPROXIMATE").map(w => w.page) ?? [], [])
    const starts: number[] = []
    for (const b of r.blocks) {
      const code = b.table?.cells[0]?.[0]?.text === "의료기기코드" ? b.table.cells[0][1].text : undefined
      if (!code) continue
      const x = b.table!.rowPages![0]
      assert.equal(x.source, "layout", code)
      starts.push(x.start)
      assert.deepEqual(r.pages!.filter(p => p.markdown.includes(`| ${code} |`)).map(p => p.pageNumber), [x.start], code)
    }
    assert.deepEqual(starts, [1, 2, 3, 4, 5, 6, 7, 8, 9])
  })
})

describe("rowPages 옵션 (#373)", () => {
  // 머리 행을 쪽마다 되풀이하는 3쪽 선 격자 표
  const head = cells(["사업명", "담당 부서", "예산액"])
  const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => cells([`단위 사업 ${from + i}`, "총무과", String(1000 + from + i)]))
  const pdf = () => makePdf([
    { content: text(60, 800, "부서별 사업 예산", 13) + pdfGrid(60, 785, [160, 80, 70], [head, ...rows(1, 30)])[0] + text(295, 30, "1") },
    { content: pdfGrid(60, 800, [160, 80, 70], [head, ...rows(31, 31)])[0] + text(295, 30, "2") },
    { content: pdfGrid(60, 800, [160, 80, 70], [head, ...rows(62, 5)])[0] + text(295, 30, "3") },
  ])

  it("PDF: 켜면 표 행마다 쪽 범위, 마크다운·쪽별 마크다운은 그대로", async () => {
    const on = await parse(pdf(), { ocr: false, rowPages: true })
    const off = await parse(pdf(), { ocr: false })
    assert.ok(on.success && off.success)
    if (!on.success || !off.success) return
    const t = on.blocks.find(b => b.table)!.table!
    assert.equal(t.rows, 67)
    assert.equal(t.rowPages!.length, 67)
    const page = (name: string) => t.rowPages![t.cells.findIndex(row => row[0].text === name)]
    assert.deepEqual([page("사업명"), page("단위 사업 30"), page("단위 사업 31"), page("단위 사업 66")].map(span),
      ["1-1:measured", "1-1:measured", "2-2:measured", "3-3:measured"])
    assert.equal(on.markdown, off.markdown)
    assert.deepEqual(on.pages, off.pages)
  })

  it("끄면(기본·false) 결과에 rowPages 가 없고 출력이 같다", async () => {
    const def = await parse(pdf(), { ocr: false })
    const off = await parse(pdf(), { ocr: false, rowPages: false })
    assert.ok(def.success && off.success)
    if (!def.success || !off.success) return
    assert.ok(def.blocks.every(b => !b.table || !("rowPages" in b.table)))
    assert.equal(JSON.stringify(off), JSON.stringify(def))
  })
})
