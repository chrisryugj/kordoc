/** 65차 리뷰: XLSX·XLS 칸 값이 엑셀 화면과 다르던 것들 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import type { ParseOptions } from "../src/types.js"
import { inlineCell, makeXlsx } from "./review46-ooxml.js"

/** 사용자 서식 codes(칸 s 는 1부터)와 행 XML 로 시트 하나를 읽어 칸 글 행렬로 */
async function cells(rows: string, codes: string[] = [], options?: ParseOptions): Promise<string[][]> {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")
  const styles = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="${codes.length}">${
    codes.map((c, k) => `<numFmt numFmtId="${164 + k}" formatCode="${esc(c)}"/>`).join("")}</numFmts><cellXfs><xf numFmtId="0"/>${codes.map((_, k) => `<xf numFmtId="${164 + k}"/>`).join("")}</cellXfs></styleSheet>`
  const r = await parse(await makeXlsx([{ name: "S", rows }], { files: { "xl/styles.xml": styles } }), options)
  assert.ok(r.success)
  return r.blocks.find(b => b.type === "table")!.table!.cells.map(row => row.map(c => c.text))
}

test("XLSX: 결과가 빈 글인 수식 칸은 빈칸이고, 계산한 적 없는 수식만 수식으로 보인다", async () => {
  const rows = `<row r="1">${inlineCell("A1", "사업")}${inlineCell("B1", "집행률")}${inlineCell("C1", "비고")}${inlineCell("D1", "합계")}</row>`
    + `<row r="2">${inlineCell("A2", "도로")}<c r="B2" t="str"><f t="shared" ref="B2:B3" si="0">IF(D2="","",D2)</f><v>끝</v></c><c r="C2" t="str"><f>IF(D2="","완료","")</f><v/></c><c r="D2"><f>SUM(E1:E9)</f><v></v></c></row>`
    + `<row r="3">${inlineCell("A3", "공원")}<c r="B3" t="str"><f t="shared" si="0"/><v></v></c><c r="C3" t="str"><f>IF(D3="","","진행")</f><v></v></c><c r="D3"><f>SUM(F1:F9)</f></c></row>`
    + `<row r="4">${inlineCell("A4", "하천")}<c r="B4"><f t="shared" si="0"/></c></row>`
  // D2·D3 는 값을 저장하지 않는 프로그램이 쓴 꼴(<v></v> 이거나 <v> 없음, t 없음)
  assert.deepEqual((await cells(rows)).slice(1), [["도로", "끝", "", "=SUM(E1:E9)"], ["공원", "", "", "=SUM(F1:F9)"], ["하천", "", "", ""]])
})
