/** kordoc MCP 도구 — 서식·편집 — parse_form·fill_form·place_seal·add_memo·patch_document·redact_document */

import { z } from "zod"
import { mkdir, stat, realpath } from "fs/promises"
import { decodeText, readInputFile } from "../shared/input-file.js"
import { extname, dirname, join, resolve, basename } from "path"
import { parse, detectFormat, detectZipFormat, detectOle2Format, blocksToMarkdown, extractFormFields, extractFormSchema, extractClickHereFields, fillFormFields, markdownToHwpx, fillHwpx, patchHwpx, patchHwp, BUILTIN_TEMPLATES, resolveBuiltinTemplate, readBuiltinTemplate } from "../index.js"
import { fillWithUniqueGuard, normalizeLabel, type FillInput, type FillValue } from "../form/match.js"
import { readRoster, fillRoster } from "../form/batch.js"
import { MAX_SEAL_MM, MAX_SHIFT_MM } from "../form/seal.js"
import { KordocError, cutIndex } from "../utils.js"
import type { PatchSkip } from "../types.js"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { assertWithinRoot } from "../shared/offline.js"
import { patchImageLoader } from "../shared/generate-images.js"
import { IMAGE_EXTENSIONS, FIELDS_FILE_EXTENSIONS, safePath, safeOutputPath, writeOutputFile, describeError, capResponseText, MAX_RESPONSE_CHARS, readValidatedFile, isSameFile, assertNotInput, SAME_AS_INPUT, withPasswordHints, assertNotLockedHwpx } from "./shared.js"
import { heavyTool } from "./limits.js"
import { jsonPage } from "./json-page.js"

/** fields + formats 를 FillInput 맵으로 결합 (formats의 라벨은 fields와 동일 표기 기준) */
export function buildFillInputs(fields: Record<string, FillValue>, formats?: Record<string, string>): Record<string, FillInput> {
  const out: Record<string, FillInput> = {}
  for (const [k, v] of Object.entries(fields)) {
    const format = formats?.[k]
    out[k] = format ? { value: v, format } : v
  }
  return out
}

/** fill_form fields_file — {라벨: 값 | 값[]} JSON. 개인정보가 담기므로 값은 오류 문구에도 싣지 않는다 */
async function readFieldsFile(path: string): Promise<{ fields: Record<string, FillValue>; resolved: string }> {
  const { buffer, resolved } = await readValidatedFile(path, 10 * 1024 * 1024, FIELDS_FILE_EXTENSIONS)
  let data: unknown
  try {
    data = JSON.parse(decodeText(new Uint8Array(buffer)))
  } catch {
    throw new KordocError("fields_file 이 올바른 JSON 이 아닙니다")
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new KordocError("fields_file 은 {라벨: 값} JSON 객체여야 합니다")
  for (const [label, value] of Object.entries(data)) {
    if (typeof value !== "string" && !(Array.isArray(value) && value.every(v => typeof v === "string"))) {
      throw new KordocError(`fields_file 의 "${label}" 값은 문자열 또는 문자열 배열이어야 합니다`)
    }
  }
  return { fields: data as Record<string, FillValue>, resolved }
}

/**
 * hwpx-preserve 채우기 입력 — HWPX 는 잠금 확인만, HWP 5.x 는 서식 그대로 HWPX 로 바꾼다(누름틀·표 칸이 그대로 옮겨진다).
 * ZIP 은 내부 구조로 세분화한 포맷을 보고한다 — PPTX 를 "hwpx" 로 안내하던 오해 방지 (#80).
 * 다른 포맷으로 확인될 때만 거부하고, 판별 불가(손상 ZIP 등)는 종전대로 HWPX 로 시도
 */
async function toPreserveHwpx(buffer: ArrayBuffer): Promise<{ buffer: ArrayBuffer; fromHwp: boolean; convertWarnings: string[] } | { error: string }> {
  let format: string = detectFormat(buffer)
  if (format === "hwpx") { const z = await detectZipFormat(buffer); if (z !== "unknown") format = z }
  else if (format === "hwp") { const o = detectOle2Format(buffer); if (o !== "unknown") format = o }
  if (format === "hwp") {
    try {
      const { hwpToHwpxWithWarnings } = await import("../hwp5/to-hwpx/index.js")
      const conv = await hwpToHwpxWithWarnings(new Uint8Array(buffer))
      const hwpx = conv.data
      return { buffer: hwpx.buffer.slice(hwpx.byteOffset, hwpx.byteOffset + hwpx.byteLength) as ArrayBuffer, fromHwp: true, convertWarnings: conv.warnings.map(w => w.message) }
    } catch (err) {
      return { error: `HWP 서식을 HWPX 로 바꾸지 못해 원본 서식 채우기를 할 수 없습니다 (${describeError(err)}). hwpx 또는 markdown을 사용하세요.` }
    }
  }
  if (format !== "hwpx") return { error: `hwpx-preserve는 HWPX·HWP 5.x 파일만 지원합니다 (감지된 포맷: ${format}). hwpx 또는 markdown을 사용하세요.` }
  await assertNotLockedHwpx(buffer)
  return { buffer, fromHwp: false, convertWarnings: [] }
}

/** 명단 파일(rows_file) 허용 확장자 */
const ROSTER_EXTENSIONS = new Set([".xlsx", ".xls", ".csv"])

type ToolReply = { content: Array<{ type: "text"; text: string }>; isError?: boolean }
const fail = (text: string): ToolReply => ({ content: [{ type: "text", text }], isError: true })

/**
 * fill_form rows_file: 명단 한 줄마다 서식을 채워 output_dir 에 사람마다 HWPX 하나씩. 응답에는 값을 싣지 않고 열마다 채운 사람 수,
 * 서식에서 칸을 못 찾은 열, 칸을 하나도 못 채운 줄 번호만 알린다(명단은 개인정보)
 */
async function fillRosterTool(a: {
  file_path?: string; template?: string; rows_file: string; output_dir?: string; file_name?: string
  formats?: Record<string, string>; output_format: string; others: boolean
}, signal: AbortSignal): Promise<ToolReply> {
  if (a.others) return fail("rows_file 은 fields·fields_file·output_path 와 같이 쓸 수 없습니다 (명단이 값, output_dir 이 저장 폴더)")
  if (!a.output_dir) return fail("rows_file 을 쓰면 output_dir(결과를 저장할 폴더)을 지정해주세요")
  if (a.output_format !== "hwpx-preserve") return fail("rows_file 은 output_format hwpx-preserve(원본 서식 보존)만 지원합니다")
  if (a.file_path && a.template) return fail("file_path 와 template 중 하나만 지정해주세요")
  let buffer: ArrayBuffer
  let formPath: string | undefined
  if (a.template) {
    const t = resolveBuiltinTemplate(a.template)
    if (!t) return fail(`알 수 없는 내장 템플릿: ${a.template}`)
    buffer = readBuiltinTemplate(t)
  } else if (a.file_path) {
    const got = await readValidatedFile(a.file_path)
    buffer = got.buffer; formPath = got.resolved
  } else return fail("file_path 또는 template 중 하나를 지정해주세요")
  const rosterFile = await readValidatedFile(a.rows_file, 50 * 1024 * 1024, ROSTER_EXTENSIONS)
  const roster = await readRoster(rosterFile.buffer, extname(rosterFile.resolved))
  const pre = await toPreserveHwpx(buffer)
  if ("error" in pre) return fail(pre.error)

  const dir = resolve(a.output_dir)
  // 폴더를 만들기 전에 허용 작업 폴더 안인지 본다(밖에 빈 폴더를 남기지 않게). 아직 없는 폴더는 있는 상위 폴더의 실제 경로로(맥 /var → /private/var)
  let base = dir, rest = ""
  for (;;) {
    try { base = await realpath(base); break } catch { const up = dirname(base); if (up === base) break; rest = join(basename(base), rest); base = up }
  }
  assertWithinRoot(join(base, rest))
  await mkdir(dir, { recursive: true })
  const outs = new Set<string>()
  const colFilled = new Map<string, number>()
  const unmatchedCols = new Set<string>()
  const emptyRows: number[] = []
  const warnSet = new Set<string>()
  await fillRoster(pre.buffer, roster, { formats: a.formats, fileName: a.file_name, signal }, async ({ name, result }, i) => {
    const out = safeOutputPath(join(dir, `${name}.hwpx`), new Set([".hwpx"]))
    for (const src of [formPath, rosterFile.resolved]) if (src && await isSameFile(out, src)) throw new KordocError(SAME_AS_INPUT)
    await writeOutputFile(out, Buffer.from(result.buffer))
    outs.add(out)
    const keys = new Set(result.filled.map(f => f.key))
    for (const k of keys) if (k !== undefined) colFilled.set(k, (colFilled.get(k) ?? 0) + 1)
    for (const u of result.unmatched) unmatchedCols.add(u)
    if (result.filled.length === 0) emptyRows.push(i + 2) // 엑셀 행 번호(1행이 열 이름)
    for (const w of [...pre.convertWarnings, ...result.warnings ?? []]) warnSet.add(w.replace(/(?<=[ (])글 ".*"(?=\)는 )/s, "글 [가림]"))
  })
  const cols = roster.columns.filter(Boolean)
  const lines = [
    `명단 ${roster.rows.length}줄 → HWPX ${outs.size}개 저장 (원본 서식 유지${pre.fromHwp ? ", HWP 를 HWPX 로 바꿔 채움" : ""}): ${dir}`,
    `열마다 채운 사람 수: ${cols.map(c => `${c} ${colFilled.get(normalizeLabel(c)) ?? 0}/${roster.rows.length}`).join(", ")}`,
    unmatchedCols.size > 0 ? `서식에서 칸을 찾지 못한 열: ${[...unmatchedCols].join(", ")} (parse_form 으로 칸 이름을 보고 명단 열 이름을 그대로 맞추세요)` : null,
    emptyRows.length > 0 ? `한 칸도 채우지 못한 줄(엑셀 행 번호): ${emptyRows.slice(0, 20).join(", ")}${emptyRows.length > 20 ? " …" : ""}` : null,
    ...[...warnSet].slice(0, 10).map(w => `⚠️ ${w}`),
  ].filter(Boolean)
  return { content: [{ type: "text", text: lines.join("\n") }] }
}

/**
 * patch_document 응답 글: 앞줄, 미적용 목록과 그 차례의 사유 코드, 뒷줄(경고·대체본). 응답 상한을 넘으면 목록만 줄인다.
 * 종전엔 전체를 앞에서부터 잘라, 미적용이 많은 HWP 는 사유 코드·경고·대체본 경로가 빠졌다(미적용 7,498건: 837,941자)
 */
export function patchReply(a: { head: string[]; skipped: PatchSkip[]; tail: string[] }): string {
  const total = a.skipped.length
  for (let shown = total; ; shown = Math.floor(shown / 2)) {
    const list = a.skipped.slice(0, shown)
    const text = [
      ...a.head,
      ...(total > 0 ? [
        `미적용·부분 적용 ${total}건:\n` + list.map(s => `  - ${s.partial ? "(부분 적용) " : ""}${s.reason}${s.after ?? s.before ? ` — ${s.after ?? s.before}` : ""}`).join("\n")
          + (shown < total ? `\n  … 외 ${(total - shown).toLocaleString()}건 (전부는 CLI kordoc patch --json)` : ""),
        // 안정된 사유 코드(PATCH_SKIP_CODES)는 따로 한 줄에, 위 줄과 같은 차례로: 종전 글 줄은 그대로 두어 줄을 맞대어 읽던 쪽이 깨지지 않고,
        // 문장은 다듬을 수 있어 받는 쪽은 코드로 가른다
        `사유 코드(위 차례): ${list.map(s => s.reasonCode).join(", ")}`,
      ] : []),
      ...a.tail,
    ].join("\n")
    if (text.length <= MAX_RESPONSE_CHARS || shown === 0) return capResponseText(text)
  }
}

/** 같은 파일인가 — 경로가 같거나(정규화 후) 대소문자 무시 파일시스템·하드링크로 같은 inode */
export function registerFormTools(mcp: McpServer): void {
  const server = withPasswordHints(mcp)
  // ─── 도구: parse_form ───────────────────────────────

  server.tool(
    "parse_form",
    "한국 서식 문서에서 레이블-값 쌍을 구조화된 JSON으로 추출합니다. 양식/서식 문서에 최적화. 응답이 200,000자를 넘거나 field_offset 을 주면 필드 경계에서 끊은 { total, offset, next_offset, confidence, fields } 로 답합니다: next_offset 을 field_offset 에 넣어 이어 받으세요.",
    {
      file_path: z.string().min(1).describe("서식 문서 파일의 절대 경로"),
      field_offset: z.number().int().min(0).optional().describe("이 순번(0부터) 필드부터 답합니다. 앞 응답의 next_offset 을 넣어 이어 받기"),
    },
    async ({ file_path, field_offset }, extra) => heavyTool(extra, async (signal) => {
      try {
        const { buffer } = await readValidatedFile(file_path)
        // 서식 입력란(빈 후행 열)이 필드로 잡히도록 보존 (#47)
        const result = await parse(buffer, { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false, signal })

        if (!result.success) {
          return {
            content: [{ type: "text", text: `파싱 실패: ${result.error}` }],
            isError: true,
          }
        }

        // extractFormSchema 는 extractFormFields 의 필드에 빈 인라인 라벨("성명:")을 보충한다.
        // 기존 응답 스키마({ confidence, fields: { label, value, row, col }[] })를 유지하며 누름틀도 CLI --dry-run 과 같이 싣는다.
        const schema = extractFormSchema(result.blocks)
        const fields = schema.fields.map(({ label, value, row, col }) => ({ label, value, row, col }))
        let clickHereFields: Awaited<ReturnType<typeof extractClickHereFields>> = []
        try {
          const pre = await toPreserveHwpx(buffer)
          if (!("error" in pre)) clickHereFields = await extractClickHereFields(pre.buffer)
        } catch {
          // 비-HWPX 또는 잠금/손상 파일은 누름틀 추출 생략
        }
        const form = clickHereFields.length > 0
          ? { fields, confidence: schema.confidence, clickHereFields }
          : { fields, confidence: schema.confidence }
        const rest = clickHereFields.length > 0
          ? { confidence: schema.confidence, clickHereFields }
          : { confidence: schema.confidence }
        return {
          content: [{ type: "text", text: jsonPage(
            JSON.stringify(form, null, 2), "fields", form.fields, rest, field_offset,
            (f, keep) => ({ ...f, value: f.value.slice(0, cutIndex(f.value, Math.floor(f.value.length * keep))), value_truncated: true }), MAX_RESPONSE_CHARS) }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `오류: ${describeError(err)}` }],
          isError: true,
        }
      }
    })
  )

  /** 매칭 실패가 있으면 다음 행동 안내 — "매칭 실패"만 받은 에이전트가 칸을 비우거나 체크리스트로 미루지 않게 */
  const unmatchedHint = (unmatched: string[], warned: boolean): string => unmatched.length === 0 ? ""
    : `\n매칭 실패 항목은 비워 두지 말고 채우세요: ${warned ? "아래 ⚠️ 에 이유가 적힌 항목은 그 이유대로 고치고, 나머지는 " : ""}parse_form 으로 서식의 칸 이름을 확인해 그 이름 그대로 다시 fill_form 하거나, `
      + "parse_document(keep_layout_tables: true) 마크다운의 해당 칸에 값을 써서 patch_document 로 넣으세요."

  /**
   * 채우기 경고(값이 덮인 키·덮지 않아 넣지 못한 칸·변환에서 빠진 내용)를 CLI fill 처럼 알린다. 종전엔 버려서, "성 명"(신청인)과
   * "성명"(대리인)이 같은 키로 합쳐져 신청인 칸에 대리인 이름이 들어가도 정상 완료로 답했다.
   * 경고에는 덮지 않은 칸의 글이 30자까지 실린다(form/keep.ts): mask_values 면 그 글을 가린다
   */
  const fillWarnLines = (warnings: string[], mask: boolean): string =>
    warnings.map(w => `\n⚠️ ${mask ? w.replace(/(?<=[ (])글 ".*"(?=\)는 )/s, "글 [가림]") : w}`).join("")

  // ─── 도구: fill_form ───────────────────────────────

  server.tool(
    "fill_form",
    "한국 서식 문서의 빈칸을 채워서 새 문서로 출력합니다. hwpx-preserve를 사용하면 원본 서식(테두리, 폰트, 병합 등)을 100% 유지합니다 — HWP 5.x 서식은 서식 그대로 HWPX 로 바꿔 채워 HWPX 로 냅니다. 누름틀(CLICK_HERE) 필드는 이름으로 정확 매칭되어 우선 채워집니다. file_path 대신 template으로 내장 정부 표준 기안문 서식을 쓸 수 있습니다 — gian(일반기안문, 별지 제1호서식: 행정기관명·수신자·경유·제목·본문·붙임·발신명의·기안자·검토자·결재권자 등 23필드) / gian-simple(간이기안문, 별지 제2호서식: 내부결재용 13필드). 엑셀·CSV 명단으로 사람마다 한 장씩 만들 때는 사람마다 부르지 말고 rows_file + output_dir 로 한 번에 부르세요(명단 한 줄 = 파일 하나).",
    {
      file_path: z.string().min(1).optional().describe("서식 템플릿 문서의 절대 경로 (HWP, HWPX, PDF, XLSX, DOCX). template 사용 시 생략"),
      template: z.enum(["gian", "gian-simple", "일반기안문", "간이기안문"]).optional().describe("내장 정부 표준 서식 이름 — file_path 대신 사용. gian=일반기안문(별지 제1호서식), gian-simple=간이기안문(별지 제2호서식)"),
      fields: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional().describe("채울 필드 맵 (라벨 → 값, 반복 양식은 값 배열). 예: {\"성명\": \"홍길동\", \"전화번호\": \"010-1234-5678\"}, {\"성명\": [\"홍길동\", \"김철수\"]}. 개인정보는 fields_file 로"),
      fields_file: z.string().min(1).optional().describe("채울 필드 JSON 파일의 절대 경로 — fields 대신. {\"성명\": \"홍길동\"} 모양(반복 양식은 값 배열). 값이 도구 인자로 대화에 남지 않고, 응답도 값 대신 글자 수만 낸다(mask_values: false 로 끔)"),
      formats: z.record(z.string(), z.string()).optional().describe("필드별 값 서식 (라벨 → 포맷). 정준값 하나로 서식마다 다른 모양을 채울 때: date:yy.mm.dd / phone:hyphen·dot·digits / rrn:hyphen·masked / mask:###-## / 자유 패턴(yyyy년 m월 d일, ###-####-####)"),
      require_unique: z.boolean().optional().describe("한 키가 서식의 2곳 이상에 매칭되면 채우지 않고 거부 — 반복 라벨 양식에서 남의 블록 오염 방지 (배열 값은 예외)"),
      mask_values: z.boolean().optional().describe("응답에 값 대신 글자수만 표시 — 개인정보 채움 시 값이 대화 로그에 남지 않게 (fields_file 이면 기본 켬)"),
      output_format: z.enum(["markdown", "hwpx", "hwpx-preserve"]).default("hwpx-preserve").describe("출력 포맷: hwpx-preserve (원본 스타일 보존, HWPX·HWP 5.x — HWP 는 서식 그대로 HWPX 로 바꿔 채움), hwpx (새 HWPX 생성), markdown"),
      output_path: z.string().optional().describe("출력 파일 저장 경로 (선택). 지정 시 파일로 저장, 미지정 시 텍스트로 반환"),
      rows_file: z.string().min(1).optional().describe("명단 파일(XLSX·XLS·CSV)의 절대 경로. fields·fields_file·output_path 대신 쓴다. 첫 행은 열 이름(서식 칸 이름과 같게), 그 아래 한 줄이 한 사람. 한 줄마다 서식을 채워 output_dir 에 사람마다 HWPX 하나씩 저장한다. 값은 응답에 싣지 않는다"),
      output_dir: z.string().min(1).optional().describe("rows_file 결과를 저장할 폴더의 절대 경로 (없으면 만든다)"),
      file_name: z.string().min(1).optional().describe("rows_file 결과 파일 이름 틀: {열 이름} 을 그 줄 값으로 바꾼다. 예: \"{성명}_수료증\". 생략하면 성명·이름 열, 없으면 첫 열"),
    },
    async ({ file_path, template, fields: fieldArgs, fields_file, formats, require_unique, mask_values: maskArg, output_format, output_path, rows_file, output_dir, file_name }, extra) => heavyTool(extra, async (signal) => {
      try {
        if (rows_file) return await fillRosterTool({ file_path, template, rows_file, output_dir, file_name, formats, output_format, others: !!(fieldArgs || fields_file || output_path) }, signal)
        if (!fieldArgs === !fields_file) {
          return {
            content: [{ type: "text", text: "fields 또는 fields_file 중 하나만 지정해주세요" }],
            isError: true,
          }
        }
        // 둘 다 주면 종전엔 template 을 쓰고 file_path 를 말없이 버렸다
        if (file_path && template) {
          return { content: [{ type: "text", text: "file_path 와 template 중 하나만 지정해주세요 (서식 파일을 채우려면 file_path, 내장 기안문 서식이면 template)" }], isError: true }
        }
        const fieldsFile = fields_file ? await readFieldsFile(fields_file) : undefined
        const fields = fieldArgs ?? fieldsFile!.fields
        const mask_values = maskArg ?? !!fields_file
        // 출력 경로 사전 검증 (포맷별 확장자 allowlist) — 채우기 전에 실패시킨다
        const outExts = output_format === "markdown" ? new Set([".md", ".markdown", ".txt"]) : new Set([".hwpx"])
        const outPath = output_path ? safeOutputPath(output_path, outExts) : undefined
        // 값 파일(.json)의 하드 링크인 출력도 거절: 값 파일을 결과로 덮는다
        if (outPath && fieldsFile && await isSameFile(outPath, fieldsFile.resolved)) return { content: [{ type: "text", text: SAME_AS_INPUT }], isError: true }

        // 입력 소스 — 내장 템플릿(template) 또는 파일 경로(file_path) 중 하나
        let buffer: ArrayBuffer
        if (template) {
          const t = resolveBuiltinTemplate(template)
          if (!t) {
            return {
              content: [{ type: "text", text: `알 수 없는 내장 템플릿: ${template} (사용 가능: ${BUILTIN_TEMPLATES.map(x => `${x.id}(${x.aliases[0]})`).join(", ")})` }],
              isError: true,
            }
          }
          buffer = readBuiltinTemplate(t)
        } else if (file_path) {
          const got = await readValidatedFile(file_path)
          if (outPath && await isSameFile(outPath, got.resolved)) return { content: [{ type: "text", text: SAME_AS_INPUT }], isError: true }
          buffer = got.buffer
        } else {
          return {
            content: [{ type: "text", text: "file_path 또는 template 중 하나를 지정해주세요" }],
            isError: true,
          }
        }

        // ─── hwpx-preserve: 원본 ZIP 직접 수정 (스타일 보존) ───
        if (output_format === "hwpx-preserve") {
          const pre = await toPreserveHwpx(buffer)
          if ("error" in pre) return { content: [{ type: "text", text: pre.error }], isError: true }
          const { fromHwp, convertWarnings } = pre
          buffer = pre.buffer
          const inputs = buildFillInputs(fields, formats)
          const hwpxResult = require_unique
            ? await fillWithUniqueGuard(inputs, (vals, blocked) => fillHwpx(buffer, vals, blocked))
            : { ...(await fillHwpx(buffer, inputs)), rejected: [] as string[] }
          const warnings = [...convertWarnings, ...hwpxResult.warnings ?? []]
          // 마스킹 verify — 채운 결과를 재파싱해 값이 실제 문서에 있는지만 확인 (값 미노출)
          let verifyLine: string | null = null
          if (mask_values && hwpxResult.filled.length > 0) {
            const reparsed = await parse(Buffer.from(hwpxResult.buffer), { layoutTables: "keep", reflowPages: false, signal })
            // 마크다운 이스케이프(\*,\|,\~ 등)·개행/연속공백 정규화 후 비교 — rrn:masked
            // ('900315-1******')의 * 이스케이프로 생기던 결정적 false negative 방지.
            // 빈 값은 includes('')===true 로 항상 통과하던 것을 FILLED 에서 제외한다.
            const norm = (s: string): string => s.replace(/\\([\\`*_{}[\]()#+.!|~<>$=&-])/g, "$1").replace(/\s+/g, " ")
            const normMd = reparsed.success ? norm(reparsed.markdown) : ""
            const okCount = reparsed.success
              ? hwpxResult.filled.filter(f => f.value !== "" && normMd.includes(norm(f.value))).length
              : 0
            verifyLine = `검증(마스킹): ${okCount}/${hwpxResult.filled.length} FILLED — 재파싱 대조, 값 미노출`
          }
          const summary = [
            `채워진 필드: ${hwpxResult.filled.length}개 (원본 스타일 보존${fromHwp ? " — HWP 를 서식 그대로 HWPX 로 바꿔 채움" : ""})`,
            hwpxResult.rejected.length > 0 ? `모호 라벨 거부(2곳+ 매칭): ${hwpxResult.rejected.join(", ")}` : null,
            hwpxResult.unmatched.length > 0 ? `매칭 실패: ${hwpxResult.unmatched.join(", ")}` : null,
            verifyLine,
          ].filter(Boolean).join(" | ") + unmatchedHint(hwpxResult.unmatched, warnings.length > 0)

          const warnLines = fillWarnLines(warnings, mask_values)
          const filledList = hwpxResult.filled
            .map(f => `  - ${f.label}: ${mask_values ? `[${[...f.value].length}자]` : f.value}`).join("\n")

          if (outPath) {
            await mkdir(dirname(outPath), { recursive: true })
            await writeOutputFile(outPath, Buffer.from(hwpxResult.buffer))
            return {
              content: [{ type: "text", text: `[${summary}]${warnLines}\n\n채워진 필드:\n${filledList}\n\nHWPX 파일 저장 (원본 서식 유지): ${outPath}` }],
            }
          }

          return {
            content: [{ type: "text", text: `[${summary}]${warnLines}\n\n채워진 필드:\n${filledList}\n\n⚠️ output_path를 지정하면 원본 서식이 유지된 HWPX 파일로 저장됩니다.` }],
          }
        }

        // ─── 일반 경로: parse → fill → output ─── (양식 입력란 보존, #47)
        // HWPX·HWP 5.x 에 누름틀(CLICK_HERE) 필드가 있으면 먼저 fillHwpx 로 채운 뒤 markdown/hwpx 로 낸다
        const irInputs = buildFillInputs(fields, formats)
        let clickHereFilled: { filled: Array<{ label: string; value: string }>; unmatched: string[]; rejected: string[]; warnings: string[]; markdown: string } | null = null
        try {
          const pre = await toPreserveHwpx(buffer)
          if (!("error" in pre)) {
            const ch = await extractClickHereFields(pre.buffer)
            if (ch.length > 0) {
              const hwpxResult = require_unique
                ? await fillWithUniqueGuard(irInputs, (vals, blocked) => fillHwpx(pre.buffer, vals, blocked))
                : { ...(await fillHwpx(pre.buffer, irInputs)), rejected: [] as string[] }
              const reparsed = await parse(Buffer.from(hwpxResult.buffer), { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false, signal })
              if (!reparsed.success) {
                return { content: [{ type: "text", text: `파싱 실패: ${reparsed.error}` }], isError: true }
              }
              clickHereFilled = {
                filled: hwpxResult.filled,
                unmatched: hwpxResult.unmatched,
                rejected: hwpxResult.rejected,
                warnings: [...pre.convertWarnings, ...hwpxResult.warnings ?? []],
                markdown: reparsed.markdown,
              }
            }
          }
        } catch {
          // 비-HWPX 또는 누름틀 미포함 파일은 기존 IR 경로로 진행
        }

        let markdown: string
        let filledCount: number
        let rejectedList: string[]
        let unmatchedList: string[]
        let warningsList: string[]
        let formFieldInfo: string | null = null

        if (clickHereFilled) {
          markdown = clickHereFilled.markdown
          filledCount = clickHereFilled.filled.length
          rejectedList = clickHereFilled.rejected
          unmatchedList = clickHereFilled.unmatched
          warningsList = clickHereFilled.warnings
        } else {
          const result = await parse(buffer, { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false, signal })
          if (!result.success) {
            return {
              content: [{ type: "text", text: `파싱 실패: ${result.error}` }],
              isError: true,
            }
          }

          const formInfo = extractFormFields(result.blocks)
          const fillResult = require_unique
            ? await fillWithUniqueGuard(irInputs, (vals, blocked) => fillFormFields(result.blocks, vals, blocked))
            : { ...fillFormFields(result.blocks, irInputs), rejected: [] as string[] }

          if (fillResult.filled.length === 0 && formInfo.fields.length === 0) {
            return {
              content: [{ type: "text", text: `서식 필드를 찾을 수 없습니다. 일반 문서이거나 서식 패턴이 감지되지 않았습니다.` }],
              isError: true,
            }
          }

          markdown = blocksToMarkdown(fillResult.blocks)
          filledCount = fillResult.filled.length
          rejectedList = fillResult.rejected
          unmatchedList = fillResult.unmatched
          warningsList = fillResult.warnings ?? []
          if (formInfo.fields.length > 0) {
            formFieldInfo = `서식 필드: ${formInfo.fields.length}개 (확신도 ${(formInfo.confidence * 100).toFixed(0)}%)`
          }
        }

        // mask_values 시 채운 값(주민번호·연락처 등)이 응답(대화 로그)에 노출되지 않게
        // 본문 미리보기를 안내 문구로 대체 (sfill-8). 값은 output_path 파일에만 기록된다.
        const previewMd = mask_values
          ? "⚠️ mask_values 활성 — 개인정보 노출 방지를 위해 본문을 응답에 포함하지 않습니다. output_path 로 파일 저장 후 확인하세요."
          : markdown
        const summary = [
          `채워진 필드: ${filledCount}개`,
          rejectedList.length > 0 ? `모호 라벨 거부(2곳+ 매칭): ${rejectedList.join(", ")}` : null,
          unmatchedList.length > 0 ? `매칭 실패: ${unmatchedList.join(", ")}` : null,
          formFieldInfo,
        ].filter(Boolean).join(" | ") + unmatchedHint(unmatchedList, warningsList.length > 0)

        const warnLines = fillWarnLines(warningsList, mask_values)

        if (output_format === "hwpx") {
          const hwpxBuffer = await markdownToHwpx(markdown)
          if (outPath) {
            await mkdir(dirname(outPath), { recursive: true })
            await writeOutputFile(outPath, Buffer.from(hwpxBuffer))
            return {
              content: [{ type: "text", text: `[${summary}]${warnLines}\n\nHWPX 파일 저장: ${outPath}` }],
            }
          }
          return {
            content: [{ type: "text", text: capResponseText(`[${summary}]${warnLines}\n\n⚠️ output_path를 지정하면 HWPX 파일로 저장됩니다. 미리보기:\n\n${previewMd}`) }],
          }
        }

        // markdown
        if (outPath) {
          await mkdir(dirname(outPath), { recursive: true })
          await writeOutputFile(outPath, markdown, "utf-8")
          return {
            content: [{ type: "text", text: capResponseText(`[${summary}]${warnLines}\n\n마크다운 파일 저장: ${outPath}\n\n${previewMd}`) }],
          }
        }
        return {
          content: [{ type: "text", text: capResponseText(`[${summary}]${warnLines}\n\n${previewMd}`) }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `오류: ${describeError(err)}` }],
          isError: true,
        }
      }
    })
  )

  // ─── 도구: place_seal ─────────────────────────────

  server.tool(
    "place_seal",
    "도장/서명 이미지를 앵커 문구(\"(인)\"·\"서명 또는 인\" 등) 위에 부유(글 앞) 배치합니다. 표/페이지를 키우지 않습니다 (HWPX·HWP 5.x — HWP 는 서식 그대로 HWPX 로 바꿔 찍어 HWPX 로 냅니다).",
    {
      file_path: z.string().min(1).describe("대상 HWPX·HWP 문서의 절대 경로"),
      image_path: z.string().min(1).describe("도장/서명 이미지 절대 경로 (투명 배경 PNG 권장)"),
      // 상한은 라이브러리(form/seal.ts)와 같은 값: 빈 앵커·상한 밖 값을 스키마에서 거절한다
      anchor: z.string().min(1).default("(인)").describe("앵커 문구: 이 문구 기준으로 배치"),
      occurrence: z.number().int().min(0).default(0).describe("같은 앵커가 여럿일 때 0-based 선택"),
      size_mm: z.number().positive().max(MAX_SEAL_MM).optional().describe(`도장 한 변 크기 mm (기본: 줄높이×1.6, 7~18 클램프, 최대 ${MAX_SEAL_MM})`),
      mode: z.enum(["overlap", "right", "auto"]).default("auto").describe("overlap=문구 위 겹침, right=문구 오른쪽 옆, auto=공간 있으면 right"),
      dx_mm: z.number().min(-MAX_SHIFT_MM).max(MAX_SHIFT_MM).optional().describe(`x 미세조정 mm (±${MAX_SHIFT_MM})`),
      dy_mm: z.number().min(-MAX_SHIFT_MM).max(MAX_SHIFT_MM).optional().describe(`y 미세조정 mm (±${MAX_SHIFT_MM})`),
      output_path: z.string().min(1).describe("출력 HWPX 저장 경로"),
    },
    async ({ file_path, image_path, anchor, occurrence, size_mm, mode, dx_mm, dy_mm, output_path }, extra) => heavyTool(extra, async () => {
      try {
        const outPath = safeOutputPath(output_path, new Set([".hwpx"]))
        let { buffer, resolved } = await readValidatedFile(file_path)
        if (await isSameFile(outPath, resolved)) return { content: [{ type: "text", text: SAME_AS_INPUT }], isError: true }
        let format: string = detectFormat(buffer)
        // 변환에서 빠진 내용(읽지 못한 구역 등)은 도장 배치 경고와 함께 알린다
        let convertWarnings: string[] = []
        if (format === "hwp" && detectOle2Format(buffer) === "hwp") {
          // HWP 5.x 는 서식 그대로 HWPX 로 바꿔 찍는다
          const { hwpToHwpxWithWarnings } = await import("../hwp5/to-hwpx/index.js")
          const conv = await hwpToHwpxWithWarnings(new Uint8Array(buffer))
          const hwpx = conv.data
          convertWarnings = conv.warnings.map(w => w.message)
          buffer = hwpx.buffer.slice(hwpx.byteOffset, hwpx.byteOffset + hwpx.byteLength) as ArrayBuffer
          format = "hwpx"
        }
        if (format !== "hwpx") {
          return {
            content: [{ type: "text", text: `place_seal 은 HWPX·HWP 5.x 파일만 지원합니다 (감지된 포맷: ${format}).` }],
            isError: true,
          }
        }
        // 이미지 경로도 문서와 동일하게 검증 (realpath + 확장자 allowlist)
        const imgResolved = safePath(image_path, IMAGE_EXTENSIONS)
        if (await isSameFile(outPath, imgResolved)) return { content: [{ type: "text", text: SAME_AS_INPUT }], isError: true }
        const imgSize = (await stat(imgResolved)).size
        if (imgSize > 500 * 1024 * 1024) {
          return { content: [{ type: "text", text: `도장 이미지가 너무 큽니다 (${(imgSize / 1024 / 1024).toFixed(0)}MB) — 500MB 이하여야 합니다.` }], isError: true }
        }
        const image = new Uint8Array(await readInputFile(imgResolved))
        const ext = extname(imgResolved).slice(1).toLowerCase() as "png" | "jpg" | "jpeg" | "bmp" | "gif"
        await assertNotLockedHwpx(buffer)
        const { placeSealHwpx } = await import("../form/seal.js")
        const result = await placeSealHwpx(buffer, [{
          anchor, occurrence, image, ext,
          sizeMm: size_mm, mode, dxMm: dx_mm, dyMm: dy_mm,
        }])
        await mkdir(dirname(outPath), { recursive: true })
        await writeOutputFile(outPath, Buffer.from(result.buffer))
        const p0 = result.placed[0]
        const warnLines = [...convertWarnings, ...p0.warnings ?? []].map(w => `\n⚠️ ${w}`).join("")
        return {
          content: [{
            type: "text",
            text: `도장 배치 완료: "${p0.anchor}" #${p0.occurrence} → ${p0.mode} (x ${p0.posXMm}mm, y ${p0.posYMm}mm, ${p0.sizeMm}mm각, ${p0.entry})\n저장: ${outPath}${warnLines}\n표/페이지 불확장(글 앞 부유) — 한컴에서 위치 확인 후 dx_mm/dy_mm 로 미세조정 가능합니다.`,
          }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `도장 배치 실패: ${describeError(err)}` }],
          isError: true,
        }
      }
    }),
  )

  // ─── 도구: add_memo ───────────────────────────────

  server.tool(
    "add_memo",
    "앵커 문구에 메모(한글 \"메모 넣기\")를 답니다 — 본문 글·서식은 그대로 두고 메모 필드만 끼웁니다 (#180, HWPX·HWP 5.x — HWP 는 서식 그대로 HWPX 로 바꿔 달아 HWPX 로 냅니다). 기존 메모는 parse_document 결과 머리 줄·memos 옵션으로 읽습니다.",
    {
      file_path: z.string().min(1).describe("대상 HWPX·HWP 문서의 절대 경로"),
      anchor: z.string().min(1).describe("메모를 붙일 본문 글 (한 문단 안 — 마크다운에 보이는 꼴)"),
      text: z.string().min(1).describe("메모 글 (줄바꿈은 메모 안 문단)"),
      author: z.string().optional().describe("작성자 (기본 \"kordoc\")"),
      occurrence: z.number().int().min(0).default(0).describe("같은 앵커가 여럿일 때 0-based 선택"),
      output_path: z.string().min(1).describe("출력 HWPX 저장 경로"),
    },
    async ({ file_path, anchor, text, author, occurrence, output_path }, extra) => heavyTool(extra, async () => {
      try {
        const outPath = safeOutputPath(output_path, new Set([".hwpx"]))
        let { buffer, resolved } = await readValidatedFile(file_path)
        if (await isSameFile(outPath, resolved)) return { content: [{ type: "text", text: SAME_AS_INPUT }], isError: true }
        let format: string = detectFormat(buffer)
        // 변환에서 빠진 내용(읽지 못한 구역 등)은 메모 결과와 함께 알린다 (place_seal 과 같은 규칙)
        let convertWarnings: string[] = []
        if (format === "hwp" && detectOle2Format(buffer) === "hwp") {
          // HWP 5.x 는 서식 그대로 HWPX 로 바꿔 메모를 단다
          const { hwpToHwpxWithWarnings } = await import("../hwp5/to-hwpx/index.js")
          const conv = await hwpToHwpxWithWarnings(new Uint8Array(buffer))
          const hwpx = conv.data
          convertWarnings = conv.warnings.map(w => w.message)
          buffer = hwpx.buffer.slice(hwpx.byteOffset, hwpx.byteOffset + hwpx.byteLength) as ArrayBuffer
          format = "hwpx"
        }
        if (format !== "hwpx") {
          return { content: [{ type: "text", text: `add_memo 는 HWPX·HWP 5.x 파일만 지원합니다 (감지된 포맷: ${format}).` }], isError: true }
        }
        await assertNotLockedHwpx(buffer)
        const { addMemoHwpx } = await import("../form/memo.js")
        const result = await addMemoHwpx(buffer, [{ anchor, text, author, occurrence }])
        await mkdir(dirname(outPath), { recursive: true })
        await writeOutputFile(outPath, Buffer.from(result.buffer))
        const p0 = result.placed[0]
        const warnLines = convertWarnings.map(w => `\n⚠️ ${w}`).join("")
        return { content: [{ type: "text", text: `메모 ${p0.number} 달기 완료: "${p0.anchor}" #${p0.occurrence}\n저장: ${outPath}${warnLines}` }] }
      } catch (err) {
        return { content: [{ type: "text", text: `메모 달기 실패: ${describeError(err)}` }], isError: true }
      }
    }),
  )

  // ─── 도구: patch_document ────────────────────────────

  server.tool(
    "patch_document",
    "원본 HWPX/HWP의 서식(글꼴·표·도장칸·로고·결재란·이미지)을 그대로 두고, 편집된 마크다운대로 글을 바꿔 새 문서로 출력합니다. 두 가지 용도: (1) 문구 수정·빈칸 채우기, (2) ★서식 베끼기 — \"이 문서 서식대로/똑같은 양식으로/이거 참고해서 ○○ 문서 써줘\"처럼 견본의 분위기를 그대로 재현해 새 공문서를 쓰는 요청. 절차: parse_document(견본, keep_layout_tables: true) → 받은 마크다운의 골격(표지·결재란 표, 제목, □·ㅇ·- 부호와 들여쓰기, 강조 표지 **, 표 표기)을 유지한 채 내용만 새로 쓰기 → 이 도구(file_path=견본, output_path=새 파일) → render_document 로 확인. HWPX 견본은 문단을 자유롭게 늘리고 줄여도 됩니다: 새 줄은 같은 항목 부호(□·ㅇ·-·※·1.·가.)를 단 견본 문단을 복제해 같은 들여쓰기·글꼴·굵기로 들어가고, 지운 줄은 문단째 빠집니다. 표는 견본 표를 그대로 두고 칸 글만 바꾸며 행은 추가·삭제(<table> 표기면 그 HTML 꼴 유지, GFM 으로 바꾸지 말 것). 견본에 없는 요소를 새로 만들거나 kordoc 기본 서식으로 다시 짜는 generate_document 는 서식 베끼기에 쓰지 마세요. HWP(5.x) 견본은 제자리 수정에서 문단 추가·삭제가 안 됩니다 — 줄 수가 바뀌면 원본을 서식 그대로 HWPX 로 바꿔 반영한 대체본(<출력>.rewrite.hwpx)을 받습니다(HWP 결과가 꼭 필요하면 줄 수를 견본에 맞추세요). 좌표가 어긋난 자리(틀 표·제목 상자·강제 줄바꿈 문단 등)는 원문 글을 찾아 그 자리만 고치고, 그래도 제자리 반영 못 한 편집이 있으면 편집한 글을 다 담은 대체본(원본 서식으로 새로 쓴 <출력>.rewrite.hwpx, 빠진 그림은 응답에 ⚠️ 로 적음)을 함께 만듭니다 — 서식을 맞추려고 칸을 비우거나 내용을 빼지 말고 넣을 내용을 그대로 쓰세요.",
    {
      file_path: z.string().min(1).describe("원본 문서의 절대 경로 (HWPX 또는 HWP 5.x)"),
      edited_markdown: z.string().min(1).describe("parse_document(keep_layout_tables: true) 출력 마크다운을 편집한 전체 마크다운. 문단 사이는 빈 줄, 줄마다 견본과 같은 항목 부호로 시작(부호가 서식 견본을 고른다). HWPX 는 문단 추가·삭제 반영(HWP 는 대체본에), 블록 순서 바꾸기는 미지원. 견본의 이미지 줄·<img> 는 그대로 둘 것(그림을 바꿀 때만 그 경로를 새 그림 파일 이름으로 바꾸고 image_dir 지정)"),
      output_path: z.string().min(1).describe("출력 파일 저장 절대 경로 (원본과 같은 확장자: .hwpx 또는 .hwp)"),
      structure: z.boolean().optional().describe("문단 추가·삭제 반영 (HWPX, 기본 true). false 면 추가·삭제를 건너뛰고 미적용으로 보고 — 글 수정만 하고 문서 골격을 절대 바꾸지 않을 때"),
      image_dir: z.string().optional().describe("그림 교체용 새 그림 폴더 절대 경로. edited_markdown 에서 그림 경로만 이 폴더의 파일 이름으로 바꾸면 개체 크기·위치는 그대로 두고 그림만 바뀐다(PNG·JPG·GIF·BMP, 본문 그림·표 칸 그림). 같은 그림을 여러 곳에서 쓰면 바꾸지 않음"),
    },
    async ({ file_path, edited_markdown, output_path, structure, image_dir }, extra) => heavyTool(extra, async () => {
      try {
        const out = safeOutputPath(output_path, new Set([".hwpx", ".hwp"]))
        const { buffer, resolved } = await readValidatedFile(file_path)
        if (await isSameFile(out, resolved)) return { content: [{ type: "text", text: SAME_AS_INPUT }], isError: true }
        // ZIP(hwpx/xlsx/docx/pptx)·OLE2(hwp/xls) 모두 내부 구조로 세분화한 포맷으로 판정·안내 (#80).
        // 다른 포맷으로 확인될 때만 거부 — 판별 불가(손상 컨테이너 등)는 종전대로 HWPX/HWP 패처가 판단한다
        let format: string = detectFormat(buffer)
        if (format === "hwpx") { const z = await detectZipFormat(buffer); if (z !== "unknown") format = z }
        else if (format === "hwp") { const o = detectOle2Format(buffer); if (o !== "unknown") format = o }
        const isHwpx = format === "hwpx"
        if (!isHwpx && format !== "hwp") {
          return {
            content: [{ type: "text", text: `patch_document는 HWPX 또는 HWP 5.x만 지원합니다 (감지된 포맷: ${format}).` }],
            isError: true,
          }
        }
        // 결과는 원본 형식 그대로라 확장자도 같아야 한다. 종전엔 HWPX 결과를 .hwp 로(그 반대도) 저장해 한글이 못 여는 파일이 됐다
        const wantExt = isHwpx ? ".hwpx" : ".hwp"
        if (extname(out).toLowerCase() !== wantExt) {
          return {
            content: [{ type: "text", text: `output_path 확장자(${extname(out)})가 원본 형식(${isHwpx ? "HWPX" : "HWP"})과 다릅니다. 결과는 원본 형식으로 나오니 ${wantExt} 로 저장하세요${isHwpx ? "" : " (HWPX 가 필요하면 저장한 뒤 convert_to_hwpx)"}` }],
            isError: true,
          }
        }
        if (isHwpx) await assertNotLockedHwpx(buffer)

        const original = new Uint8Array(buffer)
        // 바꿔 넣으려고 읽은 새 그림: 출력이 그 하드 링크면 덮지 않는다
        const imagePaths: string[] = []
        const images = image_dir ? patchImageLoader(edited_markdown, image_dir, (p) => { assertWithinRoot(p); imagePaths.push(p) }) : undefined
        const result = isHwpx
          ? await patchHwpx(original, edited_markdown, { ...(structure === false ? { structure: false } : {}), ...(images ? { images } : {}) })
          : await patchHwp(original, edited_markdown, images ? { images } : undefined)

        // 제자리 반영 못 한 편집이 있으면 편집 내용을 다 담은 대체본(원본 서식 새로쓰기)을 같이 만든다 — 미적용만 돌려주면
        // 받는 쪽이 칸을 비우거나 체크리스트로 미룬다
        const { needsRewrite, rewriteEdited, rewriteNotes, rewritePath } = await import("../roundtrip/rewrite-fallback.js")
        const rewrite = needsRewrite(result) ? await rewriteEdited(original, isHwpx, edited_markdown, result.success) : null
        const { what, notes } = rewriteNotes(rewrite)
        const rwOut = rewrite ? safeOutputPath(rewritePath(out), new Set([".hwpx"])) : undefined
        if (rwOut && await isSameFile(rwOut, resolved)) return { content: [{ type: "text", text: SAME_AS_INPUT }], isError: true }
        await assertNotInput(rwOut ? [out, rwOut] : [out], imagePaths)
        if (rewrite && rwOut) {
          await mkdir(dirname(rwOut), { recursive: true })
          await writeOutputFile(rwOut, Buffer.from(rewrite.data))
        }
        const rewriteLine = rewrite && rwOut
          ? `대체본(${what}, ${{ patch: "원본 HWP 를 서식 그대로 HWPX 로 바꿔 그 자리에 반영", template: "원본을 견본으로 글꼴·문단·표 서식·쪽 설정 유지", plain: "kordoc 기본 서식" }[rewrite.how]}) → ${rwOut}\n`
            + notes.map(w => `⚠️ ${w}\n`).join("")
            + "제자리 수정본과 대체본을 render_document 로 비교해 사용자에게 맞는 쪽을 주세요. 칸을 비워 두거나 내용을 빼고 따로 체크리스트로 넘기지 마세요."
          : null

        if (!result.success || !result.data) {
          if (rewriteLine) return { content: [{ type: "text", text: `원본 제자리 수정은 못 했습니다(${result.error ?? "알 수 없는 오류"}).\n${rewriteLine}` }] }
          return {
            content: [{ type: "text", text: `패치 실패: ${result.error ?? "알 수 없는 오류"}` }],
            isError: true,
          }
        }

        await mkdir(dirname(out), { recursive: true })
        await writeOutputFile(out, Buffer.from(result.data))

        const v = result.verification?.stats
        const lossless = v ? (v.modified === 0 && v.added === 0 && v.removed === 0) : undefined
        return {
          content: [{ type: "text", text: patchReply({
            head: [
              `✓ ${result.applied}개 변경 적용 (${isHwpx ? "HWPX" : "HWP"}, 원본 서식 보존) → ${out}`,
              ...(lossless === true ? ["검증: 편집 내용과 재파싱 결과 완전 일치"] :
                lossless === false ? [`검증 잔차: 수정 ${v!.modified} · 추가 ${v!.added} · 삭제 ${v!.removed} (반영 안 된 편집 있음)`] : []),
            ],
            skipped: result.skipped,
            tail: [...(result.warnings ?? []), ...(rewriteLine ? [rewriteLine] : [])],
          }) }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `오류: ${describeError(err)}` }],
          isError: true,
        }
      }
    })
  )

  // ─── 도구: redact_document ───────────────────────────

  server.tool(
    "redact_document",
    "문서의 개인정보(주민·외국인등록번호·전화·이메일·카드·계좌·사업자등록번호·여권·운전면허, rules 로 인명·주소 opt-in)를 탐지해 서식 보존 마스킹합니다. HWPX/HWP는 원본 서식 그대로 같은 길이로 가린 파일 — 본문·표·중첩표·머리말/꼬리말·각주·글상자·필드·미리보기(텍스트·이미지)·문서 정보(제목·작성자)까지 가리고, 저장 전 결과 파일을 다시 훑어 남은 PII를 보고합니다. 그 외 포맷(PDF·DOCX·XLSX 등)은 원본을 건드리지 않고 마스킹된 마크다운만 출력합니다. 자동 검출 보조 도구 — 결과 리포트를 사람이 최종 확인해야 하며 이미지 속 글자는 탐지하지 못합니다. 마스킹 후 render_document로 눈으로 확인하는 것을 권장합니다.",
    {
      file_path: z.string().min(1).describe("대상 문서의 절대 경로"),
      rules: z.array(z.enum(["rrn", "phone", "email", "card", "account", "brn", "passport", "driver", "crn", "ip", "name", "address"])).optional()
        .describe("적용 룰 (기본: rrn·phone·email·card·account·brn·passport·driver. crn(법인등록번호)·ip·name(인명, 문맥 게이트)·address(주소)는 opt-in). 빈 배열은 use_model 일 때만"),
      mask_char: z.string().min(1).max(1).optional().describe("마스크 문자 1글자 (기본: ●). 영숫자·공백·구분 기호(|\\<>&\"'._-@+:/,;)는 쓸 수 없음"),
      output_path: z.string().min(1).optional().describe("출력 경로 (HWPX/HWP는 같은 확장자, 그 외는 .md) — dry_run이 아니면 필수"),
      dry_run: z.boolean().default(false).describe("탐지 리포트만 반환, 파일 미생성"),
      keep: z.array(z.string().min(1)).max(1000).optional()
        .describe("가리지 않고 남길 글 (기관 대표번호·담당자 이름 등). 걸린 글이 이 글과 같거나(띄어쓰기·하이픈 무시) 이 글 안에 낱말째 들어 있으면 남긴다"),
      use_model: z.boolean().default(false)
        .describe("인명·주소를 학습 모델(schift-ko-pii-ax-v1, int8)로도 탐지 — name·address 룰을 함께 켬. 처음 한 번 151MB를 받고 onnxruntime-node 가 필요. 맨 이름·가린 이름(홍○동)·띄어 쓴 이름까지 잡는다"),
    },
    async ({ file_path, rules, mask_char, output_path, dry_run, keep, use_model }, extra) => heavyTool(extra, async () => {
      try {
        // 빈 규칙은 아무것도 찾지 않는데 "남은 PII 0건" 으로 끝났다. 모델을 켜면 인명·주소 규칙이 더해지므로 그때는 받는다
        if (rules && rules.length === 0 && !use_model) {
          return { content: [{ type: "text", text: "rules 가 비어 있어 찾을 개인정보가 없습니다. 기본 규칙으로 찾으려면 rules 를 빼고, 골라 쓰려면 규칙을 하나 이상 주세요(예: [\"rrn\", \"phone\"])." }], isError: true }
        }
        // 마스크 문자는 라이브러리 규칙(redactText)으로 먼저 본다. 종전엔 문서를 다 읽은 뒤 일반 오류("문서 처리 중 오류")로 끝났다
        if (mask_char !== undefined) {
          const { redactText } = await import("../redact.js")
          try { redactText("", { maskChar: mask_char }) } catch {
            return { content: [{ type: "text", text: `mask_char ${JSON.stringify(mask_char)} 는 쓸 수 없습니다. 가린 자리가 다시 번호·전자우편으로 읽히지 않게 영숫자·공백·구분 기호(| \\ < > & " ' . _ - @ + : / , ;)가 아닌 보이는 1글자를 주세요(기본 ●, 예: ■ ○ *).` }], isError: true }
          }
        }
        const { buffer, resolved } = await readValidatedFile(file_path)
        // ZIP·OLE 내부 구조까지 세분화 — PPTX·XLS 를 hwpx·hwp 로 보고 확장자를 잘못 요구하지 않게 (#80)
        let format: string = detectFormat(buffer)
        if (format === "hwpx") { const z = await detectZipFormat(buffer); if (z !== "unknown") format = z }
        else if (format === "hwp") { const o = detectOle2Format(buffer); if (o !== "unknown") format = o }
        const patchable = format === "hwpx" || format === "hwp"
        if (!dry_run && !output_path) {
          return { content: [{ type: "text", text: "output_path가 필요합니다 (탐지만 원하면 dry_run: true)." }], isError: true }
        }
        const outPath = !dry_run
          ? safeOutputPath(output_path!, new Set(patchable ? [format === "hwp" ? ".hwp" : ".hwpx"] : [".md", ".markdown", ".txt"]))
          : undefined
        if (outPath && await isSameFile(outPath, resolved)) {
          return { content: [{ type: "text", text: SAME_AS_INPUT }], isError: true }
        }
        if (format === "hwpx") await assertNotLockedHwpx(buffer)
        const { redactDocument } = await import("../redact-doc.js")
        const r = await redactDocument(buffer, { rules, maskChar: mask_char, filePath: file_path, dryRun: dry_run, model: use_model, ...(keep?.length ? { keep } : {}) })
        // HWPX/HWP 는 파일 안 위치 기준, 그 외는 본문 마크다운 기준. 명단 수천 행이면 응답이 넘치므로 자른다
        const MAX_LINES = 50
        const listed = r.fileHits.length > 0
          ? r.fileHits.map(h => `  - [${h.rule}] ${h.masked} (${h.where} @ ${h.part})`)
          : r.markdownHits.map(h => `  - [${h.rule}] ${h.masked}`)
        const byRule = new Map<string, number>()
        for (const h of r.fileHits.length > 0 ? r.fileHits : r.markdownHits) byRule.set(h.rule, (byRule.get(h.rule) ?? 0) + 1)
        const grouped = new Map<string, number>()
        for (const l of listed) grouped.set(l, (grouped.get(l) ?? 0) + 1)
        const groupedLines = [...grouped].map(([l, n]) => n > 1 ? `${l} ×${n}` : l)
        const lines = [
          `탐지: ${[...byRule.values()].reduce((a, b) => a + b, 0)}건 (${[...byRule.entries()].map(([k, v]) => `${k} ${v}`).join(", ") || "없음"})${r.kept ? `, 남길 글이라 가리지 않은 곳 ${r.kept}건` : ""}`,
          ...groupedLines.slice(0, MAX_LINES),
          ...(groupedLines.length > MAX_LINES ? [`  … 외 ${groupedLines.length - MAX_LINES}줄`] : []),
        ]
        // HWPX/HWP 는 결과 바이트가 원본과 다르면 저장 (탐지 0건이어도 미할당 영역을 비웠으면 저장),
        // 그 외 포맷은 본문에서 찾은 게 있을 때 마스킹된 마크다운을 저장
        const save = r.data ? r.changed : r.markdownHits.length > 0
        if (!dry_run && save) {
          await mkdir(dirname(outPath!), { recursive: true })
          if (r.data) {
            await writeOutputFile(outPath!, Buffer.from(r.data))
            lines.push(`저장: ${outPath} (원본 서식 보존)`)
          } else {
            await writeOutputFile(outPath!, r.markdown, "utf-8")
            lines.push(`저장: ${outPath} (${r.format} 원본은 수정하지 않음 — 마스킹된 마크다운)`)
          }
        } else if (!dry_run) {
          lines.push(listed.length > 0 ? "❌ 파일에서 가린 곳이 없어 출력 파일을 만들지 않았습니다." : "탐지 0건 — 출력 파일을 만들지 않았습니다.")
        }
        const failed = r.residual.length > 0 || r.unscanned.length > 0
        if (r.residual.length > 0) {
          lines.push(`❌ 마스킹 후 재검사에서 PII ${r.residual.length}건이 남아 있습니다 — 출력 파일을 공개하지 말고 수동 확인하세요:`)
          for (const h of r.residual.slice(0, MAX_LINES)) lines.push(`  - [${h.rule}] ${h.masked} (${h.where} @ ${h.part})`)
          if (r.residual.length > MAX_LINES) lines.push(`  … 외 ${r.residual.length - MAX_LINES}건`)
        }
        if (r.unscanned.length > 0) lines.push(`❌ 글자를 검사하지 못한 곳이 있습니다 — 출력 파일을 공개하지 말고 수동 확인하세요: ${r.unscanned.join(", ")}`)
        if (!failed && r.data && save) lines.push("재검사: 결과 파일 전체(본문·머리말·각주·미리보기·메타데이터·미할당 영역)와 다시 읽은 본문에서 남은 PII 0건")
        for (const w of r.warnings) lines.push(`⚠️ ${w}`)
        if (r.data && save) lines.push("render_document로 마스킹 결과를 눈으로 확인하세요.")
        lines.push("주의: 자동 검출은 보조 수단입니다. 이미지 속 텍스트·표기 변형·이름·주소는 놓칠 수 있으니 최종 공개 전 사람 검토가 필요합니다.")
        return { content: [{ type: "text", text: capResponseText(lines.join("\n")) }], ...(failed ? { isError: true } : {}) }
      } catch (err) {
        return { content: [{ type: "text", text: `마스킹 실패: ${describeError(err)}` }], isError: true }
      }
    }),
  )
}
