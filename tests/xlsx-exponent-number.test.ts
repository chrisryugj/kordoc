/**
 * XLSX 숫자 칸의 <v> 는 지수 표기로도 저장된다. 엑셀은 0.07 을 7.0000000000000007E-2 로, 자바 생성기는 12345678 을 1.2345678E7 로 적는데
 * 소수점 꼴만 정리해 이 글자가 그대로 나왔다. 같은 값의 XLS 칸과 같은 글로 내고, 글자 칸의 "1E5" 는 건드리지 않는다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import type { ParseOptions } from "../src/index.js"
import { inlineCell, makeXlsx } from "./review46-ooxml.js"
import { makeXls, rec } from "./review51-xls.js"

const STYLES = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="46"/><xf numFmtId="10"/></cellXfs></styleSheet>`

/** 첫 표의 첫 열 글 */
async function firstColumn(buf: ArrayBuffer | Buffer, options?: ParseOptions): Promise<string[]> {
  const r = await parse(buf as ArrayBuffer, options)
  assert.ok(r.success)
  const table = r.blocks.find(b => b.type === "table")?.table
  assert.ok(table)
  return table.cells.map(row => row[0].text)
}

/** 칸 XML 을 A 열에 한 행씩 (cell 은 행 번호를 받는다) */
async function xlsxColumn(cells: Array<(r: number) => string>, options?: ParseOptions, sharedStrings?: string): Promise<string[]> {
  const rows = cells.map((cell, i) => `<row r="${i + 1}">${cell(i + 1)}</row>`).join("")
  return firstColumn(await makeXlsx([{ name: "S", rows }], { sharedStrings, files: { "xl/styles.xml": STYLES } }), options)
}

const num = (v: string, attrs = "") => (r: number) => `<c r="A${r}"${attrs}><v>${v}</v></c>`

/** NUMBER(0x0203): row col ixfe 값(8바이트 실수) */
function xlsNumber(row: number, value: number): Buffer {
  const d = Buffer.alloc(14)
  d.writeUInt16LE(row, 0)
  d.writeDoubleLE(value, 6)
  return rec(0x0203, d)
}

describe("XLSX 지수 표기 숫자", () => {
  // [<v> 글, 기대 출력]
  const CASES: Array<[string, string]> = [
    ["7.0000000000000007E-2", "0.07"],
    ["1.4999999999999999E-2", "0.015"],
    ["-4.1999999999999997E-3", "-0.0042"],
    ["7e-05", "0.00007"],
    ["1.2345678E7", "12345678"],
    ["1.2E+3", "1200"],
    ["1E+20", "100000000000000000000"],
    ["1.8446744073709552E+19", "18446744073709552000"],
    // 자바스크립트가 지수로 적는 크기는 지수 그대로 (꼬리만 정리)
    ["9.9999999999999995E-8", "1e-7"],
    ["1E-300", "1e-300"],
    ["1.7976931348623157E+308", "1.7976931348623157e+308"],
  ]

  it("꼬리를 정리한 수로 낸다", async () => {
    assert.deepEqual(await xlsxColumn(CASES.map(([v]) => num(v))), CASES.map(([, want]) => want))
  })

  it("같은 값의 XLS 칸과 글이 같다", async () => {
    const xls = makeXls([{ name: "S", records: CASES.map(([v], i) => xlsNumber(i, Number(v))) }])
    assert.deepEqual(await xlsxColumn(CASES.map(([v]) => num(v))), await firstColumn(xls))
  })

  it("글자 칸(공유·인라인·수식 결과)의 숫자 꼴은 그대로", async () => {
    const sst = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>1E5</t></si></sst>`
    const formula = (v: string) => (r: number) => `<c r="A${r}" t="str"><f>B${r}&amp;""</f><v>${v}</v></c>`
    const got = await xlsxColumn([num("0", ' t="s"'), r => inlineCell(`A${r}`, "7E-2"), formula("1E5"), formula("7E-2"), formula("1.50")], undefined, sst)
    assert.deepEqual(got, ["1E5", "7E-2", "1E5", "7E-2", "1.50"])
  })

  it("긴 정수·배정밀도를 넘는 값·깨진 지수는 그대로", async () => {
    const raws = ["12345678901234567890", "1E+999", "1.5E", "E5", "1E5.5", "1.5E-2x"]
    assert.deepEqual(await xlsxColumn(raws.map(v => num(v))), raws)
  })

  it("날짜·경과 시간·백분율 옵션은 지수 표기여도 서식대로", async () => {
    const cells = [num("4.5292E4", ' s="1"'), num("1.5E0", ' s="2"'), num("7.0000000000000007E-2", ' s="3"')]
    assert.deepEqual(await xlsxColumn(cells, { xlsxPercent: true }), ["2024-01-01", "36:00:00", "7.00%"])
  })
})
