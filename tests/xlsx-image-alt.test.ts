/**
 * XLSX 그림 설명(imageAlt): 시트 그림 xdr:pic > xdr:nvPicPr > xdr:cNvPr@descr 를 그림 블록 alt 와 "*그림: 설명*" 줄로.
 * 거르기는 다른 형식과 같은 cleanImageAlt.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse as parseAny } from "../src/index.js"
import type { ParseOptions } from "../src/types.js"

// 시트 그림은 xlsxImages 를 켰을 때만 낸다(끄면 출력 불변, review77-sheet-images). 여기 시험은 모두 켜고 본다
const parse = (b: ArrayBuffer, o?: ParseOptions) => parseAny(b, { xlsxImages: true, ...o })

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const RELS = (body: string) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
const DR = 'xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a2f6e5d10000000049454e44ae426082", "hex")

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")
const pic = (descr: string | null) =>
  `<xdr:oneCellAnchor><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="그림 1"${descr === null ? "" : ` descr="${attr(descr)}"`}/><xdr:cNvPicPr/></xdr:nvPicPr>`
  + `<xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill><xdr:spPr/></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`

async function xlsx(...descrs: Array<string | null>): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("xl/worksheets/sheet1.xml", `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>본문</t></is></c></row></sheetData></worksheet>`)
  zip.file("xl/worksheets/_rels/sheet1.xml.rels", RELS(`<Relationship Id="rIdD" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/>`))
  zip.file("xl/drawings/drawing1.xml", `<xdr:wsDr ${DR}>${descrs.map(pic).join("")}</xdr:wsDr>`)
  zip.file("xl/drawings/_rels/drawing1.xml.rels", RELS(`<Relationship Id="rId1" Type="${REL}/image" Target="../media/image1.png"/>`))
  zip.file("xl/media/image1.png", PNG)
  zip.file("xl/workbook.xml", `<workbook ${NS}><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", RELS(`<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`))
  return zip.generateAsync({ type: "arraybuffer" })
}

const alts = (r: Awaited<ReturnType<typeof parse>>) => r.success ? r.blocks.filter(b => b.type === "image").map(b => b.alt ?? null) : []

describe("XLSX imageAlt", () => {
  it("설명을 그림 블록 alt 와 그림 자리 다음 줄로", async () => {
    const r = await parse(await xlsx("2025년 민원 추이 그래프"), { imageAlt: true })
    assert.ok(r.success)
    assert.deepEqual(alts(r), ["2025년 민원 추이 그래프"])
    assert.match(r.markdown, /!\[image\]\(image_001\.png\)\n\*그림: 2025년 민원 추이 그래프\*/)
  })

  it("끄면 출력 불변", async () => {
    const buf = await xlsx("2025년 민원 추이 그래프")
    const off = await parse(buf)
    assert.ok(off.success)
    assert.deepEqual(alts(off), [null])
    assert.doesNotMatch(off.markdown, /그림:/)
  })

  it("자동 생성·경로·파일 이름·숫자만인 설명은 뺀다", async () => {
    const r = await parse(await xlsx(
      "차트이(가) 표시된 사진 자동 생성된 설명", "C:\\Users\\kim\\Desktop\\logo.png", "logo.png", "12", null, "그림 1",
    ), { imageAlt: true })
    assert.ok(r.success)
    assert.deepEqual(alts(r), [null, null, null, null, null, null])
    assert.doesNotMatch(r.markdown, /그림:/)
  })

  it("리터럴 $ 와 첨자 태그 모양 글자는 이스케이프한다", async () => {
    const r = await parse(await xlsx("가격 $5 와 H<sub>2</sub>O"), { imageAlt: true })
    assert.ok(r.success)
    assert.deepEqual(alts(r), ["가격 \\$5 와 H\\<sub>2\\</sub>O"])
  })

  it("images: false 여도 낸다", async () => {
    const r = await parse(await xlsx("관인"), { imageAlt: true, images: false })
    assert.ok(r.success)
    assert.equal(r.images, undefined)
    assert.deepEqual(alts(r), ["관인"])
  })
})
