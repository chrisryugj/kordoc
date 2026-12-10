/**
 * 59차 리뷰(의심 확인): DOCX·PPTX 본문 글자 예산(xmlTextLength)이 mc:AlternateContent 의 Choice·Fallback 글상자 글을 둘 다 셌다.
 * 파서는 Choice 쪽만 읽어(Fallback 은 사본) 글상자가 든 문서가 실제 글의 두 배로 세여 상한의 절반에서 실패했다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { DOMParser } from "../src/xml/dom.js"
import { xmlTextLength } from "../src/text-budget.js"
import { parse } from "../src/index.js"

const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml"`
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const box = (t: string) => `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:txbx><w:txbxContent><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:txbxContent></wps:txbx></w:drawing></mc:Choice>`
  + `<mc:Fallback><w:pict><v:textbox><w:txbxContent><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:txbxContent></v:textbox></w:pict></mc:Fallback></mc:AlternateContent></w:r><w:r><w:t>본문</w:t></w:r></w:p>`

test("xmlTextLength: mc:Fallback 사본 글은 세지 않는다", () => {
  const doc = new DOMParser().parseFromString(`<w:document ${W}><w:body>${box("가".repeat(10))}</w:body></w:document>`, "text/xml")
  // 고치기 전: 글상자 10자 × 2 + 본문 2자 = 22
  assert.equal(xmlTextLength(doc.documentElement), 12)
})

test("DOCX: 글상자 글은 Choice 한 번만 낸다 (예산이 센 글과 낸 글이 같은 꼴)", async () => {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document ${W}><w:body>${box("글상자안내")}</w:body></w:document>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  assert.ok(r.success)
  assert.equal(r.markdown.split("글상자안내").length - 1, 1)
})
