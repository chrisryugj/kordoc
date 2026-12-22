/** PPTX: 체크 상자 글머리표(할 일 목록)는 상자 글자를 항목 글 앞에 남긴다 (DOCX 와 같게) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { NS, REL, pptx, shape, slide } from "./review58-pptx.js"

async function markdown(file: ArrayBuffer): Promise<string> {
  const r = await parse(file)
  assert.ok(r.success, r.success ? "" : r.error)
  return r.markdown
}

const para = (text: string, bu = "", lvl = 0) => `<a:p><a:pPr lvl="${lvl}">${bu}</a:pPr><a:r><a:t>${text}</a:t></a:r></a:p>`
const char = (c: string, font?: string) => `${font ? `<a:buFont typeface="${font}"/>` : ""}<a:buChar char="${c}"/>`
const lines = (md: string) => md.split("\n").filter(Boolean)

describe("PPTX 체크 상자 글머리표", () => {
  it("유니코드 ☐·☑·☒ 글머리표는 상자를 남긴다: 한 일과 안 한 일이 갈린다(종전엔 모두 \"- \")", async () => {
    const md = await markdown(await pptx(slide(shape(2, para("서류 준비", char("☑")) + para("현장 점검", char("☐")) + para("반려 건", char("☒", "Segoe UI Symbol"))))))
    assert.deepEqual(lines(md), ["- ☑ 서류 준비", "- ☐ 현장 점검", "- ☒ 반려 건"])
  })

  it("Wingdings 글꼴 글자 0xFE(☑)·0xFD(☒)도: 글리프 자리(U+F0FE)로 적어도", async () => {
    const md = await markdown(await pptx(slide(shape(2, para("완료", char("þ", "Wingdings")) + para("취소", char("ý", "Wingdings")) + para("확인", char("", "Wingdings"))))))
    assert.deepEqual(lines(md), ["- ☑ 완료", "- ☒ 취소", "- ☑ 확인"])
  })

  it("꾸밈 글머리표(•·§·네모)와 다른 글꼴의 같은 글자, 그림 글머리표는 종전대로 \"- \"", async () => {
    const md = await markdown(await pptx(slide(shape(2, para("점", char("•", "Arial")) + para("네모", char("§", "Wingdings")) + para("빈 네모", char("¨", "Wingdings")) + para("다른 글꼴", char("þ", "Arial"))
      + para("글꼴 없음", char("þ")) + para("둘째 글꼴표", char("R", "Wingdings 2")) + para("그림", '<a:buBlip><a:blip r:embed="b"/></a:buBlip>')))))
    assert.deepEqual(lines(md), ["- 점", "- 네모", "- 빈 네모", "- 다른 글꼴", "- 글꼴 없음", "- 둘째 글꼴표", "- 그림"])
  })

  it("하위 수준 항목과 번호 항목 사이에서도, 번호 항목은 그대로", async () => {
    const md = await markdown(await pptx(slide(shape(2, para("절차", '<a:buAutoNum type="arabicPeriod"/>') + para("신청서", char("☑"), 1) + para("증빙", char("☐"), 1) + para("세부", char("•"), 2)))))
    assert.deepEqual(lines(md), ["1. 절차", "   - ☑ 신청서", "   - ☐ 증빙", "     - 세부"])
  })

  it("도형 a:lstStyle 에서 물려받은 체크 상자 글머리표도 남긴다. 문단이 buNone 으로 끄면 상자도 없다", async () => {
    const lst = `<a:lstStyle><a:lvl1pPr>${char("☐")}</a:lvl1pPr><a:lvl2pPr>${char("þ", "Wingdings")}</a:lvl2pPr></a:lstStyle>`
    const md = await markdown(await pptx(slide(shape(2, lst + para("할 일") + para("한 일", "", 1) + para("머리말", "<a:buNone/>") + para("점", char("•"))))))
    assert.deepEqual(lines(md), ["- ☐ 할 일", "  - ☑ 한 일", "머리말", "- 점"])
  })

  it("표 칸과 발표자 노트의 체크 상자 글머리표도 같은 꼴", async () => {
    const cell = (body: string) => `<a:tc><a:txBody><a:bodyPr/>${body}</a:txBody></a:tc>`
    const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData uri="t"><a:tbl><a:tblGrid/>`
      + `<a:tr>${cell(para("구분"))}${cell(para("점검"))}</a:tr><a:tr>${cell(para("안전"))}${cell(para("소화기", char("☑")) + para("비상구", char("☐")) + para("비고", char("•")))}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
    assert.match(await markdown(await pptx(slide(table))), /\| 안전 \| - ☑ 소화기<br>- ☐ 비상구<br>- 비고 \|/)
    const notes = `<p:notes ${NS}><p:cSld><p:spTree>${shape(2, para("발표 전", "<a:buNone/>") + para("자료 인쇄", char("☑")) + para("리허설", char("☐")), "body")}</p:spTree></p:cSld></p:notes>`
    const rel = `<Relationship Id="n" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide1.xml"/>`
    const md = await markdown(await pptx(slide(shape(2, para("본문", "<a:buNone/>"))), rel, { "ppt/notesSlides/notesSlide1.xml": notes }))
    assert.equal(md, "본문\n\n> 발표자 노트: 발표 전\n> \n> - ☑ 자료 인쇄\n> - ☐ 리허설")
  })
})
