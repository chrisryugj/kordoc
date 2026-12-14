/**
 * 평문 Markdown(`plain` 옵션) — 글만 필요한 색인·RAG 용. 구조(제목·목록·표)는 두고 글이 아닌 표기만 걷는다:
 * 그림 자리 표시(`![image](…)`·칸 안 `<img>`), 링크 URL(`[글](https://…)` → 글), 밑줄 `<u>`, 굵게 `**`.
 * 첨자 `<sup>`·`<sub>` 는 값이 바뀌지 않게 `^`·`_` 로 편다("10^4"·"H_2O", script-tags plainScripts).
 * 이미지 바이트를 저장하지 않는 호출에서 그림 자리 표시는 가리키는 파일이 없는 링크다.
 */

import { plainScripts } from "./script-tags.js"
import { charStop, stopFinder } from "./utils.js"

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
  }, i => s.slice(i + 1, text(i + 1)))
}

/** /(?<!\\)\*\*(?=\S)([^\n]*?\S)(?<!\\)\*\*\/g → "$1": 여는 ** 뒤 같은 줄에서 가장 가까운, 빈칸·역슬래시 아닌 글자 뒤 ** 까지 */
function unbold(s: string): string {
  const newline = charStop(s, /\n/)
  const closer = stopFinder(s.length, e => s[e] === "*" && s[e + 1] === "*" && e > 0 && s[e - 1] !== "\\" && /\S/.test(s[e - 1]))
  return replaceEach(s, /(?<!\\)\*\*(?=\S)/g, i => {
    const e = closer(i + 3)
    return e < newline(i + 2) ? e + 2 : -1
  }, (i, e) => s.slice(i + 2, e - 2))
}

export function toPlainMarkdown(md: string): string {
  const unlinked = unlinkUrls(dropImgTags(dropImageRefs(plainScripts(md))))
  return unbold(unlinked.replace(/(?<!\\)<\/?u>/g, ""))
    // 묶음 머리에서만 시도한다(묶음 안 자리마다 끝까지 다시 세어 빈칸 10만 개에 19초였다)
    .replace(/(?<!<br>)(<br>)+(?=<\/t[dh]>)/g, "")
    .replace(/(?<![ \t])[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}
