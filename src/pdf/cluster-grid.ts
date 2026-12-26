/**
 * 머리 줄 없는 격자: 선도 머리 줄도 없이 모든 줄이 같은 세 자리 이상에 놓인 글("홍길동 | 가온시 한빛구 자양로 117 | 세대주").
 * 열 군집(extractColumnClusters)은 줄마다 되풀이되는 낱말("서울특별시"·"광진구")의 자리까지 열로 세어 표를 만들지 못한다. 여기서는
 * 넓은 틈으로만 칸을 나눈다. 다른 표 판정이 모두 실패한 쪽에서만 쓴다(page-fallback)
 */

import { type RowGroup, MIN_ROWS, groupByBaseline, mergeOverlappingRows } from "./cluster-rows.js"
import { buildClusterTable } from "./cluster-build.js"
import type { ClusterItem, ClusterTableResult } from "./cluster-detector.js"
import { maxOf, minOf, pushAll } from "./large-arrays.js"
import type { WrapLexicon } from "./line-wrap.js"

interface Seg { x1: number; x2: number; items: ClusterItem[] }

/** 칸 사이 틈의 하한 (글자 크기 배수). 낱말 사이는 0.3~1배다 */
const CELL_GAP = 2
/** 열 수 하한. 두 열은 detectAlignedTwoColumnTables 가 본다 */
const GRID_COLS = 3
/** 열 자리가 줄마다 같다고 보는 거리 (pt) */
const ALIGN_TOL = 2
/** 칸 안에서 꺾인 줄의 줄 간격, 다음 행까지의 간격 상한 (글자 크기 배수) */
const WRAP_PITCH = 1.8, ROW_PITCH = 6
/** 글자(숫자·부호 빼고)가 이보다 많은 칸이 보통인 열은 하나까지만. 둘 이상이면 나란한 본문 단이다 */
const LONG_TEXT = 8

function segments(row: RowGroup): Seg[] {
  const out: Seg[] = []
  for (const it of [...row.items].sort((a, b) => a.x - b.x)) {
    const last = out[out.length - 1]
    if (last && it.x - last.x2 <= it.fontSize * CELL_GAP) { last.items.push(it); last.x2 = Math.max(last.x2, it.x + it.w) }
    else out.push({ x1: it.x, x2: it.x + it.w, items: [it] })
  }
  return out
}

const letters = (s: Seg): number => s.items.reduce((n, i) => n + (i.text.match(/\p{L}/gu)?.length ?? 0), 0)
const spread = (xs: number[]): number => maxOf(xs) - minOf(xs)
const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[xs.length >> 1]

/** 열마다 왼끝, 가운데, 오른끝 가운데 하나가 모든 행에서 같고, 긴 글 열이 하나 이하인가 */
function isGrid(base: Seg[][]): boolean {
  const columns = base[0].map((_, c) => base.map(row => row[c]))
  return columns.every(col => [col.map(s => s.x1), col.map(s => (s.x1 + s.x2) / 2), col.map(s => s.x2)].some(xs => spread(xs) <= ALIGN_TOL))
    && columns.filter(col => median(col.map(letters)) > LONG_TEXT).length <= 1
}

export function detectHeaderlessGrids(items: ClusterItem[], pageNum: number, lex?: WrapLexicon): ClusterTableResult[] {
  const rows = mergeOverlappingRows(groupByBaseline(items.filter(i => i.text.trim())))
  const found: ClusterTableResult[] = []
  const segs = rows.map(segments)
  // 격자가 아닌 줄 무리는 첫 행(정렬이 다른 머리 줄)만 빼고 한 번 더 본 뒤 통째로 넘긴다. 줄마다 다시 보면 4,000줄에 12초가 걸렸다
  let retried = false
  for (let i = 0; i + MIN_ROWS <= rows.length;) {
    const first = segs[i], fs = rows[i].items[0]?.fontSize ?? 0
    if (first.length < GRID_COLS || first.some(s => s.items.some(it => it.fontName === "ocr"))) { i++; continue }
    const cols = first.map(s => ({ x1: s.x1, x2: s.x2 })), base = [first], groups: RowGroup[] = [{ y: rows[i].y, items: [...rows[i].items] }]
    let j = i + 1
    for (let lastY = rows[i].y; j < rows.length; lastY = rows[j].y, j++) {
      const line = segs[j], pitch = lastY - rows[j].y
      if (line.length === cols.length) {
        const next = cols.map((c, k) => ({ x1: Math.min(c.x1, line[k].x1), x2: Math.max(c.x2, line[k].x2) }))
        if (pitch > fs * ROW_PITCH || next.some((c, k) => line[k].x1 >= cols[k].x2 || line[k].x2 <= cols[k].x1 || k > 0 && c.x1 - next[k - 1].x2 < fs)) break
        next.forEach((c, k) => { cols[k] = c })
        base.push(line)
        groups.push({ y: rows[j].y, items: [...rows[j].items] })
      } else {
        // 칸 안에서 꺾인 줄: 조각마다 어느 열의 왼끝에서 시작하고 옆 열까지 가지 않는다
        const wrapped = line.length > 0 && pitch <= fs * WRAP_PITCH && line.every(s => cols.some((c, k) => Math.abs(s.x1 - c.x1) <= ALIGN_TOL && (k + 1 === cols.length || s.x2 < cols[k + 1].x1)))
        if (!wrapped) break
        pushAll(groups[groups.length - 1].items, rows[j].items)
      }
    }
    const table = base.length >= MIN_ROWS && isGrid(base) ? buildClusterTable(groups, cols.map(c => ({ x: c.x1, count: base.length })), pageNum, lex) : null
    if (table) found.push(table)
    const done: boolean = table !== null || retried && base.length >= MIN_ROWS
    retried = !done && base.length >= MIN_ROWS
    i = done ? j : i + 1
  }
  return found
}
