/** 마크다운 각주: 정의 줄 `[^이름]: 글` 을 모으고 본문의 `[^이름]` 은 받는 쪽(HWPX 각주 개체, HTML·PDF 끝의 주석 목록)이 바꾼다 */

import { FENCE_RE } from "./md-marks.js"

const DEF_RE = /^ {0,3}\[\^([^[\]\s]+)\]:[ \t]*(.*)$/

/**
 * 각주 정의를 걷어내고 map 으로 준다. 들여 쓴 다음 줄(빈 줄 뒤에는 네 칸 넘게)은 같은 각주의 글이다. 같은 이름은 처음 정의가 이기고 뒤의 것은 본문에 남긴다.
 * 코드 블록(``` · ~~~) 안 줄은 코드 글이라 걷지 않는다: 펜스 판정은 parseMarkdownToBlocks 와 같다.
 * parserNotes: kordoc 파서가 내는 "(주: 1) 글)" 도 각주로 되돌린다
 */
export function extractFootnoteDefs(md: string, parserNotes = true): { md: string; defs: Map<string, string> } {
  const defs = new Map<string, string>()
  const lines = md.replace(/\r\n?/g, "\n").split("\n"), out: string[] = []
  let fence: string | null = null, inline = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (fence !== null) {
      if (line.replace(/^ {0,3}/, "").startsWith(fence)) fence = null
      out.push(line)
      continue
    }
    const open = FENCE_RE.exec(line)
    if (open) { fence = open[1]; out.push(line); continue }
    const def = DEF_RE.exec(line)
    if (!def || defs.has(def[1])) { out.push(parserNotes ? inlineNoteRefs(line, defs, () => `kordoc-note-${++inline}`) : line); continue }
    const text = [def[2].trim()]
    for (let j = i + 1; j < lines.length; j++) {
      const blank = j
      while (j < lines.length && !lines[j].trim()) j++
      if (j >= lines.length || !(j > blank ? /^(?: {4}|\t)/ : /^(?: {2}|\t)/).test(lines[j]) || /^\s*(?:`{3}|~{3})/.test(lines[j])) break
      text.push(lines[j].trim())
      i = j
    }
    defs.set(def[1], text.filter(Boolean).join(" "))
  }
  return { md: defs.size > 0 ? out.join("\n") : md, defs }
}

/**
 * kordoc 파서가 마크다운에 내는 각주 표기: 본문 참조 부호는 글 사이에("양성전략회의1), …"), 주석 글은 문단 끝 " (주: 1) 주석 글)",
 * 한 문단의 주석 여럿은 "; " 로 잇는다(section-walker addNote·table/builder). 이 꼴을 다시 각주 개체로 만든다: 글에 남으면 참조 부호와
 * "(주: …)" 가 본문 글자가 됐다. 부호는 "숫자)" 꼴만, 본문에서 부호 자리를 모두 찾았을 때만 바꾼다(표 줄·HTML 줄은 그대로)
 */
function inlineNoteRefs(line: string, defs: Map<string, string>, nextId: () => string): string {
  if (!line.endsWith(")") || /^\s*[|<]/.test(line)) return line
  const at = line.lastIndexOf(" (주: ")
  if (at <= 0) return line
  const notes = line.slice(at + 5, -1).split(/; (?=\d{1,3}\) )/).map(s => /^(\d{1,3}\))\s+(\S[\s\S]*)$/.exec(s))
  if (!notes.length || notes.some(n => !n)) return line
  let host = line.slice(0, at)
  const found: Array<{ pos: number; len: number }> = []
  let from = 0
  for (const n of notes) {
    let pos = host.indexOf(n![1], from)
    // 참조 부호는 앞 글자에 붙어 있다. 앞이 숫자·공백·여는 괄호면 "(1)"·"11)" 같은 본문 글이다
    while (pos >= 0 && (pos === 0 || /[\d\s(（]/.test(host[pos - 1]))) pos = host.indexOf(n![1], pos + 1)
    if (pos < 0) return line
    found.push({ pos, len: n![1].length })
    from = pos + n![1].length
  }
  for (let k = found.length - 1; k >= 0; k--) {
    const id = nextId()
    defs.set(id, notes[k]![2].trim())
    host = host.slice(0, found[k].pos) + `[^${id}]` + host.slice(found[k].pos + found[k].len)
  }
  return host
}
