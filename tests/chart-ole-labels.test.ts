import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import CFB from "cfb"
import JSZip from "jszip"
import { hwpxToHwp, parse } from "../src/index.js"
import { tbl, tc } from "../src/hwpx/gen-gongmun-extra.js"
import { loadRhwp } from "../src/hwpx/rhwp.js"
import { loadSharp } from "../src/image/webp.js"
import { chartDataSvg } from "../src/render/chart-data-svg.js"

async function labeledOle(variant: string) {
  const zip = await JSZip.loadAsync(await readFile(new URL("./fixtures/hwpx-chart-render/ole-control.hwpx", import.meta.url)))
  const path = "Contents/section0.xml"
  const section = await zip.file(path)!.async("string")
  const ole = section.match(/<hp:ole\b[\s\S]*?<\/hp:ole>/)?.[0]
  assert.ok(ole)
  let control = variant === "hwpx-switch" ? `<hp:switch><hp:case hp:required-namespace="urn:unsupported"/><hp:default>${ole}</hp:default></hp:switch>` : ole
  if (variant === "hwpx-cell") {
    const cell = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${ole}</hp:run></hp:p>`
    control = tbl([tc({ bf: 1, row: 0, col: 0, w: 36000, h: 21000, paras: cell, vAlign: "TOP" })], 36000, 21000, 1)
  }
  zip.file(path, section.replace(/<hp:switch\b[^>]*>[\s\S]*?<\/hp:switch>/, control))
  const data = await zip.file("BinData/ole1.ole")!.async("nodebuffer")
  const original = Buffer.from(CFB.find(CFB.parse(data.subarray(4)), "/OOXMLChartContents")!.content)
  const offset = data.indexOf(original)
  assert.ok(offset >= 0)
  const xml = original.toString().replace(/<mc:AlternateContent[\s\S]*?<\/mc:AlternateContent>/, "")
    .replaceAll("<c:val>", '<c:dLbls><c:showVal val="1"/></c:dLbls><c:val>')
  assert.ok(Buffer.byteLength(xml) <= original.length)
  data.fill(32, offset, offset + original.length)
  data.write(xml, offset)
  if (variant === "hwpx-alias") {
    const manifest = await zip.file("Contents/content.hpf")!.async("string")
    zip.file("Contents/content.hpf", manifest.replace("BinData/ole1.ole", "BinData/display.bin"))
    zip.file("BinData/display.bin", data)
  } else zip.file("BinData/ole1.ole", data)
  return { hwpx: await zip.generateAsync({ type: "nodebuffer" }), xml }
}

const sharp = await loadSharp()
for (const format of ["hwp", "hwpx", "hwpx-switch", "hwpx-alias", "hwpx-cell", "hwp-stale"]) {
  test(`${format} OLE export draws the labeled series from the active object`, { skip: !sharp || !(await loadRhwp()) }, async () => {
    assert.ok(sharp)
    const { hwpx, xml } = await labeledOle(format)
    let input = format.startsWith("hwpx") ? hwpx : Buffer.from(await hwpxToHwp(hwpx))
    if (format === "hwp-stale") {
      const outer = CFB.parse(input)
      CFB.utils.cfb_add(outer, "/OldObjects/BIN0001.OLE", Buffer.alloc(128))
      input = CFB.write(outer, { type: "buffer" })
    }
    const result = await parse(input, { chartImages: true })
    assert.ok(result.success)
    const png = result.images?.find(image => image.filename.startsWith("image_chart_"))
    assert.ok(png, JSON.stringify(result.warnings))
    const { width, height } = await sharp(png.data).metadata()
    const expected = chartDataSvg(xml, width!, height!)
    assert.ok(expected)
    const pixels = await sharp(Buffer.from(expected)).png().toBuffer()
    assert.ok(pixels.equals(Buffer.from(png.data)), "labeled bars should use the chart data renderer")
  })
}

test("a sparse labeled chart can still use the native drawing when its grid exceeds the data renderer limit",
  { skip: !sharp || !(await loadRhwp()) }, async () => {
    const zip = await JSZip.loadAsync(await readFile(new URL("./fixtures/hwpx-chart-render/ole-control.hwpx", import.meta.url)))
    const series = Array.from({ length: 101 }, (_, i) => {
      const points = Array.from({ length: i === 0 ? 200 : 1 }, (_, j) => `<c:pt idx="${j}"><c:v>${j % 6 + 1}</c:v></c:pt>`)
      return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:val><c:numLit><c:ptCount val="${points.length}"/>${points.join("")}</c:numLit></c:val></c:ser>`
    }).join("")
    const xml = '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea>' +
      `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${series}<c:dLbls><c:showVal val="1"/></c:dLbls></c:barChart>` +
      '</c:plotArea></c:chart></c:chartSpace>'
    assert.equal(chartDataSvg(xml, 860, 500), undefined)
    zip.file("Chart/chart1.xml", xml)
    const result = await parse(await zip.generateAsync({ type: "nodebuffer" }), { chartImages: true })
    assert.ok(result.success)
    assert.deepEqual(result.images?.map(i => i.filename), ["image_chart_1_1.png"])
  })

for (const format of ["hwp", "hwpx"]) {
  test(`${format} reads different labeled objects in adjacent cells`, { skip: !sharp || !(await loadRhwp()) }, async () => {
    assert.ok(sharp)
    const { hwpx, xml } = await labeledOle("hwpx")
    const zip = await JSZip.loadAsync(hwpx)
    const manifest = await zip.file("Contents/content.hpf")!.async("string")
    zip.file("Contents/content.hpf", manifest.replace("</opf:manifest>", '<opf:item id="ole2" href="BinData/ole2.ole" media-type="application/ole" isEmbeded="0"/></opf:manifest>'))
    const second = Buffer.from(await zip.file("BinData/ole1.ole")!.async("nodebuffer"))
    const offset = second.indexOf(xml)
    assert.ok(offset > 0)
    const other = xml.replace(">4.3<", ">9.7<")
    assert.notEqual(other, xml)
    second.write(other, offset)
    zip.file("BinData/ole2.ole", second)
    const path = "Contents/section0.xml"
    const section = await zip.file(path)!.async("string")
    const ole = section.match(/<hp:ole\b[\s\S]*?<\/hp:ole>/)?.[0]
    assert.ok(ole)
    const cells = [0, 1].map(col => {
      const object = ole.replace('width="32250"', 'width="13500"').replace('height="18750"', 'height="8625"')
        .replace('binaryItemIDRef="ole1"', `binaryItemIDRef="ole${col + 1}"`).replace('id="1117817146"', `id="${col + 1}"`)
      const paras = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${object}</hp:run></hp:p>`
      return tc({ bf: 1, row: 0, col, w: 18000, h: 12000, paras, vAlign: "TOP" })
    })
    zip.file(path, section.replace(ole, tbl([cells.join("")], 36000, 12000, 2)))
    const bytes = await zip.generateAsync({ type: "nodebuffer" })
    const result = await parse(format === "hwp" ? await hwpxToHwp(bytes) : bytes, { chartImages: true })
    assert.ok(result.success)
    const images = result.images?.filter(i => i.filename.startsWith("image_chart_")) ?? []
    assert.equal(images.length, 2)
    for (const [index, image] of images.entries()) {
      const { width, height } = await sharp(image.data).metadata()
      const expected = chartDataSvg(index ? other : xml, width!, height!)
      assert.ok(expected)
      assert.ok((await sharp(Buffer.from(expected)).png().toBuffer()).equals(Buffer.from(image.data)), `cell ${index}`)
    }
  })
}
