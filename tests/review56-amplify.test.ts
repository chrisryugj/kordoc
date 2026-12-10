/**
 * 56차 리뷰: 작은 입력 하나를 여러 번 펼쳐 출력·메모리가 입력 크기와 무관하게 커지던 결함.
 * 시험 크기는 고치기 전 코드에서도 1GB 안에서 끝나도록 작게 잡았다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { xlsx, xls, labelSst, sstOne } from "./review56-amp-build.js"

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
