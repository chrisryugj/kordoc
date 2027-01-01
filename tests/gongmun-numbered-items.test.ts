/** 번호를 붙여 쓴 항목: "1. 근거: …" 를 ※ 참고로 바꾸지 않고, 장 아래 "1. → 가. → 1)" 의 단계를 지킨다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { parse } from "../src/parse.js"
import type { GongmunPreset } from "../src/index.js"

const lines = async (md: string, preset: GongmunPreset) => {
  const r = await parse(await markdownToHwpx(md, { gongmun: { preset }, warnings: [] }))
  assert.ok(r.success)
  return r.markdown.replace(/\\/g, "").replace(/\*\*/g, "").split("\n").map((l) => l.trim()).filter(Boolean)
}
const LEGAL = ["official", "notice", "minutes"] as const

describe("번호를 붙인 근거·참고·자료 항목", () => {
  for (const preset of LEGAL) {
    it(`기안문 첫 항목 "1. 근거: …" 의 번호가 남는다: ${preset}`, async () => {
      const t = await lines("# 협조 요청\n\n1. 근거: 「지방자치법」 제28조\n2. 위 호와 관련하여 협조를 요청합니다.\n  가. 일시: 2026. 4. 10.(금) 14:00\n  나. 참고: 주차 공간이 없음\n  다. 자료: 회의 자료 1부", preset)
      assert.ok(t.some((l) => l.startsWith("1. 근거: 「지방자치법」")), t.join("\n"))
      assert.ok(t.some((l) => l.startsWith("2. 위 호와")), t.join("\n"))
      assert.ok(t.some((l) => l.startsWith("나. 참고: 주차")), t.join("\n"))
      assert.ok(t.some((l) => l.startsWith("다. 자료: 회의")), t.join("\n"))
      assert.ok(!t.some((l) => l.startsWith("※")), t.join("\n"))
    })
  }

  it("개조식 보고서에서도 번호를 붙인 항목은 참고가 아니다", async () => {
    const t = await lines("# 계획\n\n## 개요\n\n□ 추진 내용\n  가. 근거: 「지방자치법」 제28조\n  나. 대상: 전 직원", "report")
    assert.ok(t.some((l) => l.startsWith("가. 근거:")), t.join("\n"))
    assert.ok(t.some((l) => l.startsWith("나. 대상:")), t.join("\n"))
  })

  it("기호를 붙였거나 부호가 없는 출처 줄은 종전대로 ※ 참고다", async () => {
    const t = await lines("# 계획\n\n- 대항목\n  - 2023년 45.4%\n  - 출처: 통계청 인구주택총조사\n\n자료: 행정안전부", "report")
    assert.ok(t.some((l) => l.startsWith("※ 출처: 통계청")), t.join("\n"))
    assert.ok(t.some((l) => l.startsWith("※ 자료: 행정안전부")), t.join("\n"))
  })
})

describe('장 아래 "1. → 가. → 1)" 의 단계', () => {
  const MD = "# 답변서\n\n## 청구 이유에 대한 답변\n\n1. 처분의 경위\n  가. 현장을 점검함\n    1) 확인서를 받음\n  나. 처분을 미리 알림\n2. 처분의 이유\n  가. 기준을 어김\n\n## 결론\n\n가. 청구를 기각해야 함\n나. 비용은 청구인이 부담함"
  for (const preset of LEGAL) {
    it(`장이 첫 단계를 차지하면 한 단계씩 내려간다: ${preset}`, async () => {
      assert.deepEqual(await lines(MD, preset).then((t) => t.map((l) => l.replace(/^#+ /, "")).filter((l) => !/^(답변서|끝)/.test(l))), [
        "1. 청구 이유에 대한 답변",
        "가. 처분의 경위", "1) 현장을 점검함", "가) 확인서를 받음", "2) 처분을 미리 알림",
        "나. 처분의 이유", "1) 기준을 어김",
        "2. 결론", "가. 청구를 기각해야 함", "나. 비용은 청구인이 부담함",
      ])
    })
  }

  it("법 조문의 항 번호(②)는 다른 부호로 바꾸지 않는다", async () => {
    const t = await lines("# 개정안\n\n## 개정 내용\n\n1. 지원 규모\n\n② 지원 규모는 장관이 정한다.", "official")
    assert.ok(t.some((l) => l.startsWith("②")), t.join("\n"))
  })

  it("장이 없는 기안문의 단계는 그대로다", async () => {
    const t = await lines("# 알림\n\n1. 첫째\n  가. 둘째\n    1) 셋째\n  나. 둘째 둘\n2. 첫째 둘", "official")
    assert.deepEqual(t.filter((l) => !/^(#|끝)/.test(l)), ["1. 첫째", "가. 둘째", "1) 셋째", "나. 둘째 둘", "2. 첫째 둘"])
  })
})
