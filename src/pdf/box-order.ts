/**
 * 상자가 놓인 쪽의 읽는 순서. 쪽의 단위(상자·표·글 묶음)는 맨 위 높이로 차례를 정하는데, 글 묶음이 상자 위에서 시작해 상자 밑까지 이어지거나
 * 나란한 두 단위의 높이가 몇 pt 다르면 그 차례가 읽는 순서와 어긋난다
 */

import type { IRBlock } from "../types.js"
import { frameLayoutBoxes } from "./frame-cell-blocks.js"
import { maxOf, minOf } from "./large-arrays.js"

/** 나란한 두 단위의 맨 위 높이 차 상한 (pt). 한 줄 안의 글자 크기 차이만큼 */
const BESIDE_TOP_TOL = 10

/**
 * 상자·표보다 위에서 시작해 그 옆이나 밑까지 내려가는 글 단위를 상자 자리에서 나눈다. 단위는 맨 위 줄 높이로 차례를 정하므로 나누지 않으면 상자 글이 그
 * 밑의 본문보다 뒤에 나온다(업무계획 쪽 위의 "사업 내용 → 2025년 → 2026년" 띠에서 첫 상자가 본문 끝으로, 쪽 가운데 번호 상자 "6" 이 제 오른쪽 제목 뒤로
 * 갔다). 상자 오른쪽에 나란하거나 상자 밑에서 상자와 가로로 겹치는 첫 덩이부터가 아래쪽이고, 그 뒤로는 모두 상자 옆이나 밑이어야 한다(왼쪽 단의 글이
 * 섞이면 나누지 않는다)
 */
export function splitUnderBoxes(unit: IRBlock[], boxes: IRBlock[][]): IRBlock[][] {
  for (const box of boxes) {
    const rects = box.flatMap(b => b.bbox ? [b.bbox] : [])
    if (!rects.length) continue
    const x1 = minOf(rects.map(b => b.x)), x2 = maxOf(rects.map(b => b.x + b.width))
    const bottom = minOf(rects.map(b => b.y)), top = maxOf(rects.map(b => b.y + b.height))
    const edge = maxOf(frameLayoutBoxes(box).map(b => b.y + b.height))
    const under = ({ bbox: b }: IRBlock) => !!b && b.y + b.height <= bottom + 1
    const beside = ({ bbox: b }: IRBlock) => !!b && b.x >= x2 - 1 && b.y + b.height > bottom + 1 && b.y + b.height <= edge + 1
    const overlaps = ({ bbox: b }: IRBlock) => Math.min(b!.x + b!.width, x2) - Math.max(b!.x, x1) >= Math.min(b!.width, x2 - x1) / 2
    const cut = [unit.findIndex(beside), unit.findIndex(u => under(u) && overlaps(u))].find((k, i) => k > 0 &&
      unit.slice(k).every(u => under(u) || beside(u)) && unit.slice(0, k).some(u => u.bbox && u.bbox.y + u.bbox.height > top && (i > 0 || overlaps(u))))
    if (cut) return [...splitUnderBoxes(unit.slice(0, cut), boxes), ...splitUnderBoxes(unit.slice(cut), boxes)]
  }
  return [unit]
}

/**
 * 위에서 아래로 놓은 단위들 가운데 같은 높이에 나란한 것은 왼쪽부터 둔다. 맨 위 높이만 보면 오른쪽 글이 몇 pt 높을 때 먼저 나온다(업무계획 쪽 머리의
 * 번호 상자 "5" 가 제목 뒤로, "사업 내용 | 2025년 | 2026년" 띠에서 첫 상자가 셋째로). 왼쪽 단위가 상자면 상자의 위 변으로 높이를 본다
 */
export function leftFirst(units: IRBlock[][], topY: (unit: IRBlock[]) => number): void {
  const at = new Map(units.map(unit => {
    const rects = frameLayoutBoxes(unit)
    return [unit, rects.length ? { x1: minOf(rects.map(b => b.x)), x2: maxOf(rects.map(b => b.x + b.width)), top: maxOf(rects.map(b => b.y + b.height)) } : null]
  }))
  for (let i = 1; i < units.length; i++) for (let k = i; k > 0; k--) {
    const upper = at.get(units[k - 1]), unit = at.get(units[k])
    if (!upper || !unit || unit.x2 > upper.x1 + 1 || topY(units[k - 1]) - unit.top > BESIDE_TOP_TOL) break
    ;[units[k - 1], units[k]] = [units[k], units[k - 1]]
  }
}
