import JSZip from "jszip"
import { ODT_MIME_TYPE, readZipMimeType } from "../detect.js"
import { escapeLiteralTags, tidyScriptTags, wrapScript, type ScriptKind } from "../script-tags.js"
import { elementChildren } from "../shared/xml.js"
import { blocksToMarkdown, buildTable, escapeLiteralDollar, flattenStructuredListItems, MAX_COLS, MAX_ROWS, MAX_TABLE_CELLS, newTableCellBudget, noteSuffix, tableBudgetWarning } from "../table/builder.js"
import type { CellContext, DocumentMetadata, InternalParseResult, IRBlock, IRTable, MemoNote, OutlineItem, ParseOptions, ParseWarning } from "../types.js"
import { KordocError, escapeLinkLabel, precheckZipSize, sanitizeHref, unzipLimitBytes } from "../utils.js"
import type { ChartData } from "../shared/chart-xml.js"
import { budgetedChartBlocks } from "../shared/chart-budget.js"
import { mathSpan } from "../math-span.js"
import { locateMemoBlocks } from "../memo-notes.js"
import { MAX_DOC_TEXT } from "../text-budget.js"
import { sanitizePua } from "../table/md-escape.js"
import { symbolChar } from "../docx/symbol-font.js"
import { checkDepth, child, DRAW, integer, literal, NS, OdtCorruptError, OFFICE, packagePath, readXml, STYLE, TABLE, tableRows, TEXT, XLINK, XML } from "./common.js"
import { OdtControls } from "./controls.js"
import { frameAlt, loadPictures, OdtImages } from "./pictures.js"
import { loadObjects, type OdtFormula } from "./objects.js"
import {
  MAX_OUTLINE_LEVEL, numberLabel, orderedLabel, readListStyles, readOutlineNumbering, type ListCounts, type ListLevel, type ListStyles, type OutlineNumbering,
} from "./numbering.js"

const META = NS + "meta:1.0"
const MANIFEST = NS + "manifest:1.0"
const DC = "http://purl.org/dc/elements/1.1/"

const MAX_DECOMPRESS_SIZE = unzipLimitBytes(100 * 1024 * 1024)
const MAX_ZIP_ENTRIES = 10_000
/** 본문 글자 상한: 형식 공통 값(text-budget.ts) */
const MAX_TEXT_LENGTH = MAX_DOC_TEXT
const BLOCK_WRAPPERS = new Set([
  "section", "index-body", "index-title", "table-of-content", "alphabetical-index",
  "illustration-index", "table-index", "object-index", "user-index", "bibliography", "numbered-paragraph",
])
const FO = NS + "xsl-fo-compatible:1.0"

/**
 * 글(text:p·text:list)을 품을 수 있는 ODF 도형: 사각형·선·꺾은선·다각형·정다각형·패스·원·타원·연결선·말풍선·치수선·사용자 정의 도형.
 * 종전엔 custom-shape 만 읽어 나머지 도형 안 글이 경고 없이 사라졌다
 */
const TEXT_SHAPES = new Set([
  "custom-shape", "rect", "line", "polyline", "polygon", "regular-polygon", "path", "circle", "ellipse", "connector", "caption", "measure",
])

export { OdtCorruptError }

/** 되풀이·병합 수. 병합·반복 수는 1 부터(positiveInteger), text:s 의 공백 수는 0 부터(nonNegativeInteger, ODF 1.3 3부 §19.768)라 min 으로 가른다 */
function count(element: Element, ns: string, attr: string, limit: number, min = 1): number {
  const value = element.getAttributeNS(ns, attr)
  if (value === null) return 1
  const parsed = integer(value)
  if (parsed === undefined || parsed < min) throw new OdtCorruptError(`ODT의 ${attr} 값이 올바르지 않습니다`)
  if (parsed > limit) throw new KordocError(`ODT의 ${attr} 크기 초과 (최대 ${limit})`)
  return parsed
}

/** 패키지를 열고 manifest 의 파트별 형식(manifest:media-type)을 함께 돌려준다 */
async function openPackage(buffer: ArrayBuffer): Promise<{ zip: JSZip; mediaTypes: Map<string, string> }> {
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
  const mediaTypes = new Map<string, string>()
  if (manifest?.namespaceURI === MANIFEST && manifest.localName === "manifest") {
    for (const entry of elementChildren(manifest)) {
      if (entry.namespaceURI !== MANIFEST || entry.localName !== "file-entry") continue
      const path = entry.getAttributeNS(MANIFEST, "full-path")
      if ((path === "content.xml" || path === "encrypted-package") && child(entry, MANIFEST, "encryption-data")) {
        throw new KordocError("암호화된 ODT는 지원하지 않습니다")
      }
      const type = entry.getAttributeNS(MANIFEST, "media-type")
      if (path && type) mediaTypes.set(path, type.trim().toLowerCase())
    }
  }
  return { zip, mediaTypes }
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
    description: get(DC, "description") ?? get(DC, "subject"),
    version: version || undefined,
  }
  const keywords = meta ? elementChildren(meta)
    .filter(el => el.namespaceURI === META && el.localName === "keyword")
    .map(el => el.textContent?.trim() ?? "").filter(Boolean) : []
  if (keywords.length) fields.keywords = keywords
  const present = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
  return Object.keys(present).length ? present : undefined
}

/**
 * 숨은 문단 필드(ODF 1.3 3부 §7.7.11)가 이 문단을 숨기는가: 조건이 참인 필드가 있으면 숨기되, 거짓인 필드가 하나라도 있으면 보인다.
 * 조건식은 계산하지 않고 저장된 판정(text:is-hidden, §19.821)을 본다. 각주·메모·글상자 안 필드는 그 안 문단 것이다
 */
function hiddenByField(paragraph: Element, depth = 0): boolean {
  let hidden = false
  const look = (parent: Element, level: number): boolean => {
    checkDepth(level)
    for (const el of elementChildren(parent)) {
      if (el.namespaceURI !== TEXT || el.localName === "note") continue
      if (el.localName === "hidden-paragraph") {
        if (!isHiddenField(el)) return false
        hidden = true
      } else if (!look(el, level + 1)) return false
    }
    return true
  }
  return look(paragraph, depth) && hidden
}

/** 숨은 글·숨은 문단 필드의 저장된 판정(§19.821, boolean). 없으면 조건을 알 수 없어 보이는 것으로 둔다 */
function isHiddenField(field: Element): boolean {
  return field.getAttributeNS(TEXT, "is-hidden")?.trim() === "true"
}

/** 목록 항목 안에서 여는 하위 목록이 물려받는 것. resume 은 글 없는 상위 항목의 첫 하위 목록: 앞 번호를 잇는다. label 은 항목의 첫 글이 제목이면 그 제목이 받을 번호 */
interface OuterList { name: string; level: number; counts: ListCounts; resume: boolean; label?: () => string }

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

/** style:text-position 첫 값: super·sub 또는 기준선에서 올린 비율(음수는 내림). 둘째 값(글자 크기)이 100% 면 첨자가 아니라 자리만 조금 옮긴
 *  보통 글이다: Word 의 글자 위치(w:position)를 LibreOffice 가 "7% 100%" 로 적어, 표 칸 글이 통째로 <sup> 로 나왔다 */
function textPosition(value: string): ScriptKind | null {
  const [head, size] = value.trim().split(/\s+/)
  if (head === "super") return "sup"
  if (head === "sub") return "sub"
  if (parseFloat(size) >= 100) return null
  const shift = parseFloat(head)
  return shift > 0 ? "sup" : shift < 0 ? "sub" : null
}

/** 글자 스타일 이름 → 기호 글꼴 이름(Symbol·Wingdings·Webdings). LibreOffice 는 기호 글자를 그 글꼴을 적은 자동 스타일의 span 에 둔다 */
function readSymbolFonts(...roots: (Element | undefined)[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const root of roots) {
    for (const group of root ? elementChildren(root) : []) {
      if (group.namespaceURI !== OFFICE || !["styles", "automatic-styles"].includes(group.localName)) continue
      for (const el of elementChildren(group)) {
        const props = el.namespaceURI === STYLE && el.localName === "style" ? child(el, STYLE, "text-properties") : undefined
        const font = (props?.getAttributeNS(FO, "font-family") || props?.getAttributeNS(STYLE, "font-name") || "").replace(/^['"]|['"]$/g, "")
        if (/^(?:symbol|wingdings|webdings)/i.test(font)) out.set(el.getAttributeNS(STYLE, "name") ?? "", font)
      }
    }
  }
  return out
}

/** 기호 글꼴 글자(U+F020~F0FF)와 한컴 기호(보조 사용자 영역)를 유니코드로: DOCX·HWPX 와 같은 표를 쓴다. 블록이 preserveWhitespace 라
 *  렌더러의 글 정리(sanitizeText)를 지나지 않아 읽을 수 없는 글자가 그대로 나왔다 */
function symbolGlyphs(text: string, font: string | undefined): string {
  if (!/[\uE000-\uF8FF\uDB80-\uDBFF]/.test(text)) return text
  return sanitizePua(font ? text.replace(/[\uf020-\uf0ff]/g, c => symbolChar(font, c.charCodeAt(0).toString(16))) : text)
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

/** 문단에 그림·개체 프레임(draw:*)·각주·메모 밖 글이 있는가 */
function hasLooseText(paragraph: Element): boolean {
  const stack: Element[] = [paragraph]
  for (let el = stack.pop(); el; el = stack.pop()) {
    for (let node = el.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 3 || node.nodeType === 4) {
        if (node.nodeValue?.trim()) return true
        continue
      }
      if (node.nodeType !== 1) continue
      const inline = node as Element
      if (inline.namespaceURI === DRAW || inline.namespaceURI === OFFICE || (inline.namespaceURI === TEXT && inline.localName === "note")) continue
      stack.push(inline)
    }
  }
  return false
}

class OdtReader {
  private cells = 0
  private chars = 0
  private readingNote = false
  private readingMemo = false
  /** 머리글·바닥글을 읽는 중: 쪽 번호·쪽 수 필드와 그림(로고)은 내지 않는다(DOCX 머리글과 같다) */
  readingChrome = false
  /** 머리글·바닥글에서 뺀 쪽 번호·쪽 수 필드 수: 필드를 뺀 판만 쪽 번호 판으로 본다 */
  chromePageFields = 0
  private readonly listIds = new Map<string, ListCounts>()
  /** 스타일 이름 → 그 스타일의 마지막 목록 번호 (continue-numbering) */
  private readonly lastLists = new Map<string, ListCounts>()
  /** 제목 번호 양식의 수준별 마지막 번호. 글상자 안 제목은 본문과 따로 글상자끼리 세고, 도형 글의 제목은 번호가 없다(undefined). LibreOffice 화면과 같다 */
  private headingCounts: ListCounts | undefined = []
  private readonly boxHeadingCounts: ListCounts = []
  /** 숨긴 글(text:display="none"·숨은 글 필드·스크립트 필드)을 하나라도 내지 않았는가 — 경고용 */
  hiddenTextSkipped = false
  /** 메모(office:annotation), 문서 순서. 본문에는 섞지 않는다 */
  readonly memos: MemoNote[] = []
  /** 병합 칸이 겹쳐 앞 칸에 글을 잇거나 병합을 줄인 칸 수(경고용) */
  overlappedCells = 0
  /** 행·열·문서 칸 상한에서 뒤를 자른 표 수(경고용) */
  truncatedTables = 0
  /** 문서 표 칸 예산(HWP·HWPX 와 같은 claimTableCells): 격자가 칸 수의 64배를 넘는 표는 세우지 않는다 */
  readonly tableBudget = newTableCellBudget()
  /** 글자 스타일 → 기호 글꼴 */
  symbolFonts: Map<string, string> = new Map()
  /** 본문 양식 컨트롤(content.xml 의 office:forms) */
  controls?: OdtControls

  constructor(
    private styles: ListStyles,
    private readonly options?: ParseOptions,
    private hiddenStyles: HiddenStyles = { text: new Map(), paragraph: new Set() },
    private scriptStyles: Map<string, ScriptKind | null> = new Map(),
    private readonly pictures?: OdtImages,
    private readonly charts?: Map<string, ChartData>,
    private readonly formulas?: Map<string, OdtFormula>,
    private readonly outline?: OutlineNumbering,
  ) {}

  /**
   * 목록 밖 제목의 번호(text:outline-style)를 세고 보이는 라벨을 만드는 함수를 돌려준다: DOCX 의 번호 매긴 제목("5.1 개요")과 같은 꼴. 번호는
   * LibreOffice 가 화면에 그릴 뿐 text:h 의 글에는 없어, 종전엔 "제1장 총칙" 이 "총칙" 으로 나왔다. 글 없는 제목도 세되 라벨은 글이 있을 때만 만든다
   * (손상 파일의 1,000자 번호 모양 × 빈 제목 100만 개가 33초였다).
   * 건너뛴 상위 수준은 시작값으로 센 것으로 둔다: 1수준보다 먼저 나온 2수준이 "1.1" 이면 뒤의 1수준은 "2" 다(LibreOffice 화면과 같다)
   */
  private headingLabel(element: Element): (() => string) | undefined {
    const counts = this.headingCounts
    if (!this.outline || !counts || this.readingChrome || this.readingNote || this.readingMemo) return undefined
    if (this.outline.own.has(element.getAttributeNS(TEXT, "style-name") ?? "")) return undefined
    const listHeader = element.getAttributeNS(TEXT, "is-list-header")
    if (listHeader === "true" || listHeader === "1") return undefined
    const level = Math.max(1, integer(element.getAttributeNS(TEXT, "outline-level")) ?? 1)
    if (level > MAX_OUTLINE_LEVEL) return undefined
    const { levels } = this.outline
    const startOf = (at: number): number => { const l = levels.get(at); return l?.type === "ordered" ? l.start : 1 }
    for (let at = 1; at < level; at++) counts[at] ??= startOf(at)
    const restart = element.getAttributeNS(TEXT, "restart-numbering")
    const from = integer(element.getAttributeNS(TEXT, "start-value")) ?? (restart === "true" || restart === "1" ? startOf(level) : undefined)
    counts[level] = from !== undefined && from <= 999_999_999 ? from : (counts[level] ?? startOf(level) - 1) + 1
    counts.length = level + 1
    const style = levels.get(level)
    if (style?.type !== "ordered") return undefined
    const now = counts.slice() // 글상자 안 제목이 또 글상자를 품으면 라벨을 만들기 전에 세기가 바뀐다
    return () => numberLabel(style, level, now, levels)
  }

  /** 머리글·바닥글 읽기(readingChrome). 스타일은 styles.xml 것으로 푼다: content.xml 과 styles.xml 의 자동 스타일은 이름이 같아도 따로다(ODF 1.3 3부 §3.15.3) */
  readChrome(root: Element | undefined, read: () => void): void {
    const saved = [this.styles, this.hiddenStyles, this.scriptStyles, this.symbolFonts] as const
    this.styles = readListStyles(root)
    this.hiddenStyles = readHiddenStyles(root)
    this.scriptStyles = readScriptStyles(root)
    this.symbolFonts = readSymbolFonts(root)
    this.readingChrome = true
    try {
      read()
    } finally {
      [this.styles, this.hiddenStyles, this.scriptStyles, this.symbolFonts] = saved
      this.readingChrome = false
    }
  }

  /** 컨트롤 자리의 글. 머리글·바닥글 컨트롤은 쪽 양식의 제 양식을 가리켜 본문 양식으로 풀지 않는다 */
  private controlText(shape: Element): string {
    return this.readingChrome ? "" : this.controls?.text(shape) ?? ""
  }

  /** 프레임의 첫 대체 표현이 수식 개체면 그 수식. 글상자·표·그림·차트가 먼저면 undefined (drawingBlocks 와 같은 차례) */
  private frameFormula(frame: Element): OdtFormula | undefined {
    if (frame.namespaceURI !== DRAW || frame.localName !== "frame" || !this.formulas?.size) return undefined
    for (const el of elementChildren(frame)) {
      if (el.namespaceURI === TABLE && el.localName === "table") return undefined
      if (el.namespaceURI !== DRAW) continue
      if (el.localName === "text-box" || el.localName === "image") return undefined
      if (el.localName === "object") {
        const path = packagePath(el.getAttributeNS(XLINK, "href") ?? "")
        if (path === undefined) continue
        const formula = this.formulas.get(path)
        if (formula) return formula
        if (this.charts?.has(path)) return undefined
      }
    }
    return undefined
  }

  private countText(length: number, copies: number): void {
    this.chars += length * copies
    if (this.chars > MAX_TEXT_LENGTH) throw new KordocError("ODT 본문 글자 수 크기 초과")
  }

  /** label 은 제목 글 앞에 붙일 번호(headingLabel) */
  private readParagraph(element: Element, depth: number, copies: number, label?: () => string): IRBlock[] {
    if (hiddenByField(element, depth)) {
      if (element.textContent?.trim()) this.hiddenTextSkipped = true
      return []
    }
    const blocks: IRBlock[] = []
    const parts: string[] = []
    const notes: Note[] = []
    const openMemos: OpenMemo[] = []
    // 메모 자리는 이스케이프·링크 표기 전 글로 센다(HWPX 메모의 붙은 글·문단과 같은 꼴). parts 는 "\$"·"[글](주소)" 가 섞여 자리가 어긋났다
    let plain = ""
    let pendingSpace = false
    /** 그림·개체 프레임 밖 글이 있는가(display 수식 판정, 처음 물을 때 센다) */
    let looseText: boolean | undefined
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
      // 제목 번호는 메모의 문단 글에도 넣는다: 문단 글이 블록 글과 같아야 메모가 제 제목을 찾는다
      const shown = joined && headingLevel !== undefined ? label?.() : ""
      const number = shown ? `${shown} ` : ""
      const paragraph = number + plain // 메모마다 새로 이으면 메모 수 × 문단 길이의 메모리가 든다
      for (const open of openMemos) {
        open.memo.paragraph = paragraph
        open.memo.offset = number.length + Math.min(open.start, plain.length)
        open.memo.anchor = plain.slice(open.start, open.end ?? plain.length).trim()
      }
      openMemos.length = 0
      plain = ""
      // span·CDATA 경계에서 나뉜 태그 모양 원문 글자까지 이스케이프한다. 첨자 표지는 그 뒤에 "<" 로(markScript)
      const text = literal(number) + (joined.includes(SCRIPT_LT) ? tidyScriptTags(escapeLiteralTags(joined).replaceAll(SCRIPT_LT, "<")) : escapeLiteralTags(joined))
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
          const bare = symbolGlyphs(value.replace(/^ | $/g, ""), this.symbolFonts.get(el.getAttributeNS(TEXT, "style-name") ?? ""))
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
          // 양식 컨트롤은 놓인 자리의 글로(HWPX 양식 개체와 같다). 칸마다 테두리가 있어 앞뒤 글과 띄운다
          if (inline.localName === "control") {
            const value = this.controlText(inline)
            if (value) {
              pendingSpace = true
              add(escapeLiteralDollar(value), value)
              pendingSpace = true
            }
            continue
          }
          // 수식 개체는 문단 글 안 수식 스팬으로(DOCX 수식과 같다: 인라인 $…$, display 는 $$…$$)
          const formula = this.frameFormula(inline)
          if (formula) {
            // display="block" 은 문단에 다른 글이 없을 때만 $$…$$: LibreOffice 는 글 모드가 아닌 수식에 늘 단다(글 사이 수식도).
            // display 수식은 앞뒤 글과 띄운다(문단 끝에서는 띄우지 않는다)
            const display = formula.display && !(looseText ??= hasLooseText(element))
            if (display) pendingSpace = true
            add(mathSpan(formula.latex, display), formula.latex)
            if (display) pendingSpace = true
            continue
          }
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
            const length = count(inline, TEXT, "c", MAX_TEXT_LENGTH, 0)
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
          case "placeholder":
            // 채울 자리 표지(ODF 1.3 3부 §7.7.2): 글은 "여기에 무엇을 넣나" 안내라 문서 글이 아니다. HWPX·HWP5 미기입 누름틀처럼
            // includeFieldPlaceholders 일 때만 낸다(종전 출력)
            if (this.options?.includeFieldPlaceholders) visit(inline, level + 1, link, false, script)
            break
          case "script":
            // 스크립트 필드(§7.7.9)의 글은 소스 코드다. 화면에도 인쇄에도 나오지 않는다
            if (inline.textContent?.trim()) this.hiddenTextSkipped = true
            break
          case "hidden-text":
            // 숨은 글 필드(§7.7.4): 조건이 참이면 보이지 않는 글
            if (!isHiddenField(inline)) visit(inline, level + 1, link, false, script)
            else if (inline.textContent?.trim()) this.hiddenTextSkipped = true
            break
          case "page-number":
          case "page-count":
            // 머리글·바닥글의 쪽 번호는 저장된 한 쪽의 값이라 문서 글이 아니다
            if (!this.readingChrome) visit(inline, level + 1, link, false, script)
            else this.chromePageFields++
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

  /** 글상자·도형 안 글. headings 는 그 안 제목이 셀 번호(headingCounts) */
  private boxBlocks(element: Element, depth: number, copies: number, headings: ListCounts | undefined): IRBlock[] {
    const outer = this.headingCounts
    this.headingCounts = headings
    const blocks = this.blocks(element, depth, copies)
    this.headingCounts = outer
    return blocks
  }

  private drawingBlocks(element: Element, depth: number, copies: number): IRBlock[] {
    checkDepth(depth)
    if (element.localName === "control") {
      // 문단 밖 컨트롤(쪽에 붙은 것·글상자·그룹 안): 제 문단으로
      const text = literal(this.controlText(element))
      this.countText(text.length, copies)
      return text ? [{ type: "paragraph", text, preserveWhitespace: true }] : []
    }
    if (TEXT_SHAPES.has(element.localName)) {
      const box = element.localName === "custom-shape" && this.outline?.boxShapes.has(element.getAttributeNS(DRAW, "style-name") ?? "")
      return this.boxBlocks(element, depth + 1, copies, box ? this.boxHeadingCounts : undefined)
    }
    if (element.localName === "frame") {
      // ODF 1.4 §10.4.1: frame children are alternative renditions. Read the first supported one.
      for (const el of elementChildren(element)) {
        if (el.namespaceURI === DRAW && el.localName === "text-box") return this.boxBlocks(el, depth + 1, copies, this.boxHeadingCounts)
        // charts 옵션: 차트 개체를 표로. 차트가 아니거나 옵션이 꺼져 있으면 다음 대체 표현(미리보기 그림)을 읽는다
        if (el.namespaceURI === DRAW && el.localName === "object" && (this.charts?.size || this.formulas?.size)) {
          const path = packagePath(el.getAttributeNS(XLINK, "href") ?? "")
          const chart = path === undefined ? undefined : this.charts?.get(path)
          if (chart) return budgetedChartBlocks(chart, this.tableBudget)
          // 문단 밖 수식 프레임(글상자·그룹 안): 수식 문단으로
          const formula = path === undefined ? undefined : this.formulas?.get(path)
          if (formula) {
            const span = mathSpan(formula.latex, formula.display)
            this.countText(span.length, copies)
            return [{ type: "paragraph", text: span, preserveWhitespace: true }]
          }
        }
        // 각주·메모 안 그림은 내지 않는다: 각주·메모는 글로만 붙는다
        if (el.namespaceURI === DRAW && el.localName === "image" && !this.readingNote && !this.readingMemo && !this.readingChrome) {
          const href = el.getAttributeNS(XLINK, "href") ?? ""
          // 주소 대신 그림을 품은 draw:image(office:binary-data)
          const binary = href.trim() ? undefined : child(el, OFFICE, "binary-data")
          const filename = binary ? this.pictures?.embedded(binary) : this.pictures?.name(href)
          if (filename) {
            const alt = this.options?.imageAlt ? frameAlt(element) : null
            return [{ type: "image", text: filename, ...(alt ? { alt } : {}) }]
          }
        }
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

  blocks(parent: Element, depth = 0, copies = 1, outer?: OuterList): IRBlock[] {
    checkDepth(depth)
    const blocks: IRBlock[] = []
    for (const el of elementChildren(parent)) {
      if (el.namespaceURI === TEXT) {
        switch (el.localName) {
          case "h":
          case "p": {
            // 목록 안 제목은 그 목록의 번호를 받는다: 항목의 첫 글일 때만(readList)
            const label = el.localName !== "h" ? undefined : outer ? outer.label : this.headingLabel(el)
            const read = this.readParagraph(el, depth + 1, copies, label)
            if (outer && read.length) outer.label = undefined
            for (const block of read) blocks.push(block)
            break
          }
          case "list":
            for (const item of this.readList(el, depth + 1, copies, outer)) blocks.push(item)
            break
          default:
            // 숨긴 구역(text:display="none")은 숨긴 글과 같이 내지 않는다. condition 은 계산하지 않고 보인 것으로 둔다.
            if (el.localName === "section" && el.getAttributeNS(TEXT, "display") === "none") {
              if (el.textContent?.trim()) this.hiddenTextSkipped = true
            } else if (BLOCK_WRAPPERS.has(el.localName)) {
              for (const block of this.blocks(el, depth + 1, copies, outer)) blocks.push(block)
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

  /**
   * 번호는 LibreOffice 화면대로(무작위 목록 548줄을 LibreOffice 텍스트 변환과 대조): 첫 자식이 목록인 항목은 하위 항목을 담는 껍데기라
   * 세지 않고 표지도 없다. 이어진 목록(continue-numbering·continue-list)이 중간 수준에서 다시 시작할 때 이렇게 저장되는데, 종전엔 그 빈 항목을
   * 번호로 세고 하위 번호를 처음부터 다시 매겨 "다. 관련 조례 / 2. 추진 계획" 이 "2. - 가. 관련 조례 / 3. 추진 계획" 이 됐다
   */
  private readList(element: Element, depth: number, copies: number, outer?: OuterList): IRBlock[] {
    checkDepth(depth)
    const name = element.getAttributeNS(TEXT, "style-name") || (outer?.name ?? "")
    const level = (outer?.level ?? 0) + 1
    const levels = this.styles.get(name) ?? new Map<number, ListLevel>()
    const style = levels.get(level)
    const type = style?.type ?? "unordered"
    const ordered = style?.type === "ordered" ? style : undefined
    const start = ordered?.start ?? 1
    const previous = element.getAttributeNS(TEXT, "continue-list")
    const continued = element.getAttributeNS(TEXT, "continue-numbering")
    const resumed = previous ? this.listIds.get(previous) : continued === "true" || continued === "1" ? outer?.counts ?? this.lastLists.get(name) : undefined
    const counts = resumed ?? outer?.counts ?? []
    if (outer) {
      // 하위 목록은 처음부터 센다. 상위 항목의 글 없이 이어진 목록의 첫 하위 목록만 앞 번호를 잇는다
      if (!resumed && !(outer.resume && continued === null)) counts.length = Math.min(counts.length, level)
      outer.resume = false
    } else this.lastLists.set(name, counts)
    const id = element.getAttributeNS(XML, "id")
    if (id) this.listIds.set(id, counts)
    const result: IRBlock[] = []
    for (const el of elementChildren(element)) {
      if (el.namespaceURI !== TEXT || !["list-item", "list-header"].includes(el.localName)) continue
      const inner: OuterList = { name, level, counts, resume: false }
      if (el.localName === "list-header") {
        for (const block of this.blocks(el, depth + 1, copies, inner)) result.push(block)
        continue
      }

      // 화면 번호를 적은 text:number 와 쪽 나눔 표시는 항목의 글이 아니다: 그 뒤에 목록만 있으면 역시 껍데기
      const head = elementChildren(el).find(c => c.namespaceURI !== TEXT || (c.localName !== "number" && c.localName !== "soft-page-break"))
      if (!head) continue // 빈 항목은 LibreOffice 도 세지 않는다
      const shell = head.namespaceURI === TEXT && head.localName === "list"
      if (shell) {
        counts[level] ??= start
        inner.resume = true
      } else {
        const from = integer(el.getAttributeNS(TEXT, "start-value"))
        counts[level] = from !== undefined && from <= 999_999_999 ? from : (counts[level] ?? start - 1) + 1
        counts.length = level + 1
      }
      const label = ordered && !shell ? orderedLabel(ordered, level, counts, levels) : "-"
      this.countText(label.length + 1, copies)
      // "제1장 총칙"·"1.1 목적"·"2. 작성요령" 처럼 번호 매긴 제목은 DOCX 와 같이 라벨째 제목으로 낸다. "N." 라벨은 목록 항목이 되어
      // 제목이 개요에서 빠지고, 하위 제목이 든 항목은 "2. # 작성요령 ## 2.1. 편집" 한 줄로 이어졌다. 번호는 제목을 읽는 자리에서 붙이고(메모의
      // 문단 글에도 들어간다) 화면 그대로 쓴다: label 은 마크다운 목록이 되게 "1" 에도 점을 붙인 것이다
      let titled = false
      if (ordered && !shell && label) inner.label = () => { titled = true; return numberLabel(ordered, level, counts, levels) }
      const body = this.blocks(el, depth + 1, copies, inner)
      if (titled || (shell && ordered)) { // 글머리표 껍데기는 단계가 보이게 종전대로 빈 항목 아래에 둔다
        for (const block of body) result.push(block)
        continue
      }
      const first = body[0]?.type === "paragraph" ? body.shift() : undefined
      // 체크 상자 글머리표(할 일 목록)는 상자 글자를 항목 글 앞에 남긴다: "- ☑ 한 일" (DOCX·PPTX·PPT 와 같다)
      const box = style?.type === "unordered" && !shell && first?.text ? style.box : ""
      const text = box ? `${box} ${first!.text}` : first?.text ?? ""
      if (box) this.countText(box.length + 1, copies)
      if (text || first?.footnoteText || body.length) {
        if (!label) {
          // 번호 모양이 빈 수준은 번호 없는 문단 — DOCX numFmt="none" 과 같다
          if (first) result.push(first)
          for (const block of body) result.push(block)
        } else if (!ordered || /^\d+\.$/.test(label)) {
          result.push({ ...first, type: "list", listType: type, listMarker: label, text, ...(body.length ? { children: body } : {}) })
        } else {
          // "가."·"①"·"(1)" 같은 라벨은 DOCX 와 같이 글 앞에 붙인 목록으로 낸다
          const labelled = text ? `${literal(label)} ${text}` : literal(label)
          result.push({ ...first, type: "list", listType: "unordered", listMarker: "-", text: labelled, ...(body.length ? { children: body } : {}) })
        }
      }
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
        const structures = flattenStructuredListItems(blocks).some(block => block.type === "table" || block.type === "heading" || block.type === "image" || block.footnoteText) ? blocks : undefined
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
    // 그림 파일 이름은 칸·각주·메모 글이 아니다. 칸 안 그림은 칸 블록으로 낸다
    if (block.type === "image") return []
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

/** 머리글·바닥글 요소 (ODF 1.3 §16.10~16.15): 첫 쪽 판, 기본(오른쪽) 판, 왼쪽 판 차례 */
const CHROME_KINDS = { header: ["header-first", "header", "header-left"], footer: ["footer-first", "footer", "footer-left"] } as const

/**
 * 머리글·바닥글: styles.xml 쪽 양식(style:master-page)의 style:header·footer(첫 쪽·왼쪽 판 포함) 글을 문서당 한 번 낸다.
 * DOCX·HWPX 머리말 정책과 같다(머리글은 본문 앞, 바닥글은 본문 뒤, 같은 글은 한 번, 제목 문단은 일반 문단, 그림은 내지 않음).
 * 쓰는 쪽 양식만 본다: 첫 쪽 양식(master-styles 의 첫째)과 문단·표 양식의 style:master-page-name 이 가리키는 것.
 * style:display="false" 인 판은 보이지 않아 건너뛰고, 쪽 번호·쪽 수 필드를 빼고 나니 글자가 없는 판도 뺀다(DOCX 와 같은 판정).
 * 왼쪽·가운데·오른쪽 칸(style:region-*)은 그 차례대로 읽는다. 스타일은 styles.xml 것으로 푼다(readChrome)
 */
function chromeBlocks(reader: OdtReader, styles: Element | undefined, content: Element, kind: "header" | "footer"): IRBlock[] {
  const masters = styles?.namespaceURI === OFFICE ? child(styles, OFFICE, "master-styles") : undefined
  const pages = masters ? elementChildren(masters).filter(el => el.namespaceURI === STYLE && el.localName === "master-page") : []
  if (!pages.length) return []
  const used = new Set<string>()
  for (const root of [content, styles]) {
    if (root?.namespaceURI !== OFFICE) continue
    for (const group of elementChildren(root)) {
      if (group.namespaceURI !== OFFICE || !["styles", "automatic-styles"].includes(group.localName)) continue
      for (const el of elementChildren(group)) {
        const name = el.namespaceURI === STYLE && el.localName === "style" ? el.getAttributeNS(STYLE, "master-page-name") : null
        if (name) used.add(name)
      }
    }
  }
  const out: IRBlock[] = []
  const seen = new Set<string>()
  reader.readChrome(styles, () => {
    for (const [i, page] of pages.entries()) {
      if (i > 0 && !used.has(page.getAttributeNS(STYLE, "name") ?? "")) continue
      for (const name of CHROME_KINDS[kind]) {
        const part = child(page, STYLE, name)
        if (!part || part.getAttributeNS(STYLE, "display") === "false") continue
        const regions = elementChildren(part).filter(el => el.namespaceURI === STYLE && el.localName.startsWith("region-"))
        const fields = reader.chromePageFields
        const found = (regions.length ? regions : [part]).flatMap(el => reader.blocks(el))
          .map(b => (b.type === "heading" ? { type: "paragraph" as const, text: b.text, preserveWhitespace: true } : b))
        // 쪽 번호 판: 필드를 뺀 판에 글자가 없으면("- 3 -" → "- -") 통째로 뺀다. 필드가 없는 판은 숫자 글("2026-0417")도 낸다(DOCX 와 같다)
        if (reader.chromePageFields > fields && !found.some(b => /\p{L}/u.test(b.text ?? "") || b.table)) continue
        for (const b of found) {
          const key = b.table ? JSON.stringify(b.table.cells.map(r => r.map(c => c.text))) : b.text ?? ""
          if (seen.has(key)) continue
          seen.add(key)
          out.push(b)
        }
      }
    }
  })
  return out
}

export async function parseOdtDocument(buffer: ArrayBuffer, options?: ParseOptions): Promise<InternalParseResult> {
  const { zip, mediaTypes } = await openPackage(buffer)
  const content = await readXml(zip, "content.xml")
  const body = content?.namespaceURI === OFFICE && content.localName === "document-content" ? child(content, OFFICE, "body") : undefined
  const text = body && child(body, OFFICE, "text")
  if (!content || !text) throw new OdtCorruptError("ODT의 content.xml에 본문이 없습니다")

  const warnings: ParseWarning[] = []
  // QR(qrCodes)은 images: false 여도 그림을 읽는다: 바이트는 parse() 가 뗀다 (DOCX 와 같다)
  const readImages = options?.images !== false || !!options?.qrCodes
  const pictures = new OdtImages(await loadPictures(zip, text, mediaTypes, readImages), warnings, readImages)
  const styles = await readXml(zip, "styles.xml", warnings)
  const meta = await readXml(zip, "meta.xml", warnings)
  // 차트는 charts 옵션을 켰을 때만. 원본 표 구조 모드(layoutTables "keep")는 내지 않는다(DOCX 와 같다). 수식은 늘 읽는다
  const { charts, formulas } = await loadObjects(zip, text, !!options?.charts && options.layoutTables !== "keep", warnings)
  const reader = new OdtReader(readListStyles(styles, content), options, readHiddenStyles(styles, content), readScriptStyles(styles, content), pictures, charts, formulas, readOutlineNumbering(styles, content))
  reader.symbolFonts = readSymbolFonts(styles, content)
  reader.controls = new OdtControls(text)
  const blocks = reader.blocks(text)
  // 머리글은 본문 뒤에 읽는다: 목록 번호 상태(이어지는 번호)를 본문보다 먼저 바꾸지 않게
  const header = chromeBlocks(reader, styles, content, "header")
  const footer = chromeBlocks(reader, styles, content, "footer")
  // 펼침 인자로 넘기지 않는다(머리글 표 칸 글 문단이 많을 수 있다)
  if (header.length) { const body = blocks.splice(0); for (const b of header) blocks.push(b); for (const b of body) blocks.push(b) }
  for (const b of footer) blocks.push(b)
  if (reader.hiddenTextSkipped) warnings.push({ code: "HIDDEN_TEXT_FILTERED", message: "ODT 숨긴 글(text:display=none·숨은 글과 숨은 문단 필드·스크립트 필드) 출력 제외" })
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
    images: pictures.images.length ? pictures.images : undefined,
    ...(memos.length ? { memos } : {}),
  }
}
