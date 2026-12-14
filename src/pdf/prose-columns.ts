/**
 * 세 단 이상 본문 쪽(소식지·의회보·안내지) 가르기. 두 단은 findTwoColumnProseCutX 가 맡지만 세 단은 찾는 곳이 없어 단마다 같은 높이의 줄이 가로로 이어지거나
 * 가짜 3열 표가 됐다(합성 세 단 쪽 이어진 줄쌍 0/135). 표와 가리려고 본문 증거를 모두 요구한다: 줄이 단 폭을 채우고, 글자가 많고, 단 폭이 고르며,
 * 모든 단이 한꺼번에 벌어지는 행 사이 틈이 없다
 */

import { type NormItem, groupByY } from "./text-line.js"
import { maxOf, minOf } from "./large-arrays.js"

/** 단 사이로 보는 최소 폭 (pt) */
const MIN_GUTTER = 8
/** 단마다 이만큼 줄이 있어야 한다 */
const MIN_LINES = 10
/** 줄이 단 폭의 이만큼을 덮으면 찬 줄, 찬 줄이 이 비율 넘어야 본문 */
const FULL_LINE = 0.85, FULL_SHARE = 0.6

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[xs.length >> 1]

/** gutters: 단 사이 x. groups: 읽는 순서로 가른 조각 무리(전폭 제목 → 첫째 단 → 둘째 단 → …), wide 는 단을 걸치거나 단 띠 밖에 따로 선 줄 */
export interface ProseColumns { gutters: number[]; groups: Array<{ items: NormItem[]; wide: boolean }> }

/** 세 단 이상 본문이 아니면 null */
export function splitProseColumns(items: NormItem[]): ProseColumns | null {
  const text = items.filter(i => i.text.trim() && i.w > 0 && !i.rotated)
  if (text.length < 3 * MIN_LINES) return null
  const rows = groupByY([...text].sort((a, b) => b.y - a.y || a.x - b.x))
  const left = minOf(text.map(i => i.x)), right = maxOf(text.map(i => i.x + i.w))
  if (rows.length < MIN_LINES || !(right - left > 0) || right - left > 5000) return null
  // x 자리마다 글이 걸친 줄과, 양쪽에 글이 있는 줄을 센다
  const steps = Math.ceil((right - left) / 2) + 1
  const crossed = new Array<number>(steps).fill(0), beside = new Array<number>(steps).fill(0)
  for (const row of rows) {
    const lo = minOf(row.map(i => i.x + i.w)), hi = maxOf(row.map(i => i.x)), covered = new Set<number>()
    for (const i of row) for (let s = Math.max(0, Math.ceil((i.x - left) / 2)); s < steps && left + s * 2 <= i.x + i.w; s++) covered.add(s)
    for (const s of covered) crossed[s]++
    for (let s = 0; s < steps; s++) if (!covered.has(s) && lo <= left + s * 2 && hi >= left + s * 2) beside[s]++
  }
  const gutters: number[] = []
  for (let s = 0, from = -1; s <= steps; s++) {
    const open = s < steps && beside[s] >= MIN_LINES && crossed[s] <= 0.1 * beside[s]
    if (open && from < 0) from = s
    if (!open && from >= 0) { if ((s - from) * 2 >= MIN_GUTTER) gutters.push(left + from + s - 1); from = -1 }
  }
  if (gutters.length < 2) return null

  const colOf = (i: NormItem) => gutters.filter(g => i.x + i.w / 2 > g).length
  const spans = (row: NormItem[]) => row.some(i => gutters.some(g => i.x < g && i.x + i.w > g))
  const body = rows.filter(r => !spans(r))
  const columns = Array.from({ length: gutters.length + 1 }, (_, c) => body.map(r => r.filter(i => colOf(i) === c)).filter(l => l.length))
  const widths: number[] = [], fs = median(text.map(i => i.fontSize)), pitches: number[] = []
  for (const lines of columns) {
    if (lines.length < MIN_LINES) return null
    const x1 = minOf(lines.map(l => minOf(l.map(i => i.x)))), x2 = maxOf(lines.map(l => maxOf(l.map(i => i.x + i.w)))), w = x2 - x1
    const full = lines.filter(l => maxOf(l.map(i => i.x + i.w)) - minOf(l.map(i => i.x)) >= FULL_LINE * w).length
    const letters = lines.map(l => l.map(i => i.text).join("").match(/\p{L}/gu)?.length ?? 0)
    if (w < 8 * fs || full < FULL_SHARE * lines.length || median(letters) < 8) return null
    widths.push(w)
    for (let k = 1; k < lines.length; k++) pitches.push(lines[k - 1][0].y - lines[k][0].y)
  }
  if (maxOf(widths) > 1.35 * minOf(widths)) return null
  // 표는 행마다 모든 단이 한꺼번에 벌어졌다가 같은 높이에서 다시 시작한다
  const pitch = median(pitches), whole = (r: NormItem[]) => new Set(r.map(colOf)).size === columns.length
  const start = body.findIndex(whole)
  let breaks = 0
  for (let k = start + 1; k < body.length; k++) if (whole(body[k]) && body[k - 1][0].y - body[k][0].y > 1.3 * pitch) breaks++
  if (breaks > 1) return null

  // 여러 단에 글이 있는 줄이 본문 띠다. 그 위·아래에 따로 선 줄(가운데 제목·쪽 번호)과 단을 걸친 줄은 띠 경계로 제자리에 둔다
  const wide = (r: NormItem[]) => !spans(r) && new Set(r.map(colOf)).size >= 2
  const first = rows.findIndex(wide), last = rows.length - 1 - [...rows].reverse().findIndex(wide)
  const groups: ProseColumns["groups"] = []
  let band: NormItem[][] = [], lone: NormItem[] = []
  const flushBand = () => { for (let c = 0; c <= gutters.length; c++) { const g = band.flat().filter(i => colOf(i) === c); if (g.length) groups.push({ items: g, wide: false }) } band = [] }
  const flushLone = () => { if (lone.length) groups.push({ items: lone, wide: true }); lone = [] }
  rows.forEach((row, k) => {
    // 마지막 공통 줄 아래로 남은 한 단의 줄은 줄 간격이 이어지는 동안 그 단의 글이다
    const outside = k < first || (k > last && rows[k - 1][0].y - row[0].y > 2 * pitch) || (k > last && lone.length > 0)
    if (outside || spans(row)) { flushBand(); lone.push(...row) } else { flushLone(); band.push(row) }
  })
  flushBand(); flushLone()
  const rest = items.filter(i => !text.includes(i))
  if (rest.length) groups.push({ items: rest, wide: true })
  return { gutters, groups }
}
