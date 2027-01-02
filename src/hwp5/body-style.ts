/** HWP 5.x 글자 모양: 첨자·강조·변경 추적 지운 구간 위치 조회, 강조 span, 대표 스타일, 취소선·밑줄 판정 (body.ts 에서 나눔) */

import { tidyScriptTags, type ScriptKind } from "../script-tags.js"
import { LITERAL_DOLLAR_MARK, resolveLiteralLt, type HwpDocInfo, type ParaTextState } from "./record.js"
import type { IRSpan, InlineStyle } from "../types.js"

// ─── 스타일 ──────────────────────────────────────────

/**
 * 글자 위치 → 첨자 종류. CharShape attr bit 15 = 위 첨자, bit 16 = 아래 첨자(HWP5 스펙 표 35 — 계량법 별표
 * "10⁴ m²" 의 위첨자 글자 모양 id 가 HWPX supscript charPr id 와 같음을 실측). 첨자 글자 모양이 없으면 undefined
 */
export function scriptLookup(runs: Array<[number, number]>, docInfo: HwpDocInfo | null): ((pos: number) => ScriptKind | null) | undefined {
  if (!docInfo || !runs.length) return undefined
  const kindOf = (id: number): ScriptKind | null => {
    const f = docInfo.charShapes[id]?.attrFlags ?? 0
    return f & (1 << 15) ? "sup" : f & (1 << 16) ? "sub" : null
  }
  if (!runs.some(([, id]) => kindOf(id))) return undefined
  let k = -1 // 글자 위치는 늘어나는 순서로 묻는다 — 커서를 앞으로만(되돌아가면 처음부터)
  return (pos) => {
    if (k >= 0 && runs[k][0] > pos) k = -1
    while (k + 1 < runs.length && runs[k + 1][0] <= pos) k++
    return k >= 0 ? kindOf(runs[k][1]) : null
  }
}

/**
 * 글자 위치 → 변경 추적으로 지운 구간 안인가. 구간을 시작 순으로 정렬하고 앞 구간들 끝의 최댓값을 두어, 늘어나는 위치에 커서를 앞으로만
 * 옮긴다(되돌아가면 처음부터). 종전엔 글자마다 구간을 다 훑어 한 문단 구간 1만 6천 개 × 글 40만 자가 8초였다
 */
export function deletedLookup(ranges: Array<[number, number]>): (pos: number) => boolean {
  ranges.sort((a, b) => a[0] - b[0])
  const reach: number[] = []
  let far = -1
  for (const [, to] of ranges) reach.push(far = Math.max(far, to))
  let k = -1
  return (pos) => {
    if (k >= 0 && ranges[k][0] > pos) k = -1
    while (k + 1 < ranges.length && ranges[k + 1][0] <= pos) k++
    return k >= 0 && reach[k] > pos
  }
}

const EMPH_BOLD = 1, EMPH_ITALIC = 2, EMPH_STRIKE = 4, EMPH_UNDERLINE = 8

/**
 * 글자 위치 → 강조 키(굵게·기울임·취소선·밑줄 비트). 판정은 HWPX 글자 모양(styles.ts)과 같다 — 굵게 bit 1·기울임 bit 0,
 * 취소선은 모양까지(hasRealStrike), 밑줄은 글자 아래만(hasRealUnderline). 강조 글자 모양이 없으면 undefined
 */
export function emphasisLookup(runs: Array<[number, number]>, docInfo: HwpDocInfo | null): ((pos: number) => number) | undefined {
  if (!docInfo || !runs.length) return undefined
  const keyOf = (id: number): number => {
    const f = docInfo.charShapes[id]?.attrFlags ?? 0
    return (f & 0x02 ? EMPH_BOLD : 0) | (f & 0x01 ? EMPH_ITALIC : 0) | (hasRealStrike(f) ? EMPH_STRIKE : 0) | (hasRealUnderline(f) ? EMPH_UNDERLINE : 0)
  }
  if (!runs.some(([, id]) => keyOf(id))) return undefined
  let k = -1 // 글자 위치는 늘어나는 순서로 묻는다 — 커서를 앞으로만(되돌아가면 처음부터)
  return (pos) => {
    if (k >= 0 && runs[k][0] > pos) k = -1
    while (k + 1 < runs.length && runs[k + 1][0] <= pos) k++
    return k >= 0 ? keyOf(runs[k][1]) : 0
  }
}

/**
 * 강조 키가 바뀐 자리(emphRuns)로 문단 글을 span 으로 나눈다 — 문단 글과 같은 정리(리터럴 표지·첨자 태그)를 span 마다 하고,
 * 이은 글이 문단 글과 같을 때만(HWPX run-spans 무결성 가드와 같다). 강조 span 이 없거나 첨자 태그가 span 경계에 걸리면 undefined.
 * links 는 state.text 에서 링크 표기 "[글](주소)" 로 바꾼 자리(앞에서부터): 자리마다 한 조각이고 링크 글 전체에 걸린 강조만 받는다. 밑줄은
 * 링크의 기본 모양이라 뺀다(HWPX withLinks 와 같다)
 */
export function emphasisSpans(state: ParaTextState, text: string, links: Array<{ start: number; end: number; text: string }> = []): IRSpan[] | undefined {
  const runs = state.emphRuns
  if (!runs?.some(([, key]) => key)) return undefined
  const spans: Array<IRSpan & { key: number }> = []
  const put = (raw: string, key: number): void => {
    const t = tidyScriptTags(resolveLiteralLt(raw.replaceAll(LITERAL_DOLLAR_MARK, "\\$"))), last = spans[spans.length - 1]
    if (t && last?.key === key) last.text += t
    else if (t) spans.push({ text: t, key })
  }
  let at = 0, r = 0 // 첫 키 앞 글(제어 문자 자리)은 첫 키로
  const upTo = (to: number, take: (raw: string, key: number) => void): void => {
    while (at < to) {
      while (r + 1 < runs.length && runs[r + 1][0] <= at) r++
      const next = r + 1 < runs.length ? Math.min(to, runs[r + 1][0]) : to
      take(state.text.slice(at, next), runs[r][1])
      at = next
    }
  }
  for (const link of links) {
    upTo(link.start, put)
    let key = ~EMPH_UNDERLINE
    upTo(link.end, (raw, k) => { if (raw.trim()) key &= k })
    put(link.text, key)
  }
  upTo(state.text.length, put)
  const flat = (s: string): string => s.replace(/[ \t]+/g, " ").trim()
  if (flat(spans.map(s => s.text).join("")) !== flat(text)) return undefined
  const tagsPaired = (s: string): boolean => ["sup", "sub"].every(t => (s.split(`<${t}>`).length) === (s.split(`</${t}>`).length))
  if (!spans.every(s => tagsPaired(s.text))) return undefined
  return spans.map(({ text: t, key }) => {
    const span: IRSpan = { text: t }
    if (key & EMPH_BOLD) span.bold = true
    if (key & EMPH_ITALIC) span.italic = true
    if (key & EMPH_STRIKE) span.strike = true
    if (key & EMPH_UNDERLINE) span.underline = true
    return span
  })
}

/** CHAR_SHAPE ID 배열에서 대표 스타일 결정 (최빈값) */
export function resolveCharStyle(charShapeIds: number[], docInfo: HwpDocInfo): InlineStyle | undefined {
  if (charShapeIds.length === 0 || docInfo.charShapes.length === 0) return undefined

  // 가장 많이 나타나는 charShapeId 사용
  const freq = new Map<number, number>()
  let maxCount = 0, dominantId = charShapeIds[0]
  for (const id of charShapeIds) {
    const count = (freq.get(id) || 0) + 1
    freq.set(id, count)
    if (count > maxCount) { maxCount = count; dominantId = id }
  }

  const cs = docInfo.charShapes[dominantId]
  if (!cs) return undefined

  const style: InlineStyle = {}
  if (cs.fontSize > 0) style.fontSize = cs.fontSize / 10  // 0.1pt → pt
  if (cs.attrFlags & 0x01) style.italic = true
  if (cs.attrFlags & 0x02) style.bold = true
  if (hasRealStrike(cs.attrFlags)) style.strike = true
  if (hasRealUnderline(cs.attrFlags)) style.underline = true

  return (style.fontSize || style.bold || style.italic || style.strike || style.underline) ? style : undefined
}

/**
 * CharShape attr 의 취소선 판정 — 비트(18-20)만 믿으면 안 된다: 한컴은 취소선 없는
 * 문자에도 1을 기본값으로 넣는다. 진짜 판별자는 취소선 모양(bit 26-29)이며, 취소선이
 * 없으면 표 27 선 종류(0~12)가 아닌 placeholder(15 등)가 들어온다. 알 수 없는 값은
 * fail-closed 로 no-strike (rhwp 0a967e0d, HWPX isRealStrikeShape 와 같은 원리).
 */
export function hasRealStrike(attrFlags: number): boolean {
  const strikeBits = (attrFlags >> 18) & 0x07
  const shapeId = (attrFlags >> 26) & 0x0f
  return strikeBits !== 0 && shapeId <= 12
}

/**
 * CharShape attr 의 밑줄 판정 — bit 2-3 밑줄 종류 (0=없음, 1=글자 아래, 3=글자 위;
 * rhwp doc_info 직렬화와 동일 레이아웃). 취소선과 달리 종류 비트 자체가 판별자다
 * (HWPX 실측: 밑줄 없는 charPr 는 type="NONE"=비트 0). BOTTOM(1)만 인정 —
 * 윗줄(3)·미지 값은 fail-closed.
 */
export function hasRealUnderline(attrFlags: number): boolean {
  return ((attrFlags >> 2) & 0x03) === 1
}
