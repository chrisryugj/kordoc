/**
 * 렌더와 파서(HWPX para-heading·HWP5 번호 머리)가 같은 번호 글을 낸다: 가나다 15번째 거, 원 라틴 27번째 Ⓐ·ⓐ.
 * 근거: rhwp format_number(가나다는 ㅏ·ㅓ·ㅗ… 차례, 원 라틴은 26자 되풀이). HWP 공개 문서 번호 형식 표는 넘는 번호를 정하지 않는다.
 * 표를 넘는 번호는 한/글 인쇄처럼 처음 글자로 돌아간다: rhwp 시험 문서 numbering·numbering-wrap 의 한/글 12.30 인쇄 PDF
 * (⑳ 다음 ①, Z 다음 A, ㅎ 다음 ㄱ, ㉻ 다음 ㉮, 가나다는 84번째 히 다음 가).
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { formatHeadNumber as renderNumber } from "../src/render/para-number.js"
import { formatHeadNumber as parserNumber } from "../src/hwpx/para-heading.js"
import { expandNumberingFormat } from "../src/hwp5/numbering.js"

/** HWP 표 43 번호 모양 코드 (HWPX numFormat 이름과 같은 차례) */
const HWP_CODES: Record<string, number> = {
  DIGIT: 0, CIRCLED_DIGIT: 1, ROMAN_CAPITAL: 2, ROMAN_SMALL: 3, LATIN_CAPITAL: 4, LATIN_SMALL: 5,
  CIRCLED_LATIN_CAPITAL: 6, CIRCLED_LATIN_SMALL: 7, HANGUL_SYLLABLE: 8, CIRCLED_HANGUL_SYLLABLE: 9,
  HANGUL_JAMO: 10, CIRCLED_HANGUL_JAMO: 11,
}

/** HWP5 문단 번호 머리 "^1" 의 1수준 n 번째 번호 */
const hwp5Number = (n: number, format: string): string =>
  expandNumberingFormat("^1", [n], { levelFormats: ["^1"], numberFormats: [HWP_CODES[format]], startNumbers: [1] })

describe("문단 번호: 렌더·파서 같은 글", () => {
  it("HWPX 파서: 원 라틴 27번째는 처음으로(종전 A·a)", () => {
    assert.deepEqual([26, 27, 53].map(n => parserNumber(n, "CIRCLED_LATIN_CAPITAL")), ["Ⓩ", "Ⓐ", "Ⓐ"])
    assert.deepEqual([27].map(n => parserNumber(n, "CIRCLED_LATIN_SMALL")), ["ⓐ"])
  })

  it("가나다·원 라틴 1~84", () => {
    for (const format of ["HANGUL_SYLLABLE", "CIRCLED_LATIN_CAPITAL", "CIRCLED_LATIN_SMALL"]) {
      for (let n = 1; n <= 84; n++) assert.equal(renderNumber(n, format), parserNumber(n, format), `${format} ${n}`)
    }
  })

  it("표를 넘는 번호는 한/글 인쇄처럼 처음 글자로 돌아간다(렌더·HWPX 파서·HWP5 파서)", () => {
    // rhwp numbering(시작 1·9·13·19·25)·numbering-wrap(시작 28·42·56·70·84) 한/글 인쇄 PDF 에 찍힌 번호
    const want: Array<[string, number[], string[]]> = [
      ["CIRCLED_DIGIT", [19, 20, 21, 25, 28, 50, 51], ["⑲", "⑳", "①", "⑤", "⑧", "⑩", "⑪"]],
      ["LATIN_CAPITAL", [26, 27, 28, 70, 84], ["Z", "A", "B", "R", "F"]],
      ["LATIN_SMALL", [25, 26, 27], ["y", "z", "a"]],
      ["HANGUL_SYLLABLE", [14, 15, 28, 29, 72, 84, 85, 86], ["하", "거", "허", "고", "니", "히", "가", "나"]],
      ["CIRCLED_HANGUL_SYLLABLE", [13, 14, 15], ["㉺", "㉻", "㉮"]],
      ["HANGUL_JAMO", [13, 14, 15, 28, 29], ["ㅍ", "ㅎ", "ㄱ", "ㅎ", "ㄱ"]],
      ["CIRCLED_HANGUL_JAMO", [13, 14, 15], ["㉬", "㉭", "㉠"]],
    ]
    for (const [format, ns, labels] of want) {
      assert.deepEqual(ns.map(n => renderNumber(n, format)), labels, `렌더 ${format}`)
      assert.deepEqual(ns.map(n => parserNumber(n, format)), labels, `HWPX ${format}`)
      assert.deepEqual(ns.map(n => hwp5Number(n, format)), labels, `HWP5 ${format}`)
    }
  })

  it("1~200 번 번호가 렌더·HWPX 파서·HWP5 파서에서 같다", () => {
    for (const format of Object.keys(HWP_CODES)) {
      for (let n = 1; n <= 200; n++) {
        const r = renderNumber(n, format)
        assert.equal(parserNumber(n, format), r, `HWPX ${format} ${n}`)
        assert.equal(hwp5Number(n, format), r, `HWP5 ${format} ${n}`)
      }
    }
  })
})
