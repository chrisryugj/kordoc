import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { DOMParser } from "../src/xml/dom.js"
import { mathmlToLatex } from "../src/shared/mathml.js"

const NS = "urn:oasis:names:tc:opendocument:xmlns:"
const ns = `xmlns:o="${NS}office:1.0" xmlns:t="${NS}text:1.0" xmlns:g="${NS}table:1.0" xmlns:d="${NS}drawing:1.0" xmlns:l="http://www.w3.org/1999/xlink"`
const MML = "http://www.w3.org/1998/Math/MathML"

const math = (body: string, display?: "block") => `<math xmlns="${MML}"${display ? ` display="${display}"` : ""}>${body}</math>`
const latex = (body: string) => mathmlToLatex(new DOMParser().parseFromString(math(body), "text/xml").documentElement!).latex
const frame = (n: number) => `<d:frame><d:object l:href="./Formula-${n}/"/></d:frame>`

async function archive(body: string, parts: Record<string, string>): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${ns} o:version="1.3"><o:body><o:text>${body}</o:text></o:body></o:document-content>`)
  for (const [name, data] of Object.entries(parts)) zip.file(name, data)
  return zip.generateAsync({ type: "arraybuffer" })
}

async function ok(file: ArrayBuffer, options?: Parameters<typeof parse>[1]) {
  const parsed = await parse(file, options)
  if (!parsed.success) assert.fail(parsed.error)
  return parsed
}

describe("MathML → LaTeX", () => {
  it("분수·근호·첨자·큰 연산자·함수 이름", () => {
    assert.equal(latex(`<mrow><msup><mi>x</mi><mn>2</mn></msup><mo>+</mo><mfrac><mi>a</mi><mrow><mi>b</mi><mo>+</mo><mn>1</mn></mrow></mfrac></mrow>`), "x^2+\\frac{a}{b+1}")
    assert.equal(latex(`<msqrt><msubsup><mi>x</mi><mn>1</mn><mn>2</mn></msubsup></msqrt><mroot><mi>a</mi><mn>3</mn></mroot>`), "\\sqrt{x_1^2}\\sqrt[3]{a}")
    assert.equal(latex(`<munderover><mo>∑</mo><mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover><msub><mi>a</mi><mi>i</mi></msub>`), "\\sum_{i=1}^na_i")
    assert.equal(latex(`<munder><mi>lim</mi><mrow><mi>n</mi><mo>→</mo><mi>∞</mi></mrow></munder>`), "\\lim_{n→∞}")
    // 보이지 않는 함수 적용 글자(U+2061)는 빼고, 명령 뒤 영문자는 띄운다
    assert.equal(latex(`<msup><mi>sin</mi><mn>2</mn></msup><mo>⁡</mo><mi>x</mi><mo>+</mo><mi>cos</mi><mi>y</mi>`), "\\sin^2x+\\cos y")
  })

  it("악센트·위아래 글·괄호·표·글 칸", () => {
    assert.equal(latex(`<mover accent="true"><mi>x</mi><mo>^</mo></mover><mover><mi>v</mi><mo>→</mo></mover><munder><mi>z</mi><mo>_</mo></munder>`), "\\hat{x}\\vec{v}\\underline{z}")
    assert.equal(latex(`<mover><mi>A</mi><mi>B</mi></mover>`), "\\overset{B}{A}")
    assert.equal(latex(`<mfenced open="{" close="}"><mi>a</mi><mi>b</mi></mfenced>`), "\\left\\{a,b\\right\\}")
    assert.equal(latex(`<mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>0</mn></mtd></mtr><mtr><mtd><mn>0</mn></mtd><mtd><mn>1</mn></mtd></mtr></mtable>`), "\\begin{matrix}1 & 0 \\\\ 0 & 1\\end{matrix}")
    assert.equal(latex(`<mtext>50% & {x}</mtext>`), "\\text{50\\% \\& \\{x\\}}")
  })

  it("semantics 는 표현 MathML 만 읽고 덧붙인 글(annotation)은 읽지 않는다", () => {
    assert.equal(latex(`<semantics><mi>x</mi><annotation encoding="StarMath 5.0">다른 글</annotation><annotation-xml encoding="MathML-Content"><ci>y</ci></annotation-xml></semantics>`), "x")
  })
})

describe("ODT 수식 개체", () => {
  it("문단 안 수식은 인라인 $…$, display 는 $$…$$ 로 문단 글에 넣는다", async () => {
    const file = await archive(`<t:p>앞 ${frame(0)} 뒤</t:p><t:p>${frame(1)}</t:p>`, {
      "Formula-0/content.xml": math(`<semantics><mrow><msup><mi>x</mi><mn>2</mn></msup></mrow><annotation>x^2</annotation></semantics>`),
      "Formula-1/content.xml": math(`<mfrac><mi>a</mi><mi>b</mi></mfrac>`, "block"),
    })
    const parsed = await ok(file)
    assert.deepEqual(parsed.blocks.map(b => b.text), ["앞 $x^2$ 뒤", "$$\\frac{a}{b}$$"])
    assert.equal(parsed.markdown, "앞 $x^2$ 뒤\n\n$$\\frac{a}{b}$$")
    assert.equal(parsed.warnings, undefined)
  })

  it("수식 글의 $·태그 모양 글자는 수식 스팬 규칙대로 막는다", async () => {
    const file = await archive(`<t:p>${frame(0)}</t:p>`, { "Formula-0/content.xml": math(`<mi>$</mi><mo>&lt;</mo><mi>b</mi>`) })
    const parsed = await ok(file)
    assert.equal(parsed.blocks[0].text, "$\\$< b$")
  })

  it("글상자 안·표 칸 안 수식, 수식 아닌 개체는 그대로 두고 같은 개체는 한 번 읽는다", async () => {
    const file = await archive(
      `<t:p><d:frame><d:text-box><t:p>상자 ${frame(0)}</t:p></d:text-box></d:frame></t:p>` +
      `<g:table><g:table-row><g:table-cell><t:p>${frame(0)}</t:p></g:table-cell></g:table-row></g:table>` +
      `<t:p>개체 <d:frame><d:object l:href="./Object 9"/></d:frame>끝</t:p>`,
      { "Formula-0/content.xml": math(`<mi>y</mi>`), "Object 9/content.xml": `<o:document-content ${ns}><o:body/></o:document-content>` },
    )
    const parsed = await ok(file)
    assert.equal(parsed.blocks[0].text, "상자 $y$")
    assert.equal(parsed.blocks[1].table!.cells[0][0].text, "$y$")
    assert.equal(parsed.blocks[2].text, "개체 끝")
  })

  it("너무 깊게 겹친 수식은 안쪽을 버리고 한 번 알린다", async () => {
    const deep = "<mrow>".repeat(300) + "<mi>z</mi>" + "</mrow>".repeat(300)
    const parsed = await ok(await archive(`<t:p>앞${frame(0)}</t:p>`, { "Formula-0/content.xml": math(`<mi>a</mi>${deep}`) }))
    assert.equal(parsed.blocks[0].text, "앞$a$")
    assert.equal(parsed.warnings?.filter(w => w.code === "PARTIAL_PARSE" && w.message.includes("Formula-0")).length, 1)
  })

  it("display=\"block\" 이어도 앞뒤에 글이 있으면 인라인 $…$ 로 낸다 (LibreOffice 는 글 모드가 아닌 수식에 늘 display=\"block\" 을 단다)", async () => {
    const lo = (n: number) => `<d:frame><d:object l:href="./Object ${n}"/><d:image l:href="./ObjectReplacements/Object ${n}"/></d:frame>`
    const file = await archive(`<t:p>넓이는 ${lo(1)} 이고 ${lo(2)}<t:span>다.</t:span></t:p><t:p> ${lo(3)} </t:p>`, {
      "Object 1/content.xml": math(`<semantics><mrow><mi>π</mi><msup><mi>r</mi><mn>2</mn></msup></mrow><annotation encoding="StarMath 5.0">%pi r^2</annotation></semantics>`, "block"),
      "Object 2/content.xml": math(`<mi>x</mi>`, "block"),
      "Object 3/content.xml": math(`<mfrac><mi>a</mi><mi>b</mi></mfrac>`, "block"),
    })
    const parsed = await ok(file)
    assert.deepEqual(parsed.blocks.map(b => b.text), ["넓이는 $πr^2$ 이고 $x$다.", "$$\\frac{a}{b}$$"])
  })

  it("mo 로 쓴 lim·max 같은 함수 이름도 명령으로 낸다 (MathML 연산자 사전의 접두 연산자)", () => {
    assert.equal(latex(`<munder><mo>lim</mo><mrow><mi>n</mi><mo>→</mo><mi>∞</mi></mrow></munder><msub><mi>a</mi><mi>n</mi></msub>`), "\\lim_{n→∞}a_n")
    assert.equal(latex(`<munder><mo movablelimits="true">max</mo><mi>i</mi></munder><msub><mi>x</mi><mi>i</mi></msub>`), "\\max_ix_i")
  })

  it("charts 를 켜도 수식 개체는 수식이다", async () => {
    const parsed = await ok(await archive(`<t:p>${frame(0)}</t:p>`, { "Formula-0/content.xml": math(`<mn>1</mn>`) }), { charts: true })
    assert.equal(parsed.blocks[0].text, "$1$")
  })
})
