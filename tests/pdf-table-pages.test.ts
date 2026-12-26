/**
 * 쪽 넘김으로 이은 표의 쪽 귀속 (#136 후속) — 이은 표는 첫 쪽 블록 하나라 JSON pages 에서 뒤 쪽 행이 앞 쪽 항목에 실리고, 쪽 내용이
 * 표뿐이면 그 쪽 항목이 빠졌다(조세특례제한법 시행령 [별표 7의2] 11쪽 표 → pages 1개). 문서 마크다운은 이은 그대로, pages 만 쪽마다 가른다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToPages } from "../src/page-markdown.js"
import { blocksToMarkdown } from "../src/table/builder.js"
import { mergeCrossPageTables } from "../src/pdf/table-parts.js"
import { mergeContinuedCells } from "../src/pdf/cell-continuation.js"
import { splitPageTables } from "../src/pdf/table-pages.js"
import { trimTrailingEmptyTableCols } from "../src/pdf/table-trim.js"
import { joinLatinCellWraps } from "../src/pdf/text-clean.js"
import { CLIP_TABLES, CONT_PARTS, TABLE_COLXS, recordCellLines } from "../src/pdf/table-meta.js"
import { CELL_EDGES, CELL_PAGES, unframeLayoutTables } from "../src/table/layout-frames.js"
import type { IRBlock, IRCell, IRTable } from "../src/types.js"

function grid(rows: number, cols: number, anchors: Array<[number, number, string, number?, number?]>): IRTable {
  const cells: IRCell[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ text: "", colSpan: 1, rowSpan: 1 })))
  for (const [r, c, text, cs = 1, rs = 1] of anchors) cells[r][c] = { text, colSpan: cs, rowSpan: rs }
  return { rows, cols, cells, hasHeader: rows > 1 }
}

function lines(cell: IRCell, spec: Array<[number, number, number]>): void {
  recordCellLines(cell, spec.map(([l, r, y]) => ({ x: l, y, w: r - l, fontSize: 10, h: 10 })))
}

const tableBlock = (table: IRTable, page: number): IRBlock =>
  ({ type: "table", table, pageNumber: page, bbox: { page, x: 50, y: 70, width: 450, height: 630 } })

/** 표 블록 → [쪽, 행마다 칸 글] */
const view = (blocks: IRBlock[]): Array<[number | undefined, string[][]]> =>
  blocks.map(b => [b.pageNumber, b.table!.cells.map(row => row.map(c => c.text))])

describe("쪽별 사영에서 이은 표 가르기", () => {
  // 반복 머리행 + 본문 행 — 선 격자 표 (pdf-cross-page-rows 와 같은 합성 좌표)
  const blocksOf = (a: string, b: string, nameA = "현행 조문 내용", nameB = "현행 조문 내용"): IRBlock[] => {
    const prev = grid(2, 2, [[0, 0, "현행"], [0, 1, "개정안"], [1, 0, nameA], [1, 1, a]])
    const curr = grid(2, 2, [[0, 0, "현행"], [0, 1, "개정안"], [1, 0, nameB], [1, 1, b]])
    for (const t of [prev, curr]) TABLE_COLXS.set(t, [50, 250, 500])
    lines(prev.cells[1][0], nameA === nameB ? [[60, 180, 100], [60, 180, 80]] : [[60, 130, 80]])
    lines(prev.cells[1][1], [[260, 490, 100], [260, 490, 80]])
    lines(curr.cells[1][0], nameA === nameB ? [[60, 180, 700], [60, 180, 680]] : [[60, 130, 700]])
    lines(curr.cells[1][1], [[260, 490, 700], [260, 400, 680]])
    return [tableBlock(prev, 1), tableBlock(curr, 2)]
  }

  it("반복 머리 행은 문서에 한 번, 쪽별 마크다운에는 원래 있던 쪽마다 한 번 남긴다 (#370)", () => {
    const blocks = [10, 11, 12].map(page => {
      const t = grid(3, 2, [[0, 0, "항목"], [0, 1, "한도"], [1, 0, "장비"], [1, 1, String(page)], [2, 0, "운송"], [2, 1, "5"]])
      TABLE_COLXS.set(t, [50, 250, 500])
      CLIP_TABLES.add(t)
      return tableBlock(t, page)
    })
    const original = blocksToPages(blocks)
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].table!.rows, 7)
    const document = blocksToMarkdown(blocks)
    assert.equal(document.match(/항목/g)?.length, 1)
    assert.deepEqual(blocksToPages(splitPageTables(blocks)), original)
    assert.equal(blocksToMarkdown(blocks), document)
  })

  it("클립 표에서 머리가 없는 쪽에는 앞 쪽 머리나 제목을 덧붙이지 않는다", () => {
    const first = grid(3, 2, [[0, 0, "지원 내역", 2], [1, 0, "항목"], [1, 1, "금액"], [2, 0, "장비"], [2, 1, "10"]])
    const next = grid(2, 2, [[0, 0, "항목"], [0, 1, "금액"], [1, 0, "시험"], [1, 1, "20"]])
    const last = grid(2, 2, [[0, 0, "운송"], [0, 1, "30"], [1, 0, "보관"], [1, 1, "40"]])
    const blocks = [first, next, last].map((t, i) => {
      TABLE_COLXS.set(t, [50, 250, 500])
      CLIP_TABLES.add(t)
      return tableBlock(t, i + 1)
    })
    const original = view(blocks)
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    assert.deepEqual(view(splitPageTables(blocks)), original)
  })

  it("세로 병합된 두 줄 머리를 원래 모양으로 돌려놓는다", () => {
    const blocks = [1, 2].map(page => tableBlock(grid(3, 3, [
      [0, 0, "항목", 1, 2], [0, 1, "한도", 2], [1, 1, "일반"], [1, 2, "특별"],
      [2, 0, "사업 " + page], [2, 1, "10"], [2, 2, "20"],
    ]), page))
    const original = blocksToPages(blocks)
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].table!.rows, 4)
    assert.deepEqual(blocksToPages(splitPageTables(blocks)), original)
  })

  it("쪽마다 되풀이된 머리 행의 칸은 머리 칸이다 — 문서 표와 쪽별 표 모두", () => {
    // 첫 행 셋째 칸은 글 없는 칸이다 — 되풀이된 행의 칸이면 글이 없어도 머리 칸이다
    const blocks = [1, 2, 3].map(page => tableBlock(grid(4, 3, [
      [0, 0, "항목", 1, 2], [0, 1, "한도"], [1, 1, "일반"], [1, 2, "특별"],
      [2, 0, "사업 " + page], [2, 1, "10"], [2, 2, "20"], [3, 0, "운송 " + page], [3, 1, "1"], [3, 2, "2"],
    ]), page))
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    const headerRows = (t: IRTable): boolean[] => t.cells.map(row => row.some(cell => cell.isHeader))
    assert.deepEqual(headerRows(blocks[0].table!), [true, true, false, false, false, false, false, false])
    const gfm = { tableFormat: "gfm" } as const
    const marker = '<!-- <table id="t1" header_rows="2" /> -->\n| 항목 | 한도 |  |'
    assert.ok(blocksToMarkdown(blocks, gfm).startsWith(marker))
    const pages = splitPageTables(blocks)
    assert.deepEqual(pages.map(b => headerRows(b.table!)), [1, 2, 3].map(() => [true, true, false, false]))
    for (const page of blocksToPages(pages, bs => blocksToMarkdown(bs, gfm))!) assert.ok(page.markdown.startsWith(marker), page.markdown)
  })

  it("제목 행 아래에서 되풀이된 머리 행 — 그 행의 칸만 머리 칸이고 표 맨 위가 아니라 표지는 없다", () => {
    const first = grid(3, 2, [[0, 0, "지원 내역", 2], [1, 0, "항목"], [1, 1, "금액"], [2, 0, "장비"], [2, 1, "10"]])
    const next = grid(2, 2, [[0, 0, "항목"], [0, 1, "금액"], [1, 0, "시험"], [1, 1, "20"]])
    const blocks = [first, next].map((t, i) => {
      TABLE_COLXS.set(t, [50, 250, 500])
      CLIP_TABLES.add(t)
      return tableBlock(t, i + 1)
    })
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    assert.deepEqual(blocks[0].table!.cells.map(row => row.some(cell => cell.isHeader)), [false, true, false, false])
    assert.ok(!blocksToMarkdown(blocks, { tableFormat: "gfm" }).includes("header_rows"))
  })

  it("머리 행과 글이 같은 행이 그 위에 있어도 되풀이된 자리의 행을 표시한다", () => {
    // 첫 행은 머리 행과 글이 같지만 칸 자리가 다르다 — 뒤 쪽에서 되풀이된 것은 둘째 행이다
    const first = grid(3, 3, [[0, 1, "항목"], [0, 2, "금액"], [1, 0, "항목"], [1, 1, "금액"], [2, 0, "장비"], [2, 1, "10"]])
    const next = grid(2, 3, [[0, 0, "항목"], [0, 1, "금액"], [1, 0, "시험"], [1, 1, "20"]])
    const blocks = [first, next].map((t, i) => {
      TABLE_COLXS.set(t, [50, 200, 350, 500])
      CLIP_TABLES.add(t)
      return tableBlock(t, i + 1)
    })
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    assert.deepEqual(blocks[0].table!.cells.map(row => row.some(cell => cell.isHeader)), [false, true, false, false])
  })

  it("머리 행이 되풀이되지 않은 쪽 넘김 표에는 머리 칸이 없다", () => {
    const blocks = [1, 2].map(page => {
      const t = grid(2, 2, [[0, 0, "장비 " + page], [0, 1, "10"], [1, 0, "운송 " + page], [1, 1, "5"]])
      TABLE_COLXS.set(t, [50, 250, 500])
      CLIP_TABLES.add(t)
      return tableBlock(t, page)
    })
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    assert.ok(blocks[0].table!.cells.every(row => row.every(cell => !cell.isHeader)))
  })

  it("돌려놓은 머리 행은 문서 머리 행과 같은 정리를 거친 모양이다 (후행 빈 열 자르기·라틴 줄 잇기)", () => {
    // 셋째 열은 모든 쪽에서 비어 잘리고, "Unit⏎price" 는 문서 머리 행에서 한 줄로 이어진다
    const blocks = [10, 11].map(page => {
      const t = grid(3, 3, [[0, 0, "Unit\nprice"], [0, 1, "한도", 2], [1, 0, "장비"], [1, 1, String(page)], [2, 0, "운송"], [2, 1, "5"]])
      TABLE_COLXS.set(t, [50, 250, 400, 500])
      CLIP_TABLES.add(t)
      return tableBlock(t, page)
    })
    mergeCrossPageTables(blocks)
    trimTrailingEmptyTableCols(blocks)
    joinLatinCellWraps(blocks)
    const pages = blocksToPages(splitPageTables(blocks))!
    assert.deepEqual(pages.map(p => p.markdown.split("\n").slice(0, 2).join("\n")), [10, 11].map(() => "| Unit price | 한도 |\n| --- | --- |"))
  })

  it("앞 조각과 열 짜임이 달라 합집합 격자로 이은 표도 뒤 쪽마다 머리 행을 돌려놓는다", () => {
    const H = new Map([[1, 842], [2, 842], [3, 842]])
    const clip = (t: IRTable, xs: number[], page: number): IRBlock => {
      TABLE_COLXS.set(t, xs)
      CLIP_TABLES.add(t)
      return { type: "table", table: t, pageNumber: page, bbox: { page, x: xs[0], y: 60, width: xs.at(-1)! - xs[0], height: 720 } }
    }
    // 첫 쪽 본문에만 열 경계(400)가 하나 더 있다
    const blocks = [
      clip(grid(2, 3, [[0, 0, "항목"], [0, 1, "한도", 2], [1, 0, "장비"], [1, 1, "10"], [1, 2, "비고"]]), [50, 250, 400, 500], 1),
      clip(grid(2, 2, [[0, 0, "항목"], [0, 1, "한도"], [1, 0, "운송"], [1, 1, "20"]]), [50, 250, 500], 2),
      clip(grid(2, 2, [[0, 0, "항목"], [0, 1, "한도"], [1, 0, "보관"], [1, 1, "30"]]), [50, 250, 500], 3),
    ]
    mergeCrossPageTables(blocks, H)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].table!.rows, 4)
    const pages = blocksToPages(splitPageTables(blocks))!
    assert.deepEqual(pages.map(p => p.markdown.match(/항목/g)?.length), [1, 1, 1])
    assert.deepEqual(pages.map(p => p.markdown.indexOf("항목") < p.markdown.indexOf(["장비", "운송", "보관"][p.pageNumber - 1])), [true, true, true])
  })

  it("틀 풀기가 이은 표를 새 표로 짜도(선 밖 빈 열 접기) 뒤 쪽 머리 행을 돌려놓는다", () => {
    const FULL = { t: true, b: true, l: true, r: true }, NONE = { t: false, b: false, l: false, r: false }
    const blocks = [1, 2].map(page => {
      // 첫 열은 선 밖 빈 들여쓰기 칸 — 틀 풀기가 접어 2열 새 표가 된다
      const t = grid(2, 3, [[0, 1, "항목"], [0, 2, "한도"], [1, 1, "사업 " + page], [1, 2, String(page * 10)]])
      for (const row of t.cells) row.forEach((c, k) => CELL_EDGES.set(c, k ? FULL : NONE))
      TABLE_COLXS.set(t, [30, 50, 250, 500])
      CLIP_TABLES.add(t)
      return tableBlock(t, page)
    })
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    const merged = blocks[0].table!
    const out = unframeLayoutTables(blocks)
    assert.notEqual(out[0].table, merged)
    assert.equal(out[0].table!.cols, 2)
    assert.deepEqual(view(splitPageTables(out)), [
      [1, [["항목", "한도"], ["사업 1", "10"]]],
      [2, [["항목", "한도"], ["사업 2", "20"]]],
    ])
  })

  it("뒤 쪽 항목에는 되풀이 머리 행과 뒤 쪽 본문만 남긴다", () => {
    const blocks = blocksOf("기관이 지원한다.", "사업을 검토한다.", "가. 첫 기관", "나. 둘째 기관")
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].table!.rows, 3)
    assert.deepEqual(view(splitPageTables(blocks)), [
      [1, [["현행", "개정안"], ["가. 첫 기관", "기관이 지원한다."]]],
      [2, [["현행", "개정안"], ["나. 둘째 기관", "사업을 검토한다."]]],
    ])
    // 문서 블록은 이은 그대로
    assert.equal(blocks[0].table!.rows, 3)
  })

  it("쪼개진 행은 칸 글을 쪽 경계에서 갈라 뒤 쪽 몫을 뒤 쪽 행으로", () => {
    const blocks = blocksOf("기관이 지원하는", "사업의 세부 내용을 검토한다.")
    mergeCrossPageTables(blocks)
    assert.equal(blocks[0].table!.rows, 2)
    const split = splitPageTables(blocks)
    assert.deepEqual(split.map(b => b.pageNumber), [1, 2])
    assert.equal(split[0].table!.cells[1][1].text, "기관이 지원하는")
    assert.deepEqual(split[1].table!.cells.map(row => row[1].text), ["개정안", "사업의 세부 내용을 검토한다."])
  })

  it("칸 이어짐(쪽을 넘은 1칸 조각)도 칸 안 블록의 쪽으로 가른다", () => {
    const prev = grid(2, 1, [[0, 0, "비고"], [1, 0, "1. 앞 쪽 글"]])
    const part = grid(1, 1, [[0, 0, "2. 뒤 쪽 글"]])
    for (const t of [prev, part]) CLIP_TABLES.add(t)
    CONT_PARTS.set(part, { x1: 50, x2: 500 })
    const blocks = [tableBlock(prev, 1), tableBlock(part, 2)]
    mergeContinuedCells(blocks)
    assert.equal(blocks.length, 1)
    assert.deepEqual(view(splitPageTables(blocks)), [
      [1, [["비고"], ["1. 앞 쪽 글"]]],
      [2, [["2. 뒤 쪽 글"]]],
    ])
  })

  it("세 쪽에 걸친 칸 이어짐은 가운데 쪽도 제 항목에", () => {
    const prev = grid(2, 1, [[0, 0, "비고"], [1, 0, "1. 1쪽 글"]])
    const p2 = grid(1, 1, [[0, 0, "2. 2쪽 글"]]), p3 = grid(1, 1, [[0, 0, "3. 3쪽 글"]])
    for (const t of [prev, p2, p3]) CLIP_TABLES.add(t)
    for (const t of [p2, p3]) CONT_PARTS.set(t, { x1: 50, x2: 500 })
    const blocks = [tableBlock(prev, 1), tableBlock(p2, 2), tableBlock(p3, 3)]
    mergeContinuedCells(blocks)
    assert.equal(blocks.length, 1)
    assert.deepEqual(view(splitPageTables(blocks)), [
      [1, [["비고"], ["1. 1쪽 글"]]],
      [2, [["2. 2쪽 글"]]],
      [3, [["3. 3쪽 글"]]],
    ])
  })

  it("되풀이 머리 행만 빠진 잇기는 앞 쪽 칸 글을 가르지 않는다 (머리 글이 칸 글 안에 있어도)", () => {
    const blocks = blocksOf("기관이 개정안을 지원한다.", "사업을 검토한다.", "가. 첫 기관", "나. 둘째 기관")
    mergeCrossPageTables(blocks)
    assert.deepEqual(view(splitPageTables(blocks)), [
      [1, [["현행", "개정안"], ["가. 첫 기관", "기관이 개정안을 지원한다."]]],
      [2, [["현행", "개정안"], ["나. 둘째 기관", "사업을 검토한다."]]],
    ])
  })

  it("세 쪽에 걸친 쪼개진 행은 쪽마다 가른다", () => {
    const mk = (page: number, a: string, b: string): IRBlock => {
      const t = grid(2, 2, [[0, 0, "현행"], [0, 1, "개정안"], [1, 0, a], [1, 1, b]])
      TABLE_COLXS.set(t, [50, 250, 500])
      lines(t.cells[1][0], [[60, 180, page === 1 ? 100 : 700], [60, 180, page === 1 ? 80 : 680]])
      lines(t.cells[1][1], [[260, 490, page === 1 ? 100 : 700], [260, 490, page === 1 ? 80 : 680]])
      return tableBlock(t, page)
    }
    const blocks = [mk(1, "현행 조문 내용", "기관이 지원하는"), mk(2, "현행 조문 내용", "사업의 세부 내용과"), mk(3, "현행 조문 내용", "그 밖의 사항을 검토한다.")]
    mergeCrossPageTables(blocks)
    assert.equal(blocks.length, 1)
    const split = splitPageTables(blocks)
    assert.deepEqual(split.map(b => b.pageNumber), [1, 2, 3])
    assert.deepEqual(split.map(b => b.table!.cells.at(-1)![1].text), ["기관이 지원하는", "사업의 세부 내용과", "그 밖의 사항을 검토한다."])
  })

  it("쪽 경계를 넘는 세로 병합 칸은 앞 쪽 끝 행에서 자른다", () => {
    const t = grid(3, 2, [[0, 0, "구분", 1, 3], [0, 1, "첫째"], [1, 1, "둘째"], [2, 1, "셋째"]])
    CELL_PAGES.set(t.cells[2][1], 2)
    const split = splitPageTables([tableBlock(t, 1)])
    assert.deepEqual(split.map(b => [b.pageNumber, b.table!.rows]), [[1, 2], [2, 1]])
    assert.equal(split[0].table!.cells[0][0].rowSpan, 2)
    assert.equal(t.cells[0][0].rowSpan, 3) // 원 표는 그대로
  })

  it("쪽 표시가 없는 표는 그대로 둔다", () => {
    const b = tableBlock(grid(2, 2, [[0, 0, "가"], [0, 1, "나"], [1, 0, "다"], [1, 1, "라"]]), 3)
    assert.equal(splitPageTables([b])[0], b)
  })
})

describe("틀 풀기는 칸이 놓인 쪽을 따른다", () => {
  it("보이지 않는 틀에서 편 문단은 그 행 칸의 쪽", () => {
    const NONE = { t: false, b: false, l: false, r: false }
    const t = grid(2, 1, [[0, 0, "앞 쪽 문단"], [1, 0, "뒤 쪽 비고"]])
    for (const row of t.cells) for (const c of row) CELL_EDGES.set(c, NONE)
    CELL_PAGES.set(t.cells[1][0], 11)
    const out = unframeLayoutTables([{ type: "table", table: t, pageNumber: 1 }])
    assert.deepEqual(out.map(b => [b.type, b.pageNumber, b.text]), [["paragraph", 1, "앞 쪽 문단"], ["paragraph", 11, "뒤 쪽 비고"]])
  })
})

describe("띠로 나뉜 이은 표의 뒤 쪽 머리 행 (#370)", () => {
  const FULL = { t: true, b: true, l: true, r: true }, NONE = { t: false, b: false, l: false, r: false }
  // 가로선만 아래로 긋는 머리 행 — 세로선·윗선이 없어 표 띠가 아니라 글 행이 된다 (강원 정보화 계획 "서비스 | 주체 | 세부내용")
  const OPEN_HEAD = { t: false, b: true, l: false, r: false }
  type Row = { cells: string[]; edges: typeof FULL }
  const ruled = (...cells: string[]): Row => ({ cells, edges: FULL })
  const text = (s: string, edges = NONE): Row => ({ cells: [s], edges })
  const head = (...cells: string[]): Row => ({ cells, edges: OPEN_HEAD })
  /** 2열 클립 표 조각 — 글 행(칸 하나)은 두 열에 걸친다 */
  const part = (page: number, rows: Row[]): IRBlock => {
    const t = grid(rows.length, 2, rows.flatMap((row, r) =>
      row.cells.length === 1 ? [[r, 0, row.cells[0], 2] as [number, number, string, number]] : row.cells.map((s, c) => [r, c, s] as [number, number, string])))
    rows.forEach((row, r) => { for (const c of t.cells[r]) CELL_EDGES.set(c, row.edges) })
    TABLE_COLXS.set(t, [50, 250, 500])
    CLIP_TABLES.add(t)
    return tableBlock(t, page)
  }
  /** 이어 붙이고 틀을 푼 뒤 쪽별로 가른 블록 → [쪽, 문단 글 | 표 행 글] */
  const pages = (blocks: IRBlock[]): Array<[number | undefined, string | string[][]]> => {
    mergeCrossPageTables(blocks)
    assert.equal(blocks.filter(b => b.type === "table").length, 1)
    return splitPageTables(unframeLayoutTables(blocks)).map(b => [b.pageNumber, b.table ? b.table.cells.map(row => row.map(c => c.text)) : b.text!])
  }

  it("머리 행이 든 띠가 뒤 쪽으로 이어지면 그 쪽 띠 조각 앞에 머리 행 (표 위 제목 행은 글로 풀린다)", () => {
    const out = pages([
      part(1, [text("[별표 4] 설계 기준"), ruled("항목", "한도"), ruled("장비", "1")]),
      part(2, [ruled("항목", "한도"), ruled("운송", "2")]),
    ])
    assert.deepEqual(out, [
      [1, "[별표 4] 설계 기준"],
      [1, [["항목", "한도"], ["장비", "1"]]],
      [2, [["항목", "한도"], ["운송", "2"]]],
    ])
  })

  it("머리 행이 빈 여백 행으로 떨어진 따로 띠면 뒤 쪽 첫 띠 조각에 그 띠의 머리 행 (열 짜임이 같을 때)", () => {
    const out = pages([
      part(1, [ruled("항목", "한도"), text(""), ruled("장비", "1"), ruled("시험", "3")]),
      part(2, [ruled("항목", "한도"), ruled("운송", "2")]),
    ])
    assert.deepEqual(out, [
      [1, [["항목", "한도"]]],
      [1, [["장비", "1"], ["시험", "3"]]],
      [2, [["항목", "한도"], ["운송", "2"]]],
    ])
  })

  it("뒤 쪽에서도 빈 여백 행까지 되풀이해 함께 뺀 머리는 빈 행을 빼고 표 머리 행만 (재정투자 과제 표)", () => {
    // 머리 행 밑변을 긋지 않아 빈 행(칸 둘, 선 없음)이 표 띠가 아니다. 빈 행도 칸 구분자가 있어 반복 머리로 함께 빠진다
    const blank = (): Row => ({ cells: ["", ""], edges: NONE })
    const top = (...cells: string[]): Row => ({ cells, edges: { t: true, b: false, l: true, r: true } })
    const out = pages([
      part(1, [top("항목", "한도"), blank(), ruled("장비", "1"), ruled("시험", "3")]),
      part(2, [top("항목", "한도"), blank(), ruled("운송", "2")]),
    ])
    assert.deepEqual(out, [
      [1, [["항목", "한도"]]],
      [1, [["장비", "1"], ["시험", "3"]]],
      [2, [["항목", "한도"], ["운송", "2"]]],
    ])
  })

  it("문서에서 글로 풀린 머리 행은 뒤 쪽에도 같은 글로 띠 조각 앞에 놓는다 (단위 행 + 표 머리 행)", () => {
    // 두 조각 모두 단위 행으로 시작하면 새 표로 보니 첫 조각은 제목 행부터 (온실가스 배출량 표 "[표 3-26] …" / "(단위 : 천톤 CO2eq)")
    const out = pages([
      part(1, [text("[표 1] 지원 한도"), text("(단위 : 원)"), ruled("항목", "한도"), ruled("장비", "1")]),
      part(2, [text("(단위 : 원)"), ruled("항목", "한도"), ruled("운송", "2")]),
    ])
    assert.deepEqual(out, [
      [1, "[표 1] 지원 한도"],
      [1, "(단위 : 원)"],
      [1, [["항목", "한도"], ["장비", "1"]]],
      [2, "(단위 : 원)"],
      [2, [["항목", "한도"], ["운송", "2"]]],
    ])
  })

  it("가로선만 그은 머리 행(글로 풀림)도 뒤 쪽 띠 조각 앞에 같은 글로", () => {
    const out = pages([
      part(1, [head("서비스", "세부내용"), ruled("인력채용", "2020년"), ruled("특허", "2022년")]),
      part(2, [head("서비스", "세부내용"), ruled("무역투자", "2022년 3월")]),
    ])
    assert.deepEqual(out, [
      [1, "서비스 세부내용"],
      [1, [["인력채용", "2020년"], ["특허", "2022년"]]],
      [2, "서비스 세부내용"],
      [2, [["무역투자", "2022년 3월"]]],
    ])
  })

  it("뒤 쪽 첫 행이 글 행이면 머리 행을 붙일 표 조각이 없어 종전대로 둔다", () => {
    const out = pages([
      part(1, [ruled("항목", "한도"), ruled("장비", "1")]),
      part(2, [ruled("항목", "한도"), text("※ 비고 글"), ruled("운송", "2")]),
    ])
    assert.deepEqual(out, [
      [1, [["항목", "한도"], ["장비", "1"]]],
      [2, "※ 비고 글"],
      [2, [["운송", "2"]]],
    ])
  })
})
