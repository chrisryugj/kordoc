/** 양식(서식) 필드 인식 — 테이블 기반 label-value 패턴 매칭 */

import type { IRBlock, IRCell, IRTable, FormField, FormResult } from "../types.js"
import { scanInlineSegments, signSlot, normalizeLabel, isAllLabelRow, isFilledPairs, isExplainedLabel, isForeignLabel, isKeywordLabel, isPrintedName, labelBase, pairValueCells, inCellSlot, isUnitOnly, CELL_COLON_RE, type ValueCursor } from "./match.js"
import { processChartMap } from "./process-chart.js"
import { blankNote, canFillInLabel, isBlankSlot, isDivider, isEndLead, isGroupName, isHangulSlot, isHangulValue, isNameText, nameBlockCells, nameLine } from "./keep.js"
import { isBlankOnly, parenBlanks, withoutParenBlanks } from "./paren-blank.js"
import { mapPuaText } from "../shared/pua.js"
import { sanitizePua } from "../table/md-escape.js"

/** 한국 공문서 필드 라벨 키워드 */
export const LABEL_KEYWORDS = new Set([
  "성명", "이름", "주소", "전화", "전화번호", "휴대폰", "핸드폰", "연락처",
  "생년월일", "주민등록번호", "소속", "직위", "직급", "부서",
  "이메일", "팩스", "학교", "학년", "반", "번호",
  "신청인", "대표자", "담당자", "작성자", "확인자", "승인자",
  "일시", "날짜", "기간", "장소", "목적", "사유", "비고",
  "금액", "수량", "단가", "합계", "계", "소계",
  "등록기준지", "본적", "위임인", "청구사유", "소명자료",
])

/** 키워드가 하나라도 든 글 (isLabelCell). 칸마다 서너 번 보는데 키워드 44개를 하나씩 찾으면 정규식 하나의 12배가 걸렸다 */
const LABEL_KEYWORD_RE = new RegExp([...LABEL_KEYWORDS].join("|"))
/** 15자 이하이고 이름 낱말로 끝나는 글("월 임대료 납부 기간"). 한 글자 낱말("반"·"계")은 다른 낱말의 끝이기도 해서 뺀다 */
const KEYWORD_END_RE = new RegExp(`^(?=.{2,15}$).*(?:${[...LABEL_KEYWORDS].filter(k => k.length > 1).join("|")})$`)
export const endsWithLabelKeyword = (text: string): boolean => KEYWORD_END_RE.test(text.replace(/\s/g, ""))

/** 콜론 없는 영문 라벨로 인정하는 단어 (한국 공문서 병기 관행) */
const ENGLISH_LABEL_WORDS = new Set([
  "name", "date", "address", "tel", "phone", "mobile", "fax", "email", "e-mail",
  "dept", "department", "division", "title", "position", "grade", "rank",
  "birth", "nationality", "sex", "gender", "signature", "sign", "seal",
  "remarks", "note", "period", "place", "purpose", "reason", "amount", "total",
  "sum", "qty", "quantity", "unit", "no", "id", "passport",
])
const ENGLISH_STOPWORDS = new Set(["of", "the", "and", "or", "in"])

/** 수량/단위 값 형태 — "6개월"·"1억원"·"5백만원"·"2026년"·"총 844 백만원" 등은 라벨이 아님 */
const NUMERIC_VALUE_RE = /^[제총약]?\d+(?:[.,]\d+)*[십백천만억조]*(?:원|명|건|개|회|부|매|장|점|호|번|년|월|일|시|분|초|개월|주년|차례|퍼센트)?$/

/** 서술형 문장 어미 — 셀에 든 안내 문구를 라벨로 오인하지 않기 위한 컷 */
const SENTENCE_ENDING_RE = /(?:입니다|합니다|습니다|하세요|십시오|시오|바랍니다|바람|할 것|할것|하며|하고|한다|된다|됨|음|임)$/

/** 서술형 문장 어미로 끝나는가. 2~3자 명사의 끝 "임"("공임"·"운임"·"책임")은 어미가 아니다: 견적서 머리 "부품 | 공임 | 계" 가 머리 행으로
 *  잡히지 않아 "계" 값이 옆 머리 "부가가치세" 를 덮었다 (52차). "없음"·"확인됨" 같은 짧은 값은 그대로 어미로 본다 */
function isSentenceEnding(text: string): boolean {
  return SENTENCE_ENDING_RE.test(text) && !/^[가-힣]{1,2}임$/.test(text.replace(/\s/g, ""))
}

const PUA_RE = /[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}]/u
/** 한컴 전용 글자(두 자리 번호 조각·Wingdings 네모)를 표준 글자로 바꾼 글("㉖ 발행 번호"·"☑"). 종전엔 깨진 글자째로 보아 번호 붙은 옆 이름표를 값으로
 *  덮었다. 표에 없는 글자("▼" 같은 순서도 화살표)는 둔다: 지우면 인쇄된 칸이 빈 값 칸으로 보인다 */
export const readableText = (text: string): string => PUA_RE.test(text) ? mapPuaText(text) : text
/** 이름표를 마크다운과 같은 글로: 표에 없는 전용 글자는 뺀다 */
export const readableLabel = (text: string): string => PUA_RE.test(text) ? sanitizePua(text) : text

/** 서식 항목 번호(원문자 ①~㊿·㉠·㉮): 이름·값 글은 이것으로 시작하지 않는다 */
const LEADING_ITEM_NO_RE = /^[\u2460-\u2473\u3251-\u325f\u3260-\u326d\u326e-\u327b\u32b1-\u32bf]\s*/

/** 이름 앞의 항목 번호를 뺀 글("③ 주 소"·"1. 사업명"·"가) 기간"). 입력 키에는 번호 없이 이름만 적는 일이 많다 */
export const withoutItemNo = (text: string): string =>
  text.trim().replace(LEADING_ITEM_NO_RE, "").replace(/^[(（]?(?:\d{1,2}|[가나다라마바사아자차카타파하])[.)）]\s*(?=[가-힣A-Za-z])/, "")

/** 원문자 번호 항목명 머리 칸("④ 업무비중(%)"). "② ∼ ⑥ (생 략)"·"②ㆍ③" 같은 대비표 범위 표기는 아니다 */
export function isItemHead(text: string): boolean {
  const h = text.trim()
  return LEADING_ITEM_NO_RE.test(h) && h.length <= 30 && !/^\S\s*[∼~ㆍ·,]/.test(h)
}

/** 이름 낱말이 들어도 이름표가 아니라 값 자리인 글: 끝을 비워 둔 기간("사업시행계획인가일 ~    일"), 쉼표 뒤를 비운 글("☎     , 휴대폰     ,"),
 *  괄호 안내뿐인 빈칸("(은행명)      (계좌번호)"), 문서번호("인사과-34438") */
export const VALUE_PLACE_RE = /[~∼～]\s*[년월일]?$|[,，]$|^(?:[(（][^()（）]*[)）]\s*){2,}$|[가-힣]-\d{2,}$/

/** 이름 끝의 각주 번호·주석 표시("등록기준지²") */
export const TAIL_MARKS_RE = /(?<![¹²³⁴⁵⁶⁷⁸⁹⁰*※])[¹²³⁴⁵⁶⁷⁸⁹⁰*※]+$/

/** 라벨처럼 보이는 셀인지 판별 */
export function isLabelCell(text: string): boolean {
  // 각주 번호/특수문자 제거 후 판별 (예: "등록기준지²" → "등록기준지")
  // 서식 항목 번호("③ 국 적"·"①성명")도 걷는다
  const trimmed = text.trim().replace(TAIL_MARKS_RE, "").replace(LEADING_ITEM_NO_RE, "").trim()
  if (!trimmed || trimmed.length > 30) return false
  if (VALUE_PLACE_RE.test(trimmed) || isBlankOnly(trimmed)) return false // "(전화번호:    )" 칸은 이름표가 아니라 그 이름의 값 자리다
  // 키워드 매칭
  if (LABEL_KEYWORD_RE.test(trimmed)) return true
  // 짧은 한글 텍스트 (2-12자, 공백/괄호/특수기호 허용) — 숫자는 낄 수 있으나
  // ("연번1"·"제1항목"·"1차소속") 수량/단위 값·서술형 문구·법인명은 라벨이 아님.
  // 9자 이상 확장 구간은 3어절 이상 제목성 문구를 컷 (자간 공백 라벨
  // "업 체 명"류가 있는 8자 이하 기존 구간에는 어절 제한을 걸지 않는다)
  const compact = trimmed.replace(/\s/g, "")
  if (/^[가-힣0-9()（）·:：\-]+$/.test(compact)
    && compact.length >= 2 && compact.length <= 12
    && (compact.match(/[가-힣]/g) ?? []).length >= 2
    && (compact.length <= 8 || trimmed.split(/\s+/).length <= 2)
    && !NUMERIC_VALUE_RE.test(compact)
    && !isSentenceEnding(trimmed)
    && !/^[(（]주[)）]|^주식회사/.test(compact)) {
    return true
  }
  // "라벨:" 패턴
  if (/^[가-힣A-Za-z\s]+[:：]$/.test(trimmed)) return true
  // 콜론 없는 영문 라벨 ("Name"·"Date of Birth") — 관행 단어 목록으로 한정
  if (/^[A-Za-z][A-Za-z\s./&-]*$/.test(trimmed) && trimmed.length <= 20) {
    const words = trimmed.toLowerCase().split(/[\s/&]+/).filter(w => w && !ENGLISH_STOPWORDS.has(w))
    if (words.length >= 1 && words.length <= 3 && words.every(w => ENGLISH_LABEL_WORDS.has(w.replace(/\.$/, "")))) {
      return true
    }
  }
  return false
}

/** 이름 끝의 단위 괄호("(㎡)"·"(m2)"·"(kg)"·"(%)"·"(㎥/일)"): 로마자·단위 기호가 든 8자 이하. 한글 단위("(원)"·"(명)")는 isLabelCell 이 이미 받는다 */
const UNIT_PAREN_RE = /[(（]\s*(?=[^)）]{0,7}[A-Za-z%‰°ℓ℃\u3380-\u33DF])[A-Za-z0-9%‰°ℓ℃²³\u3380-\u33DF/·.]{1,8}\s*[)）]$/
/** 첨자 태그와 원문 글자 태그 꼴("m<sup>2</sup>"·"m\<sup>2\</sup>") */
const SCRIPT_TAG_RE = /\\?<\/?su[pb]>/g
/** 숫자뿐인 칸(통계표 칸의 "△3.2"·"12.5%"·"-" 포함). 단위 글자가 붙은 수량("7,000,000원")은 아니다 */
const BARE_NUMBER_RE = /^(?:[△▽▲▼+\-–—(]*\s*\d[\d\s,.]*\)?\s*[%％]?|[-–—]+)$/
/** 값 꼴 칸 글: 빈칸·자리표시, 숫자(단위가 붙은 수량 포함), 날짜 */
function isValueShaped(text: string): boolean {
  const t = text.trim()
  if (isBlankValue(t) || isDatePlaceholder(t)) return true
  if (t.length > 30 || !/\d/.test(t)) return false
  return /^[\d\s,.\-~/:]+(?:[가-힣A-Za-z%‰°ℓ℃²³\u3380-\u33DF/]{1,5})?$/.test(t) || /^\d{2,4}\s*[.\-/년]\s*\d{1,2}\s*[.\-/월]\s*\d{1,2}\s*[일.]?$/.test(t)
}

/**
 * 단위 괄호가 붙은 이름표인가("면적(㎡)"·"면적(m2)"·"면적(m<sup>2</sup>)"·"길이(m)"): 첨자 태그와 끝의 단위 괄호를 떼면 이름표이고 옆 칸이
 * 값 꼴(빈칸·숫자·날짜)일 때만. isLabelCell 의 글자 모음에는 로마자·단위 기호가 없어 이 칸들이 목록에서 빠지고 채우기도 못 찾았다.
 * 글자 모음 자체를 넓히면 통계표 머리("전월차(%p)"·"구성비(%)")가 이름이 되어 머리 행 판정이 바뀐다(코퍼스 599건 중 30건) → 옆 칸 짝
 * 판정(인식·두 채우기 경로의 전략 1)과, 줄의 다른 칸도 모두 이름표인지 보는 자리에서만 쓴다(isLabelVariant). 가운뎃점을 "ㆍ" 로 적은
 * 이름("효능ㆍ효과"·"양도ㆍ양수의 시기")도 글자 모음에 없어 같이 본다.
 * after: 옆 칸 다음 칸 글. 둘 다 숫자뿐이면("도시화율(%) | 79.6 | 88.1") 통계표의 행이지 적는 칸이 아니다: 코퍼스에서 이 규칙으로 새로 나온
 * 칸 248개 가운데 143개가 그런 행이었다
 */
export function isUnitLabelBeside(text: string, beside: string | undefined, after?: string): boolean {
  if (beside === undefined || !isValueShaped(beside)) return false
  if (after !== undefined && BARE_NUMBER_RE.test(beside.trim()) && BARE_NUMBER_RE.test(after.trim())) return false
  return isLabelVariant(text)
}

/** 글자 모음에 없는 글자를 정리한 이름: 끝의 단위 괄호를 떼고 "ㆍ" 를 "·" 로 본다 */
const tidyLabel = (text: string): string => text.trim().replace(SCRIPT_TAG_RE, "").replace(UNIT_PAREN_RE, "").replace(/[ㆍ・･]/g, "·").trim()
/** 그렇게 정리해야 이름표인 칸이면 정리한 글, 아니면 그대로. 단위 앞을 띄운 괄호("규모(      ㎡)")는 값 자리라 떼지 않는다 */
export const labelForm = (text: string): string => isLabelVariant(text) && !/[(（]\s[^()（）]*[)）]$/.test(text.trim()) ? tidyLabel(text) : text

/** 단위 괄호를 떼거나 "ㆍ" 를 "·" 로 보면 이름표인가: 글만 보는 판정이라 칸이 모두 이름표인 행(isAllLabelRow)과 아래가 빈 머리 행(isColumnHeaderRow)을
 *  가를 때 쓴다. 종전엔 머리 줄 "도로구간 | 총연장(Km)" 을 이름표와 값으로 읽어 "도로구간" 값이 옆 머리를 덮었다 */
export function isLabelVariant(text: string): boolean {
  const base = tidyLabel(text)
  if (base === text.trim().replace(SCRIPT_TAG_RE, "") || base.length > 20 || base.startsWith("·")) return false // "ㆍ 1대 이상" 의 가운뎃점은 글머리표다
  return isLabelCell(base) || /^[가-힣]$/.test(base) // "폭(m)"·"키(cm)" 같은 한 글자 이름
}

/**
 * 1열 표의 이름표 행: 이름표가 위에 있고 바로 아래 행이 빈 값 칸("신청 사유" 아래 빈 줄). texts 는 행마다의 칸 글.
 * 종전엔 인식이 2열 이상 표만 봐 칸 목록에 없었고, 채우기는 HWPX 경로가 첫 행만 채웠다. 인식과 두 채우기 경로가 같이 쓴다.
 * 이름표가 하나뿐인 표 가운데 본문 옆에 놓은 두 글자 표지("강화"·"신규" 상자의 빈 둘째 줄)와 위가 빈 줄인 제목 상자는 서식이 아니다
 * (코퍼스에서 정책 문서 하나에 126칸). 키워드 이름표("목적"·"사유")는 하나뿐이어도 받는다
 */
export function singleColumnHeads(texts: string[]): number[] {
  const out: number[] = [], size = (t: string): number => t.replace(/\s/g, "").length
  for (let r = 0; r + 1 < texts.length; r++) {
    const t = texts[r].trim()
    // 제목 상자("○○ 지원 계획" 아래 빈 줄)·장 제목("Ⅴ. 추진체계")·쪽 표시("(뒤쪽)")와 갈리게 두 어절·10자 이하의 이름표만 (isTailLabel: 괄호 글·숫자 든 글 제외)
    if (size(t) <= 10 && t.split(/\s+/).length <= 2 && isTailLabel(t) && !isSentenceEnding(t) && !/^[\u2160-\u217f]/.test(t)
      && (isBlankValue(texts[r + 1]) || isDatePlaceholder(texts[r + 1]))) out.push(r)
  }
  const only = out.length === 1 ? texts[out[0]] : ""
  return only && (isBlankValue(texts[0]) || (size(only) <= 2 && !isKeywordLabel(only))) ? [] : out
}

/** 칸에 「이름: 값」 한 줄만 있는 글("성명:"·"생년월일 : 1990. 1. 1."·"성명: ____"): 값 자리는 쌍점 뒤 */
const IN_CELL_LABEL_RE = /^\s*([^:：\s][^:：]{0,24}?)\s*[:：]\s*(\S.*)?$/

/** 칸 안 이름표의 이름("성명:"·"성명: 홍길동" → "성명"). 「이름: 값」 한 줄 칸이 아니면 undefined. 괄호 안 쌍점("매출액(단위: 원)")은 이름표
 *  쌍점이 아니고, 쌍점 뒤에 이름표가 또 있는 칸("성명:    생년월일:")은 값으로 뒤 이름표를 덮지 않게 뺀다. 값 자리는 inCellSlot */
export function inCellLabel(text: string): string | undefined {
  const m = IN_CELL_LABEL_RE.exec(text.trimEnd())
  if (!m || text.trim().includes("\n") || /[(（][^)）]*$/.test(m[1]) || !isTailLabel(m[1])) return undefined
  return /[가-힣A-Za-z]\s*[:：]/.test((m[2] ?? "").replace(/[(（][^()（）]*[)）]/g, "")) ? undefined : m[1]
}

/**
 * 칸마다 제 이름표와 쌍점이 있는 줄("성명: | 생년월일:"): 칸 둘 이상이 모두 그 꼴이면 값 자리는 옆 칸이 아니라 각 칸의 쌍점 뒤다.
 * 종전엔 첫 칸 "성명" 의 값으로 옆 칸 "생년월일:" 을 읽었고, 채우면 끝 칸만 들어가고 앞 칸은 못 맞췄다. 이미 값·밑줄·괄호 안내가 든 칸
 * ("성명: 홍길동 | 생년월일: ____")도 같다: 한 번 채운 줄을 다시 읽거나 고쳐 채우지 못했다
 */
export function isInCellLabelRow(texts: string[]): boolean {
  return texts.length >= 2 && texts.every(t => inCellLabel(t) !== undefined)
}

/** 날짜 자리표시 칸("년 월 - 년 월"·"년 월 일 ~ 년 월 일"·"년 월") — 날짜 단위 글자와 숫자·구분 기호뿐이고, 기간 구분 기호가 있거나
 *  단위 글자가 띄어 있다. 열 머리 아래의 이 칸은 값 자리다: 라벨로 보면 "첫 행이 전부 라벨인 표" 의 머리 행 보호가 풀려 머리 칸 값이 옆
 *  머리 칸에 들어갔다 (#146). isLabelCell 은 그대로 둔다 — 날짜 줄("년 월 일")은 dry-run 이 필드로 내주는 키다 */
export function isDatePlaceholder(text: string): boolean {
  // 숫자는 연도 앞자리("20 년 월 일")만 — 단위 사이에 숫자가 있으면 "8월 31일" 같은 실제 날짜 값이다.
  // 학력·경력 칸의 "년 월 입학 / 년 월 졸업"·"년 월 ~ 현재" 꼬리말도 자리표시다
  const t = text.trim().replace(/부터|까지|입학|졸업|수료|재학|중퇴|편입|입사|퇴사|현재/g, " ").replace(/(^|[-~～∼])\s*(?:19|20)(?=\s)/g, "$1")
  // "일 시" 는 띄어 쓴 이름표다: 자리표시로 보면 머리 행 "일 시 | 장 소 | 대 상" 이 이름표 · 값 짝으로 읽히고 「장 소」 값이 "일 시" 를 덮었다
  if (!/[년월일시분]/.test(t) || !/^[년월일시분초\s.\-~～∼()（）/]+$/.test(t) || /^\s*일\s*시\s*$/.test(t)) return false
  return /[-~～∼]/.test(t) || /[년월일시분]\s+[년월일시분]/.test(t)
}

/** 빈 값 칸: 비었거나 밑줄·괄호 빈칸·대시 같은 자리표시뿐 */
export function isBlankValue(text: string): boolean {
  return /^[\s_()（）\-\u2014\u2013~.·,]*$/.test(text) // 대시(U+2014·U+2013)도 자리표시
}

/** 고르기 항목 줄("□ 예 □ 아니오"·"[ ] 책임 [ ] 참여"·"○ 있음 ○ 없음"): 표지마다 뒤에 항목 이름이 붙는다 */
const CHOICE_LINE_RE = /^\s*(?:(?:[□☐○◯☑]|\[\s*(?:√\s*)?\])[^□☐○◯[\]☑■●✓✔]+)+$/
/** 표지가 항목 이름 뒤에 오는 줄("제조소[ ]"·"자택[ ]"·"해당 □"): 하나뿐이어도 고르기 칸이다. 넓은 대괄호 빈칸("성명 [        ]")은 글을 적는 자리고,
 *  네모가 이어지면("우편번호 □□□-□□□") 숫자를 적는 자리다 */
const CHOICE_TAIL_RE = /^(?:[^[\]□☐☑■]+(?:\[\s{0,2}(?:√\s?)?\]|[□☐☑](?![-\s]*□)))+\s*$/
const CHOICE_MARK_RE = /[□☐○◯☑]|\[\s*(?:√\s*)?\]/g
/** 한 줄에 네모 표지가 둘 이상("성별" 아래 "[ ] 남 [ ] 여"·"([ ]해당함, [ ]해당 없음)"·"□ 국비 □ 시비 ■ 구비"): 앞뒤에 다른 글이 있어도 고르기 칸이다.
 *  줄마다 하나뿐이면 글머리("□ 접수기간 : …"), 동그라미는 가린 글자("○○○")일 수 있어 세지 않는다. 숫자 네모칸("□□□-□□")은 표지 사이에 글자가 없다 */
const CHOICE_PAIR_RE = /(?:[□☐☑■]|\[\s*(?:√\s*)?\])(?=[^□☐☑■[\]]*[가-힣A-Za-z])[^□☐☑■[\]]{1,30}(?:[□☐☑■]|\[\s*(?:√\s*)?\])/
/** 확인란 글자(☐·☑)나 대괄호 빈칸과 항목 이름으로 시작하는 칸은 하나뿐이어도 고르기 칸이다("☐ 완료 (예: 홍보물 배부)"·"[ ] 혈당측정검사지"). 글머리로 쓰는 네모는 □ 다 */
const CHECKBOX_LINE_RE = /^\s*(?:[☐☑]|\[\s*(?:√\s*)?\])\s*[^\s☐☑[\]]/

/** 고르기 칸인가: 고르기 표지 둘 이상과 항목 이름뿐이거나, 한 줄에 네모 표지가 둘 이상이거나, 확인란 글자와 항목 이름으로 시작 */
export function isChoiceText(raw: string): boolean {
  const text = raw.replace(/［/g, "[").replace(/］/g, "]"), live = text.split("\n").filter(l => l.trim())
  if (live.length === 0) return false
  if (live.every(l => CHOICE_TAIL_RE.test(l)) || (live.every(l => CHOICE_LINE_RE.test(l)) && (text.match(CHOICE_MARK_RE)?.length ?? 0) >= 2)) return true
  return live.some(l => CHOICE_PAIR_RE.test(l)) || CHECKBOX_LINE_RE.test(live[0])
}

/** 이름을 적는 하위 이름표("상호"·"명칭"·"성명"·"업체명"…). "명"·"상호" 로 끝나는 사람 이름("이소명"·"최상호")과 갈리게 앞 낱말을 묶는다 */
const NAME_SUBLABEL_RE = /^(?:상호|이름)$|(?:명칭|성명|(?:법인|단체|기관|업체|업소|회사|조합|기업|사업장|사업자|시설|병원|학교|은행|대표자|상호|협회|센터|영업소|공장|농장|과정|단지|장비|제품|품목|물품|물질|사업|용역|자격증?)명)$/

/**
 * 여러 행에 걸친 행 머리 옆 칸이 이름을 적는 하위 이름표인가("신청인 | 업체(업소)명 | 사업장 규모(㎡)"). 괄호 설명을 빼고 본다. 그 옆 칸도 인쇄
 * 글이면 isSubLabelBeside 가 안 걸려, 행 머리 값이 이름표를 지우고 들어갔다 (법령 서식 신청인 10건·신고인 4건, 65차 리뷰)
 */
export function isNameSubLabel(labelRowSpan: number, text: string): boolean {
  return labelRowSpan > 1 && NAME_SUBLABEL_RE.test(text.replace(/[(（][^()（）]*[)）]/g, "").trim().replace(LEADING_ITEM_NO_RE, "").replace(/[\s:：]/g, ""))
}

/**
 * 라벨 칸 오른쪽 칸이 하위 라벨인가 — 행 머리("신청인"·위임장 "대표자") 옆 "상호 또는 법인명칭"·"성 명" 처럼 라벨 꼴이고 그 옆이 빈 값 칸이면
 * 값 자리가 아니다. 채우기(filler-hwpx·filler)가 같은 규칙을 쓴다. 입력 키와 무관한 구조 판정이라 배열 값 순서가 다른 키 구성에 따라
 * 바뀌지 않는다 (#145). 다시 채우는 "성명 | 김철수 | 빈칸" 은 행 머리(여러 행에 걸침)도 키워드 라벨도 아니라 값 자리로 둔다
 */
export function isSubLabelBeside(labelRowSpan: number, raw: string, after: string | undefined): boolean {
  // 다음 칸이 고르기 칸("협치 협업 | 주민 참여 | □ 토론회 □ 공청회")이나 "(전화번호:    )" 칸이면 빈 값 칸과 같다. 종전엔 행 머리 값이 "주민 참여" 를 덮었다
  if (after !== undefined && (isChoiceText(after) || isBlankOnly(after))) after = ""
  // 가운뎃점 꼴(반각 "･"·"・")은 "·" 로 보고 판정한다: "편입되는 지역 | 시･군･자치구 | (빈칸)" 의 하위 이름표가 이름표로 잡히지 않아 값으로 덮였다.
  // 이름표 글자 집합(isLabelCell)은 그대로 둔다 (52차)
  const text = raw.replace(/[･・]/g, "·")
  // 여러 행에 걸친 행 머리 옆 번호 붙은 항목명·키워드 라벨("신청인 | ① 성 명 | (남ㆍ여)", "신청인 (개인) | 성명 (서명 또는 인) | 주민등록번호")은
  // 옆 칸에 인쇄 글·다음 라벨이 있어도 하위 라벨이다 (#263)
  if (labelRowSpan > 1 && after !== undefined && isLabelCell(text)) {
    const c = text.replace(/\s/g, "")
    if (LEADING_ITEM_NO_RE.test(text.trim()) || (!isBlankValue(after) && c.length <= 15 && [...LABEL_KEYWORDS].some(kw => kw.length > 1 && c.includes(kw)) && isLabelCell(after))) return true // 한 글자 "계"·"반" 은 "도시계획국" 에도 든다
  }
  if (after === undefined || isBlankValue(text) || !isBlankValue(after) || !isLabelCell(text)) return false
  const compact = text.replace(/\s/g, "")
  return labelRowSpan > 1 || (compact.length <= 15 && [...LABEL_KEYWORDS].some(kw => compact.includes(kw)))
}

/**
 * 열 머리 행 판정: 라벨이 위에, 값이 아래에 오는 표의 머리 행인가. 채우기(filler-hwpx)와 인식(extractFormSchema)이 같은 규칙을 쓴다.
 * heads: 그 행의 머리 후보 칸 글(아래로 걸친 구역 라벨 rowSpan 칸은 빼고), below: 같은 칸 좌표의 다음 행 칸 글(없으면 undefined).
 * - 아래 칸이 전부 비었으면 머리 글이 라벨 꼴이 아니어도 머리("검토의견 (의견제출 내용)")
 * - 아니면 머리 3칸 이상이 전부 라벨(isLabelVariant 포함)이고 아래 칸이 하나 빼고 빈 경우만 (줄 이름표 "고등학교"·"년 월" 자리표시 허용).
 *   "성명 | 홍길동" 같은 라벨-값 2칸 행을 머리로 오인하지 않게 좁힌다
 */
export function isColumnHeaderRow(heads: string[], below: Array<string | undefined>): boolean {
  if (heads.length < 2 || below.some(b => b === undefined)) return false
  // 괄호 빈칸은 빼고 본다. 그것뿐인 칸은 머리가 아니라 값 자리다: 종전엔 "사무소 소재지 | (전화번호:     )" 아래가 빈 줄이면 값을 그 빈 줄에 적었다
  const hs = heads.map(h => withoutParenBlanks(h).trim())
  below = below.map(b => withoutParenBlanks(b!))
  // 번호 항목명("⑨ 한국채택국제회계기준을 최초로 …")은 줄마다 빈칸이 달라 빈칸을 빼고 잰다
  if (hs.some(h => !h || (LEADING_ITEM_NO_RE.test(h) ? h.replace(/\s/g, "") : h).length > 40 || isSentenceEnding(h))) return false
  const units = !hs.some(isUnitOnly) // 이 행에도 단위 칸이 있으면("매출액 | 백만원 | 백만원") 머리 행이 아니라 이름표 옆이 값인 행이다
  const blanks = below.filter(b => isBlankValue(b!) || isDatePlaceholder(b!) || (units && isUnitOnly(b!))).length // 날짜 자리표시(#146)와 단위만 인쇄된 칸도 빈 값 칸
  if (blanks === below.length) return true
  // 첫 칸 뒤 칸들이 모두 첫 칸 글을 되풀이하면("법 원 | ______ 법원 | ______ 법원") 이름표와 꼬리 글이 인쇄된 값 칸이다. 머리로 보면
  // 이름표 값이 아래 행 이름표("요 지")를 덮었다 (52차)
  if (hs.slice(1).every(h => h.replace(/\s/g, "") === hs[0].replace(/\s/g, ""))) return false
  // 머리 칸 과반이 원문자 번호 항목명이고 나머지가 짧은 라벨(묶음 머리 "목표 달성도 평가")이면 아래 칸이 채워져 있어도 머리 행이다
  // ("① 업무명 | ② 성과목표 | ③ 추진일정"). 아래 칸도 번호 항목명이면 칸 안에 적는 서식을 쌓은 것이라 머리 행이 아니다
  // ("③ 사업자등록번호 | ④ 사업장 소재지" 위아래). 아래 칸이 라벨·빈칸뿐이면 하위 머리("⑪ 폐기물 | ⑮ 운반" 아래 "종류 | 운반자")
  const items = hs.filter(isItemHead).length
  if (items >= 2 && items * 2 > hs.length && hs.every(h => isItemHead(h) || (h.length <= 20 && isLabelCell(h)))
    && below.every(b => !LEADING_ITEM_NO_RE.test(b!.trim()))
    && !below.every(b => isBlankValue(b!) || isLabelCell(b!))) return true
  return hs.length >= 3 && blanks >= hs.length - 1 && hs.every(h => h.length <= 20 && (isLabelCell(h) || isLabelVariant(h)))
}

/**
 * IRBlock[]에서 양식 필드를 인식하여 추출.
 * 테이블의 label-value 패턴을 감지.
 */
export function extractFormFields(blocks: IRBlock[]): FormResult {
  const fields: FormField[] = []
  let totalTables = 0
  let formTables = 0

  const process = processChartMap(blocks)
  for (const table of collectTables(blocks)) {
    totalTables++

    const tableFields = extractWithBlanks(table, process.get(table))
    if (tableFields.length > 0) {
      formTables++
      fields.push(...tableFields)
    }
  }

  // 인라인 "라벨: 값" 패턴도 검사: 문단과, 입력란 줄 꼴의 제목(isFormLabelHeading). 목록은 양식 필드가 아님
  for (const block of blocks) {
    if (isInlineFieldBlock(block)) {
      const inlineFields = extractInlineFields(block.text!)
      fields.push(...inlineFields)
    }
  }

  for (const f of fields) f.label = readableLabel(f.label)
  const confidence = totalTables > 0 ? formTables / totalTables : (fields.length > 0 ? 0.3 : 0)
  return { fields, confidence: Math.min(confidence, 1) }
}

/**
 * 문서 순서 표 수집 — 셀 blocks 의 중첩표 포함. 법령 별지서식은 1칸 틀 안에 신청인 정보·발신명의 표가
 * 중첩되어 있고(HWPX 파서·PDF 클립 셀 그리드 모두 셀 blocks 로 낸다) fillHwpx 도 중첩표를 DFS 로 훑으므로
 * 인식기도 같은 경계로 본다 — 최상위만 보면 틀 안 표의 라벨-값이 통째로 빠진다 (v4.12.2)
 */
function collectTables(blocks: IRBlock[], out: IRTable[] = [], depth = 0): IRTable[] {
  if (depth > 12) return out
  for (const block of blocks) {
    if (block.type !== "table" || !block.table) continue
    out.push(block.table)
    for (const row of block.table.cells) {
      for (const cell of row) if (cell?.blocks?.length) collectTables(cell.blocks, out, depth + 1)
    }
  }
  return out
}

/** IR 격자에서 병합으로 덮인 자리: 격자는 덮인 자리에도 빈 칸을 두므로 앵커와 구분해야 한다 */
export function coveredGrid(table: IRTable): boolean[][] {
  const covered = Array.from({ length: table.rows }, () => new Array<boolean>(table.cols).fill(false))
  for (let r = 0; r < table.rows; r++) {
    for (let c = 0; c < table.cols; c++) {
      const cell = table.cells[r]?.[c]
      if (!cell || covered[r][c]) continue
      for (let rr = r; rr < Math.min(r + cell.rowSpan, table.rows); rr++) {
        for (let cc = c; cc < Math.min(c + cell.colSpan, table.cols); cc++) if (rr !== r || cc !== c) covered[rr][cc] = true
      }
    }
  }
  return covered
}

/** 이름표 판정용 칸 글: 칸 안 줄바꿈·첨자 태그·IR 이스케이프를 빼고 이은 글. HWPX 채우기(cellText)와 같다. 종전엔 IR 쪽만 줄바꿈째로 보아 "행동강령\n책임관\n확 인" 같은
 *  머리가 이름표가 아니게 되고, 그 행이 머리 행에서 빠져 옆 머리("제공받은금품등")를 값으로 덮었다 */
export const joinedText = (cell: IRCell | undefined): string => readableText(joinLines((cell?.text ?? "").replace(/(?<!\\)<\/?su[bp]>|\\(?=[$<])/g, "")))
/** 칸 안 줄을 구분자 없이 잇는다("주민등록\n번호"). "또는"·"및" 뒤는 낱말이 바뀌는 자리라 띄운다: 붙이면 "업무보조원 또는\n전산요원" 이 두 어절 이름표로 보였다 */
export const joinLines = (text: string): string => text.replace(/(또는|및)\s*\n/g, "$1 ").replace(/\n/g, "")

/** 병합 없는 고른 격자 표의 행마다 칸 글 (pairValueCells 입력). 병합이 하나라도 있으면 빈 목록 */
export function gridTexts(table: IRTable, covered: boolean[][]): string[][] {
  const rows: string[][] = []
  for (let r = 0; r < table.rows; r++) {
    const row: string[] = []
    for (let c = 0; c < table.cols; c++) {
      const cell = table.cells[r]?.[c]
      if (!cell || covered[r][c] || cell.rowSpan !== 1 || cell.colSpan !== 1) return []
      row.push(joinedText(cell))
    }
    rows.push(row)
  }
  return rows
}

/** 열 머리 행 번호들 (isColumnHeaderRow): 머리 아래 같은 열 칸이 값 */
function columnHeaderRows(table: IRTable, covered: boolean[][]): Set<number> {
  const rows = new Set<number>()
  for (let r = 0; r + 1 < table.rows; r++) {
    const heads: number[] = []
    for (let c = 0; c < table.cols; c++) {
      const cell = table.cells[r]?.[c]
      if (cell && !covered[r][c] && cell.rowSpan <= 1) heads.push(c)
    }
    // 그림만 든 칸은 글이 없는 칸이다(HWPX 채우기도 빈 칸으로 본다): 그림 설명 줄 "101 출입금지 | 102 보행금지" 의 옆 칸은 다음 설명이다
    const below = heads.map(c => { const b = covered[r + 1][c] ? undefined : table.cells[r + 1]?.[c]; return b && (IMAGE_ONLY_RE.test(b.text.trim()) ? "" : joinedText(b)) })
    if (isColumnHeaderRow(heads.map(c => joinedText(table.cells[r]![c])), below)) rows.add(r)
  }
  return rows
}

/**
 * 열 머리 지도 — 열 머리 행(isColumnHeaderRow) → 격자 열 → 그 열의 머리 칸이 있는 행. 인식(extractFormFields)과 IR 채우기(filler)가
 * 같이 쓴다(filler-hwpx 는 스캔 칸으로 같은 규칙). 2단 머리(#146): 머리 행 바로 위 행이 전부 라벨이고 그 칸이 머리 행까지 내려오는
 * 세로 병합("기 간")이거나 묶음 가로 병합("담당업무" → "분야"·"내용")뿐이면 세로 병합 칸도 그 열의 머리다(왼쪽 끝에서 자료 행까지 내려오는
 * 행 머리 "토지에 관한 사항" 은 있어도 된다). tops 는 그런 위 행 — 옆 칸을 값으로 보지 않는다(옆 칸은 다음 머리).
 * names 는 값 칸 없이 쌓은 이름 칸(nameBlockCells)
 */
export function columnHeaderMap(table: IRTable): { heads: Map<number, Map<number, number>>; tops: Set<number>; names: Set<IRCell> } {
  const heads = new Map<number, Map<number, number>>()
  const tops = new Set<number>()
  if (table.cols < 2) return { heads, tops, names: new Set() }
  const covered = coveredGrid(table)
  const names = nameBlockCells(table.cells.flatMap((row, r) => row.flatMap((cell, c) => cell && !covered[r][c] ? [{ row: r, col: c, cell }] : [])), joinedText)
  for (const r of [...columnHeaderRows(table, covered)].sort((a, b) => a - b)) {
    const cols = new Map<number, number>()
    for (let c = 0; c < table.cols; c++) {
      const cell = table.cells[r]?.[c]
      if (cell && !covered[r][c] && cell.rowSpan <= 1 && cell.text.trim()) cols.set(c, r)
    }
    const above: Array<[number, IRCell]> = []
    for (let c = 0; r > 0 && c < table.cols; c++) {
      const cell = table.cells[r - 1]?.[c]
      if (cell && !covered[r - 1][c]) above.push([c, cell])
    }
    if (above.length && above.some(([, a]) => a.rowSpan === 2)
      && above.every(([c, a]) => (isLabelCell(joinedText(a)) || isItemHead(joinedText(a))) && (a.rowSpan === 2 || (a.rowSpan === 1 && a.colSpan > 1) || (c === 0 && a.rowSpan > 2)))) {
      for (const [c, a] of above) if (a.rowSpan === 2) cols.set(c, r - 1)
      tops.add(r - 1)
    }
    heads.set(r, new Map([...cols].sort((x, y) => x[0] - y[0])))
  }
  return { heads, tops, names }
}

/** 번호 하나 붙은 항목명 칸("② 결론 카드"): 값 자리가 아니다. 번호가 여럿이면 고르는 선택지("①필 ②미필 ③면제")라 값이다.
 *  괄호 안 번호는 계산식이 가리키는 다른 항목이라 세지 않는다("⑦ 공단부담 총액 (②+⑤)") */
function isLoneItemHead(text: string): boolean {
  return isItemHead(text) && (text.replace(/[(（][^)）]*[)）]/g, "").match(/[\u2460-\u2473\u3251-\u327b\u32b1-\u32bf]/g)?.length ?? 0) === 1
}

/** 그림만 든 칸 글("![image](image_006.jpg)") */
export const IMAGE_ONLY_RE = /^(?:!\[[^\]]*\]\([^)]*\)\s*)+$/
/** 사진 붙일 자리 표시(「(사진)」·「(사 진)」): 칸 이름이 아니다 */
const PHOTO_SLOT_RE = /^[(（]\s*사\s*진\s*[)）]$/

/** 날인 표시뿐인 칸 글("(서명 또는 인)"): 이름이 아니라 그 앞이 값 자리다 */
export const SIGN_ONLY_RE = /^[(（]?\s*(?:서\s*명|날\s*인|인)(?:\s*(?:또는|및)\s*(?:서\s*명|날\s*인|인))?\s*[)）]?$/

/** 오른쪽 끝 칸 규칙(이름 뒤가 값 자리)에 쓸 칸 이름인가: 서명 자리·「귀하」·날짜 자리·괄호 안내 글(「(현 거주지)」 · 「(사진)」)·숫자 든 값 글(「처리기간 7일」)·「즉시」는 아니다 */
function isTailLabel(text: string): boolean {
  const t = text.trim()
  if (!t || t.includes("\n") || !isLabelCell(t) || /\d/.test(t) || /귀하$|^즉시$/.test(t) || /^[(（].*[)）]$/.test(t)) return false
  if (SIGN_ONLY_RE.test(t)) return false
  return !(isDatePlaceholder(t) && t.includes("년"))
}

/** 괄호 빈칸 이름 가운데 적는 자리가 아닌 것("(단위:    )") */
const BLANK_NOTE_RE = /^(?:예시|보기|참고|단위|비고|주)$/

/**
 * 표의 칸 목록: 괄호 빈칸("(전화번호 :       )")을 뺀 글로 이름표와 값을 읽고(extractFromTable), 괄호 안 이름은 그 칸 자리에 따로 끼운다. 종전엔
 * "주소⏎(전화번호 :    )" 칸이 한 이름으로 나와 두 값을 나눠 줄 수 없었고, "주소 | (전화번호:    )" 의 주소는 이미 적힌 칸으로 나왔다
 */
function extractWithBlanks(table: IRTable, process: Set<number> = new Set()): FormField[] {
  const covered = coveredGrid(table), names: FormField[] = [], blankCells = new Set<string>()
  let headRows: Set<number> | undefined
  for (const [r, row] of table.cells.entries()) for (const [c, cell] of row.entries()) {
    const items = !cell || covered[r]?.[c] || process.has(r) ? [] : parenBlanks(cell.text).flatMap(b => b.items)
    if (!items.length) continue
    blankCells.add(`${r},${c}`)
    if (!headRows) { const { heads, tops } = columnHeaderMap(table); headRows = new Set([...heads.keys(), ...tops]) }
    let next = c + cell.colSpan
    while (next < table.cols && covered[r][next]) next++
    const below = covered[r + cell.rowSpan]?.[c] ? undefined : table.cells[r + cell.rowSpan]?.[c]
    const isNote = blankNote({ own: withoutParenBlanks(joinedText(cell)), head: headRows.has(r), beside: row[next]?.text.split("\n"), below: below?.text.split("\n") })
    for (const item of items) {
      if (isNote(item) || BLANK_NOTE_RE.test(item.name) || !(item.colon ? isTailLabel(item.name) : isKeywordLabel(item.name))) continue
      names.push({ label: item.name, value: "", row: r, col: c })
    }
  }
  if (!names.length) return extractFromTable(table, process)
  const fields: FormField[] = []
  let k = 0
  for (const f of extractFromTable({ ...table, cells: table.cells.map(row => row.map(cell => cell && { ...cell, text: withoutParenBlanks(cell.text) })) }, process, blankCells)) {
    while (k < names.length && (names[k].row < f.row || (names[k].row === f.row && names[k].col < f.col))) fields.push(names[k++])
    fields.push(f)
  }
  return [...fields, ...names.slice(k)]
}

/** 채울 값 없이 이름표만 볼 때(isForeignLabel) 쓰는 빈 입력 */
const NO_VALUES = { has: () => false, unused: () => false } as unknown as ValueCursor

/** 옆 칸 글이 이름인 줄 낱말로 아는가: 이름 낱말로 끝나는 글("생년월일(법인등록번호)"), 서식에 이름으로만 인쇄되는 말("상호"), "(한자)" 칸.
 *  학교 이름("전남대학교")도 이름 낱말로 끝나지만 값이다 */
const isSureName = (label: string, beside: string): boolean => !/학교/.test(beside) && (endsWithLabelKeyword(beside) || isExplainedLabel(beside, NO_VALUES) ||
  isPrintedName(label, beside) || (isForeignLabel(beside, NO_VALUES) && !isKeywordLabel(beside) && !isItemHead(beside)))

/** process: 처리 절차 그림 행(processChartRows). 상자·역할 이름은 칸이 아니다. blankCells: 괄호 빈칸을 뗀 칸 */
function extractFromTable(table: IRTable, process: Set<number> = new Set(), blankCells?: Set<string>): FormField[] {
  const fields: FormField[] = []
  /** 단위 괄호 이름표(isUnitLabelBeside)로만 찾은 칸 */
  const unitOnly = new Set<FormField>()
  const { heads, tops, names } = columnHeaderMap(table)
  const covered = coveredGrid(table)

  // 1열 표: 이름표 아래 빈 행이 값 자리 (singleColumnHeads, 채우기와 같은 규칙)
  if (table.cols === 1) {
    const texts = Array.from({ length: table.rows }, (_, r) => table.cells[r]?.[0]?.text ?? "")
    for (const r of singleColumnHeads(texts)) {
      if (process.has(r) || process.has(r + 1) || table.cells[r]?.[0]?.blocks?.some(b => b.type === "table")) continue
      fields.push({ label: texts[r].trim().replace(/[:：]\s*$/, ""), value: texts[r + 1].trim(), row: r + 1, col: 0 })
    }
  }

  // 전략 1: 인접셀 label-value (2열 이상 테이블): 열 머리 행은 아래 칸이 값 (채우기와 같은 방향)
  if (table.cols >= 2) {
    // 이름표·값·이름표·값 꼴 표("부서명 | 총무과 | 담당자 | 김가온")는 둘씩 끊어 읽는다: 값 열 칸은 이름표가 아니다 (pairValueCells)
    const grid = gridTexts(table, covered), pairValues = pairValueCells(grid), filledPairs = isFilledPairs(grid, pairValues)
    /** 채우기의 열 머리 표 판정(filler isHeaderDataTable·filler-hwpx skipRows)과 같다: 첫 행이 모두 이름표, 둘째 행 첫 칸이 이름표가 아님 */
    const second = table.cells[1]?.find((cell, c) => cell && !covered[1][c])
    const headerData = table.rows >= 2 && !!second && (!isLabelCell(second.text) || isDatePlaceholder(second.text))
      && (table.cells[0]?.every(cell => { const t = cell?.text.trim() ?? ""; return t.length > 0 && t.length <= 20 && isLabelCell(t) }) ?? false)
    /** 행 r 의 열 c 부터 폭 w 안이 하위 머리 둘 이상으로 갈리는가("구매 현황" 아래 "총 가구수 | 소화기 수") */
    const labelsBelow = (r: number, c: number, w: number): boolean =>
      Array.from({ length: w }, (_, k) => c + k).filter(k => covered[r] && !covered[r][k] && isLabelCell(table.cells[r]?.[k]?.text ?? "")).length > 1
    /** 열마다 지금 행의 그 자리를 덮은 칸. 행마다 위로 거슬러 찾으면 수천 행에 걸친 칸 옆에서 행 수의 제곱이다 */
    const cellAt = new Array<IRCell | undefined>(table.cols), startAt = new Array<number>(table.cols)
    for (let r = 0; r < table.rows; r++) {
      for (let c = 0; c < table.cols; c++) if (!covered[r][c]) {
        const cell = table.cells[r]?.[c], end = c + (cell?.colSpan ?? 1)
        cellAt.fill(cell, c, end)
        startAt.fill(r, c, end)
      }
      if (process.has(r)) continue
      /** 칸 바로 왼쪽의 행 머리: 여러 행이나 여러 칸에 걸치고 그 칸이 끝나는 행까지 덮은 칸. 먼저 끝나는 칸은 고르기 칸이 아니면 아래 열들을 묶는 열 머리다. 빗금 칸은 한 칸이어도 본다 */
      const rowHeadOf = (cell: IRCell, c: number): IRCell | undefined => {
        const b = cellAt[c - 1]
        return b && (b.rowSpan > 1 || b.colSpan > 1 || b.text.trim() === "/") && (startAt[c - 1] + b.rowSpan >= r + cell.rowSpan || isChoiceText(b.text)) ? b : undefined
      }
      const head = heads.get(r)
      if (head) {
        if (process.has(r + 1)) continue
        for (const [c, hr] of head) {
          const below = table.cells[r + 1]?.[c]?.text ?? ""
          if (isLoneItemHead(below)) continue // 아래 칸이 또 다른 번호 항목명("⑦ 공단부담 총액")이면 값 자리가 아니다
          if (IMAGE_ONLY_RE.test(below.trim())) continue // 그림만 든 칸은 적는 자리가 아니다(채우면 그림 옆에 글이 들어간다)
          fields.push({ label: table.cells[hr]![c].text.trim().replace(/[:：]\s*$/, ""), value: (table.cells[r + 1]?.[c]?.text ?? "").trim(), row: r + 1, col: c })
        }
        continue
      }
      if (tops.has(r)) continue
      // 값 칸은 라벨 병합 범위 뒤 같은 행의 다음 앵커(채우기 filler.ts 와 같다). 종전엔 바로 옆 격자 칸을 읽어 가로 병합 이름표("대표자" 2칸)의
      // 값을 병합에 덮인 빈 자리로 보고 비었다고 했지만 채우기는 그 다음 칸을 썼다
      const nextAnchor = (from: number): number => {
        let c = from
        while (c < table.cols && covered[r][c]) c++
        return c
      }
      const anchors = table.cells[r]?.filter((_, c) => !covered[r][c]) ?? []
      // 칸마다 제 이름표와 쌍점이 있는 줄("성명: | 생년월일:")은 칸마다 제 값 자리(쌍점 뒤)를 가진 칸이다. 옆 칸을 값으로 읽지 않는다
      // 첫 행이 모두 이름표이고 둘째 행이 값으로 시작하는 표의 첫 행은 채우기가 열 머리로 본다(아래 칸에 쓴다): 종전대로 둔다
      if (!(r === 0 && headerData) && isInCellLabelRow(anchors.map(x => x?.text ?? ""))) {
        for (let c = 0; c < table.cols; c++) {
          const cell = covered[r][c] ? undefined : table.cells[r]?.[c]
          if (!cell) continue
          const { start, end } = inCellSlot(cell.text)
          // 쌍점으로 끝나는 앞 칸의 이름 글은 종전 규칙이 내던 꼴 그대로 쌍점만 뗀다("접수번호 ")
          const label = c + cell.colSpan < table.cols && /[:：]\s*$/.test(cell.text) ? cell.text.trim().replace(/[:：]\s*$/, "") : inCellLabel(cell.text)!
          fields.push({ label, value: cell.text.slice(start, end).trim(), row: r, col: c })
        }
        continue
      }
      // 칸이 모두 이름표인 행("구 분 | 위원장 | 위 원 | 간 사")의 옆 칸은 다음 머리다. 채우기도 그 칸에 쓰지 않는다(isAllLabelRow).
      // 종전엔 dry-run 이 "총무과장 = 서울물연구원장" 같은 짝을 내 채우기 결과와 어긋났다
      // 여러 행에 걸친 행 머리가 있는 행("성명(2행) | 김철수 | 연락처", 다시 채운 서식)은 짝 판정이 갈려 종전대로 본다
      const stacked = anchors.some(x => names.has(x))
      if (!stacked && !(filledPairs && r > 0) && (anchors[0]?.rowSpan ?? 1) === 1 && isAllLabelRow(anchors.map(x => x?.text ?? ""), false)) {
        // 다만 표 가운데의 넓은 이름 칸("접수번호 | 접수일 | 처리기간 3일")은 이름 뒤가 값 자리라 채우기가 그 안에 적는다. 이름만 있는 칸으로 낸다
        if (r > 0) for (let c = 0; c < table.cols; c++) {
          const cell = covered[r][c] ? undefined : table.cells[r]?.[c]
          if (cell && cell.colSpan > 1 && isKeywordLabel(cell.text) && isTailLabel(cell.text) && !/^처리\s*기간\s*\S/.test(cell.text.trim()) && !labelsBelow(r + cell.rowSpan, c, cell.colSpan)) fields.push({ label: cell.text.trim(), value: "", row: r, col: c })
        }
        continue
      }
      // 칸 셋 이상이 모두 이름표인 목록 머리 행: 아래 끝 칸 규칙(이름 뒤가 값 자리)을 쓰지 않는다
      const listHead = anchors.length > 2 && isAllLabelRow(anchors.map(x => x?.text ?? ""), false)
      const allNames = !(filledPairs && r > 0) && isAllLabelRow(anchors.map(joinedText), (anchors[0]?.rowSpan ?? 1) > 1)
      /** 옆이 또 이름표거나 없는 이름표 칸 안, 이름 뒤가 값 자리인가. 채우기와 같은 조건(filler.ts 의 canFillInLabel 자리) */
      const writesInside = (cell: IRCell, c: number): boolean => {
        const under = r + cell.rowSpan
        if (cell.blocks?.some(b => b.type === "table") || nameLine(cell.text.split("\n").filter(l => l.trim())) === undefined) return false
        if (names.has(cell)) return true
        const beside = c === table.cols - 1 ? rowHeadOf(cell, c) : undefined
        if (cell.colSpan < 2 && !(beside && isEndLead(beside, joinedText(beside)))) return false
        const below = Array.from({ length: cell.colSpan }, (_, k) => k).filter(k => covered[under] && !covered[under][c + k] && table.cells[under]?.[c + k] && k + table.cells[under][c + k].colSpan <= cell.colSpan).map(k => joinedText(table.cells[under][c + k]))
        const top = allNames && r === 0, next = top && !covered[anchors[0].rowSpan]?.[c] ? table.cells[anchors[0].rowSpan]?.[c] : undefined
        return canFillInLabel(cell, below, r > 0 && (covered[r][0] || anchors[0].rowSpan > 1 || !!blankCells?.has(`${r},${c}`)), top, next && { colSpan: next.colSpan, text: joinedText(next) }, anchors)
      }
      /** 같은 행 머리 아래 가까운 줄 둘 이상이 같은 두 열에 이름과 채운 값을 가졌는가. 채운 표라 옆 글도 값이다("분야 | 첨단바이오" 아래 "미션 | 글로벌 제약…") */
      const besideFilled = (c: number, vc: number): boolean => {
        const name = table.cells[r][c], value = table.cells[r][vc], headed = covered[r][0] || anchors[0].rowSpan > 1
        const filled = (k: number): boolean => {
          const a = covered[k][c] ? undefined : table.cells[k]?.[c], b = covered[k][vc] ? undefined : table.cells[k]?.[vc]
          return !!a && !!b && a.colSpan === name.colSpan && b.colSpan === value.colSpan && isLabelCell(joinedText(a)) && !isBlankSlot(b.text.split("\n")) && !isLabelCell(joinedText(b))
        }
        let n = 0
        for (let k = r - 1; k >= Math.max(0, r - 6) && (!headed || covered[k + 1][0]); k--) if (filled(k)) n++
        for (let k = r + 1; k < Math.min(table.rows, r + 7) && (!headed || covered[k][0]); k++) if (filled(k)) n++
        return n >= 2
      }
      const lastC = [...Array(table.cols).keys()].reverse().find(c => !covered[r][c] && table.cells[r]?.[c])
      /** 끝 칸이 왼쪽 이름표의 값이 아니라 또 다른 이름인가. tailValue: 채운 표라 값인가 */
      let tailName = false, tailValue = false
      /** 윗이름의 값이 들어갈 "한글" 칸 (isHangulSlot): 윗이름으로 낸다 */
      let hangul: IRCell | undefined
      for (let c = 0; c < table.cols; c++) {
        if (covered[r][c] || pairValues.has(c)) continue
        const labelCell = table.cells[r]?.[c]
        if (labelCell && labelCell === hangul) continue
        const vc = nextAnchor(c + (labelCell?.colSpan ?? 1))
        const valueCell = table.cells[r]?.[vc], ac = nextAnchor(vc + (valueCell?.colSpan ?? 1)), after = table.cells[r]?.[ac]?.text
        if (labelCell && valueCell && isLabelCell(labelCell.text) && isHangulSlot(labelCell, valueCell, valueCell.text.split("\n"), after)) {
          const own = after !== undefined && isHangulValue(after.split("\n"))
          fields.push({ label: labelCell.text.trim().replace(/[:：]\s*$/, ""), value: own ? after.trim() : "", row: r, col: c })
          hangul = valueCell
          tailName = ac === lastC && !own
          continue
        }
        // 빗금 칸 앞의 이름도 이름 뒤가 값 자리다. 수가 든 글은 이미 적은 주소다("○○시 ○○로 117 | / | http://…")
        if (labelCell && (names.has(labelCell) || (isLabelCell(labelCell.text) && isDivider(valueCell?.text ?? "", after)))) {
          if (writesInside(labelCell, c) && (names.has(labelCell) || !/\d/.test(labelCell.text))) fields.push({ label: labelCell.text.trim().replace(/[:：]\s*$/, ""), value: "", row: r, col: c })
          continue
        }
        if (!labelCell || !valueCell) continue
        // 행 머리 옆 하위 라벨 칸("신청인 | 상호 또는 법인명칭 | 빈칸")은 값이 아니다 — 채우기도 그 칸에 쓰지 않는다 (#145)
        if (isSubLabelBeside(labelCell.rowSpan, valueCell.text, table.cells[r]?.[nextAnchor(vc + valueCell.colSpan)]?.text)) continue
        // 이름 칸("업체(업소)명")도 같다. 옆이 키워드 라벨("성명")이거나 칸이 모두 이름표인 행은 채우기가 행 머리 칸 안에 적으므로 종전대로 둔다
        if (isNameSubLabel(labelCell.rowSpan, valueCell.text) && !isKeywordLabel(valueCell.text) && !isAllLabelRow(anchors.map(x => x?.text ?? ""), true)) continue
        // 번호 항목명 옆 칸이 또 번호 항목명("① 다발 구역 지도 | ② 결론 카드" 그림 설명 줄)이면 값이 아니다. 채우기도 그 칸을 남의 라벨로 본다(isForeignLabel)
        if (LEADING_ITEM_NO_RE.test(labelCell.text.trim()) && isLoneItemHead(valueCell.text)) continue
        if (IMAGE_ONLY_RE.test(valueCell.text.trim())) continue
        // 날짜 자리표시 칸(「년 월 일부터」)은 값 자리이고, 「(사진)」은 사진 붙일 자리 표시다: 이름표로 보지 않는다(토지출입증)
        // 「일 시」 같은 이름표도 자리표시 꼴이라 「년」이 든 칸만 자리표시로 본다
        if ((isDatePlaceholder(labelCell.text) && labelCell.text.includes("년")) || PHOTO_SLOT_RE.test(labelCell.text.trim())) continue
        // 옆 칸도 이름표("신고인 | 성명 | 생년월일")면 그 글은 값이 아니다. 종전엔 "성명 = 생년월일" 로 냈지만 채우기는 이름 뒤에 적는다.
        // 이름 낱말이 들었거나("사회통계국" 의 "계") 이름표 꼴일 뿐인 글은 값일 수도 있어 채우기가 이름 뒤에 적는 칸에서만 이름으로 본다
        // 고르기 칸("당사자 구분" 옆 "[ ] 신청인 [ ] 피신청인")은 이름이 아니라 왼쪽 이름의 고를 항목이고, 그 옆의 네모는 다음 항목이다("□ 갈등 발생 가능 | ■ 해당 없음")
        const beside = joinedText(valueCell), choice = isChoiceText(labelCell.text), options = isChoiceText(beside), sure = isSureName(labelCell.text, beside)
        if (choice && /^\s*[□☐☑■[［]/.test(beside)) continue
        if (isLabelCell(labelCell.text) && !options && (sure || allNames || isForeignLabel(beside, NO_VALUES)) && (!isItemHead(beside) || isLoneItemHead(beside))) {
          // "30개 내외"·"(직장명) 가나다센터" 같은 글과 채운 표의 글은 값이다
          const valued = !sure && (/^\d|^[(（][^()（）]*[)）]\s*\S/.test(beside) || besideFilled(c, vc))
          const group = isGroupName(labelCell, c === 0, valueCell), inside = !group && !valued && !choice && writesInside(labelCell, c)
          if (inside) fields.push({ label: labelCell.text.trim().replace(/[:：]\s*$/, ""), value: "", row: r, col: c })
          if (inside || sure || (allNames && group && !valued)) { tailName = vc === lastC; continue }
        }
        // 오른쪽 끝 칸이 이름표뿐이면(키워드 · 끝 괄호 설명 · 묶음 옆 띄어 쓴 이름, 「홍길동」 같은 값은 아님) 짝으로 묶지 않는다. 왼쪽 칸은 여러 행에 걸치고 옆 칸보다 넓지 않으면 묶음 이름(「인적사항」 · 「설치자」 4칸 | 「성명」 14칸)이라
        // 내지 않고, 아니면 그 칸도 이름 뒤가 값 자리인 칸이다(「상호」 11칸 | 「등록번호」 7칸, 한 행짜리 「상호(법인명)」)
        const tail = valueCell.text.trim()
        const tailLooksLabel = !options && (isKeywordLabel(tail) || labelBase(tail) !== undefined || (labelCell.rowSpan > 1 && /\s/.test(tail)))
        if (!listHead && (labelCell.rowSpan > 1 || labelCell.colSpan > 1) && vc + valueCell.colSpan === table.cols && isTailLabel(tail) && tailLooksLabel && isLabelCell(labelCell.text)) {
          if (!(labelCell.rowSpan > 1 && labelCell.colSpan <= valueCell.colSpan)) fields.push({ label: labelCell.text.trim().replace(/[:：]\s*$/, ""), value: "", row: r, col: c })
          continue
        }
        const unit = !isLabelCell(labelCell.text) && isUnitLabelBeside(labelCell.text, valueCell.text, table.cells[r]?.[nextAnchor(vc + valueCell.colSpan)]?.text)
        if (unit || isLabelCell(labelCell.text)) {
          const label = labelCell.text.trim().replace(/[:：]\s*$/, "")
          fields.push({ label, value: valueCell.text.trim(), row: r, col: c })
          tailValue = vc === lastC && besideFilled(c, vc)
          if (unit) unitOnly.add(fields[fields.length - 1])
          // 여러 행에 걸친 이름표(「유효기간」 옆 「년 월 일부터」/「년 월 일까지」): 이름표가 걸친 다음 행의 같은 열 빈 값 칸도 같은 이름으로
          // 낸다. 채우기는 배열 값을 이 순서로 넣는다(filler-hwpx 전략 1). 종전엔 첫 행만 내 둘째 칸이 없는 것처럼 보였다
          for (let rr = r + valueCell.rowSpan; rr < Math.min(r + labelCell.rowSpan, table.rows); rr++) {
            const next = covered[rr][vc] ? undefined : table.cells[rr]?.[vc]
            // 날짜 자리표시 칸이거나, 키워드 이름표(「성명」·「희망직종」 꼴) 아래 빈 칸만. 이름표 꼴 아닌 칸 글(「자르는 선」)까지 늘리지 않는다
            if (!next || !(isDatePlaceholder(next.text) || (isBlankValue(next.text) && isKeywordLabel(label)))) break
            fields.push({ label, value: next.text.trim(), row: rr, col: c })
          }
        }
      }
      // 오른쪽 끝 칸: 왼쪽이 여러 행 행 머리이고 칸에 이름표만 있으면 그 이름이 칸이다(값은 이름 뒤). 칸 안 「사건번호 :」처럼
      // 이름과 쌍점만 있는 줄도 칸이다(옆에 값 칸이 없다, 「성 명 : (인)」 포함). 채우기와 같은 규칙
      if (lastC !== undefined && !names.has(table.cells[r]![lastC]) && table.cells[r]![lastC] !== hangul) {
        const cell = table.cells[r]![lastC], text = cell.text.trim(), lines = cell.text.split("\n").filter(l => l.trim())
        const colons = lines.flatMap(l => { const m = CELL_COLON_RE.test(l) && /^\s*([^:：]+?)\s*[:：]/.exec(l); return m && isTailLabel(m[1]) ? [m[1]] : [] })
        // 둘째 줄이 괄호 설명인 이름("사업자등록번호⏎(법인등록번호)")은 한 줄로 보고 가른다
        const isName = !isChoiceText(text) && isTailLabel(nameLine(lines) === undefined ? text : lines.join(" "))
        if (!tailValue && (listHead ? allNames : tailName) && isName && writesInside(cell, lastC)) {
          fields.push({ label: text.replace(/[:：]\s*$/, ""), value: "", row: r, col: lastC })
        } else if (!listHead && lastC + cell.colSpan === table.cols) {
          const head = rowHeadOf(cell, lastC)
          // 이름 낱말이 없는 글은 행 머리 오른쪽에 이름을 쌓은 칸("유전자변형방법 및 특성" 5행 | "전사개시점")에서만 이름이다. 머리 왼쪽에 머리보다 길지 않은 칸이 있거나
          // (결재란의 사람 이름, 대장 머리 줄) 머리가 끝나는 줄의 칸 둘 이상이 바로 아래에 같은 폭의 자료 칸을 두었으면("위반행위" 2행 | "과징금") 열 머리의 글이다
          const end = head ? startAt[lastC - 1] + head.rowSpan : 0
          const stackedName = head !== undefined && head.rowSpan > cell.rowSpan && cellAt.slice(0, lastC).every(b => b === head || !b || b.rowSpan > head.rowSpan)
            && (table.cells[end] ?? []).filter((b, c) => b && c >= lastC && !covered[end][c] && !covered[end - 1][c] && table.cells[end - 1][c]?.colSpan === b.colSpan && !isNameText(b.text)).length < 2
          // 왼쪽 글이 길어 이름표로 안 읽히면("방사성동위원소 등 구입(예정)처 | 전화번호") 여러 행에 걸친 첫 칸 옆에서, 이름 낱말이 든 병합 칸만
          // 한 행짜리 넓은 이름표의 값으로 이미 낸 칸("과제담당관" 2칸 | "홍길동")은 이름이 아니다. "/" 칸은 두 이름 사이의 부호다("도로명주소 | / | 홈페이지 주소")
          const taken = head?.rowSpan === 1 && fields.at(-1)?.row === r && fields.at(-1)?.value === text
          const besideHead = head && !taken && (isNameText(text) || stackedName) && (isLabelCell(labelBase(head.text) ?? head.text) || head.text.trim() === "/")
          const underHead = lastC > 0 && cell.colSpan > 1 && (cellAt[0]?.rowSpan ?? 1) > 1 && isKeywordLabel(text)
          // 괄호 빈칸이 딸린 이름("영업소 소재지⏎(전화번호: )" 한 칸 행)은 제목이 아니라 적는 칸이라 행 머리가 없어도 낸다
          if (!colons.length && !tailValue && (besideHead || underHead || blankCells?.has(`${r},${lastC}`)) && isName && (writesInside(cell, lastC) || signSlot(text))) colons.push(text)
          for (const label of colons) fields.push({ label, value: "", row: r, col: lastC })
        }
      }
    }
  }

  // 전략 2: 헤더+데이터 행 (첫 행이 전부 라벨이면). 전략 1 이 단위 괄호 이름표만 찾은 표("구분 | A 기간 | B 기간" 아래 "증가율(%) | 60 | 50")는
  // 열 머리 표다: 종전처럼 머리 아래 값으로 읽고, 머리 행이 아니어서 전략 2 가 못 읽으면 단위 괄호 칸을 남긴다
  if (fields.length === unitOnly.size && table.rows >= 2 && table.cols >= 2 && !process.has(0)) {
    const unitFields = fields.splice(0)
    const headerRow = table.cells[0]
    const allLabels = headerRow?.every(cell => {
      const t = cell?.text.trim() ?? ""
      return t.length > 0 && t.length <= 20
    }) ?? false
    if (allLabels) {
      for (let r = 1; r < table.rows; r++) {
        if (process.has(r)) continue
        for (let c = 0; c < table.cols; c++) {
          const label = headerRow[c]?.text.trim() ?? ""
          const value = table.cells[r]?.[c]?.text.trim() ?? ""
          // 아래 칸이 또 번호 항목명이거나 그림뿐이면 값이 아니다(전략 1과 같은 규칙, 칸 안에 적는 번호 항목을 쌓은 서식)
          if (label && value && !(LEADING_ITEM_NO_RE.test(label) && isLoneItemHead(value)) && !IMAGE_ONLY_RE.test(value)) {
            fields.push({ label, value, row: r, col: c })
          }
        }
      }
    }
    if (fields.length === 0) fields.push(...unitFields)
  }

  return fields
}

/**
 * 제목으로 나온 입력란 줄: 문단 스타일("개요 3")로 정한 제목은 글자 크기 판정(isFormLabelLine)을 거치지 않아
 * " 발주기관: 서울특별시 광진구청"·"□ 게재목록 : 10건" 도 제목이 된다. 글머리 기호를 걷고 번호 없이 8자 이하 한글 라벨과
 * 쌍점으로 시작하는 40자 이하 줄만 받는다("1. 목적: …"·"Ⅲ. 정책 현황:"·"References:" 는 제목 그대로)
 */
export function isFormLabelHeading(text: string): boolean {
  // 기호 글꼴 글머리는 사용자 정의 영역 글자로 온다(U+F06D 등)
  // 대괄호로 싼 줄("[부서명: 스마트정보과]")도 입력란 줄이다. 닫는 괄호는 값에서 뺀다(scanInlineSegments)
  const t = text.trim().replace(/^[□■○●◦•▪▸※\-\uE000-\uF8FF\u{F0000}-\u{10FFFF}[【〔]\s*/u, "")
  const m = /^([가-힣][가-힣 ]{0,10}?)\s*[:：](?!\/\/)/.exec(t)
  return t.length <= 40 && !!m && m[1].replace(/ /g, "").length <= 8
}

function isInlineFieldBlock(block: IRBlock): boolean {
  if (!block.text) return false
  return block.type === "paragraph" || (block.type === "heading" && isFormLabelHeading(block.text))
}

function extractInlineFields(text: string): FormField[] {
  // "라벨: 값" — 한 줄 다중 라벨("성명:  작성일자: ")은 세그먼트 단위로 분해.
  // 값이 빈 라벨은 여기선 제외 (기존 계약 유지) — extractFormSchema가 수집한다.
  const fields: FormField[] = []
  for (const seg of scanInlineSegments(text)) {
    if (seg.value) {
      fields.push({ label: seg.label, value: seg.value, row: -1, col: -1 })
    }
  }
  return fields
}

// ─── 필드 스키마 (타입 추론) — v3.1 ─────────────────

/** 양식 필드 타입 — 폼 UI 위젯 선택의 근거 (데이트피커/체크박스 등) */
export type FormFieldType = "text" | "date" | "phone" | "email" | "amount" | "checkbox" | "idnum"

/** 서명란 줄에서 빈 항목으로 알릴 이름표: 한 낱말(띄어 쓴 "신 청 인" 포함)이고 사람·기관을 가리키는 끝 글자, 또는 "… 성명"·"… 대표자".
 *  이름까지 적힌 줄("소방행정과장 홍길동 (인)")은 빈 항목이 아니다 */
const SIGNER_RE = /^(?:[가-힣]{1,10}|[가-힣](?: [가-힣]){1,5})(?<=[인자장관사원표주명])(?:\s?[(（][^()（）]{1,12}[)）])?$|^[가-힣]{2,10} (?:성\s?명|대표자?|대리인)$/

/** 타입이 추론된 양식 필드 */
export interface FormFieldSchema extends FormField {
  type: FormFieldType
  /** 라벨에 필수 표시(※·*·★·"(필수)")가 있을 때만 true */
  required?: boolean
  /** 값이 비어 있거나 플레이스홀더(밑줄/괄호 빈칸)뿐 — 채움 대상 */
  empty: boolean
}

export interface FormSchemaResult {
  fields: FormFieldSchema[]
  /** 양식 확신도 (0-1, extractFormFields와 동일) */
  confidence: number
}

/** 라벨 키워드 → 타입 (값 패턴이 우선, 라벨은 폴백) */
const LABEL_TYPE_RULES: Array<[RegExp, FormFieldType]> = [
  [/주민등록번호|외국인등록번호/, "idnum"],
  [/생년월일|일시|날짜|일자|기간|연월일|년월일|신청일|작성일|발급일|접수일/, "date"],
  [/전화|연락처|휴대폰|핸드폰|팩스/, "phone"],
  [/이메일|전자우편|email/i, "email"],
  [/금액|단가|수량|합계|소계|예산|비용|인원|급여|연봉/, "amount"],
]

/** 필드 타입 추론 — 기존 값의 패턴 우선, 없으면 라벨 키워드 */
export function inferFieldType(label: string, value: string): FormFieldType {
  if ([value, label].some(t => /[□☑✓✔]|\[\s*(?:[VvXx✓✔√]\s*)?\]/.test(t))) return "checkbox" // 인쇄된 "[ ]" 도 네모 칸 (#263)

  const v = value.trim()
  if (v) {
    if (/^\d{6}[-\s]?[1-4]\d{6}$/.test(v)) return "idnum"
    if (/^\d{4}\s*[-./년]\s*\d{1,2}\s*[-./월]\s*\d{1,2}\s*일?\s*\.?$/.test(v)) return "date"
    if (/^0\d{1,2}[-.)\s]?\d{3,4}[-.\s]?\d{4}$/.test(v)) return "phone"
    if (/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(v)) return "email"
    // 단위 접미사 또는 천단위 콤마가 있을 때만 값 기반 amount — 맨 숫자
    // (우편번호/접수번호/연도 등)는 라벨 폴백으로 넘긴다
    if (/^[\d,.\s]+(?:원|명|건|개|회|부|매|%)$/.test(v) && /\d/.test(v)) return "amount"
    if (/^\d{1,3}(?:,\d{3})+$/.test(v)) return "amount"
  }

  const norm = label.replace(/\s/g, "")
  for (const [re, type] of LABEL_TYPE_RULES) {
    if (re.test(norm)) return type
  }
  return "text"
}

/** 라벨의 필수 표시 감지 (※·*·★·"(필수)") */
function isRequiredLabel(label: string): boolean {
  return /[*※★]|\(\s*필수\s*\)|（\s*필수\s*）/.test(label)
}

/** 값이 비어 있거나 플레이스홀더(밑줄·괄호 빈칸·대시)뿐인지 */
function isEmptyValue(value: string): boolean {
  // 인쇄된 성별 고르기 표지 "(남ㆍ여)" 는 작성된 값이 아니다 (#263)
  const v = value.replace(/[(（]\s*남\s*[ㆍ·・,/]\s*여\s*[)）]/g, "").trim()
  if (!v) return true
  return /^[\s_()（）\-—–~.·,]*$/.test(v)
}

/**
 * 양식 필드 인식 + 타입/필수/빈값 추론 — 폼 UI 자동 생성용 (v3.1).
 * extractFormFields 결과에 type(date/phone/amount/checkbox/...)·required·empty를 부여한다.
 */
export function extractFormSchema(blocks: IRBlock[]): FormSchemaResult {
  const { fields, confidence } = extractFormFields(blocks)
  const schemaFields: FormFieldSchema[] = fields.map(f => ({
    ...f,
    type: inferFieldType(f.label, f.value),
    required: isRequiredLabel(f.label) || undefined,
    empty: isEmptyValue(f.value),
  }))

  // 값이 빈 인라인 라벨("작성일자:")도 채움 대상으로 노출 —
  // extractFormFields는 값 있는 필드만 수집하므로 여기서 보충한다
  const seen = new Set(schemaFields.map(f => normalizeLabel(f.label)))
  for (const block of blocks) {
    if (!isInlineFieldBlock(block)) continue
    for (const seg of scanInlineSegments(block.text!)) {
      if (seg.value) continue
      const key = normalizeLabel(seg.label)
      if (seen.has(key)) continue
      seen.add(key)
      schemaFields.push({
        label: seg.label,
        value: "",
        row: -1,
        col: -1,
        type: inferFieldType(seg.label, ""),
        required: isRequiredLabel(seg.label) || undefined,
        empty: true,
      })
    }
  }

  // 쌍점 없는 서명란 줄("신청인      (서명 또는 인)")의 이름표도 빈 항목으로: 채우기가 이름표와 날인 표시 사이에 적는다 (signSlot)
  const addSign = (line: string, row: number, col: number): void => {
    const label = signSlot(line)?.label.replace(/\s+/g, " ").trim()
    if (!label || !SIGNER_RE.test(label) || seen.has(normalizeLabel(label))) return
    seen.add(normalizeLabel(label))
    schemaFields.push({ label, value: "", row, col, type: inferFieldType(label, ""), empty: true })
  }
  const walkSigns = (list: IRBlock[], depth: number): void => {
    for (const block of list) {
      if (block.type === "paragraph" && depth === 0) for (const line of (block.text ?? "").split("\n")) addSign(line, -1, -1)
      if (block.type !== "table" || !block.table || depth > 16) continue
      for (const [r, row] of block.table.cells.entries()) for (const [c, cell] of row.entries()) {
        for (const line of (cell?.text ?? "").split("\n")) addSign(line, r, c)
        if (cell?.blocks) walkSigns(cell.blocks.filter(b => b.type === "table"), depth + 1)
      }
    }
  }
  walkSigns(blocks, 0)

  return { confidence, fields: schemaFields }
}
