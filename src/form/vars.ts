/**
 * 변수 틀 채우기: 한글에서 글자로 적어 둔 `{{이름}}` 을 값으로 바꾸고 `{{#목록}}…{{/목록}}` 을 항목 수만큼 늘린다.
 *
 * 표기는 Mustache 공개 명세(https://mustache.github.io/mustache.5.html)의 변수·구획·뒤집은 구획을 따른다.
 * - `{{성명}}` 값. 묶음 안의 값은 `{{신청인.성명}}`, 목록이 글이면 `{{.}}`, 늘린 차례는 `{{@번호}}`(1부터)
 * - `{{#명단}}` … `{{/명단}}` 목록이면 항목마다 반복하고, 값이 있으면 한 번 남기고, 비었으면 지운다
 * - `{{^명단}}` … `{{/명단}}` 비었을 때만 남긴다
 *
 * 늘리는 단위는 표시를 둔 자리로 정한다: 한 표의 칸에 걸치면 그 줄, 문단에 걸치면 그 문단들(사이의 표 포함), 한 문단 글 가운데면 그 글.
 * 이름표 추정과 달리 서식을 만든 사람이 적은 자리라 그대로 채운다. 값이 없는 이름은 글자를 그대로 두고 알린다.
 */

import JSZip from "jszip"
import { applySplices, allLinesegRemovalSplices, buildMappedRangeSplices, changedLinesegRemovalSplices, paraTCharMap, scanSectionXml, type SpliceEdit, type TCharMap } from "../roundtrip/source-map.js"
import { cellStarts, type NewRow } from "../roundtrip/row-order.js"
import { cellBorderRefs, cellHeight, keepInRuns, PAGE_CTRL_RE, rowAddrRewrite, rowBorders, rowHeights, rowSpanRewrite, tableSzHeightSplice, zoneSplice } from "../roundtrip/table-rows.js"
import { appendBorderFills, createBorderVariants, type BorderVariants } from "../roundtrip/border-variants.js"
import { resolveSectionEntryNames } from "../roundtrip/hwpx-entries.js"
import { patchZipEntries } from "../roundtrip/zip-patch.js"
import { refreshHwpxPreview } from "../roundtrip/preview-text.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { KordocError, precheckZipSize } from "../utils.js"
import type { FormField } from "../types.js"
import { normalizeLabel } from "./match.js"

/** 변수 값: 글·수, 조건(참·거짓), 묶음, 목록 */
export type VarValue = string | number | boolean | null | undefined | VarValue[] | { [name: string]: VarValue }

/** 문서에 적힌 변수. 목록이면 fields 가 항목의 변수 */
export interface VarField { name: string; kind: "value" | "section"; fields?: VarField[] }

/** 늘어난 구역 글의 상한 (생성기와 같다) */
const MAX_XML = 64 * 1024 * 1024
const TOKEN_RE = /\{\{([^{}\n]{1,100})\}\}/g
/** 글자 모양이 갈려 `{` 둘이 다른 run 에 있어도 찾는다 */
const HAS_VARS_RE = /\{(?:<[^<>]*>|\s)*\{/
const NODE_RE = /<(\/?)((?:[A-Za-z0-9_]+:)?(p|subList|tbl|tr|tc|t))(?=[\s/>])(?:"[^"]*"|'[^']*'|[^>"'])*?(\/?)>/g
const OBJECT_TAG_RE = /<(?:\w+:)?(?:tbl|pic|rect|ellipse|arc|polygon|curve|line|connectLine|container|textart|ole|equation|chart|video)\b[^>]*>/g
/** 문단에서 글과 함께 지우면 안 되는 것: 개체와 쪽·구역 정의 */
const PARA_OBJECT_RE = /<(?:\w+:)?(?:tbl|pic|rect|ellipse|arc|polygon|curve|line|connectLine|container|textart|ole|equation|chart|video|ctrl|secPr)\b/
const ROWS_OPEN = "<hp:tbl>", ROWS_CLOSE = "</hp:tbl>"

/** 이름 맞추기: 자간을 띄운 "성 명" 과 "성명" 은 같은 이름 */
const keyOf = (name: string): string => name.normalize("NFC").replace(/\s+/g, "")

interface Node { tag: string; start: number; open: number; end: number; parent?: Node; map?: TCharMap }
interface Token { kind: string; name: string; para: Node; start: number; end: number; pair?: number }

/** 문단과 변수 표시. 표시는 문서 순서이고 여닫는 표시는 pair 로 서로를 가리킨다 */
function analyze(xml: string): { tokens: Token[]; paras: Node[] } {
  const stack: Node[] = [], paras: Node[] = [], texts = new Map<Node, Array<{ contentStart: number; contentEnd: number }>>()
  for (const m of xml.matchAll(NODE_RE)) {
    const at = m.index!, after = at + m[0].length
    if (m[1]) {
      const top = stack.pop()
      if (!top) continue
      top.end = after
      if (top.tag === "t") {
        const para = owner(top)
        if (para) (texts.get(para) ?? texts.set(para, []).get(para)!).push({ contentStart: top.open, contentEnd: at })
      }
    } else if (!m[4]) {
      const node: Node = { tag: m[3], start: at, open: after, end: after, parent: stack.at(-1) }
      stack.push(node)
      if (m[3] === "p") paras.push(node)
    }
  }
  const tokens: Token[] = [], open: number[] = []
  for (const para of paras) {
    const tRanges = texts.get(para)
    if (!tRanges?.some(r => xml.slice(r.contentStart, r.contentEnd).includes("{"))) continue
    para.map = paraTCharMap({ tRanges }, xml)
    for (const m of para.map.text.matchAll(TOKEN_RE)) {
      const inner = m[1].trim(), kind = /^[#^/]/.test(inner) ? inner[0] : "", name = inner.slice(kind.length).trim()
      if (name) tokens.push({ kind, name, para, start: m.index!, end: m.index! + m[0].length })
    }
  }
  // 글상자 문단은 바깥 문단보다 뒤에 시작하지만 바깥 문단의 뒤 글보다 앞이다: 자리로 다시 놓는다
  tokens.sort((a, b) => a.para.map!.from[a.start] - b.para.map!.from[b.start])
  tokens.forEach((t, i) => {
    if (t.kind === "#" || t.kind === "^") open.push(i)
    else if (t.kind === "/") {
      let k = open.length - 1
      while (k >= 0 && keyOf(tokens[open[k]].name) !== keyOf(t.name)) k--
      if (k < 0) return
      tokens[open[k]].pair = i
      t.pair = open[k]
      open.length = k
    }
  })
  return { tokens, paras }
}

const owner = (node: Node): Node | undefined => { let n = node.parent; while (n && n.tag !== "p") n = n.parent; return n }
const chain = (node: Node): Node[] => { const out: Node[] = []; for (let n: Node | undefined = node; n; n = n.parent) out.unshift(n); return out }

/** 두 표시를 함께 품은 가장 안쪽 자리. 한 표의 줄에 걸치면 표와 첫·끝 줄, 나란한 문단이면 paras */
function placeOf(a: Node, b: Node): { rows: Node; from: Node; to: Node } | "paras" | undefined {
  const x = chain(a), y = chain(b)
  let i = 0
  while (i < x.length && x[i] === y[i]) i++
  const p = x[i], q = y[i]
  if (p === a && q === b) return "paras"
  if (p?.tag === "tr" && q?.tag === "tr") return { rows: p.parent!, from: p, to: q }
  if (p?.tag === "tc" && q?.tag === "tc") return { rows: p.parent!.parent!, from: p.parent!, to: p.parent! }
  return undefined
}

/** 값을 찾는 자리 하나: 문서 전체 값이거나 목록의 항목 하나 */
interface Scope { value: VarValue; index?: number; names?: Set<string>; from?: string }

/** 구역 하나가 아니라 문서 하나의 채우기 상태 */
export class VarFiller {
  readonly filled: FormField[] = []
  /** 쓴 바깥 값 이름 */
  readonly used = new Set<string>()
  /** 문서에 있으나 값이 없는 이름 */
  readonly missing = new Set<string>()
  readonly warnings = new Set<string>()
  private readonly keys = new WeakMap<object, Map<string, string>>()
  /** 글 자리에 차례로 쓴 목록 */
  private readonly turn = new Map<VarValue[], { name: string; at: number }>()
  /** 구획으로 반복한 목록 */
  private readonly listed = new Set<VarValue>()
  private grown = 0
  /** 줄·문단 수가 그대로인 교체: 바깥 문단의 줄 배치 정보를 지키려고 적어 둔다 (지우면 뷰어가 떠 있는 표의 자리를 다시 잡는다) */
  private readonly still = new WeakSet<SpliceEdit>()

  constructor(private readonly data: { [name: string]: VarValue }, private nextId: number, private readonly borders: BorderVariants | null) {}

  /** 구역 XML 의 변수를 채운 글. 변수가 없으면 그대로 */
  section(xml: string): string {
    return HAS_VARS_RE.test(xml) ? this.render(xml, [{ value: this.data }]) : xml
  }

  // ─── 값 ───

  private member(value: VarValue, name: string): { key: string; value: VarValue } | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
    let keys = this.keys.get(value)
    if (!keys) this.keys.set(value, (keys = new Map(Object.keys(value).map(k => [keyOf(k), k]))))
    const key = keys.get(name)
    return key === undefined ? undefined : { key, value: value[key] }
  }

  /** 안쪽 항목부터 찾는다. 같은 목록의 다른 항목에만 있는 이름은 빈 값, 어디에도 없으면 undefined. from 은 그 값이 든 바깥 값 이름 */
  private lookup(raw: string, scopes: Scope[]): { value: VarValue; from?: string } | undefined {
    const name = keyOf(raw)
    if (name === ".") return { value: scopes.at(-1)!.value, from: scopes.at(-1)!.from }
    if (name === "@번호") { const at = [...scopes].reverse().find(s => s.index !== undefined); return at && { value: at.index! + 1 } }
    for (let i = scopes.length - 1; i >= 0; i--) {
      let hit = this.member(scopes[i].value, name)
      const first = hit?.key ?? name.split(".")[0]
      if (!hit && name.includes(".")) for (const part of name.split(".")) { hit = this.member(hit ? hit.value : scopes[i].value, part); if (!hit) break }
      if (hit) {
        const from = i === 0 ? this.member(this.data, keyOf(first))?.key ?? first : scopes[i].from
        if (i === 0) this.used.add(from!)
        return { value: hit.value ?? "", from }
      }
      if (scopes[i].names?.has(name)) return { value: "" }
    }
    return undefined
  }

  /** 구획을 반복할 항목. 값이 없는 이름이면 undefined */
  private items(token: Token | { kind: string; name: string }, scopes: Scope[]): Scope[] | undefined {
    const hit = this.lookup(token.name, scopes)
    if (!hit) { this.missing.add(token.name); return undefined }
    const v = hit.value, from = hit.from, empty = Array.isArray(v) ? v.length === 0 : !v
    if (Array.isArray(v)) this.listed.add(v)
    if (token.kind === "^") return empty ? [{ value: undefined }] : []
    if (empty) return []
    if (!Array.isArray(v)) return [{ value: v, from }]
    const names = new Set(v.flatMap(item => (typeof item === "object" && item !== null && !Array.isArray(item) ? Object.keys(item).map(keyOf) : [])))
    return v.map((value, index) => ({ value, index, names, from }))
  }

  /** 글에 적을 값. 목록이면 나올 때마다 하나씩 (fillHwpx 의 배열 값과 같다) */
  private print(name: string, scopes: Scope[]): string | undefined {
    const hit = this.lookup(name, scopes)
    let v = hit?.value
    if (Array.isArray(v)) { const list = v, turn = this.turn.get(list) ?? { name, at: 0 }; this.turn.set(list, turn); v = list[turn.at++] ?? "" }
    if (!hit || (typeof v === "object" && v !== null)) { this.missing.add(name); return undefined }
    const value = String(v ?? "")
    // 누름틀 이름처럼 서식을 만든 사람이 적은 자리라, 여러 곳에 있어도 모호한 칸으로 거부하지 않는다
    if (keyOf(name) !== "@번호") this.filled.push({ label: name, value, row: -1, col: -1, key: normalizeLabel(hit.from ?? name), source: "clickhere" })
    return value
  }

  /** 글 자리에 차례로 쓰고 남은 목록 값 */
  leftover(): string[] {
    return [...this.turn].filter(([list, { at }]) => at < list.length && !this.listed.has(list))
      .map(([list, { name, at }]) => `{{${name}}} 의 값 ${list.length}개 가운데 ${at}개만 넣었습니다: 모두 넣으려면 반복할 자리를 {{#${name}}} 와 {{/${name}}} 로 감싸고 그 안에 {{.}} 을 적으세요`)
  }

  // ─── 글 ───

  /** 한 문단 글 안의 표시를 바꿀 자리 */
  private textEdits(text: string, tokens: Array<Omit<Token, "para">>, scopes: Scope[]): SpliceEdit[] {
    const out: SpliceEdit[] = []
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]
      if (!t.kind) {
        const value = this.print(t.name, scopes)
        if (value !== undefined) out.push({ start: t.start, end: t.end, replacement: value })
        continue
      }
      const j = t.kind === "/" ? -1 : closeOf(tokens, i)
      if (j < 0) { this.unpaired(t); continue }
      const items = this.items(t, scopes), close = tokens[j], inner = tokens.slice(i + 1, j)
      i = j
      if (!items) continue
      if (items.length === 1) {
        // 한 번만 남기면 표시만 지워 글자 모양을 지킨다
        out.push({ start: t.start, end: t.end, replacement: "" }, ...this.textEdits(text, inner, [...scopes, items[0]]), { start: close.start, end: close.end, replacement: "" })
        continue
      }
      const body = text.slice(t.end, close.start), at = inner.map(k => ({ ...k, start: k.start - t.end, end: k.end - t.end }))
      out.push({ start: t.start, end: close.end, replacement: items.map(item => applySplices(body, this.textEdits(body, at, [...scopes, item]))).join("") })
    }
    return out
  }

  private unpaired(t: { kind: string; name: string }): void {
    this.warnings.add(`{{${t.kind}${t.name}}} 의 짝이 없어 그대로 두었습니다`)
  }

  /** 문단 글 자리 → 원문 자리. 값의 줄바꿈은 강제 줄바꿈으로 */
  private splices(xml: string, para: Node, edits: SpliceEdit[]): SpliceEdit[] {
    const prefix = /^<(\w+:)?/.exec(xml.slice(para.start, para.start + 40))![1] ?? ""
    return edits.flatMap(e => {
      const made = buildMappedRangeSplices(para.map!, e.start, e.end, e.replacement)
      if (!made) { this.warnings.add(`글 가운데 표시가 낀 변수를 채우지 못했습니다: ${para.map!.text.slice(e.start, e.end)}`); return [] }
      return made.map(s => ({ ...s, replacement: s.replacement.replace(/\r\n?|\n/g, `<${prefix}lineBreak/>`) }))
    })
  }

  // ─── 문단·표 ───

  private render(xml: string, scopes: Scope[]): string {
    const { tokens, paras } = analyze(xml)
    if (!tokens.length) return xml
    const tables = new Set<Node>(), blocks: Token[] = [], texts = new Map<Node, Token[]>()
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]
      if (!t.kind) { (texts.get(t.para) ?? texts.set(t.para, []).get(t.para)!).push(t); continue }
      if (t.kind === "/" || t.pair === undefined) { this.unpaired(t); continue }
      const close = tokens[t.pair], same = t.para === close.para
      if (same && !coversAll(t, close)) {
        (texts.get(t.para) ?? texts.set(t.para, []).get(t.para)!).push(...tokens.slice(i, t.pair + 1).filter(k => k.para === t.para))
      } else {
        const place = same ? "paras" : placeOf(t.para, close.para)
        if (place === "paras") blocks.push(t)
        else if (place) tables.add(place.rows)
        else this.warnings.add(`{{${t.kind}${t.name}}} 과 {{/${t.name}}} 의 표나 글상자가 서로 달라 그대로 두었습니다`)
      }
      i = t.pair
    }
    const within = (n: Node, list: Iterable<Node>): boolean => [...list].some(o => o !== n && o.start <= n.start && o.end >= n.end)
    const outer = [...tables].filter(t => !within(t, tables))
    // 목록 값은 나온 차례로 쓰므로 문서 순서로 채운다
    const jobs: Array<[number, () => SpliceEdit[]]> = outer.map(t => [t.start, () => [this.table(xml.slice(t.start, t.end), t.start, scopes)]])
    for (const t of blocks) if (!within(t.para, outer)) jobs.push([t.para.start, () => this.paragraphs(xml, t, tokens[t.pair!], paras, scopes)])
    for (const [para, list] of texts) if (!within(para, outer)) jobs.push([para.start, () => this.splices(xml, para, this.textEdits(para.map!.text, list, scopes))])
    const edits = jobs.sort((a, b) => a[0] - b[0]).flatMap(([, run]) => run())
    for (const s of changedLinesegRemovalSplices(xml, edits.filter(e => !this.still.has(e)))) edits.push(s)
    return this.grow(applySplices(xml, edits), xml.length)
  }

  private grow(out: string, before: number): string {
    this.grown += Math.max(0, out.length - before)
    if (this.grown > MAX_XML) throw new KordocError("채운 문서가 너무 큽니다. 목록을 나눠 채우세요")
    return out
  }

  /** 나란한 문단을 항목마다 반복한다 */
  private paragraphs(xml: string, open: Token, close: Token, paras: Node[], scopes: Scope[]): SpliceEdit[] {
    const a = open.para, b = close.para, whole = a === b
    if (!whole && (a.map!.text.slice(0, open.start).trim() || b.map!.text.slice(close.end).trim())) {
      this.warnings.add(`{{${open.kind}${open.name}}} 은 문단 맨 앞, {{/${open.name}}} 은 문단 맨 뒤에 두어야 문단을 반복합니다. 그대로 두었습니다`)
      return []
    }
    const items = this.items(open, scopes)
    if (!items) return []
    const head = xml.slice(a.start, a.end), tail = xml.slice(b.start, b.end)
    const only = (t: Token, body: string): boolean => !whole && t.para.map!.text.trim() === t.para.map!.text.slice(t.start, t.end) && !PARA_OBJECT_RE.test(withoutPageDefs(body))
    const headOnly = only(open, head), tailOnly = only(close, tail)
    const from = headOnly ? a.end : a.start, to = tailOnly ? b.start : b.end
    const marks = [...(headOnly ? [] : this.splices(xml, a, [{ start: open.start, end: open.end, replacement: "" }])), ...(tailOnly ? [] : this.splices(xml, b, [{ start: close.start, end: close.end, replacement: "" }]))]
    const body = spliced(xml.slice(from, to), marks.map(s => ({ ...s, start: s.start - from, end: s.end - from }))), more = items.length > 1 ? withoutPageDefs(withoutLines(body)) : ""
    let out = items.map((item, k) => this.render(k ? this.fresh(more) : body, [...scopes, item])).join("")
    // 구역 정의는 첫 문단에만 있다: 표시만 적은 첫 문단이나 지운 첫 문단의 정의는 빈 문단으로 남긴다
    const alone = !paras.some(p => p.parent === a.parent && (p.start < a.start || p.start >= b.end))
    if (PAGE_CTRL_RE.test(head) && (headOnly || !items.length) || (!out && alone)) out = blankParagraph(head) + out
    const edit = { start: a.start, end: b.end, replacement: out }
    if (items.length === 1 && !headOnly && !tailOnly) this.still.add(edit)
    return [edit]
  }

  /** 표의 줄을 항목마다 반복하고 줄 번호·합친 칸·높이·테두리를 맞춘다 */
  private table(xml: string, start: number, scopes: Scope[]): SpliceEdit {
    const swap = (replacement: string, still = false): SpliceEdit => { const edit = { start, end: start + xml.length, replacement }; if (still) this.still.add(edit); return edit }
    const scan = scanSectionXml(xml, 0).tables[0]
    const openTag = /^<[^>]*>/.exec(xml)![0], count = /\browCnt\s*=\s*"(\d+)"/.exec(openTag)
    const source = scan?.rowRanges.map((r, tpl) => ({ xml: xml.slice(r.start, r.end), tpl })) ?? []
    const filled = this.filled.length, turns = new Map(this.turn)
    const literal = (why: string): SpliceEdit => {
      this.warnings.add(`표의 줄을 늘리지 못해 구획을 그대로 두었습니다: ${why}`)
      this.filled.length = filled
      this.turn.clear()
      turns.forEach((at, list) => this.turn.set(list, at))
      return swap(this.valuesOnly(xml, scopes), true)
    }
    if (!count || +count[1] !== source.length || scan!.rows.length !== source.length || scan!.rows.some((row, r) => row.some(c => c.rowAddr !== r || c.colAddr === undefined))) return literal("줄 번호가 이어지지 않는 표")
    let rows = this.rows(source, scopes)
    if (!rows.length) rows = [{ xml: withoutLines(source.at(-1)!.xml).replace(/(<(?:\w+:)?t(?:\s[^>]*)?>)[\s\S]*?(<\/(?:\w+:)?t>)/g, "$1$2"), tpl: source.length - 1 }]
    if (rows.length === source.length && rows.every((r, i) => r.tpl === i)) {
      return swap(applySplices(xml, scan!.rowRanges.map((range, r) => ({ ...range, replacement: rows[r].xml }))), true)
    }
    const seen = new Set<number>(), made: NewRow[] = rows.map(r => (seen.has(r.tpl) ? { tpl: r.tpl } : (seen.add(r.tpl), { orig: r.tpl })))
    // 합친 칸은 덮던 줄이 늘거나 준 만큼 덮는다. 같은 줄이 또 나오면 다음 항목이다
    const placed = rows.map(r => scan!.rows[r.tpl].map((cell, ci) => ({ cell, ci, from: r.tpl }))), moved: Array<{ f: number; from: number; ci: number }> = []
    // 지운 줄에서 시작하던 합친 칸은 그 칸이 덮던 첫 남은 줄로 옮긴다
    scan!.rows.forEach((row, from) => {
      if (!seen.has(from)) row.forEach((cell, ci) => {
        const f = cell.rowSpan > 1 ? rows.findIndex(r => r.tpl > from && r.tpl < from + cell.rowSpan) : -1
        if (f >= 0) { placed[f].push({ cell, ci, from }); moved.push({ f, from, ci }) }
      })
    })
    for (const { f } of moved) placed[f].sort((a, b) => a.cell.colAddr! - b.cell.colAddr!)
    const spans = placed.map((row, f) => row.map(({ cell, from }) => {
      let n = 1
      while (cell.rowSpan > 1 && f + n < rows.length && rows[f + n].tpl > from && rows[f + n].tpl < from + cell.rowSpan) n++
      return { colSpan: cell.colSpan, rowSpan: n }
    }))
    const cols = Math.max(...scan!.rows.flat().map(c => c.colAddr! + c.colSpan)), grid = cellStarts(spans, cols)
    if (!grid || placed.some((row, f) => row.some(({ cell }, i) => cell.colAddr !== grid[f][i]))) return literal("반복할 줄이 다른 줄과 합쳐진 칸에 걸쳤습니다")
    const rest = moved.length ? this.outsideCells(xml, scopes) : []
    const heights = rowHeights(xml, scan!), total = (from: number, n: number): number => rows.slice(from, from + n).reduce((sum, r) => sum + heights[r.tpl], 0)
    const edges = this.borders && rowBorders(xml, scan!, this.borders), last = rows.length - 1
    const body = rows.map((r, f) => {
      let row = r.xml
      const copy = "tpl" in made[f]
      if (edges && copy) row = edges.inserted(row, r.tpl, f === last)
      if (placed[f].some(p => p.from !== r.tpl)) {
        const own = cellRanges(row), cells = placed[f].map(p => (p.from === r.tpl ? row.slice(own[p.ci].start, own[p.ci].end) : rest[p.from][p.ci])).join("")
        row = own.length ? row.slice(0, own[0].start) + cells + row.slice(own.at(-1)!.end) : row.replace(/<\/(?:\w+:)?tr>\s*$/, end => cells + end)
      }
      const wrapped = ROWS_OPEN + row + ROWS_CLOSE, cells = scanSectionXml(wrapped, 0).tables[0].rows[0], fills = edges ? cellBorderRefs(row) : []
      const fix = cells.flatMap((c, i) => {
        const { cell: { rowSpan: was }, ci, from } = placed[f][i], addr = rowAddrRewrite(wrapped, c, f), now = spans[f][i].rowSpan
        const own = heights.slice(from, from + was).reduce((sum, h) => sum + h, 0), ends = f + now > last, fill = fills.length === cells.length ? fills[i] : undefined
        const id = fill && edges!.edged(fill.id, from, ci, !f && from ? true : undefined, copy ? (was > 1 ? ends : undefined) : ends !== from + was >= source.length ? ends : undefined)
        return [
          ...(addr ? [addr] : []), ...(was !== now ? rowSpanRewrite(wrapped, c, now, (cellHeight(wrapped, c)?.value ?? 0) + total(f, now) - own) ?? [] : []),
          ...(fill && id !== fill.id ? [{ start: ROWS_OPEN.length + fill.at, end: ROWS_OPEN.length + fill.at + fill.len, replacement: String(id) }] : []),
        ]
      })
      return applySplices(wrapped, fix).slice(ROWS_OPEN.length, -ROWS_CLOSE.length)
    }).join("")
    const at = count.index + count[0].indexOf('"') + 1, zones = zoneSplice(xml, scan!, made)
    const size = tableSzHeightSplice(xml, scan!, openTag.length, total(0, rows.length) - heights.reduce((sum, h) => sum + h, 0))
    return swap(applySplices(xml, [
      { start: at, end: at + count[1].length, replacement: String(rows.length) }, ...(size ? [size] : []), ...(zones ? [zones] : []),
      { start: scan!.rowRanges[0].start, end: scan!.rowRanges.at(-1)!.end, replacement: body },
    ]))
  }

  /** 구획은 두고 구획 밖의 값만 채운다 */
  private valuesOnly(xml: string, scopes: Scope[]): string {
    const { tokens } = analyze(xml), edits: SpliceEdit[] = []
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]
      if (t.kind) i = t.pair !== undefined && t.pair > i ? t.pair : i
      else edits.push(...this.splices(xml, t.para, this.textEdits(t.para.map!.text, [t], scopes)))
    }
    return spliced(xml, edits)
  }

  /** 구획 안의 글은 빼고 밖의 값은 채운 칸 (원래 줄·칸 차례). 지운 줄에서 남길 합친 칸에 쓴다 */
  private outsideCells(xml: string, scopes: Scope[]): string[][] {
    const filled = this.filled.length, text = this.valuesOnly(xml, scopes)
    this.filled.length = filled
    const bare = applySplices(text, analyze(text).tokens.flatMap(t => this.splices(text, t.para, [{ start: t.start, end: t.end, replacement: "" }])))
    return scanSectionXml(bare, 0).tables[0].rowRanges.map(r => { const row = bare.slice(r.start, r.end); return cellRanges(row).map(c => withoutLines(row.slice(c.start, c.end))) })
  }

  private rows(rows: Array<{ xml: string; tpl: number }>, scopes: Scope[]): Array<{ xml: string; tpl: number }> {
    const starts: number[] = []
    let at = ROWS_OPEN.length
    for (const r of rows) { starts.push(at); at += r.xml.length }
    const xml = ROWS_OPEN + rows.map(r => r.xml).join("") + ROWS_CLOSE, { tokens } = analyze(xml), out: Array<{ xml: string; tpl: number }> = []
    let next = 0
    const plain = (until: number): void => { for (; next < until; next++) out.push({ xml: this.render(rows[next].xml, scopes), tpl: rows[next].tpl }) }
    for (let i = 0; i < tokens.length; i++) {
      const open = tokens[i]
      if (open.kind === "/" || open.pair === undefined) continue
      const close = tokens[open.pair], place = open.para === close.para ? undefined : placeOf(open.para, close.para)
      i = open.pair
      if (!place || place === "paras" || place.rows.start !== 0) continue
      const a = starts.indexOf(place.from.start), b = starts.indexOf(place.to.start)
      if (a < next) continue // 앞 구획과 같은 줄: 그 구획의 사본마다 안쪽 구획으로 채웠다
      plain(a)
      next = b + 1
      const items = this.items(open, scopes), part = rows.slice(a, b + 1)
      if (!items) { out.push(...part); continue }
      const marks = [open, close].flatMap(t => this.splices(xml, t.para, [{ start: t.start, end: t.end, replacement: "" }]))
      const body = part.map((r, k) => {
        const from = starts[a + k], own = marks.filter(s => s.start >= from && s.end <= from + r.xml.length)
        return { tpl: r.tpl, xml: spliced(r.xml, own.map(s => ({ ...s, start: s.start - from, end: s.end - from }))) }
      })
      items.forEach((item, k) => {
        for (const r of this.rows(k ? body.map(x => ({ tpl: x.tpl, xml: this.fresh(withoutPageDefs(withoutLines(x.xml))) })) : body, [...scopes, item])) { out.push(r); this.grow(r.xml, 0) }
      })
    }
    plain(rows.length)
    return out
  }

  /** 반복한 사본의 개체·필드 번호를 새로 매긴다: 같은 번호가 둘이면 한글이 개체를 잘못 고른다 */
  private fresh(xml: string): string {
    const ids = new Map<string, string>(), next = (): string => String(++this.nextId)
    return xml.replace(OBJECT_TAG_RE, tag => tag.replace(/\b(id|instid)="\d+"/g, (_, k: string) => `${k}="${next()}"`))
      .replace(/<(?:\w+:)?fieldBegin\b[^>]*>/g, tag => tag.replace(/\bid="(\d+)"/, (_, v: string) => { const id = next(); ids.set(v, id); return `id="${id}"` }))
      .replace(/(<(?:\w+:)?fieldEnd\b[^>]*?\bbeginIDRef=")(\d+)"/g, (m, head: string, v: string) => (ids.has(v) ? `${head}${ids.get(v)}"` : m))
  }
}

const closeOf = (tokens: Array<{ kind: string; name: string }>, i: number): number => {
  for (let j = i + 1, depth = 0; j < tokens.length; j++) {
    if (keyOf(tokens[j].name) !== keyOf(tokens[i].name)) continue
    if (tokens[j].kind === "/" && depth-- === 0) return j
    if (tokens[j].kind === "#" || tokens[j].kind === "^") depth++
  }
  return -1
}

/** 여닫는 표시가 문단 글 전체를 감싸는가: 그러면 글이 아니라 문단을 반복한다 */
const coversAll = (open: Token, close: Token): boolean => !open.para.map!.text.slice(0, open.start).trim() && !open.para.map!.text.slice(close.end).trim()

/** 줄 XML 의 칸 범위 (안쪽 표의 칸은 뺀다) */
function cellRanges(row: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = []
  let depth = 0
  for (const m of row.matchAll(/<(\/?)(?:\w+:)?(tbl|tc)(?=[\s/>])[^<>]*>/g)) {
    if (m[2] === "tbl") depth += m[1] ? -1 : 1
    else if (depth) continue
    else if (m[1]) out.at(-1)!.end = m.index! + m[0].length
    else out.push({ start: m.index!, end: m.index! + m[0].length })
  }
  return out
}

/** 고치고, 글이 바뀐 문단의 줄 배치 정보만 지운 XML */
const spliced = (xml: string, edits: SpliceEdit[]): string => applySplices(xml, [...edits, ...changedLinesegRemovalSplices(xml, edits)])

const withoutLines = (xml: string): string => applySplices(xml, allLinesegRemovalSplices(xml))

/** 구역·단·머리말·쪽 번호 정의인가 (표 안에 든 정의는 그 표의 것) */
const isPageDef = (el: string): boolean => /^<(?:\w+:)?secPr\b/.test(el) || (/^<(?:\w+:)?ctrl\b/.test(el) && (PAGE_CTRL_RE.test(el) || /<(?:\w+:)?colPr\b/.test(el)))

/** 사본에서 구역 정의와 머리말·쪽 번호 정의를 뺀다 */
const withoutPageDefs = (xml: string): string => keepInRuns(xml, el => !isPageDef(el)) ?? xml

/** 글과 개체를 뺀 빈 문단. 구역·단 정의는 남긴다 */
const blankParagraph = (xml: string): string => withoutLines(keepInRuns(xml, isPageDef) ?? xml)

/** 문서에 적힌 변수 목록 (구역 차례) */
export function listVars(sections: string[]): VarField[] {
  const root: VarField[] = []
  for (const xml of sections) {
    if (!HAS_VARS_RE.test(xml)) continue
    const stack: VarField[][] = [root]
    for (const t of analyze(xml).tokens) {
      const list = stack.at(-1)!, name = t.name
      if (t.kind === "/") { if (t.pair !== undefined) stack.pop(); continue }
      const section = t.kind !== "" && t.pair !== undefined
      if (t.kind && !section) continue
      let field = list.find(f => keyOf(f.name) === keyOf(name))
      if (!field) list.push((field = { name, kind: "value" }))
      if (section) { field.kind = "section"; stack.push((field.fields ??= [])) }
    }
  }
  return root
}

/** HWPX 에 적힌 변수 목록 */
export async function extractVars(hwpx: ArrayBuffer): Promise<VarField[]> {
  precheckZipSize(hwpx)
  const zip = await JSZip.loadAsync(hwpx)
  return listVars(await Promise.all((await resolveSectionEntryNames(zip)).map(n => readZipEntry(zip.file(n)!, "text"))))
}

export interface VarFillResult {
  buffer: ArrayBuffer
  filled: FormField[]
  /** 문서의 변수에 쓴 값 이름 */
  used: Set<string>
  warnings: string[]
}

/** HWPX 의 `{{변수}}` 를 채운다. 변수가 없으면 받은 바이트 그대로 */
export async function fillVars(hwpx: ArrayBuffer, data: { [name: string]: VarValue }): Promise<VarFillResult> {
  precheckZipSize(hwpx)
  const zip = await JSZip.loadAsync(hwpx), names = await resolveSectionEntryNames(zip)
  const xmls = await Promise.all(names.map(n => readZipEntry(zip.file(n)!, "text")))
  if (!xmls.some(xml => HAS_VARS_RE.test(xml))) return { buffer: hwpx, filled: [], used: new Set(), warnings: [] }
  const headerName = Object.keys(zip.files).find(n => /(?:^|\/)header\.xml$/i.test(n)), header = headerName && await readZipEntry(zip.file(headerName)!, "text")
  let border = 0, id = 1_000_000
  for (const m of (header || "").matchAll(/<(?:\w+:)?borderFill\b[^>]*?\bid="(\d+)"/g)) border = Math.max(border, +m[1])
  for (const xml of xmls) for (const m of xml.matchAll(/\b(?:id|instid)="(\d+)"/g)) id = Math.max(id, +m[1])
  const borders = header ? createBorderVariants(header, () => ++border) : null, filler = new VarFiller(data, id, borders)
  const replacements = new Map<string, Uint8Array>(), encoder = new TextEncoder()
  xmls.forEach((xml, i) => { const out = filler.section(xml); if (out !== xml) replacements.set(names[i], encoder.encode(out)) })
  const warnings = [...filler.warnings, ...filler.leftover()]
  if (filler.missing.size) warnings.unshift(`값이 없어 그대로 둔 변수: ${[...filler.missing].slice(0, 20).map(n => `{{${n}}}`).join(", ")}${filler.missing.size > 20 ? ` 외 ${filler.missing.size - 20}개` : ""}`)
  if (!replacements.size) return { buffer: hwpx, filled: [], used: filler.used, warnings }
  if (header && borders!.added().length) replacements.set(headerName!, encoder.encode(appendBorderFills(header, borders!.added())))
  const u8 = new Uint8Array(hwpx), out = await refreshHwpxPreview(zip, u8, replacements, patchZipEntries(u8, replacements), warnings)
  return { buffer: out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer, filled: filler.filled, used: filler.used, warnings }
}
