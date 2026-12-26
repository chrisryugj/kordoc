/**
 * UTF-16 으로 적은 XML 파트. OPC 패키지의 XML 은 UTF-8 이나 UTF-16 이고(ECMA-376 2부 OPC) XML 처리기는 둘 다 읽어야 하는데(XML 1.0 §4.3.3),
 * 종전엔 모든 파트를 UTF-8 로만 읽어 문서가 통째로 실패했다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { xmlText } from "../src/hwpx/parser-shared.js"
import { parse } from "../src/index.js"

const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const PKG = "http://schemas.openxmlformats.org/package/2006"

type Encode = (xml: string) => string | Buffer
const le: Encode = xml => Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(declare(xml), "utf16le")])
const be: Encode = xml => Buffer.concat([Buffer.from([0xFE, 0xFF]), Buffer.from(declare(xml), "utf16le").swap16()])
const declare = (xml: string): string => `<?xml version="1.0" encoding="UTF-16"?>${xml}`

async function pack(parts: Record<string, string>, encode: Encode, mime?: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  if (mime) zip.file("mimetype", mime, { compression: "STORE" })
  for (const [name, xml] of Object.entries(parts)) zip.file(name, encode(xml))
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

const types = (main: string, type: string) => `<Types xmlns="${PKG}/content-types"><Override PartName="/${main}" ContentType="application/vnd.openxmlformats-officedocument.${type}.main+xml"/></Types>`
const root = (main: string) => `<Relationships xmlns="${PKG}/relationships"><Relationship Id="r1" Type="${REL}/officeDocument" Target="${main}"/></Relationships>`

const DOCX = {
  "[Content_Types].xml": types("word/document.xml", "wordprocessingml.document"),
  "_rels/.rels": root("word/document.xml"),
  "word/document.xml": `<w:document ${W}><w:body><w:p><w:pPr><w:pStyle w:val="H"/></w:pPr><w:r><w:t>제1장 총칙</w:t></w:r></w:p><w:p><w:r><w:t>본문 “글” 😀</w:t></w:r></w:p></w:body></w:document>`,
  "word/styles.xml": `<w:styles ${W}><w:style w:type="paragraph" w:styleId="H"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>`,
  "docProps/core.xml": `<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>시행 규칙</dc:title></cp:coreProperties>`,
}
const XLSX = {
  "[Content_Types].xml": types("xl/workbook.xml", "spreadsheetml.sheet"),
  "_rels/.rels": root("xl/workbook.xml"),
  "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="명단" sheetId="1" r:id="r1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${PKG}/relationships"><Relationship Id="r1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
  "xl/sharedStrings.xml": `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>이름</t></si><si><t>홍길동</t></si></sst>`,
  "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row></sheetData></worksheet>`,
}
const P = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}"`
const PPTX = {
  "[Content_Types].xml": types("ppt/presentation.xml", "presentationml.presentation"),
  "_rels/.rels": root("ppt/presentation.xml"),
  "ppt/presentation.xml": `<p:presentation ${P}><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
  "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="${PKG}/relationships"><Relationship Id="r1" Type="${REL}/slide" Target="slides/slide1.xml"/></Relationships>`,
  "ppt/slides/slide1.xml": `<p:sld ${P}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="제목"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>발표 제목</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
}
const ODT = {
  "content.xml": `<o:document-content xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><o:body><o:text><t:h t:outline-level="1">제목</t:h><t:p>본문 글</t:p></o:text></o:body></o:document-content>`,
}

async function result(file: ArrayBuffer) {
  const r = await parse(file)
  if (!r.success) assert.fail(r.error)
  return { markdown: r.markdown, metadata: r.metadata, fileType: r.fileType, warnings: r.warnings }
}

describe("UTF-16 XML 파트", () => {
  for (const [name, parts, mime] of [["DOCX", DOCX, undefined], ["XLSX", XLSX, undefined], ["PPTX", PPTX, undefined], ["ODT", ODT, "application/vnd.oasis.opendocument.text"]] as const) {
    it(`${name}: UTF-16LE·BE 파트가 UTF-8 과 같은 결과를 낸다`, async () => {
      const expected = await result(await pack(parts, xml => xml, mime))
      assert.ok(expected.markdown.length > 5)
      assert.deepEqual(await result(await pack(parts, le, mime)), expected)
      assert.deepEqual(await result(await pack(parts, be, mime)), expected)
    })
  }

  it("xmlText: BOM 없는 UTF-16 도 \"<?\" 로 가리고, UTF-8·짧은 바이트·홀수 길이는 던지지 않는다", () => {
    const xml = declare("<가>나</가>")
    assert.equal(xmlText(Buffer.from(xml, "utf16le")), xml)
    assert.equal(xmlText(Buffer.from(xml, "utf16le").swap16()), xml)
    assert.equal(xmlText(Buffer.from(xml)), xml)
    assert.equal(xmlText(Buffer.from("\uFEFF<a/>")), "\uFEFF<a/>")
    const wide = le("<a>글</a>") as Buffer
    for (let n = 0; n <= wide.length; n++) assert.equal(typeof xmlText(wide.subarray(0, n)), "string")
  })
})
