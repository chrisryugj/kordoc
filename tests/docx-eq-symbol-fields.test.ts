/** DOCX EQ(ECMA-376 4부 §14.10.4.6)·SYMBOL(1부 §17.16.5.61) 필드: 결과를 저장하지 않고 화면에서 셈하는 필드 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { budget } from "./time-budget.js"
import { P, R, WPART, docx } from "./review63k-ooxml-fixtures.js"

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;")
const field = (instr: string, rPr = "") =>
  `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rPr}<w:instrText xml:space="preserve">${esc(instr)}</w:instrText></w:r><w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`

async function line(inner: string): Promise<string> {
  const r = await parse(await docx(P(inner)))
  assert.ok(r.success)
  return r.markdown.trim()
}
const eq = (code: string) => line(field(code))

describe("DOCX EQ 필드", () => {
  it("Word 원 문자: 원 안 글은 원 문자로, 없는 글자와 네모·세모는 안의 글만", async () => {
    assert.equal(await line(field("eq \\o\\ac(○,1)") + R(" 신청서 ") + field("eq \\o\\ac(○,21)") + R(" 동의서")), "① 신청서 ㉑ 동의서")
    assert.equal(await line(field("eq \\o\\ac(○,가)") + field("eq \\o\\ac(○,a)") + field("eq \\o\\ac(○,印)")), "㉮ⓐ㊞")
    assert.equal(await line(field("eq \\o\\ac(○,정)") + field("eq \\o\\ac(□,감)") + field("eq \\o\\ac(△,3)")), "정감3")
  })

  it("옛 윗주는 본 글만(w:ruby 와 같다), 두 줄로 겹친 글자는 모두 낸다", async () => {
    assert.equal(await line(field(`EQ \\* jc2 \\* "Font:바탕" \\* hps10 \\o\\ad(\\s\\up 9(한자),漢字)`) + R("를 쓴다")), "漢字를 쓴다")
    assert.equal(await eq("eq \\o(\\s\\up 5(가나),\\s\\do 2(다라))"), "가나다라")
  })

  it("분수·근호·적분·배열은 수식으로 낸다(명세 예제)", async () => {
    assert.equal(await eq("EQ \\f ( 7, 64 )"), "$\\frac{7}{64}$")
    assert.equal(await eq("EQ \\r ( 2 )"), "$\\sqrt{2}$")
    assert.equal(await eq("EQ \\b \\bc \\| ( \\r(3, a + b) )"), "$\\left| \\sqrt[3]{a + b} \\right|$")
    assert.equal(await eq("EQ \\i \\su \\in ( 0, 10, x )"), "$\\sum_{0}^{10}{x}$")
    assert.equal(await eq("EQ \\i ( 0, ∞, x )"), "$\\int_{0}^{∞}{x}$")
    assert.equal(await eq("EQ \\a \\co 2 \\ac \\hs 10 ( 1000, 20, A, Sunday )"), "$\\begin{matrix} 1000 & 20 \\\\ A & Sunday \\end{matrix}$")
  })

  it("괄호·목록·첨자·테두리는 글로 낸다(명세 예제)", async () => {
    assert.equal(await eq("EQ \\b \\lc \\[ \\rc \\) (\\l (0, 10))"), "[0, 10)")
    assert.equal(await line(R("a") + field("EQ \\s \\up (2)") + R(" + b") + field("EQ \\s \\do (2)")), "a<sup>2</sup> + b<sub>2</sub>")
    assert.equal(await line(R("a ") + field("EQ \\x (+)") + R(" b")), "a + b")
    assert.equal(await line(R("xx") + field("EQ \\d \\fo 20 ()") + R("yy")), "xxyy")
  })

  it("쌍반점 구분, 이스케이프한 쉼표·괄호, 인수 안의 짝 맞는 괄호", async () => {
    assert.equal(await eq("EQ \\f(a;b)"), "$\\frac{a}{b}$")
    assert.equal(await eq("EQ \\f(1\\,000,f(x,y))"), "$\\frac{1,000}{f(x,y)}$")
    assert.equal(await eq("EQ \\b(\\(가)"), "((가)")
    assert.equal(await eq("EQ \\f(\\f(1;2);3)"), "$\\frac{\\frac{1}{2}}{3}$")
    assert.equal(await eq("EQ \\f(\\f(1;2),3)"), "$\\frac{\\frac{1}{2}}{3}$")
  })

  it("읽지 못하는 식과 숨긴 필드는 종전처럼 내지 않는다", async () => {
    for (const bad of ["EQ \\q(1)", "EQ \\f(1,2", "EQ \\f", "EQUATION 1", `EQ ${"\\f(1,".repeat(40)}1${")".repeat(40)}`, `EQ \\f(1,${"2".repeat(5_000)})`]) assert.equal(await line(field(bad) + R("글")), "글", bad.slice(0, 20))
    assert.equal(await line(field("EQ \\f(1,2)", "<w:rPr><w:vanish/></w:rPr>") + R("글")), "글")
  })

  it("단순 필드(w:fldSimple)로 적어도 같다", async () => {
    assert.equal(await line(`<w:fldSimple w:instr=" EQ \\o\\ac(○,3) "/>` + R(" 항목") + `<w:fldSimple w:instr=" SYMBOL 176 "/>`), "③ 항목°")
  })
})

describe("DOCX SYMBOL 필드", () => {
  it("명세 예제: 10진수·16진수·ANSI·유니코드·Symbol·Wingdings", async () => {
    assert.equal(await line(["SYMBOL 65", "SYMBOL 66 \\a", "SYMBOL 67 \\u", "SYMBOL 0x20ac \\u", "SYMBOL 68", "SYMBOL 68 \\f Symbol"].map(s => field(s)).join("")), "ABC€DΔ")
    assert.equal(await line(field(`SYMBOL 254 \\f "Wingdings" \\s 11`) + R(" 동의 ") + field(`SYMBOL 168 \\f "Wingdings" \\s 11`) + R(" 동의 안 함")), "☑ 동의 ◻ 동의 안 함")
  })

  it("글꼴을 적지 않으면 그 실행의 글꼴, \\u 없는 0x80~0x9F 는 ANSI, \\j 는 Windows-31J", async () => {
    assert.equal(await line(field("SYMBOL 252", `<w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings"/></w:rPr>`)), "✔")
    assert.equal(await line(R("10") + field("SYMBOL 150") + R("20")), "10–20")
    assert.equal(await line(field("SYMBOL 0x82a0 \\j")), "あ")
  })

  it("없는 글자·꼴이 아닌 지시부는 내지 않는다", async () => {
    for (const bad of ["SYMBOL", "SYMBOL 가", "SYMBOL 9999999", "SYMBOL 65x", "SYMBOL 74 \\f Webdings"]) assert.equal(await line(field(bad) + R("글")), "글", bad)
  })
})

it("EQ 글이 든 문단의 메모는 그 문단과 자리를 찾고, 필드가 많아도 입력에 비례한다", async () => {
  const body = P(field("eq \\o\\ac(○,1)") + R(" 앞 ") + `<w:commentRangeStart w:id="0"/>` + R("붙은 글") + `<w:commentRangeEnd w:id="0"/>`)
  const r = await parse(await docx(body, "", { "word/comments.xml": WPART("comments", `<w:comment w:id="0">${P(R("메모"))}</w:comment>`) }))
  assert.ok(r.success)
  assert.equal(r.memos![0].paragraph, "① 앞 붙은 글")
  assert.equal(r.memos![0].offset, 4)
  assert.equal(r.memos![0].blockIndex, 0)
  const t0 = performance.now()
  assert.equal((await line(field("EQ \\f(1,2)").repeat(5_000))).length, 13 * 5_000)
  // 겹친 \o 는 겹마다 인수 글을 다시 풀면 겹 수의 지수로 는다
  const deep = `EQ ${"\\o(○,".repeat(15)}1\\f(1,2)${")".repeat(15)}`
  assert.equal(await line(field(deep).repeat(200)), "$1\\frac{1}{2}$".repeat(200))
  // 쌍반점으로 나눈 식도 겹마다 두 번 읽지 않는다
  const semicolons = `EQ ${"\\f(".repeat(15)}1;2${"가".repeat(3_800)}${")".repeat(15)}`
  assert.ok((await line(field(semicolons).repeat(50))).length > 50 * 3_800)
  assert.ok(performance.now() - t0 < budget(3_000))
})
