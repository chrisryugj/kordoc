/**
 * 쪽 넘김으로 이은 표의 쪽 귀속 (#136) — 잇기(table-parts·cell-continuation)가 뒤 쪽 조각이 놓인 쪽을 남기고, 틀 풀기는 행마다 그 쪽을,
 * 쪽별 마크다운(pages)은 쪽이 바뀌는 자리에서 표를 다시 가른다. 쪽은 칸 객체에 단다(CELL_PAGES) — 틀 풀기가 표를 새로 짜도 칸 객체는
 * 그대로 옮긴다. 한 칸 안에서 쪽을 넘은 글은 칸 블록의 pageNumber나 글 안 자리(CELL_SPLITS)로 안다. 문서 마크다운은 바꾸지 않는다
 */

import type { IRBlock, IRCell, IRTable, ParseWarning, RowPageRange } from "../types.js"
import { CELL_END_PAGES, CELL_PAGES, CELL_PARA_PAGES, CONTENT_CELLS, HEADER_COPIES, PAGE_GUESSES, PAGE_HEADERS, PAGE_LEADS, carrySoftWraps, findRowBlock, rowTextKeys } from "../table/layout-frames.js"
import { maxOf, minOf } from "./large-arrays.js"

// 문서 표에서 뺀 반복 머리 행만 쪽별 출력에 돌려놓는다 (#370). 뒤 쪽부터 잇기 때문에
// 뒤 조각에는 그다음 쪽들의 머리 행이 이미 있을 수 있다. 쪽마다 실제로 빠진 행을 보관한다 (PAGE_HEADERS).
export function rememberPageHeaders(table: IRTable, prev: IRBlock, curr: IRBlock, count: number, at = 0): void {
  const page = curr.pageNumber, t = curr.table
  // 열 수가 달라도(합집합 격자) 남긴다 — 돌려놓을 때 문서 머리 행에서 같은 글의 행을 찾는다 (pageHeaderRows)
  if (!t || !page || page === prev.pageNumber) return
  // 쪽마다 되풀이된 행은 머리 행이다 — 이은 표에 남은 그 행(앞 조각에서 맞춘 at 행부터 count 행)의 칸을 머리 칸으로 표시한다
  for (const row of table.cells.slice(at, at + count)) for (const cell of row) cell.isHeader = true
  const later = PAGE_HEADERS.get(t)
  if (!count && !later) return
  const headers = new Map(later)
  const rows = t.cells.slice(0, count)
  // 머리 칸이 본문까지 내려오면 복사한 칸이 뒤 쪽의 본문을 덮는다.
  if (count && rows.every((row, r) => row.every(c => r + c.rowSpan <= count))) headers.set(page, rows)
  PAGE_HEADERS.set(table, headers)
}

/**
 * 뒤 쪽에 돌려놓을 머리 행 — 첫 쪽 조각(end 앞)에서 뺀 행과 글이 같은 행 묶음을 쓴다. 잇기 뒤 문서 표는 후행 빈 열 자르기·칸 글 정리
 * (라틴 줄 잇기 등)·합집합 격자를 거쳐, 뺀 행을 그대로 두면 뒤 쪽 머리만 다른 모양이 된다. 묶음 밖으로 걸친 세로 병합 칸이 있으면
 * 쓰지 않는다. 못 찾으면 뺀 행을 표 폭이 같을 때만 그대로 쓴다 (틀 풀기가 다른 띠에서 옮겨 온 머리 행도 이 길로 온다).
 * cache: 한 표를 쪽마다 자를 때 같은 머리 글 열쇠의 자리를 다시 찾지 않게 (end 는 그 표에서 늘 같다)
 */
function pageHeaderRows(t: IRTable, end: number, raw: IRCell[][], cache?: Map<string, number>): IRCell[][] | undefined {
  const keys = rowTextKeys({ rows: raw.length, cols: raw[0]?.length ?? 0, cells: raw, hasHeader: false })
  let o: number
  if (cache) {
    const k = keys.join("\0")
    const cached = cache.get(k)
    if (cached !== undefined) o = cached
    else { o = findRowBlock(t, keys, end); cache.set(k, o) }
  } else {
    o = findRowBlock(t, keys, end)
  }
  return o >= 0 ? t.cells.slice(o, o + keys.length) : raw[0]?.length === t.cols ? raw : undefined
}

/**
 * 이은 표 → 뒤 조각 행을 그대로(같은 행 배열·칸 객체) 쓴 자리. from 부터 끝까지가 뒤 조각 curr 의 행이고, 이은 표 행 r 은 curr 행
 * r - off 다. 뒤쪽부터 잇는 세 쪽 넘는 표에서 markJoinedPages 가 뒤 조각에서 이미 단 쪽 표시를 다시 달지 않게 한다.
 * copied: 종전에는 이 행의 칸을 복사했다(joinSplitParts). 복사한 칸은 뒤 조각 칸과 다른 객체라 쪼갠 자리를 자기 원본 칸에서도 다시 찾았다
 */
export const SHARED_TAIL = new WeakMap<IRTable, { from: number; curr: IRTable; off: number; copied: boolean }>()
/**
 * markJoinedPages 가 이은 표에 매긴 행마다 쪽·근거(tableRowPages·knownRows, 표 블록 쪽 basePage 기준). 이 표가 다시 뒤 조각이 될 때 쓴다.
 * fresh: 이 잇기에서 새로 쪼갠 자리를 단 칸이 시작하는 행의 끝(앞 조각 행 수). 그 행은 다음 잇기에서 건너뛰지 않는다. 종전 복사는 다음
 * 잇기에서 쪼갠 자리를 글로 한 번 다시 찾았고(relocate), 그 뒤로는 같은 자리에 머문다
 */
const TABLE_PAGE_META = new WeakMap<IRTable, { pages: Array<number | undefined>; known: boolean[]; basePage: number; rows: number; fresh: number }>()

/** 한 칸 글 안에서 뒤 쪽 글이 시작하는 자리들 (글자 자리 오름차순) — 쪼개진 행·칸 이어짐 */
type Split = { at: number; page: number }
const CELL_SPLITS = new WeakMap<IRCell, Split[]>()

/** 같은 글이 옮겨 간 칸에서 쪼갠 자리를 다시 찾는다 — 잇기가 줄을 다듬어도 자리 뒤 20자는 그대로다. from 앞은 보지 않는다 */
function relocate(src: IRCell, dst: IRCell, from = 0): Split[] {
  const out: Split[] = []
  for (const s of CELL_SPLITS.get(src) ?? []) {
    const at = dst.text.indexOf(src.text.slice(s.at, s.at + 20).trimEnd(), Math.max(from, out.at(-1)?.at ?? 0))
    if (at >= 0) out.push({ at, page: s.page })
  }
  return out
}

// 페이지를 넘은 꼬리는 다음 페이지 글이다 — 앞 페이지 칸의 좌표를 물려주지 않는다
const withoutBox = ({ bbox: _, ...cell }: IRCell): IRCell => cell
const setSplits = (cell: IRCell, splits: Split[]): void => {
  if (splits.length) CELL_SPLITS.set(cell, splits.sort((a, b) => a.at - b.at))
}

/** 칸 글 안에서 뒤 쪽 글이 시작하는 자리를 단다 — 쪽 자리를 조판 표지로 아는 형식(DOCX) */
export function markCellSplits(cell: IRCell, splits: Array<{ at: number; page: number }>): void {
  setSplits(cell, splits)
}

/** 칸 이어짐(글만 든 칸) — 이을 글 add 가 cell 글 뒤 어디서 시작하는지 남긴다. add 안에 앞서 남긴 자리도 옮긴다 */
export function markContinuedText(cell: IRCell, add: IRCell, page: number): void {
  if (!add.text.trim()) return
  const base = cell.text.trim() ? cell.text.length + 1 : 0
  setSplits(cell, [
    ...(CELL_SPLITS.get(cell) ?? []),
    { at: base, page },
    ...(CELL_SPLITS.get(add) ?? []).map(s => ({ at: base + s.at, page: s.page })),
  ])
}

/** 행마다 그 행에서 시작하는 칸 (병합에 덮인 자리는 빼고) — 칸과 열 번호
 *  limit: 앞 limit 행만 */
function rowStarts(t: IRTable, limit = t.rows): Array<Array<{ cell: IRCell; c: number }>> {
  const rowCount = Math.min(limit, t.rows)
  let covered: Uint8Array | undefined
  const rows: Array<Array<{ cell: IRCell; c: number }>> = new Array(rowCount)
  for (let r = 0; r < rowCount; r++) {
    const starts: Array<{ cell: IRCell; c: number }> = []
    const row = t.cells[r]
    if (row) {
      for (let c = 0; c < t.cols; c++) {
        if (covered?.[r * t.cols + c]) continue
        const cell: IRCell | undefined = row[c]
        if (!cell) continue
        if (cell.rowSpan > 1 || cell.colSpan > 1) {
          covered ??= new Uint8Array(rowCount * t.cols)
          const maxDr = Math.min(cell.rowSpan, rowCount - r)
          const maxDc = Math.min(cell.colSpan, t.cols - c)
          for (let dr = 0; dr < maxDr; dr++) {
            for (let dc = 0; dc < maxDc; dc++) if (dr || dc) covered[(r + dr) * t.cols + c + dc] = 1
          }
        }
        starts.push({ cell, c })
      }
    }
    rows[r] = starts
  }
  return rows
}

/** 행 r 을 덮는 칸 (위에서 세로 병합으로 내려온 칸 포함). 이미 푼 rowStarts 에서 센다 */
function coveringFromRows(rows: Array<Array<{ cell: IRCell; c: number }>>, r: number): IRCell[] {
  const out: IRCell[] = []
  const end = Math.min(r + 1, rows.length)
  for (let rr = 0; rr < end; rr++) {
    for (const s of rows[rr]) if (rr + s.cell.rowSpan > r) out.push(s.cell)
  }
  return out
}

/** 칸이 놓인 쪽 — 쪽 표시, 없으면 칸 블록이 모두 쪽을 알 때 그 첫 쪽 (앞 쪽 조각이 비어 칸 글 전부가 뒤 쪽인 칸 이어짐) */
function cellPage(cell: IRCell): number | undefined {
  const p = CELL_PAGES.get(cell)
  if (p !== undefined || !cell.blocks?.length || cell.blocks.some(b => b.pageNumber === undefined)) return p
  return minOf(cell.blocks.map(b => b.pageNumber!))
}

/** 표 행마다 쪽 — 그 행에서 시작하는 칸의 쪽(여럿이면 큰 쪽). 쪽 모르는 글 칸 행은 표 블록 쪽, 덮인 자리·빈 칸뿐인 행은 윗행 쪽.
 *  쪽은 아래로 줄지 않는다 */
function tableRowPages(t: IRTable, pageNumber: number | undefined, rows = rowStarts(t)): Array<number | undefined> {
  const pages: Array<number | undefined> = new Array(rows.length)
  let prev = pageNumber
  for (let r = 0; r < rows.length; r++) {
    let mark: number | undefined, text = false
    for (const { cell } of rows[r]) {
      const p = cellPage(cell)
      if (p !== undefined) mark = Math.max(mark ?? p, p)
      else if (cell.text.trim() || cell.blocks?.length) text = true
    }
    const page = mark ?? (text ? pageNumber : prev)
    prev = page !== undefined && prev !== undefined ? Math.max(prev, page) : page ?? prev
    pages[r] = prev
  }
  return pages
}

/**
 * 행마다 쪽(tableRowPages)에 근거가 있나 (#373). 행에서 시작하는 칸에 짐작 표시(PAGE_GUESSES)가 하나도 없고 그 쪽에 놓인 칸이 있다.
 * 쪽 표시도 짐작도 없이 모든 칸이 표 블록 쪽인 표(한 쪽 조각)는 모든 행이 그 쪽이다(칸이 모두 윗행 세로 병합에 덮인 행까지)
 */
function knownRows(t: IRTable, pageNumber: number | undefined, pages: Array<number | undefined>, rows = rowStarts(t)): boolean[] {
  const placed = (cell: IRCell, page: number | undefined): boolean =>
    page !== undefined && !PAGE_GUESSES.has(cell) && (cellPage(cell) ?? pageNumber) === page
  const single = rows.every(starts => starts.every(({ cell }) => placed(cell, pageNumber)))
  return rows.map((starts, r) => pages[r] !== undefined
    && (single || (starts.some(({ cell }) => placed(cell, pages[r])) && !starts.some(({ cell }) => PAGE_GUESSES.has(cell)))))
}

/**
 * 이은 표 칸에 쪽을 단다 — 잇기 경로는 칸을 새로 짜기도 해 조각 칸의 표시가 옮겨 오지 않는다. 어느 경로든 앞 조각 행이 위에 그대로
 * 놓이고 뒤 조각은 끝 행들을 차지하니(되풀이 머리 행은 빠진다) 행 자리로 옮긴다. 쪼개진 행(뒤 조각 첫 행을 앞 조각 마지막 행에 합침)은
 * 앞 쪽 행으로 두고 칸 글 안 뒤 쪽 자리를 남긴다 — 앞 조각 칸 글로 시작해 글이 늘어난 칸만 (되풀이 머리 행만 빠진 잇기는 늘지 않는다).
 * 앞 조각 행이 줄었으면 자리를 모르니 달지 않는다.
 * 뒤 조각이 이미 이은 표면 그때 매긴 행마다 쪽(TABLE_PAGE_META)을 다시 쓰고, 뒤 조각 행을 그대로 쓴 자리(SHARED_TAIL)에서
 * 뒤 조각 첫 쪽보다 뒤 쪽 행은 그때 단 표시가 그대로 맞으니 건너뛴다. 세 쪽 넘는 표를 쪽마다 처음부터 다시 훑지 않게 한다
 */
export function markJoinedPages(table: IRTable, prev: IRBlock, curr: IRBlock): void {
  const pt = prev.table!, ct = curr.table!
  const ptRows = rowStarts(pt)
  const pp = tableRowPages(pt, prev.pageNumber, ptRows)
  const pk = knownRows(pt, prev.pageNumber, pp, ptRows)
  if (!curr.pageNumber || table.rows < pt.rows) {
    // 행 자리를 모른다(#373). 앞 조각에서 근거 있는 행의 칸 그대로인 것(앞 쪽 블록 자리를 이어받는다) 말고는 놓인 쪽이 짐작이다
    const kept = new Set(ptRows.flatMap((starts, r) => pk[r] ? starts.map(s => s.cell) : []))
    for (const starts of rowStarts(table)) for (const { cell } of starts) if (!kept.has(cell)) PAGE_GUESSES.add(cell)
    return
  }
  const off = table.rows - ct.rows
  const ctMeta = TABLE_PAGE_META.get(ct)
  const hasCtMeta = !!ctMeta && ctMeta.basePage === curr.pageNumber && ctMeta.rows === ct.rows
  const shared = SHARED_TAIL.get(table)
  let cp: Array<number | undefined>
  let ck: boolean[]
  let ctRows: Array<Array<{ cell: IRCell; c: number }>>
  let rows: Array<Array<{ cell: IRCell; c: number }>>
  let skipFrom = table.rows

  if (hasCtMeta && prev.pageNumber !== undefined && curr.pageNumber !== prev.pageNumber && shared && shared.curr === ct && shared.off === off) {
    cp = ctMeta.pages
    ck = ctMeta.known
    // 건너뛸 첫 행: 공유 행 가운데 앞·뒤 조각 첫 쪽이 아닌 쪽에 놓인 첫 행. 그 위 행 쪽이 그 쪽을 넘지 않아야(쪽은 아래로 줄지 않는다)
    // 그 아래 행 쪽이 앞 행과 상관없이 정해진다. 뒤 조각 첫 쪽 행은 앞 잇기에서 표시를 달지 않았으니(그때 앞 조각 쪽) 여기서 단다
    let cand = Math.max(pt.rows, shared.from, ctMeta.fresh + off)
    while (cand < table.rows) {
      const p = cp[cand - off]
      if (p !== undefined && p !== curr.pageNumber && p !== prev.pageNumber) break
      cand++
    }
    const prevMax = cand > pt.rows ? cp[cand - 1 - off] : pp[pt.rows - 1]
    const nextP = cand < table.rows ? cp[cand - off] : undefined
    if (cand < table.rows && nextP !== undefined && (prevMax === undefined || prevMax <= nextP)) {
      skipFrom = cand
      rows = rowStarts(table, skipFrom)
      ctRows = rowStarts(ct, Math.max(0, skipFrom - off))
    } else {
      rows = rowStarts(table)
      ctRows = rowStarts(ct)
    }
  } else {
    ctRows = rowStarts(ct)
    cp = hasCtMeta ? ctMeta.pages : tableRowPages(ct, curr.pageNumber, ctRows)
    ck = hasCtMeta ? ctMeta.known : knownRows(ct, curr.pageNumber, cp, ctRows)
    rows = rowStarts(table)
  }

  // 쪼갠 자리의 뒤 쪽이 짐작이면 그 칸이 놓인 쪽 범위도 짐작이다
  const guessTail = (cell: IRCell, known: boolean): void => { if (!known) PAGE_GUESSES.add(cell) }
  // 종전에 복사하던 공유 행: 칸이 뒤 조각 칸 그 자체라 자기 원본도 쪼갠 자리 출처가 된다. 같은 행 칸끼리 출처가 되니 행을 다 센 뒤 단다
  const copiedFrom = shared?.copied ? Math.max(pt.rows, shared.from) : table.rows
  for (let r = 0; r < skipFrom; r++) {
    const starts = rows[r]
    const page = r < pt.rows ? pp[r] : cp[r - off]
    const known = r < pt.rows ? pk[r] : ck[r - off]
    const refRow = r < pt.rows ? ptRows[r] : ctRows[r - off]
    const moved: Array<[IRCell, Split[]]> = []
    for (const { cell } of starts) {
      if (page !== undefined && page !== prev.pageNumber) CELL_PAGES.set(cell, page)
      // 짐작한 쪽(쪽 모르는 행을 표 시작 쪽·윗행 쪽으로 미룬 값)을 물려받은 칸은 표시해 둔다. 쪽 값만 보고는 근거를 모른다
      if (!known) PAGE_GUESSES.add(cell)
      // 앞서 남긴 쪼갠 자리 — 잇기가 칸을 새로 짜면 글이 같은 칸으로 옮긴다
      const src = refRow?.find(s => (r >= copiedFrom || s.cell !== cell) && s.cell.text === cell.text && CELL_SPLITS.has(s.cell))
      if (!src) continue
      if (r >= copiedFrom) moved.push([cell, relocate(src.cell, cell)])
      else setSplits(cell, relocate(src.cell, cell))
    }
    for (const [cell, splits] of moved) setSplits(cell, splits)
  }

  // 이은 표의 행마다 쪽·근거를 남긴다. 표 블록 쪽(앞 조각 쪽) 기준으로 tableRowPages·knownRows 가 낼 값이고, 건너뛴 행은 뒤 조각 값 그대로다
  // (뒤 조각 첫 쪽보다 뒤 쪽이라 칸마다 쪽 표시가 있고, 표 전체가 한 쪽인 경우가 아니다)
  const recordMeta = (): void => {
    if (prev.pageNumber === undefined || prev.pageNumber === curr.pageNumber) return
    const prefixPages = tableRowPages(table, prev.pageNumber, rows)
    const outPages: Array<number | undefined> = skipFrom < table.rows
      ? prefixPages.concat(cp.slice(skipFrom - off))
      : prefixPages
    const isSingle = skipFrom === table.rows && outPages.every(p => p === prev.pageNumber)
      && rows.every(starts => starts.every(({ cell }) => !PAGE_GUESSES.has(cell) && (cellPage(cell) ?? prev.pageNumber) === prev.pageNumber))
    const placed = (cell: IRCell, page: number | undefined): boolean =>
      page !== undefined && !PAGE_GUESSES.has(cell) && (cellPage(cell) ?? prev.pageNumber) === page
    const prefixKnown = rows.map((starts, r) => outPages[r] !== undefined
      && (isSingle || (starts.some(({ cell }) => placed(cell, outPages[r])) && !starts.some(({ cell }) => PAGE_GUESSES.has(cell)))))
    const outKnown = skipFrom < table.rows ? prefixKnown.concat(ck.slice(skipFrom - off)) : prefixKnown
    TABLE_PAGE_META.set(table, { pages: outPages, known: outKnown, basePage: prev.pageNumber, rows: table.rows, fresh: pt.rows })
  }

  const cr = pt.rows - 1 - off, page = cp[cr]
  // 행을 합치지 않고 일부 셀만 이었으면 뒤 첫 행은 이미 있다. 같은 열의 실제로 늘어난 셀에만 꼬리 쪽을 단다.
  if (cr === -1 && table.cols === pt.cols && pt.cols === ct.cols) {
    const tailPage = cp[0]
    if (tailPage !== undefined && tailPage !== prev.pageNumber) {
      for (let r = 0; r < pt.rows; r++) for (const { cell, c } of rows[r]) {
        const head = ptRows[r]?.find(s => s.c === c)?.cell, tail = ctRows[0]?.find(s => s.c === c)?.cell
        if (!head?.text.trim() || !tail?.text.trim() || cell.blocks?.length || cell.colSpan !== head.colSpan || cell.colSpan !== tail.colSpan
          || cell.rowSpan <= head.rowSpan || r + head.rowSpan !== pt.rows || r + cell.rowSpan <= pt.rows
          || !cell.text.startsWith(head.text.trimEnd()) || !cell.text.trimEnd().endsWith(tail.text.trimEnd())) continue
        const from = head.text.trimEnd().length, at = cell.text.indexOf(tail.text.trim().slice(0, 20), from)
        if (at < from) continue
        setSplits(cell, [...relocate(head, cell), { at, page: tailPage }, ...relocate(tail, cell, at)])
        guessTail(cell, ck[0])
      }
    }
    recordMeta()
    return
  }
  if (cr >= 0 && page !== undefined && page !== prev.pageNumber) {
    const tails = ctRows[cr].filter(s => s.cell.text.trim())
    // 뒤 조각 칸 블록이 앞 칸에 옮겨 붙었으면(appendCell) 그 블록에 쪽을 단다
    for (const { cell } of ctRows[cr]) for (const b of cell.blocks ?? []) b.pageNumber ??= page
    const heads = coveringFromRows(ptRows, pt.rows - 1)
    for (const cell of coveringFromRows(rows, pt.rows - 1)) {
      if (cell.blocks?.length) { guessTail(cell, ck[cr]); continue }
      const head = heads.filter(h => h.text.trim() && cell.text.startsWith(h.text.trimEnd()) && cell.text.trim().length > h.text.trim().length)
        .sort((a, b) => b.text.length - a.text.length)[0]
      if (!head) continue
      const from = head.text.trimEnd().length
      // 뒤 조각 칸 글은 잇기가 줄을 다듬어 끝까지 같지 않을 수 있다 — 머리 20자가 앞 글 뒤에 놓인 자리로 찾는다
      const hit = tails.map(t => ({ t: t.cell, at: cell.text.indexOf(t.cell.text.trim().slice(0, 20), from) })).filter(h => h.at >= from)
        .sort((a, b) => a.at - b.at)[0]
      if (!hit) continue
      setSplits(cell, [...relocate(head, cell), { at: hit.at, page }, ...relocate(hit.t, cell, hit.at)])
      guessTail(cell, ck[cr])
    }
  }
  recordMeta()
}

/**
 * HWP·HWPX 캐시가 가른 칸 안 표 행의 칸(CELL_PARA_PAGES split)에서 칸 글 안 뒤 쪽 글이 시작하는 자리. 문단 글 앞 12자(공백 뺌)를 칸 글에서
 * 차례로 찾는다. 못 찾은 문단은 건너뛴다(산업안전보건법 별표 12 한컴 PDF: 칸 안 표 행이 4·5쪽에 갈림). 칸 줄 되돌림으로만 센 본문 표 칸은
 * 가르지 않는다(별지 서식: 쪽별 마크다운 줄 자리가 나빠졌다)
 */
function paraSplits(cell: IRCell): Split[] {
  const pages = CELL_PARA_PAGES.get(cell)
  if (!pages?.length || !pages.some(p => p.split)) return []
  const idx: number[] = []
  let flat = ""
  for (let i = 0; i < cell.text.length; i++) if (!/\s/.test(cell.text[i])) { flat += cell.text[i]; idx.push(i) }
  const out: Split[] = []
  let from = 0, page = pages[0].page
  for (const p of pages) {
    const key = p.text.replace(/\s/g, "").slice(0, 12)
    const at = key ? flat.indexOf(key, from) : -1
    if (at < 0) continue
    if (p.page > page && idx[at] > 0) out.push({ at: idx[at], page: p.page })
    page = Math.max(page, p.page)
    from = at + key.length
  }
  return out
}

/** 칸 안에서 쪽을 넘은 글 — 앞 쪽 몫, 뒤 쪽 첫 몫과 그 쪽(더 뒤 쪽 몫은 꼬리 칸에 남아 다시 가른다). 없으면 null */
function splitCell(cell: IRCell, page: number | undefined): { head: Partial<IRCell>; tail: Partial<IRCell>; page: number; rest: Split[] } | null {
  if (page === undefined) return null
  if (cell.blocks?.length) {
    const k = cell.blocks.findIndex(b => (b.pageNumber ?? page) > page)
    if (k <= 0) return null
    const head = cell.blocks.slice(0, k), tail = cell.blocks.slice(k)
    const text = (bs: IRBlock[]): string => bs.map(b => b.text ?? "").filter(Boolean).join("\n")
    return { head: { text: text(head), blocks: head }, tail: { text: text(tail), blocks: tail }, page: tail[0].pageNumber!, rest: [] }
  }
  const splits = CELL_SPLITS.get(cell) ?? paraSplits(cell)
  const k = splits.findIndex(s => s.page > page && s.at < cell.text.length)
  if (k < 0) return null
  const s = splits[k]
  const rest = cell.text.slice(s.at), lead = rest.length - rest.trimStart().length
  return {
    head: { text: cell.text.slice(0, s.at).trimEnd() },
    tail: { text: rest.trim() },
    page: s.page,
    rest: splits.slice(k + 1).map(x => ({ at: x.at - s.at - lead, page: x.page })).filter(x => x.at > 0),
  }
}

/**
 * 칸 안에서 쪽을 넘은 글을 그 행 아래 새 행으로 뗀다 — 새 행은 뗀 칸들이 덮는 마지막 행 바로 아래, 그 자리를 지나 내려가는 세로 병합
 * 칸은 한 행 더 덮는다. 세 쪽에 걸친 칸은 꼬리 칸을 다시 가른다. 뗄 칸이 없으면 표를 그대로 돌려준다.
 * owner(칸 → 논리 행)를 주면 고쳐 복제한 칸과 뗀 꼬리 칸도 원래 칸의 논리 행으로 적는다 (행별 쪽 범위, #373)
 */
function splitCrossPageRows(t: IRTable, pageNumber: number | undefined, owner?: Map<IRCell, number>): IRTable {
  const rows = rowStarts(t)
  const pages = tableRowPages(t, pageNumber, rows)
  for (let r = 0; r < t.rows; r++) {
    const splits = rows[r].map(s => ({ ...s, split: splitCell(s.cell, pages[r]) })).filter(s => s.split)
    if (!splits.length) continue
    const own = (from: IRCell, to: IRCell): void => {
      const o = owner?.get(from)
      if (o !== undefined) owner!.set(to, o)
    }
    // 칸을 고쳐 복제해도 쪽 표시·남은 쪼갠 자리는 따라간다
    const clone = (cell: IRCell, patch: Partial<IRCell>): IRCell => {
      const out = { ...cell, ...patch }
      own(cell, out)
      carrySoftWraps(cell, out)
      const p = CELL_PAGES.get(cell)
      if (p !== undefined) CELL_PAGES.set(out, p)
      if (!("text" in patch) && CELL_SPLITS.has(cell)) CELL_SPLITS.set(out, CELL_SPLITS.get(cell)!)
      return out
    }
    const e = maxOf(splits.map(s => r + s.cell.rowSpan - 1))
    const cells = t.cells.map(row => row.slice())
    // 독립 행 경계가 이미 쪽을 나누면 새 행을 만들지 않고 그 행의 덮인 자리에 꼬리를 놓는다.
    const cut = pages.findIndex((p, rr) => rr > r && p !== pages[r])
    if (cut > r && splits.every(s => cut < r + s.cell.rowSpan && pages[cut] === s.split!.page)) {
      for (const { cell, c, split } of splits) {
        cells[r][c] = clone(cell, { ...split!.head, rowSpan: cut - r })
        const tail: IRCell = { ...withoutBox(cell), ...split!.tail, rowSpan: r + cell.rowSpan - cut }
        own(cell, tail)
        CELL_PAGES.set(tail, split!.page)
        setSplits(tail, split!.rest)
        cells[cut][c] = tail
      }
      return splitCrossPageRows({ ...t, cells }, pageNumber, owner)
    }
    const row: IRCell[] = Array.from({ length: t.cols }, () => ({ text: "", colSpan: 1, rowSpan: 1 }))
    for (const { cell, c, split } of splits) {
      cells[r][c] = clone(cell, split!.head)
      const tail: IRCell = { ...withoutBox(cell), ...split!.tail, rowSpan: 1 }
      own(cell, tail)
      CELL_PAGES.set(tail, split!.page)
      setSplits(tail, split!.rest)
      row[c] = tail
    }
    rows.forEach((starts, rr) => {
      for (const { cell, c } of starts) {
        if (splits.some(s => s.cell === cell) || rr > e || rr + cell.rowSpan - 1 <= e) continue
        cells[rr][c] = clone(cells[rr][c], { rowSpan: cell.rowSpan + 1 })
      }
    })
    cells.splice(e + 1, 0, row)
    return splitCrossPageRows({ ...t, rows: t.rows + 1, cells }, pageNumber, owner)
  }
  return t
}

/**
 * 쪽별 사영용 블록 — 쪽 넘김으로 이은 표를 행의 쪽이 바뀌는 자리에서 다시 쪽마다 가른다 (#136). 이은 표는 첫 쪽 블록 하나라 뒤 쪽 행이
 * 앞 쪽 항목에 들어가고, 쪽 내용이 표뿐이면 그 쪽 항목이 비거나 빠졌다. 문서 블록·마크다운은 이은 그대로 두고 새 배열만 낸다.
 * 쪽 경계를 넘는 세로 병합 칸은 앞 쪽 끝 행에서 자른다
 */
export function splitPageTables(blocks: IRBlock[]): IRBlock[] {
  return blocks.flatMap(b => {
    if (b.type !== "table" || !b.table) return [b]
    const t = splitCrossPageRows(b.table, b.pageNumber)
    const tRows = rowStarts(t)
    const pages = tableRowPages(t, b.pageNumber, tRows)
    const cuts: number[] = [0]
    for (let r = 1; r < t.rows; r++) if (pages[r] !== pages[r - 1]) cuts.push(r)
    // 쪽마다 돌려놓을 머리 — 이은 표는 첫 조각 쪽에 항목이 없다. 틀 풀기가 띠에 옮긴 머리는 띠가 그 쪽에서 시작해도(첫 조각) 붙는다
    const headers = PAGE_HEADERS.get(b.table), leads = PAGE_LEADS.get(b.table)
    if (cuts.length === 1 && !(pages[0] !== undefined && (headers?.has(pages[0]) || leads?.has(pages[0])))) {
      // 모든 행이 블록 쪽 아닌 한 쪽에 놓인 표(HWP·HWPX 같은 문단의 앞 표가 쪽을 넘겨 다음 쪽에서 시작한 표)는 그 쪽에 싣는다
      if (pages[0] !== undefined && pages[0] !== b.pageNumber) return [{ ...b, table: t, pageNumber: pages[0] }]
      return t === b.table ? [b] : [{ ...b, table: t }]
    }
    // 쪽 머리는 늘 첫 쪽 조각 안에서 찾으니 같은 머리 글이면 자리도 같다
    const headerCache = headers?.size ? new Map<string, number>() : undefined
    const firstEnd = cuts[1] ?? t.rows
    const cut = (cell: IRCell, rowSpan: number): IRCell => {
      const out = { ...cell, rowSpan }
      carrySoftWraps(cell, out)
      // 쪽 조각이 문서 blocks 가 되는 경로(HWP·HWPX pages 필터)에서도 행별 쪽 범위의 근거가 따라가게 (#373)
      if (PAGE_GUESSES.has(cell)) PAGE_GUESSES.add(out)
      const end = CELL_END_PAGES.get(cell)
      if (end !== undefined) CELL_END_PAGES.set(out, end)
      return out
    }
    return cuts.flatMap((from, k) => {
      const end = cuts[k + 1] ?? t.rows
      const body = t.cells.slice(from, end).map((row, dr) => row.map(cell =>
        cell && from + dr + cell.rowSpan > end ? cut(cell, end - from - dr) : cell))
      const page = pages[from]
      const raw = page ? headers?.get(page) : undefined
      const header = raw ? pageHeaderRows(t, firstEnd, raw, headerCache) : undefined
      const cells = header ? header.concat(body) : body
      const table: IRTable = { ...t, rows: cells.length, cells, ...(k ? { caption: undefined, captionBlocks: undefined } : {}) }
      return [...(page ? leads?.get(page) ?? [] : []), { ...b, table, pageNumber: page }]
    })
  })
}

/**
 * 표 논리 행마다 원본 쪽 범위 (#373). 쪽별 사영(splitPageTables)과 같이 칸 안에서 쪽을 넘은 글을 떼어 행을 쪽마다 가른 뒤, 뗀 조각 행이
 * 어느 논리 행의 칸에서 나왔는지 따라가 조각들이 놓인 쪽의 처음·끝을 잡는다(글 있는 조각을 보고, 없으면 빈 조각). 쪽별 마크다운에서 그 행
 * 글이 실린 쪽과 같다. 근거: 행 첫 조각의 쪽이 잇기 전 행 쪽과 같고(아래로 밀리지 않았고) 짐작 표시 없는 칸이 그 쪽에 놓였으면 based
 * (PDF "measured", HWP·HWPX "layout"), 아니면 "inferred". 표 블록 쪽을 모르면 없음
 */
export function tableRowRanges(t: IRTable, pageNumber: number | undefined, based: RowPageRange["source"]): RowPageRange[] | undefined {
  if (pageNumber === undefined) return undefined
  const rows = rowStarts(t)
  const owner = new Map<IRCell, number>()
  rows.forEach((starts, r) => { for (const { cell } of starts) owner.set(cell, r) })
  const split = splitCrossPageRows(t, pageNumber, owner)
  const splitRows = rowStarts(split)
  const pages = tableRowPages(split, pageNumber, splitRows)
  const filled: Array<[number, number] | undefined> = [], any: Array<[number, number] | undefined> = []
  const widen = (list: Array<[number, number] | undefined>, r: number, p: number): void => {
    const s = list[r]
    list[r] = s ? [Math.min(s[0], p), Math.max(s[1], p)] : [p, p]
  }
  splitRows.forEach((starts, r) => {
    const p = pages[r]
    if (p === undefined) return
    for (const { cell } of starts) {
      const o = owner.get(cell)
      if (o === undefined) continue
      widen(any, o, p)
      if (cell.text.trim() || cell.blocks?.length || CONTENT_CELLS.has(cell)) widen(filled, o, p)
    }
  })
  const base = tableRowPages(t, pageNumber, rows)
  const known = knownRows(t, pageNumber, base, rows)
  // 쪽 조각 앞에 다시 붙인 머리 행(HWP·HWPX 머리 행 반복)은 그 조각 쪽에 인쇄된 머리다
  const copies = HEADER_COPIES.get(t) ?? 0
  return rows.map((starts, r) => {
    if (r < copies) return { start: pageNumber, end: pageNumber, source: based }
    const own = base[r] ?? pageNumber
    const [start, end] = filled[r] ?? any[r] ?? [own, own]
    // HWP·HWPX 칸 나눔: 쪽별 마크다운은 행을 첫 쪽에 두지만 칸 글은 다음 쪽까지 간다
    const tail = maxOf(starts.map(({ cell }) => CELL_END_PAGES.get(cell) ?? end).concat(end))
    return { start, end: tail, source: known[r] && (any[r]?.[0] ?? own) === own ? based : "inferred" }
  })
}

/**
 * 문서 blocks 의 표 블록마다 행별 쪽 범위를 단다 (ParseOptions.rowPages, #373). 칸 안 중첩 표에는 달지 않는다. uncertainFrom: 조판 쪽을
 * 확인하지 못한 첫 쪽(PAGE_BOUNDARY_APPROXIMATE). 그 쪽부터 시작하는 표의 행은 모두 "inferred"
 */
export function attachRowPages(blocks: IRBlock[], based: RowPageRange["source"], warnings?: ParseWarning[]): void {
  const marks = (warnings ?? []).filter(w => w.code === "PAGE_BOUNDARY_APPROXIMATE" && w.page !== undefined).map(w => w.page!)
  const uncertainFrom = marks.length ? Math.min(...marks) : undefined
  for (const b of blocks) {
    if (b.type !== "table" || !b.table) continue
    const ranges = tableRowRanges(b.table, b.pageNumber, based)
    if (!ranges) continue
    const unsure = uncertainFrom !== undefined && b.pageNumber! >= uncertainFrom
    b.table.rowPages = unsure ? ranges.map(x => ({ ...x, source: "inferred" })) : ranges
  }
}
