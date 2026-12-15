/**
 * 재현: 백분율 서식 칸(내장 numFmtId 9 "0%"·10 "0.00%", 사용자 "0.0%")은 엑셀 화면에 12.3% 로 보이는데 원시값 0.123 이 나온다.
 * 날짜·0 채움 서식만 화면 값으로 바꾸고(xlsx/parser.ts 날짜·digitXfs) 백분율은 그대로 둬 값의 크기가 100배 달라 읽힌다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeXlsx, inlineCell } from "./review46-ooxml.js"

const STYLES = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts>
<cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="9"/><xf numFmtId="10"/><xf numFmtId="164"/></cellXfs></styleSheet>`

test("결함: 백분율 서식 칸이 원시 소수로 나온다", async () => {
  const rows = `<row r="1">${inlineCell("A1", "구분")}${inlineCell("B1", "증감률")}</row>`
    + `<row r="2">${inlineCell("A2", "가")}<c r="B2" s="1"><v>0.25</v></c></row>`
    + `<row r="3">${inlineCell("A3", "나")}<c r="B3" s="2"><v>0.1234</v></c></row>`
    + `<row r="4">${inlineCell("A4", "다")}<c r="B4" s="3"><v>0.056</v></c></row>`
  // 옵션(기본 끔)을 켜면 화면처럼, 끄면 원래 값 그대로
  const off = await parse(await makeXlsx([{ name: "S", rows }], { files: { "xl/styles.xml": STYLES } }))
  assert.ok(off.success && off.markdown.includes("0.25"))
  const r = await parse(await makeXlsx([{ name: "S", rows }], { files: { "xl/styles.xml": STYLES } }), { xlsxPercent: true })
  assert.ok(r.success)
  if (!r.success) return
  for (const want of ["25%", "12.34%", "5.6%"]) assert.ok(r.markdown.includes(want), `화면 값 ${want} 가 없다`)
})

test("음수·0 은 제 구역(둘째·셋째)의 소수 자리로, 그 구역에 % 가 없으면 백분율이 아니다 (XLS 와 같다)", async () => {
  // 종전엔 첫 구역 자리 수만 써 "0%;-0.0%" 의 -0.1234 가 "-12%"(엑셀 화면 -12.3%), 회계 꼴 "(5.6%)" 는 "-5.6%" 였다
  const codes = ["0%;-0.0%", "#,##0.0%_);(#,##0.0%)", "0%;-0.0", "0.0%;-0.0%;0%", "0%;-0%;&quot;-&quot;"]
  const styles = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<numFmts count="${codes.length}">${codes.map((c, i) => `<numFmt numFmtId="${164 + i}" formatCode="${c}"/>`).join("")}</numFmts>`
    + `<cellXfs count="${codes.length + 1}"><xf numFmtId="0"/>${codes.map((_, i) => `<xf numFmtId="${164 + i}"/>`).join("")}</cellXfs></styleSheet>`
  const cells: Array<[number, number]> = [[1, -0.1234], [1, 0.1234], [2, -0.056], [3, -0.25], [3, 0.25], [4, 0], [4, -0.5], [5, 0], [5, -0.5]]
  const rows = `<row r="1">${inlineCell("A1", "구분")}${inlineCell("B1", "값")}</row>`
    + cells.map(([s, v], i) => `<row r="${i + 2}">${inlineCell(`A${i + 2}`, `r${i + 1}`)}<c r="B${i + 2}" s="${s}"><v>${v}</v></c></row>`).join("")
  const r = await parse(await makeXlsx([{ name: "S", rows }], { files: { "xl/styles.xml": styles } }), { xlsxPercent: true })
  assert.ok(r.success)
  if (!r.success) return
  const t = r.blocks.find(b => b.type === "table")?.table
  assert.deepEqual(t?.cells.slice(1).map(row => row[1].text), ["-12.3%", "12%", "(5.6%)", "-0.25", "25%", "0%", "-50.0%", "0", "-50%"])
})
