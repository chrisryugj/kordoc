/** 56차 리뷰 시험 공용: 합성 XLSX·PPTX·XLS(BIFF8) 빌더. tests/ 로 옮겨 쓴다 */
import { createRequire } from "node:module"
import JSZip from "jszip"

const require = createRequire(import.meta.url)
const CFB: {
  utils: { cfb_new(): object; cfb_add(cfb: object, path: string, data: Buffer): void }
  write(cfb: object, opts: { type: "buffer" }): Buffer
} = require("cfb")

const SML = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const rels = (body: string) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`

/** XLSX: 시트 sheetCount 개가 모두 같은 xl/worksheets/sheet1.xml 을 가리킨다(같은 파트 별칭) */
export async function xlsx(opts: { sheetXml: string; sheetCount?: number; sharedStrings?: string; files?: Record<string, string> }): Promise<ArrayBuffer> {
  const n = opts.sheetCount ?? 1
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file("xl/workbook.xml", `<workbook ${SML}><sheets>${Array.from({ length: n }, (_, i) => `<sheet name="S${i + 1}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", rels(Array.from({ length: n }, (_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`).join("")))
  zip.file("xl/worksheets/sheet1.xml", `<worksheet ${SML}>${opts.sheetXml}</worksheet>`)
  if (opts.sharedStrings) zip.file("xl/sharedStrings.xml", opts.sharedStrings)
  for (const [p, d] of Object.entries(opts.files ?? {})) zip.file(p, d)
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE", compressionOptions: { level: 9 } })
}

const PML = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
export const pptxSp = (paras: string) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:txBody>${paras}</p:txBody></p:sp>`

/** PPTX: sldId slideCount 개가 모두 같은 ppt/slides/slide1.xml 을 가리킨다 */
export async function pptx(opts: { spTree: string; slideCount?: number; slideRels?: string; files?: Record<string, string> }): Promise<ArrayBuffer> {
  const n = opts.slideCount ?? 1
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file("ppt/presentation.xml", `<p:presentation ${PML}><p:sldIdLst>${Array.from({ length: n }, (_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join("")}</p:sldIdLst></p:presentation>`)
  zip.file("ppt/_rels/presentation.xml.rels", rels(Array.from({ length: n }, (_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/slide" Target="slides/slide1.xml"/>`).join("")))
  zip.file("ppt/slides/slide1.xml", `<p:sld ${PML}><p:cSld><p:spTree>${opts.spTree}</p:spTree></p:cSld></p:sld>`)
  if (opts.slideRels) zip.file("ppt/slides/_rels/slide1.xml.rels", rels(opts.slideRels))
  for (const [p, d] of Object.entries(opts.files ?? {})) zip.file(p, d)
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE", compressionOptions: { level: 9 } })
}

export function rec(op: number, data: Buffer = Buffer.alloc(0)): Buffer {
  const h = Buffer.alloc(4)
  h.writeUInt16LE(op, 0)
  h.writeUInt16LE(data.length, 2)
  return Buffer.concat([h, data])
}
const bof = (dt: number) => { const d = Buffer.alloc(16); d.writeUInt16LE(0x0600, 0); d.writeUInt16LE(dt, 2); return rec(0x0809, d) }
const EOF = rec(0x000a)
const boundSheet = (pos: number) => { const d = Buffer.alloc(8); d.writeUInt32LE(pos, 0); d[6] = 2; d[7] = 1; return rec(0x0085, Buffer.concat([d, Buffer.from("SS", "utf16le")])) }
export const label = (row: number, col: number, text: string) => { const d = Buffer.alloc(9); d.writeUInt16LE(row, 0); d.writeUInt16LE(col, 2); d.writeUInt16LE(text.length, 6); d[8] = 1; return rec(0x0204, Buffer.concat([d, Buffer.from(text, "utf16le")])) }
export const labelSst = (row: number, col: number, isst: number) => { const d = Buffer.alloc(10); d.writeUInt16LE(row, 0); d.writeUInt16LE(col, 2); d.writeUInt32LE(isst, 6); return rec(0x00fd, d) }

/** SST 레코드(+CONTINUE): 1바이트 글자 문자열 하나(len ≤ 65535) */
export function sstOne(len: number, refs: number): Buffer[] {
  const chars = Buffer.alloc(len, 0x61)
  const head = Buffer.alloc(11)
  head.writeUInt32LE(refs, 0); head.writeUInt32LE(1, 4); head.writeUInt16LE(len, 8)
  const first = 8224 - head.length
  const out = [rec(0x00fc, Buffer.concat([head, chars.subarray(0, first)]))]
  for (let off = first; off < len; off += 8223) out.push(rec(0x003c, Buffer.concat([Buffer.from([0]), chars.subarray(off, off + 8223)])))
  return out
}

/** XLS: Globals(BOF·globals·BoundSheet × sheetCount·EOF) + 시트 하나. BoundSheet 가 모두 같은 시트 BOF 를 가리킨다 */
export function xls(opts: { globals?: Buffer[]; sheet: Buffer[]; sheetCount?: number }): ArrayBuffer {
  const n = opts.sheetCount ?? 1
  const head = Buffer.concat([bof(0x0005), ...(opts.globals ?? [])])
  const pos = head.length + boundSheet(0).length * n + EOF.length
  const wb = Buffer.concat([head, ...Array.from({ length: n }, () => boundSheet(pos)), EOF, bof(0x0010), ...opts.sheet, EOF])
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/Workbook", wb)
  return new Uint8Array(CFB.write(cfb, { type: "buffer" })).buffer
}
