/**
 * 56차 리뷰: 작은 입력 하나를 여러 번 펼쳐 출력·메모리가 입력 크기와 무관하게 커지던 결함.
 * 시험 크기는 고치기 전 코드에서도 1GB 안에서 끝나도록 작게 잡았다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { xlsx, xls, label, labelSst, sstOne, pptx, pptxSp } from "./review56-amp-build.js"

/** 통합 문서 시트 표 글자 예산(xlsx/sheet-blocks MAX_SHEET_TEXT) */
const MAX_SHEET_TEXT = 16 * 1024 * 1024
const codes = (r: { warnings?: Array<{ code: string }> }) => (r.warnings ?? []).map(w => w.code)

test("XLSX 공유 문자열 하나를 칸 400개가 가리켜도 표 글은 통합 문서 글자 예산 안에서 멈추고 경고한다", async () => {
  const cells = Array.from({ length: 400 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>0</v></c><c r="B${i + 1}" t="inlineStr"><is><t>행${i + 1}</t></is></c></row>`).join("")
  const file = await xlsx({ sheetXml: `<sheetData>${cells}</sheetData>`, sharedStrings: `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>${"가".repeat(50_000)}</t></si></sst>` })
  assert.ok(file.byteLength < 20_000)
  const r = await parse(file)
  assert.ok(r.success)
  if (!r.success) return
  // 고치기 전: 칸 400개 × 5만 자 = 2,000만 자, 경고 없음
  assert.ok(r.markdown.length < MAX_SHEET_TEXT + 100_000, `마크다운 ${r.markdown.length}자`)
  assert.ok(codes(r).includes("PARTIAL_PARSE"), JSON.stringify(r.warnings))
  // 예산 안의 앞 행은 그대로 남는다
  assert.ok(r.markdown.includes("행1 |") && r.markdown.includes("행300 |"))
  assert.ok(!r.markdown.includes("행400 |"))
})

test("XLS SST 문자열 하나(65,535자)를 LABELSST 칸 300개가 가리켜도 글자 예산에서 멈추고 경고한다", async () => {
  const r = await parse(xls({ globals: sstOne(65_535, 300), sheet: Array.from({ length: 300 }, (_, i) => labelSst(i, 0, 0)) }))
  assert.ok(r.success)
  if (!r.success) return
  // 고치기 전: 1,966만 자, 경고 없음
  assert.ok(r.markdown.length < MAX_SHEET_TEXT + 100_000, `마크다운 ${r.markdown.length}자`)
  assert.ok(codes(r).includes("PARTIAL_PARSE"), JSON.stringify(r.warnings))
})

test("글자 예산 안의 보통 시트는 경고 없이 그대로 낸다", async () => {
  const cells = Array.from({ length: 50 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>0</v></c></row>`).join("")
  const r = await parse(await xlsx({ sheetXml: `<sheetData>${cells}</sheetData>`, sharedStrings: `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>${"가".repeat(1000)}</t></si></sst>` }))
  assert.ok(r.success)
  if (!r.success) return
  assert.equal(r.warnings, undefined)
  assert.equal(r.blocks.find(b => b.type === "table")?.table?.rows, 50)
})

test("XLSX 시트 20개가 같은 시트 파트를 가리키면 한 번만 읽고 나머지 시트는 경고한다", async () => {
  const rows = Array.from({ length: 500 }, (_, r) => "<row r=\"" + (r + 1) + "\"><c r=\"A" + (r + 1) + "\" t=\"inlineStr\"><is><t>v" + r + "</t></is></c></row>").join("")
  const one = await parse(await xlsx({ sheetXml: "<sheetData>" + rows + "</sheetData>" }))
  const r = await parse(await xlsx({ sheetXml: "<sheetData>" + rows + "</sheetData>", sheetCount: 20 }))
  assert.ok(one.success && r.success)
  if (!one.success || !r.success) return
  // 고치기 전: 같은 표 20벌
  assert.equal(r.blocks.filter(b => b.type === "table").length, 1)
  assert.ok(r.markdown.length < one.markdown.length * 2, "시트 하나 " + one.markdown.length + "자 → 별칭 20개 " + r.markdown.length + "자")
  assert.equal(codes(r).filter(c => c === "PARTIAL_PARSE").length, 19)
  assert.equal(r.metadata?.pageCount, 20)
})

test("XLSX 시트 별칭에서 쪽 범위가 뒤 시트만 고르면 그 시트를 읽는다", async () => {
  const r = await parse(await xlsx({ sheetXml: "<sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>값</t></is></c></row></sheetData>", sheetCount: 3 }), { pages: "2" })
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("값"))
  assert.equal(r.warnings, undefined)
})

test("XLS BoundSheet 20개가 같은 시트 자리를 가리키면 한 번만 읽고 나머지 시트는 경고한다", async () => {
  const sheet = Array.from({ length: 500 }, (_, i) => label(Math.floor(i / 10), i % 10, "v" + i))
  const r = await parse(xls({ sheet, sheetCount: 20 }))
  assert.ok(r.success)
  if (!r.success) return
  // 고치기 전: 같은 표 20벌
  assert.equal(r.blocks.filter(b => b.type === "table").length, 1)
  assert.equal(codes(r).filter(c => c === "PARTIAL_PARSE").length, 19)
})

test("PPTX 슬라이드 50장이 같은 slide1.xml 을 가리키면 한 번만 읽고 나머지 장은 경고한다", async () => {
  const para = "<a:p><a:r><a:t>" + "가".repeat(1000) + "</a:t></a:r></a:p>"
  const one = await parse(await pptx({ spTree: pptxSp(para.repeat(20)), slideCount: 1 }))
  const r = await parse(await pptx({ spTree: pptxSp(para.repeat(20)), slideCount: 50 }))
  assert.ok(one.success && r.success)
  if (!one.success || !r.success) return
  // 고치기 전: 같은 글 50벌
  assert.equal(r.markdown, one.markdown)
  assert.equal(codes(r).filter(c => c === "PARTIAL_PARSE").length, 49)
  assert.equal(r.metadata?.pageCount, 50)
  // 쪽 범위가 뒤 별칭 장만 고르면 그 장을 읽는다
  const p3 = await parse(await pptx({ spTree: pptxSp(para), slideCount: 5 }), { pages: "3" })
  assert.ok(p3.success && p3.markdown.includes("가가가") && !p3.warnings)
})

test("PPTX 서로 다른 슬라이드 여럿이 같은 노트 파트를 가리키면 노트는 한 번만 낸다", async () => {
  const PML = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  const rels = (body: string) => '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + body + "</Relationships>"
  const n = 30
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file("ppt/presentation.xml", "<p:presentation " + PML + "><p:sldIdLst>" + Array.from({ length: n }, (_, i) => '<p:sldId id="' + (256 + i) + '" r:id="rId' + (i + 1) + '"/>').join("") + "</p:sldIdLst></p:presentation>")
  zip.file("ppt/_rels/presentation.xml.rels", rels(Array.from({ length: n }, (_, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + REL + '/slide" Target="slides/slide' + (i + 1) + '.xml"/>').join("")))
  for (let i = 1; i <= n; i++) {
    zip.file("ppt/slides/slide" + i + ".xml", "<p:sld " + PML + "><p:cSld><p:spTree>" + pptxSp("<a:p><a:r><a:t>장" + i + "</a:t></a:r></a:p>") + "</p:spTree></p:cSld></p:sld>")
    zip.file("ppt/slides/_rels/slide" + i + ".xml.rels", rels('<Relationship Id="rId9" Type="' + REL + '/notesSlide" Target="../notesSlides/notesSlide1.xml"/>'))
  }
  zip.file("ppt/notesSlides/notesSlide1.xml", "<p:notes " + PML + '><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="n"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>' + "노".repeat(5000) + "</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>")
  const r = await parse(await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" }))
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("장1") && r.markdown.includes("장30"))
  // 고치기 전: 같은 노트 30벌
  assert.equal(r.markdown.split("발표자 노트").length - 1, 1)
  assert.equal(codes(r).filter(c => c === "PARTIAL_PARSE").length, n - 1)
})
