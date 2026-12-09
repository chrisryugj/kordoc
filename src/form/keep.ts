/** 값 칸을 덮지 않을 자리 판정 (52차): 이름이 앞부분만 같은 칸·다른 칸의 이름인 칸. filler.ts·filler-hwpx.ts 공용 */

import { isBlankValue, isDatePlaceholder, isLabelCell } from "./recognize.js"
import { cellValueSlot, normalizeLabel, type FillInput } from "./match.js"
import type { FormField } from "../types.js"

/** 값 칸이 빈 자리인가: 빈칸·밑줄·괄호 빈칸·날짜 자리표시, 또는 칸 끝 날인·단위·칸 안 이름표 앞 값 자리가 빈 칸. lines: 칸 문단 글 */
export function isBlankSlot(lines: string[]): boolean {
  const live = lines.filter(l => l.trim())
  const text = live.join(" ")
  if (isBlankValue(text) || isDatePlaceholder(text)) return true
  if (live.length !== 1) return false
  const slot = cellValueSlot(live[0])
  return !!slot && !live[0].slice(slot.start, slot.end).trim()
}

/** 덮지 않아 넣지 못한 자리 (52차): fuzzy 는 이름이 앞부분만 같은 칸, head 는 아래가 값 자리인 이름표 칸의 옆 머리 */
export interface Kept { key: string; label: string; text: string; reason: "fuzzy" | "head"; where: "옆" | "아래" | "뒤"; target?: FormField["target"] }

/**
 * 값 칸을 덮지 않을 자리인가 (52차, 두 채우기 경로 공용). 빈 자리면 늘 쓴다. 이름이 앞부분만 같은 칸(fuzzy)은 빈 자리에만 쓴다: 종전엔
 * "신고" 값이 "신고인" 옆 "주소 (전화번호 )" 를 덮었다. 이름표 칸 바로 아래가 빈 값 칸(belowBlank)이면 그 이름표의 값은 아래라 옆 칸의
 * 이름표 꼴 글("검침 시간대 | 항목 구분"·"계 | 부가가치세")은 다음 머리다. 다시 채우는 값("성명 | 홍길동")은 그대로 덮는다
 */
export function keepReason(valueLines: string[], fuzzy: boolean, belowBlank = false): Kept["reason"] | undefined {
  if (isBlankSlot(valueLines)) return undefined
  if (fuzzy) return "fuzzy"
  return belowBlank && isLabelCell(valueLines.join(" ")) ? "head" : undefined
}

/** 덮지 않아 넣지 못한 키를 경고로 알린다. 그 키를 다른 칸에 넣었으면 알리지 않는다 */
export function settleKept(kept: Kept[], matchedLabels: Set<string>, originalValues: Record<string, FillInput>, warnings: string[]): void {
  if (kept.length === 0) return
  const original = new Map<string, string>()
  for (const o of Object.keys(originalValues)) {
    const k = normalizeLabel(o)
    if (!original.has(k)) original.set(k, o)
  }
  const told = new Set<string>()
  for (const k of kept) {
    if (matchedLabels.has(k.key) || told.has(k.key)) continue
    told.add(k.key)
    const t = k.target
    const text = k.text.replace(/\s+/g, " ").trim()
    const at = `${t ? `target 표 ${t.table}·행 ${t.row}·열 ${t.col}, ` : ""}글 "${text.length > 30 ? text.slice(0, 30) + "…" : text}"`
    const label = k.label.replace(/\s+/g, " ").trim()
    warnings.push(k.reason === "fuzzy"
      ? `입력 "${original.get(k.key) ?? k.key}" 의 값은 넣지 않았습니다: 이름이 앞부분만 같은 칸 "${label}" ${k.where} 자리(${at})는 글이 든 다른 칸이라 덮지 않았습니다. 넣을 칸 이름을 문서에 적힌 그대로 주세요`
      : `입력 "${original.get(k.key) ?? k.key}" 의 값은 넣지 않았습니다: 칸 "${label}" 옆 자리(${at})는 다른 칸의 이름이라 덮지 않았습니다. 이 칸 바로 아래가 빈 값 칸입니다`)
  }
}
