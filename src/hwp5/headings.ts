/** HWP5 제목 판정: 글자 크기 비율과 조문 꼴로 문단을 제목으로 (hwp5/parser.ts 에서 나눴다) */

import type { HwpDocInfo } from "./record.js"
import type { IRBlock } from "../types.js"
import { HEADING_RATIO_H1, HEADING_RATIO_H2, HEADING_RATIO_H3 } from "../types.js"
import { isFormLabelLine } from "../utils.js"
import { isBodySentence } from "../shared/body-sentence.js"
import { TOC_ENTRY_BLOCKS } from "../toc-entry.js"

/** 스타일 기반 헤딩 감지: 큰 폰트 + 짧은 텍스트 → heading */
export function detectHwp5Headings(blocks: IRBlock[], docInfo: HwpDocInfo, tocTexts?: Set<string>): void {
  // 기본(본문) 폰트 크기 = 블록 폰트 크기의 텍스트 길이 가중 최빈값.
  // 공문서는 바탕글(10pt)과 다른 크기(13-14pt)로 본문을 쓰는 경우가 많아
  // 바탕글 스타일을 기준으로 삼으면 본문 전체가 헤딩으로 오검출된다 (실증: 보도자료 24/24).
  let baseFontSize = 0
  const sizeFreq = new Map<number, number>()
  for (const b of blocks) {
    if (b.style?.fontSize && b.text) {
      sizeFreq.set(b.style.fontSize, (sizeFreq.get(b.style.fontSize) || 0) + b.text.length)
    }
  }
  // 동률이면 작은 크기. 본문은 제목보다 작다. 먼저 나온 크기를 쓰면 짧은 문서에서 제목·본문 글자 수가 같을 때 제목 크기가 본문이 되어,
  // 본문에 한 글자만 더해도 제목 판정이 뒤집혔다(#242, 기안문 제목 15자·본문 15자)
  let maxWeight = 0
  for (const [size, weight] of sizeFreq) {
    if (weight > maxWeight || (weight === maxWeight && size < baseFontSize)) { maxWeight = weight; baseFontSize = size }
  }

  // 블록 스타일이 전혀 없으면 "바탕글", "본문" 등 본문 스타일로 폴백
  if (baseFontSize === 0) {
    for (const style of docInfo.styles) {
      const name = (style.nameKo || style.name).toLowerCase()
      if (name.includes("바탕") || name.includes("본문") || name === "normal" || name === "body") {
        const cs = docInfo.charShapes[style.charShapeId]
        // cs.fontSize는 0.1pt 단위 → pt로 변환 (블록의 style.fontSize와 동일 단위)
        if (cs?.fontSize > 0) { baseFontSize = cs.fontSize / 10; break }
      }
    }
  }

  if (baseFontSize <= 0) return

  for (const block of blocks) {
    // 개요 수준(outlineLevel)으로 이미 heading이 된 블록은 스킵
    if (block.type === "heading") continue
    if (block.type !== "paragraph" || !block.text || TOC_ENTRY_BLOCKS.has(block) || tocTexts?.has(block.text.trim())) continue
    const text = block.text.trim()
    if (text.length === 0 || text.length > 200) continue
    if (/^\d+$/.test(text)) continue

    let level = 0

    // 폰트 크기 비율 기반 헤딩 감지 (스타일 정보가 있을 때만, 서식 입력란 줄 제외)
    if (block.style?.fontSize && baseFontSize > 0 && !isFormLabelLine(text)) {
      const ratio = block.style.fontSize / baseFontSize
      if (isBodySentence(text, ratio)) level = 0
      else if (ratio >= HEADING_RATIO_H1) level = 1
      else if (ratio >= HEADING_RATIO_H2) level = 2
      else if (ratio >= HEADING_RATIO_H3) level = 3
    }

    // "제N장/절/편" 패턴 → H2, "제N조" 패턴 → H3 (스타일 유무 무관)
    if (/^제\d+[장절편]\s/.test(text) && text.length <= 50) {
      if (level === 0) level = 2
    } else if (/^제\d+(조의?\d*)\s*[\(（]/.test(text) && text.length <= 80) {
      if (level === 0) level = 3
    }

    if (level > 0) {
      block.type = "heading"
      block.level = level
      delete block.spans // 제목은 강조 표지 없이 (HWPX 와 같다)
    }
  }
}
