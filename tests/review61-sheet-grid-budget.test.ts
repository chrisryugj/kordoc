/**
 * 61차 리뷰: XLS·XLSX 시트 표는 시트마다 칸 상한(200만)과 통합 문서 글자 예산(1,600만 자)만 있고, 글 있는 행·열을 다 남겨 펴는 빈 칸은
 * 어디에도 세지 않았다. 행마다 칸 하나를 열 r % 256 에 둔 시트(칸 7,812개)는 표가 7,812행 × 256열 = 200만 칸(거의 빈 칸)이 됐고,
 * 시트를 늘리면 그만큼 곱으로 커졌다(XLSX 163KB 시트 4개 20.5초·RSS 1.7GB, XLS 443KB 시트 4개 20.9초·1.65GB).
 * 이제 HWP·HWPX 표처럼 통합 문서마다 표 칸 예산 하나(claimTableCells)에 묻고, 안 되면 표 대신 칸 글을 문단으로 낸다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { sheetToBlocks, MAX_SHEET_TEXT } from "../src/xlsx/sheet-blocks.js"
import { MAX_TABLE_CELLS } from "../src/table/builder.js"
import type { IRBlock, ParseWarning } from "../src/types.js"
import { budget } from "./time-budget.js"

async function diagXlsx(sheets: number, rows: number): Promise<ArrayBuffer> {
  const col = (c: number): string => { let s = ""; c++; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26) } return s }
  const z = new JSZip()
  const ids = Array.from({ length: sheets }, (_, k) => k + 1)
  z.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${ids.map(k => `<Override PartName="/xl/worksheets/sheet${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`)
  z.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`)
  z.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${ids.map(k => `<sheet name="S${k}" sheetId="${k}" r:id="rId${k}"/>`).join("")}</sheets></workbook>`)
  z.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${ids.map(k => `<Relationship Id="rId${k}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${k}.xml"/>`).join("")}</Relationships>`)
  const body = Array.from({ length: rows }, (_, r) => `<row r="${r + 1}"><c r="${col(r % 256)}${r + 1}"><v>${r + 1}</v></c></row>`).join("")
  for (const k of ids) z.file(`xl/worksheets/sheet${k}.xml`, `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`)
  const u8 = await z.generateAsync({ type: "uint8array", compression: "DEFLATE" })
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer
}

const tableCells = (blocks: IRBlock[]): number => blocks.reduce((n, b) => n + (b.type === "table" && b.table ? b.table.rows * b.table.cols : 0), 0)

test("행마다 칸 하나인 시트(1,000행 × 256열 격자)는 표 대신 칸 글 1,000개를 문단으로 낸다", async () => {
  const r = await parse(await diagXlsx(1, 1000))
  assert.ok(r.success)
  const cells = tableCells(r.blocks)
  assert.ok(cells <= 64 * 1000, `표 칸 ${cells.toLocaleString("en-US")} (글 있는 칸 1,000개)`)
  const paras = r.blocks.filter(b => b.type === "paragraph")
  assert.equal(paras.length, 1000, "칸 글은 하나도 빠지지 않는다")
  assert.equal(paras[0].text, "1")
  assert.equal(paras[999].text, "1000")
  assert.ok(r.warnings?.some(w => w.code === "TRUNCATED_TABLE" && /S1/.test(w.message)), "시트 이름을 적은 경고")
})

test("빈 칸이 거의 전부인 시트 둘(칸 7,812개씩): 통합 문서 표 칸 합이 200만을 넘지 않고 빨리 끝난다", { timeout: 120_000 }, async () => {
  const buf = await diagXlsx(2, 7812)
  const t0 = performance.now()
  const r = await parse(buf)
  const ms = performance.now() - t0
  assert.ok(r.success)
  const cells = tableCells(r.blocks)
  assert.ok(cells <= MAX_TABLE_CELLS, `표 칸 합 ${cells.toLocaleString("en-US")} (실제 글 칸 15,624개), 마크다운 ${r.markdown.length.toLocaleString("en-US")}자`)
  assert.equal(r.blocks.filter(b => b.type === "paragraph").length, 15624)
  assert.ok(ms < budget(3000), `${ms.toFixed(0)}ms (고치기 전 10.3초)`)
})

test("통합 문서 표 칸 누계가 상한에 닿으면 다음 시트 표는 문단으로 낸다(누계 예산은 시트끼리 함께 쓴다)", () => {
  const rows = new Map<number, string[]>([[0, ["가", "나"]], [1, ["다", "라"]]])
  const warnings: ParseWarning[] = []
  const textBudget = { left: MAX_SHEET_TEXT, cells: { used: MAX_TABLE_CELLS - 3, refused: 0 } }
  const blocks = sheetToBlocks("뒤 시트", rows, 1, [], 1, warnings, false, textBudget)
  assert.deepEqual(blocks.map(b => b.type), ["heading", "paragraph", "paragraph", "paragraph", "paragraph"])
  assert.deepEqual(blocks.slice(1).map(b => b.text), ["가", "나", "다", "라"])
  assert.equal(textBudget.cells.refused, 1)
  // 남은 예산 안이면 표로 세우고 누계에 더한다
  const fits = { left: MAX_SHEET_TEXT, cells: { used: MAX_TABLE_CELLS - 4, refused: 0 } }
  const ok = sheetToBlocks("앞 시트", rows, 1, [], 0, [], false, fits)
  assert.equal(ok[1]?.type, "table")
  assert.equal(fits.cells.used, MAX_TABLE_CELLS)
})
