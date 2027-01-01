/**
 * 줄을 넘는 굵게와 링크를 줄마다 닫고 다시 연다. 생성기는 원고의 한 줄을 한 문단으로 두는데(줄 경계 보존) 강조·링크는 문단마다 읽어서,
 * "**가⏎나**"·"[가⏎나](주소)" 의 표지가 짝을 못 찾고 글자로 찍혔다. 줄은 잇지 않는다.
 *
 * 홑별·홑밑줄 기울임은 다루지 않는다: 공문의 줄 끝 "*" 는 각주 표시일 때가 많다("단가*⏎수량*")
 */

import { inlineMatches, isMaskStars } from "./md-emphasis.js"
import { proseLines } from "./md-link-refs.js"
import { LINK_DEST } from "./md-runs.js"
import { isParenNote } from "../shared/md-marks.js"

/** 앞 줄에 이어지지 않는 줄: 제목·목록·표·HTML 표·수식·구분선(제목 밑줄)·각주 정의 */
const BLOCK_START = /^\s*(?:#{1,6}\s|[-*+] |\d+[.)] |\||<(?:table|center|right)[\s>]|\$\$|(?:-{2,}|={2,}|\*(?:[ \t]*\*){2,}|_(?:[ \t]*_){2,})\s*$|\[\^[^\]\s]+\]:)/i
/** 뒤 줄이 이어질 수 있는 것은 이 가운데 목록 항목뿐이다. 글은 부호 뒤부터다 */
const LIST_HEAD = /^\s*(?:[-*+]|\d+[.)]) +/
const QUOTE_HEAD = /^(?:\s*>(?!=))+/

/** 코드·이스케이프 안의 표지는 글자다 */
const LITERAL_RE = /\\[^\n]|(?<!`)(`+)(?!`)[^`]+\1(?!`)/g
const LINK_ACROSS_RE = new RegExp(String.raw`(?<!!)\[([^[\]\n]*\n[^[\]]*)\]\((${LINK_DEST})\)`, "g")

/** 자리를 지키며 가린다: 짝은 가린 글에서 찾고 원문의 같은 자리를 고친다 */
const hide = (m: string): string => m.replace(/[^\n]/g, "\x00")
const mask = (text: string): string => text.replace(LITERAL_RE, hide)
  .replace(/\*{3,}/g, (m, at: number, s: string) => isMaskStars(s, at, at + m.length) ? hide(m) : m)

/** 줄 끝 홀수 번째 "\" 는 강제 줄바꿈 표지다(CommonMark 6.7). 줄마다 문단이 되니 표지만 뺀다. "\\" 는 글자 "\" */
const HARD_BREAK = /(?<!\\)((?:\\\\)*)\\(?=\n)/g

/** 링크 하나가 걸칠 수 있는 줄 수: 줄마다 주소를 되풀이하므로 묶지 않으면 긴 주소와 많은 줄이 곱으로 불어난다 */
const MAX_LINK_LINES = 10

/** [가⏎나](주소) → [가](주소)⏎[나](주소) */
function closeLinks(text: string): string {
  let out = "", from = 0
  for (const m of mask(text).matchAll(LINK_ACROSS_RE)) {
    const at = m.index, close = at + 1 + m[1].length
    const dest = text.slice(close, at + m[0].length), labels = text.slice(at + 1, close).split("\n")
    if (dest.includes("\n") || labels.length > MAX_LINK_LINES || isParenNote(m[2])) continue
    out += text.slice(from, at) + labels.map(l => l.trim() ? `[${l.trimEnd()}${dest}` : l).join("\n")
    from = at + m[0].length
  }
  return out + text.slice(from)
}

/** **가⏎나** → **가**⏎**나** */
function closeBold(text: string): string {
  let out = "", from = 0
  const masked = mask(text)
  for (const [at, end] of inlineMatches(masked)) {
    if (masked.slice(at, at + 2) !== "**" || masked.slice(end - 2, end) !== "**") continue
    const raw = text.slice(at, end)
    if (!raw.includes("\n")) continue
    out += text.slice(from, at) + raw.replace(/[ \t]*\n/g, "**\n**")
    from = end
  }
  return out + text.slice(from)
}

export function closeSpansPerLine(md: string): string {
  if (!/\*\*|\]\(|\\[ \t]*[\r\n]/.test(md)) return md
  const lines = md.replace(/\r\n?/g, "\n").split("\n")
  const prose = proseLines(lines)
  const quotes = lines.map(l => QUOTE_HEAD.exec(l)?.[0] ?? "")
  let changed = false
  for (let i = 0, j = 0; i < lines.length; i = j) {
    // 한 문단으로 이어지는 줄 묶음 [i, j). 인용은 인용 줄끼리만 잇는다. heads = 줄마다 글 앞(인용 표지·목록 부호·들여쓰기)
    const heads: string[] = []
    for (j = i; j < lines.length && prose[j]; j++) {
      const body = lines[j].slice(quotes[j].length)
      if (!body.trim() || !quotes[j] !== !quotes[i] || (j > i && BLOCK_START.test(body))) break
      const list = j === i ? LIST_HEAD.exec(body)?.[0] : undefined
      heads.push(quotes[j] + (list ?? /^\s*/.exec(body)![0]))
      if (j === i && !list && BLOCK_START.test(body)) { j++; break }
    }
    if (j === i) j++
    if (heads.length < 2) continue
    const text = heads.map((h, k) => lines[i + k].slice(h.length).trimEnd()).join("\n")
    const out = closeBold(closeLinks(text.replace(HARD_BREAK, "$1")))
    if (out === text) continue
    out.split("\n").forEach((l, k) => { lines[i + k] = heads[k] + l })
    changed = true
  }
  return changed ? lines.join("\n") : md
}
