import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import JSZip from "jszip"
import { loadRhwp } from "../src/hwpx/rhwp.js"
import { markdownToHwpx, parse } from "../src/index.js"
import { loadSharp } from "../src/image/webp.js"

const sectionPath = "Contents/section0.xml"
const manifestPath = "Contents/content.hpf"
const chartPath = "Chart/chart1.xml"
const fixture = (name: string) => readFile(new URL(`./fixtures/hwpx-chart-render/${name}.hwpx`, import.meta.url))
const dependencies = { skip: !(await loadRhwp()) || !(await loadSharp()) }
const nativeControl = /<hp:chart\b[\s\S]*?<\/hp:chart>/
const oleControl = /<hp:ole\b[\s\S]*?<\/hp:ole>/

async function fixtureOle() {
  const zip = await JSZip.loadAsync(await fixture("ole-control"))
  const section = await zip.file(sectionPath)!.async("string")
  const ole = section.match(oleControl)?.[0]
  const native = section.match(nativeControl)?.[0]
  assert.ok(ole && native)
  return { zip, section, ole, native }
}

async function chart(input: ArrayBuffer, pages?: number[]) {
  const result = await parse(input, { charts: true, chartImages: true, pages, reflowPages: false })
  assert.ok(result.success, result.success ? undefined : result.error)
  assert.deepEqual(result.warnings?.filter(warning => warning.code === "SKIPPED_IMAGE") ?? [], [])
  return { result, images: result.images?.filter(image => image.filename.startsWith("image_chart_")) ?? [] }
}

test("native and legacy chart images share the order of their controls on the saved page", dependencies, async () => {
  const { zip, section, ole, native } = await fixtureOle()
  const generated = await JSZip.loadAsync(await markdownToHwpx(
    "```chart\ntype: column\ncat: A, B\nDifferent series: 2, 7\n```\n",
  ))
  zip.file(chartPath, await generated.file(chartPath)!.async("string"))
  const renderControls = async (layout: boolean, ...controls: string[]) => {
    const xml = layout ? section : section.replace(/<hp:linesegarray\b[^>]*>[\s\S]*?<\/hp:linesegarray>/g, "")
    zip.file(sectionPath, xml.replace(/<hp:switch>[\s\S]*?<\/hp:switch>/, controls.join("")))
    return chart(await zip.generateAsync({ type: "arraybuffer" }))
  }
  const nativeOnly = await renderControls(true, native)
  const oleOnly = await renderControls(true, ole)
  assert.equal(nativeOnly.images.length, 1)
  assert.equal(oleOnly.images.length, 1)
  assert.notDeepEqual(nativeOnly.images[0].data, oleOnly.images[0].data)
  const differentId = native.replace(/\bid="\d+"/, 'id="1117817161"')

  for (const [controls, expected] of [
    [[ole, differentId], [oleOnly.images[0].data, nativeOnly.images[0].data]],
    [[differentId, ole], [nativeOnly.images[0].data, oleOnly.images[0].data]],
  ] as const) {
    const { result, images } = await renderControls(true, ...controls)
    assert.deepEqual(images.map(image => image.data), expected)
    assert.deepEqual(images.map(image => image.filename), ["image_chart_1_1.png", "image_chart_1_2.png"])
    assert.deepEqual(result.blocks.filter(block => block.type === "image").map(block => [block.pageNumber, block.text]),
      images.map(image => [1, image.filename]))
  }
  const sectionResult = await renderControls(false, ole, differentId)
  assert.equal(sectionResult.result.metadata?.pageMode, "section")
  assert.deepEqual(sectionResult.images.map(image => image.data), [oleOnly.images[0].data, nativeOnly.images[0].data])

})

test("legacy OLE chart images follow their saved body paragraph through same-count reflow", dependencies, async () => {
  const { zip: donor, ole } = await fixtureOle()
  const zip = await JSZip.loadAsync(await fixture("height-17000"))
  const section = await zip.file(sectionPath)!.async("string")
  const original = section.match(nativeControl)?.[0]
  const geometry = original?.match(/<hp:sz\b[\s\S]*?(?=<\/hp:chart>)/)?.[0]
  assert.ok(original && geometry)
  const control = ole.replace(/<hp:sz\b[\s\S]*?(?=<\/hp:ole>)/, geometry)
    .replace('textWrap="SQUARE"', 'textWrap="TOP_AND_BOTTOM"')
  zip.file(sectionPath, section.replace(original, control))
  const manifest = await zip.file(manifestPath)!.async("string")
  const item = '<opf:item id="ole1" href="BinData/ole1.ole" media-type="application/ole" isEmbeded="0"/>'
  zip.file(manifestPath, manifest.replace("</opf:manifest>", `${item}</opf:manifest>`))
  zip.file("BinData/ole1.ole", await donor.file("BinData/ole1.ole")!.async("uint8array"))
  const input = await zip.generateAsync({ type: "arraybuffer" })

  const first = await chart(input, [1])
  const second = await chart(input, [2])
  assert.equal(first.result.metadata?.pageCount, 2)
  assert.ok(first.result.blocks.some(block => block.type === "table" && block.pageNumber === 1))
  assert.deepEqual(first.images.map(image => image.filename), ["image_chart_1_1.png"])
  assert.deepEqual(second.images, [])
})

test("mixed chart image order distinguishes native charts with equal dimensions", dependencies, async () => {
  const { zip, section, ole, native } = await fixtureOle()
  const xml = await zip.file(chartPath)?.async("text")
  assert.ok(xml)
  const otherPath = "Chart/chart2.xml"
  zip.file(otherPath, xml.replace("<c:v>4.3</c:v>", "<c:v>14.3</c:v>").replace("<c:v>계열 1</c:v>", "<c:v>Second chart</c:v>"))
  const manifest = await zip.file(manifestPath)?.async("text") ?? ""
  zip.file(manifestPath, manifest.replace("</opf:manifest>", '<opf:item id="chart2" href="Chart/chart2.xml" media-type="application/xml"/></opf:manifest>'))
  const other = native.replace(chartPath, otherPath).replace(/\bid="\d+"/, 'id="1117817162"')
  const render = async (...controls: string[]) => {
    zip.file(sectionPath, section.replace(/<hp:switch>[\s\S]*?<\/hp:switch>/, controls.join("")))
    return (await chart(await zip.generateAsync({ type: "arraybuffer" }))).images.map(image => image.data)
  }
  const [original] = await render(native)
  const [second] = await render(other)
  const [legacy] = await render(ole)
  assert.ok(original && second && legacy)
  assert.notDeepEqual(original, second)
  assert.deepEqual(await render(ole, native, other), [legacy, original, second])
  assert.deepEqual(await render(native, ole, other), [original, legacy, second])
  assert.deepEqual(await render(native, other, ole), [original, second, legacy])
})

test("a future drawing case preserves the default OLE chart", dependencies, async () => {
  const { zip, section, ole } = await fixtureOle()
  const branch = '<hp:case hp:required-namespace="urn:future"><new:shape xmlns:new="urn:future"/></hp:case>'
  const xml = section.replace(/<hp:switch>[\s\S]*?<\/hp:switch>/, `<hp:switch>${branch}<hp:default>${ole}</hp:default></hp:switch>`)
  zip.file(sectionPath, xml)
  const { result, images } = await chart(await zip.generateAsync({ type: "arraybuffer" }))
  assert.equal(images.length, 1)
  assert.match(result.markdown, /계열 1/)
})

test("section mode exports a running OLE control once per logical section", dependencies, async () => {
  const { zip: donor, ole } = await fixtureOle()
  const zip = await JSZip.loadAsync(await fixture("header-even"))
  const section = await zip.file(sectionPath)!.async("string")
  const manifest = await zip.file(manifestPath)!.async("string")
  const item = '<opf:item id="ole1" href="BinData/ole1.ole" media-type="application/ole" isEmbeded="0"/>'
  zip.file(manifestPath, manifest.replace("</opf:manifest>", item + "</opf:manifest>"))
  zip.file("BinData/ole1.ole", await donor.file("BinData/ole1.ole")!.async("uint8array"))
  zip.file(sectionPath, section.replace('applyPageType="EVEN"', 'applyPageType="BOTH"')
    .replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/, "")
    .replace('<hs:sec ', '<hs:sec xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" ')
    .replace(nativeControl, ole))
  const { result, images } = await chart(await zip.generateAsync({ type: "arraybuffer" }))
  assert.equal(result.metadata?.pageMode, "section")
  assert.deepEqual(images.map(i => i.filename), ["image_chart_1_1.png"])
})
