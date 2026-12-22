/** PPTX: Symbol 글꼴(a:latin)로 적은 ASCII 글자는 화면에 보이는 그리스 글자·기호로 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { pptx, shape, slide } from "./review58-pptx.js"

async function markdown(file: ArrayBuffer): Promise<string> {
  const r = await parse(file)
  assert.ok(r.success, r.success ? "" : r.error)
  return r.markdown
}

const run = (text: string, font = "") => `<a:r><a:rPr>${font}</a:rPr><a:t>${text}</a:t></a:r>`
const SYMBOL = '<a:latin typeface="Symbol"/><a:cs typeface="Arial"/>'
const ARIAL = '<a:latin typeface="Arial"/><a:cs typeface="Arial"/>'
const one = (body: string) => pptx(slide(shape(2, `<a:p>${body}</a:p>`)))

describe("PPTX Symbol 글꼴로 적은 ASCII 글자", () => {
  it("a:latin 이 Symbol 인 run 의 영문자는 그리스 글자로: 옆 run 은 그대로", async () => {
    assert.equal(await markdown(await one(run("a", SYMBOL) + run("-amylase, ", ARIAL) + run("b", SYMBOL) + run("-blocker, ", ARIAL) + run("D", SYMBOL) + run("T = 5 ", ARIAL) + run("m", SYMBOL) + run("m", ARIAL))),
      "α-amylase, β-blocker, ΔT = 5 μm")
  })

  it("숫자·쉼표처럼 Symbol 글꼴에서도 같은 글자는 그대로, 기호 자리는 그 기호로", async () => {
    assert.equal(await markdown(await one(run("1, 2 (3) ", SYMBOL) + run("x ", ARIAL) + run("@", SYMBOL) + run(" y ", ARIAL) + run("\\", SYMBOL) + run(" z", ARIAL))),
      "1, 2 (3) x ≅ y ∴ z")
  })

  it("Symbol 글꼴표에 글자가 없는 자리(0x60)와 한글·그 밖 글자는 그대로", async () => {
    assert.equal(await markdown(await one(run("`가나 é", SYMBOL))), "\\`가나 é")
  })

  it("a:sym 만 Symbol 이고 a:latin 이 다른 글꼴이면 영문자는 그대로(U+F0xx 만 바꾼다)", async () => {
    assert.equal(await markdown(await one(run("a  b", '<a:latin typeface="Arial"/><a:sym typeface="Symbol"/>'))), "a α b")
  })

  it("a:latin 이 Symbol 이면 U+F0xx 와 영문자를 함께 바꾼다: 첨자·링크 안에서도", async () => {
    const sup = `<a:r><a:rPr baseline="30000">${SYMBOL}</a:rPr><a:t>a</a:t></a:r>`
    assert.equal(await markdown(await one(run("", SYMBOL) + run(" 2 x", ARIAL) + sup)), "± 2 x<sup>α</sup>")
  })

  it("바뀐 글자도 마크다운 이스케이프를 거친다: Symbol 의 $ 자리는 ∃ 라 \\$ 로 내지 않는다", async () => {
    assert.equal(await markdown(await one(run("$", SYMBOL) + run(" 5$", ARIAL))), "∃ 5\\$")
  })
})
