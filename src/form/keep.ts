/** 값 칸을 덮지 않을 자리 판정 (52차): 이름이 앞부분만 같은 칸·다른 칸의 이름인 칸. filler.ts·filler-hwpx.ts 공용 */

import { isBlankValue, isChoiceText, isDatePlaceholder, isItemHead, isLabelCell, readableText } from "./recognize.js"
import { cellValueSlot, isKeywordLabel, labelNames, normalizeLabel, signSlot, type FillInput, type ValueCursor } from "./match.js"
import { isBlankOnly, parenBlanks, type BlankItem } from "./paren-blank.js"
import type { FormField } from "../types.js"

/** 값 칸이 빈 자리인가: 빈칸·밑줄·괄호 빈칸·날짜 자리표시, 또는 칸 끝 날인·단위·칸 안 이름표 앞 값 자리가 빈 칸. lines: 칸 문단 글.
 *  "(전화번호:    )" 줄은 제 이름의 값 자리라 빼고 본다 */
export function isBlankSlot(lines: string[]): boolean {
  const live = lines.filter(l => l.trim() && !isBlankOnly(l))
  const text = live.join(" ")
  if (isBlankValue(text) || isDatePlaceholder(text)) return true
  if (live.length !== 1) return false
  const slot = cellValueSlot(live[0])
  return !!slot && !live[0].slice(slot.start, slot.end).trim()
}

/** 괄호 빈칸이 든 칸. own: 괄호 빈칸을 뺀 칸 글, head: 열 머리 행의 칸인가, beside·below: 바로 옆·아래 칸의 줄 */
export interface BlankPlace { own: string; head: boolean; beside?: string[]; below?: string[] }

/** 이름표에 딸린 괄호 빈칸인가("주소⏎(전화번호 :    )") */
const isNamedPlace = (own: string): boolean => !/[:：]/.test(own) && isLabelCell(own)

/** 적는 자리가 아닌 괄호를 가르는 함수: 열 머리이거나 옆이 빈 값 칸인 이름표의 쌍점 없는 괄호("주소(전화번호 )")는 이름의 설명이고, 쌍점이 있어도
 *  열 머리 아래가 빈 값 칸이면 거기가 값 자리다 */
export function blankNote({ own, head, beside, below }: BlankPlace): (item: BlankItem) => boolean {
  const named = isNamedPlace(own)
  const note = named && (head || (!!beside && isBlankSlot(beside))), under = named && head && !!below && isBlankSlot(below)
  return item => (item.colon ? under : note)
}

/**
 * 칸의 괄호 빈칸마다 적을 키와 값을 고른다 (두 채우기 경로 공용). ownCells: 제 칸이 따로 있어 괄호 빈칸에는 적지 않을 키.
 * 이름표에 딸린 빈칸의 값 하나는 한 곳에만 적는다: 나머지는 다른 사람의 칸이다. 그 이름표의 값도 주어진 첫 자리를 고르고("주소⏎(전화번호: )" 의 전화번호는
 * 주소와 같은 칸에), 없으면 첫 자리다. 그래서 표를 다 본 뒤(finish)에 적는다
 */
export class BlankPicker {
  private homes = new Map<string, { given: boolean; write: () => void }>()

  constructor(private values: ValueCursor, private matched: Set<string>, private ownCells: Set<string>, private blocked?: Set<string>) {}

  /** 괄호 빈칸이 든 칸 하나. write 는 items 의 i 번째 자리에 적는 함수 */
  pick(place: BlankPlace, items: BlankItem[], write: (i: number, key: string, value: string) => void): void {
    const named = isNamedPlace(place.own), isNote = blankNote(place)
    const given = named && labelNames(place.own).some(k => this.values.has(k) && !this.blocked?.has(k))
    for (const [i, item] of items.entries()) {
      const key = normalizeLabel(item.name), value = isNote(item) || this.blocked?.has(key) || this.ownCells.has(key) ? undefined : this.values.consume(key)
      if (value === undefined) continue
      this.matched.add(key)
      if (!named || this.values.isArray(key)) write(i, key, value)
      else if (!this.homes.has(key) || (given && !this.homes.get(key)!.given)) this.homes.set(key, { given, write: () => write(i, key, value) })
    }
  }

  finish(): void {
    for (const home of this.homes.values()) home.write()
  }
}

/** 덮지 않아 넣지 못한 자리 (52차): fuzzy 는 이름이 앞부분만 같은 칸, head 는 다른 칸의 이름인 칸, note 는 안내 글(※)만 든 칸,
 *  wide 는 머리보다 넓은 아래 칸의 글, form 은 빈 이름표·날인 줄이 든 여러 줄 칸, choice 는 고르기 표지(□·○·[ ], 이미 고른 ☑·[√] 포함)만 든 칸, box 는 양식 선택 상자·라디오 단추 개체가 든 칸(HWPX) */
export interface Kept { key: string; label: string; text: string; reason: "fuzzy" | "head" | "wide" | "note" | "form" | "choice" | "box"; where: "옆" | "아래" | "뒤"; target?: FormField["target"] }

/** 다른 칸의 머리글: "교육시간 (단위: 시간)"·"1일 과징금(단위: 원)" */
const UNIT_HEAD_RE = /^[^()（）]{1,20}[(（]\s*단위\s*[:：][^()（）]*[)）]$/

/** 세 글자 넘는 이름표 꼴 줄인가 */
const isNameLine = (line: string): boolean => line.replace(/\s/g, "").length >= 3 && isLabelCell(line) && !isDatePlaceholder(line)

/** 여러 줄 칸에 채울 자리가 따로 있는가: 날인 줄("군검사      (서명 또는 인)"·"(서명 또는 인)")·밑줄 빈칸 줄("총 ____ 천원")이나 빈 이름표 줄("주 소 :"). 쌍점 뒤가 비어도
 *  다음 줄에 글이 오면("비고 :" 아래 설명, "- 논의사항 :" 아래 항목) 소제목이라 세지 않는다 */
function hasFormLine(live: string[]): boolean {
  // 이름 줄 아래가 빈자리 줄("허가연월일" 아래 "년  월  일"·"총신의 길이" 아래 "㎝")이면 제 이름이 있는 다른 칸이다
  if (live.length === 2 && isNameLine(live[0]) && isBlankSlot([live[1]])) return true
  const kind = live.map(l => {
    if (/_{3,}/.test(l) || parenBlanks(l).length) return "sign"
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
 * - 이름표 꼴이 아닌 한 줄과 "(전화번호:    )" 줄뿐이면 앞줄만 보고 정한다: 쓸 때도 그 줄만 바꾼다
 * 다시 채우는 값("성명 | 홍길동")은 그대로 덮는다
 */
export function keepReason(valueLines: string[], fuzzy: boolean, belowBlank = false, groupHead = false): Kept["reason"] | undefined {
  if (isBlankSlot(valueLines)) return undefined
  const all = valueLines.filter(l => l.trim()), own = all.filter(l => !isBlankOnly(l)), live = (own.length === 1 && !isNameLine(own[0]) ? own : all).map(readableText)
  if (live.every(l => /^\s*※/.test(l))) return "note"
  if (isChoiceText(live.join("\n"))) return "choice"
  if (UNIT_HEAD_RE.test(live.join(" ").trim())) return "head"
  if (hasFormLine(live)) return "form"
  if (fuzzy) return "fuzzy"
  return groupHead || (belowBlank && isLabelCell(valueLines.join(" "))) ? "head" : undefined
}

/** 이름표 바로 아래 칸이 빈 값 칸인가. "결재일시 :" 처럼 쌍점으로 끝나는 칸은 빈 값 칸이 아니라 다음 이름표다: 종전엔 "문서번호 : | 인사과-34438" 의
 *  값 칸을 옆 머리로 보아 쓰지 않았다 */
export const isBlankBelow = (lines: string[]): boolean => isBlankSlot(lines) && !/[:：]\s*$/.test(lines.join(""))

/** 묶음 머리 아래 칸 글: 여러 행에 걸친 이름표 옆 칸 바로 아래(이름표가 걸친 행 안) 그 칸 폭에 든 칸들. 둘 이상이고 모두 이름표 꼴이면
 *  옆 칸은 하위 머리를 묶는 머리다("분 야 | 토목분야" 아래 "교량 및 터널 | 수리시설 | 항만"). 칸 글만으로는 다시 채운 값과 못 가른다 */
export function isGroupHeadBelow(subTexts: string[]): boolean {
  return subTexts.length >= 2 && subTexts.every(t => t.trim() !== "" && isLabelCell(t))
}

/** 여러 행에 걸친 이름표 옆에 이름표가 세로로 놓이고([글, 오른쪽 칸 글] 줄마다) 그 오른쪽이 모두 값이면 하위 이름표다("소요 재원" 3행 | "총규모" · "재원별 규모" |
 *  "총 844 백만원" · "□ 국비 …"). 종전엔 "소요 재원" 값이 "총규모" 를 덮었다 */
export const isStackedHead = (rows: Array<[string, string | undefined]>): boolean =>
  rows.length >= 2 && rows.every(([head, value]) => isLabelCell(head) && !!value?.trim() && !isLabelCell(value))

/** 이름 끝의 한글 단위 괄호("(명)"·"(억 원)") */
const UNIT_END_RE = /[(（]\s*(?:단위\s*[:：]\s*)?(?:[십백천만억조]*\s*원|명|개|건|회|대|부|점|가구|세대)\s*[)）]$/

/** 이름표와 옆 칸이 둘 다 단위 괄호로 끝나거나("소화기(개) | 단독경보형 감지기(개)") 둘 다 번호 항목명이면("㉝ 가산세 계 | ㉞ 기신고ㆍ결정ㆍ경정 세액") 열 머리가
 *  나란히 놓인 것이다. 옆 칸은 값 자리가 아니다 */
export const isHeadPair = (label: string, beside: string): boolean =>
  (UNIT_END_RE.test(label.trim()) && UNIT_END_RE.test(beside.trim())) || (isItemHead(label) && isItemHead(beside))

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
      : k.reason === "wide"
        ? `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 여러 열에 걸친 칸의 글이라 덮지 않았습니다`
      : k.reason === "note"
        ? `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 안내 글(※)만 든 칸이라 덮지 않았습니다`
        : k.reason === "form"
          ? `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 이름표나 서명란이 따로 있는 칸이라 덮지 않았습니다. 칸 안 이름표 이름으로 주세요`
          : k.reason === "box"
          ? `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 양식 선택 상자가 든 칸이라 덮지 않았습니다. 상자는 한글에서 고르세요`
          : k.reason === "choice"
          ? `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 고르기 칸이라 덮지 않았습니다${/[□☐☑[]/.test(k.text) ? `. 고를 항목 이름을 키로 "☑" 를 주세요` : `. 이 표지(○)는 채우기로 고를 수 없으니 patch 로 고치세요`}`
          : `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 다른 칸의 이름이라 덮지 않았습니다`)
  }
}

type Span = { rowSpan: number; colSpan: number }

/** 이름표 칸 안, 이름 뒤에 적어도 되는가. below: 이름표 칸 바로 아래에서 그 폭 안에 드는 칸 글.
 *  아래가 이름표 둘 이상으로 갈리면 묶음 머리("구매 현황" 아래 "총 가구수 | 소화기 수")라 적지 않는다. rowHead: 왼쪽에 여러 행에 걸친 행 머리가 있는 행이면
 *  "신청인 | 소재지" 아래 "전화 | 팩스" 처럼 이름표 칸을 쌓은 서식이라 적는다. 괄호 빈칸이 딸린 이름("사업장 소재지⏎(전화번호: )")도 적는 칸이다.
 *  top: 표 첫 행이 모두 이름표인 행. 바로 아래도 이름표이고 그 아래로 같은 폭의 자료 칸(next)이 이어지지 않을 때만 열 머리가 아니라 이름표 칸을 쌓은
 *  서식("성명 | 생년월일" 아래 "주소 | 전화번호")이다 */
export const canFillInLabel = (label: Span, below: string[], rowHead: boolean, top: boolean, next: { colSpan: number; text: string } | undefined): boolean =>
  (below.filter(isLabelCell).length < 2 || rowHead) && (!top || (below.every(isLabelCell) && (!next || next.colSpan !== label.colSpan || isKeywordLabel(next.text))))

/** 여러 행에 걸친 이름표 옆이 그보다 적은 행의 이름표면 묶음 이름이다("신청인" 3행 | "성명" · "주소"). 인식은 이 칸을 입력란으로 내지 않는다. 종전엔
 *  채우기만 묶음 칸 안에 "신청인 홍길동" 으로 적어, 서명란 "신청인      (서명 또는 인)" 이 비었다. 행의 첫 칸이 아니면 옆보다 훨씬 좁을 때만이다:
 *  "신고인 | 주소(소재지) | 전화번호" 의 넓은 가운데 칸은 이름 뒤가 값 자리다 */
export const isGroupName = (label: Span, first: boolean, beside: Span, text: string): boolean =>
  label.rowSpan > beside.rowSpan && (first || label.colSpan * 2 <= beside.colSpan) && isLabelCell(text)

/** 열 머리보다 좁은 아래 칸에 글이 있으면 그 칸은 묶음 머리("공동구매 현황" 3칸)의 하위 머리("총 가구수" · "소화기(개)")다. 값 자리가 아니다.
 *  종전엔 묶음 머리 값이 첫 하위 머리를 덮었다. 빈 칸이나 시각·날짜("일시" 아래 "10:00~10:05"·"8.27(목)")면 쓴다 */
const isUnderGroupHead = (headSpan: number, cellSpan: number, lines: string[]): boolean =>
  cellSpan < headSpan && !isBlankSlot(lines) && !/^\s*\d{1,2}(?::\d{2}|\.\s?\d{1,2})/.test(lines.join(""))

/** 열 머리 아래 칸이 그 머리의 값 자리가 아닌 이유. 머리보다 넓은 칸의 글은 여러 열에 걸친 원고·안내문이다(종전엔 "카테고리" 값이 아래 원고 전체를 덮었다) */
export const notUnderHead = (headSpan: number, cellSpan: number, lines: string[]): Kept["reason"] | undefined =>
  isUnderGroupHead(headSpan, cellSpan, lines) ? "head" : cellSpan > headSpan && !isBlankSlot(lines) ? "wide" : undefined

/** 두 칸짜리 첫 행 아래가 표 폭 전체의 글 한 칸이면 열 머리가 아니라 "이름표 | 값" 행이다("카테고리 | 구정소식" 아래 소식지 원고). 옆 칸이 이름 낱말을 품은
 *  이름표("신청인 | 대표자")면 아니다. first: 첫 행 칸, below: 둘째 행 칸 (글과 열 병합) */
export const isPairOverBody = (first: Array<{ text: string; colSpan: number }>, below: Array<{ text: string; colSpan: number }>): boolean =>
  first.length === 2 && below.length === 1 && below[0].colSpan >= first[0].colSpan + first[1].colSpan && !isBlankSlot([below[0].text]) && !isKeywordLabel(first[1].text)
