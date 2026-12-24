import assert from "node:assert/strict"
import { test } from "node:test"
import CFB from "cfb"
import { withLegacyChartLegend } from "../src/render/legacy-chart-legend.js"
import { DOMParser } from "../src/xml/dom.js"

const u16 = (...values: number[]) => {
  const bytes = Buffer.alloc(values.length * 2)
  values.forEach((n, i) => bytes.writeUInt16LE(n, i * 2))
  return bytes
}
const i32 = (...values: number[]) => {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((n, i) => bytes.writeInt32LE(n, i * 4))
  return bytes
}
const f32 = (...values: number[]) => {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((n, i) => bytes.writeFloatLE(n, i * 4))
  return bytes
}

const vtClass = (id: number, name: string, version = 1) => {
  const bytes = Buffer.from(`${name}\0`)
  return Buffer.concat([i32(id), u16(bytes.length), bytes, u16(version)])
}
const object = 4, string = 5, value = 6, backdrop = 8, text = 13, font = 14, section = 15
const series = 26, label = 28
const stringObject = (id: number, bytes: Buffer) => [i32(id, string), u16(bytes.length), bytes, Buffer.alloc(1), i32(value, object)]

function fixture(visible: boolean) {
  // The first series has a CP949-only label. The second keeps a Unicode copy.
  const first = Buffer.concat([Buffer.from("b9b0b0a192de", "hex"), Buffer.from(" & <A>")])
  const second = Buffer.concat([Buffer.from("ANSI\0\0"), Buffer.from("비율 (%)\0", "utf16le")])
  const entry = (index: number, paint: number, rgb: string, nameBytes: Buffer) => {
    const style = Buffer.alloc(62)
    for (const at of [0, 22, 44]) style.writeUInt16LE(1, at)
    Buffer.from(rgb, "hex").copy(style, paint === 6 ? 10 : 50)

    const textBlock = Buffer.alloc(74)
    textBlock.writeUInt16LE(1, 0)
    textBlock.writeInt32LE(-1, 12)
    textBlock.writeInt32LE(font, 20)
    textBlock.writeInt32LE(object, 42)
    textBlock.writeInt32LE(81 + index, 70)

    const selectors = Buffer.alloc(74)
    selectors.writeUInt16LE(index, 0)
    selectors.writeUInt16LE(27, 2)
    selectors.writeInt16LE(paint, 22)
    selectors.writeInt32LE(object, 70)
    return [
      style, ...(index === 0 ? [vtClass(label, "VtSeriesLabel")] : []),
      ...stringObject(81 + index, nameBytes), i32(91 + index, label, text), textBlock, selectors,
    ]
  }

  const contents = Buffer.concat([
    Buffer.alloc(40), vtClass(0, "VtChart", 6), vtClass(object, "VtObject"),
    vtClass(string, "VtString"), vtClass(value, "VtValue"),
    f32(0, 0, 800, 800), i32(11), vtClass(backdrop, "VtBackdrop"),
    vtClass(text, "VtTextBlock", 2), vtClass(font, "VtFont"), vtClass(section, "VtChartSection"),
    vtClass(16, "VtChartLegend"), i32(51, font), ...stringObject(52, Buffer.from("Sans")),
    f32(8), Buffer.alloc(10), i32(object), Buffer.alloc(10), i32(section),
    u16(240, 240, 1, visible ? 0xffff : 0), f32(30, 600, 770, 750), u16(8), i32(-1, object),
    vtClass(17, "VtChartPlot", 4), i32(64), vtClass(series, "VtSeries", 2), ...entry(0, 6, "a1357c", first),
    i32(65, series), ...entry(1, 1, "1379b2", second), i32(66), vtClass(30, "VtChartTitle"),
  ])
  const storage = CFB.utils.cfb_new()
  CFB.utils.cfb_add(storage, "HWPChart.Info", Buffer.alloc(128))
  CFB.utils.cfb_add(storage, "Contents", contents)
  return CFB.write(storage, { type: "buffer" }) as Buffer
}

const bbox = { x: 0, y: 0, width: 800, height: 450 }
const svg = '<svg width="800" height="450" viewBox="0 0 800 450" data-ole-chart-presentation="legacy-mixed">' +
  '<rect width="800" height="450" fill="white"/><svg x="80" y="120" width="640" height="280">' +
  '<rect x="200" y="180" width="10" height="20" fill="#1379b2"/><path d="M 0 20 L 600 40" stroke="#a1357c"/></svg></svg>'

test("legacy mixed chart restores the saved text and matching marker above the plot", () => {
  const ole = fixture(true)
  const data = Buffer.concat([i32(ole.length), ole])
  const fixed = withLegacyChartLegend(svg, data, bbox)
  const doc = new DOMParser().parseFromString(fixed)
  const legend = doc.getElementsByTagName("g")[0]
  assert.ok(legend)
  const [first, second] = Array.from(legend.getElementsByTagName("text"))
  assert.deepEqual([first.textContent, second.textContent], ["물가믜 & <A>", "비율 (%)"])
  assert.ok(Number(first.getAttribute("x")) < Number(second.getAttribute("x")))
  assert.ok(Number(first.getAttribute("y")) < 120)
  assert.equal(first.getAttribute("y"), second.getAttribute("y"))
  assert.equal(legend.getElementsByTagName("path")[0].getAttribute("stroke"), "#a1357c")
  assert.equal(legend.getElementsByTagName("rect")[0].getAttribute("fill"), "#1379b2")
  assert.equal(withLegacyChartLegend(fixed, data, bbox), fixed)
  assert.equal(fixed.replace(/<g class="kordoc-legacy-chart-legend".*<\/g>/, ""), svg)
})

test("legacy legend repair leaves hidden, unmatched and damaged charts alone", () => {
  const data = fixture(true)
  assert.equal(withLegacyChartLegend(svg, fixture(false), bbox), svg)
  assert.equal(withLegacyChartLegend(svg, data.subarray(0, 8), bbox), svg)
  const unmatched = svg.replace("#1379b2", "#f00baa")
  assert.equal(withLegacyChartLegend(unmatched, data, bbox), unmatched)
  const rendered = svg.replace("</svg></svg>", '</svg><text x="40" y="60">비율 (%)</text></svg>')
  assert.equal(withLegacyChartLegend(rendered, data, bbox), rendered)
})
