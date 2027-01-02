/** 확장 차트(cx:chartSpace, [MS-ODRAWXML] 2.24) → charts 표: DOCX·PPTX·XLSX */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { parseChartXml } from "../src/shared/chart-xml.js"
import type { ParseWarning } from "../src/types.js"
import { P, R, docx, pptx, xlsx } from "./review63k-ooxml-fixtures.js"
import { budget } from "./time-budget.js"

const CX = "http://schemas.microsoft.com/office/drawing/2014/chartex"
const REL = "http://schemas.microsoft.com/office/2014/relationships/chartEx"
const pts = (v: Array<string | null>) => v.map((t, i) => t === null ? "" : `<cx:pt idx="${i}">${t}</cx:pt>`).join("")
const lvl = (v: Array<string | null>) => `<cx:lvl ptCount="${v.length}">${pts(v)}</cx:lvl>`
const cat = (...levels: Array<Array<string | null>>) => `<cx:strDim type="cat"><cx:f>Sheet1!$A$2:$A$9</cx:f>${levels.map(lvl).join("")}</cx:strDim>`
const num = (type: string, v: string[]) => `<cx:numDim type="${type}"><cx:f>Sheet1!$B$2:$B$9</cx:f>${lvl(v)}</cx:numDim>`
const data = (id: number, inner: string) => `<cx:data id="${id}">${inner}</cx:data>`
const name = (t: string) => `<cx:tx><cx:txData><cx:f>Sheet1!$B$1</cx:f><cx:v>${t}</cx:v></cx:txData></cx:tx>`
const series = (layout: string, id: number, inner = "", attrs = "") => `<cx:series layoutId="${layout}"${attrs}>${inner.startsWith("<cx:tx") ? inner.slice(0, inner.indexOf("</cx:tx>") + 8) : ""}<cx:dataId val="${id}"/>${inner.startsWith("<cx:tx") ? inner.slice(inner.indexOf("</cx:tx>") + 8) : inner}</cx:series>`
const chart = (datas: string, region: string, title = "") =>
  `<?xml version="1.0"?><cx:chartSpace xmlns:cx="${CX}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><cx:chartData>${datas}</cx:chartData><cx:chart>${title}<cx:plotArea><cx:plotAreaRegion>${region}</cx:plotAreaRegion></cx:plotArea></cx:chart></cx:chartSpace>`

const TITLE = `<cx:title><cx:tx><cx:rich><a:bodyPr/><a:p><a:r><a:t>현금 </a:t></a:r><a:r><a:t>흐름</a:t></a:r></a:p></cx:rich></cx:tx></cx:title>`
const WATERFALL = chart(data(0, cat(["기초", "수입", "지출"]) + num("val", ["100", "30", "-20.000000000000004"])), series("waterfall", 0, name("금액")), TITLE)
const TABLE = ["**차트: 현금 흐름 (폭포)**", "", "| 항목 | 금액 |", "| --- | --- |", "| 기초 | 100 |", "| 수입 | 30 |", "| 지출 | -20 |"].join("\n")
const FRAME = `<a:graphic><a:graphicData uri="${CX}"><cx:chart xmlns:cx="${CX}" r:id="rId5"/></a:graphicData></a:graphic>`
const MC = (choice: string, fallback: string) => `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:cx1="http://schemas.microsoft.com/office/drawing/2015/9/8/chartex" Requires="cx1">${choice}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`
const rel = (target: string) => `<Relationship Id="rId5" Type="${REL}" Target="${target}"/>`

async function md(file: Buffer, charts = true): Promise<string> {
  const r = await parse(file, { charts })
  assert.ok(r.success)
  return r.markdown
}

describe("확장 차트 표", () => {
  const word = () => docx(P(R("앞")) + P(`<w:r>${MC(`<w:drawing><wp:inline>${FRAME}</wp:inline></w:drawing>`, "")}</w:r>`) + P(R("뒤")), rel("charts/chartEx1.xml"), { "word/charts/chartEx1.xml": WATERFALL })
  const slide = () => pptx(MC(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="c"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/>${FRAME}</p:graphicFrame>`, ""), rel("../charts/chartEx1.xml"), { "ppt/charts/chartEx1.xml": WATERFALL })
  const sheet = () => xlsx(MC(`<xdr:graphicFrame xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${FRAME}</xdr:graphicFrame>`, `<xdr:sp><xdr:txBody><a:p><a:r><a:t>이 차트는 사용할 수 없습니다</a:t></a:r></a:p></xdr:txBody></xdr:sp>`), {
    "xl/drawings/_rels/drawing1.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("../charts/chartEx1.xml")}</Relationships>`,
    "xl/charts/chartEx1.xml": WATERFALL,
  })

  it("DOCX·PPTX·XLSX 의 폭포 차트가 같은 표로 나온다", async () => {
    for (const file of [word, slide, sheet]) assert.ok((await md(await file())).includes(TABLE), file.name)
    assert.ok((await md(await word())).startsWith("앞\n\n**차트"))
  })

  it("charts 를 끄면 종전대로 내지 않는다", async () => {
    for (const file of [word, slide, sheet]) assert.ok(!(await md(await file(), false)).includes("차트:"), file.name)
  })

  it("트리맵·선버스트: 값은 size, 여러 단 항목은 바깥부터. 바깥 빈칸은 위 이름을 잇고 잎이 없는 줄은 가지까지만", () => {
    const c = parseChartXml(chart(data(0, cat(["잎1", "잎2", null, "잎4"], ["줄기1", null, "줄기2", null], ["가지1", null, null, "가지2"]) + num("size", ["1", "2", "3", "4"])), series("treemap", 0, name("값"))))!
    assert.deepEqual(c.categories, ["가지1 / 줄기1 / 잎1", "가지1 / 줄기1 / 잎2", "가지1 / 줄기2", "가지2 / 잎4"])
    assert.deepEqual([c.kinds, c.series], [["트리맵"], [{ name: "값", values: ["1", "2", "3", "4"] }]])
  })

  it("히스토그램은 원자료, 파레토 누적선은 종류만, 숨긴 계열은 빼고, 지도 값은 colorVal", () => {
    const bins = `<cx:layoutPr><cx:binning intervalClosed="r"/></cx:layoutPr>`
    const hist = parseChartXml(chart(data(0, num("val", ["3", "5"])), series("clusteredColumn", 0, bins) + `<cx:series layoutId="paretoLine" ownerIdx="0" hidden="1"/>`))!
    assert.deepEqual([hist.kinds, hist.categories, hist.series], [["히스토그램"], [], [{ name: "계열 1", values: ["3", "5"] }]])
    const pareto = parseChartXml(chart(data(0, cat(["가", "나"]) + num("val", ["3", "5"])), series("clusteredColumn", 0, `<cx:layoutPr><cx:aggregation/></cx:layoutPr>`) + `<cx:series layoutId="paretoLine" ownerIdx="0"/>`))!
    assert.deepEqual([pareto.kinds, pareto.series.length], [["세로 막대형", "파레토"], 1])
    const map = parseChartXml(chart(data(0, cat(["서울"]) + num("colorVal", ["9"])), series("regionMap", 0)))!
    assert.deepEqual([map.kinds, map.categories, map.series[0].values], [["지도"], ["서울"], ["9"]])
  })

  it("계열마다 제 묶음(dataId)을 읽고, $·태그 모양 글자는 본문 글처럼 이스케이프한다", () => {
    const c = parseChartXml(chart(data(1, cat(["나"]) + num("val", ["2"])) + data(0, cat(["$10 ~ $20"]) + num("val", ["1"])), series("boxWhisker", 0, name("&lt;sub>가")) + series("boxWhisker", 1, name("둘"))))!
    assert.deepEqual(c.series, [{ name: "\\<sub>가", values: ["1"] }, { name: "둘", values: ["2"] }])
    assert.deepEqual(c.categories, ["\\$10 ~ \\$20"])
  })

  it("없는 묶음·값 없는 차트·깨진 XML 은 null, 계열 상한을 넘으면 알린다", () => {
    assert.equal(parseChartXml(chart(data(0, num("val", ["1"])), series("funnel", 7))), null)
    assert.equal(parseChartXml(chart("", "")), null)
    assert.equal(parseChartXml(`<cx:chartSpace xmlns:cx="${CX}"`), null)
    const warnings: ParseWarning[] = []
    assert.equal(parseChartXml(chart(data(0, num("val", ["1"])), series("funnel", 0).repeat(300)), warnings)!.series.length, 199)
    assert.deepEqual(warnings.map(w => w.code), ["TRUNCATED_TABLE"])
  })

  it("큰 자리 번호·많은 단·되풀이되는 긴 이름이 글과 시간을 불리지 않는다", () => {
    const far = `<cx:lvl ptCount="1"><cx:pt idx="999999999">가</cx:pt><cx:pt idx="9999">나</cx:pt></cx:lvl>`
    const long = `<cx:lvl ptCount="1"><cx:pt idx="0">${"긴".repeat(100_000)}</cx:pt></cx:lvl>`
    const t = performance.now()
    const c = parseChartXml(chart(data(0, `<cx:strDim type="cat">${far}${long}${far.repeat(3_000)}</cx:strDim>` + num("val", ["1"])), series("sunburst", 0)))!
    assert.equal(c.categories.length, 10_000)
    assert.ok(c.categories.reduce((n, s) => n + s.length, 0) < 2_500_000)
    assert.ok(performance.now() - t < budget(5_000))
  })

  it("큰 묶음 하나를 계열 여럿이 가리켜도 한 번만 읽고 글이 계열 수만큼 늘지 않는다", () => {
    const t = performance.now()
    const warnings: ParseWarning[] = []
    const c = parseChartXml(chart(data(0, num("val", ["9".repeat(400_000), ...Array(9_000).fill("1")])), series("funnel", 0).repeat(190)), warnings)!
    assert.ok(c.series.reduce((n, s) => n + s.values.join("").length, 0) < 2_000_000)
    assert.deepEqual(warnings.map(w => w.code), ["TRUNCATED_TABLE"])
    assert.ok(performance.now() - t < budget(5_000))
  })
})
