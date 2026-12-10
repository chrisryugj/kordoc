/** 58차 리뷰 PPTX 시험의 작은 PPTX 만들기 */
import JSZip from "jszip"

export const NS = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
export const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
export const REL18 = "http://schemas.microsoft.com/office/2018/10/relationships"
export const P188 = 'xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
export const AC = 'xmlns:ac="http://schemas.microsoft.com/office/drawing/2013/main/command"'
export const XFRM = '<a:xfrm><a:off x="0" y="0"/><a:ext cx="10" cy="10"/></a:xfrm>'

export const shape = (id: number, paras: string, ph?: string): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/><p:cNvSpPr/><p:nvPr>${ph ? `<p:ph type="${ph}"/>` : ""}</p:nvPr></p:nvSpPr><p:spPr>${XFRM}</p:spPr><p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp>`
export const slide = (shapes: string): string =>
  `<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld></p:sld>`
export const relsXml = (rels: string): string =>
  `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`

/** 슬라이드 여럿짜리 PPTX. slides[k] = [슬라이드 XML, 슬라이드 관계 XML 조각], files 는 더 넣을 파트, presRels 는 발표 관계에 더할 조각 */
export async function pptxOf(slides: [string, string?][], files: Record<string, string> = {}, presRels = ""): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  let ids = "", rels = ""
  slides.forEach(([xml, slideRels], k) => {
    ids += `<p:sldId id="${256 + k}" r:id="rId${k + 1}"/>`
    rels += `<Relationship Id="rId${k + 1}" Type="${REL}/slide" Target="slides/slide${k + 1}.xml"/>`
    zip.file(`ppt/slides/slide${k + 1}.xml`, xml)
    if (slideRels) zip.file(`ppt/slides/_rels/slide${k + 1}.xml.rels`, relsXml(slideRels))
  })
  zip.file("ppt/presentation.xml", `<p:presentation ${NS}><p:sldIdLst>${ids}</p:sldIdLst></p:presentation>`)
  zip.file("ppt/_rels/presentation.xml.rels", relsXml(rels + presRels))
  for (const [name, body] of Object.entries(files)) zip.file(name, body)
  const u8 = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer
}

/** 슬라이드 하나짜리 PPTX */
export const pptx = (slideXml: string, rels = "", files: Record<string, string> = {}): Promise<ArrayBuffer> => pptxOf([[slideXml, rels]], files)
