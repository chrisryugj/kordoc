/**
 * 렌더 문단 번호의 번호 0(시작 번호 0): 파서 쪽 formatNumber 와 같은 글을 낸다(종전: "undefined"·앞 코드 글자).
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { formatHeadNumber } from "../src/render/para-number.js"
import { formatNumber, type NumFmt } from "../src/hwp5/numbering.js"

/** HWPX 번호 형식 이름 → 파서 NumFmt (HWP 번호 모양 0~16 차례) */
const PAIRS: Array<[string, NumFmt]> = [
  ["DIGIT", "digit"], ["CIRCLED_DIGIT", "circled"], ["ROMAN_CAPITAL", "romanUpper"], ["ROMAN_SMALL", "romanLower"],
  ["LATIN_CAPITAL", "latinUpper"], ["LATIN_SMALL", "latinLower"], ["CIRCLED_LATIN_CAPITAL", "circledLatinUpper"],
  ["CIRCLED_LATIN_SMALL", "circledLatinLower"], ["HANGUL_SYLLABLE", "ganada"], ["CIRCLED_HANGUL_SYLLABLE", "circledGanada"],
  ["HANGUL_JAMO", "jamo"], ["CIRCLED_HANGUL_JAMO", "circledJamo"], ["HANGUL_PHONETIC", "hangulNum"], ["IDEOGRAPH", "hanjaNum"],
  ["CIRCLED_IDEOGRAPH", "circledHanjaNum"], ["DECAGON_CIRCLE", "gapeul"], ["DECAGON_CIRCLE_HANJA", "gapeulHanja"],
]

describe("렌더 문단 번호: 번호 0", () => {
  it("모든 형식에서 파서 formatNumber 와 같은 글", () => {
    for (const [hwpx, fmt] of PAIRS) assert.equal(formatHeadNumber(0, hwpx), formatNumber(0, fmt), hwpx)
  })
})
