/** kordoc MCP 도구 — 문서 읽기 — parse_document·detect_format·parse_metadata·parse_pages·parse_table·compare_documents·parse_chunks */

import { z } from "zod"
import { parse, detectFormat, detectZipFormat, blocksToMarkdown, compare } from "../index.js"
import { KordocError, cutIndex } from "../utils.js"
import { extractHwp5MetadataOnly } from "../hwp5/parser.js"
import { extractHwpxMetadataOnly } from "../hwpx/parser.js"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { inspectOle2Format, inspectZipFormat, UNSUPPORTED_OLE2_LABEL } from "../detect.js"
import { flattenStructuredListItems } from "../table/builder.js"
import { cellChangeLines, changedExcerpts } from "../diff/excerpt.js"
import type { IRBlock, ParseSuccess, ParseWarning } from "../types.js"
import { PARSE_EXTENSIONS, READ_DOCUMENT_EXTENSIONS, MAX_FILE_SIZE, safePath, describeError, capResponseText, MAX_RESPONSE_CHARS, MAX_METADATA_FILE_SIZE, readValidatedFile, detectFormatFromHeader, withPasswordHints } from "./shared.js"
import { heavyTool } from "./limits.js"

const MAX_CELL_WARNING_CHARS = MAX_RESPONSE_CHARS / 4

function cellWarnings(warnings: ParseWarning[]) {
  let remaining = MAX_CELL_WARNING_CHARS
  for (const [index, warning] of warnings.entries()) {
    remaining -= JSON.stringify(warning).length + 1
    if (remaining < 0) return { warnings: warnings.slice(0, index), warningsTruncated: true }
  }
  return { warnings }
}

function warningText({ fileType, warnings }: ParseSuccess, formats: "all" | "cell" = "cell"): string {
  if (!warnings?.length || (formats === "cell" && fileType !== "cell")) return ""
  const { warnings: displayed, warningsTruncated } = fileType === "cell"
    ? cellWarnings(warnings)
    : { warnings, warningsTruncated: false }
  const text = displayed.length ? `\n⚠️ 경고:\n${displayed.map(w => `- [p${w.page || "?"}] ${w.message}`).join("\n")}` : ""
  return text + (warningsTruncated ? "\n일부 경고는 응답 크기 상한으로 생략했습니다" : "")
}

/**
 * parse_chunks 응답: 상한 안이면 청크 배열 그대로, 넘거나 offset 을 주면 청크 경계에서 끊은 { total, offset, next_offset, chunks }.
 * 종전엔 JSON 글을 상한에서 그냥 잘라 파싱할 수 없는 JSON 을 냈고 상한 뒤 청크를 받을 길이 없었다. 청크 하나가 상한을 넘으면 그 글을 잘라
 * text_truncated 를 단다
 */
export function chunkPage<T extends { text: string }>(chunks: T[], offset: number | undefined, maxChars = MAX_RESPONSE_CHARS): string {
  // 청크마다 객체 안 배열 자리 크기(들여쓰기 4칸 + 쉼표·줄바꿈, 경로·칸 포함). 전체를 한 번에 글로 만들지 않는다: 청크가 많으면
  // 문자열 상한을 넘어 "Invalid string length" 로 실패했다. 다 합쳐 상한 안일 때만 배열 그대로 낸다
  const sizeOf = (c: T, indent = 4): number => {
    const s = JSON.stringify(c, null, 2)
    return s.length + indent * (s.split("\n").length) + 2
  }
  if (offset === undefined) {
    // 배열 그대로(들여쓰기 2칸)의 길이: "[\n" + 청크마다 (글 + 줄마다 2칸 + ",\n" 또는 "\n]")
    let sum = 2
    for (let k = 0; k < chunks.length && sum <= maxChars; k++) sum += sizeOf(chunks[k], 2)
    if (sum <= maxChars) return JSON.stringify(chunks, null, 2)
  }
  const from = Math.min(offset ?? 0, chunks.length)
  const page = (list: unknown[], next?: number) =>
    JSON.stringify({ total: chunks.length, offset: from, ...(next !== undefined ? { next_offset: next } : {}), chunks: list }, null, 2)
  const budget = maxChars - page([], chunks.length).length - 16
  let used = 0, end = from
  while (end < chunks.length) {
    const size = sizeOf(chunks[end])
    if (used + size > budget) break
    used += size
    end++
  }
  if (end === from && from < chunks.length) {
    // 한 청크가 상한보다 크다: 글을 줄여 싣는다. 칸 행렬(includeTableCells)·행별 쪽 범위(rowPages)만으로도 넘으면 그것을 빼고
    // cells_truncated·row_pages_truncated 를 단다
    const c = chunks[from]
    const next = from + 1 < chunks.length ? from + 1 : undefined
    let one: T & Record<string, unknown> = { ...c }
    const table = (c as { table?: { rows: number; cols: number; cells?: unknown; rowPages?: unknown } }).table
    if ((table?.cells || table?.rowPages) && page([one], next).length - maxChars > c.text.length) {
      one = { ...one, table: { rows: table.rows, cols: table.cols }, ...(table.cells ? { cells_truncated: true } : {}), ...(table.rowPages ? { row_pages_truncated: true } : {}) }
    }
    if (page([one], next).length <= maxChars) return page([one], next)
    // 상한 안에 드는 가장 긴 앞부분을 JSON 글 길이로 찾는다. 종전엔 넘친 JSON 길이를 글 길이에서 빼서, 줄바꿈("\n" 두 자)이 많은 청크는 글이 ""였다
    const cut = (n: number) => page([{ ...one, text: c.text.slice(0, cutIndex(c.text, n)), text_truncated: true }], next)
    let fits = 0
    for (let lo = 0, hi = Math.min(c.text.length, maxChars); lo <= hi;) {
      const mid = (lo + hi) >> 1
      if (cut(mid).length <= maxChars) { fits = mid; lo = mid + 1 } else hi = mid - 1
    }
    return cut(fits)
  }
  let out = page(chunks.slice(from, end), end < chunks.length ? end : undefined)
  while (out.length > maxChars && end > from + 1) out = page(chunks.slice(from, --end), end)
  return out
}

export function registerParseTools(mcp: McpServer): void {
  const server = withPasswordHints(mcp)
  // ─── 도구: parse_document ────────────────────────────

  server.tool(
    "parse_document",
    "한국 문서 파일(HWP, HWPX, PDF, XLS/NXL/XLSX, CELL, DOCX, ODT)과 이미지(PNG/JPG/WebP/TIFF/GIF/BMP/AVIF/HEIC/PCX)를 마크다운으로 변환합니다. 파일 경로를 입력하면 포맷을 자동 감지하여 텍스트를 추출합니다. 이미지는 OCR(내장 PP-OCRv5)이 자동 적용되고 표 괘선도 복원됩니다. 견본 서식대로 새 문서를 쓰거나(서식 베끼기) 문구를 고쳐 patch_document 로 넘길 마크다운이면 keep_layout_tables: true 로 읽으세요.",
    {
      file_path: z.string().min(1).describe("파싱할 문서 파일의 절대 경로 (HWP, HWPX, PDF, XLS/NXL/XLSX, CELL, DOCX, ODT, PNG/JPG/WebP/TIFF/GIF/BMP/AVIF/HEIC/PCX)"),
      ocr: z.union([z.boolean(), z.literal("force")]).optional()
        .describe("스캔/이미지 PDF 텍스트 OCR (내장 PP-OCRv5 korean, 첫 사용 시 ~18MB 자동 다운로드). true=텍스트층이 없거나 깨진 페이지만 인식하고 정상 페이지는 그대로 둡니다. \"force\"=텍스트층이 있어도 무시하고 전 페이지 강제 재인식. parse 결과에 NEEDS_OCR 경고가 있으면 이 옵션으로 재시도하세요"),
      remove_header_footer: z.boolean().optional()
        .describe("PDF 머리글/바닥글 자동 제거 (기본 true — false로 끄기, CLI --no-header-footer 대응)"),
      formula_ocr: z.boolean().optional()
        .describe("PDF 수식 OCR 활성화 (MFD+MFR ONNX, 첫 사용 시 모델 ~155MB 자동 다운로드, CLI --formula-ocr 대응)"),
      ocr_rec: z.enum(["handwriting", "auto", "printed"]).optional()
        .describe("OCR 글자 인식 모델 — \"handwriting\": 수기 서류용 한국어 손글씨 rec(첫 사용 시 ~15MB 다운로드). 손글씨 칸이 많은 서식용이며 손으로 쓴 금액·날짜의 쉼표·점과 기호(₩ 〃 % 등)도 읽는다. \"auto\": 기본보다 너그러운 문턱으로 확신도 낮은 손글씨 쪽을 손글씨 rec 로 다시 읽는다(인쇄·손글씨 섞인 묶음용 — 기본도 뚜렷한 손글씨 쪽은 손글씨 rec 로 바꾼다). \"printed\": 기본 rec 만(손글씨 rec 를 받지도 쓰지도 않는다). OCR 이 도는 곳(이미지, PDF 는 ocr: true·\"force\" — ocr 을 빼면 고른 모델이 캐시에 있을 때만 자동 OCR)에 적용 (CLI --ocr-rec 대응)"),
      ocr_det: z.enum(["mobile", "server", "medium"]).optional()
        .describe("OCR 글줄 검출 모델 — \"mobile\"(기본) | \"server\"(첫 사용 시 ~88MB 다운로드) | \"medium\"(PP-OCRv6, 첫 사용 시 ~62MB 다운로드 — 기울임·흐림·스캔 같은 열화 입력용) (CLI --ocr-det 대응)"),
      ocr_det_long_side: z.number().int().min(32).max(4096).optional()
        .describe("OCR 글줄 검출 입력 긴 변 픽셀 (32~4096, 기본 960) — 키우면 작은 글씨를 더 잡고 느려진다 (CLI --ocr-det-long-side 대응)"),
      dedupe_running_headers: z.boolean().optional()
        .describe("HWP5 레이아웃 표 페이지 반복 러닝 헤더 중복 제거 (기본 off — 붙임별 재번호 오삭제 주의, CLI --dedupe-headers 대응)"),
      keep_trailing_empty_cols: z.boolean().optional()
        .describe("표 오른쪽 끝 빈 열(서식 입력란) 보존 (#47, 기본 off: 후행 빈 열 트림, CLI --keep-empty-cols 대응)"),
      keep_empty_paragraphs: z.boolean().optional()
        .describe("빈 문단 보존 — 본문은 빈 paragraph 블록, 표 셀은 빈 줄 (#57, 기본 off, CLI --keep-empty-paragraphs 대응)"),
      include_field_placeholders: z.boolean().optional()
        .describe("미기입 누름틀 안내문도 출력 — 빈 서식 문서의 칸 용도 보존 (#92, 기본 off, CLI --include-field-placeholders 대응)"),
      charts: z.boolean().optional()
        .describe("차트 값은 표로(\"차트: 제목 (종류)\" 캡션), SmartArt 는 목록으로, HWP·HWPX·PPT·PPTX·DOCX 안 엑셀 개체는 시트 표로 (HWP·HWPX·DOCX·PPTX·XLSX·CELL·ODT, 기본 off, CLI --charts 대응)"),
      memos: z.boolean().optional()
        .describe("메모(한글 \"메모 넣기\")를 문서 끝 \"메모\" 절로: 작성자·시각·붙은 글·메모 글 (#180, HWPX·HWP5·DOCX·XLSX·CELL·ODT, 기본 off, CLI --memos 대응). 메모가 있으면 끄더라도 머리 줄에 개수를 알린다"),
      keep_layout_tables: z.boolean().optional()
        .describe("테두리가 안 보이는 틀 표도 원본 표 구조 그대로 (기본 off = 보이는 대로: 틀은 글, 칸으로 조립한 분수는 수식). patch_document 로 되돌릴 편집본은 켜서 뽑는다 (CLI --keep-layout-tables)"),
      html_tables: z.boolean().optional()
        .describe("모든 표를 HTML 로 — 파이프 표도 HTML 표로, 태그마다 한 줄씩 들여써 냄 (기본 off, CLI --html-tables 대응)"),
      table_format: z.enum(["gfm"]).optional()
        .describe("\"gfm\": 모든 표를 HTML 없이 GFM 파이프 표로 — 셀 안 표는 부모 뒤 독립 표로 꺼내고 관계를 <!-- <table id parent_id /> --> 표지로 남김 (RAG 색인용, html_tables 와 함께 못 씀, CLI --table-format 대응)"),
      script_tags: z.boolean().optional()
        .describe("위·아래첨자를 <sup>·<sub> 로 표기(\"10⁴ m²\" 가 \"104 m2\" 로 펴지지 않게) — 기본: HWPX·HWP·DOCX 켬, PDF 끔(논문·수식 PDF 는 true 권장), false 면 모두 평문. CLI --script-tags / --no-script-tags 대응"),
      plain: z.boolean().optional()
        .describe("평문 Markdown — 그림 자리 표시·링크 URL·밑줄/굵게 표기를 빼고 글만 (제목·목록·표 구조는 유지, 기본 off, CLI --plain 대응)"),
      password: z.string().optional()
        .describe("암호로 보호된 문서의 열기 암호 (#59, HWPX·HWP3·HWP5 지원. 파싱이 ENCRYPTED로 실패하면 이 옵션으로 재시도하세요. 한컴 DRM 보호 문서는 해당 없음)"),
      tables: z.boolean().optional()
        .describe("PDF 표 감지 (기본 true — false로 끄기, CLI --no-tables 대응). 테두리 박스를 표로 오인해 읽기 순서가 뒤집히는 문서(2단 시험지 등)에서 자연 읽기순 텍스트만 뽑습니다 (#64)"),
      char_offset: z.number().int().min(0).optional()
        .describe("본문 마크다운을 이 글자 자리부터 (응답이 상한에서 잘렸을 때 안내된 값으로 이어 읽기. 쪽 정보 없는 문서도 끝까지 읽을 수 있음)"),
    },
    async ({ file_path, ocr, remove_header_footer, formula_ocr, ocr_rec, ocr_det, ocr_det_long_side, dedupe_running_headers, keep_trailing_empty_cols, keep_empty_paragraphs, include_field_placeholders, charts, memos, keep_layout_tables, html_tables, table_format, script_tags, plain, password, tables, char_offset }, extra) => heavyTool(extra, async (signal) => {
      try {
        const { buffer, resolved } = await readValidatedFile(file_path, MAX_FILE_SIZE, PARSE_EXTENSIONS)
        const format = detectFormat(buffer)

        if (format === "unknown") {
          return {
            content: [{ type: "text", text: `지원하지 않는 파일 형식입니다: ${file_path}` }],
            isError: true,
          }
        }

        // 이미지는 파일 참조(image_NNN)로 둔다 — MCP 텍스트 응답에 base64 를 인라인해도
        // 모델은 data URI 를 이미지로 해석하지 못하고, 사진 한 장(≈100KB → base64 133KB)
        // 만으로 클라이언트 도구 응답 한도(Claude Code 기본 25k 토큰)를 넘겨 호출 자체가
        // 깨진다(v3.18.0 회귀). 자체 완결형 마크다운이 필요하면 CLI `--inline-images`.
        // filePath 전달 — 배포용 HWP의 COM fallback에 필요 (CLI와 동일)
        const result = await parse(buffer, {
          filePath: resolved,
          ...(ocr !== undefined ? { ocr } : {}),
          ...(remove_header_footer !== undefined ? { removeHeaderFooter: remove_header_footer } : {}),
          ...(formula_ocr ? { formulaOcr: true } : {}),
          // 모델은 프리셋 이름만 — 로컬 ONNX 파일({path, sha256})은 CLI·라이브러리에서
          ...(ocr_rec ? { ocrRec: ocr_rec } : {}),
          ...(ocr_det ? { ocrDet: ocr_det } : {}),
          ...(ocr_det_long_side !== undefined ? { ocrDetLongSide: ocr_det_long_side } : {}),
          ...(dedupe_running_headers ? { dedupeRunningHeaders: true } : {}),
          ...(keep_trailing_empty_cols ? { keepTrailingEmptyCols: true } : {}),
          ...(keep_empty_paragraphs ? { keepEmptyParagraphs: true } : {}),
          ...(include_field_placeholders ? { includeFieldPlaceholders: true } : {}),
          ...(charts ? { charts: true } : {}),
          ...(memos ? { memos: true } : {}),
          ...(plain ? { plain: true } : {}),
          ...(script_tags !== undefined ? { scriptTags: script_tags } : {}),
          ...(html_tables ? { htmlTables: true } : {}),
          ...(table_format ? { tableFormat: table_format } : {}),
          ...(keep_layout_tables ? { layoutTables: "keep" as const } : {}),
          ...(password ? { password } : {}),
          ...(tables === false ? { tables: false } : {}),
          signal,
        })

        if (!result.success) {
          return {
            content: [{ type: "text", text: `파싱 실패 (${result.fileType}): ${result.error}` }],
            isError: true,
          }
        }

        const from = Math.min(char_offset ?? 0, result.markdown.length)
        const markdown = from ? result.markdown.slice(from) : result.markdown

        const meta = [
          `포맷: ${result.fileType.toUpperCase()}`,
          result.pageCount ? `페이지: ${result.pageCount}` : null,
          result.metadata?.title ? `제목: ${result.metadata.title}` : null,
          result.metadata?.author ? `작성자: ${result.metadata.author}` : null,
          result.memos?.length ? `메모: ${result.memos.length}개${memos ? "" : " (memos: true 로 끝에 모아 보기)"}` : null,
          result.isImageBased
            ? (result.warnings?.some(w => w.code === "OCR_APPLIED") ? "이미지 기반 PDF (OCR 적용)"
              // ocr 을 켜고 불렀는데 못 읽었으면 다시 켜 보라는 안내 대신 경고의 사유를 보게 한다
              : ocr ? "이미지 기반 PDF (OCR 을 켰지만 읽지 못함: 아래 경고의 사유 참고)"
              : "이미지 기반 PDF (텍스트 추출 불가, ocr: true 로 재시도 가능)")
            : null,
        ].filter(Boolean).join(" | ")

        // outline/warnings 부가 정보 추가
        const parts: string[] = [`[${meta}]`]

        if (result.outline && result.outline.length > 0) {
          const outlineText = result.outline.map(o => `${"  ".repeat(o.level - 1)}- ${o.text}`).join("\n")
          parts.push(`\n📑 문서 구조:\n${outlineText}`)
        }

        parts.push(warningText(result, "all"))

        if (from) parts.push(`\n(본문 ${from.toLocaleString()}자 다음부터)`)
        parts.push(`\n\n`)
        const head = parts.join("").length
        parts.push(markdown)

        return {
          content: [{ type: "text", text: capResponseText(parts.join(""), undefined, { from, head }) }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `오류: ${describeError(err)}` }],
          isError: true,
        }
      }
    })
  )

  // ─── 도구: detect_format ─────────────────────────────

  server.tool(
    "detect_format",
    "파일의 포맷을 매직 바이트와 컨테이너 내부 구조로 감지합니다 (hwpx, hwp, hwp3, hwpml, pdf, xls, xlsx, cell, docx, pptx, ppt, odt, image, unknown).",
    {
      file_path: z.string().min(1).describe("감지할 파일의 절대 경로"),
    },
    async ({ file_path }) => {
      try {
        const resolved = safePath(file_path, PARSE_EXTENSIONS)
        let format: string = detectFormatFromHeader(resolved)
        // 크기 상한은 parse_document와 동일(500MB) — 50MB 초과 ZIP 감지 실패 방지
        if (format === "hwpx") {
          const { buffer } = await readValidatedFile(file_path, MAX_FILE_SIZE, PARSE_EXTENSIONS)
          format = await detectZipFormat(buffer)
        } else if (format === "hwp") {
          // OLE2 도 동일하게 세분화 — .xls(Excel 97-2003)를 'hwp'로 보고하던 누락 (parse()와 판정 일치)
          const { buffer } = await readValidatedFile(file_path, MAX_FILE_SIZE, PARSE_EXTENSIONS)
          const ole2Format = inspectOle2Format(buffer)
          // HWP·XLS·CELL·PPT 스트림 없는 OLE2(.doc 등)는 "hwp" 대신 지원하지 않는 형식이라고 알린다
          if (ole2Format === "hwp" || ole2Format === "xls" || ole2Format === "cell" || ole2Format === "ppt") format = ole2Format
          else format = UNSUPPORTED_OLE2_LABEL[ole2Format] ?? format
        }
        return {
          content: [{ type: "text", text: `${file_path}: ${format}` }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `오류: ${describeError(err)}` }],
          isError: true,
        }
      }
    }
  )

  // ─── 도구: parse_metadata ────────────────────────────

  server.tool(
    "parse_metadata",
    "문서의 메타데이터(제목, 작성자, 날짜 등)를 추출합니다. 일부 포맷은 본문도 읽어야 합니다.",
    {
      file_path: z.string().min(1).describe("메타데이터를 추출할 문서 파일의 절대 경로"),
    },
    async ({ file_path }, extra) => heavyTool(extra, async (signal) => {
      try {
        const resolved = safePath(file_path, PARSE_EXTENSIONS)
        const format = detectFormatFromHeader(resolved)

        if (format === "unknown") {
          return {
            content: [{ type: "text", text: `지원하지 않는 파일 형식입니다: ${file_path}` }],
            isError: true,
          }
        }

        // metadata 전용 크기 제한 (50MB)
        const { buffer } = await readValidatedFile(file_path, MAX_METADATA_FILE_SIZE, PARSE_EXTENSIONS)

        let metadata
        let warnings: ParseWarning[] | undefined
        let effectiveFormat: ReturnType<typeof detectFormat> = format
        if (format === "hwpx") {
          const zipFormat = await inspectZipFormat(buffer)
          if (zipFormat !== "unknown") effectiveFormat = zipFormat === "unsupported-odf" || zipFormat === "unsupported-ooxml" ? "unknown" : zipFormat
        } else if (format === "hwp") {
          const ole2Format = inspectOle2Format(buffer)
          if (ole2Format === "xls" || ole2Format === "cell" || ole2Format === "ppt") effectiveFormat = ole2Format
        }
        switch (effectiveFormat) {
          case "hwp":
            metadata = extractHwp5MetadataOnly(Buffer.from(buffer))
            break
          case "hwpx":
            metadata = await extractHwpxMetadataOnly(buffer)
            break
          case "pdf":
            try {
              const { extractPdfMetadataOnly } = await import("../pdf/parser.js")
              metadata = await extractPdfMetadataOnly(buffer)
            } catch {
              metadata = undefined // 열 수 없는 PDF 는 metadata 생략
            }
            break
          case "odt": {
            const result = await parse(buffer, { signal })
            if (!result.success) {
              return { content: [{ type: "text", text: `파싱 실패 (odt): ${result.error}` }], isError: true }
            }
            metadata = result.metadata
            break
          }
          case "cell": {
            const { extractCellMetadataOnly } = await import("../cell/parser.js")
            const cell = await extractCellMetadataOnly(buffer)
            metadata = cell.metadata
            warnings = cell.warnings
            break
          }
          case "hwp3":
          case "hwpml":
          case "xls":
          case "xlsx":
          case "docx":
          case "pptx":
          case "ppt": {
            // 전용 metadata 추출기가 없는 포맷은 전체 파싱 후 metadata 반환
            const result = await parse(buffer, { signal })
            metadata = result.success ? result.metadata : undefined
            break
          }
          default:
            // image 등 — 헤더성 메타데이터 없음. 무음 undefined 대신 포맷만 정직하게 반환.
            metadata = undefined
            break
        }

        return {
          content: [{ type: "text", text: JSON.stringify({ format: effectiveFormat, ...metadata, ...(warnings?.length ? { warnings } : {}) }, null, 2) }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `오류: ${describeError(err)}` }],
          isError: true,
        }
      }
    })
  )

  // ─── 도구: parse_pages ──────────────────────────────

  server.tool(
    "parse_pages",
    "문서의 특정 페이지 범위만 파싱합니다. PDF와 한컴 저장본 HWP/HWPX는 실제 페이지 기준(metadata.pageMode=layout), 조판 캐시가 없는 생성 파일은 줄을 다시 짜서 센 쪽(pageMode=reflow)이고, reflow_pages=false 면 섹션 단위 근사(pageMode=section)입니다. XLS·NXL·XLSX·CELL은 시트 번호를 사용합니다.",
    {
      file_path: z.string().min(1).describe("파싱할 문서 파일의 절대 경로"),
      pages: z.string().min(1).describe("페이지 범위 (예: '1-3', '1,3,5-7')"),
      ocr: z.boolean().optional().describe("이미지 글자 인식 여부. false면 모델을 내려받지 않습니다."),
      reflow_pages: z.boolean().optional()
        .describe("조판 캐시가 없는 HWP·HWPX 구역을 렌더러로 줄을 다시 짜서 실제 쪽에 가깝게 셉니다(pageMode=reflow, 기본 켬, 글 40만 자나 문단·표 칸 50,000개를 넘는 문서는 true 를 줄 때만 다시 짬, false 면 섹션 근사 pageMode=section, CLI --no-reflow-pages 대응). 쪽 번호는 kordoc 조판 추정이라 한글에서 연 쪽과 다를 수 있습니다"),
    },
    async ({ file_path, pages, ocr, reflow_pages }, extra) => heavyTool(extra, async (signal) => {
      try {
        const resolved = safePath(file_path, PARSE_EXTENSIONS)
        const { buffer } = await readValidatedFile(file_path, MAX_FILE_SIZE, PARSE_EXTENSIONS)
        const format = detectFormat(buffer)

        if (format === "unknown") {
          return {
            content: [{ type: "text", text: `지원하지 않는 파일 형식입니다: ${file_path}` }],
            isError: true,
          }
        }

        // filePath 전달 — 배포용 HWP의 COM fallback에 필요 (parse_document·parse_chunks와 동일)
        const result = await parse(buffer, { pages, filePath: resolved, signal, ...(ocr !== undefined ? { ocr } : {}), ...(reflow_pages !== undefined ? { reflowPages: reflow_pages } : {}) })

        if (!result.success) {
          return {
            content: [{ type: "text", text: `파싱 실패 (${result.fileType}): ${result.error}` }],
            isError: true,
          }
        }

        // 쪽 나눔 정보가 없는 문서(Word 밖에서 만든 DOCX 등)는 범위를 적용하지 못하고 전체를 돌려준다: 그 사실과 이어 읽는 길을 알린다
        const unpaged = !result.pageCount && result.warnings?.some(w => w.code === "PAGE_BOUNDARY_APPROXIMATE")
        const meta = [
          `포맷: ${result.fileType.toUpperCase()}`,
          `범위: ${pages}`,
          result.pageCount ? `페이지: ${result.pageCount}` : null,
          result.metadata?.pageMode === "section" ? "기준: 섹션 근사" : null,
          result.metadata?.pageMode === "reflow" ? "기준: 줄을 다시 짜서 센 쪽(근사)" : null,
          unpaged ? "쪽 정보 없음: 범위를 적용하지 못해 문서 전체 (길면 parse_document 의 char_offset 로 나눠 읽기)" : null,
        ].filter(Boolean).join(" | ")

        const warnings = warningText(result)
        const head = `[${meta}]${warnings}\n\n`
        return {
          content: [{ type: "text", text: capResponseText(head + result.markdown, undefined, unpaged ? { from: 0, head: head.length } : undefined) }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `오류: ${describeError(err)}` }],
          isError: true,
        }
      }
    })
  )

  // ─── 도구: parse_table ──────────────────────────────

  server.tool(
    "parse_table",
    "문서에서 N번째 테이블만 추출합니다 (0-based index). 테이블이 없거나 인덱스 범위를 초과하면 오류를 반환합니다.",
    {
      file_path: z.string().min(1).describe("파싱할 문서 파일의 절대 경로"),
      table_index: z.number().int().min(0).describe("추출할 테이블 인덱스 (0부터 시작)"),
    },
    async ({ file_path, table_index }, extra) => heavyTool(extra, async (signal) => {
      try {
        const { buffer } = await readValidatedFile(file_path, MAX_FILE_SIZE, PARSE_EXTENSIONS)
        const format = detectFormat(buffer)

        if (format === "unknown") {
          return {
            content: [{ type: "text", text: `지원하지 않는 파일 형식입니다: ${file_path}` }],
            isError: true,
          }
        }

        // 표 글만 내니 줄을 다시 짜 쪽을 세지 않는다(reflowPages 기본값의 렌더 시간·메모리를 쓰지 않게)
        const result = await parse(buffer, { signal, reflowPages: false })

        if (!result.success) {
          return {
            content: [{ type: "text", text: `파싱 실패 (${result.fileType}): ${result.error}` }],
            isError: true,
          }
        }

        const warnings = warningText(result)
        const tableBlocks = flattenStructuredListItems(result.blocks).filter(b => b.type === "table" && b.table)
        if (tableBlocks.length === 0) {
          return {
            content: [{ type: "text", text: `문서에 테이블이 없습니다.${warnings}` }],
            isError: true,
          }
        }

        if (table_index >= tableBlocks.length) {
          return {
            content: [{ type: "text", text: `테이블 인덱스 초과: ${table_index} (총 ${tableBlocks.length}개 테이블)${warnings}` }],
            isError: true,
          }
        }

        const tableBlock = tableBlocks[table_index]
        const tableMarkdown = blocksToMarkdown([tableBlock])

        return {
          content: [{ type: "text", text: capResponseText(`[테이블 #${table_index} / 총 ${tableBlocks.length}개]${warnings}\n\n${tableMarkdown}`) }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `오류: ${describeError(err)}` }],
          isError: true,
        }
      }
    })
  )

  // ─── 도구: compare_documents ─────────────────────────

  server.tool(
    "compare_documents",
    "두 한국 문서 파일을 비교하여 추가/삭제/변경된 블록을 표시합니다(변경은 이후 글 아래 이전 글, 표는 바뀐 칸마다 이전 → 이후). 신구대조표 생성에 활용됩니다. 크로스 포맷(HWP↔HWPX) 비교 가능.",
    {
      file_path_a: z.string().min(1).describe("비교 원본 문서의 절대 경로"),
      file_path_b: z.string().min(1).describe("비교 대상 문서의 절대 경로"),
    },
    async ({ file_path_a, file_path_b }, extra) => heavyTool(extra, async () => {
      try {
        const { buffer: bufA } = await readValidatedFile(file_path_a, MAX_FILE_SIZE, READ_DOCUMENT_EXTENSIONS)
        const { buffer: bufB } = await readValidatedFile(file_path_b, MAX_FILE_SIZE, READ_DOCUMENT_EXTENSIONS)

        const result = await compare(bufA, bufB)
        const { stats, diffs } = result

        const textOf = (block: IRBlock | undefined): string => block?.type === "list" && block.listMarker !== undefined
          ? blocksToMarkdown([block]).replace(/\s+/g, " ")
          : block?.text || (block?.table ? "[테이블]" : "")
        /** withSame 이 아니면 같은 블록 줄을 뺀다 */
        const report = (withSame: boolean): string => {
          const lines = [
            `## 문서 비교 결과`,
            `추가: ${stats.added} | 삭제: ${stats.removed} | 변경: ${stats.modified} | 동일: ${stats.unchanged}`,
            ...(withSame ? [] : [`(응답 상한을 넘어 같은 블록 ${stats.unchanged.toLocaleString()}개는 줄에서 뺐습니다)`]),
            "",
          ]
          for (const d of diffs) {
            if (d.type === "modified") {
              // 신구대조에는 이전 글과 바뀐 자리가 있어야 한다. 종전엔 이후 글의 앞 200자만 냈다
              const [before, after] = changedExcerpts(textOf(d.before).replace(/\s+/g, " "), textOf(d.after).replace(/\s+/g, " "), 200)
              lines.push(`~ ${after}${d.similarity !== undefined ? ` (${Math.min(99, Math.round(d.similarity * 100))}%)` : ""}`)
              const cells = d.cellDiffs ? cellChangeLines(d.cellDiffs) : []
              if (before !== after) lines.push(`  이전: ${before}`)
              else if (!cells.length) lines.push("  (글은 같고 단계·링크·각주·강조·합친 칸 같은 꾸밈이 바뀜)")
              lines.push(...cells.map(line => `  ${line}`))
            } else if (withSame || d.type !== "unchanged") {
              const text = textOf(d.after ?? d.before)
              lines.push(`${d.type === "added" ? "+" : d.type === "removed" ? "-" : " "} ${text.slice(0, cutIndex(text, 200))}${d.similarity !== undefined ? ` (${(d.similarity * 100).toFixed(0)}%)` : ""}`)
            }
          }
          return lines.join("\n")
        }
        const full = report(true)

        return {
          content: [{ type: "text", text: full.length <= MAX_RESPONSE_CHARS ? full : capResponseText(report(false), undefined, "문서를 나눠 비교하거나 CLI kordoc compare --json 으로 전부 받으세요") }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `오류: ${describeError(err)}` }],
          isError: true,
        }
      }
    })
  )

  // ─── 도구: parse_chunks ──────────────────────────────

  server.tool(
    "parse_chunks",
    "문서를 RAG용 구조 청크 JSON으로 파싱합니다. 헤딩·개조식 위계(□○- / 1.·가.·1))가 breadcrumb 경로로 보존되고 표는 독립 청크로 나옵니다. 임베딩·인덱싱 전처리용. 자르기(토큰 상한·오버랩)는 소비자 몫입니다. 응답이 200,000자를 넘거나 chunk_offset 을 주면 청크 경계에서 끊은 { total, offset, next_offset, chunks } 객체로 답합니다: next_offset 을 chunk_offset 에 넣어 이어 받으세요. 청크 하나가 상한보다 크면 앞부분만 싣고 text_truncated 를 답니다(제목 없는 긴 문서): granularity: \"block\" 으로 나눠 받으세요.",
    {
      file_path: z.string().min(1).describe("대상 문서의 절대 경로 (HWP/HWPX/PDF/XLS/NXL/XLSX/CELL/DOCX/ODT)"),
      granularity: z.enum(["section", "block"]).default("section").describe("section=같은 breadcrumb 아래 연속 텍스트 병합(기본), block=IRBlock 1개=청크 1개"),
      include_table_cells: z.boolean().default(false).describe("표 청크에 셀 텍스트 2차원 배열(과 합친 칸 merges) 포함 여부"),
      row_pages: z.boolean().optional()
        .describe("표 청크에 행마다 원본 쪽 범위 rowPages({start, end, source}: measured·layout·inferred). 여러 쪽에 걸친 표의 행을 쪽과 함께 인용할 때 (#373, PDF·조판 쪽 HWP·HWPX, 기본 off, CLI --row-pages 대응). 청크 하나가 응답 상한을 넘으면 rowPages 를 빼고 row_pages_truncated 를 단다"),
      reflow_pages: z.boolean().optional()
        .describe("조판 캐시가 없는 HWP·HWPX 구역을 렌더러로 줄을 다시 짜서 청크 pageNumber 를 실제 쪽에 가깝게 셉니다(기본 켬, 글 40만 자나 문단·표 칸 50,000개를 넘는 문서는 true 를 줄 때만 다시 짬, false 면 섹션 근사, CLI --no-reflow-pages 대응)"),
      chunk_offset: z.number().int().min(0).optional().describe("이 순번(0부터) 청크부터 답합니다. 앞 응답의 next_offset 을 넣어 이어 받기"),
    },
    async ({ file_path, granularity, include_table_cells, row_pages, reflow_pages, chunk_offset }, extra) => heavyTool(extra, async (signal) => {
      try {
        const { buffer, resolved } = await readValidatedFile(file_path, MAX_FILE_SIZE, PARSE_EXTENSIONS)
        const parsed = await parse(buffer, { filePath: resolved, ...(row_pages ? { rowPages: true } : {}), ...(reflow_pages !== undefined ? { reflowPages: reflow_pages } : {}), signal })
        if (!parsed.success) {
          return { content: [{ type: "text", text: `파싱 실패: ${parsed.error}` }], isError: true }
        }
        const { blocksToChunks } = await import("../chunks.js")
        const chunks = blocksToChunks(parsed.blocks, { granularity, includeTableCells: include_table_cells })
        const diagnostics = parsed.fileType === "cell" && parsed.warnings?.length ? cellWarnings(parsed.warnings) : undefined
        const budget = MAX_RESPONSE_CHARS - (diagnostics ? JSON.stringify(diagnostics).length : 0)
        return {
          content: [{ type: "text", text: chunkPage(chunks, chunk_offset, budget) }],
          ...(diagnostics ? { structuredContent: diagnostics } : {}),
        }
      } catch (err) {
        return { content: [{ type: "text", text: `청크 파싱 실패: ${describeError(err)}` }], isError: true }
      }
    }),
  )
}
