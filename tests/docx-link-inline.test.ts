/** DOCX 링크(w:hyperlink)·단순 필드(w:fldSimple) 안의 수식과 필드: 링크 밖 문단과 같은 글로 나와야 한다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { P, R, docx } from "./review63k-ooxml-fixtures.js"

const M = "http://schemas.openxmlformats.org/officeDocument/2006/math"
const math = (inner: string) => `<m:oMath xmlns:m="${M}">${inner}</m:oMath>`
const mr = (t: string) => `<m:r><m:t>${t}</m:t></m:r>`
const field = (instr: string, shown = "") =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">${instr}</w:instrText></w:r>${shown && `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${shown}`}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
const link = (inner: string) => `<w:hyperlink w:anchor="a">${inner}</w:hyperlink>`

async function line(inner: string): Promise<string> {
  const r = await parse(await docx(P(inner)))
  assert.ok(r.success)
  return r.markdown.trim()
}

describe("DOCX 링크·단순 필드 안 인라인", () => {
  it("링크 안 수식은 제자리에 한 번만 (수식 글자가 링크 글에 섞이고 문단 끝에 또 나왔다)", async () => {
    assert.equal(await line(R("앞 ") + link(R("넓이 ") + math(mr("x+1")) + R(" 절")) + R(" 뒤")), "앞 [넓이 $x+1$ 절](#a) 뒤")
    assert.equal(await line(link(math(mr("x")))), "[$x$](#a)")
  })

  it("단순 필드 안 수식(식 참조)도 제자리에 한 번만", async () => {
    assert.equal(await line(R("식 ") + `<w:fldSimple w:instr=" REF eq1 ">${math(mr("y"))}</w:fldSimple>` + R(" 참고")), "식 $y$ 참고")
    assert.equal(await line(`<w:fldSimple w:instr=' HYPERLINK "https://example.com/" '>${R("값 ")}${math(mr("y"))}</w:fldSimple>`), "[값 $y$](https://example.com/)")
  })

  it("링크 안 display 수식은 인라인 표기로 (링크 글은 한 줄)", async () => {
    const shown = R("식 ") + `<m:oMathPara xmlns:m="${M}"><m:oMath>${mr("z")}</m:oMath></m:oMathPara>`
    assert.equal(await line(link(shown)), "[식 $z$](#a)")
    assert.equal(await line(field('HYPERLINK \\l "a"', shown)), "[식 $z$](#a)")
    assert.equal(await line(`<w:fldSimple w:instr=' HYPERLINK \\l "a" '>${shown}</w:fldSimple>`), "[식 $z$](#a)")
    assert.equal(await line(field("REF a", shown)), "식 $$z$$")
  })

  it("링크 글의 대괄호는 문자 참조로, 수식 안 대괄호는 같은 모양의 LaTeX 명령으로", async () => {
    const root = `<m:rad><m:deg>${mr("3")}</m:deg><m:e>${mr("x")}</m:e></m:rad>`
    assert.equal(await line(link(R("[1] ") + math(mr("[0,1)") + root))), "[&#91;1&#93; $\\lbrack 0,1)\\sqrt[3]{x}$](#a)")
  })

  it("링크 안 필드: 목차 항목의 원 문자(EQ)·기호(SYMBOL)·체크 상자가 빠지지 않는다", async () => {
    const box = `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:checkBox><w:checked/></w:checkBox></w:ffData></w:fldChar></w:r><w:r><w:instrText> FORMCHECKBOX </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`
    assert.equal(await line(link(field("eq \\o\\ac(○,1)") + R(" 개요 ") + field("PAGEREF a \\h", R("12")))), "[① 개요 12](#a)")
    assert.equal(await line(link(field("SYMBOL 937 \\u") + R(" 저항"))), "[Ω 저항](#a)")
    assert.equal(await line(link(box + R(" 동의"))), "[☒ 동의](#a)")
  })

  it("링크 안 링크 필드는 글만 낸다, 링크 안 각주·삭제한 글은 종전대로", async () => {
    assert.equal(await line(link(R("가 ") + field('HYPERLINK "https://example.com/"', R("나")))), "[가 나](#a)")
    assert.equal(await line(link(R("가") + `<w:del w:id="1" w:author="a">${R("지움")}</w:del>`)), "[가](#a)")
  })
})
