/**
 * 65차 리뷰: 조건 필드({ IF { MERGEFIELD 구분 } = "면제" "…" "…" })의 지시부에 든 필드 값이 본문에 나와 "귀하는 면제납부 대상이 아님 입니다." 가
 * 됐다. 기대값은 같은 문서의 LibreOffice 텍스트 변환
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { P, R, docx } from "./review63k-ooxml-fixtures.js"
import { budget } from "./time-budget.js"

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

test("한 실행 안에 글과 필드 표지가 같이 들어도 문서 차례대로 읽는다", async () => {
  const mark = (type: string) => `<w:fldChar w:fldCharType="${type}"/>`, ins = (t: string) => `<w:instrText xml:space="preserve">${t}</w:instrText>`
  const t = (s: string) => `<w:t xml:space="preserve">${s}</w:t>`, run = (...inner: string[]) => `<w:r>${inner.join("")}</w:r>`
  const whole = (code: string, shown: string) => [mark("begin"), ins(code), mark("separate"), shown, mark("end")]
  // 필드 시작 표지 앞의 글이 지시부로 읽혀 경고 없이 빠졌다("3절 참고")
  const ref = run(mark("begin")) + run(ins(" REF 절 ")) + run(mark("separate")) + R("3절")
  assert.deepEqual(await lines(P(run(t("자세한 것은 "), mark("begin")) + run(ins(" REF 절 ")) + run(mark("separate")) + R("3절") + run(mark("end"), t(" 참고")))), ["자세한 것은 3절 참고"])
  assert.deepEqual(await lines(P(ref + run(t("의 표"), mark("end"), t(" 참고")))), ["3절의 표 참고"])
  // 한 실행에 다 든 필드: 표시값이 앞뒤 글과 차례가 바뀌었고, 쪽 번호의 캐시 값이 본문에 나왔고, 링크가 되지 않았다
  assert.deepEqual(await lines(P(run(t("앞 "), ...whole(" MERGEFIELD 구분 ", t("면제")), t(" 뒤")))), ["앞 면제 뒤"])
  assert.deepEqual(await lines(P(run(t("쪽 "), ...whole(" PAGE ", t("2")), t(" 끝")))), ["쪽 끝"])
  assert.deepEqual(await lines(P(run(t("누리집 "), ...whole(` HYPERLINK "https://example.go.kr/" `, t("바로 가기"))))), ["누리집 [바로 가기](https://example.go.kr/)"])
  // 조각마다 첨자를 따로 달지 않고, 숨긴 실행은 표지만 센다
  assert.deepEqual(await lines(P(R("x") + `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>${t("2")}${whole(" MERGEFIELD 구분 ", t("3")).join("")}</w:r>`)), ["x<sup>23</sup>"])
  assert.deepEqual(await lines(P(R("앞") + `<w:r><w:rPr><w:vanish/></w:rPr>${t("숨김")}${whole(" MERGEFIELD 구분 ", t("값")).join("")}</w:r>` + R(" 뒤"))), ["앞 뒤"])
})

test("실행 하나에 필드가 아주 많아도 필드 수에 비례하는 시간에 읽는다", async () => {
  const one = `<w:fldChar w:fldCharType="begin"/><w:instrText> REF 가 </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>나</w:t><w:fldChar w:fldCharType="end"/>`
  const t0 = performance.now()
  assert.deepEqual(await lines(P(`<w:r>${one.repeat(4_000)}</w:r>`)), ["나".repeat(4_000)])
  // 표지마다 실행의 자식을 처음부터 다시 훑으면 112초(4KB 파일)
  assert.ok(performance.now() - t0 < budget(10_000))
})
