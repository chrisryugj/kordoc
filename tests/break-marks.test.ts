/** 마크다운 글의 줄바꿈 <br>: 줄을 넘는 강조 가르기(closeAtBreaks)와 문단의 <br> 표식(markBreaks) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { BR_MARK, breaksToLines, closeAtBreaks, markBreaks, sameLines } from "../src/table/break-marks.js"
import { budget } from "./time-budget.js"

describe("closeAtBreaks: 줄을 넘는 강조를 줄마다 닫고 다시 연다", () => {
  for (const [from, to] of [
    ["**가<br>나**", "**가**<br>**나**"],
    ["**가 <br> 나**", "**가** <br> **나**"],
    ["**가<br><br>나**", "**가**<br><br>**나**"],
    ["앞 **가<br>나<br>다** 뒤", "앞 **가**<br>**나**<br>**다** 뒤"],
    ["***가<br>나***", "***가***<br>***나***"],
    ["~~가<br/>나~~", "~~가~~<br/>~~나~~"],
    ["<u>가<br />나</u>", "<u>가</u><br /><u>나</u>"],
    ["x<sup>2<br>3</sup>", "x<sup>2</sup><br><sup>3</sup>"],
    ["**가\n나**", "**가**\n**나**"],
    ["**가 <u>나<br>다</u> 라**", "**가 <u>나</u>**<br>**<u>다</u> 라**"],
    ["<sup>가<sub>나<br>다</sub>라</sup>", "<sup>가<sub>나</sub></sup><br><sup><sub>다</sub>라</sup>"],
    ["**가 `x**y`<br>나**", "**가 `x**y`**<br>**나**"],
    ["**5*3<br>다**", "**5*3**<br>**다**"],
    ["**C:\\\\<br>나**", "**C:\\\\**<br>**나**"],
    ["**가\\<br>나<br>다**", "**가\\<br>나**<br>**다**"],
  ]) it(`${JSON.stringify(from)}`, () => assert.equal(closeAtBreaks(from), to))

  it("줄을 넘지 않거나 짝이 없는 표지, 별 하나, 글자로 적은 표지는 그대로 둔다", () => {
    for (const same of ["**가**<br>**나**", "*주1<br>*주2", "*가<br>나*", "**굵은 글** *가<br>나*", "**주1 설명<br>**주2 설명", "\\*\\*가<br>나\\*\\*", "**가\\<br>나**", "가** 나<br>다 **라", "****가<br>나****", "계좌 110**-45<br>예금주 홍**", "가<br>나", "**가**", ""]) {
      assert.equal(closeAtBreaks(same), same)
    }
  })

  it("쪼갠 표지가 옆 별표와 붙을 자리면 건드리지 않는다", () => {
    for (const same of ["**가<br>*나* 다**", "**가 *나*<br>다**"]) assert.equal(closeAtBreaks(same), same)
  })

  it("긴 글에도 글 길이에 비례한다", () => {
    const n = 40_000
    for (const long of ["<u>".repeat(n) + "가<br>".repeat(n) + "</u>".repeat(n), "<u>".repeat(n) + "</sup>".repeat(n) + "<br>", "**가<br>나**".repeat(n), "**가<br>" + " ".repeat(n) + "나**", "**가<br>나**" + "`가\n".repeat(n), "**가<br>나**" + "<br  ".repeat(n)]) {
      const t = performance.now()
      const out = closeAtBreaks(long)
      assert.ok(performance.now() - t < budget(1500), `${long.slice(0, 20)}… ${Math.round(performance.now() - t)}ms`)
      assert.ok(out.length < long.length * 3)
    }
  })
})

describe("markBreaks: 문단의 <br> 표식", () => {
  const B = BR_MARK
  it("앞뒤 빈칸을 걷고 이어진 <br> 는 하나로 접는다", () => {
    assert.equal(markBreaks("가 <br> 나"), `가${B}나`)
    assert.equal(markBreaks("가<br><br/> <br />나"), `가${B}나`)
    assert.equal(markBreaks("가<br>나<br>"), `가${B}나${B}`)
    assert.equal(breaksToLines(markBreaks("가<br>나<br>다")), "가\n나\n다")
  })
  it("글자로 적은 <br> 는 줄바꿈이 아니다", () => {
    assert.equal(markBreaks("가\\<br>나"), "가\\<br>나")
    assert.equal(markBreaks("C:\\\\<br>나"), `C:\\\\${B}나`)
  })
  it("줄바꿈을 <br> 로 적었든 줄로 적었든 같은 글로 본다", () => {
    assert.equal(sameLines("가\n나", "가<br>나"), true)
    assert.equal(sameLines("가\n나", "가<br>\n나"), true)
    assert.equal(sameLines("가\n나", "가 나"), false)
    assert.equal(sameLines("가\n나", "가\\<br>나"), false)
  })
})
