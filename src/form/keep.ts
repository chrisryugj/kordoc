/** 값 칸을 덮지 않을 자리 판정 (52차): 이름이 앞부분만 같은 칸·다른 칸의 이름인 칸. filler.ts·filler-hwpx.ts 공용 */

import { isBlankValue, isDatePlaceholder, isLabelCell } from "./recognize.js"
import { cellValueSlot, normalizeLabel, signSlot, type FillInput } from "./match.js"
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

/** 덮지 않아 넣지 못한 자리 (52차): fuzzy 는 이름이 앞부분만 같은 칸, head 는 다른 칸의 이름인 칸, note 는 안내 글(※)만 든 칸,
 *  form 은 빈 이름표·날인 줄이 든 여러 줄 칸, choice 는 고르기 표지(□·○·[ ], 이미 고른 ☑·[√] 포함)만 든 칸, box 는 양식 선택 상자·라디오 단추 개체가 든 칸(HWPX) */
export interface Kept { key: string; label: string; text: string; reason: "fuzzy" | "head" | "note" | "form" | "choice" | "box"; where: "옆" | "아래" | "뒤"; target?: FormField["target"] }

/** 고르기 항목 줄("□ 예 □ 아니오"·"[ ] 책임 [ ] 참여"·"○ 있음 ○ 없음"): 표지마다 뒤에 항목 이름이 붙는다 */
const CHOICE_LINE_RE = /^\s*(?:(?:[□☐○◯☑]|\[\s*√?\s*\])\s*[^□☐○◯[\]☑■●✓✔]+?\s*)+$/
const CHOICE_MARK_RE = /[□☐○◯☑]|\[\s*√?\s*\]/g
/** 한 줄에 네모 표지가 둘 이상("성별" 아래 "[ ] 남 [ ] 여"·"([ ]해당함, [ ]해당 없음)"·"□ 국비 □ 시비 ■ 구비"): 앞뒤에 다른 글이 있어도 고르기 칸이다.
 *  줄마다 하나뿐이면 글머리("□ 접수기간 : …"), 동그라미는 가린 글자("○○○")일 수 있어 세지 않는다. 숫자 네모칸("□□□-□□")은 표지 사이에 글자가 없다 */
const CHOICE_PAIR_RE = /(?:[□☐☑■]|\[\s*√?\s*\])(?=[^□☐☑■[\]]*[가-힣A-Za-z])[^□☐☑■[\]]{1,30}(?:[□☐☑■]|\[\s*√?\s*\])/
/** 다른 칸의 머리글: "교육시간 (단위: 시간)"·"1일 과징금(단위: 원)" */
const UNIT_HEAD_RE = /^[^()（）]{1,20}[(（]\s*단위\s*[:：][^()（）]*[)）]$/

/** 여러 줄 칸에 채울 자리가 따로 있는가: 날인 줄("군검사      (서명 또는 인)"·"(서명 또는 인)")·밑줄 빈칸 줄("총 ____ 천원")이나 빈 이름표 줄("주 소 :"). 쌍점 뒤가 비어도
 *  다음 줄에 글이 오면("비고 :" 아래 설명, "- 논의사항 :" 아래 항목) 소제목이라 세지 않는다 */
function hasFormLine(live: string[]): boolean {
  const kind = live.map(l => {
    if (/_{3,}/.test(l)) return "sign"
    const slot = signSlot(l) ? undefined : cellValueSlot(l)
    if (slot === undefined) return "sign"
    if (!slot || l.slice(slot.start, slot.end).trim()) return ""
    return /[(（]/.test(l.slice(slot.end)) ? "sign" : /[:：]/.test(l.slice(0, slot.start)) ? "label" : ""
  })
  return live.length >= 2 && kind.some((k, i) => k === "sign" || (k === "label" && (i === live.length - 1 || kind[i + 1] !== "")))
}

/**
 * 값 칸을 덮지 않을 자리인가 (52차, 두 채우기 경로 공용). 빈 자리면 늘 쓴다.
 * - 이름이 앞부분만 같은 칸(fuzzy)은 빈 자리에만 쓴다: 종전엔 "신고" 값이 "신고인" 옆 "주소 (전화번호 )" 를 덮었다
 * - 칸 줄이 모두 "※" 로 시작하면 안내 글 칸, 고르기 표지 둘 이상과 항목 이름뿐이거나 한 줄에 네모 표지가 둘 이상이면 고르기 칸이다(종전엔 "기타" 값이 "※ 송달불능된 경우…" 를 지웠다)
 * - 줄이 둘 이상이고 그 가운데 빈 이름표·날인 줄이 있으면 칸 전체가 작은 서식이다. 종전엔 "성 명 : (인)·주 소 :·주민등록번호 :" 세 줄이 값 하나로 덮였다
 * - 이름표 칸 바로 아래가 빈 값 칸(belowBlank)이거나 옆 칸이 아래 행에서 이름표 여럿으로 갈리는 묶음 머리(groupHead)면 옆 칸의 이름표 꼴 글은
 *   다른 칸의 이름이다("검침 시간대 | 항목 구분"·"계 | 부가가치세"·"분 야 | 토목분야")
 * 다시 채우는 값("성명 | 홍길동")은 그대로 덮는다
 */
export function keepReason(valueLines: string[], fuzzy: boolean, belowBlank = false, groupHead = false): Kept["reason"] | undefined {
  if (isBlankSlot(valueLines)) return undefined
  const live = valueLines.filter(l => l.trim())
  if (live.every(l => /^\s*※/.test(l))) return "note"
  if (live.every(l => CHOICE_LINE_RE.test(l)) && (live.join(" ").match(CHOICE_MARK_RE)?.length ?? 0) >= 2) return "choice"
  if (live.some(l => CHOICE_PAIR_RE.test(l))) return "choice"
  if (UNIT_HEAD_RE.test(live.join(" ").trim())) return "head"
  if (hasFormLine(live)) return "form"
  if (fuzzy) return "fuzzy"
  return (belowBlank || groupHead) && isLabelCell(valueLines.join(" ")) ? "head" : undefined
}

/** 묶음 머리 아래 칸 글: 여러 행에 걸친 이름표 옆 칸 바로 아래(이름표가 걸친 행 안) 그 칸 폭에 든 칸들. 둘 이상이고 모두 이름표 꼴이면
 *  옆 칸은 하위 머리를 묶는 머리다("분 야 | 토목분야" 아래 "교량 및 터널 | 수리시설 | 항만"). 칸 글만으로는 다시 채운 값과 못 가른다 */
export function isGroupHeadBelow(subTexts: string[]): boolean {
  return subTexts.length >= 2 && subTexts.every(t => t.trim() !== "" && isLabelCell(t))
}

/** 이름 끝의 한글 단위 괄호("(명)"·"(억 원)") */
const UNIT_END_RE = /[(（]\s*(?:단위\s*[:：]\s*)?(?:[십백천만억조]*\s*원|명|개|건|회|대|부|점|가구|세대)\s*[)）]$/

/** 이름표와 옆 칸이 둘 다 단위 괄호로 끝나면 열 머리가 나란히 놓인 것이다("소화기(개) | 단독경보형 감지기(개)"). 옆 칸은 값 자리가 아니다 */
export const isUnitHeadPair = (label: string, beside: string): boolean => UNIT_END_RE.test(label.trim()) && UNIT_END_RE.test(beside.trim())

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
    const name = original.get(k.key) ?? k.key
    warnings.push(k.reason === "fuzzy"
      ? `입력 "${name}" 의 값은 넣지 않았습니다: 이름이 앞부분만 같은 칸 "${label}" ${k.where} 자리(${at})는 글이 든 다른 칸이라 덮지 않았습니다. 넣을 칸 이름을 문서에 적힌 그대로 주세요`
      : k.reason === "note"
        ? `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 안내 글(※)만 든 칸이라 덮지 않았습니다`
        : k.reason === "form"
          ? `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 이름표나 서명란이 따로 있는 칸이라 덮지 않았습니다. 칸 안 이름표 이름으로 주세요`
          : k.reason === "box"
          ? `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 양식 선택 상자가 든 칸이라 덮지 않았습니다. 상자는 한글에서 고르세요`
          : k.reason === "choice"
          ? `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 고르기 칸이라 덮지 않았습니다${/[□☐☑[]/.test(k.text) ? `. 고를 항목 이름을 키로 "☑" 를 주세요` : `. 이 표지(○)는 채우기로 고를 수 없으니 patch 로 고치세요`}`
          : `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" 옆 자리(${at})는 다른 칸의 이름이라 덮지 않았습니다`)
  }
}
