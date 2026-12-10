/**
 * 56차 리뷰: IR 이스케이프 규약(리터럴 $ → \$, 글자 "<sub>" → \<sub>)이 빠진 자리.
 *  - XLSX 도형·글상자 글(xlsx/sheet-charts.ts sheetShapeTexts), XLS 글상자 TXO(xls/notes.ts sheetTextObjects): 칸 글은 \$ 인데 도형 글은 날 $·날 <sub>
 *  - HWPML 본문·칸 글(hwpml/parser.ts collectCharText): escapeLiteralTags 만 걸고 escapeLiteralDollar 는 없어 "$10 ~ $20" 이 수식 스팬
 *  - 링크 라벨: XLSX 칸 링크(xlsx/sheet-links.ts)·PPTX 글 링크(pptx/parser.ts paragraphText)가 "]" 를 그대로 넣어 "[a]b](주소)" 로 링크가 깨졌다
 *    (ODT 는 &#91;·&#93; 로 바꾼다). XLSX 는 "[" 로 시작하는 칸 글에는 링크를 아예 걸지 않았다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { xlsx, pptx, pptxSp, xls, label, rec } from "./review56-ooxml-xls.js"

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const DOLLAR = "가격 $10 ~ $20, 글자 &lt;sub&gt;x&lt;/sub&gt;"
const rawDollar = (md: string) => /(?<!\\)\$10/.test(md)
const rawSub = (md: string) => /(?<!\\)<sub>x/.test(md)

test("XLSX 도형 글의 $ 와 <sub> 는 \\$·\\<sub> 로 담는다", async () => {
  const file = await xlsx({
    sheetXml: '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>칸</t></is></c></row></sheetData><drawing r:id="rId8"/>',
    files: {
      "xl/worksheets/_rels/sheet1.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId8" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`,
      "xl/drawings/drawing1.xml": `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor><xdr:sp><xdr:txBody><a:p><a:r><a:t>${DOLLAR}</a:t></a:r></a:p></xdr:txBody></xdr:sp></xdr:twoCellAnchor></xdr:wsDr>`,
    },
  })
  const r = await parse(file)
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(!rawDollar(r.markdown) && !rawSub(r.markdown), r.markdown)
  assert.ok(r.markdown.includes("\\$10") && r.markdown.includes("\\$20") && r.markdown.includes("\\<sub>x\\</sub>"), r.markdown)
})

test("XLS 글상자(TXO) 글의 $ 와 <sub> 는 \\$·\\<sub> 로 담는다", async () => {
  const text = "가격 $10 ~ $20, 글자 <sub>x</sub>"
  const obj = Buffer.alloc(26); obj.writeUInt16LE(0x15, 0); obj.writeUInt16LE(0x12, 2); obj.writeUInt16LE(6, 4); obj.writeUInt16LE(1, 6)
  const txo = Buffer.alloc(18); txo.writeUInt16LE(text.length, 10)
  const r = await parse(xls({ sheet: [label(0, 0, "칸"), rec(0x005d, obj), rec(0x01b6, txo), rec(0x003c, Buffer.concat([Buffer.from([1]), Buffer.from(text, "utf16le")]))] }))
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(!rawDollar(r.markdown) && !rawSub(r.markdown), r.markdown)
  assert.ok(r.markdown.includes("\\$10") && r.markdown.includes("\\$20") && r.markdown.includes("\\<sub>x\\</sub>"), r.markdown)
})

test("HWPML 본문·칸 글의 리터럴 $ 는 \\$ 로 담는다", async () => {
  const P = (t: string) => `<P ParaShape="0"><TEXT CharShape="0"><CHAR>${t}</CHAR></TEXT></P>`
  const xml = `<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.8"><HEAD/><BODY><SECTION Id="0">${P("가격은 $10 ~ $20 이다")}` +
    `<P ParaShape="0"><TEXT CharShape="0"><TABLE><ROW><CELL ColAddr="0" RowAddr="0"><PARALIST>${P("칸 $5 ~ $6")}</PARALIST></CELL><CELL ColAddr="1" RowAddr="0"><PARALIST>${P("b")}</PARALIST></CELL></ROW></TABLE></TEXT></P></SECTION></BODY></HWPML>`
  const r = await parse(new TextEncoder().encode(xml).buffer)
  assert.ok(r.success)
  if (!r.success) return
  assert.equal(r.fileType, "hwpml")
  assert.ok(!/(?<!\\)\$10/.test(r.markdown) && !/(?<!\\)\$5/.test(r.markdown), r.markdown)
  assert.ok(r.markdown.includes("\\$10") && r.markdown.includes("\\$6"), r.markdown)
})

test("XLSX 칸 링크 라벨의 [·] 는 문자 참조로, [ 로 시작하는 칸 글도 링크를 건다", async () => {
  const file = await xlsx({
    sheetXml: '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>[참고] 자료</t></is></c><c r="B1" t="inlineStr"><is><t>a]b 링크</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A1" r:id="rId9"/><hyperlink ref="B1" r:id="rId9"/><hyperlink ref="B1" r:id="rId9"/></hyperlinks>',
    files: { "xl/worksheets/_rels/sheet1.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="${REL}/hyperlink" Target="https://example.com/x" TargetMode="External"/></Relationships>` },
  })
  const r = await parse(file)
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(!r.markdown.includes("[a]b 링크]("), `라벨 ] 그대로: ${r.markdown}`)
  assert.equal((r.markdown.match(/\]\(https:\/\/example\.com\/x\)/g) ?? []).length, 2, `링크 2개여야(같은 칸 두 번은 한 번): ${r.markdown}`)
  assert.ok(r.markdown.includes("[&#91;참고&#93; 자료](https://example.com/x)") && r.markdown.includes("[a&#93;b 링크](https://example.com/x)"), r.markdown)
})

test("PPTX 글 링크 라벨의 [·] 는 문자 참조로", async () => {
  const file = await pptx({
    spTree: pptxSp('<a:p><a:r><a:rPr><a:hlinkClick r:id="rId5"/></a:rPr><a:t>a]b [c</a:t></a:r></a:p>'),
    slideRels: `<Relationship Id="rId5" Type="${REL}/hyperlink" Target="https://example.com/x" TargetMode="External"/>`,
  })
  const r = await parse(file)
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(!r.markdown.includes("[a]b [c]("), r.markdown)
  assert.ok(r.markdown.includes("[a&#93;b &#91;c](https://example.com/x)"), r.markdown)
})
