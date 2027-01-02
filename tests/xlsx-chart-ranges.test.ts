/** 값이 저장되지 않은 차트(엑셀의 확장 차트, 수식만 적은 c:chartSpace)가 가리키는 시트 칸 읽기 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { ChartRanges } from "../src/xlsx/chart-ranges.js"
import type { ParseOptions } from "../src/types.js"
import { REL, RELS, xlsx } from "./review63k-ooxml-fixtures.js"
import { budget } from "./time-budget.js"

const MAIN = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"`
const CX = "http://schemas.microsoft.com/office/drawing/2014/chartex"
const C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
const COL = "ABCDEFGH"
type Cells = Array<Array<string | number | null>>

const cell = (v: string | number, ref: string) => typeof v === "number" ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${v}</t></is></c>`
const rowsXml = (rows: Cells) => rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => v === null ? "" : cell(v, `${COL[c]}${r + 1}`)).join("")}</row>`).join("")
const sheetXml = (rows: Cells | string, drawing = false) => `<?xml version="1.0"?><worksheet ${MAIN}><sheetData>${typeof rows === "string" ? rows : rowsXml(rows)}</sheetData>${drawing ? `<drawing r:id="rId1"/>` : ""}</worksheet>`

/** 시트들과 차트 하나(첫 시트에 놓는다). names: 정의된 이름 태그들 */
function book(sheets: Record<string, Cells | string>, chart: string, names = ""): Promise<Buffer> {
  const entries = Object.entries(sheets)
  return xlsx(`<xdr:graphicFrame xmlns:r="${REL}"><a:graphic><a:graphicData><c:chart xmlns:c="${C}" r:id="rId5"/></a:graphicData></a:graphic></xdr:graphicFrame>`, {
    "xl/workbook.xml": `<?xml version="1.0"?><workbook ${MAIN}><sheets>${entries.map(([name], i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><definedNames>${names}</definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": RELS(entries.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")),
    ...Object.fromEntries(entries.map(([, rows], i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(rows, i === 0)])),
    "xl/drawings/_rels/drawing1.xml.rels": RELS(`<Relationship Id="rId5" Type="${REL}/chart" Target="../charts/chart1.xml"/>`),
    "xl/charts/chart1.xml": chart,
  })
}

const str = (f: string, cache = "") => `<c:strRef><c:f>${f}</c:f>${cache}</c:strRef>`
const num = (f: string, cache = "") => `<c:numRef><c:f>${f}</c:f>${cache}</c:numRef>`
const ser = (val: string, cat = "", tx = "", xy = false) =>
  `<c:ser>${tx ? `<c:tx>${str(tx)}</c:tx>` : ""}${cat ? (xy ? `<c:xVal>${num(cat)}</c:xVal>` : `<c:cat>${str(cat)}</c:cat>`) : ""}${xy ? `<c:yVal>${num(val)}</c:yVal>` : `<c:val>${num(val)}</c:val>`}</c:ser>`
const plot = (inner: string, kind = "lineChart", title = "") => `<?xml version="1.0"?><c:chartSpace xmlns:c="${C}"><c:chart>${title}<c:plotArea><c:${kind}>${inner}</c:${kind}></c:plotArea></c:chart></c:chartSpace>`
const extended = (layout: string, dims: string, name: string) =>
  `<?xml version="1.0"?><cx:chartSpace xmlns:cx="${CX}"><cx:chartData><cx:data id="0">${dims}</cx:data></cx:chartData><cx:chart><cx:plotArea><cx:plotAreaRegion><cx:series layoutId="${layout}"><cx:tx><cx:txData>${name}</cx:txData></cx:tx><cx:dataId val="0"/></cx:series></cx:plotAreaRegion></cx:plotArea></cx:chart></cx:chartSpace>`

/** 차트 표(캡션 줄부터 그 시트 끝까지)와 차트 경고 */
async function read(file: Buffer, options: ParseOptions = {}): Promise<{ table: string[]; notes: Array<{ code?: string; page?: number; message: string }> }> {
  const r = await parse(file, { charts: true, ...options })
  assert.ok(r.success)
  const at = r.markdown.indexOf("**차트")
  return { table: at < 0 ? [] : r.markdown.slice(at).split("\n## ")[0].split("\n").filter(Boolean), notes: (r.warnings ?? []).filter(w => w.message.includes("차트")) }
}
/** 차트 표의 항목 열 */
const categories = async (file: Buffer) => (await read(file)).table.slice(3).map(row => row.split(" | ")[0].replace(/^\| /, ""))

describe("값이 저장되지 않은 차트", () => {
  it("엑셀이 저장한 확장 차트: 숨긴 이름이 가리키는 칸에서 여러 단 항목·값·이름을 읽는다", async () => {
    const names = [["_xlchart.v1.0", "'지역  별 매출'!$A$2:$C$5"], ["_xlchart.v1.1", "'지역  별 매출'!$D$1"], ["_xlchart.v1.2", "'지역  별 매출'!$D$2:$D$5"]]
      .map(([n, f]) => `<definedName name="${n}" hidden="1">${f}</definedName>`).join("")
    const dims = `<cx:strDim type="cat"><cx:f>\n_xlchart.v1.0\n</cx:f></cx:strDim><cx:numDim type="size"><cx:f>_xlchart.v1.2</cx:f></cx:numDim>`
    const data: Cells = [["가지", "줄기", "잎", "매출"], ["동부", "1분기", "과일", 10], [null, null, "채소", 20], [null, "2분기", "과일", 30], ["서부", "1분기", "곡물", 40]]
    const want = ["**차트 (트리맵)**", "| 항목 | 매출 |", "| --- | --- |", "| 동부 / 1분기 / 과일 | 10 |", "| 동부 / 1분기 / 채소 | 20 |", "| 동부 / 2분기 / 과일 | 30 |", "| 서부 / 1분기 / 곡물 | 40 |"]
    for (const name of [`<cx:f>_xlchart.v1.1</cx:f><cx:v>매출</cx:v>`, `<cx:f>_xlchart.v1.1</cx:f>`]) {
      const file = await book({ 표지: [["표지"]], "지역  별 매출": data }, extended("treemap", dims, name), names)
      const { table, notes } = await read(file)
      assert.deepEqual(table.slice(0, want.length), want)
      assert.deepEqual(notes, [])
      assert.deepEqual((await read(file, { charts: false })).table, [])
    }
  })

  it("수식만 적은 꺾은선형·분산형: 뒤 시트, 대소문자가 다른 시트 이름, 작은따옴표, 가로 범위, 한 시트의 이름, 제목 수식", async () => {
    const title = `<c:title><c:tx>${str("자료!$D$1")}</c:tx></c:title>`
    const line = plot(ser("자료!$B$2:$B$4", "자료!$A$2:$A$4", "자료!$B$1") + ser("자료!$C$2:$C$4", "자료!$A$2:$A$4", "자료!$C$1"), "lineChart", title)
    const line2 = (await read(await book({ S1: [["가"]], 자료: [["월", "수입", "지출", "한 해 살림"], ["1월", 10, 4], ["2월", 20, 5], ["3월", 30.5, 6]] }, line))).table
    assert.deepEqual(line2, ["**차트: 한 해 살림 (꺾은선형)**", "| 항목 | 수입 | 지출 |", "| --- | --- | --- |", "| 1월 | 10 | 4 |", "| 2월 | 20 | 5 |", "| 3월 | 30.5 | 6 |"])

    const scatter = plot(ser("'kim''s  DATA'!값들", "'kim''s  DATA'!$B$1:$D$1", "'kim''s  DATA'!$A$2", true), "scatterChart")
    const local = `<definedName name="값들" localSheetId="1">'Kim''s  data'!$B$2:$D$2</definedName>`
    const wide = await read(await book({ S1: [["가"]], "Kim's  data": [["x", 1, 2, 3], ["y 값", 10, 20, 30]] }, scatter, local))
    assert.deepEqual(wide.table, ["**차트 (분산형)**", "| 항목 | y 값 |", "| --- | --- |", "| 1 | 10 |", "| 2 | 20 |", "| 3 | 30 |"])
    assert.deepEqual(wide.notes, [])
  })

  it("여러 단 항목의 방향은 값의 점 수와 맞는 쪽으로 정한다", async () => {
    const down: Cells = [["동", "a", "가", 1], ["서", "b", "나", 2], ["남", "c", "다", 3]]
    const across: Cells = [["동", "서", "남"], ["a", "b", "c"], ["가", "나", "다"], [1, 2, 3]]
    const at = async (rows: Cells, cat: string, val: string) => categories(await book({ S1: rows }, plot(ser(`S1!${val}`, `S1!${cat}`))))
    assert.deepEqual(await at(down, "$A$1:$C$3", "$D$1:$D$3"), ["동 / a / 가", "서 / b / 나", "남 / c / 다"])
    assert.deepEqual(await at(across, "$A$1:$C$3", "$A$4:$C$4"), ["동 / a / 가", "서 / b / 나", "남 / c / 다"])
    assert.deepEqual(await at(down, "$A$1:$C$2", "$D$1:$D$2"), ["동 / a / 가", "서 / b / 나"]) // 점 2개, 단 3개
    assert.deepEqual(await at(down, "$A$1:$C$1", "$D$1"), ["동 / a / 가"]) // 점 하나
    assert.deepEqual(await at(down, "$A$1:$A$3", "$D$1:$D$3"), ["동", "서", "남"])
  })

  it("떨어진 영역은 차례대로 잇고, 열 전체를 가리켜도 글이 있는 데까지만 낸다", async () => {
    const rows: Cells = [["가", 1], ["나", 2], ["합계", 3], ["다", 4]]
    const parts = await read(await book({ S1: rows }, plot(ser("(S1!$B$1:$B$2,S1!$B$4)", "(S1!$A$1:$A$2,S1!$A$4)"))))
    assert.deepEqual(parts.table.slice(3), ["| 가 | 1 |", "| 나 | 2 |", "| 다 | 4 |"])
    const whole = await read(await book({ S1: [...rows, [null, null, "글"], [null, null, "글"]] }, plot(ser("S1!$B:$B", "S1!$A$1:$A$9"))))
    assert.deepEqual(whole.table.slice(3), ["| 가 | 1 |", "| 나 | 2 |", "| 합계 | 3 |", "| 다 | 4 |"])
    assert.deepEqual([...parts.notes, ...whole.notes], [])
  })

  it("저장된 값이 있으면 시트를 보지 않는다", async () => {
    const cached = `<c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>7</c:v></c:pt><c:pt idx="1"><c:v>8</c:v></c:pt></c:numCache>`
    const chart = plot(`<c:ser><c:cat>${str("S1!$A$1:$A$2")}</c:cat><c:val>${num("S1!$B$1:$B$2", cached)}</c:val></c:ser>`)
    assert.deepEqual((await read(await book({ S1: [["가", 1], ["나", 2]] }, chart))).table.slice(3), ["| 가 | 7 |", "| 나 | 8 |"])
  })

  it("읽지 못한 범위는 쪽 번호와 함께 한 번 알리고, 빈칸을 가리키는 차트는 알리지 않는다", async () => {
    const note = async (val: string, names = "") => (await read(await book({ S1: [["가", 1], ["나", 2]] }, plot(ser(val, "S1!$A$1:$A$2")), names))).notes
    for (const f of ["[1]S1!$B$1:$B$2", "'[자료.xlsx]S1'!$B$1:$B$2", "S1!#REF!", "#REF!", "없는 시트!$B$1:$B$2", "OFFSET(S1!$B$1,0,0,2,1)", "없는이름", "[1]!값", "S1!$B$1:$B", "S1!$"]) {
      const notes = await note(f, `<definedName name="값">S1!$B$1:$B$2</definedName>`)
      assert.deepEqual(notes.map(n => [n.code, n.page]), [["PARTIAL_PARSE", 1]], f)
      assert.ok(notes[0].message.includes(`(${f})`), notes[0].message)
    }
    assert.deepEqual(await note("[0]!값", `<definedName name="값">S1!$B$1:$B$2</definedName>`), [])
    assert.deepEqual(await note("S1!$F$1:$F$9"), [])
    const several = await read(await book({ S1: [["가"]] }, plot(ser("[1]S1!$B$1", "[1]S1!$A$1") + ser("[1]S1!$C$1", "[1]S1!$A$1"))))
    assert.ok(several.notes.length === 1 && several.notes[0].message.includes("([1]S1!$A$1 외 2곳)"), several.notes[0]?.message)
    const empty = `<c:ser><c:tx>${str("[1]S1!$A$1", `<c:strCache><c:ptCount val="1"/></c:strCache>`)}</c:tx><c:val>${num("S1!$B$1:$B$2")}</c:val></c:ser>`
    assert.deepEqual((await read(await book({ S1: [["가", 1], ["나", 2]] }, plot(empty)))).notes, [])
  })

  it("점이 1만 개를 넘으면 그 앞까지만 내고 알린다: 시트에서 읽은 점과 저장된 점", async () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join("")
    const over = await read(await book({ S1: rows(10_003) }, plot(ser("S1!$A$1:$A$20000"))))
    assert.deepEqual([over.table.length, over.table.at(-1)], [3 + 10_000, "| 10000 | 9999 |"])
    assert.deepEqual(over.notes.map(n => [n.code, n.page]), [["TRUNCATED_TABLE", 1]])
    assert.deepEqual((await read(await book({ S1: rows(10_000) }, plot(ser("S1!$A$1:$A$20000"))))).notes, [])
    // 열 전체를 가리켜도 글이 있는 점이 1만 개 안이면 알리지 않는다(다른 열이 더 길 뿐이다)
    const column = await read(await book({ S1: rows(10_003).replace("</row>", `<c r="B1"><v>7</v></c></row>`) }, plot(ser("S1!$B:$B"))))
    assert.deepEqual([column.table.slice(3), column.notes], [["| 1 | 7 |"], []])
    const stored = (n: number) => plot(`<c:ser><c:val>${num("S1!$A$1", `<c:numCache>${Array.from({ length: n }, (_, i) => `<c:pt idx="${i}"><c:v>1</c:v></c:pt>`).join("")}</c:numCache>`)}</c:val></c:ser>`)
    assert.deepEqual((await read(await book({ S1: [[1]] }, stored(10_000)))).notes, [])
    assert.deepEqual((await read(await book({ S1: [[1]] }, stored(10_001)))).notes.map(n => n.code), ["TRUNCATED_TABLE"])
  })

  it("칸 글은 시트 표와 같은 글이고 $·태그 모양 글자를 두 번 이스케이프하지 않는다", async () => {
    const rows = `<row><c t="inlineStr"><is><t>$10 ~ $20</t></is></c><c><v>1</v></c></row><row><c t="inlineStr"><is><t>&lt;sub>가</t></is></c><c><v>0.30000000000000004</v></c></row><row><c t="inlineStr"><is><r><t>H</t></r><r><rPr><vertAlign val="subscript"/></rPr><t>2</t></r><r><t>O</t></r></is></c><c><f>1+1</f><v>2</v></c></row>`
    const { table } = await read(await book({ S1: rows }, plot(ser("S1!$B$1:$B$3", "S1!$A$1:$A$3"))))
    assert.deepEqual(table.slice(3), ["| \\$10 \\~ \\$20 | 1 |", "| \\<sub>가 | 0.3 |", "| H2O | 2 |"])
  })

  it("묶음으로 나눠 읽는 큰 시트의 뒤쪽 행, 앞 차트보다 아래를 가리키는 계열도 읽는다", async () => {
    const pad = "글".repeat(200)
    const rows = Array.from({ length: 3_000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c><c r="B${i + 1}" t="inlineStr"><is><t>${pad}</t></is></c></row>`).join("")
    const { table, notes } = await read(await book({ S1: [["가"]], S2: rows }, plot(ser("S2!$A$1:$A$2") + ser("S2!$A$2999:$A$3000"))))
    assert.deepEqual(table.slice(3), ["| 1 | 1 | 2999 |", "| 2 | 2 | 3000 |"])
    assert.deepEqual(notes, [])
  })

  it("시트는 차트마다 다시 읽지 않고, 읽다 난 오류는 못 읽은 범위가 된다", async () => {
    const asked: Array<[string, number]> = []
    const cells = new Map(Array.from({ length: 50 }, (_, i) => [i, [String(i)]] as [number, string[]]))
    const ranges = new ChartRanges([], async (sheet, last) => { asked.push([sheet, last]); if (sheet === "깨짐") throw new Error("x"); return sheet === "s" ? cells : undefined }, { left: 0 })
    for (const f of ["S!$A$1:$A$3", "s!A1:A2", "S!$A$9", "S!$A$20", "S!$A:$A", "깨짐!A1", "깨짐!A9", "없음!A1", "없음!A2"]) await ranges.cells([f])
    assert.deepEqual(asked, [["s", 2], ["s", Infinity], ["깨짐", 0], ["없음", 0]])
    assert.deepEqual((await ranges.cells(["S!$A$49:$A$60"]))("S!$A$49:$A$60"), [["48", "49"]])
    assert.equal((await ranges.cells(["깨짐!A1"]))("깨짐!A1"), undefined)
  })

  it("긴 글 하나를 계열마다 가리키거나 큰 범위를 반복해 가리켜도 글·칸·시간이 늘지 않는다", async () => {
    const long = new Map([[0, ["긴".repeat(1_000)]]])
    const budgeted = { left: 0, chartLeft: 5_000 }
    const ranges = new ChartRanges([], async () => long, budgeted)
    const read1 = await ranges.cells(["S!A1"])
    assert.deepEqual(Array.from({ length: 8 }, () => read1("S!A1") !== undefined), [true, true, true, true, false, false, false, false])
    assert.ok(budgeted.chartLeft < 0) // 다른 통합 문서(끼운 엑셀 개체)와 함께 쓰는 예산
    const shared = new ChartRanges([], async () => long, { left: 0, chartLeft: 5_000 }), read3 = await shared.cells(["S!A1"])
    assert.ok(Array.from({ length: 8 }, () => read3("S!A1", "S!A1")).every(Boolean)) // 계열마다 같은 항목은 한 번만 읽는다

    const t = performance.now()
    const wide = new Map(Array.from({ length: 10_001 }, (_, r) => [r, Array.from({ length: 16 }, () => "x".repeat(1_000))] as [number, string[]]))
    const huge = new ChartRanges([], async () => wide, { left: 0 })
    const read2 = await huge.cells(["S!A1:P10001"])
    assert.equal(Array.from({ length: 600 }, () => read2("S!A1:P10001", "")).filter(Boolean).length, 0)
    const quotes = `S!${"'".repeat(8_000)}`
    const odd = [quotes, `${"'".repeat(8_001)}!A1`, "(S!A1,".repeat(1_300), "A".repeat(20_000_000)], read4 = await huge.cells(odd)
    assert.ok(odd.every(f => read4(f) === undefined))
    assert.ok(performance.now() - t < budget(3_000))
  })

  it("시트의 관계 파일 이름이 대소문자만 달라도 차트를 찾는다", async () => {
    const drawing = RELS(`<Relationship Id="rId1" Type="${REL}/drawing" Target="../drawings/Drawing1.xml"/>`)
    const frame = `<xdr:graphicFrame xmlns:r="${REL}"><a:graphic><a:graphicData><c:chart xmlns:c="${C}" r:id="rId5"/></a:graphicData></a:graphic></xdr:graphicFrame>`
    const file = await xlsx("", {
      "xl/_rels/workbook.xml.rels": RELS(`<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/Sheet9.xml"/>`),
      "xl/worksheets/Sheet9.xml": sheetXml([["가", 1], ["나", 2]], true),
      "xl/worksheets/_rels/sheet9.xml.rels": drawing,
      "xl/drawings/Drawing1.xml": `<?xml version="1.0"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor>${frame}</xdr:twoCellAnchor></xdr:wsDr>`,
      "xl/drawings/_rels/drawing1.XML.rels": RELS(`<Relationship Id="rId5" Type="${REL}/chart" Target="../charts/chart1.xml"/>`),
      "xl/charts/chart1.xml": plot(ser("S1!B1:B2", "S1!A1:A2")),
    })
    assert.deepEqual((await read(file)).table.slice(3), ["| 가 | 1 |", "| 나 | 2 |"])
  })
})
