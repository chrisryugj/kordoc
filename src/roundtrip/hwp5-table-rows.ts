/**
 * HWP 5.x 표 행 더하기·빼기 (HWPX table-rows 와 같은 몫).
 *
 * 고치기 전·뒤 행을 맞대어(alignUnits) 남는 새 행은 앞 행(없으면 첫 행)의 칸을 본떠 끼우고 — 칸 머리(LIST_HEADER) 사본에 새 문단 —
 * 남는 옛 행은 칸 레코드를 통째로 지운다. 세로로 합친 묶음 안의 행이면 편집본의 rowspan 대로 합친 칸의 행 수와 높이도 고치고,
 * 고친 뒤의 격자에 겹치거나 빈 자리가 있으면 하지 않는다. 행 주소(LIST_HEADER @10)를 최종 차례로 다시 매기고 TABLE
 * 레코드의 행 수·행별 칸 수 배열·칸 영역을 고친다(필드 자리는 HWP 5.0 명세, hwp5/to-hwpx/controls.ts tableXml 과 같다).
 * 새 문단 줄 나눔 정보는 한글이 다시 짠다. 짝지어진 행 쌍은 돌려주어 호출자가 칸 글 고치기(종전 경로)를 한다.
 */
import { alignUnits, normForMatch } from "./markdown-units.js"
import { besideBox } from "./check-box.js"
import type { NewRowCell } from "./cell-heads.js"
import { cellStarts, hiddenSpan, rowStarts, shiftZone, templateOrder, type NewRow, type Span } from "./row-order.js"
import { CELL_BR } from "../table/md-escape.js"
import { groupEnd, newParagraph, newTextRuns, NEW_TEXT_CTRL, type NewPara } from "./hwp5-cell-lines.js"
import { flagsPerChar, styledInline, trimStyled } from "./inline-edit.js"
import type { HwpCharBook } from "./hwp5-char-shape.js"
import type { ScanCell5, ScanTable5, SectionScan5 } from "./hwp5-patch.js"

const TAG_PARA_HEADER = 0x42, TAG_CTRL_HEADER = 0x47, TAG_LIST_HEADER = 0x48
const LAST = 0x80000000

/** 칸 레코드 끝(칸 머리 다음부터 그 칸 문단 묶음 끝까지) */
function cellEnd(scan: SectionScan5, cell: ScanCell5): number {
  const last = cell.paras[cell.paras.length - 1]
  return last ? groupEnd(scan, last.headerIdx) : cell.listHeaderIdx + 1
}

/** 행이 아니라 쪽·구역에 걸리는 정의(머리말·꼬리말·쪽 번호 위치·새 번호·감추기·구역). 행과 함께 지우면 문서의 다른 쪽이 바뀐다 */
const PAGE_CTRL = new Set(["head", "foot", "pgnp", "nwno", "pghd", "secd"])

export interface RowsResult { applied: number; pairs: Array<[number, number]> }

/** 새 행 칸 줄의 서식 조각 (styledInline segs·flags, 이으면 앞뒤 빈칸을 깎은 줄 글) */
export interface RowLineStyle { segs: string[]; flags: number[] }

/**
 * 행 작업. keep: 원래 행 o 를 편집본 행 e 로 유지, del: 원래 행 o 지움, add: 편집본의 새 행 e(칸마다 줄 글). styles 는 칸·줄마다 서식
 * 조각(주면 첨자·강조 조각을 그 비트의 글자 모양 구간으로 쓴다)
 */
export type RowOp = { kind: "keep"; o: number; e: number } | { kind: "del"; o: number } | { kind: "add"; e: number; lines: string[][]; styles?: Array<Array<RowLineStyle | undefined>> }

/** 본뜰 칸에서 문단 모양이 찍어 새 칸 글에서 빼야 하는 체크 상자와 머리 기호 (newRowHeads) */
export interface RowTemplate {
  /** 파서가 낸 열 수. 오른쪽 끝의 빈 열은 빠진다 */
  cols: number
  box: (row: number, col: number) => string
  heads: (row: number, col: number, cell: NewRowCell) => NewRowCell | null
}

/** 원본·편집본 행의 칸 합치기와, 편집본의 rowspan 이 맞을 때 그 행마다 칸이 시작하는 열(movedStarts) */
export interface RowSpans { orig: Span[][]; edited: Span[][]; moved: number[][] | null }

/** 행 작업을 스테이징한다. 못 하는 표·행이면 null(아무것도 바꾸지 않는다) */
export function stageRowOps(scan: SectionScan5, table: ScanTable5, ops: RowOp[], book?: HwpCharBook, template?: RowTemplate, spans?: RowSpans): number | null {
  const { rows, cols, tableIdx } = table
  if (!scan.safe || tableIdx < 0 || !ops.some(op => op.kind !== "keep")) return null
  const records = scan.records
  const td = records[tableIdx].data
  // 행별 칸 수 뒤: 테두리 번호, 영역 수, 영역마다 시작 행·열·끝 행·열·테두리 번호 (tableZones 와 같다)
  const zonesAt = 18 + rows * 2 + 4
  if (td.length < zonesAt || td.length < zonesAt + td.readUInt16LE(zonesAt - 2) * 10) return null
  // 칸 → 행·열·합치기. 높이가 음수로 적힌 파일이 있다
  const info = [...table.cells.values()].map(cell => {
    const lh = records[cell.listHeaderIdx].data
    return { cell, row: lh.readUInt16LE(10), col: lh.readUInt16LE(8), cs: lh.readUInt16LE(12), rs: lh.readUInt16LE(14), height: lh.length < 24 ? 0 : lh.readInt32LE(20) }
  })
  if (!info.length || info.some(x => !x.cell.paras.length || x.row >= rows)) return null
  const byRow = Array.from({ length: rows }, (): typeof info => [])
  for (const x of info.sort((a, b) => a.row - b.row || a.col - b.col)) byRow[x.row].push(x)
  const rowCells = (r: number) => byRow[r]
  const shownCols = template?.cols ?? cols
  /** 새 행 e 의 칸마다 합친 열·행 수 */
  const made = (op: { e: number; lines: string[][] }): Span[] => spans?.edited[op.e] ?? op.lines.map(() => ({ colSpan: 1, rowSpan: 1 }))
  /** 행 r 을 새 행으로 본뜰 수 있는가: 파서가 낸 칸의 자리와 합친 폭이 새 행과 같다 */
  const fits = (r: number, row: Span[], starts: number[]): boolean => {
    const shown = rowCells(r).filter(x => x.col < shownCols)
    return shown.length === row.length && shown.length > 0 && shown.every((x, i) => x.col === starts[i] && Math.min(x.cs, shownCols - x.col) === row[i].colSpan)
  }
  /** 행 r 의 컨트롤(그림·안쪽 표·필드·쪽 정의) 이름 */
  const ctrlsOf: string[][] = []
  const ctrls = (r: number) => ctrlsOf[r] ??= rowCells(r).flatMap(x => records.slice(x.cell.listHeaderIdx, cellEnd(scan, x.cell))
    .flatMap(rec => rec.tagId === TAG_CTRL_HEADER && rec.data.length >= 4 ? [String.fromCharCode(...[...rec.data.subarray(0, 4)].reverse())] : []))
  const allRows = Array.from({ length: rows }, (_, r) => r)
  // 확인 — 지우는 행·본뜨는 행
  let prev = -1
  const newRows: NewRow[] = [], rowSpanOf = new Map<ScanCell5, number>()
  const tpls: Array<number | null> = []
  for (const op of ops) {
    if (op.kind === "keep") {
      if (spans?.moved) for (const x of rowCells(op.o)) {
        const c = spans.moved[op.e].indexOf(x.col), by = c < 0 ? 0 : spans.edited[op.e][c].rowSpan - spans.orig[op.o][c].rowSpan
        if (by) rowSpanOf.set(x.cell, x.rs + by)
      }
      prev = op.o; tpls.push(null); newRows.push({ orig: op.o }); continue
    }
    if (op.kind === "del") { if (ctrls(op.o).some(id => PAGE_CTRL.has(id))) return null; prev = op.o; tpls.push(null); continue }
    const row = made(op), starts = rowStarts(spans?.moved ?? null, op.e, row)
    const order = templateOrder(prev + 1, allRows), able = (r: number) => fits(r, row, starts)
    // 세로 합치기까지 같은 행이 먼저다: 묶음의 첫 행은 첫 행을, 안쪽 행은 안쪽 행을 본뜬다
    // 새 행은 글만 본뜨므로, 그림이나 안쪽 표가 든 행은 다른 행이 없을 때만 본뜬다
    const alike = (r: number) => rowCells(r).every((x, i) => x.rs === (row[i]?.rowSpan ?? 1)), plain = (r: number) => !ctrls(r).length
    const tpl = order.find(r => alike(r) && able(r) && plain(r)) ?? order.find(r => able(r) && plain(r)) ?? order.find(r => alike(r) && able(r)) ?? order.find(able)
    if (tpl === undefined || op.lines.some(ls => ls.some(t => NEW_TEXT_CTRL.test(t)))) return null
    tpls.push(tpl)
    newRows.push({ tpl })
  }
  for (const x of info) {
    if (x.col < shownCols || x.rs < 2 || !newRows.some(row => "orig" in row && row.orig === x.row)) continue
    const span = hiddenSpan(x.row, x.rs, newRows)
    if (span !== x.rs) rowSpanOf.set(x.cell, span)
  }
  // 고친 뒤의 격자: 모든 칸이 제 열에 있고 빈 자리가 없어야 한다
  const adds = ops.flatMap(op => op.kind === "del" ? [] : [op.kind === "add" ? made(op) : null])
  const grid = newRows.map((row, k): Span[] => "orig" in row ? rowCells(row.orig).map(x => ({ colSpan: x.cs, rowSpan: rowSpanOf.get(x.cell) ?? x.rs }))
    : rowCells(row.tpl).map((x, i) => ({ colSpan: x.cs, rowSpan: adds[k]![i]?.rowSpan ?? 1 })))
  const starts = cellStarts(grid, cols)
  if (!starts || newRows.some((row, k) => "orig" in row && rowCells(row.orig).some((x, i) => x.col !== starts[k][i]))) return null
  // 행 높이: 세로로 합친 칸은 여러 행의 높이라 뺀다
  const heights = allRows.map(r => Math.max(0, ...rowCells(r).map(x => x.rs === 1 ? x.height : 0))), newHeights = newRows.map(row => heights["orig" in row ? row.orig : row.tpl])
  const total = (list: number[], from: number, n: number) => list.slice(from, from + n).reduce((a, b) => a + b, 0)

  const level = records[info[0].cell.listHeaderIdx].level
  type Row = { orig: number } | { tpl: number; cells: Array<{ head: Buffer; paras: NewPara[] }> }
  const order: Row[] = []
  /** 행 o 뒤(-1 이면 첫 칸 앞)의 레코드 자리. 위 행의 합친 칸에 다 덮여 칸이 없는 행이면 그 위 행의 마지막 칸 뒤 */
  const insertAt = (o: number) => {
    let r = o
    while (r >= 0 && !byRow[r].length) r--
    return r < 0 ? info[0].cell.listHeaderIdx : cellEnd(scan, byRow[r][byRow[r].length - 1].cell)
  }
  let applied = 0
  prev = -1
  for (const [x, op] of ops.entries()) {
    if (op.kind === "keep") { order.push({ orig: op.o }); prev = op.o; continue }
    if (op.kind === "del") {
      for (const x of rowCells(op.o)) for (let j = x.cell.listHeaderIdx; j < cellEnd(scan, x.cell); j++) scan.repl.set(j, null)
      prev = op.o; applied++
      continue
    }
    const tplRow = rowCells(tpls[x]!)
    const cells = tplRow.map((x, c) => {
      const box = template?.box(x.row, x.col)
      const made = op.lines[c] ?? []  // 파서가 뺀 오른쪽 끝 빈 열의 칸은 빈칸
      const plain: NewRowCell = { lines: made.length ? made : [""], styles: op.styles?.[c] }
      const cell = box ? { lines: besideBox(box, made.join("\n")).text.split("\n") } : template?.heads(x.row, x.col, plain) ?? plain
      const texts = x.cell.paras.filter(p => normForMatch(p.rawText) !== "")
      const paras = cell.lines.map((t, li) => {
        const tpl = cell.like ? texts[cell.like[li]] : x.cell.paras[0], st = cell.styles?.[li]
        return newParagraph(scan, tpl, t.trim(), level, newTextRuns(scan, tpl, st ? flagsPerChar(st.segs, st.flags) : new Array<number>(t.trim().length).fill(0), book).runs)
      })
      paras.forEach((p, k) => p.header.writeUInt32LE(((p.header.readUInt32LE(0) & ~LAST) | (k === paras.length - 1 ? LAST : 0)) >>> 0, 0))
      const head = Buffer.from(records[x.cell.listHeaderIdx].data)
      head.writeUInt16LE(paras.length, 0)
      const rowSpan = grid[order.length][c].rowSpan
      if (rowSpan !== x.rs) setRowSpan(head, rowSpan, total(newHeights, order.length, rowSpan))
      return { head, paras }
    })
    order.push({ tpl: tpls[x]!, cells })
    const at = insertAt(prev)
    const list = scan.inserts.get(at) ?? []
    for (const cell of cells) {
      list.push({ tagId: TAG_LIST_HEADER, level, data: cell.head })
      for (const p of cell.paras) list.push({ tagId: TAG_PARA_HEADER, level, data: p.header }, ...p.recs)
    }
    scan.inserts.set(at, list)
    applied++
  }
  // 행 주소 다시 매기기 · TABLE 행 수와 행별 칸 수
  const sizes: number[] = []
  order.forEach((row, k) => {
    if ("orig" in row) {
      sizes.push(td.readUInt16LE(18 + row.orig * 2))
      for (const x of rowCells(row.orig)) {
        const rowSpan = rowSpanOf.get(x.cell)
        if (row.orig === k && rowSpan === undefined) continue
        const cur = Buffer.from(scan.repl.get(x.cell.listHeaderIdx) ?? records[x.cell.listHeaderIdx].data)
        cur.writeUInt16LE(k, 10)
        if (rowSpan !== undefined) setRowSpan(cur, rowSpan, x.height + total(newHeights, k, rowSpan) - total(heights, row.orig, x.rs))
        scan.repl.set(x.cell.listHeaderIdx, cur)
      }
    } else {
      sizes.push(row.cells.length)
      for (const cell of row.cells) cell.head.writeUInt16LE(k, 10)
    }
  })
  const sz = Buffer.alloc(sizes.length * 2)
  sizes.forEach((v, k) => sz.writeUInt16LE(v, k * 2))
  const zonesEnd = zonesAt + td.readUInt16LE(zonesAt - 2) * 10, zones: Buffer[] = []
  for (let at = zonesAt; at < zonesEnd; at += 10) {
    const zone = Buffer.from(td.subarray(at, at + 10)), moved = shiftZone(zone.readUInt16LE(0), zone.readUInt16LE(4), order)
    if (!moved) continue
    zone.writeUInt16LE(moved[0], 0)
    zone.writeUInt16LE(moved[1], 4)
    zones.push(zone)
  }
  const nt = Buffer.concat([td.subarray(0, 18), sz, td.subarray(18 + rows * 2, zonesAt), ...zones, td.subarray(zonesEnd)])
  nt.writeUInt16LE(sizes.length, 4)
  nt.writeUInt16LE(zones.length, 18 + sz.length + 2)
  scan.repl.set(tableIdx, nt)
  return applied
}

/** 칸 머리(LIST_HEADER)의 합친 행 수(@14)와 높이(@20) */
function setRowSpan(head: Buffer, rowSpan: number, height: number): void {
  head.writeUInt16LE(rowSpan, 14)
  if (head.length >= 24) head.writeInt32LE(Math.max(0, height), 20)
}

/** 행 키로 맞댄 짝 → 행 작업과 짝지어진 행 */
export function rowOpsFromPairs(
  pairs: Array<[number | null, number | null]>, addLines: (e: number) => string[][] | null, addMd?: (e: number) => string[][],
): { ops: RowOp[]; matched: Array<[number, number]> } | null {
  const ops: RowOp[] = [], matched: Array<[number, number]> = []
  for (const [o, e] of pairs) {
    if (o !== null && e !== null) { ops.push({ kind: "keep", o, e }); matched.push([o, e]) }
    else if (o !== null) ops.push({ kind: "del", o })
    else if (e !== null) {
      const lines = addLines(e)
      if (!lines) return null
      ops.push({ kind: "add", e, lines, ...(addMd ? { styles: rowLineStyles(addMd(e), lines) } : {}) })
    }
  }
  return { ops, matched }
}

/** 새 행 칸 줄 마크다운 → 줄마다 서식 조각 (평문 줄과 글이 같을 때만) */
export function rowLineStyles(md: string[][], lines: string[][]): Array<Array<RowLineStyle | undefined>> {
  return lines.map((ls, c) => ls.map((l, i) => {
    const raw = md[c]?.[i]
    const st = raw === undefined ? undefined : trimStyled(styledInline(raw))
    return st && st.plain === l.trim() ? { segs: st.segs, flags: st.flags } : undefined
  }))
}

/**
 * GFM 표 행 더하기·빼기 — origRows·editedRows = GFM 행(칸 글), toPlain = GFM 칸 → 평문(못 다루는 서식이면 null).
 * 병합 없는 표(GFM 으로 나온 표)만. 이 경로로 못 하면 null(호출자가 건너뜀)
 */
export function stageTableRows(
  scan: SectionScan5, table: ScanTable5, origRows: string[][], editedRows: string[][], toPlain: (md: string) => string | null,
  book?: HwpCharBook, template?: RowTemplate,
): RowsResult | null {
  const cols = template?.cols ?? table.cols
  if (origRows.length !== table.rows || origRows.some(r => r.length !== cols) || editedRows.some(r => r.length !== cols)) return null
  const key = (r: string[]) => r.join("\u0001")
  const mdLines = (e: number) => editedRows[e].map(c => c.split(CELL_BR))
  const plan = rowOpsFromPairs(alignUnits(origRows.map(key), editedRows.map(key)), e => {
    const lines = mdLines(e).map(ls => ls.map(l => toPlain(l)))
    return lines.some(ls => ls.some(l => l === null)) ? null : lines as string[][]
  }, book && mdLines)
  if (!plan) return null
  const applied = stageRowOps(scan, table, plan.ops, book, template)
  return applied === null ? null : { applied, pairs: plan.matched }
}
