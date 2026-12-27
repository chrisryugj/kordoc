/** 비교 시험용 합성 문서: 본문은 늘 같고 메모·숨은 설명만 다르게 형식마다 만든다 */
import { createRequire } from "node:module"
import JSZip from "jszip"
import { addMemoHwpx, markdownToHwpx } from "../src/index.js"
import { list, pack, para, rec, secd, u16, u32, wstr, type Piece } from "./review65-hwp5.js"

const CFB = createRequire(import.meta.url)("cfb")

/** 메모 하나. at 은 붙일 글(본문에 있는 글)로, 빼면 형식마다 첫 자리 */
export interface Memo { text: string; at?: string; author?: string; date?: string }
export type Build = (memos: Memo[], body?: string) => Promise<ArrayBuffer>

export const ab = (u: Uint8Array | ArrayBuffer): ArrayBuffer => new Uint8Array(u).slice().buffer as ArrayBuffer
const HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const PKG = "http://schemas.openxmlformats.org/package/2006"
const BODY = "예산은 3억 원이다"
const AT = "3억 원", AUTHOR = "김주무관", DATE = "2026-11-28T10:30:00Z"

const zipped = (parts: Record<string, string>): Promise<ArrayBuffer> => {
  const zip = new JSZip()
  for (const [name, data] of Object.entries(parts)) zip.file(name, data)
  return zip.generateAsync({ type: "arraybuffer" })
}
const rels = (...items: Array<[id: string, type: string, target: string]>) =>
  `${HEAD}<Relationships xmlns="${PKG}/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`).join("")}</Relationships>`
const types = (part: string, type: string) =>
  `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}.main+xml"/></Types>`

export const hwpx: Build = async (memos, body = BODY) => {
  let file = ab(await markdownToHwpx(`첫 문단\n\n${body}\n\n끝 문단`))
  for (const m of memos) file = ab((await addMemoHwpx(file, [{ anchor: m.at ?? AT, text: m.text, author: m.author ?? AUTHOR }], new Date(m.date ?? DATE))).buffer)
  return file
}

const memoField = (n: number, author: string): Piece => {
  const cmd = `MEMO/65535/${n}/1/31200000/${author}/`
  return { ch: 3, id: "%unk", data: Buffer.concat([u32(0), Buffer.from([0]), u16(cmd.length), wstr(cmd), u32(n)]) }
}
const fieldEnd: Piece = { ch: 4, id: "%unk" }
export const hwp: Build = async (memos, body = BODY) => {
  const pieces: Piece[] = []
  let rest = body
  memos.forEach((m, i) => {
    const at = m.at ?? AT, k = rest.indexOf(at)
    if (k < 0) throw new Error(`붙일 글이 없다: ${at}`)
    pieces.push(rest.slice(0, k), memoField(i + 1, m.author ?? AUTHOR), at, fieldEnd)
    rest = rest.slice(k + at.length)
  })
  pieces.push(rest)
  const lists = memos.map((m, i) => Buffer.concat([rec(0x5d, 1, u32(i + 1)), rec(0x48, 1, Buffer.alloc(16)), para([m.text], { level: 1 })]))
  return ab(pack([Buffer.concat([para([secd(), "첫 문단"]), para(pieces.filter(p => p !== "")), para(["끝 문단"], { tail: Buffer.concat(lists) })])]))
}

const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`
export const docx: Build = async (memos, body = BODY) => {
  const t = (s: string) => s ? `<w:r><w:t xml:space="preserve">${s}</w:t></w:r>` : ""
  let rest = body, runs = ""
  memos.forEach((m, i) => {
    const at = m.at ?? AT, k = rest.indexOf(at)
    if (k < 0) throw new Error(`붙일 글이 없다: ${at}`)
    runs += `${t(rest.slice(0, k))}<w:commentRangeStart w:id="${i}"/>${t(at)}<w:commentRangeEnd w:id="${i}"/><w:r><w:commentReference w:id="${i}"/></w:r>`
    rest = rest.slice(k + at.length)
  })
  return zipped({
    "[Content_Types].xml": types("/word/document.xml", "wordprocessingml.document"),
    "_rels/.rels": rels(["rId1", "officeDocument", "word/document.xml"]),
    "word/document.xml": `${HEAD}<w:document ${W}><w:body><w:p>${t("첫 문단")}</w:p><w:p>${runs}${t(rest)}</w:p><w:p>${t("끝 문단")}</w:p></w:body></w:document>`,
    ...(memos.length ? { "word/comments.xml": `${HEAD}<w:comments ${W}>${memos.map((m, i) => `<w:comment w:id="${i}" w:author="${m.author ?? AUTHOR}" w:date="${m.date ?? DATE}"><w:p><w:r><w:t>${m.text}</w:t></w:r></w:p></w:comment>`).join("")}</w:comments>` } : {}),
  })
}

/** 붙일 자리(at)는 칸 주소. 본문 칸은 A1·B1, 그 밖은 빈 칸 */
const S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
export const xlsx: Build = (memos, body = BODY) => zipped({
  "[Content_Types].xml": types("/xl/workbook.xml", "spreadsheetml.sheet"),
  "_rels/.rels": rels(["rId1", "officeDocument", "xl/workbook.xml"]),
  "xl/workbook.xml": `${HEAD}<workbook xmlns="${S}" xmlns:r="${R}"><sheets><sheet name="현황" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": rels(["rId1", "worksheet", "worksheets/sheet1.xml"]),
  "xl/worksheets/sheet1.xml": `${HEAD}<worksheet xmlns="${S}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${body}</t></is></c><c r="B1" t="inlineStr"><is><t>비고</t></is></c></row></sheetData></worksheet>`,
  ...(memos.length ? {
    "xl/worksheets/_rels/sheet1.xml.rels": rels(["rId1", "comments", "../comments1.xml"]),
    "xl/comments1.xml": `${HEAD}<comments xmlns="${S}"><authors>${memos.map(m => `<author>${m.author ?? AUTHOR}</author>`).join("")}</authors><commentList>${memos.map((m, i) => `<comment ref="${m.at ?? "A1"}" authorId="${i}"><text><t>${m.text}</t></text></comment>`).join("")}</commentList></comments>`,
  } : {}),
})

const biff = (op: number, data: Buffer = Buffer.alloc(0)) => Buffer.concat([u16(op, data.length), data])
const bof = (dt: number) => biff(0x0809, Buffer.concat([u16(0x0600, dt), Buffer.alloc(12)]))
/** at 은 A1·B1 … 칸 주소 */
export const xls: Build = async (memos, body = BODY) => {
  const label = (col: number, s: string) => biff(0x0204, Buffer.concat([u16(0, col, 0, s.length), Buffer.from([1]), wstr(s)]))
  const objs = memos.map((m, i) => Buffer.concat([
    biff(0x005d, Buffer.concat([u16(0x15, 0x12, 0x19, i + 1), Buffer.alloc(14)])),
    biff(0x01b6, Buffer.concat([Buffer.alloc(10), u16(m.text.length), Buffer.alloc(6)])),
    biff(0x003c, Buffer.concat([Buffer.from([1]), wstr(m.text)])),
  ]))
  const notes = memos.map((m, i) => {
    const [, col, row] = /^([A-Z])(\d+)$/.exec(m.at ?? "A1")!, author = m.author ?? AUTHOR
    return biff(0x001c, Buffer.concat([u16(Number(row) - 1, col.charCodeAt(0) - 65, 0, i + 1, author.length), Buffer.from([1]), wstr(author)]))
  })
  const sheet = Buffer.concat([bof(0x0010), label(0, body), label(1, "비고"), ...objs, ...notes, biff(0x000a)])
  const bound = (at: number) => biff(0x0085, Buffer.concat([u32(at), u16(0), Buffer.from([2, 1]), wstr("S1")]))
  const head = bof(0x0005), size = head.length + bound(0).length + biff(0x000a).length
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/Workbook", Buffer.concat([head, bound(size), biff(0x000a), sheet]))
  return ab(CFB.write(cfb, { type: "buffer" }))
}

/** 옛 슬라이드 메모(p:cmLst): 붙은 글은 늘 슬라이드 제목이라 at 을 쓰지 않는다 */
const P = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${R}"`
export const pptx: Build = (memos, body = BODY) => zipped({
  "[Content_Types].xml": types("/ppt/presentation.xml", "presentationml.presentation"),
  "_rels/.rels": rels(["rId1", "officeDocument", "ppt/presentation.xml"]),
  "ppt/presentation.xml": `${HEAD}<p:presentation ${P}><p:sldIdLst><p:sldId id="256" r:id="rId10"/></p:sldIdLst></p:presentation>`,
  "ppt/_rels/presentation.xml.rels": rels(["rId10", "slide", "slides/slide1.xml"], ["rId11", "commentAuthors", "commentAuthors.xml"]),
  "ppt/commentAuthors.xml": `${HEAD}<p:cmAuthorLst ${P}>${memos.map((m, i) => `<p:cmAuthor id="${i}" name="${m.author ?? AUTHOR}" initials="x" lastIdx="1" clrIdx="0"/>`).join("")}</p:cmAuthorLst>`,
  "ppt/slides/slide1.xml": `${HEAD}<p:sld ${P}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>${body}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  "ppt/slides/_rels/slide1.xml.rels": rels(...(memos.length ? [["rId1", "comments", "../comments/comment1.xml"] as [string, string, string]] : [])),
  ...(memos.length ? { "ppt/comments/comment1.xml": `${HEAD}<p:cmLst ${P}>${memos.map((m, i) => `<p:cm authorId="${i}" dt="${(m.date ?? DATE).replace("Z", "")}" idx="1"><p:pos x="10" y="10"/><p:text>${m.text}</p:text></p:cm>`).join("")}</p:cmLst>` } : {}),
})

/** 숨은 설명(한글 "숨은 설명")이 가운데 문단에 든 문서. 빈 목록이면 없다 */
export const hiddenHwpx = async (comments: string[]): Promise<ArrayBuffer> => {
  if (!comments.length) return hwpx([])
  const zip = await JSZip.loadAsync(await hwpx([]))
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  const para = (s: string) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${s}</hp:t></hp:run></hp:p>`
  const next = xml.replace(BODY, () => `예산은 ${comments.map(c => `</hp:t><hp:ctrl><hp:hiddenComment><hp:subList>${c.split("\n").map(para).join("")}</hp:subList></hp:hiddenComment></hp:ctrl><hp:t>`).join("")}3억 원이다`)
  if (next === xml) throw new Error("본문 자리가 없다")
  zip.file("Contents/section0.xml", next)
  return zip.generateAsync({ type: "arraybuffer" })
}
export const hiddenHwp = async (comments: string[]): Promise<ArrayBuffer> => ab(pack([Buffer.concat([
  para([secd(), "첫 문단"]),
  para(["예산은 ", ...comments.map((c): Piece => ({ ch: 15, id: "tcmt", kids: lv => list(lv, c.split("\n").map(line => [line])) })), "3억 원이다"]),
  para(["끝 문단"]),
])]))
