/**
 * 재현: XLSX 시트가 100개를 넘으면 101번째부터 경고 없이 빠진다(MAX_SHEETS, xlsx/parser.ts processedSheets).
 * 표 행 상한은 TRUNCATED_TABLE 경고를 내는데 시트 상한은 알림이 없다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeXlsx, inlineCell } from "./review46-ooxml.js"

test("결함: 시트 120개 중 101~120 번째 글이 경고 없이 빠진다", async () => {
  const sheets = Array.from({ length: 120 }, (_, i) => ({ name: `S${i + 1}`, rows: `<row r="1">${inlineCell("A1", `값${i + 1}끝`)}</row>` }))
  const r = await parse(await makeXlsx(sheets))
  assert.ok(r.success)
  if (!r.success) return
  const missing = sheets.map((_, i) => `값${i + 1}끝`).filter(t => !r.markdown.includes(t))
  // 기대: 모두 내거나, 빠졌다면 경고로 알린다
  const warned = (r.warnings ?? []).some(w => /시트/.test(w.message) && /100|초과|상한/.test(w.message))
  assert.ok(missing.length === 0 || warned, `시트 ${missing.length}개(${missing[0]}…)가 알림 없이 빠졌다`)
})
