import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { loadRhwp } from "../src/hwpx/rhwp.js"
import { loadSharp } from "../src/image/webp.js"

const dependencies = { skip: !(await loadRhwp()) || !(await loadSharp()) }
const fixture = (name: string) => readFile(new URL(`./fixtures/hwpx-chart-render/${name}.hwpx`, import.meta.url))
const sectionPath = "Contents/section0.xml"
const chartFile = "Chart/chart1.xml"
const hiding = /<hp:ctrl><hp:pageHiding\b[^>]*\/><\/hp:ctrl>/
const deleted = (xml: string) =>
  '<hp:ctrl><hp:deleteBegin Id="53" TcId="53"/></hp:ctrl>' + xml + '<hp:ctrl><hp:deleteEnd Id="53"/></hp:ctrl>'

async function masterFixture(name = "header-even") {
  const zip = await JSZip.loadAsync(await fixture(name))
  const original = await zip.file(sectionPath)!.async("text")
  const header = original.match(/<hp:header\b[\s\S]*?<\/hp:header>/)?.[0]
  const sub = header?.match(/<hp:subList\b[\s\S]*?<\/hp:subList>/)?.[0]
  const native = sub?.match(/<hp:chart\b[\s\S]*?<\/hp:chart>/)?.[0]
  assert.ok(header && sub && native)
  const section = original.replace(header, "")
  const writeMaster = (index: number, type: string, content = sub, attributes = "") => {
    // The internal ID need not equal the filename.
    zip.file(`Contents/masterpage${index}.xml`, `<hm:masterPage xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" id="master-${index}" type="${type}" ${attributes}>${content}</hm:masterPage>`)
  }
  const withRefs = (xml: string, ...indices: number[]) => xml
    .replace('masterPageCnt="0"', `masterPageCnt="${indices.length}"`)
    .replace("</hp:secPr>", indices.map(index => `<hp:masterPage idRef="master-${index}"/>`).join("") + "</hp:secPr>")
  return { zip, section, sub, native, writeMaster, withRefs }
}

async function read(zip: JSZip, options: Parameters<typeof parse>[1] = { chartImages: true }) {
  const result = await parse(await zip.generateAsync({ type: "nodebuffer" }), options)
  assert.ok(result.success, result.success ? undefined : result.error)
  return {
    images: result.images?.filter(image => image.filename.startsWith("image_chart_")) ?? [],
    pages: result.blocks.filter(block => block.type === "image" && block.text?.startsWith("image_chart_")).map(block => block.pageNumber),
    skipped: result.warnings?.filter(warning => warning.code === "SKIPPED_IMAGE") ?? [],
    mode: result.metadata?.pageMode,
  }
}

test("a native chart on an even master is exported only on its visible page", dependencies, async () => {
  const { zip, section, writeMaster, withRefs } = await masterFixture()
  writeMaster(0, "EVEN")
  zip.file(sectionPath, withRefs(section, 0))
  assert.deepEqual((await read(zip)).pages, [2])
  assert.deepEqual((await read(zip, { chartImages: true, pages: [2] })).images.map(image => image.filename), ["image_chart_2_1.png"])
  assert.deepEqual((await read(zip, { chartImages: true, pages: [1] })).pages, [])
  assert.deepEqual((await read(zip, {})).pages, [])
  assert.deepEqual((await read(zip, { charts: true })).pages, [])
})

test("a special master replaces or overlays the regular master", dependencies, async () => {
  const { zip, section, sub, native, writeMaster, withRefs } = await masterFixture()
  writeMaster(0, "BOTH")
  writeMaster(1, "EVEN", sub.replace(native, ""))
  writeMaster(2, "LAST_PAGE", sub, 'pageDuplicate="1"')
  // Even replaces both on page 2. The last-page chart overlays that empty even master.
  zip.file(sectionPath, withRefs(section, 0, 1, 2))
  assert.deepEqual((await read(zip)).pages, [1, 2])
  writeMaster(3, "OPTIONAL_PAGE", sub.replace(native, ""), 'pageNumber="2"')
  // The last declaration wins when two special masters target the same page.
  zip.file(sectionPath, withRefs(section, 0, 2, 3))
  assert.deepEqual((await read(zip)).pages, [1])
  writeMaster(3, "OPTIONAL_PAGE", sub.replace(native, ""), 'pageNumber="2" pageDuplicate="1"')
  const repeated = await read(zip)
  assert.deepEqual(repeated.pages, [1, 2])
  assert.deepEqual(repeated.images[0].data, repeated.images[1].data)
})

test("hidden or deleted master charts and unused parts do not export or warn", dependencies, async () => {
  const fixture = await masterFixture("header-hidden2")
  const { zip, sub, native, writeMaster, withRefs } = fixture
  const section = fixture.section.replace('hideMasterPage="0"', 'hideMasterPage="1"')
  writeMaster(0, "EVEN")
  writeMaster(1, "BOTH", sub.replace(native, native.replace(chartFile, "Chart/missing-unused.xml")))
  zip.file(sectionPath, withRefs(section, 0))
  assert.deepEqual((await read(zip)).pages, [])
  assert.deepEqual((await read(zip)).skipped, [])
  assert.match(section, hiding)
  zip.file(sectionPath, withRefs(section.replace(hiding, deleted), 0))
  assert.deepEqual((await read(zip)).pages, [2])
  writeMaster(0, "EVEN", sub.replace(native, deleted))
  assert.deepEqual((await read(zip)).pages, [])
  assert.deepEqual((await read(zip)).skipped, [])
})

test("a tracked deletion of a page-hiding control leaves the header chart visible", dependencies, async () => {
  const zip = await JSZip.loadAsync(await fixture("header-hidden2"))
  const section = await zip.file(sectionPath)!.async("text")
  assert.match(section, hiding)
  zip.file(sectionPath, section.replace(hiding, deleted))
  assert.deepEqual((await read(zip)).pages, [2])
})

test("visible master charts follow section-mode page filters without repeating", dependencies, async () => {
  const { zip, section, writeMaster, withRefs } = await masterFixture()
  writeMaster(0, "BOTH")
  zip.file(sectionPath, withRefs(section.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, ""), 0))
  const result = await read(zip, { chartImages: true, pages: [1], reflowPages: false })
  assert.equal(result.mode, "section")
  assert.deepEqual(result.pages, [1])
})

async function addOle(zip: JSZip) {
  const donor = await JSZip.loadAsync(await fixture("ole-control"))
  const ole = (await donor.file(sectionPath)!.async("text")).match(/<hp:ole\b[\s\S]*?<\/hp:ole>/)?.[0]
  assert.ok(ole)
  zip.file("BinData/ole1.ole", await donor.file("BinData/ole1.ole")!.async("uint8array"))
  const manifestPath = "Contents/content.hpf"
  const manifest = await zip.file(manifestPath)!.async("text")
  zip.file(manifestPath, manifest.replace("</opf:manifest>", '<opf:item id="ole1" href="BinData/ole1.ole" media-type="application/ole" isEmbeded="0"/></opf:manifest>'))
  return ole
}

test("a master OLE chart uses its embedded data only on visible pages", dependencies, async () => {
  const { zip, section, sub, native, writeMaster, withRefs } = await masterFixture()
  const ole = await addOle(zip)
  writeMaster(0, "EVEN", sub.replace(native, ole))
  zip.file(sectionPath, withRefs(section, 0))
  const result = await read(zip)
  assert.deepEqual(result.pages, [2])
  assert.deepEqual(result.skipped, [])
  assert.deepEqual((await read(zip, { chartImages: true, pages: [1] })).pages, [])
  assert.deepEqual((await read(zip, { chartImages: true, pages: [2] })).images, result.images)
  writeMaster(0, "EVEN", sub.replace(native, deleted(ole)))
  assert.deepEqual((await read(zip)).pages, [])
})

test("a native master chart and a body OLE export one image each", dependencies, async () => {
  const { zip, section, writeMaster, withRefs } = await masterFixture()
  const ole = await addOle(zip)
  writeMaster(0, "EVEN")
  zip.file(sectionPath, withRefs(section.replace("After Alpha</hp:t>", "After Alpha</hp:t>" + ole), 0))
  const result = await read(zip)
  assert.deepEqual(result.pages, [2, 2])
  assert.equal(result.images.length, 2)
  assert.deepEqual(result.skipped, [])
})

function sectionBreak(xml: string, nextProperties: string): string {
  const nextParagraphText = "<hp:t>After Alpha</hp:t>"
  assert.ok(xml.includes(nextParagraphText))
  return xml.replace(nextParagraphText, nextProperties + nextParagraphText)
}

test("a new section definition in the same XML ends the previous master", dependencies, async () => {
  const { zip, section, sub, native, writeMaster, withRefs } = await masterFixture()
  const properties = section.match(/<hp:secPr\b[\s\S]*?<\/hp:secPr>/)?.[0]
  assert.ok(properties)
  writeMaster(0, "BOTH")
  writeMaster(1, "BOTH", sub.replace(native, "").replace("HDR", "NEWMASTER"))
  zip.file(sectionPath, sectionBreak(withRefs(section, 0), withRefs(properties, 1)))
  assert.deepEqual((await read(zip)).pages, [1])
  assert.deepEqual((await read(zip, { chartImages: true, pages: [2] })).pages, [])
})

test("a new section in the same XML inherits parity and applies its own first-page visibility", dependencies, async () => {
  const { zip, section, sub, native, writeMaster, withRefs } = await masterFixture()
  const properties = section.match(/<hp:secPr\b[\s\S]*?<\/hp:secPr>/)?.[0]
  assert.ok(properties)
  writeMaster(0, "EVEN")
  writeMaster(1, "ODD", sub.replace(native, ""))
  zip.file(sectionPath, sectionBreak(withRefs(section, 0), withRefs(properties, 1)))
  assert.deepEqual((await read(zip)).pages, [2])
  const hidden = properties.replace('hideFirstMasterPage="0"', 'hideFirstMasterPage="1"')
  zip.file(sectionPath, sectionBreak(withRefs(section, 0), withRefs(hidden, 1)))
  assert.deepEqual((await read(zip)).pages, [])
})
