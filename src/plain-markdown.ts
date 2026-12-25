/**
 * 평문 Markdown(`plain` 옵션) — 글만 필요한 색인·RAG 용. 구조(제목·목록·표)는 두고 글이 아닌 표기만 걷는다:
 * 그림 자리 표시(`![image](…)`·칸 안 `<img>`), 링크 URL(`[글](https://…)` → 글), 밑줄 `<u>`, 굵게 `**`.
 * 첨자 `<sup>`·`<sub>` 는 값이 바뀌지 않게 `^`·`_` 로 편다("10^4"·"H_2O", script-tags plainScripts).
 * 이미지 바이트를 저장하지 않는 호출에서 그림 자리 표시는 가리키는 파일이 없는 링크다.
 */

import { plainScripts } from "./script-tags.js"
import { BARE_URL, charStop, gfmUrlEnd, stopFinder } from "./utils.js"

// 평문 직렬화 중에만 쓰는 경계. 코드 안의 <strong> 같은 원문 글자와 구분한다.
export const PLAIN_BOLD_BOUNDARY = "\0bold\0"

/**
 * 정규식 replace(전역)와 같은 결과를 한 번 훑기로: open 이 찾은 여는 자리마다 end(i) 가 일치 끝(없으면 -1)을 주면 to 로 바꾸고
 * 그 뒤부터, 없으면 다음 글자부터 다시 찾는다. 아래 네 정규식은 여는 표지마다 같은 꼬리를 줄 끝까지 다시 훑어
 * 표지 수 × 꼬리 길이였다("[" 8만 개 6.1초). 꼬리 끝은 charStop·stopFinder 가 앞선 답을 이어 써서 한 번만 훑는다
 */
function replaceEach(s: string, open: RegExp, end: (i: number) => number, to: (i: number, e: number) => string): string {
  let out = "", last = 0
  open.lastIndex = 0
  for (let m: RegExpExecArray | null; (m = open.exec(s));) {
    const i = m.index, e = end(i)
    if (e < 0) { open.lastIndex = i + 1; continue }
    out += s.slice(last, i) + to(i, e)
    open.lastIndex = last = e
  }
  return out + s.slice(last)
}

/** /!\[[^\]\n]*\]\([^)\n]*\)/g → "" */
function dropImageRefs(s: string): string {
  const text = charStop(s, /[\]\n]/), dest = charStop(s, /[)\n]/)
  return replaceEach(s, /!\[/g, i => {
    const j = text(i + 2)
    const k = s[j] === "]" && s[j + 1] === "(" ? dest(j + 2) : -1
    return k >= 0 && s[k] === ")" ? k + 1 : -1
  }, () => "")
}

/** /<img\b[^>]*>/gi → "" */
function dropImgTags(s: string): string {
  const gt = charStop(s, />/)
  return replaceEach(s, /<img\b/gi, i => { const k = gt(i + 4); return s[k] === ">" ? k + 1 : -1 }, () => "")
}

/** /(?<!!)\[([^\]\n]*)\]\((?:https?|mailto|ftp):[^)\s]*\)/g → "$1" */
function unlinkUrls(s: string): string {
  const text = charStop(s, /[\]\n]/), dest = charStop(s, /[)\s]/)
  const scheme = /(?:https?|mailto|ftp):/y
  return replaceEach(s, /(?<!!)\[/g, i => {
    const j = text(i + 1)
    if (s[j] !== "]" || s[j + 1] !== "(") return -1
    scheme.lastIndex = j + 2
    const sc = scheme.exec(s)
    const k = sc ? dest(j + 2 + sc[0].length) : -1
    return k >= 0 && s[k] === ")" ? k + 1 : -1
    // 링크 글의 대괄호 표기 &#91;·&#93;(HTML 표 칸에서는 &amp;#91;)는 링크를 걷으면 글자다. 종전엔 표기째 남아 글만 저장한 결과에 "&#91;" 가 보였다
  }, i => s.slice(i + 1, text(i + 1)).replace(/(?<!\\)&(?:amp;)?#9([13]);/g, (_, d: string) => (d === "1" ? "[" : "]")))
}

const URL_IN_TEXT = new RegExp(BARE_URL, "gi")

const literal = 1, closeOnly = 2, ambiguous = 3

function classifyUrlStars(s: string): Uint8Array | undefined {
  let protectedStars: Uint8Array | undefined
  for (const m of s.matchAll(URL_IN_TEXT)) {
    const last = m[0].lastIndexOf("**")
    if (last < 0) continue
    protectedStars ??= new Uint8Array(s.length)
    protectedStars.fill(literal, m.index, m.index + m[0].length)
    protectedStars[m.index + last] = last >= gfmUrlEnd(m[0]) ? closeOnly : ambiguous
  }
  return protectedStars
}

function unbold(s: string): string {
  if (!s.includes("**")) return s
  const protectedStars = classifyUrlStars(s)
  const newline = charStop(s, /\n/)
  const pair = (i: number) => s[i] === "*" && s[i + 1] === "*" && s[i - 1] !== "\\"
  const next = stopFinder(s.length, i => s[i] === "\n" || (pair(i) && (!protectedStars?.[i] || protectedStars[i] === closeOnly)))
  const closer = stopFinder(s.length, e => {
    if (!pair(e) || e === 0 || /\s/.test(s[e - 1]) || protectedStars?.[e] === literal) return false
    if (protectedStars?.[e] !== ambiguous) return true
    // 주소 뒤에 글이 붙으면 GFM이 닫는 **까지 삼킨다. 같은 줄의 다음 표지가 닫을 수 있으면 주소 속 가림 별표를 보존한다.
    const j = next(e + 2)
    return j === s.length || s[j] === "\n" || /\s/.test(s[j - 1])
  })
  return replaceEach(s, /(?<!\\)\*\*(?=\S)/g, i => {
    if (protectedStars?.[i]) return -1
    const e = closer(i + 3)
    return e < newline(i + 2) ? e + 2 : -1
  }, (i, e) => s.slice(i + 2, e - 2))
}

/**
 * HTML 표 덩어리("<table>" 줄부터 짝이 맞는 "</table>" 까지) 밖의 줄에만 f 를 건다. HTML 표의 칸 글은 굵게 표지 없이 나가므로
 * (table/markdown cellInnerHtml) 그 안의 ** 는 모두 원문 글자다: 한 행이 한 줄이라 서로 다른 칸의 가림 별표("이름**"·"# 홍길동**")가
 * 굵게 짝으로 읽혀 지워졌다. 칸 안 원문 글자 "<table>" 은 &lt;table&gt; 로 나가 태그 수에 들지 않는다
 */
function outsideHtmlTables(s: string, f: (part: string) => string): string {
  if (!s.includes("<table>")) return f(s)
  const out: string[] = []
  let buf: string[] = [], depth = 0
  const flush = (): void => { if (buf.length) { out.push(f(buf.join("\n"))); buf = [] } }
  for (const line of s.split("\n")) {
    if (depth === 0 && line !== "<table>") { buf.push(line); continue }
    flush()
    out.push(line)
    depth += (line.match(/<table>/g)?.length ?? 0) - (line.match(/<\/table>/g)?.length ?? 0)
    if (depth < 0) depth = 0
  }
  flush()
  return out.join("\n")
}

export function toPlainMarkdown(md: string, preserveCellBreaks = false): string {
  const unlinked = unlinkUrls(dropImgTags(dropImageRefs(plainScripts(md))))
  const text = outsideHtmlTables(unlinked.replace(/(?<!\\)<\/?u>/g, "").replaceAll(PLAIN_BOLD_BOUNDARY, ""), unbold)
  // 한셀의 줄바꿈과 공백은 저장된 값이다. $/m은 셀 안 U+2028·U+2029 앞의 공백까지 지운다.
  const cleaned = preserveCellBreaks ? text : text
    // 묶음 머리에서만 시도한다(묶음 안 자리마다 끝까지 다시 세어 빈칸 10만 개에 19초였다)
    .replace(/(?<!<br>)(<br>)+(?=<\/t[dh]>)/g, "")
    .replace(/(?<![ \t])[ \t]+$/gm, "")
  return cleaned.replace(/\n{3,}/g, "\n\n").trim()
}
