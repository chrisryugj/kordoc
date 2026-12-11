/**
 * 61차 리뷰: DOCX 표(그리고 같은 buildTable 을 예산 없이 부르던 PPTX·ODT·HWPML·차트 표)는 HWP3·HWP5·HWPX 처럼 claimTableCells
 * (격자가 칸 수의 64배를 넘거나 문서 누계 200만 칸을 넘으면 표를 세우지 않음)를 묻지 않았다. 첫 행만 칸 200개이고 나머지 9,999행이
 * 칸 하나인 표는 칸 10,200개로 200만 칸 격자를 깔았다가 끝 빈 열을 잘라 10000×1 로 냈고 표마다 되풀이됐다
 * (표 32개 59KB 5.7초·RSS 2,850MB, 같은 행 수 대조는 2.1초·1,091MB). 이제 문서마다 표 칸 예산 하나에 묻고, 안 되면 칸 글을 문단으로 낸다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

const CHILD = fileURLToPath(new URL("./review61-docx-ragged-child.ts", import.meta.url))
const run = (tables: number, wide: number): { ms: number; maxRssMB: number; ok: boolean } =>
  JSON.parse(execFileSync(process.execPath, ["--import", "tsx", CHILD, String(tables), String(wide)], { encoding: "utf8", timeout: 120_000 }).trim().split("\n").pop()!)

test("DOCX: 첫 행만 넓은 1만 행 표 넷은 같은 행 수 대조보다 메모리를 300MB 넘게 더 쓰지 않는다", { timeout: 300_000 }, () => {
  const control = run(4, 1), ragged = run(4, 200)
  assert.ok(control.ok && ragged.ok)
  // 고치기 전: 표마다 200만 칸 격자(표 여덟에 대조 451MB, 첫 행 200칸 1,364MB)
  assert.ok(ragged.maxRssMB - control.maxRssMB < 300, `대조 ${control.maxRssMB}MB·${control.ms}ms, 첫 행 200칸 ${ragged.maxRssMB}MB·${ragged.ms}ms`)
})

// 작은 꼴: 첫 행 칸 200개 + 칸 하나인 행 100개 → 격자 101 × 200 = 20,200칸, 칸 300개(64배 = 19,200 초과)
const ROWS = 100, WIDE = 200
const texts = ["머리", ...Array.from({ length: ROWS }, (_, i) => `행${i + 1}`)]
const noTable = (blocks: IRBlock[]): void => {
  assert.equal(blocks.some(b => b.type === "table"), false, "격자가 칸 수의 64배를 넘는 표는 세우지 않는다")
  const paras = blocks.filter(b => b.type === "paragraph").map(b => b.text)
  for (const t of texts) assert.ok(paras.includes(t), `칸 글 "${t}" 가 문단으로 남는다`)
}
const budgetWarned = (w?: Array<{ code: string; message: string }>): boolean => (w ?? []).some(x => x.code === "TRUNCATED_TABLE" && /64배/.test(x.message))
const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer

test("DOCX: 칸 수의 64배를 넘는 격자 표는 칸 글 문단으로", async () => {
  const cell = (t: string) => `<w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`
  const first = "<w:tr>" + Array.from({ length: WIDE }, (_, c) => cell(c === 0 ? texts[0] : "")).join("") + "</w:tr>"
  const rest = texts.slice(1).map(t => "<w:tr>" + cell(t) + "</w:tr>").join("")
  const z = new JSZip()
  z.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  z.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
  z.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl>${first}${rest}</w:tbl></w:body></w:document>`)
  const r = await parse(ab(await z.generateAsync({ type: "uint8array" })))
  assert.ok(r.success)
  noTable(r.blocks)
  assert.ok(budgetWarned(r.warnings), JSON.stringify(r.warnings))
})

test("PPTX: 칸 수의 64배를 넘는 격자 표는 칸 글 문단으로", async () => {
  const NS = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  const tc = (t: string) => `<a:tc><a:txBody><a:bodyPr/>${t ? `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>` : "<a:p/>"}</a:txBody></a:tc>`
  const rows = `<a:tr h="1">${Array.from({ length: WIDE }, (_, c) => tc(c === 0 ? texts[0] : "")).join("")}</a:tr>` + texts.slice(1).map(t => `<a:tr h="1">${tc(t)}</a:tr>`).join("")
  const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/>`
    + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  const z = new JSZip()
  z.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`)
  z.file("ppt/presentation.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId10"/></p:sldIdLst></p:presentation>`)
  z.file("ppt/_rels/presentation.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId10" Type="${REL}/slide" Target="slides/slide1.xml"/></Relationships>`)
  z.file("ppt/slides/slide1.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${table}</p:spTree></p:cSld></p:sld>`)
  z.file("ppt/slides/_rels/slide1.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`)
  const r = await parse(ab(await z.generateAsync({ type: "uint8array" })))
  assert.ok(r.success)
  noTable(r.blocks)
  assert.ok(budgetWarned(r.warnings), JSON.stringify(r.warnings))
})

test("ODT: 칸 수의 64배를 넘는 격자 표는 칸 글 문단으로", async () => {
  const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" office:version="1.3"'
  const cell = (t: string) => "<table:table-cell><text:p>" + t + "</text:p></table:table-cell>"
  const rows = "<table:table-row>" + Array.from({ length: WIDE }, (_, c) => cell(c === 0 ? texts[0] : "")).join("") + "</table:table-row>"
    + texts.slice(1).map(t => "<table:table-row>" + cell(t) + "</table:table-row>").join("")
  const z = new JSZip()
  z.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  z.file("content.xml", "<office:document-content " + NS + "><office:body><office:text><table:table>" + rows + "</table:table></office:text></office:body></office:document-content>")
  const r = await parse(ab(await z.generateAsync({ type: "uint8array" })))
  assert.ok(r.success)
  noTable(r.blocks)
  assert.ok(budgetWarned(r.warnings), JSON.stringify(r.warnings))
})

test("HWPML: 칸 수의 64배를 넘는 격자 표는 칸 글 문단으로", async () => {
  const cell = (r: number, c: number, t: string) => `<CELL ColAddr="${c}" RowAddr="${r}" ColSpan="1" RowSpan="1"><PARALIST><P><TEXT><CHAR>${t}</CHAR></TEXT></P></PARALIST></CELL>`
  const rows = "<ROW>" + Array.from({ length: WIDE }, (_, c) => cell(0, c, c === 0 ? texts[0] : "")).join("") + "</ROW>"
    + texts.slice(1).map((t, i) => "<ROW>" + cell(i + 1, 0, t) + "</ROW>").join("")
  const xml = `<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.8"><HEAD/><BODY><SECTION Id="0"><P><TEXT><TABLE>${rows}</TABLE></TEXT></P></SECTION></BODY></HWPML>`
  const r = await parse(new TextEncoder().encode(xml).buffer as ArrayBuffer)
  assert.ok(r.success)
  noTable(r.blocks)
  assert.ok(budgetWarned(r.warnings), JSON.stringify(r.warnings))
})

test("차트 표(charts 옵션)도 문서 표 칸 예산에 든다: 항목 2천 × 빈 계열 199 는 표 대신 글 문단으로", async () => {
  const C = `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`
  const cats = Array.from({ length: 2000 }, (_, i) => `항목${i}`)
  const pts = `<c:ptCount val="${cats.length}"/>${cats.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}`
  const chart = `<?xml version="1.0" encoding="UTF-8"?><c:chartSpace ${C}><c:chart><c:plotArea><c:barChart><c:barDir val="col"/>`
    + `<c:ser><c:cat><c:strRef><c:strCache>${pts}</c:strCache></c:strRef></c:cat></c:ser>` + "<c:ser/>".repeat(198) + `</c:barChart></c:plotArea></c:chart></c:chartSpace>`
  const zip = await JSZip.loadAsync(await markdownToHwpx("MARKERTEXT"))
  const sec = (await zip.file("Contents/section0.xml")!.async("string")).replace("<hp:t>MARKERTEXT</hp:t>", () => `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/ooxmlchart"><hp:chart id="1" chartIDRef="Chart/chart1.xml"><hp:sz width="30000" height="18000"/><hp:pos treatAsChar="1"/></hp:chart></hp:case></hp:switch>`)
  zip.file("Contents/section0.xml", sec)
  zip.file("Chart/chart1.xml", chart)
  const r = await parse(ab(await zip.generateAsync({ type: "uint8array" })), { charts: true })
  assert.ok(r.success)
  assert.equal(r.blocks.some(b => b.type === "table"), false)
  const paras = r.blocks.filter(b => b.type === "paragraph").map(b => b.text ?? "")
  // 캡션, 계열 이름 한 줄, 항목마다 한 줄
  assert.ok(paras.includes("항목0") && paras.includes("항목1999"), "항목이 줄마다 문단으로 남는다")
  assert.ok(paras.some(t => t.startsWith("계열 1 계열 2") && t.endsWith("계열 199")), "계열 이름 줄")
  assert.ok(paras.length <= 2002, `문단 ${paras.length}개(항목 수 + 2 안)`)
  assert.ok(budgetWarned(r.warnings), JSON.stringify(r.warnings))
})
