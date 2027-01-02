/** XLSX 날짜형 칸(t="d", ECMA-376 1부 §18.18.11): 시리얼 대신 ISO 8601 글로 저장한 날짜도 같은 서식의 숫자 칸과 같은 글로 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { dateSerialToIso, isoToDateSerial } from "../src/xlsx/parser.js"

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const RELS = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
/** xf 1 날짜, 2 날짜와 시각, 3 시각, 4 요일, 5 한글 날짜, 6 경과 시간 */
const FORMATS = ["yyyy-mm-dd", "yyyy-mm-dd hh:mm", "h:mm", "aaaa", 'yyyy"년" m"월" d"일"', "[h]:mm:ss"]
const attr = (s: string) => s.replace(/"/g, "&quot;")

async function row(cells: string, date1904 = false): Promise<string[]> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file("xl/workbook.xml", `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><workbookPr${date1904 ? ' date1904="1"' : ""}/><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", RELS(`<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`))
  zip.file("xl/styles.xml", `<styleSheet xmlns="${MAIN}"><numFmts>${FORMATS.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${attr(f)}"/>`).join("")}</numFmts><cellXfs><xf numFmtId="0"/>${FORMATS.map((_, i) => `<xf numFmtId="${164 + i}"/>`).join("")}</cellXfs></styleSheet>`)
  zip.file("xl/worksheets/sheet1.xml", `<worksheet xmlns="${MAIN}"><sheetData><row r="1">${cells}</row></sheetData></worksheet>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  assert.ok(r.success)
  return r.blocks.find(b => b.type === "table")!.table!.cells[0].map(c => c.text)
}
const iso = (s: number, v: string) => `<c s="${s}" t="d"><v>${v}</v></c>`
const num = (s: number, v: number) => `<c s="${s}"><v>${v}</v></c>`

describe("XLSX 날짜형 칸", () => {
  it("같은 서식의 숫자 칸과 같은 글 (1900·1904 날짜 체계)", async () => {
    const cells = [1, 2, 3, 4, 5].map(s => iso(s, "2026-01-02T09:30:00")).join("")
    const expected = ["2026-01-02", "2026-01-02T09:30:00", "9:30", "금요일", "2026-01-02"]
    assert.deepEqual(await row(cells), expected)
    assert.deepEqual(await row([1, 2, 3, 4, 5].map(s => num(s, 46024 + 9.5 / 24)).join("")), expected)
    assert.deepEqual(await row(cells, true), expected)
  })

  it("날짜만·시각만 든 글, 뒤에 Z·시차가 붙은 글", async () => {
    assert.deepEqual(await row(iso(1, "2026-01-02") + iso(1, "2026-01-02T00:00:00Z") + iso(2, "2026-01-02") + iso(3, "09:30:00") + iso(3, "T09:30") + iso(2, "2026-01-02T09:30:00.000+09:00")),
      ["2026-01-02", "2026-01-02", "2026-01-02T00:00:00", "9:30", "9:30", "2026-01-02T09:30:00"])
  })

  it("날짜 서식이 아닌 칸과 읽지 못하는 글은 저장된 글 그대로", async () => {
    assert.deepEqual(await row(iso(0, "2026-01-02T09:30:00") + iso(1, "2026-02-30") + iso(1, "2026-01") + iso(1, "1899-01-01") + iso(3, "25:00:00")),
      ["2026-01-02T09:30:00", "2026-02-30", "2026-01", "1899-01-01", "25:00:00"])
  })

  it("isoToDateSerial 은 dateSerialToIso 의 역이다 (1900-02-29 앞뒤 포함)", () => {
    for (const date1904 of [false, true]) {
      for (const serial of [1, 58, 59, 61, 62, 366, 1462, 25569, 46024]) {
        assert.equal(isoToDateSerial(dateSerialToIso(serial, date1904, "date")!, date1904), serial)
      }
    }
  })
})
