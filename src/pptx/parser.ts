/**
 * PPTX (Office Open XML Presentation) 파서
 *
 * ZIP + XML 구조를 jszip + XML 파서(src/xml/dom)로 파싱하여 IRBlock[]로 변환.
 * 슬라이드 1장 = 1쪽(pageNumber, presentation.xml 의 p:sldIdLst 순서).
 * p:sp → heading(제목 개체 틀)/list(본문 개체 틀·글머리표)/paragraph, a:tbl → table, p:pic → image,
 * 발표자 노트 → 인용(quote) 문단. 구역(p14:sectionLst) 이름 → 그 구역 첫 슬라이드 앞 1단 제목(슬라이드가 든 구역이 둘 이상일 때만). 쪽 번호·날짜·바닥글 개체 틀은 내용이 아니라 버린다.
 */

import type JSZip from "jszip"
import { DOMParser, warnInto } from "../xml/dom.js"
import type {
  CellContext, IRBlock, DocumentMetadata, InternalParseResult,
  ParseOptions, ParseWarning, ExtractedImage, MemoNote,
} from "../types.js"
import { KordocError, partExtension, precheckZipSize, unzipLimitBytes, stripDtd, sanitizeHref, escapeLinkLabel, isScriptedSvg } from "../utils.js"
import { parsePageRange } from "../page-range.js"
import { blocksToMarkdown, buildTable, escapeLiteralDollar, newTableCellBudget, refusedTableParagraphs, sanitizePua, tableBudgetWarning, type TableCellBudget } from "../table/builder.js"
import { escapeLiteralTags, tidyScriptTags, wrapScript } from "../script-tags.js"
import { detectImageMime } from "../hwp5/images.js"
import { localName, findChildByLocalName, childrenByLocalName, elementChildren, rawTextContent, MAX_XML_DEPTH, depthCutWarning } from "../shared/xml.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { parseChartXml, smartArtBlocks } from "../shared/chart-xml.js"
import { budgetedChartBlocks } from "../shared/chart-budget.js"
import { pushCapped } from "../shared/warning-cap.js"
import { ommlElementToLatex, isOmmlRoot, isDisplayMath } from "../docx/equation.js"
import { blipEmbedId } from "../docx/xml.js"
import { isSymbolFont, symbolText } from "../docx/symbol-font.js"
import { mathSpan } from "../math-span.js"
import { formatNumber, type NumFmt } from "../hwp5/numbering.js"
import { cleanImageAlt } from "../shared/image-alt.js"
import { checkboxGlyph } from "../shared/symbol-fonts.js"
import { locateMemoBlocks, memoBudget } from "../memo-notes.js"
import { blockTextLength, spendText, textBudget, xmlTextLength, type TextBudget } from "../text-budget.js"
import { REL_COMMENTS, REL_COMMENT_AUTHORS, commentAuthors, slideComments } from "./comments.js"
import { nameTable } from "../shared/name-table.js"
import { openOoxml } from "../shared/ooxml-package.js"
import { applyCoreProperties } from "../shared/core-props.js"
import { excelObjectBlocks, excelObjects, isExcelObject, type ExcelObjects } from "../shared/excel-object.js"

/** ZIP 압축 해제 누적 최대 크기 (100MB) — ZIP bomb 방지 (DOCX 와 같은 값) */
const MAX_DECOMPRESS_SIZE = unzipLimitBytes(100 * 1024 * 1024)
/** 그림·개체 파트 — images:false 면 풀지 않으니 ZIP 상한에서도 뺀다 (DOCX #108 과 같은 규약) */
const MEDIA_PART_RE = /^ppt\/(?:media|embeddings)\//
/** 그림이 아닌 미디어·OLE 임베드 — 파서가 그림·XML 로 풀지 않는다(ZIP 상한에서 늘 뺀다). 엑셀 개체는 제 상한(excel-object.ts) 안에서만 푼다 */
const NEVER_READ_RE = /^ppt\/(?:embeddings\/.*|media\/.+\.(?:mp4|m4v|mov|avi|wmv|mpe?g|mkv|webm|mp3|wav|m4a|wma|aac|ogg|flac|mid|bin))$/i
/** ZIP 엔트리 상한 — 슬라이드마다 slide·rels·notes·notes rels 네 파트에 그림이 붙어
 *  HWPX·DOCX 기본(500)으로는 200장 남짓한 보통 발표 자료도 막힌다 */
const MAX_ZIP_ENTRIES = 10000
/** 슬라이드 수 상한 — sldIdLst 를 부풀린 악성 파일 방지 */
const MAX_SLIDES = 2000

/** 내용이 아닌 개체 틀 — 쪽 번호·날짜·바닥글·머리글, 노트의 슬라이드 그림 */
const SKIP_PLACEHOLDERS = new Set(["sldNum", "dt", "ftr", "hdr", "sldImg"])
/** 글머리표가 기본으로 켜진 개체 틀 (type 없는 ph 의 기본값은 "obj") */
const BULLET_PLACEHOLDERS = new Set(["body", "obj"])

const REL_NOTES = "/notesSlide"
const REL_IMAGE = "/image"
const SLIDE_PART_RE = /^ppt\/slides\/slide(\d+)\.xml$/

const IMAGE_MIME: Record<string, string> = nameTable({
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", bmp: "image/bmp", wmf: "image/wmf", emf: "image/emf",
  tif: "image/tiff", tiff: "image/tiff", svg: "image/svg+xml",
})

// ─── XML 헬퍼 ──────────────────────────────────────────

function parseXml(text: string, warnings?: ParseWarning[], part = ""): Document {
  return new DOMParser(warnInto(warnings, `PPTX ${part}`)).parseFromString(stripDtd(text), "text/xml") as unknown as Document
}

/** 네임스페이스 접두사 무시 속성 조회 — r:id·r:embed 등 */
function getAttr(el: Element, name: string): string | null {
  const attrs = el.attributes
  for (let i = 0; i < attrs.length; i++) {
    const attr = attrs[i]
    if (attr.localName === name || attr.name === name) return attr.value
  }
  return null
}

const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

/** 관계 참조 속성(r:id) — p:sldId 는 접두사 없는 id(슬라이드 번호)도 함께 가져 localName 만으로는 못 가른다 */
function getRelId(el: Element): string | null {
  const attrs = el.attributes
  for (let i = 0; i < attrs.length; i++) {
    const attr = attrs[i]
    if (attr.localName === "id" && (attr.namespaceURI === NS_REL || attr.name === "r:id")) return attr.value
  }
  return null
}

/** 자식 경로를 localName 으로 따라간다 — 하나라도 없으면 null */
function findPath(el: Element | null, ...names: string[]): Element | null {
  for (const name of names) {
    if (!el) return null
    el = findChildByLocalName(el, name)
  }
  return el
}

/** 파트 기준 상대 경로 → ZIP 절대 경로 ("../media/a.png", "/ppt/slides/slide1.xml" 모두) */
function resolvePart(baseDir: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1)
  const parts = baseDir ? baseDir.split("/") : []
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop()
    else if (seg && seg !== ".") parts.push(seg)
  }
  return parts.join("/")
}

/** 관계가 가리키는 XML 파트. 그림·개체 폴더(ppt/media·ppt/embeddings)는 XML 로 읽지 않는다: 압축 해제 사전 검사가 그 폴더를
 *  빼고 세므로(동영상·OLE 는 늘, images:false 면 그림도) 슬라이드·메모·노트·레이아웃·차트·작성자 관계가 그 파트를 가리키면
 *  상한 밖에서 풀었다(526KB PPTX 가 512MB) */
function xmlPart(zip: JSZip, target: string, warnings?: ParseWarning[]): JSZip.JSZipObject | null {
  const file = zip.file(target)
  if (!file || !MEDIA_PART_RE.test(target)) return file
  warnings?.push({ code: "PARTIAL_PARSE", message: `PPTX 그림·개체 폴더의 파트는 XML 로 읽지 않습니다: ${target}` })
  return null
}

interface Rel { type: string; target: string }

interface PartRelationships {
  rels: Map<string, Rel>
  links: Map<string, string>
}

async function readRels(zip: JSZip, part: string, warnings?: ParseWarning[]): Promise<PartRelationships> {
  const rels = new Map<string, Rel>()
  const links = new Map<string, string>()
  const slash = part.lastIndexOf("/")
  const dir = slash >= 0 ? part.slice(0, slash) : ""
  const file = zip.file(`${dir ? dir + "/" : ""}_rels/${part.slice(slash + 1)}.rels`)
  if (!file) return { rels, links }
  const xml = await readZipEntry(file, "xml")
  let doc: Document
  try {
    doc = parseXml(xml, warnings, file.name)
  } catch (err) {
    // 비었거나 XML 이 아닌 관계 파일 하나로 문서 전체가 실패했다: 링크·그림만 빼고 글은 낸다(DOCX 와 같다).
    // 발표 순서를 정하는 관계는 그대로 실패로 알린다 — 없으면 모든 장이 빠진 빈 결과가 성공으로 나간다
    if (part === "ppt/presentation.xml") throw err
    warnings?.push({ code: "PARTIAL_PARSE", message: `PPTX 관계(${file.name}) 읽기 실패, 링크·그림 생략: ${err instanceof Error ? err.message : String(err)}` })
    return { rels, links }
  }
  for (const rel of childrenByLocalName(doc.documentElement, "Relationship")) {
    const id = getAttr(rel, "Id")
    const target = getAttr(rel, "Target")
    if (!id || !target) continue
    const type = getAttr(rel, "Type") ?? ""
    if (getAttr(rel, "TargetMode") === "External") {
      const href = type.endsWith("/hyperlink") ? sanitizeHref(target) : null
      if (href) links.set(id, href)
    } else {
      rels.set(id, { type, target: resolvePart(dir, target) })
    }
  }
  return { rels, links }
}

/** 발표 순서대로 슬라이드 파트 — presentation.xml 이 없거나 비면 파일 번호 순. 파트를 찾지 못한 장은 null 로 자리를 남긴다
 *  (종전엔 경고 없이 빠지고 뒤 장의 쪽 번호가 하나씩 당겨졌다).
 *  section[i] 는 i 번째 슬라이드가 속한 구역의 번호(sections 의 자리), 구역이 없거나 슬라이드가 든 구역이 하나뿐이면 undefined */
async function slideParts(zip: JSZip, warnings: ParseWarning[]): Promise<{ parts: (string | null)[]; sections: string[]; section: (number | undefined)[] }> {
  const ordered: (string | null)[] = []
  const ids: string[] = []
  let sections: string[] = []
  let sectionById = new Map<string, number>()
  const presFile = zip.file("ppt/presentation.xml")
  if (presFile) {
    const pres = parseXml(await readZipEntry(presFile, "xml"), warnings, "ppt/presentation.xml")
    const { rels } = await readRels(zip, "ppt/presentation.xml", warnings)
    const list = findChildByLocalName(pres.documentElement, "sldIdLst")
    // OPC 파트 이름은 대소문자를 가리지 않는다: 관계에는 slide1.xml, ZIP 에는 Slide1.xml 로 적은 파일이 빈 결과로 나왔다
    let byLower: Map<string, string> | undefined
    const partName = (target: string) => zip.file(target) ? target : (byLower ??= new Map(Object.keys(zip.files).map(n => [n.toLowerCase(), n]))).get(target.toLowerCase())
    for (const sld of list ? childrenByLocalName(list, "sldId") : []) {
      const target = rels.get(getRelId(sld) ?? "")?.target
      const name = target ? partName(target) : undefined
      ordered.push(name && xmlPart(zip, name, warnings) ? name : null)
      ids.push(sld.getAttribute("id") ?? "")
    }
    ;({ sections, sectionById } = sectionList(pres.documentElement))
  }
  if (!ordered.some(Boolean)) {
    const names = Object.keys(zip.files).filter(n => SLIDE_PART_RE.test(n))
    names.sort((a, b) => Number(SLIDE_PART_RE.exec(a)![1]) - Number(SLIDE_PART_RE.exec(b)![1]))
    if (names.length) { ordered.length = 0; ids.length = 0 }
    for (const n of names) ordered.push(n)
  }
  if (ordered.length > MAX_SLIDES) throw new KordocError(`PPTX 슬라이드 수 초과: ${ordered.length} (최대 ${MAX_SLIDES})`)
  const section = ordered.map((_, i) => sectionById.get(ids[i] ?? ""))
  // 슬라이드가 든 구역이 하나뿐이면 슬라이드를 나누지 않으니 구역이 없는 파일과 같게 둔다
  // (구역을 처음 더하면 앞 슬라이드에 "기본 구역" 하나가 붙는다 — 그것만 남은 파일이 흔하다)
  if (new Set(section.filter(s => s !== undefined)).size < 2) section.fill(undefined)
  return { parts: ordered, sections, section }
}

/** 구역(섹션) — p:extLst 의 p14:sectionLst(PowerPoint 2010 확장). 구역마다 이름과 슬라이드 id(p:sldId@id) 목록을 갖는다.
 *  이름이 빈 구역은 버리고, 한 슬라이드가 두 구역에 적혔으면 앞 구역을 따른다 */
function sectionList(pres: Element): { sections: string[]; sectionById: Map<string, number> } {
  const sections: string[] = []
  const sectionById = new Map<string, number>()
  const extLst = findChildByLocalName(pres, "extLst")
  for (const ext of extLst ? childrenByLocalName(extLst, "ext") : []) {
    const lst = findChildByLocalName(ext, "sectionLst")
    for (const section of lst ? childrenByLocalName(lst, "section") : []) {
      const name = (section.getAttribute("name") ?? "").replace(/\s+/g, " ").trim()
      const sldIds = findChildByLocalName(section, "sldIdLst")
      if (!name || !sldIds) continue
      const index = sections.length
      sections.push(escapeLiteralTags(escapeLiteralDollar(name)))
      for (const sld of childrenByLocalName(sldIds, "sldId")) {
        const id = sld.getAttribute("id")
        if (id && !sectionById.has(id)) sectionById.set(id, index)
      }
    }
  }
  return { sections, sectionById }
}

// ─── 글 ────────────────────────────────────────────────

/** a:p 한 문단의 글 — a:r·a:fld 의 a:t, 줄바꿈 a:br 은 공백. IR 규약대로 리터럴 $ 는 \$, 태그 꼴 "<sub>" 는 \<sub>
 *  (escapeLiteralDollar·escapeLiteralTags — 그대로 두면 "$10 ~ $20" 이 마크다운에서 수식이 된다) */
function paragraphText(p: Element, links?: Map<string, string>): string {
  let text = ""
  // 글 링크(a:rPr > a:hlinkClick r:id → 슬라이드의 바깥 관계) — 같은 주소가 이어진 조각은 한 링크 "[글](주소)" 로 (DOCX 와 같은 꼴)
  let linkHref: string | null = null, linkText = ""
  const flush = () => {
    // 라벨의 [·] 는 문자 참조로(ODT 링크와 같다). 그대로 두면 "a]b" 가 링크를 "[a]" 에서 닫았다
    if (linkHref !== null) text += linkText.trim() ? `[${escapeLinkLabel(linkText)}](${linkHref})` : linkText
    linkHref = null; linkText = ""
  }
  for (const child of elementChildren(p)) {
    const name = localName(child)
    if (name === "r" || name === "fld") {
      const t = findChildByLocalName(child, "t")
      // 위·아래첨자 — a:rPr baseline(1/1000 %, 양수 위·음수 아래). 펴면 "10⁴" 가 "104" 로 값이 바뀐다 (DOCX·HWPX 와 같은 표지)
      const rPr = findChildByLocalName(child, "rPr")
      const baseline = Number(rPr ? getAttr(rPr, "baseline") ?? 0 : 0)
      // 기호 글자(U+F0xx)의 글꼴은 a:sym, 없으면 a:latin. ASCII 글자의 글꼴은 a:latin: Symbol 이면 "a" 가 화면에서 α 다
      const latin = rPr ? findChildByLocalName(rPr, "latin") : null
      const font = rPr ? findChildByLocalName(rPr, "sym") ?? latin : null
      const latinSymbol = !!latin && isSymbolFont(getAttr(latin, "typeface"))
      const raw = t ? rawTextContent(t) : ""
      const shown = latinSymbol || (font && isSymbolFont(getAttr(font, "typeface"))) ? symbolText(raw, latinSymbol) : raw
      const piece = t ? wrapScript(escapeLiteralTags(escapeLiteralDollar(shown)), baseline > 0 ? "sup" : baseline < 0 ? "sub" : null) : ""
      const hl = rPr && links ? findChildByLocalName(rPr, "hlinkClick") : null
      const href = hl ? links!.get(getRelId(hl) ?? "") ?? null : null
      if (href !== linkHref) flush()
      if (href) { linkHref = href; linkText += piece } else text += piece
    } else if (name === "br") {
      flush()
      text += " "
    } else if (name === "m") {
      // 수식 — PowerPoint 는 a14:m 안에 OMML(m:oMath·m:oMathPara)을 둔다. DOCX 와 같은 변환기로 인라인은 $…$, 수식 단락은 $$…$$.
      // 종전엔 a:r·a:fld 만 읽어 수식이 글도 경고도 없이 빠졌다
      flush()
      for (const om of elementChildren(child)) {
        if (!isOmmlRoot(om)) continue
        const latex = ommlElementToLatex(om)
        if (latex) text += isDisplayMath(om) ? ` ${mathSpan(latex, true)} ` : mathSpan(latex)
      }
    }
  }
  flush()
  return tidyScriptTags(text.replace(/\s+/g, " ").trim())
}

export type Bullet = "none" | "ordered" | "unordered" | undefined

/** a:buAutoNum: 번호 체계(type)와 시작 번호(startAt) */
interface AutoNum { scheme: string; startAt: number }

/** check: 체크 상자 글머리표(☐·☑·☒)의 상자 글자. 글머리표 항목 글 앞에 남긴다 */
export interface Para { text: string; lvl: number; bullet: Bullet; autoNum?: AutoNum; check?: string }

/** 글머리 속성 하나 (a:pPr·a:lvlNpPr 의 buNone·buAutoNum·buChar·buBlip) */
interface BulletProp { bullet: Exclude<Bullet, undefined>; autoNum?: AutoNum; check?: string }
/** 수준(0~8)별 글머리: a:lstStyle·p:bodyStyle 의 a:lvl1pPr~a:lvl9pPr. 적지 않은 수준은 undefined(더 위에서 물려받음) */
type LevelBullets = Array<BulletProp | undefined>

/** 문단 속성에 적힌 글머리. 아무것도 적지 않았으면 undefined */
function bulletProp(pPr: Element | null): BulletProp | undefined {
  if (!pPr) return undefined
  if (findChildByLocalName(pPr, "buNone")) return { bullet: "none" }
  const buAutoNum = findChildByLocalName(pPr, "buAutoNum")
  if (buAutoNum) {
    const startAt = parseInt(getAttr(buAutoNum, "startAt") ?? "1", 10)
    return { bullet: "ordered", autoNum: { scheme: getAttr(buAutoNum, "type") ?? "arabicPeriod", startAt: startAt >= 1 ? startAt : 1 } }
  }
  const buChar = findChildByLocalName(pPr, "buChar")
  if (buChar) {
    // 체크 상자 글머리표는 항목의 상태라 상자 글자를 남긴다(DOCX 와 같은 판정). 글꼴은 같은 속성에 적힌 a:buFont 만 본다
    const buFont = findChildByLocalName(pPr, "buFont")
    const check = checkboxGlyph(getAttr(buChar, "char") ?? "", buFont ? getAttr(buFont, "typeface") : null)
    return { bullet: "unordered", ...(check ? { check } : {}) }
  }
  if (findChildByLocalName(pPr, "buBlip")) return { bullet: "unordered" }
  return undefined
}

/** 수준 목록(a:lstStyle·p:bodyStyle) → 수준별 글머리. 하나도 적지 않았으면 null */
function levelBullets(list: Element | null): LevelBullets | null {
  if (!list) return null
  const out: LevelBullets = []
  let any = false
  for (let i = 0; i < 9; i++) {
    out.push(bulletProp(findChildByLocalName(list, `lvl${i + 1}pPr`)))
    if (out[i]) any = true
  }
  return any ? out : null
}

/** a:txBody 의 문단들 — 빈 문단은 뺀다. 글머리표는 a:pPr 에 적힌 것만(없으면 상속 = undefined) */
function bodyParagraphs(txBody: Element, links?: Map<string, string>): Para[] {
  const out: Para[] = []
  for (const p of childrenByLocalName(txBody, "p")) {
    const text = paragraphText(p, links)
    if (!text) continue
    const pPr = findChildByLocalName(p, "pPr")
    const prop = bulletProp(pPr)
    // 수준은 0~8(ST_TextIndentLevelType): 문단마다 다른 큰 수를 적은 파일이 번호 세기를 제곱으로 늘리지 않게 자른다
    const lvl = Math.min(8, Math.max(0, parseInt(pPr ? getAttr(pPr, "lvl") ?? "0" : "0", 10) || 0))
    out.push({ text, lvl, bullet: prop?.bullet, ...(prop?.autoNum ? { autoNum: prop.autoNum } : {}), ...(prop?.check ? { check: prop.check } : {}) })
  }
  return out
}

/**
 * a:buAutoNum 번호 라벨: 번호 글꼴(alphaLc·alphaUc·romanLc·romanUc·arabic·circleNum…)과 꾸밈(ParenBoth "(1)"·ParenR "1)"·
 * Period "1."·Plain "1"). 아라비아 숫자에 마침표면 마크다운 순서 목록이 되도록 "N." 그대로. 모르는 체계는 아라비아 숫자.
 */
function autoNumLabel(scheme: string, n: number): string {
  const fmt: NumFmt = scheme.startsWith("alphaLc") ? "latinLower"
    : scheme.startsWith("alphaUc") ? "latinUpper"
    : scheme.startsWith("romanLc") ? "romanLower"
    : scheme.startsWith("romanUc") ? "romanUpper"
    : scheme.startsWith("circleNum") ? "circled"
    : "digit"
  const num = formatNumber(n, fmt)
  if (scheme.endsWith("ParenBoth")) return `(${num})`
  if (scheme.endsWith("ParenR")) return `${num})`
  if (scheme.endsWith("Period")) return `${num}.`
  if (scheme.endsWith("Minus")) return `${num} -`
  return fmt === "digit" && !scheme.endsWith("Plain") ? `${num}.` : num
}

/** 문단 차례대로 부르면 번호 문단의 표지("3.")를 돌려주는 셈. 같은 수준에서 같은 체계가 이어지면 번호를 잇고, 그 수준이나 더 얕은 수준의
 *  다른 문단이 오면 새로 센다(PowerPoint 와 같이). 종전엔 글머리 없는 문단이 수준과 관계없이 다 끊어, 번호 항목마다 한 수준 아래
 *  설명을 둔 덱은 모든 항목이 1번이었다. 본문·노트·표 칸(cellParagraphText)이 같이 쓴다 */
function autoNumCounter(): (para: Para, bullet: Bullet) => string | undefined {
  const counters = new Map<number, { key: string; n: number }>()
  return (para, bullet) => {
    const autoNum = bullet === "ordered" ? para.autoNum : undefined
    const key = autoNum ? `${autoNum.scheme}:${autoNum.startAt}` : ""
    const prev = counters.get(para.lvl)
    for (const k of [...counters.keys()]) if (k >= para.lvl) counters.delete(k)
    if (!autoNum) return undefined
    const n = prev && prev.key === key ? prev.n + 1 : autoNum.startAt
    counters.set(para.lvl, { key, n })
    return autoNumLabel(autoNum.scheme, n)
  }
}

/** 표 칸 문단 → 칸 글 줄(PPT 표 칸도 같이 쓴다). 칸 글에는 목록이 없으니 번호는 라벨을, 글머리표는 "- " 를 글 앞에 적는다(DOCX 칸과 같게).
 *  종전엔 글머리표 항목이 보통 문단과 구별되지 않았다. 글머리를 적지 않은 문단(bullet undefined)은 그대로 */
export function cellParagraphText(paras: Para[]): string {
  const count = autoNumCounter()
  return paras.map(p => [count(p, p.bullet) ?? (p.bullet === "unordered" ? "-" : ""), itemText(p)].filter(Boolean).join(" ")).join("\n")
}

/** 항목 글: 체크 상자 글머리표면 상자 글자를 글 앞에("☑ 한 일"). 종전엔 상자도 "- " 가 돼 한 일과 안 한 일이 같았다 */
const itemText = (p: Para, bullet: Bullet = p.bullet): string => (p.check && bullet === "unordered" ? `${p.check} ${p.text}` : p.text)

/** 개체 틀 종류 — 개체 틀이 아니면 null, type 이 없으면 "obj" (OOXML 기본값) */
function placeholderType(sp: Element): string | null {
  const ph = findPath(sp, "nvSpPr", "nvPr", "ph")
  return ph ? getAttr(ph, "type") ?? "obj" : null
}

/** 문단 → 블록. 글머리 문단은 list 로, 수준 1 이상은 앞 항목 가운데 수준이 더 얕은 가장 가까운 항목의 children 으로.
 *  종전엔 수준 1 이상을 모두 맨 앞 1단 항목 아래에 두어 3단·4단 글머리가 2단으로 눌렸다(ODT 와 같이 단을 지킨다) */
export function pushParagraphs(paras: Para[], bulletDefault: boolean, page: number, out: IRBlock[]): void {
  const open: Array<{ lvl: number; item: IRBlock }> = []
  const count = autoNumCounter()
  for (const para of paras) {
    const bullet = para.bullet ?? (bulletDefault ? "unordered" : "none")
    const listMarker = count(para, bullet)
    if (bullet === "none") {
      out.push({ type: "paragraph", text: para.text, pageNumber: page })
      open.length = 0
      continue
    }
    const item: IRBlock = { type: "list", text: itemText(para, bullet), listType: bullet, pageNumber: page, ...(listMarker ? { listMarker } : {}) }
    while (open.length && open[open.length - 1].lvl >= para.lvl) open.pop()
    if (para.lvl > 0 && open.length) (open[open.length - 1].item.children ??= []).push(item)
    else { out.push(item); open.length = 0 }
    open.push({ lvl: para.lvl, item })
  }
}

// ─── 표 ────────────────────────────────────────────────

/** a:tbl → 표 블록. 병합 연속 칸(hMerge·vMerge)은 원점 칸의 gridSpan·rowSpan 이 덮으므로 뺀다 */
function parseTable(tbl: Element, page: number, keepEmptyCols?: boolean, links?: Map<string, string>, budget?: TableCellBudget): IRBlock[] {
  const rows = childrenByLocalName(tbl, "tr")
  if (rows.length === 0) return []
  const cellRows: CellContext[][] = rows.map((tr, r) => {
    const cells: CellContext[] = []
    childrenByLocalName(tr, "tc").forEach((tc, c) => {
      // XML boolean 은 1 과 true 를 모두 허용한다. "true" 를 놓치면 병합에 가려진 칸 글이 원점 칸에 붙는다
      if (/^(?:1|true)$/.test(getAttr(tc, "hMerge") ?? "") || /^(?:1|true)$/.test(getAttr(tc, "vMerge") ?? "")) return
      const txBody = findChildByLocalName(tc, "txBody")
      const text = txBody ? cellParagraphText(bodyParagraphs(txBody, links)) : ""
      cells.push({
        text,
        colSpan: Math.max(1, parseInt(getAttr(tc, "gridSpan") ?? "1", 10) || 1),
        rowSpan: Math.max(1, parseInt(getAttr(tc, "rowSpan") ?? "1", 10) || 1),
        colAddr: c,
        rowAddr: r,
      })
    })
    return cells
  })
  // 문서 표 칸 예산: 격자가 칸 수의 64배를 넘거나 문서 누계가 200만 칸을 넘는 표는 칸 글을 문단으로(종전엔 표마다 200만 칸까지 깔았다)
  const refused = budget?.refused ?? 0
  const table = buildTable(cellRows, { keepAnchoredEmptyCols: keepEmptyCols, budget })
  if (budget && budget.refused > refused) return refusedTableParagraphs(cellRows, page)
  if (table.rows === 0 || table.cols === 0) return []
  return [{ type: "table", table, pageNumber: page }]
}

// ─── 슬라이드 ───────────────────────────────────────────

interface SlideContext {
  zip: JSZip
  rels: Map<string, Rel>
  page: number
  warnings: ParseWarning[]
  options?: ParseOptions
  /** 그림 파트 → 파일명 (같은 그림을 여러 슬라이드가 쓰면 한 번만 저장) */
  imageNames: Map<string, string>
  /** 바깥 링크 관계 rId → 주소(sanitizeHref 통과한 것만) — 글 링크용 */
  links: Map<string, string>
  images: ExtractedImage[]
  /** 읽는 순서(슬라이드 위 위치)로 도형을 놓을 때 개체 틀 위치를 물려받는 곳. 없으면 저장 순서(기본 pptxOrder "xml", layoutTables "keep") */
  inherited?: InheritedPlaceholders
  /** 글머리표를 물려받는 레이아웃·마스터 (읽는 순서와 상관없이 늘) */
  styles?: InheritedPlaceholders
  /** 문서 하나의 읽는 순서 자르기 예산(ORDER_BUDGET) — 슬라이드끼리 같이 쓴다 */
  orderBudget?: { left: number }
  /** 도형 → 블록을 내는가 (hasContent, 슬라이드 하나) */
  content?: Map<Element, boolean>
  /** 읽은 차트·SmartArt 파트 → 블록 (문서 하나) */
  graphics: Map<string, IRBlock[]>
  /** 끼운 엑셀 개체를 표로 낼 때(charts 옵션, layoutTables "keep" 아님)만 */
  excel?: ExcelObjects
  /** 문서 하나의 본문 글자 예산: 슬라이드·노트 글은 읽기 전에 원문으로, 차트·SmartArt 글은 낼 때 센다 */
  text: TextBudget
  /** 문서 하나의 표 칸 예산(HWP·HWPX 와 같은 claimTableCells): 표·차트 표가 함께 쓴다 */
  tableBudget?: TableCellBudget
}

/**
 * 개체(OLE) 틀의 p:oleObj 들(ECMA-376 1부 §19.3.2.4). PowerPoint 는 mc:Choice(VML 을 읽는 앱용)에는 그림 없는 p:oleObj 를, mc:Fallback 에
 * 그림 든 p:oleObj 를 둔다: 갈래가 같은 개체라 필요한 것이 있는 첫 갈래를 쓴다
 */
function objectBranches(data: Element): Element[] {
  const branches = childrenByLocalName(data, "AlternateContent").flatMap(elementChildren)
  return [data, ...branches].map(parent => findChildByLocalName(parent, "oleObj")).filter(ole => ole !== null)
}

/** 개체 틀의 미리보기 그림(p:oleObj > p:pic). 없으면 null */
function objectPicture(data: Element): Element | null {
  for (const ole of objectBranches(data)) {
    const pic = findChildByLocalName(ole, "pic")
    if (pic) return pic
  }
  return null
}

/** 끼운 엑셀 개체의 통합 문서 파트. charts 를 켰을 때만, 엑셀 개체가 아니거나 바깥 파일 링크(External 관계)면 undefined */
function excelPart(data: Element, ctx: SlideContext): string | undefined {
  if (!ctx.excel) return undefined
  for (const ole of objectBranches(data)) {
    const part = ctx.rels.get(getRelId(ole) ?? "")?.target
    if (part && isExcelObject(getAttr(ole, "progId"), part)) return part
  }
  return undefined
}

/** frame 은 그림을 품은 개체 틀: 설명(imageAlt)이 그림이 아니라 틀에 적힌다 */
async function pictureBlock(pic: Element, ctx: SlideContext, frame?: Element): Promise<IRBlock | null> {
  const blip = findPath(pic, "blipFill", "blip")
  const embed = blip ? blipEmbedId(blip) : null
  const rel = embed ? ctx.rels.get(embed) : undefined
  if (!rel || !rel.type.endsWith(REL_IMAGE)) return null
  let filename = ctx.imageNames.get(rel.target)
  if (!filename) {
    const file = ctx.zip.file(rel.target)
    if (!file) return null
    // 그림이 아닌 미디어·OLE 파트는 ZIP 상한에서 빼고 세므로 풀지 않는다(그림 관계가 .bin 을 가리키면 상한 밖에서 풀었다)
    if (NEVER_READ_RE.test(rel.target)) {
      pushCapped(ctx.warnings, "PPTX 그림", "그림이 아닌 파트라 읽지 않음", { page: ctx.page, code: "SKIPPED_IMAGE", message: `그림이 아닌 파트라 읽지 않음: ${rel.target}` })
      return null
    }
    const ext = partExtension(rel.target)
    filename = `image_${String(ctx.imageNames.size + 1).padStart(3, "0")}.${ext}`
    try {
      // 삼항 안 await 는 CJS 빌드(sucrase)가 못 읽는다 — if 로
      if (ctx.options?.images !== false || ctx.options?.qrCodes) {
        const data = await readZipEntry(file, "uint8array")
        // 스크립트·이벤트 속성이 든 SVG 는 그림으로 내지 않는다(HWPX 와 같다): 이름도 .bin
        const scripted = ext === "svg" && isScriptedSvg(data)
        if (scripted) filename = filename.replace(/\.svg$/, ".bin")
        ctx.images.push({ filename, data, mimeType: scripted ? "application/octet-stream" : IMAGE_MIME[ext] ?? detectImageMime(data) ?? "application/octet-stream", source: rel.target })
      }
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err)
      pushCapped(ctx.warnings, "PPTX 그림", why, { page: ctx.page, code: "SKIPPED_IMAGE", message: `PPTX 이미지 추출 실패 (${rel.target}): ${why}` })
      return null
    }
    ctx.imageNames.set(rel.target, filename)
  }
  // 그림 설명(imageAlt) — p:nvPicPr > p:cNvPr@descr. 자동 생성·경로·파일 이름·숫자만인 설명은 cleanImageAlt 가 뺀다
  const described = (frame && findPath(frame, "nvGraphicFramePr", "cNvPr")) ?? findPath(pic, "nvPicPr", "cNvPr") ?? pic
  const descr = ctx.options?.imageAlt ? cleanImageAlt(getAttr(described, "descr")) : null
  return { type: "image", text: filename, pageNumber: ctx.page, ...(descr ? { alt: escapeLiteralTags(escapeLiteralDollar(descr)) } : {}) }
}

/** 그래픽 틀의 끼운 엑셀 개체(p:oleObj r:id → 통합 문서 파트)·차트(c:chart r:id → 차트 파트)·SmartArt(dgm:relIds r:dm → 데이터 파트) → 표·목록 블록. 못 읽으면 빈 배열 */
async function graphicDataBlocks(data: Element, uri: string, ctx: SlideContext): Promise<IRBlock[]> {
  const excel = excelPart(data, ctx)
  if (excel) {
    // 낼 때마다 본문 글자 예산에 센다: 큰 시트 하나를 개체 수천 개가 가리켜도 결과 글이 개체 수만큼 불지 않게
    const sheets = await excelObjectBlocks(ctx.excel!, excel, ctx.warnings, `PPTX ${ctx.page}쪽`, ctx.page)
    for (const b of sheets) spendText(ctx.text, blockTextLength(b))
    return sheets.map(b => onPage(b, ctx.page))
  }
  const isChart = /chart/i.test(uri), isDiagram = /diagram/i.test(uri)
  // charts 옵션을 켰을 때만. 원본 표 구조 모드(layoutTables "keep")는 내지 않는다 — 표 서수가 원본 표와 어긋난다
  if ((!isChart && !isDiagram) || !ctx.options?.charts || ctx.options.layoutTables === "keep") return []
  const ref = findChildByLocalName(data, isChart ? "chart" : "relIds")
  const id = ref ? getAttr(ref, isChart ? "id" : "dm") : null
  const rel = id ? ctx.rels.get(id) : undefined
  const file = rel ? xmlPart(ctx.zip, rel.target, ctx.warnings) : null
  if (!file) return []
  // 같은 파트는 한 번만 풀고 읽는다: 그래픽 틀 여럿이 한 차트 파트를 가리키면 틀마다 다시 풀었다
  const key = `${isDiagram ? "d" : "c"}:${file.name}`
  const cached = ctx.graphics.get(key)
  if (cached) {
    for (const b of cached) spendText(ctx.text, blockTextLength(b))
    return cached.map(b => onPage(b, ctx.page))
  }
  let blocks: IRBlock[] = []
  try {
    const xml = await readZipEntry(file, "xml")
    if (isDiagram) blocks = smartArtBlocks(xml, ctx.page)
    else {
      const chart = parseChartXml(xml, ctx.warnings)
      if (chart) blocks = budgetedChartBlocks(chart, ctx.tableBudget, ctx.page)
    }
  } catch {
    // 깨진 차트 파트 하나가 문서 전체를 실패로 만들지 않게 — 부른 쪽이 미지원 경고를 남긴다 (DOCX·XLSX 와 같다)
  }
  ctx.graphics.set(key, blocks)
  for (const b of blocks) spendText(ctx.text, blockTextLength(b))
  return blocks
}

/** 다른 쪽에 다시 낼 블록 사본 (하위 목록까지 쪽 번호를 바꾼다. 표는 같은 것을 같이 쓴다) */
const onPage = (b: IRBlock, page: number): IRBlock =>
  ({ ...b, pageNumber: page, ...(b.children ? { children: b.children.map(c => onPage(c, page)) } : {}) })

// ─── 읽는 순서 ──────────────────────────────────────────
//
// 슬라이드 XML 의 도형 순서는 그리는 순서(만든 순서)라 화면 위 자리와 다를 수 있다. 한 겹(슬라이드·그룹)의 도형을
// 화면 위 상자(a:xfrm)로 재귀 XY 자르기 한다: 상자들이 가로로 갈라지는 자리에서 위·아래로, 세로로 갈라지는 자리에서
// 왼·오른쪽으로 나누고 나뉜 묶음마다 다시 자른다(xyCut). 어느 쪽으로도 못 자르면(겹침) 그 묶음은 저장 순서.
// 글 없는 도형(배경 사각형·선)은 자르기에 넣지 않고, 위치를 모르는 도형이 하나라도 있으면 그 겹은 저장 순서다.

/** 화면 위 상자 (EMU, 회전·뒤집기는 보지 않는다). PPT 도 같은 자르기를 쓴다(마스터 단위) */
export interface Box { x0: number; y0: number; x1: number; y1: number }
/** 개체 틀 하나: 형식(type, 없으면 "obj")·번호(idx)·상자·글 상자의 a:lstStyle 글머리 */
interface PlaceholderEntry { type: string; idx: string | null; box: Box | null; bullets: LevelBullets | null }
/** 슬라이드가 쓰는 레이아웃·마스터의 개체 틀, 마스터 본문 글 양식(p:txStyles/p:bodyStyle)의 글머리 */
interface InheritedPlaceholders { layout: PlaceholderIndex; master: PlaceholderIndex; bodyStyle: LevelBullets | null }
/** 개체 틀을 번호(idx)·형식으로 찾는 표. 같은 것이 여럿이면 앞의 것. 도형마다 목록을 앞에서부터 훑으면 도형 8만 × 레이아웃 개체 틀 8만인
 *  52KB 파일이 22초였다 */
interface PlaceholderIndex { byIdx: Map<string, PlaceholderEntry>; byType: Map<string, PlaceholderEntry> }
/** 레이아웃·마스터 파트 하나를 읽은 것 (문서 하나에서 파트마다 한 번) */
interface LayoutPart { entries: PlaceholderIndex; rels: Map<string, Rel>; bodyStyle: LevelBullets | null }

/** 이웃한 두 상자가 이만큼(작은 쪽 길이에 대한 비율)까지 겹쳐도 갈라진 것으로 본다 — 글상자 안쪽 여백끼리 닿는 정도 */
const CUT_OVERLAP = 0.25

function xfrmBox(xfrm: Element | null): Box | null {
  const off = xfrm ? findChildByLocalName(xfrm, "off") : null
  const ext = xfrm ? findChildByLocalName(xfrm, "ext") : null
  if (!off || !ext) return null
  const [x, y, cx, cy] = [getAttr(off, "x"), getAttr(off, "y"), getAttr(ext, "cx"), getAttr(ext, "cy")].map(v => v === null ? NaN : Number(v))
  if (![x, y, cx, cy].every(Number.isFinite) || cx < 0 || cy < 0) return null
  return { x0: x, y0: y, x1: x + cx, y1: y + cy }
}

/** 도형 자신이 적은 상자 — 그룹은 바깥 좌표의 그룹 상자(안 도형은 그룹 좌표라 그 겹 안에서만 견준다) */
function ownBox(el: Element): Box | null {
  switch (localName(el)) {
    case "sp": case "pic": case "cxnSp": return xfrmBox(findPath(el, "spPr", "xfrm"))
    case "graphicFrame": return xfrmBox(findChildByLocalName(el, "xfrm"))
    case "grpSp": return xfrmBox(findPath(el, "grpSpPr", "xfrm"))
    default: return null
  }
}

/** 도형의 개체 틀 (p:nvSpPr·p:nvPicPr·p:nvGraphicFramePr > p:nvPr > p:ph). 형식이 없으면 "obj" */
function placeholderOf(el: Element): { type: string; idx: string | null } | null {
  const nv = elementChildren(el).find(c => localName(c).startsWith("nv"))
  const ph = nv ? findPath(nv, "nvPr", "ph") : null
  return ph ? { type: getAttr(ph, "type") ?? "obj", idx: getAttr(ph, "idx") } : null
}

function placeholderEntries(root: Element | null): PlaceholderIndex {
  const tree = findPath(root, "cSld", "spTree")
  const out: PlaceholderIndex = { byIdx: new Map(), byType: new Map() }
  for (const el of tree ? elementChildren(tree) : []) {
    const ph = placeholderOf(el)
    if (!ph) continue
    const entry = { ...ph, box: ownBox(el), bullets: levelBullets(findPath(el, "txBody", "lstStyle")) }
    if (ph.idx !== null && !out.byIdx.has(ph.idx)) out.byIdx.set(ph.idx, entry)
    if (!out.byType.has(ph.type)) out.byType.set(ph.type, entry)
  }
  return out
}

/** 슬라이드 관계의 레이아웃과 그 레이아웃 관계의 마스터 개체 틀 — 파트마다 한 번만 읽는다 */
async function inheritedPlaceholders(
  zip: JSZip, rels: Map<string, Rel>, cache: Map<string, LayoutPart>, warnings: ParseWarning[],
): Promise<InheritedPlaceholders> {
  const load = async (part: string | undefined) => {
    if (!part) return undefined
    let hit = cache.get(part)
    if (!hit) {
      const file = xmlPart(zip, part, warnings)
      const root = file ? parseXml(await readZipEntry(file, "xml"), warnings, part).documentElement : null
      hit = {
        entries: placeholderEntries(root),
        rels: file ? (await readRels(zip, part, warnings)).rels : new Map(),
        bodyStyle: root ? levelBullets(findPath(root, "txStyles", "bodyStyle")) : null,
      }
      cache.set(part, hit)
    }
    return hit
  }
  const relOf = (m: Map<string, Rel>, type: string) => [...m.values()].find(r => r.type.endsWith(type))?.target
  const layout = await load(relOf(rels, "/slideLayout"))
  const master = layout ? await load(relOf(layout.rels, "/slideMaster")) : undefined
  return { layout: layout?.entries ?? placeholderEntries(null), master: master?.entries ?? placeholderEntries(null), bodyStyle: master?.bodyStyle ?? null }
}

/** 마스터의 개체 틀은 제목·본문·날짜·바닥글·쪽 번호 다섯뿐 — 나머지 형식은 본문 자리를 따른다 */
function masterPlaceholderType(type: string): string {
  if (type === "title" || type === "ctrTitle") return "title"
  return type === "dt" || type === "ftr" || type === "sldNum" || type === "hdr" ? type : "body"
}

/** 도형의 상자 — 자신이 적은 것, 없으면 개체 틀을 레이아웃(idx 먼저, 다음 형식)에서, 거기도 없으면 마스터(형식)에서 물려받는다.
 *  mc:AlternateContent 는 Choice 쪽 도형들을 감싼 상자 */
function shapeBox(el: Element, inherited: InheritedPlaceholders): Box | null {
  if (localName(el) === "AlternateContent") {
    const choice = findChildByLocalName(el, "Choice")
    const boxes = choice ? elementChildren(choice).filter(c => SHAPE_KINDS.has(localName(c))).map(c => shapeBox(c, inherited)) : []
    if (boxes.length === 0 || boxes.some(b => !b)) return null
    return boxes.reduce((u, b) => ({ x0: Math.min(u!.x0, b!.x0), y0: Math.min(u!.y0, b!.y0), x1: Math.max(u!.x1, b!.x1), y1: Math.max(u!.y1, b!.y1) }))
  }
  const own = ownBox(el)
  if (own) return own
  const ph = placeholderOf(el)
  if (!ph) return null
  const { layout, master } = inheritedEntries(ph, inherited)
  return layout?.box ?? master?.box ?? null
}

/** 개체 틀이 물려받는 레이아웃 개체 틀(idx 먼저, 다음 형식)과 마스터 개체 틀(형식) */
function inheritedEntries(ph: { type: string; idx: string | null }, inherited: InheritedPlaceholders): { layout?: PlaceholderEntry; master?: PlaceholderEntry } {
  const layout = (ph.idx !== null ? inherited.layout.byIdx.get(ph.idx) : undefined) ?? inherited.layout.byType.get(ph.type)
  return { layout, master: inherited.master.byType.get(masterPlaceholderType(layout?.type ?? ph.type)) }
}

/**
 * 글머리를 적지 않은 문단의 글머리를 물려받는 곳에서 채운다(ECMA-376 1부 PresentationML 의 글 양식 상속):
 * 도형 자신의 a:lstStyle → (개체 틀이면) 레이아웃 개체 틀 → 마스터 개체 틀 → 마스터 p:bodyStyle.
 * 글상자는 자신의 a:lstStyle 까지만 본다. 어디에도 없으면 그대로 두어 종전 기본값(본문 개체 틀은 글머리)을 쓴다
 */
function inheritBullets(paras: Para[], sp: Element, inherited: InheritedPlaceholders | undefined): void {
  const own = levelBullets(findPath(sp, "txBody", "lstStyle"))
  const ph = placeholderOf(sp)
  const from = ph && inherited ? inheritedEntries(ph, inherited) : undefined
  const chain = [own, from?.layout?.bullets ?? null, from?.master?.bullets ?? null, from ? inherited!.bodyStyle : null].filter((c): c is LevelBullets => !!c)
  if (chain.length === 0) return
  for (const para of paras) {
    if (para.bullet !== undefined) continue
    const lvl = Math.min(para.lvl, 8)
    const prop = chain.find(c => c[lvl])?.[lvl]
    if (!prop) continue
    para.bullet = prop.bullet
    if (prop.autoNum) para.autoNum = prop.autoNum
    if (prop.check) para.check = prop.check
  }
}

const SHAPE_KINDS = new Set(["sp", "pic", "graphicFrame", "grpSp", "cxnSp", "AlternateContent"])

/** 이 도형이 블록을 하나라도 내는가 — 글 없는 도형은 자리를 정할 때 빼서 자르기를 막지 않게 한다 */
function hasContent(el: Element, ctx: SlideContext, depth = 0): boolean {
  if (depth > MAX_XML_DEPTH) return false
  // 도형마다 한 번만 판정한다: 그룹 겹마다 readingOrder 가 아래 도형(문단까지)을 다시 훑어 겹 수 × 도형 글이었다
  ctx.content ??= new Map()
  let found = ctx.content.get(el)
  if (found === undefined) {
    found = contentOf(el, ctx, depth)
    ctx.content.set(el, found)
  }
  return found
}

function contentOf(el: Element, ctx: SlideContext, depth: number): boolean {
  switch (localName(el)) {
    case "grpSp": return elementChildren(el).some(c => hasContent(c, ctx, depth + 1))
    case "AlternateContent": {
      const choice = findChildByLocalName(el, "Choice")
      return !!choice && elementChildren(choice).some(c => hasContent(c, ctx, depth + 1))
    }
    case "sp": {
      const ph = placeholderOf(el)?.type ?? null
      const txBody = findChildByLocalName(el, "txBody")
      // 글 있는 문단 하나면 된다 (bodyParagraphs 의 빈 문단 빼기와 같은 판정)
      return !(ph && SKIP_PLACEHOLDERS.has(ph)) && !!txBody && childrenByLocalName(txBody, "p").some(p => paragraphText(p) !== "")
    }
    case "graphicFrame": {
      const data = findPath(el, "graphic", "graphicData")
      if (!data) return false
      if (findChildByLocalName(data, "tbl") || objectPicture(data) || excelPart(data, ctx)) return true
      const uri = getAttr(data, "uri") ?? ""
      return !!ctx.options?.charts && ctx.options.layoutTables !== "keep" && /chart|diagram/i.test(uri)
    }
    case "pic": return true
    default: return false
  }
}

/** 자를 도형 하나: 도형(PPTX 는 요소, PPT 는 그 도형이 낸 것)·저장 순서·상자 */
export interface Placed<T = Element> { el: T; i: number; box: Box }

/** 이보다 많은 도형이 든 겹은 자르지 않고 저장 순서 (자르기 비용이 도형 수의 세제곱으로 는다) */
export const MAX_ORDERED_SHAPES = 400
/** 문서 하나의 자르기 예산(묶음마다 도형 수의 제곱을 뺀다). 다 쓰면 남은 묶음은 저장 순서: 400 도형 그룹을 수백 개 겹친 작은 파일이
 *  자르기만으로 수십 초를 쓰지 않게 (도형 400개 계단 한 겹이 약 2,100만, 보통 슬라이드는 수천) */
export const ORDER_BUDGET = 200_000_000

/**
 * 재귀 XY 자르기. 상자들이 가로(줄 사이)나 세로(단 사이)로 갈라지는 자리에서 둘로 나누고 양쪽을 다시 자른다.
 * 갈라지는 자리가 여럿이면 저장 순서를 가장 덜 흩뜨리는 자리를 고른다: ① 저장 순서에서 이웃한 도형이 양쪽으로 갈리는 쌍이 적은 곳,
 * ② 같으면 앞 묶음 도형이 뒤 묶음 도형보다 나중에 저장된 짝이 적은 곳, ③ 같으면 가로 자르기·앞쪽 자리.
 * 칸이 줄·단으로 다 맞는 격자(카드 세 장, 이름표·내용 줄)는 위치만으로 줄 먼저인지 단 먼저인지 정할 수 없어, 만든 사람이 한 덩어리로
 * 넣은 묶음(카드 하나, 줄 하나)을 갈라놓지 않는 쪽을 따른다. 저장 순서가 이미 위치로 설명되는 순서면 바뀌지 않는다. 못 자르면 저장 순서.
 */
export function xyCut<T>(items: Placed<T>[], budget: { left: number }): Placed<T>[] {
  if (items.length < 2) return items
  // 이 묶음 안 저장 순서의 자리 — 이웃 쌍은 자리가 하나 차이
  const byRank = [...items].sort((a, b) => a.i - b.i)
  budget.left -= items.length * items.length
  if (budget.left < 0) return byRank
  const rank = new Map(byRank.map((p, r) => [p, r]))
  let best: { breaks: number; inv: number; head: Placed<T>[]; tail: Placed<T>[] } | null = null
  for (const axis of ["y", "x"] as const) {
    const lo = axis === "y" ? "y0" : "x0", hi = axis === "y" ? "y1" : "x1"
    const len = (p: Placed<T>) => p.box[hi] - p.box[lo]
    const sorted = [...items].sort((a, b) => a.box[lo] - b.box[lo] || a.i - b.i)
    const inHead = new Set<Placed<T>>()
    let breaks = 0 // 양쪽으로 갈린 이웃 쌍
    let inv = 0 // 앞 묶음 도형이 뒤 묶음 도형보다 나중에 저장된 짝
    let reach = sorted[0] // 앞 묶음에서 가장 멀리 뻗은 도형
    for (let k = 0; k < sorted.length - 1; k++) {
      const p = sorted[k]
      inv += sorted.slice(k + 1).filter(b => b.i < p.i).length - sorted.slice(0, k).filter(a => a.i > p.i).length
      for (const n of [byRank[rank.get(p)! - 1], byRank[rank.get(p)! + 1]]) if (n) breaks += inHead.has(n) ? -1 : 1
      inHead.add(p)
      if (p.box[hi] > reach.box[hi]) reach = p
      const next = sorted[k + 1]
      if (reach.box[hi] - next.box[lo] > CUT_OVERLAP * Math.min(len(reach), len(next))) continue
      if (!best || breaks < best.breaks || (breaks === best.breaks && inv < best.inv)) best = { breaks, inv, head: sorted.slice(0, k + 1), tail: sorted.slice(k + 1) }
    }
  }
  if (!best) return byRank
  return [...xyCut(best.head, budget), ...xyCut(best.tail, budget)]
}

/** 한 겹의 도형을 읽는 순서로. 제목 개체 틀은 맨 앞, 글 없는 도형은 맨 뒤(경고만 낸다) */
function readingOrder(children: Element[], ctx: SlideContext, topLevel: boolean): Element[] {
  const shapes = children.filter(c => SHAPE_KINDS.has(localName(c)))
  if (!ctx.inherited || !ctx.orderBudget || shapes.length < 2) return shapes
  const isTitle = (el: Element) => topLevel && localName(el) === "sp" && /^(?:title|ctrTitle)$/.test(placeholderOf(el)?.type ?? "")
  const titles: Element[] = [], rest: Element[] = []
  for (const c of shapes) {
    if (!hasContent(c, ctx)) continue
    if (isTitle(c)) titles.push(c)
    // 자르지 않을 겹이면 남은 도형은 판정하지 않는다
    else if (rest.push(c) > MAX_ORDERED_SHAPES) return shapes
  }
  const hasText = new Set([...titles, ...rest])
  const empty = shapes.filter(c => !hasText.has(c))
  const boxes = rest.map(c => shapeBox(c, ctx.inherited!))
  if (boxes.some(b => !b)) return shapes
  return [...titles, ...xyCut(rest.map((el, i) => ({ el, i, box: boxes[i]! })), ctx.orderBudget).map(p => p.el), ...empty]
}

/** p:spTree 를 읽는 순서대로 — 그룹(p:grpSp)은 펼치고 mc:AlternateContent 는 Choice 쪽을 본다 */
async function walkShapes(tree: Element, ctx: SlideContext, out: IRBlock[], depth = 0): Promise<void> {
  if (depth > MAX_XML_DEPTH) {
    // 더 깊은 그룹은 읽지 않는다는 것을 알린다 (그 글이 경고 없이 빠졌다)
    if (!ctx.warnings.some(w => w.page === ctx.page && w.message.startsWith("그룹이 "))) ctx.warnings.push({ page: ctx.page, code: "PARTIAL_PARSE", message: `그룹이 ${MAX_XML_DEPTH}겹 넘게 중첩돼 더 안쪽 도형의 글은 읽지 않았습니다` })
    return
  }
  for (const el of readingOrder(elementChildren(tree), ctx, depth === 0)) {
    switch (localName(el)) {
      case "grpSp":
        await walkShapes(el, ctx, out, depth + 1)
        break
      case "AlternateContent": {
        const choice = findChildByLocalName(el, "Choice")
        if (choice) await walkShapes(choice, ctx, out, depth + 1)
        break
      }
      case "sp": {
        const ph = placeholderType(el)
        const txBody = findChildByLocalName(el, "txBody")
        if ((ph && SKIP_PLACEHOLDERS.has(ph)) || !txBody) break
        const paras = bodyParagraphs(txBody, ctx.links)
        if (paras.length === 0) break
        if (ph !== "title" && ph !== "ctrTitle") inheritBullets(paras, el, ctx.styles)
        if (ph === "title" || ph === "ctrTitle") {
          out.push({ type: "heading", level: ph === "ctrTitle" ? 1 : 2, text: paras.map(p => p.text).join(" "), pageNumber: ctx.page })
        } else {
          pushParagraphs(paras, ph !== null && BULLET_PLACEHOLDERS.has(ph), ctx.page, out)
        }
        break
      }
      case "graphicFrame": {
        const data = findPath(el, "graphic", "graphicData")
        const tbl = data ? findChildByLocalName(data, "tbl") : null
        if (tbl) {
          for (const b of parseTable(tbl, ctx.page, ctx.options?.keepTrailingEmptyCols, ctx.links, ctx.tableBudget)) out.push(b)
        } else if (data) {
          const uri = getAttr(data, "uri") ?? ""
          const blocks = await graphicDataBlocks(data, uri, ctx)
          // 펼침 인자로 넘기지 않는다: SmartArt 노드 20만 개면 블록 20만 개라 호출 스택이 넘쳤다
          if (blocks.length) for (const b of blocks) out.push(b)
          else {
            const kind = /chart/i.test(uri) ? "차트" : /diagram/i.test(uri) ? "SmartArt" : "개체"
            ctx.warnings.push({ page: ctx.page, code: "UNSUPPORTED_ELEMENT", message: `PPTX ${kind}의 글은 읽지 않습니다 (${ctx.page}쪽${ctx.options?.charts ? "" : ", charts 옵션으로 표·목록"})` })
            // 개체의 글은 읽지 못해도 화면에 보이는 미리보기 그림은 낸다(DOCX·PPT·ODT 개체와 같다). 종전엔 그림도 빠졌다
            const preview = objectPicture(data)
            const picture = preview && await pictureBlock(preview, ctx, el)
            if (picture) out.push(picture)
          }
        }
        break
      }
      case "pic": {
        const block = await pictureBlock(el, ctx)
        if (block) out.push(block)
        break
      }
    }
  }
}

/** 노트 문단 → 인용 한 블록에 담을 글("발표자 노트: …", 글이 없으면 ""). 문단은 빈 줄로 나누고, a:pPr 에 적힌 글머리·번호 문단은 마크다운 목록 줄로
 *  (이어진 목록 줄은 한 목록, 수준 1 이상은 윗 항목 글 칸에 맞춰 들여씀). 노트 개체 틀의 상속 글머리는 보지 않는다.
 *  들여쓰기를 지키려고 블록은 preserveWhitespace 로 낸다. 문단 글은 paragraphText 가 이미 공백을 줄였으므로 렌더러의 글 정리 중
 *  NUL·PUA 만 여기서 건다 (균등배분 붙이기는 걸지 않음 — 짧은 노트 "꼭 볼 것" 이 "꼭볼것" 이 된다) */
export function notesBody(paras: Para[]): string {
  const clean = (t: string) => sanitizePua(t.replace(/\u0000/g, "")).trim()
  let out = ""
  let prevList = false
  const indents: number[] = [] // 수준별 들여쓰기(윗 항목의 글 시작 칸)
  const count = autoNumCounter()
  for (const para of paras) {
    const number = count(para, para.bullet)
    if (para.bullet !== "ordered" && para.bullet !== "unordered") {
      if (out) out += "\n\n"
      out += clean(para.text)
      prevList = false
      indents.length = 0
      continue
    }
    // 앞 목록보다 두 단 이상 깊어도 한 단만 들어간다 — 마크다운 목록은 단을 건너뛸 수 없다
    const lvl = prevList ? Math.min(para.lvl, indents.length) : 0
    indents.length = lvl + 1
    indents[lvl] ??= lvl === 0 ? 0 : indents[lvl - 1]
    const marker = `${number ?? "-"} `
    if (out) out += prevList ? "\n" : "\n\n"
    out += " ".repeat(indents[lvl]) + marker + clean(itemText(para))
    indents[lvl + 1] = indents[lvl] + marker.length
    prevList = true
  }
  if (!out) return ""
  // 목록으로 시작하는 노트는 머리말을 따로 한 줄로 — "발표자 노트: - 가" 는 목록이 아니게 된다
  const list = paras[0].bullet === "ordered" || paras[0].bullet === "unordered" || /^(?:- |\d+\. )/.test(out)
  return list ? `발표자 노트:\n\n${out}` : `발표자 노트: ${out}`
}

/** mc:AlternateContent 의 Choice 쪽 자식. Choice 가 겹쳐 감싸도 한 단만 본다 */
const choiceChildren = (el: Element): Element[] => {
  const choice = findChildByLocalName(el, "Choice")
  return choice ? elementChildren(choice) : []
}

/** 발표자 노트 — 노트 슬라이드의 본문 개체 틀 글. 문단·글머리는 notesBody 꼴로 (종전엔 공백 하나로 이어 붙였다) */
async function notesText(zip: JSZip, rels: Map<string, Rel>, warnings: ParseWarning[], page: number, readNotes: Map<string, number>, text: TextBudget): Promise<string> {
  const rel = [...rels.values()].find(r => r.type.endsWith(REL_NOTES))
  const file = rel ? xmlPart(zip, rel.target, warnings) : null
  if (!file) return ""
  // 슬라이드 여럿이 같은 노트 파트를 가리키면 같은 노트를 슬라이드마다 다시 냈다: 한 번만 읽는다
  const first = readNotes.get(file.name)
  if (first !== undefined) {
    warnings.push({ page, code: "PARTIAL_PARSE", message: `PPTX ${page}쪽 발표자 노트는 ${first}쪽과 같은 파트(${file.name})라 다시 읽지 않았습니다` })
    return ""
  }
  readNotes.set(file.name, page)
  const tree = findPath(parseXml(await readZipEntry(file, "xml"), warnings, file.name).documentElement, "cSld", "spTree")
  if (tree) spendText(text, xmlTextLength(tree))
  const { links } = tree ? await readRels(zip, file.name, warnings) : { links: undefined }
  const paras: Para[] = []
  // 새 기능(수식 a14:m 등)이 든 도형은 mc:AlternateContent 로 감싸 저장한다: 슬라이드와 같이 Choice 쪽을 읽는다. 종전엔 노트가 통째로 빠졌다
  const shapes = tree ? elementChildren(tree).flatMap(el => localName(el) === "AlternateContent" ? choiceChildren(el) : [el]) : []
  for (const sp of shapes) {
    if (localName(sp) !== "sp") continue
    const txBody = findChildByLocalName(sp, "txBody")
    // 펼침 인자로 넘기지 않는다: 노트 문단 20만 개가 호출 스택을 넘겨 문서 전체가 실패했다
    if (placeholderType(sp) === "body" && txBody) for (const p of bodyParagraphs(txBody, links)) paras.push(p)
  }
  if (tree) depthCutWarning(tree, `PPTX ${file.name}`, warnings)
  return notesBody(paras)
}

// ─── 진입점 ────────────────────────────────────────────

export async function parsePptxDocument(
  buffer: ArrayBuffer,
  options?: ParseOptions,
): Promise<InternalParseResult> {
  // ZIP bomb 사전 검사
  // QR(qrCodes)은 images: false 여도 그림을 읽는다 — 바이트는 parse() 가 뗀다
  precheckZipSize(buffer, MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES, { re: MEDIA_PART_RE, skip: options?.images === false && !options?.qrCodes, never: NEVER_READ_RE })

  const warnings: ParseWarning[] = []
  const zip = await openOoxml(buffer, "pptx", warnings)
  if (!zip.file("ppt/presentation.xml")) {
    throw new KordocError("유효하지 않은 PPTX 파일: ppt/presentation.xml이 없습니다")
  }
  const blocks: IRBlock[] = []
  const imageNames = new Map<string, string>()
  const images: ExtractedImage[] = []

  const { parts: slides, sections, section } = await slideParts(zip, warnings)
  // 읽는 순서: 기본은 저장 순서, pptxOrder "position" 이면 화면 위치. 원본 표 구조 모드(layoutTables "keep")는 저장 순서 그대로(표 서수가 원본과 맞아야 한다)
  const byPosition = options?.pptxOrder === "position" && options?.layoutTables !== "keep"
  const layoutCache = new Map<string, LayoutPart>()
  const orderBudget = { left: ORDER_BUDGET }
  const tableBudget = newTableCellBudget()
  const graphics = new Map<string, IRBlock[]>()
  const excel = options?.charts && options.layoutTables !== "keep" ? excelObjects(zip, tableBudget) : undefined
  const text = textBudget("PPTX")
  let lastSection: number | undefined // 제목을 이미 낸 구역 — 구역 첫 슬라이드가 쪽 범위 밖이거나 숨겨졌으면 그 구역에서 처음 나오는 슬라이드 앞에 낸다
  // 쪽 범위(-p·pages) — 슬라이드 1장 = 1쪽. 종전엔 범위를 무시하고 모든 슬라이드를 냈다
  const pageFilter = options?.pages ? parsePageRange(options.pages, slides.length) : null
  // 읽은 슬라이드·노트 파트 → 처음 읽은 쪽. sldId 여럿이 같은 파트를 가리키면 같은 글을 장마다 다시 냈다(12KB 100장 2억 자) :
  // 해제 상한도 파트마다 따로라 막지 못했다. 쪽 번호는 그대로 두고 두 번째부터는 읽지 않는다
  const readSlides = new Map<string, number>()
  const readNotes = new Map<string, number>()
  const memos: MemoNote[] = []
  let authors: Map<string, string> | undefined // 메모가 있는 슬라이드를 처음 만날 때 읽는다
  // 읽은 메모 파트: 슬라이드 여럿이 같은 메모 파트를 가리켜도 한 번만 읽는다(슬라이드·노트 파트와 같은 까닭)
  const readComments = new Set<string>()
  const memoBudgetLeft = memoBudget()
  for (let i = 0; i < slides.length; i++) {
    const page = i + 1
    if (pageFilter && !pageFilter.has(page)) continue
    const part = slides[i]
    if (part === null) {
      warnings.push({ page, code: "PARTIAL_PARSE", message: `PPTX ${page}쪽 슬라이드 파트를 찾지 못해 건너뜁니다` })
      continue
    }
    const firstPage = readSlides.get(part)
    if (firstPage !== undefined) {
      warnings.push({ page, code: "PARTIAL_PARSE", message: `PPTX ${page}쪽은 ${firstPage}쪽과 같은 슬라이드 파트(${part})라 다시 읽지 않았습니다` })
      continue
    }
    readSlides.set(part, page)
    const root = parseXml(await readZipEntry(zip.file(part)!, "xml"), warnings, part).documentElement
    // 숨긴 슬라이드는 쪽 번호를 유지하고 글만 뺀다. XML boolean은 0과 false 모두 허용한다.
    const show = root.getAttribute("show")?.trim()
    if (show === "0" || show === "false") {
      warnings.push({ page, code: "HIDDEN_TEXT_FILTERED", message: `PPTX 숨긴 슬라이드 ${page}쪽을 건너뜁니다` })
      continue
    }
    const sec = section[i]
    if (sec !== undefined && sec !== lastSection) {
      blocks.push({ type: "heading", level: 1, text: sections[sec], pageNumber: page })
      lastSection = sec
    }
    const { rels, links } = await readRels(zip, part, warnings)
    const first = blocks.length // 이 슬라이드의 첫 블록 — 메모의 블록 순번을 이 슬라이드 안에서 찾는다
    const tree = findPath(root, "cSld", "spTree")
    if (tree) {
      spendText(text, xmlTextLength(tree))
      const styles = await inheritedPlaceholders(zip, rels, layoutCache, warnings)
      const inherited = byPosition ? styles : undefined
      await walkShapes(tree, { zip, rels, page, warnings, options, imageNames, images, links, inherited, styles, orderBudget, graphics, excel, text, tableBudget }, blocks)
      depthCutWarning(root, `PPTX ${part}`, warnings)
    }
    const notes = await notesText(zip, rels, warnings, page, readNotes, text)
    if (notes) blocks.push({ type: "paragraph", text: notes, quote: true, preserveWhitespace: true, pageNumber: page })
    // 슬라이드 메모(댓글) — 본문에 섞지 않고 결과 memos 로 (DOCX·HWPX 메모와 같다)
    const commentRels: Rel[] = []
    for (const r of rels.values()) {
      if (r.type.endsWith(REL_COMMENTS) && !readComments.has(r.target)) { readComments.add(r.target); commentRels.push(r) }
    }
    if (commentRels.length) {
      try {
        authors ??= await readCommentAuthors(zip, warnings)
        const docs: Document[] = []
        for (const rel of commentRels) {
          const file = xmlPart(zip, rel.target, warnings)
          if (file) docs.push(parseXml(await readZipEntry(file, "xml"), warnings, rel.target))
        }
        const found = slideComments(docs, root, authors)
        // 블록 순번은 이 슬라이드 블록 안에서: 못 찾으면 슬라이드 첫 블록. 메모 수·글 상한은 문서 하나로 센다
        for (const m of locateMemoBlocks(blocks.slice(first), found, warnings, memoBudgetLeft)) {
          if (m.blockIndex !== undefined) m.blockIndex += first
          else if (blocks.length > first) m.blockIndex = first
          memos.push(m)
        }
      } catch (err) {
        warnings.push({ page, code: "PARTIAL_PARSE", message: `PPTX ${page}쪽 메모 읽기 실패: ${err instanceof Error ? err.message : String(err)}` })
      }
    }
  }

  // 메타데이터 — DOCX 와 같은 docProps/core.xml
  // 슬라이드는 실제 표시 쪽이라 pageMode "layout"
  const metadata: DocumentMetadata = { pageCount: slides.length, pageMode: "layout" }
  const coreFile = zip.file("docProps/core.xml")
  if (coreFile) {
    try {
      const coreDoc = parseXml(await readZipEntry(coreFile, "xml"), warnings, "docProps/core.xml")
      applyCoreProperties(coreDoc, metadata)
    } catch (err) {
      warnings.push({
        code: "PARTIAL_PARSE",
        message: `PPTX 메타데이터(core.xml) 파싱 실패: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  const outline = blocks
    .filter(b => b.type === "heading")
    .map(b => ({ level: b.level ?? 2, text: b.text ?? "", pageNumber: b.pageNumber }))
  const budgetWarning = tableBudgetWarning(tableBudget)
  if (budgetWarning) warnings.push(budgetWarning)

  return {
    markdown: blocksToMarkdown(blocks, { tableFormat: options?.tableFormat }),
    blocks,
    metadata,
    outline: outline.length > 0 ? outline : undefined,
    warnings: warnings.length > 0 ? warnings : undefined,
    images: images.length > 0 ? images : undefined,
    ...(memos.length ? { memos } : {}),
  }
}

/** 메모 작성자 — 발표 관계의 옛(commentAuthors)·새(authors) 작성자 파트 */
async function readCommentAuthors(zip: JSZip, warnings: ParseWarning[]): Promise<Map<string, string>> {
  const { rels } = await readRels(zip, "ppt/presentation.xml", warnings)
  const docs: Document[] = []
  for (const rel of rels.values()) {
    if (!REL_COMMENT_AUTHORS.some(t => rel.type.endsWith(t))) continue
    const file = xmlPart(zip, rel.target, warnings)
    if (file) docs.push(parseXml(await readZipEntry(file, "xml"), warnings, rel.target))
  }
  return commentAuthors(docs)
}
