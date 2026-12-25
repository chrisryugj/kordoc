import { stripScriptTags } from "./script-tags.js"
import { toPlainMarkdown } from "./plain-markdown.js"
import { joinSpacedLabels } from "./spaced-labels.js"
import { hasRequestedPagesAfter, parsePageRange, pageRangeError } from "./page-range.js"
import { toHtmlTables } from "./html-tables.js"
import { htmlCellLinks } from "./html-cell-links.js"
import { memosMarkdown } from "./memo-notes.js"
import { readInputFile } from "./shared/input-file.js"
import { detectFormat, detectZipFormat, inspectOle2Format, inspectZipFormat, isZipFile, pdfHeaderOffset, unsupportedImageName } from "./detect.js"
import { parseHwpxDocument } from "./hwpx/parser.js"
import { parseHwp5Document } from "./hwp5/parser.js"
import { parseHwp3Document } from "./hwp3/parser.js"
import { isComFallbackAvailable, extractTextViaCom, comResultToParseResult } from "./hwpx/com-fallback.js"
import { isDistributionSentinel } from "./hwp5/sentinel.js"
import { parseXlsxDocument } from "./xlsx/parser.js"
import { MAX_SHEETS } from "./xlsx/sheet-blocks.js"
import { parseXlsDocument } from "./xls/parser.js"
import { parsePptDocument } from "./ppt/parser.js"
import { parseDocxDocument } from "./docx/parser.js"
import { OdtCorruptError, parseOdtDocument } from "./odt/parser.js"
import { parsePptxDocument } from "./pptx/parser.js"
import { parseHwpmlDocument } from "./hwpml/parser.js"
import type { ParseResult, ParseSuccess, ParseOptions, IRBlock, OcrPageLines, ParseWarning, ExtractedImage, InternalParseResult, DocumentMetadata } from "./types.js"
import { classifyError, KordocError, sanitizeError, toArrayBuffer } from "./utils.js"
import { forPlainMarkdown, blocksToMarkdown } from "./table/builder.js"
import { readImageQrCodes } from "./qr.js"
import { ocrEmbeddedImages } from "./ocr/embedded-image-ocr.js"
import { validateOcrOptions } from "./ocr/options.js"
import { createImageInliner, inlineImagesIntoMarkdown, MAX_PIXELS, newPixelBudget, pixelBudgetWarning, type PixelBudget } from "./image/transcode.js"
import { convertImages } from "./image/format.js"
import { dropBlankImages } from "./image/blank.js"
import { classifyTableTree } from "./table/analyze.js"
import { blocksToPages } from "./page-markdown.js"
import { splitRowPagedTables } from "./hwp-table-page.js"
import { MAX_AUTO_REFLOW, REFLOW_NOTICES, reflowBudgetWarning, reflowFailWarning, reflowStopWarning } from "./reflow-notices.js"
import { chartBatch, type ChartBatchOptions } from "./render/chart-batch.js"
import { MAX_PROBE_MS, oversize } from "./render/page-probe.js"
import { attachRowPages } from "./pdf/table-pages.js"

// ─── 메인 API ────────────────────────────────────────

/**
 * 파일 버퍼를 자동 감지하여 Markdown으로 변환
 *
 * @example
 * ```ts
 * import { parse } from "kordoc"
 * // 파일 경로로 파싱
 * const result = await parse("document.hwp")
 * // 또는 Buffer로 파싱
 * const result = await parse(buffer)
 * ```
 */
export async function parse(input: string | ArrayBuffer | Buffer, options?: ParseOptions): Promise<ParseResult> {
  return parseWith(input, options, true)
}

/** parse 와 같되 쪽별 마크다운(pages)을 짓지 않는다: markdown 만 쓰는 내부 호출(서식 보존 가리기)용.
 *  pages 는 블록을 쪽마다 다시 마크다운으로 짓는 일이라 1만 5천 줄 명부에서 0.1초와 마크다운 한 벌이 더 들었다 */
export async function parseWithoutPages(input: string | ArrayBuffer | Buffer, options?: ParseOptions): Promise<ParseResult> {
  return parseWith(input, options, false)
}

async function parseWith(input: string | ArrayBuffer | Buffer, options: ParseOptions | undefined, withPages: boolean): Promise<ParseResult> {
  // 취소 신호: 읽기 전, 파서 안 쪽·구역·시트 사이(abortable), 파서가 끝난 뒤에 본다
  options?.signal?.throwIfAborted()
  let buffer: ArrayBuffer
  // 파일 경로 입력 시 filePath를 options에 자동 설정 (DRM COM fallback에 필요)
  const opts = typeof input === "string" && !options?.filePath
    ? { ...options, filePath: input }
    : options
  const optionError = rejectedOptions(opts)
  if (optionError) return { success: false, fileType: "unknown", error: optionError }
  if (typeof input === "string") {
    try {
      // 일반 파일만, 500MB 상한(CLI·MCP·워커와 같은 공용 함수). /dev/zero·FIFO 를 끝없이 읽었다
      const buf = await readInputFile(input)
      buffer = toArrayBuffer(buf)
    } catch (err) {
      const msg = err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT"
        ? `파일을 찾을 수 없습니다: ${input}`
        : `파일 읽기 실패: ${input} (${sanitizeError(err)})`
      return { success: false, fileType: "unknown", error: msg, code: classifyError(err) }
    }
  } else if (Buffer.isBuffer(input)) {
    buffer = toArrayBuffer(input)
  } else {
    buffer = input
  }

  if (!buffer || buffer.byteLength === 0) {
    return { success: false, fileType: "unknown", error: "빈 버퍼이거나 유효하지 않은 입력입니다.", code: "EMPTY_INPUT" }
  }
  const format = detectFormat(buffer)

  const result = await dispatch(format, buffer, abortable(opts))
  opts?.signal?.throwIfAborted()
  // images:false: 포맷별 파서가 풀어 둔 이미지 바이트를 결과에서 뗀다 (PDF 는 파서가 PNG 인코딩부터 건너뜀)
  if (result.success && opts?.images === false) {
    delete result.images
    dropImageBytes(result.blocks)
  }
  // opt-in 표 분류(#76) — 구조 파싱 뒤 메타만 붙인다. 기본(미지정/false)은 산출 불변
  if (result.success && opts?.classifyTables) classifyTableTree(result.blocks)
  // opt-in 행별 쪽 범위(#373): 칸 쪽 표시가 있는 PDF 와 조판 쪽 HWP·HWPX 만. 기본은 산출 불변
  if (result.success && opts?.rowPages) {
    if (result.fileType === "pdf") attachRowPages(result.blocks, "measured")
    else if ((result.fileType === "hwp" || result.fileType === "hwpx") && (result.metadata?.pageMode === "layout" || result.metadata?.pageMode === "reflow")) attachRowPages(result.blocks, "layout", result.warnings)
  }
  let out = result
  const sheetSelection = result.fileType === "cell" || result.fileType === "xls"
  // 문서 쪽과 겹치지 않는 쪽 범위("abc"·"99") — 빈 결과를 조용히 성공으로 내던 것을 경고로 알린다
  if (result.success && opts?.pages !== undefined && (opts.pages || sheetSelection)
    && result.pageCount && !hasRequestedPagesAfter(opts.pages, 0, result.pageCount)) {
    out = { ...result, warnings: [...(result.warnings ?? []), { code: "PARTIAL_PARSE", message: `요청한 쪽 범위(${opts.pages})가 문서 쪽(1~${result.pageCount})과 겹치지 않습니다` }] }
  }
  if (withPages && out.success && !out.pages) {
    const hwpPageMode = format === "hwp" || format === "hwpx" ? out.metadata?.pageMode : undefined
    const pages = projectPages(out.blocks, opts, hwpPageMode)
    if (pages && sheetSelection && opts?.pages !== undefined) {
      // 여러 쪽에 걸친 표 때문에 blocksToPages가 채운 중간 빈 쪽은 시트 선택에 포함되지 않는다.
      const selected = parsePageRange(opts.pages, MAX_SHEETS)
      out = { ...out, pages: pages.filter(page => selected.has(page.pageNumber)) }
    } else if (pages) out = { ...out, pages }
  }
  if (out.success && out.fileType === "hwp" && opts?.inlineImages && out.images?.length && out.pages) {
    try {
      const inline = createImageInliner(out.images)
      out = { ...out, pages: out.pages.map(page => ({ ...page, markdown: inline(page.markdown) })) }
    } catch {
      out = { ...out, warnings: [...(out.warnings ?? []), { code: "SKIPPED_IMAGE", message: "쪽별 마크다운에 그림을 넣지 못해 원본 파일 참조를 유지했습니다" }] }
    }
  }
  const literal = out.fileType === "cell"
  // plain: 그림 자리 표시·링크 URL·밑줄/굵게 표기를 걷은 글 위주 Markdown (블록 IR 은 그대로)
  if (out.success && opts?.plain) {
    out = { ...out, markdown: toPlainMarkdown(out.markdown, literal), ...(out.pages ? { pages: out.pages.map(p => ({ ...p, markdown: toPlainMarkdown(p.markdown, literal) })) } : {}) }
  }
  // joinSpacedLabels: 폭을 맞추려고 띄어 친 이름표("성 명"·"○ 사 업 비 :")를 붙인다 (블록 IR 은 그대로, 모든 형식이 같은 함수)
  if (out.success && opts?.joinSpacedLabels) {
    out = { ...out, markdown: joinSpacedLabels(out.markdown), ...(out.pages ? { pages: out.pages.map(p => ({ ...p, markdown: joinSpacedLabels(p.markdown) })) } : {}) }
  }
  // htmlTables: 모든 표를 태그마다 한 줄씩 들여쓴 HTML 로 (파이프 표 포함)
  if (out.success && opts?.htmlTables) {
    out = { ...out, markdown: toHtmlTables(out.markdown, literal), ...(out.pages ? { pages: out.pages.map(p => ({ ...p, markdown: toHtmlTables(p.markdown, literal) })) } : {}) }
  }
  // htmlCellLinks: HTML 표 셀의 링크를 <a href> 로 (htmlTables 로 HTML 이 된 표 포함)
  if (out.success && opts?.htmlCellLinks && !(literal && opts.plain)) {
    out = { ...out, markdown: htmlCellLinks(out.markdown, literal), ...(out.pages ? { pages: out.pages.map(p => ({ ...p, markdown: htmlCellLinks(p.markdown, literal) })) } : {}) }
  }
  return out
}

/** 함께 쓸 수 없거나 값이 틀린 옵션: parse() 와 형식별 함수(parseHwpx 등)가 같은 규칙으로 거절한다 */
function rejectedOptions(opts: ParseOptions | undefined): string | null {
  // htmlTables 는 GFM 표까지 HTML 로 옮기는 후처리라 tableFormat "gfm" 과 정반대: 한쪽을 조용히 무시하지 않는다
  if (opts?.htmlTables && opts.tableFormat) return "htmlTables 와 tableFormat 은 함께 쓸 수 없습니다"
  // CLI 처럼 모르는 표 형식은 거절한다. 종전엔 "bogus" 를 받고 기본 표로 냈다
  if (opts?.tableFormat != null && opts.tableFormat !== "gfm") return `지원하지 않는 표 형식: ${String(opts.tableFormat)} (gfm)`
  // 읽지 못한 쪽 범위 조각("1-3abc"·"첫쪽")은 거절한다. 종전엔 앞 숫자만 읽어 "1-3쪽" 이 1쪽만이었다
  return pageRangeError(opts?.pages) ?? validateOcrOptions(opts)
}

/** 취소 신호를 파서가 쪽·구역·시트마다 부르는 진행률 콜백 자리에서 본다(파서 코드는 그대로). KordocError 라 PDF·HWP 파서가
 *  쪽 실패 경고로 삼키지 않고 올린다. 형식별 함수가 실패 결과로 바꿔도 parse() 가 파서 뒤에서 signal.reason 으로 거부한다.
 *  2,000쪽 PDF 를 0.3초 뒤 취소해도 CPU 9.6초를 더 썼다(55차 리뷰) */
function abortable(opts: ParseOptions | undefined): ParseOptions | undefined {
  const signal = opts?.signal
  if (!signal) return opts
  const onProgress = opts.onProgress
  return {
    ...opts,
    onProgress: (current: number, total: number) => {
      if (signal.aborted) throw new KordocError("파싱을 취소했습니다")
      onProgress?.(current, total)
    },
  }
}

/** 블록 트리(자식·표 셀·캡션)에서 이미지 바이트(imageData)를 뗀다. 그림 자리 표시 블록은 남긴다 */
function dropImageBytes(blocks: IRBlock[] | undefined, depth = 0): void {
  if (!blocks || depth > 64) return
  for (const b of blocks) {
    if (b.imageData) delete b.imageData
    dropImageBytes(b.children, depth + 1)
    if (b.table) {
      for (const row of b.table.cells) for (const cell of row) dropImageBytes(cell.blocks, depth + 1)
      dropImageBytes(b.table.captionBlocks, depth + 1)
    }
  }
}

/** HWP·XLS·PPT 스트림이 없는 OLE2 문서의 오류 문구 */
const OTHER_OLE2: Partial<Record<ReturnType<typeof inspectOle2Format>, string>> = {
  doc: "Word 97-2003 문서(.doc)는 지원하지 않습니다. Word 등에서 .docx 로 저장한 뒤 다시 시도하세요.",
  "encrypted-ooxml": "암호로 보호된 Office 문서(DOCX·XLSX·PPTX)입니다. 원래 프로그램에서 암호를 풀어 저장한 뒤 다시 시도하세요.",
  "other-ole2": "HWP 5.x·XLS·PowerPoint 스트림이 없는 OLE2 복합 문서라 지원하지 않습니다. 한컴오피스 등에서 HWP·HWPX·PDF 로 저장한 뒤 다시 시도하세요.",
}

async function dispatch(
  format: ReturnType<typeof detectFormat>,
  buffer: ArrayBuffer,
  opts: ParseOptions | undefined,
): Promise<ParseResult> {
  switch (format) {
    case "hwpx": {
      const zipFormat = await inspectZipFormat(buffer)
      if (zipFormat === "xlsx") return parseXlsx(buffer, opts)
      if (zipFormat === "docx") return parseDocx(buffer, opts)
      if (zipFormat === "pptx") return parsePptx(buffer, opts)
      if (zipFormat === "odt") return parseOdt(buffer, opts)
      if (zipFormat === "unsupported-odf") {
        return { success: false, fileType: "unknown", error: "지원하지 않는 OpenDocument 문서 형식입니다.", code: "UNSUPPORTED_FORMAT" }
      }
      if (zipFormat === "unsupported-ooxml") {
        return { success: false, fileType: "unknown", error: "지원하지 않는 Office 문서 형식입니다(XLSB 등). DOCX·XLSX·PPTX 로 저장한 뒤 다시 시도하세요.", code: "UNSUPPORTED_FORMAT" }
      }
      // unknown은 손상 ZIP·비표준 섹션 경로의 HWPX 복구를 위해 기존 파서로 전달
      return parseHwpxResult(buffer, opts)
    }
    case "hwp": {
      // OLE2 기반 포맷 세분화: HWP 5.x, 한셀 Cell8, XLS (Excel 97-2003), PPT (PowerPoint 97-2003). 그 밖 OLE2(Word 97-2003 등)는
      // HWP 파서로 보내면 "FileHeader 스트림 없음" 이 되므로 무엇인지와 할 일을 알린다
      const ole2Format = inspectOle2Format(buffer)
      if (ole2Format === "xls") return parseXls(buffer, opts)
      if (ole2Format === "ppt") return parsePpt(buffer, opts)
      if (ole2Format === "cell") return parseCellResult(buffer, opts)
      const other = OTHER_OLE2[ole2Format]
      if (other) return { success: false, fileType: "unknown", error: other, code: ole2Format === "encrypted-ooxml" ? "ENCRYPTED" : "UNSUPPORTED_FORMAT" }
      return parseHwpResult(buffer, opts)
    }
    case "hwp3":
      return parseHwp3(buffer, opts)
    case "hwpml":
      return parseHwpml(buffer, opts)
    case "pdf":
      return parsePdf(buffer, opts)
    case "image":
      return parseImage(buffer, opts)
    default: {
      // 판별되는 이미지 형식이면 오류에 형식 이름을 넣는다
      const image = unsupportedImageName(buffer)
      const error = image ? `지원하지 않는 이미지 형식입니다: ${image}. PNG·JPEG·TIFF 로 변환한 뒤 다시 시도하세요.` : "지원하지 않는 파일 형식입니다."
      return { success: false, fileType: "unknown", error, code: "UNSUPPORTED_FORMAT" }
    }
  }
}

/** HWP·HWPX 삽입 그림 속 글 OCR(#143, `ocr: true`·`"force"`·함수일 때만) — 그림 블록 뒤에 글을 넣었으면 마크다운을 블록에서 다시 만든다.
 *  `images` 는 그림 인라인(inlineImages, HWP 만)을 다시 걸 때만 넘긴다 */
async function withEmbeddedImageOcr(
  blocks: IRBlock[], markdown: string, warnings: ParseSuccess["warnings"], images: ParseSuccess["images"], options: ParseOptions | undefined, budget: PixelBudget,
): Promise<{ markdown: string; warnings: ParseSuccess["warnings"] }> {
  const list = [...(warnings ?? [])]
  if (!(await ocrEmbeddedImages(blocks, options, list))) return { markdown, warnings: list.length ? list : undefined }
  return { markdown: blocksMarkdown(blocks, options, images, budget), warnings: list.length ? list : undefined }
}

/** 그림 속 QR 값(#187, `qrCodes: true`) — 값을 붙였으면 마크다운을 블록에서 다시 만든다. PDF 는 그림 추출에서 픽셀로 읽는다.
 *  `inline` 은 그림 인라인(inlineImages)을 쓰는 형식(HWP·HWP3)만 넘긴다 */
async function withImageQr(
  blocks: IRBlock[], markdown: string, warnings: ParseSuccess["warnings"], images: ParseSuccess["images"], options: ParseOptions | undefined, budget: PixelBudget, inline?: ParseSuccess["images"],
): Promise<{ markdown: string; warnings: ParseSuccess["warnings"] }> {
  if (!options?.qrCodes) return { markdown, warnings }
  const list = [...(warnings ?? [])]
  const found = await readImageQrCodes(blocks, images, list)
  return { markdown: found ? blocksMarkdown(blocks, options, inline, budget) : markdown, warnings: list.length ? list : undefined }
}

/** 빈 그림 빼기(`dropBlankImages`) — 원본 그림 파일 형식. 뺐으면 마크다운을 블록에서 다시 만든다.
 *  `inline` 은 그림 인라인(inlineImages)을 쓰는 형식(HWP·HWP3)만 넘긴다 */
async function withoutBlankImages(
  blocks: IRBlock[], markdown: string, warnings: ParseSuccess["warnings"], images: ParseSuccess["images"], options: ParseOptions | undefined, budget: PixelBudget, inline?: ParseSuccess["images"],
): Promise<{ markdown: string; warnings: ParseSuccess["warnings"] }> {
  if (!options?.dropBlankImages || options.images === false || !images?.length) return { markdown, warnings }
  const list = [...(warnings ?? [])]
  const dropped = await dropBlankImages(blocks, images, list, budget)
  return { markdown: dropped ? blocksMarkdown(blocks, options, inline, budget) : markdown, warnings: list.length ? list : undefined }
}

/** 원본 그림 파일을 LLM 이 읽는 형식으로(#188) — `imageFormat` 을 명시하면 그 형식, 없으면 PNG·JPEG·WebP 가 아닌 그림만 PNG.
 *  이름을 바꿨으면 마크다운을 블록에서 다시 만든다. `inline` 은 그림 인라인(inlineImages)을 쓰는 형식(HWP·HWP3)만 넘긴다.
 *  마지막 그림 단계라 문서 화소 예산에 걸린 그림 경고를 여기서 붙인다 */
async function withImageFormat(
  blocks: IRBlock[], markdown: string, warnings: ParseSuccess["warnings"], images: ParseSuccess["images"], options: ParseOptions | undefined, budget: PixelBudget, inline?: ParseSuccess["images"],
): Promise<{ markdown: string; warnings: ParseSuccess["warnings"] }> {
  if (options?.images === false || !images?.length) return { markdown, warnings }
  const list = [...(warnings ?? [])]
  const renamed = await convertImages(blocks, images, options?.imageFormat, list, budget)
  const md = renamed ? blocksMarkdown(blocks, options, inline, budget) : markdown
  const skipped = pixelBudgetWarning(budget)
  if (skipped) list.push(skipped)
  return { markdown: md, warnings: list.length ? list : undefined }
}

/** 블록에서 마크다운을 다시 만든다 — 그림 인라인은 `images` 를 넘길 때만 다시 건다 */
function blocksMarkdown(blocks: IRBlock[], options: ParseOptions | undefined, images: ParseSuccess["images"], budget: PixelBudget): string {
  const md = blocksToMarkdown(blocks, forPlainMarkdown({ tableFormat: options?.tableFormat, plain: options?.plain }))
  if (!(options?.inlineImages && options.images !== false && images?.length)) return md
  try { return inlineImagesIntoMarkdown(md, images, { compress: true, budget }) } catch { return md /* 파서 경로와 같이 원본 참조로 둔다 */ }
}

/** 쪽별 마크다운(#68): HWP·HWPX 조판 쪽에서는 표를 행이 놓인 쪽마다 갈라 싣는다(#369). */
function projectPages(blocks: IRBlock[], options: ParseOptions | undefined, hwpPageMode: DocumentMetadata["pageMode"]) {
  const paged = hwpPageMode === "layout" || hwpPageMode === "reflow" ? splitRowPagedTables(blocks) : blocks
  const render = forPlainMarkdown(options ?? {})
  return blocksToPages(paged, bs => blocksToMarkdown(bs, render))
}

async function withHwpImages(
  buffer: ArrayBuffer,
  doc: InternalParseResult,
  options: (ParseOptions & ChartBatchOptions) | undefined,
  budget: PixelBudget,
  inline = false,
): Promise<InternalParseResult> {
  let { blocks, images, markdown, warnings, memos } = doc
  let documentEndCharts: Set<string> | undefined
  if (options?.chartImages && options.images !== false) {
    const list = [...(warnings ?? [])]
    const { pageCount, pageMode } = doc.metadata ?? {}
    if (list.some(warning => warning.code === "DRM_COM_FALLBACK")) {
      list.push({ code: "SKIPPED_IMAGE", message: "COM 텍스트 추출로 읽은 DRM 문서의 차트 그림을 생략했습니다" })
    } else if (!pageCount || !pageMode) {
      list.push({ code: "SKIPPED_IMAGE", message: "쪽 정보를 읽을 수 없어 차트 그림을 생략했습니다" })
    } else if (doc.chartRenderBuffer !== null || doc.nativeChartImages?.length) {
      const { renderChartImages, placeChartImages } = await import("./render/chart-images.js")
      const input = doc.chartRenderBuffer === undefined ? buffer : doc.chartRenderBuffer
      const renderOptions = doc.chartRenderBuffer ? { pages: options.pages, signal: options.signal } : options
      const charts = await renderChartImages(input, { pageCount, pageMode }, renderOptions, list, doc, options[chartBatch])
      if (options.dropBlankImages && charts.assets.length) {
        const rendered = charts.assets.map(asset => asset.image)
        if (await dropBlankImages([], rendered, list, budget)) {
          const kept = new Set(rendered)
          charts.assets = charts.assets.filter(asset => kept.has(asset.image))
        }
      }
      if (charts.assets.length) {
        charts.assets.sort((a, b) => (a.pageNumber ?? Infinity) - (b.pageNumber ?? Infinity))
        const placed = placeChartImages(blocks, memos, charts)
        blocks = placed.blocks
        memos = placed.memos
        images = [...(images ?? []), ...charts.assets.map(asset => asset.image)]
        markdown = blocksMarkdown(blocks, options, inline ? images : undefined, budget)
        documentEndCharts = new Set(charts.assets.filter(asset => asset.pageNumber === undefined).map(asset => asset.image.filename))
      }
    }
    warnings = list.length ? list : undefined
  }
  const normalized = await withImageFormat(blocks, markdown, warnings, images, options, budget, inline ? images : undefined)
  const pagedBlocks = documentEndCharts?.size
    ? blocks.filter(block => block.type !== "image" || !block.text || !documentEndCharts.has(block.text.replace(/\.webp$/, ".png")))
    : undefined
  const pages = pagedBlocks ? projectPages(pagedBlocks, options, doc.metadata?.pageMode) : undefined
  return { ...doc, ...normalized, blocks, images, memos, ...(pages ? { pages } : {}) }
}

/** 첨자 표기 끔 — 태그만 걷는다(ParseOptions.scriptTags) */
function scriptsOff(r: ParseSuccess, off: boolean): ParseSuccess {
  return off ? stripScriptTags(r) : r
}

/** 이미지 파일 입력의 페이지 이미지 누적 바이트 상한 — PDF 이미지 추출(MAX_TOTAL_IMAGE_BYTES)과 같은 128MB */
const MAX_PAGE_IMAGE_BYTES = 128 * 1024 * 1024
/** 멀티페이지 이미지(TIFF·DCX) 디코딩 픽셀 합계 상한 — 10억(A4 200dpi 팩스 약 260페이지). 페이지마다 최소 100만 픽셀로 세서 페이지 수도 1,000 이하 */
const MAX_MULTIPAGE_PIXELS = 1_000_000_000
const MIN_PAGE_PIXELS = 1_000_000

/** 이미지 파일(PNG·JPEG·WebP·TIFF·GIF·AVIF·HEIC·BMP·PCX·DCX): 페이지마다 이미지 블록과 정규화한 페이지 이미지(`images`), 그리고 OCR 글(`ocr: false` 면 생략). 멀티페이지 TIFF·DCX 는 페이지마다.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parseImage(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "image", error: optionError }
  try {
    const { parseImageDocument, imagePageCount, imagePage, imagePagePixels, decodeToRgba } = await import("./ocr/image-ocr.js")
    const pageRasters = options?.pageImages ? new (await import("./ocr/page-images.js")).PageImageSink(options.pageImages) : null
    const pageCount = await imagePageCount(buffer)
    // pages 는 멀티페이지 이미지에만 적용 — 단일 페이지 이미지는 기존처럼 항상 읽는다
    const wanted = pageCount > 1 && options?.pages ? parsePageRange(options.pages, pageCount) : null
    const blocks: IRBlock[] = [], warnings: ParseWarning[] = [], lines: OcrPageLines[] = [], images: ExtractedImage[] = []
    let imageBytes = 0, skippedPages = 0, pixels = 0
    // 손글씨 rec 받기는 문서(전체 페이지)에 한 번
    const fetchGate = options?.ocr === false ? undefined : (await import("./ocr/pdf-ocr.js")).newModelFetchGate()
    const filter = options?.ocrWatermark && options.ocr !== false ? new (await import("./ocr/watermark.js")).WatermarkFilter() : undefined
    for (let page = 1; page <= pageCount; page++) {
      if (wanted && !wanted.has(page)) continue
      // 작게 압축된 페이지가 수천 개거나 아주 큰 TIFF·DCX — 디코딩하기 전에 헤더 크기로 상한 확인
      if (pageCount > 1 && (pixels += Math.max(MIN_PAGE_PIXELS, await imagePagePixels(buffer, page))) > MAX_MULTIPAGE_PIXELS) {
        warnings.push({ page, message: `멀티페이지 이미지 픽셀 합계 상한(10억) 도달 — ${page}페이지부터 생략했습니다. pages 로 나눠서 읽으세요`, code: "PARTIAL_PARSE" })
        break
      }
      // 페이지 이미지도 문서 내 이미지처럼 블록·images 로 출력 — 아래 withImageFormat 이 LLM API 가 받는 포맷으로 변환
      const img = await imagePage(buffer, page, pageCount)
      if (img) blocks.push({ type: "image", text: img.filename, pageNumber: page })
      // 페이지 이미지 누적 바이트는 PDF 와 같은 상한 — 넘으면 자리 표시만 남긴다
      if (img && options?.images !== false && (imageBytes += img.data.length) <= MAX_PAGE_IMAGE_BYTES) images.push(img)
      else if (options?.images !== false) skippedPages++
      const r = options?.ocr === false ? null : await parseImageDocument(buffer, options, page, fetchGate, filter)
      if (pageRasters?.full) pageRasters.skip(page) // 상한 뒤 페이지는 디코딩하지 않는다
      else if (pageRasters) {
        // 내장 OCR 이 읽은 래스터, 없으면(OCR 끔·OcrProvider) 디코딩한 이미지. 디코딩하지 못하면 파싱은 살리고 그 페이지만 빼고 경고한다
        const raster = r?.raster ?? await decodeToRgba(buffer, page - 1).catch((e: unknown) => {
          warnings.push({ page, message: `페이지 ${page} pageImages 생략: ${sanitizeError(e)}`, code: "SKIPPED_IMAGE" })
          return null
        })
        if (raster) await pageRasters.add(page, raster)
      }
      if (!r) continue
      blocks.push(...r.blocks)
      warnings.push(...r.warnings)
      if (r.lines) lines.push(r.lines)
    }
    const pageImages = pageRasters?.finish(warnings)
    if (skippedPages) warnings.push({ message: `페이지 ${skippedPages}개는 이미지를 생략했습니다 — 페이지 이미지 누적 상한(128MB) 도달, ${MAX_PIXELS / 10_000}만 픽셀 초과 또는 손상`, code: "SKIPPED_IMAGE" })
    // OCR 글은 첨자를 가르지 않는다(검출 박스로는 기준선을 믿을 수 없다) — scriptTags 와 무관하게 평문
    stripScriptTags({ blocks })
    const normalized = await withImageFormat(blocks, blocksToMarkdown(blocks, { tableFormat: options?.tableFormat }), warnings.length ? warnings : undefined, images, options, newPixelBudget())
    return {
      success: true,
      fileType: "image",
      markdown: normalized.markdown,
      blocks,
      warnings: normalized.warnings,
      pageCount,
      images: images.length ? images : undefined,
      ...(options?.ocrLines ? { ocrLines: lines } : {}),
      ...(pageImages ? { pageImages } : {}),
    }
  } catch (err) {
    return { success: false, fileType: "image", error: sanitizeError(err), code: classifyError(err) }
  }
}

/** HWP 3.x (구버전 한컴 워드프로세서) 파일을 Markdown 으로 변환.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parseHwp3(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "hwp3", error: optionError }
  try {
    const budget = newPixelBudget()
    const { markdown, blocks, metadata, outline, warnings, images } = parseHwp3Document(buffer, options, budget)
    const qr = await withImageQr(blocks, markdown, warnings, images, options, budget, images)
    const blank = await withoutBlankImages(blocks, qr.markdown, qr.warnings, images, options, budget, images)
    const webp = await withImageFormat(blocks, blank.markdown, blank.warnings, images, options, budget, images)
    // HWP 3.x 파서는 쪽을 매기지 않아 pages 를 적용하지 못한다: 범위를 말없이 무시하고 문서 전체를 냈다(DOCX 쪽 정보 없음과 같은 경고)
    const told = options?.pages
      ? [...(webp.warnings ?? []), { code: "PAGE_BOUNDARY_APPROXIMATE" as const, message: "HWP 3.x 문서에는 쪽 정보가 없어 쪽 범위를 적용하지 못하고 문서 전체를 읽었습니다." }]
      : webp.warnings
    return { success: true, fileType: "hwp3", markdown: webp.markdown, blocks, metadata, outline, warnings: told, images, pageCount: metadata?.pageCount }
  } catch (err) {
    // 에러 메시지 정제 — KordocError만 그대로, 내부 에러는 일반화 (MCP 노출 일관성)
    return { success: false, fileType: "hwp3", error: sanitizeError(err), code: classifyError(err) }
  }
}

// ─── 포맷별 API ──────────────────────────────────────

/** HWPX 파일을 Markdown으로 변환.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parseHwpx(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  return parseHwpxResult(buffer, options?.plain ? { ...options, plain: false } : options)
}

async function parseHwpxResult(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "hwpx", error: optionError }
  try {
    // reflowPages 는 공개 경로에서만 기본 켬(안 주면 true, 큰 문서 상한을 보는 기본 경로). 내부 읽기(패치·세션)는 parseHwpxDocument 를 바로 불러 다시 짜지 않는다
    const auto = options?.reflowPages === undefined
    const doc = withoutReflowNotice(await parseHwpxDocument(buffer, auto ? { ...options, reflowPages: true } : options, false, undefined, auto), options)
    const { blocks, metadata, outline, images } = doc
    const budget = newPixelBudget()
    const ocr = await withEmbeddedImageOcr(blocks, doc.markdown, doc.warnings, undefined, options, budget)
    const qr = await withImageQr(blocks, ocr.markdown, ocr.warnings, images, options, budget)
    const blank = await withoutBlankImages(blocks, qr.markdown, qr.warnings, images, options, budget)
    const output = await withHwpImages(buffer, { ...doc, ...blank }, options, budget)
    const { memos, pages } = output
    const markdown = options?.memos && memos?.length ? output.markdown + memosMarkdown(memos) : output.markdown
    return scriptsOff({ success: true, fileType: "hwpx", markdown, blocks: output.blocks, metadata, outline, warnings: output.warnings, images: output.images?.length ? output.images : undefined, pageCount: metadata?.pageCount, ...(memos?.length ? { memos } : {}), ...(pages ? { pages } : {}) }, options?.scriptTags === false)
  } catch (err) {
    return { success: false, fileType: "hwpx", error: sanitizeError(err), code: classifyError(err) }
  }
}

/**
 * reflowPages 를 주지 않은(기본) parse 는 줄을 다시 짜서 센 쪽의 안내(reflowPageWarning)와 표 칸 예산으로 다시 짜지 않은 안내(reflowBudgetWarning,
 * TRUNCATED_TABLE 이 따로 있다)를 빼고 pageMode 로만 알린다. 줄 캐시 없는 문서(프로그램이 만든 HWPX 등)마다 경고가 붙지 않게. 쪽·시간 상한과
 * 실패로 섹션 근사가 된 경고는 남긴다. reflowPages: true 면 종전대로 다 낸다
 */
function withoutReflowNotice<T extends { warnings?: ParseWarning[] }>(doc: T, options?: ParseOptions): T {
  if (options?.reflowPages !== undefined || !doc.warnings?.some(w => REFLOW_NOTICES.has(w))) return doc
  return { ...doc, warnings: doc.warnings.filter(w => !REFLOW_NOTICES.has(w)) }
}

/** HWP 5.x 바이너리 파일을 Markdown으로 변환.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parseHwp(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  return parseHwpResult(buffer, options?.plain ? { ...options, plain: false } : options)
}

async function parseHwpResult(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "hwp", error: optionError }
  try {
    let budget = newPixelBudget()
    let doc = parseHwp5Document(Buffer.from(buffer), options, budget)
    // reflowPages(기본 켬, false 면 끔): 조판 캐시로 못 센 구역이 있으면(섹션 근사) 문서를 렌더러로 다시 짜 그린 쪽을 모아 한 번 더 읽는다.
    // HWPX 변환본으로 그린 쪽을 레코드 자리로 되돌리지 못하면(변환이 문단을 나눔) 레코드 어댑터로 다시 그린다. 쪽·시간 상한에 닿거나 끝내 못 맞추면 섹션 근사 그대로
    // 두고 경고로 남긴다. 안 준 기본 경로는 큰 문서(MAX_AUTO_REFLOW)를 다시 짜지 않는다
    const deadline = performance.now() + MAX_PROBE_MS
    let tried = false
    // 표 칸 예산을 넘은 문서는 렌더러도 그만큼 무거워 다시 짜지 않는다(TRUNCATED_TABLE)
    if (options?.reflowPages !== false && doc.metadata?.pageMode === "section" && doc.warnings?.some(w => w.code === "TRUNCATED_TABLE")) {
      doc = { ...doc, warnings: [...(doc.warnings ?? []), reflowBudgetWarning()] }
    }
    else if (options?.reflowPages === undefined && doc.probeSize && oversize(doc.probeSize, MAX_AUTO_REFLOW)) {
      doc = { ...doc, warnings: [...(doc.warnings ?? []), reflowStopWarning("size")] }
    }
    else for (const adapter of [false, true]) {
      if (options?.reflowPages === false || doc.metadata?.pageMode !== "section") break
      tried = true
      const { probeRenderedPages } = await import("./render/document.js")
      const probe = await probeRenderedPages(buffer, "hwp", options?.password, adapter, deadline)
      if (probe?.stopped) {
        doc = { ...doc, warnings: [...(doc.warnings ?? []), reflowStopWarning(probe.stopped)] }
        tried = false
        break
      }
      const nextBudget = newPixelBudget()
      const again = probe && parseHwp5Document(Buffer.from(buffer), options, nextBudget, probe)
      if (again && again.metadata?.pageMode !== "section") { doc = again; budget = nextBudget }
      // 변환본을 못 그려 이미 레코드 어댑터로 그렸다: 다시 그리지 않는다
      if (probe?.viaAdapter) break
    }
    if (tried && doc.metadata?.pageMode === "section") doc = { ...doc, warnings: [...(doc.warnings ?? []), reflowFailWarning()] }
    doc = withoutReflowNotice(doc, options)
    const { markdown, blocks, metadata, outline, warnings, images } = doc

    // 배포용 HWP 5.x 감지 — 본문이 "상위 버전의 배포용 문서입니다..." 플레이스홀더뿐이면
    // COM fallback으로 재시도 (Windows + 한컴오피스 환경에서만). 이슈 #25 대응.
    if (isDistributionSentinel(markdown) && isComFallbackAvailable(options) && options?.filePath) {
      try {
        const { pages, pageCount, warnings: comWarns } = await extractTextViaCom(options.filePath)
        if (pages.some(p => p && p.trim().length > 0)) {
          const com = await withHwpImages(buffer, comResultToParseResult(pages, pageCount, comWarns), options, budget, true)
          return {
            success: true,
            fileType: "hwp",
            markdown: com.markdown,
            blocks: com.blocks,
            metadata: com.metadata,
            warnings: com.warnings,
            pageCount,
          }
        }
      } catch {
        // COM 실패 시 기존 결과(경고 문자열 포함) 그대로 반환
      }
    }

    const ocred = await withEmbeddedImageOcr(blocks, markdown, warnings, images, options, budget)
    const qr = await withImageQr(blocks, ocred.markdown, ocred.warnings, images, options, budget, images)
    const blank = await withoutBlankImages(blocks, qr.markdown, qr.warnings, images, options, budget, images)
    const output = await withHwpImages(buffer, { ...doc, ...blank }, options, budget, true)
    const { memos, pages } = output
    const md = options?.memos && memos?.length ? output.markdown + memosMarkdown(memos) : output.markdown
    return scriptsOff({ success: true, fileType: "hwp", markdown: md, blocks: output.blocks, metadata, outline, warnings: output.warnings, images: output.images?.length ? output.images : undefined, pageCount: metadata?.pageCount, ...(memos?.length ? { memos } : {}), ...(pages ? { pages } : {}) }, options?.scriptTags === false)
  } catch (err) {
    return { success: false, fileType: "hwp", error: sanitizeError(err), code: classifyError(err) }
  }
}

/** PDF 파일에서 텍스트를 추출하여 Markdown으로 변환.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parsePdf(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "pdf", error: optionError }
  // 앞에 BOM·줄바꿈 등이 붙은 PDF 는 "%PDF-" 자리부터 읽는다(xref 자리 값이 그 자리부터 센 값)
  const start = pdfHeaderOffset(buffer)
  if (start > 0) buffer = buffer.slice(start)
  let parsePdfDocument: typeof import("./pdf/parser.js").parsePdfDocument
  try {
    const mod = await import("./pdf/parser.js")
    parsePdfDocument = mod.parsePdfDocument
  } catch (err) {
    return { success: false, fileType: "pdf", error: sanitizeError(err), code: classifyError(err) }
  }
  try {
    const { markdown, blocks, metadata, outline, warnings, isImageBased, pageQuality, qualitySummary, images, pages, ocrLines, pageImages } = await parsePdfDocument(buffer, options)
    // 첨자 표기 — PDF 는 기하 추정이라 기본 끔(scriptTags: true 로 켠다)
    return scriptsOff({ success: true, fileType: "pdf", markdown, blocks, metadata, outline, warnings, isImageBased, pageQuality, qualitySummary, images, pages, pageCount: metadata?.pageCount, ...(ocrLines ? { ocrLines } : {}), ...(pageImages ? { pageImages } : {}) }, options?.scriptTags !== true)
  } catch (err) {
    const isImageBased = err instanceof Error && "isImageBased" in err ? true : undefined
    return { success: false, fileType: "pdf", error: sanitizeError(err), code: classifyError(err), isImageBased }
  }
}

/** XLSX 파일을 Markdown으로 변환.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parseXlsx(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "xlsx", error: optionError }
  try {
    const { markdown, blocks, metadata, warnings, memos, images } = await parseXlsxDocument(buffer, options)
    // 그림 QR·빈 그림 빼기·형식 바꾸기는 DOCX·PPTX 와 같다
    const budget = newPixelBudget()
    const qr = await withImageQr(blocks, markdown, warnings, images, options, budget)
    const blank = await withoutBlankImages(blocks, qr.markdown, qr.warnings, images, options, budget)
    const webp = await withImageFormat(blocks, blank.markdown, blank.warnings, images, options, budget)
    const md = options?.memos && memos?.length ? webp.markdown + memosMarkdown(memos) : webp.markdown
    return scriptsOff({ success: true, fileType: "xlsx", markdown: md, blocks, metadata, warnings: webp.warnings, images: images?.length ? images : undefined, pageCount: metadata?.pageCount, ...(memos?.length ? { memos } : {}) }, options?.scriptTags === false)
  } catch (err) {
    return { success: false, fileType: "xlsx", error: sanitizeError(err), code: classifyError(err) }
  }
}

/** PPT (PowerPoint 97-2003) 파일을 Markdown으로 변환: 슬라이드 구조·글·그림·발표자 노트.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parsePpt(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "ppt", error: optionError }
  try {
    const { markdown, blocks, metadata, outline, warnings, images, memos } = await parsePptDocument(buffer, options)
    // 그림 후처리(QR·빈 그림·형식 바꾸기)는 PPTX 와 같다
    const budget = newPixelBudget()
    const qr = await withImageQr(blocks, markdown, warnings, images, options, budget)
    const blank = await withoutBlankImages(blocks, qr.markdown, qr.warnings, images, options, budget)
    const webp = await withImageFormat(blocks, blank.markdown, blank.warnings, images, options, budget)
    // 슬라이드 메모는 memos 옵션일 때만 끝 절로 (PPTX 와 같다)
    const md = options?.memos && memos?.length ? webp.markdown + memosMarkdown(memos) : webp.markdown
    return scriptsOff({ success: true, fileType: "ppt", markdown: md, blocks, metadata, outline, warnings: webp.warnings, images: images?.length ? images : undefined, pageCount: metadata?.pageCount, ...(memos?.length ? { memos } : {}) }, options?.scriptTags === false)
  } catch (err) {
    return { success: false, fileType: "ppt", error: sanitizeError(err), code: classifyError(err) }
  }
}

/** XLS (Excel 97-2003) 파일을 Markdown으로 변환.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parseXls(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "xls", error: optionError }
  try {
    const { markdown, blocks, metadata, warnings, memos, images } = await parseXlsDocument(buffer, options)
    // 그림 QR·빈 그림 빼기·형식 바꾸기는 PPT·PPTX 와 같다
    const budget = newPixelBudget()
    const qr = await withImageQr(blocks, markdown, warnings, images, options, budget)
    const blank = await withoutBlankImages(blocks, qr.markdown, qr.warnings, images, options, budget)
    const webp = await withImageFormat(blocks, blank.markdown, blank.warnings, images, options, budget)
    const md = options?.memos && memos?.length ? webp.markdown + memosMarkdown(memos) : webp.markdown
    return scriptsOff({ success: true, fileType: "xls", markdown: md, blocks, metadata, warnings: webp.warnings, images: images?.length ? images : undefined, pageCount: metadata?.pageCount, ...(memos?.length ? { memos } : {}) }, options?.scriptTags === false)
  } catch (err) {
    return { success: false, fileType: "xls", error: sanitizeError(err), code: classifyError(err) }
  }
}

/** 한셀 Cell8 파일을 Markdown으로 변환.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parseCell(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "cell", error: optionError }
  if (inspectOle2Format(buffer) !== "cell") {
    return { success: false, fileType: "cell", error: "지원하지 않는 한셀 파일 형식입니다", code: "UNSUPPORTED_FORMAT" }
  }
  const { plain: _plain, htmlTables: _htmlTables, htmlCellLinks: _htmlCellLinks, ...parserOptions } = options ?? {}
  return parseCellResult(buffer, parserOptions)
}

async function parseCellResult(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  try {
    const { parseCellDocument, renderCellMemo } = await import("./cell/parser.js")
    const { markdown, blocks, metadata, warnings, memos } = await parseCellDocument(buffer, options)
    const md = options?.memos && memos?.length ? markdown + memosMarkdown(memos, renderCellMemo) : markdown
    return { success: true, fileType: "cell", markdown: md, blocks, metadata, warnings, pageCount: metadata?.pageCount, ...(memos?.length ? { memos } : {}) }
  } catch (err) {
    return { success: false, fileType: "cell", error: sanitizeError(err), code: classifyError(err) }
  }
}

/** DOCX 파일을 Markdown으로 변환.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parseDocx(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "docx", error: optionError }
  try {
    const { markdown, blocks, metadata, outline, warnings, images, memos } = await parseDocxDocument(buffer, options)
    const budget = newPixelBudget()
    const qr = await withImageQr(blocks, markdown, warnings, images, options, budget)
    const blank = await withoutBlankImages(blocks, qr.markdown, qr.warnings, images, options, budget)
    const webp = await withImageFormat(blocks, blank.markdown, blank.warnings, images, options, budget)
    const md = options?.memos && memos?.length ? webp.markdown + memosMarkdown(memos) : webp.markdown
    return scriptsOff({ success: true, fileType: "docx", markdown: md, blocks, metadata, outline, warnings: webp.warnings, images: images?.length ? images : undefined, pageCount: metadata?.pageCount, ...(memos?.length ? { memos } : {}) }, options?.scriptTags === false)
  } catch (err) {
    return { success: false, fileType: "docx", error: sanitizeError(err), code: classifyError(err) }
  }
}

/** PPTX (PowerPoint) 파일을 Markdown으로 변환. 슬라이드 1장 = 1쪽.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parsePptx(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "pptx", error: optionError }
  try {
    const { markdown, blocks, metadata, outline, warnings, images, memos } = await parsePptxDocument(buffer, options)
    const budget = newPixelBudget()
    const qr = await withImageQr(blocks, markdown, warnings, images, options, budget)
    const blank = await withoutBlankImages(blocks, qr.markdown, qr.warnings, images, options, budget)
    const webp = await withImageFormat(blocks, blank.markdown, blank.warnings, images, options, budget)
    // 슬라이드 메모는 기본 마크다운에 섞지 않는다. memos 옵션일 때만 끝 절로 (다른 형식과 같다)
    const md = options?.memos && memos?.length ? webp.markdown + memosMarkdown(memos) : webp.markdown
    return scriptsOff({ success: true, fileType: "pptx", markdown: md, blocks, metadata, outline, warnings: webp.warnings, images: images?.length ? images : undefined, pageCount: metadata?.pageCount, ...(memos?.length ? { memos } : {}) }, options?.scriptTags === false)
  } catch (err) {
    return { success: false, fileType: "pptx", error: sanitizeError(err), code: classifyError(err) }
  }
}

/** ODT (OpenDocument Text) 파일을 Markdown으로 변환.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parseOdt(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "odt", error: optionError }
  if (options?.pages) return { success: false, fileType: "odt", error: "ODT는 쪽 범위 지정을 지원하지 않습니다." }
  try {
    const doc = await parseOdtDocument(buffer, options)
    const { blocks, images } = doc
    // 그림 QR·빈 그림 빼기·형식 바꾸기는 DOCX·PPTX 와 같다
    const budget = newPixelBudget()
    const qr = await withImageQr(blocks, doc.markdown, doc.warnings, images, options, budget)
    const blank = await withoutBlankImages(blocks, qr.markdown, qr.warnings, images, options, budget)
    const webp = await withImageFormat(blocks, blank.markdown, blank.warnings, images, options, budget)
    // 메모는 기본 마크다운에 섞지 않는다. memos 옵션일 때만 끝 절로 (다른 형식과 같다)
    const markdown = options?.memos && doc.memos?.length ? webp.markdown + memosMarkdown(doc.memos) : webp.markdown
    return scriptsOff({ success: true, fileType: "odt", ...doc, markdown, warnings: webp.warnings, images: images?.length ? images : undefined }, options?.scriptTags === false)
  } catch (err) {
    return { success: false, fileType: "odt", error: sanitizeError(err), code: err instanceof OdtCorruptError ? "CORRUPTED" : classifyError(err) }
  }
}

/** HWPML (XML 기반 한컴 문서) 파일을 Markdown으로 변환.
 *  파서 옵션만 적용(parse() 의 후처리 옵션은 보지 않음, docs/usage.md 형식별 함수) */
export async function parseHwpml(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParseResult> {
  const optionError = rejectedOptions(options)
  if (optionError) return { success: false, fileType: "hwpml", error: optionError }
  try {
    const { markdown, blocks, metadata, outline, warnings } = parseHwpmlDocument(buffer, options)
    return { success: true, fileType: "hwpml", markdown, blocks, metadata, outline, warnings, pageCount: metadata?.pageCount }
  } catch (err) {
    return { success: false, fileType: "hwpml", error: sanitizeError(err), code: classifyError(err) }
  }
}
