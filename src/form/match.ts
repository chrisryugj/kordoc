/** 양식 필드 매칭 공용 유틸 — filler.ts, filler-hwpx.ts에서 공유 */

import { isLabelVariant, LABEL_KEYWORDS, VALUE_PLACE_RE, TAIL_MARKS_RE, readableLabel, isBlankValue, isChoiceText, isDatePlaceholder, isLabelCell, isItemHead, isNameSubLabel, endsWithLabelKeyword, withoutItemNo } from "./recognize.js"
import type { FormField } from "../types.js"
import { KordocError } from "../utils.js"
import { parenBlanks, withoutParenBlanks, isBlankOnly, beforeBlank, textWidth } from "./paren-blank.js"
import { NAME_SURNAMES, notPersonName } from "../redact-name-address.js"

/**
 * 채울 값 — 문자열이면 같은 라벨 모든 등장에 동일값(단일 양식),
 * 배열이면 등장 순서대로 하나씩 소진(2~30장 반복 양식·명부형 표).
 */
export type FillValue = string | string[]

/**
 * 채울 값 입력 — 값만 주거나, 서식 변환(format)을 함께 지정한다.
 * 프로필엔 정준값 하나(생년월일 "19900315"), 서식마다 모양이 다를 때
 * format이 도구 안에서 변환한다 (claw-hwp secure-fill 포맷엔진 이식).
 */
export type FillInput = FillValue | { value: FillValue; format?: string }

// ─── 값 서식 변환 (claw-hwp secure-fill formatValue 이식) ─────────────

/** 값의 숫자. 범위(02-450-7114~5)는 수 하나가 아니라서 빈 글: 모으면 다른 번호가 된다 */
const digitsOf = (v: string): string => /\d\s*[~∼～]\s*\d/.test(v) ? "" : v.replace(/\D/g, "")

/** 시각 하나: 14:30·14:30:05.0·14시 30분. "3시간" 은 아니다 */
const CLOCK = /\d{1,2}(?:(?::\d{2}){1,2}(?:[.,]\d+)?|\s*시(?!간)(?:\s*\d{1,2}\s*분)?)/.source
/** 날짜 뒤에 적은 시각(시각 범위·"14~16시"·시간대 포함)부터 끝까지 */
const TIME_TAIL = new RegExp("(?<![\\d:])(?:\\d{1,2}\\s*[~∼～]\\s*(?=\\d{1,2}\\s*시))?" + CLOCK + "(?:\\s*[~∼～-]\\s*(?:(?:오전|오후)\\s*)?" + CLOCK + "|[+-]\\d{2}:?\\d{2})?\\D*$")
/** 붙여 쓴 날짜와 시각: 20261225143000·20261225T1430 */
const STAMP = /^(\D*\d{8})[T\s]?(?:[01]\d|2[0-3])[0-5]\d(?:[0-5]\d)?\D*$/

function parseYMD(v: string): { y: string; yy: string; m: string; d: string } | null {
  let y: string, m: string, day: string
  // 시각을 떼고 남은 수가 날짜 하나일 때만 읽는다. 종전엔 숫자를 모아 앞 8자리를 읽어 기간 2009.03 ~ 2012.02 가 2009-03-20 이 됐다
  const parts = v.replace(TIME_TAIL, "").replace(STAMP, "$1").split(/[^0-9]+/).filter(Boolean)
  // 구분자(. - / 년월일 등)로 분리된 3토큰이면 미패딩 날짜(2026.7.5·2026년 7월 5일)로 우선 해석
  if (parts.length === 3 && /^(?:\d{4}|\d\d?)$/.test(parts[0])) {
    const [yp, mp, dp] = parts
    const yn = +yp
    y = yp.length === 4 ? yp : String(yn <= 29 ? 2000 + yn : 1900 + yn)
    m = mp.padStart(2, "0")
    day = dp.padStart(2, "0")
  } else if (parts.length > 2 || (parts.length === 2 && parts[0].length === 4 && parts[1].length === 2)) {
    // 연월(2009.03·2009년 03월)은 일이 없어 원형을 둔다. 종전엔 200903 을 20년 9월 3일로 읽어 2020.09 를 적었다
    return null
  } else {
    const d = parts.join("")
    if (d.length === 8) { y = d.slice(0, 4); m = d.slice(4, 6); day = d.slice(6, 8) }
    else if (d.length === 6) { const yy = +d.slice(0, 2); y = String(yy <= 29 ? 2000 + yy : 1900 + yy); m = d.slice(2, 4); day = d.slice(4, 6) }
    else return null
  }
  // 월 1-12·일 1-31 범위 밖이면 fail-open(쓰레기 날짜 무음 기입 방지)
  if (+m < 1 || +m > 12 || +day < 1 || +day > 31) return null
  return { y, yy: y.slice(2), m, d: day }
}

/** 영문자 덩어리가 날짜 토큰만으로 이루어졌나. yyyy·mm·dd 는 yy·m·d 를 두 번 적은 것이라 이 셋만 본다: 긴 것과 짧은 것을 함께 두면 m 이 이어진 덩어리를 나누는 경우를 모두 따져 글자마다 시간이 1.6배가 됐다 */
const DATE_TOKEN_RUN = /^(?:yy|m|d)+$/i
const DATE_TOKEN = /yyyy|yy|mm|dd|m|d/gi
/** 서식의 시각 자리: hh:mm·h시 m분 s초·hhmmss. 앞이 날짜 토큰이나 T 여도 시각이다(yyyymmddhhmm·ddThh:mm). 뒤의 Z 는 시각 자리 밖의 글자다(hh:mm:ssZ) */
const CLOCK_SLOT = /(?<=^|[^a-z]|dT?)hh?(?::?mm?(?::?ss?)?|\s*시(?:\s*mm?\s*분(?:\s*ss?\s*초)?)?)(?![a-y])/gi

/** 값에 적힌 시각 [시, 분, 초]. 시각이 없거나 둘(14:00~16:00)이면 null */
function parseClock(v: string): [number, number, number] | null {
  // 시간대(+09:00)는 둘째 시각이 아니다. 줄표는 시각 범위(14:00-16:00)와 같은 꼴이라 더하기 꼴만 뗀다
  const tail = (TIME_TAIL.exec(v)?.[0] ?? "").replace(/\+\d{2}:?\d{2}(?=\D*$)/, "")
  const found = STAMP.test(v) ? v.replace(/\D/g, "").slice(8).match(/../g) : /[~∼～]/.test(tail) ? null : tail.match(/\d+/g)
  if (!found || (tail.match(new RegExp(CLOCK, "g")) ?? []).length > 1) return null
  const [h, m = 0, s = 0] = found.map(Number)
  // 숫자에 붙여 쓴 2:30pm 과 점을 찍은 p.m. 도 오후다
  const hour = h < 12 && /오후|(?<![a-z])p\.?m\.?(?![a-z])/i.test(v) ? h + 12 : h === 12 && /오전|(?<![a-z])a\.?m\.?(?![a-z])/i.test(v) ? 0 : h
  return hour <= 24 && m < 60 && s < 60 ? [hour, m, s] : null
}

/**
 * 날짜 서식: yyyy·yy·mm·m·dd·d, 요일 ddd·aaa(금)·dddd·aaaa(금요일), 시각 hh:mm·h시 m분·hhmm.
 * 영문자 덩어리 전체가 토큰일 때만 바꾼다: yyyymmdd 는 토큰이고 recommended·added 는 낱말이다. 값에 시각이 없는데 서식에 있거나, 모르는
 * 토큰(mmm)이 들었거나, 토큰이 하나도 없으면 값을 그대로 돌려준다. 서식 글자(hh·mmm)가 칸에 적히면 안 된다
 */
function fmtDate(v: string, style: string): string {
  const p = parseYMD(v)
  if (!p) return v
  const tokens: Record<string, string> = { yyyy: p.y, yy: p.yy, mm: p.m, dd: p.d, m: String(+p.m), d: String(+p.d) }
  const date = new Date(Date.UTC(+p.y, +p.m - 1, +p.d))
  let clock = parseClock(v), filled = false, unknown = false
  const out = (style || "yyyy-mm-dd")
    .replace(CLOCK_SLOT, slot => {
      if (!clock) { unknown = true; return slot }
      const [h, m, s] = clock
      filled = true
      clock = null // 시각 자리가 둘이면(hh:mm ~ hh:mm) 값 하나로 채우지 못한다
      const pad = (n: number) => (tok: string) => String(n).padStart(tok.length, "0")
      return slot.replace(/hh?/i, pad(h)).replace(/mm?/i, pad(m)).replace(/ss?/i, pad(s))
    })
    .replace(/[a-z]+?(?=T\d)|[a-z]+/gi, run => {
      if (/^(?:d{3,4}|a{3,4})$/i.test(run)) {
        filled = true
        if (date.getUTCDate() !== +p.d) unknown = true // 2월 30일에는 요일이 없다
        return "일월화수목금토"[date.getUTCDay()] + (run.length === 4 ? "요일" : "")
      }
      if (/^(?:h+|s+)$/i.test(run)) unknown = true // 분 없이 적은 hh, 시각 자리 밖에 남은 ss
      if (!DATE_TOKEN_RUN.test(run)) return run
      filled = true
      if (/m{3}/i.test(run)) unknown = true
      return run.replace(DATE_TOKEN, tok => tokens[tok.toLowerCase()]!)
    })
  return filled && !unknown ? out : v
}

/** 숫자 마스크 — `#` 하나가 값의 다음 숫자 하나를 소비, 리터럴은 통과 */
function maskDigits(v: string, pattern: string): string {
  const ds = digitsOf(v)
  const need = (pattern.match(/#/g) ?? []).length
  // # 개수와 숫자 개수가 다르거나 패턴에 # 가 없으면, 그럴듯한 오값·끝자리 폐기·
  // 값 삭제 대신 원형을 반환한다 (무음 왜곡 금지 — fail-open).
  if (need === 0 || ds.length !== need) return v
  let i = 0
  return pattern.replace(/#/g, () => ds[i++])
}

/** 국내 전화: 지역번호(02·0XX)나 네 자리 050X·0303, 국번 3~4자리, 끝 4자리 */
const PHONE = /^(02|050\d|0303|0[13-8]\d)(\d{3,4})(\d{4})$/

function fmtPhone(v: string, style: string): string {
  const groups = v.match(/\d+/g) ?? []
  // 국제 표기(+82 10-…·82)2-…·+82 (0)10-…)는 국내 번호로 읽는다. 종전엔 82 를 지역번호로 끊어 821-01234-5678 이 됐다
  const p = PHONE.exec(groups.join("").replace(/^820?(?=[1-9])/, "0"))
  // 번호 하나로 끊을 수 없으면 원형. 종전엔 이어지는 번호(02-450-7114~5)·내선·둘째 번호의 숫자까지 모아 02-4507-1145 가 됐다
  if (!p || groups[groups.length - 1].length < 4) return v
  const [, a, b, c] = p
  switch (style) {
    case "digits": return a + b + c
    case "dot": return `${a}.${b}.${c}`
    case "space": return `${a} ${b} ${c}`
    case "intl": return `+82-${a.slice(1)}-${b}-${c}`
    case "intl-paren": return `82)${a.slice(1)}-${b}-${c}`
    default: return `${a}-${b}-${c}` // hyphen
  }
}

function fmtRRN(v: string, style: string): string {
  const d = v.replace(/\D/g, "")
  if (d.length !== 13) return v
  switch (style) {
    case "digits": return d
    case "front": return d.slice(0, 6)
    case "masked": return `${d.slice(0, 6)}-${d[6]}******`
    default: return `${d.slice(0, 6)}-${d.slice(6)}` // hyphen
  }
}

/**
 * 값 서식 변환 — `종류:스타일` 접두형(date:/phone:/rrn:/mask:/digits/upper/lower/nospace)
 * 또는 접두 없는 자유 패턴(`#` 포함 → 숫자마스크, yyyy·yy·mm·dd 포함 → 날짜 토큰).
 * 모르는 포맷은 값 원형 반환 (fail-open — 채움 자체는 진행).
 */
export function formatFillValue(value: string, format?: string): string {
  if (!format) return value
  const ci = format.indexOf(":")
  const kind = (ci >= 0 ? format.slice(0, ci) : format).toLowerCase()
  const style = ci >= 0 ? format.slice(ci + 1) : ""
  if (kind === "date") return fmtDate(value, style)
  if (kind === "phone") return fmtPhone(value, style)
  if (kind === "rrn") return fmtRRN(value, style)
  if (kind === "mask") return maskDigits(value, style)
  if (kind === "digits") return digitsOf(value) || value
  if (kind === "upper") return value.toUpperCase()
  if (kind === "lower") return value.toLowerCase()
  if (kind === "nospace") return value.replace(/\s+/g, "")
  if (format.includes("#")) return maskDigits(value, format)
  if (/yy|mm|dd/i.test(format)) return fmtDate(value, format)
  return value
}

/**
 * 다중값 커서 — 라벨별 값 소비 상태를 추적한다.
 * 스칼라 값은 무한 반복(기존 동작), 배열 값은 적용 순서대로 소진되며
 * 다 쓰면 available=false가 되어 이후 등장은 채우지 않는다.
 */
export class ValueCursor {
  private nextIdx = new Map<string, number>()
  constructor(private values: Map<string, FillValue>) {}

  keys(): IterableIterator<string> {
    return this.values.keys()
  }

  has(key: string): boolean {
    return this.values.has(key)
  }

  isArray(key: string): boolean {
    return Array.isArray(this.values.get(key))
  }

  /** 남은 값이 있으면 true (스칼라는 항상 true) */
  available(key: string): boolean {
    const v = this.values.get(key)
    if (v === undefined) return false
    return typeof v === "string" || (this.nextIdx.get(key) ?? 0) < v.length
  }

  /** 현재 값 미리보기 (소진 없음) */
  peek(key: string): string | undefined {
    const v = this.values.get(key)
    if (v === undefined) return undefined
    if (typeof v === "string") return v
    const i = this.nextIdx.get(key) ?? 0
    return i < v.length ? v[i] : undefined
  }

  /** 배열 값 개수와 쓴 개수 (스칼라는 undefined) */
  usage(key: string): { total: number; used: number } | undefined {
    const v = this.values.get(key)
    return Array.isArray(v) ? { total: v.length, used: this.nextIdx.get(key) ?? 0 } : undefined
  }

  /** 값 소비 — 배열이면 커서 전진, 소진 시 undefined */
  consume(key: string): string | undefined {
    const v = this.values.get(key)
    if (v === undefined) return undefined
    if (typeof v === "string") return v
    const i = this.nextIdx.get(key) ?? 0
    if (i >= v.length) return undefined
    this.nextIdx.set(key, i + 1)
    return v[i]
  }

  /** 스칼라 키를 처음 쓴 칸의 원래 글: 두 번째 이후 등장은 빈 칸·같은 견본 글에만 쓴다 */
  private firstTarget = new Map<string, string>()

  /** 스칼라 키의 두 번째 이후 등장: 빈 칸이거나 첫 등장과 같은 견본 글일 때만 쓴다 (끝의 수신자 명단·서명란 같은 남의 글 보호) */
  laterOk(key: string, current: string): boolean {
    return this.isArray(key) || !this.firstTarget.has(key) || isBlankValue(current) || current.replace(/\s/g, "") === this.firstTarget.get(key)
  }

  /** 입력에 있고 아직 문서에 쓰지 않은 키인가 */
  unused(key: string): boolean {
    return this.has(key) && !this.firstTarget.has(key)
  }

  markFirst(key: string, current: string): void {
    if (!this.isArray(key) && !this.firstTarget.has(key)) this.firstTarget.set(key, current.replace(/\s/g, "")) // 줄바꿈 자리만 다른 같은 견본 글은 같은 글이다
  }

  /** 첫 등장이 묶음 이름표(isGroupName)라 쓰지 않은 키: 뒤에 다시 나오면 빈 자리(서명란)에만 쓴다. 종전엔 작성방법 표의 "신청내용" 설명 글을 덮었다 */
  readonly groupNames = new Set<string>()

  /** 문서에 이름(정규화)이 꼭 같은 칸·인라인 이름표가 있는 키: 앞부분 맞춤으로 다른 칸에 쓰지 않는다 (findMatchingKey) */
  private docLabels = new Set<string>()

  /** 문서의 칸 글·인라인 이름표(정규화 전)를 알린다 */
  addDocLabels(labels: Iterable<string>): void {
    for (const l of labels) for (const n of [normalizeLabel(l), normalizeLabel(withoutItemNo(l))]) if (n && this.values.has(n)) this.docLabels.add(n)
  }

  /** 앞부분 맞춤 허용: 이 키와 꼭 같은 이름의 칸이 문서에 없을 때만 */
  prefixOk(key: string): boolean {
    return !this.docLabels.has(key)
  }
}

/** 어노테이션 빈칸 "(한자： )"·"(전화번호:  )": 라벨처럼 보여도 값을 받는 자리 */
export const ANNOTATION_BLANK_RE = /(?:^|[)）])[^(（)）]*[(（][^)）]*[:：]\s*[)）]/

/** 남의 라벨 칸(값으로 덮으면 안 되는 칸): 날짜 자리표시가 아닌 키워드 라벨·다른 입력 키의 라벨("허가일자"·"전 공")·①번호 라벨("① 지번").
 *  두 채우기 경로(filler-hwpx·filler)가 같은 규칙을 쓴다 */
export function isForeignLabel(text: string, values: ValueCursor): boolean {
  // 날짜 자리표시는 값 자리 — 문단을 이어 붙인 "년 월 입학" + "년 월 졸업" 은 키워드 "학년" 을 품는다 (#146)
  if (isDatePlaceholder(text)) return false
  // 고르기 칸도 값 자리다. 종전엔 "[ ] 보험 [ ] 일반" 의 "반" 을 이름 낱말로 보아 "견적 구분" 값을 이름표 옆에 적었다
  if (isChoiceText(text)) return false
  const t = text.trim()
  // 어노테이션 빈칸 하나뿐인 칸("(전화번호: )")은 키워드를 품어도 값 자리다. 종전엔 빈칸이 짧으면 남의 라벨로 보아 "주소" 값을 이름표 칸에 적었다
  if (ANNOTATION_ONLY_RE.test(t) || isBlankOnly(t)) return false
  // 칸 안 이름표 뒤가 서명란("성명 :      (서명 또는 인)")이면 값 자리다. 읽은 글은 빈칸이 줄어 짧은 이름표로 보였다. 그 이름이 아직 쓰지 않은
  // 다른 키면 그 키의 자리다: 옆 이름표 값을 적으면 "성명" 값이 다음 사람 서명란으로 밀린다
  const slot = SEAL_TAIL_RE.test(t) ? cellValueSlot(t) : null
  if (slot && slot.start > 0) return values.unused(normalizeLabel(t.slice(0, slot.start)))
  if (isKeywordLabel(text)) return true
  // 끝 괄호 설명은 길이에 넣지 않는다: 종전엔 "사업자등록번호" 배열 값이 옆 머리 "⑩지분율 또는 분담내용 (공동도급인 경우)" 를 덮었다
  if (/^[①-⑳]/.test(t) && t.replace(/(?<!\s)\s*[(（][^()（）]*[)）]$/, "").length <= 20) return true
  // 이름을 글자별로 나눠 적는 칸("성명(한글) | (한자)"). 종전엔 "성명" 값이 인쇄된 "(한자)" 를 지웠다
  if (/^[(（]\s*(?:한\s*글|국\s*문|한\s*자|영\s*문)\s*[)）]$/.test(t)) return true
  // 이름표에 괄호 빈칸이 딸린 칸("공사현장 대리인 소재지 (전화번호: )")은 그 이름의 칸이다. 종전엔 "공사 현장" 값이 그 이름 앞에 적혔다
  const own = withoutParenBlanks(t)
  if (own !== t && (isKeywordLabel(own) || ADDRESS_NAME_RE.test(own) || labelNames(own).some(k => values.has(k)))) return true
  if (ANNOTATION_BLANK_RE.test(t)) return false // "(한자： )" 어노테이션 빈칸 칸은 값 자리
  const n = normalizeLabel(t)
  return !!n && values.has(n) // 정확 일치만: 접두 매칭이면 값 "수신자 참조" 가 키 "수신자" 의 라벨로 오인된다
}

/** 주소를 묻는 이름으로 끝나는 글("사무소 소재지", 끝 괄호 설명 허용) */
export const ADDRESS_NAME_RE = /(?:주\s*소|소재지|거주지)\s*(?:[(（][^()（）]*[)）])?$/

/** 이름이 맞은 칸의 옆 칸이 괄호 설명이 있는 다른 이름인가("생년월일(사업자 또는 법인등록번호)"). 길어서 isForeignLabel 에 들지 않아 "성명(법인명)" 값이 옆 칸의
 *  이름을 덮었다. 첫 괄호 앞이 이름 낱말로 끝나거나 설명을 뗀 이름이 다른 입력 키일 때다("상장번호 알림(제안부문)" 같은 값은 이름 낱말로 끝나지 않는다) */
export function isExplainedLabel(text: string, values: ValueCursor): boolean {
  const t = text.trim(), base = labelBase(t)
  return base !== undefined && !isDatePlaceholder(t) && !SEAL_TAIL_RE.test(t) && ( // "성 명 (인)" 의 괄호는 설명이 아니라 도장 자리다
    endsWithLabelKeyword(t.split(/[(（]/)[0]) || (values.has(base) && isLabelCell(t)))
}

/** 이름 낱말(LABEL_KEYWORDS)은 아니지만 서식에 이름으로만 인쇄되는 말("직업"·"상호(명칭)"·"발급일ㆍ열람일"·"시설 면적 (㎡)"). 법령 서식 838건의 빈칸 이름에서 골랐다 */
const PRINTED_NAME_RE = new RegExp("^(?:" + [
  "상호|명칭|차명|차종|품명|업종|지목|지번|직업|국적|성별|직책|예금주|전자우편|소재지",
  "(?:기관|업체|회사|법인|단체|사업장|업소|시설|사업|공사|제품|모델|은행|금융기관)명",
  "(?:등록|허가|신고|접수|발급|발행|열람|제출|승인|개설|협의|변경)일|[가-힣]{2,4}연월일",
  "[가-힣·ㆍ()]{0,14}면적",
].join("|") + ")(?:[·ㆍ,/][가-힣]{2,5})?(?:[(（][^()（）]*[)）])?$")
/** 이름 낱말이 없어도 칸 이름으로 보는 끝말("시설의 종류"·"개업 일자"·"변경 전"). 법령 서식 838건에서 옆이 빈 칸인 글의 끝말을 모으고, 다른 문서 3,030건에서 값으로
 *  적힌 말은 뺐다(머리 줄에만 나오는 말은 남겼다). 세 글자 "…일" 은 사람 이름일 수도 있어 날짜 낱말만 본다 */
const NAME_TAIL_RE = new RegExp("(?:" + [
  "일자|(?:처리|결정|확정|양도|취득|수료|입사|퇴사|퇴직|채용|임명|임용|보직|기준|설립|계약|체결|해제|개시|시작|재개|종료|만료|만기|마감|전입|전역|교부|의결|신청|요청|의뢰|희망|예정)일",
  "(?:조정|투자|창업|착공|준공|착수|완료|점검|검사|판정|확인|귀가|연행|폐쇄|인증|인가|수리|회신|통지|통보|공고|공개|작성|발송|수령|구입|입고|반입|지급|지출|납부|납입|상환|시행|실시|발생|조회|처분|합격|이전|말소)일",
  "종류|방법|위치|용도|이유|내용|사항|관계|결과|범위|유형|형식|형태|규격|크기|규모|횟수|중량|용량|높이|길이|너비|연도|년도|시기|기한|여부|상태|특성|특징|개요|요지|업종|업태|인원|코드",
  "제목|[항종과]목|거주지|[주본수]거지|[가-힣]{2}액|(?:사용|생산|출하|배출|발생|적재|반입|반출|거래|취급|판매|공급)량|[가-힣]{2}[원자대구]수|(?:제출|수신|수요|사용|출하|공급|거래|구입|판매)처|변경[전후]|^지역|^구역",
].join("|") + ")$")
/** 그 끝말이 이름과 같은 세 글자 사람 이름(성 + "형식"·"상태"). "주용도"·"전년도" 는 이름표다 */
const PERSON_LIKE_RE = new RegExp(`^(?!주용도|전년도)[${NAME_SURNAMES}](?:형식|형태|상태|유형|연도|인원|규모|용도|기한|시기|일자)$`)
const hasNameTail = (name: string): boolean => {
  const t = name.replace(/\s/g, "")
  return NAME_TAIL_RE.test(t) && !PERSON_LIKE_RE.test(t)
}
/** 옆 칸이 그런 이름인가. 종전엔 "성명 | 상호" 행의 "성명" 값이 인쇄된 "상호" 를, "주민등록번호 | 조회 기준일" 행의 값이 인쇄된 "조회 기준일" 을 지웠다. 이름을 고르는
 *  칸("변경 항목 | 상호")과 제목 칸("안건 | 심의 결과")의 글은 값이고, 낱말이 모두 이름표에 든 칸("상병명 및 상병코드 | 상병명     상병코드")은 그 이름표의 값 자리다 */
export const isPrintedName = (label: string, text: string): boolean => {
  const t = withoutParenBlanks(text).trim(), asked = normalizeLabel(label), words = t.split(/\s+/)
  if (words.length > 1 && asked !== normalizeLabel(t) && words.every(w => asked.includes(w))) return false
  return (PRINTED_NAME_RE.test(text.replace(/\s/g, "")) || (isLabelCell(t) && !isChoiceText(t) && hasNameTail(labelBase(t) ?? t)))
    && !/(?:구분|항목|내용|종류|사항|대상|제목|안건|건명|지표명?|(?:부록|참고)\d*)$/.test(asked)
}

/** 사람이 아니라 직위·주소 같은 것을 묻는 이름 */
const ATTRIBUTE_RE = /^(?:(?:직위|직급|직책|계급|소속|부서|주소|전화(?:번호)?|휴대(?:폰|전화)|핸드폰|연락처|생년월일|주민등록번호|이메일|팩스(?:번호)?)[및,/ㆍ]*)+$/
/** 그런 이름의 옆 칸이 사람 이름을 적는 서명란("성명 :      (서명 또는 인)")인가. 종전엔 "직위" 값이 성명 자리에 적혔다 */
export function isOthersSign(label: string, text: string): boolean {
  if (!SEAL_TAIL_RE.test(text) || !ATTRIBUTE_RE.test(labelBase(label) ?? normalizeLabel(label))) return false
  const slot = cellValueSlot(text)
  return !!slot && /^(?:성명|이름)$/.test(normalizeLabel(text.slice(0, slot.start)))
}

/** 라벨 정규화 — 콜론/공백/특수문자 제거, 비교용 */
export function normalizeLabel(label: string): string {
  // 첨자 태그(<sup>·<sub>, 파서가 칸 글에 넣음)는 걷는다 — 이름표 "면적(m<sup>2</sup>)" 가 입력 키 "면적(m2)" 와 맞게
  // 원문 글자 태그 꼴(IR 표기 "m\<sup>2\</sup>")도 같게 걷는다. 첨자 문자와 단위 글자(²·㎡·㎏)도 풀어 적은 것과 같게 본다:
  // 엑셀 열 이름 "면적(㎡)" 이 서식의 "면적(m²)" 칸을 채우지 못했다
  return readableLabel(label).trim().replace(/\\?<\/?su[bp]>/g, "").replace(/[²³¹⁰⁴-⁹₀-₉㍱-㏟]/g, c => c.normalize("NFKC")).replace(/[:：\s()（）·ㆍ・･]/g, "")
}

/** 칸 이름 끝의 괄호 설명을 뗀 정규화 이름 (「성명(법인명 또는 사업자명)」 → 「성명」). 괄호 설명이 없거나 떼면 비면 undefined */
export function labelBase(raw: string): string | undefined {
  const stripped = raw.replace(/<\/?su[bp]>/g, "").trim().replace(/[:：]\s*$/, "")
  const m = /^(.+)[(（][^()（）]*[)）]$/s.exec(stripped)
  if (!m) return undefined
  const base = normalizeLabel(m[1])
  return base && base !== normalizeLabel(stripped) ? base : undefined
}

/** 칸 글이 꼭 가리키는 이름들(정규화): 칸 글 전체, 끝 괄호 설명을 하나나 둘 뗀 이름("성명(한글)⏎(한자)" → "성명"), 괄호 빈칸을 뗀 이름("주소⏎(전화번호 :    )" → "주소"), 그리고 저마다 앞의 항목 번호를
 *  뺀 이름("③ 주 소" → "주소"). 종전엔 번호가 인쇄된 서식에 "주소" 로 준 값을 넣지 못했다 */
export function labelNames(raw: string): string[] {
  const own = withoutParenBlanks(raw)
  return (own === raw ? [raw] : [raw, own]).flatMap(t => [t, withoutItemNo(t)]).flatMap(t => [normalizeLabel(t), labelBase(t), labelBase(t.trim().replace(/[(（][^()（）]*[)）]$/, ""))]).filter((n): n is string => !!n)
}

/** 칸마다 칸 안 빈칸(전략 0 "팩스번호(    )")에 값을 쓴 키. 그 칸의 이름으로 옆 칸까지 채우지 않는다: 종전엔 "팩스번호(    ) | /" 의 "/" 도 덮었다 */
export type PatternFilled<C> = Map<C, Set<string>>
export function notePattern<C>(filled: PatternFilled<C>, cell: C, keys: string[]): void {
  const own = filled.get(cell) ?? new Set()
  for (const k of keys) own.add(k)
  filled.set(cell, own)
}

/**
 * 정규화된 셀 라벨과 입력 값 맵에서 최적 매칭 키를 찾음.
 *
 * 매칭 우선순위:
 * 1. 정확 매칭 (normalizedCellLabel === key)
 * 2. 접두사 기반 매칭 (60% 이상 겹침 필요). 이름이 꼭 같은 칸이 문서에 있는 키(prefixOk 가 false)는 하지 않는다:
 *    종전엔 "검침시간" 값이 먼저 나온 "검침 시간대" 칸 옆 머리 칸을 덮고 제 칸 "검침시간" 은 빈 채 남았다 (52차)
 */
export function findMatchingKey(
  cellLabel: string,
  values: { has(key: string): boolean; keys(): Iterable<string>; prefixOk?(key: string): boolean },
  raw?: string,
): string | undefined {
  // 1) 정확 매칭
  if (values.has(cellLabel)) return cellLabel
  // 1-1) 끝 괄호 설명이나 괄호 빈칸을 뗀 이름이 정확히 같으면: 칸 「성명(법인명 또는 사업자명)」 · 「주소(연락처)」 ← 키 「성명」 · 「주소」
  const exact = raw === undefined ? undefined : labelNames(raw).find(n => values.has(n))
  if (exact !== undefined) return exact

  // 2) 접두사 기반 매칭 — 가장 긴 매칭 우선 (= 가장 구체적)
  //    단, 길이 비율 60% 이상 겹쳐야 매칭 (오탐 방지)
  let bestKey: string | undefined
  let bestLen = 0

  for (const key of values.keys()) {
    if (values.prefixOk && !values.prefixOk(key)) continue
    if (cellLabel.startsWith(key)) {
      if (key.length >= cellLabel.length * 0.6 && key.length > bestLen) {
        bestLen = key.length
        bestKey = key
      }
    } else if (key.startsWith(cellLabel)) {
      // 역방향(짧은 셀이 긴 키를 흡수)은 0.75 — 0.6이면 셀 "대리인"이 키
      // "대리인성명"을 흡수해 성명 값이 대리인 라벨 옆에 들어간다
      if (cellLabel.length >= key.length * 0.75 && cellLabel.length > bestLen) {
        bestLen = cellLabel.length
        bestKey = key
      }
    }
  }

  return bestKey
}

/**
 * 값 셀이 키워드 라벨(섹션 헤더의 하위 라벨)인지 판별.
 * "성명", "주소" 같은 키워드 라벨이면 true → 스킵 대상.
 * "(한자：)" 같은 어노테이션이면 false → 채울 수 있음.
 */
export function isKeywordLabel(text: string): boolean {
  const trimmed = text.trim().replace(TAIL_MARKS_RE, "").trim()
  if (!trimmed || trimmed.length > 15 || VALUE_PLACE_RE.test(trimmed) || isBlankOnly(trimmed)) return false
  if (DATE_NAME_RE.test(trimmed)) return true
  for (const kw of LABEL_KEYWORDS) {
    if (trimmed.includes(kw)) return true
  }
  return false
}

/**
 * 셀 텍스트에서 인셀 패턴을 찾아 교체 — 체크박스 + 괄호 빈칸.
 *
 * 지원 패턴:
 * 1. 괄호 빈칸: `일반(  )통` → 키 "일반통" 또는 "일반" 매칭 시 → `일반(값)통`
 * 2. 체크박스: `□부` → 키 "부" 매칭 시 → `☑부`, `[ ]부` → `[√]부` (값이 "☑","✓","√","v","V","true","1" 등)
 *
 * 이름이 괄호 안에 있는 빈칸("(전화번호:    )")은 parenBlanks 로 따로 읽는다.
 *
 * @returns 교체된 텍스트 + 매칭된 키 목록 + 바꾼 자리(cellText 좌표, 차례대로). null이면 교체 없음.
 */
export function fillInCellPatterns(
  cellText: string,
  values: ValueCursor,
  matchedLabels: Set<string>,
  /** require_unique 2차에서 거부된 라벨 셀 차단 (sfill-2 전략0) — 전략 1~3과 동일 계약 */
  blockedLabels?: Set<string>,
  /** 칸 글에 넣을 때 값을 바꾸는 함수: IR 글은 리터럴 "<u>"·"$" 를 IR 규약으로 담는다(filler.ts). 보고하는 값(matches)은 그대로 */
  encode: (value: string) => string = v => v,
): { text: string; matches: Array<{ key: string; label: string; value: string }>; edits: Array<{ start: number; end: number; replacement: string }> } | null {
  const matches: Array<{ key: string; label: string; value: string }> = []
  const edits: Array<{ start: number; end: number; replacement: string }> = []

  // 1) 괄호 빈칸: keyword(\s+)suffix → keyword(value)suffix
  for (const m of cellText.matchAll(/(?<![가-힣A-Za-z])([가-힣A-Za-z]+)\(\s{1,}\)([가-힣A-Za-z]*)/g)) {
    const [whole, prefix, suffix] = m
    const label = prefix + suffix  // "일반" + "통" = "일반통"
    const normalizedLabel = normalizeLabel(label)
    // require_unique 2차: 이 라벨이 거부됐으면 접두사 폴백으로 남의 키에 재배정 금지 (sfill-2 전략0)
    if (blockedLabels?.has(normalizedLabel)) continue
    // 정확 매칭 → 접두사만 매칭 순
    const matchKey = values.available(normalizedLabel)
      ? normalizedLabel
      : values.available(normalizeLabel(prefix))
        ? normalizeLabel(prefix)
        : undefined
    if (matchKey === undefined) continue

    const newValue = values.consume(matchKey)!
    matchedLabels.add(matchKey)
    matches.push({ key: matchKey, label, value: newValue })
    edits.push({ start: m.index + prefix.length + 1, end: m.index + whole.length - suffix.length - 1, replacement: encode(newValue) })
  }

  // 2) 체크박스: □keyword → ☑keyword, [ ]keyword → [√]keyword (값이 truthy. 법령 서식은 "[ ]에는 해당되는 곳에 √표를 합니다").
  //    □ 바로 뒤 첨자 주석("□<sup>주</sup>신규")은 두고 그 뒤 낱말로 맞춘다. □·첨자 주석 뒤 줄 안 빈칸("□ 신규"·"□<sup>주2)</sup> 신규")도
  //    두고 맞춘다: 종전엔 빈칸 든 꼴의 체크 칸을 못 채웠다
  for (const m of cellText.matchAll(/([□☐]|\[[^\S\n]*\])([ \t ]*(?:<(su[bp])>[^<]{1,10}<\/\3>[ \t ]*)?)([가-힣A-Za-z]+)/g)) {
    const [, box, script, , keyword] = m
    // 항목 이름은 다음 표지·줄 끝·괄호 설명 앞까지("신규 등록"), 끝의 구분 부호("남 / "·"동의합니다.")는 뺀다. "[ ]" 는 첫 낱말만으로
    // 맞추지 않는다: 종류가 갈리는 법령 서식의 "[ ] 변경 신고 [ ] 변경 허가" 에서 키 "변경" 이 둘 다 고르게 된다
    const item = cellText.slice(m.index + box.length + script.length).match(/^[^\n□☐☑■○◯●✓✔√<([（［:：,]+/)?.[0].replace(/(?<![\s./ㆍ・･\-])[\s./ㆍ・･\-]+$/, "") ?? keyword
    const matchKey = [item, ...(box[0] === "[" ? [] : [keyword])].map(normalizeLabel).find(k => values.available(k))
    if (matchKey === undefined) continue

    const val = values.peek(matchKey)!
    // 계약: 빈 문자열은 "체크 안 함" — 체크 의사는 ☑/true/1 등 명시 값으로만 표현한다
    const isTruthy = ["☑", "✓", "✔", "√", "v", "V", "true", "1", "yes", "o", "O"].includes(val.trim())
    if (!isTruthy) continue

    values.consume(matchKey)
    matchedLabels.add(matchKey)
    matches.push({ key: matchKey, label: `${box}${matchKey === normalizeLabel(item) ? item : keyword}`, value: "☑" })
    edits.push(box[0] === "[" ? { start: m.index + 1, end: m.index + box.length - 1, replacement: "√" } : { start: m.index, end: m.index + 1, replacement: "☑" })
  }

  if (matches.length === 0) return null
  edits.sort((a, b) => a.start - b.start)
  let text = "", from = 0
  for (const e of edits) { text += cellText.slice(from, e.start) + e.replacement; from = e.end }
  return { text: text + cellText.slice(from), matches, edits }
}

// ─── 인라인 "라벨: 값" 세그먼트 분해 ─────────────────

export interface InlineSegment {
  /** 라벨 (콜론 제외) */
  label: string
  /** 라벨 시작 오프셋 */
  labelStart: number
  /** 값 시작 오프셋 (콜론·공백 뒤) */
  valueStart: number
  /** 값 끝 오프셋 (다음 라벨/구분자 직전, 우측 공백 제외) */
  valueEnd: number
  /** text.slice(valueStart, valueEnd) */
  value: string
  /**
   * 직전 어절을 포함한 확장 라벨 ("신청인 성명") — 정확 매칭 후보.
   * 직전 어절이 이전 라벨의 값("… 강남구 전화:")일 수 있으므로 정확 매칭에만
   * 쓰고, 접두사 매칭은 핵심 라벨(label)로만 한다. 직전 어절이 없으면 undefined.
   */
  extLabel?: string
  /** 확장 라벨 시작 오프셋 (직전 어절 첫 글자) — extLabel 있을 때만 */
  extStart?: number
}

/** 라벨 앞 여는 괄호 → 값이 끝나는 짝 닫는 괄호("[부서명: …]"·"(대표자: …)") */
const BRACKET_PAIR: Record<string, string> = { "[": "]", "【": "】", "〔": "〕", "(": ")", "（": "）" }
/** 주소 칸 이름 · 쉼표 뒤 주소 이어짐(동·호·층·번지, 건물 이름 뒤 동·호) */
const ADDRESS_LABEL_RE = /주\s*소|소재지|거주지/
const ADDRESS_CONT_RE = /^\s*(?:[가-힣A-Za-z]{1,12}\s*)?\d+\s*(?:동|호|층|번지|호실)(?![가-힣])/
/** 천 단위로 끊어 쓴 수("1,000,000"). 앞뒤에 숫자가 더 이어지는 나열("1,2,3"·"101,102,1103")은 아니다 */
const THOUSANDS_RE = /(?<![\d,])\d{1,3}(?:,\d{3})+(?!\d|,\d)/g
/** 앞 어절은 여덟 칸까지 띄운 것도 본다("경정  내역 :"·"압류자   소속 :", 읽은 글에서는 한 칸으로 준다). 이름표 바로 뒤 첨자 주석("신청인<sup>1)</sup>:")은 이름표 밖이다. 종전엔 쌍점 앞이 글자가 아니라 이름표로 못 읽었다 */
const INLINE_LABEL_RE = /((?:[가-힣A-Za-z]{1,10} {1,8})?)([가-힣A-Za-z]{2,10})(?:<(su[bp])>[^<]{1,10}<\/\3>)?\s*[:：]/g
/** 날인 표시 한 개 */
const SEAL = String.raw`[(（]\s*(?:인|직\s*인|서\s*명|날\s*인)(?:\s*(?:또는|및|[/,ㆍ·・])\s*(?:인|직\s*인|서\s*명|날\s*인))?\s*[)）]`
/** 값 끝의 날인 표시("(인)"·"(직인)"·"(서명 또는 인)"·"(인/서명)"): 값이 아니라 도장 자리(place_seal 앵커)라 값 범위에서 뺀다. 종전엔 "대표자 : (인)" 을
 *  채우면 "(인)" 이 값으로 덮여 사라졌다 (#146) */
export const SEAL_TAIL_RE = new RegExp(`${SEAL}\\s*$`)
/** 값 가운데에 홀로 선 날인 표시("성명 :      (서명)     위 원  성명 :"): 값은 그 앞에서 끝난다. 종전엔 다음 이름표 앞까지를 값으로 보아
 *  "(서명)     위 원" 이 이름으로 덮여 앞사람의 서명 자리가 사라졌다 */
const SEAL_MID_RE = new RegExp(`(?<=^|\\s)${SEAL}(?=\\s)`)
/** 여러 칸 표의 오른쪽 끝 칸에서 이름표와 쌍점뿐인 줄("주 소 :"·"성 명 : (인)"): 옆에 값 칸이 없으니 쌍점 뒤가 값 자리다 */
export const CELL_COLON_RE = new RegExp(`^\\s*[^:：\\s][^:：]{0,24}[:：]\\s*(?:${SEAL}\\s*)?$`)
/** 값 칸 끝의 성별 고르기 표지("( 남 ㆍ 여 )"): 날인 표지처럼 두고 그 앞에 값을 적는다. 종전엔 "생년월일(성별)" 값이 표지를 지웠다 (52차) */
const GENDER_TAIL_RE = /[(（]\s*남\s*[ㆍ·・･,/]\s*여\s*[)）]\s*$/
/** 서명란 줄에서 이름표 앞에 오는 날짜 자리("    년    월    일     신청인          (서명 또는 인)") */
const SIGN_DATE_RE = /^(?:\d{0,4}\s*년\s*)?\d{0,2}\s*월\s*\d{0,2}\s*일\s+/

/**
 * 쌍점 없는 서명란 줄("신청인            (서명 또는 인)")의 이름표와 그 뒤 빈칸 [start, end). 줄 전체가 이름표·빈칸·날인 표시일 때만 본다.
 * 이름표가 키와 꼭 같은지는 호출자가 본다(signKey). 종전엔 쌍점이 없다고 빈칸으로 읽지 못해 이름을 못 적었다
 */
export function signSlot(text: string): { label: string; start: number; end: number } | undefined {
  const end = text.search(SEAL_TAIL_RE)
  if (end < 1) return undefined
  const head = text.slice(0, end).trimEnd(), label = head.trimStart().replace(SIGN_DATE_RE, "")
  if (!label || head.length === end || label.length > 80 || /[:：\n]/.test(label) || normalizeLabel(label).length > 20) return undefined
  return { label, start: head.length, end }
}

/** 서명란 이름표와 꼭 같은 키(끝 괄호 설명은 떼고도 본다: "출원인(대리인)" ← "출원인"). 칸 찾기가 날인 표시까지 이름으로 내는 칸("관계인 (서명)")도
 *  있어 줄 전체도 이름으로 받는다. 앞부분만 같은 이름은 맞추지 않는다 */
export function signKey(line: string, label: string, values: ValueCursor, blockedLabels?: Set<string>): string | undefined {
  const names = [normalizeLabel(label), labelBase(label), normalizeLabel(line)]
  return names.some(k => k !== undefined && blockedLabels?.has(k)) ? undefined : names.find(k => k !== undefined && values.available(k))
}

/** 같은 표의 앞 "성명 (서명 또는 인)" 줄에 이미 적은 이름인가. 줄마다 다른 사람(신청인·대리인)이라 배열이 아닌 이름 하나는 첫 줄에만 적는다.
 *  쌍점 있는 "성명 : (인)" 줄은 전부터 첫 줄에만 적었다 */
export function isNextSigner(key: string, values: ValueCursor, filled: (FormField | null)[], target?: FormField["target"]): boolean {
  return !!target && /^(?:성명|이름)$/.test(key) && !values.isArray(key) && filled.some(f => f?.key === key && f.row === -1 && f.target?.table === target.table)
}

/** 표마다 옆·아래 칸에 값을 적었거나 덮지 않고 둔 이름표 칸의 글(정규화): 그 칸 안 서명란 줄("확인자 (서명)")에는 또 적지 않는다 */
export function namedCells(records: Iterable<{ label: string; target?: FormField["target"] } | null>): Map<number, Set<string>> {
  const out = new Map<number, Set<string>>()
  for (const r of records) {
    if (!r?.target) continue
    const names = out.get(r.target.table) ?? new Set()
    names.add(normalizeLabel(r.label))
    out.set(r.target.table, names)
  }
  return out
}

/** 균등 배분 라벨("업 체 명 :"·"대 표 자 :"·"상   호:") — 한 글자씩 같은 너비(1~8칸)로 띄운 2~8자. 앞이 글자면 낱말 중간이라 보지 않는다 (#146).
 *  종전엔 세 칸까지만 읽어 원본 HWPX 채우기가 "장    소 :"·"대    상 :" 줄을 못 채웠다: 공문서 표본 193건의 띄어 쓴 이름표 725곳 가운데 309곳이
 *  네 칸 이상이다. 읽은 글(IR)은 한 칸으로 줄어 있어 마크다운 채우기만 됐다 */
const SPACED_INLINE_LABEL_RE = /(?<![가-힣A-Za-z]\s?)([가-힣]( {1,8})[가-힣](?:\2[가-힣]){0,6})\s*[:：]/g

/** 자리(오름차순)마다 같은 줄에서 그 앞에 열린 채 남은 가장 안쪽 괄호. 여는 짝이 없는 닫는 괄호("1)"·"가)")는 번호라 건너뛴다.
 *  글을 한 번만 훑는다: 이름표마다 줄 처음부터 다시 훑어 이름표 16,000개를 한 문단에 넣은 6KB HWPX 의 채우기가 18초였다 */
function openBrackets(text: string, positions: number[]): Array<string | undefined> {
  const stack: string[] = []
  let at = 0
  return positions.map(pos => {
    for (; at < pos; at++) {
      const c = text[at]
      if (c === "\n") stack.length = 0
      else if (BRACKET_PAIR[c]) stack.push(c)
      else if (stack.length && c === BRACKET_PAIR[stack[stack.length - 1]]) stack.pop()
    }
    return stack.at(-1)
  })
}

/** 이름표 시작 at 바로 앞이 여는 괄호면 그 괄호의 자리 */
function openBefore(text: string, at: number | undefined): number | undefined {
  if (at === undefined) return undefined
  while (at > 0 && /[ \t]/.test(text[at - 1])) at--
  return at > 0 && BRACKET_PAIR[text[at - 1]] ? at - 1 : undefined
}

/**
 * 인라인 양식 한 줄을 라벨 단위로 분해 — 한 줄에 라벨이 여러 개인 양식
 * ("자문위원 성명:   작성일자:  ") 지원. 값은 다음 라벨 직전(또는
 * 구분자 [,;\n] / 100자 / 줄끝)에서 끝난다. 값이 빈 라벨도 세그먼트로
 * 반환한다 (value="", valueStart===valueEnd — 채움 대상).
 * "http://" 류 URL 스킴의 콜론은 라벨로 보지 않는다.
 */
export function scanInlineSegments(text: string): InlineSegment[] {
  const labels: Array<{ label: string; ext?: string; extStart?: number; start: number; end: number }> = []
  INLINE_LABEL_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = INLINE_LABEL_RE.exec(text)) !== null) {
    if (text[INLINE_LABEL_RE.lastIndex] === "/") continue // "://" — URL 스킴
    // m[1]=직전 어절(확장 라벨용, 공백 포함), m[2]=핵심 라벨. 세그먼트 좌표는
    // 핵심 라벨 기준(기존 값 경계 보존) — "신청인 성명:"과 "대리인 성명:"이 같은
    // "성명"으로 붕괴하지 않게 확장 라벨을 정확 매칭 후보로 함께 넘긴다.
    labels.push({
      label: m[2],
      ext: m[1] ? m[1] + m[2] : undefined,
      extStart: m[1] ? m.index : undefined,
      start: m.index + m[1].length,
      end: INLINE_LABEL_RE.lastIndex,
    })
  }
  // 앞에서 찾은 이름표와 겹치면 뺀다. 둘 다 나온 차례라 같이 앞으로만 간다
  const found = labels.length
  let near = 0
  SPACED_INLINE_LABEL_RE.lastIndex = 0
  while ((m = SPACED_INLINE_LABEL_RE.exec(text)) !== null) {
    const start = m.index, end = SPACED_INLINE_LABEL_RE.lastIndex
    while (near < found && labels[near].end <= start) near++
    if (near < found && labels[near].start < end) continue
    labels.push({ label: m[1], start, end })
  }
  labels.sort((a, b) => a.start - b.start)

  // 천 단위 쉼표는 값의 끝이 아니다. 종전엔 "계약금액: 1,000,000원" 을 채우면 "2,500,000원,000,000원" 이 됐다. 자리는 그대로 두고 쉼표만 가린다
  const masked = text.replace(THOUSANDS_RE, n => n.replaceAll(",", "0")), blanks = parenBlanks(text)
  const opened = openBrackets(text, labels.map(l => l.start))
  const segments: InlineSegment[] = []
  for (let i = 0, blank = 0; i < labels.length; i++) {
    const cur = labels[i]
    let vs = cur.end
    while (vs < text.length && (text[vs] === " " || text[vs] === "\t")) vs++
    // 다음 이름표가 괄호 안에 있으면("대표자 성명:       (생년월일:       )") 그 괄호 앞까지다. 종전엔 여는 괄호까지 값으로 보아 채우면 "(" 가 사라졌다
    const next = labels[i + 1]
    let ve = next ? openBefore(text, next.start) ?? openBefore(text, next.extStart) ?? next.start : text.length
    if (ve < vs) ve = vs // 다음 라벨이 공백 스킵 구간 안에서 시작하는 경우
    while (blank < blanks.length && blanks[blank].start < vs) blank++
    if (blank < blanks.length) ve = Math.min(ve, blanks[blank].start) // 쌍점 없는 "(전화번호      )" 도 값이 아니라 다른 빈칸이다
    // 주소 칸의 쉼표 뒤가 주소 이어짐("…로 12, 101동 202호"·"…, 3층")이면 그 쉼표에서 끊지 않는다: 끊으면 채울 때 뒷부분이 남아
    // "나래시 별빛로 3, 101동 202호" 가 됐다. 그 밖의 쉼표·쌍반점·줄바꿈은 그대로 값 끝
    const addr = ADDRESS_LABEL_RE.test(cur.label)
    let sep = -1
    for (let k = vs; k < ve; k++) {
      const c = masked[k]
      if (c === "\n" || c === ";" || (c === "," && !(addr && ADDRESS_CONT_RE.test(text.slice(k + 1, ve))))) { sep = k - vs; break }
    }
    if (sep !== -1) ve = vs + sep
    if (ve - vs > 100) ve = vs + 100
    // 라벨 앞에 열린 채 남은 괄호("[부서명: 스마트정보과]"·"(단위 : 개, 기준 : 2015. 3. 31.)")의 짝 닫는 괄호에서 값이 끝난다. 종전엔 라벨 바로 앞의
    // 괄호만 보아 뒤 라벨을 채우면 ")" 가 지워졌다. 값 안에 같은 괄호가 또 열리면 짝을 센다("(출처: S. Nadalin et al. (2016))" → "S. Nadalin et al. (2016)")
    const open = opened[i]
    if (open) {
      const close = BRACKET_PAIR[open]
      for (let i = vs, depth = 0; i < ve; i++) {
        if (text[i] === open) depth++
        else if (text[i] === close && depth-- === 0) { ve = i; break }
      }
    }
    const mid = text.slice(vs, ve).search(SEAL_MID_RE), seal = mid !== -1 ? mid : text.slice(vs, ve).search(SEAL_TAIL_RE)
    if (seal !== -1) ve = vs + seal
    const sealAt = ve
    while (ve > vs && /\s/.test(text[ve - 1])) ve--
    // 서명란 고정 문구(#151): "서약자:      대표      (인)" 처럼 넓은 빈칸 뒤의 글이 날인 앞 넓은 빈칸으로 끝나면 값이 아니라 고정 문구다.
    // 값 자리는 그 앞(라벨 뒤 첫 빈칸) — 종전엔 "대표" 를 값으로 덮어썼다. 빈 서명란에 채운 "성 명:      홍길동 (인)" 은 날인 앞이 한 칸이라 그대로 값이다
    if (seal !== -1 && ve > vs && sealAt - ve >= 3) {
      const gaps = [...text.slice(cur.end, ve).matchAll(/[ \t]{3,}/g)]
      const gap = gaps[gaps.length - 1]
      if (gap) {
        ve = cur.end + gap.index
        while (ve > cur.end && /\s/.test(text[ve - 1])) ve--
        vs = cur.end
        while (vs < ve && /\s/.test(text[vs])) vs++
        if (vs >= ve) vs = ve = cur.end + (text[cur.end] === " " || text[cur.end] === "\t" ? 1 : 0) // 빈 값: 콜론 뒤 한 칸 다음에 넣는다
      }
    }
    segments.push({
      label: cur.label,
      labelStart: cur.start,
      valueStart: vs,
      valueEnd: ve,
      value: text.slice(vs, ve),
      ...(cur.ext !== undefined ? { extLabel: cur.ext, extStart: cur.extStart } : {}),
    })
  }
  return segments
}

/**
 * 인라인 세그먼트 매칭 키 결정 — 확장 라벨("신청인 성명") 정확 매칭 우선,
 * 핵심 라벨("성명")은 기존 findMatchingKey(정확+접두사) 폴백.
 * 확장 라벨은 직전 어절이 이전 라벨의 값일 수 있어 정확 매칭만 허용한다 (과탐 방지).
 * @returns 매칭 키 + filled 보고용 라벨 + 확장 매칭 여부. blockedLabels(sfill-2)에 걸리면 undefined.
 */
export function matchInlineSegment(
  seg: InlineSegment,
  values: { has(key: string): boolean; keys(): Iterable<string>; prefixOk?(key: string): boolean },
  blockedLabels?: Set<string>,
): { key: string; label: string; viaExt: boolean } | undefined {
  const nlabel = normalizeLabel(seg.label)
  if (seg.extLabel !== undefined) {
    const nExt = normalizeLabel(seg.extLabel)
    if (nExt !== nlabel && !blockedLabels?.has(nExt) && values.has(nExt)) {
      return { key: nExt, label: seg.extLabel, viaExt: true }
    }
  }
  if (blockedLabels?.has(nlabel)) return undefined
  const key = findMatchingKey(nlabel, values)
  return key !== undefined ? { key, label: seg.label, viaExt: false } : undefined
}

/**
 * 세그먼트 값의 유효 끝 — 다음 세그먼트가 확장 라벨로 매칭됐으면 값 범위가
 * 그 직전 어절(확장 라벨의 일부, "대리인 성명"의 "대리인")을 삼키지 않게 앞당긴다.
 */
export function clampSegmentEnd(
  text: string,
  seg: InlineSegment,
  next: InlineSegment | undefined,
  nextViaExt: boolean,
): number {
  let ve = seg.valueEnd
  if (nextViaExt && next?.extStart !== undefined && next.extStart < ve) ve = next.extStart
  while (ve > seg.valueStart && /\s/.test(text[ve - 1])) ve--
  return ve
}

/** 빈 자리(valueStart===valueEnd) 삽입 시 콜론·다음 라벨과 붙지 않게 공백 부착 */
export function padInsertion(text: string, pos: number, value: string): string {
  const lead = pos > 0 && !/\s/.test(text[pos - 1]) ? " " : ""
  // 닫는 괄호 앞에는 띄우지 않는다("[부서명: ]" → "[부서명: 스마트정보과]")
  const trail = pos < text.length && !/[\s\])】〕）]/.test(text[pos]) ? " " : ""
  return lead + value + trail
}

/** 단위만 인쇄된 칸("명"·"㎢"): 값이 단위 앞에 들어가는 빈 칸이다 */
export const isUnitOnly = (text: string): boolean => UNIT_ONLY_RE.test(text)

/** 값 칸 끝에 인쇄된 단위("mm"·"kg"·"원"·"%"·"개월"). 앞은 빈칸이나 숫자(다시 채우기)일 때만 단위 칸으로 본다 */
const UNIT = "mm|cm|km|m|㎜|㎝|㎞|㎡|㎢|㎥|m²|m³|㎏|kg|g|t|톤|원|천원|만원|백만원|억원|%|％|명|개|대|건|회|매|부|평|ha|cc|㏄|ℓ|kW|kWh|㎾|개월|년|일|시간|세|층"
const UNIT_TAIL_RE = new RegExp(`(?:^|[\\s_])(${UNIT})\\s*$`)
const UNIT_ONLY_RE = new RegExp(`^\\s*(?:${UNIT})\\s*$`)
const UNIT_VALUE_RE = new RegExp(`^(?:\\d[\\d,.]*\\s*)?(${UNIT})$`)
/** 값 끝에 인쇄된 단위와 같은 단위가 숫자 뒤에 붙어 왔으면("50,000원") 값에서 떼어 단위가 두 번 찍히지 않게 */
function withoutUnit(v: string, unit: string): string {
  const t = v.trimEnd(), bare = t.slice(0, -unit.length)
  return t.endsWith(unit) && /\d\s*$/.test(bare) ? bare.trimEnd() : v
}
/** 본문 줄의 값 자리 글 old 가 단위뿐이거나("금액:      원") 숫자와 단위이고 새 값이 수 하나면 그 단위. 종전엔 값이 "원" 을 덮었다.
 *  글이나 날짜로 바꾸면("구분: 대" → "중", "기간: 3개월" → "2026-01-01~2026-03-31") 단위가 아니라 값이다 */
export function printedUnit(old: string, value: string): { unit: string; bare: string } | undefined {
  const unit = UNIT_VALUE_RE.exec(old.trim())?.[1]
  if (!unit) return undefined
  const bare = withoutUnit(value, unit)
  return /^\s*[-+]?\d[\d,.]*\s*$/.test(bare) ? { unit, bare: bare.trim() } : undefined
}
/** 칸이 괄호 어노테이션 빈칸 하나("(한자:      )")뿐 */
export const ANNOTATION_ONLY_RE = /^[(（][^)）]*[:：]\s*[)）]$/

/** 값 자리: 칸 글의 [start, end) 를 fill(값) 으로 바꾼다 */
export interface ValueSlot { start: number; end: number; fill(value: string): string }

/**
 * 값 칸에서 값이 들어갈 자리. 칸 끝에 인쇄된 날인 표지("(서명 또는 인)")·단위("mm")와 칸 안 이름표("성 명:")·어노테이션 빈칸("(한자: )")은
 * 두고 그 앞이나 이름표 뒤에 적는다. 종전엔 표 칸 채우기가 칸 글을 통째로 값으로 바꿔 "(서명 또는 인)"·"mm"·"성 명:" 이 사라졌다
 * (인라인 경로는 SEAL_TAIL_RE 로 지켰다). 칸 글 전체가 값 자리(빈칸·견본 값)면 null
 */
export function cellValueSlot(text: string): ValueSlot | null {
  // 괄호 없는 날인 칸 "인" 하나도 날인 표지다("정신건강증진시설의 장 | 인"): 종전엔 값이 "인" 을 덮었다 (52차)
  let tail = /^\s*인\s*$/.test(text) ? text.indexOf("인") : text.search(SEAL_TAIL_RE)
  if (tail === -1) tail = text.search(GENDER_TAIL_RE)
  let bare = (v: string): string => v
  if (tail === -1) {
    const m = UNIT_TAIL_RE.exec(text)
    const at = m ? m.index + m[0].indexOf(m[1]) : -1
    if (m && /^[\s_]*(?:[\d,.]+[\s_]*)?$/.test(text.slice(0, at))) {
      tail = at
      const unit = m[1]
      bare = v => withoutUnit(v, unit)
    }
  }
  const head = tail === -1 ? text : text.slice(0, tail)
  const lead = head.length - head.trimStart().length
  const body = head.trim()
  // 괄호 빈칸뿐인 칸("          (전화번호:        )"): 앞 빈칸에 적고 적은 폭만큼 줄여 괄호 자리를 지킨다
  if (ANNOTATION_ONLY_RE.test(body) || isBlankOnly(body)) return { start: 0, end: lead, fill: v => v + " ".repeat(Math.max(1, lead - textWidth(v))) }
  // 쌍점 없는 "성 명        (인)": 이름은 두고 그 뒤가 값 자리다
  const nameHead = tail === -1 || /[:：]/.test(body) ? null : /^성\s*명(?=\s|$)/.exec(body)
  if (nameHead) return { start: lead + nameHead[0].length, end: lead + body.length, fill: v => " " + v }
  // 칸 안 이름표("성    명:     (서명 또는 인)"·"성 명:"): 쌍점 뒤가 값 자리, 다시 채우면("성 명: 김철수 (인)") 쌍점 뒤 값만 바꾼다.
  // 꼬리 없이 쌍점 뒤에 값이 이미 있으면("담당자: 김철수") 칸 전체가 값 자리. 쌍점 앞이 글자 없는 시각 자리표시("20  .  .  .  :")는 이름표가 아니다
  const colon = Math.max(body.lastIndexOf(":"), body.lastIndexOf("："))
  const label = body.slice(0, colon).replace(/\s/g, "")
  if (colon > 0 && label.length <= 12 && (label.match(/[가-힣A-Za-z]/g)?.length ?? 0) >= 2 && (tail !== -1 || colon === body.length - 1)) {
    const at = lead + colon + 1, end = lead + body.length
    const vs = at + (text.slice(at, end).length - text.slice(at, end).trimStart().length)
    return vs >= end ? { start: at, end: at, fill: v => padInsertion(text, at, v) } : { start: vs, end, fill: v => v }
  }
  if (tail === -1) return null
  // 꼬리 앞이 비었으면 값과 꼬리 사이에 한 칸, 이미 값이 있으면(다시 채우기) 그 값만 바꾼다
  return body ? { start: lead, end: lead + body.length, fill: bare } : { start: 0, end: head.length, fill: v => bare(v) + " " }
}

/** 괄호 빈칸이 든 칸에서 cellValueSlot 이 없는 줄의 값 자리: 괄호 앞 글("홍길동 (한자:    )" 의 이름), rest 면 그 줄의 글 전체(괄호 빈칸은 다른 줄) */
export function besideBlankSlot(text: string, rest: boolean): ValueSlot | null {
  const before = beforeBlank(text)
  if (before) return { start: before.lead, end: before.start, fill: v => v }
  return rest ? { start: text.search(/\S/), end: text.trimEnd().length, fill: v => v } : null
}

/** 칸 안 이름표 줄(isInCellLabelRow) 칸의 값 자리: 쌍점 뒤. 인쇄된 날인·성별 표지(cellValueSlot)와 단위("금액: 천원")·딸린 이름표 괄호
 *  ("담당자: (전화번호: )")는 두고 그 앞에 적는다. 안내 괄호("(예: 1990. 1. 1.)")는 값으로 바꾼다 */
export function inCellSlot(text: string): ValueSlot {
  const at = text.search(/[:：]/) + 1, rest = text.slice(at), slot = cellValueSlot(text)
  if (slot && !text.slice(at, slot.start).trim()) return slot // 쌍점이 둘이면("담당자: 홍길동 (전화: 02-0) (인)") 뒤 쌍점을 고른다
  const m = /[(（]([^()（）:：]{2,20})[:：][^()（）]*[)）]\s*$/.exec(rest)
  const note = m && isLabelCell(m[1]) && !/^(?:예시|보기|참고)$/.test(m[1].trim()) ? m.index : parenBlanks(rest)[0]?.start ?? -1
  const unit = note < 0 ? cellValueSlot(rest) : null
  const body = rest.slice(0, note >= 0 ? note : unit?.end), lead = body.length - body.trimStart().length
  if (!body.trim()) return { start: at, end: at + body.length, fill: v => " " + (unit ? unit.fill(v) : note >= 0 ? v + " " : v) }
  return { start: at + lead, end: at + body.trimEnd().length, fill: unit ? unit.fill : v => v }
}

/** 「증 제      호」 번호 자리: 제와 호 사이. 값에 「제 … 호」가 붙어 오면 떼고 번호만 넣는다 */
const NUMBER_SLOT_RE = /^(\s*(?:\S.*?\s)?제)(\s+)호\s*$/
export const bareNumber = (value: string): string => value.trim().replace(/^제\s*/, "").replace(/\s*호$/, "")
export function numberSlot(text: string): ValueSlot | null {
  const m = NUMBER_SLOT_RE.exec(text)
  if (!m) return null
  const start = m.index + m[1].length
  return { start, end: start + m[2].length, fill: v => ` ${v} ` }
}

/** 이름 칸 옆에 적힌 사람 이름인가("이름 | 홍길동"). 세 글자 이름은 글자 모양이 이름표와 같다 */
const isFilledName = (label: string, beside: string): boolean => {
  const name = beside.replace(/\s/g, "")
  return /^[가-힣]{3}$/.test(name) && /(?:성명|이름)$/.test(labelBase(label) ?? normalizeLabel(label)) && NAME_SURNAMES.includes(name[0]) && !notPersonName(name)
}

/** 칸이 모두 이름표인 행("구 분 | 위원장 | 위 원 | 간 사"): 옆 칸은 다음 머리라 값 자리가 아니다. 종전엔 "위 원" 값이 "간 사" 머리 칸을
 *  덮었다. 칸 셋 이상만 본다(두 칸 행 "성명 | 미기재" 는 라벨-값 서식). 날짜 자리표시·날인·단위·칸 안 이름표 칸은 값 자리라 이름표로 세지 않는다.
 *  짧은 한글 값도 이름표 꼴이라 "이름표 | 값" 짝으로 읽히는 행(isLabelValuePairs)과 이름이나 전화번호가 적힌 행("소관부처 | 환경부 | 작성자 | 이름 | 홍길동")은 뺀다.
 *  rowHead: 첫 칸이 여러 행에 걸친 행 머리 */
export function isAllLabelRow(raws: string[], rowHead: boolean): boolean {
  const texts = raws.map(withoutParenBlanks)
  return texts.length >= 3 && texts.every(raw => {
    const t = raw.trim()
    return t.length > 0 && t.length <= 20 && (isLabelCell(t) || isLabelVariant(t)) && !isDatePlaceholder(t) && !cellValueSlot(t)
  }) && !isLabelValuePairs(texts, rowHead) && !texts.some((t, i) => /\d{2,4}-\d{3,}/.test(t) || (i > 0 && isFilledName(texts[i - 1], t)))
}

/** 서식 머리 줄의 날짜 이름("접수번호 | 접수일 | 처리기간 30일"): 값으로 적힐 일이 없다. 종전엔 "접수번호" 값이 "접수일" 이름을 덮었다 */
const DATE_NAME_RE = /^(?:접\s*수|처\s*리|발\s*급|신\s*청|작\s*성)\s*(?:연\s*월\s*)?일\s*[자시]?$/

/** 키워드 라벨("성 명"·"직위"·"비고")을 품은 짧은 칸. 한 글자 키워드("반"·"계")는 다른 낱말에도 들어 세지 않는다 */
export function hasLabelKeyword(text: string): boolean {
  const c = text.replace(/\s/g, "")
  return DATE_NAME_RE.test(c) || (c.length <= 15 && [...LABEL_KEYWORDS].some(kw => kw.length > 1 && c.includes(kw)))
}

/** "이름표 | 값" 짝 행(다시 채우기·견본 값 "성명 | 홍길동 | 직위 | 주무관", "신청인 | 성명 | 홍길동"): 짝 자리 칸(첫 칸부터, 행 머리가 있으면
 *  둘째 칸부터 한 칸 걸러)이 모두 키워드 라벨이고 그 사이 칸에는 키워드가 없다. 열 머리("구분 | 위원장 | 위원 | 간사"·"번호 | 성명 | 소속 | 비고")는
 *  짝 자리에 키워드 아닌 칸이 있거나 사이 칸에 키워드가 있다 */
function isLabelValuePairs(texts: string[], rowHead: boolean): boolean {
  const cells = texts.slice(rowHead ? 1 : 0)
  return cells.length >= 2 && cells.every((t, i) => (i % 2 === 0) === hasLabelKeyword(t))
}

/**
 * 이름표·값·이름표·값 꼴 표("부서명 | 총무과 | 담당자 | 김가온", "참석 여부 | 참석 | 참석 인원 | 3")의 값 열 번호. rows 는 행마다의 칸 글이고
 * 병합 없는 고른 격자(모든 행의 칸 수가 같은 짝수, 넷 이상)만 본다. 모든 행에서 이름 열 칸이 이름표이고 값 열 칸에 키워드 라벨·번호 항목명·
 * 이름 하위 이름표("업체명"·"상호")가 없으며, 값 열에 이름표 꼴이 아닌 칸(숫자·빈칸·긴 글)이 하나라도 있거나 어느 행의 이름 열이 모두
 * 키워드 라벨일 때. 값 열 칸은 짧은 한글 값이 이름표 꼴이어도 이름표로 읽지 않는다: 종전엔 인식이 "총무과 → 담당자" 같은 값·다음 이름표
 * 짝을 냈고, 채우기는 값 칸을 이름표로 보고 다음 이름표 칸에 썼다. 인식과 두 채우기 경로가 같이 쓴다.
 * 줄 하나만 보고 정하면 병합이 섞인 법령 서식의 칸 안 이름표 줄("접수번호 | 접수일 | 처리기간 | 30일")에서 "접수일" 이 빠진다(코퍼스 실측)
 */
export function pairValueCells(rows: string[][]): Set<number> {
  const n = rows[0]?.length ?? 0
  if (n < 4 || n % 2 !== 0 || rows.some(r => r.length !== n)) return new Set()
  let evidence = false
  for (const row of rows) {
    for (let i = 0; i < n; i++) {
      const t = row[i].trim()
      if (i % 2 === 0) {
        if (!t || !isLabelCell(t) || isDatePlaceholder(t)) return new Set()
      } else {
        if (hasLabelKeyword(t) || isItemHead(t) || isNameSubLabel(2, t)) return new Set()
        if (!isLabelCell(t)) evidence = true
      }
    }
    if (row.every((t, i) => i % 2 === 1 || hasLabelKeyword(t))) evidence = true
  }
  return evidence ? new Set(Array.from({ length: n / 2 }, (_, k) => 2 * k + 1)) : new Set()
}

/** 채운 짝 표인가: 값 칸(pairs)이 절반 넘게 찼다. 그런 표의 둘째 줄부터는 칸이 모두 이름표 꼴인 줄("발언자 | 김가온 | 의견 | 찬성")도 값이 짧은 한글일
 *  뿐이라 isAllLabelRow 로 빼지 않는다(줄째 빠졌다). 빈 서식 가운데의 그런 줄("구 분 | 위원장 | 위 원 | 간 사")은 머리 줄이고, 첫 줄은 열
 *  머리("교육 종류 | 교육 대상 | 교육 시간 | 이수 시기")와 구분할 수 없어 둘 다 종전대로 뺀다 */
export function isFilledPairs(rows: string[][], pairs: Set<number>): boolean {
  const values = rows.flatMap(row => row.filter((_, i) => pairs.has(i)))
  return values.filter(v => v.trim()).length * 2 > values.length
}

/** 입력 값 하나를 채울 글로. 숫자·참거짓은 글로 바꾼다: 종전엔 30 을 주면 칸이 있어도 "매칭 실패" 로 보고했다.
 *  null 등은 무엇을 고치면 되는지 알리는 오류로: 종전엔 "문서 처리 중 오류" 만 났다 */
function fillScalar(label: string, v: unknown): string {
  if (typeof v === "string") return v
  if (typeof v === "number" || typeof v === "bigint" || typeof v === "boolean") return String(v)
  if (v === null || v === undefined) throw new KordocError(`입력 "${label}" 의 값이 비었습니다(${v === null ? "null" : "undefined"}). 채울 글(문자열)을 주거나 그 키를 빼세요`)
  throw new KordocError(`입력 "${label}" 의 값은 문자열·숫자 또는 그 배열이어야 합니다`)
}

function fillValueOf(label: string, v: unknown): FillValue {
  return Array.isArray(v) ? v.map(x => fillScalar(label, x)) : fillScalar(label, v)
}

/**
 * 입력 values 맵을 정규화된 키로 변환 — format 지정(FillInput 객체형)은 여기서 값으로 변환.
 * @param warnings 정규화 후 키가 충돌하는 라벨("성 명"과 "성명")의 무음 덮어쓰기 경고 수집
 */
export function normalizeValues(values: Record<string, FillInput>, warnings?: string[]): Map<string, FillValue> {
  const map = new Map<string, FillValue>()
  for (const [label, raw] of Object.entries(values)) {
    const withFormat = typeof raw === "object" && raw !== null && !Array.isArray(raw)
    const value = fillValueOf(label, withFormat ? raw.value : raw)
    const format = withFormat ? raw.format : undefined
    const key = normalizeLabel(label)
    if (map.has(key)) {
      warnings?.push(`입력 라벨 "${label}"이 정규화 키 "${key}"에서 다른 라벨과 충돌 — 뒤 값으로 덮어씀`)
    }
    map.set(key, Array.isArray(value)
      ? value.map(v => formatFillValue(v, format))
      : formatFillValue(value, format))
  }
  return map
}

/**
 * 모호 라벨 거부 가드 — 한 입력 키(스칼라)가 서식의 2곳 이상에 채워지면 남의 블록
 * 오염 위험(대표자 행에 참여인력 값이 들어가는 류)이므로, 그 키는 채우지 않고
 * rejected로 보고한 뒤 나머지 키만으로 다시 채운다 (claw-hwp require_occurrence 이식).
 * 배열 값은 다중 등장 소진이 의도된 동작이라 거부 대상이 아니다.
 * @param run 같은 원본에 대해 결정적으로 재실행 가능한 채우기 함수
 */
export async function fillWithUniqueGuard<R extends { filled: Array<{ key?: string; label: string }> }>(
  values: Record<string, FillInput>,
  run: (vals: Record<string, FillInput>, blockedLabels?: Set<string>) => R | Promise<R>,
): Promise<R & { rejected: string[] }> {
  const first = await run(values)
  const counts = new Map<string, number>()
  for (const f of first.filled) {
    // 누름틀(clickhere)은 이름 정확 일치라 다중 등장이 곧 서식의 설계다 — 집계에서 뺀다.
    // 세지 않으면 동명 누름틀 2곳짜리 서식이 통째로 rejected 되어 한 곳도 안 채워진다.
    if (f.key && (f as { source?: string }).source !== "clickhere") {
      counts.set(f.key, (counts.get(f.key) ?? 0) + 1)
    }
  }
  // 정규화 키 → 배열 값인가(처음 나온 입력 기준). 겹친 키마다 입력 전체를 다시 정규화하면 키 수의 제곱이다: 4,000개에 3.4초
  const arrayValue = new Map<string, boolean>()
  for (const [label, raw] of Object.entries(values)) {
    const k = normalizeLabel(label)
    if (!arrayValue.has(k)) arrayValue.set(k, Array.isArray(typeof raw === "object" && !Array.isArray(raw) ? raw.value : raw))
  }
  const dup = new Set([...counts].filter(([k, n]) => n >= 2 && !arrayValue.get(k)).map(([k]) => k))
  if (dup.size === 0) return { ...first, rejected: [] }
  const fillsOf = new Map<string, R["filled"]>([...dup].map(k => [k, []]))
  for (const f of first.filled) if (f.key && (f as { source?: string }).source !== "clickhere") fillsOf.get(f.key)?.push(f)
  const blockedLabels = new Set<string>()
  // 값 이름과 꼭 맞는 칸이 한 곳뿐이면 모호가 아니다 — 그 칸만 채우고 앞부분만 같은 칸("주소" 값이 들어간
  // "주소지")은 막는다. 막지 않으면 "주소" 를 통째로 거부해 꼭 맞는 칸까지 비었다
  for (const [k, fills] of fillsOf) {
    if (fills.filter(f => normalizeLabel(f.label) === k).length !== 1) continue
    dup.delete(k)
    for (const f of fills) if (normalizeLabel(f.label) !== k) blockedLabels.add(normalizeLabel(f.label))
  }
  // 거부된 키에 매칭됐던 셀 라벨들 — 2차에서 이 셀이 접두사 매칭으로 남은 다른 키에
  // 재배정되어 남의 값으로 오염되는 것을 차단한다 (sfill-2).
  for (const f of first.filled) {
    if (f.key && dup.has(f.key)) blockedLabels.add(normalizeLabel(f.label))
  }
  const filtered = Object.fromEntries(Object.entries(values).filter(([label]) => !dup.has(normalizeLabel(label))))
  const second = await run(filtered, blockedLabels)
  const rejected = Object.keys(values).filter(label => dup.has(normalizeLabel(label)))
  return { ...second, rejected }
}

/** 같은 칸을 뒤 키가 다시 써서 앞 값(prev)이 문서에 남지 않은 기록 (두 채우기 경로 공용) */
export interface Overwrite { prev: FormField; by: FormField }

/**
 * 배열 값 가운데 넣을 칸이 모자라 남은 값이 있으면 개수로 알린다(값은 개인정보일 수 있어 싣지 않음). 하나도 못 넣은 키는 unmatched 가 알린다.
 * 종전엔 남은 값을 경고 없이 버렸다(2행 「유효기간」의 「까지」 값, 칸보다 긴 명단)
 */
export function settleLeftover(cursor: ValueCursor, originalValues: Record<string, FillInput>, warnings: string[]): void {
  const original = new Map<string, string>()
  for (const o of Object.keys(originalValues)) {
    const k = normalizeLabel(o)
    if (!original.has(k)) original.set(k, o)
  }
  for (const k of cursor.keys()) {
    const u = cursor.usage(k)
    if (!u || u.used === 0 || u.used >= u.total) continue
    warnings.push(`입력 "${original.get(k) ?? k}" 의 값 ${u.total}개 가운데 ${u.used}개만 넣었습니다: 남은 ${u.total - u.used}개를 넣을 칸을 문서에서 찾지 못했습니다. 칸 수를 확인하거나 남은 값을 따로 채우세요`)
  }
}

/**
 * 덮인 기록 정리: 호출자는 prev 를 filled 에서 이미 뺐다. 그 키가 다른 칸에 남지 않았으면(배열은 하나라도 덮이면 값을 잃었다) 채운 키에서 빼
 * unmatched 로 보내고 경고를 남긴다. 종전엔 두 키를 다 채웠다고 보고했다. 같은 키가 같은 값을 다시 쓴 것은 잃은 것이 없다
 */
export function settleOverwrites(
  overwrites: Overwrite[], live: FormField[], values: ValueCursor, matchedLabels: Set<string>,
  originalValues: Record<string, FillInput>, warnings: string[],
): void {
  if (overwrites.length === 0) return
  const liveKeys = new Set(live.map(f => f.key))
  const original = new Map<string, string>()
  for (const o of Object.keys(originalValues)) {
    const k = normalizeLabel(o)
    if (!original.has(k)) original.set(k, o)
  }
  const name = (f: FormField): string => (f.key !== undefined ? original.get(f.key) ?? f.key : f.label)
  for (const { prev, by } of overwrites) {
    if (prev.key === by.key && prev.value === by.value) continue
    if (prev.key !== undefined && (values.isArray(prev.key) || !liveKeys.has(prev.key))) matchedLabels.delete(prev.key)
    const t = by.target
    warnings.push(`입력 "${name(prev)}" 의 값을 쓴 칸${t ? `(target 표 ${t.table}·행 ${t.row}·열 ${t.col})` : ""}에 "${name(by)}" 값을 다시 써서 "${name(prev)}" 값은 문서에 남지 않았습니다. 두 키 가운데 하나를 빼거나 칸을 더 자세한 이름으로 가리키세요`)
  }
}

/** 매칭 안 된 라벨을 원본 키로 복원 */
export function resolveUnmatched(
  normalizedValues: Map<string, FillValue>,
  matchedLabels: Set<string>,
  originalValues: Record<string, FillInput>,
): string[] {
  // 정규화 키 → 처음 나온 원본 키를 한 번만 만든다: 종전엔 못 맞춘 키마다 원본 키 전부를 다시 정규화해 키 16,000개에 17초
  const original = new Map<string, string>()
  for (const orig of Object.keys(originalValues)) {
    const k = normalizeLabel(orig)
    if (!original.has(k)) original.set(k, orig)
  }
  return [...normalizedValues.keys()]
    .filter(k => !matchedLabels.has(k))
    .map(k => original.get(k) ?? k)
}

/** fill --dry-run 에 값을 함께 준 결과 — 키·배열 번호별 값을 쓸 칸(target: 표·행·열). 쓰지 않고 실제 채움을 메모리에서만 돌려 낸다.
 *  같은 칸을 나중 키가 다시 쓰면 overwrittenBy 로 알린다 (#145) */
export function fillPlan(values: Record<string, FillInput>, filled: FormField[], unmatched: string[], rejected: string[]) {
  const inputKey = new Map(Object.keys(values).map(k => [normalizeLabel(k), k]))
  const seen = new Map<string, number>()
  // 칸마다 바로 다음에 그 칸을 쓴 기록: 뒤에서부터 한 번 훑는다. 종전엔 기록마다 뒤 기록을 다 훑어 칸 30,000개에 2초
  const nextWrite: Array<FormField | undefined> = new Array(filled.length)
  const lastAt = new Map<string, FormField>()
  for (let i = filled.length - 1; i >= 0; i--) {
    const t = filled[i].target
    if (!t) continue
    const at = `${t.table},${t.row},${t.col}`
    nextWrite[i] = lastAt.get(at)
    lastAt.set(at, filled[i])
  }
  const targets = filled.map((f, i) => {
    const key = (f.key !== undefined && inputKey.get(f.key)) || f.key || f.label
    const index = seen.get(key) ?? 0
    seen.set(key, index + 1)
    const t = f.target
    const later = nextWrite[i]
    const overwrittenBy = later ? ((later.key !== undefined && inputKey.get(later.key)) || later.key || later.label) : undefined
    return { key, index, label: f.label, value: f.value, target: t ?? null, ...(overwrittenBy ? { overwrittenBy } : {}) }
  })
  return { targets, unmatched, ...(rejected.length > 0 ? { rejected } : {}) }
}
