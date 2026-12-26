import type { ColRect } from './two-column.js'
import type { LineSegment } from './line-types.js'
import { maxOf, minOf } from "./large-arrays.js"

/** A long physical divider can separate columns whose prose is mostly inside tables. */
export function findRuledColumnDivider(
  regions: ColRect[], horizontals: LineSegment[], verticals: LineSegment[],
  pageWidth: number, pageHeight: number,
): number | null {
  const candidates: number[] = []
  for (const v of verticals) {
    const x = v.x1
    if (x < pageWidth * 0.35 || x > pageWidth * 0.65 || v.y2 - v.y1 < pageHeight * 0.65) continue
    const body = regions.filter(r => r.w >= pageWidth * 0.15 && r.h >= 12 && r.y >= v.y1 && r.y + r.h <= v.y2)
    const left = body.filter(r => r.x + r.w <= x - 5)
    const right = body.filter(r => r.x >= x + 5)
    if (left.length < 2 || right.length < 2) continue
    const bounds = (rs: ColRect[]) => ({ bottom: minOf(rs.map(r => r.y)), top: maxOf(rs.map(r => r.y + r.h)) })
    const a = bounds(left), b = bounds(right)
    const lo = Math.min(a.bottom, b.bottom), hi = Math.max(a.top, b.top)
    if (Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom) < (hi - lo) * 0.6) continue
    if (regions.some(r => r.x < x && r.x + r.w > x && r.y < hi && r.y + r.h > lo)) continue
    // A table's internal ruling joins horizontal borders; a column divider does not.
    if (horizontals.some(h => h.y1 > lo + 2 && h.y1 < hi - 2 && h.x1 < x - 5 && h.x2 > x + 5)) continue
    if (!candidates.some(c => Math.abs(c - x) < 3)) candidates.push(x)
  }
  return candidates.length === 1 ? candidates[0] : null
}

/** 쪽 가운데에 그은 단 구분선 (x·위·아래, PDF 좌표) */
export interface DrawnDivider { x: number; top: number; bottom: number }

/**
 * 쪽 가운데(폭 40~60%)에 쪽 높이의 절반 넘게 내리그은 세로선은, 가로지르는 가로선이 없고 선 높이 안의 글과 상자(boxes)가 모두 선 왼쪽이나
 * 오른쪽에 셋 이상씩 있으면 단 구분선이다. 위아래 끝이 같은 세로선이 더 있으면 표의 열 선이다(신구조문대비표가 이어진 쪽).
 * 쪽 높이의 절반이 안 되는 선에는 차트의 축이 있다
 */
export function drawnColumnDivider(horizontals: LineSegment[], verticals: LineSegment[], pageWidth: number, pageHeight: number, boxes: ColRect[]): DrawnDivider | null {
  const spans = verticals.map(v => ({ x: v.x1, top: Math.max(v.y1, v.y2), bottom: Math.min(v.y1, v.y2) }))
  for (const v of spans) {
    if (v.x < pageWidth * 0.4 || v.x > pageWidth * 0.6 || v.top - v.bottom < pageHeight * 0.5) continue
    if (spans.some(o => Math.abs(o.x - v.x) > 5 && Math.abs(o.top - v.top) <= 5 && Math.abs(o.bottom - v.bottom) <= 5)) continue
    if (horizontals.some(h => Math.min(h.x1, h.x2) < v.x - 5 && Math.max(h.x1, h.x2) > v.x + 5 && h.y1 > v.bottom + 5 && h.y1 < v.top - 5)) continue
    // 선 끝 밖에도 양쪽 단의 글이 석 줄 넘게 있으면 본문 가운데의 짧은 선이다. 그 글을 머리글·꼬리글로 읽으면 두 단이 섞인다
    const beyond = (end: (mid: number) => boolean) => {
      const out = boxes.filter(b => end(b.y + b.h / 2))
      const rows = (side: (b: ColRect) => boolean) => new Set(out.filter(side).map(b => Math.round(b.y / 3))).size
      return Math.min(rows(b => b.x + b.w <= v.x + 2), rows(b => b.x >= v.x - 2))
    }
    if (beyond(mid => mid > v.top) >= 3 || beyond(mid => mid < v.bottom) >= 3) continue
    const body = boxes.filter(b => b.y + b.h / 2 <= v.top && b.y + b.h / 2 >= v.bottom)
    const left = body.filter(b => b.x + b.w <= v.x + 2).length, right = body.filter(b => b.x >= v.x - 2).length
    if (left >= 3 && right >= 3 && left + right >= body.length) return v
  }
  return null
}

/** 구분선 위(머리글)·왼쪽 단·오른쪽 단·구분선 아래(꼬리글)로 나눈다. 쪽 가운데의 머리글은 선을 사이에 둔 낱말이라도 한 줄이다 */
export function splitAtDivider<T extends { x: number; y: number; w: number; h: number }>(items: T[], divider: DrawnDivider): T[][] {
  const mid = (i: T) => i.y + i.h / 2
  const head = items.filter(i => mid(i) > divider.top), foot = items.filter(i => mid(i) < divider.bottom)
  const body = items.filter(i => mid(i) <= divider.top && mid(i) >= divider.bottom)
  return [head, body.filter(i => i.x + i.w <= divider.x + 2), body.filter(i => i.x + i.w > divider.x + 2), foot]
}
