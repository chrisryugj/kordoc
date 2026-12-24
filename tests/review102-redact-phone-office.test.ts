/**
 * 102차: 부서 이름 뒤 괄호의 「연도-번호」 는 그 부서의 문서 번호다. 사람이나 전화 이름표가 앞에 있으면 종전대로 전화로 본다. 값은 전부 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { redactMarkdown, redactText } from "../src/index.js"

const same = (text: string, want: string): void => {
  assert.equal(redactText(text).text, want)
  assert.equal(redactMarkdown(text).text, want)
}

describe("부서 이름 뒤 괄호", () => {
  for (const text of ["홍보과(2025-1234)에서 접수", "기획담당관(2024-0512) 문서", "수도사업본부(2023-1456)", "한국가온공단 (2025-7788)"]) it(`그대로: ${text}`, () => same(text, text))
  for (const [text, want] of [
    ["총무과(2345-5678)", "총무과(●●●●-5678)"], ["대변인실(2345-6743∼48)", "대변인실(●●●●-6743∼48)"], ["홍보과(☎ 2025-1234)", "홍보과(☎ ●●●●-1234)"], ["홍보과(전화 2025-1234)", "홍보과(전화 ●●●●-1234)"],
    ["전화: 총무과(2023-7555)", "전화: 총무과(●●●●-7555)"], ["문의: 홍보과(2023-7555)", "문의: 홍보과(●●●●-7555)"],
    ["이가온 과장(2025-1234)", "이가온 과장(●●●●-1234)"], ["담당자 김가온(2025-1234)", "담당자 김가온(●●●●-1234)"], ["홍보과장(2025-1234)", "홍보과장(●●●●-1234)"],
  ]) it(`가림: ${text}`, () => same(text, want))
})
