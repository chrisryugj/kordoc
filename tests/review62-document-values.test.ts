import assert from "node:assert/strict"
import { test } from "node:test"
import { compare, markdownToHwpx, parse } from "../src/index.js"
import { sheetToBlocks } from "../src/xlsx/sheet-blocks.js"
import { makeXlsx, makeDocx, p, blipPara, IMAGE_REL } from "./review46-ooxml.js"

const bytes = (b: Buffer) => Uint8Array.from(b).buffer
const sheet = (v: number | string) => ({ name: "S", rows: `<row r="1"><c r="A1" s="1"><v>${v}</v></c></row>` })

test("XFD 열만 있는 시트는 비어 있는 앞 열을 매번 확인하지 않는다", () => {
  let probes = 0
  const cells: string[] = []
  cells[16_383] = "열 끝"
  const row = new Proxy(cells, { has: (arr, k) => { probes++; return k in arr } })
  const blocks = sheetToBlocks("S", new Map([[0, row]]), 16_383, [], 0, [], false, { left: 100 })
  assert.equal(blocks[1].table?.cells[0][0].text, "열 끝")
  assert.deepEqual(blocks[1].table?.sourceCols, [16_383])
  assert.ok(probes < 100, `빈 열 접근 ${probes}회`)
})

test("XLSX 소수 서식의 정수는 자릿수가 바뀌지 않는다. 지수로 쓴 전화번호도 앞 0을 채운다", async () => {
  for (const code of ["0.000", "00.00", "0.0000", "000-0000-0000"]) {
    const style = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="${code}"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`
    const doc = async (n: number | string) => bytes(await makeXlsx([sheet(n)], { files: { "xl/styles.xml": style } }))
    const phone = code.startsWith("000-")
    const a = await doc(phone ? "1.023456789E9" : 1234)
    const r = await parse(a)
    assert.ok(r.success)
    assert.equal(r.blocks[1].table?.cells[0][0].text, phone ? "010-2345-6789" : "1234", code)
    if (!phone) assert.equal((await compare(a, await doc(1.234))).stats.unchanged, 1)
  }
})

test("101번째 시트를 못 읽으면 두 문서가 같다고 판정하지 않는다", async () => {
  const workbook = async (last: number) => bytes(await makeXlsx(Array.from({ length: 101 }, (_, i) => ({ ...sheet(i === 100 ? last : i), name: `S${i + 1}` }))))
  await assert.rejects(compare(await workbook(1234), await workbook(1.234)), /101개.*100개/)
})

test("DOCX 삭제 추적 행과 옛 이동 자리의 글·그림·수식은 최종본에서 빠진다", async () => {
  const tr = (body: string, del = "") => `<w:tr>${del}<w:tc>${body}</w:tc></w:tr>`
  const deletion = '<w:trPr><w:del w:id="1" w:author="K"/></w:trPr>'
  const math = "<m:oMath><m:r><m:t>500</m:t></m:r></m:oMath>"
  const moved = `<w:p><w:moveFrom w:id="2" w:author="K">${math}</w:moveFrom><w:moveTo w:id="3" w:author="K">${math}</w:moveTo></w:p>`
  const doc = async (del: string) => bytes(await makeDocx(`<w:tbl>${tr(p("계약금액"))}${tr(p("이전 100만 원") + blipPara("img"), del)}${tr(p("최종 200만 원"))}</w:tbl>${moved}`, {
    relationships: `<Relationship Id="img" Type="${IMAGE_REL}" Target="media/a.png"/>`,
    files: { "word/media/a.png": new Uint8Array([137, 80, 78, 71]) },
  }))
  const a = await doc(""), b = await doc(deletion)
  const r = await parse(b)
  assert.ok(r.success)
  assert.doesNotMatch(r.markdown, /이전|image/)
  assert.match(r.markdown, /최종 200만 원/)
  assert.equal(r.images, undefined)
  assert.equal(r.markdown.match(/500/g)?.length, 1)
  assert.ok((await compare(a, b)).stats.modified > 0)
})

test("DOCX 같은 실행 안에서 쪽이 갈려도 요청한 쪽의 글만 읽는다", async () => {
  const doc = bytes(await makeDocx("<w:p><w:r><w:t>첫쪽</w:t><w:lastRenderedPageBreak/><w:t>둘째쪽</w:t></w:r></w:p>", {
    files: { "docProps/app.xml": '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>2</Pages></Properties>' },
  }))
  for (const [pages, expected] of [["1", "첫쪽"], ["2", "둘째쪽"]]) {
    const r = await parse(doc, { pages })
    assert.ok(r.success)
    assert.equal(r.markdown.trim(), expected)
  }
})

test("DOCX 여러 쪽에 걸친 표는 시작 쪽에 두고 근사 경계를 알린다", async () => {
  const doc = bytes(await makeDocx('<w:tbl><w:tr><w:tc><w:p><w:r><w:t>첫쪽</w:t><w:lastRenderedPageBreak/><w:t>둘째쪽</w:t></w:r></w:p></w:tc></w:tr></w:tbl>', {
    files: { "docProps/app.xml": '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>2</Pages></Properties>' },
  }))
  const r = await parse(doc, { pages: "2" })
  assert.ok(r.success)
  assert.ok(r.warnings?.some(w => w.code === "PAGE_BOUNDARY_APPROXIMATE"))
})

test("DOCX를 HWPX로 바꿔도 위첨자 10의 4제곱이 104가 되지 않는다", async () => {
  const doc = bytes(await makeDocx('<w:p><w:r><w:t>상한 10</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>4</w:t></w:r><w:r><w:t>원</w:t></w:r></w:p>'))
  const r = await parse(doc)
  assert.ok(r.success)
  const out = await parse(await markdownToHwpx(r.markdown))
  assert.ok(out.success)
  assert.match(out.markdown, /상한 10(?:<sup>4<\/sup>|\^4)원/)
})

test("OCR을 끄고 스캔한 두 문서를 읽지 못했으면 빈 본문을 같다고 보지 않는다", async () => {
  const { scanPdf } = await import("./fixtures/scan-pdf.js")
  await assert.rejects(compare(scanPdf(1), scanPdf(2), { ocr: false }), /비교를 중단.*OCR/)
})
