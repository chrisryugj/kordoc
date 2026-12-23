/**
 * HWP 5.x 패치의 수식 표지. PARA_TEXT 에는 수식이 컨트롤 문자로만 있고 파서는 그 자리에 `$…$` 를 넣는다. 수식마다 글자 하나(같은 수식은
 * 같은 글자)를 정해 스캔 글·IR·편집본에 함께 쓴다. 문단 짝짓기와 줄 맞추기는 수식이 든 글도 여느 글처럼 다루고, 수식을 바꾼 편집은 다른 글자가
 * 되어 그 문단·칸에서만 걸린다. 표지는 16번 평면 사용자 영역 글자이고 파일에는 쓰지 않는다
 */

import { TAG_EQEDIT, TAG_LIST_HEADER } from "../hwp5/record.js"
import { extractEquationFromSlice } from "../hwp5/body-objects.js"
import { MATH_SPANS } from "../math-span.js"
import type { RawRecord } from "./hwp5-patch.js"

const FIRST = 0x100000, LAST = 0x10fffd
const CODES = /[\u{100000}-\u{10FFFD}]/gu

const CODE = new RegExp(CODES.source, "u")
/** 글의 수식 표지를 차례대로 */
export const mathCodesIn = (s: string): string => (s.match(CODES) ?? []).join("")

export interface MathCodes {
  /** 수식 컨트롤(records[at])의 표지. 파서가 글로 내지 않는 수식과 캡션이 함께 나오는 수식은 null */
  ofControl(records: RawRecord[], at: number): string | null
  /** 마크다운·IR 글의 수식 스팬을 표지로 */
  mask(text: string): string
  unmask(text: string): string
}

/** 객체 안의 모든 글을 제자리에서 바꾼다. 표 객체에 따로 달아 둔 정보가 있어 복사하지 않는다 */
export function mapTexts(node: object, fn: (s: string) => string, seen = new Set<object>()): void {
  if (seen.has(node) || ArrayBuffer.isView(node)) return
  seen.add(node)
  for (const [k, v] of Object.entries(node)) {
    if (typeof v === "string") (node as Record<string, unknown>)[k] = fn(v)
    else if (v && typeof v === "object") mapTexts(v, fn, seen)
  }
}

/** 수식이 없는 문서, 표지로 쓸 글자가 이미 든 문서면 undefined */
export function mathCodes(markdown: string, edited: string): MathCodes | undefined {
  if (!markdown.match(MATH_SPANS) || CODE.test(markdown + edited)) return undefined
  const codes = new Map<string, string>(), spans = new Map<string, string>()
  // 표 칸 표기(\| 와 HTML 엔티티)와 수식 안 빈칸은 같은 수식으로 본다
  const keyOf = (m: string): string => m.replace(/\s+/g, "").replace(/\\\|/g, "|").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
  const codeOf = (span: string): string => {
    const key = keyOf(span), known = codes.get(key)
    if (known) return known
    if (FIRST + codes.size > LAST) return span
    const c = String.fromCodePoint(FIRST + codes.size)
    codes.set(key, c)
    spans.set(c, span)
    return c
  }
  return {
    ofControl(records, at) {
      let end = at + 1
      while (end < records.length && records[end].level > records[at].level) end++
      for (let i = at + 1; i < end && records[i].tagId !== TAG_EQEDIT; i++) if (records[i].tagId === TAG_LIST_HEADER) return null
      try {
        const span = extractEquationFromSlice(records.slice(at + 1, end).map(r => ({ ...r, size: r.data.length })), 0, end - at - 1)
        return span && codeOf(span)
      } catch { return null }  // 파서도 LaTeX 로 못 바꾼 수식은 글에서 뺀다
    },
    mask: text => text.replace(MATH_SPANS, codeOf),
    unmask: text => text.replace(CODES, c => spans.get(c) ?? c),
  }
}
