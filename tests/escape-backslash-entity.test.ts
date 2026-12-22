/**
 * escapeGfm 이 남기던 두 가지: 줄 끝·글 끝 역슬래시와 HTML 문자 참조 모양 글("&lt;"·"&copy;").
 * 줄 끝 "\" 는 CommonMark 강제 줄바꿈이고 표 칸에서는 뒤에 붙는 <br> 을 이스케이프했다. "&lt;" 는 렌더러가 "<" 로 풀었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse, renderHtml } from "../src/index.js"
import { escapeGfm } from "../src/table/builder.js"
import { unescapeGfm, unescapeGfmCell } from "../src/roundtrip/markdown-units.js"

const body = (html: string) => html.match(/<body>([\s\S]*)<\/body>/)![1].trim()
const W_NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`

/** 표 한 칸에 문단 여럿을 담은 DOCX */
async function docxCell(...paragraphs: string[]): Promise<ArrayBuffer> {
  const p = (t: string) => `<w:p><w:r><w:t>${t.replace(/&/g, "&amp;")}</w:t></w:r></w:p>`
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8"?><w:document ${W_NS}><w:body><w:tbl><w:tr><w:tc>${p("경로")}</w:tc><w:tc>${p("비고")}</w:tc></w:tr><w:tr><w:tc>${paragraphs.map(p).join("")}</w:tc><w:tc>${p("가")}</w:tc></w:tr></w:tbl></w:body></w:document>`)
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("escapeGfm: 줄 끝 역슬래시", () => {
  it("줄 끝·글 끝 역슬래시는 \\\\ 로, 글자 앞 역슬래시는 그대로", () => {
    assert.equal(escapeGfm("C:\\"), "C:\\\\")
    assert.equal(escapeGfm("C:\\\nD:\\"), "C:\\\\\nD:\\\\")
    assert.equal(escapeGfm("C:\\Users"), "C:\\Users")
  })

  it("DOCX 표 칸의 역슬래시로 끝나는 줄 뒤 <br> 이 줄바꿈으로 남는다", async () => {
    const r = await parse(await docxCell("C:\\", "D:\\"))
    assert.ok(r.success)
    assert.ok(r.markdown.includes("C:\\\\<br>D:\\\\"), JSON.stringify(r.markdown))
  })
})

describe("escapeGfm: HTML 문자 참조 모양 글", () => {
  it("문자 참조로 읽히는 & 만 이스케이프한다", () => {
    assert.equal(escapeGfm("&lt;태그&gt; &copy; &#65; &#x41;"), "\\&lt;태그\\&gt; \\&copy; \\&#65; \\&#x41;")
    assert.equal(escapeGfm("R&D A & B &; &가; Q&A"), "R&D A & B &; &가; Q&A")
    assert.equal(escapeGfm("https://a.kr/?a=1&b=2"), "https://a.kr/?a=1&b=2")
  })

  it("렌더하면 원문 글자 그대로 보인다", () => {
    assert.equal(body(renderHtml(escapeGfm("&lt;태그&gt; &copy;"))), "<p>&amp;lt;태그&amp;gt; &amp;copy;</p>")
  })
})

describe("왕복: 새 이스케이프를 되돌린다", () => {
  for (const text of ["C:\\", "&lt;태그&gt;", "가 &copy; 나\\"]) {
    it(JSON.stringify(text), async () => {
      assert.equal(unescapeGfm(escapeGfm(text)), text)
      assert.equal(unescapeGfmCell(escapeGfm(text, true)), text)
      const r = await parse(await markdownToHwpx(escapeGfm(text)))
      assert.ok(r.success)
      assert.equal(r.markdown.trim(), escapeGfm(text))
    })
  }
})
