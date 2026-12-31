/**
 * 번호 시퀀스 포맷터 공용 엔진 — hwpx(gongmun/para-heading)와 hwp5(numbering)가 공유.
 *
 * 정본 규칙은 공문서 생성기(구 gongmun.ts) 기준:
 *  - 원숫자는 50까지(① ~ ㊿), 초과는 순환 대신 "(51)" 괄호수
 *  - 원문자 가나다는 14자(㉮~㉻), 초과는 가나다 서수로 폴백
 * 생성기는 항목부호를 자동 번호가 아니라 문단 글로 쓴다. 한/글 문서의 자동 번호(HWP5·HWPX 파서·렌더)는
 * 표를 넘으면 처음 글자로 돌아가는 hwp5/numbering formatHwpNumber 를 쓴다(⑳ 다음 ①).
 */

// 가나다 초성 14자(쌍자음 제외) — 0xAC00 음절 조합용 초성 인덱스
const HANGUL_INITIALS = [0, 2, 3, 5, 6, 7, 9, 11, 12, 14, 15, 16, 17, 18]
// 단모음 순 중성 인덱스: ㅏ ㅓ ㅗ ㅜ ㅡ ㅣ (편람: 가→…→하→거→…→허→고→…)
const HANGUL_MEDIALS = [0, 4, 8, 13, 18, 20]

/** 0-based n → 가, 나, 다, … 하, 거, 너, … (단모음 연속) */
export function hangulOrdinal(n: number): string {
  const cols = HANGUL_INITIALS.length // 14
  const vowel = HANGUL_MEDIALS[Math.min(Math.floor(n / cols), HANGUL_MEDIALS.length - 1)]
  const init = HANGUL_INITIALS[n % cols]
  return String.fromCodePoint(0xac00 + init * 588 + vowel * 28)
}

/**
 * 0-based n → ① ② … ⑳ ㉑ … ㊿ (U+2460~ / U+3251~ / U+32B1~, 50까지).
 * 초과(실무 도달 불가)는 순환 대신 '(51)' 괄호수 (v4.0.4). 생성기 항목부호·글자 겹치기(PUA) 원 숫자용
 */
export function circledNumber(n: number): string {
  if (n < 20) return String.fromCodePoint(0x2460 + n)        // ①~⑳
  if (n < 35) return String.fromCodePoint(0x3251 + (n - 20)) // ㉑~㉟
  if (n < 50) return String.fromCodePoint(0x32b1 + (n - 35)) // ㊱~㊿
  return `(${n + 1})`
}

/**
 * 0-based n → ㉮ ㉯ ㉰ … ㉻ (U+326E~, 14자). 15번째+는 순환 대신 가나다 서수 (v4.0.4, 생성기 항목부호).
 * 순환(mod 14)이면 15번째가 ㉮로 되돌아가 형제 순번 재유도가 모호해진다
 */
export function circledHangul(n: number): string {
  return n < 14 ? String.fromCodePoint(0x326e + n) : hangulOrdinal(n)
}

const AMOUNT_DIGITS = "영일이삼사오육칠팔구"
const AMOUNT_SMALL = ["", "십", "백", "천"]
const AMOUNT_BIG = ["", "만", "억", "조", "경", "해"]

/**
 * 금액 숫자 → 한글 병기값 (규정 시행규칙 제2조: 아라비아 숫자 다음 괄호 안에 한글).
 * 4자리 그룹 × 만·억·조·경·해, 그룹 안 천·백·십, 숫자 영일이삼사오육칠팔구.
 * 공문 관행대로 `일십`·`일백`·`일천`·`일만`의 "일"을 생략하지 않는다 — 금113,560원(금일십일만삼천오백육십원).
 * 값이 0인 그룹은 단위까지 생략, 0은 "영". 쉼표·공백 등 숫자 아닌 문자는 무시.
 * 반환은 순수 한글 — 접두·접미(금·원·원정)는 호출자가 붙인다.
 */
export function hangulAmount(n: number | string): string {
  const digits = String(n).replace(/\D/g, "").replace(/^0+(?=\d)/, "")
  if (!digits || digits === "0") return "영"
  const groups: string[] = []
  for (let end = digits.length; end > 0; end -= 4) groups.unshift(digits.slice(Math.max(0, end - 4), end))
  let out = ""
  groups.forEach((g, i) => {
    let part = ""
    const padded = g.padStart(4, "0")
    for (let k = 0; k < 4; k++) {
      const d = Number(padded[k])
      if (d) part += AMOUNT_DIGITS[d] + AMOUNT_SMALL[3 - k]
    }
    if (part) out += part + (AMOUNT_BIG[groups.length - 1 - i] ?? "")
  })
  return out
}

const NATIVE_ONES = ["", "하나", "둘", "셋", "넷", "다섯", "여섯", "일곱", "여덟", "아홉"]
const NATIVE_TENS = ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"]

/** 1-based n → 고유어 수사 하나·둘·셋 … 열하나 … 아흔아홉 (Word koreanLegal·LibreOffice "하나, 둘, 셋, ..."). 100 이상·0 은 아라비아 숫자 */
export function nativeKoreanNumber(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 99) return String(n)
  return NATIVE_TENS[Math.floor(n / 10)] + NATIVE_ONES[n % 10]
}

/** 원 한자 숫자 ㊀~㊉ (HWP 번호 모양 14·HWPX CIRCLED_IDEOGRAPH) */
export const CIRCLED_HANJA_DIGITS = "㊀㊁㊂㊃㊄㊅㊆㊇㊈㊉"
/** 천간 한글 갑~계 (HWP 번호 모양 15·HWPX DECAGON_CIRCLE) */
export const GAPEUL_HANGUL = "갑을병정무기경신임계"
/** 천간 한자 甲~癸 (HWP 번호 모양 16·HWPX DECAGON_CIRCLE_HANJA·DOCX ideographTraditional·ODT "甲, 乙, 丙, ...") */
export const GAPEUL_HANJA = "甲乙丙丁戊己庚辛壬癸"
/** 지지 한자 子~亥 (DOCX ideographZodiac·ODT "子, 丑, 寅, ...") */
export const ZODIAC_HANJA = "子丑寅卯辰巳午未申酉戌亥"

/** 1-based n → 표 글자. 표를 다 쓰면 처음 글자로 돌아간다. 0 이하는 아라비아 숫자 */
export function cycleTable(n: number, table: string): string {
  const chars = [...table]
  return n >= 1 ? chars[(n - 1) % chars.length] : String(n)
}

/** 1-based n → 표 글자. 표를 다 쓸 때마다 같은 글자를 하나씩 더 겹쳐 쓴다(ECMA-376 ST_NumberFormat: Z 다음 AA·BB, 하 다음 가가). 0 이하는 아라비아 숫자 */
export function repeatTable(n: number, table: string): string {
  const chars = [...table]
  return n >= 1 ? chars[(n - 1) % chars.length].repeat(Math.floor((n - 1) / chars.length) + 1) : String(n)
}

/** 1-based n → 표 글자. 표를 넘거나 0 이하면 아라비아 숫자 */
export function tableOrDigits(n: number, table: string): string {
  const chars = [...table]
  return n >= 1 && n <= chars.length ? chars[n - 1] : String(n)
}

export const HANGUL_DIGITS = "영일이삼사오육칠팔구"
export const HANJA_DIGITS = "零一二三四五六七八九"

/** n 의 아라비아 숫자를 자리마다 digits 의 글자로 — 자리 단위(십·十) 없이 10 은 "일영"·"一零" */
export function digitByDigit(n: number, digits: string): string {
  return String(n).replace(/\d/g, d => digits[Number(d)])
}

/** 1-based n → 로마 숫자 (범위 밖은 아라비아 숫자 폴백) */
export function romanNumeral(n: number, upper: boolean): string {
  if (n <= 0 || n > 3999) return String(n)
  const values = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1]
  const symbols = upper
    ? ["M", "CM", "D", "CD", "C", "XC", "L", "XL", "X", "IX", "V", "IV", "I"]
    : ["m", "cm", "d", "cd", "c", "xc", "l", "xl", "x", "ix", "v", "iv", "i"]
  let result = ""
  let num = n
  for (let i = 0; i < values.length; i++) {
    while (num >= values[i]) { result += symbols[i]; num -= values[i] }
  }
  return result
}

const MONTH = String.raw`(?:0?[1-9]|1[0-2])`
const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`
/**
 * 월·일로 시작하는 글: "12. 31.(목)까지"·"9. 1. 기준"·"12. 30.까지"·"10. 28(수)"·"10. 28 ~ 11. 3", 두 자리 연도 "26. 10. 28.".
 * "1. 10. 28.(수) 회의"·"1. 10. 28(수) 회의" 는 1번 항목 안의 날짜라 아니고, "2. 3.5% 인상"·"2. 3 ~ 5명" 처럼 뒤가 날 자리가 아닌 글도 번호 항목이다
 */
const DATE_LEAD_RE = new RegExp(
  String.raw`^(?:[23]\d\.\s*${MONTH}\.\s*${DAY}\.(?!\d)|${MONTH}\.\s*${DAY}(?:\.(?!\d|\s*\d{1,2}(?:\.(?!\d)|\.?\s*\([월화수목금토일]\)|\s*[~∼～]\s*${MONTH}\.\s*\d))|\.?\s*\([월화수목금토일]\)|\s*[~∼～]\s*${MONTH}\.\s*\d))`, "u")

/** 첫 "12. " 가 번호 부호 꼴이지만 항목이 아니라 날짜인 글: 생성기가 이 자리를 부호로 벗기면 월이 사라진다 */
export function leadsWithDate(text: string): boolean {
  return DATE_LEAD_RE.test(text)
}

/** 번호 목록 꼴이지만 날짜인 줄: 연도로 시작하거나("2026. 10. 20."·"2026. 하반기 채용") 월·일로 시작하는 글 */
export function isDateLine(text: string): boolean {
  return /^(?:19|20)\d{2}\.(?:\s|$)/.test(text) || leadsWithDate(text)
}
