/** 목록에 든 번호 매긴 제목은 라벨 모양과 상관없이 라벨째 제목이다. "2." 라벨만 목록 항목이 되어 "2. # 작성요령 ## 2.1. 편집" 한 줄로 이어졌다 */
import { it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const O = "urn:oasis:names:tc:opendocument:xmlns:"
const NS = `xmlns:o="${O}office:1.0" xmlns:t="${O}text:1.0" xmlns:s="${O}style:1.0"`

it("ODT 번호 매긴 제목과 하위 제목", async () => {
  const level = (n: number, display: number) => `<t:list-level-style-number t:level="${n}" s:num-format="1" s:num-suffix="." t:display-levels="${display}"/>`
  const h = (n: number, text: string) => `<t:h t:outline-level="${n}">${text}</t:h>`
  const item = (inner: string) => `<t:list-item>${inner}</t:list-item>`
  const list = (inner: string, more = "") => `<t:list t:style-name="L" ${more}>${inner}</t:list>`
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${NS}><o:automatic-styles><t:list-style s:name="L">${level(1, 1)}${level(2, 2)}</t:list-style></o:automatic-styles><o:body><o:text>`
    + list(item(h(1, "개요"))) + `<t:p>본문</t:p>` + list(item(h(1, "작성요령") + `<t:list>${item(h(2, "편집용지"))}</t:list>`), `t:continue-numbering="true"`)
    + `<t:p>끝</t:p>` + list(item(`<t:p>보통 항목</t:p>`)) + `</o:text></o:body></o:document-content>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  assert.ok(r.success)
  assert.deepEqual(r.markdown.trim().split(/\n+/), ["# 1. 개요", "본문", "# 2. 작성요령", "## 2.1. 편집용지", "끝", "1. 보통 항목"])
  assert.deepEqual(r.outline?.map(o => o.text), ["1. 개요", "2. 작성요령", "2.1. 편집용지"])
})

it("ODT 번호 매긴 제목은 화면 번호 그대로: 점이 없는 번호에 점을 붙이지 않는다", async () => {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${NS}><o:automatic-styles><t:list-style s:name="L"><t:list-level-style-number t:level="1" s:num-format="1" s:num-suffix=" "/></t:list-style></o:automatic-styles>`
    + `<o:body><o:text><t:list t:style-name="L"><t:list-item><t:h t:outline-level="1">적용범위</t:h></t:list-item></t:list><t:p>본문</t:p>`
    + `<t:list t:style-name="L"><t:list-item><t:p>보통 항목</t:p></t:list-item></t:list></o:text></o:body></o:document-content>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  assert.ok(r.success)
  assert.deepEqual(r.markdown.trim().split(/\n+/), ["# 1 적용범위", "본문", "1. 보통 항목"])
})

it("ODT 번호 매긴 제목에 붙은 메모는 앞에 같은 글의 문단이 있어도 그 제목을 가리킨다", async () => {
  const DC = "http://purl.org/dc/elements/1.1/"
  const level = (suffix: string, prefix = "") => `<t:list-level-style-number t:level="1" s:num-format="1" s:num-prefix="${prefix}" s:num-suffix="${suffix}"/>`
  const memo = (id: string, before: string, anchor: string) =>
    `<t:h t:outline-level="1">${before}<o:annotation o:name="${id}"><t:p>확인</t:p></o:annotation>${anchor}<o:annotation-end o:name="${id}"/></t:h>`
  const list = (style: string, inner: string) => `<t:list t:style-name="${style}"><t:list-item>${inner}</t:list-item></t:list>`
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${NS} xmlns:dc="${DC}"><o:automatic-styles><t:list-style s:name="L">${level(".")}</t:list-style><t:list-style s:name="J">${level("장", "제")}</t:list-style></o:automatic-styles>`
    + `<o:body><o:text><t:p>작성요령</t:p><t:p>총칙</t:p>${list("L", memo("a", "작성", "요령"))}<t:p>본문</t:p>${list("J", memo("b", "", "총칙"))}</o:text></o:body></o:document-content>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  assert.ok(r.success)
  assert.deepEqual(r.memos?.map(m => [r.blocks[m.blockIndex!]?.text, m.paragraph, m.paragraph.slice(m.offset, m.offset + m.anchor.length)]), [
    ["1. 작성요령", "1. 작성요령", "요령"],
    ["제1장 총칙", "제1장 총칙", "총칙"],
  ])
})
