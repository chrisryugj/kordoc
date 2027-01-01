/**
 * patch 가 새 글을 마크다운 서식대로 넣을 때 쓰는 HWPX 글자 모양 책 — header 의 charPr 마다 서식 비트(굵게·기울임·취소선·밑줄·첨자,
 * 파서 styles.ts 와 같은 판정)를 읽고, 서식 비트만 다른 짝을 찾거나 비트를 빼고 더해 만든다. 만든 짝은 header 끝에 덧붙인다.
 */

import { isRealStrikeShape } from "../hwpx/styles.js"
import { EMPH_BOLD, EMPH_ITALIC, EMPH_STRIKE, EMPH_UNDERLINE, EMPH_SUP, EMPH_SUB, runOpenAt } from "./inline-edit.js"
import type { ScanCell, ScanParagraph, ScanTable, SectionScan, SpliceEdit } from "./source-map.js"
import { safeMax } from "../utils.js"

const CHAR_PR_RE = /<hh:charPr\b[^>]{0,4096}?(?:\/>|>[\s\S]{0,16384}?<\/hh:charPr>)/g
const ELEM = (tag: string): RegExp => new RegExp(`<hh:${tag}\\b[^>]{0,512}?(?:\\/>|>\\s*<\\/hh:${tag}>)`, "g")

/** charPr XML 의 서식 비트 (styles.ts parseCharProperties 와 같은 판정) */
export function charPrFlags(xml: string): number {
  const open = /^<hh:charPr\b[^>]*>/.exec(xml)?.[0] ?? xml
  let f = 0
  if (/<hh:bold\b/.test(xml) || /\sbold="(?:1|true)"/.test(open)) f |= EMPH_BOLD
  if (/<hh:italic\b/.test(xml) || /\sitalic="(?:1|true)"/.test(open)) f |= EMPH_ITALIC
  const strike = /<hh:strikeout\b[^>]{0,512}?\bshape="([^"]{0,40})"/.exec(xml)?.[1]
  if (strike !== undefined && isRealStrikeShape(strike)) f |= EMPH_STRIKE
  if (/<hh:underline\b[^>]{0,512}?\btype="BOTTOM"/.test(xml)) f |= EMPH_UNDERLINE
  if (/<hh:supscript\b/.test(xml)) f |= EMPH_SUP
  if (/<hh:subscript\b/.test(xml)) f |= EMPH_SUB
  return f
}

/** 서식 비트를 걷은 정의 — 같으면 서식 말고는 같은 글자 모양 */
function keyOf(xml: string): string {
  return xml.replace(/\sid="\d{1,10}"/, "").replace(/\s(?:bold|italic)="[^"]{0,16}"/g, "")
    .replace(ELEM("bold"), "").replace(ELEM("italic"), "").replace(ELEM("supscript"), "").replace(ELEM("subscript"), "")
    .replace(/<hh:underline\b[^>]{0,512}?\/>/g, "").replace(/<hh:strikeout\b[^>]{0,512}?\/>/g, "")
}

/** 서식 비트를 뺀 charPr XML — 밑줄·취소선은 종류만 없음으로 */
function withoutBits(xml: string, bits: number): string {
  let x = xml
  if (bits & EMPH_BOLD) x = x.replace(ELEM("bold"), "").replace(/(<hh:charPr\b[^>]*?)\sbold="(?:1|true)"/, "$1")
  if (bits & EMPH_ITALIC) x = x.replace(ELEM("italic"), "").replace(/(<hh:charPr\b[^>]*?)\sitalic="(?:1|true)"/, "$1")
  if (bits & EMPH_SUP) x = x.replace(ELEM("supscript"), "")
  if (bits & EMPH_SUB) x = x.replace(ELEM("subscript"), "")
  if (bits & EMPH_UNDERLINE) x = x.replace(/(<hh:underline\b[^>]{0,512}?\btype=")BOTTOM"/, '$1NONE"')
  if (bits & EMPH_STRIKE) x = x.replace(/(<hh:strikeout\b[^>]{0,512}?\bshape=")[^"]{0,40}"/, '$1NONE"')
  return x
}

/**
 * 서식 비트를 더한 charPr XML — 요소를 스키마 순서(fontRef·ratio·spacing·relSz·offset·italic·bold·underline·strikeout·outline·shadow·
 * emboss·engrave·supscript·subscript) 자리에 넣는다. 밑줄은 종류 BOTTOM·취소선은 모양 SOLID, 요소가 없으면(kordoc 생성 header) 만든다
 */
function withBits(xml: string, bits: number): string {
  let x = xml
  /** after 중 마지막으로 있는 요소 뒤(하나도 없으면 charPr 닫기 앞)에 el 을 넣는다 */
  const put = (after: string[], el: string): void => {
    let at = -1
    for (const t of after) {
      const m = new RegExp(`<hh:${t}\\b[^>]{0,1024}?(?:/>|>[\\s\\S]{0,4096}?</hh:${t}>)`).exec(x)
      if (m) at = Math.max(at, m.index + m[0].length)
    }
    if (at < 0) at = x.lastIndexOf("</hh:charPr>")
    if (at >= 0) x = x.slice(0, at) + el + x.slice(at)
  }
  const head = ["fontRef", "ratio", "spacing", "relSz", "offset"]
  if (bits & EMPH_ITALIC && !/<hh:italic\b/.test(x)) put(head, "<hh:italic/>")
  if (bits & EMPH_BOLD && !/<hh:bold\b/.test(x)) put([...head, "italic"], "<hh:bold/>")
  if (bits & EMPH_UNDERLINE) {
    if (/<hh:underline\b/.test(x)) x = x.replace(/(<hh:underline\b[^>]{0,512}?\btype=")[^"]{0,16}"/, '$1BOTTOM"')
    else put([...head, "italic", "bold"], `<hh:underline type="BOTTOM" shape="SOLID" color="#000000"/>`)
  }
  if (bits & EMPH_STRIKE) {
    if (/<hh:strikeout\b/.test(x)) x = x.replace(/(<hh:strikeout\b[^>]{0,512}?\bshape=")[^"]{0,40}"/, '$1SOLID"')
    else put([...head, "italic", "bold", "underline"], `<hh:strikeout shape="SOLID" color="#000000"/>`)
  }
  const tail = [...head, "italic", "bold", "underline", "strikeout", "outline", "shadow", "emboss", "engrave"]
  if (bits & EMPH_SUP && !/<hh:supscript\b/.test(x)) put(tail, "<hh:supscript/>")
  if (bits & EMPH_SUB && !/<hh:subscript\b/.test(x)) put(tail, "<hh:subscript/>")
  return x
}

export interface CharPrBook {
  /** 글자 모양의 서식 비트 (header 에 없으면 undefined) */
  flagsOf(id: string): number | undefined
  /** id 와 서식 비트만 다른(flags) 글자 모양 — header 에 있으면 그 id, 없으면 비트를 빼고 더해 만든 새 id. 그렇게 못 만들면 undefined */
  variant(id: string, flags: number): string | undefined
  /** 글자 색(textColor, header 에 없으면 undefined) */
  colorOf(id: string): string | undefined
  /** id 와 글자 색만 다른(color) 글자 모양 — header 에 있으면 그 id, 없으면 색만 바꿔 만든 새 id. id 가 없으면 undefined */
  recolor(id: string, color: string): string | undefined
  /** 만든 글자 모양 수 */
  added(): number
  /** 만든 글자 모양을 header 의 charProperties 끝에 덧붙인 판 (만든 게 없으면 그대로) */
  apply(header: string): string
}

/** charPr 여는 태그의 글자 색 */
function colorIn(xml: string | undefined): string | undefined {
  return xml ? /^<hh:charPr\b[^>]*?\btextColor="([^"]{0,16})"/.exec(xml)?.[1]?.toUpperCase() : undefined
}

export function charPrBook(headerXml: string): CharPrBook {
  const entries = new Map<string, { xml: string; flags: number; key: string }>()
  const byKey = new Map<string, Map<number, string>>()
  const register = (id: string, xml: string): void => {
    const e = { xml, flags: charPrFlags(xml), key: keyOf(xml) }
    entries.set(id, e)
    const m = byKey.get(e.key) ?? new Map<number, string>()
    if (!m.has(e.flags)) m.set(e.flags, id)
    byKey.set(e.key, m)
  }
  for (const m of headerXml.matchAll(CHAR_PR_RE)) {
    const id = /\bid="(\d{1,10})"/.exec(m[0])?.[1]
    if (id !== undefined && !entries.has(id)) register(id, m[0])
  }
  let next = 1 + Math.max(-1, safeMax([...entries.keys()].map(Number)))
  const added: string[] = []
  const recolorOnce = (id: string, color: string): string | undefined => {
    const e = entries.get(id)
    if (!e) return undefined
    if (colorIn(e.xml) === color) return id
    const xml = e.xml.replace(/(<hh:charPr\b[^>]*?\btextColor=")[^"]{0,16}"/, `$1${color}"`)
    if (colorIn(xml) !== color) return undefined
    const bare = xml.replace(/\sid="\d{1,10}"/, "")
    for (const [k, o] of entries) if (o.xml.replace(/\sid="\d{1,10}"/, "") === bare) return k
    const nid = String(next++)
    const made = xml.replace(/\bid="\d{1,10}"/, `id="${nid}"`)
    register(nid, made)
    added.push(made)
    return nid
  }
  /** 같은 색 바꾸기는 한 번만 구한다: 한 번에 글자 모양 전부와 견줘, 빈 칸 수천 개를 채우면 칸 수 × 글자 모양 수로 늘었다 */
  const recolored = new Map<string, string | undefined>()
  return {
    flagsOf: id => entries.get(id)?.flags,
    variant(id, flags) {
      const e = entries.get(id)
      if (!e) return undefined
      if (e.flags === flags) return id
      const hit = byKey.get(e.key)?.get(flags)
      if (hit !== undefined) return hit
      const xml = withBits(withoutBits(e.xml, e.flags & ~flags), flags & ~e.flags).replace(/\bid="\d{1,10}"/, `id="${next}"`)
      if (charPrFlags(xml) !== flags) return undefined
      const nid = String(next++)
      register(nid, xml)
      added.push(xml)
      return nid
    },
    colorOf: id => colorIn(entries.get(id)?.xml),
    recolor(id, color) {
      const memo = `${id} ${color}`
      if (!recolored.has(memo)) recolored.set(memo, recolorOnce(id, color))
      return recolored.get(memo)
    },
    added: () => added.length,
    apply(header) {
      if (!added.length) return header
      const end = header.indexOf("</hh:charProperties>")
      if (end < 0) return header
      return (header.slice(0, end) + added.join("") + header.slice(end))
        .replace(/(<hh:charProperties\b[^>]{0,1024}?\bitemCnt=")(\d+)"/, (_, a: string, n: string) => `${a}${Number(n) + added.length}"`)
    },
  }
}

/** 칸에 보이는 첫 글의 글자 모양 id */
export function shownCharPr(cell: ScanCell, xml: string): string | undefined {
  for (const p of cell.paragraphs) {
    if (p.inTextbox) continue
    const t = p.tRanges.find(r => !r.selfClosing && xml.slice(r.contentStart, r.contentEnd).trim())
    if (t) return /\bcharPrIDRef="(\d{1,10})"/.exec(runOpenAt(xml, p, t.contentStart)?.tag ?? "")?.[1]
  }
  return undefined
}

/** 빈 문단에 글을 쓸 run 의 여는 태그 (자기닫힘 빈 run 이면 그 태그) */
function blankRun(para: ScanParagraph, xml: string): { start: number; tag: string; selfClosed: boolean } | undefined {
  const selfClosed = para.tRanges.length === 0 && para.runInsertPos === undefined ? para.selfCloseRun : undefined
  if (selfClosed) return { start: selfClosed.start, tag: xml.slice(selfClosed.start, selfClosed.end), selfClosed: true }
  const pos = para.tRanges[0]?.contentStart ?? para.runInsertPos
  const run = pos !== undefined ? runOpenAt(xml, para, pos) : undefined
  return run && { start: run.start, tag: run.tag, selfClosed: false }
}

/** 빈 문단에 글을 쓸 run 의 글자 모양 id */
function blankCharPr(para: ScanParagraph, xml: string): string | undefined {
  return /\bcharPrIDRef="(\d{1,10})"/.exec(blankRun(para, xml)?.tag ?? "")?.[1]
}

/** 빈 값 칸에 새로 쓴 글의 run 글자 색을 이름표 글자 색(from)으로 — 색만 다른 글자 모양 id 로 run 여는 태그를 바꾼다(splices 에 더하거나,
 *  자기닫힘 빈 run 은 그 태그를 펼치는 splice 를 고친다). 색이 같거나 run 을 못 찾으면 그대로 */
export function recolorRun(para: ScanParagraph, xml: string, from: string, book: CharPrBook, splices: SpliceEdit[]): void {
  const run = blankRun(para, xml)
  const id = run && /\bcharPrIDRef="(\d{1,10})"/.exec(run.tag)?.[1]
  const color = book.colorOf(from)
  if (!run || id === undefined || color === undefined || book.colorOf(id) === color) return
  const nid = book.recolor(id, color)
  if (nid === undefined || nid === id) return
  const swap = (s: string): string => s.replace(/\bcharPrIDRef="\d{1,10}"/, `charPrIDRef="${nid}"`)
  if (!run.selfClosed) { splices.push({ start: run.start, end: run.start + run.tag.length, replacement: swap(run.tag) }); return }
  const sp = splices.find(s => s.start === run.start)
  if (sp) sp.replacement = swap(sp.replacement)
}

/** 열 하나의 칸들(행 차례). end = 칸이 덮는 마지막 행 다음, id = 칸에 보이는 첫 글의 글자 모양 */
type ColumnCells = Array<{ row: number; end: number; id: string | undefined }>
/** 표의 열마다 칸 목록과 글 있는 칸만의 목록. 칸을 채울 때마다 위 행을 훑으면 행 수의 제곱으로 늘어(4천 행 표 채우기 1 → 9초) 표마다 한 번만 만든다 */
const columnCells = new WeakMap<ScanTable, Map<number, { all: ColumnCells; shown: ColumnCells }>>()

function columnsOf(table: ScanTable, xml: string): Map<number, { all: ColumnCells; shown: ColumnCells }> {
  let cols = columnCells.get(table)
  if (cols) return cols
  columnCells.set(table, cols = new Map())
  for (const [at, cell] of table.cellByAnchor) {
    const [row, c] = at.split(",").map(Number), one = { row, end: row + cell.rowSpan, id: shownCharPr(cell, xml) }
    const col = cols.get(c) ?? { all: [], shown: [] }
    cols.set(c, col)
    col.all.push(one)
    if (one.id !== undefined) col.shown.push(one)
  }
  for (const col of cols.values()) for (const list of [col.all, col.shown]) list.sort((a, b) => a.row - b.row)
  return cols
}

/** 행 차례 목록에서 row 행이나 그 위쪽의 가장 가까운 칸 */
function nearestAbove(list: ColumnCells | undefined, row: number): ColumnCells[number] | undefined {
  let lo = 0, hi = list?.length ?? 0
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list![mid].row <= row) lo = mid + 1; else hi = mid }
  return list?.[lo - 1]
}

/** 빈 칸의 이름표 글자 모양 — 같은 행 왼쪽으로 가장 가까운 글 있는 칸, 없으면 같은 열 위쪽 */
function labelCharPr(table: ScanTable, row: number, col: number, xml: string): string | undefined {
  const cols = columnsOf(table, xml)
  for (let c = col - 1; c >= 0; c--) {
    // 병합 칸은 시작 칸 자리에만 있어, 가장 가까운 위 칸이 이 행까지 덮는지 본다
    const left = nearestAbove(cols.get(c)?.all, row)
    if (left && left.end > row && left.id !== undefined) return left.id
  }
  return nearestAbove(cols.get(col)?.shown, row - 1)?.id
}

/**
 * 빈 칸에 새로 쓴 글(splices)의 색 — 서식의 빈 칸에는 지운 안내 글의 색(회색·파랑)이 빈 run 에 남아 있어, 그대로 쓰면 값이 흐리게 나온다.
 * 이름표가 검정일 때만 검정으로 바꾼다: 이름표도 검정이 아니면 칸 색이 서식의 뜻일 수 있다(어두운 바탕의 흰 글)
 */
export function recolorBlankCell(
  scanTable: ScanTable, cell: ScanCell, ctx: { scans: SectionScan[]; charBook?: CharPrBook }, splices: SpliceEdit[],
): void {
  const book = ctx.charBook, para = cell.paragraphs[0], xml = para && ctx.scans[para.sectionIndex]?.xml
  if (!book || !xml || cell.rowAddr === undefined || cell.colAddr === undefined) return
  const id = blankCharPr(para, xml), color = id === undefined ? undefined : book.colorOf(id)
  if (color === undefined || color === "#000000") return
  const label = labelCharPr(scanTable, cell.rowAddr, cell.colAddr, xml)
  if (label === undefined || book.colorOf(label) !== "#000000") return
  // 강조로 나뉜 run 과 줄마다 복제한 문단은 splice 글 안에 제 글자 모양을 갖는다. 값 글에 적힌 charPrIDRef="1" 은 글이라 태그 안만 바꾼다
  for (const sp of splices) sp.replacement = sp.replacement.replace(/<[^<>]*>/g, tag => tag.replace(/\bcharPrIDRef="(\d{1,10})"/, (all, own: string) =>
    book.colorOf(own) === color ? `charPrIDRef="${book.recolor(own, "#000000") ?? own}"` : all))
  if (splices.some(s => s.start === para.start && s.end > s.start)) return  // 문단째 바꾼 글(styledFill)은 빈 run 태그도 위에서 바꿨다
  recolorRun(para, xml, label, book, splices)
}
