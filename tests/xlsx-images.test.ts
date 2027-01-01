/**
 * XLSX 그림: 시트 그리기 파트의 그림(xdr:pic)을 시트 표 뒤 그림 블록과 결과 images 로. 종전엔 그림이 경고 없이 빠졌다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse as parseAny, parseXlsx as parseXlsxAny } from "../src/index.js"
import type { ParseOptions } from "../src/types.js"

// 시트 그림은 xlsxImages 를 켰을 때만 낸다(끄면 출력 불변, review77-sheet-images). 여기 시험은 모두 켜고 본다
const parse = (b: ArrayBuffer, o?: ParseOptions) => parseAny(b, { xlsxImages: true, ...o })
const parseXlsx = (b: ArrayBuffer, o?: ParseOptions) => parseXlsxAny(b, { xlsxImages: true, ...o })

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const RELS = (body: string) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
const DR = 'xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'

/** 1×1 PNG */
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a2f6e5d10000000049454e44ae426082", "hex")
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9])

/** 그림 하나(r:embed = id). blip 을 주면 a:blip 통째로 바꾼다 */
const pic = (id: string, blip?: string) =>
  `<xdr:twoCellAnchor><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="그림 1"/><xdr:cNvPicPr/></xdr:nvPicPr>`
  + `<xdr:blipFill>${blip ?? `<a:blip r:embed="${id}"/>`}<a:stretch/></xdr:blipFill><xdr:spPr/></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`
const shape = (text: string) => `<xdr:twoCellAnchor><xdr:sp><xdr:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></xdr:txBody></xdr:sp></xdr:twoCellAnchor>`

interface Sheet { cell: string; drawing?: string; rels?: string }

async function xlsx(sheets: Sheet[], parts: Record<string, Buffer | string> = {}): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  sheets.forEach((s, k) => {
    const n = k + 1
    zip.file(`xl/worksheets/sheet${n}.xml`, `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${s.cell}</t></is></c></row></sheetData></worksheet>`)
    if (s.drawing === undefined) return
    zip.file(`xl/worksheets/_rels/sheet${n}.xml.rels`, RELS(`<Relationship Id="rIdD" Type="${REL}/drawing" Target="../drawings/drawing${n}.xml"/>`))
    zip.file(`xl/drawings/drawing${n}.xml`, `<xdr:wsDr ${DR}>${s.drawing}</xdr:wsDr>`)
    if (s.rels) zip.file(`xl/drawings/_rels/drawing${n}.xml.rels`, RELS(s.rels))
  })
  for (const [path, data] of Object.entries(parts)) zip.file(path, data)
  zip.file("xl/workbook.xml", `<workbook ${NS}><sheets>${sheets.map((_, k) => `<sheet name="S${k + 1}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join("")}</sheets></workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", RELS(sheets.map((_, k) => `<Relationship Id="rId${k + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${k + 1}.xml"/>`).join("")))
  return zip.generateAsync({ type: "arraybuffer" })
}

const imageRel = (id: string, target: string) => `<Relationship Id="${id}" Type="${REL}/image" Target="${target}"/>`
const skipped = (r: { warnings?: Array<{ code?: string; message: string }> }) => (r.warnings ?? []).filter(w => w.code === "SKIPPED_IMAGE")

describe("XLSX 그림", () => {
  it("그림을 시트 표 뒤 그림 블록과 images 로 낸다", async () => {
    const r = await parseXlsx(await xlsx([{ cell: "본문", drawing: pic("rId1"), rels: imageRel("rId1", "../media/image1.png") }], { "xl/media/image1.png": PNG }))
    assert.ok(r.success)
    const md = r.markdown
    assert.ok(md.indexOf("본문") < md.indexOf("![image](image_001.png)"), md)
    assert.deepEqual(r.images?.map(i => [i.filename, i.mimeType, i.source, i.data.length]), [["image_001.png", "image/png", "xl/media/image1.png", PNG.length]])
    assert.deepEqual(r.blocks.filter(b => b.type === "image").map(b => [b.text, b.pageNumber]), [["image_001.png", 1]])
  })

  it("도형 글과 그림은 그리기 파트에 놓인 차례대로", async () => {
    const r = await parseXlsx(await xlsx([{
      cell: "본문",
      drawing: shape("앞 글") + pic("rId1") + shape("뒤 글") + pic("rId2"),
      rels: imageRel("rId1", "../media/image1.png") + imageRel("rId2", "../media/image2.jpeg"),
    }], { "xl/media/image1.png": PNG, "xl/media/image2.jpeg": JPEG }))
    assert.ok(r.success)
    assert.deepEqual(r.blocks.filter(b => b.type !== "heading" && b.type !== "table").map(b => b.text), ["앞 글", "image_001.png", "뒤 글", "image_002.jpeg"])
  })

  it("같은 그림 파트는 시트·그림이 여럿이어도 한 번만 풀고 같은 이름", async () => {
    const rels = imageRel("rId1", "../media/image1.png") + imageRel("rId2", "/xl/media/image1.png")
    const r = await parseXlsx(await xlsx([
      { cell: "가", drawing: pic("rId1") + pic("rId2"), rels },
      { cell: "나", drawing: pic("rId1"), rels },
    ], { "xl/media/image1.png": PNG }))
    assert.ok(r.success)
    assert.equal(r.images?.length, 1)
    assert.deepEqual(r.blocks.filter(b => b.type === "image").map(b => [b.text, b.pageNumber]), [["image_001.png", 1], ["image_001.png", 1], ["image_001.png", 2]])
  })

  it("images: false 면 바이트 없이 자리 표시만, 번호·확장자는 images: true 와 같다", async () => {
    const buf = await xlsx([{
      cell: "본문",
      drawing: pic("rId1") + pic("rId2"),
      rels: imageRel("rId1", "../media/image1") + imageRel("rId2", "../media/image2.png"),
    }], { "xl/media/image1": JPEG, "xl/media/image2.png": PNG })
    const on = await parseXlsx(buf)
    const off = await parse(buf, { images: false })
    assert.ok(on.success && off.success)
    assert.equal(off.images, undefined)
    assert.equal(off.markdown, on.markdown)
    // 확장자 없는 파트는 바이트로 가린다
    assert.match(on.markdown, /!\[image\]\(image_001\.jpg\)\n+!\[image\]\(image_002\.png\)/)
  })

  it("없는 파트·그림 아닌 파트는 SKIPPED_IMAGE 를 한 번만 남기고 번호를 차지하지 않는다", async () => {
    const r = await parseXlsx(await xlsx([{
      cell: "본문",
      drawing: pic("rId1") + pic("rId2") + pic("rId2") + pic("rId3"),
      rels: imageRel("rId1", "../media/none.png") + imageRel("rId2", "../media/data.bin") + imageRel("rId3", "../media/image3.png"),
    }], { "xl/media/data.bin": Buffer.from("not a picture"), "xl/media/image3.png": PNG }))
    assert.ok(r.success)
    assert.deepEqual(r.images?.map(i => i.filename), ["image_001.png"])
    assert.deepEqual(r.blocks.filter(b => b.type === "image").map(b => b.text), ["image_001.png"])
    assert.equal(skipped(r).length, 2, JSON.stringify(r.warnings))
  })

  it("파트 이름의 확장자가 그림 형식이 아니면 바이트로 정한 확장자로 낸다", async () => {
    const r = await parseXlsx(await xlsx([{
      cell: "본문", drawing: pic("rId1") + pic("rId2"), rels: imageRel("rId1", "../media/a.html") + imageRel("rId2", "../media/b.sh"),
    }], { "xl/media/a.html": PNG, "xl/media/b.sh": Buffer.from("echo 1") }))
    assert.ok(r.success)
    assert.deepEqual(r.images?.map(i => [i.filename, i.source]), [["image_001.png", "xl/media/a.html"]])
    assert.equal(skipped(r).length, 1, JSON.stringify(r.warnings))
  })

  it("mc:Fallback 안 그림은 Choice 의 사본이라 내지 않고, svgBlip 만 있는 그림은 SVG 로", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
    const svgBlip = `<a:blip><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rId2"/></a:ext></a:extLst></a:blip>`
    const r = await parseXlsx(await xlsx([{
      cell: "본문",
      drawing: `<mc:AlternateContent><mc:Choice Requires="a14">${pic("rId1")}</mc:Choice><mc:Fallback>${pic("rId1")}</mc:Fallback></mc:AlternateContent>${pic("", svgBlip)}`,
      rels: imageRel("rId1", "../media/image1.png") + imageRel("rId2", "../media/image2.svg"),
    }], { "xl/media/image1.png": PNG, "xl/media/image2.svg": svg }))
    assert.ok(r.success)
    // SVG 는 기본 그림 형식 맞추기(imageFormat 없음)로 PNG 가 된다: 원본 파트는 source 로 본다
    assert.deepEqual(r.images?.map(i => i.source), ["xl/media/image1.png", "xl/media/image2.svg"])
    assert.equal(r.blocks.filter(b => b.type === "image").length, 2)
  })

  it("스크립트 든 SVG 는 그림으로 내지 않는다(.bin)", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    const r = await parseXlsx(await xlsx([{ cell: "본문", drawing: pic("rId1"), rels: imageRel("rId1", "../media/image1.svg") }], { "xl/media/image1.svg": svg }))
    assert.ok(r.success)
    assert.deepEqual(r.images?.map(i => [i.filename, i.mimeType]), [["image_001.bin", "application/octet-stream"]])
  })

  it("그림 없는 통합 문서는 그대로", async () => {
    const r = await parseXlsx(await xlsx([{ cell: "본문", drawing: shape("도형 글") }]))
    assert.ok(r.success)
    assert.equal(r.images, undefined)
    assert.deepEqual(r.blocks.map(b => b.type), ["heading", "table", "paragraph"])
  })
})
