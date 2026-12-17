import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { loadRhwp } from "../src/hwpx/rhwp.js"
import { loadSharp } from "../src/image/webp.js"

const fixture = (name: string) => readFile(new URL(`./fixtures/hwpx-chart-render/${name}.hwpx`, import.meta.url))
const dependencies = { skip: !(await loadRhwp()) || !(await loadSharp()) }

async function chart(input: Buffer | ArrayBuffer, pages?: number[]) {
  const result = await parse(input, { charts: true, chartImages: true, pages })
  assert.ok(result.success, result.success ? undefined : result.error)
  return result
}

const skipped = (result: Awaited<ReturnType<typeof chart>>) =>
  result.warnings?.filter(warning => warning.code === "SKIPPED_IMAGE") ?? []
const chartImages = (result: Awaited<ReturnType<typeof chart>>) =>
  result.images?.filter(image => image.filename.startsWith("image_chart_")) ?? []

test("native chart images and value tables follow the saved page when Rhwp reflows the chart", dependencies, async () => {
  const input = await fixture("height-17000")
  const first = await chart(input, [1])
  const second = await chart(input, [2])
  assert.equal(first.metadata?.pageCount, 2)
  assert.ok(first.blocks.some(block => block.type === "table" && block.pageNumber === 1))
  assert.deepEqual(chartImages(first).map(image => image.filename), ["image_chart_1_1.png"])
  assert.equal(chartImages(second).length, 0)
  assert.equal(skipped(first).length + skipped(second).length, 0)
})

test("a missing even-page header chart warns on page two only", dependencies, async () => {
  const input = await fixture("header-even")
  assert.equal(chartImages(await chart(input, [1])).length, 0)
  assert.equal(chartImages(await chart(input, [2])).length, 1)
  const zip = await JSZip.loadAsync(input)
  zip.remove("Chart/chart1.xml")
  const damaged = await zip.generateAsync({ type: "nodebuffer" })
  assert.equal(skipped(await chart(damaged, [1])).length, 0)
  assert.deepEqual(skipped(await chart(damaged, [2])).map(warning => warning.page), [2])
})

test("an unrelated deleted OLE in an unsupported case does not remove the selected chart", dependencies, async () => {
  const input = await fixture("multiole-chart-tracked-declared")
  const first = await chart(input, [1])
  const second = await chart(input, [2])
  assert.match(first.markdown, /Beta series/)
  assert.equal(chartImages(first).length, 1)
  assert.deepEqual(chartImages(first)[0].data, chartImages(second)[0].data)
})

test("dangling section declarations preserve healthy chart images", dependencies, async () => {
  const input = await fixture("sections-control")
  const original = await chart(input)
  const zip = await JSZip.loadAsync(input)
  const name = "Contents/content.hpf"
  const manifest = await zip.file(name)?.async("text") ?? ""
  assert.match(manifest, /<\/opf:spine>/)
  zip.file(name, manifest.replace("</opf:manifest>", '<opf:item id="missing" href="Contents/section99.xml" media-type="application/xml"/></opf:manifest>')
    .replace("</opf:spine>", '<opf:itemref idref="missing"/></opf:spine>'))
  const damaged = await chart(await zip.generateAsync({ type: "nodebuffer" }))
  assert.equal(chartImages(original).length, 2)
  assert.deepEqual(chartImages(damaged).map(image => image.data), chartImages(original).map(image => image.data))
  assert.equal(skipped(damaged).length, 1)
})

test("a missing primary chart uses its still-renderable OLE alternative", dependencies, async () => {
  const zip = await JSZip.loadAsync(await fixture("ole-control"))
  zip.remove("Chart/chart1.xml")
  const damaged = await chart(await zip.generateAsync({ type: "nodebuffer" }))
  assert.equal(chartImages(damaged).length, 1)
  assert.match(skipped(damaged)[0]?.message ?? "", /원본 차트 그림 생략/)
  assert.match(damaged.markdown, /계열 1/)
})

const chartFence = (type = 0) => `\n\n\`\`\`chart\ntype: ${type}\nsize: 15x15\ncat: A, B, C\nSeries: 3, 5, 7\n\`\`\`\n`

test("distinct native parts all export even beyond the renderer package's chart limit", dependencies, async () => {
  const buffer = await markdownToHwpx("Chart index" + chartFence().repeat(65))
  const result = await chart(buffer)
  assert.equal(chartImages(result).length, 65)
  assert.equal(new Set(chartImages(result).map(image => image.filename)).size, 65)
  assert.equal(skipped(result).length, 0)
})

test("the six chart types that returned placeholders now export real PNGs", dependencies, async () => {
  const result = await chart(await markdownToHwpx([8, 9, 10, 11, 18, 19].map(chartFence).join("")))
  const sharp = await loadSharp()
  assert.ok(sharp)
  assert.equal(chartImages(result).length, 6)
  for (const image of chartImages(result)) {
    const png = await sharp(image.data).stats()
    assert.ok(png.channels.some(channel => channel.stdev > 0))
  }
  assert.equal(skipped(result).length, 0)
})

test("exact chart paths take precedence over numbered aliases and U+FFFD is preserved", dependencies, async () => {
  const original = await markdownToHwpx(chartFence().replace("Series", "Series�name"))
  const defaultZip = await JSZip.loadAsync(original)
  const chartPath = "Chart/chart1.xml"
  const part = await defaultZip.file(chartPath)?.async("text")
  assert.ok(part)
  const sectionPath = "Contents/section0.xml"
  const section = await defaultZip.file(sectionPath)?.async("text") ?? ""
  assert.match(section, /chartIDRef="Chart\/chart1.xml"/)
  defaultZip.file(sectionPath, section.replace('chartIDRef="Chart/chart1.xml"', 'chartIDRef="Chart/chart01.xml"'))
  defaultZip.file("Chart/chart01.xml", part)
  defaultZip.file(chartPath, part.replace("Series�name", "Wrong series"))
  const colliding = await chart(await defaultZip.generateAsync({ type: "nodebuffer" }))
  const numericZip = await JSZip.loadAsync(original)
  numericZip.file(sectionPath, section.replace('chartIDRef="Chart/chart1.xml"', 'chartIDRef="1"'))
  const numeric = await chart(await numericZip.generateAsync({ type: "nodebuffer" }))
  assert.equal(chartImages(colliding).length, 1)
  assert.equal(chartImages(numeric).length, 1)
  assert.deepEqual(chartImages(colliding)[0].data, chartImages(numeric)[0].data)
  assert.match(colliding.markdown, /Series�name/)
  assert.equal(skipped(numeric).length + skipped(colliding).length, 0)
})

test("hidden and superseded headers do not export their charts", dependencies, async () => {
  for (const name of ["header-hidden2", "header-override2"]) {
    const result = await chart(await fixture(name))
    assert.equal(chartImages(result).length, 0)
    assert.equal(skipped(result).length, 0)
  }
})

test("a deleted fallback OLE has neither an image nor a value table", dependencies, async () => {
  const result = await chart(await fixture("fallback-deleted-ole"))
  assert.equal(chartImages(result).length, 0)
  assert.ok(result.blocks.every(block => block.type !== "table"))
  assert.equal(skipped(result).length, 1)
})

test("a chart in a nested ZIP path resolves through either its exact path or its manifest alias", dependencies, async () => {
  const src = await markdownToHwpx(chartFence())
  const original = await chart(src)
  for (const [ref, manifestPath] of [
    ["Chart/custom/summary.xml", "Contents/content.hpf"],
    ["sales", "Contents/content.hpf"],
    ["sales", "content.hpf"],
    ["sales", "Contents/Content.hpf"],
  ]) {
    const zip = await JSZip.loadAsync(src)
    const xml = await zip.file("Chart/chart1.xml")?.async("text")
    assert.ok(xml)
    zip.remove("Chart/chart1.xml")
    zip.file("Chart/custom/summary.xml", xml)
    const section = "Contents/section0.xml", manifest = "Contents/content.hpf"
    zip.file(section, (await zip.file(section)?.async("text") ?? "").replace('chartIDRef="Chart/chart1.xml"', `chartIDRef="${ref}"`))
    const contents = await zip.file(manifest)?.async("text") ?? ""
    zip.remove(manifest)
    zip.file(manifestPath, contents.replace('id="chart1" href="Chart/chart1.xml"', 'id="sales" href="Chart/custom/summary.xml"'))
    const result = await chart(await zip.generateAsync({ type: "nodebuffer" }))
    assert.equal(chartImages(result).length, 1)
    assert.deepEqual(chartImages(result)[0].data, chartImages(original)[0].data)
    assert.match(result.markdown, /Series/)
    assert.equal(skipped(result).length, 0)
  }
})

test("a damaged native and OLE chart pair emits a skip warning", dependencies, async () => {
  for (const broken of [false, true]) {
    const zip = await JSZip.loadAsync(await fixture("ole-control"))
    zip.remove("Chart/chart1.xml")
    if (broken) zip.file("BinData/ole1.ole", "unreadable OLE")
    else zip.remove("BinData/ole1.ole")
    const result = await chart(await zip.generateAsync({ type: "nodebuffer" }))
    assert.equal(chartImages(result).length, 0)
    assert.equal(skipped(result).length, 1)
  }
})

test("a chart with 10,001 cached values warns instead of drawing a truncated image", dependencies, async () => {
  const zip = await JSZip.loadAsync(await markdownToHwpx(chartFence()))
  const points = Array.from({ length: 10_001 }, (_, i) =>
    `<c:pt idx="${i}"><c:v>${i === 10_000 ? 999 : 1}</c:v></c:pt>`).join("")
  zip.file("Chart/chart1.xml", `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
    <c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/>
    <c:val><c:numRef><c:f>Sheet1!$A$1:$A$10001</c:f><c:numCache><c:ptCount val="10001"/>${points}</c:numCache></c:numRef></c:val>
    </c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`)
  const result = await parse(await zip.generateAsync({ type: "nodebuffer" }), { chartImages: true })
  assert.ok(result.success)
  assert.deepEqual(chartImages(result).map(image => image.filename), [])
  assert.doesNotMatch(result.markdown, /image_chart_/)
  assert.deepEqual(skipped(result).map(warning => warning.page), [1])
})

test("unrenderable numeric data is still available as a native chart table", dependencies, async () => {
  const src = await markdownToHwpx(chartFence())
  const zip = await JSZip.loadAsync(src)
  const path = "Chart/chart1.xml"
  const xml = await zip.file(path)?.async("text")
  assert.ok(xml)
  zip.file(path, xml.replace(/<c:v>[357]<\/c:v>/g, "<c:v>#N/A</c:v>"))
  const damaged = await zip.generateAsync({ type: "nodebuffer" })
  const result = await chart(damaged)
  assert.equal(chartImages(result).length, 0)
  assert.match(result.markdown, /#N\/A/)
  assert.equal(skipped(result).length, 1)
})

test("dropBlankImages also removes uniform chart assets and their links", dependencies, async () => {
  const zip = await JSZip.loadAsync(await markdownToHwpx(chartFence()))
  const file = zip.file("Contents/section0.xml")
  assert.ok(file)
  const xml = await file.async("text")
  zip.file(file.name, xml.replace(/<hp:chart\b[\s\S]*?<\/hp:chart>/, chart =>
    chart.replace(/\b(width|height)="\d+"/g, '$1="25"')))
  const input = await zip.generateAsync({ type: "nodebuffer" })
  const result = await parse(input, { chartImages: true, dropBlankImages: true })
  assert.ok(result.success)
  assert.equal(chartImages(await chart(input)).length, 1)
  assert.equal(chartImages(result).length, 0)
  assert.doesNotMatch(result.markdown, /image_chart_/)
})

test("memo charts stay out of body Markdown and endnote charts follow the section end", dependencies, async () => {
  const zip = await JSZip.loadAsync(await fixture("header-even"))
  const file = zip.file("Contents/section0.xml")
  assert.ok(file)
  const section = await file.async("text")
  const header = section.match(/<hp:header\b[\s\S]*?<\/hp:header>/)?.[0]
  const sub = header?.match(/<hp:subList\b[\s\S]*?<\/hp:subList>/)?.[0]
  assert.ok(header && sub)
  zip.file(file.name, section.replace(header, `<hp:fieldBegin type="MEMO" id="12">${sub}</hp:fieldBegin>`))
  const memo = await chart(await zip.generateAsync({ type: "nodebuffer" }))
  assert.equal(chartImages(memo).length, 0)
  assert.doesNotMatch(memo.markdown, /image_chart_/)
  zip.file(file.name, section.replace(header, `<hp:endNote number="1">${sub}</hp:endNote>`))
  const note = await zip.generateAsync({ type: "nodebuffer" })
  assert.equal(chartImages(await chart(note, [1])).length, 0)
  assert.deepEqual(chartImages(await chart(note, [2])).map(i => i.filename), ["image_chart_2_1.png"])
})

test("a repeated header and a body chart export in page order", dependencies, async () => {
  const zip = await JSZip.loadAsync(await fixture("header-even"))
  const file = zip.file("Contents/section0.xml")
  assert.ok(file)
  const section = await file.async("text")
  const native = section.match(/<hp:chart\b[\s\S]*?<\/hp:chart>/)?.[0]
  assert.ok(native)
  zip.file(file.name, section.replace('applyPageType="EVEN"', 'applyPageType="BOTH"')
    .replace("middle paragraph</hp:t>", "middle paragraph</hp:t>" + native.replace('id="9100001"', 'id="9100002"')))
  const result = await chart(await zip.generateAsync({ type: "nodebuffer" }))
  assert.deepEqual(chartImages(result).map(i => i.filename), ["image_chart_1_1.png", "image_chart_1_2.png", "image_chart_2_1.png"])
})

test("an unsupported native plot can still use the switch's OLE drawing", dependencies, async () => {
  const zip = await JSZip.loadAsync(await fixture("ole-control"))
  const path = "Chart/chart1.xml"
  const original = await zip.file(path)?.async("text")
  assert.ok(original)
  zip.remove(path)
  const expected = chartImages(await chart(await zip.generateAsync({ type: "nodebuffer" })))
  assert.equal(expected.length, 1)
  zip.file(path, original.replaceAll("barChart", "surfaceChart"))
  const result = await chart(await zip.generateAsync({ type: "nodebuffer" }))
  assert.deepEqual(chartImages(result).map(i => i.data), expected.map(i => i.data))
  assert.equal(skipped(result).length, 1)
})
