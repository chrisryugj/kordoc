/**
 * 쪽 넘김 표 두 조각을 한 표로 잇기(table-parts.ts 에서 나눔): 열 경계 합집합 격자에 칸 다시 놓기(`joinSplitParts`),
 * 쪽 경계에 걸친 칸 글 잇기, 쪼개진 행 합치기, 클립 조각·중첩 조각 잇기(`joinClipParts`), 반복 머리 행 찾기
 */

import type { IRBlock, IRCell, IRTable } from "../types.js"
import { CELL_LINES, CLIP_TABLES, FILLER_CELLS, IMAGE_CELLS, PART_COLXS, ROW_RULES, TABLE_COLXS, TABLE_ROWYS } from "./table-meta.js"
import { matchesCompleteSiblingRow, matchesCompleteRubricRow, matchesIndependentRowPair, matchesCompleteContextRow, matchesCompleteAlignedLabelListRow, partialAlignedLabelCells, hasNumberedRowSequence } from "./split-row-pattern.js"
import { SHARED_TAIL, markJoinedPages, rememberPageHeaders } from "./table-pages.js"
import { startsNewItem, type WrapLexicon } from "./line-wrap.js"
import { NO_EDGES, hasOpenCellSeam } from "./cell-edges.js"
import { CELL_EDGES, carrySoftWraps } from "../table/layout-frames.js"
import { flowText, longLastLine, filledToBottom, STRADDLE_MAX_LINES, STRADDLE_BOTTOM, STRADDLE_BOTTOM_ONE_ROW, CARRIED_MIN_COL_W, nextItemHead, continuesAcross, lineEnded, appendCell, hasContent, clauseContinues, quantityContinues, wordOverflows, listContinues, outlineOnly } from "./part-continuation.js"

/** 두 조각의 경계를 같은 것으로 보는 거리 (pt) — 클립 좌표 오차 0.05pt, 조각 간 반올림 여유 */
const PART_COL_TOL = 1
/** 쪽 조각끼리 짜임이 다를 때 같은 경계로 보는 거리 (pt) — 쪽 안 클립 격자(clip-cells CLIP_COORD_TOL)와 같다 */
const PART_COL_SNAP = 0.3

export interface Anchor { r: number; c: number; rs: number; cs: number; cell: IRCell }

/** joinSplitParts 가 만든 이은 표. edged: 보이는 변 곁정보(cell-edges)를 가진 칸이 있어 빈 자리 채움 칸에 NO_EDGES 를 달았나.
 *  더 앞 쪽 조각과 다시 이을 때(뒤쪽부터 잇는다) 이 표의 뒤쪽 행을 복제하지 않고 그대로 쓸 수 있는지 가른다 */
const JOINED_PARTS = new WeakMap<IRTable, { edged: boolean }>()

/** IR 격자 → 앵커 목록 (병합으로 덮인 칸 제외, 행 우선). limit: 앞 limit 행만 본다(칸의 rs 는 자르지 않는다) */
export function anchorsOf(table: IRTable, limit = table.rows): Anchor[] {
  const out: Anchor[] = []
  const rows = Math.min(limit, table.rows)
  let covered: Uint8Array | undefined
  for (let r = 0; r < rows; r++) {
    const row = table.cells[r]
    if (!row) continue
    for (let c = 0; c < table.cols; c++) {
      if (covered?.[r * table.cols + c]) continue
      const cell = row[c]
      if (!cell) continue
      out.push({ r, c, rs: cell.rowSpan, cs: cell.colSpan, cell })
      if (cell.rowSpan > 1 || cell.colSpan > 1) {
        covered ??= new Uint8Array(rows * table.cols)
        const maxDr = Math.min(cell.rowSpan, rows - r)
        const maxDc = Math.min(cell.colSpan, table.cols - c)
        for (let dr = 0; dr < maxDr; dr++) {
          for (let dc = 0; dc < maxDc; dc++) if (dr || dc) covered[(r + dr) * table.cols + c + dc] = 1
        }
      }
    }
  }
  return out
}

/** 오름차순 좌표 합집합 — 앞 조각 경계는 그대로 두고(조각 안 경계는 클립 격자가 0.3pt 로 이미 가름), 뒤 조각 경계는 앞 조각 경계와
 *  하나씩 짝지어(가까운 쌍부터) 같은 경계로 본다. 짝 없는 뒤 조각 경계는 새 경계다. 두 조각 경계가 같은 수로 차례차례 1pt 안이면 같은
 *  짜임이 쪽마다 조금 어긋난 것이라 PART_COL_TOL 로 짝짓고, 짜임이 다르면 클립 좌표 오차(PART_COL_SNAP) 안만 짝짓는다 — 쪽마다 칸
 *  짜임이 바뀌는 표는 1pt 떨어진 경계도 원본 격자에서 따로 선다(석유사업법 과태료 금액 칸 189.4/190.3·338.1/339.1·445.4/446.4,
 *  원본 76열 — 1pt 로 짝지으면 62열). 1pt 짝짓기를 넣게 한 세금포인트 보도자료(108.06/108.54·151.48/150.52·183.50/184.46)는 글 있는
 *  머리 칸 경계가 어긋난 새 표로 판정돼(table-parts retypedHeader) 여기까지 오지 않는다. 지금 이 길은 머리 행을 되풀이하지 않는 조각과,
 *  되풀이해도 글 있는 머리 칸 경계는 0.5pt 안에서 맞는 조각이 탄다
 *  @returns U 합집합, map 뒤 조각 경계 → 합집합 좌표 */
function unionCoords(a: number[], b: number[]): { U: number[]; map: Map<number, number> } {
  // 경계 수가 같고 모두 차례로 PART_COL_TOL 안이면 같은 짜임이 조금 어긋난 것 — 그 밖에는 클립 좌표 오차(PART_COL_SNAP) 안만 같은 경계
  const drift = a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= PART_COL_TOL)
  const tol = drift ? PART_COL_TOL : PART_COL_SNAP
  const pairs: Array<[number, number, number]> = []
  for (const v of b) for (const x of a) if (Math.abs(x - v) <= tol) pairs.push([Math.abs(x - v), v, x])
  pairs.sort((p, q) => p[0] - q[0])
  const map = new Map<number, number>(), taken = new Set<number>()
  for (const [, v, x] of pairs) if (!map.has(v) && !taken.has(x)) { map.set(v, x); taken.add(x) }
  const out = [...a]
  for (const v of b) if (!map.has(v)) { map.set(v, v); out.push(v) }
  return { U: out.sort((x, y) => x - y), map }
}

const indexOf = (coords: number[], x: number): number => {
  let best = -1, bestD = Infinity
  for (let i = 0; i < coords.length; i++) {
    const d = Math.abs(coords[i] - x)
    if (d < bestD) { bestD = d; best = i }
  }
  return bestD <= PART_COL_TOL ? best : -1
}

const rowText = (anchors: Anchor[], r: number): string =>
  anchors.filter(a => a.r === r).map(a => flowText(a.cell.text).replace(/\s+/g, "")).join("|")
/** 행 글(rowText)에 칸 구분자 말고 글이 있나 */
const hasText = (t: string): boolean => t.replace(/\|/g, "") !== ""

/**
 * 두 조각을 합집합 격자로 잇는다. 경계 대응이 안 되면(조각 경계가 합집합에서 사라짐) null.
 * @param pcx·ccx 앞·뒤 조각의 열 경계 x (오름차순, 뒤 조각은 앞 조각 자리로 옮긴 좌표)
 * @param dx 뒤 조각을 옮긴 거리 — 뒤 조각 칸 글줄도 같이 옮겨 앞 조각 글줄과 맞댄다 (짝·홀 쪽 대칭 여백)
 * @param prevBottom 앞 조각 밑변 y — 쪽 경계에 걸친 세로 병합 칸 글을 가린다 (mergeStraddlingCells)
 * @returns split — 경계 행을 쪼개진 행으로 보고 합쳤는지
 */
export function joinSplitParts(prev: IRTable, pcx: number[], curr: IRTable, ccx: number[], dx = 0, prevBottom?: number, lex?: WrapLexicon): { table: IRTable; colXs: number[]; split: boolean; header: boolean; headerRows: number; headerAt: number } | null {
  if (pcx.length !== prev.cols + 1 || ccx.length !== curr.cols + 1) return null
  const { U, map } = unionCoords(pcx, ccx)
  const cxU = ccx.map(v => map.get(v) ?? v)
  const cols = U.length - 1
  if (cols < 1) return null
  const pa = anchorsOf(prev)
  // 뒤 조각은 되풀이 머리 행 판정(앞 세 행까지)에 쓸 앞 행만 앵커로 푼다
  const caHead = anchorsOf(curr, Math.min(curr.rows, 3))

  // 반복 머리 행 — 한컴은 머리 칸이 있는 표만 조각마다 머리 행(여러 줄일 수 있음)을 되풀이한다. 표 첫 조각은 머리 행 위에
  // 제목 상자가 붙어 나올 수 있어(편람 [별표 4] "[별표4] <개정…>" 행) 앞 조각 두 행 아래까지 어긋나게 맞춰 본다 (어긋난 맞춤은 글 있는 행만)
  // 쪽 경계가 앞 조각 밑변·뒤 조각 윗변 모두 괘선 없이 열렸으면 행이 갈려 넘어간 것이다 — 뒤 조각 첫 행은 갈린 칸의 이어짐이지
  // 되풀이 머리 행이 아니다. 뒤쪽 쪽부터 이어 붙여 앞 조각 첫 행도 앞 쪽에서 갈려 온 같은 글 조각이면 머리 행으로 보고 지웠다
  // (창업기획자 행정처분 세부기준: 쪽마다 바닥 행 "시정명령, 업무정지 / 명령 6개월 또는 지원중단 3년" 의 이어짐 넷 중 둘이 빠짐)
  const cutOpen = (() => { const u = ROW_RULES.get(prev), d = ROW_RULES.get(curr); return !!u && !!d && !u.bottom && !d.top })()
  let skip = 0, head = 0
  while (!cutOpen && skip < Math.min(3, curr.rows - 1, prev.rows) && rowText(caHead, skip) !== "" && rowText(caHead, skip) === rowText(pa, skip)) skip++
  for (let h = 1; h <= 2 && !skip && !cutOpen; h++) {
    head = h
    while (skip < Math.min(3, curr.rows - 1, prev.rows - h) && hasText(rowText(caHead, skip)) && rowText(caHead, skip) === rowText(pa, h + skip)) skip++
  }
  // 되풀이 머리 행은 원래 머리 행과 칸 자리(x 범위)까지 같다 — 한컴은 머리 행을 같은 칸 기하로 다시 그린다(짝·홀 쪽 여백만큼 통째로
  // 옮겨질 뿐). 글만 같고 칸 자리가 다르면 같은 머리를 단 새 표다(경찰복제 특수복식 "경찰악대원" 11×5 다음 쪽 "도형 | 형태 및 규격 |
  // 색상 및 재질" 11×5: 칸 경계가 2.8~8.5pt 어긋남, HWPX 두 표). 글 없는 행은 머리 행 증거가 아니라 거기서 되풀이를 끊는다
  const sameSpans = (u: Anchor[], d: Anchor[]): boolean => {
    if (u.length !== d.length || !u.length) return false
    const shift = pcx[u[u.length - 1].c + u[u.length - 1].cs] - ccx[d[d.length - 1].c + d[d.length - 1].cs]
    return u.every((a, n) => Math.abs(pcx[a.c] - ccx[d[n].c] - shift) <= CONTINUATION_COL_TOL && Math.abs(pcx[a.c + a.cs] - ccx[d[n].c + d[n].cs] - shift) <= CONTINUATION_COL_TOL)
  }
  for (let k = 0; k < skip; k++) {
    if (sameSpans(pa.filter(a => a.r === head + k), caHead.filter(a => a.r === k))) continue
    if (hasText(rowText(caHead, k))) return null
    skip = k
  }

  // 조각 경계 → 합집합 열 번호 (칸마다 indexOf 를 다시 부르지 않게 경계마다 한 번)
  const pcxIdx = pcx.map(v => indexOf(U, v))
  const cxUIdx = cxU.map(v => indexOf(U, v))
  const rows = prev.rows + curr.rows - skip
  // 뒤 조각 열이 합집합 열과 하나하나 같다(옮김 없음, 새 경계 없음, 앞 조각 왼쪽에 빠진 열 없음). 뒤 조각 칸을 같은 열에 그대로 놓는다
  let cxSameCol = dx === 0 && cols === curr.cols && !(U[1] <= pcx[0] + PART_COL_TOL)
  if (cxSameCol) {
    for (let c = 0; c <= curr.cols; c++) if (cxUIdx[c] !== c) { cxSameCol = false; break }
  }
  const currMeta = JOINED_PARTS.get(curr)

  const makeEmptyRow = (): IRCell[] => {
    const row: IRCell[] = new Array(cols)
    for (let c = 0; c < cols; c++) row[c] = { text: "", colSpan: 1, rowSpan: 1 }
    return row
  }

  const grid: IRCell[][] = new Array(rows)
  const owner: (Anchor | null)[][] = new Array(rows)
  for (let r = 0; r < prev.rows; r++) {
    grid[r] = makeEmptyRow()
    owner[r] = new Array<Anchor | null>(cols).fill(null)
  }

  /** 보이는 변 곁정보(cell-edges)를 가진 칸을 놓았나 — 그러면 빈 자리 채움 칸도 자기 테두리 없는 칸으로 둔다 */
  let edged = false
  const place = (a: Anchor, idx: number[], rowOff: number, shift = 0): boolean => {
    const c1 = idx[a.c], c2 = idx[a.c + a.cs]
    if (c1 < 0 || c2 <= c1) return false
    const r = a.r + rowOff
    const placed: Anchor = { r, c: c1, rs: a.rs, cs: c2 - c1, cell: a.cell }
    for (let dr = 0; dr < a.rs; dr++) {
      const rr = r + dr
      if (rr < rows) {
        const oRow = owner[rr]
        for (let dc = c1; dc < c2; dc++) oRow[dc] = placed
      }
    }
    const copy: IRCell = { ...a.cell, colSpan: c2 - c1, rowSpan: a.rs }
    grid[r][c1] = copy
    // 곁정보는 복사한 칸으로 옮긴다 — 세 쪽 넘게 이어질 때 다음 이음(글줄)과 후행 빈 열 정리(그림 칸)가 본다
    const lines = CELL_LINES.get(a.cell)
    if (lines) CELL_LINES.set(copy, shift ? lines.map(l => ({ ...l, l: l.l + shift, r: l.r + shift })) : lines)
    if (IMAGE_CELLS.has(a.cell)) IMAGE_CELLS.add(copy)
    carrySoftWraps(a.cell, copy)
    const edges = CELL_EDGES.get(a.cell)
    if (edges) { CELL_EDGES.set(copy, edges); edged = true }
    return true
  }

  // 채움 칸(클립 없던 자리)은 놓지 않는다 — 빈 자리로 남아 아래 세로 병합 잇기가 채운다
  for (const a of pa) if (!FILLER_CELLS.has(a.cell) && !place(a, pcxIdx, 0)) return null
  const prevEdged = edged
  // 뒤 조각이 이미 이은 표(세 쪽 넘게, 뒤쪽부터 잇는다)이고 열이 그대로면 쪽 경계 근처 행만 새로 짜고 그 아래 행은 뒤 조각 행 배열을
  // 그대로 쓴다. 쪽마다 뒤쪽 행 전체를 다시 복제하면 쪽 수의 제곱 시간이다. 뒤 조각은 이 잇기로 버려지는 중간 표다. 공유한 행은
  // 이 함수와 뒤 단계가 고치지 않는다(쪼개진 행 합치기·세로 병합 잇기는 경계 근처 새로 짠 행과 앞 조각 행만 고친다).
  // 앞 조각에 곁정보 칸이 있으면 공유한 행의 채움 칸에도 NO_EDGES 가 달려 있어야 같은 결과다(currMeta.edged)
  const canShareTail = cxSameCol && !!currMeta && (!prevEdged || currMeta.edged)

  const first = prev.rows
  /** 새로 짠 뒤 조각 행의 끝(뒤 조각 행 번호, 이은 표 행 번호). 그 뒤는 공유 행이다 */
  let eagerCurrEnd = curr.rows
  let eagerEnd = rows
  /** owner 가 공유 행까지 다 찼나. 표 전체를 훑는 판정만 ensureFullOwner 로 채운다 */
  let ownerComplete = true

  if (canShareTail) {
    // 새로 짤 행: 되풀이 머리 행이 덮은 행까지와 경계 뒤 두 행, 거기서 시작한 칸이 덮는 행, 앞 조각 마지막 행에서 이어 늘릴 열이
    // 뒤 조각 칸을 만날 때까지(세로 병합 잇기가 보는 범위)
    edged = prevEdged || currMeta.edged
    let headerReach = skip
    for (const a of caHead) if (a.r < skip && a.r + a.rs > headerReach) headerReach = a.r + a.rs
    let limitCurr = Math.min(curr.rows, Math.max(headerReach, skip + 2))
    const openCols = new Uint8Array(cols)
    let openCount = 0
    for (let c = 0; c < cols; c++) {
      if (owner[first - 1]?.[c] !== null) { openCols[c] = 1; openCount++ }
    }
    const cov = new Map<number, boolean>()
    for (const a of caHead) {
      if (a.r < skip && a.r + a.rs > skip) {
        for (let rr = skip; rr < Math.min(curr.rows, a.r + a.rs); rr++) {
          for (let dc = a.c; dc < a.c + a.cs; dc++) cov.set(rr * cols + dc, true)
        }
      }
    }
    let rc = skip
    while (rc < limitCurr) {
      const r = rc + prev.rows - skip
      grid[r] = makeEmptyRow()
      owner[r] ??= new Array<Anchor | null>(cols).fill(null)
      const cRow = curr.cells[rc]
      if (cRow) {
        for (let c = 0; c < cols; c++) {
          if (cov.has(rc * cols + c)) continue
          const cell = cRow[c]
          if (!cell) continue
          const rs = cell.rowSpan, cs = cell.colSpan
          if (rs > 1 || cs > 1) {
            for (let dr = 0; dr < rs; dr++) {
              for (let dc = 0; dc < cs; dc++) if (dr || dc) cov.set((rc + dr) * cols + c + dc, true)
            }
          }
          if (FILLER_CELLS.has(cell)) continue
          if (rc + rs > limitCurr) limitCurr = Math.min(curr.rows, rc + rs)
          const placed: Anchor = { r, c, rs, cs, cell }
          for (let dr = 0; dr < rs && r + dr < rows; dr++) {
            const rr = r + dr
            owner[rr] ??= new Array<Anchor | null>(cols).fill(null)
            for (let dc = c; dc < c + cs; dc++) owner[rr][dc] = placed
          }
          const copy: IRCell = { ...cell, colSpan: cs, rowSpan: rs }
          grid[r][c] = copy
          const lines = CELL_LINES.get(cell)
          if (lines) CELL_LINES.set(copy, lines)
          if (IMAGE_CELLS.has(cell)) IMAGE_CELLS.add(copy)
          carrySoftWraps(cell, copy)
          const edges = CELL_EDGES.get(cell)
          if (edges) { CELL_EDGES.set(copy, edges); edged = true }
        }
      }
      if (openCount > 0) {
        for (let c = 0; c < cols; c++) {
          if (openCols[c] && owner[r][c] !== null) { openCols[c] = 0; openCount-- }
        }
        if (openCount > 0 && rc + 1 === limitCurr && limitCurr < curr.rows) limitCurr++
      }
      rc++
    }
    eagerCurrEnd = limitCurr
    eagerEnd = prev.rows - skip + eagerCurrEnd
    // 나머지는 뒤 조각 행 배열 그대로 쓴다. 칸 복사·채움 칸 표시·곁정보는 뒤 조각을 이을 때 이미 했다
    for (let r = eagerEnd, src = eagerCurrEnd; src < curr.rows; r++, src++) grid[r] = curr.cells[src]
    ownerComplete = eagerCurrEnd >= curr.rows
  } else {
    for (let r = prev.rows; r < rows; r++) {
      grid[r] = makeEmptyRow()
      owner[r] = new Array<Anchor | null>(cols).fill(null)
    }
    const ca = anchorsOf(curr)
    for (const a of ca) {
      if (a.r < skip || FILLER_CELLS.has(a.cell)) continue
      if (!place(a, cxUIdx, prev.rows - skip, dx)) return null
    }
  }

  // 뒤 조각 첫 행부터 비어 있는 열 — 앞 조각 마지막 행에서 그 열을 덮던 칸의 세로 병합을 잇는다
  for (let c = 0; c < cols; c++) {
    const above = owner[first - 1]?.[c]
    if (!above) continue
    let r = first
    while (r < eagerEnd && owner[r][c] === null) r++
    if (r === first) continue
    // 이어 늘릴 칸은 그 열 폭을 전부 덮는 칸이어야 한다 — 자기 폭 안의 모든 열이 같은 구간만큼 비어 있을 때만
    const span = r - first
    let ok = true
    for (let dc = above.c; dc < above.c + above.cs && ok; dc++) {
      for (let rr = first; rr < first + span; rr++) if (owner[rr][dc] !== null) { ok = false; break }
    }
    if (!ok) continue
    const newRs = above.rs + span
    grid[above.r][above.c].rowSpan = newRs
    const grown: Anchor = { ...above, rs: newRs }
    for (let rr = above.r; rr < above.r + newRs; rr++) for (let dc = above.c; dc < above.c + above.cs; dc++) owner[rr][dc] = grown
  }

  // 아무 칸도 덮지 않은 자리는 채움 칸으로 남긴다 — 이 표가 다시 앞 쪽 조각과 이어질 때(세 쪽 넘게) 빈 자리로 보고 세로 병합을 잇게
  // (공유한 행 eagerEnd 부터는 뒤 조각을 이을 때 이미 표시했다)
  for (let r = 0; r < eagerEnd; r++) for (let c = 0; c < cols; c++) if (owner[r][c] === null) FILLER_CELLS.add(grid[r][c])
  // 채움 칸은 자기 테두리가 없다 — 곁정보 없는 칸은 layout-frames 가 네 변 다 보이는 칸으로 본다 (둘레 칸의 변이 선을 댄다)
  if (edged) for (let r = 0; r < eagerEnd; r++) for (let c = 0; c < cols; c++) if (owner[r][c] === null) CELL_EDGES.set(grid[r][c], NO_EDGES)
  // 앞 조각 왼쪽에 빠진 열(prevLacksLeftCols) — 쪽 전체를 덮은 세로 병합 칸이 그 쪽에서 클립 없이 지나간 자리다. 쪼개진 행 판정에는 두
  // 조각 경계를 가로지르는 한 칸으로 보인다(뒤 조각 첫머리 빈 자리까지). "두 쪽 모두 클립 없는 빈 칸 조각" 증거로 쓰면 조세특례 국가전략기술
  // "반도체" 칸 옆 "너. …" / 다음 쪽 "더. …" 가 한 행으로 합쳐진다. 채움 칸 표시는 그대로라 앞 쪽 조각과 다시 이을 때 세로 병합으로 이어진다.
  // 빠진 열이 있으면 행을 공유하지 않으니(cxSameCol) 이 열은 늘 새로 짠 행 안에서 끝난다
  for (let c = 0; c < cols && U[c + 1] <= pcx[0] + PART_COL_TOL; c++) {
    let r = prev.rows
    while (r < eagerEnd && owner[r][c] === null) r++
    const through: Anchor = { r: 0, c, rs: r, cs: 1, cell: grid[0][c] }
    for (let rr = 0; rr < r; rr++) owner[rr][c] = through
  }
  const table: IRTable = { rows, cols, cells: grid, hasHeader: prev.hasHeader, ...(prev.caption ? { caption: prev.caption } : {}) }
  // 공유한 행의 owner 는 표 전체를 훑는 판정(완성행 증거·열린 변 확인)이 처음 물을 때 채운다. 뒤 조각 칸이 그 자리에 그대로 있어
  // 칸 자체가 앵커다(채움 칸은 비워 둔다)
  const ensureFullOwner = (): void => {
    if (ownerComplete) return
    ownerComplete = true
    const tailLen = table.rows - eagerEnd
    if (tailLen <= 0) return
    let cov: Uint8Array | undefined
    for (let r = eagerEnd; r < table.rows; r++) {
      owner[r] ??= new Array<Anchor | null>(cols).fill(null)
      const row = table.cells[r]
      if (!row) continue
      for (let c = 0; c < cols; c++) {
        if (cov?.[(r - eagerEnd) * cols + c]) continue
        const cell = row[c]
        if (!cell) continue
        const rs = cell.rowSpan, cs = cell.colSpan
        if (rs > 1 || cs > 1) {
          cov ??= new Uint8Array(tailLen * cols)
          const maxDr = Math.min(rs, table.rows - r)
          const maxDc = Math.min(cs, cols - c)
          for (let dr = 0; dr < maxDr; dr++) {
            for (let dc = 0; dc < maxDc; dc++) if (dr || dc) cov[(r + dr - eagerEnd) * cols + c + dc] = 1
          }
        }
        if (FILLER_CELLS.has(cell)) continue
        const placed: Anchor = { r, c, rs, cs, cell }
        const maxDr = Math.min(rs, table.rows - r)
        const maxDc = Math.min(cs, cols - c)
        for (let dr = 0; dr < maxDr; dr++) {
          const rr = r + dr
          owner[rr] ??= new Array<Anchor | null>(cols).fill(null)
          for (let dc = c; dc < c + maxDc; dc++) owner[rr][dc] = placed
        }
      }
    }
  }
  // 쪽 경계 괘선 — 두 조각 모두 칸 밑변마다 괘선을 긋는데 앞 조각 밑변·뒤 조각 윗변만 안 그었으면(open) 쪼개진 행 증거다(mergeSplitRow 3).
  // 두 쪽 모두 쪽 경계에 괘선을 그었으면(ruled) 칸 조각 이어짐만으로는 세로 병합 칸이 넘어간 새 행과 못 가른다. 짝·홀 쪽으로 옮겨 맞댄
  // 조각(shifted)은 쪽마다 새로 놓인 상자일 수 있다 — 한 칸 제목 행을 되풀이했으면(편람 "작 성 방 법" 상자 "1. … 8." / "9. …", HWPX 는
  // 두 표) 목록 번호 이어짐을 증거로 쓰지 않고, 아니어도 앞 조각 목록 번호가 둘 이상일 때만 쓴다 (편람 전송상태값 상자 "…가. …" / "나. …")
  const pr = ROW_RULES.get(prev), cr = ROW_RULES.get(curr)
  const shifted = dx !== 0
  const headTextCount = caHead.filter(a => a.r < skip && a.cell.text.trim()).length
  const cut: Cut = {
    open: !!pr && !!cr && !pr.bottom && !cr.top && pr.innerOpen + cr.innerOpen === 0 && pr.innerRuled + cr.innerRuled > 0,
    ruled: !!pr && !!cr && pr.bottom && cr.top,
    list: !shifted ? "any" : skip > 0 && headTextCount < 2 ? "none" : "multi",
  }
  let partial = !skip && cols === prev.cols && cols === curr.cols && cut.ruled && prevBottom !== undefined ? partialAlignedLabelCells(table, owner, first, ensureFullOwner) : undefined
  if (partial && (continuesAcross(partial.context.upper, partial.context.lower, U[partial.context.c], U[partial.context.c + partial.context.cs]) || clauseContinues(partial.context.upper, partial.context.lower) || quantityContinues(partial.context.upper, partial.context.lower)
    || !continuesAcross(partial.value.upper, partial.value.lower, U[partial.value.c], U[partial.value.c + partial.value.cs]) || startsNewItem(partial.value.upper.text, partial.value.lower.text))) partial = undefined
  const selected = partial ? new Set([partial.label.c, partial.value.c]) : undefined
  // 검증된 두 셀의 열 범위는 서로 겹치지 않는다. 이 모드에서는 독립 문맥행을 다시 합치지 않는다.
  let split = !selected && rows > prev.rows && mergeSplitRow(table, owner, prev.rows, U, false, cut, lex, ensureFullOwner)
  // 세로 병합 칸을 이은 뒤 다시 본다 — 뒤 조각 이름표가 여러 행을 덮어 쪼개진 행 판정에서 빠졌던 행("일몰설정 / 예외기준" 이름표 옆
  // "…적용 되어야 / 하는 규제", 규제영향분석서)은 이름표가 한 칸이 되면 칸 조각 이어짐으로 판정된다
  // 글 이어짐이나 같은 완성행의 증거로만 잇고, 이어 늘린 빈 칸 조각만으로 행을 합치지 않는다.
  if (rows > prev.rows && !split && prevBottom !== undefined && mergeStraddlingCells(table, owner, prev.rows, prevBottom, lex, U, selected, ensureFullOwner) && !selected) split = mergeSplitRow(table, owner, prev.rows, U, true, { ...cut, open: false }, lex, ensureFullOwner)
  // 이은 표의 괘선 — 세 쪽 넘게 이어질 때 앞 조각과 다시 견준다. 잇지 않은 쪽 경계는 칸 밑변 하나로 센다
  if (pr && cr) {
    const cutRuled = pr.bottom || cr.top
    ROW_RULES.set(table, { top: pr.top, bottom: cr.bottom, innerRuled: pr.innerRuled + cr.innerRuled + (!split && cutRuled ? 1 : 0), innerOpen: pr.innerOpen + cr.innerOpen + (!split && !cutRuled ? 1 : 0) })
  }
  JOINED_PARTS.set(table, { edged })
  // 공유한 행 자리. markJoinedPages 가 뒤 조각에서 이미 단 쪽 표시를 다시 달지 않게 (쪼개진 행을 합쳤으면 한 행 당겨진다)
  if (canShareTail && eagerCurrEnd < curr.rows) {
    SHARED_TAIL.set(table, { from: split ? eagerEnd - 1 : eagerEnd, curr, off: table.rows - curr.rows, copied: true })
  }
  // 머리 행 증거는 되풀이된 행에 글 있는 칸이 둘 이상일 때만 — 한 칸짜리 제목 행은 같은 제목의 상자를 쪽마다 새로 놓은 것과 구별이
  // 안 된다 (편람 기안문 "작성방법" 상자가 짝·홀 쪽에 하나씩 놓여 한 표로 이어졌다, HWPX 는 두 표)
  return { table, colXs: U, split, headerRows: skip, headerAt: skip ? head : 0, header: headTextCount >= 2 }
}

/**
 * 쪽 경계에 걸친 세로 병합 칸 — 행은 새로 시작해도(쪼개진 행 아님) 앞 쪽에서 두 행 이상 덮은 칸의 짧은 글(가운데 정렬)이 앞 조각
 * 바닥에 붙어 있으면 그 글은 쪽 경계에 걸쳐 다음 쪽 첫 행 칸으로 이어진다 (시험기준표 분류 칸 "건축구조용 표면처리 / 경량형강
 * (KS D 3854)"·"석고보드 / (GB-R)"). 두 칸을 한 세로 병합 칸으로 잇는다. 쪽 넘김 후보를 HWPX 로 대조한 세 세트(시험기준표·법령 별표
 * 2세트)에서 이 모양 11건이 모두 같은 칸 — 새 분류 칸은 글이 칸 가운데라 앞 조각 바닥에서 떨어져 있고, 긴 글 칸은
 * 줄 수로 거른다(위→아래로 차 바닥에 닿아도 다음 쪽이 새 칸일 수 있다: 복제 규칙 "라. 항공경찰관 점퍼 …" 12줄 → "마. …").
 * 쪽 경계가 행 묶음 안을 지날 때만 본다 — 다른 열 칸이 경계를 넘어 이어져야 한다(뒤 조각 첫 행 자리에 클립 없음, 11건 모두).
 * 모든 칸이 경계에서 끝나면 다음 쪽 첫 행은 새 묶음이다 (연락처 표 되풀이된 "<공동>" 5건, 과제 목록 두 행 칸 "4-29" 한 줄이
 * 바닥 가까이 있어도 다음 쪽 "4-30" 은 새 과제)
 */
function mergeStraddlingCells(table: IRTable, owner: (Anchor | null)[][], first: number, prevBottom: number, lex?: WrapLexicon, colXs?: number[], selected?: Set<number>, ensureOwner?: () => void): boolean {
  const last = first - 1
  const straddles = owner[first].some((o, c) => o !== null && o === owner[last][c])
  // 뒤 조각 첫 행에서 글 있는 새 칸이 처음 나오는 열 — 빈 이어짐은 그보다 왼쪽(이름표 열)만 본다. 왼쪽 이름표 열에 새 묶음 이름이
  // 있으면 그 행은 새 묶음이고 오른쪽 빈 칸(비고)은 새 칸이다(시험기준표 "드레인보드" 행 비고 칸)
  let firstNew = table.cols
  for (let c = 0; c < table.cols; c++) {
    const d = owner[first][c]
    if (d && d.r === first && d !== owner[last][c] && hasContent(table.cells[d.r][d.c])) { firstNew = c; break }
  }
  // 두 조각 글이 문서 어휘로 어절 중간에서 갈린 열이 하나라도 있으면(줄 꺾임 이음 "") 쪽 경계가 세로 병합 칸들을 가로질러 자른
  // 것이다 — 같은 모양(앞 조각 한 행 → 뒤 조각 여러 행)의 다른 이름표 칸도 글 위치(바닥 근접)와 무관하게 잇는다
  // (시험기준표 "급속함수량측 / 정기 사용불가" 옆 "시멘트안정처리 / 기층", 문서 안 "…측정기")
  let midWord = false
  if (lex) for (let c = 0; c < table.cols && !midWord;) {
    const u = owner[last][c], d = owner[first][c]
    if (!u) { c++; continue }
    c = u.c + u.cs
    if (!d || d === u || u.r + u.rs - 1 !== last || d.r !== first || d.c !== u.c || d.cs !== u.cs) continue
    // 쪽 경계 병합 모양(앞 조각 끝 행 한 칸 → 뒤 조각 여러 행)인 열에서, 두 글자+두 글자 문서 어휘 증거로만 (줄 꺾임 판정의 한 글자
    // 쌍·조각 규칙은 칸 조각 쌍에 잡음이 많다 — "경도 / 체결 축력", "슬럼프 … / 공기량")
    if (u.r !== last || d.rs < 2) continue
    const tail = table.cells[u.r][u.c].text.trim().split(/\s+/).pop() ?? "", head = table.cells[first][d.c].text.trim().split(/\s+/)[0] ?? ""
    if (/^[가-힣]{2,}$/.test(tail) && /^[가-힣]{2,}/.test(head) && lex.evidence2(tail, head) === "") midWord = true
  }
  // 긴 글 칸도 글이 이어지면 쪽 경계에 걸친 칸이다 — 다른 열 칸이 경계를 넘어 이어지고(straddles) 앞 조각에서 여러 행을 덮은 칸의 끝줄이
  // 칸 오른끝까지 차 문장이 다음 쪽 칸으로 넘어갔다(continuesAcross). 같은 모양(앞 조각 행 범위·뒤 조각 행 수)의 옆 칸도 줄 수·바닥 거리와
  // 무관하게 같은 병합 칸의 나머지다 (경찰복제 특수복식 교통경찰관 17→18쪽: "…주머니를 작게 한" / "다. 나) 하의 …" 옆 색상 칸
  // "가) 상의" / "(1) 아이보리화이트색" — HWPX 두 칸 모두 3행 병합). 끝줄이 짧게 끝난 긴 칸("라. 항공경찰관 점퍼" 12줄 → "마.")은 해당 없다
  const crossed = new Set<string>()
  const shape = (u: Anchor, d: Anchor): string => `${u.r}:${u.rs}:${d.rs}`
  if (straddles && colXs) for (let c = 0; c < table.cols;) {
    const u = owner[last][c], d = owner[first][c]
    if (!u) { c++; continue }
    c = u.c + u.cs
    if (!d || d === u || u.r + u.rs - 1 !== last || d.r !== first || d.c !== u.c || d.cs !== u.cs || u.rs < 2) continue
    const a = table.cells[u.r][u.c], b = table.cells[first][d.c]
    if (hasContent(a) && hasContent(b) && continuesAcross(a, b, colXs[u.c], colXs[u.c + u.cs])) crossed.add(shape(u, d))
  }
  // 다른 열이 다음 항목으로 새 행을 열었나("가) …" / 다음 쪽 "나) …") — 그 옆에서 글이 쪽을 넘어 이어지는 칸은 두 행을 덮는 칸이다
  let itemBreak = false
  for (let c = 0; c < table.cols && !itemBreak;) {
    const u = owner[last][c], d = owner[first][c]
    if (!u) { c++; continue }
    c = u.c + u.cs
    if (d && d !== u && d.r === first) itemBreak = nextItemHead(table.cells[u.r][u.c].text, table.cells[d.r][d.c].text)
  }
  let merged = false
  for (let c = 0; c < table.cols;) {
    const u = owner[last][c], d = owner[first][c]
    if (!u) { c++; continue }
    c = u.c + u.cs
    if (!d || d === u || u.r + u.rs - 1 !== last || d.r !== first || d.c !== u.c || d.cs !== u.cs) continue
    const a = table.cells[u.r][u.c], b = table.cells[first][d.c]
    if (selected && !selected.has(u.c)) continue
    // 글이 칸 오른끝까지 차 다음 쪽 칸으로 이어진 칸 — 다른 열이 다음 항목으로 새 행을 열고(itemBreak) 경계를 넘어 이어지는 칸도
    // 있으면(straddles) 앞 조각 끝 행 하나·뒤 조각 한 행이어도 쪽 경계에 걸친 병합 칸이다(보안심사대행기관 처분기준 "2) … 대행기관
    // 지정기" / 다음 쪽 "준에 미달하게 된 경우" 옆 "가) …" / "나) …"). 항목 증거가 없으면 좁은 칸을 우연히 채운 끝줄과 못 가른다
    // (시험기준표 "겉모양, 치수, 무게" / 다음 쪽 "화학성분" 은 두 행). 뒤 조각이 새 항목 머리로 열면 끝줄이 우연히 찬 것이다
    // (총포화약법 행정처분기준 "커. … 2) 2회 이상 위반" / 다음 쪽 "터. 수출하기 위한 …")
    const flowsOn = itemBreak && straddles && !!colXs && hasContent(a) && hasContent(b) && longLastLine(a) && !startsNewItem(a.text, b.text)
      && continuesAcross(a, b, colXs[u.c], colXs[u.c + u.cs])
    // 빈 이어짐 — 앞 조각에서 두 행 이상 덮은 이름표 칸 아래 뒤 조각 첫 칸이 비었으면 그 칸의 나머지다. 새 묶음이면 이름표가 있다
    // (aift 기업 현황 "자본잠식현황" 앞 쪽 2행 + 다음 쪽 빈 4행, "자본총계" 2행 + 빈 1행 — 모든 칸이 쪽 경계에서 끝나도).
    // 글이 이어진 칸과 같은 모양(crossed)이면 아래 짧은 글 조건을 보지 않는다
    // 바깥 테두리는 닫혀 있고 쪽 경계만 열린 셀은 글 위치와 무관하게 이어진다. 옆 그림 칸은
    // 다음 쪽에서 다르게 나뉠 수 있으므로 행 전체 대신 이 셀만 잇는다.
    const openSeam = hasContent(a) && hasContent(b) && hasOpenCellSeam(a, b) && (() => {
      ensureOwner?.()
      return !owner.some((row, r) => {
        if (!r || r === first) return false
        const up = owner[r - 1][u.c], down = row[u.c]
        if (!up || !down || up === down || up.c !== u.c || down.c !== u.c || up.cs !== u.cs || down.cs !== u.cs) return false
        const ue = CELL_EDGES.get(table.cells[up.r][up.c]), de = CELL_EDGES.get(table.cells[down.r][down.c])
        // 같은 열이 원래 가로선 없이 제목·목록을 나누면 열린 쪽 경계도 독립 칸일 수 있다.
        // 공유 경계는 위 칸 밑변과 아래 칸 윗변 중 하나만 있어도 닫힌 변이다.
        return !!ue && !!de && !ue.b && !de.t
      })
    })()
    if (!selected && !openSeam && !flowsOn && !crossed.has(shape(u, d)) && !(u.rs >= 2 && u.c + u.cs <= firstNew && hasContent(a) && !hasContent(b))) {
      if (!straddles && !midWord) continue
      // 앞 조각에 끝 행 하나만 보인 칸도 뒤 조각 칸이 두 행 이상을 덮으면 쪽 경계에 걸친 병합 칸이다(성능시험 TRL 표 "제품화 / 단계",
      // 시험기준표 "플라이애시 / 시멘트(KS L 5211)") — 뒤 조각 한 행 칸은 새 칸일 수 있어 그대로 둔다
      if (u.r >= last && d.rs < 2) continue
      const U = CELL_LINES.get(a)
      if (!U?.length || !hasContent(b)) continue
      if (!(straddles && filledToBottom(U, prevBottom) && clauseContinues(a, b))) {
        if (U.length > STRADDLE_MAX_LINES) continue
        const lu = U[U.length - 1]
        // 앞 조각에 한 행만 보인 칸은 글이 쪽 경계에 걸쳐야 한다(가운데 정렬 병합 칸 글이 바닥 반 줄 안) — 한 행짜리 새 칸 글은 행 가운데에 선다
        if (!midWord && lu.y - prevBottom > (u.r >= last ? STRADDLE_BOTTOM_ONE_ROW : STRADDLE_BOTTOM) * (lu.h || 10)) continue
      }
    }
    appendCell(a, b, !!colXs && continuesAcross(a, b, colXs[u.c], colXs[u.c + u.cs]), lex)
    a.rowSpan = first + d.rs - u.r
    table.cells[first][d.c] = { text: "", colSpan: 1, rowSpan: 1 }
    const grown: Anchor = { ...u, rs: a.rowSpan }
    for (let rr = u.r; rr < u.r + grown.rs; rr++) for (let dc = u.c; dc < u.c + u.cs; dc++) owner[rr][dc] = grown
    merged = true
  }
  return merged
}

/**
 * 칸 안 표 이어짐 — 틀 칸 끝에 놓인 표가 쪽을 넘어 다음 쪽 틀 칸 첫머리에서 머리 행(글 있는 칸 둘 이상)을 되풀이하며 이어진다. 틀 칸은
 * 한 칸이 갈린 것이고 안의 두 조각은 한 표다 — 이은 표 블록을 돌려준다 (간접시계장치 설치기준 [별표 5의6]: 제목·표·주를 한 틀에 담은
 * 1열 표 안 8열 표의 끝 행 "… 1개 설치할 / 것" — 다음 쪽 조각이 머리 두 행을 되풀이한 따로 선 표로 남았다)
 */
function joinNestedParts(u: IRCell, d: IRCell): IRBlock | null {
  const prev = u.blocks?.[u.blocks.length - 1], curr = d.blocks?.[0]
  if (!prev?.table || !curr?.table || !prev.pageNumber || curr.pageNumber !== prev.pageNumber + 1) return null
  const px = TABLE_COLXS.get(prev.table), cx = TABLE_COLXS.get(curr.table)
  if (!px || !cx || !shiftedSame(px, cx, false) || curr.table.cells[0].filter(c => c.text.trim()).length < 2
    || repeatedHeaderRows(prev.table, curr.table) <= 0) return null
  const table = joinClipParts(prev, curr)
  if (!table || table.rows >= prev.table.rows + curr.table.rows) return null
  markJoinedPages(table, prev, curr)
  return { ...prev, table }
}

/** 쪽 경계 괘선과 목록 번호 증거 범위 — joinSplitParts 가 두 조각 곁정보로 정한다 */
interface Cut { open: boolean; ruled: boolean; list: "any" | "multi" | "none" }
/** 칸 글 전체가 온전한 값 하나: 부호·천 단위·소수·백분율·금액과 수량 단위, 값 없음 줄표("-" / "1,030") */
const WHOLE_VALUE = /^(?:[(]?[-−△▲▽+]?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*(?:%|(?:[천만억]|백만|십억)?원|명|건|개소?|대|회)?[)]?|[-−–—])$/
const NO_CUT: Cut = { open: false, ruled: false, list: "any" }

function mergeSplitRow(table: IRTable, owner: (Anchor | null)[][], first: number, colXs: number[], textOnly = false, cut: Cut = NO_CUT, lex?: WrapLexicon, ensureOwner?: () => void): boolean {
  const last = first - 1
  // 열마다 앞 행 칸과 뒤 행 칸을 맞춘다 — 두 행을 다 덮는 세로 병합 칸(앞 쪽에서 넘어와 이어 늘린 칸)은 그대로 두고,
  // 나머지는 앞 행에서 끝나는 칸과 뒤 행에서 시작하는 칸의 열 범위가 같아야 한다
  const pairs: Array<[Anchor, Anchor]> = []
  let carried = false
  // 뒤 조각 첫 행에서 시작하는 한 행 칸이 모두 비고, 글은 앞 조각에서도 여러 행을 덮던 칸의 나머지(뒤 조각에서도 여러 행 칸)뿐이면
  // 그 행은 앞 쪽 끝 행이 갈려 넘어온 띠다 — 새 행이면 한 행 칸에 글이 있다(가산대상 자격증 "전송기술" 행이 갈리고 옆 4행 병합 칸
  // "기술사: … / 기능사: …" 나머지가 다음 쪽 첫 띠를 차지, 다음 행 "전자통신기술" 은 그 아래 — 띠를 새 행으로 두면 91행, HWP 90행)
  const starts: Anchor[] = []
  for (let c = 0; c < table.cols;) { const b = owner[first][c]; if (b && b.r === first) starts.push(b); c = b ? b.c + b.cs : c + 1 }
  const tall = starts.filter(b => b.rs > 1 && hasContent(b.cell))
  const band = !textOnly && tall.length > 0 && starts.every(b => b.rs > 1 || !hasContent(b.cell))
    && tall.every(b => { const a = owner[last][b.c]; return !!a && a.rs > 1 && a.c === b.c && a.cs === b.cs && a.r + a.rs - 1 === last && hasContent(a.cell) })
  for (let c = 0; c < table.cols;) {
    const a = owner[last][c], b = owner[first][c]
    // 두 쪽 모두 클립이 없던 자리 — 글 없는 칸이 쪽을 넘은 부분이다 (행정업무운영 편람 신구조문 대비표: 시행규칙 쪽이 빈 조문 행이
    // 네 쪽에 걸쳐 끊겨 103행 → 119행). 칸이 들어설 수 없는 좁은 열은 조각끼리 왼끝이 조금 어긋나 합집합 격자에 생긴 틈이라 증거가 아니다
    // (서식 쪽마다 왼끝 56.6/58.0 → 1.4pt 틈 열: 바닥글 "210mm×297mm…" 행이 다음 쪽 "(4쪽 중 제3쪽)" 행을 삼켰다)
    if (!a && !b) { if (colXs[c + 1] - colXs[c] >= CARRIED_MIN_COL_W) carried = true; c++; continue }
    if (!a || !b) return false
    if (a !== b) {
      if (a.c !== b.c || a.cs !== b.cs || a.r + a.rs - 1 !== last || b.r !== first) return false
      // 뒤 조각 칸이 여러 행을 덮으면 쪽 경계에 걸친 세로 병합 칸의 나머지다(외국환거래법 "다. 등록 또는 인가의 내용 / 이나 조건을
      // 위반한 경우" 가 다음 쪽 두 행을 덮는다). 앞 쪽 칸이 비었으면 새로 시작한 세로 병합 이름표(가산대상 자격증 빈 칸 아래 "임업"),
      // 앞 쪽에서도 여러 행을 덮었으면 행은 새로 시작하고 이름표만 쪽 경계를 넘은 것이다(과태료 기준 "…준용하는 / 경우를 포함한다)" 옆
      // "5회 | 70만원" / "6회 | 90만원" — mergeStraddlingCells 가 잇는다)
      if (b.rs > 1 && (a.rs > 1 || !hasContent(a.cell)) && !band) return false
      pairs.push([a, b])
    } else if (a.r === last && a.rs === 2) carried = true // 앞 쪽 끝 행에서 시작한 칸을 뒤 쪽 첫 행 빈 자리로만 이어 늘렸다 — 더 아래까지
    // 비어 있으면 뒤 쪽 여러 행을 덮는 세로 병합 칸이다(규제영향분석서 "기타"). 쪼개진 행의 이어진 조각은 첫 행 띠 하나다
    c = a.c + a.cs
  }
  // 뒤 쪽 칸 조각의 글 없는 클립은 증거가 아니다 — 한컴 PDF 판(1.3.0.546·538)과 칸에 따라 이어진 빈 조각에도 클립을 깐다
  // (법령 별표 쪼개진 행 17건에 있음). 앞 쪽 빈 칸 뒤에 글이 오는 것만 새 칸 증거다 (글은 칸 위에서부터 흐른다)
  const newCell = pairs.some(([u, d]) => !hasContent(u.cell) && hasContent(d.cell))
  // 글줄은 격자에 놓은 복사본 칸에서 본다 — 옮겨 맞댄 뒤 조각(짝·홀 쪽·단 넘김)은 복사본에만 옮긴 글줄이 있다
  const cell = (a: Anchor): IRCell => table.cells[a.r][a.c]
  // 번호 열이 다음 차례로 이어지면 새 행이다 — 쪼개진 행의 이어진 조각은 번호 칸이 빈다. 옆 칸 끝줄이 마침 칸을 꽉 채워 글 이어짐으로
  // 보였다(허용물질 "12 | 사람의 배설물(오줌만인 경우는 제외한다)" 다음 쪽 "13 | 벌레 등 자연적으로 생긴 유기체")
  const serial = (c: IRCell): number | null => { const t = flowText(c.text).trim(); return /^\d{1,3}$/.test(t) ? +t : null }
  if (pairs.some(([u, d]) => { const a = serial(cell(u)), b = serial(cell(d)); return a !== null && b === a + 1 })) return false
  if ((cut.ruled || cut.open) && hasNumberedRowSequence(table, owner, first, cut.open)) return false
  if (cut.ruled && matchesIndependentRowPair(table, owner, first, ensureOwner)) return false
  // 글 있는 열 쌍이 둘 이상이면 세로 병합 칸만 넘어가고 행은 새로 시작하는 표(규제영향분석서 "10.영향평가 여부" 옆 "기술영향평가 |
  // 경쟁영향평가 | …" / 다음 쪽 "해당없음 | 해당없음 | …")와 가려야 한다. 쪼개진 행 증거로 쓰는 경우 —
  //  · 글 있는 뒤 조각 칸이 모두 여러 행을 덮는다: 쪽 경계에 걸린 행의 세로 병합 칸들이 함께 넘어갔다. 새 행이면 한 행 칸이 적어도
  //    하나 있다 (선관위 자격증 "방송 / 통신"·"기술사 / (자격증종류는 …)" 가 다음 쪽 두 행을 덮고, 옆 "통신사" 칸은 클립 없이 이어진다)
  //  · 쪽 경계에 괘선이 없고 글 쌍 하나라도 줄 넘침이다 (양곡가공업자 "영업정지 / 3개월")
  // 이때 다른 열의 한 줄 끝난 글은 칸 안 문단 경계다(선관위 "기능장" / "기사(6) …") — 끝난 이름표 모순(lineEnded)을 보지 않는다.
  // 법령 별표 272건에서 칸 조각 이어짐 + 글 쌍 둘 이상 35건이 모두 쪼개진 행, 표 GT 에서 새 행 1건(위 규제영향분석서, 괘선 있는 쪽 경계)
  const contentPairs = pairs.filter(([u, d]) => hasContent(u.cell) && hasContent(d.cell))
  const nested = !textOnly && pairs.length === 1 ? joinNestedParts(cell(pairs[0][0]), cell(pairs[0][1])) : null
  const carriedSplit = !textOnly && carried && !newCell && (contentPairs.length <= 1 || contentPairs.every(([, d]) => d.rs > 1)
    || (!cut.ruled && contentPairs.some(([u, d]) => wordOverflows(cell(u), cell(d), colXs[u.c], colXs[u.c + u.cs]))))
  if (!nested && !carriedSplit && !band) {
    // 앞 쪽 칸이 한 줄로 끝난 이름표(다음 어절이 들어갈 자리가 남음)인데 뒤 쪽 같은 열에 다른 글이 있으면 그 열은 새 칸이다 — 끝난 칸의
    // 이어진 조각은 글이 없어 클립조차 없다. 다른 열 끝줄이 꽉 찬 것(글 이어짐)보다 이 모순이 앞선다 (편람 [별표 4] 가로 판
    // "8. 글자 | …꽉 찬 끝줄" 다음 쪽 "9. 한글과 함께 적는 외국글자 | 가. 단어를 …", 시험기준표 "액성한계·소성한계 | KS F 2303" 다음 쪽
    // "세립토 비율 | KS F 2309"). 같은 글이면 문단마다 붙는 표지다 (신구조문 대비표 "<신 설>" 이 큰 행 두 조각에 하나씩)
    const norm = (c: IRCell): string => flowText(c.text).replace(/\s+/g, "")
    // 괘선 없는 쪽 경계(아래 3)에 새 칸 증거도 없으면 아래 두 모순은 보지 않는다 — 두 줄 이름표와 칸 안 목록이 쪽 경계에서 갈린 한 행이다
    // (직무교육기관 기준 "안전 | 9) 안전검사기관의 종사자 | 안전검사" 다음 쪽 "검사 | 10) 자율안전검사기관의 종사자": 이름표 "안전 / 검사")
    const openCut = cut.open && !newCell
    if (!openCut && pairs.some(([u, d]) => hasContent(d.cell) && norm(cell(d)) !== norm(cell(u)) && lineEnded(cell(u), colXs[u.c], colXs[u.c + u.cs], cell(d)))) return false
    // 같은 열에 두 조각 모두 온전한 수 하나씩 들었으면 새 행이다. 쪽을 넘은 칸의 수는 한쪽에만 있다. 머리 행을 되풀이하는 사업 목록에서 앞 쪽 끝
    // 사업명이 칸을 거의 채우면 글이 이어지는 것으로 보여 다음 쪽 첫 사업과 부서·금액까지 한 행이 됐다("45,300" / "1,030". 엑셀 PDF 24개 쪽 경계
    // 60곳 중 8곳). 가운데·오른쪽 정렬 금액 칸은 끝난 이름표 판정(lineEnded)에 안 걸린다
    if (!openCut && pairs.some(([u, d]) => WHOLE_VALUE.test(flowText(cell(u).text).trim()) && WHOLE_VALUE.test(flowText(cell(d).text).trim()))) return false
    // 한 칸은 앞 조각 머리 항목의 바로 다음 항목으로 시작하고("커. …" / "터. …"), 다른 칸은 두 조각 모두 서로 다른 한 줄 값이면("법 제47조" /
    // "법 제45조") 새 행이다 — 좁은 칸 끝줄 "2) 2회 이상 위반" 이 꽉 차 보여 다음 쪽 새 행을 앞 행에 잇고 ○ 표시까지 섞었다(총포화약법
    // 행정처분기준, 4.17.0 회귀). 칸 안 목록이 "가. …" / "나. …" 로 이어지는 대비표는 다른 칸 값이 같거나(<신 설>) 비어 있다
    const oneLine = (c: IRCell): boolean => CELL_LINES.get(c)?.length === 1
    if (!openCut && pairs.some(([u, d]) => nextItemHead(cell(u).text, cell(d).text))
      && pairs.some(([u, d]) => hasContent(u.cell) && hasContent(d.cell) && oneLine(cell(u)) && oneLine(cell(d)) && norm(cell(u)) !== norm(cell(d)))) return false
    // 앞 조각에서 여러 행을 덮은 칸에 한 줄만 들었으면 칸이 차지 않아 글이 쪽을 넘을 수 없다 — 뒤 조각 같은 열의 다른 한 줄 값은 새 칸이고
    // 행도 새로 시작한다. 가운데 정렬이라 끝난 이름표 판정(lineEnded)에 안 걸리는 값 열이다(시험기준표 "KS F 3218" 3행 칸 / 다음 쪽
    // "KS M 3705", 옆 칸 "90도 박리 접착 강도(바닥 시트)" 가 꽉 차 글 이어짐으로 보여 "비중" 행을 삼켰다)
    if (cut.ruled && pairs.some(([u, d]) => u.rs >= 2 && hasContent(u.cell) && hasContent(d.cell) && oneLine(cell(u)) && oneLine(cell(d))
      && norm(cell(u)) !== norm(cell(d)))) return false
    const flows = ([u, d]: [Anchor, Anchor]): boolean => continuesAcross(cell(u), cell(d), colXs[u.c], colXs[u.c + u.cs]) || clauseContinues(cell(u), cell(d))
      || quantityContinues(cell(u), cell(d))
    // 괘선 없는 쪽 경계(3)는 글 증거 없이 합친다 — 앞 쪽 빈 칸 뒤 글(새 칸)이 없을 때만 (쪽 끝 빈 행 다음 새 표 행, 노인복지법 운영기준)
    if (!(cut.open && !newCell)) {
      // 그 칸 글이 스스로 이어지지 않는 여러 행 칸은 다음 쪽에서 새로 시작한 세로 병합 칸이다 (시험기준표 "KS D 3502 / KS F 4603" 아래
      // 세 행을 덮는 새 "KS F 4603")
      if (pairs.some(p => p[1].rs > 1 && !flows(p))) return false
      // 다른 글 이어짐 증거는 뒤 조각에서 한 행인 칸에서만 본다 — 여러 행을 덮는 칸은 쪽 경계에 걸친 세로 병합 칸이라 그 글이 이어져도
      // 행은 새로 시작할 수 있다 (특수복식 "2) 여자 경찰 / 공무원 근무복" 칸 옆 "2) 여자 경찰공무원 근무복" 다음 행 "가) 상의 앞면, 뒷면")
      const one = pairs.filter(([, d]) => d.rs === 1)
      if (!matchesCompleteSiblingRow(table, owner, first, ensureOwner) && !matchesCompleteRubricRow(table, owner, first, ensureOwner) && !(cut.ruled && (matchesCompleteContextRow(table, owner, first, ensureOwner) || matchesCompleteAlignedLabelListRow(table, owner, first, ensureOwner))) && !outlineOnly(pairs, cell) && !one.some(flows) && (cut.list === "none" || !one.some(([u, d]) => listContinues(cell(u), cell(d), cut.list === "multi")))) return false
    }
  }
  for (const [u, d] of pairs) {
    appendCell(table.cells[u.r][u.c], table.cells[d.r][d.c], continuesAcross(cell(u), cell(d), colXs[u.c], colXs[u.c + u.cs]), lex)
    // 뒤 조각에서 여러 행을 덮던 칸은 이은 칸이 그만큼 더 덮는다 (아래 줄이기가 경계 행 하나를 뺀다)
    if (d.rs > 1) table.cells[u.r][u.c].rowSpan = u.rs + d.rs
  }
  if (nested) {
    const blocks = cell(pairs[0][0]).blocks!
    blocks.splice(blocks.indexOf(cell(pairs[0][1]).blocks![0]) - 1, 2, nested)
  }
  // 위에서 내려와 두 행에 걸친 세로 병합 칸은 한 행 줄어든다
  for (let r = 0; r < first; r++) for (let c = 0; c < table.cols; c++) {
    const o = owner[r][c]
    if (o && o.r === r && o.c === c && r + table.cells[r][c].rowSpan > first) table.cells[r][c].rowSpan--
  }
  table.cells.splice(first, 1)
  table.rows--
  return true
}

/**
 * 클립 표 두 조각이 한 표의 쪽 넘김인지 보고 이어 붙인다. 열 경계가 같으면 종전처럼 이어짐으로 보고, 다르면
 * 쪽 넘김 기하(앞 조각이 쪽 밑까지, 뒤 조각이 쪽 위부터 — PAGE_EDGE_BAND)와 오른쪽 끝 일치·뒤 조각 왼쪽 끝이 앞 조각
 * 경계 위에 있음을 요구한다(뒤 쪽에 세로 병합 이어진 칸이 비어 왼쪽 열이 빠진 경우). 앞 조각 쪽에서 왼쪽 열이 빠진 경우
 * (prevLacksLeftCols)와 뒤 조각 경계가 모두 앞 조각 경계 위에 있는 경우(양옆 열이 빠진 쪼개진 끝 행)도 잇는다.
 */
export function joinClipParts(prev: IRBlock, curr: IRBlock, pageHeights?: Map<number, number>, lex?: WrapLexicon): IRTable | null {
  const pt = prev.table!, ct = curr.table!
  if (!CLIP_TABLES.has(pt) || !CLIP_TABLES.has(ct)) return null
  const px = TABLE_COLXS.get(pt), cx = TABLE_COLXS.get(ct)
  if (!px || !cx) return null
  let xs = cx, shifted = false, dx = 0, foreign = false, within = false
  if (!shiftedSame(px, cx, false)) {
    // 열 구성이 다르면 쪽 넘김 기하를 반드시 확인 (looksContinued 는 쪽 높이를 모르면 통과시킨다)
    if (!pageHeights?.get(prev.pageNumber!) || !pageHeights?.get(curr.pageNumber!)) return null
    // 짝·홀 쪽 대칭 여백(11.4pt)이나 2단 지면의 단 넘김(420pt)으로 표 전체가 옮겨졌으면 뒤 조각을 앞 조각 자리로 옮겨 맞댄다. 다만
    // 같은 틀 상자가 쪽마다 새로 놓인 것(편람 Q&A 상자 55개)과 가르려고 경계 행이 쪼개진 행이거나 글 있는 머리 행이 되풀이될 때만
    // 잇는다 — 새 상자의 첫 행은 빈 칸이고 앞 상자 끝 행과 칸 짜임이 달라 둘 다 될 수 없다. 이 조건 없이 옮김만 넣으면 연달아
    // 놓인 상자끼리 이어져 편람 −14표 (클립 표 평행 이동 후보 47건 중 같은 표 5건)
    dx = px[px.length - 1] - cx[cx.length - 1]
    // 뒤 조각의 경계가 모두 앞 조각 경계 위에 있으면 옮겨진 것이 아니라 양옆 열이 빠진 조각이다 — 쪼개진 끝 행에서 글이 넘어간 열만
    // 클립이 깔리고 글 없이 넘어간 좌우 열은 클립이 없다(총포 행정처분기준 "너. …전자장치를 임의로 / 제거 또는 훼손" 은 위반사항·적용법령
    // 두 열만 다음 쪽 첫머리에, 9열 중 오른쪽 6열이 빠져 오른끝이 196pt 어긋남). 경계가 우연히 맞물린 새 표와 가르려고 옮긴 조각처럼
    // 쪼개진 행 증거를 요구한다
    within = Math.abs(dx) > CONTINUATION_COL_TOL && cx.length >= 3 && cx.every(x => px.some(p => Math.abs(p - x) <= CONTINUATION_COL_TOL))
    if (Math.abs(dx) > CONTINUATION_COL_TOL && !within) { xs = cx.map(x => x + dx); shifted = true } else dx = 0
    if (!px.some(x => Math.abs(x - xs[0]) <= CONTINUATION_COL_TOL) && !prevLacksLeftCols(prev, px, xs, pageHeights)) return null
    // 뒤 조각이 절 제목 상자 꼴로 시작하고 안쪽 열 경계가 앞 조각 경계 어디에도 맞물리지 않으면 새로 놓인 상자다 — 옮긴 조각처럼
    // 쪼개진 행·글 있는 머리 행 되풀이가 있을 때만 잇는다(서식 7열 표 뒤 다음 쪽 "목 차" 상자, "3 | 기대성과 및 기대효과"·"5 | 시험방법"
    // 번호 머리 상자, "② 세미나, 포럼, 언론 활동" 제목 상자 — tac-img-02·pr-1674). 쪽마다 열 짜임을 바꾸며 이어지는 별표·서식은 첫 행이
    // 앞 쪽 비고의 이어진 문단("가. 제조(수입)업무의 …", 과징금 산정기준)이거나 안쪽 경계 일부가 맞물린다(규제영향분석서)
    // 뒤 조각이 이미 그다음 쪽 조각과 이어진 표면 그 첫 조각의 경계로도 본다 — 뒤쪽 쪽들의 열 짜임이 섞여 들어와 새 상자로 보이면 안 된다
    // (자동차종합검사 시설기준: 셋째 쪽 전폭 행 조각이 다섯째 쪽 "구 분 | 자 격 | 직 무" 조각과 먼저 이어져 둘째 쪽과 끊겼다)
    const unrelated = (b: number[]): boolean => {
      const inner = b.slice(1, -1).map(x => x + dx)
      return inner.length > 0 && !inner.some(x => px.some(p => Math.abs(p - x) <= CONTINUATION_COL_TOL))
    }
    // 첫 행부터 칸이 셋 이상인 뒤 조각도 같다 — 제 열 짜임으로 시작한 새 표다. 한 표의 쪽 넘김이면 두 조각이 한 격자의 경계를 나눠
    // 쓰는데, 안쪽 경계가 하나도 안 맞물리면 합집합 격자는 행마다 제 병합만 남은 짜깁기가 된다(안전보건표지 [별표 6] 1쪽 13열 표 →
    // 2쪽 "4. | 401 녹십자표지 | …" 10열 표, 안쪽 경계 12개·9개 가운데 맞물림 0 — HWPX 두 표). 첫 행이 한 칸인 이어진 문단은 그대로 잇는다
    foreign = unrelated(cx) && unrelated(PART_COLXS.get(ct) ?? cx)
      && (headingRow(ct.cells[0] ?? []) || px.length > FOREIGN_FIRST_ROW_CELLS && anchorsOf(ct, 1).length >= FOREIGN_FIRST_ROW_CELLS)
  }
  const res = joinSplitParts(pt, px, ct, xs, dx, prev.bbox?.y, lex)
  if (!res || ((shifted || foreign || within) && !res.split && !res.header)) return null
  rememberPageHeaders(res.table, prev, curr, res.headerRows, res.headerAt)
  TABLE_COLXS.set(res.table, res.colXs)
  const ys = TABLE_ROWYS.get(pt)
  if (ys) TABLE_ROWYS.set(res.table, ys)
  PART_COLXS.set(res.table, PART_COLXS.get(pt) ?? px)
  CLIP_TABLES.add(res.table)
  return res.table
}

/**
 * 앞 조각에 왼쪽 열이 빠졌나 — 앞 조각 왼끝이 뒤 조각 안쪽 경계 위에 있고 앞 조각이 쪽 머리부터 바닥까지 찼다. 왼쪽 열의 세로 병합
 * 칸이 쪽 전체를 덮고 그 쪽에 글이 없으면 한컴은 그 칸에 클립을 깔지 않아, 가운데 쪽 조각만 왼쪽 열 없이 나온다(해양경찰 관할구역
 * "동해지방해양경찰청" 칸, 체류자격 첨부서류 "교수(E-1)" 칸). 쪽 전체를 차지한 조각은 표 첫머리가 아니라 사슬 가운데라 머리 행이 없다
 */
export function prevLacksLeftCols(prev: IRBlock, px: number[], xs: number[], pageHeights?: Map<number, number>): boolean {
  const ph = pageHeights?.get(prev.pageNumber!)
  if (!ph || prev.bbox!.y + prev.bbox!.height < ph * (1 - PAGE_EDGE_BAND)) return false
  return xs[0] < px[0] && xs.slice(1, -1).some(x => Math.abs(x - px[0]) <= CONTINUATION_COL_TOL)
}

/** 절 제목 상자 꼴의 첫 행 — 짧은 제목 한 칸(공백 뺀 8자 이하), 원문자로 시작하는 제목 한 칸, 번호 칸 + 제목 칸 */
function headingRow(row: IRCell[]): boolean {
  const heads = row.map(c => flowText(c.text).replace(/\s+/g, "")).filter(Boolean)
  if (heads.length === 1) return heads[0].length <= 8 || /^[①-⑳❶-❿]/.test(heads[0])
  return heads.length === 2 && /^(?:\d{1,2}|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+|[①-⑳❶-❿])$/.test(heads[0])
}

/** 첫 행에서 시작한 머리 병합의 전이적 깊이까지, 글과 앵커 모양이 모두 같을 때만 머리를 통째로 뺀다. -1은 다른 머리. */
export function repeatedHeaderRows(prev: IRTable, curr: IRTable): number {
  if (!rowTextsEqual(prev.cells[0], curr.cells[0])) return 0
  // 머리 행만 푼다. 행 r 의 앵커는 r 행까지로 정해지니 깊이가 늘 때 그 깊이까지 다시 푼다 (큰 표를 쪽마다 통째로 풀지 않게)
  let depth = 1, limit = 1
  let pa = anchorsOf(prev, limit)
  for (let r = 0; r < depth && r < prev.rows; r++) {
    if (r >= limit) pa = anchorsOf(prev, limit = Math.min(prev.rows, depth))
    for (const a of pa) if (a.r === r) depth = Math.max(depth, r + a.rs)
  }
  if (depth >= curr.rows || depth > prev.rows) return -1
  if (limit < depth) pa = anchorsOf(prev, depth)
  const p = pa.filter(a => a.r < depth), d = anchorsOf(curr, depth)
  const norm = (text: string) => flowText(text).replace(/\s+/g, "")
  return p.length === d.length && p.every((a, i) => a.r === d[i].r && a.c === d[i].c && a.rs === d[i].rs
    && a.cs === d[i].cs && norm(a.cell.text) === norm(d[i].cell.text)) ? depth : -1
}

/** 두 행의 셀 텍스트가 모두 동일한지 (공백 정규화 후 비교) */
export function rowTextsEqual(a: IRCell[], b: IRCell[]): boolean {
  if (a.length !== b.length) return false
  const norm = (t: string) => flowText(t).replace(/\s+/g, "")
  for (let i = 0; i < a.length; i++) {
    if (norm(a[i].text) !== norm(b[i].text)) return false
  }
  // 빈 행끼리의 비교는 의미 없음
  return a.some(c => c.text.trim() !== "")
}

/** 쪽 넘김 이음 판정 — 열 경계가 이 거리(pt) 안에서 전부 맞아야 같은 표 */
export const CONTINUATION_COL_TOL = 2
/** 안쪽 열 경계가 앞 조각과 하나도 안 맞물리는 뒤 조각이 새 표 — 첫 행 칸이 이만큼 이상 (제 열 짜임으로 시작), 앞 조각도 열이 이만큼
 *  이상. 1열 앞 조각(별표 제목 틀·서식 머리 칸)은 안쪽 경계가 없어 맞물림을 따질 수 없다 (과징금 부과기준 1쪽 4×1 → 2쪽 6×6, HWPX 한 표) */
const FOREIGN_FIRST_ROW_CELLS = 3

/** 두 조각의 열 경계가 같은가 — allowShift 면 모든 경계가 같은 거리만큼 옮겨진 것도 같다고 본다 (짝·홀 쪽 대칭 여백) */
export function shiftedSame(px: number[], cx: number[], allowShift = true): boolean {
  if (px.length !== cx.length) return false
  const dx = allowShift ? px[px.length - 1] - cx[cx.length - 1] : 0
  return px.every((x, k) => Math.abs(x - cx[k] - dx) <= CONTINUATION_COL_TOL)
}
/** 쪽 넘김 조각 판정 — 앞 조각 밑변이 쪽 아래 이 비율 안, 뒤 조각 윗변이 쪽 위 이 비율 안 (본문 여백 안쪽까지 찬 표) */
export const PAGE_EDGE_BAND = 0.16
