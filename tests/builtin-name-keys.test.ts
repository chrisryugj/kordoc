/**
 * 문서에 적힌 이름이 자바스크립트 내장 이름("constructor"·"toString"·"__proto__")과 같아도 모르는 이름과 똑같이 다룬다.
 * 이름으로 찾는 표가 보통 객체라 내장 함수가 나왔다: HWPX 글꼴 이름은 렌더가, DOCX 번호 형식은 parse 가 오류로 끝났고
 * XLSX 셀·DOCX 수식에는 "function Object() { [native code] }" 가 글로 나왔다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse, renderDocument } from "../src/index.js"
import { latexLikeToEqEdit } from "../src/hwpx/equation-generate.js"
import { latexToPlain } from "../src/render/equation-text.js"
import { glyphNameText } from "../src/pdf/glyph-names.js"
import { pdfFontFace } from "../src/pdf/layout-measure.js"

/** 내장 이름과, 한 글자만 다른 모르는 이름 */
const NAMES: Array<[string, string]> = [["constructor", "zonstructor"], ["toString", "zoString"], ["__proto__", "__zroto__"]]
const plain = (s: string) => s.replace(/[cz]onstructor|[tz]oString|\{?[pz]\}?roto/g, "◇")

const PKG = "http://schemas.openxmlformats.org/package/2006", OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006", SHEET = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
async function zip(files: Record<string, string>): Promise<Buffer> {
  const z = new JSZip()
  for (const [name, text] of Object.entries(files)) z.file(name, text)
  return z.generateAsync({ type: "nodebuffer" })
}
const rels = (target: string, type: string) => `<Relationships xmlns="${PKG}/relationships"><Relationship Id="r1" Type="${OFFICE}/relationships/${type}" Target="${target}"/></Relationships>`
const markdown = async (file: Buffer): Promise<string> => { const r = await parse(file); return r.success ? r.markdown : `오류: ${r.error}` }

const docx = (body: string, numbering = "") => zip({
  "[Content_Types].xml": `<Types xmlns="${PKG}/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
  "_rels/.rels": rels("word/document.xml", "officeDocument"),
  "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="${OFFICE}/math"><w:body>${body}</w:body></w:document>`,
  "word/numbering.xml": `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${numbering}</w:numbering>`,
})

const CASES: Record<string, (name: string) => Promise<string> | string> = {
  "DOCX 번호 형식": async name => markdown(await docx(
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>항목</w:t></w:r></w:p>`,
    `<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${name}"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`)),
  "DOCX 수식 악센트": async name => markdown(await docx(`<w:p><m:oMath><m:acc><m:accPr><m:chr m:val="${name}"/></m:accPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc></m:oMath></w:p>`)),
  "XLSX 셀의 모르는 엔티티": async name => markdown(await zip({
    "_rels/.rels": rels("xl/workbook.xml", "officeDocument"),
    "xl/workbook.xml": `<workbook xmlns="${SHEET}" xmlns:r="${OFFICE}/relationships"><sheets><sheet name="S" sheetId="1" r:id="r1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": rels("worksheets/sheet1.xml", "worksheet"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${SHEET}"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>`,
    "xl/sharedStrings.xml": `<sst xmlns="${SHEET}" count="1" uniqueCount="1"><si><t>가 &amp;${name}; 나 &${name}; 다</t></si></sst>`,
  })),
  "HWPX 글꼴 이름": async name => {
    const z = await JSZip.loadAsync(await markdownToHwpx("# 제목\n\n본문 글 text 123\n"))
    z.file("Contents/header.xml", (await z.file("Contents/header.xml")!.async("string")).replace(/(<hh:font [^>]*face=")[^"]*"/g, `$1${name}"`))
    const file = await z.generateAsync({ type: "nodebuffer" }), r = await parse(file)
    assert.ok(r.success)
    const shown = await renderDocument(file, { format: "svg" })
    return JSON.stringify([r.metadata?.pageMode, r.warnings, shown])
  },
  "LaTeX 명령": name => latexLikeToEqEdit(`\\${name}{x} + \\${name}`),
  "수식 대체 글": name => latexToPlain(`\\${name} + 1`),
  "PDF 글리프 이름": name => String(glyphNameText(name)),
  "PDF 글꼴 이름": name => String(pdfFontFace(name)),
  "용지 프리셋": name => markdownToHwpx("가", { page: { size: name as "A4" } }).then(() => "만들어짐", (e: Error) => e.message),
}

describe("문서에 적힌 이름이 내장 이름과 같은 문서", () => {
  for (const [title, run] of Object.entries(CASES)) it(title, async () => {
    for (const [name, unknown] of NAMES) {
      const out = await run(name)
      assert.doesNotMatch(out, /native code|\[object/)
      assert.equal(plain(out), plain(await run(unknown)), name)
    }
  })
})
