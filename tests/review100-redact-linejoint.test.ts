/**
 * 100차: 줄 끝 하이픈·@ 에서 줄이 바뀐 번호 가운데 줄 끝 빈칸과 다음 줄 들여쓰기가 낀 것("010-1234- ⏎  5678"). 값은 전부 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { redactText } from "../src/index.js"

const text = (s: string): string => redactText(s).text

describe("줄 끝 빈칸·들여쓰기가 낀 줄바꿈 번호 (redactText)", () => {
  for (const [from, to] of [
    ["010-1234- \n  5678", "010-●●●●- \n  5678"],
    ["010-1234-  \r\n\t5678", "010-●●●●-  \r\n\t5678"],
    ["010-1234 \n  -5678", "010-●●●● \n  -5678"],
    ["900101- \n    1234567", "900101- \n    ●●●●●●●"],
    ["gildong@ \n    korea.kr", "g●●●●●●@ \n    korea.kr"],
  ]) it(JSON.stringify(from), () => assert.equal(text(from), to))

  it("자리와 길이는 원문 기준", () => {
    assert.deepEqual(redactText("전화 010-1234- \n  5678 끝").hits.map((h) => [h.rule, h.index, h.length]), [["phone", 3, 17]])
  })
  for (const keep of ["010 \n  1234 \n  5678", "2024- \n  05-12", "합계 1,200-\n  3000 원", "- 010-1234\n- 5678", "문의@ \n담당자", "02-345-\n\n1234"]) {
    it(`그대로: ${JSON.stringify(keep)}`, () => assert.equal(text(keep), keep))
  }
})
