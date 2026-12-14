/** 65회차: .ppt 글이 빠지거나 값이 바뀌던 것 (워드아트·첨자·쪽 번호 자리·글 양식) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { BODY, box, bullet, cat, cf, deck, fopt, NOTES, OTHER, outlineRef, pf, placeholder, pp9Tags, prop9, rec, shape, style, text, textBox, TITLE, u16, u32, u8, utf16 } from "./review65-ppt-build.js"

async function read(file: ArrayBuffer, options?: Parameters<typeof parse>[1]) {
  const r = await parse(file, options)
  assert.ok(r.success, r.success ? "" : r.error)
  return r
}

describe("PPT 워드아트 (gtextUNICODE)", () => {
  it("글상자가 없는 워드아트의 글을 문단으로: 줄마다 문단, 글머리 없음, 글상자가 있으면 글상자 글만", async () => {
    const wordArt = (s: string) => fopt([0x0004, 0], [0x00c0, utf16(s + "\0")], [0x00c5, utf16("돋움\0")])
    const r = await read(deck([{ shapes: [
      shape({ fopt: wordArt("2026년 예산\r\n설명회 $5") }),
      textBox("일시: 12월 20일"),
      shape({ fopt: wordArt(" ") }),
      shape({ fopt: wordArt("옛 글"), box: text(OTHER, "새 글") }),
    ] }]))
    assert.equal(r.markdown, "2026년 예산\n\n설명회 \\$5\n\n일시: 12월 20일\n\n새 글")
    assert.deepEqual(r.blocks.map(b => b.type), ["paragraph", "paragraph", "paragraph", "paragraph"])
    assert.equal(r.warnings, undefined)
  })
})

/** 글자 run 표지: 기준선 위치(position, %). 앞 필드(글꼴 모양·크기·색)를 건너뛰어 읽는지도 본다 */
const raised = (position: number) => cat(u32(0x0e0001), u16(0x1, 18), u32(0xfe000000), u16(position))

describe("PPT 위·아래첨자 (TextCFException.position)", () => {
  const s = "세균 수 104 CFU/m2\r물 H2O 5001)억원"
  const at = (t: string) => s.indexOf(t)
  const runs = style(pf(s.length + 1),
    cf(at("4 CFU")), cf(1, raised(30)), cf(at("2\r") - at("4 CFU") - 1), cf(2, raised(30)), // 문단 끝(CR)까지 덮은 run
    cf(at("2O") - at("2\r") - 2), cf(1, raised(-25)), cf(at("1)억") - at("2O") - 1, raised(0)), cf(2, raised(30)), cf(3))
  const file = () => deck([{
    list: text(TITLE, "면적 102 제목", style(pf(10), cf(5), cf(1, raised(30)), cf(4))),
    shapes: [shape({ box: outlineRef(0) }), textBox(s, runs)],
  }])

  it("위로 올린 글자는 <sup>, 내린 글자는 <sub>: 본문·제목 모두, 펴면 10⁴ 이 104 로 값이 바뀐다", async () => {
    const r = await read(file())
    assert.equal(r.markdown, "## 면적 10<sup>2</sup> 제목\n\n세균 수 10<sup>4</sup> CFU/m<sup>2</sup>\n\n물 H<sub>2</sub>O 500<sup>1)</sup>억원")
  })
  it("scriptTags: false 면 평문, plain 이면 ^·_ 로", async () => {
    assert.equal((await read(file(), { scriptTags: false })).markdown, "## 면적 102 제목\n\n세균 수 104 CFU/m2\n\n물 H2O 5001)억원")
    assert.deepEqual((await read(file(), { scriptTags: false })).outline?.map(o => o.text), ["면적 102 제목"])
    assert.match((await read(file(), { plain: true })).markdown, /세균 수 10\^4 CFU\/m\^2/)
  })
  it("문단 run 이 글을 다 덮지 못한 양식은 글자 run 을 믿지 않고 평문", async () => {
    const r = await read(deck([{ shapes: [textBox("면적 100m2", style(pf(3), cf(9, raised(30))))] }]))
    assert.equal(r.markdown, "면적 100m2")
  })
})

/** 쪽 번호·날짜·바닥글 자리: 글 안 그 위치의 "*" 한 글자를 바꿔 그린다 */
const slideNumber = (position: number) => rec(0x0fd8, u32(position))
const dateTime = (position: number) => rec(0x0ff7, u32(position, 0))
const footer = (position: number) => rec(0x0ffa, u32(position))
/** RoundTripHFPlaceholder12Atom: PowerPoint 2007 이후판의 날짜·쪽 번호·바닥글 개체 틀 표지 */
const footerPlaceholder = (id: number) => rec(0x0420, u8(id))

describe("PPT 쪽 번호·날짜·바닥글 자리", () => {
  it("RoundTripHFPlaceholder12Atom 이 든 날짜·바닥글·쪽 번호 도형은 버리고, 쪽 번호만 든 글상자도 버린다", async () => {
    const hf = (id: number, s: string, ...after: Buffer[]) => shape({ data: [footerPlaceholder(id)], box: text(OTHER, s, ...after) })
    const slide = (s: string) => ({ shapes: [textBox(s), hf(0x07, "2026-12-14"), hf(0x09, "홍보담당관"), hf(0x08, "*", slideNumber(0)), textBox(" *", slideNumber(1)), textBox("*", dateTime(0))] })
    const r = await read(deck([slide("첫 장"), slide("둘째 장")]))
    assert.equal(r.markdown, "첫 장\n\n둘째 장")
  })

  it("글 속 쪽 번호 자리는 슬라이드 번호(문서의 첫 번호부터), 날짜·바닥글 자리는 빈 글. 그냥 쓴 별표와 첨자 자리는 그대로", async () => {
    const s = "노선개편 * 쪽 10m2 (*)* 끝*"
    const runs = style(pf(s.length + 1), cf(s.indexOf("2")), cf(1, raised(30)), cf(s.length - s.indexOf("2")))
    const slide = {
      shapes: [shape({ box: outlineRef(0) }), textBox(s, runs, slideNumber(5), dateTime(s.indexOf("*)")), footer(s.indexOf("* 끝")))],
      list: text(TITLE, "제목 *", slideNumber(3)),
      notes: [shape({ data: [placeholder(0x0c)], box: text(NOTES, "노트 *", slideNumber(3)) })],
    }
    const r = await read(deck([{ shapes: [textBox("표지")] }, slide], { firstSlideNumber: 4 }))
    assert.equal(r.markdown, "표지\n\n\n## 제목 5\n\n노선개편 5 쪽 10m<sup>2</sup> () 끝\\*\n\n> 발표자 노트: 노트 5")
  })
})

describe("PPT 발표자 노트의 글머리·번호", () => {
  it("문단이 켠 글머리는 목록, 자동 번호는 체계·시작 번호로, 첨자도: PPTX 노트와 같다. 정하지 않은 글머리는 보지 않는다", async () => {
    const s = "머리말 m2\r작성\r제출\r붙임"
    const pp9rt1 = cat(u32(0x400), u16(0x400))
    const runs = style(pf(7), pf(6, 0, bullet(true)), pf(3, 1, bullet(true)), cf(5), cf(1, raised(30)), cf(1), cf(6, pp9rt1), cf(3))
    const note = shape({ data: [placeholder(0x0c), pp9Tags([prop9(null, [3, 5], null)])], box: text(NOTES, s, runs) })
    const r = await read(deck([{ shapes: [textBox("본문")], notes: [note] }]))
    assert.equal(r.markdown, "본문\n\n> 발표자 노트: 머리말 m<sup>2</sup>\n> \n> 5. 작성\n> 6. 제출\n>    - 붙임")
  })
})

describe("PPT Symbol 글꼴 글자", () => {
  it("글자 run 의 symbolFontRef(없으면 fontRef)가 Symbol 인 U+F0xx 는 Symbol 글꼴표로: 첨자와 함께 있어도", async () => {
    const font = (index: number, name: string) => rec(0x0fb7, cat(utf16(name.padEnd(32, "\0")), u8(0, 0, 4, 0)), 0, index)
    const environment = [box(0x07d5, [font(0, "맑은 고딕"), font(1, "Symbol"), font(2, "Wingdings")])]
    const s = "pH \uf0a3 7 \uf06dm \uf0e0 \uf0b0"
    const symbolRef = cat(u32(0x810000), u16(0, 1)), fontRef = cat(u32(0x10000), u16(1)), wingdings = cat(u32(0x800000), u16(2))
    const runs = style(pf(s.length + 1), cf(3), cf(1, symbolRef), cf(3), cf(1, fontRef), cf(2), cf(1, wingdings), cf(1), cf(1, cat(u32(0x890000), u16(0, 1, 30))), cf(1))
    const r = await read(deck([{ shapes: [textBox(s, runs)] }], { environment }))
    assert.equal(r.markdown, "pH ≤ 7 μm → <sup>°</sup>")
  })
})

describe("PPT 읽지 못한 슬라이드", () => {
  it("슬라이드 레코드가 깨지면 슬라이드 목록에 글이 없어도 경고한다", async () => {
    const r = await read(deck([{ shapes: [textBox("첫 장")] }, { shapes: [textBox("둘째 장: 예산 1,200만 원")] }, { shapes: [textBox("셋째 장")] }], { broken: 1 }))
    assert.equal(r.pageCount, 3)
    assert.deepEqual(r.blocks.map(b => b.pageNumber), [1, 3])
    assert.deepEqual(r.warnings?.map(w => [w.page, w.code]), [[2, "PARTIAL_PARSE"]])
  })
})

describe("PPT 글 양식 읽기", () => {
  it("마스터의 하위 수준이 글머리를 적지 않으면 위 수준 값을 물려받는다(PowerPoint 는 위와 같은 속성을 적지 않는다)", async () => {
    // 수준 0 끔, 1 은 적지 않음, 2 켬, 3 은 적지 않음
    const none = cat(u32(0), u32(0))
    const master = [rec(0x0fa3, cat(u16(4), bullet(false), u32(0), none, bullet(true), u32(0), none), 0, BODY)]
    const s = "영\r일\r이\r삼"
    const body = shape({ data: [placeholder(0x0e)], box: text(BODY, s, style(pf(2), pf(2, 1), pf(2, 2), pf(2, 3), cf(8))) })
    const r = await read(deck([{ shapes: [body] }], { master }))
    assert.deepEqual(r.markdown.split("\n").filter(Boolean).map(l => l.trim()), ["영", "일", "- 이", "- 삼"])
  })

  it("볼록(emboss) 효과를 준 글자 run 도 글꼴 모양 2바이트를 건너뛴다: 뒤 run 이 어긋나 자동 번호가 글머리로 바뀌었다", async () => {
    const emboss = cat(u32(0x200), u16(0x200)), pp9rt = (n: number) => cat(u32(0x400), u16(n << 10))
    const s = "제출 서류\r신청서\r통장 사본"
    const runs = style(pf(6), pf(s.length - 5, 0, bullet(true)), cf(6, emboss), cf(s.length - 5, pp9rt(1)))
    const numbered = shape({ data: [pp9Tags([prop9(null, [12, 1])])], box: text(OTHER, s, runs) })
    const r = await read(deck([{ shapes: [numbered] }]))
    assert.equal(r.markdown, "제출 서류\n\n(1) 신청서\n(2) 통장 사본")
  })
})
