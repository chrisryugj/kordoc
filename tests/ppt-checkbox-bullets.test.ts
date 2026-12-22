/** PPT: 체크 상자 글머리표(할 일 목록)는 상자 글자를 항목 글 앞에 남긴다 (PPTX·DOCX 와 같게). [MS-PPT] 2.9.20 TextPFException 의 bulletChar·bulletFontRef */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { BODY, box, cat, cf, deck, NOTES, OTHER, pf, placeholder, rec, shape, style, text, textBox, u16, u32, u8, utf16 } from "./review65-ppt-build.js"

async function markdown(file: ArrayBuffer): Promise<string> {
  const r = await parse(file)
  assert.ok(r.success, r.success ? "" : r.error)
  return r.markdown
}

const font = (index: number, name: string) => rec(0x0fb7, cat(utf16(name.padEnd(32, "\0")), u8(0, 0, 4, 0)), 0, index)
const environment = [box(0x07d5, [font(0, "맑은 고딕"), font(1, "Wingdings"), font(2, "Wingdings 2"), font(3, "Arial")])]
/** 글머리 켬 + 글머리표 글자(bulletChar). fontRef 를 주면 글꼴(bulletFontRef)과 fBulletHasFont 도 */
const mark = (char: string, fontRef?: number, hasFont = true) => fontRef === undefined
  ? cat(u32(0x81), u16(1, char.charCodeAt(0)))
  : cat(u32(0x93), u16(hasFont ? 3 : 1, char.charCodeAt(0), fontRef))
/** 줄마다 문단 속성 하나씩 */
const listBox = (type: number, items: [string, Buffer?, number?][]) => {
  const s = items.map(i => i[0]).join("\r")
  return text(type, s, style(...items.map(([t, props, lvl], k) => pf(t.length + 1, lvl ?? 0, props)), cf(s.length + 1)))
}
const lines = (md: string) => md.split("\n").filter(Boolean)

describe("PPT 체크 상자 글머리표", () => {
  it("유니코드 ☐·☑·☒ 글머리표는 상자를 남긴다: 한 일과 안 한 일이 갈린다(종전엔 모두 \"- \")", async () => {
    const md = await markdown(deck([{ shapes: [shape({ box: listBox(OTHER, [["서류 준비", mark("☑")], ["현장 점검", mark("☐")], ["반려 건", mark("☒", 3)]]) })] }], { environment }))
    assert.deepEqual(lines(md), ["- ☑ 서류 준비", "- ☐ 현장 점검", "- ☒ 반려 건"])
  })

  it("글머리표 글꼴(bulletFontRef)이 Wingdings 인 0xFE(☑)·0xFD(☒)도: 글리프 자리(U+F0FE)로 적어도", async () => {
    const md = await markdown(deck([{ shapes: [shape({ box: listBox(OTHER, [["완료", mark("þ", 1)], ["취소", mark("ý", 1)], ["확인", mark("", 1)]]) })] }], { environment }))
    assert.deepEqual(lines(md), ["- ☑ 완료", "- ☒ 취소", "- ☑ 확인"])
  })

  it("꾸밈 글머리표와 다른 글꼴의 같은 글자, fBulletHasFont 가 꺼진 글꼴, 글꼴 목록에 없는 번호는 종전대로 \"- \"", async () => {
    const md = await markdown(deck([{ shapes: [shape({ box: listBox(OTHER, [["점", mark("•", 3)], ["네모", mark("§", 1)], ["다른 글꼴", mark("þ", 3)], ["글꼴 없음", mark("þ")],
      ["둘째 글꼴표", mark("R", 2)], ["글꼴 꺼짐", mark("þ", 1, false)], ["없는 번호", mark("þ", 9)]]) })] }], { environment }))
    assert.deepEqual(lines(md), ["- 점", "- 네모", "- 다른 글꼴", "- 글꼴 없음", "- 둘째 글꼴표", "- 글꼴 꺼짐", "- 없는 번호"])
  })

  it("글머리를 끈 문단은 글머리표 글자가 있어도 상자 없이 문단으로, 하위 수준 항목도 상자를 남긴다", async () => {
    const off = cat(u32(0x81), u16(0, "☑".charCodeAt(0)))
    const md = await markdown(deck([{ shapes: [shape({ box: listBox(OTHER, [["머리말", off], ["절차", cat(u32(1), u16(1))], ["신청서", mark("☑"), 1], ["증빙", mark("☐"), 1]]) })] }], { environment }))
    assert.deepEqual(lines(md), ["머리말", "- 절차", "  - ☑ 신청서", "  - ☐ 증빙"])
  })

  it("본문 개체 틀(글머리를 물려받는 문단)과 발표자 노트에서도", async () => {
    const charOnly = cat(u32(0x80), u16("☑".charCodeAt(0)))
    const note = shape({ data: [placeholder(0x0c)], box: listBox(NOTES, [["자료 인쇄", mark("☑")], ["리허설", mark("☐")]]) })
    const md = await markdown(deck([{ shapes: [shape({ data: [placeholder(0x0e)], box: listBox(BODY, [["끝난 일", charOnly], ["보통 항목"]]) })], notes: [note] }], { environment }))
    assert.equal(md, "- ☑ 끝난 일\n- 보통 항목\n\n> 발표자 노트:\n> \n> - ☑ 자료 인쇄\n> - ☐ 리허설")
  })

  it("잘린 문단 속성은 던지지 않는다: 글머리표 글자·글꼴 자리에서 끊겨도", async () => {
    for (const props of [cat(u32(0x93), u16(3)), cat(u32(0x93), u16(3, 0xfe)), cat(u32(0x93)), cat(u32(0x80))]) {
      const s = "가\r나"
      const r = await parse(deck([{ shapes: [shape({ box: text(OTHER, s, style(cat(u32(s.length + 1), u16(0), props))) })] }], { environment }))
      assert.equal(r.success, true)
    }
  })
})
