/**
 * 63차 리뷰: DOCX·PPTX OMML 수식 → LaTeX (src/docx/equation.ts)
 * 큰 결과 객체는 assert 에 넘기지 않는다(길이·포함 여부만 본다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { budget } from "./time-budget.js"
import { MR, OM, P, PSP, R, docx, pptx, timed } from "./review63k-ooxml-fixtures.js"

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

test("OMML 한 수식의 m:r 3만 개(명령 \\alpha): 이어 붙이기가 제곱 시간이 아니다", async () => {
  // 종전: 이어 붙일 때마다 앞 글 전체를 정규식으로 훑었다(리뷰 실측 5만 개 15.6초, 10만 개 59.7초)
  const buf = await docx(P(OM(MR("\\alpha").repeat(30000))))
  const [r, ms] = await timed(() => parse(buf))
  assert.equal(r.success, true)
  assert.ok(ms < budget(1500), `${Math.round(ms)}ms`)
})

test("글자로 끝나는 명령 뒤 글자는 그대로 띄운다(\\langle x)", async () => {
  const out = await md(await docx(P(OM(`<m:d><m:dPr><m:begChr m:val="⟨"/><m:endChr m:val="⟩"/></m:dPr><m:e>${MR("x")}</m:e></m:d>`))))
  assert.ok(out.includes("\\langle x"), out)
})

test("DOCX 수식 안 변경 추적으로 지운 m:r 글은 내지 않는다(본문 w:del 과 같다)", async () => {
  const body = P(R("식 ") + OM(`${MR("a=")}<w:del w:id="1" w:author="x"><m:r><m:t>OLD</m:t></m:r></w:del><w:moveFrom w:id="3" w:author="x">${MR("MOVED")}</w:moveFrom><w:ins w:id="2" w:author="x">${MR("NEW")}</w:ins>`))
  const out = await md(await docx(body))
  assert.ok(out.includes("a=NEW"), out)
  assert.ok(!out.includes("OLD") && !out.includes("MOVED"), `지운 수식 글이 나왔다: ${JSON.stringify(out)}`)
})

test("DOCX 수식 배열 여러 줄은 줄을 나눈다(x=1y=2 로 붙지 않는다)", async () => {
  const out = await md(await docx(P(`<m:oMathPara>${OM(`<m:eqArr><m:e>${MR("x=1")}</m:e><m:e>${MR("y=2")}</m:e></m:eqArr>`)}</m:oMathPara>`)))
  assert.ok(!/x=1\s*y=2/.test(out), `줄이 붙었다: ${JSON.stringify(out)}`)
  assert.ok(out.includes("\\begin{gathered}x=1 \\\\ y=2\\end{gathered}"), out)
})

test("Word 정렬 표지 & 가 든 수식 배열은 aligned 로", async () => {
  const out = await md(await docx(P(`<m:oMathPara>${OM(`<m:eqArr><m:e>${MR("x&amp;=1")}</m:e><m:e>${MR("y&amp;=2")}</m:e></m:eqArr>`)}</m:oMathPara>`)))
  assert.ok(out.includes("\\begin{aligned}x&=1 \\\\ y&=2\\end{aligned}"), out)
})

test("한 줄 수식 배열의 번호는 종전대로 \\tag", async () => {
  const out = await md(await docx(P(`<m:oMathPara>${OM(`<m:eqArr><m:e>${MR("E=mc^2#(3)")}</m:e></m:eqArr>`)}</m:oMathPara>`)))
  assert.ok(out.includes("\\tag{3}"), out)
})

test("수식 원문 글자 \\·{·}·& 는 LaTeX 문법이 아니라 글자로", async () => {
  const out = await md(await docx(P(R("집합 ") + OM(MR("A\\B") + MR(" &amp; ") + MR("{") + MR("x")) + R(" 뒤"))))
  assert.ok(out.includes("A\\backslash B"), out)
  assert.ok(out.includes("\\&") && out.includes("\\{x"), out)
  assert.ok(!/(^|[^\\])[{&]/.test(out.replace(/\$/g, "")), `날 { 나 & 가 남았다: ${out}`)
})

test("한 줄 수식 배열의 정렬 표지 & 는 뺀다, 행렬 칸 글의 & 는 글자", async () => {
  const one = await md(await docx(P(OM(`<m:eqArr><m:e>${MR("x&amp;=1")}</m:e></m:eqArr>`))))
  assert.ok(one.includes("x=1") && !one.includes("&"), one)
  const mat = await md(await docx(P(OM(`<m:m><m:mr><m:e>${MR("a&amp;b")}</m:e><m:e>${MR("c")}</m:e></m:mr></m:m>`))))
  assert.ok(mat.includes("a\\&b & c"), mat)
})

test("한 글자 구분자는 그대로(쉼표 대신 세로줄)", async () => {
  const out = await md(await docx(P(OM(`<m:d><m:dPr><m:sepChr m:val="|"/></m:dPr><m:e>${MR("a")}</m:e><m:e>${MR("b")}</m:e></m:d>`))))
  assert.ok(out.includes("a|b"), out)
})
