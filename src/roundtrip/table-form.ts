/** 패치 검증이 편집본의 HTML 표와 다시 읽은 표를 비교할 때 쓰는 꼴 */
import { blocksToMarkdown } from "../table/builder.js"
import { extractTopLevelTables, htmlCellInnerToLines, parseHtmlTable, splitMarkdownUnits, type MdUnit } from "./markdown-units.js"
import { cellStarts } from "./row-order.js"

/**
 * 칸 경계가 없는 열을 합쳐 colspan 을 줄이고, 오른쪽 끝의 빈 열을 빼고, 첫 행만 머리 칸으로 적는다. 파서가 내는 표가 늘 이 꼴이라, 행을
 * 지워 경계가 없어지거나 다음 행이 첫 행이 된 편집본의 표도 맞춘다. 칸이 겹치거나 자리가 빈 표는 그대로 둔다
 */
export function tightTable(raw: string): string {
  const rows = parseHtmlTable(raw)
  const starts = rows?.length ? cellStarts(rows.map(r => r.cells), rows[0].cells.reduce((n, c) => n + c.colSpan, 0)) : null
  if (!rows || !starts) return raw
  const edges = [...new Set(starts.flat())].sort((a, b) => a - b)
  while (edges.length > 1 && rows.every((r, i) => r.cells.every((c, k) => starts[i][k] !== edges[edges.length - 1] || !c.inner.trim()))) edges.pop()
  const cell = (tag: string, c: { inner: string; colSpan: number; rowSpan: number }, at: number): string => {
    const cols = edges.filter(x => x >= at && x < at + c.colSpan).length
    if (!cols) return ""
    const inner = extractTopLevelTables(c.inner).reduce((s, t) => s.replace(t, () => tightTable(t)), c.inner)
    return `<${tag}${cols > 1 ? ` colspan="${cols}"` : ""}${c.rowSpan > 1 ? ` rowspan="${c.rowSpan}"` : ""}>${inner}</${tag}>`
  }
  return `<table>\n${rows.map((r, i) => `<tr>${r.cells.map((c, k) => cell(r.tag, c, starts[i][k])).join("")}</tr>\n`).join("")}</table>`
}

/** 합친 칸과 안쪽 표가 없어진 HTML 표를 다시 읽을 때 나오는 유닛으로: 여러 열이면 파이프 표, 글을 채운 1열 표(빈 입력 상자)면 글. 유닛 수는 그대로 */
export function mergedTablesAsRead(units: MdUnit[]): MdUnit[] {
  return units.map(u => {
    const rows = u.kind === "html-table" ? parseHtmlTable(tightTable(u.raw)) : null, cols = rows?.[0]?.cells.length
    if (!rows || !cols || rows.some(r => r.cells.length !== cols || r.cells.some(c => c.colSpan > 1 || c.rowSpan > 1 || /<table[\s>]/i.test(c.inner)))) return u
    const cells = rows.map(r => r.cells.map(c => ({ text: htmlCellInnerToLines(c.inner).rows.map(l => l.markdown).join("\n"), colSpan: 1, rowSpan: 1 })))
    const text = splitMarkdownUnits(blocksToMarkdown([{ type: "table", table: { rows: rows.length, cols, hasHeader: false, cells } }]))
    return text.length === 1 ? text[0] : u
  })
}
