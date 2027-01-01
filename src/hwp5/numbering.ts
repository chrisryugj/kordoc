/**
 * HWP5 문단번호/글머리표 — 7수준 카운터 상태기계 + ^N 형식 치환 + 번호 포맷터.
 *
 * 출처: rhwp (MIT) renderer/layout.rs NumberingState::advance,
 * renderer/layout/utils.rs expand_numbering_format, renderer/mod.rs format_number.
 */

import type { HwpNumbering } from "./record.js"
import {
  hangulOrdinal, circledNumber, circledHangul, romanNumeral, cycleTable, tableOrDigits, CIRCLED_HANJA_DIGITS, GAPEUL_HANGUL, GAPEUL_HANJA,
} from "../shared/numbering.js"

// ─── 수준별 카운터 상태기계 ───────────────────────────

/** 문단 수준 수 (개요·번호 1~10수준) */
const LEVELS = 10

/**
 * 문단 번호 카운터 (1~10수준).
 * HWP 동작:
 *  - 같은 numberingId 연속 = "앞 번호 이어" (카운터 유지)
 *  - 다른 id (히스토리 있음) = "이전 번호 이어" (히스토리 복원)
 *  - 다른 id (히스토리 없음) = 상위 수준 상속 + 현재 수준 이하 리셋
 */
export class NumberingState {
  private currentId = 0
  private counters: number[] = Array(LEVELS).fill(0)
  private history = new Map<number, number[]>()

  /** 번호 문단 처리: 카운터 갱신 후 수준별 카운터 스냅샷 반환 */
  advance(numberingId: number, level: number): number[] {
    const lv = Math.min(Math.max(level, 0), LEVELS - 1)

    if (this.currentId !== numberingId) {
      if (this.currentId !== 0) this.history.set(this.currentId, [...this.counters])
      const saved = this.history.get(numberingId)
      if (saved) {
        this.counters = [...saved]
      } else {
        const prev = this.counters
        this.counters = Array(LEVELS).fill(0)
        for (let i = 0; i < lv; i++) this.counters[i] = prev[i]
      }
      this.currentId = numberingId
    }

    this.counters[lv]++
    for (let i = lv + 1; i < LEVELS; i++) this.counters[i] = 0
    return [...this.counters]
  }
}

// ─── 번호 포맷터 ─────────────────────────────────────

export type NumFmt =
  | "digit" | "circled" | "romanUpper" | "romanLower" | "latinUpper" | "latinLower"
  | "ganada" | "circledGanada" | "jamo" | "circledJamo" | "hangulNum" | "hanjaNum" | "circledLatinUpper" | "circledLatinLower"
  | "circledHanjaNum" | "gapeul" | "gapeulHanja" | "fourSymbol"

/** HWP 표 43 (문단 머리 번호 형식 코드) → NumFmt */
function headFormatToNumFmt(code: number): NumFmt {
  switch (code) {
    case 1: return "circled"
    case 2: return "romanUpper"
    case 3: return "romanLower"
    case 4: return "latinUpper"
    case 5: return "latinLower"
    case 6: return "circledLatinUpper"
    case 7: return "circledLatinLower"
    case 8: return "ganada"
    case 9: return "circledGanada"
    case 10: return "jamo"
    case 11: return "circledJamo"
    case 12: return "hangulNum"
    case 13: return "hanjaNum"
    case 14: return "circledHanjaNum"
    case 15: return "gapeul"
    case 16: return "gapeulHanja"
    case 0x80: return "fourSymbol"
    default: return "digit"
  }
}

/** HWP 표 134 (자동번호/쪽번호/주석 번호 모양 코드) → NumFmt — 표 43 과 같은 코드표다(6·7 원 라틴, 8 가나다 … 13 한자 숫자).
 *  종전 6=가나다·7=한글 숫자·8=한자 숫자는 두 칸씩 밀린 표였다(변환기가 한/글 저장 HWPX 와 맞춘 NUM_FORMATS 와 같은 차례) */
export function shapeFormatToNumFmt(code: number): NumFmt {
  return headFormatToNumFmt(code)
}

const JAMO = "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ"

// 표 134 의 0x80 "4가지 문자 차례로 반복": 1 *, 2 †, 3 ‡, 4 §, 5 **, 6 †† … (네 개를 다 쓸 때마다 하나씩 겹친다)
const FOUR_SYMBOLS = "*†‡§"

function fourSymbol(n: number): string {
  return n >= 1 ? FOUR_SYMBOLS[(n - 1) % 4].repeat(Math.floor((n - 1) / 4) + 1) : String(n)
}

const CIRCLED_JAMO = "㉠㉡㉢㉣㉤㉥㉦㉧㉨㉩㉪㉫㉬㉭"

function formatLatin(n: number, upper: boolean): string {
  if (n <= 0) return ""
  let result = ""
  let num = n
  while (num > 0) {
    num--
    result = String.fromCharCode((upper ? 65 : 97) + (num % 26)) + result
    num = Math.floor(num / 26)
  }
  return result
}

/** 한글/한자 숫자 (일이삼 / 一二三) — 만 단위까지 */
function formatEastAsianNumber(n: number, digits: string[], units: string[], zero: string): string {
  if (n === 0) return zero
  if (n < 0 || n > 99999) return String(n)
  let result = ""
  let num = n
  let unit = 0
  while (num > 0) {
    const d = num % 10
    if (d > 0) {
      const digitStr = d === 1 && unit > 0 ? "" : digits[d]
      result = digitStr + units[unit] + result
    }
    num = Math.floor(num / 10)
    unit++
  }
  return result
}

const HANGUL_DIGITS = ["", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"]
const HANGUL_UNITS = ["", "십", "백", "천", "만"]
const HANJA_DIGITS = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"]
const HANJA_UNITS = ["", "十", "百", "千", "萬"]

/** 번호 → 문자열 (rhwp format_number 포팅, 시퀀스 폴백은 shared/numbering 정본 규칙). ODT·PPTX·DOCX 가 쓰고, 한/글 문서의 번호는 아래 formatHwpNumber 를 쓴다 */
export function formatNumber(n: number, fmt: NumFmt): string {
  switch (fmt) {
    case "circled": return n >= 1 ? circledNumber(n - 1) : String(n)
    case "romanUpper": return romanNumeral(n, true)
    case "romanLower": return romanNumeral(n, false)
    case "latinUpper": return formatLatin(n, true) || String(n)
    case "latinLower": return formatLatin(n, false) || String(n)
    case "ganada": return n >= 1 ? hangulOrdinal(n - 1) : String(n)
    case "circledGanada": return n >= 1 ? circledHangul(n - 1) : String(n)
    case "jamo": return tableOrDigits(n, JAMO)
    case "circledJamo": return tableOrDigits(n, CIRCLED_JAMO)
    // 원 라틴은 26자를 다 쓰면 처음으로 돌아간다(rhwp format_number, 27번째 Ⓐ)
    case "circledLatinUpper": return n >= 1 ? String.fromCodePoint(0x24b6 + (n - 1) % 26) : String(n)
    case "circledLatinLower": return n >= 1 ? String.fromCodePoint(0x24d0 + (n - 1) % 26) : String(n)
    case "hangulNum": return formatEastAsianNumber(n, HANGUL_DIGITS, HANGUL_UNITS, "영")
    case "hanjaNum": return formatEastAsianNumber(n, HANJA_DIGITS, HANJA_UNITS, "零")
    // 표 43 의 14 원 한자 숫자(㊀)·15 갑을병·16 甲乙丙. 열 개를 다 쓰면 처음으로 돌아간다(계 다음 갑)
    case "circledHanjaNum": return cycleTable(n, CIRCLED_HANJA_DIGITS)
    case "gapeul": return cycleTable(n, GAPEUL_HANGUL)
    case "gapeulHanja": return cycleTable(n, GAPEUL_HANJA)
    case "fourSymbol": return fourSymbol(n)
    default: return String(n)
  }
}

const CIRCLED_DIGITS = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳"
const LATIN_UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
const LATIN_LOWER = "abcdefghijklmnopqrstuvwxyz"
const CIRCLED_GANADA = "㉮㉯㉰㉱㉲㉳㉴㉵㉶㉷㉸㉹㉺㉻"
/** 가나다 차례 길이: 가~하 14자 × ㅏ·ㅓ·ㅗ·ㅜ·ㅡ·ㅣ 6모음 */
const GANADA_CYCLE = 84

/**
 * 한/글 번호 모양(HWP 표 43·134, HWPX numFormat)의 번호 글. 글자 차례가 있는 모양은 차례를 넘으면 처음 글자로 돌아간다:
 * ⑳ 다음 ①, Z 다음 A, ㅎ 다음 ㄱ, ㉻ 다음 ㉮, 가나다는 84번째 히 다음 가. rhwp format_number 와 같고, rhwp 시험 문서
 * numbering·numbering-wrap 의 한/글 12.30 인쇄 PDF 가 근거다(HWP 공개 문서는 표를 넘는 번호를 정하지 않는다).
 * 그 밖의 모양은 formatNumber. HWP5·HWPX 파서와 렌더가 이 함수 하나를 쓴다
 */
export function formatHwpNumber(n: number, fmt: NumFmt): string {
  if (n >= 1) {
    switch (fmt) {
      case "circled": return cycleTable(n, CIRCLED_DIGITS)
      case "latinUpper": return cycleTable(n, LATIN_UPPER)
      case "latinLower": return cycleTable(n, LATIN_LOWER)
      case "ganada": return hangulOrdinal((n - 1) % GANADA_CYCLE)
      case "circledGanada": return cycleTable(n, CIRCLED_GANADA)
      case "jamo": return cycleTable(n, JAMO)
      case "circledJamo": return cycleTable(n, CIRCLED_JAMO)
    }
  }
  return formatNumber(n, fmt)
}

/**
 * 번호 정의(id)의 수준별 세기(1부터 수준 인덱스, 빈 자리·0 은 아직 안 쓴 수준)를 꺼낸다. HWPX 파서와 렌더가 같이 쓴다.
 * 처음 쓰는 정의는 바로 앞에 쓴 정의의 위 수준을 이어받는다(NumberingState 와 같은 규칙). 정의마다 따로 세면 3수준부터 다른 정의를 쓰다
 * 2수준으로 돌아온 문단이 "나." 대신 "가." 가 됐다(한컴 PDF 는 "나."). 바로 앞에 쓴 정의는 LAST_COUNTS 자리에 둔다
 */
export function numberCounts(states: Map<string, number[]>, id: string, level: number): number[] {
  const cur = states.get(id) ?? (states.get(LAST_COUNTS) ?? []).slice(0, level)
  states.set(id, cur)
  states.set(LAST_COUNTS, cur)
  return cur
}
const LAST_COUNTS = "\0last"

// ─── ^N 형식 치환 ────────────────────────────────────

/**
 * 수준 경로 코드 ^n·^N 을 수준 번호 코드로 푼다: 3수준이면 ^n → "^1.^2.^3", ^N 은 끝에 마침표 하나 더(한글 문서 파일 형식 5.0 "번호 형식",
 * HWPML PARAHEAD 설명). 종전엔 근거를 찾지 못해 제목 앞에 "^N" 이 찍혔다
 */
export function expandLevelPath(format: string, level: number): string {
  return format.replace(/\^([nN])/g, (_, c: string) => Array.from({ length: Math.min(level, 10) }, (_v, i) => `^${i + 1}`).join(".") + (c === "N" ? "." : ""))
}

/**
 * 번호 형식 문자열의 `^1`~`^10` 제어코드를 실제 번호로 치환.
 * (rhwp expand_numbering_format 포팅 — 시작번호 보정: counter>0이면 (start-1)+counter)
 */
export function expandNumberingFormat(formatStr: string, counters: number[], numbering: HwpNumbering): string {
  // 지금 수준: 센 수준 가운데 가장 깊은 것(advance 가 그 아래를 0 으로 둔다)
  formatStr = expandLevelPath(formatStr, Math.max(1, ...counters.map((c, i) => c > 0 ? i + 1 : 0)))
  let result = ""
  let i = 0
  while (i < formatStr.length) {
    const ch = formatStr[i]
    const ref = ch === "^" ? /^(10|[1-9])/.exec(formatStr.slice(i + 1, i + 3))?.[0] : undefined
    if (ref) {
      const idx = Number(ref) - 1
      const counterVal = counters[idx] ?? 0
      const start = numbering.startNumbers[idx] ?? 1
      const num = counterVal > 0 ? start - 1 + counterVal : start
      result += formatHwpNumber(num, headFormatToNumFmt(numbering.numberFormats[idx] ?? 0))
      i += 1 + ref.length
      continue
    }
    // 레벨 숫자가 아닌 글자(공백·기호) 앞의 ^ 는 한컴이 그리지 않는다 — HWPX para-heading 과 같은 규칙
    // ("^  □" → "□", 정책브리핑 156775690 한컴 PDF). 문자·숫자 앞은 근거가 없어 그대로 둔다
    if (ch === "^" && !/[\p{L}\p{N}]/u.test(formatStr[i + 1] ?? "")) {
      i++
      continue
    }
    result += ch
    i++
  }
  return result
}
