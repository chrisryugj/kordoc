/**
 * 견본 모드: 번호 목록(1. 2. 3.) 사이에 "가." 같은 명시 부호 문단이 끼어도 "2."·"3." 은 "1." 과 같은 단계다.
 * 그 문단 아래 한 단계로 시작해 1. 2. 3. 이 □ · ㅇ · - 로 계단처럼 내려갔다(경고 없음)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse } from "../src/index.js"

const template = async () => new Uint8Array(await markdownToHwpx("# 보고\n\n## 추진 배경\n\n□ 하나\n  ㅇ 둘\n    - 셋\n□ 넷\n  ㅇ 다섯\n", { gongmun: { preset: "report" } }))
const lines = async (draft: string) => {
  const r = await parse(Buffer.from(await markdownToHwpx(draft, { template: await template(), warnings: [] })))
  assert.equal(r.success, true)
  return r.success ? r.markdown.split("\n").filter(l => l.trim()).slice(1) : []
}

describe("견본 모드 번호 목록 단계", () => {
  it("1. 가. 2. 가. 3. 에서 1·2·3 은 같은 단계", async () => {
    const out = await lines("# 새 보고\n\n1. 추진 배경\n\n가. 민원 증가\n\n2. 교육 일정\n\n가. 11월\n\n3. 교육 대상\n")
    const mark = (t: string) => out.find(l => l.includes(t))!.trim().split(/\s/)[0]
    assert.equal(mark("교육 일정"), mark("추진 배경"), out.join(" | "))
    assert.equal(mark("교육 대상"), mark("추진 배경"), out.join(" | "))
  })
  it("부호 아래 번호 목록은 종전대로 한 단계 아래에서 같은 단계", async () => {
    const out = await lines("# 새 보고\n\n□ 첫째\n  1. 세부 하나\n  2. 세부 둘\n  3. 세부 셋\n")
    const marks = out.filter(l => /세부/.test(l)).map(l => l.trim().split(/\s/)[0])
    assert.equal(new Set(marks).size, 1, out.join(" | "))
    assert.notEqual(marks[0], out[0].trim().split(/\s/)[0])
  })
})
