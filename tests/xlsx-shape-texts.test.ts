/** XLSX 시트 그리기 도형 글 (src/xlsx/sheet-charts.ts sheetShapeTexts) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { sheetShapeTexts } from "../src/xlsx/sheet-charts.js"

const DRAWING_NS = `xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`
const sp = (t: string) => `<xdr:sp macro="" textlink=""><xdr:txBody><a:bodyPr/><a:p><a:r><a:t>${t}</a:t></a:r></a:p></xdr:txBody></xdr:sp>`

async function sheetWith(anchors: string): Promise<JSZip> {
  const zip = new JSZip()
  zip.file("xl/worksheets/_rels/sheet1.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>`)
  zip.file("xl/drawings/drawing1.xml", `<xdr:wsDr ${DRAWING_NS}>${anchors}</xdr:wsDr>`)
  return zip
}

describe("XLSX 도형 글", () => {
  it("mc:Fallback 안의 옛 Excel 안내 도형은 글로 내지 않고, Choice·일반 도형 글은 한 번씩 낸다", async () => {
    const zip = await sheetWith(
      `<xdr:twoCellAnchor><mc:AlternateContent><mc:Choice Requires="sle15"><xdr:graphicFrame macro=""/></mc:Choice>`
      + `<mc:Fallback>${sp("This shape represents a table slicer.")}</mc:Fallback></mc:AlternateContent><xdr:clientData/></xdr:twoCellAnchor>`
      + `<xdr:twoCellAnchor><mc:AlternateContent><mc:Choice Requires="a14">${sp("수식 글상자")}</mc:Choice>`
      + `<mc:Fallback>${sp("수식 글상자")}</mc:Fallback></mc:AlternateContent><xdr:clientData/></xdr:twoCellAnchor>`
      + `<xdr:twoCellAnchor>${sp("붙임 안내")}<xdr:clientData/></xdr:twoCellAnchor>`,
    )
    assert.deepEqual(await sheetShapeTexts(zip, "xl/worksheets/sheet1.xml"), ["수식 글상자", "붙임 안내"])
  })
})
