import assert from "node:assert/strict"
import { test } from "node:test"
import { parseChartXml } from "../src/shared/chart-xml.js"
import { prepareChartRenderXml } from "../src/shared/chart-render-xml.js"

const CHART_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart"
const DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
const MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006"
const point = (idx: number, value: string) => `<c:pt idx="${idx}"><c:v>${value}</c:v></c:pt>`
const data = (name: string, points = point(0, "10") + point(1, "20")) =>
  `<c:ser><c:tx><c:v>${name}</c:v></c:tx><c:val><c:numRef><c:numCache><c:ptCount val="2"/>${points}</c:numCache></c:numRef></c:val></c:ser>`
const bars = (name: string, points?: string) => `<c:barChart>${data(name, points)}</c:barChart>`
const chart = (plot: string) => `<c:chartSpace xmlns:c="${CHART_NS}"><c:chart><c:plotArea>${plot}</c:plotArea><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`

test("chart tables and rendering select the first understood compatibility branch", () => {
  const choice = bars("Choice")
  const fallback = bars("Fallback")
  const xml = chart(
    `<m:AlternateContent xmlns:m="${MC_NS}" xmlns:u="urn:unknown" xmlns:a="${DRAWING_NS}">`
    + `<m:Choice Requires="c u">${bars("Unknown")}</m:Choice>`
    + `<m:Choice xmlns:base="${CHART_NS}" Requires="base a">`
    + `<m:AlternateContent><m:Choice Requires="base">${choice.replaceAll("c:", "base:")}</m:Choice></m:AlternateContent>`
    + `</m:Choice><m:Choice Requires="c">${bars("Later")}</m:Choice>`
    + `<m:Fallback>${fallback}</m:Fallback></m:AlternateContent>`,
  )
  const expected = parseChartXml(chart(choice))
  assert.ok(expected)
  assert.deepEqual(parseChartXml(xml), expected)
  const prepared = prepareChartRenderXml(xml)
  assert.ok(prepared)
  assert.equal(prepared.fallback, false)
  assert.doesNotMatch(prepared.xml, /AlternateContent|Unknown|Later|Fallback/)
  assert.match(prepared.xml, /<base:barChart xmlns:base=/)
  assert.deepEqual(parseChartXml(prepared.xml), expected)
})

test("unsupported prefixes select fallback, and the compatibility namespace must match", () => {
  const choices = `<m:Choice Requires="c">${bars("Unknown")}</m:Choice><m:Fallback>${bars("Fallback")}</m:Fallback>`
  const wrapped = `<m:AlternateContent xmlns:m="${MC_NS}" xmlns:c="urn:unknown" xmlns:base="${CHART_NS}">${choices.replaceAll("c:", "base:")}</m:AlternateContent>`
  const xml = chart(wrapped)
  const prepared = prepareChartRenderXml(xml)
  assert.ok(prepared)
  assert.deepEqual(parseChartXml(xml), parseChartXml(chart(bars("Fallback"))))
  assert.equal(prepared.fallback, false)
  assert.equal(prepareChartRenderXml(chart(wrapped.replace(MC_NS, "urn:other"))), null)
  assert.equal(prepareChartRenderXml(chart(wrapped.replace(/<m:Fallback>.*?<\/m:Fallback>/, ""))), null)
})

test("numeric character references, CDATA and reversed dense points become plain indexed values", () => {
  const xml = chart(bars("O&apos;Neil", point(1, "<![CDATA[20]]>") + point(0, "&#49;0")))
  const prepared = prepareChartRenderXml(xml)
  assert.ok(prepared)
  assert.equal(prepared.fallback, false)
  assert.equal(prepared.xml, chart(bars("O'Neil")))
  assert.deepEqual(parseChartXml(xml), parseChartXml(prepared.xml))
})

test("nearby millisecond timestamps remain distinct in chart data", () => {
  const times = ["1000000000001", "1000000000002", "1000000000004"]
  const xml = chart(`<c:scatterChart><c:ser><c:xVal><c:numLit>${times.map((t, i) => point(i, t)).join("")}</c:numLit></c:xVal>`
    + `<c:yVal><c:numLit>${point(0, "1")}${point(1, "8")}${point(2, "3")}</c:numLit></c:yVal></c:ser></c:scatterChart>`)
  assert.deepEqual(parseChartXml(xml)?.categories, times)
})

test("binary float tails in numeric caches are cut at 15 significant digits", () => {
  const xml = chart(bars("Series", point(0, "0.30000000000000004") + point(1, "12.300000000000001")))
  assert.deepEqual(parseChartXml(xml)?.series[0].values, ["0.3", "12.3"])
})

test("equivalent large scatter coordinates share one table row", () => {
  const series = (x: string, y: string) => `<c:ser><c:xVal><c:numLit>${point(0, x)}</c:numLit></c:xVal>`
    + `<c:yVal><c:numLit>${point(0, y)}</c:numLit></c:yVal></c:ser>`
  const xml = chart(`<c:scatterChart>${series("9100000000000000", "5")}${series("9.1e15", "8")}</c:scatterChart>`)
  const data = parseChartXml(xml)
  assert.deepEqual(data?.categories, ["9100000000000000"])
  assert.deepEqual(data?.series.map(s => s.values), [["5"], ["8"]])
})

test("series order controls both the value table and the rendered XML", () => {
  const ordered = (name: string, order: number) => data(name).replace("<c:ser>", `<c:ser><c:order val="${order}"/>`)
  const xml = chart(`<c:barChart>${ordered("Last", 1)}${ordered("First", 0)}</c:barChart>`)
  assert.deepEqual(parseChartXml(xml)?.series.map(s => s.name), ["First", "Last"])
  assert.equal(prepareChartRenderXml(xml)?.xml, chart(`<c:barChart>${ordered("First", 0)}${ordered("Last", 1)}</c:barChart>`))
})

test("missing, blank and nonnumeric cached values stay available to the fallback renderer", () => {
  for (const points of [point(1, "20"), point(0, "10"), point(0, "10") + point(1, ""), point(0, "10") + point(1, "#N/A")]) {
    const xml = chart(bars("Series", points))
    assert.deepEqual(prepareChartRenderXml(xml), { xml, fallback: true })
  }
  const sparse = chart(bars("Series", point(1, "20")))
  assert.deepEqual(parseChartXml(sparse)?.series[0].values, ["", "20"])
})

test("escaped label characters survive and literal replacement characters keep the original markup", () => {
  const escaped = chart(bars("R&amp;D &lt;M&gt;"))
  assert.deepEqual(prepareChartRenderXml(escaped), { xml: escaped, fallback: true })
  assert.equal(parseChartXml(escaped)?.series[0].name, "R&D <M>")
  const plain = chart(bars("R\ufffdD"))
  assert.deepEqual(prepareChartRenderXml(plain), { xml: plain, fallback: false })
  assert.equal(parseChartXml(plain)?.series[0].name, "R\ufffdD")
})

test("chart rendering rejects invalid chart roots, missing series, broken XML and excessive nesting", () => {
  const good = chart(bars("Valid"))
  assert.deepEqual(prepareChartRenderXml(good), { xml: good, fallback: false })
  assert.equal(prepareChartRenderXml(good.replace(CHART_NS, "urn:not-a-chart")), null)
  assert.equal(prepareChartRenderXml(chart("<c:barChart/>")), null)
  assert.equal(prepareChartRenderXml(good.replace("</c:ser>", "")), null)
  assert.equal(prepareChartRenderXml(chart("<c:layout>".repeat(201) + "</c:layout>".repeat(201) + bars("Valid"))), null)
  const foreign = chart(`<c:barChart xmlns:f="urn:other">${data("Valid")}${data("Ignored").replaceAll("c:", "f:")}</c:barChart>`)
  assert.deepEqual(prepareChartRenderXml(foreign), { xml: foreign, fallback: true })
  assert.deepEqual(parseChartXml(foreign)?.series.map(series => series.name), ["Valid"])
})

test("bar chart value labels use the data renderer even when only a series enables them", () => {
  const show = '<c:dLbls><c:showVal val="1"/></c:dLbls>'
  const hide = '<c:dLbls><c:showVal val="0"/></c:dLbls>'
  const series = data("듣기").replace("<c:val>", show + "<c:val>")
  assert.equal(prepareChartRenderXml(chart(`<c:barChart>${series}${hide}</c:barChart>`))?.fallback, "labels")
  assert.equal(prepareChartRenderXml(chart(`<c:barChart>${data("읽기")}${show}</c:barChart>`))?.fallback, "labels")
  assert.equal(prepareChartRenderXml(chart(`<c:barChart>${data("쓰기")}${hide}</c:barChart>`))?.fallback, false)
})
