/**
 * 63차 리뷰: XLSX 공유 문자열 빠른 길·그리기 파트 도형 글
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { budget } from "./time-budget.js"
import { timed, xlsx } from "./review63k-ooxml-fixtures.js"

const SHEET_S = (n: number) => `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${Array.from({ length: n }, (_, i) => `<c r="${String.fromCharCode(65 + i)}1" t="s"><v>${i}</v></c>`).join("")}</row></sheetData></worksheet>`
const SST = (inner: string) => `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${inner}</sst>`

test("XLSX 공유 문자열: 이름이 si 로 시작하는 닫히지 않는 요소 4만 개가 제곱 시간이 아니다", async () => {
  // 종전: 여는 태그마다 정규식이 닫는 </si> 를 끝까지 찾았다(리뷰 실측 6KB XLSX, 4만 개 7초, 12만 개 64.8초)
  const buf = await xlsx("", { "xl/sharedStrings.xml": SST(`<si><t>공유 글</t></si>${"<si.a></si.a>".repeat(40000)}`), "xl/worksheets/sheet1.xml": SHEET_S(1) })
  const [r, ms] = await timed(() => parse(buf))
  assert.equal(r.success, true)
  assert.ok((r.markdown ?? "").includes("공유 글"))
  assert.ok(ms < budget(1500), `${Math.round(ms)}ms`)
})

test("XLSX 공유 문자열: 닫히지 않는 t 가 많은 si 도 제곱 시간이 아니다", async () => {
  // 종전 10만 개 4.6초(4만 개 0.73초)
  const buf = await xlsx("", { "xl/sharedStrings.xml": SST(`<si><t>공유 글</t></si><si>${"<t>".repeat(100000)}</si>`), "xl/worksheets/sheet1.xml": SHEET_S(1) })
  const [r, ms] = await timed(() => parse(buf))
  assert.equal(r.success, true)
  assert.ok(ms < budget(1500), `${Math.round(ms)}ms`)
})

test("XLSX 그리기 파트 그룹 2만 겹(겹마다 글 도형): 제곱 시간이 아니다", async () => {
  // 종전: 도형마다 조상을 거슬러 mc:Fallback 을 찾았다(리뷰 실측 2만 겹 4.8초, 4만 겹 21KB 23초)
  let s = ""
  for (let k = 0; k < 20000; k++) s += `<xdr:grpSp><xdr:sp><xdr:txBody><a:p><a:r><a:t>${k % 10}</a:t></a:r></a:p></xdr:txBody></xdr:sp>`
  const buf = await xlsx(s + "</xdr:grpSp>".repeat(20000))
  const [r, ms] = await timed(() => parse(buf))
  assert.equal(r.success, true)
  assert.ok(ms < budget(1500), `${Math.round(ms)}ms`)
})

test("XLSX 도형 글: mc:Fallback 안 도형은 빼고 Choice 쪽은 낸다", async () => {
  const shape = (t: string) => `<xdr:sp><xdr:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></xdr:txBody></xdr:sp>`
  const r = await parse(await xlsx(`<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="a14">${shape("선택 글")}</mc:Choice><mc:Fallback>${shape("대체 글")}</mc:Fallback></mc:AlternateContent>`))
  const md = r.markdown ?? ""
  assert.ok(md.includes("선택 글") && !md.includes("대체 글"), md)
})

test("XLSX 공유 문자열 빠른 길: 서식 글(r)·후리가나(rPh)·자기 닫는 si·엔티티는 종전대로", async () => {
  const sst = SST(`<si><r><rPr><b/><rFont val="맑은 고딕"/></rPr><t xml:space="preserve">굵은 </t></r><r><t>글</t></r><rPh sb="0" eb="1"><t>ふり</t></rPh></si><si/><si><x:t xmlns:x="urn:x">a &amp; b &#xAC00;</x:t></si><si><t>$10 ~ $20</t></si>`)
  const r = await parse(await xlsx("", { "xl/sharedStrings.xml": sst, "xl/worksheets/sheet1.xml": SHEET_S(4) }))
  const md = r.markdown ?? ""
  assert.ok(md.includes("굵은 글"), md)
  assert.ok(!md.includes("ふり"), md)
  assert.ok(md.includes("a & b 가"), md)
  assert.ok(md.includes("\\$10") && md.includes("\\$20"), md)
})

test("XLSX 에서 이름이 같은 요소가 서로를 품어도(닫는 태그가 빠진 파일) 겹 수의 제곱으로 늘지 않는다 (si 16,000겹이 메모리 3GB 를 넘겼다)", async () => {
  const n = 16_000, [shared, cell] = [SST("<si><t>가</t></si>"), '<c r="A1" t="s"><v>0</v>']
  const sheet = (rows: string) => SHEET_S(1).replace(/<sheetData>.*<\/sheetData>/s, `<sheetData>${rows}</sheetData>`)
  const files: Array<[string, string, string]> = [
    ["si", SST("<si><t>가</t>".repeat(n) + "</si>".repeat(n)), sheet(`<row r="1">${cell}</c></row>`)],
    ["row", shared, sheet(Array.from({ length: n }, (_, i) => `<row r="${i + 1}">${cell.replace("A1", `A${i + 1}`)}</c>`).join("") + "</row>".repeat(n))],
    ["c", shared, sheet(`<row r="1">${cell.repeat(n)}${"</c>".repeat(n)}</row>`)],
  ]
  for (const [name, sst, xml] of files) {
    const [r, ms] = await timed(async () => parse(await xlsx("", { "xl/sharedStrings.xml": sst, "xl/worksheets/sheet1.xml": xml })))
    assert.equal(r.success, true, `${name}: ${String(r.error)}`)
    assert.equal((r.markdown ?? "").match(/가/g)?.length, name === "row" ? n : 1, name)
    assert.ok(ms < budget(1500), `${name} ${Math.round(ms)}ms`)
  }
})

test("XLSX 에서 닫는 태그가 빠져 이름이 같은 요소가 서로를 품어도 문자열 번호와 칸 글은 제자리다", async () => {
  const sst = SST("<si><t>가</t><si><t>나</t><si><t>다</t></si></si></si>")
  const rows = '<row r="1"><c r="A1" t="s"><v>0</v><c r="B1" t="s"><v>1</v></c></c><row r="2"><c r="A2" t="s"><v>2</v></c></row></row>'
  const r = await parse(await xlsx("", { "xl/sharedStrings.xml": sst, "xl/worksheets/sheet1.xml": SHEET_S(1).replace(/<sheetData>.*<\/sheetData>/s, `<sheetData>${rows}</sheetData>`) }))
  assert.match(r.markdown ?? "", /\| 가 \| 나 \|[\s\S]*\| 다 \|/)
})
