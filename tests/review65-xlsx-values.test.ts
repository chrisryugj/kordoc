/** 65차 리뷰: XLSX·XLS 칸 값이 엑셀 화면과 다르던 것들 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { percentText } from "../src/xlsx/parser.js"
import type { ParseOptions } from "../src/types.js"
import { inlineCell, makeXlsx } from "./review46-ooxml.js"
import { formats, label, makeXls, number } from "./review51-xls.js"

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

test("XLSX 백분율 옵션: 엑셀처럼 십진 값으로 반올림하고 0.##% 의 소수 자리를 낸다", async () => {
  // 0.##% 의 0.12 는 엑셀 화면도 소수점을 남긴 "12.%" 다(# 소수 자리는 끝 0 을 지워도 소수점은 찍는다)
  const codes = ["0%", "0.00%", "0.##%", "0.0#%", "0.0%;[Red]\\-0.0%"]
  const values: Array<[number, number, string]> = [
    [1, 0.285, "29%"], [1, 0.145, "15%"], [1, 0.575, "58%"], [1, -0.285, "-29%"], [1, 12, "1200%"], [1, 0.1 + 0.2, "30%"], [1, 1e-9, "0%"],
    [2, 0.01005, "1.01%"], [2, 0.5, "50.00%"], [3, 0.1234, "12.34%"], [3, 0.12, "12.%"], [3, 0.12345, "12.35%"], [4, 0.12, "12.0%"], [4, 0.12344, "12.34%"], [5, 0.1235, "12.4%"],
  ]
  const rows = values.map(([s, v], i) => `<row r="${i + 1}">${inlineCell(`A${i + 1}`, "값")}<c r="B${i + 1}" s="${s}"><v>${v}</v></c></row>`).join("")
  assert.deepEqual((await cells(rows, codes, { xlsxPercent: true })).map(r => r[1]), values.map(v => v[2]))
})

test("percentText: 끝자리 5 는 늘 올린다(0.5%~99.5%, 0.005%~99.995% 전부)", () => {
  const bad: string[] = []
  for (let k = 5; k < 1000; k += 10) if (percentText(String(k / 1000), { min: 0, max: 0 }) !== `${(k + 5) / 10}%`) bad.push(String(k / 1000))
  for (let k = 5; k < 100000; k += 10) {
    const up = String((k + 5) / 10).padStart(3, "0")
    if (percentText(String(k / 100000), { min: 2, max: 2 }) !== `${up.slice(0, -2)}.${up.slice(-2)}%`) bad.push(String(k / 100000))
  }
  assert.deepEqual(bad, [])
})

test("요일 서식(aaa·aaaa) 칸은 일련번호가 아니라 요일로 읽는다 (XLSX·XLS)", async () => {
  // 46370 = 2026-12-14(월), 46376 = 12-20(일). 날짜와 섞인 서식·ddd·오전/오후는 종전대로
  const codes = ["aaa", "aaaa", '[$-412]"("aaa")";@', "m/d(aaa)", "ddd", "AM/PM h:mm"]
  const want = [["월", "일"], ["월요일", "일요일"], ["(월)", "(일)"], ["2026-12-14", "2026-12-20"], ["2026-12-14", "2026-12-20"], ["오전 12:00", "오전 12:00"]]
  const rows = codes.map((_, i) => `<row r="${i + 1}"><c r="A${i + 1}" s="${i + 1}"><v>46370</v></c><c r="B${i + 1}" s="${i + 1}"><v>46376</v></c></row>`).join("")
  assert.deepEqual(await cells(rows, codes), want)
  // 작은 값도 요일이다: 0 은 토요일, 60 은 엑셀이 있다고 치는 1900-02-29(수). 종전엔 60 만 요일 자리에 "1900-02-29" 가 나왔다
  assert.deepEqual(await cells(`<row r="1">${[0, 1, 60, 61].map((v, i) => `<c r="${"ABCD"[i]}1" s="1"><v>${v}</v></c>`).join("")}</row><row r="2">${inlineCell("A2", "끝")}</row>`, ["aaa"]).then(t => t[0]), ["토", "일", "수", "목"])
  const xls = await parse(makeXls([{ name: "근무표", records: [label(0, 0, "날"), label(0, 1, "요일"), number(1, 0, 46370, 1), number(1, 1, 46370, 2)] }], formats(["yyyy-mm-dd", "aaa"])))
  assert.ok(xls.success)
  assert.deepEqual(xls.blocks.find(b => b.type === "table")!.table!.cells[1].map(c => c.text), ["2026-12-14", "월"])
})

test("XLSX 수식 결과 글·수식 글의 $ 와 <sub> 는 공유 문자열처럼 이스케이프한다", async () => {
  const str = (ref: string, v: string) => `<c r="${ref}" t="str"><f>A9</f><v>${v}</v></c>`
  const rows = `<row r="1">${str("A1", "$10 ~ $20")}${inlineCell("B1", "$10 ~ $20")}</row><row r="2">${str("A2", "H&lt;sub&gt;2&lt;/sub&gt;O")}${inlineCell("B2", "H&lt;sub&gt;2&lt;/sub&gt;O")}</row>`
    + `<row r="3"><c r="A3"><f>SUM($B$1:$B$2)</f></c>${inlineCell("B3", "끝")}</row>`
  assert.deepEqual(await cells(rows), [["\\$10 ~ \\$20", "\\$10 ~ \\$20"], ["H\\<sub>2\\</sub>O", "H\\<sub>2\\</sub>O"], ["=SUM(\\$B\\$1:\\$B\\$2)", "끝"]])
})

test("XLSX 글의 _x000D_ 이스케이프를 줄바꿈으로 푼다(공유·인라인·수식 결과·메모), 원문 글자 _x000D_ 는 글자로", async () => {
  const ns = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`
  const address = "주소_x000D_\n광진구_x000D_\n자양로"
  const rows = `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2">${inlineCell("A2", address)}<c r="B2" t="str"><f>A1</f><v>${address}</v></c></row>`
  for (const note of ["", "<!-- DOM 길 -->"]) {
    const sharedStrings = `<?xml version="1.0"?><sst ${ns}>${note}<si><t xml:space="preserve">${address}</t></si><si><t>원문 _x005F_x000D_ 글자 part_x12</t></si></sst>`
    const r = await parse(await makeXlsx([{ name: "S", rows }], { sharedStrings, files: {
      "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/></Relationships>`,
      "xl/comments1.xml": `<comments ${ns}><authors><author>담당</author></authors><commentList><comment ref="A1" authorId="0"><text><t>첫 줄_x000D_\n둘째 줄</t></text></comment></commentList></comments>`,
    } }))
    assert.ok(r.success)
    assert.deepEqual(r.blocks.find(b => b.type === "table")!.table!.cells.map(row => row.map(c => c.text)),
      [["주소\n광진구\n자양로", "원문 _x000D_ 글자 part_x12"], ["주소\n광진구\n자양로", "주소\n광진구\n자양로"]])
    assert.equal(r.memos?.[0]?.text, "첫 줄\n둘째 줄")
  }
})
