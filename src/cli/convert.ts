/** Shared sequential conversion path for the CLI and batch workers. */

import { writeFileSync, mkdirSync, statSync } from "fs"
import { basename, resolve } from "path"
import { readInputFile } from "../shared/input-file.js"
import { stringifyWithBase64 } from "../shared/bytes-json.js"
import type { OptionValues } from "commander"
import { detectFormat, detectZipFormat, inspectOle2Format, UNSUPPORTED_OLE2_LABEL } from "../detect.js"
import type { ParseOptions } from "../types.js"
import { toArrayBuffer, sanitizeError, classifyError, KordocError } from "../utils.js"
import { detectImageMime } from "../hwp5/images.js"
import { toPlainMarkdown } from "../plain-markdown.js"
import { toHtmlTables } from "../html-tables.js"
import { htmlCellLinks } from "../html-cell-links.js"
import { chartBatch, ChartLayoutBatch, type ChartBatchOptions } from "../render/chart-batch.js"
import { createOutputGuard } from "./output-path.js"

export const ocrModes = new Map<string, boolean | "force" | undefined>([
  ["auto", undefined],
  ["on", true],
  ["off", false],
  ["force", "force"],
])

export function cliOcrEngineOptions(opts: OptionValues): Pick<ParseOptions, "ocr" | "ocrLines" | "ocrLineCandidates" | "ocrChars" | "ocrDet" | "ocrDetLongSide" | "ocrRec" | "ocrRecDict" | "pageImages"> {
  const out: Pick<ParseOptions, "ocr" | "ocrLines" | "ocrLineCandidates" | "ocrChars" | "ocrDet" | "ocrDetLongSide" | "ocrRec" | "ocrRecDict" | "pageImages"> = {}
  let mode: string | undefined = opts.ocrMode
  if (mode === undefined) {
    if (opts.ocr === false) mode = "off"
    else if (opts.ocrForce) mode = "force"
    else if (opts.ocr === true) mode = "on"
  }
  const ocr = ocrModes.get(mode ?? "auto")
  if (ocr !== undefined) out.ocr = ocr
  const file = (path: string, sha256: unknown) => ({ path: resolve(path), sha256: typeof sha256 === "string" ? sha256 : "" })
  if (opts.ocrLinesAll) out.ocrLines = "all"
  else if (opts.ocrLines) out.ocrLines = true
  // 숫자가 아니면 받은 글 그대로 넘겨 parse() 가 그 값을 들어 거부한다
  if (opts.ocrLineCandidates !== undefined) out.ocrLineCandidates = /^\d+$/.test(String(opts.ocrLineCandidates)) ? Number(opts.ocrLineCandidates) : opts.ocrLineCandidates as number
  // 값 없이 주면(--ocr-chars) true
  if (opts.ocrChars !== undefined) out.ocrChars = opts.ocrChars === true ? true : /^\d+$/.test(String(opts.ocrChars)) ? Number(opts.ocrChars) : opts.ocrChars as number
  // 받은 글 그대로 넘겨 parse() 가 그 값을 들어 거부한다
  if (opts.pageImages !== undefined) out.pageImages = opts.pageImages as "png" | "webp"
  if (opts.ocrDet !== undefined) {
    out.ocrDet = opts.ocrDet === "mobile" || opts.ocrDet === "server" || opts.ocrDet === "medium" ? opts.ocrDet : file(String(opts.ocrDet), opts.ocrDetSha256)
  }
  // 숫자가 아니면 받은 글 그대로 넘겨 parse() 가 그 값을 들어 거부한다
  if (opts.ocrDetLongSide !== undefined) out.ocrDetLongSide = /^\d+$/.test(String(opts.ocrDetLongSide)) ? Number(opts.ocrDetLongSide) : opts.ocrDetLongSide as number
  if (opts.ocrRec !== undefined) out.ocrRec = opts.ocrRec === "handwriting" || opts.ocrRec === "auto" || opts.ocrRec === "printed" ? opts.ocrRec : file(String(opts.ocrRec), opts.ocrRecSha256)
  if (opts.ocrRecDict !== undefined) out.ocrRecDict = file(String(opts.ocrRecDict), opts.ocrRecDictSha256)
  return out
}

export async function convertFiles(
  files: string[],
  opts: OptionValues,
  writeOutput: (text: string) => void = text => { process.stdout.write(text) },
  assertSafeOutputs = createOutputGuard(files),
  writeBatchDiagnostic?: (text: string) => void,
): Promise<boolean> {
  const batch = files.length > 1 && opts.chartImages && opts.images !== false ? new ChartLayoutBatch() : undefined
  try {
    return await convertSequentially(files, opts, writeOutput, assertSafeOutputs, writeBatchDiagnostic, batch)
  } finally {
    batch?.close()
  }
}

async function convertSequentially(
  files: string[],
  opts: OptionValues,
  writeOutput: (text: string) => void,
  assertSafeOutputs: ReturnType<typeof createOutputGuard>,
  writeBatchDiagnostic?: (text: string) => void,
  batch?: ChartLayoutBatch,
): Promise<boolean> {
  const showProgress = !opts.silent && !writeBatchDiagnostic
  const writeDiagnostic = writeBatchDiagnostic ?? (text => { process.stderr.write(text) })
  let failed = false
  // -o 문서.hwpx 는 글이 아니라 HWPX 문서로 쓴다. 다른 문서 이름(결과.docx·결과.hwp·결과.pdf)에 글을 쓰면 열리지 않는 파일이라 만들지 않는다:
  // 종전엔 마크다운을 그 이름으로 쓰고 exit 0 이었다. 그 밖의 확장자는 글 파일 이름으로 보고 종전대로 쓴다
  const single = files.length === 1 && opts.output ? String(opts.output) : ""
  const toHwpx = /\.hwpx$/i.test(single) && opts.format !== "json" && opts.format !== "chunks"
  const docExt = toHwpx ? undefined : /\.(?:hwpx?|hml|docx?|pdf|xlsx?|pptx?)$/i.exec(single)?.[0]
  for (let fi = 0; fi < files.length; fi++) {
    const filePath = files[fi]
    const absPath = resolve(filePath)
    const fileName = basename(absPath)
    const filePrefix = files.length > 1 ? `[${fi + 1}/${files.length}] ` : ""
    let detectedFormat: ReturnType<typeof detectFormat> = "unknown"

    try {
      if (docExt) {
        assertSafeOutputs([single])
        throw new KordocError(`-o 확장자(${docExt})로는 저장하지 못합니다. 결과는 마크다운·JSON·HWPX 이니 .md·.json·.hwpx 로 저장하세요`)
      }
      const fileSize = statSync(absPath).size
      if (fileSize > 500 * 1024 * 1024) {
        writeDiagnostic(`\n[kordoc] SKIP: ${fileName} — 파일이 너무 큽니다 (${(fileSize / 1024 / 1024).toFixed(1)}MB)\n`)
        failed = true
        continue
      }
      // 일반 파일만, 상한 + 1 바이트에서 멈춘다(공용 함수). /dev/zero·FIFO 는 stat 크기 0 이라 위 검사를 지난다
      const buffer = await readInputFile(absPath)
      const arrayBuffer = toArrayBuffer(buffer)
      // 진행 줄·실패 JSON 의 형식 — 동기 detectFormat 은 ZIP 을 모두 hwpx, OLE 를 모두 hwp 로 돌려주므로 내부 구조로 세분화
      // (종전엔 DOCX·PPTX·XLSX 도 "(hwpx)", XLS 도 "(hwp)" 로 찍혔다)
      let format = detectFormat(arrayBuffer)
      // HWP·XLS·PPT 스트림 없는 OLE2(.doc 등)는 진행 줄에 "hwp" 대신 지원하지 않는 형식이라고 보인다
      let shown: string | undefined
      if (format === "hwpx") { const zip = await detectZipFormat(arrayBuffer); if (zip !== "unknown") format = zip }
      else if (format === "hwp") {
        const ole = inspectOle2Format(arrayBuffer)
        if (ole === "hwp" || ole === "xls" || ole === "ppt") format = ole
        else shown = UNSUPPORTED_OLE2_LABEL[ole]
      }
      detectedFormat = format

      if (showProgress) {
        process.stderr.write(`[kordoc] ${filePrefix}${fileName} (${shown ?? format}) ...`)
      }

      const parseOptions: ParseOptions & ChartBatchOptions = { filePath: absPath }
      if (batch) parseOptions[chartBatch] = batch
      if (opts.pages) parseOptions.pages = opts.pages as string
      if (opts.headerFooter === false) parseOptions.removeHeaderFooter = false
      if (opts.tables === false) parseOptions.tables = false
      if (opts.formulaOcr) parseOptions.formulaOcr = true
      Object.assign(parseOptions, cliOcrEngineOptions(opts))
      if (opts.dedupeHeaders) parseOptions.dedupeRunningHeaders = true
      if (opts.keepEmptyCols) parseOptions.keepTrailingEmptyCols = true
      if (opts.keepEmptyParagraphs) parseOptions.keepEmptyParagraphs = true
      if (opts.includeFieldPlaceholders) parseOptions.includeFieldPlaceholders = true
      if (opts.memos) parseOptions.memos = true
      if (opts.inlineImages && opts.format !== "chunks") parseOptions.inlineImages = true
      if (opts.password) parseOptions.password = opts.password as string
      if (opts.images === false) parseOptions.images = false
      if (opts.qrCodes) parseOptions.qrCodes = true
      if (opts.imageAlt) parseOptions.imageAlt = true
      if (opts.xlsxPercent) parseOptions.xlsxPercent = true
      if (opts.xlsxImages) parseOptions.xlsxImages = true
      if (opts.pptxOrder) parseOptions.pptxOrder = opts.pptxOrder as "xml" | "position"
      if (opts.charts) parseOptions.charts = true
      if (opts.chartImages) parseOptions.chartImages = true
      if (opts.imagePlacement) parseOptions.imagePlacement = opts.imagePlacement as "page-end" | "flow"
      if (opts.dropBlankImages) parseOptions.dropBlankImages = true
      if (opts.maxImages !== undefined) parseOptions.maxImages = Number(opts.maxImages)
      if (opts.maxImageBytes !== undefined) parseOptions.maxImageBytes = Number(opts.maxImageBytes)
      if (opts.imageFormat) parseOptions.imageFormat = opts.imageFormat as "png" | "webp"
      if (opts.plain) parseOptions.plain = true
      if (opts.scriptTags !== undefined) parseOptions.scriptTags = opts.scriptTags as boolean
      if (opts.htmlTables) parseOptions.htmlTables = true
      if (opts.htmlCellLinks) parseOptions.htmlCellLinks = true
      if (opts.tableFormat === "gfm") parseOptions.tableFormat = "gfm"
      if (opts.keepLayoutTables) parseOptions.layoutTables = "keep"
      if (opts.rowPages) parseOptions.rowPages = true
      if (opts.reflowPages !== undefined) parseOptions.reflowPages = opts.reflowPages as boolean
      if (showProgress) {
        parseOptions.onProgress = (current: number, total: number) => {
          process.stderr.write(`\r[kordoc] ${filePrefix}${fileName} (${shown ?? format}) [${current}/${total}]`)
        }
      }
      const { parse } = await import("../parse.js")
      const result = await parse(arrayBuffer, parseOptions)
      detectedFormat = result.fileType  // ZIP 세분화(xlsx·docx) 반영 — 실패 JSON 의 fileType

      if (!result.success) {
        if (!writeBatchDiagnostic) process.stderr.write(` FAIL\n`)
        writeDiagnostic(`  → ${result.error}\n`)
        // 실패는 모든 --format 에서 stdout 에 동일한 실패 JSON(success:false + code)을 낸다(#69)
        // — 호출자가 원인 코드(ENCRYPTED 등)로 분기할 수 있는 기계 계약. 성공 출력과 충돌하지
        // 않는다: markdown 성공은 마크다운, chunks 성공은 JSON 배열이고 실패는 객체 + exit 1.
        // stderr 의 FAIL 문구는 사람용으로 그대로 둔다.
        writeOutput(JSON.stringify({ ...result, file: fileName }, null, 2) + "\n")
        failed = true
        continue
      }

      // HWP5만 그림을 인라인한다. 청크는 IR에서 만들기 때문에 아래에서 직접 인라인한다.
      const hasImageRef = (md: string) => /(!\[image\]\(|<img\b[^>]*\bsrc=")image_/.test(md)
      const imagesInlined = opts.inlineImages && result.fileType === "hwp"
        && (opts.format === "chunks" || (!hasImageRef(result.markdown) && !result.pages?.some(page => hasImageRef(page.markdown))))
      // 그림을 파일로 저장하는 실행(--out-dir 또는 단일 파일 --output, 아래 saveImages)이면 이미지 참조 경로에 images/ 접두사 추가
      // (인라인 모드에선 이미지가 마크다운에 임베드되므로 건너뜀). 종전엔 --out-dir 만 봐서 -o 결과의 그림 링크가 전부 깨졌다(#94).
      // <img src> 는 병합/중첩 표 셀 경로(table/builder.ts) — 마크다운 문법과 함께 둘 다 바꿔야 참조가 안 깨진다
      const savesImageFiles = !imagesInlined && Boolean(opts.outDir || (opts.output && files.length === 1))
      // 그림은 문서마다 images/<문서 이름>/ 에 — 같은 폴더로 여러 문서를 변환하면 image_001.png 가 서로 덮어써졌다(#98).
      const docStem = (opts.output && files.length === 1 ? basename(opts.output) : fileName).replace(/\.[^.]+$/, "")
      const encodedStem = docStem
        .replace(/[\s"#%&<>?[\]\\`|\x00-\x1f\x7f]/g, encodeURIComponent)
        .replace(/\(/g, "%28").replace(/\)/g, "%29")
      const imgLink = `images/${encodedStem}/`
      const linkImages = (text: string): string => savesImageFiles && result.images?.length
        ? text.replace(/(!\[image\]\(|<img\b[^>]*\bsrc=")image_/g, (_match, prefix: string) => `${prefix}${imgLink}image_`)
        : text
      // json 직렬화 — refsOnly면 이미지 바이트를 빼고 저장 경로만 남긴다.
      // 이미지가 수백 장인 문서는 base64 총량이 V8 문자열 한계를 넘어 RangeError 로
      // 터졌고, 그 예외가 성공 로그 뒤 비-JSON 출력이 되어 파이프라인이 깨졌다 (#65).
      const serializeJson = (refsOnly: boolean): string => {
        const payload = refsOnly && result.images?.length
          ? {
            ...result,
            markdown: linkImages(result.markdown),
            pages: result.pages?.map(page => ({ ...page, markdown: linkImages(page.markdown) })),
            images: result.images.map(img => ({ filename: img.filename, mimeType: img.mimeType, path: `images/${docStem}/${img.filename}` })),
          }
          : result
        // 블록 imageData 의 바이트도 뺀다(블록 text 가 images 의 파일 이름). 종전엔 images 만 참조로 바꿔
        // 그림 하나를 블록 수천 개가 가리키는 문서는 참조 모드에서도 블록마다 base64 가 들어가 한계를 넘었다
        return stringifyWithBase64(payload, { space: 2, omitBlockBytes: refsOnly })
      }
      let output: string
      let refsNote = "" // OK 다음 줄에 낸다
      if (opts.format === "json") {
        try {
          output = serializeJson(Boolean(opts.imageRefs) && savesImageFiles)
        } catch (err) {
          // 한계 초과 — 이미지를 어차피 파일로 저장하는 실행이면 참조 모드로 자동 강등한다.
          // 저장 위치가 없으면(stdout) 구제할 방법이 없으므로 실패 JSON 계약으로 넘긴다.
          if (!savesImageFiles || !result.images?.length) throw err
          output = serializeJson(true)
          refsNote = `  ⚠️ 이미지 base64 인라인이 직렬화 한계를 넘어 파일 참조로 대체했습니다 (${result.images.length}개 → images/${docStem}/)\n`
        }
      } else if (opts.format === "chunks") {
        // 청크 글에도 본문 마크다운과 같은 후처리(평문·HTML 표·그림 경로) — 종전엔 IR 에서 바로 만들어 --plain·--html-tables 를 무시했다
        const { blocksToChunks } = await import("../chunks.js")
        const formatChunkImages = imagesInlined && result.images?.length
          ? (await import("../image/transcode.js")).createImageInliner(result.images)
          : linkImages
        const splitByPage = result.images?.some(image => image.filename.startsWith("image_chart_"))
        const chunks = blocksToChunks(result.blocks, { tableFormat: parseOptions.tableFormat, splitByPage }).map(c => {
          let text = c.text
          if (opts.plain) text = toPlainMarkdown(text)
          if (opts.htmlTables) text = toHtmlTables(text)
          if (opts.htmlCellLinks) text = htmlCellLinks(text)
          return { ...c, text: formatChunkImages(text) }
        })
        output = JSON.stringify(chunks, null, 2)
      } else {
        output = linkImages(result.markdown)
      }

      // OK 는 직렬화까지 된 뒤에: 결과가 커서 직렬화에서 실패하면(OUTPUT_TOO_LARGE) OK 뒤에 실패 JSON 이 나왔다
      if (showProgress) process.stderr.write(` OK\n`)
      if (refsNote) writeDiagnostic(refsNote)
      // 마크다운 출력에는 경고를 실을 자리가 없어 stderr 에 한 줄씩(JSON 은 warnings 로 실린다). 쪽 범위 불일치·잘린 표가 조용한 성공이었다
      const warnings = opts.format === "json" || opts.format === "chunks"
        ? opts.chartImages && result.warnings?.filter(w => w.code === "SKIPPED_IMAGE")
        : result.warnings
      if (!opts.silent && warnings?.length) {
        const SHOWN = 20
        for (const w of warnings.slice(0, SHOWN)) {
          writeDiagnostic(`[kordoc] ⚠️ ${fileName}${w.page ? ` ${w.page}쪽` : ""}: ${w.message.replace(/\s+/g, " ")} (${w.code})\n`)
        }
        if (warnings.length > SHOWN) writeDiagnostic(`[kordoc] ⚠️ ${fileName}: 경고 ${warnings.length - SHOWN}건 더 (--format json 의 warnings 에 전부)\n`)
      }

      // 이미지 저장 (--out-dir 또는 --output 시) — 실제 인라인된 경우(HWP5)에만 미저장, 그 외엔 저장 유지
      const saveImages = (dir: string) => {
        if (!result.images?.length || imagesInlined) return
        const imgDir = resolve(dir, "images", docStem)
        mkdirSync(imgDir, { recursive: true })
        for (const img of result.images) {
          writeFileSync(resolve(imgDir, img.filename), img.data)
        }
        // images/<문서 이름>/manifest.json — 소비자가 확장자·매직바이트 추측 없이 형식 분기(#70).
        // mimeType 은 매직바이트 실측 우선 — 확장자 유래 선언값은 실데이터와 어긋날 수 있다.
        const manifest = result.images.map(img => ({
          name: img.filename,
          mimeType: detectImageMime(img.data) ?? img.mimeType,
          bytes: img.data.length,
          ...(img.source ? { source: img.source } : {}),
        }))
        writeFileSync(resolve(imgDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf-8")
        if (showProgress) process.stderr.write(`  → ${result.images.length}개 이미지 → ${imgDir} (manifest.json 포함)\n`)
      }

      // Validate the document and all image destinations together, before any file is written.
      const assertSafeDestination = (output: string, dir: string) => {
        const imageOutputs = result.images?.length && !imagesInlined
          ? [...result.images.map(img => resolve(dir, "images", docStem, img.filename)), resolve(dir, "images", docStem, "manifest.json")]
          : []
        assertSafeOutputs([output, ...imageOutputs])
      }

      // -o 문서.hwpx — 마크다운 글을 .hwpx 이름으로 쓰면 한글이 못 연다. HWP 계열은 서식 그대로 바꾸고, 그 밖(PDF·DOCX 등)은
      // 읽은 마크다운으로 HWPX 를 만들어 그림까지 담는다
      if (toHwpx) {
        assertSafeOutputs([opts.output])
        let hwpx: Uint8Array
        if (result.fileType === "hwpx") hwpx = new Uint8Array(arrayBuffer)
        else if (result.fileType === "hwp" || result.fileType === "hwp3") {
          const { convertToHwpx } = await import("../index.js")
          hwpx = (await convertToHwpx(new Uint8Array(arrayBuffer), parseOptions.password ? { password: parseOptions.password } : undefined)).data
        } else {
          const { markdownToHwpx } = await import("../index.js")
          const images = Object.fromEntries((result.images ?? []).map(img => [img.filename, img.data]))
          hwpx = new Uint8Array(await markdownToHwpx(result.markdown, Object.keys(images).length ? { images } : undefined))
        }
        writeFileSync(opts.output, hwpx)
        if (showProgress) process.stderr.write(`  → ${opts.output}\n`)
      } else if (opts.output && files.length === 1) {
        assertSafeDestination(opts.output, resolve(opts.output, ".."))
        writeFileSync(opts.output, output, "utf-8")
        if (showProgress) process.stderr.write(`  → ${opts.output}\n`)
        saveImages(resolve(opts.output, ".."))
      } else if (opts.outDir) {
        mkdirSync(opts.outDir, { recursive: true })
        const outExt = opts.format === "json" ? ".json" : opts.format === "chunks" ? ".chunks.json" : ".md"
        // 확장자 없는 입력("slides")도 이름 뒤에 붙인다 — 종전 replace 는 그대로 두어 -d 가 입력 폴더면 입력 파일을 덮어썼다
        const outPath = resolve(opts.outDir, fileName.replace(/\.[^.]+$/, "") + outExt)
        assertSafeDestination(outPath, opts.outDir)
        writeFileSync(outPath, output, "utf-8")
        if (showProgress) process.stderr.write(`  → ${outPath}\n`)
        saveImages(opts.outDir)
      } else {
        writeOutput(output + "\n")
      }
    } catch (err) {
      writeDiagnostic(`\n[kordoc] ERROR: ${fileName} — ${sanitizeError(err)}\n`)
      // 파싱 이후(출력·직렬화) 단계에서 터져도 실패 JSON 을 내야 호출자가 원인 코드로
      // 분기할 수 있다 — 종전엔 성공 로그 뒤 비-JSON 이었다 (#65). json 외 포맷에도
      // 동일 계약을 적용한다 (#69).
      writeOutput(JSON.stringify({
        success: false,
        fileType: detectedFormat,
        // 다중 입력에서 어느 파일이 실패했는지 호출자가 기계적으로 특정할 수 있게 한다 (#69).
        // basename 만 노출 — 전체 경로는 내부 정보로 보아 넣지 않는다.
        file: fileName,
        error: sanitizeError(err),
        code: classifyError(err),
      }, null, 2) + "\n")
      failed = true
    }
  }
  return !failed
}
