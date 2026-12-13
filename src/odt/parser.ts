import JSZip from "jszip"
import { ODT_MIME_TYPE, readZipMimeType } from "../detect.js"
import { formatNumber, type NumFmt } from "../hwp5/numbering.js"
import { digitByDigit, HANGUL_DIGITS, HANJA_DIGITS, nativeKoreanNumber } from "../shared/numbering.js"
import { readZipEntry, ZipBombError } from "../hwpx/parser-shared.js"
import { escapeLiteralTags, tidyScriptTags, wrapScript, type ScriptKind } from "../script-tags.js"
import { elementChildren, MAX_XML_DEPTH } from "../shared/xml.js"
import { blocksToMarkdown, buildTable, escapeLiteralDollar, flattenStructuredListItems, MAX_COLS, MAX_ROWS, MAX_TABLE_CELLS, newTableCellBudget, noteSuffix, tableBudgetWarning } from "../table/builder.js"
import type { CellContext, DocumentMetadata, InternalParseResult, IRBlock, IRTable, MemoNote, OutlineItem, ParseOptions, ParseWarning } from "../types.js"
import { KordocError, escapeLinkLabel, precheckZipSize, sanitizeHref, stripDtd, unzipLimitBytes } from "../utils.js"
import { locateMemoBlocks } from "../memo-notes.js"
import { MAX_DOC_TEXT } from "../text-budget.js"
import { DOMParser } from "../xml/dom.js"

const NS = "urn:oasis:names:tc:opendocument:xmlns:"
const OFFICE = NS + "office:1.0"
const TEXT = NS + "text:1.0"
const TABLE = NS + "table:1.0"
const STYLE = NS + "style:1.0"
const META = NS + "meta:1.0"
const MANIFEST = NS + "manifest:1.0"
const DRAW = NS + "drawing:1.0"
const DC = "http://purl.org/dc/elements/1.1/"
const XLINK = "http://www.w3.org/1999/xlink"
const XML = "http://www.w3.org/XML/1998/namespace"

const MAX_DECOMPRESS_SIZE = unzipLimitBytes(100 * 1024 * 1024)
const MAX_ZIP_ENTRIES = 10_000
/** 본문 글자 상한: 형식 공통 값(text-budget.ts) */
const MAX_TEXT_LENGTH = MAX_DOC_TEXT
const BLOCK_WRAPPERS = new Set([
  "section", "index-body", "index-title", "table-of-content", "alphabetical-index",
  "illustration-index", "table-index", "object-index", "user-index", "bibliography", "numbered-paragraph",
])
const ROW_WRAPPERS = new Set(["table-header-rows", "table-rows", "table-row-group"])
/**
 * 글(text:p·text:list)을 품을 수 있는 ODF 도형: 사각형·선·꺾은선·다각형·정다각형·패스·원·타원·연결선·말풍선·치수선·사용자 정의 도형.
 * 종전엔 custom-shape 만 읽어 나머지 도형 안 글이 경고 없이 사라졌다
 */
const TEXT_SHAPES = new Set([
  "custom-shape", "rect", "line", "polyline", "polygon", "regular-polygon", "path", "circle", "ellipse", "connector", "caption", "measure",
])

export class OdtCorruptError extends KordocError {}

function child(parent: Element, ns: string, local: string): Element | undefined {
  return elementChildren(parent).find(el => el.namespaceURI === ns && el.localName === local)
}

function literal(text: string): string {
  return escapeLiteralTags(escapeLiteralDollar(text))
}

function integer(value: string | null): number | undefined {
  const decimal = value?.trim()
  return decimal && /^\+?\d+$/.test(decimal) ? Number(decimal) : undefined
}

function count(element: Element, ns: string, attr: string, limit: number): number {
  const value = element.getAttributeNS(ns, attr)
  if (value === null) return 1
  const parsed = integer(value)
  if (parsed === undefined || parsed < 1) throw new OdtCorruptError(`ODT의 ${attr} 값이 올바르지 않습니다`)
  if (parsed > limit) throw new KordocError(`ODT의 ${attr} 크기 초과 (최대 ${limit})`)
  return parsed
}

function checkDepth(depth: number): void {
  if (depth > MAX_XML_DEPTH) throw new OdtCorruptError("ODT XML의 요소 깊이가 너무 깊습니다")
}

async function readXml(zip: JSZip, path: string, warnings?: ParseWarning[]): Promise<Element | undefined> {
  const file = zip.file(path)
  if (!file) return undefined
  try {
    const source = await readZipEntry(file, "text")
    let malformed = false
    const doc = new DOMParser({ onError: level => { malformed ||= level !== "warning" } })
      .parseFromString(stripDtd(source), "text/xml")
    if (!doc.documentElement || malformed) throw new OdtCorruptError(`ODT의 ${path} XML이 손상되었습니다`)
    return doc.documentElement
  } catch (err) {
    if (err instanceof ZipBombError) throw err
    const message = `ODT의 ${path} XML을 읽을 수 없습니다`
    if (!warnings) throw new OdtCorruptError(message)
    warnings.push({ code: "MALFORMED_XML", message })
    return undefined
  }
}

async function openPackage(buffer: ArrayBuffer): Promise<JSZip> {
  precheckZipSize(buffer, MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES)
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buffer)
  } catch (err) {
    if (err instanceof Error && /encrypted zip/i.test(err.message)) throw new KordocError("암호화된 ODT는 지원하지 않습니다")
    throw new OdtCorruptError("ODT ZIP을 열 수 없습니다")
  }
  const mime = zip.file("mimetype")
  if (!mime || await readZipMimeType(mime) !== ODT_MIME_TYPE) {
    throw new OdtCorruptError("ODT의 mimetype이 올바르지 않습니다")
  }
  const manifest = await readXml(zip, "META-INF/manifest.xml")
  if (manifest?.namespaceURI === MANIFEST && manifest.localName === "manifest") {
    for (const entry of elementChildren(manifest)) {
      if (entry.namespaceURI !== MANIFEST || entry.localName !== "file-entry") continue
      const path = entry.getAttributeNS(MANIFEST, "full-path")
      if ((path === "content.xml" || path === "encrypted-package") && child(entry, MANIFEST, "encryption-data")) {
        throw new KordocError("암호화된 ODT는 지원하지 않습니다")
      }
    }
  }
  return zip
}

function readMetadata(root: Element | undefined, version: string | null): DocumentMetadata | undefined {
  const meta = root?.namespaceURI === OFFICE && root.localName === "document-meta" ? child(root, OFFICE, "meta") : undefined
  const get = (ns: string, name: string) => meta && child(meta, ns, name)?.textContent?.trim() || undefined
  const fields: DocumentMetadata = {
    title: get(DC, "title"),
    author: get(META, "initial-creator") ?? get(DC, "creator"),
    creator: get(META, "generator"),
    createdAt: get(META, "creation-date"),
    modifiedAt: get(DC, "date"),
    description: get(DC, "description"),
    version: version || undefined,
  }
  const keywords = meta ? elementChildren(meta)
    .filter(el => el.namespaceURI === META && el.localName === "keyword")
    .map(el => el.textContent?.trim() ?? "").filter(Boolean) : []
  if (keywords.length) fields.keywords = keywords
  const present = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
  return Object.keys(present).length ? present : undefined
}

/** NumFmt 에 없는 LibreOffice 한국어 번호 — 고유어 수사(하나·둘), 자리마다 한글·한자 숫자(일영·一零) */
type OdtNumFmt = NumFmt | "nativeKorean" | "hangulDigits" | "hanjaDigits" | "tianGan" | "diZi"

type ListLevel = { type: "ordered"; start: number; format: OdtNumFmt | "none"; prefix: string; suffix: string } | { type: "unordered" }
type OrderedLevel = Extract<ListLevel, { type: "ordered" }>

/**
 * style:num-format → 번호 글꼴. ODF 표준 값("1"·"a"·"A"·"i"·"I")과 LibreOffice 가 쓰는 확장 값("가, 나, 다, ..."·"①, ②, ③, ..." 등)을
 * 첫 글자로 가린다. 모르는 형식은 DOCX 와 같이 아라비아 숫자.
 */
const NUM_FORMATS: Record<string, NumFmt> = {
  "1": "digit", a: "latinLower", A: "latinUpper", i: "romanLower", I: "romanUpper",
  "가": "ganada", "ㄱ": "jamo", "①": "circled", "일": "hangulNum", "一": "hanjaNum",
  "㉮": "circledGanada", "㉠": "circledJamo", "Ⓐ": "circledLatinUpper", "ⓐ": "circledLatinLower",
}

/**
 * LibreOffice 가 첫 글자가 같은 다른 형식으로 쓰는 한국어 번호 — 이름 전체로 가린다.
 * "하나, 둘, 셋, ..." 은 고유어 수사, "(ko-x-digital)"·"(ko)" 가 붙은 것은 자리 단위 없이 자리마다 쓴다
 * (LibreOffice 는 10 을 "일영"·"一零" 으로 낸다. 붙지 않은 "일, 이, 삼, ..."·"一, 二, 三, ..." 은 "십"·"十").
 */
const KOREAN_NUM_FORMATS: Record<string, OdtNumFmt> = {
  "하나, 둘, 셋, ...": "nativeKorean",
  "일, 이, 삼, ... (ko-x-digital)": "hangulDigits",
  "一, 二, 三, ... (ko)": "hanjaDigits",
}

/**
 * LibreOffice 의 천간 "甲, 乙, 丙, ..."(TIAN_GAN_ZH)·지지 "子, 丑, 寅, ..."(DI_ZI_ZH) — 표(10·12자)를 넘는 번호는
 * LibreOffice 처럼 아라비아 숫자로 낸다(되풀이하지 않는다)
 */
const STEM_BRANCH_TABLES = { tianGan: "甲乙丙丁戊己庚辛壬癸", diZi: "子丑寅卯辰巳午未申酉戌亥" } as const
const STEM_BRANCH_FORMATS: Record<string, OdtNumFmt> = { "甲": "tianGan", "子": "diZi" }

function numberFormat(value: string | null): OdtNumFmt | "none" {
  if (value === null) return "digit"
  const known = KOREAN_NUM_FORMATS[value.trim()]
  if (known) return known
  const first = [...value.trim()][0]
  return first === undefined ? "none" : STEM_BRANCH_FORMATS[first] ?? NUM_FORMATS[first] ?? "digit"
}

function formatOdtNumber(n: number, format: OdtNumFmt): string {
  switch (format) {
    case "nativeKorean": return nativeKoreanNumber(n)
    case "hangulDigits": return digitByDigit(n, HANGUL_DIGITS)
    case "hanjaDigits": return digitByDigit(n, HANJA_DIGITS)
    case "tianGan":
    case "diZi": {
      const table = STEM_BRANCH_TABLES[format]
      return n >= 1 && n <= table.length ? table[n - 1] : String(n)
    }
    default: return formatNumber(n, format)
  }
}

/**
 * 문서에 보이는 번호 라벨 — 앞뒤 글(style:num-prefix·num-suffix)과 번호 글꼴. 아라비아 숫자에 앞 글이 없고 뒤 글이 "."·없음이면
 * 마크다운 순서 목록이 되도록 "N." 로 낸다. 번호 모양이 빈 수준은 "" (번호 없는 문단).
 */
function orderedLabel(level: OrderedLevel, n: number): string {
  if (level.format === "none") return ""
  if (level.format === "digit" && !level.prefix && (level.suffix === "" || level.suffix === ".")) return `${n}.`
  return (level.prefix + formatOdtNumber(n, level.format) + level.suffix).trim()
}

type ListStyles = Map<string, Map<number, ListLevel>>

function readListStyles(...roots: (Element | undefined)[]): ListStyles {
  const styles: ListStyles = new Map()
  for (const root of roots) {
    if (!root || root.namespaceURI !== OFFICE) continue
    for (const group of elementChildren(root)) {
      if (group.namespaceURI !== OFFICE || !["styles", "automatic-styles"].includes(group.localName)) continue
      for (const style of elementChildren(group)) {
        if (style.namespaceURI !== TEXT || style.localName !== "list-style") continue
        const name = style.getAttributeNS(STYLE, "name")
        if (!name) continue
        const levels = new Map<number, ListLevel>()
        for (const el of elementChildren(style)) {
          if (el.namespaceURI !== TEXT) continue
          const level = integer(el.getAttributeNS(TEXT, "level"))
          if (!level || !Number.isSafeInteger(level)) continue
          if (el.localName === "list-level-style-number") {
            const start = integer(el.getAttributeNS(TEXT, "start-value"))
            levels.set(level, {
              type: "ordered",
              start: start !== undefined && start <= 999_999_999 ? start : 1,
              format: numberFormat(el.getAttributeNS(STYLE, "num-format")),
              prefix: el.getAttributeNS(STYLE, "num-prefix") ?? "",
              suffix: el.getAttributeNS(STYLE, "num-suffix") ?? "",
            })
          } else if (el.localName === "list-level-style-bullet" || el.localName === "list-level-style-image") {
            levels.set(level, { type: "unordered" })
          }
        }
        styles.set(name, levels)
      }
    }
  }
  return styles
}

/**
 * 글자 숨김을 정하는 스타일 — style:text-properties 의 text:display, 부모 스타일에서 물려받는다.
 * text 는 글자 스타일 이름 → 숨김(true)·보임(false), paragraph 는 숨기는 문단 스타일 이름.
 */
interface HiddenStyles {
  text: Map<string, boolean>
  paragraph: Set<string>
}

function readHiddenStyles(...roots: (Element | undefined)[]): HiddenStyles {
  const declared = new Map<string, { display?: boolean; parent: string }>()
  for (const root of roots) {
    if (!root || root.namespaceURI !== OFFICE) continue
    for (const group of elementChildren(root)) {
      if (group.namespaceURI !== OFFICE || !["styles", "automatic-styles"].includes(group.localName)) continue
      for (const el of elementChildren(group)) {
        if (el.namespaceURI !== STYLE || el.localName !== "style") continue
        const family = el.getAttributeNS(STYLE, "family")
        const name = el.getAttributeNS(STYLE, "name")
        if ((family !== "text" && family !== "paragraph") || !name) continue
        const display = child(el, STYLE, "text-properties")?.getAttributeNS(TEXT, "display")
        declared.set(`${family}:${name}`, {
          display: display === "none" ? false : display === "true" ? true : undefined,
          parent: el.getAttributeNS(STYLE, "parent-style-name") ?? "",
        })
      }
    }
  }
  const hidden: HiddenStyles = { text: new Map(), paragraph: new Set() }
  // 스타일마다 찾은 값을 기억해 사슬의 각 단을 한 번만 읽는다. 스타일마다 사슬을 처음부터 다시 읽으면 n 단 사슬이 n²/2 번이었다(2만 단 104KB 25초)
  const resolved = new Map<string, boolean | undefined>()
  for (const key of declared.keys()) {
    const [family, name] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)]
    const path: string[] = []
    const onPath = new Set<string>()
    let value: boolean | undefined
    // 부모 사슬을 따라 처음 정해진 값을 쓴다. 없는 부모·고리에서 멈춘다.
    for (let at: string | undefined = key; at !== undefined;) {
      if (resolved.has(at)) { value = resolved.get(at); break }
      const style = declared.get(at)
      if (!style || onPath.has(at)) break
      path.push(at)
      onPath.add(at)
      if (style.display !== undefined) { value = style.display; break }
      at = style.parent ? `${family}:${style.parent}` : undefined
    }
    for (const step of path) resolved.set(step, value)
    if (value === undefined) continue
    if (family === "text") hidden.text.set(name, !value)
    else if (!value) hidden.paragraph.add(name)
  }
  return hidden
}

/**
 * 글자 스타일 이름 → 첨자(style:text-position "super 58%"·"sub 58%"·"33% 58%"). 숨김처럼 부모 스타일에서 물려받는다.
 * null 은 보통 위치("0% 100%")로 바깥 span 의 첨자를 끈다
 */
function readScriptStyles(...roots: (Element | undefined)[]): Map<string, ScriptKind | null> {
  const declared = new Map<string, { position?: ScriptKind | null; parent: string }>()
  for (const root of roots) {
    if (!root || root.namespaceURI !== OFFICE) continue
    for (const group of elementChildren(root)) {
      if (group.namespaceURI !== OFFICE || !["styles", "automatic-styles"].includes(group.localName)) continue
      for (const el of elementChildren(group)) {
        if (el.namespaceURI !== STYLE || el.localName !== "style" || el.getAttributeNS(STYLE, "family") !== "text") continue
        const name = el.getAttributeNS(STYLE, "name")
        if (!name) continue
        const position = child(el, STYLE, "text-properties")?.getAttributeNS(STYLE, "text-position")
        declared.set(name, { position: position ? textPosition(position) : undefined, parent: el.getAttributeNS(STYLE, "parent-style-name") ?? "" })
      }
    }
  }
  // 사슬의 각 단은 한 번만 읽는다(readHiddenStyles 와 같다)
  const resolved = new Map<string, ScriptKind | null | undefined>()
  const out = new Map<string, ScriptKind | null>()
  for (const name of declared.keys()) {
    const path: string[] = []
    const onPath = new Set<string>()
    let value: ScriptKind | null | undefined
    for (let at: string | undefined = name; at !== undefined;) {
      if (resolved.has(at)) { value = resolved.get(at); break }
      const style = declared.get(at)
      if (!style || onPath.has(at)) break
      path.push(at)
      onPath.add(at)
      if (style.position !== undefined) { value = style.position; break }
      at = style.parent || undefined
    }
    for (const step of path) resolved.set(step, value)
    if (value !== undefined) out.set(name, value)
  }
  return out
}

/** style:text-position 첫 값: super·sub 또는 기준선에서 올린 비율(음수는 내림) */
function textPosition(value: string): ScriptKind | null {
  const head = value.trim().split(/\s+/)[0]
  if (head === "super") return "sup"
  if (head === "sub") return "sub"
  const shift = parseFloat(head)
  return shift > 0 ? "sup" : shift < 0 ? "sub" : null
}

/**
 * 첨자 표지의 "<" 자리. 문단 끝 escapeLiteralTags(span 경계에서 나뉜 원문 글자 "<sub>" 까지)가 파서 표지를 건드리지 않게
 * 표지에는 이 글자를 쓰고 이스케이프 뒤 "<" 로 바꾼다. U+FFFE·U+FFFF 는 XML 글자가 아니라 원문에서 걷는다
 */
const SCRIPT_LT = "\uFFFE"
function markScript(text: string, kind: ScriptKind): string {
  return wrapScript(text.replace(/</g, "\uFFFF"), kind).replace(/</g, SCRIPT_LT).replace(/\uFFFF/g, "<")
}

interface CellLayout {
  element: Element
  colAddr: number
  repeat: number
  colSpan: number
  rowSpan: number
}

interface RowLayout {
  cells: CellLayout[]
  repeat: number
}

interface OdtCell extends CellContext {
  blocks?: IRBlock[]
}

interface InlineLink {
  href: string
  start: number
}

interface Note {
  text: string
  blocks: IRBlock[]
}

/** 문단에서 연 메모. 붙은 글은 같은 이름의 office:annotation-end 까지(이름 없는 메모는 빈 글, 끝이 다른 문단이면 문단 끝까지) */
interface OpenMemo {
  memo: MemoNote
  name: string | null
  start: number
  end?: number
}

function* tableRows(element: Element, depth: number): Generator<Element> {
  checkDepth(depth)
  for (const el of elementChildren(element)) {
    if (el.namespaceURI !== TABLE) continue
    if (el.localName === "table-row") yield el
    else if (ROW_WRAPPERS.has(el.localName)) yield* tableRows(el, depth + 1)
  }
}

class OdtReader {
  private cells = 0
  private chars = 0
  private readingNote = false
  private readingMemo = false
  private readonly listIds = new Map<string, number>()
  private readonly lastListNumbers = new Map<string, number>()
  /** 숨긴 글(text:display="none")을 하나라도 내지 않았는가 — 경고용 */
  hiddenTextSkipped = false
  /** 메모(office:annotation), 문서 순서. 본문에는 섞지 않는다 */
  readonly memos: MemoNote[] = []
  /** 병합 칸이 겹쳐 앞 칸에 글을 잇거나 병합을 줄인 칸 수(경고용) */
  overlappedCells = 0
  /** 행·열·문서 칸 상한에서 뒤를 자른 표 수(경고용) */
  truncatedTables = 0
  /** 문서 표 칸 예산(HWP·HWPX 와 같은 claimTableCells): 격자가 칸 수의 64배를 넘는 표는 세우지 않는다 */
  readonly tableBudget = newTableCellBudget()

  constructor(
    private readonly styles: ListStyles,
    private readonly options?: ParseOptions,
    private readonly hiddenStyles: HiddenStyles = { text: new Map(), paragraph: new Set() },
    private readonly scriptStyles: Map<string, ScriptKind | null> = new Map(),
  ) {}

  private countText(length: number, copies: number): void {
    this.chars += length * copies
    if (this.chars > MAX_TEXT_LENGTH) throw new KordocError("ODT 본문 글자 수 크기 초과")
  }

  private readParagraph(element: Element, depth: number, copies: number): IRBlock[] {
    const blocks: IRBlock[] = []
    const parts: string[] = []
    const notes: Note[] = []
    const openMemos: OpenMemo[] = []
    // 메모 자리는 이스케이프·링크 표기 전 글로 센다(HWPX 메모의 붙은 글·문단과 같은 꼴). parts 는 "\$"·"[글](주소)" 가 섞여 자리가 어긋났다
    let plain = ""
    let pendingSpace = false
    let headingLevel = element.localName === "h"
      ? Math.min(6, Math.max(1, integer(element.getAttributeNS(TEXT, "outline-level")) ?? 1))
      : undefined
    const add = (value: string, raw = value): void => {
      if (!value) return
      if (pendingSpace && parts.length) {
        this.countText(1, copies)
        parts.push(" ")
        plain += " "
      }
      this.countText(value.length, copies)
      parts.push(value)
      plain += raw
      pendingSpace = false
    }
    const finishLink = ({ href, start }: InlineLink): void => {
      const labelStart = parts[start] === " " ? start + 1 : start
      if (labelStart >= parts.length) return
      const label = parts.splice(labelStart).join("")
      const rendered = `[${escapeLinkLabel(label)}](${href})`
      this.countText(rendered.length - label.length, copies)
      parts.push(rendered)
    }
    const emit = (keepEmpty: boolean): void => {
      const joined = parts.join("")
      for (const open of openMemos) {
        open.memo.paragraph = plain
        open.memo.offset = Math.min(open.start, plain.length)
        open.memo.anchor = plain.slice(open.start, open.end ?? plain.length).trim()
      }
      openMemos.length = 0
      plain = ""
      // span·CDATA 경계에서 나뉜 태그 모양 원문 글자까지 이스케이프한다. 첨자 표지는 그 뒤에 "<" 로(markScript)
      const text = joined.includes(SCRIPT_LT) ? tidyScriptTags(escapeLiteralTags(joined).replaceAll(SCRIPT_LT, "<")) : escapeLiteralTags(joined)
      this.countText(text.length - joined.length, copies)
      if (text || notes.length || keepEmpty) {
        const block: IRBlock = text && headingLevel !== undefined
          ? { type: "heading", level: headingLevel, text, preserveWhitespace: true }
          : { type: "paragraph", text, preserveWhitespace: true }
        if (block.type === "paragraph") this.countText(1, copies)
        if (notes.length) {
          block.footnoteText = notes.map(note => note.text).join("\n")
          if (notes.some(note => flattenStructuredListItems(note.blocks).some(child => child.type === "table"))) {
            block.footnoteBlocks = notes.flatMap(note => note.blocks)
          }
        }
        blocks.push(block)
        headingLevel = undefined
      }
      parts.length = 0
      notes.length = 0
      pendingSpace = false
    }
    // 숨긴 글은 내지 않는다 — DOCX w:vanish 와 같은 정책. 숨긴 문단 안에서도 글자 스타일이 보이게 되돌릴 수 있다.
    // 첨자(script)는 글자 스타일 style:text-position 으로, 바깥 span 에서 물려받는다
    const visit = (el: Element, level: number, link?: InlineLink, hidden = false, script: ScriptKind | null = null): void => {
      checkDepth(level)
      for (let node = el.firstChild; node; node = node.nextSibling) {
        if (hidden) {
          if (node.nodeType === 3 || node.nodeType === 4) {
            if (node.nodeValue?.trim()) this.hiddenTextSkipped = true
            continue
          }
          const inline = node as Element
          if (node.nodeType === 1 && inline.namespaceURI === TEXT && inline.localName === "span") {
            visit(inline, level + 1, link, this.spanHidden(inline, hidden), this.spanScript(inline, script))
          } else if (node.nodeType === 1 && inline.namespaceURI === TEXT && inline.localName !== "note") {
            if (inline.textContent?.trim()) this.hiddenTextSkipped = true
          }
          continue
        }
        if (node.nodeType === 3 || node.nodeType === 4) {
          const whitespace = /[ \t\n\r]+/g
          const value = (node.nodeValue ?? "").replace(whitespace, " ")
          if (value.startsWith(" ")) pendingSpace = true
          const bare = value.replace(/^ | $/g, "")
          const piece = escapeLiteralDollar(bare.replace(/[\uFFFE\uFFFF]/g, ""))
          add(script ? markScript(piece, script) : piece, bare)
          if (value.endsWith(" ")) pendingSpace = true
          continue
        }
        if (node.nodeType !== 1) continue
        const inline = node as Element
        if (inline.namespaceURI === OFFICE) {
          // 메모는 본문에 섞지 않고 결과 memos 로(DOCX·HWPX·HWP5·XLSX 메모와 같은 꼴). 종전엔 OFFICE 요소라 경고 없이 버렸다
          if (inline.localName === "annotation") {
            const memo = this.readMemo(inline, level + 1, copies)
            const name = inline.getAttributeNS(OFFICE, "name")
            const start = pendingSpace && parts.length ? plain.length + 1 : plain.length
            if (memo) openMemos.push({ memo, name, start, end: name ? undefined : start })
          } else if (inline.localName === "annotation-end") {
            const name = inline.getAttributeNS(OFFICE, "name")
            const open = openMemos.find(o => o.name && o.name === name && o.end === undefined)
            if (open) open.end = plain.length
          }
          continue
        }
        if (inline.namespaceURI === DRAW) {
          const drawing = this.drawingBlocks(inline, level + 1, copies)
          if (drawing.length) {
            if (link) finishLink(link)
            emit(false)
            for (const block of drawing) blocks.push(block)
            if (link) link.start = 0
          }
          continue
        }
        if (inline.namespaceURI !== TEXT) continue
        switch (inline.localName) {
          case "s": {
            const length = count(inline, TEXT, "c", MAX_TEXT_LENGTH)
            if (this.chars + length * copies > MAX_TEXT_LENGTH) throw new KordocError("ODT 본문 공백 크기 초과")
            add(" ".repeat(length))
            break
          }
          case "tab": add("\t"); break
          case "line-break": add("\n"); break
          case "a": {
            const href = sanitizeHref(inline.getAttributeNS(XLINK, "href") ?? "")
            if (!href) {
              visit(inline, level + 1, link, false, script)
              break
            }
            const activeLink = { href, start: parts.length }
            visit(inline, level + 1, activeLink, false, script)
            finishLink(activeLink)
            break
          }
          case "note": {
            const note = this.readNote(inline, level + 1, copies)
            if (note) notes.push(note)
            break
          }
          case "ruby-text":
          case "number":
            break
          case "span":
            visit(inline, level + 1, link, this.spanHidden(inline, false), this.spanScript(inline, script))
            break
          default:
            visit(inline, level + 1, link, false, script)
        }
      }
    }
    const paragraphStyle = element.getAttributeNS(TEXT, "style-name")
    visit(element, depth, undefined, !!paragraphStyle && this.hiddenStyles.paragraph.has(paragraphStyle))
    emit(element.localName === "p" && !blocks.length && !!this.options?.keepEmptyParagraphs)
    return blocks
  }

  /** 글자 스타일이 첨자 위치를 정하면 그 값, 아니면 바깥 span 의 첨자를 따른다 */
  private spanScript(span: Element, inherited: ScriptKind | null): ScriptKind | null {
    const name = span.getAttributeNS(TEXT, "style-name")
    const own = name ? this.scriptStyles.get(name) : undefined
    return own === undefined ? inherited : own
  }

  /** 글자 스타일이 숨김을 정하면 그 값, 아니면 둘레(문단·바깥 span)의 숨김을 따른다 */
  private spanHidden(span: Element, inherited: boolean): boolean {
    const name = span.getAttributeNS(TEXT, "style-name")
    return (name ? this.hiddenStyles.text.get(name) : undefined) ?? inherited
  }

  private readNote(element: Element, depth: number, copies: number): Note | undefined {
    // ODF 1.4 §6.3.4 permits consumers to skip nested notes.
    if (this.readingNote) return undefined
    const body = child(element, TEXT, "note-body")
    if (!body) return undefined
    this.readingNote = true
    try {
      const blocks = this.blocks(body, depth + 1, copies)
      const text = cellText(blocks, true)
      return text ? { text, blocks } : undefined
    } finally {
      this.readingNote = false
    }
  }

  /** 메모 글(메모 안 문단을 줄로)·작성자·시각. 문서 순서대로 memos 에 넣는다. 붙은 글·문단은 readParagraph 가 채운다 */
  private readMemo(element: Element, depth: number, copies: number): MemoNote | undefined {
    if (this.readingMemo) return undefined
    this.readingMemo = true
    try {
      const text = cellText(this.blocks(element, depth + 1, copies), true)
      if (!text) return undefined
      const author = child(element, DC, "creator")?.textContent?.trim()
      const createdAt = child(element, DC, "date")?.textContent?.trim()
      const memo: MemoNote = { text, anchor: "", paragraph: "", offset: 0, ...(author ? { author } : {}), ...(createdAt ? { createdAt } : {}) }
      this.memos.push(memo)
      return memo
    } finally {
      this.readingMemo = false
    }
  }

  private tableBlock(element: Element, depth: number, copies: number): IRBlock[] {
    const table = this.readTable(element, depth, copies)
    if (Array.isArray(table)) return table
    return table.rows && table.cols ? [{ type: "table", table }] : []
  }

  private drawingBlocks(element: Element, depth: number, copies: number): IRBlock[] {
    checkDepth(depth)
    if (TEXT_SHAPES.has(element.localName)) return this.blocks(element, depth + 1, copies)
    if (element.localName === "frame") {
      // ODF 1.4 §10.4.1: frame children are alternative renditions. Read the first supported one.
      for (const el of elementChildren(element)) {
        if (el.namespaceURI === DRAW && el.localName === "text-box") return this.blocks(el, depth + 1, copies)
        if (el.namespaceURI === TABLE && el.localName === "table") return this.tableBlock(el, depth + 1, copies)
      }
    } else if (element.localName === "a" || element.localName === "g") {
      const blocks: IRBlock[] = []
      for (const el of elementChildren(element)) {
        if (el.namespaceURI !== DRAW) continue
        for (const block of this.drawingBlocks(el, depth + 1, copies)) blocks.push(block)
      }
      return blocks
    }
    return []
  }

  blocks(parent: Element, depth = 0, copies = 1, listName = "", listLevel = 1): IRBlock[] {
    checkDepth(depth)
    const blocks: IRBlock[] = []
    for (const el of elementChildren(parent)) {
      if (el.namespaceURI === TEXT) {
        switch (el.localName) {
          case "h":
          case "p":
            for (const block of this.readParagraph(el, depth + 1, copies)) blocks.push(block)
            break
          case "list":
            for (const item of this.readList(el, depth + 1, copies, listName, listLevel)) blocks.push(item)
            break
          default:
            // 숨긴 구역(text:display="none")은 숨긴 글과 같이 내지 않는다. condition 은 계산하지 않고 보인 것으로 둔다.
            if (el.localName === "section" && el.getAttributeNS(TEXT, "display") === "none") {
              if (el.textContent?.trim()) this.hiddenTextSkipped = true
            } else if (BLOCK_WRAPPERS.has(el.localName)) {
              for (const block of this.blocks(el, depth + 1, copies, listName, listLevel)) blocks.push(block)
            }
        }
      } else if (el.namespaceURI === TABLE && el.localName === "table") {
        for (const block of this.tableBlock(el, depth + 1, copies)) blocks.push(block)
      } else if (el.namespaceURI === DRAW) {
        for (const block of this.drawingBlocks(el, depth + 1, copies)) blocks.push(block)
      }
    }
    return blocks
  }

  private readList(element: Element, depth: number, copies: number, inherited: string, level: number): IRBlock[] {
    checkDepth(depth)
    const name = element.getAttributeNS(TEXT, "style-name") || inherited
    const style = this.styles.get(name)?.get(level)
    const type = style?.type ?? "unordered"
    const previous = element.getAttributeNS(TEXT, "continue-list")
    const continued = element.getAttributeNS(TEXT, "continue-numbering")
    const key = `${level}:${name}`
    const last = previous ? this.listIds.get(previous) : continued === "true" || continued === "1" ? this.lastListNumbers.get(key) : undefined
    let number = last ?? (style?.type === "ordered" ? style.start : 1)
    const result: IRBlock[] = []
    for (const el of elementChildren(element)) {
      if (el.namespaceURI !== TEXT || !["list-item", "list-header"].includes(el.localName)) continue
      const body = this.blocks(el, depth + 1, copies, name, level + 1)
      if (el.localName === "list-header") {
        for (const block of body) result.push(block)
        continue
      }

      const start = integer(el.getAttributeNS(TEXT, "start-value"))
      if (start !== undefined && start <= 999_999_999) number = start
      const first = body[0]?.type === "paragraph" ? body.shift() : undefined
      const text = first?.text ?? ""
      if (text || first?.footnoteText || body.length) {
        const label = style?.type === "ordered" ? orderedLabel(style, Math.min(number, 999_999_999)) : "-"
        this.countText(label.length + 1, copies)
        if (!label) {
          // 번호 모양이 빈 수준은 번호 없는 문단 — DOCX numFmt="none" 과 같다
          if (first) result.push(first)
          for (const block of body) result.push(block)
        } else if (style?.type !== "ordered" || /^\d+\.$/.test(label)) {
          result.push({ ...first, type: "list", listType: type, listMarker: label, text, ...(body.length ? { children: body } : {}) })
        } else {
          // "가."·"①"·"(1)" 같은 라벨은 DOCX 와 같이 글 앞에 붙인 목록으로 낸다
          const labelled = text ? `${literal(label)} ${text}` : literal(label)
          result.push({ ...first, type: "list", listType: "unordered", listMarker: "-", text: labelled, ...(body.length ? { children: body } : {}) })
        }
      }
      if (type === "ordered") number++
    }
    if (type === "ordered") {
      const id = element.getAttributeNS(XML, "id")
      if (id) this.listIds.set(id, number)
      this.lastListNumbers.set(key, number)
    }
    return result
  }

  /** 표, 또는 칸 예산에 걸려 세우지 않은 표의 칸 블록(칸 글 문단·칸 안 구조) */
  private readTable(element: Element, depth: number, copies: number): IRTable | IRBlock[] {
    // 표가 상한(열 MAX_COLS, 행은 표 빌더와 같이 칸 예산 안에서 MAX_ROWS 이상, 문서 표 칸 MAX_TABLE_CELLS)을 넘으면 뒤 행·열을 자르고
    // TRUNCATED_TABLE 로 알린다. 종전엔 표 하나(행 10,001개, 끝 빈 칸 number-columns-repeated="1023")가 앞뒤 본문까지 문서 전체를 실패로 만들었다.
    // 반복 값은 세기만 하고 펼치지 않는다. 글 없는 반복 칸·행(LibreOffice 가 표 끝을 채우는 꼴)은 상한을 넘을 때 표 크기에 넣지 않는다
    const layouts: RowLayout[] = []
    let height = 0, contentHeight = 0
    let width = 0, contentWidth = 0
    for (const row of tableRows(element, depth)) {
      const repeat = count(row, TABLE, "number-rows-repeated", Number.MAX_SAFE_INTEGER)
      const cells: CellLayout[] = []
      let colAddr = 0
      let rowHasContent = false
      for (const el of elementChildren(row)) {
        if (el.namespaceURI !== TABLE || !["table-cell", "covered-table-cell"].includes(el.localName)) continue
        const repeat = count(el, TABLE, "number-columns-repeated", Number.MAX_SAFE_INTEGER)
        const covered = el.localName === "covered-table-cell"
        const colSpan = covered ? 1 : Math.min(count(el, TABLE, "number-columns-spanned", Number.MAX_SAFE_INTEGER), MAX_COLS)
        const rowSpan = covered ? 1 : Math.min(count(el, TABLE, "number-rows-spanned", Number.MAX_SAFE_INTEGER), MAX_ROWS)
        const end = colAddr + repeat - 1 + colSpan
        width = Math.max(width, end)
        const blank = !covered && colSpan === 1 && rowSpan === 1 && !cellValue(el) && !el.textContent?.trim()
        if (!blank) rowHasContent = true
        if (!(blank || covered) || repeat === 1) contentWidth = Math.max(contentWidth, end)
        // 상한 밖 칸은 놓이지 않으니 담지 않는다
        if (!covered && colAddr < MAX_COLS) cells.push({ element: el, colAddr, repeat, colSpan, rowSpan })
        // ODF stores covered-table-cell at the spanned coordinates (ODF 1.4 §9.1.5).
        colAddr += repeat
      }
      height += repeat
      if (rowHasContent || repeat === 1) contentHeight = height
      layouts.push({ cells, repeat })
    }

    let cut = false
    if (width > MAX_COLS) {
      cut ||= contentWidth > MAX_COLS
      width = Math.min(contentWidth, MAX_COLS)
    }
    if (height > MAX_ROWS) {
      const rowCap = Math.max(MAX_ROWS, Math.floor(MAX_TABLE_CELLS / Math.max(1, width)))
      cut ||= contentHeight > rowCap
      height = Math.min(contentHeight, rowCap)
    }
    // 문서 표 칸 예산: 앞 표들이 쓰고 남은 만큼만 행을 둔다
    const room = Math.floor((MAX_TABLE_CELLS - this.cells) / Math.max(1, width * copies))
    if (height > room) {
      cut = true
      height = Math.max(0, room)
    }
    if (cut) this.truncatedTables++
    this.cells += height * width * copies
    const rows: OdtCell[][] = []
    const coveredUntil = new Array<number>(width).fill(0)
    const coveredBy = new Array<OdtCell | undefined>(width)
    for (const sourceLayout of layouts) {
      if (rows.length >= height) break
      // 놓일 반복 수만 센다: 자른 뒤쪽 반복까지 copies 로 세면 글자 상한이 표 밖 칸 몫으로 찼다
      const layout = { ...sourceLayout, repeat: Math.min(sourceLayout.repeat, height - rows.length) }
      const prototypes = layout.cells.filter(source => source.colAddr < width).map(source => {
        const cell = { ...source, repeat: Math.min(source.repeat, width - source.colAddr), colSpan: Math.min(source.colSpan, width - source.colAddr) }
        const blocks = this.blocks(cell.element, depth + 2, copies * layout.repeat * cell.repeat)
        let text = cellText(blocks)
        if (!text) {
          text = cellValue(cell.element)
          this.countText(text.length, copies * layout.repeat * cell.repeat)
          text ||= blocks.map(noteSuffix).filter(Boolean).join("\n")
        }
        const structures = flattenStructuredListItems(blocks).some(block => block.type === "table" || block.type === "heading" || block.footnoteText) ? blocks : undefined
        return { ...cell, text, blocks: structures }
      })
      for (let r = 0; r < layout.repeat; r++) {
        const rowAddr = rows.length
        const row: OdtCell[] = []
        for (const cell of prototypes) {
          for (let c = 0; c < cell.repeat; c++) {
            const colAddr = cell.colAddr + c
            const blocks = cell.blocks && (c || r ? structuredClone(cell.blocks) : cell.blocks)
            // 앞 병합 칸이 덮은 자리에 놓인 칸(손상 파일)은 글·구조를 그 병합 칸에 잇고, 덮인 열에 걸친 병합은 그 앞에서 자른다.
            // 표 빌더 직접 배치·HWP5 겹침 정리와 같은 규칙. 종전엔 이 표 하나 때문에 문서 전체가 CORRUPTED 였다
            const owner = coveredUntil[colAddr] > rowAddr ? coveredBy[colAddr] : undefined
            if (owner) {
              this.overlappedCells++
              mergeCell(owner, cell.text, blocks)
              continue
            }
            let colSpan = cell.colSpan
            for (let k = 1; k < colSpan; k++) {
              if (coveredUntil[colAddr + k] > rowAddr) { colSpan = k; this.overlappedCells++; break }
            }
            const placed: OdtCell = { rowAddr, colAddr, rowSpan: cell.rowSpan, colSpan, text: cell.text, blocks }
            for (let covered = colAddr; covered < colAddr + colSpan; covered++) {
              coveredUntil[covered] = rowAddr + cell.rowSpan
              coveredBy[covered] = placed
            }
            row.push(placed)
          }
        }
        rows.push(row)
      }
    }
    // 격자가 칸 수의 64배를 넘는 표(첫 행만 칸 200개, 나머지 9,999행은 칸 하나)는 세우지 않고 칸 글을 문단으로. 종전엔 표 하나가
    // 200만 칸 격자를 깔았다(문서 칸 상한이 표 둘째부터는 막았다)
    const refused = this.tableBudget.refused
    const table = buildTable(rows, {
      keepAnchoredEmptyCols: this.options?.keepTrailingEmptyCols,
      keepEmptyParagraphs: true,
      keepSpannedCols: true,
      budget: this.tableBudget,
    })
    if (this.tableBudget.refused > refused) {
      const out: IRBlock[] = []
      for (const row of rows) {
        for (const cell of row) {
          if (cell.blocks) for (const b of cell.blocks) out.push(b)
          else if (cell.text.trim()) out.push({ type: "paragraph", text: cell.text.trim() })
        }
      }
      return out
    }
    for (let r = 0; r < rows.length; r++) {
      for (const cell of rows[r]) {
        const target = table.cells[r]?.[cell.colAddr ?? 0]
        if (!target) continue
        target.preserveWhitespace = true
        if (cell.blocks) target.blocks = cell.blocks
      }
    }
    return table
  }
}

/** 겹친 칸의 글·구조를 병합 칸에 잇는다. 어느 한쪽에 구조 블록이 있으면 다른 쪽 글도 문단 블록으로 함께 둔다 */
function mergeCell(owner: OdtCell, text: string, blocks: IRBlock[] | undefined): void {
  if (owner.blocks || blocks) {
    const asBlocks = (t: string): IRBlock[] => t ? [{ type: "paragraph", text: t, preserveWhitespace: true }] : []
    owner.blocks = [...(owner.blocks ?? asBlocks(owner.text)), ...(blocks ?? asBlocks(text))]
  }
  if (text) owner.text = owner.text ? `${owner.text}\n${text}` : text
}

function cellText(blocks: IRBlock[], includeTables = false): string {
  return blocks.flatMap(block => {
    if (block.type === "table") {
      return includeTables ? block.table?.cells.map(row => row.map(cell =>
        cell.blocks ? cellText(cell.blocks, true) : cell.text).filter(Boolean).join(" / ")).filter(Boolean) ?? [] : []
    }
    const text = block.listMarker ? [block.listMarker, block.text].filter(Boolean).join(" ") : block.text ?? ""
    return block.children ? [text, cellText(block.children, includeTables)] : [text]
  }).join("\n")
}

function cellValue(element: Element): string {
  for (const name of ["string-value", "date-value", "time-value", "boolean-value", "value"]) {
    const value = element.getAttributeNS(OFFICE, name)
    if (value !== null) return literal(value)
  }
  return ""
}

export async function parseOdtDocument(buffer: ArrayBuffer, options?: ParseOptions): Promise<InternalParseResult> {
  const zip = await openPackage(buffer)
  const content = await readXml(zip, "content.xml")
  const body = content?.namespaceURI === OFFICE && content.localName === "document-content" ? child(content, OFFICE, "body") : undefined
  const text = body && child(body, OFFICE, "text")
  if (!content || !text) throw new OdtCorruptError("ODT의 content.xml에 본문이 없습니다")

  const warnings: ParseWarning[] = []
  if (options?.images !== false && text.getElementsByTagNameNS(DRAW, "image").length) {
    warnings.push({ code: "PARTIAL_PARSE", message: "ODT 그림은 추출하지 않습니다." })
  }
  const styles = await readXml(zip, "styles.xml", warnings)
  const meta = await readXml(zip, "meta.xml", warnings)
  const reader = new OdtReader(readListStyles(styles, content), options, readHiddenStyles(styles, content), readScriptStyles(styles, content))
  const blocks = reader.blocks(text)
  if (reader.hiddenTextSkipped) warnings.push({ code: "HIDDEN_TEXT_FILTERED", message: "ODT 숨긴 글(text:display=none) 출력 제외" })
  if (reader.overlappedCells) {
    warnings.push({ code: "TRUNCATED_TABLE", message: `ODT 표 병합 칸이 겹쳐 칸 ${reader.overlappedCells}개의 글을 앞 병합 칸에 잇거나 병합을 줄였습니다` })
  }
  if (reader.truncatedTables) {
    warnings.push({ code: "TRUNCATED_TABLE", message: `ODT 표 ${reader.truncatedTables}개가 표 크기 상한(열 ${MAX_COLS}, 칸 ${MAX_TABLE_CELLS})을 넘어 뒤 행·열을 잘랐습니다` })
  }
  const budgetWarning = tableBudgetWarning(reader.tableBudget)
  if (budgetWarning) warnings.push(budgetWarning)
  const memos = locateMemoBlocks(blocks, reader.memos, warnings)
  const outline: OutlineItem[] = blocks.flatMap(block =>
    block.type === "heading" && block.level !== undefined && block.text ? [{ level: block.level, text: block.text }] : [])
  return {
    blocks,
    markdown: blocksToMarkdown(blocks, { tableFormat: options?.tableFormat }),
    metadata: readMetadata(meta, content.getAttributeNS(OFFICE, "version")),
    outline: outline.length ? outline : undefined,
    warnings: warnings.length ? warnings : undefined,
    ...(memos.length ? { memos } : {}),
  }
}
