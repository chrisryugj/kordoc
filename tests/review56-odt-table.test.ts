/**
 * 56차 리뷰: ODT 표 하나가 행·열 상한을 넘으면 앞뒤 본문까지 문서 전체가 실패하던 결함.
 * 다른 형식처럼 표만 상한에서 자르고 TRUNCATED_TABLE 로 알린다. 글 없는 반복 칸·행은 상한을 넘어도 세지 않는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { budget } from "./time-budget.js"

const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" office:version="1.3"'
async function odt(body: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", "<office:document-content " + NS + "><office:body><office:text>" + body + "</office:text></office:body></office:document-content>")
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}
const cell = (t: string, attrs = "") => "<table:table-cell" + attrs + "><text:p>" + t + "</text:p></table:table-cell>"
const codes = (r: { warnings?: Array<{ code: string }> }) => (r.warnings ?? []).map(w => w.code)

test("ODT 행 10,001개 한 열 표도 앞뒤 본문과 함께 모든 행을 낸다", async () => {
  const rows = Array.from({ length: 10_001 }, (_, i) => "<table:table-row>" + cell("행" + i) + "</table:table-row>").join("")
  const r = await parse(await odt("<text:p>앞 본문</text:p><table:table>" + rows + "</table:table><text:p>뒤 본문</text:p>"))
  // 고치기 전: DECOMPRESSION_BOMB 로 문서 전체 실패
  assert.ok(r.success, !r.success ? r.code + " " + r.error : "")
  if (!r.success) return
  assert.ok(r.markdown.includes("앞 본문") && r.markdown.includes("뒤 본문"))
  assert.equal(r.blocks.find(b => b.type === "table")?.table?.rows, 10_001)
  assert.ok(r.markdown.includes("행10000"))
})

test("ODT 끝 빈 칸 number-columns-repeated 1,023 은 표 크기에 넣지 않고 경고 없이 낸다", async () => {
  const r = await parse(await odt('<text:p>앞 본문</text:p><table:table><table:table-row>' + cell("머리") + cell("둘") + '<table:table-cell table:number-columns-repeated="1023"/></table:table-row><table:table-row table:number-rows-repeated="1048576"><table:table-cell table:number-columns-repeated="1025"/></table:table-row></table:table>'))
  // 고치기 전: 문서 전체 실패
  assert.ok(r.success, !r.success ? r.code + " " + r.error : "")
  if (!r.success) return
  const table = r.blocks.find(b => b.type === "table")?.table
  assert.deepEqual([table?.rows, table?.cols], [1, 2])
  assert.equal(r.warnings, undefined)
})

test("ODT 열 250개 표는 앞 200열만 내고 TRUNCATED_TABLE 로 알린다", async () => {
  const row = "<table:table-row>" + Array.from({ length: 250 }, (_, c) => cell("칸" + c)).join("") + "</table:table-row>"
  const r = await parse(await odt("<text:p>앞 본문</text:p><table:table>" + row + row + "</table:table><text:p>뒤 본문</text:p>"))
  assert.ok(r.success, !r.success ? r.code + " " + r.error : "")
  if (!r.success) return
  assert.ok(r.markdown.includes("앞 본문") && r.markdown.includes("뒤 본문"))
  const table = r.blocks.find(b => b.type === "table")?.table
  assert.deepEqual([table?.rows, table?.cols], [2, 200])
  assert.ok(r.markdown.includes("칸199") && !r.markdown.includes("칸200"))
  assert.ok(codes(r).includes("TRUNCATED_TABLE"), JSON.stringify(r.warnings))
})

test("ODT 반복 값으로 상한을 넘는 글 있는 칸은 펼치지 않고 상한까지만 낸다", async () => {
  const r = await parse(await odt('<table:table><table:table-row>' + cell("가", ' table:number-columns-repeated="1000000"') + '</table:table-row></table:table><text:p>뒤 본문</text:p>'))
  assert.ok(r.success, !r.success ? r.code + " " + r.error : "")
  if (!r.success) return
  assert.equal(r.blocks.find(b => b.type === "table")?.table?.cols, 200)
  assert.ok(r.markdown.includes("뒤 본문"))
  assert.ok(codes(r).includes("TRUNCATED_TABLE"))
})

test("ODT 한 열 표 끝 빈 행 50만 개 반복은 펼치지 않는다", async () => {
  const t0 = performance.now()
  const r = await parse(await odt('<table:table><table:table-row>' + cell("머리") + '</table:table-row><table:table-row table:number-rows-repeated="500000"><table:table-cell/></table:table-row></table:table>'))
  assert.ok(r.success, !r.success ? r.code + " " + r.error : "")
  if (!r.success) return
  assert.equal(r.blocks.find(b => b.type === "table")?.table?.rows, 1)
  assert.equal(r.warnings, undefined)
  assert.ok(performance.now() - t0 < budget(2000))
})
