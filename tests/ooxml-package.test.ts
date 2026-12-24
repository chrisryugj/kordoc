/**
 * OOXML 파트 이름은 관례일 뿐이고 정본은 관계다(ECMA-376 Part 2). 웹에서 고친 문서는 word/document2.xml·styles2.xml 처럼
 * 번호가 붙는데 관례 이름만 찾아 통째로 실패하거나 스타일·번호·공유 문자열이 경고 없이 빠졌다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import * as CFB from "cfb"
import { detectZipFormat, parse } from "../src/index.js"
import { docx, pptx, xlsx, P, R, PSP, REL, RELS, WPART } from "./review63k-ooxml-fixtures.js"

const NOTE = `<w:p><w:r><w:t>본문</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>`
const HEAD = `<w:p><w:pPr><w:pStyle w:val="H1"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${R("개요")}</w:p>`
const STYLES = WPART("styles", `<w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style>`)
const NUMBERING = WPART("numbering", `<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="제%1조"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`)
const FOOTNOTES = WPART("footnotes", `<w:footnote w:id="2">${P(R("각주 글"))}</w:footnote>`)
const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`
const DOC_RELS = (suffix: string) => rel("a", "styles", `styles${suffix}.xml`) + rel("b", "numbering", `numbering${suffix}.xml`) + rel("c", "footnotes", `footnotes${suffix}.xml`)
const PARTS = (suffix: string) => ({ [`word/styles${suffix}.xml`]: STYLES, [`word/numbering${suffix}.xml`]: NUMBERING, [`word/footnotes${suffix}.xml`]: FOOTNOTES })

/** ZIP 항목 이름을 바꿔 다시 묶는다. replace 는 파트 글 안의 이름도 바꾼다 */
async function renamed(buf: Buffer, name: (n: string) => string, replace: [string, string][] = []): Promise<Buffer> {
  const from = await JSZip.loadAsync(buf), to = new JSZip()
  for (const [n, f] of Object.entries(from.files)) {
    if (f.dir) continue
    let data = await f.async("string")
    for (const [a, b] of replace) data = data.replaceAll(a, b)
    to.file(name(n), data, { createFolders: false })
  }
  return to.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
}
const messages = (r: Awaited<ReturnType<typeof parse>>) => (r.warnings ?? []).map(w => w.message)
async function markdown(buf: Buffer): Promise<string> {
  const r = await parse(buf)
  assert.equal(r.success, true, r.success ? "" : r.error)
  assert.deepEqual(messages(r), [])
  return r.success ? r.markdown.trim() : ""
}

describe("OOXML 파트를 관계로 찾기", () => {
  it("DOCX: 본문·스타일·번호·각주 이름에 번호가 붙은 문서", async () => {
    const plain = await markdown(await docx(HEAD + NOTE, DOC_RELS(""), PARTS("")))
    assert.match(plain, /^# 제1조 개요/)
    assert.match(plain, /각주 글/)
    const buf = await renamed(await docx(HEAD + NOTE, DOC_RELS("2"), PARTS("2")), n => n.replace("document.xml", "document2.xml"), [["word/document.xml", "word/document2.xml"]])
    assert.equal(await detectZipFormat(buf), "docx")
    assert.equal(await markdown(buf), plain)
  })

  it("DOCX: 관례 이름의 파트가 함께 있어도 관계가 가리키는 파트를 읽는다", async () => {
    const buf = await docx(HEAD, DOC_RELS("2"), { ...PARTS("2"), "word/numbering.xml": NUMBERING.replace("제%1조", "옛%1") })
    assert.equal(await markdown(buf), "# 제1조 개요")
  })

  it("DOCX: ZIP 이름이 역슬래시·앞 빗금이거나 대소문자가 다른 문서", async () => {
    const buf = await docx(HEAD + NOTE, DOC_RELS(""), PARTS(""))
    const plain = await markdown(buf)
    assert.equal(await markdown(await renamed(buf, n => n.replaceAll("/", "\\"))), plain)
    assert.equal(await markdown(await renamed(buf, n => `/${n}`)), plain)
    assert.equal(await markdown(await renamed(buf, n => n.replace(/\w+\.xml$/, s => s.toUpperCase()))), plain)
  })

  it("XLSX: 통합 문서·공유 문자열·시트 이름이 다른 문서", async () => {
    const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    const make = (sst: string) => xlsx("", {
      "xl/_rels/workbook.xml.rels": RELS(rel("rId1", "worksheet", "worksheets/sheet1.xml") + rel("rId2", "sharedStrings", "sharedStrings.xml")),
      [sst]: `<sst ${S}><si><t>공유 글</t></si></sst>`,
      "xl/worksheets/sheet1.xml": `<worksheet ${S}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>7</v></c></row></sheetData></worksheet>`,
    })
    const plain = await markdown(await make("xl/sharedStrings.xml"))
    assert.match(plain, /공유 글/)
    assert.equal(await markdown(await make("xl/SharedStrings.xml")), plain)
    const buf = await renamed(await make("xl/sharedStrings.xml"), n => n.replace("workbook.xml", "workbook2.xml").replace("sheet1.xml", "Sheet1.xml").replace("sharedStrings", "sharedStrings3"),
      [["xl/workbook.xml", "xl/workbook2.xml"], ["sharedStrings.xml", "sharedStrings3.xml"]])
    assert.equal(await detectZipFormat(buf), "xlsx")
    assert.equal(await markdown(buf), plain)
  })

  it("PPTX: 발표 파트 이름에 번호가 붙은 문서", async () => {
    const buf = await renamed(await pptx(PSP(`<a:p><a:r><a:t>슬라이드 글</a:t></a:r></a:p>`)), n => n.replace("presentation.xml", "presentation2.xml"), [["ppt/presentation.xml", "ppt/presentation2.xml"]])
    assert.equal(await detectZipFormat(buf), "pptx")
    assert.equal(await markdown(buf), "슬라이드 글")
  })

  it("DOCX: 같은 머리글을 다른 이름으로 여러 번 가리켜도 한 번만 읽는다", async () => {
    // "0/../header1.xml" 처럼 이름만 다른 관계 800개(8KB 파일)에 머리글을 800번 읽어 21초가 걸렸다
    const n = 400, head = WPART("hdr", P(R("머리글 ")).repeat(2_000))
    const refs = Array.from({ length: n }, (_, i) => `<w:sectPr><w:headerReference w:type="default" r:id="h${i}"/></w:sectPr>`).join("")
    const r = await parse(await docx(P(R("본문")) + refs, Array.from({ length: n }, (_, i) => rel(`h${i}`, "header", `${i}/../header1.xml`)).join(""), { "word/header1.xml": head }))
    assert.ok(r.success)
    assert.equal(r.markdown.split("머리글").length, 2)
    assert.ok(r.markdown.includes("본문"))
  })

  it("관계는 있는데 파일에 없는 파트는 경고한다", async () => {
    const r = await parse(await docx(HEAD, DOC_RELS(""), { "word/numbering.xml": NUMBERING, "word/footnotes.xml": FOOTNOTES }))
    assert.deepEqual(messages(r), ["DOCX 스타일(제목·번호) 파트가 파일에 없어 그 내용 없이 읽었습니다: word/styles.xml"])
  })

  it("압축 해제 합계에서 빼는 그림 폴더의 파트는 스타일로 읽지 않는다", async () => {
    const r = await parse(await docx(`<w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr>${R("개요")}</w:p>`, rel("a", "styles", "media/styles.xml"), { "word/media/styles.xml": STYLES }))
    assert.equal(r.success && r.markdown.trim(), "개요")
    assert.deepEqual(messages(r), ["DOCX 스타일(제목·번호) 파트가 파일에 없어 그 내용 없이 읽었습니다: word/media/styles.xml"])
  })
})

describe("OOXML 손상·암호의 까닭", () => {
  it("XLSX: 공유 문자열에 없는 번호를 가리키는 칸은 개수를 알린다", async () => {
    const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    const r = await parse(await xlsx("", {
      "xl/worksheets/sheet1.xml": `<worksheet ${S}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>9</v></c><c r="C1"><v>7</v></c></row></sheetData></worksheet>`,
    }))
    assert.equal(r.success, true)
    assert.deepEqual(messages(r), [`시트 "S1": 공유 문자열에 없는 번호를 가리키는 칸 2개의 글을 읽지 못했습니다`])
  })

  it("끝이 잘린 DOCX·XLSX·PPTX 는 손상이라고 알린다", async () => {
    for (const [kind, buf] of [["docx", await docx(P(R("글 ".repeat(200))))], ["xlsx", await xlsx()], ["pptx", await pptx(PSP(`<a:p><a:r><a:t>글</a:t></a:r></a:p>`))]] as const) {
      const r = await parse(buf.subarray(0, buf.length - 60))
      assert.equal(r.success, false)
      assert.equal(r.fileType, kind)
      assert.equal(!r.success && r.code, "CORRUPTED")
    }
  })

  it("잘린 문서 안에 든 첨부 문서를 그 문서로 읽지 않는다", async () => {
    const inner = await xlsx()
    const zip = await JSZip.loadAsync(await docx(P(R("바깥 문서"))))
    zip.file("word/embeddings/a.xlsx", inner, { compression: "STORE" })
    zip.file("word/theme/theme1.xml", "<a/>".repeat(50))
    const buf = await zip.generateAsync({ type: "nodebuffer" })
    const cut = buf.subarray(0, buf.indexOf("word/theme/theme1.xml") + 10)
    const r = await parse(cut)
    assert.deepEqual([r.success, r.fileType, !r.success && r.code], [false, "docx", "CORRUPTED"])
    // 첨부가 든 온전한 문서는 그대로 읽는다
    assert.equal(await markdown(buf), "바깥 문서")
  })

  it("암호를 건 OOXML(OLE2 안 EncryptedPackage)은 암호라고 알린다", async () => {
    const cfb = CFB.utils.cfb_new()
    CFB.utils.cfb_add(cfb, "/EncryptionInfo", Buffer.alloc(64))
    CFB.utils.cfb_add(cfb, "/EncryptedPackage", Buffer.alloc(8192, 7))
    const r = await parse(Buffer.from(CFB.write(cfb, { type: "buffer" }) as Buffer))
    assert.equal(r.success, false)
    assert.equal(!r.success && r.code, "ENCRYPTED")
    assert.match(r.success ? "" : r.error, /암호로 보호된 Office 문서/)
  })

  it("XLSB 는 지원하지 않는 형식이라고 알린다", async () => {
    const buf = await renamed(await xlsx(), n => n.replace("workbook.xml", "workbook.bin"), [["xl/workbook.xml", "xl/workbook.bin"]])
    const r = await parse(buf)
    assert.deepEqual([r.success, r.fileType, !r.success && r.code], [false, "unknown", "UNSUPPORTED_FORMAT"])
    assert.equal(await detectZipFormat(buf), "unknown")
    assert.equal(await detectZipFormat(new Uint8Array(buf).buffer), "unknown")
  })
})
