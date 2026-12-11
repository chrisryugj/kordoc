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

  it("root 지수 묶음 바로 뒤의 OF 는 대소문자 없이 of(회귀 막이)", () => {
    assert.equal(tex("ROOT {3} OF {x}"), "\\sqrt[ 3 ]{ x }")
    assert.equal(tex("root 3 OF x"), "\\sqrt[ 3 ]{ x }")
    assert.equal(tex("root {root {2} OF {3}} OF {x}"), "\\sqrt[ \\sqrt[ 2 ]{ 3 }]{ x }")
  })
})

// 근거: 3-11월 실전 통합 2022 한컴 PDF — "LEQm LEQ" 가 "≤ m ≤"(m 한 글자 폭), "RMN" 이 로만체 "N"(4곳), "BARX" 가 막대 X 한 글자,
// "tanx"·"sinx"·"cosx" 가 로만체 함수 이름 + x 한 글자, "x^2 overa^2 + y^2 overb^2" 가 분수로 쌓임
describe("61차 수식: 명령 머리에 붙은 변수", () => {
  it("LEQm·leqb·RMN·BARX·tanx·overa 는 명령과 변수로", () => {
    assert.equal(tex("746.1 LEQm LEQ 755.9"), "746.1 \\leq m \\leq 755.9")
    assert.equal(tex("a leq m leqb"), "a \\leq m \\leq b")
    assert.equal(tex("RMN LEFT ( m,~ sigma RIGHT )"), "N \\left ( m,~ \\sigma \\right )")
    assert.equal(tex("BARX =751"), "\\overline{ X } =751")
    assert.equal(tex("sec ^{2} x+tanx"), "\\sec ^ { 2 } x+ \\tan x")
    assert.equal(tex("x^2 overa ^2 + y^2 overb ^2 =1"), "\\frac{ x ^ { 2 } } { a ^ { 2 } } + \\frac{ y ^ { 2 } } { b ^ { 2 } } =1")
    assert.equal(tex("dy overdx"), "\\frac{ dy } { dx }")
  })

  it("숫자 앞 대문자 구조 예약어도 뗀다: { ROOT7} over { 4} → √7/4", () => {
    assert.equal(tex("{ ROOT7} over { 4}"), "\\frac{ \\sqrt{ 7 } } { 4 }")
  })

  it("over 앞뒤 항목에 붙은 괄호는 따로 — \\left 뒤에 \\frac 이 오지 않는다", () => {
    assert.equal(tex("LEFT (x overy RIGHT )"), "\\left ( \\frac{ x } { y } \\right )")
    assert.equal(tex("a over (x+1)"), "\\frac{ a } { (x+1) }")
  })

  it("확인하지 못한 머리는 종전대로: lnx·lnt·pix·itm, 쌍곡 함수 cosh 는 떼지 않는다", () => {
    assert.equal(tex("lnx"), "lnx")
    assert.equal(tex("f(lnt)"), "f(lnt)")
    assert.equal(tex("sin pix"), "\\sin pix")
    assert.equal(tex("itm"), "itm")
    assert.equal(tex("cosh x"), "cosh x")
    assert.equal(tex("overline"), "overline")
  })

  it("HWPX 수식도 같은 변환", async () => {
    const md = await mdOfEquation("746.1 LEQm LEQ 755.9")
    assert.doesNotMatch(md, /LEQm/, md)
  })
})

describe("61차 수식: 짝 없는 \\left·\\right", () => {
  const pairs = (o: string) => [(o.match(/\\left(?![a-z])/g) ?? []).length, (o.match(/\\right(?![a-z])/g) ?? []).length]
  it("짝 없는 소문자 left·대문자 LEFT·RIGHT 는 괄호 글자만 남긴다", () => {
    assert.equal(tex("left(2,~6)"), "(2,~6)")
    assert.equal(tex("= left(1,~2) + left( t,~0)"), "= (1,~2) + ( t,~0)")
    assert.equal(tex("0 < alpha < 1 over 2 RIGHT )"), "0 < \\alpha < \\frac{ 1 } { 2 } )")
  })

  it("다른 중괄호 깊이의 \\left·\\right 는 짝이 아니다, 짝 없는 빈 구분 기호 \".\" 도 뺀다", () => {
    const a = tex("- left(`{BOX{-2}`right)}")
    assert.deepEqual(pairs(a), [0, 0], a)
    const b = tex("rm P LEFT ( it A RIGHT ) = {rm P LEFT ( it B RIGHT )} RIGHT .")
    assert.deepEqual(pairs(b), [2, 2], b)
    assert.doesNotMatch(b, /\.\s*$/, b)
  })

  it("짝 맞는 \\left·\\right 는 그대로 (회귀 막이)", () => {
    assert.equal(tex("LEFT ( x RIGHT ) + left{ a right."), "\\left ( x \\right ) + \\left \\{ a \\right .")
  })
})

describe("61차 수식: 왼쪽 첨자 LSUB·LSUP", () => {
  it("앞 항목의 왼쪽 아래·위 첨자 {}_{n}X 꼴 (₃P₂·₃C₁)", () => {
    assert.equal(tex("P LSUB {3} _{2}"), "{ } _ { 3 } P _ { 2 }")
    assert.equal(tex("rm C LSUB {3} _{1} TIMES 3"), "{ } _ { 3 } C _ { 1 } \\times 3")
    assert.equal(tex("rm {C_1} LSUB {3}"), "{ } _ { 3 } { C _ { 1 } }")
    assert.equal(tex("X LSUP 14 LSUB 6"), "{ } ^ { 14 } { } _ { 6 } X")
  })

  it("앞 항목이 닫는 괄호·빈 묶음이어도 예약어째 남지 않는다", () => {
    assert.equal(tex("(S _{1} -a ) LSUB {1}"), "(S _ { 1 } -a { } _ { 1 } )")
    assert.equal(tex("-a {} LSUB {1}"), "-a { } _ { 1 } { }")
  })

  it("HWPX 수식도 같은 변환", async () => {
    const md = await mdOfEquation("P LSUB {3} _{2}")
    assert.doesNotMatch(md, /LSUB/, md)
  })
})
