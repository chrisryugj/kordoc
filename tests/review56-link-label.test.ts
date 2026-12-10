/**
 * 56차 리뷰: 마크다운 링크 라벨의 [·] 이스케이프가 빠진 자리.
 * ODT·XLSX·PPTX 는 라벨의 [·] 를 &#91;·&#93; 로 냈지만 HWPX·HWP5·DOCX·PDF 링크와 문단 전체 링크(builder block.href)는
 * 날 글자를 넣어 "a]b" 가 "[a]b](주소)" 로 링크를 일찍 닫았다. HWPX 는 대괄호 든 필드를 건너뛰어 문단 전체 링크가 깨졌다.
 * 읽는 쪽(패치 평문·HTML 셀 링크·마크다운→HWPX)은 문자 참조를 [·] 로 되푼다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, markdownToHwpx, patchHwpx } from "../src/index.js"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { parseSection, createHwp5DocState } from "../src/hwp5/parser.js"
import { readRecords, TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CTRL_HEADER } from "../src/hwp5/record.js"
import { blocksToMarkdown, escapeHtmlCellText } from "../src/table/builder.js"
import { applyLinkAnnotations } from "../src/pdf/links.js"
import type { NormItem } from "../src/pdf/text-line.js"
import { htmlCellLinks } from "../src/html-cell-links.js"
import { htmlCellInnerToLines } from "../src/roundtrip/markdown-units.js"
import { textUnitToPlain } from "../src/roundtrip/patcher.js"
import type { IRBlock, ParseWarning } from "../src/types.js"

const URL_ = "https://example.com/x"
const LABEL = "a]b [c"
const ESCAPED = `[a&#93;b &#91;c](${URL_})`
/** 깨진 링크 모양: 라벨의 ] 가 링크를 일찍 닫거나 [ 가 날 글자로 남은 것 */
const broken = (md: string) => md.includes("a]b") || md.includes(" [c")

test("HWPX 하이퍼링크 필드 라벨의 [·] 는 문자 참조로, 필드 범위만 링크", async () => {
  const NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
  const body = `<hp:p id="0"><hp:run><hp:t>전 </hp:t><hp:ctrl><hp:fieldBegin id="1" type="HYPERLINK"><hp:parameters cnt="1">` +
    `<hp:stringParam name="Path">${URL_}</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl></hp:run>` +
    `<hp:run><hp:t>${LABEL}</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="1"/></hp:ctrl><hp:t> 후</hp:t></hp:run></hp:p>`
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${NS}>${body}</hs:sec>`)
  const r = await parseHwpxDocument(await zip.generateAsync({ type: "arraybuffer" }))
  assert.equal(r.blocks[0].href, undefined, "필드 범위만 링크(문단 전체 href 아님)")
  assert.ok(r.markdown.includes(`전 ${ESCAPED} 후`), r.markdown)
  assert.ok(!broken(r.markdown), r.markdown)
})

test("HWP5 하이퍼링크(%hlk) 라벨의 [·] 는 문자 참조로", () => {
  const rec = (tagId: number, level: number, data: Buffer) => {
    const h = Buffer.alloc(4)
    h.writeUInt32LE((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (data.length << 20), 0)
    return Buffer.concat([h, data])
  }
  const utf16 = (s: string) => Buffer.from(s, "utf16le")
  const ext = (ch: number) => { const b = Buffer.alloc(16); b.writeUInt16LE(ch, 0); b.write("klh%", 2, "ascii"); b.writeUInt16LE(ch, 14); return b }
  const cmd = `${URL_};1;0`
  const head = Buffer.alloc(7); head.writeUInt16LE(cmd.length, 5)
  const records = readRecords(Buffer.concat([
    rec(TAG_PARA_HEADER, 0, Buffer.alloc(12)),
    rec(TAG_PARA_TEXT, 1, Buffer.concat([utf16("전 "), ext(0x03), utf16(LABEL), ext(0x04), utf16(" 후")])),
    rec(TAG_CTRL_HEADER, 1, Buffer.concat([Buffer.from("klh%", "ascii"), head, utf16(cmd), Buffer.alloc(4)])),
  ]))
  const warnings: ParseWarning[] = []
  const blocks = parseSection(records, null, warnings, 1, createHwp5DocState())
  assert.equal(blocks[0].text, `전 ${ESCAPED} 후`)
})

test("DOCX 하이퍼링크(w:hyperlink·필드 HYPERLINK) 라벨의 [·] 는 문자 참조로", async () => {
  const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`
  const run = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`
  const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file("word/_rels/document.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${URL_}" TargetMode="External"/></Relationships>`)
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document ${W}><w:body>` +
    `<w:p>${run("전 ")}<w:hyperlink r:id="rId9">${run(LABEL)}</w:hyperlink>${run(" 후")}</w:p>` +
    `<w:p>${run("필드 ")}${fld("begin")}<w:r><w:instrText> HYPERLINK "${URL_}" </w:instrText></w:r>${fld("separate")}${run(LABEL)}${fld("end")}</w:p>` +
    `</w:body></w:document>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes(`전 ${ESCAPED} 후`), r.markdown)
  assert.ok(r.markdown.includes(`필드 ${ESCAPED}`), r.markdown)
  assert.ok(!broken(r.markdown), r.markdown)
})

test("문단 전체 링크(block.href) 라벨의 [·] 는 문자 참조로, 코드 span 안은 그대로", () => {
  const plain: IRBlock = { type: "paragraph", text: LABEL, href: URL_ }
  assert.equal(blocksToMarkdown([plain]).trim(), ESCAPED)
  const spans: IRBlock = { type: "paragraph", text: "a]b [k]", href: URL_, spans: [{ text: "a]b ", bold: true }, { text: "[k]", code: true }] }
  assert.equal(blocksToMarkdown([spans]).trim(), `[**a&#93;b** \`[k]\`](${URL_})`)
})

test("PDF 링크 주석 라벨의 [·] 는 문자 참조로", () => {
  const item = (text: string, x: number): NormItem => ({ text, x, y: 100, w: 30, h: 10, fontSize: 10, fontName: "f", isHidden: false })
  const items = [item("a]b", 0), item("[c", 40), item("뒤", 200)]
  applyLinkAnnotations(items, [{ subtype: "Link", url: URL_, rect: [0, 95, 75, 110] }])
  assert.equal(items.map(i => i.text).join(" "), `[a&#93;b &#91;c](${URL_}) 뒤`)
})

test("HTML 표 칸 링크(htmlCellLinks)는 라벨 문자 참조를 [·] 로 보이고, 패치가 읽는 칸 글은 원래대로", () => {
  const t = `칸 ${ESCAPED}`
  const out = htmlCellLinks(`<table>\n<tr><td>${escapeHtmlCellText(t)}</td></tr>\n</table>`)
  assert.ok(out.includes(`<a href="${URL_}">a]b [c</a>`), out)
  const cell = out.match(/<td>([\s\S]*)<\/td>/)![1]
  assert.deepEqual(htmlCellInnerToLines(cell).lines, [t])
})

test("패치 평문: 문단 전체 링크 라벨의 문자 참조는 [·] 로", () => {
  assert.equal(textUnitToPlain(ESCAPED, { type: "paragraph", text: LABEL, href: URL_ }), LABEL)
})

test("마크다운→HWPX: 링크 라벨 문자 참조는 [·] 글로 넣고, 다시 읽으면 같은 마크다운", async () => {
  const md = `전 ${ESCAPED} 후`
  const hwpx = new Uint8Array(await markdownToHwpx(md))
  const xml = await (await JSZip.loadAsync(hwpx)).file("Contents/section0.xml")!.async("string")
  assert.ok(xml.includes(LABEL) && !xml.includes("&amp;#9"), "HWPX 글에 문자 참조가 글자로 들어가면 안 된다")
  const r = await parse(hwpx)
  assert.ok(r.success)
  if (!r.success) return
  assert.equal(r.markdown.trim(), md)
})

test("HWPX 패치 왕복: 문단 전체 링크 라벨을 고치면 [·] 는 글자로 들어가고 다시 읽으면 문자 참조", async () => {
  const zip = await JSZip.loadAsync(new Uint8Array(await markdownToHwpx(`[a&#93;b &#91;c 링크](${URL_})\n\n다른 문단`)))
  // 필드 끝을 빼 문단 전체 href 로 읽히게 한다
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  zip.file("Contents/section0.xml", sec.replace(/<hp:ctrl><hp:fieldEnd[^>]*\/><\/hp:ctrl>/g, ""))
  const hwpx = new Uint8Array(await zip.generateAsync({ type: "uint8array" }))
  const before = await parse(hwpx)
  assert.ok(before.success)
  if (!before.success) return
  assert.equal(before.markdown.split("\n")[0], `[a&#93;b &#91;c 링크](${URL_})`)
  const res = await patchHwpx(hwpx, before.markdown.replace("링크", "누리집"))
  assert.ok(res.success && res.data && res.applied === 1, JSON.stringify(res.skipped))
  const xml = await (await JSZip.loadAsync(res.data!)).file("Contents/section0.xml")!.async("string")
  assert.ok(xml.includes("a]b [c 누리집") && !xml.includes("&amp;#9"), "패치본 글에 문자 참조가 글자로 들어가면 안 된다")
  const after = await parse(res.data!)
  assert.ok(after.success)
  if (!after.success) return
  assert.equal(after.markdown.split("\n")[0], `[a&#93;b &#91;c 누리집](${URL_})`)
})
