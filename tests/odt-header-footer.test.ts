/** ODT 머리글·바닥글 (ODF 1.3 §16.9~16.18 style:master-page, §19.475 style:display, §19.501 style:master-page-name) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const NS = [
  `xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0"`,
  `xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0"`,
  `xmlns:s="urn:oasis:names:tc:opendocument:xmlns:style:1.0"`,
  `xmlns:g="urn:oasis:names:tc:opendocument:xmlns:table:1.0"`,
  `xmlns:d="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"`,
  `xmlns:l="http://www.w3.org/1999/xlink"`,
].join(" ")
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a2f6e5d10000000049454e44ae426082", "hex")

/** 쪽 양식 하나: 이름과 그 안 머리글·바닥글 요소들 */
const master = (name: string, inner: string) => `<s:master-page s:name="${name}" s:page-layout-name="pm1">${inner}</s:master-page>`

async function odt(body: string, masters: string, autoStyles = "", stylesAuto = ""): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${NS} o:version="1.3"><o:automatic-styles>${autoStyles}</o:automatic-styles><o:body><o:text>${body}</o:text></o:body></o:document-content>`)
  zip.file("styles.xml", `<o:document-styles ${NS} o:version="1.3"><o:automatic-styles>${stylesAuto}</o:automatic-styles><o:master-styles>${masters}</o:master-styles></o:document-styles>`)
  zip.file("Pictures/logo.png", PNG)
  return zip.generateAsync({ type: "arraybuffer" })
}

async function md(file: ArrayBuffer): Promise<string[]> {
  const r = await parse(file)
  if (!r.success) assert.fail(r.error)
  return r.markdown.split(/\n+/).filter(Boolean)
}

describe("ODT 머리글·바닥글", () => {
  it("머리글은 본문 앞, 바닥글은 본문 뒤에 한 번 (첫 쪽 판·기본 판·왼쪽 판에 같은 글이 되풀이돼도)", async () => {
    const file = await odt(`<t:p>본문</t:p>`, master("Standard",
      `<s:header><t:p>한국 표준 KS X 0001</t:p></s:header>`
      + `<s:header-left><t:p>한국 표준 KS X 0001</t:p></s:header-left>`
      + `<s:header-first><t:p>표지 머리글</t:p></s:header-first>`
      + `<s:footer><t:p>기획재정부</t:p></s:footer>`))
    assert.deepEqual(await md(file), ["표지 머리글", "한국 표준 KS X 0001", "본문", "기획재정부"])
  })

  it("쪽 번호·쪽 수 필드는 빼고, 그것만 있는 판은 통째로 뺀다", async () => {
    const file = await odt(`<t:p>본문</t:p>`, master("Standard",
      `<s:header><t:p>쪽 <t:page-number t:select-page="current">3</t:page-number> / <t:page-count>9</t:page-count></t:p></s:header>`
      + `<s:footer><t:p>- <t:page-number t:select-page="current">3</t:page-number> -</t:p></s:footer>`))
    assert.deepEqual(await md(file), ["쪽 /", "본문"])
  })

  it("style:display=\"false\" 인 판과 쓰지 않는 쪽 양식은 읽지 않는다", async () => {
    const masters = master("Standard", `<s:header s:display="false"><t:p>숨긴 머리글</t:p></s:header><s:footer><t:p>보이는 바닥글</t:p></s:footer>`)
      + master("Envelope", `<s:header><t:p>봉투 머리글</t:p></s:header>`)
      + master("Landscape", `<s:header><t:p>가로 쪽 머리글</t:p></s:header>`)
    // Landscape 는 문단 양식이 가리키고 Envelope 는 아무도 쓰지 않는다
    const auto = `<s:style s:name="P1" s:family="paragraph" s:master-page-name="Landscape"/>`
    assert.deepEqual(await md(await odt(`<t:p>본문</t:p><t:p t:style-name="P1">가로 쪽</t:p>`, masters, auto)), ["가로 쪽 머리글", "본문", "가로 쪽", "보이는 바닥글"])
  })

  it("왼쪽·가운데·오른쪽 칸은 그 차례로, 제목 문단은 일반 문단, 표는 표, 그림(로고)은 내지 않는다", async () => {
    const file = await odt(`<t:p>본문</t:p>`, master("Standard",
      `<s:header><s:region-left><t:p>왼쪽</t:p></s:region-left><s:region-center><t:p>가운데</t:p></s:region-center><s:region-right><t:p>오른쪽</t:p></s:region-right></s:header>`
      + `<s:footer><t:h t:outline-level="1">바닥 제목</t:h><t:p><d:frame><d:image l:href="Pictures/logo.png"/></d:frame>회사</t:p>`
      + `<g:table><g:table-row><g:table-cell><t:p>주소</t:p></g:table-cell><g:table-cell><t:p>전화</t:p></g:table-cell></g:table-row>`
      + `<g:table-row><g:table-cell><t:p>서울</t:p></g:table-cell><g:table-cell><t:p>02</t:p></g:table-cell></g:table-row></g:table></s:footer>`))
    const r = await parse(file)
    if (!r.success) assert.fail(r.error)
    assert.deepEqual(r.markdown.split(/\n+/).filter(Boolean), ["왼쪽", "가운데", "오른쪽", "본문", "바닥 제목", "회사", "| 주소 | 전화 |", "| --- | --- |", "| 서울 | 02 |"])
    assert.equal(r.images, undefined)
    assert.equal(r.outline, undefined)
  })

  it("쪽 양식에 머리글·바닥글이 없으면 출력이 그대로", async () => {
    assert.deepEqual(await md(await odt(`<t:p>본문</t:p>`, master("Standard", ""))), ["본문"])
  })

  it("본문의 쪽 번호 필드는 그대로 둔다", async () => {
    assert.deepEqual(await md(await odt(`<t:p>이 문서는 <t:page-count>9</t:page-count>쪽</t:p>`, master("Standard", ""))), ["이 문서는 9쪽"])
  })

  it("쪽 번호 필드가 없는 판은 글자 없는 숫자 글도 낸다 (DOCX 와 같다: 쪽 번호 판정은 필드가 있을 때만)", async () => {
    const file = await odt(`<t:p>본문</t:p>`, master("Standard", `<s:header><t:p>2026-0417</t:p></s:header><s:footer><t:p>02-450-7114</t:p></s:footer>`))
    assert.deepEqual(await md(file), ["2026-0417", "본문", "02-450-7114"])
  })

  it("머리글 글은 styles.xml 의 자동 스타일로 읽는다 (content.xml 의 같은 이름 자동 스타일과 섞지 않는다)", async () => {
    // ODF 1.3 3부 §3.15.3: content.xml 과 styles.xml 의 자동 스타일은 따로다. 같은 이름 T1 이 본문에선 숨김, 머리글에선 보통 글
    const hiddenT1 = `<s:style s:name="T1" s:family="text"><s:text-properties t:display="none"/></s:style>`
    const plainT1 = `<s:style s:name="T1" s:family="text"><s:text-properties/></s:style>`
    const file = await odt(`<t:p>본문<t:span t:style-name="T1">숨김</t:span></t:p>`,
      master("Standard", `<s:header><t:p><t:span t:style-name="T1">머리글</t:span></t:p></s:header>`), hiddenT1, plainT1)
    assert.deepEqual(await md(file), ["머리글", "본문"])
  })
})
