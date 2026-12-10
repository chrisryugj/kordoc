/**
 * escapeGfm(table/builder) 이 이스케이프하지 않는 스팬 찾기: 그림 참조 `![…](…)`·안전 스킴 링크 주소 `](https:…)`·수식 `$$…$$`·`$…$`,
 * GFM 이 링크로 읽는 맨 http(s) 주소. 종전 정규식 하나
 *   /!\[[^\]<>\n]*\]\([^)\s<>"'\x60:]*\)|\]\((?:https?:|mailto:|tel:|#)[^)\s<>"'\x60]*\)|(?<!\\)\$\$(?:\\[\s\S]|[^\\$])*\$\$|(?<!\\)\$(?:\\[^\n]|[^\\$\n])*\$|(BARE_URL)/gi
 * 와 같은 자리·같은 고르기 차례를 한 번 훑기로 찾는다. 정규식은 여는 "![" 마다 같은 꼬리를 끝까지 다시 훑어 "![" 8만 번에 10초였다
 */

import { BARE_URL, charStop, isGfmUrl } from "../utils.js"
import { breakMathMarkup } from "../math-span.js"

/** 보호 스팬을 열 수 있는 글자: 그림 참조 "![", 링크 주소 "](", 수식 "$", 맨 주소 http·www (대소문자 무시) */
const PROTECT_OPEN = /[!\]$hw]/gi
const LINK_SCHEME = /https?:|mailto:|tel:|#/iy
const BARE_URL_AT = new RegExp(BARE_URL, "iy")

/** $$…$$ 의 끝. 못 닫으면 같은 자리 "$$" 가 빈 $…$ 다. 본문은 역슬래시 짝이거나 \·$ 아닌 글자 */
function displayMathEnd(text: string, i: number): number {
  let k = i + 2
  while (k < text.length) {
    const c = text[k]
    if (c === "\\") { if (k + 1 < text.length) { k += 2; continue } break }
    if (c === "$") break
    k++
  }
  return text[k] === "$" && text[k + 1] === "$" ? k + 2 : i + 2
}

/** $…$ 의 끝, 못 닫으면 -1. 본문은 줄바꿈 아닌 글자와 짝지은 역슬래시이거나 \·$·줄바꿈 아닌 글자 */
function inlineMathEnd(text: string, i: number): number {
  let k = i + 1
  while (k < text.length) {
    const c = text[k]
    if (c === "\\") { if (k + 1 < text.length && text[k + 1] !== "\n") { k += 2; continue } break }
    if (c === "$" || c === "\n") break
    k++
  }
  return text[k] === "$" ? k + 1 : -1
}

/**
 * 보호 스팬을 `nul 번호 nul` 로 가리고 spans 에 담는다. 수식 스팬은 breakMathMarkup 을 한 번 더 건다: 파서가 낸 스팬(mathSpan)엔
 * 그대로지만, 앞 글이 역슬래시로 끝나 여는 $ 가 \$ 로 읽히면 닫는 $ 부터 다음 수식까지의 본문이 수식 스팬으로 잡혀 이스케이프 없이 나갔다
 */
export function maskProtected(text: string, spans: string[], nul: string): string {
  const imgText = charStop(text, /[\]<>\n]/), imgDest = charStop(text, /[)\s<>"'\x60:]/), linkDest = charStop(text, /[)\s<>"'\x60]/)
  let out = "", last = 0
  PROTECT_OPEN.lastIndex = 0
  for (let m: RegExpExecArray | null; (m = PROTECT_OPEN.exec(text));) {
    const i = m.index, c = text[i]
    let end = -1, url = false
    if (c === "!") {
      const j = text[i + 1] === "[" ? imgText(i + 2) : -1
      const k = j >= 0 && text[j] === "]" && text[j + 1] === "(" ? imgDest(j + 2) : -1
      if (k >= 0 && text[k] === ")") end = k + 1
    } else if (c === "]") {
      LINK_SCHEME.lastIndex = i + 2
      const scheme = text[i + 1] === "(" ? LINK_SCHEME.exec(text) : null
      const k = scheme ? linkDest(i + 2 + scheme[0].length) : -1
      if (k >= 0 && text[k] === ")") end = k + 1
    } else if (c === "$") {
      if (text[i - 1] !== "\\") end = text[i + 1] === "$" ? displayMathEnd(text, i) : inlineMathEnd(text, i)
    } else {
      BARE_URL_AT.lastIndex = i
      const u = BARE_URL_AT.exec(text)
      if (u) { end = i + u[0].length; url = true }
    }
    if (end < 0) continue
    PROTECT_OPEN.lastIndex = end
    const span = text.slice(i, end)
    if (url && !isGfmUrl(span, text, end)) continue
    out += text.slice(last, i) + nul + spans.length + nul
    spans.push(c === "$" ? breakMathMarkup(span) : span)
    last = end
  }
  return out + text.slice(last)
}
