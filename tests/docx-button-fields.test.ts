/** DOCX 단추 필드(MACROBUTTON·GOTOBUTTON): 표시부 없이 지시부의 둘째 인수가 화면 글이다(ECMA-376 1부 §17.16.5.34·§17.16.5.23) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { budget } from "./time-budget.js"
import { P, R, WPART, docx } from "./review63k-ooxml-fixtures.js"

const chr = (type: string, rPr = "") => `<w:r>${rPr}<w:fldChar w:fldCharType="${type}"/></w:r>`
const code = (t: string, rPr = "") => `<w:r>${rPr}<w:instrText xml:space="preserve">${t}</w:instrText></w:r>`
const bare = (instr: string) => chr("begin") + instr + chr("end")
const field = (instr: string, shown: string) => chr("begin") + code(instr) + chr("separate") + R(shown) + chr("end")
const HIDE = "<w:rPr><w:vanish/></w:rPr>"
/** 수식 편집기가 넣는 번호: 괄호와 점은 지시부 글, 숫자는 겹친 SEQ 필드 */
const number = (...parts: string[]) => bare(code(" MACROBUTTON MTPlaceRef \\* MERGEFORMAT ") + bare(code(" SEQ MTEqn \\h \\* MERGEFORMAT ")) + parts.join(""))

async function line(inner: string): Promise<string> {
  const r = await parse(await docx(P(inner)))
  assert.ok(r.success)
  return r.markdown.trim()
}

describe("DOCX 단추 필드의 글", () => {
  it("수식 번호의 괄호와 점을 낸다: (2.1) 이 21 이 되지 않는다", async () => {
    const n = number(code("("), field(" SEQ MTSec \\c \\* Arabic ", "2"), code("."), field(" SEQ MTEqn \\c \\* Arabic ", "1"), code(")"))
    assert.equal(await line(R("산식 ") + n), "산식 (2.1)")
    assert.equal(await line(n + R(" 에서 ") + number(code("("), field(" SEQ MTEqn \\c ", "12"), code(")"))), "(2.1) 에서 (12)")
  })

  it("지시부가 실행 여럿으로 나뉘어도 같다", async () => {
    assert.equal(await line(bare(code(" MACRO") + code("BUTTON MTPlace") + code("Ref \\* MERGE") + code("FORMAT (") + field(" SEQ MTEqn \\c ", "3") + code(")"))), "(3)")
  })

  it("눌러서 고치는 자리의 글과 식 참조의 글", async () => {
    assert.equal(await line(bare(code(" MACROBUTTON  NoMacro [이름을 누르고 입력] ")) + R(" 귀하")), "[이름을 누르고 입력] 귀하")
    assert.equal(await line(R("식 ") + bare(code(` GOTOBUTTON "식 번호" 세 번째 식 `)) + R("을 본다")), "식 세 번째 식을 본다")
    assert.equal(await line(R("식 ") + bare(code(" GOTOBUTTON ZEqnNum1 \\* MERGEFORMAT ") + field(" REF ZEqnNum1 ", "(3.12)")) + R(" 참고")), "식 (3.12) 참고")
    assert.equal(await line(R("수신: ") + `<w:fldSimple w:instr=" MACROBUTTON NoMacro [기관 이름] "/>`), "수신: [기관 이름]")
  })

  it("글의 $ 와 태그 모양 글자는 본문 글처럼 이스케이프한다", async () => {
    assert.equal(await line(bare(code(" MACROBUTTON NoMacro $10 &lt;sub&gt; "))), await line(R("$10 &lt;sub&gt;")))
  })

  it("숨긴 필드(수식 편집기의 장 표시)와 단추 글이 없는 필드는 아무것도 내지 않는다", async () => {
    const chapter = chr("begin", HIDE) + code(" MACROBUTTON MTEditEquationSection2 Equation Chapter 1 Section 1 ", HIDE) + chr("end", HIDE)
    assert.equal(await line(chapter + R("서론")), "서론")
    assert.equal(await line(bare(code(" MACROBUTTON NoMacro ")) + R("글")), "글")
  })

  it("단추가 아닌 필드의 지시부는 종전처럼 내지 않는다", async () => {
    assert.equal(await line(bare(code(" SEQ 표 \\h ")) + bare(code(" XE \"색인\" ")) + R("글")), "글")
  })

  it("단추 글이 든 문단의 메모는 그 문단과 자리를 찾는다", async () => {
    const body = P(R("앞 문단")) + P(number(code("("), field(" SEQ MTEqn \\c ", "7"), code(")")) + R(" 뒤 ") + `<w:commentRangeStart w:id="0"/>` + R("붙은 글") + `<w:commentRangeEnd w:id="0"/>`)
    const r = await parse(await docx(body, "", { "word/comments.xml": WPART("comments", `<w:comment w:id="0">${P(R("메모"))}</w:comment>`) }))
    assert.ok(r.success)
    const memo = r.memos![0]
    assert.equal(memo.paragraph, "(7) 뒤 붙은 글")
    assert.equal(memo.paragraph.slice(memo.offset), "붙은 글")
    assert.equal(memo.blockIndex, 1)
  })

  it("겹친 필드와 조각이 많아도 입력에 비례한다", async () => {
    const t0 = performance.now()
    const r = await line(bare(code(" MACROBUTTON X ") + (code("(") + field(" SEQ a ", "1") + code(" \\* MERGEFORMAT ")).repeat(10_000)))
    assert.equal(r.length, 29_999)
    assert.ok(performance.now() - t0 < budget(3_000))
  })
})
