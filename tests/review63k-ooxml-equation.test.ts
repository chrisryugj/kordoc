/**
 * 63차 리뷰: DOCX·PPTX OMML 수식 → LaTeX (src/docx/equation.ts)
 * 큰 결과 객체는 assert 에 넘기지 않는다(길이·포함 여부만 본다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { MR, OM, P, PSP, R, docx, pptx } from "./review63k-ooxml-fixtures.js"

const md = async (buf: Buffer) => (await parse(buf)).markdown ?? ""

test("OMML 구분자(sepChr)는 한 글자: 긴 속성 × 항목 수로 글이 불지 않는다", async () => {
  // ST_Char(한 글자) 자리에 1,000자 속성 + 항목 50개. 종전 4만 9천 자(리뷰 실측: 1.7KB DOCX 가 990만 자, 2.6KB 가 3GB 초과)
  const r = await parse(await docx(P(R("식") + OM(`<m:d><m:dPr><m:sepChr m:val="${"A".repeat(1000)}"/></m:dPr><m:e>${MR("x")}</m:e>${"<m:e/>".repeat(49)}</m:d>`))))
  assert.equal(r.success, true)
  const len = (r.markdown ?? "").length
  assert.ok(len < 2000, `구분자 속성이 항목마다 되풀이됐다: 마크다운 ${len}자`)
})

test("OMML 여는·닫는 괄호(begChr·endChr)와 n-ary 기호(chr)도 첫 글자만", async () => {
  const long = "B".repeat(5000)
  const out = await md(await docx(P(OM(`<m:d><m:dPr><m:begChr m:val="[${long}"/><m:endChr m:val="]${long}"/></m:dPr><m:e>${MR("x")}</m:e></m:d>`
    + `<m:nary><m:naryPr><m:chr m:val="∑${long}"/></m:naryPr><m:sub/><m:sup/><m:e>${MR("k")}</m:e></m:nary>`))))
  assert.ok(out.length < 200, `마크다운 ${out.length}자`)
  assert.ok(out.includes("\\left[") && out.includes("\\right]") && out.includes("\\sum"), out)
})

test("PPTX 수식 구분자도 같다", async () => {
  const r = await parse(await pptx(PSP(`<a:p><a14:m><m:oMath><m:d><m:dPr><m:sepChr m:val="${"A".repeat(1000)}"/></m:dPr>${"<m:e/>".repeat(50)}</m:d></m:oMath></a14:m></a:p>`)))
  const len = (r.markdown ?? "").length
  assert.ok(len < 2000, `마크다운 ${len}자`)
})

test("한 글자 구분자는 그대로(쉼표 대신 세로줄)", async () => {
  const out = await md(await docx(P(OM(`<m:d><m:dPr><m:sepChr m:val="|"/></m:dPr><m:e>${MR("a")}</m:e><m:e>${MR("b")}</m:e></m:d>`))))
  assert.ok(out.includes("a|b"), out)
})
