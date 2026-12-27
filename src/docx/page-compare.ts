/**
 * 쪽을 넘는 블록을 갈라도 되는가를 끝 출력(옵션을 다 건 쪽별 마크다운)에서 견준다. 블록끼리 견주면 그 뒤 단계(1열 표의 줄 잇기, 옆 문단
 * 합치기, joinSpacedLabels 같은 후처리)가 조각을 달리 바꾸는 것이 안 보인다. 마크다운은 CommonMark 로 읽는다: "2." 가 앞줄에 따라
 * 목록이기도 문단이기도 하다
 */
import MarkdownIt from "markdown-it"

/** 마크다운 블록 하나. row 는 칸마다, 나머지는 글 하나 */
interface MarkdownPart { kind: string; texts: string[] }

const reader = new MarkdownIt({ html: true })
reader.core.ruler.disable(["inline"])

const PARAGRAPH = "paragraph_open p 0"
/** 가른 자리에서 사라지는 것: 빈칸·줄바꿈 */
const JOINT = /^(?:\s|<br>)+/

/** 칸 글. 이스케이프는 풀지 않는다: 칸 끝의 "\\" 처럼 조각에서만 붙는 것도 달라진 줄이다. (?<!\s) 가 없으면 줄바꿈 없는 긴 빈칸에서 제곱 시간이다 */
export const cellText = (text: string): string => text.replace(/(?<!\s)\s*\n\s*/g, " ").trim()

/** HTML 표의 맨 바깥 행들. 칸 안의 표는 칸 글이다 */
function htmlRows(html: string): MarkdownPart[] {
  const rows: MarkdownPart[] = []
  let depth = 0, from = 0
  for (const m of html.matchAll(/<(\/?)(table|tr|td|th)((?: (?:colspan|rowspan)="\d+")*)>/g)) {
    const [tag, close, name, spans] = m
    if (name === "table") depth += close ? -1 : 1
    else if (depth !== 1) continue
    else if (name === "tr") { if (!close) rows.push({ kind: "row", texts: [] }) }
    else if (!close) { rows[rows.length - 1].kind += spans + ","; from = m.index + tag.length }
    else rows[rows.length - 1].texts.push(cellText(html.slice(from, m.index)))
  }
  return rows.map(row => ({ ...row, kind: row.kind.replace(/(?<!,),+$/, "") }))
}

function readMarkdown(markdown: string): MarkdownPart[] {
  const parts: MarkdownPart[] = []
  let depth = 0, row: string[] | undefined, parent = ""
  for (const t of reader.parse(markdown, {})) {
    if (t.type === "list_item_open" || t.type === "blockquote_open") parts.push({ kind: `${t.type} ${++depth} ${t.info}${t.markup}`, texts: [] })
    else if (t.type === "list_item_close" || t.type === "blockquote_close") depth--
    else if (t.type === "tr_open") row = []
    else if (t.type === "tr_close") { parts.push({ kind: "row", texts: row! }); row = undefined }
    else if (t.type === "inline") { if (row) row.push(cellText(t.content)); else parts.push({ kind: `${parent} ${depth}`, texts: [t.content] }) }
    else if (t.type === "html_block" && /^\s*<table>/.test(t.content)) for (const r of htmlRows(t.content)) parts.push(r)
    // tableFormat "gfm" 의 표 번호 주석은 조각마다 붙는다
    else if (t.type === "html_block" && /^<!-- <table id="[^"]*"(?: header_rows="\d+")? \/> -->\s*$/.test(t.content)) continue
    else if (!t.nesting && t.type !== "text") parts.push({ kind: `${t.type} ${depth}`, texts: [t.content] })
    parent = `${t.type} ${t.tag}`
  }
  return parts
}

/** 이어진 쪽 앞에 다시 붙인 머리 행을 뺀다. 1열 표의 머리는 뒤 줄과 한 문단일 수 있다 */
function dropHeader(page: MarkdownPart[], header: MarkdownPart[]): MarkdownPart[] | undefined {
  for (const [i, h] of header.entries()) {
    const p = page[i]
    if (p?.kind !== h.kind || p.texts.length !== h.texts.length) return
    if (p.texts.every((t, k) => t === h.texts[k])) continue
    if (i < header.length - 1 || h.kind === "row" || !p.texts[0].startsWith(h.texts[0] + "\n")) return
    return [{ ...p, texts: [p.texts[0].slice(h.texts[0].length + 1)] }, ...page.slice(i + 1)]
  }
  return page.slice(header.length)
}

/**
 * 쪽들을 이은 것이 가르지 않은 것과 같은가: 블록의 종류·순서와 글(빈칸까지)이 같고, 쪽의 끝과 다음 쪽 첫머리에서만 한 블록이 둘로 갈린다.
 * 갈린 뒤쪽은 문단이나 같은 종류여야 한다. 제목은 뒤쪽이 제목이 아니게 되므로 가르지 않는다.
 * header: 둘째 쪽부터 앞에 다시 붙인 머리 행의 마크다운
 */
export function samePages(whole: string, pages: string[], header = ""): boolean {
  const parts = readMarkdown(whole), head = readMarkdown(header)
  let i = 0
  let rest: string[] | undefined
  for (const [n, markdown] of pages.entries()) {
    const page = n && head.length ? dropHeader(readMarkdown(markdown), head) : readMarkdown(markdown)
    if (!page) return false
    for (const [k, p] of page.entries()) {
      const w = parts[i]
      if (!w || (rest && k > 0) || (p.kind !== w.kind && !(rest && p.kind === PARAGRAPH))) return false
      const from = rest?.map(t => t.replace(JOINT, "")) ?? w.texts
      if (from.length !== p.texts.length || !from.every((t, c) => t.startsWith(p.texts[c]))) return false
      const left = from.map((t, c) => t.slice(p.texts[c].length))
      if (left.every(t => !t.replace(JOINT, ""))) { rest = undefined; i++; continue }
      // 갈린 칸 뒤의 칸 글이 이 쪽에 있으면 쪽을 이은 글의 차례가 바뀐다
      const cut = left.findIndex(t => t.replace(JOINT, ""))
      if (k < page.length - 1 || w.kind.startsWith("heading") || p.texts.slice(cut + 1).some(Boolean)) return false
      rest = left
    }
  }
  return !rest && i === parts.length
}
