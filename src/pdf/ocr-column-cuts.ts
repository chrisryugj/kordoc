/**
 * OCR 무괘선 표의 결합 열 복원 (cluster-detector.ts buildClusterTable 에서 씀).
 *
 * 머리행 상자 하나에 두 열이 붙어 읽히면("단 가수량") 열 수가 모자라 본문 값도 한 칸에 남는다("1,300  2").
 * 머리행 픽셀 빈 구간과 본문 두 행 이상의 숫자 분리 위치가 겹칠 때만 그 자리에서 열을 가른다.
 */

import type { ClusterItem } from "./cluster-detector.js"
import { ocrTextGaps } from "../ocr/text-gaps.js"

export const OCR_GROUPED_NUMBER = /^[+-]?\d{1,3}(?:\s+\d{3})+(?:[.,]\d+)?%?$/

/** 빈 구간이 가장 많이(둘 이상) 겹치는 곳의 가운데. 겹친 수가 같으면 widest 일 때 가장 넓은 곳, 아니면 맨 왼쪽 */
export function commonGap(gaps: Array<{ left: number; right: number }>, widest = false): number | undefined {
  const ends = gaps.flatMap(g => [{ x: g.left, step: 1 }, { x: g.right, step: -1 }]).sort((a, b) => a.x - b.x)
  let active = 0, most = 1, width = Infinity, cut: number | undefined
  ends.forEach(({ x, step }, i) => {
    active += step
    const room = ends[i + 1]?.x - x
    if (room > 0 && (active > most || widest && active === most && room > width)) { most = active; width = room; cut = x + room / 2 }
  })
  return cut
}

/** 머리행의 픽셀 빈 구간을 숫자 값이 갈린 서로 다른 본문 두 행 이상이 지지할 때만 열을 늘린다. */
export function supportedOcrColumnCuts(rows: Array<Array<{ col: number; items: ClusterItem[] }>>): Map<number, number> {
  const cuts = new Map<number, number>()
  for (const { col, items: [head, ...more] } of rows[0] ?? []) {
    if (more.length || head.fontName !== "ocr") continue
    const found = ocrTextGaps(head).flatMap(gap => {
      if (!halves(head.text, gap.at).every(t => /\p{L}/u.test(t))) return []
      // 서로 다른 행의 공통 빈 구간을 훑는다. 머리행 빈 구간의 가운데가 본문과 같을 필요는 없다.
      return commonGap(rows.slice(1).flatMap(row => {
        const items = row.find(c => c.col === col)?.items ?? [], [a, b] = [...items].sort((a, b) => a.x - b.x)
        // OCR box의 여백·잡음은 겹칠 수 있다. 독립적으로 읽은 두 숫자는 각 중심의 양쪽에 둔다.
        const split = isOcrNumericPair(items) ? { left: a.x + a.w / 2, right: b.x + b.w / 2 }
          : items.length === 1 && a.fontName === "ocr" ? ocrTextGaps(a).find(g => isOcrNumericSplit(a.text, g.at)) : undefined
        const left = Math.max(gap.left, split?.left ?? Infinity), right = Math.min(gap.right, split?.right ?? 0)
        return right > left ? [{ left, right }] : []
      }), true) ?? []
    })
    if (found.length === 1) cuts.set(col, found[0])
  }
  return cuts
}

const halves = (text: string, at: number) => [text.slice(0, at).trim(), text.slice(at).trim()]

/** 따로인 두 수인가: 천 단위를 띄어 쓴 한 수("34 875")는 아니다 */
const twoNumbers = (texts: string[]) => texts.every(t => /^[+-]?\d+(?:[,.]\d+)*%?$/.test(t)) && !OCR_GROUPED_NUMBER.test(texts.join(" "))

export function isOcrNumericPair(items: ClusterItem[]): boolean {
  return items.length === 2 && items.every(it => it.fontName === "ocr") && twoNumbers([...items].sort((a, b) => a.x - b.x).map(it => it.text.trim()))
}

export function isOcrNumericSplit(text: string, at: number): boolean {
  return /\s/.test(text.slice(at - 1, at + 1)) && twoNumbers(halves(text, at))
}
