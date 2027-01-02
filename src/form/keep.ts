/** 값 칸을 덮지 않을 자리 판정 (52차): 이름이 앞부분만 같은 칸·다른 칸의 이름인 칸. filler.ts·filler-hwpx.ts 공용 */

import { endsWithLabelKeyword, isBlankValue, isChoiceText, isDatePlaceholder, isItemHead, isLabelCell, isNameSubLabel, readableText, SIGN_ONLY_RE, withoutItemNo, labelForm } from "./recognize.js"
import { ADDRESS_NAME_RE, cellValueSlot, hasLabelKeyword, isKeywordLabel, isPrintedName, labelBase, labelNames, normalizeLabel, SEAL_TAIL_RE, signSlot, type FillInput, type ValueCursor } from "./match.js"
import { isBlankOnly, parenBlanks, withoutParenBlanks, type BlankItem } from "./paren-blank.js"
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

/** 빈 자리에 적어 둔 본보기 글자("○○○"·"000-0000"·"20 . . .") */
const SAMPLE_RE = /^\s*(?:(?:19|20)(?=[\s.]))?[\s○〇◯0.\-~:/()]*$/

/** 값으로 바꾸는 줄(lines)에 다른 글이 있었으면 그 글을 기록에 남긴다 (FormField.replaced). 종전엔 이름으로 알아보지 못한 옆 칸 이름("국내 판매" 옆
 *  "국외 판매")을 덮고도 말이 없었다 */
export function noteReplaced(record: FormField, lines: string[]): FormField {
  const text = lines.join(" ").replace(/\s+/g, " ").trim()
  if (!isBlankSlot(lines) && !SAMPLE_RE.test(text) && text !== record.value.trim()) record.replaced = text
  return record
}

/** 이미 글이 있던 자리를 값으로 바꾼 것을 알리는 줄 (명령줄 · MCP 공용, 없으면 빈 배열). mask: 있던 글을 싣지 않는다 */
export function replacedNote(filled: FormField[], mask = false): string[] {
  const hits = filled.filter(f => f.replaced !== undefined), SHOWN = 10
  if (hits.length === 0) return []
  const places = hits.slice(0, SHOWN).map(({ label, target: t, replaced }) => {
    const at = [...(t ? [`표 ${t.table}·행 ${t.row}·열 ${t.col}`] : []), ...(mask ? [] : [`글 "${replaced!.length > 30 ? replaced!.slice(0, 30) + "…" : replaced}"`])].join(", ")
    return `"${label.replace(/\s+/g, " ").trim()}"${at && `(${at})`}`
  })
  return [`이미 글이 있던 자리 ${hits.length}곳을 값으로 바꿨습니다: ${places.join(", ")}${hits.length > SHOWN ? ` 외 ${hits.length - SHOWN}곳` : ""}. 다른 칸의 이름을 덮지 않았는지 보세요`]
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
  return groupHead || (belowBlank && isLabelCell(labelForm(valueLines.join(" ")))) ? "head" : undefined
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
const UNIT_END_RE = /[(（]\s*(?:단위\s*[:：]\s*)?(?:(?:[십백천만억조]+\s*)?원|명|개|건|회|대|부|점|가구|세대)\s*[)）]$/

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
          ? `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 고르기 칸이라 덮지 않았습니다${/[□☐☑[［]/.test(k.text) ? `. 고를 항목 이름을 키로 "☑" 를 주세요` : `. 이 표지(○)는 채우기로 고를 수 없으니 patch 로 고치세요`}`
          : `입력 "${name}" 의 값은 넣지 않았습니다: 칸 "${label}" ${k.where} 자리(${at})는 다른 칸의 이름이라 덮지 않았습니다`)
  }
}

type Span = { rowSpan: number; colSpan: number }

/** 이름표 칸 안, 이름 뒤에 적어도 되는가. below: 이름표 칸 바로 아래에서 그 폭 안에 드는 칸 글.
 *  아래가 이름표 둘 이상으로 갈리면 묶음 머리("구매 현황" 아래 "총 가구수 | 소화기 수")라 적지 않는다. rowHead: 왼쪽에 여러 행에 걸친 행 머리가 있는 행이면
 *  "신청인 | 소재지" 아래 "전화 | 팩스" 처럼 이름표 칸을 쌓은 서식이라 적는다. 괄호 빈칸이 딸린 이름("사업장 소재지⏎(전화번호: )")도 적는 칸이다.
 *  top: 표 첫 행이 모두 이름표인 행. 바로 아래도 이름표이고 그 아래로 같은 폭의 자료 칸(next)이 이어지지 않을 때만 열 머리가 아니라 이름표 칸을 쌓은
 *  서식("성명 | 생년월일" 아래 "주소 | 전화번호")이다. row: 그 행의 칸들. 첫 칸 말고도 이 칸보다 아래까지 내려가는 칸이 있으면 여러 단 머리라, 아래가 갈리는
 *  칸("과태료 금액" 아래 "1차 | 2차 | 3차")은 묶음 머리다 */
export const canFillInLabel = (label: Span, below: string[], rowHead: boolean, top: boolean, next: { colSpan: number; text: string } | undefined, row: Span[]): boolean =>
  (below.filter(t => isLabelCell(t) && !SIGN_ONLY_RE.test(t.trim())).length < 2 || rowHead) && !(below.length > 1 && row.some((c, i) => i > 0 && c.rowSpan > label.rowSpan)) && (!top || (below.every(isLabelCell) && (!next || next.colSpan !== label.colSpan || isKeywordLabel(next.text))))

/** 이름 아래의 괄호 설명 한 줄("(외국인은 국적)") */
const isNameNote = (line: string): boolean => /^\s*[(（]\s*[^()（）\s][^()（）]*[)）]\s*$/.test(line)

/** 이름표 칸 안에 적을 때 값이 뒤에 놓일 줄: 이름 한 줄이거나, 아래가 괄호 설명 한 줄뿐인 이름("생년월일⏎(외국인은 국적)")의 첫 줄. 서명란 줄은 날인 표시 앞이
 *  값 자리라 아니고, 단위 한 글자("동⏎(무허가  동)")는 이름이 아니다. lines: 빈 줄과 괄호 빈칸 줄을 뺀 칸 줄 */
export const nameLine = (lines: string[]): string | undefined =>
  (lines.length === 1 || (lines.length === 2 && lines[0].replace(/\s/g, "").length > 1 && isNameNote(lines[1]))) && !signSlot(lines[0]) ? lines[0] : undefined

/** 이름으로 인쇄된 글인가: 이름 낱말이 들었거나 그 낱말로 끝나는 글, 서식에 이름으로만 인쇄되는 말("직업"·"사업장명"), 주소를 묻는 이름, 글자별로 나눠 적는
 *  "한글"·"영문". 이름표 꼴(isLabelCell)이어도 짧은 한글 값("국립농업과학원"·"연구사")은 아니다 */
export const isNameText = (text: string): boolean => {
  const t = withoutParenBlanks(text).trim(), base = labelBase(t) ?? t
  return isLabelCell(t) && !/학교/.test(t) && (hasLabelKeyword(base) || /[가-힣]{3}(?<!공휴|요)일$/.test(base.replace(/\s/g, "")) || endsWithLabelKeyword(base.replace(/\s/g, "").slice(-15)) || isPrintedName("", t) || isNameSubLabel(2, t) ||
    ADDRESS_NAME_RE.test(t) || /^[(（]?\s*(?:한\s*글|국\s*문|한\s*자|영\s*문)\s*[)）]?$/.test(t))
}

/** 이름 칸 묶음에 든 칸 글의 갈래. label: 이름표 꼴, named: 이름표 꼴은 아니어도 제 이름이 있거나("기관ㆍ단체 또는 법인명"·"성별 [ ] 남 [ ] 여") 적는 칸이 아닌 것
 *  ("처리기간 15일"), slot: 왼쪽 이름의 값 자리("년 월 일부터"·"[ ] 계좌입금"·"성명 : (서명 또는 인)"), value: 비었거나 값이 적힌 칸 */
function blockText(text: string): "label" | "named" | "slot" | "value" {
  const t = withoutParenBlanks(text).trim(), digit = /\d/.test(withoutItemNo(t).replace(/[(（][^()（）]*[)）]$/, ""))
  if (SEAL_TAIL_RE.test(t) || SIGN_ONLY_RE.test(t) || (t.includes("년") && isDatePlaceholder(t))) return "slot"
  if (!text.trim() || /^\d/.test(withoutItemNo(t))) return "value"
  if (isLabelCell(t)) return digit || /^처리\s*기간\s*\S/.test(t) ? "named" : "label"
  const choice = /[□☐]|[[［]\s*[\]］]/.test(t)
  if (!t || /^※/.test(t) || isDatePlaceholder(t) || (/^[[［(（□☐]/.test(t) && (choice || !digit))) return "slot"
  return choice || (t.length <= 40 && !digit && /^[\p{L}\p{N}]/u.test(t)) ? "named" : "value"
}

/** 값 칸이 따로 없는 묶음의 이름 칸: "신청인"(4행) 오른쪽이 "조합명 | 납세고유번호" / "출자금 총액 | 존속기간" / "주소" 처럼 이름뿐이면 저마다 이름 뒤가 값 자리다.
 *  빈 칸이나 값이 없고 절반 넘게 이름 글이어야 한다: 채운 표("소속 | 성명" / "총무과 | 홍길동")는 절반까지다. 마지막 줄 두 칸 이상의 바로 아래가 같은 폭의 빈 칸이나
 *  값이면 여러 단 열 머리다. 이름 글이 아니고 아래가 둘 이상으로 갈리는 칸("수익사업 승인서" 아래 "발급일 | 발급번호")은 묶음 머리라 뺀다. 마흔 행 넘는 묶음은 보지 않는다.
 *  행 머리가 없어도 같은 자리에서 갈린 줄이 둘 이상이면("사업장명 | 사업의 종류" / "대표자 성명 | 생년월일") 그 줄들을 한 묶음으로 본다. 아래에 같은 폭의 값 칸이
 *  둘 이상 있는 줄이 끼면 머리 줄과 자료다.
 *  종전엔 표 첫 행의 묶음을 열 머리로 읽어 "성명" 값이 아래의 "죄 명" 을 덮었고, "설계자" 값이 옆 이름 "제작자" 를 덮었다 */
export function nameBlockCells<T extends Span>(cells: Array<{ row: number; col: number; cell: T }>, textOf: (cell: T) => string): Set<T> {
  const out = new Set<T>(), rows = new Map<number, typeof cells>()
  for (const c of cells) {
    const row = rows.get(c.row)
    if (row) row.push(c)
    else rows.set(c.row, [c])
  }
  for (const row of rows.values()) row.sort((a, b) => a.col - b.col)
  const once = <R>(test: (text: string) => R) => {
    const seen = new Map<T, R>()
    return (cell: T): R => seen.get(cell) ?? (seen.set(cell, test(labelForm(textOf(cell)))), seen.get(cell)!)
  }
  const kind = once(blockText), isName = once(isNameText)
  /** 이름 글이 절반을 넘는 묶음의 이름표를 담는다. 옆이 제 값 자리인 이름은 셀 때만 넣는다 */
  const settle = (lines: T[][], block = new Set(lines.flat())): void => {
    if ([...block].filter(isName).length * 2 <= block.size) return
    for (const line of lines) for (const [k, cell] of line.entries()) {
      if (block.has(cell) && kind(cell) === "label" && !(line[k + 1] && kind(line[k + 1]) === "slot")) out.add(cell)
    }
  }
  /** 줄의 칸 둘 이상이 바로 아래(at 행)에 같은 폭의 값 칸을 두었는가: 쌓은 이름이 아니라 대장의 열 머리다 */
  const headsOver = (line: typeof cells, at: number, isValue: (cell: T) => boolean): boolean => {
    const under = new Map((rows.get(at) ?? []).map(c => [c.col, c.cell]))
    return line.filter(c => { const b = under.get(c.col); return b?.colSpan === c.cell.colSpan && isValue(b) }).length > 1
  }
  for (const [top, row] of rows) for (const [i, head] of row.entries()) {
    const end = top + head.cell.rowSpan
    if (head.cell.rowSpan < 2 || head.cell.rowSpan > 40) continue
    const block = new Set<T>(), lines: T[][] = [], lowest: typeof cells = []
    let r = top, last: typeof cells = []
    for (; r < end; r++) {
      const line = r === top ? row.slice(i + 1) : rows.get(r) ?? [], over = last
      if (!line.every(c => c.col > head.col && c.cell.rowSpan <= end - r && kind(c.cell) !== "value")) break
      for (const g of over) if (!isName(g.cell) && line.filter(c => c.col >= g.col && c.col + c.cell.colSpan <= g.col + g.cell.colSpan).length > 1) block.delete(g.cell)
      for (const c of line) {
        if (c.cell.rowSpan === 1) block.add(c.cell)
        if (r + c.cell.rowSpan === end) lowest.push(c)
      }
      lines.push(line.map(c => c.cell))
      last = line
    }
    if (r === end && !headsOver(lowest, end, cell => !isName(cell))) settle(lines, block)
  }
  const splits = new Map<string, Array<typeof cells>>()
  for (const row of rows.values()) {
    let from = row.length
    while (from > 0 && row[from - 1].cell.rowSpan === 1) from--
    const line = row.slice(from), key = line.map(c => `${c.col}x${c.cell.colSpan}`).join(), same = splits.get(key)
    if (same) same.push(line)
    else if (line.length > 1) splits.set(key, [line])
  }
  for (const lines of splits.values()) {
    if (lines.length < 2 || !lines.every(line => line.every(c => kind(c.cell) === "label" || kind(c.cell) === "named") && !headsOver(line, line[0].row + 1, cell => kind(cell) === "value"))) continue
    // "이름 | 값" 이 이어진 줄이면 오른쪽 칸은 이름 글이 절반까지다("제목 | 상장번호 알림" / "대표자 | 홍길동")
    if (lines[0].length % 2 === 0 && lines[0].some((_, k) => k % 2 === 1 && lines.filter(line => isName(line[k].cell)).length * 2 <= lines.length)) continue
    settle(lines.map(line => line.map(c => c.cell)))
  }
  return out
}

/** 줄에 놓인 칸. col: 시작 열, lines: 칸 문단 글 */
export interface Placed { col: number; colSpan: number; lines: string[] }

/** 바로 아래 빈 칸이 값 자리인 열 머리인가(대장·명단의 "소재지 | 면적 | 비고" 아래 빈 줄). heads: 이 이름표 칸과 같은 행에서 끝나는 칸, below: 그 다음 행에서 시작하는 칸(열 차례).
 *  글이 든 머리 둘 이상의 아래가 같은 열·같은 폭의 빈 칸일 때다. 아래 줄이 모두 비었거나(줄 사이 띄움일 수 있다) 빈 칸 왼쪽이 다른 이름이면("주소 | (빈칸)") 셋 이상이라야
 *  한다. 종전엔 머리 칸 안에 "비고 값" 으로 적었다 */
export function isHeadOverSlot(col: number, heads: Placed[], below: Placed[]): boolean {
  const at = new Map(below.map((b, i) => [b.col, i])), text = (p: Placed | undefined): string => p?.lines.join(" ").trim() ?? ""
  const open = (h: Placed): boolean => {
    const b = below[at.get(h.col) ?? -1]
    return b?.colSpan === h.colSpan && isBlankBelow(b.lines) && !b.lines.some(l => parenBlanks(l).length)
  }
  const opened = heads.filter(h => text(h) && open(h))
  if (!opened.some(h => h.col === col)) return false
  return opened.length > 2 || (opened.length === 2 && below.some(b => text(b)) && !isNameText(text(below[at.get(col)! - 1])))
}

/** 이름을 글자별로 나눠 적는 서식에서 윗이름의 값이 들어갈 칸인가: "성 명"(2행) 옆 "한글"(아래 "한자"), "성 명 | 한글 | 영문", "명칭 | (한글)", 한 칸 두 줄
 *  "(한글)⏎(한자)". 괄호 없는 "한글"은 값일 때도 있어("언어 | 한글") 둘레로 가른다. 종전엔 "성명" 값을 넣지 못하거나 두 줄을 지웠다 */
export const isHangulSlot = (label: Span, beside: Span, lines: string[], after: string | undefined): boolean => {
  const [text = "", ...rest] = lines.filter(l => l.trim())
  return /^[(（]?\s*(?:한\s*글|국\s*문)\s*[)）]?$/.test(text.trim()) && rest.length < 2 && rest.every(l => /^[(（]\s*한\s*자\s*[)）]$/.test(l.trim()))
    && (/[(（]/.test(text) || label.rowSpan > beside.rowSpan || /^(?:한\s*자|영\s*문)$/.test(after?.trim() ?? ""))
}

/** 두 이름 사이의 빗금 칸인가("도로명주소 | / | 홈페이지 주소"). 줄 끝의 "/" 는 값 자리다("부서/직위 | /"). 종전엔 "도로명주소" 값이 빗금을 지우고 들어갔다 */
export const isDivider = (text: string, after: string | undefined): boolean => text.trim() === "/" && after !== undefined

/** 줄의 오른쪽 끝 이름 칸이 한 칸 폭이어도 이름 뒤에 적는 칸임을 보여 주는 왼쪽 칸: 여러 행이나 칸에 걸친 이름표(행 머리)이거나 두 이름 사이의 빗금 */
export const isEndLead = (cell: Span, text: string): boolean => text.trim() === "/" || ((cell.rowSpan > 1 || cell.colSpan > 1) && isLabelCell(text))

/** "한글" 칸 옆이 윗이름의 값 칸인가: 비었거나 이미 적은 값("홍길동")이면 그 칸에 쓴다. 다른 이름·고르기·사진 칸이면 아니다: 값은 "한글" 뒤에 적는다 */
export const isHangulValue = (lines: string[]): boolean =>
  isBlankSlot(lines) || !(isNameText(lines.join(" ")) || lines.some(l => /[□☐]|[[［]\s*[\]］]|^\s*(?:[(（]\s*)?사\s*진/.test(l)))

/** 이름표 꼴이 아니어도 입력 이름과 꼭 같고 옆이 빈 값 칸이면 이름표인 칸: 숫자 번호가 앞에 인쇄된 이름("1. 사 업 명")과 서른 자 넘는 이름 */
export function isGivenName(raw: string, values: ValueCursor, beside: string[] | undefined): boolean {
  if (!beside) return false
  const whole = normalizeLabel(raw), names = whole.length > 30 ? [whole] : isLabelCell(withoutItemNo(raw)) ? labelNames(raw) : []
  return names.some(n => values.has(n)) && isBlankSlot(beside)
}

/** 여러 행에 걸친 이름표 옆이 그보다 적은 행의 이름표면 묶음 이름이다("신청인" 3행 | "성명" · "주소"). 인식은 이 칸을 입력란으로 내지 않는다. 종전엔
 *  채우기만 묶음 칸 안에 "신청인 홍길동" 으로 적어, 서명란 "신청인      (서명 또는 인)" 이 비었다. 행의 첫 칸이 아니면 옆보다 훨씬 좁을 때만이다:
 *  "신고인 | 주소(소재지) | 전화번호" 의 넓은 가운데 칸은 이름 뒤가 값 자리다 */
export const isGroupName = (label: Span, first: boolean, beside: Span): boolean =>
  label.rowSpan > beside.rowSpan && (first || label.colSpan * 2 <= beside.colSpan)

/** 그런 칸이 묶음 이름이 아니라 여러 단 열 머리("번호" 2행 | "입사 관련" 아래 "입사일 | 신고일")인가: 같은 행에서 끝나는 칸(heads)마다 글이 있다. 그 아래 빈 칸이
 *  값 자리다(isHeadOverSlot). 결재란("주무관 | 홍길동 | (빈칸)")이나 빈 입력란이 섞인 묶음("신고인" 아래 "사무소 소재지 | (전화번호:   )")은 아니다 */
export const isTallHead = (heads: Placed[]): boolean => heads.every(h => h.lines.some(l => l.trim() && !isBlankOnly(l)))

/** 열 머리보다 좁은 아래 칸에 글이 있으면 그 칸은 묶음 머리("공동구매 현황" 3칸)의 하위 머리("총 가구수" · "소화기(개)")다. 값 자리가 아니다.
 *  종전엔 묶음 머리 값이 첫 하위 머리를 덮었다. 빈 칸이나 시각·날짜("일시" 아래 "10:00~10:05"·"8.27(목)")면 쓴다 */
const isUnderGroupHead = (headSpan: number, cellSpan: number, lines: string[]): boolean =>
  cellSpan < headSpan && !isBlankSlot(lines) && !/^\s*\d{1,2}(?::\d{2}|\.\s?\d{1,2})/.test(lines.join(""))

/** 열 머리 아래 칸이 그 머리의 값 자리가 아닌 이유. 머리보다 넓은 칸의 글은 여러 열에 걸친 원고·안내문이다(종전엔 "카테고리" 값이 아래 원고 전체를 덮었다) */
export const notUnderHead = (headSpan: number, cellSpan: number, lines: string[]): Kept["reason"] | undefined =>
  isUnderGroupHead(headSpan, cellSpan, lines) ? "head" : cellSpan > headSpan && !isBlankSlot(lines) ? "wide" : undefined

/** 열 머리 아래 줄의 칸이 왼쪽 이름의 값 자리인가: 머리보다 넓고 바로 왼쪽이 이름표다(대장 아래 "사망 경위 | (빈칸)"). 종전엔 대장 줄보다 많은 배열
 *  값이 그 칸에 들어갔다 */
export const isBesideName = (headSpan: number, cellSpan: number, left: () => string): boolean => cellSpan > headSpan && isLabelCell(left())

/** 행마다 칸이 시작하는 열들 (bodyEnd 입력). 한 칸이 다 차지한 줄은 "" */
export function rowShapes(rows: number, cells: Array<{ row: number; col: number; rowSpan: number }>): string[] {
  const starts = Array.from({ length: rows }, () => [] as number[])
  for (const c of cells) for (let y = c.row; y < Math.min(c.row + c.rowSpan, rows); y++) starts[y].push(c.col)
  return starts.map(s => s.length > 1 ? s.sort((a, b) => a - b).join() : "")
}

/** 열 머리 행 head 의 자료 줄이 끝나는 행. 한 칸이 다 차지한 줄 바로 뒤에서 칸 나눔이 처음 보는 꼴이면 다음 구역이다("보고자 | (서명 또는 인)" · "법인명 | 소재지").
 *  첫 자료 칸이 빈 열은 여기서 멈춘다: 종전엔 줄 수보다 많은 배열 값이 그 구역의 이름과 서명란에 들어갔다. 이미 적힌 시간표("2부" 줄 뒤의 "세션 1")는 자료가 이어진다 */
export function bodyEnd(shapes: string[], head: number, isHead: (row: number) => boolean): number {
  const seen = new Set<string>()
  let r = head + 1
  for (let wide = false; r < shapes.length && !isHead(r) && (!wide || !shapes[r] || seen.has(shapes[r])); wide = !shapes[r++]) seen.add(shapes[r])
  return r
}

/** 둘째 행이 표 폭 전체의 한 칸이라 첫 행이 열 머리가 아닌가. 빈 칸이면 줄 사이 띄움이다("접수번호 | 접수일시" 아래. 종전엔 "접수번호" 값을 그 띄움 줄에 적었다).
 *  글이면 두 칸짜리 첫 행이 "이름표 | 값" 이다("카테고리 | 구정소식" 아래 소식지 원고). 옆 칸이 이름 낱말을 품은 이름표("신청인 | 대표자")면 아니다.
 *  first: 첫 행 칸, below: 둘째 행 칸 (글과 열 병합) */
export const isPairOverBody = (first: Array<{ text: string; colSpan: number }>, below: Array<{ text: string; colSpan: number }>): boolean =>
  first.length > 1 && below.length === 1 && below[0].colSpan >= first.reduce((n, c) => n + c.colSpan, 0)
    && (!below[0].text.trim() || (first.length === 2 && !isBlankSlot([below[0].text]) && !isKeywordLabel(first[1].text)))
