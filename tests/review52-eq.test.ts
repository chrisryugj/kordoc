/**
 * 52차 리뷰 재현: 수식 스팬과 수식 변환.
 * - E4·E5·E7 수식 스팬이 마크다운 이스케이프를 건너뛰었다: HWPX·HWP5·DOCX 수식 글 `<img src=x onerror=alert(1)>` 가 `$<img …>$` 그대로
 *   (markdown-it html:true 에서 살아 있는 태그), 수식이 `a \` 로 끝나면 닫는 `$` 가 `\$` 로 읽혀 뒤 본문 글까지 수식 스팬이 되어 이스케이프되지 않았다
 * - E6 DOCX 수식 안 `$` 를 이스케이프하지 않아 "가격 $$100×3$ 끝"
 * - E1·E2 앞 연산자 사슬("sqrt " 1만 3천 번)이 호출 스택을 넘었고, HWP5 는 그 예외로 구역 하나가 통째로 빠졌다
 * - E3 수식 변환 뒤 단계(cases·bar·matrix·root)가 자리 수 × 글 길이였다("cases{a#b}" 13만 자 5.3초)
 * 입력은 모두 시험 안에서 합성한다. 시간 사례는 자식 프로세스(review52-child.ts)로 돌린다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import MarkdownIt from "markdown-it"
import { parse } from "../src/index.js"
import { mathSpan } from "../src/math-span.js"
import { escapeGfm } from "../src/table/builder.js"
import { hmlToLatex } from "../src/hwpx/equation.js"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import type { HwpRecord } from "../src/hwp5/record.js"
import { paraHeader, paraText, charShape, rec, ctrlHeader, type TextPart } from "./fixtures/hwp5-records.js"
import { packHwp5 } from "./review48-hwp5.js"
import { runCase } from "./review52.js"
import { budget } from "./time-budget.js"

const md = new MarkdownIt({ html: true })
/** markdown-it(html 켬)이 살아 있는 태그로 그리는가 */
const liveTag = (markdown: string) => /<(?:img|a|script|svg)\b/i.test(md.render(markdown))
const XSS = "<img src=x onerror=alert(1)>"
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

async function hwpx(body: string): Promise<Uint8Array> {
  const ns = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip", { compression: "STORE" })
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${ns}><hp:p id="0" paraPrIDRef="0" styleIDRef="0">` +
    `<hp:run charPrIDRef="0">${body}</hp:run></hp:p></hs:sec>`)
  return zip.generateAsync({ type: "uint8array" })
}
const hpT = (s: string) => `<hp:t>${xml(s)}</hp:t>`
const hpEq = (script: string) => `<hp:equation><hp:script>${xml(script)}</hp:script></hp:equation>`

async function docx(body: string): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ` +
    `xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>${body}</w:body></w:document>`)
  return zip.generateAsync({ type: "uint8array" })
}
const wT = (s: string) => `<w:r><w:t xml:space="preserve">${xml(s)}</w:t></w:r>`
const oMath = (s: string) => `<m:oMath><m:r><m:t>${xml(s)}</m:t></m:r></m:oMath>`

/** HWP5 문단: 글 조각과 수식 컨트롤(eqed) */
function hwp5Para(parts: TextPart[], scripts: string[]): HwpRecord[] {
  const ctrls = scripts.flatMap(s => {
    const script = Buffer.from(s, "utf16le")
    const eq = Buffer.alloc(6 + script.length)
    eq.writeUInt16LE(script.length / 2, 4)
    script.copy(eq, 6)
    return [ctrlHeader(1, "eqed", { tac: true }), rec(0x58, 2, eq)]
  })
  return [paraHeader(0), paraText(1, parts), charShape(1, [[0, 0]]), ...ctrls]
}

describe("mathSpan: 수식 스팬 감싸기 규칙", () => {
  it("$ 는 \\$ (앞 역슬래시가 짝수 개일 때만), display 는 $$", () => {
    assert.equal(mathSpan("x"), "$x$")
    assert.equal(mathSpan("x", true), "$$x$$")
    assert.equal(mathSpan("$100\\times 3"), "$\\$100\\times 3$")
    assert.equal(mathSpan("a\\$b"), "$a\\$b$") // 이미 이스케이프된 $ 는 그대로
    assert.equal(mathSpan("a\\\\$b"), "$a\\\\\\$b$") // \\ 는 LaTeX 줄바꿈, 뒤 $ 는 글자
    assert.equal(mathSpan(""), "")
  })

  it("끝 역슬래시가 홀수 개면 뒤에 빈칸, 짝수 개면 그대로", () => {
    assert.equal(mathSpan("a \\"), "$a \\ $")
    assert.equal(mathSpan("a \\\\"), "$a \\\\$")
  })

  it("HTML 을 여는 < 와 ]( 만 빈칸으로 끊는다(수식 렌더는 빈칸을 그리지 않는다)", () => {
    assert.equal(mathSpan(XSS), "$< img src=x onerror=alert(1)>$")
    assert.equal(mathSpan("0<a<1"), "$0< a<1$")
    assert.equal(mathSpan("</b><!--x--><?p"), "$< /b>< !--x-->< ?p$")
    assert.equal(mathSpan("x>0"), "$x>0$")
    assert.equal(mathSpan("a < b,~1<2"), "$a < b,~1<2$")
    assert.equal(mathSpan("[a](javascript:alert(1))"), "$[a] (javascript:alert(1))$")
    // 두 번 걸어도 같다
    assert.equal(mathSpan(mathSpan(XSS).slice(1, -1)), mathSpan(XSS))
  })
})

describe("E4·E5 HWPX 수식 스팬 이스케이프", () => {
  it("수식 글 <img onerror> 는 태그가 되지 않는다", async () => {
    const r = await parse(await hwpx(hpT("앞 ") + hpEq(XSS) + hpT(" 뒤")))
    assert.ok(r.success)
    assert.equal(r.markdown, "앞 $< img src=x onerror=alert(1)>$ 뒤")
    assert.equal(liveTag(r.markdown), false, md.render(r.markdown))
  })

  it("역슬래시로 끝나는 수식 뒤 본문 글은 수식 스팬에 들어가지 않고 이스케이프된다", async () => {
    const r = await parse(await hwpx(hpT("앞 ") + hpEq("a \\") + hpT(` ${XSS} `) + hpEq("b") + hpT(" 끝")))
    assert.ok(r.success)
    assert.equal(r.markdown, "앞 $a \\ $ \\<img src=x onerror=alert(1)> $b$ 끝")
    assert.equal(liveTag(r.markdown), false, md.render(r.markdown))
  })
})

describe("E4 HWP5 수식 스팬 이스케이프", () => {
  it("수식 글 <img onerror> 는 태그가 되지 않는다", () => {
    const r = parseHwp5Document(packHwp5([hwp5Para(["앞 ", { ctrl: "eqed" }, " 뒤"], [XSS])], { compressed: true }))
    assert.ok(r.markdown.includes("$< img src=x onerror=alert(1)>$"), r.markdown)
    assert.equal(liveTag(r.markdown), false, md.render(r.markdown))
  })
})

describe("E6·E7 DOCX 수식 스팬 이스케이프", () => {
  it("OMML 글 <img onerror> 는 태그가 되지 않는다(인라인·별행)", async () => {
    const r = await parse(await docx(`<w:p>${wT("앞 ")}${oMath(XSS)}${wT(" 뒤")}</w:p><w:p><m:oMathPara>${oMath(XSS)}</m:oMathPara></w:p>`))
    assert.ok(r.success)
    assert.ok(r.markdown.includes("$< img src=x onerror=alert(1)>$") && r.markdown.includes("$$< img src=x onerror=alert(1)>$$"), r.markdown)
    assert.equal(liveTag(r.markdown), false, md.render(r.markdown))
  })

  it("수식 안 $ 는 \\$ (스팬이 $$ 로 열리지 않는다)", async () => {
    const r = await parse(await docx(`<w:p>${wT("가격 ")}${oMath("$100×3")}${wT(" 끝")}</w:p>`))
    assert.ok(r.success)
    assert.equal(r.markdown, "가격 $\\$100×3$ 끝")
  })
})

describe("escapeGfm 수식 스팬 방어", () => {
  it("앞 글의 역슬래시가 여는 $ 를 먹어 짝이 어긋나도 그 사이 본문은 태그가 되지 않는다", () => {
    const out = escapeGfm(`C:\\$x$ ${XSS} $y$`)
    assert.equal(liveTag(out), false, md.render(out))
  })

  it("파서가 낸 스팬은 그대로", () => {
    assert.equal(escapeGfm("x $0< a<1$ y $$a\\$b$$"), "x $0< a<1$ y $$a\\$b$$")
  })
})

describe("E1·E2 앞 연산자 사슬", () => {
  it("\"sqrt \" 1만 3천 번(65KB)이 호출 스택을 넘지 않고 같은 꼴로 바뀐다", () => {
    const r = runCase("sqrt-chain")
    assert.ok(r.ms < budget(3000), JSON.stringify(r))
    assert.equal(r.len, "\\sqrt { ".length * 13_000 + 1 + " }".length * 13_000)
    assert.equal(hmlToLatex("sqrt sqrt sqrt x"), "\\sqrt { \\sqrt { \\sqrt { x } } }")
  })

  it("HWP5 경로도", () => {
    const r = runCase("sqrt-chain-hwp5")
    assert.ok(r.ms < budget(3000), JSON.stringify(r))
  })

  it("bar·root 사슬 2만 4천 번도 1초 남짓", () => {
    for (const name of ["bar-chain", "root-chain"]) {
      const r = runCase(name)
      assert.ok(r.ms < budget(3000), `${name} ${JSON.stringify(r)}`)
    }
  })

  it("HWP5 수식 컨트롤의 긴 사슬이 구역을 통째로 빠뜨리지 않는다", () => {
    const r = parseHwp5Document(packHwp5([hwp5Para(["앞글 ", { ctrl: "eqed" }, " 뒷글"], ["sqrt ".repeat(13_000) + "x"])], { compressed: true }))
    assert.ok(r.markdown.includes("앞글") && r.markdown.includes("뒷글"), r.markdown.slice(0, 200))
    assert.ok(r.markdown.includes("$\\sqrt { \\sqrt {"))
  })
})

describe("E3 수식 변환 뒤 단계 한 번 훑기", () => {
  const unit = (s: string) => hmlToLatex(s).length
  const cases: [string, string, number][] = [
    ["cases-130k", "cases{a#b} ", 12_000],
    ["cases-260k", "cases{a#b} ", 24_000],
    ["bar-130k", "bar{a} ", 19_000],
    ["matrix-130k", "matrix{a#b} ", 11_000],
    ["root-130k", "root {x} ", 15_000],
  ]
  for (const [name, piece, n] of cases) {
    it(`${name}: "${piece.trim()}" ${n}번이 3초 안, 결과는 한 조각 결과를 이은 것`, () => {
      const r = runCase(name)
      assert.ok(r.ms < budget(3000), JSON.stringify(r))
      assert.equal(r.len, unit(piece) * n + (n - 1))
    })
  }

  it("rootof·겹친 cases·겹친 묶음마다 over(26만 자)도 3초 안", () => {
    for (const name of ["rootof-130k", "nested-cases", "nested-over"]) {
      const r = runCase(name)
      assert.ok(r.ms < budget(3000), `${name} ${JSON.stringify(r)}`)
    }
  })

  it("결과는 종전과 같다(작은 입력)", () => {
    assert.equal(hmlToLatex("{bar{AB}} over {t}"), "\\frac{ \\overline{ AB } } { t }")
    assert.equal(hmlToLatex("cases{a#b} cases{c#d}"), "\\begin{cases} a \\\\ b \\end{cases} \\begin{cases} c \\\\ d \\end{cases}")
    assert.equal(hmlToLatex("root {2} of {x}"), "\\sqrt[ 2 ]{ x }")
    assert.equal(hmlToLatex("OVERBRACE {a} {b}"), "\\overbrace{ a }^{ b }")
  })
})
