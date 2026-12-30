/** 처리 절차 그림 판정 (52차): 칸 찾기(recognize.ts)와 두 채우기 경로(filler.ts·filler-hwpx.ts) 공용 */

import type { IRBlock, IRCell, IRTable } from "../types.js"
import { coveredGrid } from "./recognize.js"

/** 처리 절차 제목 칸("처리절차"·"2. 처리 절차"·"이 신청서는 아래와 같이 처리됩니다.") */
const PROCESS_TITLE_RE = /^(?:\d+\.)?처리절차$|(?:아래|다음)와같이처리(?:됩니다|합니다)?\.?$/
/** 화살표만 든 칸 ("▶"·"⇒"·"‣") */
const ARROW_CELL_RE = /^[▶◀▼▲►◄▷◁▽△→←↓↑⇒⇐⇓⇑⇨⇦⇩⇧➡⬅⬇⬆➜➔➞‣]+$/
const DOWN_ARROW_RE = /[▼▽↓⇓⇩⬇]/
/** 처리 절차 그림 위 역할 행("신청인 | 처리기관"·"경유기관") */
const PROCESS_ROLE_RE = /처리기관|경유기관/

/**
 * 처리 절차 그림 행 (52차): 상자 이름("신고"·"접수"·"통 보")과 역할 이름("신고인 | 처리기관")은 이름표 꼴이지만 적는 칸이 아니다.
 * 종전엔 칸 찾기가 이 상자들을 빈칸으로 내고 채우기가 상자 옆 화살표 자리에 값을 넣었다. 칸이 모두 이름표인 행(isAllLabelRow)처럼
 * 칸 글만 보고 정하고, 인식과 두 채우기 경로가 같이 쓴다. rows: 행마다 앵커 칸 글(행 번호 = 격자 행).
 * - 제목 칸("처리절차"·"아래와 같이 처리됩니다")이 있으면 그 행부터 표 끝까지 (법령 서식 157표 실측: 그 뒤 칸은 모두 상자·역할 이름)
 * - 제목이 없으면 화살표 칸이 두 상자 사이에 놓인 행("작성 | ▶ | 접수")이 있을 때만 화살표 행 구역. 바로 위 3행·아래 2행 안의 역할 행과
 *   마지막 아래 화살표 바로 밑 상자 행을 넣는다. 화살표가 상자 사이에 없으면(증표 치수 "◀ 25mm ▶") 처리 절차가 아니다
 * - 화살표를 글상자로 그려 칸 글에 없으면 "처리기관" 칸이 둘 이상인 역할 행("신고인 | 처리기관 | 처리기관")과 그 위 "접수" 가 든 상자 행만
 */
export function processChartRows(rows: string[][]): Set<number> {
  const out = new Set<number>()
  const compact = rows.map(r => r.map(t => t.replace(/\s+/g, "")).filter(Boolean))
  const title = compact.findIndex(r => r.some(t => t.length <= 40 && PROCESS_TITLE_RE.test(t)))
  if (title >= 0) {
    for (let r = title; r < rows.length; r++) out.add(r)
    return out
  }
  const isArrow = (t: string): boolean => ARROW_CELL_RE.test(t)
  const flows = compact.some(r => r.some((t, i) => isArrow(t) && i > 0 && i + 1 < r.length && !isArrow(r[i - 1]) && !isArrow(r[i + 1])))
  if (!flows) {
    compact.forEach((r, i) => {
      if (r.filter(t => /^처리기관/.test(t)).length < 2) return
      out.add(i)
      if (i > 0 && compact[i - 1].includes("접수")) out.add(i - 1)
    })
    return out
  }
  const arrowRows = compact.flatMap((r, i) => (r.some(isArrow) ? [i] : []))
  let s = arrowRows[0]
  let e = arrowRows[arrowRows.length - 1]
  for (let r = s - 1; r >= Math.max(0, s - 3); r--) if (compact[r].some(t => PROCESS_ROLE_RE.test(t))) { s = r; break }
  if (e + 1 < rows.length && compact[e].some(t => isArrow(t) && DOWN_ARROW_RE.test(t)) && compact[e + 1].length > 0) e++
  for (let r = e + 1; r <= Math.min(rows.length - 1, e + 2); r++) if (compact[r].some(t => PROCESS_ROLE_RE.test(t))) { e = r; break }
  for (let r = s; r <= e; r++) out.add(r)
  return out
}

/** 표마다 처리 절차 행(processChartRows). 처리 절차 행 칸 안의 표는 통째로 처리 절차다(제목은 바깥 표, 상자는 칸 안 표인 서식).
 *  칸 글은 칸 안 표 글을 뺀 제 문단 글로 본다(filler-hwpx 스캔 칸과 같다) */
export function processChartMap(blocks: IRBlock[]): Map<IRTable, Set<number>> {
  const out = new Map<IRTable, Set<number>>()
  const own = (c: IRCell): string => (c.blocks?.some(b => b.type === "table") ? c.blocks.filter(b => b.type !== "table").map(b => b.text ?? "").join("\n") : c.text)
  const walk = (bs: IRBlock[], whole: boolean, depth: number): void => {
    if (depth > 16) return
    for (const b of bs) {
      if (b.type !== "table" || !b.table) continue
      const t = b.table
      const covered = coveredGrid(t)
      const rows = whole
        ? new Set(t.cells.map((_, r) => r))
        : processChartRows(t.cells.map((row, r) => row.filter((c, ci) => c && !covered[r]?.[ci]).map(own)))
      out.set(t, rows)
      for (const [r, row] of t.cells.entries()) for (const c of row) if (c?.blocks?.length) walk(c.blocks, rows.has(r), depth + 1)
    }
  }
  walk(blocks, false, 0)
  return out
}
