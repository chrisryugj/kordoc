/**
 * 마크다운 원고에 섞인 HTML 서식 태그를 마크다운으로. AI 가 쓴 원고와 GitHub 문서는 "<b>합계</b>"·"<p align=center>"·"<details>" 를 섞어 쓰는데
 * HWPX·HTML·PDF 모두 태그를 글자로 찍었다. 짝이 맞는 것만 바꾼다: 코드 안, 이스케이프한 "\<b>"(파서가 원문 글자를 내는 꼴), 짝 없는 태그,
 * 목록에 없는 이름("<기관명>")은 글자다. 줄바꿈·첨자·밑줄·표 태그는 받는 쪽이 읽으므로 그대로 둔다. 정렬은 줄마다 "<center>글</center>"·"<right>글</right>"
 * (제목은 "# <center>제목</center>") 한 꼴로 내고 받는 쪽이 splitAlign 으로 읽는다
 */

import { CODE_SPAN_SRC } from "./image-ref.js"
import { NESTED_FENCE_RE } from "./md-marks.js"
import { isDateLine } from "./numbering.js"

/** 글 안의 태그 → 마크다운 표지("" 는 태그만 뺀다) */
const INLINE: Record<string, string> = {
  b: "**", strong: "**", i: "*", em: "*", s: "~~", del: "~~", strike: "~~", code: "`", ins: "", a: "",
  mark: "", kbd: "", samp: "", tt: "", small: "", big: "", span: "", font: "", abbr: "", cite: "", q: "", label: "", time: "", picture: "",
  sub: "", sup: "",
}
/** 한 줄 안의 짝은 받는 쪽이 읽는다. 여러 줄을 감싼 것만 뺀다 */
const SCRIPT = new Set(["sub", "sup"])
/** HTML 표 칸 글의 태그는 받는 쪽이 읽는 한 이름으로 */
const CELL_TAG: Record<string, string> = { "**": "b", "*": "i", "~~": "s" }
/** 앞뒤로 줄이 갈리는 태그 */
const BLOCK = new Set(["p", "div", "section", "article", "main", "header", "footer", "aside", "nav", "figure", "figcaption", "details", "summary",
  "address", "blockquote", "ul", "ol", "li", "dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6"])
/** 정렬 태그 */
const ALIGN = new Set(["center", "right"])

const TAG = /<(\/?)([a-z][a-z0-9]*)((?:\s[^<>]*)?)>/gi
const LITERAL = new RegExp(`\\\\[^\\n]|${CODE_SPAN_SRC}`, "g")
/** 글이 시작되기 전: 줄 머리의 인용·목록·제목 표지 / 표 칸의 앞 선, HTML 칸 여는 태그, 줄바꿈 */
const LINE_HEAD = /^[\s>]*(?:(?:[-*+]|\d+[.)]|#{1,6})\s+)?$/
const CELL_HEAD = /(?:\||<(?:td|th|caption)(?:\s[^<>]*)?>|<(?:center|right)>|<br\s*\/?>)\s*$/i
const TEXT_END = /^\s*(?:$|\||<\/(?:td|th|caption|center|right)>|<br\s*\/?>)/i
/** HTML 블록이 시작되는 줄. 빈 줄까지는 들여쓰기가 뜻이 없다(네 칸이면 코드 상자가 됐다) */
const BLOCK_LINE = /^\s*<\/?(?:p|div|section|article|main|header|footer|aside|nav|figure|figcaption|details|summary|address|blockquote|[uod]l|li|d[td]|h[1-6])[\s>]/i
const SAFE_HREF = /\shref\s*=\s*(?:"((?:https?:|mailto:|tel:|#)[^"\s()<>]*)"|'((?:https?:|mailto:|tel:|#)[^'\s()<>]*)')/i

/** 글 속 그림 태그의 주소와 설명 */
const IMG_SRC = /\ssrc\s*=\s*(?:"([^"\s()<>]+)"|'([^'\s()<>]+)')/i
const IMG_ALT = /\salt\s*=\s*(?:"([^"[\]]*)"|'([^'[\]]*)')/i

const ALIGN_ATTR = /\s(?:align\s*=\s*["']?|style\s*=\s*["'][^"']*text-align\s*:\s*)(center|right)\b/i
/** 정렬을 다는 줄의 앞(제목 표지)과 글. 목록·표·인용·구분선·블록 태그 줄에는 달지 않는다 */
const ALIGN_LINE = /^(\s*(?:#{1,6}\s+)?)(?![-*+]\s|[|>]|(?:[-*_=]\s*){3,}$|<(?!\/?(?:a|b|strong|i|em|u|span|font|mark|small|code|sub|sup|img|picture)\b))\S/i
const H_TAG = /^h[1-6]$/
const MAX_ALIGN_LINES = 200
/** 줄 끝에서 닫히지 않은 태그("<img⏎  src=…⏎>") */
const OPEN_TAG_END = /<\/?([a-z][a-z0-9]*)(?:\s[^<>]*)?$/i
const MAX_TAG_LINES = 12

/** GitHub 알림 상자의 첫 줄 "> [!NOTE]" */
const ALERT = /^(\s*(?:>\s*)+)\[!(note|tip|important|warning|caution)\][ \t]*(.*?)[ \t]*$/i
const ALERT_LABEL: Record<string, string> = { note: "참고", tip: "도움말", important: "중요", warning: "주의", caution: "경고" }

type Edit = [at: number, end: number, text: string, block: boolean]
interface Tag { line: number; at: number; end: number; name: string; attrs: string; table: boolean; n?: number; lists?: Tag[] }

export function foldHtmlTags(md: string): string {
  if (!/<\/[a-z]|<(?:hr|img)\b|\[!/i.test(md)) return md
  const lines = joinTagLines(md.replace(/\r\n?/g, "\n").split("\n")), code = codeLines(lines)
  const edits = lines.map((): Edit[] => [])
  const open = new Map<string, Tag[]>()
  let table = 0, htmlBlock = false

  for (let i = 0; i < lines.length; i++) {
    if (code[i]) continue
    let line = lines[i]
    const alert = ALERT.exec(line)
    if (alert) {
      // 이름과 글은 줄을 가른다
      const more = /^\s*>\s*\S/.test(lines[i + 1] ?? "")
      lines[i] = `${alert[1]}**${alert[3].replace(/\*\*/g, "") || ALERT_LABEL[alert[2].toLowerCase()]}**${more ? "\\" : ""}`
      continue
    }
    if (/^\s*<hr(?:\s[^<>]*)?>\s*$/i.test(line)) { lines[i] = "***"; continue }
    htmlBlock = !!line.trim() && (htmlBlock || BLOCK_LINE.test(line))
    if (htmlBlock && !table && /^(?: {4}|\t)/.test(line) && !/^\s*(?:[-*+]|\d+[.)]) /.test(line)) line = lines[i] = line.trimStart()
    // 글 안의 태그는 문단·표의 줄 안에서만 짝을 찾는다
    const row = /^\s*\|/.test(line)
    if (!line.trim() || row) for (const name in INLINE) open.delete(name)
    if (!line.includes("<")) continue

    const masked = line.replace(LITERAL, m => " ".repeat(m.length))
    const text = table || /<table[\s>]/i.test(masked) ? line : masked // HTML 표 칸의 백틱은 글자다
    let last = 0 // 표 칸이 바뀌면 글 안의 태그 짝도 새로 찾는다
    for (const m of text.matchAll(TAG)) {
      const name = m[2].toLowerCase(), at = m.index, end = at + m[0].length
      if (name === "table") table = Math.max(0, table + (m[1] ? -1 : 1))
      if (/^(?:table|t[dhr])$/.test(name) || (row && text.slice(last, at).includes("|"))) for (const n in INLINE) open.delete(n)
      last = at
      if (name === "img" && !table) {
        const src = IMG_SRC.exec(m[3]), alt = IMG_ALT.exec(m[3])
        if (src) edits[i].push([at, end, `![${alt?.[1] ?? alt?.[2] ?? ""}](${src[1] ?? src[2]})`, false])
        continue
      }
      if (name === "source" && open.get("picture")?.length) { edits[i].push([at, end, "", false]); continue }
      const block = BLOCK.has(name) || ALIGN.has(name)
      if (!block && !(name in INLINE)) continue
      if (!m[1]) {
        if (m[3].endsWith("/")) { if (!table) edits[i].push([at, end, "", block]); continue }
        const tag: Tag = { line: i, at, end, name, attrs: m[3], table: table > 0 }
        if (name === "ul" || name === "ol") tag.n = 0
        if (name === "li") tag.lists = [...open.get("ul") ?? [], ...open.get("ol") ?? []].sort((a, b) => a.line - b.line || a.at - b.at)
        const stack = open.get(name)
        if (stack) stack.push(tag); else open.set(name, [tag])
        continue
      }
      const from = open.get(name)?.pop()
      if (!from || (SCRIPT.has(name) && (from.table || from.line === i))) continue
      if (ALIGN.has(name) && isAlignedLine(from, lines[i], i, at, end)) { edits[i].push([from.at, from.end, `<${name}>`, false], [at, end, `</${name}>`, false]); continue }
      const [before, after] = block ? blockMarks(from, lines, i, at, end) : inlineMarks(from, lines, i, at, end)
      edits[from.line].push([from.at, from.end, before, block])
      edits[i].push([at, end, after, block])
      if (block && !from.table) alignLines(from, lines, i, at, end, edits, code)
    }
  }

  return lines.map((line, i) => edits[i].length ? applyEdits(line, edits[i].sort((a, b) => a[0] - b[0] || a[1] - b[1])) : line).join("\n")
}

/** 줄마다 코드 블록인가(여닫는 줄까지) */
function codeLines(lines: string[]): boolean[] {
  let fence: string | null = null
  return lines.map(line => {
    if (fence !== null) { if (line.replace(/^[ \t>]*/, "").startsWith(fence)) fence = null; return true }
    fence = NESTED_FENCE_RE.exec(line)?.[1] ?? null
    return fence !== null
  })
}

/** 여러 줄에 걸친 태그("<img⏎  src=…⏎>")를 한 줄로 모은다 */
function joinTagLines(lines: string[]): string[] {
  const code = codeLines(lines), out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]
    for (let n = 0; n < MAX_TAG_LINES && !code[i]; n++) {
      const name = OPEN_TAG_END.exec(line.replace(LITERAL, ""))?.[1].toLowerCase()
      if (!name || !(name in INLINE || BLOCK.has(name) || name === "img" || name === "source")) break
      let j = i + 1
      while (j < lines.length && j - i < MAX_TAG_LINES && /^\s*[^\s<>][^<>]*$/.test(lines[j])) j++
      if (j >= lines.length || code[j] || !/^[^<>]*>/.test(lines[j])) break
      line = [line.trimEnd(), ...lines.slice(i + 1, j + 1).map(l => l.trim())].join(" ")
      i = j
    }
    out.push(line)
  }
  return out
}

/** 줄(또는 제목 표지 뒤)을 통째로 감싼 "<center>글</center>" */
function isAlignedLine(from: Tag, src: string, line: number, at: number, end: number): boolean {
  return !from.table && from.line === line && /^ {0,3}(?:#{1,6}\s+)?$/.test(src.slice(0, from.at)) && !src.slice(end).trim() && !!src.slice(from.end, at).trim()
}

/** 정렬한 블록("<p align=center>"·"<div style=text-align:right>"·"<center>") 안의 글과 제목 줄을 저마다 "<center>글</center>" 로 */
function alignLines(from: Tag, lines: string[], line: number, at: number, end: number, edits: Edit[][], code: boolean[]): void {
  const align = ALIGN.has(from.name) ? from.name : ALIGN_ATTR.exec(from.attrs)?.[1].toLowerCase()
  if (!align || line - from.line > MAX_ALIGN_LINES || lines[from.line].slice(0, from.at).trim() || lines[line].slice(end).trim()) return
  for (let k = from.line; k <= line; k++) {
    if (code[k] || edits[k].some(e => ALIGN.has(e[2].slice(1, -1)))) continue
    let start = k === from.line ? from.end : 0, stop = k === line ? at : lines[k].length
    // 이 줄을 제목으로 바꾼 "<h1>제목</h1>" 은 태그 안쪽을 감싼다
    const h = edits[k].findIndex(e => /^#{1,6} $/.test(e[2]))
    if (h >= 0 && !H_TAG.test(from.name)) { start = edits[k][h][1]; stop = edits[k][h + 1][0] }
    const text = lines[k].slice(start, stop), head = ALIGN_LINE.exec(text)?.[1]
    if (head === undefined || !text.replace(TAG, m => /^<img/i.test(m) ? "그림" : "").trim() || (/^\s*\d+[.)]\s/.test(text) && !isDateLine(text.trimStart()))) continue
    // 닫는 "#" 묶음은 표지라 밖에 둔다
    if (head.trim()) stop -= /(?:\s+#+)?\s*$/.exec(text)![0].length
    edits[k].push([start + head.length, start + head.length, `<${align}>`, false], [stop, stop, `</${align}>`, false])
  }
}

/** 줄 하나를 차지한 제목·목록 태그는 마크다운 제목·목록으로. 줄 가운데나 표 칸의 목록은 줄마다 "• " 를 단다 */
function blockMarks(from: Tag, lines: string[], line: number, at: number, end: number): [string, string] {
  const src = lines[from.line], first = !from.table && !src.slice(0, from.at).trim()
  if (/^h[1-6]$/.test(from.name)) {
    if (!first || from.line !== line || src.slice(end).trim() || !src.slice(from.end, at).trim()) return ["", ""]
    from.at = 0
    return ["#".repeat(+from.name[1]) + " ", ""]
  }
  if (from.name !== "li") return ["", ""]
  const list = from.lists!.at(-1), solo = first && !/<li[\s>]/i.test(src.slice(from.end))
  const mark = list?.name === "ol" ? `${++list.n!}. ` : solo ? "- " : "• "
  if (!solo) return [mark, ""]
  from.at = 0
  return ["  ".repeat(Math.max(0, from.lists!.length - 1)) + mark, ""]
}

function inlineMarks(from: Tag, lines: string[], line: number, at: number, end: number): [string, string] {
  const href = from.name === "a" ? SAFE_HREF.exec(from.attrs) : null, url = href?.[1] ?? href?.[2]
  // HTML 표의 칸 글은 마크다운이 아니라 표지를 넣으면 글자로 찍힌다. 링크는 받는 쪽이 읽는 꼴로만
  if (from.table && /^\shref="[^"<>]*"$/.test(from.attrs)) return [`<a${from.attrs}>`, "</a>"]
  const mark = INLINE[from.name], cellTag = CELL_TAG[mark]
  if (from.table) return url ? [`<a href="${url}">`, "</a>"] : from.name === "ins" ? ["<u>", "</u>"] : cellTag ? [`<${cellTag}>`, `</${cellTag}>`] : ["", ""]
  if (from.name === "ins") return ["<u>", "</u>"]
  if (from.line !== line) return ["", ""]
  const inner = lines[line].slice(from.end, at), near = (lines[line][from.at - 1] ?? "") + (lines[line][end] ?? "")
  if (from.name === "a") return url && inner.trim() && !/[[\]]|<img/i.test(inner) ? ["[", `](${url})`] : ["", ""]
  if (!mark || !inner.trim() || inner !== inner.trim() || inner.includes(mark[0]) || near.includes(mark[0])) return ["", ""]
  // 나란한 "<b>가</b><b>나</b>" 를 "**가****나**" 로 쓰면 짝을 못 찾는다
  if (mark !== "`" && (/^<[a-z]/i.test(lines[line].slice(end, end + 2)) || /<\/[a-z]+>$/i.test(lines[line].slice(Math.max(0, from.at - 10), from.at)))) return ["", ""]
  return mark === "`" && /[&<\\]/.test(inner) ? ["", ""] : [mark, mark]
}

/** 바꿀 자리를 한 번에 옮긴다. 이웃한 블록 태그 묶음은 앞뒤에 모두 글이 있을 때만 줄바꿈 하나가 된다 */
function applyEdits(line: string, edits: Edit[]): string {
  const parts: string[] = []
  let from = 0, size = 0, tail = "" // tail = 지금까지 낸 글의 끝 300자
  const put = (s: string): void => { parts.push(s); size += s.length; tail = (tail + s.slice(-300)).slice(-300) }
  for (let k = 0; k < edits.length; k++) {
    const [at, end, text, block] = edits[k]
    put(line.slice(from, at))
    from = end
    if (!block) { put(text); continue }
    let mark = text
    while (k + 1 < edits.length && edits[k + 1][3] && !line.slice(from, edits[k + 1][0]).trim()) { k++; from = edits[k][1]; mark += edits[k][2] }
    const head = CELL_HEAD.test(tail) || (size <= 300 && LINE_HEAD.test(tail))
    if (!head && !TEXT_END.test(line.slice(from, from + 300))) put("<br>")
    put(mark)
    if (head || mark || tail.endsWith("<br>")) while (line[from] === " " || line[from] === "\t") from++
  }
  put(line.slice(from))
  return parts.some(p => p.trim()) ? parts.join("") : ""
}
