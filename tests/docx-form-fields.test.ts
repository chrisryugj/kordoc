/** DOCX 옛 양식 필드(w:fldChar > w:ffData, ECMA-376 1부 §17.16): 체크 상자·목록 상자의 값은 실행 글이 아니라 속성에만 있다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeDocx } from "./review46-ooxml.js"

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
const char = (type: string, inner = "", rPr = "") => `<w:r>${rPr}<w:fldChar w:fldCharType="${type}">${inner}</w:fldChar></w:r>`
const instr = (code: string) => `<w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>`
const field = (code: string, data: string, display = "", rPr = "") =>
  char("begin", `<w:ffData><w:name w:val="f"/><w:enabled/><w:calcOnExit w:val="0"/>${data}</w:ffData>`, rPr) + instr(code) + char("separate") + display + char("end")
const box = (state: string, rPr = "") => field("FORMCHECKBOX", `<w:checkBox><w:sizeAuto/>${state}</w:checkBox>`, "", rPr)
const list = (state: string, ...entries: string[]) => field("FORMDROPDOWN", `<w:ddList>${state}${entries.map(e => `<w:listEntry w:val="${e}"/>`).join("")}</w:ddList>`)

async function markdown(body: string): Promise<string> {
  const r = await parse(await makeDocx(body))
  assert.ok(r.success, r.success ? "" : r.error)
  return r.success ? r.markdown.trim() : ""
}
const line = (inner: string) => markdown(`<w:p>${inner}</w:p>`)

describe("DOCX 옛 양식 필드", () => {
  it("체크 상자는 표시 여부를 ☒·☐ 로 낸다", async () => {
    assert.equal(await line(box(`<w:default w:val="0"/><w:checked/>`) + run(" 동의 ") + box(`<w:default w:val="0"/>`) + run(" 동의하지 않음")), "☒ 동의 ☐ 동의하지 않음")
  })

  it("w:checked 가 없으면 w:default, 있으면 값이 0 이어도 w:checked 를 따른다", async () => {
    assert.equal(await line(["", `<w:default w:val="1"/>`, `<w:default/>`, `<w:default w:val="1"/><w:checked w:val="0"/>`, `<w:default w:val="0"/><w:checked w:val="true"/>`].map(s => box(s)).join("")), "☐☒☒☐☒")
  })

  it("목록 상자는 고른 항목(w:result → w:default → 첫 항목)을 낸다", async () => {
    assert.equal(await line(run("지역: ") + list(`<w:result w:val="1"/><w:default w:val="2"/>`, "서울", "부산", "대구")), "지역: 부산")
    assert.equal(await line(run("지역: ") + list(`<w:default w:val="2"/>`, "서울", "부산", "대구")), "지역: 대구")
    assert.equal(await line(run("지역: ") + list("", "서울", "부산")), "지역: 서울")
    assert.equal(await line(run("지역: ") + list(`<w:result w:val="9"/>`, "서울")), "지역:")
  })

  it("항목 글의 $ 와 태그 모양 글자는 본문 글처럼 이스케이프한다", async () => {
    assert.equal(await line(run("금액 ") + list("", "$10 &lt;sub&gt;")), await line(run("금액 $10 &lt;sub&gt;")))
  })

  it("표시부에 글이 있으면 그 글을 그대로 쓰고, 글 상자(FORMTEXT)는 종전과 같다", async () => {
    assert.equal(await line(field("FORMDROPDOWN", `<w:ddList><w:listEntry w:val="서울"/></w:ddList>`, run("부산"))), "부산")
    assert.equal(await line(run("성명 ") + field("FORMTEXT", `<w:textInput><w:default w:val="이름"/></w:textInput>`, run("홍길동"))), "성명 홍길동")
    assert.equal(await line(run("성명") + field("FORMTEXT", `<w:textInput><w:default w:val="이름"/></w:textInput>`)), "성명")
  })

  it("표 칸에 상자만 있어도 남고, 숨긴 글(w:vanish)의 상자는 내지 않는다", async () => {
    const cell = (xml: string) => `<w:tc><w:p>${xml}</w:p></w:tc>`
    const out = await markdown(`<w:tbl><w:tr>${cell(run("동의"))}${cell(run("비동의"))}</w:tr><w:tr>${cell(box("<w:checked/>"))}${cell(box(""))}</w:tr></w:tbl>`)
    assert.match(out, /\| ☒ \| ☐ \|/)
    assert.equal(await line(run("가") + box("<w:checked/>", "<w:rPr><w:vanish/></w:rPr>")), "가")
  })

  it("다른 필드의 지시부 안 상자는 바깥 필드의 결과만 보인다", async () => {
    assert.equal(await line(char("begin") + instr("IF") + box("<w:checked/>") + instr(`= 1 "예" "아니오"`) + char("separate") + run("예") + char("end")), "예")
  })
})
