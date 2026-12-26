/**
 * OOXML 문서 정보(docProps/core.xml): DOCX·XLSX·PPTX 는 키워드와 주제를 읽지 않아 HWPX·HWP·PPT·XLS·PDF 와 결과가 달랐다.
 * 설명이 비면 주제, 키워드는 쉼표·쌍반점으로 나눈다(다른 형식과 같은 규칙)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { applyCoreProperties } from "../src/shared/core-props.js"
import { DOMParser } from "../src/xml/dom.js"
import type { DocumentMetadata } from "../src/types.js"

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const PKG = "http://schemas.openxmlformats.org/package/2006"
const CORE_NS = `xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"`
const core = (props: string) => `<cp:coreProperties ${CORE_NS}>${props}</cp:coreProperties>`

const FILES: Record<string, Record<string, string>> = {
  docx: {
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>본문</w:t></w:r></w:p></w:body></w:document>`,
  },
  xlsx: {
    "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="명단" sheetId="1" r:id="r1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${PKG}/relationships"><Relationship Id="r1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`,
  },
  pptx: {
    "ppt/presentation.xml": `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${REL}"><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="${PKG}/relationships"><Relationship Id="r1" Type="${REL}/slide" Target="slides/slide1.xml"/></Relationships>`,
    "ppt/slides/slide1.xml": `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sld>`,
  },
}

async function meta(kind: string, props: string): Promise<DocumentMetadata | undefined> {
  const zip = new JSZip()
  for (const [name, xml] of Object.entries(FILES[kind])) zip.file(name, xml)
  zip.file("docProps/core.xml", core(props))
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  if (!r.success) assert.fail(r.error)
  assert.equal(r.fileType, kind)
  return r.metadata
}

const read = (xml: string): DocumentMetadata => {
  const out: DocumentMetadata = {}
  applyCoreProperties(new DOMParser().parseFromString(xml, "text/xml") as unknown as Document, out)
  return out
}

describe("OOXML 문서 정보", () => {
  for (const kind of Object.keys(FILES)) {
    it(`${kind}: 키워드를 나눠 내고, 설명이 비면 주제를 낸다`, async () => {
      const got = await meta(kind, `<dc:title>계획</dc:title><dc:subject>상반기 사업</dc:subject><dc:creator>담당</dc:creator><cp:keywords>예산, 인력; 일정</cp:keywords><dc:description></dc:description><dcterms:created>2026-01-02T03:04:05Z</dcterms:created>`)
      assert.deepEqual(got?.keywords, ["예산", "인력", "일정"])
      assert.equal(got?.description, "상반기 사업")
      assert.equal(got?.title, "계획")
      assert.equal(got?.author, "담당")
      assert.equal(got?.createdAt, "2026-01-02T03:04:05Z")
    })
  }

  it("설명이 있으면 주제보다 먼저고, 빈 값은 두지 않는다", async () => {
    const got = read(core(`<dc:title/><dc:subject>주제</dc:subject><dc:description>설명</dc:description><cp:keywords> , ;</cp:keywords>`))
    assert.deepEqual(got, { description: "설명" })
  })

  it("언어별 cp:value 로 나눈 키워드는 붙지 않는다(CT_Keywords)", () => {
    assert.deepEqual(read(core(`<cp:keywords>예산<cp:value xml:lang="en-US">budget</cp:value><cp:value xml:lang="fr">budget, plan</cp:value></cp:keywords>`)).keywords,
      ["예산", "budget", "budget", "plan"])
  })

  it("접두사가 달라도 이름공간으로 찾는다", () => {
    const got = read(`<coreProperties xmlns="${PKG}/metadata/core-properties" xmlns:x="http://purl.org/dc/elements/1.1/"><x:title>제목</x:title><keywords>가;나</keywords></coreProperties>`)
    assert.deepEqual(got, { title: "제목", keywords: ["가", "나"] })
  })

  it("ODT: 설명이 비면 주제를 낸다", async () => {
    const O = "urn:oasis:names:tc:opendocument:xmlns:"
    const zip = new JSZip()
    zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
    zip.file("content.xml", `<o:document-content xmlns:o="${O}office:1.0" xmlns:t="${O}text:1.0"><o:body><o:text><t:p>글</t:p></o:text></o:body></o:document-content>`)
    zip.file("meta.xml", `<o:document-meta xmlns:o="${O}office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><o:meta><dc:subject>주제</dc:subject></o:meta></o:document-meta>`)
    const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
    if (!r.success) assert.fail(r.error)
    assert.equal(r.metadata?.description, "주제")
  })
})
