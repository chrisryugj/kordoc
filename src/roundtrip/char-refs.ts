/**
 * 편집 마크다운의 문자 참조(&amp;·&nbsp;·&#8364;)를 파서가 같은 글자를 내는 표기로 바꾼다 (#481).
 * 종전엔 "R&amp;D" 로 고친 문단에 그 여덟 글자가 그대로 들어갔다. 푸는 범위는 renderHtml·markdownToHwpx 와 같고, 푼 글자는 표지가
 * 아니라 글자다("&#42;" → "\*"). 역슬래시로 가린 것, 인라인 코드, 수식, 그림 참조, 맨 주소 안은 그대로 둔다
 */

import { CHAR_REF_RE, bareUrlEnd, decodeCharRefs } from "../hwpx/md-runs.js"
import { GFM_ESCAPED } from "../table/md-escape.js"
import { BARE_URL, escapeHtml, isGfmUrl, sanitizeHref } from "../utils.js"
import { looseRaw } from "./markdown-units.js"

const KEEP = "\\\\[^]|`[^`]+`|\\$\\$[^$]+\\$\\$|\\$(?![\\s$])[^$]*[^\\s$]\\$(?![\\d$])|!\\[[^[\\]]*\\]\\([^()]*\\)|<\\/?[a-z][a-z\\d-]*(?:[\\s/:][^<>]*)?>"
const LINK = "\\[([^[\\]]*)\\]\\(([a-z]+:[^()\\s]*|#[^()\\s]*)\\)"
/** 그대로 둘 조각 | 링크(글, 주소) | 맨 주소 | 태그가 되지 못한 "<" | 문자 참조 */
const INLINE = new RegExp(`${KEEP}|${LINK}|(${BARE_URL})|(<)(?=[a-z/!?])|${CHAR_REF_RE.source}`, "gi")
const HTML = new RegExp("<[^<>]*>|" + CHAR_REF_RE.source, "gi")

/** 문단·GFM 표 줄. label 은 링크 글: 그 안의 &#91;·&#93; 는 파서가 대괄호를 내는 표기다 */
function inlineLine(line: string, label = false): string {
  const lastLink = line.lastIndexOf("](") + 1
  /** 줄의 at 자리에 있고 뒤에 next 가 오는 참조 → escapeGfm 이 그 글자를 내는 꼴 */
  const shown = (ref: string, at: number, next: string): string => {
    const c = decodeCharRefs(ref)
    if (c === ref || (label && (c === "[" || c === "]"))) return ref
    if (c === "<") return /[a-z/!?]/i.test(next) ? "\\<" : c
    if (">#=-".includes(c)) return at === 0 ? "\\" + c : c
    if (c === "[" || c === "]") return at < lastLink ? "\\" + c : c
    return GFM_ESCAPED.includes(c) ? "\\" + c : c
  }
  return line.replace(INLINE, (m: string, text: string | undefined, href: string | undefined, url: string | undefined, lt: string | undefined, at: number) => {
    if (href !== undefined) return `[${inlineLine(text!, true)}](${sanitizeHref(decodeCharRefs(href)) ?? href})`
    if (lt) return "\\<"
    if (url) {
      const end = isGfmUrl(url, line, at + url.length) ? bareUrlEnd(url) : 0
      return url.slice(0, end) + url.slice(end).replace(CHAR_REF_RE, (ref, i: number) => shown(ref, at + end + i, line[at + end + i + ref.length] ?? ""))
    }
    return m[0] === "&" ? shown(m, at, line[at + m.length] ?? "") : m
  })
}

/** HTML 표 줄. 칸 글의 표지(* ` ~ \)는 원본 표에 있던 것이면 글자, 없던 것이면 서식이라(literalMarks) 없던 것만 가린다 */
const htmlLine = (line: string, table: string): string => line.replace(HTML, m => {
  const c = m[0] === "&" ? decodeCharRefs(m) : m
  return c === m ? m : "\\*`~".includes(c) && !table.includes(c) && !table.includes("\\") ? "\\" + c : escapeHtml(c)
})

/** 원본과 같은 줄은 건드리지 않는다: 옛 판이 저장한 마크다운은 원문 글자 "&copy;" 를 역슬래시 없이 담았다(looseRaw) */
export function readCharRefs(edited: string, original: string): string {
  if (edited.search(CHAR_REF_RE) < 0) return edited
  const kept = new Set(original.split("\n").map(looseRaw)), lines = edited.split("\n")
  const changed = (l: string): boolean => l.search(CHAR_REF_RE) >= 0 && !kept.has(looseRaw(l))
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim().startsWith("<table>")) { if (changed(lines[i])) lines[i] = inlineLine(lines[i]); continue }
    const from = i
    for (let depth = 0; i < lines.length; i++) if ((depth += lines[i].split("<table>").length - lines[i].split("</table>").length) <= 0) break
    const table = lines.slice(from, i + 1).join("\n")
    for (let k = from; k <= i && k < lines.length; k++) if (changed(lines[k])) lines[k] = htmlLine(lines[k], table)
  }
  return lines.join("\n")
}
