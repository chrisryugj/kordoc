/**
 * 열 짜임이 다른 선 격자 표의 쪽 넘김 병합: 칸 클립이 없는 PDF 에서 한 표가 쪽마다 다른 열 경계로 나뉜 것을 합친다.
 * 클립 표는 part-join 의 joinClipParts, 열 경계가 같은 선 표는 table-parts 의 일반 경로가 맡는다
 */

import type { IRBlock, IRTable } from "../types.js"
import { CELL_LINES, CLIP_TABLES, EMPTY_PARTS, FILLER_CELLS, ROW_RULES, TABLE_COLXS, TABLE_ROWYS, type RowRules } from "./table-meta.js"
import { hasContent } from "./part-continuation.js"
import { CONTINUATION_COL_TOL, anchorsOf, joinSplitParts, shiftedSame } from "./part-join.js"
import type { WrapLexicon } from "./line-wrap.js"
import { minOf } from "./large-arrays.js"

const near = (a: number, b: number): boolean => Math.abs(a - b) <= CONTINUATION_COL_TOL

/** 뒤 조각 열 경계를 2pt 안의 앞 조각 경계 자리로 옮긴다. 선 좌표는 쪽마다 1pt 가까이 어긋난다. 두 경계가 한 자리로 겹치면 null */
function snapTo(px: number[], cx: number[]): number[] | null {
  const out = cx.map(x => px.reduce((best, p) => Math.abs(p - x) < Math.abs(best - x) ? p : best)).map((p, i) => near(p, cx[i]) ? p : cx[i])
  return out.every((x, i) => !i || x > out[i - 1]) ? out : null
}

/** 글줄 크기의 이 배수보다 낮은 글 없는 첫 행은 앞 쪽 행이 넘어온 띠다 (글줄 11pt 표에서 8.8pt·14.0pt) */
const BAND_LINES = 1.5
/** 선 격자는 쪽 경계의 윗변·밑변도 그은 선이다. 이 표시가 없으면 다음 쪽 새 행의 짧은 값이 앞 행에 합쳐졌다(물품 표 "생크림" / "식사") */
const RULED: RowRules = { top: true, bottom: true, innerRuled: 1, innerOpen: 0 }

/** 글 없는 첫 행이 앞 쪽 행의 나머지 띠인가 */
function isBand(t: IRTable): boolean {
  const ys = TABLE_ROWYS.get(t), lines = t.cells.flatMap(row => row.flatMap(c => CELL_LINES.get(c) ?? []))
  return !!ys && lines.length > 0 && ys[0] - ys[1] < minOf(lines.map(l => l.h)) * BAND_LINES
}

/**
 * 앞 조각 끝 행의 나머지로 시작하는 뒤 조각을 합친다. 규제영향분석서(24행 11열 한 표)는 앞 쪽 6열·뒤 쪽 7열로 나뉘어 두 표로 나왔다.
 * 쪽 넘김 기하(looksContinued)는 부르는 쪽이 본다. 여기서는 새 표와 가르려고 다음을 모두 요구한다
 *  - 두 조각의 좌우 끝과 안쪽 열 경계 하나 이상이 같다
 *  - 앞 조각 첫 열은 여러 행을 덮는 이름표이고 뒤 조각 첫 칸은 비었다. 새 표의 첫 칸에는 머리 글이 있다
 *  - 뒤 조각 첫 행의 글 있는 칸은 모두 앞 조각 끝 행 칸과 좌우 자리가 같다. 글이 하나도 없으면 글 한 줄 높이의 띠다
 */
export function joinRuledParts(prev: IRBlock, curr: IRBlock, pageHeights?: Map<number, number>, lex?: WrapLexicon): IRTable | null {
  const pt = prev.table!, ct = curr.table!
  if (!pageHeights?.get(prev.pageNumber!) || !pageHeights.get(curr.pageNumber!)) return null
  if ([pt, ct].some(t => CLIP_TABLES.has(t) || EMPTY_PARTS.has(t)) || pt.renderAsTable !== ct.renderAsTable || ct.rows < 2) return null
  const px = TABLE_COLXS.get(pt), cx = TABLE_COLXS.get(ct)
  if (!px || !cx || px.length !== pt.cols + 1 || cx.length !== ct.cols + 1) return null
  if (!near(px[0], cx[0]) || !near(px[pt.cols], cx[ct.cols]) || !cx.slice(1, -1).some(x => px.slice(1, -1).some(p => near(p, x)))) return null
  const xs = snapTo(px, cx)
  if (!xs) return null

  const above = anchorsOf(pt).filter(a => a.r + a.rs === pt.rows), first = anchorsOf(ct, 1)
  const label = above.find(a => a.c === 0)
  if (!label || label.rs < 2 || !label.cell.text.trim() || hasContent(ct.cells[0][0])) return null
  const filled = first.filter(d => hasContent(d.cell))
  // 열 경계가 같은 표의 새 행은 일반 경로가 그대로 둔다. 여기서는 띠만 뺀다
  if (filled.length && shiftedSame(px, cx)) return null
  if (!filled.every(d => above.some(u => px[u.c] === xs[d.c] && px[u.c + u.cs] === xs[d.c + d.cs])) || !filled.length && !isBand(ct)) return null

  // 첫 행의 빈 칸은 앞 조각 칸이 넘어온 자리다. 채움 칸으로 표시하면 joinSplitParts 가 앞 조각 칸을 그만큼 늘린다
  const gaps = first.filter(d => !hasContent(d.cell)).map(d => d.cell)
  for (const c of gaps) FILLER_CELLS.add(c)
  for (const t of [pt, ct]) ROW_RULES.set(t, RULED)
  const res = joinSplitParts(pt, px, ct, xs, 0, prev.bbox?.y, lex)
  for (const c of gaps) FILLER_CELLS.delete(c)
  for (const t of [pt, ct]) ROW_RULES.delete(t)
  if (!res) return null
  TABLE_COLXS.set(res.table, res.colXs)
  const ys = TABLE_ROWYS.get(pt)
  if (ys) TABLE_ROWYS.set(res.table, ys)
  return res.table
}
