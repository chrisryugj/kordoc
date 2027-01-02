/** DOCX 그림·차트·SmartArt: 그림 파트 추출, 문단 안 그림 블록, 그림 설명, 차트·SmartArt 블록 (parser.ts 에서 나눔) */

import { escapeLiteralTags } from "../script-tags.js"
import type JSZip from "jszip"
import type { IRBlock, ParseWarning, ExtractedImage } from "../types.js"
import { isScriptedSvg, partExtension } from "../utils.js"
import { escapeLiteralDollar, type TableCellBudget } from "../table/builder.js"
import { detectImageMime } from "../hwp5/images.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { parseChartXml, readsAsXml, smartArtBlocks } from "../shared/chart-xml.js"
import { budgetedChartBlocks } from "../shared/chart-budget.js"
import { cleanImageAlt } from "../shared/image-alt.js"
import { excelObjectBlocks, isExcelObject, type ExcelObjects } from "../shared/excel-object.js"
import { pushCapped } from "../shared/warning-cap.js"
import { isHiddenRun } from "./inline.js"
import { blipEmbedId, effectiveChildElements, findElements, getAttr, getChildElements, isRemoved, matchesLocal } from "./xml.js"

/** 그림이 아닌 미디어·OLE 임베드 — 파서가 그림·XML 로 풀지 않는다(ZIP 상한에서 늘 뺀다). 엑셀 개체는 제 상한(excel-object.ts) 안에서만 푼다 */
export const NEVER_READ_RE = /^word\/(?:embeddings\/.*|media\/.+\.(?:mp4|m4v|mov|avi|wmv|mpe?g|mkv|webm|mp3|wav|m4a|wma|aac|ogg|flac|mid|bin))$/i
/** 그림·개체 파트: images:false 면 풀지 않으니 ZIP 상한에서도 뺀다 (#108) */
export const MEDIA_PART_RE = /^word\/(?:media|embeddings)\//

/** "."·".." 를 푼 ZIP 경로 (압축 해제 사전 검사가 이름을 견주는 꼴) */
function normalizePartPath(path: string): string {
  const out: string[] = []
  for (const seg of path.split("/")) {
    if (seg === "..") out.pop()
    else if (seg && seg !== ".") out.push(seg)
  }
  return out.join("/")
}

/**
 * 관계가 가리키는 XML 파트(머리글·바닥글·차트·SmartArt). 그림·개체 폴더(word/media·word/embeddings) 파트는 압축 해제 사전 검사가
 * 합계에서 빼고 세므로 XML 로 풀지 않는다: 머리글·차트 관계가 그 폴더를 가리키면 1.9MB DOCX 가 상한(100MB) 밖에서 1.9GB 를 풀었다
 */
export function xmlPartFile(zip: JSZip, path: string, warnings?: ParseWarning[]): JSZip.JSZipObject | null {
  const file = zip.file(path)
  if (!file || !MEDIA_PART_RE.test(normalizePartPath(path))) return file
  warnings?.push({ code: "PARTIAL_PARSE", message: `DOCX 그림·개체 폴더의 파트는 XML 로 읽지 않습니다: ${path}` })
  return null
}

// ─── 이미지 추출 ────────────────────────────────────────

/**
 * 문서 전체를 훑어 embed(r:id) → 저장 파일명 맵을 구성하고 바이너리를 추출.
 * 같은 이미지(동일 embedId)는 한 번만 저장하되, 본문 여러 위치에서 참조될 수 있다.
 * 실제 본문 삽입은 emitParagraphImages가 문단 위치에 맞춰 수행한다(문서 순서 보존).
 */
export async function buildImageMap(
  zip: JSZip,
  rels: Map<string, string>,
  doc: Document,
  warnings: ParseWarning[],
  /** false(images:false) 면 그림 바이트를 풀지 않고 자리 표시 파일명만 정한다 (#108) */
  readBytes: boolean,
): Promise<{ imageMap: Map<string, string>; images: ExtractedImage[] }> {
  const imageMap = new Map<string, string>()
  const images: ExtractedImage[] = []
  let imgIdx = 0

  // a:blip(r:embed) + Fallback 밖의 v:imagedata(r:id — w:object OLE 미리보기 등).
  // mc:Fallback 안 imagedata는 Choice(drawing) blip과 같은 내용의 사본이라 제외한다.
  const imageRefs: string[] = []
  for (const blip of findElements(doc.documentElement, "blip")) {
    const embedId = blipEmbedId(blip)
    if (embedId) imageRefs.push(embedId)
  }
  for (const imagedata of collectNonFallbackImagedata(doc.documentElement)) {
    const embedId = getAttr(imagedata, "id")
    if (embedId) imageRefs.push(embedId)
  }

  // 그림 파트 → 파일명: 관계 여럿이 같은 파트를 가리키면 한 번만 풀고 같은 파일명을 쓴다(PPTX imageNames 와 같다).
  // 관계마다 바이트를 새로 풀어 따로 담아 33KB DOCX(30MB 그림 1개, 관계 80개)가 RSS 2.66GB 였다
  const byPart = new Map<string, string>()
  for (const embedId of imageRefs) {
    if (imageMap.has(embedId)) continue
    const target = rels.get(embedId)
    if (!target) continue

    const imgPath = target.startsWith("/") ? target.slice(1)
      : target.startsWith("word/") ? target
      : `word/${target}`
    const imgFile = zip.file(imgPath)
    if (!imgFile) continue
    // 경로가 아니라 파트 이름으로 센다: 대소문자만 다른 관계 이름도 같은 파트다(ooxml-package.ts linkParts)
    const known = byPart.get(imgFile.name)
    if (known) { imageMap.set(embedId, known); continue }

    // 그림이 아닌 미디어·OLE 파트(NEVER_READ_RE)는 ZIP 상한에서 빼고 세므로 풀지 않는다: 그림 관계가 .bin 을 가리키면
    // 90MB 짜리 셋(합계 270MB)을 상한(100MB) 밖에서 풀었다
    const normalizedImgPath = normalizePartPath(imgPath)
    if (NEVER_READ_RE.test(normalizedImgPath) || NEVER_READ_RE.test(imgFile.name)) {
      pushCapped(warnings, "DOCX 그림", "그림이 아닌 파트라 읽지 않음", { code: "SKIPPED_IMAGE", message: `그림이 아닌 파트라 읽지 않음: ${normalizedImgPath}` })
      continue
    }

    try {
      // 삼항 안 await 는 CJS 빌드(sucrase)가 못 읽는다 — if 로
      let data: Uint8Array | null = null
      if (readBytes) data = await readZipEntry(imgFile, "uint8array")
      imgIdx++
      const ext = partExtension(imgPath)
      const mimeMap: Record<string, string> = {
        png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
        gif: "image/gif", bmp: "image/bmp", wmf: "image/wmf", emf: "image/emf",
        tif: "image/tiff", tiff: "image/tiff", svg: "image/svg+xml",
      }
      // 스크립트·이벤트 속성이 든 SVG 는 그림으로 내지 않는다(HWPX 와 같다): 이름도 .bin
      const scripted = !!data && ext === "svg" && isScriptedSvg(data)
      const filename = `image_${String(imgIdx).padStart(3, "0")}.${scripted ? "bin" : ext}`
      if (data) {
        // 미지 확장자를 image/png 로 단정하던 폴백 제거 — 매직바이트 실측 후 그래도 모르면 octet-stream (#70)
        const mimeType = scripted ? "application/octet-stream" : mimeMap[ext] ?? detectImageMime(data) ?? "application/octet-stream"
        images.push({ filename, data, mimeType, source: imgPath })
      }
      imageMap.set(embedId, filename)
      byPart.set(imgFile.name, filename)
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err)
      pushCapped(warnings, "DOCX 그림", why, { code: "SKIPPED_IMAGE", message: `DOCX 이미지 추출 실패 (${imgPath}): ${why}` })
    }
  }
  return { imageMap, images }
}

/**
 * 문단 내 이미지(a:blip, Fallback 밖 v:imagedata)를 문서 순서대로 image 블록으로 방출.
 * txbxContent(텍스트박스)는 별도 문단으로 처리되므로 하강하지 않고,
 * mc:Fallback(pict 사본)은 blip 중복을 유발하므로 건너뛴다.
 */
function collectParagraphBlips(node: Element, out: Element[] = [], depth = 0): Element[] {
  if (depth > 40) return out
  for (const el of effectiveChildElements(node)) {
    if (matchesLocal(el, "txbxContent") || matchesLocal(el, "Fallback") || SHOWN_AS_TABLE.has(el)) continue
    if (matchesLocal(el, "blip") || matchesLocal(el, "imagedata")) out.push(el)
    else collectParagraphBlips(el, out, depth + 1)
  }
  return out
}

/** 문서 전체에서 mc:Fallback 서브트리 밖의 v:imagedata 수집 (w:object OLE 미리보기 등) */
function collectNonFallbackImagedata(node: Element, out: Element[] = [], depth = 0): Element[] {
  if (depth > 60) return out
  const children = node.childNodes
  for (let i = 0; i < children.length; i++) {
    if (children[i].nodeType !== 1) continue
    const el = children[i] as Element
    if (matchesLocal(el, "Fallback") || isRemoved(el) || SHOWN_AS_TABLE.has(el)) continue
    if (matchesLocal(el, "imagedata")) out.push(el)
    else collectNonFallbackImagedata(el, out, depth + 1)
  }
  return out
}

/** wp:inline·wp:anchor → 정리한 그림 설명. 한 wp:inline 을 그림 수천 개가 가리켜도 긴 설명을 한 번만 정리한다 */
const CLEAN_ALTS = new WeakMap<Element, string | null>()

/**
 * 그림 설명(imageAlt) — a:blip 을 담은 wp:inline·wp:anchor 의 wp:docPr@descr. 자동 생성·경로·파일 이름·
 * 프로그램이 매긴 이름은 cleanImageAlt 가 뺀다. v:imagedata(VML)·설명 없는 그림은 null
 */
export function imageAltOf(blip: Element): string | null {
  let el = blip.parentNode as Element | null
  for (let depth = 0; el && el.nodeType === 1 && depth < 12; depth++, el = el.parentNode as Element | null) {
    if (matchesLocal(el, "inline") || matchesLocal(el, "anchor")) {
      let alt = CLEAN_ALTS.get(el)
      if (alt === undefined) {
        const docPr = getChildElements(el, "docPr")[0]
        const descr = docPr ? cleanImageAlt(getAttr(docPr, "descr")) : null
        alt = descr ? escapeLiteralTags(escapeLiteralDollar(descr)) : null
        CLEAN_ALTS.set(el, alt)
      }
      return alt
    }
    if (matchesLocal(el, "drawing") || matchesLocal(el, "p")) return null
  }
  return null
}

export function emitParagraphImages(
  p: Element,
  imageMap: Map<string, string>,
  linked: Set<string>,
  out: IRBlock[],
  pageOf?: (blip: Element) => number,
  withAlt = false,
): void {
  for (const blip of collectParagraphBlips(p)) {
    // a:blip은 r:embed(없으면 svgBlip 의 r:embed), v:imagedata는 r:id
    const embedId = blipEmbedId(blip) ?? getAttr(blip, "id")
    if (!embedId) continue
    const filename = imageMap.get(embedId)
    if (!filename) continue
    linked.add(embedId)
    const alt = withAlt ? imageAltOf(blip) : null
    out.push({ type: "image", text: filename, ...(pageOf ? { pageNumber: pageOf(blip) } : {}), ...(alt ? { alt } : {}) })
  }
}

/**
 * 본문 관계 중 차트(word/charts/chartN.xml)·SmartArt 데이터(word/diagrams/dataN.xml) 파트를 읽어 관계 id → 블록.
 * 종전에는 w:drawing 의 차트·SmartArt 글을 버렸다
 */
export async function loadGraphicParts(zip: JSZip, rels: Map<string, string>, warnings?: ParseWarning[], budget?: TableCellBudget): Promise<Map<string, IRBlock[]>> {
  const out = new Map<string, IRBlock[]>()
  // 같은 파트는 한 번만 풀고 읽는다: 관계 여럿이 한 차트 파트를 가리키면 관계마다 다시 풀어 94KB DOCX(90MB 주석 차트 파트 1개,
  // 관계 40개)가 11.6초·해제 합계 3.6GB 였다. 뒤 관계는 처음 읽은 블록을 같이 쓴다(본문에 낼 때 블록마다 사본을 만든다)
  const read = new Map<string, IRBlock[] | undefined>()
  for (const [id, target] of rels) {
    const isChart = /(^|\/)charts\/chart(?:Ex)?\d*\.xml$/i.test(target), isDiagram = /(^|\/)diagrams\/data\d*\.xml$/i.test(target)
    if (!isChart && !isDiagram) continue
    const path = target.startsWith("/") ? target.slice(1) : `word/${target.replace(/^\.\//, "")}`
    const key = `${isDiagram ? "d" : "c"}:${normalizePartPath(zip.file(path)?.name ?? path)}`
    if (read.has(key)) {
      const blocks = read.get(key)
      if (blocks) out.set(id, blocks)
      continue
    }
    read.set(key, undefined)
    const file = xmlPartFile(zip, path, warnings)
    if (!file) continue
    try {
      const xml = await readZipEntry(file, "xml")
      let blocks: IRBlock[] | undefined
      if (isDiagram) { const b = smartArtBlocks(xml); if (b.length) blocks = b }
      else { const c = parseChartXml(xml, warnings); if (c) blocks = budgetedChartBlocks(c, budget) }
      if (blocks) { out.set(id, blocks); read.set(key, blocks) }
      else if (!readsAsXml(xml)) brokenGraphicPart(warnings, path, "XML 이 아닙니다")
    } catch (err) {
      // 깨진 차트 파트는 건너뛰고 알린다(본문 파싱은 막지 않는다). 종전엔 경고 없이 버렸다
      brokenGraphicPart(warnings, path, err instanceof Error ? err.message : String(err))
    }
  }
  return out
}

/** 시트 표로 내는 엑셀 개체(w:object): 미리보기 그림은 내지 않는다(PPT·PPTX 와 같다) */
const SHOWN_AS_TABLE = new WeakSet<Element>()

/**
 * 본문에 끼운 엑셀 개체(ECMA-376 1부 §17.3.3.19 w:object 의 o:OLEObject r:id → word/embeddings 의 통합 문서)를 읽어 관계 id → 시트 표를 parts 에 더한다.
 * 숨긴 글(w:vanish) 안 개체·바깥 파일 링크(Type="Link")·엑셀이 아닌 개체·못 읽은 개체는 넣지 않아 종전처럼 미리보기 그림이 나온다. 그림 표(buildImageMap)보다 먼저 부른다
 */
export async function loadExcelObjects(doc: Document, excel: ExcelObjects, rels: Map<string, string>, parts: Map<string, IRBlock[]>, warnings: ParseWarning[]): Promise<void> {
  for (const object of findElements(doc, "object")) {
    const ole = getChildElements(object, "OLEObject")[0]
    const id = ole && getAttr(ole, "id"), target = id ? rels.get(id) : undefined
    if (!id || !target || /^link$/i.test(getAttr(ole, "Type") ?? "") || !isExcelObject(getAttr(ole, "ProgID"), target)) continue
    const run = object.parentNode as Element | null
    if (run && matchesLocal(run, "r") && isHiddenRun(run)) continue
    if (!parts.has(id)) {
      const path = normalizePartPath(target.startsWith("/") ? target : `word/${target}`)
      const sheets = await excelObjectBlocks(excel, path, warnings, "DOCX")
      if (!sheets.length) continue
      parts.set(id, sheets.map(b => ({ ...b, pageNumber: undefined }))) // 개체 안 쪽 번호는 시트 순번이다
    }
    SHOWN_AS_TABLE.add(object)
  }
}

function brokenGraphicPart(warnings: ParseWarning[] | undefined, path: string, reason: string): void {
  warnings?.push({ code: "PARTIAL_PARSE", message: `DOCX 차트·SmartArt 파트를 읽지 못해 건너뜁니다(${path}): ${reason}` })
}

/** 문단 안 a:graphicData 의 차트(c:chart r:id)·SmartArt(dgm:relIds r:dm)와 엑셀 개체(o:OLEObject r:id)를 문서 순서대로. mc:Fallback 사본은 건너뛴다.
 *  글상자(w:txbxContent) 안은 boxes 를 켰을 때만: 본문 글상자는 부른 쪽이 문단마다 따로 보고, 표 칸 안 글상자는 표와 함께 본다 */
export function emitParagraphGraphics(p: Element, parts: Map<string, IRBlock[]>, out: IRBlock[], boxes = false, depth = 0): void {
  if (depth > 40) return
  for (const el of effectiveChildElements(p)) {
    if (matchesLocal(el, "Fallback") || (!boxes && matchesLocal(el, "txbxContent"))) continue
    if (matchesLocal(el, "chart") || matchesLocal(el, "relIds") || (matchesLocal(el, "OLEObject") && SHOWN_AS_TABLE.has(el.parentNode as Element))) {
      const id = getAttr(el, matchesLocal(el, "relIds") ? "dm" : "id")
      const blocks = id ? parts.get(id) : undefined
      // 펼침 인자로 넘기지 않는다: SmartArt 노드 20만 개면 블록 20만 개라 호출 스택이 넘쳐 문서 전체가 실패했다
      if (blocks) for (const b of blocks) out.push({ ...b })
      continue
    }
    emitParagraphGraphics(el, parts, out, boxes, depth + 1)
  }
}
