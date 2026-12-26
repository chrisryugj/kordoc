/**
 * 항목부호 자동번호 포맷 해석 (parser.ts에서 분리).
 * 한글 음절/자모·로마자·원숫자 시퀀스와 numbering 카운터로 문단머리 문자열 생성.
 */

import type { WalkCtx } from "./parser-shared.js"
import type { NumberingDef } from "./styles.js"
import { romanNumeral } from "../shared/numbering.js"
import { formatNumber, formatHwpNumber, numberCounts, expandLevelPath } from "../hwp5/numbering.js"

// ─── 자동번호 포맷 ───────────────────────────────────

/** 자동번호 카운터 값 → numFormat에 따른 표시 문자열 (각주·미주 번호 notes.ts 공용) */
export function formatHeadNumber(n: number, numFormat: string): string {
  if (n === 0 && numFormat === "DIGIT") return "0" // start="0"은 유효값 — 시퀀스 포맷은 1-based라 아래 클램프 유지
  if (n <= 0) n = 1
  switch (numFormat) {
    case "DIGIT": return String(n)
    // 글자 차례가 있는 모양은 HWP5 파서·렌더와 같은 formatHwpNumber: 차례를 넘으면 처음 글자로 돌아간다(⑳ 다음 ①, Z 다음 A,
    // ㉻ 다음 ㉮). 가나다는 가→하→거→너 단모음 차례로 84개(히 다음 가)
    case "CIRCLED_DIGIT": return formatHwpNumber(n, "circled")
    case "HANGUL_SYLLABLE": return formatHwpNumber(n, "ganada")
    case "CIRCLED_HANGUL_SYLLABLE": return formatHwpNumber(n, "circledGanada")
    case "HANGUL_JAMO": return formatHwpNumber(n, "jamo")
    case "CIRCLED_HANGUL_JAMO": return formatHwpNumber(n, "circledJamo")
    case "LATIN_CAPITAL": return formatHwpNumber(n, "latinUpper")
    case "LATIN_SMALL": return formatHwpNumber(n, "latinLower")
    case "CIRCLED_LATIN_CAPITAL": return formatNumber(n, "circledLatinUpper")
    case "CIRCLED_LATIN_SMALL": return formatNumber(n, "circledLatinLower")
    case "ROMAN_CAPITAL": return romanNumeral(n, true)
    case "ROMAN_SMALL": return romanNumeral(n, false)
    // 한글 숫자(일이삼)·한자 숫자(一二三)·원 한자 숫자(㊀)·갑을병·甲乙丙: HWP 번호 모양 12~16 과 같은 형식
    case "HANGUL_PHONETIC": return formatNumber(n, "hangulNum")
    case "IDEOGRAPH": return formatNumber(n, "hanjaNum")
    case "CIRCLED_IDEOGRAPH": return formatNumber(n, "circledHanjaNum")
    case "DECAGON_CIRCLE": return formatNumber(n, "gapeul")
    case "DECAGON_CIRCLE_HANJA": return formatNumber(n, "gapeulHanja")
    // 4가지 문자 차례로 반복(*·†·‡·§, 다섯째부터 ** …), 각주·미주 번호 모양
    case "SYMBOL": return formatNumber(n, "fourSymbol")
    default: return String(n)
  }
}

/** 문단의 자동번호/글머리표/개요 해석 결과 */
export interface ResolvedParaHeading {
  /** 문단 텍스트 앞에 붙일 접두 ("1.", "가.", "①", "-" 등) */
  prefix?: string
  /** OUTLINE 문단의 헤딩 레벨 (1-6) */
  headingLevel?: number
  /** prefix 가 체크형 글머리표의 상자다. 고른 상태를 담은 글이라 글이 없는 문단에서도 낸다 */
  checkBox?: boolean
}

/**
 * hp:p paraPrIDRef → paraPr heading(NUMBER/BULLET/OUTLINE) 해석.
 * NUMBER/OUTLINE은 7수준 카운터 상태기계 사용 — 같은 numbering id에서
 * 레벨별 카운터 증가, 상위 레벨 증가 시 하위 리셋. 한글은 빈 번호 문단도
 * 번호를 소비하므로 텍스트 없는 문단에서도 호출해 카운터를 진행시킨다
 * (v4.0.5 — 접두는 호출부가 텍스트 있을 때만 사용).
 */
export function resolveParaHeading(paraEl: Element, ctx: WalkCtx): ResolvedParaHeading | null {
  const sm = ctx.styleMap
  if (!sm) return null
  // 명명 스타일 기반 헤딩 — "개요 N" 스타일 참조 문단은 OUTLINE 없이도 헤딩.
  // (공문서 생성기가 개요 번호 렌더 결함을 피해 OUTLINE 대신 스타일명으로 의미 보존)
  const styleId = paraEl.getAttribute("styleIDRef")
  let styleHeading: number | undefined
  if (styleId && styleId !== "0") {
    const st = sm.styles.get(styleId)
    const m = st && /^개요\s*([1-6])$/.exec(st.name)
    if (m) styleHeading = Math.min(parseInt(m[1], 10), 6)
  }
  const prId = paraEl.getAttribute("paraPrIDRef")
  if (!prId) return styleHeading ? { headingLevel: styleHeading } : null
  const ref = sm.paraHeadings.get(prId)
  if (!ref) return styleHeading ? { headingLevel: styleHeading } : null

  if (ref.type === "BULLET") {
    // 체크형은 켜진 문단에 켜진 글자를 찍는다. 켜진 글자가 없으면 아무것도 찍지 않는다 (한컴 2024 인쇄, 렌더의 head-styles.ts 와 같다)
    const on = sm.checkMarks?.get(ref.idRef)
    const char = ref.checked && on !== undefined ? on : sm.bullets.get(ref.idRef)
    return char ? { prefix: char, ...(on !== undefined ? { checkBox: true } : {}) } : null
  }

  // NUMBER는 idRef가 numbering id, OUTLINE은 secPr outlineShapeIDRef가 numbering id
  const numId = ref.type === "OUTLINE" ? (ctx.outlineNumId || "1") : ref.idRef
  const level = Math.min(ref.level + 1, 10)  // 0-based 속성 → 1-based paraHead 레벨
  const headingLevel = ref.type === "OUTLINE" ? Math.min(ref.level + 1, 6) : undefined
  const numDef = sm.numberings.get(numId)
  if (!numDef) return headingLevel ? { headingLevel } : null

  return { prefix: nextHeadPrefix(ctx.shared.numState, numId, level, numDef), headingLevel }
}

/** 번호 정의(numId)의 level(1부터) 문단 하나를 세고 머리 글을 낸다. HWPML 파서도 쓴다 */
export function nextHeadPrefix(numState: Map<string, number[]>, numId: string, level: number, numDef: NumberingDef): string | undefined {
  const counters = numberCounts(numState, numId, level)
  const head = numDef.heads.get(level)
  counters[level] = (counters[level] ?? 0) + 1
  counters.length = level + 1 // 더 깊은 수준은 다시 센다

  // ^N 치환 — 참조 레벨의 카운터를 그 레벨의 numFormat으로 변환 (예: "^1." → "1.")
  // 서식 텍스트가 명시적으로 빈 paraHead(한컴 "번호 없음" 개요, 생성기 왕복 포함)는
  // 접두를 발명하지 않는다 — 폴백 "^N."은 해당 레벨 정의 자체가 없을 때만.
  const fmtText = head ? head.text.trim() : `^${level}.`
  const prefix = expandLevelPath(fmtText, level).replace(/\^(10|[1-9])/g, (_, d) => {
    const lv = parseInt(d, 10)
    const refHead = numDef.heads.get(lv)
    const n = (refHead?.start ?? 1) + Math.max((counters[lv] ?? 0) - 1, 0)
    return formatHeadNumber(n, refHead?.numFormat || "DIGIT")
  })
    // 레벨 숫자가 아닌 글자(공백·기호) 앞의 ^ 는 한컴이 그리지 않는다 — 서식 "^  □"·"^   ㅇ" 이 한컴 PDF 에서
    // "□"·"ㅇ" 로만 나온다(정책브리핑 156775690, Hwp 2022). 문자·숫자 앞(^N 등)은 근거가 없어 그대로 둔다
    .replace(/\^(?![\p{L}\p{N}])/gu, "")
    .trim()
  return prefix || undefined
}

