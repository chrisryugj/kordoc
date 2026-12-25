/**
 * DOCX (Office Open XML Document) 파서
 *
 * ZIP + XML 구조를 jszip + XML 파서(src/xml/dom)로 파싱하여 IRBlock[]로 변환.
 * w:p → paragraph/heading, w:tbl → table, w:drawing → image.
 */

import type JSZip from "jszip"
import type {
  IRBlock, DocumentMetadata, InternalParseResult,
  ParseOptions, ParseWarning, InlineStyle, MemoNote,
} from "../types.js"
import { KordocError, precheckZipSize, unzipLimitBytes } from "../utils.js"
import { blocksToMarkdown, newTableCellBudget, tableBudgetWarning, type TableCellBudget } from "../table/builder.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { docxComments } from "./comments.js"
import { locateMemoBlocks } from "../memo-notes.js"
import { invisibleLog, reportInvisible } from "../invisible-text.js"
import { collectDocxInvisible, docxGrounds, INVISIBLE_RUN_HINT, type DocxGrounds } from "./invisible.js"
import { blockTextLength, spendText, textBudget, xmlTextLength } from "../text-budget.js"
import { parsePageRange } from "../page-range.js"
import { depthCutWarning } from "../shared/xml.js"
import { excelObjects } from "../shared/excel-object.js"
import { openOoxml } from "../shared/ooxml-package.js"
import { blipEmbedId, dropPlaceholderContent, effectiveChildElements, findElements, getAttr, getChildElements, glossaryPlaceholderText, joinDeletedParagraphs, matchesLocal, parseXml } from "./xml.js"
import { parseNumbering, parseRels, parseStyles, type NumberingInfo, type StyleInfo } from "./parts.js"
import { formFieldValue, HIDDEN_RUN_RE, markStyleHidden, parseFootnotes } from "./inline.js"
import { collectTextboxParagraphs, endSection, nestBulletItems, parseParagraph, parseTable } from "./blocks.js"
import {
  MEDIA_PART_RE, NEVER_READ_RE, buildImageMap, emitParagraphGraphics, emitParagraphImages, imageAltOf, loadExcelObjects, loadGraphicParts, xmlPartFile,
} from "./images.js"

/** ZIP 압축 해제 누적 최대 크기 (100MB) — ZIP bomb 방지 */
const MAX_DECOMPRESS_SIZE = unzipLimitBytes(100 * 1024 * 1024)

interface RenderedPageBreaks {
  /** 첫 글자 앞 표지 수 — 요소가 새 쪽에서 시작한다 */
  leading: number
  /** 첫 글자 뒤 표지 수 — 다음 요소부터 새 쪽이다 */
  trailing: number
  /** 그림(a:blip·v:imagedata) → 그 앞 표지 수. 글 뒤 표지 다음의 그림은 문단과 다른 쪽에 있다 */
  imageBreaks: Map<Element, number>
  text: boolean
  inside?: boolean
}

/**
 * 블록 요소 하나에 든 Word 조판 쪽 나눔 표지(w:lastRenderedPageBreak)를 센다.
 * 명시 나눔(w:br type="page"·w:pageBreakBefore)은 따로 세지 않는다 — 표지가 빠진 문서는 app.xml Pages 대조에서 걸러진다.
 * 글상자(w:txbxContent)는 본문 쪽 흐름 밖이고 mc:Fallback 은 Choice 의 사본이라 건너뛴다.
 */
function countRenderedPageBreaks(
  node: Element,
  acc: RenderedPageBreaks = { leading: 0, trailing: 0, imageBreaks: new Map(), text: false },
  depth = 0,
): RenderedPageBreaks {
  if (depth > 40) return acc
  for (const el of effectiveChildElements(node)) {
    if (matchesLocal(el, "txbxContent") || matchesLocal(el, "Fallback")) continue
    if (matchesLocal(el, "lastRenderedPageBreak")) {
      if (acc.text) acc.trailing++
      else acc.leading++
    } else if (matchesLocal(el, "t") && el.textContent) {
      if (acc.trailing) acc.inside = true
      acc.text = true
    } else if (matchesLocal(el, "blip") || matchesLocal(el, "imagedata")) {
      acc.imageBreaks.set(el, acc.leading + acc.trailing)
    } else {
      countRenderedPageBreaks(el, acc, depth + 1)
    }
  }
  return acc
}

/** 쪽을 걸치는 글 문단은 실행 중간의 쪽 표지에서도 가른다. 문단 번호·제목은 첫 조각에만 둔다.
 *  필드나 개체가 걸치는 문단은 임의로 가르지 않고 호출부에서 근사임을 알린다. */
function splitTextParagraph(p: Element, leading: number): Element[] | undefined {
  const pieces = [p.cloneNode(false) as Element]
  let current = pieces[0]
  for (const el of effectiveChildElements(p)) {
    if (matchesLocal(el, "pPr")) { current.appendChild(el.cloneNode(true)); continue }
    if (!matchesLocal(el, "r")) return
    const children = effectiveChildElements(el)
    const style = children.find(c => matchesLocal(c, "rPr"))
    let run: Element | undefined
    for (const child of children) {
      if (child === style) continue
      if (matchesLocal(child, "lastRenderedPageBreak")) {
        if (leading > 0) { leading--; continue }
        current = p.cloneNode(false) as Element
        pieces.push(current)
        run = undefined
        continue
      }
      if (!["t", "tab", "br", "cr", "noBreakHyphen", "sym"].includes(child.localName)) return
      if (!run) {
        run = el.cloneNode(false) as Element
        if (style) run.appendChild(style.cloneNode(true))
        current.appendChild(run)
      }
      run.appendChild(child.cloneNode(true))
    }
  }
  return pieces
}

/** Word 가 저장할 때 적은 쪽 수(docProps/app.xml Pages). 없거나 읽지 못하면 undefined */
async function readSavedPageCount(zip: JSZip): Promise<number | undefined> {
  const file = zip.file("docProps/app.xml")
  if (!file) return undefined
  try {
    const text = parseXml(await readZipEntry(file, "text")).getElementsByTagNameNS("*", "Pages")[0]?.textContent?.trim()
    return text && /^\d+$/.test(text) ? Number(text) : undefined
  } catch {
    return undefined
  }
}

// ─── 메인 파서 ─────────────────────────────────────────

/** 글로서리 문서(본문 관계 glossaryDocument, 보통 word/glossary/document.xml)의 콘텐츠 컨트롤 안내문 글. 없으면 빈 표 */
async function readGlossaryPlaceholders(zip: JSZip, rels: Map<string, string>, warnings: ParseWarning[]): Promise<Map<string, string>> {
  const target = [...rels.values()].find(t => /(?:^|\/)glossary\/[^/]+\.xml$/i.test(t))
  const path = !target ? "word/glossary/document.xml" : target.startsWith("/") ? target.slice(1) : `word/${target}`
  const file = xmlPartFile(zip, path, warnings)
  return file ? glossaryPlaceholderText(parseXml(await readZipEntry(file, "text"), warnings, path)) : new Map()
}

/** 본문 밖 파트(머리글·바닥글·각주·미주)의 관계 표. 관계 id 는 파트마다 따로라 본문 관계로는 찾을 수 없다.
 *  없거나 읽지 못하면 빈 표: 관계는 링크 주소에만 쓰니 그 파트의 글은 그대로 낸다 */
async function readPartRels(zip: JSZip, path: string, warnings: ParseWarning[]): Promise<Map<string, string>> {
  const file = zip.file(path.replace(/([^/]+)$/, "_rels/$1.rels"))
  if (!file) return new Map()
  try {
    return parseRels(await readZipEntry(file, "text"), warnings, file.name)
  } catch (err) {
    warnings.push({ code: "PARTIAL_PARSE", message: `DOCX 관계(${file.name}) 읽기 실패, 링크 주소 생략: ${err instanceof Error ? err.message : String(err)}` })
    return new Map()
  }
}

// ─── 머리글·바닥글 ──────────────────────────────────────

/**
 * 머리글·바닥글 — 절 속성(sectPr)이 참조하는 header*.xml·footer*.xml 의 문단·표를 문서당 1회 낸다. HWPX 머리말 정책과 같다
 * (머리글은 본문 앞, 바닥글은 본문 뒤, 같은 글은 한 번 — 여러 절·첫 쪽·짝수 쪽 판이 같은 글을 되풀이한다). 종전엔 버려서
 * 머리글에만 있는 회사명·문서 종류·표준 번호가 사라졌다(formats docx 36건 중 6건: "Kintetsu World Express(Korea), Inc."·
 * "Request for Proposal"·"KS X ISO 704:2022"·학회지 권호·용지 규격). 쪽 번호 필드는 collectInline 이 빼고, 그림(로고)은 내지 않는다.
 * 제목 스타일 문단도 본문 개요가 아니므로 일반 문단으로 낸다.
 */
async function parseHeaderFooterBlocks(
  zip: JSZip,
  doc: Document,
  rels: Map<string, string>,
  kind: "header" | "footer",
  styles: Map<string, StyleInfo>,
  numbering: Map<string, Map<number, NumberingInfo>>,
  footnotes: Map<string, string>,
  warnings: ParseWarning[],
  countText: (root: Node) => void,
  tableBudget: TableCellBudget,
  prepare: (part: Document, xml: string) => Promise<void>,
): Promise<IRBlock[]> {
  const out: IRBlock[] = []
  const seenParts = new Set<string | JSZip.JSZipObject>()
  const seenText = new Set<string>()
  for (const ref of findElements(doc, `${kind}Reference`)) {
    const target = rels.get(getAttr(ref, "id") ?? "")
    if (!target) continue
    const path = target.startsWith("/") ? target.slice(1) : `word/${target}`
    const file = seenParts.has(path) ? null : xmlPartFile(zip, path, warnings)
    seenParts.add(path)
    if (!file || seenParts.has(file)) continue // 이름만 다른 같은 파트("0/../header1.xml")
    seenParts.add(file)
    const xml = await readZipEntry(file, "text")
    const partDoc = parseXml(xml, warnings, path)
    // Word 머리글 서식("[여기에 입력]")도 채우지 않은 콘텐츠 컨트롤 안내문이다
    await prepare(partDoc, xml)
    countText(partDoc)
    const partRels = await readPartRels(zip, path, warnings)
    const found: IRBlock[] = []
    for (const el of partDoc.documentElement ? effectiveChildElements(partDoc.documentElement) : []) {
      if (matchesLocal(el, "p")) {
        for (const p of [el].concat(collectTextboxParagraphs(el))) {
          const b = parseParagraph(p, styles, numbering, footnotes, partRels)
          if (b) found.push(b.type === "heading" ? { type: "paragraph", text: b.text } : b)
        }
      } else if (matchesLocal(el, "tbl")) {
        for (const t of parseTable(el, styles, numbering, footnotes, partRels, undefined, tableBudget)) found.push(t)
      }
    }
    depthCutWarning(partDoc, `DOCX ${path}`, warnings)
    // 쪽 번호 크롬 — 쪽 번호 필드가 있고 남은 글에 문자가 없으면("－ii－"·"- 7 -" → "－－"·"- -") 통째로 뺀다 (HWPX hasPageAutoNum 과 같은 판정)
    const hasPageField = /(?:w:instr="|<w:instrText[^>]*>)\s*(?:PAGE|NUMPAGES|SECTIONPAGES)\b/i.test(xml)
    if (hasPageField && !found.some(b => /\p{L}/u.test(b.text ?? "") || b.table)) continue
    for (const b of found) {
      const key = b.table ? JSON.stringify(b.table.cells.map(r => r.map(c => c.text))) : b.text ?? ""
      if (seenText.has(key)) continue
      seenText.add(key)
      out.push(b)
    }
  }
  return out
}

export async function parseDocxDocument(
  buffer: ArrayBuffer,
  options?: ParseOptions,
): Promise<InternalParseResult> {
  // ZIP bomb 사전 검사
  // QR(qrCodes)은 images: false 여도 그림을 읽는다 — 바이트는 parse() 가 뗀다
  const readImages = options?.images !== false || !!options?.qrCodes
  precheckZipSize(buffer, MAX_DECOMPRESS_SIZE, undefined, { re: MEDIA_PART_RE, skip: !readImages, never: NEVER_READ_RE })

  const warnings: ParseWarning[] = []
  const zip = await openOoxml(buffer, "docx", warnings)

  // DOCX 구조 검증
  const docFile = zip.file("word/document.xml")
  if (!docFile) {
    throw new KordocError("유효하지 않은 DOCX 파일: word/document.xml이 없습니다")
  }

  // 1. 관계 로드
  let rels = new Map<string, string>()
  const relsFile = zip.file("word/_rels/document.xml.rels")
  if (relsFile) {
    rels = parseRels(await readZipEntry(relsFile, "text"), warnings, "word/_rels/document.xml.rels")
  }

  // 2. 스타일 로드
  let styles = new Map<string, StyleInfo>()
  const stylesFile = zip.file("word/styles.xml")
  if (stylesFile) {
    try {
      styles = parseStyles(await readZipEntry(stylesFile, "text"), warnings)
    } catch (err) {
      warnings.push({
        code: "PARTIAL_PARSE",
        message: `DOCX 스타일(styles.xml) 파싱 실패 — 기본 스타일로 계속: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // 3. 번호 매기기 로드
  let numbering = new Map<string, Map<number, NumberingInfo>>()
  const numFile = zip.file("word/numbering.xml")
  if (numFile) {
    try {
      numbering = parseNumbering(await readZipEntry(numFile, "text"), warnings)
    } catch (err) {
      warnings.push({
        code: "PARTIAL_PARSE",
        message: `DOCX 번호매기기(numbering.xml) 파싱 실패 — 목록 번호 생략: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // 4. 각주 로드
  let footnotes = new Map<string, string>()
  const enFile = zip.file("word/endnotes.xml")
  const fnFile = zip.file("word/footnotes.xml")
  if (fnFile) {
    try {
      footnotes = parseFootnotes(await readZipEntry(fnFile, "text"), warnings, "footnote", await readPartRels(zip, fnFile.name, warnings))
    } catch (err) {
      warnings.push({
        code: "PARTIAL_PARSE",
        message: `DOCX 각주(footnotes.xml) 파싱 실패 — 각주 생략: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }
  if (enFile) {
    try {
      const endnotes = parseFootnotes(await readZipEntry(enFile, "text"), warnings, "endnote", await readPartRels(zip, enFile.name, warnings))
      for (const [k, v] of endnotes) footnotes.set(k, v)
    } catch (err) {
      warnings.push({ code: "PARTIAL_PARSE", message: `DOCX 미주(endnotes.xml) 읽기 실패, 미주 생략: ${err instanceof Error ? err.message : String(err)}` })
    }
  }

  // 5. 본문 파싱
  const docXml = await readZipEntry(docFile, "text")
  const doc = parseXml(docXml, warnings, "word/document.xml")
  if (markStyleHidden(doc, docXml, styles) || HIDDEN_RUN_RE.test(docXml)) warnings.push({ code: "HIDDEN_TEXT_FILTERED", message: "DOCX 숨긴 글(w:vanish) 출력 제외" })
  // 채우지 않은 콘텐츠 컨트롤 안내문(본문·머리글·바닥글). 컨트롤마다 안내문 글은 글로서리 문서에서 한 번만 읽는다
  let glossary: Promise<Map<string, string>> | undefined
  const dropPlaceholders = options?.includeFieldPlaceholders ? undefined : async (part: Document, xml: string) => {
    if (xml.includes("showingPlcHdr")) dropPlaceholderContent(part, await (glossary ??= readGlossaryPlaceholders(zip, rels, warnings)))
  }
  // 보이지 않게 적힌 글(흰 글자·3pt 미만): 후보가 있는 파트만 걷는다
  const invisible = invisibleLog()
  let grounds: DocxGrounds | undefined
  const noteInvisibleRuns = async (part: Document): Promise<void> => {
    grounds ??= docxGrounds(doc, stylesFile ? await readZipEntry(stylesFile, "text").then(xml => parseXml(xml)).catch(() => undefined) : undefined)
    collectDocxInvisible(part, grounds, invisible)
  }
  const prepare = async (part: Document, xml: string): Promise<void> => {
    if (part !== doc) markStyleHidden(part, xml, styles) // 문단을 잇기 전에: 이은 문단의 글은 저마다 제 문단 스타일로 숨는다
    if (/[<:](?:del|moveFrom)\s/.test(xml)) joinDeletedParagraphs(part)
    if (dropPlaceholders) await dropPlaceholders(part, xml)
    if (INVISIBLE_RUN_HINT.test(xml)) await noteInvisibleRuns(part)
  }
  await prepare(doc, docXml)
  for (const file of [fnFile, enFile]) {
    const xml = file ? await readZipEntry(file, "text").catch(() => "") : ""
    if (INVISIBLE_RUN_HINT.test(xml)) await noteInvisibleRuns(parseXml(xml))
  }
  const body = findElements(doc, "body")
  if (body.length === 0) {
    throw new KordocError("DOCX 본문(w:body)을 찾을 수 없습니다")
  }

  // 차트·SmartArt·엑셀 개체 관계 id → 표·목록 블록 (본문 문단의 a:graphicData·w:object 가 가리킨다)
  // charts 옵션을 켰을 때만. 원본 표 구조 모드(layoutTables "keep")는 내지 않는다 — 표 서수가 원본 표와 어긋난다
  // 문서 표 칸 예산 하나: 본문·머리글·바닥글·각주 표와 차트 표가 함께 쓴다(HWP·HWPX 와 같은 claimTableCells)
  const tableBudget = newTableCellBudget()
  let graphicParts = new Map<string, IRBlock[]>()
  if (options?.charts && options.layoutTables !== "keep") {
    graphicParts = await loadGraphicParts(zip, rels, warnings, tableBudget)
    await loadExcelObjects(doc, excelObjects(zip, tableBudget), rels, graphicParts, warnings)
  }

  // 6. 이미지 맵 — 본문 워크에서 문단 위치에 맞춰 인라인 방출하려면 먼저 구성
  const { imageMap, images } = await buildImageMap(zip, rels, doc, warnings, readImages)
  const linkedImages = new Set<string>()
  const withAlt = !!options?.imageAlt
  const cellImages = { imageMap, linked: linkedImages, withAlt }

  const blocks: IRBlock[] = []
  const bodyEl = body[0]
  // sdt(콘텐츠 컨트롤)로 감싼 블록 문단/표도 펼쳐서 본다
  const topLevel = effectiveChildElements(bodyEl)
  // 쪽 번호는 Word 가 저장한 조판 표지로만 — 표지가 없는 문서(Word 밖에서 만든 문서)는 쪽을 매기지 않는다.
  // 명시 나눔만 세면 넘쳐서 넘어간 쪽이 빠져 실제보다 작은 번호가 된다.
  // 표지는 Word 판·저장 시점에 따라 빠진 자리가 있어, 같은 저장의 docProps/app.xml Pages 와 쪽 수가 같을 때만 쓴다
  const pageBreaks = topLevel.map(el => countRenderedPageBreaks(el))
  const breakCount = pageBreaks.reduce((n, b) => n + b.leading + b.trailing, 0)
  const rendered = breakCount > 0 && breakCount + 1 === await readSavedPageCount(zip)
  // 본문 글자 예산: 글을 문자열로 다루기 전에 원문 글 조각과 각주·미주·차트 참조(참조마다 그 글을 다시 낸다), 속성에 든 양식 필드 값으로 잰다
  const text = textBudget("DOCX")
  const refLength = (el: Element): number => {
    if (matchesLocal(el, "footnoteReference")) return footnotes.get(getAttr(el, "id") ?? "")?.length ?? 0
    if (matchesLocal(el, "endnoteReference")) return footnotes.get(`e:${getAttr(el, "id") ?? ""}`)?.length ?? 0
    if (matchesLocal(el, "fldChar")) return formFieldValue(el).length
    const key = matchesLocal(el, "chart") || matchesLocal(el, "OLEObject") ? "id" : matchesLocal(el, "relIds") ? "dm" : ""
    return key ? (graphicParts.get(getAttr(el, key) ?? "") ?? []).reduce((n, b) => n + blockTextLength(b), 0) : 0
  }
  const countText = (root: Node): void => spendText(text, xmlTextLength(root, refLength))
  countText(bodyEl)
  // 그림 관계 id → 쪽. 본문 워크에서 링크되지 않아 문서 끝에 붙는 그림(표 칸 안 등)에 쓴다
  const imagePages = new Map<string, number>()
  let page = 1

  for (const [k, el] of topLevel.entries()) {
    const localName = el.localName ?? el.tagName?.split(":").pop()
    const first = blocks.length
    const start = page
    const breaks = rendered ? pageBreaks[k] : undefined
    const pageOf = breaks && ((blip: Element) => start + (breaks.imageBreaks.get(blip) ?? breaks.leading))
    if (breaks) {
      page += breaks.leading
      for (const blip of breaks.imageBreaks.keys()) {
        const embedId = blipEmbedId(blip) ?? getAttr(blip, "id")
        if (embedId && !imagePages.has(embedId)) imagePages.set(embedId, pageOf!(blip))
      }
    }

    const split = breaks?.inside && localName === "p" ? splitTextParagraph(el, breaks.leading) : undefined
    // 문단을 실제로 가르는 것은 쪽 범위를 요청했을 때만이다. 문서 전체를 읽을 때 가르면 Word 조판의 쪽 끝에서
    // 문단이 두 문단이 되고 낱말까지 끊긴다("국외 문헌(알" / "파벳 순)"). 그때는 종전처럼 시작 쪽 한 문단으로 둔다
    const pieces = options?.pages ? split : undefined
    if (breaks?.inside && !split) {
      warnings.push({ code: "PAGE_BOUNDARY_APPROXIMATE", page, message: `DOCX ${page}쪽에서 다음 쪽으로 이어지는 표나 문단을 시작 쪽에 표시했습니다. 이어지는 쪽도 원본에서 확인하세요.` })
    }
    if (pieces) {
      for (const [offset, piece] of pieces.entries()) {
        const block = parseParagraph(piece, styles, numbering, footnotes, rels)
        if (block) { block.pageNumber = page + offset; blocks.push(block) } // 펼쳐 복사하면 목록 수준 표(WeakMap)에서 이 블록이 빠진다
      }
    } else if (localName === "p") {
      const block = parseParagraph(el, styles, numbering, footnotes, rels)
      if (block?.text) blocks.push(block)
      // 문단 내 이미지를 문서 순서대로 본문에 삽입 (저장만 되고 링크 누락되던 버그 수정)
      if (imageMap.size > 0) emitParagraphImages(el, imageMap, linkedImages, blocks, pageOf, withAlt)
      if (block && !block.text) blocks.push(block) // 그림에 단 각주는 그림 뒤에
      if (graphicParts.size > 0) emitParagraphGraphics(el, graphicParts, blocks)
      // 텍스트박스(도형 안 글) 문단 — 앵커 문단 뒤에 별도 블록으로
      for (const tp of collectTextboxParagraphs(el)) {
        const tb = parseParagraph(tp, styles, numbering, footnotes, rels)
        if (tb) blocks.push(tb)
        if (imageMap.size > 0) emitParagraphImages(tp, imageMap, linkedImages, blocks, pageOf, withAlt)
        if (graphicParts.size > 0) emitParagraphGraphics(tp, graphicParts, blocks)
      }
    } else if (localName === "tbl") {
      for (const b of parseTable(el, styles, numbering, footnotes, rels, options?.keepTrailingEmptyCols, tableBudget, cellImages)) blocks.push(b)
      // 표 칸 안 차트·SmartArt — 칸 글은 평문이라 표 바로 뒤에 낸다
      if (graphicParts.size > 0) emitParagraphGraphics(el, graphicParts, blocks)
    } else if (localName === "altChunk") {
      // 다른 형식 덩이(HTML·RTF·다른 문서를 그대로 넣은 것)는 읽지 않는다: 그 글이 경고 없이 빠졌다 → 알린다
      const target = rels.get(getAttr(el, "id") ?? "")
      warnings.push({ code: "UNSUPPORTED_ELEMENT", message: `DOCX 본문에 끼워 넣은 다른 형식 덩이(altChunk${target ? `: ${target}` : ""})의 글은 읽지 않았습니다. 원본 프로그램에서 열어 내용을 확인하세요.` })
    }
    // 본문 문단의 w:pPr/w:sectPr 은 그 문단에서 절을 끝낸다(표 칸·글상자 문단은 본문 문단이 아니라 보지 않는다).
    // 본문 끝 w:body/w:sectPr 은 마지막 절을 끝내지만 뒤에 셀 본문 문단이 없어 할 일이 없다
    const pPr = localName === "p" ? getChildElements(el, "pPr")[0] : undefined
    if (pPr && getChildElements(pPr, "sectPr").length > 0) endSection(numbering)
    if (breaks) {
      for (let i = first; i < blocks.length; i++) blocks[i].pageNumber ??= page
      page += breaks.trailing
    }
  }

  depthCutWarning(doc, "DOCX word/document.xml", warnings)

  // 본문 워크에서 링크되지 않은 이미지(머리글 등)는 문서 끝에 참조 추가 —
  // 위치는 부정확하지만 "파일만 저장되고 본문 링크 없음"을 방지
  // 설명은 그 그림을 가리키는 첫 a:blip 의 것
  const trailingAlt = new Map<string, string>()
  if (withAlt && linkedImages.size < imageMap.size) {
    for (const blip of findElements(doc.documentElement, "blip")) {
      const embedId = blipEmbedId(blip)
      if (!embedId || linkedImages.has(embedId) || trailingAlt.has(embedId)) continue
      const alt = imageAltOf(blip)
      if (alt) trailingAlt.set(embedId, alt)
    }
  }
  for (const [embedId, filename] of imageMap) {
    if (linkedImages.has(embedId)) continue
    const alt = trailingAlt.get(embedId)
    blocks.push({ type: "image", text: filename, ...(imagePages.has(embedId) ? { pageNumber: imagePages.get(embedId) } : {}), ...(alt ? { alt } : {}) })
  }

  // 쪽 범위(-p·pages) — Word 조판 쪽으로 거른다. 표지가 없는 문서는 쪽이 없어 종전처럼 거르지 않는다
  if (rendered && options?.pages) {
    const keep = parsePageRange(options.pages, page)
    // 펼침 인자로 넘기지 않는다(블록 수십만 개에서 호출 스택이 넘친다)
    const kept = blocks.filter(b => b.pageNumber === undefined || keep.has(b.pageNumber))
    blocks.length = 0
    for (const b of kept) blocks.push(b)
  } else if (options?.pages) {
    // 쪽 정보(Word 가 저장한 쪽 나눔)가 없으면 거르지 못한다는 것을 알린다: 범위를 말없이 무시해 1쪽 글이 그대로 나왔다
    warnings.push({ code: "PAGE_BOUNDARY_APPROXIMATE", message: "이 DOCX 에는 쪽 나눔 정보가 없어 쪽 범위를 적용하지 못하고 문서 전체를 읽었습니다(Word 밖에서 만든 문서)." })
  }

  // 글머리표 하위 수준을 앞 항목의 children 으로 — 쪽 범위로 거른 뒤(걸러지는 블록이 자식 안에 숨지 않게), 머리글·바닥글을 붙이기 전(본문만 중첩)
  // 바닥글이 붙을 마지막 쪽: 중첩하기 전에 잰다 — 중첩하면 하위 항목이 최상위 블록 목록에서 빠져 그 쪽 번호가 안 보인다
  const lastPage = blocks.reduce((m, b) => Math.max(m, b?.pageNumber ?? 0), 0)
  nestBulletItems(blocks)

  // 머리글은 본문 앞, 바닥글은 문서 끝 (HWPX 머리말·꼬리말 배치와 같다)
  // 펼침 인자로 넘기지 않는다: 표 칸 예산에 걸린 머리글 표는 칸 글 문단 수십만 개일 수 있다
  const headerBlocks = await parseHeaderFooterBlocks(zip, doc, rels, "header", styles, numbering, footnotes, warnings, countText, tableBudget, prepare)
  if (headerBlocks.length) { const body = blocks.splice(0); for (const b of headerBlocks) blocks.push(b); for (const b of body) blocks.push(b) }
  const footerBlocks = await parseHeaderFooterBlocks(zip, doc, rels, "footer", styles, numbering, footnotes, warnings, countText, tableBudget, prepare)
  // 바닥글은 남은 본문의 마지막 쪽에 — 쪽 번호가 없으면 직전 블록(문서 끝 그림)의 쪽으로 붙는다
  // lastPage 는 위에서(nestBulletItems 앞) 쟀다
  if (lastPage > 0) for (const b of footerBlocks) b.pageNumber ??= lastPage
  for (const b of footerBlocks) blocks.push(b)
  if (rendered && options?.pages) {
    // 걸러진 쪽의 그림은 결과 이미지에서도 뺀다
    const shown = new Set(blocks.filter(b => b.type === "image").map(b => b.text))
    // 표 칸 안 그림은 칸 글의 "![image](이름)" 줄로 남는다
    for (const b of blocks) {
      if (b.type !== "table" || !b.table) continue
      for (const row of b.table.cells) for (const cell of row) for (const m of cell.text.matchAll(/!\[image\]\(([^()\s]+)\)/g)) shown.add(m[1])
    }
    const shownImages = images.filter(img => shown.has(img.filename))
    images.length = 0
    for (const img of shownImages) images.push(img)
  }

  // 7. 메타데이터
  const metadata: DocumentMetadata = rendered ? { pageCount: page, pageMode: "layout" } : {}
  const coreFile = zip.file("docProps/core.xml")
  if (coreFile) {
    try {
      const coreXml = await readZipEntry(coreFile, "text")
      const coreDoc = parseXml(coreXml, warnings, "docProps/core.xml")
      const getFirst = (tag: string) => {
        const els = coreDoc.getElementsByTagName(tag)
        return els.length > 0 ? (els[0].textContent ?? "").trim() : undefined
      }
      metadata.title = getFirst("dc:title") || getFirst("dcterms:title")
      metadata.author = getFirst("dc:creator")
      metadata.description = getFirst("dc:description")
      const created = getFirst("dcterms:created")
      if (created) metadata.createdAt = created
      const modified = getFirst("dcterms:modified")
      if (modified) metadata.modifiedAt = modified
    } catch (err) {
      warnings.push({
        code: "PARTIAL_PARSE",
        message: `DOCX 메타데이터(core.xml) 파싱 실패: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // 8. 아웃라인
  const outline = blocks
    .filter(b => b.type === "heading")
    .map(b => ({ level: b.level ?? 2, text: b.text ?? "", pageNumber: b.pageNumber }))

  const budgetWarning = tableBudgetWarning(tableBudget)
  if (budgetWarning) warnings.push(budgetWarning)
  const markdown = blocksToMarkdown(blocks, { tableFormat: options?.tableFormat })
  // DOCX 실행은 쪽을 모른다: 쪽 범위로 거른 문서는 남은 블록에서 찾은 글만 알린다
  reportInvisible(invisible, blocks, warnings, { foundOnly: rendered && !!options?.pages })

  // 메모(word/comments.xml) — 본문에 섞지 않고 결과 memos 로 (HWP·HWPX 메모와 같다)
  let memos: MemoNote[] = []
  const commentsFile = zip.file("word/comments.xml")
  if (commentsFile) {
    try {
      memos = locateMemoBlocks(blocks, docxComments(parseXml(await readZipEntry(commentsFile, "text"), warnings, "word/comments.xml"), bodyEl), warnings)
    } catch (err) {
      warnings.push({ code: "PARTIAL_PARSE", message: `DOCX 메모(comments.xml) 읽기 실패: ${err instanceof Error ? err.message : String(err)}` })
    }
  }

  return {
    markdown,
    blocks,
    metadata,
    outline: outline.length > 0 ? outline : undefined,
    warnings: warnings.length > 0 ? warnings : undefined,
    images: images.length > 0 ? images : undefined,
    ...(memos.length ? { memos } : {}),
  }
}
