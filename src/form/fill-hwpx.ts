/**
 * HWPX 서식 채우기의 입구. 서식에 `{{변수}}` 가 있으면 먼저 채우고(vars.ts), 변수에 쓰지 않은 값만 누름틀·이름표 맞추기(filler-hwpx.ts)로 넘긴다.
 * 변수가 없는 서식은 받은 그대로 넘겨 결과가 같다
 */

import { fillHwpx as fillLabels, type HwpxFillResult } from "./filler-hwpx.js"
import { formatFillValue, type FillInput, type FillValue } from "./match.js"
import { fillVars, type VarValue } from "./vars.js"

/** 채울 값. 이름표·누름틀에는 글과 글 목록, `{{변수}}` 에는 묶음·목록·참거짓까지 */
export type HwpxFillInput = FillInput | VarValue

/** { value, format } 꼴의 값 (그 밖의 열쇠가 있으면 묶음) */
export const isFormatted = (v: HwpxFillInput): v is { value: FillValue; format?: string } =>
  typeof v === "object" && v !== null && !Array.isArray(v) && "value" in v && Object.keys(v).every(k => k === "value" || k === "format")
const isScalar = (v: unknown): boolean => typeof v === "string" || typeof v === "number"
/** 이름표 맞추기가 받는 값인가 */
const isPlain = (v: HwpxFillInput): v is FillInput => isScalar(v) || (Array.isArray(v) ? v.every(isScalar) : isFormatted(v) && isPlain(v.value))

/** { value, format } 을 서식대로 바꾼 값 */
function formatted({ value, format }: { value: VarValue; format?: string }): VarValue {
  const one = (v: VarValue): VarValue => (isScalar(v) ? formatFillValue(String(v), format) : v)
  return Array.isArray(value) ? value.map(one) : one(value)
}

export async function fillHwpx(hwpxBuffer: ArrayBuffer, values: Record<string, HwpxFillInput>, blockedLabels?: Set<string>): Promise<HwpxFillResult> {
  const vars = await fillVars(hwpxBuffer, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, isFormatted(v) ? formatted(v) : v as VarValue])))
  // 변수가 없는 서식: 이름표 칸에 못 넣는 값(묶음·목록)은 종전처럼 그쪽이 오류로 알린다
  if (!vars.used.size && !vars.warnings.length) return fillLabels(hwpxBuffer, values as Record<string, FillInput>, blockedLabels)
  const rest: Record<string, FillInput> = {}, unmatched: string[] = []
  for (const [k, v] of Object.entries(values)) if (!vars.used.has(k)) { if (isPlain(v)) rest[k] = v; else unmatched.push(k) }
  const out: HwpxFillResult = Object.keys(rest).length ? await fillLabels(vars.buffer, rest, blockedLabels) : { buffer: vars.buffer, filled: [], unmatched: [] }
  const warnings = [...new Set([...vars.warnings, ...out.warnings ?? []])]
  return { buffer: out.buffer, filled: [...vars.filled, ...out.filled], unmatched: [...unmatched, ...out.unmatched], ...(warnings.length ? { warnings } : {}) }
}
