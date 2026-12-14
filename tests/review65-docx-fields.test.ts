/**
 * 65차 리뷰: 조건 필드({ IF { MERGEFIELD 구분 } = "면제" "…" "…" })의 지시부에 든 필드 값이 본문에 나와 "귀하는 면제납부 대상이 아님 입니다." 가
 * 됐다. 기대값은 같은 문서의 LibreOffice 텍스트 변환
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { P, R, docx } from "./review63k-ooxml-fixtures.js"

async function lines(body: string): Promise<string[]> {
  const r = await parse(await docx(body))
  assert.ok(r.success)
  return r.markdown.split("\n").filter(Boolean)
}
const chr = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`
const code = (t: string) => `<w:r><w:instrText xml:space="preserve">${t}</w:instrText></w:r>`
const field = (instr: string, shown: string) => chr("begin") + instr + chr("separate") + shown + chr("end")

test("조건 필드의 지시부에 든 필드 결과는 화면에 없으니 본문에 내지 않는다", async () => {
  const merge = field(code(" MERGEFIELD 구분 "), R("면제"))
  const iff = field(code(" IF ") + merge + code(` = "면제" "납부 대상이 아님" "납부 대상임" `), R("납부 대상이 아님"))
  assert.deepEqual(await lines(P(R("귀하는 ") + iff + R(" 입니다."))), ["귀하는 납부 대상이 아님 입니다."])
  const simple = `<w:fldSimple w:instr=" MERGEFIELD 구분 ">${R("면제")}</w:fldSimple>`
  assert.deepEqual(await lines(P(field(code(" IF ") + simple + code(" = 1 "), R("결과")))), ["결과"])
  // 두 겹, 그리고 뒤에 오는 보통 필드
  const deep = field(code(" IF ") + field(code(" IF ") + merge + code(" = 1 "), R("안쪽")) + code(" = 1 "), R("바깥"))
  assert.deepEqual(await lines(P(deep + R(" / ") + merge)), ["바깥 / 면제"])
})

test("표시부에 든 필드(목차의 쪽 번호)와 끝나지 않은 지시부의 글은 종전대로 남는다", async () => {
  const toc = field(code(` HYPERLINK \\l "_Toc1" `), R("제1장 ") + field(code(" PAGEREF _Toc1 "), R("3")))
  assert.deepEqual(await lines(P(toc)), ["[제1장 ](#_Toc1)3"])
  assert.deepEqual(await lines(P(R("앞글 ") + chr("begin") + code(" IF ") + field(code(" MERGEFIELD 가 "), R("안쪽 값")) + R(" 뒷글"))), ["앞글 안쪽 값 뒷글"])
})

test("표시부 없이 끝나는 필드(수식 번호 MACROBUTTON·식 참조 GOTOBUTTON)는 겹친 필드의 글이 보이는 글이라 남는다", async () => {
  const bare = (instr: string) => chr("begin") + instr + chr("end")
  const goto = bare(code(" GOTOBUTTON ZEqnNum1 \\* MERGEFORMAT ") + field(code(" REF ZEqnNum1 "), R("(3.12)")))
  assert.deepEqual(await lines(P(R("식 ") + goto + R(" 에 따라 산정한다"))), ["식 (3.12) 에 따라 산정한다"])
  const number = bare(code(" MACROBUTTON MTPlaceRef \\* MERGEFORMAT ") + bare(code(" SEQ MTEqn \\h ")) + field(code(" SEQ MTEqn \\c "), R("12")))
  assert.deepEqual(await lines(P(R("산식 ") + number + R(" / ") + field(code(" MERGEFIELD 가 "), R("값")))), ["산식 12 / 값"])
})
