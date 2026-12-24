/**
 * HWPX 꾸러미 온전함 검사기(시험·훑기 도구). kordoc 파서를 쓰지 않고 ZIP 과 XML 을 직접 읽는다: 같은 파서로 만들고 읽으면 둘이 같이
 * 틀린 자리를 못 본다. 문제마다 code(종류)와 at(자리)을 낸다. 고쳐 쓴 파일은 원본에도 있던 문제를 빼고 새로 생긴 것만 본다(newIssues).
 */
import { inflateRawSync, crc32 } from "node:zlib"

export interface CheckIssue { code: string; at: string }

const dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

// ─── ZIP ─────────────────────────────────────────────

export interface ZipItem { name: string; method: number; flags: number; crc: number; comp: number; size: number; offset: number; data: Uint8Array | null }

/** 중앙 목록과 로컬 머리를 함께 읽는다. 풀 수 없는 항목은 data = null */
export function readZip(buf: Uint8Array, add: (code: string, at: string) => void): ZipItem[] {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let e = buf.length - 22
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--
  if (e < 0) { add("zip-eocd", "끝 레코드 없음"); return [] }
  const count = v.getUint16(e + 10, true), cdSize = v.getUint32(e + 12, true), cdOff = v.getUint32(e + 16, true)
  if (v.getUint16(e + 8, true) !== count) add("zip-count", "디스크별 항목 수가 다름")
  const items: ZipItem[] = []
  let p = cdOff
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || v.getUint32(p, true) !== 0x02014b50) { add("zip-cd", `중앙 목록 ${i}번째`); break }
    const nl = v.getUint16(p + 28, true), name = dec.decode(buf.subarray(p + 46, p + 46 + nl))
    const it: ZipItem = { name, flags: v.getUint16(p + 8, true), method: v.getUint16(p + 10, true), crc: v.getUint32(p + 16, true), comp: v.getUint32(p + 20, true), size: v.getUint32(p + 24, true), offset: v.getUint32(p + 42, true), data: null }
    p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true)
    const o = it.offset
    if (o + 30 > buf.length || v.getUint32(o, true) !== 0x04034b50) add("zip-local", name)
    else {
      const ln = v.getUint16(o + 26, true), start = o + 30 + ln + v.getUint16(o + 28, true)
      if (dec.decode(buf.subarray(o + 30, o + 30 + ln)) !== name) add("zip-local-name", name)
      if (v.getUint16(o + 8, true) !== it.method) add("zip-local-method", name)
      if (!(v.getUint16(o + 6, true) & 8) && (v.getUint32(o + 14, true) !== it.crc || v.getUint32(o + 18, true) !== it.comp || v.getUint32(o + 22, true) !== it.size)) add("zip-local-size", name)
      try {
        const raw = buf.subarray(start, start + it.comp)
        it.data = it.method === 0 ? raw : it.method === 8 ? new Uint8Array(inflateRawSync(raw, { maxOutputLength: 1 << 30 })) : null
        if (!it.data) add("zip-method", `${name} ${it.method}`)
        else if (it.data.length !== it.size) add("zip-size", name)
        else if ((crc32(it.data) >>> 0) !== it.crc) add("zip-crc", name)
      } catch { add("zip-inflate", name) }
    }
    items.push(it)
  }
  if (p !== cdOff + cdSize) add("zip-cdsize", `${p - cdOff} ≠ ${cdSize}`)
  const seen = new Set<string>()
  for (const it of items) { if (seen.has(it.name)) add("zip-dup", it.name); seen.add(it.name) }
  return items
}

// ─── XML ─────────────────────────────────────────────

type Attrs = Record<string, string>
interface Sax { open(name: string, a: Attrs, path: string[]): void; close(name: string, path: string[]): void; text?(t: string, path: string[]): void }

const BAD_CHAR = /[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\ud800-\udfff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
const BAD_REF = /&(?!(?:lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);)/
const badRefCode = (s: string): boolean => [...s.matchAll(/&#(x?)([0-9a-fA-F]+);/g)].some(m => {
  const c = parseInt(m[2], m[1] ? 16 : 10)
  return !(c === 9 || c === 10 || c === 13 || (c >= 32 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff))
})
const unesc = (s: string): string => s.includes("&") ? s.replace(/&(?:(lt|gt|amp|quot|apos)|#(\d+)|#x([0-9a-fA-F]+));/g, (_, n: string, d: string, h: string) => n ? { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[n]! : String.fromCodePoint(d ? +d : parseInt(h, 16))) : s

/** 엄격한 XML 읽기: 태그 짝·속성 겹침·엔티티·쓸 수 없는 글자·선언 안 한 접두사 */
export function readXml(data: Uint8Array, part: string, add: (code: string, at: string) => void, h: Sax): void {
  let s: string
  try { s = dec.decode(data) } catch { add("xml-utf8", part); return }
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
  const bad = BAD_CHAR.exec(s)
  if (bad) add("xml-char", `${part} U+${bad[0].charCodeAt(0).toString(16).padStart(4, "0")}`)
  const path: string[] = [], ns: Array<Set<string> | null> = []
  const declared = (p: string): boolean => p === "xml" || ns.some(n => n?.has(p))
  let i = 0, roots = 0
  while (i < s.length) {
    const lt = s.indexOf("<", i)
    const text = lt < 0 ? s.slice(i) : s.slice(i, lt)
    if (text) {
      if (BAD_REF.test(text) || badRefCode(text) || text.includes("]]>")) add("xml-text", `${part} @${i} ${text.slice(0, 40)}`)
      if (!path.length && text.trim()) add("xml-outside", `${part} @${i}`)
      if (path.length) h.text?.(unesc(text), path)
    }
    if (lt < 0) break
    if (s.startsWith("<!--", lt)) { const e = s.indexOf("-->", lt + 4); if (e < 0) { add("xml-comment", part); return } i = e + 3; continue }
    if (s.startsWith("<![CDATA[", lt)) { const e = s.indexOf("]]>", lt + 9); if (e < 0) { add("xml-cdata", part); return } if (path.length) h.text?.(s.slice(lt + 9, e), path); i = e + 3; continue }
    if (s.startsWith("<?", lt)) { const e = s.indexOf("?>", lt); if (e < 0) { add("xml-pi", part); return } i = e + 2; continue }
    if (s.startsWith("<!", lt)) { const e = s.indexOf(">", lt); if (e < 0) { add("xml-decl", part); return } i = e + 1; continue }
    const re = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y
    re.lastIndex = lt
    const m = re.exec(s)
    if (!m) { add("xml-tag", `${part} @${lt} ${s.slice(lt, lt + 60)}`); return }
    i = re.lastIndex
    const [, slash, name, rawAttrs, self] = m
    if (slash) {
      if (path[path.length - 1] !== name) { add("xml-close", `${part} </${name}> ← <${path[path.length - 1] ?? "없음"}>`); return }
      h.close(name, path); path.pop(); ns.pop()
      continue
    }
    const a: Attrs = {}
    let mine: Set<string> | null = null
    for (const x of rawAttrs.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const val = x[2] ?? x[3] ?? ""
      if (x[1] in a) add("xml-attr-dup", `${part} <${name}> ${x[1]}`)
      if (val.includes("&") && (BAD_REF.test(val) || badRefCode(val))) add("xml-attr", `${part} <${name}> ${x[1]}`)
      a[x[1]] = unesc(val)
      if (x[1].startsWith("xmlns:")) (mine ??= new Set()).add(x[1].slice(6))
    }
    if (!path.length && ++roots > 1) add("xml-roots", part)
    path.push(name); ns.push(mine)
    const pre = name.includes(":") ? name.slice(0, name.indexOf(":")) : ""
    if (pre && !declared(pre)) add("xml-ns", `${part} <${name}>`)
    h.open(name, a, path)
    if (self) { h.close(name, path); path.pop(); ns.pop() }
  }
  if (path.length) add("xml-unclosed", `${part} <${path[path.length - 1]}>`)
  if (!roots) add("xml-empty", part)
}

const local = (n: string): string => n.slice(n.indexOf(":") + 1)

// ─── 머리(header.xml) ─────────────────────────────────

const LISTS: Record<string, string> = { fontfaces: "fontface", borderFills: "borderFill", charProperties: "charPr", tabProperties: "tabPr", numberings: "numbering", bullets: "bullet", paraProperties: "paraPr", styles: "style", memoProperties: "memoPr", trackChanges: "trackChange", trackChangeAuthors: "trackChangeAuthor", trackChanageAuthors: "trackChangeAuthor" }
const FONT_LANGS = ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"]
const NONE_REF = "4294967295"

interface Header { ids: Record<string, Set<string>>; fonts: Record<string, Set<string>>; refs: Array<[string, string, string]>; bins: string[]; secCnt: string | null; charStyles: Set<string> }

function readHeader(data: Uint8Array, part: string, add: (code: string, at: string) => void): Header {
  const out: Header = { ids: Object.fromEntries(Object.values(LISTS).map(k => [k, new Set<string>()])), fonts: {}, refs: [], bins: [], secCnt: null, charStyles: new Set() }
  const counts: Array<{ list: string; want: string | undefined; got: number }> = []
  let lang = "", fontCount = 0, fontWant: string | undefined
  readXml(data, part, add, {
    open(name, a, path) {
      const n = local(name), up = path.length > 1 ? local(path[path.length - 2]) : ""
      if (n === "head") out.secCnt = a.secCnt ?? null
      if (LISTS[n] && up === "refList" || n === "trackChanges" || n === "trackChangeAuthors" || n === "trackChanageAuthors") counts.push({ list: n, want: a.itemCnt, got: 0 })
      const top = counts[counts.length - 1]
      if (top && LISTS[top.list] === n && up === top.list) {
        top.got++
        const id = n === "fontface" ? a.lang : a.id
        if (id === undefined) add("head-noid", n)
        else if (out.ids[n].has(id)) add("head-dup", `${n} ${id}`)
        out.ids[n].add(id ?? "")
      }
      if (n === "fontface") { lang = (a.lang ?? "").toLowerCase(); fontCount = 0; fontWant = a.fontCnt; out.fonts[lang] = new Set() }
      if (n === "font" && up === "fontface") {
        fontCount++
        if (out.fonts[lang].has(a.id)) add("head-dup", `font ${lang} ${a.id}`)
        out.fonts[lang].add(a.id)
        if (a.isEmbedded === "1" && a.binaryItemIDRef) out.bins.push(a.binaryItemIDRef)
      }
      if (n === "fontRef") for (const l of FONT_LANGS) if (a[l] !== undefined) out.refs.push([`font:${l}`, a[l], "charPr"])
      if (n === "charPr" || n === "border") if (a.borderFillIDRef !== undefined) out.refs.push(["borderFill", a.borderFillIDRef, n])
      if (n === "paraPr" && a.tabPrIDRef !== undefined) out.refs.push(["tabPr", a.tabPrIDRef, n])
      if (n === "heading" && (a.type === "NUMBER" || a.type === "BULLET")) out.refs.push([a.type === "NUMBER" ? "numbering" : "bullet", a.idRef, "heading"])
      if (n === "heading" && a.type === "OUTLINE" && a.idRef !== "0") out.refs.push(["numbering", a.idRef, "heading"])
      if (n === "paraHead" && a.charPrIDRef !== undefined && a.charPrIDRef !== NONE_REF) out.refs.push(["charPr", a.charPrIDRef, "paraHead"])
      if (n === "style") {
        if (a.paraPrIDRef !== undefined) out.refs.push(["paraPr", a.paraPrIDRef, "style"])
        if (a.charPrIDRef !== undefined) out.refs.push(["charPr", a.charPrIDRef, "style"])
        if (a.nextStyleIDRef !== undefined) out.refs.push(["style", a.nextStyleIDRef, "style"])
        if (a.type === "CHAR") out.charStyles.add(a.id)
      }
      if (n === "img" && a.binaryItemIDRef) out.bins.push(a.binaryItemIDRef)
    },
    close(name) {
      const n = local(name)
      if (n === "fontface" && fontWant !== undefined && +fontWant !== fontCount) add("head-count", `fontface ${lang} fontCnt=${fontWant} 실제 ${fontCount}`)
      const top = counts[counts.length - 1]
      if (top && n === top.list) {
        if (top.want !== undefined && +top.want !== top.got) add("head-count", `${n} itemCnt=${top.want} 실제 ${top.got}`)
        counts.pop()
      }
    },
  })
  // 테두리 0 은 「없음」 이다(한컴 저장본에도 있다)
  const has = (kind: string, id: string): boolean => kind.startsWith("font:") ? !!out.fonts[kind.slice(5)]?.has(id) : (kind === "borderFill" && id === "0") || out.ids[kind].has(id)
  for (const [kind, id, from] of out.refs) if (!has(kind, id)) add("head-ref", `${from} → ${kind} ${id}`)
  return out
}

// ─── 본문(section·바탕쪽) ─────────────────────────────

/** 글자 위치를 여덟 칸 쓰는 요소: 개체와 제어 하나. 나머지 글 안 표지(lineBreak·nbSpace·fwSpace·hyphen)는 한 칸 */
const OBJECTS = new Set(["tbl", "pic", "rect", "ellipse", "line", "arc", "polygon", "curve", "connectLine", "container", "equation", "ole", "chart", "video", "textart", "unknownObject", "edit", "btn", "checkBtn", "radioBtn", "comboBox", "listBox", "scrollBar", "compose", "dutmal", "secPr"])
const TEXT_ONE = new Set(["lineBreak", "nbSpace", "fwSpace", "hyphen"])

interface Table { rows: number; cols: number; trs: number; cells: Array<[number, number, number, number]>; cell: [number, number, number, number]; at: string }
interface Para { len: number; textpos: number; runs: number; at: string }

export interface BodyRefs { ids: Map<string, number>; bins: Array<[string, string]>; charts: string[]; masters: string[]; masterCnt: number | null }

function readBody(data: Uint8Array, part: string, head: Header, add: (code: string, at: string) => void): BodyRefs {
  const refs: BodyRefs = { ids: new Map(), bins: [], charts: [], masters: [], masterCnt: null }
  const tables: Table[] = [], paras: Para[] = [], lists: Array<{ name: string; paras: number }> = []
  const begins = new Map<string, string>(), ends: string[] = [], seenBegin = new Set<string>()
  let pno = 0, tno = 0, secPr = 0
  const need = (kind: string, id: string | undefined, at: string, zero = false): void => {
    if (id === undefined || (zero && id === "0")) return
    if (!head.ids[kind].has(id)) add("ref", `${part} ${at} → ${kind} ${id}`)
  }
  readXml(data, part, add, {
    open(name, a, path) {
      const n = local(name), up = path.length > 1 ? local(path[path.length - 2]) : "", para = paras[paras.length - 1]
      if (n === "sec") lists.push({ name: n, paras: 0 })
      if (n === "subList") lists.push({ name: `${up}/subList`, paras: 0 })
      if (n === "p") {
        const l = lists[lists.length - 1]
        if (l) l.paras++
        else add("p-outside", part)
        paras.push({ len: 0, textpos: 0, runs: 0, at: `p${pno++}` })
        need("paraPr", a.paraPrIDRef, "p"); need("style", a.styleIDRef, "p")
        if (a.paraPrIDRef === undefined || a.styleIDRef === undefined) add("p-attr", `${part} p`)
        return
      }
      if (n === "run") { if (up !== "p") add("run-outside", `${part} ${up}`); if (para) para.runs++; if (a.charPrIDRef === undefined) add("run-attr", part); need("charPr", a.charPrIDRef, "run"); return }
      if (n === "t") { if (up !== "run") add("t-outside", `${part} ${up}/t`); need("style", a.charStyleIDRef, "t", true) }
      if (para && up === "ctrl") para.len += 8
      if (para && OBJECTS.has(n) && up === "run") para.len += 8
      if (para && n === "tab" && up === "t") para.len += 8
      if (para && TEXT_ONE.has(n) && up === "t") para.len += 1
      if (n === "lineseg" && para) para.textpos = Math.max(para.textpos, +(a.textpos ?? 0))
      if (n === "secPr") {
        secPr++
        need("numbering", a.outlineShapeIDRef, "secPr", true); need("memoPr", a.memoShapeIDRef, "secPr", true)
        refs.masterCnt = a.masterPageCnt === undefined ? null : +a.masterPageCnt
      }
      if (n === "masterPage" && up === "secPr") refs.masters.push(a.idRef)
      if (a.borderFillIDRef !== undefined) need("borderFill", a.borderFillIDRef, n, true)
      if (n === "tbl") tables.push({ rows: +a.rowCnt, cols: +a.colCnt, trs: 0, cells: [], cell: [0, 0, 1, 1], at: `${part} 표${tno++} ${a.rowCnt}×${a.colCnt}` })
      const t = tables[tables.length - 1]
      if (n === "tr" && t) t.trs++
      if (n === "tc" && t) { t.cell = [NaN, NaN, NaN, NaN] }
      if (n === "cellAddr" && t) { t.cell[0] = +a.rowAddr; t.cell[1] = +a.colAddr }
      if (n === "cellSpan" && t) { t.cell[2] = +a.rowSpan; t.cell[3] = +a.colSpan }
      if (n === "cellSz" && !(+a.width >= 0 && +a.height >= 0 && Number.isInteger(+a.width) && Number.isInteger(+a.height))) add("cell-size", `${t?.at} ${a.width}×${a.height}`)
      if (n === "fieldBegin") {
        if (seenBegin.has(a.id)) add("field-dup", `${part} ${a.type} ${a.id}`)
        seenBegin.add(a.id); begins.set(a.id, a.type)
      }
      if (n === "fieldEnd") { if (begins.has(a.beginIDRef)) begins.delete(a.beginIDRef); else ends.push(a.beginIDRef) }
      // 차트는 hp:switch 의 두 갈래(chart · 옛 판용 ole)가 같은 id 를 쓴다: 뒤 갈래(default)는 세지 않는다
      if (OBJECTS.has(n) && n !== "secPr" && up !== "default" && a.id !== undefined && a.id !== "" && a.id !== "0") refs.ids.set(`${a.id}`, (refs.ids.get(`${a.id}`) ?? 0) + 1)
      if (a.binaryItemIDRef !== undefined && a.binaryItemIDRef !== "") refs.bins.push([a.binaryItemIDRef, n])
      if (a.chartIDRef) refs.charts.push(a.chartIDRef)
      if (/^(?:insert|delete)(?:Begin|End)$/.test(n) && a.TcId !== undefined && !head.ids.trackChange.has(a.TcId)) add("ref", `${part} ${n} → trackChange ${a.TcId}`)
    },
    text(t, path) {
      const n = local(path[path.length - 1]), para = paras[paras.length - 1]
      if (!para || n === "p" || n === "run") { if (n === "run" && t.trim()) add("run-text", `${part} ${t.trim().slice(0, 20)}`); return }
      if (path.slice(-4).some((x, i, l) => local(x) === "t" && l.slice(i + 1).every(y => /^(?:insert|delete|mark|title)/.test(local(y))))) para.len += t.length
    },
    close(name, path) {
      const n = local(name), up = path.length > 1 ? local(path[path.length - 2]) : ""
      if (n === "p") {
        const p = paras.pop()!
        if (!p.runs) add("p-norun", `${part} ${p.at}`)
        if (p.textpos > p.len + 1) add("lineseg-pos", `${part} ${p.at} ${p.textpos} > ${p.len}`)
      }
      if (n === "subList" || n === "sec") { const l = lists.pop(); if (l && !l.paras) add("list-empty", `${part} ${l.name}`) }
      const t = tables[tables.length - 1]
      if (n === "tc" && t) t.cells.push(t.cell)
      if (n === "tbl" && t) { tables.pop(); checkTable(t, add) }
    },
  })
  if (part.includes("section") && secPr === 0) add("secpr-none", part)
  for (const [id, type] of begins) add("field-open", `${part} ${type} ${id}`)
  for (const id of ends) add("field-end", `${part} ${id}`)
  for (const [id, c] of refs.ids) if (c > 1) add("obj-dup", `${part} ${id} ×${c}`)
  return refs
}

function checkTable(t: Table, add: (code: string, at: string) => void): void {
  if (!(t.rows > 0) || !(t.cols > 0)) { add("tbl-count", t.at); return }
  if (t.trs !== t.rows) add("tbl-rows", `${t.at} tr ${t.trs}`)
  if (t.rows * t.cols > 20_000_000) { add("tbl-huge", t.at); return }
  const occ = new Uint8Array(t.rows * t.cols)
  let over = 0, out = 0, addr = 0
  for (const [r, c, rs, cs] of t.cells) {
    if (![r, c, rs, cs].every(Number.isInteger) || rs < 1 || cs < 1) { addr++; continue }
    if (r + rs > t.rows || c + cs > t.cols) out++
    for (let y = r; y < Math.min(r + rs, t.rows); y++) for (let x = c; x < Math.min(c + cs, t.cols); x++) { if (occ[y * t.cols + x]) over++; occ[y * t.cols + x] = 1 }
  }
  const holes = occ.reduce((a, b) => a + (b ? 0 : 1), 0)
  if (addr) add("tbl-addr", `${t.at} ${addr}칸`)
  if (out) add("tbl-out", `${t.at} ${out}칸`)
  if (over) add("tbl-overlap", `${t.at} ${over}칸`)
  if (holes) add("tbl-hole", `${t.at} ${holes}칸`)
}

// ─── 꾸러미 ───────────────────────────────────────────

const text = (it: ZipItem | undefined): string => it?.data ? new TextDecoder().decode(it.data) : ""

export function checkHwpx(buf: Uint8Array): CheckIssue[] {
  const issues: CheckIssue[] = []
  const add = (code: string, at: string): void => { issues.push({ code, at }) }
  const items = readZip(buf, add)
  if (!items.length) return issues
  const by = new Map(items.map(i => [i.name, i]))
  const byLocal = [...items].sort((a, b) => a.offset - b.offset)[0]
  if (items[0].name !== "mimetype" || byLocal.name !== "mimetype") add("mimetype-first", items[0].name)
  const mt = by.get("mimetype")
  if (mt) { if (mt.method !== 0) add("mimetype-stored", `${mt.method}`); if (text(mt) !== "application/hwp+zip") add("mimetype-text", text(mt).slice(0, 40)) }
  for (const need of ["version.xml", "META-INF/container.xml", "Contents/content.hpf", "Contents/header.xml", "Contents/section0.xml"]) if (!by.has(need)) add("missing", need)
  const cont = by.get("META-INF/container.xml")
  if (cont?.data) readXml(cont.data, cont.name, add, { open(n, a) { if (local(n) === "rootfile" && !by.has(a["full-path"])) add("container-ref", a["full-path"]) }, close() {} })
  // 목록(content.hpf)
  const man = new Map<string, string>(), listed = new Set<string>(), spine: string[] = []
  const hpf = by.get("Contents/content.hpf")
  if (hpf?.data) readXml(hpf.data, hpf.name, add, { open(n, a) {
    if (local(n) === "item") {
      if (man.has(a.id)) add("manifest-dup", a.id)
      man.set(a.id, a.href); listed.add(a.href).add(`Contents/${a.href}`)
      if (a.isEmbeded !== "0" && !by.has(a.href) && !by.has(`Contents/${a.href}`)) add("manifest-missing", a.href)
    }
    if (local(n) === "itemref") spine.push(a.idref)
  }, close() {} })
  for (const id of spine) if (!man.has(id)) add("spine-ref", id)
  for (const n of by.keys()) if (/^(?:Contents\/(?:section|masterpage)\d+\.xml|Contents\/header\.xml|BinData\/)/i.test(n) && !n.endsWith("/") && !listed.has(n)) add("unlisted", n)
  for (const it of items) if (it.data && /\.(?:xml|hpf|rdf)$/i.test(it.name) && !/^(?:Contents\/(?:section|masterpage|header)|Contents\/content\.hpf|META-INF\/container\.xml)/.test(it.name)) readXml(it.data, it.name, add, { open() {}, close() {} })
  const h = by.get("Contents/header.xml")
  if (!h?.data) return issues
  const head = readHeader(h.data, h.name, add)
  const sections = items.filter(i => /^Contents\/section\d+\.xml$/.test(i.name))
  if (head.secCnt === null || +head.secCnt !== sections.length) add("sec-count", `secCnt=${head.secCnt} 실제 ${sections.length}`)
  for (let i = 0; i < sections.length; i++) if (!by.has(`Contents/section${i}.xml`)) add("sec-gap", `section${i}`)
  if (hpf) for (const s of sections) if (![...man].some(([id, href]) => spine.includes(id) && (href === s.name || `Contents/${href}` === s.name))) add("spine-missing", s.name)
  const bin = (id: string, at: string): void => { const href = man.get(id); if (href === undefined || !(by.has(href) || by.has(`Contents/${href}`))) add("bin-ref", `${at} → ${id}`) }
  for (const id of head.bins) bin(id, "header")
  const all = new Map<string, number>()
  for (const it of items) {
    if (!it.data || !/^Contents\/(?:section|masterpage)\d+\.xml$/i.test(it.name)) continue
    const refs = readBody(it.data, it.name.replace("Contents/", ""), head, add)
    for (const [id, at] of refs.bins) bin(id, `${it.name.replace("Contents/", "")} ${at}`)
    for (const c of refs.charts) if (!by.has(c) && !by.has(`Contents/${c}`)) add("chart-ref", c)
    if (refs.masterCnt !== null && refs.masterCnt !== refs.masters.length) add("master-count", `${it.name} masterPageCnt=${refs.masterCnt} 실제 ${refs.masters.length}`)
    for (const m of refs.masters) if (!man.has(m)) add("master-ref", `${it.name} ${m}`)
    for (const [id, c] of refs.ids) all.set(id, (all.get(id) ?? 0) + (c ? 1 : 0))
  }
  for (const [id, c] of all) if (c > 1) add("obj-dup-parts", `${id} ×${c}`)
  return issues
}

/** 고친 파일에서 새로 생긴 문제: 원본에 같은 종류·자리의 문제가 있으면 뺀다 */
export function newIssues(before: CheckIssue[], after: CheckIssue[]): CheckIssue[] {
  const seen = new Map<string, number>()
  for (const i of before) seen.set(`${i.code}|${i.at}`, (seen.get(`${i.code}|${i.at}`) ?? 0) + 1)
  return after.filter(i => {
    const k = `${i.code}|${i.at}`, n = seen.get(k) ?? 0
    if (n) seen.set(k, n - 1)
    return !n
  })
}
