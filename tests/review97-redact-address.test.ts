/**
 * 97차 앱 리뷰: 도로명주소 참고항목 괄호 뒤에 적은 동·층·호가 주소 걸림 밖에 남던 자리. 값은 전부 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { redactMarkdown, redactText } from "../src/index.js"

const addr = (s: string): string => redactText(s, { rules: ["address"] }).text
const base = "서울특별시 광진구 자양로 117"
const masked = "서울특별시 광진구 ●●● ●●●"

describe("참고항목 괄호 뒤 상세주소", () => {
  for (const [from, to] of [
    [`${base} (자양동, 광진아파트) 101동 1004호`, `${masked} (●●●, ●●●●●) ●●●● ●●●●●`],
    [`${base} (자양동) 1004호`, `${masked} (●●●) ●●●●●`],
    [`${base} (자양동, 광진빌딩) 5층 502호`, `${masked} (●●●, ●●●●) ●● ●●●●`],
    [`${base} (자양동, 한강빌라) 가동 201호`, `${masked} (●●●, ●●●●) ●● ●●●●`],
    [`${base}(자양동), 101동 1004호에 거주`, `${masked}(●●●), ●●●● ●●●●●에 거주`],
    [`${base} (자양동, 광진빌딩) 지하 1층`, `${masked} (●●●, ●●●●) ●● ●●`],
    [`${base} (자양동) 2호.`, `${masked} (●●●) ●●.`],
    [`${base} (자양동) 12호\n다음 줄`, `${masked} (●●●) ●●●\n다음 줄`],
    [`자양로 117(자양동) 101동 1004호`, `●●● ●●●(●●●) ●●●● ●●●●●`],
    [`주소: 자양로 117 (자양동) B동 302호`, `주소: ●●● ●●● (●●●) ●● ●●●●`],
  ]) it(from, () => assert.equal(addr(from), to))

  // 괄호 뒤 호가 주소가 아닌 자리: 서식·안건 번호, 세는 말. 홀로 적힌 "제3호"는 99차에 괄호 없는 자리와 기준을 맞춰 상세주소로 본다
  // (tests/review99-redact-address-detail.test.ts)
  for (const tail of ["2호 서식", "1호 안건", "300호 규모의 공동주택", "제3호 서식", "1004호 규모", "3동 규모의 건물", "2층 건물", "가동 중"]) {
    it(`그대로: (자양동) ${tail}`, () => assert.equal(addr(`${base} (자양동) ${tail}`), `${masked} (●●●) ${tail}`))
  }

  it("주소 열의 칸", () => {
    const out = redactMarkdown("| 성명 | 주소 |\n| --- | --- |\n| 가나다 | 자양로 117 (자양동, 광진아파트) 101동 1004호 |", { rules: ["address"] }).text
    assert.ok(!/자양|광진|117|101동|1004/.test(out.split("\n")[2]), out)
  })
})
