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
  it("0 과 # 이 섞인 한 구역 서식(0##-####-####)도 엑셀처럼 오른쪽부터 채운다", async () => {
    // 종전엔 한 구역 서식의 # 자리를 받지 않아 원시값 1012345678 이 그대로 나왔다
    assert.equal(digitFormat("0##-####-####")!("1012345678"), "010-1234-5678")
    assert.equal(digitFormat("0##\\-####\\-####")!("212345678"), "02-1234-5678")
    assert.equal(digitFormat('0##"-"###"-"####')!("316001234"), "031-600-1234")
    assert.equal(digitFormat("(0##) ####-####")!("1012345678"), "(010) 1234-5678")
    // 자리보다 긴 값은 원시값으로
    assert.equal(digitFormat("0##-####-####")!("123456789012"), null)
    // 숫자가 모자라 가운데 묶음이 통째로 비는 값(0 → "0--0", 내선 1234 → "0--1234")은 번호 꼴이 아니라 원시값으로. 묶음마다 숫자가 있으면 그대로
    assert.deepEqual(["0", "5", "1234", "4501234"].map(v => digitFormat("0##-####-####")!(v)), [null, null, null, "0-450-1234"])
    assert.equal(digitFormat("0#-###-####")!("0"), null)
    assert.equal(digitFormat("(0##) ####-####")!("1234"), null)
    // 맨 앞 자리가 # 인 조건 없는 서식은 원시값에 숫자가 다 있어 종전대로 받지 않는다(빈칸 천 단위·숫자로 적은 날짜·사업자번호)
    for (const code of ["###-####", "# ##0", "#\\ ###\\ ##0", "####\\-##\\-##", "###\\-##\\-#####", "######\\-#######", "#\\ ##0\\ \\ ;\\-#\\ ##0\\ \\ ;#\\ ##0\\ \\ ;@"]) assert.equal(digitFormat(code), null, code)
    const styles = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="0##-####-####"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`
    const r = await parseXlsx(await xlsx(`<sheetData><row r="1"><c r="A1" s="1"><v>1012345678</v></c><c r="B1"><v>1012345678</v></c></row></sheetData>`, styles))
    assert.equal(r.success, true)
    if (r.success) assert.deepEqual(r.blocks.find(b => b.type === "table")?.table?.cells[0].map(c => c.text), ["010-1234-5678", "1012345678"])
  })

  it("구역 고르기: 조건 없는 여러 구역은 양수가 첫 구역·0 이 셋째 구역, 조건은 맞는 첫 구역 (ECMA-376 §18.8.31)", () => {
    const read = (code: string, ...values: string[]) => values.map(v => digitFormat(code)?.(v) ?? null)
    // 글 구역(@)·음수 구역이 붙어도 양수는 첫 구역
    assert.deepEqual(read("000-0000-0000;@", "1012345678"), ["010-1234-5678"])
    assert.deepEqual(read('000000-0000000;-000000-0000000;"-";@', "101231234567", "0"), ["010123-1234567", null])
    // 색·언어 표지는 걷는다
    assert.deepEqual(read("[$-412]0##-####-####", "1012345678"), ["010-1234-5678"])
    assert.deepEqual(read("[Blue]000-0000-0000", "1012345678"), ["010-1234-5678"])
    // 조건 둘: 맞는 첫 구역, 없으면 조건 없는 구역
    const three = "[<=9999999]###-####;[<=9999999999]0##-###-####;0##-####-####"
    assert.deepEqual(read(three, "4501234", "212345678", "1012345678", "10123456789"), ["450-1234", "021-234-5678", "101-234-5678", "101-2345-6789"])
    // 따옴표 글과 폭 맞춤(_x)
    assert.deepEqual(read('"T."0##-####-####', "1012345678"), ["T.010-1234-5678"])
    assert.deepEqual(read("0##-####-####_)", "1012345678"), ["010-1234-5678"])
    // 날짜·경과 시간·천 단위·소수 서식은 자리 채움이 아니다
    for (const code of ["[h]:mm:ss", "#,##0", "0.00", "yyyy-mm-dd", "[$₩-412]#,##0", "General"]) assert.equal(digitFormat(code), null, code)
  })
})
