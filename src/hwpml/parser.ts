/** HWPML 2.x 파서 — XML 기반 한컴 문서 (.hwp with XML content) */

import { DOMParser } from "../xml/dom.js"
import type { IRBlock, IRCell, IRTable, InternalParseResult, ParseOptions, ParseWarning, WarningCode, DocumentMetadata, OutlineItem } from "../types.js"
import { blocksToMarkdown, buildTable, MAX_COLS, MAX_TABLE_CELLS, newTableCellBudget, tableBudgetWarning } from "../table/builder.js"
import { parsePageRange } from "../page-range.js"
import { KordocError, escapeLinkLabel, stripDtd } from "../utils.js"
import type { CellContext } from "../types.js"
import { MAX_XML_DEPTH, localName, findChildByLocalName as findChild, rawTextContent as textContent } from "../shared/xml.js"
import { firstCommandToken, linkFieldHref } from "../shared/field-command.js"
import { isRenderedAutoNum, noteAutoNumText, type NoteNumberFormat } from "../hwpx/notes.js"
import { ParaHeads, upperSnake } from "./heads.js"
import { inlineObjectText, irText, SIDE_STORIES } from "./inline.js"

const MAX_TABLE_ROWS = 5000
const MAX_TABLE_COLS = 500
const MAX_HWPML_BYTES = 50 * 1024 * 1024  // 50MB 상한

/** 한글이 쓰는 저장 날짜 "2019년 9월 6일 금요일 오후 5:03:01" → 시간대 없는 ISO 8601(저장한 PC 의 시각). 모르는 꼴은 그대로 */
function isoDate(text: string): string {
  const m = /^(\d{4})년 (\d{1,2})월 (\d{1,2})일 \S요일 (오전|오후) (\d{1,2}):(\d{2}):(\d{2})$/.exec(text)
  if (!m) return text
  const two = (n: number | string) => String(n).padStart(2, "0")
  return `${m[1]}-${two(m[2])}-${two(m[3])}T${two(Number(m[5]) % 12 + (m[4] === "오후" ? 12 : 0))}:${m[6]}:${m[7]}`
}

/**
 * 깊이 상한에서 글을 버렸나. 각주 안 표 안 각주 … 가 25겹쯤에서 끊겨도 말없이 성공했다. 파싱은 동기라 진입점에서 내리고
 * 끝에서 한 번 PARTIAL_PARSE 로 알린다
 */
let depthCut = false
/** 상한에서 돌아가는 요소 안에 글이 있으면 적는다 */
function cutDeep(node: Element): void {
  if (!depthCut && textContent(node).trim()) depthCut = true
}

/**
 * 문서 표 칸 예산(HWP·HWPX 와 같은 claimTableCells). depthCut 처럼 진입점에서 새로 만들고 끝에서 한 번 알린다. 종전엔 표마다
 * 격자를 따로 깔아 칸 수의 수십 배 빈 격자(첫 행만 칸 200개인 1만 행 표 = 200만 칸)가 표 수만큼 곱해졌다
 */
let tableBudget = newTableCellBudget()

/** 문단 머리(개요 수준·번호·글머리표). depthCut 처럼 진입점에서 새로 만든다 */
let heads: ParaHeads

/** 읽는 중에 나온 경고. 칸 글은 여러 번 읽으므로 같은 글은 한 번만 남긴다 */
let notices = new Map<string, ParseWarning>()
const notice = (code: WarningCode, message: string): void => { notices.set(message, { message, code }) }
/** 내지 않는 이야기에 글이 있었다 */
function skipStory(el: Element): void {
  const tag = localName(el)
  if (tag === "FOOTNOTE" || tag === "ENDNOTE" || !textContent(el).trim()) return
  notice("HIDDEN_TEXT_FILTERED", tag === "HIDDENCOMMENT" ? "숨은 설명 텍스트 제외: HIDDENCOMMENT" : tag === "SECDEF" ? "바탕쪽 텍스트 본문 제외: MASTERPAGE" : "머리말·꼬리말 텍스트 본문 제외: HEADER·FOOTER")
}

/** HWPML 문서 파싱 진입점 */
export function parseHwpmlDocument(buffer: ArrayBuffer, options?: ParseOptions): InternalParseResult {
  if (buffer.byteLength > MAX_HWPML_BYTES) {
    throw new KordocError(`HWPML 파일 크기 초과 (${(buffer.byteLength / 1024 / 1024).toFixed(1)}MB > 50MB)`)
  }
  const text = new TextDecoder("utf-8").decode(buffer).replace(/^\uFEFF/, "")

  // &nbsp; 엔티티 치환 (DOCTYPE 제거 전에 처리)
  const normalized = text.replace(/&nbsp;/g, "&#160;")
  const xml = stripDtd(normalized)

  const warnings: ParseWarning[] = []
  const parser = new DOMParser({
    onError: (_level: string, msg: string) => {
      warnings.push({ message: `HWPML XML 파싱 경고: ${msg}`, code: "MALFORMED_XML" })
    },
  } as ConstructorParameters<typeof DOMParser>[0])

  const doc = parser.parseFromString(xml, "text/xml")
  if (!doc.documentElement) {
    return { markdown: "", blocks: [], warnings }
  }

  const root = doc.documentElement as unknown as Element

  // ─── 메타데이터 추출 ──────────────────────────────────
  const metadata: DocumentMetadata = {}
  const head = findChild(root, "HEAD")
  const docSummary = (head && findChild(head, "DOCSUMMARY")) ?? findChild(root, "DOCSUMMARY")
  if (docSummary) {
    const title = findChild(docSummary, "TITLE")
    const author = findChild(docSummary, "AUTHOR")
    const date = findChild(docSummary, "DATE")
    if (title) metadata.title = textContent(title).trim()
    if (author) metadata.author = textContent(author).trim()
    if (date) metadata.createdAt = isoDate(textContent(date).trim()) || undefined
  }

  // ─── HEAD: 문단 머리(개요·번호·글머리표) ───────────────
  heads = new ParaHeads(root)
  notices = new Map()

  // ─── BODY 파싱 ────────────────────────────────────────
  const body = findChild(root, "BODY")
  if (!body) {
    return { markdown: "", blocks: [], metadata, warnings }
  }

  const blocks: IRBlock[] = []
  // 쪽 = 구역(SECTION). pageCount 를 내야 parse 가 문서와 겹치지 않는 쪽 범위를 PARTIAL_PARSE 로 알린다(HWPX 와 같다)
  metadata.pageCount = countSections(body)
  const pageFilter = options?.pages ? parsePageRange(options.pages, metadata.pageCount) : null
  let sectionIdx = 0
  let pictures = 0, oles = 0
  depthCut = false
  tableBudget = newTableCellBudget()

  const children = body.childNodes
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as Element
    if (el.nodeType !== 1) continue
    if (localName(el) !== "SECTION") continue

    sectionIdx++
    if (pageFilter && !pageFilter.has(sectionIdx)) continue

    parseSection(el, blocks, sectionIdx, warnings, options?.keepTrailingEmptyCols ?? false)
    pictures += el.getElementsByTagName("PICTURE").length
    oles += el.getElementsByTagName("OLE").length
  }
  if (pictures && options?.images !== false) notice("SKIPPED_IMAGE", `그림 ${pictures}개 제외: HWPML 그림은 읽지 않습니다`)
  if (oles) notice("SKIPPED_OLE", `OLE 개체 ${oles}개 제외: HWPML OLE 개체는 읽지 않습니다`)
  warnings.push(...notices.values())
  if (depthCut) warnings.push({ message: "중첩(각주 안 각주·표 안 표)이 깊이 상한을 넘어 그 안쪽 글 일부를 읽지 못했습니다", code: "PARTIAL_PARSE" })
  const budgetWarning = tableBudgetWarning(tableBudget)
  if (budgetWarning) warnings.push(budgetWarning)

  // ─── 헤딩 트리(outline) 구성 ──────────────────────────
  const outline: OutlineItem[] = blocks
    .filter(b => b.type === "heading" && b.text)
    .map(b => ({ level: b.level ?? 1, text: b.text!, pageNumber: b.pageNumber }))

  const markdown = blocksToMarkdown(blocks, { tableFormat: options?.tableFormat })
  return {
    markdown,
    blocks,
    metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    outline: outline.length > 0 ? outline : undefined,
    warnings: warnings.length > 0 ? warnings : undefined,
  }
}

// ─── 섹션 파싱 ───────────────────────────────────────────

function parseSection(
  section: Element,
  blocks: IRBlock[],
  sectionNum: number,
  warnings: ParseWarning[],
  keep: boolean,
): void {
  const secDef = section.getElementsByTagName("SECDEF")[0]
  heads.outlineId = secDef?.getAttribute("OutlineShape") ?? "1"
  walkContent(section, blocks, sectionNum, warnings, keep)
}

/** 콘텐츠 노드를 재귀적으로 순회하여 IRBlock 생성 */
function walkContent(
  node: Element,
  blocks: IRBlock[],
  sectionNum: number,
  warnings: ParseWarning[],
  keep: boolean,
  depth: number = 0,
): void {
  if (depth > MAX_XML_DEPTH) return cutDeep(node)
  const children = node.childNodes
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as Element
    if (el.nodeType !== 1) continue
    const tag = localName(el)

    if (SIDE_STORIES.has(tag)) {
      // 머리글/바닥글·숨은 설명·바탕쪽: 텍스트 콘텐츠 무시
      skipStory(el)
      continue
    }

    if (tag === "P") {
      parseParagraph(el, blocks, sectionNum)
      // HML의 표는 <P><TEXT>… 안에 앵커로 들어있다 — 텍스트만 뽑고 지나치면
      // 표 전체가 소실된다 (해수부 공고 코퍼스에서 recall 0.23 실측)
      walkTablesInP(el, blocks, sectionNum, warnings, keep, depth + 1)
      continue
    }

    if (tag === "TABLE") {
      parseTable(el, blocks, sectionNum, warnings, keep)
      continue
    }

    // PARALIST, SUBLIST, SECTION 내부 등 — 재귀
    if (tag === "PARALIST" || tag === "SECTION" || tag === "COLDEF") {
      walkContent(el, blocks, sectionNum, warnings, keep, depth + 1)
      continue
    }

    // TEXT, SECDEF 등 내부에서도 P/TABLE이 중첩될 수 있음 — 재귀
    walkContent(el, blocks, sectionNum, warnings, keep, depth + 1)
  }
}

/**
 * P 내부의 TABLE 앵커와 글상자 문단, 그림·도형 캡션 수집 (문단 텍스트는 parseParagraph 소관).
 * FOOTNOTE/ENDNOTE/HEADER/FOOTER 하위는 제외: 각주 글(안의 표 포함)은 collectCharText가
 * 문단의 각주로 이미 수집하므로 내부 표까지 올리면 중복·순서 왜곡.
 */
function walkTablesInP(
  node: Element,
  blocks: IRBlock[],
  sectionNum: number,
  warnings: ParseWarning[],
  keep: boolean,
  depth: number = 0,
): void {
  if (depth > MAX_XML_DEPTH) return cutDeep(node)
  const children = node.childNodes
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as Element
    if (el.nodeType !== 1) continue
    const tag = localName(el)
    if (tag === "TABLE") {
      parseTable(el, blocks, sectionNum, warnings, keep)
      continue
    }
    if (SIDE_STORIES.has(tag)) continue
    if (tag === "DRAWTEXT") {
      // 글상자 글은 개체가 놓인 문단 뒤에 제 문단으로(HWP5·HWPX 와 같다). 종전엔 앞뒤 문장에 빈칸 없이 붙었다
      walkContent(el, blocks, sectionNum, warnings, keep, depth + 1)
      continue
    }
    if (tag === "CAPTION") {
      // 그림·도형 캡션(PICTURE·CONTAINER 등 > SHAPEOBJECT > CAPTION)은 개체 자리에 문단으로 (HWPX 도형 캡션과 같다).
      // collectCharText 가 SHAPEOBJECT 를 건너뛰어 캡션 글이 경고 없이 사라졌다. 표 캡션은 parseTable 몫
      const caption = captionText(el)
      if (caption) blocks.push({ type: "paragraph", text: caption, pageNumber: sectionNum })
      continue
    }
    walkTablesInP(el, blocks, sectionNum, warnings, keep, depth + 1)
  }
}

// ─── 단락 파싱 ───────────────────────────────────────────

function parseParagraph(
  el: Element,
  blocks: IRBlock[],
  sectionNum: number,
): void {
  const headingLevel = heads.headingLevel(el)
  const { text, notes } = paragraphParts(el)
  if (!text) return

  const block: IRBlock = headingLevel !== undefined
    ? { type: "heading", text, level: headingLevel, pageNumber: sectionNum }
    : { type: "paragraph", text, pageNumber: sectionNum }
  if (notes.length) block.footnoteText = notes.join("; ")
  blocks.push(block)
}

/**
 * <CHAR> 안 요소 글자. 묶음·고정폭 빈칸(NBSPACE·FWSPACE)은 빈칸, 강제 줄바꿈(LINEBREAK)은 줄바꿈 — 빠뜨리면 "추진<NBSPACE/>배경" 이
 * "추진배경" 으로 붙는다(HWPX nbSpace·fwSpace·lineBreak 와 같은 정책). 하이픈(HYPEN)은 HWP5 0x18 처럼 내지 않는다
 */
function charElementText(e: Element): string {
  switch (localName(e)) {
    case "TAB": return "\t"
    case "NBSPACE": case "FWSPACE": return " "
    case "LINEBREAK": return "\n"
    default: return textContent(e)
  }
}

/**
 * <P> 글(번호·글머리표째)과 그 문단의 각주·미주 글. <TEXT><CHAR> 순회. depth 는 각주 본문으로 들어온 깊이. 각주 안 각주를 따라 이어서 넘겨야
 * 상한(MAX_XML_DEPTH)이 걸린다(각주마다 0 부터 세면 1,000겹 중첩이 호출 스택을 넘겼다)
 */
function paragraphParts(p: Element, depth = 0): { text: string; notes: string[] } {
  const parts: string[] = []
  const notes: string[] = []
  const head = heads.prefix(p)
  collectCharText(p, parts, notes, [], depth)
  const text = parts.join("").trim()
  return { text: text && head ? `${irText(head)} ${text}` : text, notes }
}

/**
 * <P> 에서 텍스트 추출: 표 칸·캡션처럼 평탄화하는 자리. 각주는 글 끝 " (주: …)" 로 접는다
 * (HWPX 칸 문단·HWP5 cellTextFromBlocks 와 같은 모양)
 */
function extractParagraphText(p: Element, depth = 0): string {
  const { text, notes } = paragraphParts(p, depth)
  return notes.length ? `${text} (주: ${notes.join("; ")})`.trim() : text
}

/**
 * AUTONUM 표기: 주석 머리 번호(각주·미주)와 캡션 번호(그림·표·수식)만 그린다. 쪽 번호는 내지 않는다(HWPX notes.ts 와 같은 규칙).
 * 번호 모양(AUTONUMFORMAT)이 없으면 주석은 한컴 기본 "N)", 캡션은 숫자만
 */
function autoNumText(el: Element): string {
  const kind = upperSnake(el.getAttribute("NumberType") ?? "")
  if (!isRenderedAutoNum(kind)) return ""
  const f = findChild(el, "AUTONUMFORMAT")
  const note = kind === "FOOTNOTE" || kind === "ENDNOTE"
  const fmt: NoteNumberFormat = {
    type: upperSnake(f?.getAttribute("Type") || "Digit"),
    userChar: f?.getAttribute("UserChar") ?? "",
    prefixChar: f?.getAttribute("PrefixChar") ?? "",
    suffixChar: f ? f.getAttribute("SuffixChar") ?? "" : note ? ")" : "",
  }
  return noteAutoNumText(el.getAttribute("Number"), fmt)
}

/**
 * 각주·미주(FOOTNOTE·ENDNOTE)는 개체 자리에 본문 참조 부호("1)"), 주석 본문은 머리 번호째 notes 로.
 * HML 은 개체에 번호 속성이 없어 주석 본문 머리 AUTONUM 이 부호를 정한다(한컴은 주석마다 그것을 둔다). 없으면 HWPX 처럼 1
 */
function collectNote(note: Element, parts: string[], notes: string[], depth: number): void {
  // 머리 번호는 이 주석 자신의 것(같은 종류, 안쪽 다른 주석 것 제외)
  const kind = localName(note) === "ENDNOTE" ? "Endnote" : "Footnote"
  const ownerNote = (e: Element): Element | null => {
    let at = e.parentNode as Element | null
    while (at && at.nodeType === 1 && localName(at) !== "FOOTNOTE" && localName(at) !== "ENDNOTE") at = at.parentNode as Element | null
    return at
  }
  const head = Array.from(note.getElementsByTagName("AUTONUM")).find(a => a.getAttribute("NumberType") === kind && ownerNote(a) === note)
  parts.push(irText(head ? autoNumText(head) : noteAutoNumText(null, { type: "DIGIT", userChar: "", prefixChar: "", suffixChar: ")" })))
  // 주석 본문 문단은 공백으로 잇고 안의 표는 평탄화한다(HWPX 주석 본문과 같다). 종전엔 각주 글이 번호 없이 본문·칸 글 사이에 끼어들고
  // 각주 안 표 글은 사라졌다
  const body: string[] = []
  collectCellText(note, body, 0, depth + 1)
  const text = body.filter(Boolean).join(" ").trim()
  if (text) notes.push(text)
}

/** 열린 하이퍼링크: 링크 글이 시작하는 자리(parts)와 주소 */
type OpenLink = { at: number; href?: string }

/** 링크 글을 [글](주소) 로 바꾼다(HWPX·HWP5 와 같은 표기). 글이 없거나 줄이 바뀌는 링크, 낼 수 없는 주소는 글만 둔다 */
function closeLink(parts: string[], links: OpenLink[]): void {
  const link = links.pop(), label = link?.href ? parts.slice(link.at).join("") : ""
  if (!link || !label.trim() || label.includes("\n")) return
  parts.splice(link.at, Infinity, `[${escapeLinkLabel(label)}](${link.href})`)
  links.length = 0 // 링크 안에 링크가 있으면 안쪽 것만
}

function collectCharText(node: Element, parts: string[], notes: string[], links: OpenLink[], depth: number): void {
  if (depth > MAX_XML_DEPTH) return cutDeep(node)
  const children = node.childNodes
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as Element
    if (el.nodeType !== 1) continue
    const tag = localName(el)

    if (tag === "CHAR") {
      // 자식 텍스트 노드 직접 수집. <TAB/>(채움 탭 포함)은 탭 — 빠뜨리면 목차 "사업 개요 및 추진체계<TAB/>3" 의 쪽 번호가
      // 글에 붙는다("추진체계3", formats/hml mof-*. HWPX·HWP5 채움 탭과 같은 정책)
      for (const c of Array.from(el.childNodes)) {
        const t = c.nodeType === 1 ? charElementText(c as Element) : c.nodeType === 3 || c.nodeType === 4 ? c.nodeValue ?? "" : ""
        if (t) parts.push(irText(t))
      }
    } else if (tag === "TABLE" || tag === "PICTURE" || tag === "SHAPEOBJECT" || tag === "DRAWTEXT") {
      // 단락 내 테이블/이미지·도형 캡션·글상자는 별도 블록으로 처리되므로 스킵
    } else if (tag === "FOOTNOTE" || tag === "ENDNOTE") {
      collectNote(el, parts, notes, depth)
    } else if (SIDE_STORIES.has(tag)) {
      // 머리말·꼬리말·숨은 설명·바탕쪽(SECDEF 안)은 TEXT 의 자식이다. 종전엔 따라 들어가 그 글이 본문 문장에 빈칸 없이 붙었다
      skipStory(el)
    } else if (tag === "FIELDBEGIN" && el.getAttribute("Type") === "Hyperlink") {
      links.push({ at: parts.length, href: linkFieldHref(firstCommandToken(el.getAttribute("Command") ?? "")) })
    } else if (tag === "FIELDEND" && el.getAttribute("Type") === "Hyperlink") {
      closeLink(parts, links)
    } else if (tag === "AUTONUM") {
      // 자동 번호: 주석 머리·캡션 번호만, 쪽 번호 등은 스킵
      const t = autoNumText(el)
      if (t) parts.push(irText(t))
    } else {
      const t = inlineObjectText(el, notice)
      if (t === undefined) collectCharText(el, parts, notes, links, depth + 1)
      else if (t) parts.push(t)
    }
  }
}

// ─── 테이블 파싱 ─────────────────────────────────────────

function parseTable(
  el: Element,
  blocks: IRBlock[],
  sectionNum: number,
  warnings: ParseWarning[],
  keep: boolean,
): void {
  const refused = tableBudget.refused
  const table = buildHmlTable(el, warnings, keep, 0)
  if (!table) {
    // 칸 예산에 걸린 표는 표 자리에 칸 글(캡션 포함)을 문단으로(중첩 표의 평탄화 폴백과 같다)
    if (tableBudget.refused > refused) {
      const parts: string[] = []
      collectCellText(el, parts, 0)
      for (const text of parts) if (text.trim()) blocks.push({ type: "paragraph", text: text.trim(), pageNumber: sectionNum })
    }
    return
  }

  // 표 캡션(SHAPEOBJECT > CAPTION) — 파서가 이제껏 버리던 도형 캡션 텍스트를
  // 별도 문단으로 보존한다. collectCharText가 SHAPEOBJECT를 통째로 스킵해
  // 표 주석("※ …참조" 등)이 소실됐다. Side=Top/Left면 표 앞, 그 외는 뒤.
  const caption = extractShapeCaption(el)
  if (caption.text && caption.before) {
    blocks.push({ type: "paragraph", text: caption.text, pageNumber: sectionNum })
  }
  blocks.push({ type: "table", table, pageNumber: sectionNum })
  if (caption.text && !caption.before) {
    blocks.push({ type: "paragraph", text: caption.text, pageNumber: sectionNum })
  }
}

/** 셀 안 중첩표 최대 단계 — hwp5 MAX_NEST_DEPTH와 같은 취지의 표 중첩 상한 */
const MAX_TABLE_NEST = 8

/**
 * TABLE 요소 → IRTable. 셀 안 중첩표는 hwpx table-build 방식대로 IRCell.blocks에
 * IRBlock(type:'table')로 구조 보존하고, IRCell.text에는 하위 호환용 평탄화
 * 텍스트를 그대로 남긴다 (종전 전면 평탄화의 구조 소실 해소).
 */
function buildHmlTable(
  el: Element,
  warnings: ParseWarning[],
  keep: boolean,
  tableDepth: number,
): IRTable | null {
  const cells: CellContext[] = []
  const structured: { ctx: CellContext; cellBlocks: IRBlock[] }[] = []

  // <ROW> → <CELL> 순회
  let rowIdx = -1
  const children = el.childNodes
  for (let i = 0; i < children.length; i++) {
    const rowEl = children[i] as Element
    if (rowEl.nodeType !== 1 || localName(rowEl) !== "ROW") continue
    rowIdx++

    const rowCells = rowEl.childNodes
    for (let j = 0; j < rowCells.length; j++) {
      const cellEl = rowCells[j] as Element
      if (cellEl.nodeType !== 1 || localName(cellEl) !== "CELL") continue

      const colAddr = parseInt(cellEl.getAttribute("ColAddr") ?? "0", 10) || 0
      // 행 주소가 없거나 음수면 그 칸이 든 ROW 차례 (종전 0: 모든 행 칸이 첫 행 칸에 합쳐졌다)
      const rawRowAddr = parseInt(cellEl.getAttribute("RowAddr") ?? "", 10)
      const rowAddr = rawRowAddr >= 0 ? rawRowAddr : rowIdx
      // colSpan/rowSpan 클램핑: NaN, 음수, 과대값 방어
      const colSpan = Math.min(Math.max(1, parseInt(cellEl.getAttribute("ColSpan") ?? "1", 10) || 1), MAX_TABLE_COLS)
      const rowSpan = Math.min(Math.max(1, parseInt(cellEl.getAttribute("RowSpan") ?? "1", 10) || 1), MAX_TABLE_ROWS)

      // 셀 텍스트: PARALIST > P 재귀 추출 (blocks 유무와 무관하게 종전 평탄화 유지)
      const cellText = extractCellText(cellEl)
      const ctx: CellContext = { text: cellText, colSpan, rowSpan, colAddr, rowAddr }
      cells.push(ctx)

      // 중첩표가 있는 셀만 blocks 구성 — 평문 셀은 text 평탄화로 충분 (blocks 무게 억제)
      if (tableDepth < MAX_TABLE_NEST && cellHasNestedTable(cellEl, 0)) {
        const cellBlocks: IRBlock[] = []
        collectCellBlocks(cellEl, cellBlocks, warnings, keep, 0, tableDepth)
        if (cellBlocks.some(b => b.type === "table")) structured.push({ ctx, cellBlocks })
      }
    }
  }

  if (cells.length === 0) return null

  // 격자 크기는 실제 ROW 수·칸 주소로 잰다. 선언값(RowCount·ColCount)은 쓰지 않는다. 없거나 0 이면 표 글이 경고 없이 사라졌고,
  // 음수면 문서 전체가 PARSE_ERROR, 선언 상한(5,000행·500열)을 넘으면 실제 행이 1개여도 표를 통째로 버렸다.
  // 열은 builder 상한(MAX_COLS), 행은 실제 ROW·칸 수와 칸 예산(MAX_TABLE_CELLS) 안. 그 밖 칸 글은 마지막 행·열 칸에 합치고
  // TRUNCATED_TABLE 로 알린다(HWP5 buildAddressedTable 과 같은 규칙, 종전엔 200열 밖 칸이 경고 없이 마지막 열에 합쳐졌다)
  let rows = rowIdx + 1, cols = 1
  for (const cell of cells) {
    rows = Math.max(rows, cell.rowAddr! + 1)
    cols = Math.max(cols, cell.colAddr! + 1)
  }
  cols = Math.min(cols, MAX_COLS)
  rows = Math.min(rows, rowIdx + 1 + cells.length, Math.floor(MAX_TABLE_CELLS / cols))
  const folded = cells.filter(c => c.rowAddr! >= rows || c.colAddr! >= cols).length
  if (folded > 0) {
    warnings.push({ message: `표 칸 ${folded}개가 격자 상한(행 ${rows}·열 ${MAX_COLS}·칸 ${MAX_TABLE_CELLS}) 밖이라 마지막 칸에 글을 합쳤습니다`, code: "TRUNCATED_TABLE" })
  }

  // 셀은 colAddr/rowAddr 절대좌표를 가지므로 buildTable direct 모드에 그대로 위임.
  // (구 구현은 주소 없는 filler를 채운 수동 그리드를 넘겼는데, direct 모드가 filler의
  // 기본 주소 (0,0)으로 첫 셀을 덮어써 병합 헤더 텍스트가 증발했다). 격자 밖 행 칸은 마지막 행으로 (열은 builder 가 마지막 열로 접는다)
  const cellRows: CellContext[][] = Array.from({ length: rows }, () => [])
  for (const cell of cells) {
    cell.rowAddr = Math.min(cell.rowAddr!, rows - 1)
    cellRows[cell.rowAddr].push(cell)
  }

  const refused = tableBudget.refused
  const table = buildTable(cellRows, { keepAnchoredEmptyCols: keep, maxRows: rows, budget: tableBudget })
  if (tableBudget.refused > refused) return null

  // 중첩표 blocks 부착 — HML CELL은 절대좌표가 항상 있으므로 좌표 우선,
  // 좌표 셀의 텍스트가 다르면(빌더 정규화 등) 텍스트+스팬 매칭 폴백.
  // 못 찾으면 미부착 — 평탄화 텍스트가 이미 내용을 보존하므로 유실은 없다.
  if (structured.length > 0) {
    const claimed = new Set<IRCell>()
    for (const { ctx, cellBlocks } of structured) {
      let target: IRCell | undefined = table.cells[ctx.rowAddr ?? -1]?.[ctx.colAddr ?? -1]
      if (!target || claimed.has(target) || target.text !== ctx.text) {
        target = undefined
        outer: for (const irRow of table.cells) {
          for (const cand of irRow) {
            if (!claimed.has(cand) && cand.text === ctx.text && cand.colSpan === ctx.colSpan && cand.rowSpan === ctx.rowSpan) {
              target = cand
              break outer
            }
          }
        }
      }
      if (!target) continue
      claimed.add(target)
      target.blocks = cellBlocks
    }
  }

  return table
}

/** 셀 하위에 TABLE 존재 여부 (각주류 제외) — blocks 구성 여부 사전 판별 */
function cellHasNestedTable(node: Element, depth: number): boolean {
  if (depth > 20) return false
  const children = node.childNodes
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as Element
    if (el.nodeType !== 1) continue
    const tag = localName(el)
    if (tag === "TABLE") return true
    if (SIDE_STORIES.has(tag)) continue
    if (cellHasNestedTable(el, depth + 1)) return true
  }
  return false
}

/** 셀 내부를 DOM 순서대로 IRBlock 목록으로 — 문단 텍스트 + 중첩표(구조 보존) */
function collectCellBlocks(
  node: Element,
  out: IRBlock[],
  warnings: ParseWarning[],
  keep: boolean,
  depth: number,
  tableDepth: number,
): void {
  if (depth > 20) return cutDeep(node)
  const children = node.childNodes
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as Element
    if (el.nodeType !== 1) continue
    const tag = localName(el)

    if (tag === "P") {
      const t = extractParagraphText(el)
      if (t) out.push({ type: "paragraph", text: t })
      collectNestedTableBlocks(el, out, warnings, keep, depth + 1, tableDepth)
    } else if (tag === "TABLE") {
      pushNestedTableBlock(el, out, warnings, keep, tableDepth)
    } else {
      collectCellBlocks(el, out, warnings, keep, depth + 1, tableDepth)
    }
  }
}

/** P 하위의 TABLE·도형 캡션만 찾아 구조 블록으로. 각주류는 extractParagraphText가 이미 수집 */
function collectNestedTableBlocks(
  node: Element,
  out: IRBlock[],
  warnings: ParseWarning[],
  keep: boolean,
  depth: number,
  tableDepth: number,
): void {
  if (depth > 20) return cutDeep(node)
  const children = node.childNodes
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as Element
    if (el.nodeType !== 1) continue
    const tag = localName(el)
    if (tag === "TABLE") {
      pushNestedTableBlock(el, out, warnings, keep, tableDepth)
      continue
    }
    if (SIDE_STORIES.has(tag)) continue
    if (tag === "DRAWTEXT") {
      collectCellBlocks(el, out, warnings, keep, depth + 1, tableDepth)
      continue
    }
    if (tag === "CAPTION") {
      // 칸 안 그림·도형 캡션은 본문 walkTablesInP 와 같이 개체 자리 문단으로
      const caption = captionText(el)
      if (caption) out.push({ type: "paragraph", text: caption })
      continue
    }
    collectNestedTableBlocks(el, out, warnings, keep, depth + 1, tableDepth)
  }
}

/** 중첩 TABLE → IRBlock(type:'table'). 빌드 불가(빈 표·크기 초과)면 평탄화 텍스트 폴백 */
function pushNestedTableBlock(
  el: Element,
  out: IRBlock[],
  warnings: ParseWarning[],
  keep: boolean,
  tableDepth: number,
): void {
  const nested = buildHmlTable(el, warnings, keep, tableDepth + 1)
  if (nested) {
    const cap = extractShapeCaption(el)
    if (cap.text) nested.caption = cap.text
    out.push({ type: "table", table: nested })
    return
  }
  const parts: string[] = []
  collectCellText(el, parts, 0)
  const flat = parts.filter(Boolean).join("\n").trim()
  if (flat) out.push({ type: "paragraph", text: flat })
}

/** 표의 SHAPEOBJECT > CAPTION 텍스트 + 배치(Side) 추출 */
function extractShapeCaption(tableEl: Element): { text: string; before: boolean } {
  const shape = findChild(tableEl, "SHAPEOBJECT")
  const caption = shape && findChild(shape, "CAPTION")
  if (!caption) return { text: "", before: false }
  const side = caption.getAttribute("Side") ?? ""
  return { text: captionText(caption), before: side === "Top" || side === "Left" }
}

/** CAPTION 글: 캡션 문단을 줄로 잇는다(안의 표는 평탄화). noteDepth 는 collectCellText 와 같다 */
function captionText(caption: Element, noteDepth = 0): string {
  const parts: string[] = []
  collectCellText(caption, parts, 0, noteDepth)
  return parts.filter(Boolean).join("\n").trim()
}

/** 셀 내부 텍스트 추출 — PARALIST > P 재귀, 중첩 테이블은 평탄화 */
function extractCellText(cellEl: Element): string {
  const textParts: string[] = []
  collectCellText(cellEl, textParts, 0)
  return textParts.filter(Boolean).join("\n").trim()
}

/** noteDepth: 각주 본문에서 불렸을 때 바깥 글 깊이(각주 안 각주로 이어 넘긴다, paragraphParts). 칸 안 깊이 상한(20)과 따로 센다 */
function collectCellText(node: Element, parts: string[], depth: number, noteDepth = 0): void {
  if (depth > 20) return cutDeep(node)
  const children = node.childNodes
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as Element
    if (el.nodeType !== 1) continue
    const tag = localName(el)

    if (tag === "P") {
      const t = extractParagraphText(el, noteDepth && noteDepth + depth)
      if (t) parts.push(t)
      // P 안에 앵커된 중첩표 — 텍스트 평탄화 (안내 박스가 1×1 표로 흔함)
      collectNestedTableText(el, parts, depth + 1, noteDepth)
    } else if (tag === "TABLE") {
      // 중첩 테이블 — 셀 문단 텍스트로 평탄화 (구 "[중첩 테이블]" 마커는 내용 소실)
      collectCellText(el, parts, depth + 1, noteDepth)
    } else {
      collectCellText(el, parts, depth + 1, noteDepth)
    }
  }
}

/** P 하위의 TABLE·도형 캡션만 찾아 텍스트 평탄화. 각주류는 extractParagraphText가 이미 수집 */
function collectNestedTableText(node: Element, parts: string[], depth: number, noteDepth = 0): void {
  if (depth > 20) return cutDeep(node)
  const children = node.childNodes
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as Element
    if (el.nodeType !== 1) continue
    const tag = localName(el)
    if (tag === "TABLE") {
      collectCellText(el, parts, depth + 1, noteDepth)
      continue
    }
    if (SIDE_STORIES.has(tag)) continue
    if (tag === "DRAWTEXT") {
      collectCellText(el, parts, depth + 1, noteDepth)
      continue
    }
    if (tag === "CAPTION") {
      // 칸 안 그림·도형 캡션. 종전엔 SHAPEOBJECT 아래라 칸 글에서 빠졌다
      const caption = captionText(el, noteDepth && noteDepth + depth)
      if (caption) parts.push(caption)
      continue
    }
    collectNestedTableText(el, parts, depth + 1, noteDepth)
  }
}

// ─── XML 유틸 ────────────────────────────────────────────
// localName/findChild(=findChildByLocalName)/textContent(=rawTextContent)는 shared/xml.ts 공용

function countSections(body: Element): number {
  let count = 0
  const children = body.childNodes
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as Element
    if (el.nodeType === 1 && localName(el) === "SECTION") count++
  }
  return count
}
