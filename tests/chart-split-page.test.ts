import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import JSZip from "jszip"
import { loadRhwp } from "../src/hwpx/rhwp.js"
import { loadSharp } from "../src/image/webp.js"
import { markdownToHwpx, parse } from "../src/index.js"

const sectionPath = "Contents/section0.xml"
const manifestPath = "Contents/content.hpf"
const fixture = (name: string) => readFile(new URL(`./fixtures/hwpx-chart-render/${name}.hwpx`, import.meta.url))
const dependencies = { skip: !(await loadRhwp()) || !(await loadSharp()) }

async function splitFixture() {
  const zip = await JSZip.loadAsync(await fixture("height-17000"))
  const section = await zip.file(sectionPath)!.async("string")
  const original = section.match(/<hp:switch>[\s\S]*?<\/hp:switch>/)?.[0]
  assert.ok(original)
  const moved = original.replace('height="17000"', 'height="1000"').replace('width="32250"', 'width="1000"')
  const withoutChart = section.replace(original, "")
  const secondLine = (control: string) => withoutChart.replace("Ordinary paragraph 34</hp:t>", `Ordinary paragraph 34</hp:t>${control}`)
  return { zip, moved, secondLine }
}

async function chart(input: Buffer, pages: number[], chartImages: boolean) {
  const result = await parse(input, { charts: true, chartImages, pages, reflowPages: false })
  assert.ok(result.success, result.success ? undefined : result.error)
  assert.equal(result.metadata.pageMode, "layout")
  assert.equal(result.metadata.pageCount, 2)
  const images = result.images?.filter(image => image.filename.startsWith("image_chart_")) ?? []
  const tables = result.blocks.filter(block => block.type === "table")
  const imageBlocks = result.blocks.filter(block => block.type === "image" && block.text?.startsWith("image_chart_"))
  return { images, tables, imageBlocks }
}

async function assertSecondPage(input: Buffer) {
  const first = await chart(input, [1], true)
  const second = await chart(input, [2], true)
  assert.equal(first.tables.length, 0)
  assert.equal(first.images.length, 0)
  assert.equal(first.imageBlocks.length, 0)
  assert.deepEqual(second.tables.map(block => block.pageNumber), [2])
  assert.deepEqual(second.images.map(image => image.filename), ["image_chart_2_1.png"])
  assert.deepEqual(second.imageBlocks.map(block => block.pageNumber), [2])
}

test("a native chart in a split paragraph follows its saved line", dependencies, async () => {
  const { zip, moved, secondLine } = await splitFixture()
  zip.file(sectionPath, secondLine(moved))
  await assertSecondPage(await zip.generateAsync({ type: "nodebuffer" }))
})

async function chartsAcrossBreak(reusePart: boolean) {
  const { zip, moved, secondLine } = await splitFixture()
  let firstChart = moved.replace('id="9100001"', 'id="9100002"')
  if (!reusePart) {
    firstChart = firstChart.replace("Chart/chart1.xml", "Chart/chart2.xml")
    zip.file("Chart/chart2.xml", await zip.file("Chart/chart1.xml")!.async("uint8array"))
    const manifest = await zip.file(manifestPath)!.async("string")
    zip.file(manifestPath, manifest.replace("</opf:manifest>", '<opf:item id="chart2" href="Chart/chart2.xml" media-type="application/xml"/></opf:manifest>'))
  }
  // The astral character, tab, A, chart and explicit line break use 2 + 8 + 1 + 8 + 1 slots.
  zip.file(sectionPath, secondLine("")
    .replace("Ordinary paragraph 33</hp:t>", `🗂<hp:tab/>A</hp:t>${firstChart}`)
    .replace("<hp:t>Ordinary paragraph 34</hp:t>", `${moved}<hp:t>Ordinary paragraph 34</hp:t>`)
    .replace('textpos="22" vertpos="0"', 'textpos="20" vertpos="0"'))
  return zip.generateAsync({ type: "nodebuffer" })
}

test("controls on each side of the saved break use their HWP slot positions", async () => {
  const input = await chartsAcrossBreak(false)
  assert.deepEqual((await chart(input, [1], false)).tables.map(block => block.pageNumber), [1])
  assert.deepEqual((await chart(input, [2], false)).tables.map(block => block.pageNumber), [2])
})

test("a reused chart part draws on both pages but emits its value table only once", dependencies, async () => {
  const input = await chartsAcrossBreak(true)
  const both = await chart(input, [1, 2], true)
  assert.deepEqual(both.tables.map(block => block.pageNumber), [1])
  assert.deepEqual(both.imageBlocks.map(block => block.pageNumber), [1, 2])
  const second = await chart(input, [2], true)
  assert.deepEqual(second.images.map(image => image.filename), ["image_chart_2_1.png"])
  assert.deepEqual(second.images[0].data, both.images[1].data)
})

test("a body OLE chart in a split paragraph follows its saved line", dependencies, async () => {
  const { zip, moved, secondLine } = await splitFixture()
  const donor = await JSZip.loadAsync(await fixture("ole-control"))
  const donorSection = await donor.file(sectionPath)!.async("string")
  const ole = donorSection.match(/<hp:ole\b[\s\S]*?<\/hp:ole>/)?.[0]
  const geometry = moved.match(/<hp:sz\b[\s\S]*?(?=<\/hp:chart>)/)?.[0]
  assert.ok(ole && geometry)
  const control = ole.replace(/<hp:sz\b[\s\S]*?(?=<\/hp:ole>)/, geometry)
    .replace('textWrap="SQUARE"', 'textWrap="TOP_AND_BOTTOM"')
  const manifest = await zip.file(manifestPath)!.async("string")
  const item = '<opf:item id="ole1" href="BinData/ole1.ole" media-type="application/ole" isEmbeded="0"/>'
  zip.file(manifestPath, manifest.replace("</opf:manifest>", `${item}</opf:manifest>`))
  zip.file("BinData/ole1.ole", await donor.file("BinData/ole1.ole")!.async("uint8array"))
  // Keep the reflowed document at two pages so its body OLE geometry can be matched.
  const xml = secondLine(control)
  const last = xml.match(/<hp:p\b[^>]*><hp:run\b[^>]*><hp:t>Ordinary paragraph 36<\/hp:t>[\s\S]*?<\/hp:p>/)?.[0]
  assert.ok(last)
  const tail = Array.from({ length: 16 }, (_, i) => last.replace("paragraph 36", `paragraph ${37 + i}`)
    .replace('vertpos="3600"', `vertpos="${5400 + 1800 * i}"`)).join("")
  zip.file(sectionPath, xml.replace("<hs:sec ", '<hs:sec xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" ')
    .replace("</hs:sec>", `${tail}</hs:sec>`))
  await assertSecondPage(await zip.generateAsync({ type: "nodebuffer" }))
})

test("a saved page break through a chart control keeps the paragraph page", async () => {
  const { zip, moved, secondLine } = await splitFixture()
  // The chart starts at slot 43 and occupies eight slots.
  zip.file(sectionPath, secondLine(moved).replace('textpos="22" vertpos="0"', 'textpos="44" vertpos="0"'))
  const input = await zip.generateAsync({ type: "nodebuffer" })
  assert.deepEqual((await chart(input, [1], false)).tables.map(block => block.pageNumber), [1])
  assert.equal((await chart(input, [2], false)).tables.length, 0)
})

async function explicitChartBreakFixture() {
  const fence = (series: string, values: string) =>
    `\`\`\`chart\ntype: 0\ncat: A, B, C\n${series}: ${values}\n\`\`\``
  const zip = await JSZip.loadAsync(await markdownToHwpx(
    `${fence("First chart", "3, 5, 7")}\n\n${fence("Second chart", "1, 8, 2")}`,
  ))
  const section = await zip.file(sectionPath)!.async("string")
  const paragraphs = section.match(/<hp:p\b[\s\S]*?<\/hp:p>/g)
  assert.ok(paragraphs && paragraphs.length === 3)
  const [setup, first, second] = paragraphs
  const xml = section.replace(setup, "").replace(first, setup.replace("</hp:p>", first.replace(/^<hp:p\b[^>]*>/, "")))
    .replace(second, second.replace("<hp:p ", '<hp:p pageBreak="1" '))
  return { zip, xml }
}

test("chart tables follow explicit chart-only page breaks without saved lines", async () => {
  const { zip, xml } = await explicitChartBreakFixture()
  zip.file(sectionPath, xml)
  const input = await zip.generateAsync({ type: "nodebuffer" })
  const result = await parse(input, { charts: true, pages: [2], reflowPages: false })
  assert.ok(result.success)
  assert.equal(result.metadata.pageCount, 2)
  assert.match(result.markdown, /Second chart/)
  assert.doesNotMatch(result.markdown, /First chart/)
  assert.deepEqual(result.blocks.map(block => block.pageNumber), [2])

  const defaultParse = await parse(input, { pages: [2], reflowPages: false })
  assert.ok(defaultParse.success)
  assert.equal(defaultParse.metadata.pageMode, "section")
  assert.equal(defaultParse.metadata.pageCount, 1)
})

test("chart images and value tables follow the same explicit page break", dependencies, async () => {
  const { zip, xml } = await explicitChartBreakFixture()
  zip.file(sectionPath, xml)
  const input = await zip.generateAsync({ type: "nodebuffer" })
  const first = await chart(input, [1], true)
  const second = await chart(input, [2], true)
  for (const [page, result] of [[1, first], [2, second]] as const) {
    assert.deepEqual(result.tables.map(block => block.pageNumber), [page])
    assert.deepEqual(result.images.map(image => image.filename), [`image_chart_${page}_1.png`])
    assert.deepEqual(result.imageBlocks.map(block => block.pageNumber), [page])
  }
  assert.notDeepEqual(first.images[0].data, second.images[0].data)
})

test("missing lines and ambiguous chart breaks retain section pagination", async () => {
  const { zip, xml } = await explicitChartBreakFixture()
  for (const ambiguous of [
    xml.replace(' pageBreak="1"', ""),
    xml.replace(' pageBreak="1"', ' pageBreak="1" columnBreak="1"'),
    xml.replace('treatAsChar="1"', 'treatAsChar="0"'),
    xml.replace("</hp:chart>", "</hp:chart><hp:t>Body text</hp:t>"),
    xml.replace("</hp:p>", '<hp:linesegarray><hp:lineseg textpos="0" vertpos="0"/></hp:linesegarray></hp:p>'),
  ]) {
    zip.file(sectionPath, ambiguous)
    const result = await parse(await zip.generateAsync({ type: "nodebuffer" }), { charts: true, pages: [1], reflowPages: false })
    assert.ok(result.success)
    assert.equal(result.metadata.pageMode, "section")
    assert.equal(result.metadata.pageCount, 1)
    assert.deepEqual(result.blocks.filter(block => block.type === "table").map(block => block.pageNumber), [1, 1])
    assert.ok(result.warnings?.some(warning => warning.code === "PAGE_BOUNDARY_APPROXIMATE"))
  }
})

test("an empty inactive chart compatibility branch preserves explicit page breaks", async () => {
  const { zip, xml } = await explicitChartBreakFixture()
  const wrapped = xml.replace(/<hp:chart\b[\s\S]*?<\/hp:chart>/g,
    '<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/ooxmlchart">$&</hp:case><hp:default/></hp:switch>')
  zip.file(sectionPath, wrapped)
  const result = await parse(await zip.generateAsync({ type: "nodebuffer" }), { charts: true, pages: [2], reflowPages: false })
  assert.ok(result.success)
  assert.equal(result.metadata.pageCount, 2)
  assert.deepEqual(result.blocks.filter(block => block.type === "table").map(block => block.pageNumber), [2])
})

async function wrappedChartPages(height: number) {
  const zip = await JSZip.loadAsync(await fixture("height-17000"))
  const section = await zip.file(sectionPath)!.async("string")
  const chartCase = section.match(/<hp:case\b[\s\S]*?<\/hp:case>/)?.[0]
  const paragraphs = section.match(/<hp:p\b[\s\S]*?<\/hp:p>/g)
  assert.ok(chartCase && paragraphs && paragraphs.length >= 2)
  // Every saved line starts at zero. Only the selected chart can explain a page reset.
  const body = Array.from({ length: 5 }, (_, i) => {
    const inactive = chartCase.replace(/required-namespace="[^"]+"/, 'required-namespace="urn:unsupported"')
      .replace('id="9100001"', `id="${11 + i}"`).replace('height="17000"', 'height="49000"')
    const active = chartCase.replace('id="9100001"', `id="${i + 1}"`).replace('height="17000"', `height="${height}"`)
    return (i === 0 ? paragraphs[0] : paragraphs[1]).replace(/vertpos="\d+"/, 'vertpos="0"')
      .replace(/<hp:t>[^<]*<\/hp:t>/, `<hp:switch>${inactive}${active}</hp:switch>`)
  }).join("")
  zip.file(sectionPath, section.replace(/<hp:p\b[\s\S]*<\/hp:p>/, body))
  return zip.generateAsync({ type: "nodebuffer" })
}

test("tall inline charts in the selected switch branch preserve saved pages", async () => {
  const input = await wrappedChartPages(49000)
  const result = await parse(input, { charts: true, pages: [5], reflowPages: false })
  assert.ok(result.success)
  assert.equal(result.metadata.pageMode, "layout")
  assert.equal(result.metadata.pageCount, 5)
  const untracked = await parse(input, { pages: [5], reflowPages: false })
  assert.ok(untracked.success)
  assert.deepEqual([untracked.metadata.pageMode, untracked.metadata.pageCount], ["layout", 5])
})

test("a tall inactive chart cannot make short repeated lines a usable page cache", async () => {
  const result = await parse(await wrappedChartPages(3000), { charts: true, pages: [5], reflowPages: false })
  assert.ok(result.success)
  assert.equal(result.metadata.pageMode, "section")
  assert.equal(result.metadata.pageCount, 1)
})

test("page five exports its wrapped inline chart", dependencies, async () => {
  const result = await parse(await wrappedChartPages(49000), { chartImages: true, pages: [5], reflowPages: false })
  assert.ok(result.success)
  assert.deepEqual(result.images?.map(image => image.filename), ["image_chart_5_1.png"])
})
