// 63차 OOXML 리뷰 시험의 공용 생성기: 최소 DOCX·PPTX·XLSX 를 메모리에서 만든다
import JSZip from "jszip"

export const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"'
export const PNS = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"'
export const RELS = (inner: string) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner}</Relationships>`
const TYPES = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'

async function zipOf(files: Record<string, string | Uint8Array>): Promise<Buffer> {
  const zip = new JSZip()
  for (const [k, v] of Object.entries(files)) zip.file(k, v)
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
}

export const P = (inner: string) => `<w:p>${inner}</w:p>`
export const R = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`
export const OM = (inner: string) => `<m:oMath>${inner}</m:oMath>`
export const MR = (t: string) => `<m:r><m:t>${t}</m:t></m:r>`
/** 각주·미주·메모·머리글 파트 머리(w 이름공간과 그림 이름공간들) */
export const WPART = (tag: string, inner: string) => `<?xml version="1.0"?><w:${tag} ${NS}>${inner}</w:${tag}>`

export function docx(body: string, rels = "", extra: Record<string, string | Uint8Array> = {}): Promise<Buffer> {
  return zipOf({
    "[Content_Types].xml": TYPES,
    "_rels/.rels": RELS(`<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`),
    "word/document.xml": `<?xml version="1.0"?><w:document ${NS}><w:body>${body}</w:body></w:document>`,
    "word/_rels/document.xml.rels": RELS(rels),
    ...extra,
  })
}

export function pptx(spTree: string, rels = "", extra: Record<string, string | Uint8Array> = {}): Promise<Buffer> {
  return zipOf({
    "[Content_Types].xml": TYPES,
    "_rels/.rels": RELS(`<Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/>`),
    "ppt/presentation.xml": `<?xml version="1.0"?><p:presentation ${PNS}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": RELS(`<Relationship Id="rId2" Type="${REL}/slide" Target="slides/slide1.xml"/>`),
    "ppt/slides/slide1.xml": `<?xml version="1.0"?><p:sld ${PNS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${spTree}</p:spTree></p:cSld></p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": RELS(rels),
    ...extra,
  })
}
export const PSP = (paras: string) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp>`
export const PNOTES = (paras: string) => `<?xml version="1.0"?><p:notes ${PNS}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="n"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp></p:spTree></p:cSld></p:notes>`

export function xlsx(drawingInner = "", extra: Record<string, string | Uint8Array> = {}): Promise<Buffer> {
  return zipOf({
    "[Content_Types].xml": TYPES,
    "_rels/.rels": RELS(`<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>`),
    "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": RELS(`<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`),
    "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>칸 글</t></is></c></row></sheetData><drawing r:id="rId1"/></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": RELS(`<Relationship Id="rId1" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/>`),
    "xl/drawings/drawing1.xml": `<?xml version="1.0"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor><xdr:from/><xdr:to/>${drawingInner}<xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`,
    ...extra,
  })
}

/** SmartArt 데이터 파트 (doc 노드 "D" + nodes + 연결) */
export const smartArtData = (nodes: string, cxns: string) =>
  `<?xml version="1.0"?><dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dgm:ptLst><dgm:pt modelId="D" type="doc"/>${nodes}</dgm:ptLst><dgm:cxnLst>${cxns}</dgm:cxnLst></dgm:dataModel>`
export const SA_NODE = (id: string, text: string) => `<dgm:pt modelId="${id}"><dgm:t><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></dgm:t></dgm:pt>`
/** 본문 문단 안 SmartArt 틀(r:dm = rId5) 과 그 관계 */
export const DOCX_SA_RUN = '<w:r><w:drawing><wp:inline><wp:extent cx="1" cy="1"/><wp:docPr id="1" name="d"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds r:dm="rId5" r:lo="rId6" r:qs="rId7" r:cs="rId8"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
export const DOCX_SA_REL = `<Relationship Id="rId5" Type="${REL}/diagramData" Target="diagrams/data1.xml"/>`
/** 본문 문단 안 차트 틀(c:chart r:id) */
export const DOCX_CHART_RUN = (rid: string) => `<w:r><w:drawing><wp:inline><wp:extent cx="1" cy="1"/><wp:docPr id="1" name="c"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rid}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
/** 제목 하나·계열 하나·값 하나인 차트 파트 */
export const CHART_XML = (title: string, pad = "") => `<?xml version="1.0"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${pad}<c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:tx><c:v>s</c:v></c:tx><c:val><c:numCache><c:ptCount val="1"/><c:pt idx="0"><c:v>1</c:v></c:pt></c:numCache></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`

/** 걸린 시간(ms) */
export async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t0 = performance.now()
  const r = await fn()
  return [r, performance.now() - t0]
}
