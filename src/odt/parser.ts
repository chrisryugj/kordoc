import JSZip from "jszip"
import { ODT_MIME_TYPE, readZipMimeType } from "../detect.js"
import { formatNumber, type NumFmt } from "../hwp5/numbering.js"
import {
  digitByDigit, HANGUL_DIGITS, HANJA_DIGITS, nativeKoreanNumber, tableOrDigits, GAPEUL_HANJA, ZODIAC_HANJA,
} from "../shared/numbering.js"
import { readZipEntry, ZipBombError } from "../hwpx/parser-shared.js"
import { escapeLiteralTags, tidyScriptTags, wrapScript, type ScriptKind } from "../script-tags.js"
import { depthCutWarning, elementChildren, MAX_XML_DEPTH } from "../shared/xml.js"
import { blocksToMarkdown, buildTable, escapeLiteralDollar, flattenStructuredListItems, MAX_COLS, MAX_ROWS, MAX_TABLE_CELLS, newTableCellBudget, noteSuffix, tableBudgetWarning } from "../table/builder.js"
import type { CellContext, DocumentMetadata, ExtractedImage, InternalParseResult, IRBlock, IRTable, MemoNote, OutlineItem, ParseOptions, ParseWarning } from "../types.js"
import { KordocError, escapeLinkLabel, isScriptedSvg, partExtension, precheckZipSize, sanitizeHref, stripDtd, unzipLimitBytes } from "../utils.js"
import { detectImageMime } from "../hwp5/images.js"
import { cleanImageAlt } from "../shared/image-alt.js"
import { fmtNum, MAX_CHART_POINTS, MAX_CHART_SERIES, type ChartData } from "../shared/chart-xml.js"
import { budgetedChartBlocks } from "../shared/chart-budget.js"
import { isMathmlRoot, mathmlToLatex } from "../shared/mathml.js"
import { mathSpan } from "../math-span.js"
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
const SVG = NS + "svg-compatible:1.0"
const CHART = NS + "chart:1.0"
const LOEXT = "urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"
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

// ─── 그림 ────────────────────────────────────────

/** 그림 확장자 → MIME (DOCX 그림 표와 같은 형식에 WebP) */
const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", wmf: "image/wmf", emf: "image/emf",
  tif: "image/tiff", tiff: "image/tiff", svg: "image/svg+xml", webp: "image/webp",
}
/** manifest:media-type → MIME. 확장자 없는 그림 파트를 형식으로 가린다 */
const IMAGE_MIME_BY_TYPE: Record<string, string> = {
  "image/png": "image/png", "image/jpeg": "image/jpeg", "image/gif": "image/gif", "image/bmp": "image/bmp",
  "image/wmf": "image/wmf", "image/x-wmf": "image/wmf", "image/emf": "image/emf", "image/x-emf": "image/emf",
  "image/tiff": "image/tiff", "image/svg+xml": "image/svg+xml", "image/webp": "image/webp",
}
const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/bmp": "bmp", "image/wmf": "wmf", "image/emf": "emf",
  "image/tiff": "tif", "image/svg+xml": "svg", "image/webp": "webp",
}

/**
 * draw:image 의 xlink:href 가 가리키는 패키지 안 파트 경로. ODF 1.3 Part 3 §3.5: 패키지 안 파트는 패키지 뿌리에서 본 상대 IRI 다.
 * 바깥 주소(스킴이 있는 IRI)·절대 경로·패키지 밖(뿌리 위 "..")은 undefined: 내려받거나 디스크에서 읽지 않는다
 */
function packagePath(href: string): string | undefined {
  let path: string
  try { path = decodeURIComponent(href.trim()) } catch { return undefined }
  if (!path || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/") || path.startsWith("\\")) return undefined
  const out: string[] = []
  for (const seg of path.split("/")) {
    if (seg === "..") {
      if (!out.length) return undefined
      out.pop()
    } else if (seg && seg !== ".") out.push(seg)
  }
  return out.length ? out.join("/") : undefined
}

/** 미리 푼 그림 파트. error 가 있으면 쓸 수 없는 파트(없음·그림 아님·풀기 실패)이고 그 까닭이다 */
interface OdtPicture { mimeType: string; ext: string; data?: Uint8Array; error?: string }

/**
 * 본문의 draw:image 가 가리키는 패키지 안 그림을 경로마다 한 번씩 푼다. 읽는 쪽(OdtReader)이 동기라 미리 풀어 두고,
 * 번호는 읽는 쪽이 실제로 고른 차례대로 매긴다(OdtImages). readBytes 가 false(images: false)면 바이트는 풀지 않고
 * 확장자·manifest 형식으로만 그림인지 가린다
 */
async function loadPictures(zip: JSZip, text: Element, mediaTypes: Map<string, string>, readBytes: boolean): Promise<Map<string, OdtPicture>> {
  const pictures = new Map<string, OdtPicture>()
  const refs = text.getElementsByTagNameNS(DRAW, "image")
  for (let i = 0; i < refs.length; i++) {
    const path = packagePath(refs[i].getAttributeNS(XLINK, "href") ?? "")
    if (!path || pictures.has(path)) continue
    const file = zip.file(path)
    if (!file) {
      pictures.set(path, { mimeType: "", ext: "", error: "패키지에 파트가 없음" })
      continue
    }
    const pathExt = partExtension(path)
    let mimeType: string | undefined = IMAGE_MIME_BY_EXT[pathExt] ?? IMAGE_MIME_BY_TYPE[mediaTypes.get(path) ?? ""]
    let data: Uint8Array | undefined
    // 확장자·manifest 로 형식을 모르면 images: false 여도 바이트로 가린다: 자리 표시(번호·확장자)가 images: true 와 같아야 한다
    if (readBytes || !mimeType) {
      try {
        data = await readZipEntry(file, "uint8array")
      } catch (err) {
        pictures.set(path, { mimeType: "", ext: "", error: `풀기 실패: ${err instanceof Error ? err.message : String(err)}` })
        continue
      }
      mimeType ??= detectImageMime(data) ?? undefined
    }
    pictures.set(path, toPicture(mimeType, pathExt, data, readBytes))
  }
  return pictures
}

/** 가린 형식·바이트 → 그림. keep 이 false(images: false)면 바이트는 담지 않는다 */
function toPicture(mimeType: string | undefined, pathExt: string, data: Uint8Array | undefined, keep: boolean): OdtPicture {
  // 그림이 아닌 파트: LibreOffice 가 개체(차트 등) 미리보기로 넣는 ObjectReplacements 의 메타파일 등
  if (!mimeType) return { mimeType: "", ext: "", error: "그림 형식을 알 수 없음" }
  const ext = IMAGE_MIME_BY_EXT[pathExt] === mimeType ? pathExt : EXT_BY_MIME[mimeType] ?? "bin"
  // 스크립트·이벤트 속성이 든 SVG 는 그림으로 내지 않는다(DOCX·HWPX 와 같다): 이름도 .bin
  if (data && mimeType === "image/svg+xml" && isScriptedSvg(data)) return { mimeType: "application/octet-stream", ext: "bin", data: keep ? data : undefined }
  return { mimeType, ext, data: keep ? data : undefined }
}

/**
 * 그림 프레임의 설명(imageAlt). ODF 의 svg:desc 는 접근성용 설명 글, svg:title 은 짧은 이름이다(둘 다 프레임의 자식).
 * 설명을 먼저, 없으면 제목을 쓴다. 다른 형식과 같이 cleanImageAlt 로 경로·파일 이름·자동 이름을 뺀다
 */
function frameAlt(frame: Element): string | null {
  for (const local of ["desc", "title"]) {
    const alt = cleanImageAlt(child(frame, SVG, local)?.textContent)
    // 리터럴 $·첨자 태그 모양 글자는 본문 글처럼(DOCX·PPTX 그림 설명과 같다)
    if (alt) return literal(alt)
  }
  return null
}

/** 읽는 쪽이 고른 그림에 파일 이름(image_001.png)을 매기고 결과 images 를 모은다. 쓸 수 없는 그림은 번호를 차지하지 않는다 */
class OdtImages {
  readonly images: ExtractedImage[] = []
  private readonly names = new Map<string, string>()
  private readonly warned = new Set<string>()
  private count = 0

  constructor(private readonly pictures: Map<string, OdtPicture>, private readonly warnings: ParseWarning[], private readonly readBytes: boolean) {}

  private warn(key: string, message: string): void {
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.warnings.push({ code: "SKIPPED_IMAGE", message })
  }

  private assign(picture: OdtPicture, source: string): string {
    const filename = `image_${String(++this.count).padStart(3, "0")}.${picture.ext}`
    if (picture.data) this.images.push({ filename, data: picture.data, mimeType: picture.mimeType, source })
    return filename
  }

  /**
   * 패키지 파트 대신 draw:image 가 품은 office:binary-data(base64, ODF 1.3 §10.4.4)의 파일 이름. 그림마다 따로 번호를 매긴다.
   * 글은 이미 content.xml 안에 있어 images: false 여도 풀어서 형식을 가린다
   */
  embedded(binary: Element): string | undefined {
    const data = new Uint8Array(Buffer.from((binary.textContent ?? "").replace(/\s+/g, ""), "base64"))
    const picture = toPicture(data.length ? detectImageMime(data) ?? undefined : undefined, "", data, this.readBytes)
    if (picture.error !== undefined) {
      this.warn("office:binary-data", `ODT 그림을 읽지 못함 (office:binary-data): ${picture.error}`)
      return undefined
    }
    return this.assign(picture, "office:binary-data")
  }

  /** href 가 가리키는 그림의 파일 이름. 쓸 수 없으면 경고를 한 번 남기고 undefined (프레임은 다음 대체 표현을 읽는다) */
  name(href: string): string | undefined {
    const path = packagePath(href)
    const picture = path === undefined ? undefined : this.pictures.get(path)
    if (!path || !picture || picture.error !== undefined) {
      const why = path ? picture?.error ?? "패키지에 파트가 없음" : "패키지 밖 그림(링크)은 읽지 않음"
      this.warn(path ?? href, `ODT 그림을 읽지 못함 (${path ?? "링크"}): ${why}`)
      return undefined
    }
    const known = this.names.get(path)
    if (known) return known
    const filename = this.assign(picture, path)
    this.names.set(path, filename)
    return filename
  }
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

/** display 는 함께 보이는 수준 수(text:display-levels, "1.2.1" 은 3), pattern 은 LibreOffice 확장 모양(loext:num-list-format "제%1%장 제%2%절") */
type ListLevel = { type: "ordered"; start: number; format: OdtNumFmt | "none"; prefix: string; suffix: string; display: number; pattern: string | null } | { type: "unordered" }
type OrderedLevel = Extract<ListLevel, { type: "ordered" }>
/** 한 목록의 수준(1부터)별 마지막 번호. 상위 번호가 새로 나오면 그 아래는 비운다 */
type ListCounts = (number | undefined)[]
/** 목록 항목 안에서 여는 하위 목록이 물려받는 것. resume 은 글 없는 상위 항목의 첫 하위 목록: 앞 번호를 잇는다 */
interface OuterList { name: string; level: number; counts: ListCounts; resume: boolean }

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
 * style:num-format 값 "甲, 乙, 丙, ..."(천간)·"子, 丑, 寅, ..."(지지). 표(10·12자)를 넘는 번호는
 * 다른 표 형식(fromTable)처럼 아라비아 숫자로 낸다(되풀이하지 않는다)
 */
const STEM_BRANCH_TABLES = { tianGan: GAPEUL_HANJA, diZi: ZODIAC_HANJA } as const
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
    case "diZi": return tableOrDigits(n, STEM_BRANCH_TABLES[format])
    default: return formatNumber(n, format)
  }
}

/**
 * 문서에 보이는 번호 라벨: 앞뒤 글(style:num-prefix·num-suffix)과 번호 글꼴, 상위 수준 번호(1.2.1). 아라비아 숫자뿐이면
 * 마크다운 순서 목록이 되도록 "N." 로 낸다. 번호 모양이 빈 수준은 "" (번호 없는 문단)이고 하위 라벨의 상위 자리에서도 뺀다.
 */
function orderedLabel(style: OrderedLevel, level: number, counts: ListCounts, levels: Map<number, ListLevel>): string {
  if (style.format === "none") return ""
  const number = (at: number): string => {
    const l = levels.get(at)
    return l?.type === "ordered" && l.format !== "none" ? formatOdtNumber(Math.min(counts[at] ?? l.start, 999_999_999), l.format) : ""
  }
  const first = Math.max(1, level - style.display + 1)
  const label = (style.pattern?.replace(/%(\d{1,2})%/g, (_, at: string) => number(Number(at)))
    ?? style.prefix + Array.from({ length: level - first + 1 }, (_, k) => number(first + k)).filter(Boolean).join(".") + style.suffix).trim()
  return style.format === "digit" && /^\d+$/.test(label) ? `${label}.` : label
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
              display: Math.min(level, integer(el.getAttributeNS(TEXT, "display-levels")) || 1),
              pattern: el.getAttributeNS(LOEXT, "num-list-format"),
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

// ─── 차트 ────────────────────────────────────────

/** chart:class 값 → 캡션 종류 이름(DrawingML 차트 표와 같은 낱말) */
const CHART_KIND_LABEL: Record<string, string> = {
  bar: "막대형", line: "꺾은선형", area: "영역형", circle: "원형", ring: "도넛형", scatter: "분산형",
  radar: "방사형", "filled-radar": "방사형", bubble: "거품형", stock: "주식형", surface: "표면형",
}
/** DrawingML 에 3차원 꼴이 있는 종류(bar3DChart·line3DChart·pie3DChart·area3DChart·surface3DChart) */
const THREE_D_KINDS = new Set(["bar", "line", "circle", "area", "surface"])

/** 그림 영역(chart:plot-area)의 chart:style-name 이 가리키는 자동 스타일의 style:chart-properties */
function plotProperties(root: Element, plot: Element): Element | undefined {
  const name = plot.getAttributeNS(CHART, "style-name")
  const styles = name ? child(root, OFFICE, "automatic-styles") : undefined
  if (!styles) return undefined
  for (const style of elementChildren(styles)) {
    if (style.namespaceURI === STYLE && style.localName === "style" && style.getAttributeNS(STYLE, "name") === name) return child(style, STYLE, "chart-properties")
  }
  return undefined
}

/** 칸 주소 끝 하나: 표 이름(따옴표 이름 가능, 생략 가능) + "." + 열 글자 + 행 번호 ($ 는 무시). ODF 1.3 스키마의 cellAddress 꼴 */
const CELL_END = String.raw`\$?(?:[^.' ]+|'(?:[^']|'')+')?\.\$?([A-Z]+)\$?(\d+)`
const CELL_RANGE_RE = new RegExp(`^${CELL_END}(?::${CELL_END})?$`)

function columnIndex(letters: string): number {
  let n = 0
  for (const ch of letters) n = n * 26 + ch.charCodeAt(0) - 64
  return n - 1
}

/**
 * 칸 범위 목록(공백으로 나눈 cellRangeAddress) → 칸 자리들. 차트 자체 표 하나만 읽으므로 표 이름은 보지 않는다.
 * 2차원 범위는 행 순서로 펼치고, 전체를 점 상한(MAX_CHART_POINTS)에서 멈춘다. 꼴이 다른 주소(열·행 전체)는 버린다
 */
function rangeCells(list: string | null): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const range of (list ?? "").trim().split(/\s+/)) {
    const m = CELL_RANGE_RE.exec(range)
    if (!m) continue
    const c1 = columnIndex(m[1]), r1 = Number(m[2]) - 1
    const c2 = m[3] ? columnIndex(m[3]) : c1, r2 = m[4] ? Number(m[4]) - 1 : r1
    for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
      for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
        if (out.length >= MAX_CHART_POINTS) return out
        out.push([r, c])
      }
    }
  }
  return out
}

/** 차트 자체 표(table:table) → 칸 글 격자. 반복 행·칸은 점·계열 상한까지만 펼친다 */
function chartGrid(table: Element): string[][] {
  const grid: string[][] = []
  const maxRows = MAX_CHART_POINTS + 1, maxCols = MAX_CHART_SERIES + 1
  for (const row of tableRows(table, 0)) {
    if (grid.length >= maxRows) break
    const cells: string[] = []
    for (const cell of elementChildren(row)) {
      if (cell.namespaceURI !== TABLE || (cell.localName !== "table-cell" && cell.localName !== "covered-table-cell")) continue
      const type = cell.getAttributeNS(OFFICE, "value-type")
      const number = type === "float" || type === "percentage" || type === "currency" ? cell.getAttributeNS(OFFICE, "value") : null
      const text = number !== null ? fmtNum(number.trim()) : elementChildren(cell)
        .filter(el => el.namespaceURI === TEXT && el.localName === "p").map(el => el.textContent ?? "").join(" ").replace(/\s+/g, " ").trim()
      const repeat = Math.min(integer(cell.getAttributeNS(TABLE, "number-columns-repeated")) ?? 1, maxCols - cells.length)
      for (let i = 0; i < repeat; i++) cells.push(text)
      if (cells.length >= maxCols) break
    }
    const repeat = Math.min(integer(row.getAttributeNS(TABLE, "number-rows-repeated")) ?? 1, maxRows - grid.length)
    for (let i = 0; i < repeat; i++) grid.push(cells)
  }
  return grid
}

/**
 * 차트 개체(Object N/content.xml 의 office:chart)를 차트 표 자료로. 값은 차트가 품은 자체 표(local-table)에서, 계열마다
 * chart:values-cell-range-address(값)·chart:label-cell-address(이름), 항목은 축의 chart:categories(분산형은 첫 계열의 chart:domain)
 * 범위로 찾는다. 범위가 하나도 없으면 첫 행을 계열 이름, 첫 열을 항목으로 본다. 계열이 없으면 null
 */
function readOdfChart(root: Element, warnings: ParseWarning[]): ChartData | null {
  const body = root.namespaceURI === OFFICE && root.localName === "document-content" ? child(root, OFFICE, "body") : undefined
  const office = body && child(body, OFFICE, "chart")
  const chart = office && child(office, CHART, "chart")
  // 값은 자체 표에만 있다. 자체 표가 없는 차트(바깥 표를 가리키는 범위만 든 차트)는 빈 칸 표 대신 다음 대체 표현(미리보기)으로
  const table = chart && child(chart, TABLE, "table")
  if (!chart || !table) return null
  const grid = chartGrid(table)
  const at = ([r, c]: [number, number]): string => grid[r]?.[c] ?? ""
  const plot = child(chart, CHART, "plot-area")
  // 그림 영역 스타일의 chart:vertical(막대가 가로)·chart:three-dimensional: DrawingML 차트와 같은 "세로 막대형"·"3차원 원형" 낱말로
  const props = plot && plotProperties(root, plot)
  const vertical = props?.getAttributeNS(CHART, "vertical") === "true"
  const threeD = props?.getAttributeNS(CHART, "three-dimensional") === "true"
  const kindOf = (el: Element): string | undefined => {
    const value = el.getAttributeNS(CHART, "class")?.replace(/^chart:/, "")
    if (!value) return undefined
    const label = (threeD && THREE_D_KINDS.has(value) ? "3차원 " : "") + (CHART_KIND_LABEL[value] ?? value)
    return value === "bar" ? `${vertical ? "가로" : "세로"} ${label}` : label
  }
  const kinds: string[] = []
  const chartKind = kindOf(chart)
  if (chartKind) kinds.push(chartKind)
  let categories: string[] = []
  const series: ChartData["series"] = []
  let cut = 0
  if (plot) {
    for (const axis of elementChildren(plot)) {
      if (axis.namespaceURI !== CHART || axis.localName !== "axis" || categories.length) continue
      const cats = child(axis, CHART, "categories")
      if (cats) categories = rangeCells(cats.getAttributeNS(TABLE, "cell-range-address")).map(at)
    }
    for (const ser of elementChildren(plot)) {
      if (ser.namespaceURI !== CHART || ser.localName !== "series") continue
      const address = ser.getAttributeNS(CHART, "values-cell-range-address")
      // 상한 밖 계열은 범위를 펼치지 않고 세기만 한다: 펼치면 계열 수 × 점 상한을 훑는다(DrawingML 차트도 상한부터 본다)
      if (series.length >= MAX_CHART_SERIES) {
        if ((address ?? "").trim().split(/\s+/).some(range => CELL_RANGE_RE.test(range))) cut++
        continue
      }
      const values = rangeCells(address)
      if (!values.length) continue
      const kind = kindOf(ser)
      if (kind && !kinds.includes(kind)) kinds.push(kind)
      if (!categories.length) {
        const domain = child(ser, CHART, "domain")
        if (domain) categories = rangeCells(domain.getAttributeNS(TABLE, "cell-range-address")).map(at)
      }
      const name = rangeCells(ser.getAttributeNS(CHART, "label-cell-address")).map(at).filter(Boolean).join(" ")
      series.push({ name: name || `계열 ${series.length + 1}`, values: values.map(at) })
    }
  }
  // 범위가 없는 차트: 자체 표의 첫 행이 계열 이름, 첫 열이 항목
  if (!series.length && grid.length > 1) {
    const width = grid.reduce((m, row) => Math.max(m, row.length), 0)
    categories = grid.slice(1).map(row => row[0] ?? "")
    for (let c = 1; c < width; c++) {
      if (series.length >= MAX_CHART_SERIES) { cut++; continue }
      series.push({ name: grid[0][c] || `계열 ${series.length + 1}`, values: grid.slice(1).map(row => row[c] ?? "") })
    }
  }
  if (cut) warnings.push({ code: "TRUNCATED_TABLE", message: `차트 계열 ${series.length + cut}개 가운데 앞 ${series.length}개만 표로 냈습니다(차트 표 열 상한 ${MAX_COLS})` })
  if (!series.length) return null
  const titleEl = child(chart, CHART, "title")
  const title = titleEl ? elementChildren(titleEl).filter(el => el.namespaceURI === TEXT && el.localName === "p")
    .map(el => (el.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).join(" ") : ""
  // 차트 글의 리터럴 $·태그 모양 글자는 본문 글처럼(DrawingML 차트 표와 같다)
  return { title: title ? literal(title) : undefined, kinds, categories: categories.map(literal), series: series.map(s => ({ name: literal(s.name), values: s.values.map(literal) })) }
}

/** 수식 개체의 LaTeX 와 display(display="block") */
interface OdtFormula { latex: string; display: boolean }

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

/**
 * 본문 draw:object 가 가리키는 개체(Object N/content.xml)를 경로마다 한 번 읽어 차트와 수식으로 나눈다.
 * 수식(MathML math 뿌리)은 늘 읽고, 차트(office:chart)는 withCharts(charts 옵션)일 때만 담는다. 그 밖 개체는 담지 않는다
 */
async function loadObjects(zip: JSZip, text: Element, withCharts: boolean, warnings: ParseWarning[]): Promise<{ charts: Map<string, ChartData>; formulas: Map<string, OdtFormula> }> {
  const charts = new Map<string, ChartData>()
  const formulas = new Map<string, OdtFormula>()
  const seen = new Set<string>()
  const refs = text.getElementsByTagNameNS(DRAW, "object")
  for (let i = 0; i < refs.length; i++) {
    const path = packagePath(refs[i].getAttributeNS(XLINK, "href") ?? "")
    if (!path || seen.has(path)) continue
    seen.add(path)
    const root = await readXml(zip, `${path}/content.xml`, warnings)
    if (!root) continue
    if (isMathmlRoot(root)) {
      const formula = mathmlToLatex(root)
      depthCutWarning(root, `ODT ${path}/content.xml`, warnings)
      if (formula.latex) formulas.set(path, formula)
    } else if (withCharts) {
      const chart = readOdfChart(root, warnings)
      if (chart) charts.set(path, chart)
    }
  }
  return { charts, formulas }
}

class OdtReader {
  private cells = 0
  private chars = 0
  private readingNote = false
  private readingMemo = false
  private readonly listIds = new Map<string, ListCounts>()
  /** 스타일 이름 → 그 스타일의 마지막 목록 번호 (continue-numbering) */
  private readonly lastLists = new Map<string, ListCounts>()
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
    private readonly pictures?: OdtImages,
    private readonly charts?: Map<string, ChartData>,
    private readonly formulas?: Map<string, OdtFormula>,
  ) {}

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

  private readParagraph(element: Element, depth: number, copies: number): IRBlock[] {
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
        if (el.namespaceURI === DRAW && el.localName === "image" && !this.readingNote && !this.readingMemo) {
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
          case "p":
            for (const block of this.readParagraph(el, depth + 1, copies)) blocks.push(block)
            break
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
      const body = this.blocks(el, depth + 1, copies, inner)
      if (shell && ordered) { // 글머리표 껍데기는 단계가 보이게 종전대로 빈 항목 아래에 둔다
        for (const block of body) result.push(block)
        continue
      }
      const first = body[0]?.type === "paragraph" ? body.shift() : undefined
      const text = first?.text ?? ""
      if (text || first?.footnoteText || body.length) {
        if (!label) {
          // 번호 모양이 빈 수준은 번호 없는 문단 — DOCX numFmt="none" 과 같다
          if (first) result.push(first)
          for (const block of body) result.push(block)
        } else if (!ordered || /^\d+\.$/.test(label)) {
          result.push({ ...first, type: "list", listType: type, listMarker: label, text, ...(body.length ? { children: body } : {}) })
        } else if (!first && body[0]?.type === "heading") {
          // "제1장 총칙"·"1.1 목적" 처럼 번호 매긴 제목은 DOCX 와 같이 라벨째 제목으로 낸다
          body[0].text = `${literal(label)} ${body[0].text}`
          for (const block of body) result.push(block)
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
  const reader = new OdtReader(readListStyles(styles, content), options, readHiddenStyles(styles, content), readScriptStyles(styles, content), pictures, charts, formulas)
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
    images: pictures.images.length ? pictures.images : undefined,
    ...(memos.length ? { memos } : {}),
  }
}
