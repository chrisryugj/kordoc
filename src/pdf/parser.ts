/**
 * PDF 텍스트 추출 — PDF 엔진은 hayro(wasm, hayro.ts). 글 조각·연산자 목록·글꼴·그림은 hayro 어댑터(hayro-text·hayro-ops)가 만든다.
 *
 * 이 파일은 엔트리(파이프라인 오케스트레이션)만 담당한다. PDF 열기·메타데이터 추출은 document-info.ts.
 * 세부 단계는 모듈로 분리: text-line(아이템/줄), xy-cut(읽기 순서),
 * columns(열 감지), page-blocks(블록 추출), block-detect(후처리 감지),
 * text-clean(마크다운 정리), formula-ocr(수식).
 */

import { escapeLiteralTags, stripScriptTags } from "../script-tags.js"
import type { InternalParseResult, IRBlock, DocumentMetadata, ExtractedImage, OcrPageLines, ParseOptions, ParseWarning } from "../types.js"
import { KordocError } from "../utils.js"
import { parsePageRange, hasRequestedPagesAfter } from "../page-range.js"
import { blocksToPages } from "../page-markdown.js"
import { assignTableIds, blocksToMarkdown, escapeLiteralDollar } from "../table/builder.js"
import { unframeLayoutTables, CONTENT_CELLS, CELL_BASELINES } from "../table/layout-frames.js"
import { CELL_LINES, CLIP_TABLES, IMAGE_CELLS } from "./table-meta.js"
import { extractImageRegions, extractLines } from "./line-detector.js"
import { layerHolds } from "./layer-check.js"
import { mergeOcrImageRegions, type ImageRegion } from "./ocr-region-merge.js"
import { HayroLimitError, guardedCopy } from "./hayro.js"
import { MAX_NESTING, MAX_CONTENT_BYTES } from "./input-guard.js"
import { hayroTextPage, hayroFontInfo, joinWatermarkRuns, MAX_GLYPH_TEXT } from "./hayro-text.js"
import { hayroOps, hayroFontData, type OpList } from "./hayro-ops.js"
import { pdfInfo, pdfLinkAnnotations } from "./hayro-meta.js"
import { OPS } from "./ops.js"
import { createPdfImageState, extractPageImages, flushPdfImages, injectPageImageBlocks, moveImagesInFlow } from "./image-extract.js"
import { loadWebpEncoder, WEBP_UNAVAILABLE } from "../image/webp.js"
import { loadQrReader, QR_UNAVAILABLE } from "../qr.js"
import { computePageQuality, isBrokenLayer, summarizeDocumentQuality, textLayerUsable, type PageQuality } from "./quality.js"
import { scanVectorGlyphs, ocrVectorOps } from "./vector-glyphs.js"
import { type NormItem, type PdfTextItem, normalizeItems, filterHiddenText } from "./text-line.js"
import { extractPageBlocksWithLines, type PageCarry } from "./page-blocks.js"
import type { RunningScan } from "./header-footer.js"
import { WrapLexicon, joinPageBreakWraps, splitPageBreakWraps } from "./line-wrap.js"
import { mergeCrossPageTables } from "./table-parts.js"
import { splitPageTables } from "./table-pages.js"
import { mergeContinuedCells } from "./cell-continuation.js"
import { restoreUnmappedGlyphs, spaceMappedDots } from "./symbol-glyphs.js"
import { BrokenTextFiller } from "./broken-text.js"
import { trimTrailingEmptyTableCols } from "./table-trim.js"
import { selectionContextPages, marginContextBlocks } from "./selection-context.js"
import { restoreImageBullets } from "./image-bullets.js"
import { restoreVectorBullets } from "./vector-bullets.js"
import { detectRightArrowRegions } from "./flow-boxes.js"
import { isFormShapeFont, remapSymbolFontItems, remapSymbolText, symbolFontTable } from "./symbol-fonts.js"
import { wrapEquationRuns } from "./equation-runs.js"
import { remapControlGlyphs, restoreControlSpaces, restoreNamedGlyphs, restoreUnmappedCidSpaces, type CidFontInfo } from "./glyph-names.js"
import { occludedTextItems } from "./occluded-text.js"
import { joinVerticalColumns } from "./vertical-text.js"
import { restoreTrackedSpacing, markSyntheticSpaces, joinTrackedHangul, markTrailingSpaceGlyphs, softHyphenHeads } from "./tracked-text.js"
import { relocateEndnotes } from "./endnotes.js"
import { dropTabLeaderDots } from "./tab-leaders.js"
import { mergeEnclosedDigits } from "./enclosed-digits.js"
import { orderTwoUpPage } from "./two-up.js"
import { removeSideTabs } from "./side-tabs.js"
import { superscriptNoteMarks, inlineFootnotes, footnoteSeparators, type PageNotes } from "./footnotes.js"
import { demoteNonHeadingRoles } from "./heading-demote.js"
import { computeMedianFontSizeFromFreq, detectHeadings, mergeStackedHeadingLines, detectTypographyHeadings, detectDocumentStyleHeadings, detectSiblingStyleHeadings, detectRepeatedPageLabels, detectPageLeadHeadings, refineDocumentStyleHeadings, detectMarkerHeadings, detectTableCaptions, detectKoreanListBlocks, removeHeaderFooterBlocks, runningLinePatterns, stripAbsorbedRunningLines } from "./block-detect.js"
import { turnItems, turnRect } from "./page-rotation.js"
import { fieldsWithoutAppearance } from "./form-values.js"
import { dropPageNumberLines } from "./page-number-lines.js"
import { collectPdfOutline } from "./outline.js"
import { sanitizeBlockControlChars, cleanPdfText, splitSingleCellTables, joinLatinCellWraps, DASHED_PAGE_NUMBER } from "./text-clean.js"
import { applyLinkAnnotations, linkTouchesLabel, mergeLinkRuns } from "./links.js"
import { applyFormulaOcr } from "./formula-ocr.js"
import { handwritingFallbackModels, ocrModelsCached, resolveOcrModels } from "../ocr/models.js"
import { validateOcrOptions } from "../ocr/options.js"
import { splitContactTables } from "./contact-table.js"
import { pushAll } from "./large-arrays.js"
import { loadPdf, extractPdfMetadata, isHancomPdf, isPreciseGapProducer } from "./document-info.js"
import { invisibleLog, reportInvisible } from "../invisible-text.js"
import { notePdfInvisible } from "./invisible.js"
export { isPreciseGapProducer, extractPdfMetadataOnly } from "./document-info.js"

// 기존 공개 API 경로 유지 — 이동된 함수의 re-export

/**
 * 그림 영역 OCR 대상 — `ocr: true` 는 글 없는 그림 후보 전부(쪽 면적 2%+·머리 띠 로고), 기본값의 자동 OCR 은 쪽 면적 5% 넘는 큰
 * 그림만 읽는다(작은 아이콘·로고는 잡음 글이 되기 쉽고 쪽당 시간을 키운다). 큰 그림이 없는 쪽은 뺀다
 */
export function ocrImageRegions(regions: Map<number, ImageRegion[]>, large: Set<ImageRegion>, all: boolean): Map<number, ImageRegion[]> {
  if (all) return regions
  const out = new Map<number, ImageRegion[]>()
  for (const [p, rs] of regions) {
    const big = rs.filter(r => large.has(r))
    if (big.length) out.set(p, big)
  }
  return out
}

/** 잘라 읽을 그림 목록에는 회전한 쪽과 원점이 옮겨진 쪽이 없다. 원 좌표에서 클립 뒤의 그림을 확인한다. */
function hasFullPageImage(ops: OpList, view: number[]): boolean {
  return extractImageRegions(ops.fnArray, ops.argsArray, true).some(r =>
    r.x1 <= view[0] + 1 && r.y1 <= view[1] + 1 && r.x2 >= view[2] - 1 && r.y2 >= view[3] - 1)
}

function watermarkText(items: NormItem[]): string {
  return escapeLiteralTags(escapeLiteralDollar(items.map(it => it.text).join(" ").trim()))
}

function startsWithMark(first: IRBlock | undefined, page: number, text: string): first is IRBlock & { text: string } {
  return first?.type === "paragraph" && first.pageNumber === page && first.text?.split(/[\r\n]/, 1)[0] === text
}

export { mergeCrossPageTables }
export { cleanPdfText }
export { detectTableCaptions, detectKoreanListBlocks, removeHeaderFooterBlocks }

// ─── 안전 한계값 (구조적 파싱과 무관) ────────────────
const MAX_PAGES = 5000
const MAX_TOTAL_TEXT = 100 * 1024 * 1024 // 100MB
/** 이 시간(ms)마다 쪽 사이에서 이벤트 루프에 차례를 넘긴다 */
const YIELD_EVERY_MS = 50
/** 이보다 쪽당 평균 글자 수가 적으면 문서에 텍스트층이 없다고 본다. */
const MIN_TEXT_PER_PAGE = 10

/** 블록 글의 공백(스페이스·탭·줄바꿈) 뺀 글자 수, 표는 칸 글까지. 쪽 품질(computePageQuality)의 textChars 와 같은 셈 */
function nonSpaceChars(blocks: IRBlock[], skip = /[ \t\n\r]/g): number {
  let n = 0
  for (const b of blocks) {
    n += (b.text ?? "").replace(skip, "").length
    if (b.type === "table" && b.table) for (const row of b.table.cells) for (const c of row) n += (c.text ?? "").replace(skip, "").length
  }
  return n
}

/** 대기 중인 타이머·입출력을 먼저 돌리고 돌아온다(브라우저는 setTimeout) */
function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => typeof setImmediate === "function" ? setImmediate(resolve) : setTimeout(resolve, 0))
}

export async function parsePdfDocument(buffer: ArrayBuffer, options?: ParseOptions): Promise<InternalParseResult> {
  // The engine copies its input; both OCR paths can reuse the caller's original bytes.
  // pdfium(OCR·수식·쪽 그림)에는 입력 훑기가 고친 사본을 넘긴다(아래 pdfiumBuffer): 원본이면 hayro 가 건너뛴 압축 폭탄을 pdfium 이 다 푼다
  const formulaBuffer: ArrayBuffer | null = options?.formulaOcr ? buffer : null
  // ocr 을 지정하지 않으면(false 아님) 텍스트층 없는 쪽과 큰 그림 속 글을 자동 OCR — 내장 모델이 이미 캐시에 있을 때만(다운로드하지 않는다)
  // 모델을 골랐으면(ocrDet·ocrRec·ocrRecDict) 자동 OCR 은 고른 모델 파일이 있을 때만
  const ocrOptionError = validateOcrOptions(options)
  if (ocrOptionError) throw new KordocError(ocrOptionError)
  const autoOcr = options?.ocr === undefined && await ocrModelsCached(resolveOcrModels(options)) &&
    (options?.ocrRec !== "auto" || await ocrModelsCached(handwritingFallbackModels(resolveOcrModels(options))))
  const ocrBuffer: ArrayBuffer | null = options?.ocr || autoOcr ? buffer : null
  const doc = await loadPdf(buffer)
  let docClosed = false
  let guarded: ArrayBuffer | undefined
  let guardEdits = doc.inputGuard.edits
  const pdfiumBuffer = (): ArrayBuffer => guarded ??= guardedCopy(buffer, guardEdits)
  // 자동 OCR 은 텍스트층이 없는 쪽만 읽는다
  const filler = options?.ocr && options.ocr !== "force" ? new BrokenTextFiller(async () => {
    const { RegionReader, builtinOcrConfig } = await import("../ocr/pdf-ocr.js")
    return RegionReader.open(pdfiumBuffer(), typeof options.ocr === "function" ? options.ocr : "builtin", builtinOcrConfig(options))
  }, async () => (await parsePdfDocument(buffer, { ...options, ocr: false, images: false, pageImages: false, formulaOcr: false, onProgress: undefined })).pageQuality as PageQuality[]) : undefined
  // 그림 화소는 hayro 가 디코딩한다 — 그림을 읽는 판정 모듈(글머리 그림·화살표·그림 추출)은 쪽 객체의 objs 로 받는다.
  // 그림 바이트를 뽑지 않으면 큰 그림은 디코딩하지 않고 지문(imageDigest)으로 중복만 가린다
  const prefetchImages = options?.images !== false
  const imageObjs = { get(id: string, cb?: (data: unknown) => void) { const v = doc.image(id, prefetchImages); cb?.(v); return v } }
  const imagePage = { objs: imageObjs, commonObjs: imageObjs, imageDigest: (id: string) => doc.imageDigest(id) }
  // 글꼴 객체 — 판정 모듈이 쓰는 필드(이름·Type3·복합·/Differences·ToUnicode·글리프 윤곽 글꼴)만
  const fontObjs = new Map<string, Record<string, unknown> | null>()
  const fontObj = (key: string) => {
    if (!key.startsWith("hy_")) return undefined
    if (!fontObjs.has(key)) {
      // 글꼴 하나가 깨져도 그 쪽을 잃지 않는다 — 글꼴 정보 없이 읽는다
      try {
        const info = hayroFontInfo(doc, key)
        if (!info) fontObjs.set(key, null)
        else {
          const differences: string[] = [], map: string[] = []
          for (const [c, n] of info.differences) differences[c] = n
          for (const [c, u] of info.toUnicode) map[c] = u
          let dataLoaded = false
          let dataValue: Uint8Array | undefined
          fontObjs.set(key, {
            name: info.name,
            isType3Font: info.subtype === "Type3",
            composite: info.composite,
            differences,
            toUnicode: { _map: map },
            // 글꼴 파일(한글 글꼴은 수십 MB)은 윤곽을 보는 판정이 물을 때만 푼다
            get data() {
              if (!dataLoaded) {
                dataLoaded = true
                try { dataValue = hayroFontData(doc.fontFile(key)) } catch { /* 글꼴 파일을 못 풀면 파일 없는 글꼴로 본다 */ }
              }
              return dataValue
            },
          })
        }
      } catch { fontObjs.set(key, null) }
    }
    return fontObjs.get(key) as { name?: string; isType3Font?: boolean } | null | undefined
  }

  try {
    const pageCount = doc.pageCount()
    if (pageCount === 0) throw new KordocError("PDF에 페이지가 없습니다.")

    // 메타데이터 추출 (best-effort) — PDF는 항상 실제 페이지 단위 (#66)
    const metadata: DocumentMetadata = { pageCount, pageMode: "layout" }
    const info = pdfInfo(doc)
    extractPdfMetadata(info, metadata)

    const blocks: IRBlock[] = []
    const warnings: ParseWarning[] = []
    if (doc.openDecodeLimits) warnings.push({ message: `PDF 를 여는 동안 스트림 ${doc.openDecodeLimits}개가 풀면 ${MAX_CONTENT_BYTES / 1048576}MB 를 넘어 읽지 않았습니다 (압축 폭탄 의심)`, code: "PARTIAL_PARSE" })
    if (doc.inputGuard.deepValues) warnings.push({ message: `PDF 객체 값 ${doc.inputGuard.deepValues}곳이 ${MAX_NESTING}단 넘게 겹쳐 있어 빈 값(null)으로 읽었습니다`, code: "PARTIAL_PARSE" })
    const bare = fieldsWithoutAppearance(new Uint8Array(buffer))
    if (bare.length) {
      const names = [...new Set(bare.filter(Boolean))], shown = names.slice(0, 10).map(n => n.length > 40 ? n.slice(0, 40) + "…" : n).join(", ")
      warnings.push({ message: `양식 칸 ${bare.length}개의 채운 값을 읽지 않았습니다${shown ? `(${shown}${names.length > 10 ? " …" : ""})` : ""}. 값만 있고 화면 모양(appearance)이 없는 양식입니다. 뷰어에서 열어 PDF 로 다시 인쇄하면 값까지 읽습니다`, code: "PARTIAL_PARSE" })
    }
    const pageQuality: PageQuality[] = []
    let totalChars = 0
    let totalTextBytes = 0
    const effectivePageCount = Math.min(pageCount, MAX_PAGES)

    // 페이지 범위 필터링
    const pageFilter = options?.pages ? parsePageRange(options.pages, effectivePageCount) : null
    if (pageCount > MAX_PAGES && (!options?.pages || hasRequestedPagesAfter(options.pages, MAX_PAGES, pageCount))) {
      warnings.push({ message: `${pageCount}쪽 중 앞 ${MAX_PAGES}쪽만 파싱했습니다 (쪽 수 상한)`, code: "PARTIAL_PARSE" })
    }
    const totalTarget = pageFilter ? pageFilter.size : effectivePageCount

    const pageRasters = options?.pageImages ? new (await import("../ocr/page-images.js")).PageImageSink(options.pageImages) : null
    // 전체 문서의 폰트 크기 빈도 수집 (헤딩 감지용) — 빈도 Map으로 메모리 절약
    const fontSizeFreq = new Map<number, number>()
    const pageHeights = new Map<number, number>()
    const pageWidths = new Map<number, number>()
    // 글꼴 id → 실제 서체 이름(서브셋 접두 뗌) — 제목 강등의 기울임·굵기 증거
    const faceNames = new Map<string, string>()
    // 큰 이미지가 있는 페이지 (needsOcr 경고 노이즈 필터 + SKIPPED_IMAGE)
    const pagesWithLargeImage = new Set<number>()
    /** 쪽을 덮는 스캔 그림에 다른 프로그램의 OCR 글을 숨은 글자로 얹은 쪽 */
    const scanLayerPages = new Set<number>()
    // 텍스트 없는 큰 이미지 영역: page → count
    const skippedImagePages = new Map<number, number>()
    const uncoveredImageRegions = new Map<number, ImageRegion[]>()
    // 그 가운데 쪽 면적 5% 넘는 큰 그림 — 기본값(자동 OCR)은 이것만 읽는다 (ocrImageRegions)
    const largeImageRegions = new Set<ImageRegion>()
    // 이미지 XObject 바이트 추출 상태 (문서 단위 중복 억제·상한).
    // image 블록은 페이지 경계 표 병합(mergeCrossPageTables)의 인접성을 깨지 않도록
    // 페이지별로 모아뒀다가 병합 후 주입한다.
    const wantWebp = options?.imageFormat === "webp" && options.images !== false
    const encodeWebp = wantWebp ? await loadWebpEncoder() : null
    if (wantWebp && !encodeWebp) warnings.push(WEBP_UNAVAILABLE)
    const imageState = createPdfImageState(encodeWebp ?? undefined, options?.imagePlacement === "flow", !!options?.dropBlankImages && options?.images !== false, { maxImages: options?.maxImages, maxImageBytes: options?.maxImageBytes })
    const readQr = options?.qrCodes ? await loadQrReader() : null
    if (options?.qrCodes && !readQr) warnings.push(QR_UNAVAILABLE)
    const imageBulletShapes = new Map<string, boolean>()
    const imageArrowDirections = new Map<string, -1 | 0 | 1>()
    const extractedImages: ExtractedImage[] = []
    const pageImageBlocks = new Map<number, IRBlock[]>()
    // 쪽을 넘는 칸 — 앞 쪽 마지막 칸을 다음 쪽 클립 판정에 넘긴다 (clip-cells continues, 문서 단계 mergeContinuedCells)
    const carry: PageCarry = {}
    // 반올림 전 좌표(NormItem.fx·fw)로 공백을 가리는 규칙(자간 보정·공백 힌트 틈)은 한컴 PDF 실측 — 다른 제작기 PDF(ODL)는 반올림 좌표 그대로.
    // 한글 문서를 "Microsoft: Print To PDF" 로 찍은 보도자료도 한컴 조판 그대로라 같다 — 폭 0 공백 글리프("지원(1 인당"·"(5 천원")를 반올림 틈 1pt 로
    // 재 거짓 공백을 냈다(전통시장 보도자료 어절 F1 .962 → .993)
    const hancomPdf = isHancomPdf(info)
    const preciseGaps = hancomPdf || isPreciseGapProducer(info)
    // OCR 로 갈 벡터 글자 쪽의 그래픽(글자 경로·클립 뺀 연산자 목록) — OCR 글자에 이 쪽의 실제 괘선을 붙인다
    const vectorPageOps = new Map<number, { fnArray: number[]; argsArray: unknown[][] }>()
    // 줄 꺾임 이음의 문서 어휘 증거 — 쪽을 처리할 때마다 그 쪽 줄 글이 더해진다 (line-wrap.ts)
    const wrapLexicon = new WrapLexicon()
    // 쪽마다 본문 위첨자 각주 참조 표시("권고사항⁶⁾") — 쪽 아래 각주를 참조 문단으로 옮길 때 쓴다 (footnotes.ts)
    const noteMarks = new Map<number, PageNotes>()

    // A selected page alone cannot establish the existing three-page repetition rule.
    // Read only nearby text margins; context never enters output, OCR, counts or progress.
    const headerContext: IRBlock[] = []
    // OCR 대조와 품질 판정에는 화면에 찍힌 글만, 출력에는 링크를 붙인 글을 쓴다.
    const labels = new Map<number, { text: string; linked?: string; inferredChars?: number; dedupOcr?: boolean }>()
    const diagonals = effectivePageCount > 1 ? new Map<number, string>() : undefined
    const markedTextPages = new Set<number>()
    let markCharsForDetection = 0
    /** 고르지 않은 이웃 쪽에서 건너뛴 압축 폭탄 의심 스트림. 고른 쪽도 같은 폰트·폼을 쓸 수 있는데 처음 푼 쪽에서만 센다 */
    let contextBombs = 0
    if (pageFilter && pageFilter.size < effectivePageCount) {
      const needMargins = options?.removeHeaderFooter !== false
      for (const number of selectionContextPages(pageFilter, effectivePageCount)) {
        const predecessor = pageFilter.has(number + 1)
        if (!needMargins && !predecessor) continue
        try {
          const content = hayroTextPage(doc, number, predecessor ? diagonals : undefined)
          contextBombs += content.decodeLimits
          if (!needMargins) continue
          const { turn } = content
          const view = turn ? [0, 0, turn.width, turn.height] : content.view
          if (turn) turnItems(content.items, turn)
          pageHeights.set(number, view[3]! - view[1]!)
          pushAll(headerContext, marginContextBlocks(content.items.filter(it => !it.watermark), number, view))
        } catch { /* unavailable context leaves selected content intact */ }
      }
    }

    // 보이지 않게 적힌 글(그리지 않는 글자·3pt 미만): 블록을 다 만든 뒤 알린다 (pdf/invisible.ts)
    const invisible = invisibleLog()
    let parsedPages = 0
    /** 내용 스트림이 있는데 글·그림을 하나도 얻지 못한 쪽, 내용 스트림이 빈 쪽 */
    const unreadPages: number[] = [], emptyPages: number[] = []
    /** 풀면 상한을 넘는 스트림(압축 폭탄 의심)을 건너뛴 쪽: OCR(pdfium)이 그 스트림을 다시 다 풀지 않게 OCR 하지 않는다 */
    const bombPages = new Set<number>()
    /** 글자를 그렸는데 모두 쪽 밖에 찍힌 쪽(되돌리지 않은 큰 cm·Tc 뒤의 글) */
    const offPagePages: number[] = []
    let lastYield = Date.now()
    for (let i = 1; i <= effectivePageCount; i++) {
      if (pageFilter && !pageFilter.has(i)) continue
      // 쪽 사이에서 이벤트 루프에 차례를 넘긴다. 쪽 처리는 대부분 동기라, 넘기지 않으면 200쪽 문서 하나가 서버를 몇 초(CPU 가 적으면
      // 수십 초) 통째로 막아 같은 프로세스의 다른 요청·헬스체크가 응답하지 못한다
      if (Date.now() - lastYield >= YIELD_EVERY_MS) { await yieldToEventLoop(); lastYield = Date.now() }
      try {
        const page = hayroTextPage(doc, i, diagonals)
        if (page.cut) warnings.push({ page: i, message: `페이지 ${i} 해석이 일 상한(연산자·폼 그리기·계획 크기)에 닿아 뒷부분을 읽지 않았습니다`, code: "PARTIAL_PARSE" })
        if (page.unread) unreadPages.push(i)
        if (page.emptyContent) emptyPages.push(i)
        if (page.offPage && !page.items.length) offPagePages.push(i)
        if (page.aborted) warnings.push({ page: i, message: `페이지 ${i} 내용 스트림이 읽을 수 없는 피연산자·연산자에서 끝나 뒷부분을 읽지 않았습니다`, code: "PARTIAL_PARSE" })
        if (page.faint && notePdfInvisible(invisible, page, i, n => isFormShapeFont(fontObj(n)?.name))) scanLayerPages.add(i)
        if (page.decodeLimits) bombPages.add(i)
        if (page.decodeLimits) warnings.push({ page: i, message: `페이지 ${i}: 스트림 ${page.decodeLimits}개가 풀면 ${MAX_CONTENT_BYTES / 1048576}MB 를 넘어 읽지 않았습니다 (압축 폭탄 의심)`, code: "PARTIAL_PARSE" })
        if (page.clippedGlyphTexts) warnings.push({ page: i, message: `페이지 ${i}: 글리프 ${page.clippedGlyphTexts}개의 유니코드 매김(ToUnicode)이 ${MAX_GLYPH_TEXT}자를 넘어 앞 ${MAX_GLYPH_TEXT}자만 읽었습니다`, code: "PARTIAL_PARSE" })
        // /Rotate 쪽은 글과 선을 보이는 방향으로 세운다: 글리프 흐름을 맞대는 복원 단계가 끝난 뒤 조각을 옮기고, 연산자 목록은 앞에 행렬을 더한다
        const { view, rotate, turn, labelIfUnlinked, scanLabel } = page
        const [viewX1, viewY1, viewX2, viewY2] = turn ? [0, 0, turn.width, turn.height] : view
        const pageW = viewX2 - viewX1, pageH = viewY2 - viewY1
        pageHeights.set(i, pageH)
        pageWidths.set(i, pageW)
        const rawItems = page.items
        const shifted = viewX1 !== 0 || viewY1 !== 0
        // 보정 PNG에 쓸 삽화와 채움은 아래에서 회전·원점을 맞춘 뒤의 좌표로 모은다.
        const art = pageRasters && (rotate % 360 === 0 || turn)
          ? pageRasters.beginArtwork(pageW, pageH) : undefined
        // 선 기반 테이블 감지를 위한 연산자 목록 — 글리프 이름 복원(restoreNamedGlyphs)이 공백 정리 전에 써서 먼저 만든다
        const rawOps = hayroOps(page.events, page.strings)
        let checkedLinks: ReturnType<typeof pdfLinkAnnotations> | undefined
        if (labelIfUnlinked) {
          try {
            checkedLinks = pdfLinkAnnotations(doc, i - 1)
            if (!linkTouchesLabel(labelIfUnlinked, rawItems, checkedLinks, turn)) {
              for (let j = labelIfUnlinked.first; j <= labelIfUnlinked.last; j++) rawItems[j].watermark = "inferred"
            }
          } catch { checkedLinks = [] }
        }
        const fullScan = scanLabel && hasFullPageImage(rawOps, view)
        if (fullScan) {
          for (let j = scanLabel.first; j <= scanLabel.last; j++) rawItems[j].watermark = true
        }
        const differencesOf = (loadedName: string) => (fontObj(loadedName) as { differences?: ArrayLike<string | undefined> } | null | undefined)?.differences
        // 가림 판정은 복원 전 원시 글리프 흐름으로 맞춘다. 집합은 복원 후에도 같은 아이템을 가리킨다.
        const occluded = occludedTextItems(rawItems, rawOps.fnArray, rawOps.argsArray)
        // 줄 끝 공백 글리프(어절 경계에서 꺾인 줄) — 아래 복원들이 아이템 글을 바꾸기 전에 흐름과 맞춘다
        markTrailingSpaceGlyphs(rawItems, rawOps.fnArray, rawOps.argsArray)
        // 아이템 머리 소프트 하이픈(한글 문서의 보이는 붙임표 — 글머리·음수 부호) — 흐름은 지금 맞추고 되살리기는 아래 복원들 뒤에
        const restoreSoftHyphens = softHyphenHeads(rawItems, rawOps.fnArray, rawOps.argsArray)
        restoreNamedGlyphs(rawItems, rawOps.fnArray, rawOps.argsArray, differencesOf, n => fontObj(n)?.name)
        // 유니코드 없는 기호 글리프(U+F000)는 글꼴 윤곽 모양으로 되살린다 — 한컴 자동 글머리표 "▸"·"□"·겹화살괄호 (symbol-glyphs.ts)
        restoreUnmappedGlyphs(rawItems, rawOps.fnArray, rawOps.argsArray, n => fontObj(n) as { data?: Uint8Array } | null | undefined)
        // ToUnicode 에 빠진 CID 대체 공백 글리프("堺" 로 찍히던 것)를 공백으로
        restoreUnmappedCidSpaces(rawItems, rawOps.fnArray, rawOps.argsArray, n => fontObj(n) as CidFontInfo | null | undefined)
        // 크롬 Type3 인쇄가 ToUnicode 에 U+0001 로 적은 빈칸 글리프를 공백으로
        const controlSpaces = restoreControlSpaces(rawItems, rawOps.fnArray, rawOps.argsArray, n => fontObj(n) as (CidFontInfo & { isType3Font?: boolean }) | null | undefined)
        // 자간 벌린 글("E M A I L") — 글리프 흐름의 진짜 공백으로 낱말 경계를 되살린다
        restoreTrackedSpacing(rawItems, rawOps.fnArray, rawOps.argsArray)
        // pdfjs 가 글자 틈으로 만든 공백 아이템 표시 — 균등배분 판정이 진짜 공백 글리프에서만 끊도록
        markSyntheticSpaces(rawItems, rawOps.fnArray, rawOps.argsArray)
        // 그런 쪽은 낱말 사이를 늘 빈칸 글리프로 찍고, 글자마다 따로 찍으며 SVG 글 너비 맞춤(lengthAdjust)이 벌린 글자 틈에 pdfjs 가 합성 공백을 넣는다.
        // 같은 줄 두 글자 사이 1em 아래 틈의 합성 공백은 글자 틈이라 빼고, 앞 글자 폭을 다음 글자까지 늘려 붙인다: 틈(0.17em 안팎, 너비 맞춤이 늘린
        // 짧은 글은 0.4em)이 공백 문턱 근처라 좌표 반올림에 따라 공백이 생겼다("5 명"·"공간정 보"·"항 목"). 다음이 빈칸 글리프면 그대로(낱말 사이),
        // 칸·단 사이처럼 넓은 틈은 공백 조각만 빼고 틈은 둔다
        // 글자 틈은 양쪽이 한 글자이거나 안에서도 벌어진 조각일 때, 0.45em 아래, 세로 괘선이 지나지 않는 자리만이다: 칸 여백 6px 아래인 보통 웹 표는 칸
        // 사이 틈이 1em 안이라 "건설과12,345,678", "111,111,110110,000,250" 으로 붙었다(맥 크롬 인쇄, Apple SD Gothic Neo)
        let rawExtractedLines: ReturnType<typeof extractLines> | undefined
        if (controlSpaces) {
          const kept: PdfTextItem[] = []
          const letterSpaced = (it: PdfTextItem) => !!it.gaps || [...it.str.trim()].length === 1
          rawExtractedLines = extractLines(rawOps.fnArray, rawOps.argsArray, turn || shifted ? undefined : art?.fill)
          const rules = rawExtractedLines.verticals
          for (let k = 0; k < rawItems.length; k++) {
            const it = rawItems[k] as PdfTextItem & { synthetic?: boolean }
            if (!(it.synthetic && typeof it.str === "string" && !it.str.trim())) { kept.push(it); continue }
            const size = Math.hypot(it.transform[2], it.transform[3])
            const prev = kept[kept.length - 1], next = rawItems[k + 1] as PdfTextItem | undefined
            const glyphs = !!prev?.str?.trim() && !!next?.str?.trim() && Math.abs(next!.transform[5] - prev!.transform[5]) <= 1
            const gap = glyphs ? next!.transform[4] - (prev!.transform[4] + prev!.width) : Infinity
            const x = glyphs ? next!.transform[4] : 0, y = glyphs ? next!.transform[5] + size * 0.3 : 0
            if (gap > 0 && gap < size * 0.45 && letterSpaced(prev!) && letterSpaced(next!) &&
              !rules.some(v => v.x1 >= x - gap - 1 && v.x1 <= x + 1 && Math.min(v.y1, v.y2) <= y && Math.max(v.y1, v.y2) >= y)) prev!.width += gap
            else if (it.width >= size * 0.35) kept.push(it)
          }
          rawItems.length = 0
          pushAll(rawItems, kept)
        }
        // 자간 넓힌 한글 줄의 pdfjs 가짜 공백("한 국 정부 가") — 친 공백을 늘 공백 글리프로 찍는 한컴 PDF 만
        if (hancomPdf) joinTrackedHangul(rawItems, rawOps.fnArray, rawOps.argsArray)
        restoreSoftHyphens()
        // 공백으로 적힌 글머리 점 — 글리프 흐름을 맞대는 위 단계들이 끝난 뒤에 덧붙인다
        pushAll(rawItems, spaceMappedDots(rawOps.fnArray, rawOps.argsArray, n => fontObj(n) as { data?: Uint8Array } | null | undefined))
        // 유니코드를 모르는 글자는 그 조각만 OCR 로 읽어 채운다. 회전·원점 이동 쪽은 래스터 좌표가 어긋나 제외하고,
        // 끝까지 읽지 못한 쪽은 압축 폭탄이 남아 있는지 몰라 pdfium 에 넘기지 않는다
        const unfilled = filler && !turn && !shifted && rotate % 360 === 0 && !bombPages.size && !contextBombs && !page.cut && !page.aborted && !doc.openDecodeLimits
          ? await filler.fill(i, rawItems.filter(it => !occluded.has(it) && !it.watermark)) : undefined
        const charsBefore = totalChars
        if (turn) turnItems(rawItems, turn)
        // 가림·글리프 복원은 그리기 명령과 같은 순서로 끝낸 뒤 분리한다. 워터마크의 공백도 본문의 간격 힌트가 되지 않게 한다.
        let body = occluded.size ? rawItems.filter(it => !occluded.has(it)) : rawItems
        let hiddenCount = occluded.size
        let markItems: NormItem[] | undefined
        let inferred: NormItem[] | undefined
        let pageText = ""
        if (body.some(it => it.watermark)) {
          const marked = body.filter(it => it.watermark)
          // 조각을 이으면 첫 글꼴만 남으므로 각 글꼴의 기호를 먼저 복원한다.
          for (const it of marked) {
            const table = it.fontName && symbolFontTable(fontObj(it.fontName)?.name)
            if (table) it.str = remapSymbolText(it.str, table)
          }
          const visibleMarks = (raw: PdfTextItem[]) => filterHiddenText(normalizeItems(raw), pageW, pageH, viewX1, viewY1)
          // 쪽 밖의 조각을 먼저 합치면 숨긴 글이 되살아나거나 보이던 글이 사라진다.
          const count = marked.length
          const original = visibleMarks(marked)
          // 붙인 사선의 중심점은 원래 글자가 없던 그림에 걸칠 수 있다. 그림·벡터 검사에는 조각별 좌표를 쓴다.
          const inferredParts = marked.filter(it => it.watermark === "inferred")
          const allInferred = inferredParts.length === count
          if (inferredParts.length) inferred = allInferred ? original.visible : visibleMarks(inferredParts).visible
          if (!original.hiddenCount) joinWatermarkRuns(marked)
          const joined = marked.length !== count
          const { visible, hiddenCount: hiddenMarks } = joined ? visibleMarks(marked) : original
          hiddenCount += hiddenMarks
          const label = watermarkText(visible)
          if (label) {
            labels.set(i, { text: label })
            markItems = visible
            totalTextBytes += label.length * 2
          }
          // 품질에는 태그 문구를 빼고 이어 읽은 글만 센다.
          if (inferred) {
            if (allInferred) pageText = label
            else if (!joined) pageText = watermarkText(inferred)
            else pageText = watermarkText(visibleMarks(marked.filter(it => it.watermark === "inferred")).visible)
          }
          body = body.filter(it => !it.watermark)
        }
        const items = normalizeItems(body)
        if (!preciseGaps) for (const it of items) { delete it.fx; delete it.fw }

        // hidden text 필터링 + 경고 수집
        const filtered = filterHiddenText(items, pageW, pageH, viewX1, viewY1)
        // 세로쓰기 글상자(한 자씩 쌓은 기둥이 오른쪽→왼쪽)는 기둥마다 한 줄로
        const joined = joinVerticalColumns(filtered.visible)
        // 탭 채움 리더(가운뎃점)는 글이 아니다 — 목차 줄이 "제목 ···· 3" 로 남던 것. 글꼴 크기 빈도(제목 판정의 본문 크기)는 빼기 전
        // 아이템으로 센다 — 목차 긴 문서에서 리더 점 수천 개가 빠지면 중앙값이 흔들려 제목 판정이 통째로 바뀐다(강원 정보화 계획 402 → 233)
        const visible = dropTabLeaderDots(joined)
        hiddenCount += filtered.hiddenCount
        if (hiddenCount > 0) {
          warnings.push({ page: i, message: `${hiddenCount}개 숨겨진 텍스트 요소 필터링됨`, code: "HIDDEN_TEXT_FILTERED" })
        }

        // 폰트 크기 빈도 수집
        for (const item of joined) {
          if (item.fontSize > 0) fontSizeFreq.set(item.fontSize, (fontSizeFreq.get(item.fontSize) || 0) + 1)
        }
        // 글자 겹치기 원·네모 번호(◯ 한가운데 작은 숫자) → 원 숫자 — 글자 크기 빈도를 센 뒤라 제목 판정의 본문 크기는 그대로다
        mergeEnclosedDigits(visible)

        // 링크 어노테이션(/Annots /URI) → [text](url) 래핑 — 실패해도 텍스트 파싱 진행
        const mark = labels.get(i)
        try {
          const links = checkedLinks ?? pdfLinkAnnotations(doc, i - 1)
          const annotations = turn ? links.map(l => l.rect ? { ...l, rect: turnRect(l.rect, turn) } : l) : links
          applyLinkAnnotations(visible, annotations)
          if (mark && markItems && annotations.length) {
            // 추론한 문구는 뒤의 그림 영역·벡터 글자 검사에도 쓰므로 원본을 바꾸지 않는다.
            const runs = markItems.map(item => ({ ...item }))
            applyLinkAnnotations(runs, annotations)
            const linked = watermarkText(runs)
            if (linked !== mark.text) {
              mark.linked = linked
              totalTextBytes += (linked.length - mark.text.length) * 2
            }
          }
        } catch { /* 어노테이션 파싱 실패 무시 */ }

        // Downstream table/header/page-break geometry assumes an origin of (0,0).
        // Translate both text and graphics, after annotations have matched user coordinates.
        // Filtering alone would retain text but misclassify a repeated body as a header.
        const layer = inferred ? visible.concat(inferred) : visible
        if (shifted) for (const item of layer) { item.x -= viewX1; item.y -= viewY1 }
        const opList = shifted || turn ? {
          fnArray: [OPS.transform, ...rawOps.fnArray],
          argsArray: [turn ? turn.matrix : [1, 0, 0, 1, -viewX1, -viewY1], ...rawOps.argsArray],
        } : rawOps

        // 심볼 폰트(Wingdings) 글리프 복원
        remapSymbolFontItems(visible, (loadedName) => fontObj(loadedName)?.name)
        remapControlGlyphs(visible, differencesOf)
        await restoreImageBullets(visible, imagePage, opList.fnArray, opList.argsArray, imageBulletShapes)
        restoreVectorBullets(visible, opList.fnArray, opList.argsArray)
        // 글꼴 id(g_d0_fN)는 글꼴 객체마다 다르다. 크롬은 한 서체를 Type3 글꼴 객체 여러 개(256자마다 새 객체)로 쪼개
        // 같은 본문이 "다른 서체"로 보여 제목으로 승격된다(#89). Type3 는 서브셋 접두(ABCDEF+)를 뗀 서체 이름으로 맞춘다.
        // 다른 글꼴은 같은 이름의 서브셋 객체 차이가 굵게 흉내 낸 제목의 유일한 증거일 수 있어 그대로 둔다(ODL 181 Calibri).
        // 서브셋 접두가 없는 Type3 이름(cairo "T2"·"T3")은 쪽마다 다른 글꼴에 되쓰여 합치지 않는다
        const faces = new Map<string, string>()
        for (const it of visible) {
          if (!it.fontName) continue
          let face = faces.get(it.fontName)
          if (face === undefined) {
            const obj = fontObj(it.fontName)
            face = (obj?.isType3Font && /^[A-Z]{6}\+./.test(obj.name ?? "") && obj.name!.slice(7)) || it.fontName
            faces.set(it.fontName, face)
          }
          it.fontName = face
          if (!faceNames.has(face)) faceNames.set(face, (fontObj(face)?.name ?? "").replace(/^[A-Z]{6}\+/, ""))
        }
        // 리터럴 $ 는 \$ — $…$ 는 수식 스팬 전용(IR 규약, HWPX·HWP5 와 같음). 종전엔 "단가(US $) … 금액(US $)" 사이가
        // 마크다운에서 수식으로 읽혀 사라졌다(야생생물 신고서·어셈블리 "lda $30,-16($30)"). 심볼 글꼴 복원 뒤라야 글자 표가 안 어긋난다
        for (const it of visible) if (it.text.includes("$")) it.text = escapeLiteralDollar(it.text)
        // 태그 모양 원문 글자 "<sub>"·"</sup>" 는 \<sub> — 첨자 끔(기본)·평문이 원문 글자까지 걷던 것 (#122, escapeLiteralTags)
        for (const it of visible) if (it.text.includes("<")) it.text = escapeLiteralTags(it.text)
        // 한컴 수식 글꼴 글자 → $…$ 수식 스팬 (HWPX·HWP5 수식 출력과 같은 모양, 리터럴 $ 이스케이프 뒤)
        wrapEquationRuns(visible, face => faceNames.get(face))

        // 이미지 영역 감지 — 텍스트 없는 큰 이미지는 무음 정보손실이므로 가시화 (ODL 아이디어)
        // 쪽 블록 추출도 이 목록을 다시 쓴다
        const pageArea = pageW * pageH
        const pageImageRegions = pageArea > 0 ? extractImageRegions(opList.fnArray, opList.argsArray) : undefined
        if (pageImageRegions) {
          // 잘게 쪼갠 그림이나 바둑판 무늬에서 조각마다 글자 전체를 다시 훑지 않는다.
          const artwork = pageImageRegions.length <= 128 ? art : undefined
          let uncovered = 0
          for (const r of pageImageRegions) {
            const area = (r.x2 - r.x1) * (r.y2 - r.y1)
            // 쪽 면적 2% 넘는 그림은 OCR 영역 후보(로고 글 "LAW LIBRARY", ODL 085), 5% 넘는 것만 "읽지 못한 그림" 경고 — 1% 로 내리면
            // 아이콘이 잡음 글("0 0")로 들어와 제목 구조가 흐트러진다(ODL 200 실측)
            // 쪽 머리 띠(위 20%)의 작은 로고(0.5% 이상)도 — 기관·사업 이름이 로고 글로만 있다(ODL 147·148·150 "ECO Circle")
            const headerLogo = area >= pageArea * 0.005 && r.y1 >= pageH * 0.8
            // 글 한 줄을 그림으로 찍은 가는 띠(0.5% 이상, 가로가 높이 6배 이상·쪽 높이 4% 이하)도 — 각주를 띠 그림으로 둔 쪽(ODL 184 "1 Evaluated
            // against …")은 줄이 쪽 면적 1~2% 띠 여럿이다. 기본 자동 OCR 은 5% 넘는 그림만 읽어 `ocr: true` 에서만 쓰인다
            const textStrip = area >= pageArea * 0.005 && r.x2 - r.x1 >= (r.y2 - r.y1) * 6 && r.y2 - r.y1 <= pageH * 0.04
            const small = area < pageArea * 0.02 && !headerLogo && !textStrip
            if (small && !artwork) continue
            const large = area >= pageArea * 0.05
            if (large) pagesWithLargeImage.add(i)
            const hasText = layer.some(it => {
              const cx = it.x + it.w / 2
              const cy = it.y + (it.h || it.fontSize) / 2
              return cx >= r.x1 && cx <= r.x2 && cy >= r.y1 && cy <= r.y2
            })
            // 그림 가장자리에 설명만 걸쳤다면 보정본에서 삽화를 남긴다. 영역 OCR 판정은 그대로 둔다.
            if (hasText && artwork && area <= pageArea / 2) {
              const dx = (r.x2 - r.x1) / 6, dy = (r.y2 - r.y1) / 6
              if (!layer.some(it => it.x + it.w >= r.x1 + dx && it.x <= r.x2 - dx &&
                  it.y + (it.h || it.fontSize) >= r.y1 + dy && it.y <= r.y2 - dy)) artwork.captioned.push(r)
            }
            if (hasText) continue
            if (large) uncovered++
            if (small || rotate % 360 !== 0 || shifted) {
              artwork?.figures.push(r)
              continue
            }
            const regions = uncoveredImageRegions.get(i) ?? []
            regions.push(r)
            uncoveredImageRegions.set(i, regions)
            if (large) largeImageRegions.add(r)
          }
          if (uncovered > 0) skippedImagePages.set(i, uncovered)
        }

        const marks = superscriptNoteMarks(visible)
        // 쪽 선은 한 번만 뽑는다. 옮기거나 돌리지 않은 쪽은 opList 가 rawOps 라 위 합성 공백 정리에서 뽑은 선을 그대로 쓴다.
        // 선을 읽기만 하는 각주 구분선·합성 공백 판정이 쪽 블록 추출(선을 거르고 잇는다)보다 먼저 쓴다
        let preExtractedLines = !shifted && !turn ? rawExtractedLines : undefined
        if (marks.length || art && (visible.length || !pageImageRegions?.length)) {
          preExtractedLines ??= extractLines(opList.fnArray, opList.argsArray, art?.fill)
          if (marks.length) noteMarks.set(i, { marks, seps: footnoteSeparators(preExtractedLines.horizontals, pageW, pageH) })
        }
        // 본문 글 밖 여백에 세로로 돌려 찍은 글(arXiv 도장)은 가로 줄 흐름에 섞이면 옆 본문 줄에 붙는다 — 따로 떼어 쪽 첫 문단으로
        const stamp = marginStamp(visible)
        const flow = stamp.length ? visible.filter(it => !stamp.includes(it)) : visible
        // 가로 쪽 두 쪽 모아찍기는 왼쪽 쪽 → 오른쪽 쪽
        const rightArrows = options?.tables !== false ? await detectRightArrowRegions(imagePage, opList.fnArray, opList.argsArray, imageArrowDirections) : []
        const pageBlocks = orderTwoUpPage(extractPageBlocksWithLines(flow, i, opList, pageW, pageH, undefined, options?.tables !== false, carry, wrapLexicon, rightArrows, pageImageRegions, preExtractedLines), pageW, pageH)
        if (stamp.length) pageBlocks.unshift({ type: "paragraph", text: [...stamp].sort((a, b) => a.y - b.y).map(it => it.text).join(" "), pageNumber: i })
        for (const b of pageBlocks) blocks.push(b)

        // 이미지 XObject 바이트 추출 — 블록 주입은 표 병합 후(injectPageImageBlocks)
        // images:false 면 PNG 인코딩을 건너뛰고 자리 표시 블록만 받는다
        try {
          const { blocks: imgBlocks, images: pageImages } = await extractPageImages(imagePage, opList.fnArray, opList.argsArray, i, imageState, warnings, options?.images !== false, readQr ?? undefined)
          if (imgBlocks.length > 0) pageImageBlocks.set(i, imgBlocks)
          pushAll(extractedImages, pageImages)
        } catch { /* 이미지 추출 실패가 텍스트 파싱을 막지 않도록 */ }

        // 이미지 기반 PDF 감지 + 크기 제한용 문자 수 집계 + 페이지 품질 신호
        if (pageText) {
          totalChars += pageText.replace(/\s/g, "").length
          if (mark) mark.inferredChars = pageText.replace(/[ \t\n\r]/g, "").length
        }
        // 쪽을 덮은 스캔만 대조한다. 본문에도 같은 제목이 있으면 OCR 첫 줄을 보존한다.
        if (mark && options?.ocr !== false && pagesWithLargeImage.has(i) &&
            !pageBlocks.some(b => startsWithMark(b, i, mark.text)) && (fullScan ?? hasFullPageImage(rawOps, view))) mark.dedupOcr = true
        for (const b of pageBlocks) {
          let t = b.text || ""
          // 표 블록은 text 없이 table만 가지므로 셀 텍스트도 집계 — 괘선 양식(표-전용)
          // 문서가 totalChars=0으로 이미지 기반 오판되어 정상 파싱 표가 OCR로
          // 대체되는 것 방지. 페이지 품질(computePageQuality) 집계도 같은 뿌리.
          if (b.type === "table" && b.table) {
            const cellText = b.table.cells.map(row => row.map(c => c.text).join(" ")).join("\n")
            t = t ? t + "\n" + cellText : cellText
          }
          totalChars += t.replace(/\s/g, "").length
          totalTextBytes += t.length * 2
          pageText += pageText ? "\n" + t : t
        }
        // 텍스트층 밖 곡선 글자 — 글자를 채운 경로로 그린 쪽은 텍스트층 신호만으론 멀쩡해 보인다 (vector-glyphs.ts)
        const vector = scanVectorGlyphs(opList.fnArray, opList.argsArray, layer)
        const quality = unfilled ?? computePageQuality(i, pageText, vector.glyphs)
        if (unfilled) totalChars = charsBefore + unfilled.textChars
        pageQuality.push(quality)
        if (art) {
          // 글이 적어도 큰 스캔이 없는 벡터 도면은 채움이 사선처럼 보일 수 있다.
          const drawing = !pagesWithLargeImage.has(i) && (quality.ocrReason === "vector_text" ||
            quality.ocrReason === "low_text" && !pageImageRegions?.length)
          if (!quality.needsOcr || drawing) pageRasters?.protectFigures(i, art, uncoveredImageRegions.get(i))
        }
        // 긴 표시 문구가 이웃한 스캔의 OCR을 막지 않도록 이 쪽에 모자란 글자 수까지만 센다.
        if (mark?.text && !inferred && !pageImageRegions?.length && !vector.glyphs && (!quality.textChars || textLayerUsable(quality))) {
          const shortfall = Math.max(0, MIN_TEXT_PER_PAGE - quality.textChars)
          if (!shortfall || mark.text.replace(/\s/g, "").length >= shortfall) {
            markCharsForDetection += shortfall
            markedTextPages.add(i)
          }
        }
        // 회전·원점 이동 쪽은 OCR 래스터 좌표가 사용자 공간과 어긋나 종전대로(래스터 괘선) 둔다
        if (options?.ocr && quality.ocrReason === "vector_text" && rotate % 360 === 0 && viewX1 === 0 && viewY1 === 0) {
          vectorPageOps.set(i, ocrVectorOps(opList, vector.paths))
        }
        if (totalTextBytes > MAX_TOTAL_TEXT) throw new KordocError("텍스트 추출 크기 초과")
        parsedPages++
        options?.onProgress?.(parsedPages, totalTarget)
      } catch (pageErr) {
        // 크기 초과는 전체 중단
        if (pageErr instanceof KordocError) throw pageErr
        // 문서 해석 일 상한을 다 썼으면 남은 쪽은 읽지 않는다(쪽마다 같은 경고를 쌓지 않는다)
        if (pageErr instanceof HayroLimitError) {
          warnings.push({ page: i, message: `PDF 해석 일 상한(연산자·폼 그리기·계획 크기)에 닿아 ${i}쪽부터 읽지 않았습니다`, code: "PARTIAL_PARSE" })
          break
        }
        warnings.push({ page: i, message: `페이지 ${i} 파싱 실패: ${pageErr instanceof Error ? pageErr.message : "알 수 없는 오류"}`, code: "PARTIAL_PARSE" })
      }
    }

    // 쪽 루프 뒤에는 hayro 문서를 쓰지 않는다(OCR·쪽 그림·수식은 pdfiumBuffer 사본). 뒤 단계 전에 닫아 엔진 메모리를 먼저 돌려준다.
    // 뒤에서 볼 값만 미리 읽어 둔다
    const contentBombs = doc.inputGuard.contentBombs
    const openDecodeLimits = doc.openDecodeLimits
    guardEdits = doc.inputGuard.edits
    doc.close()
    docClosed = true
    filler?.close()

    // 압축 폭탄으로 풀지 않은 내용 스트림: 내용이 빈 쪽이 그 쪽이다(빈 쪽이 없으면 문서 단위로)
    if (contentBombs) {
      const bomb = `풀면 ${MAX_CONTENT_BYTES / 1048576}MB 를 넘어 읽지 않았습니다 (압축 폭탄 의심)`
      if (emptyPages.length) for (const p of emptyPages) { bombPages.add(p); warnings.push({ page: p, message: `페이지 ${p} 내용 스트림이 ${bomb}`, code: "PARTIAL_PARSE" }) }
      else warnings.push({ message: `내용 스트림 ${contentBombs}개가 ${bomb}`, code: "PARTIAL_PARSE" })
    }
    /** pdfium(OCR·쪽 그림·수식)에 맡기지 않는 쪽: 압축 폭탄 의심 쪽, 문서를 여는 동안 걸렸으면 모든 쪽 */
    const bombSuspect = (p: number) => openDecodeLimits > 0 || bombPages.has(p)
    const parsedPageCount = parsedPages || (pageFilter ? pageFilter.size : effectivePageCount)
    const isImageBased = pageFilter?.size !== 0 && (totalChars + markCharsForDetection) / Math.max(parsedPageCount, 1) < MIN_TEXT_PER_PAGE

    // ── OCR 실행 (옵션) — 페이지 단위 선정·병합 ──
    // 대상: "force"=전 페이지 / 문서가 이미지 기반=표시 문구와 본문을 이미 읽은 쪽을 뺀 전 페이지 /
    //       그 외=품질 신호가 OCR 을 권하는 페이지만 (깨진 텍스트층 포함 — F1,
    //       혼합 문서의 스캔 페이지 포함 — F2). 정상 페이지 파싱 결과는 유지 (F3).
    const ocrDone = new Set<number>()
    /** 쪽 전체를 OCR 글로 바꾼 쪽. ocrDone 에는 그림 영역만 읽은 쪽도 있다 */
    const replacePages = new Set<number>()
    /** OCR 을 돌렸지만 텍스트층 글이 더 많거나, 깨졌다고 본 텍스트층이 OCR 글과 같아 텍스트층을 둔 쪽 */
    const textKept = new Set<number>()
    // OCR 을 켠 호출(ocr: true·"force"·함수)은 아래 경고에 "ocr: true 로 다시 파싱" 대신 못 읽은 사유를 싣는다
    const ocrRequested = !!options?.ocr
    let ocrError: string | null = null
    /** ocrLines 옵션 — 내장 OCR 이 읽은 쪽별 줄 */
    const ocrLinesOut = new Map<number, OcrPageLines>()
    // 그림 영역 OCR — ocr: true 와 사용자 프로바이더는 후보 전부, 자동 OCR(기본값)은 큰 그림만.
    // 프로바이더는 판정이 true 와 같다고 적어 둔 계약인데 종전엔 영역을 고르지 않아 호출조차 되지 않았다(#225)
    const allRegions = options?.ocr === true || typeof options?.ocr === "function"
    const ocrRegions = allRegions || autoOcr ? ocrImageRegions(uncoveredImageRegions, largeImageRegions, allRegions) : new Map<number, ImageRegion[]>()
    if (ocrBuffer) {
      const inScope = (p: number) => !pageFilter || pageFilter.has(p)
      const targets = new Set<number>()
      if (options?.ocr === "force" || isImageBased) {
        for (let i = 1; i <= effectivePageCount; i++) {
          if (inScope(i) && (options?.ocr === "force" || !markedTextPages.has(i))) targets.add(i)
        }
      } else {
        for (const pq of pageQuality) {
          if (!pq.needsOcr) continue
          // low_text 는 빈 페이지(표지/간지)일 수 있으므로 큰 이미지가 있는 페이지만
          if (pq.ocrReason === "low_text" && !pagesWithLargeImage.has(pq.page)) continue
          // 자동 OCR 은 텍스트층이 없는 쪽만 — 글꼴 매핑이 깨진 쪽(텍스트층은 있다)은 ocr: true 로
          if (autoOcr && pq.ocrReason !== "low_text" && pq.ocrReason !== "vector_text") continue
          targets.add(pq.page)
        }
        // 스캔에 얹힌 글자층은 원본이 아니라 다른 프로그램이 읽은 글이다. 글자가 정상 비율로 들어 있어도 오독("청i珪구")과 뒤섞인 순서가 많아
        // OCR 을 켠 호출은 그림에서 다시 읽는다(#488)
        if (allRegions) for (const p of scanLayerPages) targets.add(p)
        for (const p of ocrRegions.keys()) targets.add(p)
      }
      // 압축 폭탄 의심 쪽(문서를 열 때 걸렸으면 문서 전체)은 OCR 하지 않는다: pdfium 은 풀린 크기 상한 없이 그 스트림을 다 푼다
      const skipped = [...targets].filter(bombSuspect)
      for (const p of skipped) {
        targets.delete(p)
        warnings.push({ page: p, message: `페이지 ${p}: 압축 폭탄이 의심되는 스트림이 있어 OCR 하지 않았습니다`, code: "PARTIAL_PARSE" })
      }
      if (targets.size > 0) {
        try {
          const { runPdfOcr } = await import("../ocr/pdf-ocr.js")
          const mode = typeof options?.ocr === "function" ? options.ocr : ("builtin" as const)
          // 텍스트층이 멀쩡한 쪽은 그림 영역만 읽는다 (쪽 전체를 갈아 끼우는 쪽 — 스캔·깨진 텍스트층 — 은 쪽 전체)
          const regionPages = new Map([...ocrRegions].filter(([p]) =>
            options?.ocr !== "force" && !isImageBased && !scanLayerPages.has(p) && !pageQuality.find(q => q.page === p)?.needsOcr))
          const { builtinOcrConfig } = await import("../ocr/pdf-ocr.js")
          // 자동 OCR 은 모델을 받지 않는다: 캐시 파일을 SHA-256 으로 검증만 하고 깨졌으면 OCR 실행 불가로 둔다
          const ocrConfig = autoOcr ? { ...builtinOcrConfig(options), noFetch: true as const } : builtinOcrConfig(options)
          const ocrPageBlocks = await runPdfOcr(pdfiumBuffer(), targets, mode, warnings, options?.onProgress, options?.tables !== false, vectorPageOps, regionPages, ocrConfig, ocrLinesOut, pageRasters ?? undefined)
          // OCR 글은 첨자를 가르지 않는다 — 검출 박스 높이·위치로는 기준선을 믿을 수 없다(scriptTags 를 켜도)
          for (const obs of ocrPageBlocks.values()) stripScriptTags({ blocks: obs })
          if (ocrPageBlocks.size > 0) {
            // 깨졌다고 본 텍스트층이 OCR 글과 같으면 텍스트층을 두고 그림 영역만 다시 읽어 합친다. 스캔에 얹힌 글자층은 원본이 아니라 뺀다
            const held = new Map<number, ImageRegion[]>()
            if (options?.ocr !== "force" && !isImageBased) for (const [p, obs] of ocrPageBlocks) {
              if (scanLayerPages.has(p) || !isBrokenLayer(pageQuality.find(q => q.page === p)) || !layerHolds(blocks.filter(b => b.pageNumber === p), obs)) continue
              textKept.add(p)
              ocrPageBlocks.delete(p)
              const regions = ocrRegions.get(p)
              if (regions) held.set(p, regions)
            }
            // 쓰지 않은 OCR 글의 경고는 뺀다
            for (let i = warnings.length - 1; i >= 0; i--) if (warnings[i].code === "OCR_LOW_CONF" && textKept.has(warnings[i].page!)) warnings.splice(i, 1)
            if (held.size) {
              const read = await runPdfOcr(pdfiumBuffer(), new Set(held.keys()), mode, warnings, undefined, options?.tables !== false, vectorPageOps, held, ocrConfig, ocrLinesOut)
              for (const [p, obs] of read) { stripScriptTags({ blocks: obs }); ocrPageBlocks.set(p, obs) }
            }
            for (const [p, obs] of ocrPageBlocks) {
              const pq = pageQuality.find(q => q.page === p)
              const needsOcr = pq?.needsOcr && !held.has(p)
              // 스캔에 얹힌 글자층보다 글자·숫자를 절반도 못 읽었으면 글자층을 둔다(목차 점선 "●●●"은 세지 않는다)
              if (options?.ocr !== "force" && !isImageBased && !needsOcr && scanLayerPages.has(p)) {
                const marks = /[^\p{L}\p{N}]/gu
                if (nonSpaceChars(obs, marks) * 2 < nonSpaceChars(blocks.filter(b => b.pageNumber === p), marks)) { textKept.add(p); continue }
                replacePages.add(p)
                ocrDone.add(p)
                continue
              }
              if (options?.ocr === "force" || isImageBased || needsOcr) {
                // 텍스트층 글자가 멀쩡히 있는 쪽(글자가 적어 low_text 나 이미지 기반 문서로 잡혔다)은 OCR 이 더 많이 읽었을 때만 바꾼다.
                // OCR 첫 줄에 그대로 되풀이된 표시 문구는 본문 글자 수에서 뺀다. 표시 문구만 읽은 쪽은 실패다.
                const mark = labels.get(p)
                const first = mark && startsWithMark(obs[0], p, mark.text) ? obs[0] : undefined
                const usable = options?.ocr !== "force" && pq && textLayerUsable(pq)
                if (first || usable) {
                  const repeatedChars = first && mark ? mark.text.replace(/[ \t\n\r]/g, "").length : 0
                  const read = nonSpaceChars(obs) - repeatedChars
                  if (repeatedChars && !read) {
                    warnings.push({ page: p, message: `페이지 ${p} OCR 결과가 워터마크 문구뿐입니다`, code: "OCR_FAILED" })
                    continue
                  }
                  if (usable && read <= pq.textChars - (mark?.inferredChars ?? 0)) { textKept.add(p); continue }
                  if (first && mark?.dedupOcr) {
                    const rest = first.text.slice(mark.text.length).replace(/^(?:\r\n?|\n)/, "")
                    if (rest) first.text = rest
                    else obs.shift()
                  }
                }
                if (!obs.length) continue
                replacePages.add(p)
                ocrDone.add(p)
                continue
              }
              const regions = ocrRegions.get(p)
              if (!regions || mergeOcrImageRegions(blocks, p, regions, obs) === 0) continue
              ocrDone.add(p)
              // The extracted image remains in result.images; its Markdown placeholder
              // is replaced only when it was the sole image on the page.
              if (pageImageBlocks.get(p)?.length === 1) pageImageBlocks.delete(p)
            }
            if (replacePages.size) {
              const merged = blocks.filter(b => !(b.pageNumber && replacePages.has(b.pageNumber)))
              for (const [p, obs] of ocrPageBlocks) if (replacePages.has(p)) pushAll(merged, obs)
              merged.sort((a, b) => (a.pageNumber ?? 0) - (b.pageNumber ?? 0))
              blocks.length = 0
              pushAll(blocks, merged)
            }
            for (const pq of pageQuality) if (ocrDone.has(pq.page)) pq.ocrApplied = true
            if (ocrDone.size) warnings.push({
              message: `${ocrDone.size}개 페이지에 OCR 적용 (${mode === "builtin" ? "내장 PP-OCRv5" : "사용자 프로바이더"})`,
              code: "OCR_APPLIED",
            })
          }
        } catch (e) {
          // 환경 오류(의존성·모델) — 아래 NEEDS_OCR 폴백이 가시화, 원인은 별도 경고로 보존 (F6)
          ocrError = e instanceof Error ? e.message : String(e)
          warnings.push({
            message: `OCR 실행 불가: ${ocrError}`,
            code: "OCR_FAILED",
          })
        }
      }
    }

    if (filler) pushAll(warnings, filler.warnings(replacePages))

    // pageImages — OCR 한 페이지는 OCR 이 읽은 래스터를 위에서 받았다. 나머지는 같은 배율로 렌더링만 한다(ocr: false 포함)
    if (pageRasters) {
      const rest: number[] = []
      for (let i = 1; i <= effectivePageCount; i++) {
        if ((pageFilter && !pageFilter.has(i)) || pageRasters.has(i)) continue
        if (bombSuspect(i)) warnings.push({ page: i, message: `페이지 ${i}: 압축 폭탄이 의심되는 스트림이 있어 쪽 그림을 만들지 않았습니다`, code: "SKIPPED_IMAGE" })
        else rest.push(i)
      }
      try {
        const { renderPdfPageImages } = await import("../ocr/pdf-ocr.js")
        await renderPdfPageImages(pdfiumBuffer(), rest, pageRasters, warnings)
      } catch (e) {
        // 환경 오류(의존성) — 글 파싱 결과는 살리고 원인을 경고로 남긴다 (OCR 실행 불가와 같은 처리)
        warnings.push({ message: `pageImages 실행 불가: ${e instanceof Error ? e.message : String(e)}`, code: "SKIPPED_IMAGE" })
      }
    }
    const pageImages = pageRasters?.finish(warnings)

    // 그림도 글자 경로도 없고, 내용 스트림이 있는데 그린 것이 없는 쪽(엔진이 잘못된 연산자에서 해석을 멈춘 쪽 등)이나 압축 폭탄으로 건너뛴
    // 내용 스트림뿐이면 OCR 로도 읽을 것이 없다: "OCR 이 필요합니다" 대신 읽지 못한 내용으로 알린다
    const nothingToOcr = pagesWithLargeImage.size === 0 && uncoveredImageRegions.size === 0 && !pageQuality.some(q => q.ocrReason === "vector_text")
    if (isImageBased && ocrDone.size === 0 && textKept.size === 0 && nothingToOcr && (contentBombs > 0 || unreadPages.length > 0 || offPagePages.length > 0)) {
      const list = (p: number[]) => `${p.slice(0, 10).join(", ")}${p.length > 10 ? " …" : ""}`
      const where = unreadPages.length ? `내용 스트림이 있는데 글·그림을 하나도 얻지 못한 쪽 ${list(unreadPages)}`
        : offPagePages.length ? `글자를 모두 쪽 밖에 찍은 쪽 ${list(offPagePages)}` : "압축 폭탄으로 건너뛴 내용 스트림"
      warnings.push({ message: `PDF (${pageCount}페이지, 텍스트 ${totalChars}자): ${totalChars ? "읽지 못한 내용이 있습니다" : "읽은 내용이 없습니다"}(${where}). 빈 쪽이거나 내용 스트림 해석이 중간에 멈췄습니다. 그림이 없어 OCR 로도 읽을 수 없습니다`, code: "PARTIAL_PARSE" })
    } else if (isImageBased && ocrDone.size === 0 && textKept.size === 0) {
      // OCR 미설정/실패 — 빈 출력을 무경고로 내보내지 않고 경고 + 플래그로 가시화 (v3.0)
      warnings.push({
        message: ocrRequested
          ? `이미지 기반 PDF (${pageCount}페이지, 텍스트 ${totalChars}자): OCR 을 켰지만 글을 읽지 못했습니다 (${ocrError ? `사유: ${ocrError}` : "쪽별 OCR_FAILED 경고 참고"})`
          : `이미지 기반 PDF (${pageCount}페이지, 텍스트 ${totalChars}자): 텍스트 레이어가 없어 OCR이 필요합니다. ocr: true (CLI --ocr-mode on) 로 다시 파싱하면 읽습니다`,
        code: "NEEDS_OCR",
      })
    }

    // 페이지 단위 needsOcr 경고 — 텍스트+스캔 혼합 문서에서 스캔 페이지 무음 손실 방지.
    // low_text는 빈 페이지(표지/간지)일 수 있으므로 큰 이미지가 있는 페이지만 경고.
    // OCR 이 적용된 페이지는 해소된 것이므로 제외.
    if (!isImageBased) {
      const OCR_REASON_MESSAGES: Record<string, string> = {
        vector_text: "글자를 곡선(벡터 경로)으로 그린 페이지 (텍스트층에 글자 없음)",
        low_text: "텍스트가 거의 없는 페이지 (스캔/이미지 추정)",
        high_pua: "글꼴 매핑 실패 (PUA 비율 높음) — 추출 텍스트 신뢰 불가",
        high_control: "제어문자 비율 높음 — 추출 텍스트 신뢰 불가",
        high_replacement: "대체문자(U+FFFD) 비율 높음 — 추출 텍스트 신뢰 불가",
        garbled_hangul: "글꼴 매핑 실패 (한글 자소 분포 이상) — 추출 텍스트가 깨졌을 수 있음",
      }
      for (const pq of pageQuality) {
        if (!pq.needsOcr || !pq.ocrReason || pq.ocrApplied || textKept.has(pq.page)) continue
        if (pq.ocrReason === "low_text" && !pagesWithLargeImage.has(pq.page)) continue
        warnings.push({
          page: pq.page,
          message: ocrRequested ? `${OCR_REASON_MESSAGES[pq.ocrReason]}: OCR 을 켰지만 이 쪽을 읽지 못했습니다 (${ocrError ? `사유: ${ocrError}` : "OCR_FAILED 경고 참고"})`
            : `${OCR_REASON_MESSAGES[pq.ocrReason]}: OCR 검토 필요 (ocr: true / CLI --ocr-mode on 로 다시 파싱)`,
          code: "NEEDS_OCR",
        })
      }
    }

    const layerLeft = isImageBased ? [] : [...scanLayerPages].filter(p => !ocrDone.has(p) && !pageQuality.find(q => q.page === p)?.needsOcr)
    if (layerLeft.length) warnings.push({
      page: layerLeft[0],
      message: `스캔 그림에 다른 프로그램의 OCR 글이 숨은 글자층으로 얹힌 쪽 ${layerLeft.length}개(${layerLeft.slice(0, 10).join(", ")}${layerLeft.length > 10 ? " …" : ""}쪽): 그 글자층을 그대로 냈으며 오독이 있을 수 있습니다${ocrRequested ? "" : ". ocr: true (CLI --ocr-mode on) 로 다시 파싱하면 그림에서 읽습니다"}`,
      code: "SCAN_TEXT_LAYER",
    })

    // 텍스트 없는 큰 이미지 영역 경고 — 그림/차트/도장 무음 누락 가시화
    // (문서 전체가 이미지 기반이면 위의 NEEDS_OCR 단일 경고로 충분)
    if (!isImageBased) {
      for (const [page, count] of [...skippedImagePages.entries()].sort((a, b) => a[0] - b[0])) {
        if (ocrDone.has(page)) continue
        warnings.push({
          page,
          message: ocrRequested ? `${count}개 이미지 영역에 추출 가능한 텍스트 없음 (그림/차트/도장 내용 누락 가능, OCR 로 읽은 글 없음)`
            : `${count}개 이미지 영역에 추출 가능한 텍스트 없음 (그림/차트/도장 내용 누락 가능, 그림 속 글은 ocr: true / CLI --ocr-mode on 로 읽습니다)`,
          code: "SKIPPED_IMAGE",
        })
      }
    }

    // 머리글/바닥글 필터링 (기본 ON — 명시적 false일 때만 비활성화)
    const scan: RunningScan = { ocrPages: ocrDone, found: new Map() }
    if (options?.removeHeaderFooter === false && parsedPageCount >= 3) {
      // 지우지 않고 표시만 한다 (IRBlock.running)
      removeHeaderFooterBlocks(blocks, pageHeights, [], noteMarks, false, [], blocks.length, scan)
      for (const [b, at] of scan.found!) b.running = at
    } else if (options?.removeHeaderFooter !== false && (parsedPageCount >= 3 || headerContext.length)) {
      const removed = removeHeaderFooterBlocks(blocks, pageHeights, warnings, noteMarks, false, headerContext, blocks.length, scan)
      const running = runningLinePatterns(removed.map(ri => blocks[ri]), pageHeights)
      // 필터링된 블록 제거. removed 는 오름차순·중복 없음이라 한 번 훑어 앞으로 당긴다
      if (removed.length > 0) {
        const drop = new Set(removed)
        let w = 0
        for (let r = 0; r < blocks.length; r++) if (!drop.has(r)) blocks[w++] = blocks[r]
        blocks.length = w
      }
      // 쪽 높이 문단·쪽 끝까지 내려온 표에 흡수된 같은 머리·바닥글
      const stripped = stripAbsorbedRunningLines(blocks, pageHeights, running, scan)
      if (stripped !== blocks) { blocks.length = 0; pushAll(blocks, stripped) }
      // 쪽 옆 띠의 장·절 색인 탭(좌우 바깥 띠에 되풀이되는 짧은 글)
      const kept = removeSideTabs(blocks, pageWidths)
      if (kept !== blocks) { blocks.length = 0; pushAll(blocks, kept) }
    }

    // 쪽을 넘는 칸의 1칸 조각을 앞 쪽 표 그 칸에 붙인 뒤(행으로 갈리지 않게) 페이지 걸친 표 병합 —
    // 머리글/바닥글 제거 후 인접해진 표를 하나로 (ODL TableBorderProcessor.checkNeighborTables 포팅)
    mergeContinuedCells(blocks, pageHeights)
    // 머리말·꼬리말 상자는 병합 뒤에 지우되(아래), 병합은 그 상자를 표 조각으로 보지 않고 꼬리말 상자까지 찬 조각만 건너 잇는다.
    // 상자 판정은 지우기 옵션과 따로 한다 — 머리말·꼬리말을 남겨도(removeHeaderFooter: false) 본문 표의 짜임은 같아야 한다
    const furniture = parsedPageCount >= 3
      ? new Set(removeHeaderFooterBlocks(blocks, pageHeights, [], noteMarks, true).map(bi => blocks[bi])) : undefined
    mergeCrossPageTables(blocks, pageHeights, wrapLexicon, furniture)
    // 괘선 상자 머리말·꼬리말(표 블록) — 쪽 넘김 표 병합 뒤라야 상자가 갈라 두던 이웃 쪽 표를 잇지 않는다 (block-detect.ts)
    if (options?.removeHeaderFooter !== false && parsedPageCount >= 3) {
      const boxes = removeHeaderFooterBlocks(blocks, pageHeights, warnings, noteMarks, true)
      if (boxes.length > 0) {
        const drop = new Set(boxes)
        let w = 0
        for (let r = 0; r < blocks.length; r++) if (!drop.has(r)) blocks[w++] = blocks[r]
        blocks.length = w
      }
    }
    // 칸 클립 없는 PDF 의 보도자료 연락처 표 4열 → HWPX 서식 6열 (contact-table.ts)
    splitContactTables(blocks)
    // 후행 빈 열 정리 — HWP 계열 표 빌더와 같은 규칙 (병합 뒤: 쪽마다 같은 열 구조일 때 이어 붙인 다음)
    if (!options?.keepTrailingEmptyCols) trimTrailingEmptyTableCols(blocks)
    // 쪽 넘김으로 꺾인 본문 문단 잇기 — 머리말·꼬리말 제거 뒤, 쪽 끝 그림 주입 전 (line-wrap.ts)
    joinPageBreakWraps(blocks, wrapLexicon, scan.found)

    await flushPdfImages(imageState, warnings, pageImageBlocks, extractedImages)
    // 추출 이미지 참조를 페이지 말미 위치에 주입 (표 병합 뒤 — 인접성 보존)
    injectPageImageBlocks(blocks, pageImageBlocks)

    // 수식 OCR (선택) — 기본 텍스트 추출과 별개로 페이지 이미지 렌더 후 수식만 검출/인식.
    // 실패 시 경고만 기록하고 일반 텍스트 추출 결과는 그대로 반환한다.
    if (options?.formulaOcr && formulaBuffer) {
      try {
        // 압축 폭탄 의심 쪽은 수식 OCR 도 하지 않는다(쪽 범위에서 뺀다)
        const formulaPages = new Set<number>()
        for (let i = 1; i <= effectivePageCount; i++) if ((!pageFilter || pageFilter.has(i)) && !bombSuspect(i)) formulaPages.add(i)
        await applyFormulaOcr(pdfiumBuffer(), blocks, formulaPages.size === effectivePageCount ? pageFilter : formulaPages, effectivePageCount, warnings, options.onProgress)
      } catch (e) {
        warnings.push({
          message: `수식 OCR 실패: ${e instanceof Error ? e.message : String(e)}`,
          code: "PARTIAL_PARSE",
        })
      }
    }

    // 헤딩 감지: 폰트 크기 기반
    const medianFontSize = computeMedianFontSizeFromFreq(fontSizeFreq)
    if (medianFontSize > 0) {
      detectHeadings(blocks, medianFontSize)
    }
    detectDocumentStyleHeadings(blocks)
    detectTypographyHeadings(blocks)
    detectSiblingStyleHeadings(blocks)
    detectRepeatedPageLabels(blocks)
    detectPageLeadHeadings(blocks)
    mergeStackedHeadingLines(blocks, medianFontSize)
    refineDocumentStyleHeadings(blocks)

    // □/■ 마커 기반 서브헤딩 감지 (ODL 패턴)
    detectMarkerHeadings(blocks)
    // 승격이 끝난 뒤 머리말·캡션·수식 번호 줄처럼 제목이 될 수 없는 역할을 되돌림
    demoteNonHeadingRoles(blocks, pageHeights, faceNames)

    // 표 캡션 감지 — 표 직전/직후 '표 N./그림 N' 패턴 텍스트를 IRTable.caption으로
    detectTableCaptions(blocks)

    // 한국어 리스트 감지 — 공문서 계층 라벨(1.→가.→1)→가)→①) 시퀀스 검증
    detectKoreanListBlocks(blocks)

    // 표·문단·쪽 사이를 모두 이은 뒤에만 쪽별 독립 문단을 넣는다. 표시 문구가 유일한 쪽도 보존한다.
    const watermarks = new Map<number, IRBlock>()
    if (labels.size) {
      const body = blocks.slice()
      blocks.length = 0
      let at = 0
      for (const [pageNumber, mark] of labels) {
        while (at < body.length && (body[at].pageNumber ?? 0) < pageNumber) blocks.push(body[at++])
        const block: IRBlock = { type: "paragraph", text: mark.linked ?? mark.text, pageNumber }
        watermarks.set(pageNumber, block)
        blocks.push(block)
      }
      while (at < body.length) blocks.push(body[at++])
    }

    // 메트릭 수집 끝났으니 블록 텍스트의 C0/C1 제어문자(NUL 등) 정리
    sanitizeBlockControlChars(blocks)
    // 1×1 상자는 원문 기하에서 얻은 문단·중첩표 순서로 편다. keep 모드의 원 구조는 반환 blocks 에 남긴다.
    // 그림 제자리(imagePlacement "flow") — 제목·캡션·목록 판정이 4.24.50 과 같은 블록 열(쪽 끝 그림)로 끝난 뒤에 옮긴다.
    // 먼저 옮기면 그림이 이웃 블록을 갈라 제목·캡션 잇기가 달라졌다(ODL 062 제목이 문단으로)
    if (options?.imagePlacement === "flow") moveImagesInFlow(blocks)
    let outBlocks = splitSingleCellTables(blocks)
    if (options?.layoutTables !== "keep") {
      blocks.length = 0
      for (const block of outBlocks) blocks.push(block)
    }
    // 문서 끝에 모인 미주(해설)를 본문 참조 자리 뒤로 — HWPX·HWP5 출력과 같은 순서
    // 쪽 아래 각주를 참조 문단 끝 " (주: …)" 로 — HWPX·HWP5 출력과 같은 자리
    outBlocks = inlineFootnotes(outBlocks, noteMarks)
    outBlocks = relocateEndnotes(outBlocks)
    // 쪽번호는 쪽 위·아래 가장자리 띠에서 쪽과 함께 느는 숫자 문단뿐이다. 본문 한가운데 홀로 선 숫자(차트 축 눈금 "0"·"500", 장 번호 "2")는 글이다
    // removeHeaderFooter: false 면 쪽번호도 글로 남긴다(머리글·바닥글과 같은 쪽 가장자리 띠)
    if (options?.removeHeaderFooter !== false) outBlocks = dropPageNumberLines(outBlocks, pageHeights, pageCount, watermarks)
    joinLatinCellWraps(outBlocks)
    // 보이지 않는 틀 표 풀기 (v4.17.0, table/layout-frames) — 표 잇기(쪽 넘김·칸 이어짐)가 끝나 칸마다 보이는 변(cell-edges)이 제자리에
    // 있고 쪽번호 거르기(bbox 없는 문단을 버린다)도 지난 뒤. 새로 짠 표에는 PDF 표 곁정보(table-meta)가 없지만 여기서부터는 그 곁정보를
    // 보는 단계가 없다. 결과 blocks(쪽 넘김 잇기 뒤 원 목록)에도 같은 풀이를 쓴다 — 표 블록마다 한 번만 푼다(푸는 동안 칸을 제자리 고친다).
    // 클립 격자 풀기는 한컴 PDF 만 — 다른 제작기 클립 표는 테두리 없는 머리 행이 글로 풀려 표가 깨진다
    // (ODL 064 "PORT | SHIPCALLS" 머리 행: 한컴 원본 그림이 아니라 이 규칙의 정답이 없다)
    if (options?.layoutTables !== "keep") {
      const hancom = isHancomPdf(info)
      const shown = new Map<IRBlock, IRBlock[]>()
      // 그림 칸(IMAGE_CELLS)은 글이 비어도 내용이 있다 — 빈 여백 행으로 접히지 않게 (칸 안 표까지). 칸 글줄 기준선은 목차 행 짝짓기가 본다
      const markContent = (bs: IRBlock[] | undefined): void => {
        for (const b of bs ?? []) if (b.table) for (const row of b.table.cells) for (const c of row) {
          if (IMAGE_CELLS.has(c)) CONTENT_CELLS.add(c)
          const lines = CELL_LINES.get(c)
          if (lines) CELL_BASELINES.set(c, lines.map(l => l.y))
          markContent(c.blocks)
        }
      }
      const visual = (bs: IRBlock[]): IRBlock[] => bs.flatMap(b => {
        if (b.type !== "table") return [b]
        // 다른 제작기의 클립 머리행은 보존한다. 선 격자 밖에서 합성한 단위행은 제작기와 관계없이 문단이다.
        if (!hancom && b.table && CLIP_TABLES.has(b.table)) return [b]
        let v = shown.get(b)
        if (!v) { markContent([b]); shown.set(b, v = unframeLayoutTables([b], !!options?.keepTrailingEmptyCols)) }
        return v
      })
      outBlocks = visual(outBlocks)
      const kept = visual(blocks)
      blocks.length = 0
      for (const b of kept) blocks.push(b) // 큰 문서(수십만 블록)는 펼침 인자 상한을 넘는다
    }

    // blocksToMarkdown로 통일 — 헤딩 마크다운 반영 (HWP5/HWPX와 일관성)
    // 줄표로 감싼 숫자 워터마크가 있는 곳에서만 렌더를 나눈다. 글이 같은 쪽번호와 구분하려면 블록이 필요하다.
    const numbered = new Set<IRBlock>()
    if (options?.removeHeaderFooter !== false) {
      for (const mark of watermarks.values()) {
        const first = mark.text?.split(/[\r\n]/, 1)[0] ?? ""
        if (/^[-–—]$/.test(first) || first.search(DASHED_PAGE_NUMBER) === 0) numbered.add(mark)
      }
    }
    const render = (bs: IRBlock[]) => mergeLinkRuns(cleanPdfText(blocksToMarkdown(bs, { tableFormat: options?.tableFormat }), {
      keepLoneNumbers: true, keepPageNumbers: options?.removeHeaderFooter === false, keepFirstPageNumber: numbered.has(bs[0]),
      typedPair: pair => wrapLexicon.isTypedPair(pair),
    }))
    // gfm 표 id 는 반환 blocks(IR) 순서로 먼저 — 마크다운용 outBlocks 는 같은 표 객체를 공유하므로 청크·쪽 렌더와 id 가 맞는다
    if (options?.tableFormat === "gfm") assignTableIds(blocks)
    const parts: string[] = []
    let start = 0
    if (numbered.size) for (let i = 1; i < outBlocks.length; i++) {
      if (!numbered.has(outBlocks[i])) continue
      parts.push(render(outBlocks.slice(start, i)))
      start = i
    }
    const markdown = start ? [...parts, render(outBlocks.slice(start))].filter(Boolean).join("\n\n") : render(outBlocks)
    const outline = collectPdfOutline(outBlocks)
    reportInvisible(invisible, blocks, warnings, { foundOnly: true })

    return {
      markdown,
      pages: blocksToPages(splitPageTables(splitPageBreakWraps(outBlocks)), bs => {
        // 이은 표·문단을 쪽별로 나누며 앞으로 온 조각보다 워터마크를 먼저 둔다.
        const mark = watermarks.get(bs[0].pageNumber ?? 0)
        const i = mark ? bs.indexOf(mark) : -1
        if (i > 0) bs.unshift(bs.splice(i, 1)[0])
        return render(bs)
      }, pageFilter ?? undefined),
      blocks,
      metadata,
      outline: outline.length > 0 ? outline : undefined,
      warnings: warnings.length > 0 ? warnings : undefined,
      isImageBased: isImageBased || undefined,
      pageQuality,
      qualitySummary: summarizeDocumentQuality(pageQuality),
      images: extractedImages.length > 0 ? extractedImages : undefined,
      ...(options?.ocrLines ? { ocrLines: [...ocrLinesOut.values()].sort((a, b) => a.pageNumber - b.pageNumber) } : {}),
      ...(pageImages ? { pageImages } : {}),
    }
  } finally {
    if (!docClosed) doc.close()
    filler?.close()
  }
}

// ─── PDF 메타데이터 추출 ────────────────────────────

/** 쪽 여백의 세로 글 — 돌린 글 띠(시계 반대 90°는 기준점 왼쪽으로 글자 높이만큼)의 높이 범위에 놓인 가로 글이 모두 한쪽에만 있을 때 */
function marginStamp(items: NormItem[]): NormItem[] {
  const rotated = items.filter(it => it.rotated)
  if (rotated.length === 0) return []
  const flat = items.filter(it => !it.rotated)
  if (flat.length < 20) return []
  const outside = (it: NormItem) => {
    const x1 = it.x - it.fontSize, x2 = it.x + it.w + it.fontSize
    const beside = flat.filter(f => f.y >= it.y && f.y <= it.y + it.rotated!)
    return beside.length >= 5 && (beside.every(f => f.x >= x2) || beside.every(f => f.x + f.w <= x1))
  }
  return rotated.every(outside) ? rotated : []
}
