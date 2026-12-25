/** 다른 문서에 끼울 작은 .xlsx: 시트 이름 → 행(칸 글은 t="str" 값) */
import JSZip from "jszip"

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

export async function workbook(sheets: Record<string, string[][]>, extra: Record<string, string | Uint8Array> = {}): Promise<Uint8Array> {
  const zip = new JSZip(), names = Object.keys(sheets)
  const rels = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
  zip.file("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`)
  zip.file("_rels/.rels", rels(`<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>`))
  zip.file("xl/workbook.xml", `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", rels(names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")))
  names.forEach((n, i) => {
    const rows = sheets[n].map((cells, r) => `<row r="${r + 1}">${cells.map((t, c) => `<c r="${String.fromCharCode(65 + c)}${r + 1}" t="str"><v>${t}</v></c>`).join("")}</row>`)
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, `<worksheet xmlns="${MAIN}"><sheetData>${rows.join("")}</sheetData></worksheet>`)
  })
  for (const [path, data] of Object.entries(extra)) zip.file(path, data)
  return await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })
}
