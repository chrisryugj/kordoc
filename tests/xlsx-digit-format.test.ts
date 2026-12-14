/**
 * 0 채움 숫자 서식("000-0000-0000"·"000000-0000000") 칸은 서식대로 읽는다. 엑셀에 01023456789 를 치면 숫자 1023456789 와
 * 이 서식으로 저장돼, 원시값만 읽으면 앞 0 과 줄표가 빠져 전화·주민번호 가리기가 못 찾았다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parseXlsx, redactMarkdown } from "../src/index.js"
import { digitFormat, digitPattern, fillDigits } from "../src/xlsx/parser.js"

async function xlsx(sheetXml: string, stylesXml: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`)
  zip.file("xl/styles.xml", stylesXml)
  zip.file("xl/worksheets/sheet1.xml", `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${sheetXml}</worksheet>`)
  return await zip.generateAsync({ type: "arraybuffer" })
}

describe("XLSX 0 채움 숫자 서식", () => {
  it("전화·주민번호·우편번호 서식 칸을 서식대로 읽고, 그 밖의 숫자는 그대로", async () => {
    const styles = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="3"><numFmt numFmtId="164" formatCode="000-0000-0000"/><numFmt numFmtId="165" formatCode="000000\\-0000000"/><numFmt numFmtId="166" formatCode="00000"/></numFmts>
  <cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs></styleSheet>`
    const buf = await xlsx(`<sheetData><row r="1"><c r="A1" s="1"><v>1023456789</v></c><c r="B1" s="2"><v>101231234567</v></c><c r="C1" s="3"><v>4567</v></c><c r="D1"><v>1023456789</v></c></row></sheetData>`, styles)
    const r = await parseXlsx(buf)
    assert.equal(r.success, true)
    if (!r.success) return
    const table = r.blocks.find(b => b.type === "table")?.table
    assert.ok(table)
    assert.deepEqual(table.cells[0].map(c => c.text), ["010-2345-6789", "010123-1234567", "04567", "1023456789"])
  })

  it("0 과 구분 글자만 든 한 구역 서식만 받고, 자리보다 긴 값·소수는 그대로", () => {
    assert.equal(digitPattern("#,##0"), null)
    assert.equal(digitPattern("0.00"), null)
    assert.equal(digitPattern("000-0000;@"), null)
    assert.equal(digitPattern('"(0"0000")"'), "(\u00000000)")
    assert.equal(fillDigits("12", "(\u00000000)"), "(00012)")
    assert.equal(fillDigits("123456", "0000"), null)
    assert.equal(fillDigits("12.5", "0000"), null)
    assert.equal(digitFormat('"#"0000')?.("12"), "#0012")
  })

  it("엑셀 전화번호 서식(값의 크기로 고르는 두 구역)은 엑셀이 고르는 구역대로, 휴대전화가 가리기에 걸린다", () => {
    const read = (code: string, ...values: string[]) => values.map(v => digitFormat(code)!(v))
    const four = "[<=99999999]####\\-####;\\(0##\\)\\ ####\\-####"
    assert.deepEqual(read(four, "24501234", "1023456789", "212345678"), ["2450-1234", "(010) 2345-6789", "(02) 1234-5678"])
    // 자리보다 긴 값·소수, 줄표로 시작해 음수로 읽힐 짧은 값은 그대로
    assert.deepEqual(read(four, "123456789012", "12.5", "123", "0"), [null, null, null, null])
    // LibreOffice 화면: 국번 세 자리 서식에 넣은 휴대전화는 (102) 345-6789 로 보인다
    assert.deepEqual(read("[<=9999999]###-####;(0##) ###-####", "4501234", "1023456789"), ["450-1234", "(102) 345-6789"])
    assert.ok(!redactMarkdown("휴대전화 (010) 2345-6789").text.includes("2345"))
    assert.equal(digitFormat("[<=100]#,##0;0"), null)
  })
})
