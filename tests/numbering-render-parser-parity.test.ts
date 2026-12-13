/**
 * 렌더와 파서(HWPX para-heading)가 같은 번호 글을 낸다: 가나다 15번째 거, 원 라틴 27번째 Ⓐ·ⓐ.
 * 근거: rhwp format_number(가나다는 ㅏ·ㅓ·ㅗ… 차례, 원 라틴은 26자 되풀이). HWP 공개 문서 번호 형식 표는 넘는 번호를 정하지 않는다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { formatHeadNumber as renderNumber } from "../src/render/para-number.js"
import { formatHeadNumber as parserNumber } from "../src/hwpx/para-heading.js"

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
})
