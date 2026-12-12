// 63차: blocksToChunks 가 날짜로 시작하는 문단("12. 31.(목)까지 제출")을 "12." 번호 항목으로 잡아, 뒤 설명 문단의 breadcrumb 에 들어가고
// 앞 번호 항목("1. 추진 계획")을 형제로 닫았다
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToChunks } from "../src/chunks.js"
import type { IRBlock } from "../src/types.js"

const P = (text: string): IRBlock => ({ type: "paragraph", text })
const crumbOf = (blocks: IRBlock[], needle: string) =>
  blocksToChunks(blocks, { granularity: "block" }).find(c => c.text.includes(needle))!.breadcrumb

describe("날짜로 시작하는 문단은 번호 항목이 아니다", () => {
  it("월. 일.(요일) 꼴 문단은 항목으로 쌓지 않고 앞 항목 아래 본문이다", () => {
    const blocks = [P("1. 추진 계획"), P("12. 31.(목)까지 신청서 제출"), P("설명 문단")]
    assert.deepEqual(crumbOf(blocks, "신청서 제출"), ["1. 추진 계획"])
    assert.deepEqual(crumbOf(blocks, "설명 문단"), ["1. 추진 계획"])
  })

  it("요일 괄호 없는 날짜·물결표 기간·띄움 없는 꼴도 같다", () => {
    for (const d of ["3. 15. 부터 접수", "3. 15.~3. 20. 접수", "3.15. 접수 시작", "1. 5.(월) ~ 1. 9.(금) 교육"]) {
      const blocks = [P("가. 일정"), P(d), P("설명 문단")]
      assert.deepEqual(crumbOf(blocks, "설명 문단"), ["가. 일정"], d)
    }
  })

  it("날짜가 아닌 번호 항목은 그대로 항목이다", () => {
    const blocks = [P("1. 개요"), P("12. 세부 사항"), P("설명 문단"), P("2. 3개 기관 협업"), P("설명 둘")]
    assert.deepEqual(crumbOf(blocks, "설명 문단"), ["12. 세부 사항"])
    assert.deepEqual(crumbOf(blocks, "설명 둘"), ["2. 3개 기관 협업"])
  })
})
