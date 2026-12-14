/**
 * XLSX 수식 칸의 결과가 빈 글이면(=IF(A1="","",A1) 같은 꼴, <c t="str"><f>…</f><v/></c>) 엑셀 화면처럼 빈 칸이다.
 * 결과를 담은 <v> 가 비었다고 "값이 없다" 로 보고 수식 글 "=IF(…)" 을 냈다. 같은 통합 문서를 XLS 로 저장하면 빈 칸이 나온다.
 * 결과(<v>)가 아예 없는 칸만 수식 글을 내고, 공유 수식을 따르는 칸(<f t="shared" si/>, 글 없음)은 "=" 만 내지 않는다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeXlsx } from "./review46-ooxml.js"
import { makeXls, rec } from "./review51-xls.js"

/** 표 칸 글 (행마다 열 글) */
async function grid(buf: ArrayBuffer | Buffer): Promise<string[][]> {
  const r = await parse(buf as ArrayBuffer)
  assert.ok(r.success)
  const table = r.blocks.find(b => b.type === "table")?.table
  assert.ok(table)
  return table.cells.map(row => row.map(c => c.text))
}

const xlsxGrid = async (rows: string) => grid(await makeXlsx([{ name: "S", rows }]))

/** NUMBER(0x0203): row col ixfe 값 */
function xlsNumber(row: number, col: number, value: number): Buffer {
  const d = Buffer.alloc(14)
  d.writeUInt16LE(row, 0)
  d.writeUInt16LE(col, 2)
  d.writeDoubleLE(value, 6)
  return rec(0x0203, d)
}

/** FORMULA(0x0006): 결과가 빈 글(FormulaValue byte1 = 3, fExprO = 0xFFFF), 수식은 비워 둔다 */
function xlsEmptyStringFormula(row: number, col: number): Buffer {
  const d = Buffer.alloc(22)
  d.writeUInt16LE(row, 0)
  d.writeUInt16LE(col, 2)
  d.writeUInt8(3, 6)
  d.writeUInt16LE(0xffff, 12)
  return rec(0x0006, d)
}

describe("XLSX 수식 결과가 빈 글인 칸", () => {
  it("<v/> 는 빈 칸, <v> 가 없는 칸만 수식 글", async () => {
    const rows =
      `<row r="1"><c r="A1"><v>1</v></c><c r="B1" t="str"><f>IF(A1="","",A1)</f><v>1</v></c></row>` +
      `<row r="2"><c r="A2"><v>2</v></c><c r="B2" t="str"><f>IF(C2="","",C2)</f><v/></c></row>` +
      `<row r="3"><c r="A3"><v>3</v></c><c r="B3" t="str"><f>IF(C3="","",C3)</f><v></v></c></row>` +
      `<row r="4"><c r="A4"><v>4</v></c><c r="B4"><f>SUM(A1:A3)</f></c></row>`
    assert.deepEqual(await xlsxGrid(rows), [["1", "1"], ["2", ""], ["3", ""], ["4", "=SUM(A1:A3)"]])
  })

  it("공유 수식을 따르는 칸은 결과가 없어도 \"=\" 만 내지 않는다", async () => {
    const rows =
      `<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="shared" ref="B1:B2" si="0">A1*2</f></c></row>` +
      `<row r="2"><c r="A2"><v>2</v></c><c r="B2"><f t="shared" si="0"/></c></row>`
    assert.deepEqual(await xlsxGrid(rows), [["1", "=A1*2"], ["2", ""]])
  })

  it("t=\"str\" 라도 <v> 가 아예 없으면 계산한 적 없는 수식이라 수식 글, t 없는 <v></v> 도 수식 글", async () => {
    // t="str" 빈 결과만 빈 칸이다. 결과 <v> 가 없는 칸까지 빈 칸으로 보면 칸 내용이 통째로 사라진다
    const rows =
      `<row r="1"><c r="A1"><v>1</v></c><c r="B1" t="str"><f>A1&amp;"원"</f></c></row>` +
      `<row r="2"><c r="A2"><v>2</v></c><c r="B2"><f>A2*2</f><v></v></c></row>`
    assert.deepEqual(await xlsxGrid(rows), [["1", "=A1&\"원\""], ["2", "=A2*2"]])
  })

  it("같은 칸의 XLS(빈 글 결과)와 글이 같다", async () => {
    const xls = makeXls([{ name: "S", records: [xlsNumber(0, 0, 1), xlsNumber(0, 1, 1), xlsNumber(1, 0, 2), xlsEmptyStringFormula(1, 1)] }])
    const rows =
      `<row r="1"><c r="A1"><v>1</v></c><c r="B1" t="str"><f>IF(A1="","",A1)</f><v>1</v></c></row>` +
      `<row r="2"><c r="A2"><v>2</v></c><c r="B2" t="str"><f>IF(C2="","",C2)</f><v/></c></row>`
    assert.deepEqual(await xlsxGrid(rows), await grid(xls))
  })
})
