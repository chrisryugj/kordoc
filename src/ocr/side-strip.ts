/** 쪽 바깥 띠에 세로로 늘어선 글(오른쪽 색인 탭 "1장 총칙 … 부칙", 테두리 장식 글씨)을 본문에서 떼어 쪽 끝 문단 하나로 낸다 */

import type { LineSegment } from "../pdf/line-types.js"
import type { IRBlock } from "../types.js"
import type { Box } from "./crop.js"
import type { OcrItem } from "./engine-params.js"

/** 띠의 안쪽 경계 — 쪽 폭의 이만큼 바깥에 통째로 든 글만 본다. A4 에서 17mm 라 본문 글줄이 닿지 않는다 */
const STRIP = 0.08
/** 쪽 양옆 띠 안에 통째로 든 상자인가 */
export const inSideStrip = (b: Box, width: number): boolean => b.x + b.w <= width * STRIP || b.x >= width * (1 - STRIP)
/** 띠로 볼 최소 글 수와 세로 길이(쪽 높이 비) */
const MIN_ITEMS = 3, MIN_SPAN = 0.4
/** 또렷하게 읽은 띠의 확신(중앙값) */
const SURE = 0.9

/**
 * 띠의 글 묶음(왼쪽·오른쪽). 본문 긴 줄 셋 이상이 띠에 닿지 않고, 또렷한 숫자 열(줄 번호·금액)이 아니며, 본문에서 띠로 건너온 가로 괘선(표)이 없을 때만.
 * 본문과 함께 두면 탭 글이 옆 문단과 한 줄로 묶여 가짜 표 열이나 제목이 됐다(도로교통공단 단체협약 "### 총칙")
 */
export function sideStrips(items: OcrItem[], width: number, height: number, horizontals: LineSegment[] = [], scale = 1): OcrItem[][] {
  const long = items.filter(it => it.w >= width * 0.3)
  if (long.length < 3) return []
  return [(it: OcrItem) => it.x + it.w <= width * STRIP, (it: OcrItem) => it.x >= width * (1 - STRIP)].flatMap((outer, right) => {
    const strip = items.filter(outer).sort((a, b) => a.y - b.y)
    if (strip.length < MIN_ITEMS) return []
    // 눕힌 장식 글씨는 "의" 를 "10" 으로 읽는 식이라 확신이 낮고 드문드문 잡힌다. 줄 번호·금액 열은 숫자를 또렷하게 읽는다
    const vague = strip.map(it => it.confidence).sort((a, b) => a - b)[strip.length >> 1] < SURE
    if (!vague && strip.filter(it => /\p{L}/u.test(it.text)).length < strip.length * 0.6) return []
    const last = strip[strip.length - 1], x1 = Math.min(...strip.map(it => it.x)), x2 = Math.max(...strip.map(it => it.x + it.w))
    if (last.y + last.h - strip[0].y < height * (vague ? MIN_SPAN / 4 : MIN_SPAN) || long.some(it => right ? it.x + it.w > x1 : it.x < x2)) return []
    if (horizontals.some(h => h.x1 * scale < (right ? x1 - width * 0.05 : x2) && h.x2 * scale > (right ? x1 : x2 + width * 0.05))) return []
    return [strip]
  })
}

/** 띠 하나 → 문단. 위아래로 가까운 글은 탭 하나("2장 조합 활동")로 모으고 탭 사이는 가운뎃점으로 가른다 */
export function stripBlock(strip: OcrItem[], pageNumber: number, pdfH: number, scale: number): IRBlock {
  const tabs: OcrItem[][] = []
  for (const it of strip) {
    const tab = tabs[tabs.length - 1], prev = tab?.[tab.length - 1]
    if (prev && it.y - prev.y - prev.h < Math.min(it.h, prev.h) * 0.8) tab.push(it)
    else tabs.push([it])
  }
  const x = Math.min(...strip.map(it => it.x)), y = Math.max(...strip.map(it => it.y + it.h))
  return {
    type: "paragraph", text: tabs.map(t => t.map(it => it.text.trim()).join(" ")).join(" · "), pageNumber,
    bbox: { page: pageNumber, x: x / scale, y: pdfH - y / scale, width: (Math.max(...strip.map(it => it.x + it.w)) - x) / scale, height: (y - strip[0].y) / scale },
  }
}
