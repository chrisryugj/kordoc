/**
 * 서식의 칸 목록, 그리고 마크다운·새 HWPX 로 내는 채우기 — MCP(parse_form·fill_form)·CLI fill·fillForm 이 같이 쓴다.
 * 읽은 블록에는 누름틀 표시가 없어 원본 HWPX 에서 찾고 채운다. 종전엔 hwpx-preserve 만 그렇게 해서, 누름틀뿐인 서식(일반기안문)은
 * 다른 출력 형식으로 한 칸도 채워지지 않았고 parse_form 목록에도 없었다 (#443·#445)
 */

import { parse } from "../parse.js"
import { detectFormat } from "../detect.js"
import { KordocError, toArrayBuffer } from "../utils.js"
import { PREVIEW_IMAGE_NOTE } from "../roundtrip/preview-text.js"
import type { FormResult, IRBlock } from "../types.js"
import { extractClickHereFields, type ClickHereField } from "./click-here.js"
import { fillFormFields, type FillResult } from "./filler.js"
import { fillHwpx, type HwpxFillInput } from "./fill-hwpx.js"
import { fillWithUniqueGuard, type FillInput } from "./match.js"
import { extractFormSchema } from "./recognize.js"
import { extractVars, type VarField } from "./vars.js"

/** 누름틀이나 `{{변수}}` 가 든 서식의 HWPX(HWP 5.x 는 서식 그대로 바꾼 것)와 그 목록. 둘 다 없거나 다른 형식이면 null */
async function namedForm(buffer: ArrayBuffer): Promise<{ hwpx: ArrayBuffer; fields: ClickHereField[]; variables: VarField[]; warnings: string[] } | null> {
  const format = detectFormat(buffer)
  if (format !== "hwpx" && format !== "hwp") return null
  try {
    let hwpx = buffer
    let warnings: string[] = []
    if (format === "hwp") {
      const { hwpToHwpxWithWarnings } = await import("../hwp5/to-hwpx/index.js")
      const conv = await hwpToHwpxWithWarnings(new Uint8Array(buffer))
      hwpx = toArrayBuffer(Buffer.from(conv.data.buffer, conv.data.byteOffset, conv.data.byteLength))
      warnings = conv.warnings.map(w => w.message)
    }
    const fields = await extractClickHereFields(hwpx), variables = await extractVars(hwpx)
    return fields.length > 0 || variables.length > 0 ? { hwpx, fields, variables, warnings } : null
  } catch {
    return null // 암호·손상 파일, HWP 가 아닌 OLE2(XLS·PPT): 할 수 있는 안내는 문서 읽기(parse)가 이미 했다
  }
}

/** 서식의 칸 목록: 표의 이름표·값 짝, "이름표: 값" 줄(값이 빈 줄도, #444), 누름틀과 `{{변수}}`(있을 때만) */
export async function listFormFields(buffer: ArrayBuffer, blocks: IRBlock[]): Promise<FormResult & { clickHereFields?: ClickHereField[]; variables?: VarField[] }> {
  const { fields, confidence } = extractFormSchema(blocks)
  const named = await namedForm(buffer)
  return {
    fields: fields.map(({ label, value, row, col }) => ({ label, value, row, col })),
    confidence,
    ...(named?.fields.length ? { clickHereFields: named.fields } : {}),
    ...(named?.variables.length ? { variables: named.variables } : {}),
  }
}

/**
 * 읽은 블록에 값을 채운다. 누름틀이나 `{{변수}}` 가 든 한글 문서는 원본을 채운 뒤 다시 읽은 블록을 준다
 * @param blocks buffer 를 { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false } 로 읽은 블록
 * @returns clickHere: 서식에 있는 누름틀 수
 */
export async function fillBlocks(
  buffer: ArrayBuffer, blocks: IRBlock[], values: Record<string, HwpxFillInput>,
  opts: { requireUnique?: boolean; signal?: AbortSignal } = {},
): Promise<FillResult & { rejected: string[]; clickHere: number }> {
  const fill = async <R extends { filled: FillResult["filled"] }>(run: (vals: Record<string, FillInput>, blocked?: Set<string>) => R | Promise<R>) =>
    opts.requireUnique ? await fillWithUniqueGuard(values as Record<string, FillInput>, run) : { ...(await run(values as Record<string, FillInput>)), rejected: [] as string[] }

  const named = await namedForm(buffer)
  if (!named) return { ...(await fill((vals, blocked) => fillFormFields(blocks, vals, blocked))), clickHere: 0 }

  const { buffer: hwpx, warnings, ...filled } = await fill((vals, blocked) => fillHwpx(named.hwpx, vals, blocked))
  const read = await parse(hwpx, { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false, signal: opts.signal })
  if (!read.success) throw new KordocError(`채운 서식을 다시 읽지 못했습니다: ${read.error}`)
  // 미리보기 그림 안내는 중간에 만든 HWPX 의 것이라 뺀다: 결과는 마크다운이나 새로 만든 HWPX 다
  const all = [...named.warnings, ...warnings ?? []].filter(w => w !== PREVIEW_IMAGE_NOTE)
  return { ...filled, blocks: read.blocks, ...(all.length > 0 ? { warnings: all } : {}), clickHere: named.fields.length }
}
