/**
 * 섹션 워커(section-walker.ts)의 결과 모양(왕복 채널 판독·subList 수집·문단 정보)과 재귀 클러스터를 다시 부르지 않는
 * 말단 도우미(셀에 블록 합치기·span 무결성 가드). section-walker.ts 에서 나눔.
 */

import type { IRBlock, IRSpan, InlineStyle } from "../types.js"
import type { CellCtxEx } from "./parser-shared.js"
import { withPrefixSpan } from "./section-nodes.js"

/** kordoc 왕복 채널 판독 결과 — heading·요약 인용문 복원 또는 파생물 스킵 */
export interface KordocTableChannel {
  kind: "heading" | "quote" | "skip"
  level?: number
  text?: string
}

/** subList 내부 수집 결과 — 평탄화 텍스트와 구조 블록을 병행 제공 (#55) */
export interface SubListContent {
  text: string
  /** 원문 순서의 문단/표 블록 — hasStructure일 때만 소비된다 */
  blocks: IRBlock[]
  /** 표가 하나라도 있었는지 (평문 캡션에 blocks를 달지 않기 위한 게이트) */
  hasStructure: boolean
}

export interface ParagraphInfo {
  text: string
  href?: string
  footnote?: string
  /** 주석 안 표가 있을 때 주석 본문 구조 블록 — IRBlock.footnoteBlocks 로 (#149) */
  footnoteBlocks?: IRBlock[]
  style?: InlineStyle
  /**
   * 인라인 표 경계로 분할된 텍스트 조각 (#49/#50) — 문단 안에 표가 있을 때만 존재.
   * segments[i]는 i번째 표 앞의 텍스트, 마지막 조각은 마지막 표 뒤의 텍스트.
   * text는 기존과 동일한 전체 평탄화본 (하위 호환).
   */
  segments?: string[]
  /** 미기입 누름틀 안내문이 든 문단 — 안내문 조각만 placeholder 표시한 span (마크다운에서 뺀다, IR 글엔 남긴다) */
  placeholderSpans?: IRSpan[]
  /** 목차 항목(줄마다 글 + 채움 탭 + 쪽 번호) — 제목으로 올리지 않는다 (#121) */
  tocEntry?: boolean
}

/** 도형/중첩 콘텐츠 블록을 셀에 병합 — 텍스트는 cell.text에, 구조는 cell.blocks에 보존 */
export function mergeBlocksIntoCell(cell: CellCtxEx, sink: IRBlock[]): void {
  for (const b of sink) {
    if ((b.type === "paragraph" || b.type === "heading") && b.text) {
      // 글상자 문단 각주도 셀 문단과 같은 모양 — 평탄화 text 엔 인라인 "(주: …)", 블록엔 footnoteText
      cell.text += (cell.text ? "\n" : "") + b.text + (b.footnoteText ? ` (주: ${b.footnoteText})` : "")
      ;(cell.blocks ??= []).push(b)
    } else if (b.type === "image" || b.type === "table") {
      if (b.type === "image" && b.text) {
        // GFM 표 경로는 cell.text만 출력하므로 인라인 이미지 참조를 남긴다
        // (extractImagesFromZip이 추출 후 실제 파일명으로 치환)
        cell.text += (cell.text ? "\n" : "") + `![image](${b.text})`
      }
      ;(cell.blocks ??= []).push(b)
      cell.hasStructure = true
    }
  }
}

/** 강조 span(과 자동번호·글머리표 접두)을 이은 글이 블록 글과 같은가 — 공백 차이만 허용하는 무결성 가드 */
export function spansMatchText(spans: IRSpan[], prefix: string | undefined, text: string): boolean {
  return withPrefixSpan(spans, prefix).map(s => s.text).join("").replace(/[ \t]+/g, " ").trim() === text
}
