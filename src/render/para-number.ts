/**
 * 문단 번호(paraPr heading NUMBER) 머리 글 — reflow(앞머리 폭)와 그리기가 같은 번호를 쓴다.
 * 번호 정의의 수준별 머리(`^1.`·`(^3)`)에서 ^N 자리에 N 수준 번호를 그 수준 형식(numFormat)으로 넣는다.
 * 번호는 문서 순서로 센다 — 어떤 수준이 나오면 그 수준이 하나 늘고 더 깊은 수준은 처음부터 다시 센다.
 */

import type { NumberHead, RenderParaGeom } from "./head-styles.js"
import { formatNumber, formatHwpNumber, numberCounts, expandLevelPath } from "../hwp5/numbering.js"
import { CIRCLED_HANJA_DIGITS, GAPEUL_HANGUL, GAPEUL_HANJA } from "../shared/numbering.js"

/** 번호 정의 id → 수준별로 몇 번째인가(1부터 수준 인덱스, 시작 번호를 더하기 전. numberCounts) */
export type NumberCounters = Map<string, number[]>

const HANGUL_JAMO = "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ"

function roman(n: number): string {
  const t: Array<[number, string]> = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]]
  let s = ""
  for (const [v, r] of t) while (n >= v) { s += r; n -= v }
  return s
}

/** 번호 n(1부터)을 한컴 번호 형식으로 */
export function formatHeadNumber(n: number, format: string): string {
  const cyc = (set: string): string => set[(n - 1) % set.length]
  // 번호 0 이하(시작 번호 0): 파서 formatNumber 처럼 아라비아 숫자, 한글·한자 숫자는 "영"·"零"
  if (n < 1 && format !== "HANGUL_PHONETIC" && format !== "IDEOGRAPH") return String(n)
  switch (format) {
    // 하 다음은 거(가~하를 ㅏ·ㅓ·ㅗ… 차례로), 84번째 히 다음은 가, ⑳ 다음은 ①(파서와 같은 formatHwpNumber)
    case "HANGUL_SYLLABLE": return formatHwpNumber(n, "ganada")
    case "HANGUL_JAMO": return cyc(HANGUL_JAMO)
    case "CIRCLED_DIGIT": return formatHwpNumber(n, "circled")
    case "CIRCLED_HANGUL_SYLLABLE": return String.fromCodePoint(0x326e + (n - 1) % 14)
    case "CIRCLED_HANGUL_JAMO": return String.fromCodePoint(0x3260 + (n - 1) % 14)
    case "LATIN_SMALL": return String.fromCharCode(0x61 + (n - 1) % 26)
    case "LATIN_CAPITAL": return String.fromCharCode(0x41 + (n - 1) % 26)
    case "ROMAN_SMALL": return roman(n).toLowerCase()
    case "ROMAN_CAPITAL": return roman(n)
    case "CIRCLED_LATIN_CAPITAL": return String.fromCodePoint(0x24b6 + (n - 1) % 26)
    case "CIRCLED_LATIN_SMALL": return String.fromCodePoint(0x24d0 + (n - 1) % 26)
    // 한글 숫자(일·십·십일)·한자 숫자(一·十·十一)는 열을 넘어도 단위로 센다(종전 IDEOGRAPH 는 11부터 "11")
    case "HANGUL_PHONETIC": return formatNumber(n, "hangulNum")
    case "IDEOGRAPH": return formatNumber(n, "hanjaNum")
    // 원 한자 숫자·갑을병·甲乙丙. 열 개를 다 쓰면 처음으로 돌아간다(계 다음 갑)
    case "CIRCLED_IDEOGRAPH": return cyc(CIRCLED_HANJA_DIGITS)
    case "DECAGON_CIRCLE": return cyc(GAPEUL_HANGUL)
    case "DECAGON_CIRCLE_HANJA": return cyc(GAPEUL_HANJA)
    default: return String(n)
  }
}

/** 문단 하나의 번호를 세고 머리 글을 돌려준다. 번호 문단이 아니면 "" */
export function nextParaNumber(counters: NumberCounters, geom: RenderParaGeom | undefined): string {
  const num = geom?.number
  if (!num) return ""
  const cur = numberCounts(counters, num.id, num.level)
  const head = num.heads.get(num.level)
  cur[num.level] = (cur[num.level] ?? 0) + 1
  cur.length = num.level + 1 // 더 깊은 수준은 다시 센다
  // 수준 숫자가 없는 ^ 는 찍지 않는다(한컴 PDF: 머리 "^  □" 문단이 "  □" 로 시작)
  return expandLevelPath(head?.text ?? "", num.level).replace(/\^(\d)?/g, (_m, d: string | undefined) => {
    if (d === undefined) return ""
    const lv = Number(d), h: NumberHead | undefined = num.heads.get(lv)
    return formatHeadNumber((h?.start ?? 1) + Math.max((cur[lv] ?? 0) - 1, 0), h?.format ?? "DIGIT")
  })
}
