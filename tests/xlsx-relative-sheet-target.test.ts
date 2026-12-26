import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

async function makeSheetTargetXlsx(sheetTarget: string, link?: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
</Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`)
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets>
</workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${sheetTarget}"/>
</Relationships>`)
  zip.file("xl/worksheets/sheet1.xml", `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>매출보고서</t></is></c></row>
  </sheetData>${link ? `<hyperlinks xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><hyperlink ref="A1" r:id="rId1"/></hyperlinks>` : ""}
</worksheet>`)
  if (link) zip.file("xl/worksheets/_rels/sheet1.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${link}" TargetMode="External"/>
</Relationships>`)
  return await zip.generateAsync({ type: "arraybuffer" })
}

describe("XLSX worksheet relative Target normalization (#464)", () => {
  it("normalizes ./ and ../ relative worksheet targets", async () => {
    for (const target of ["./worksheets/sheet1.xml", "../xl/worksheets/sheet1.xml", "/xl/worksheets/sheet1.xml"]) {
      const res = await parse(await makeSheetTargetXlsx(target))
      assert.match(res.markdown, /매출보고서/, target)
      assert.equal(res.warnings?.length ?? 0, 0, target)
    }
  })

  // 시트는 openOoxml 이 연결한 이름으로 전에도 찾았고, 그 시트의 관계(링크·메모·도형)가 경고 없이 빠졌다
  it("keeps the links of a sheet reached through ./ or ../", async () => {
    for (const target of ["./worksheets/sheet1.xml", "../xl/worksheets/sheet1.xml", "worksheets/sheet1.xml"]) {
      const res = await parse(await makeSheetTargetXlsx(target, "https://example.com/report"))
      assert.match(res.markdown, /\[매출보고서\]\(https:\/\/example\.com\/report\)/, target)
    }
  })

  it("retains legacy compatibility when Target redundantly starts with xl/", async () => {
    const res = await parse(await makeSheetTargetXlsx("xl/worksheets/sheet1.xml"))
    assert.match(res.markdown, /매출보고서/)
    assert.equal(res.warnings?.length ?? 0, 0)
  })
})
