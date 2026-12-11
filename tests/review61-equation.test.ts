/**
 * 61차 리뷰: 한컴 수식 → LaTeX (HWPX·HWP5·HWP3·렌더 공용 hwpEquationToLatex).
 * - 소문자 cdots·leq·bullet·smallprod: 정본 표에 대문자로만 있어 글자로 흘렀다. 한컴 PDF 는 기호로 그린다
 *   (시험지 4종의 cdots 를 대소문자 없이 센 수가 PDF "⋯" 수와 같다: 21·65·26·12, smallprod 2 ↔ "∏" 2)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { hwpEquationToLatex } from "../src/hwp5/equation.js"
import { markdownToHwpx, parse } from "../src/index.js"
import JSZip from "jszip"

const tex = (s: string) => hwpEquationToLatex(s).replace(/\s+/g, " ").trim()

async function mdOfEquation(script: string): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("MARKERTEXT"))
  let xml = await zip.file("Contents/section0.xml")!.async("string")
  const eq = `<hp:run charPrIDRef="0"><hp:equation id="1" version="Equation Version 60" baseLine="85" textColor="#000000" baseUnit="1000" lineMode="CHAR" font="HYhwpEQ">` +
    `<hp:sz width="1000" widthRelTo="ABSOLUTE" height="1000" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1"/><hp:script>${script}</hp:script></hp:equation></hp:run>`
  xml = xml.replace("<hp:t>MARKERTEXT</hp:t></hp:run></hp:p>", () => `</hp:run></hp:p><hp:p id="0" paraPrIDRef="0" styleIDRef="0">${eq}</hp:p>`)
  zip.file("Contents/section0.xml", xml)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  assert.ok(r.success)
  return r.markdown
}

describe("61차 수식: 대소문자를 가리지 않는 명령", () => {
  it("소문자 cdots·leq·bullet·smallprod 는 기호 명령", () => {
    assert.equal(tex("1,~2,~cdots,~n"), "1,~2,~ \\cdots ,~n")
    assert.equal(tex("a leq b"), "a \\leq b")
    assert.equal(tex("vec{a} bullet vec{b}"), "\\overrightarrow{ a } \\bullet \\overrightarrow{ b }")
    assert.equal(tex("{}_{2} smallprod _{3}"), "{ } _ { 2 } \\prod _ { 3 }")
  })

  it("붙여 쓴 소문자 명령도 뗀다(cdotscdots → ⋯⋯, leq6 → ≤ 6)", () => {
    assert.equal(tex("cdotscdots"), "\\cdots \\cdots")
    assert.equal(tex("x leq6"), "x \\leq 6")
  })

  it("대소문자가 뜻을 가르는 명령은 그대로(alpha·ALPHA, larrow·LARROW)", () => {
    assert.equal(tex("alpha ALPHA"), "\\alpha A")
    assert.equal(tex("larrow LARROW"), "\\leftarrow \\Leftarrow")
  })

  it("HWPX 수식도 같은 변환", async () => {
    const md = await mdOfEquation("a leq b,~cdots")
    assert.match(md, /\\leq/, md)
    assert.match(md, /\\cdots/, md)
  })
})

describe("61차 수식: 점 이름 OF", () => {
  it("of 예약어가 아니라 글자 OF (변환 표지가 새지 않는다)", async () => {
    assert.equal(tex("rm bar OF = 3"), "\\overline{ OF } = 3")
    assert.equal(tex("{bar{OF}}"), "\\overline{ OF }")
    assert.equal(tex("=rm bar OE +rm bar OF"), "= \\overline{ OE } + \\overline{ OF }")
    const md = await mdOfEquation("rm bar OF = 3")
    assert.doesNotMatch(md, /HULK/, md)
  })

  it("root 지수 묶음 바로 뒤의 OF 는 대소문자 없이 of", () => {
    assert.equal(tex("ROOT {3} OF {x}"), "\\sqrt[ 3 ]{ x }")
    assert.equal(tex("root 3 OF x"), "\\sqrt[ 3 ]{ x }")
    assert.equal(tex("root {root {2} OF {3}} OF {x}"), "\\sqrt[ \\sqrt[ 2 ]{ 3 }]{ x }")
  })
})
