/**
 * 77회차: XLSX·XLS 시트 그림(#383~#386) 후속.
 * - 시트 그림은 본문 밖 새 출력이라 xlsxImages 옵션(기본 끔)을 켰을 때만 낸다. 끄면 그림 블록·images·경고가 종전과 같다
 * - XLS 그리기 레코드는 Obj·TxO 뒤 Continue 로도 이어진다(실파일: 첫 글상자 뒤 도형은 모두 Continue). 종전엔 거기서 끊어 그림을 하나도 못 읽었다
 * - XLS 그리기 레코드가 잘렸으면 말없이 버리지 않고 PARTIAL_PARSE
 * - XLSX 바깥 링크 그림(TargetMode="External"·r:link)은 읽지 않고 주소 없이 SKIPPED_IMAGE
 * - PPT·XLS BStore: FBSE 뒤 바이트가 BLIP 이 아니면 foDelay 자리를 읽는다(종전 .ppt 동작)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { label, makeXls, rec } from "./review51-xls.js"
import { cat, deck, fopt, rec as pptRec, shape as pptShape, textBox, u16, u32, u8 } from "./review65-ppt-build.js"

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a2f6e5d10000000049454e44ae426082", "hex")
const imageBlocks = (r: Awaited<ReturnType<typeof parse>>) => (r.success ? r.blocks.filter(b => b.type === "image").map(b => b.text) : [])
const codes = (r: Awaited<ReturnType<typeof parse>>, code: string) => (r.success ? (r.warnings ?? []).filter(w => w.code === code) : [])

// ─── XLSX ───
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const RELS = (body: string) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
const DR = 'xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const pic = (blip: string, descr = "") =>
  `<xdr:twoCellAnchor><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="그림 1"${descr ? ` descr="${descr}"` : ""}/><xdr:cNvPicPr/></xdr:nvPicPr>`
  + `<xdr:blipFill>${blip}<a:stretch/></xdr:blipFill><xdr:spPr/></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`
const sp = (text: string) => `<xdr:twoCellAnchor><xdr:sp><xdr:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></xdr:txBody></xdr:sp></xdr:twoCellAnchor>`

async function xlsx(drawing: string | null, rels = "", media: Record<string, Buffer> = {}): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file("xl/worksheets/sheet1.xml", `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>본문</t></is></c></row></sheetData></worksheet>`)
  if (drawing !== null) {
    zip.file("xl/worksheets/_rels/sheet1.xml.rels", RELS(`<Relationship Id="rIdD" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/>`))
    zip.file("xl/drawings/drawing1.xml", `<xdr:wsDr ${DR}>${drawing}</xdr:wsDr>`)
    if (rels) zip.file("xl/drawings/_rels/drawing1.xml.rels", RELS(rels))
  }
  for (const [path, data] of Object.entries(media)) zip.file(path, data)
  zip.file("xl/workbook.xml", `<workbook ${NS}><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", RELS(`<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`))
  return zip.generateAsync({ type: "arraybuffer" })
}

// ─── XLS ───
function oa(ver: number, instance: number, type: number, ...data: Buffer[]): Buffer {
  const body = Buffer.concat(data)
  const h = Buffer.alloc(8)
  h.writeUInt16LE(ver | (instance << 4), 0)
  h.writeUInt16LE(type, 2)
  h.writeUInt32LE(body.length, 4)
  return Buffer.concat([h, body])
}
const pngBlip = () => oa(0, 0x6e0, 0xf01e, Buffer.alloc(16, 1), Buffer.from([0xff]), PNG)
function fbse(blip: Buffer): Buffer {
  const d = Buffer.alloc(36)
  d[0] = d[1] = 6
  d.writeUInt32LE(blip.length - 8, 20)
  d.writeUInt32LE(1, 24)
  return oa(2, 6, 0xf007, d, blip)
}
const dgg = (...entries: Buffer[]) => oa(0xf, 0, 0xf000, oa(0xf, entries.length, 0xf001, ...entries))
/** 그림 도형(pib) 또는 글상자 도형(pib 없음, 빈 ClientTextbox) */
function shape(spid: number, pib?: number): Buffer {
  const fsp = Buffer.alloc(8)
  fsp.writeUInt32LE(spid, 0)
  fsp.writeUInt32LE(0xa00, 4)
  const fopt = Buffer.alloc(pib === undefined ? 0 : 6)
  if (pib !== undefined) { fopt.writeUInt16LE(0x4104, 0); fopt.writeUInt32LE(pib, 2) }
  return oa(0xf, 0, 0xf004, oa(2, 75, 0xf00a, fsp), oa(3, pib === undefined ? 0 : 1, 0xf00b, fopt), oa(0, 0, 0xf011), ...(pib === undefined ? [oa(0, 0, 0xf00d)] : []))
}
const groupHead = () => {
  const fsp = Buffer.alloc(8)
  fsp.writeUInt32LE(1024, 0)
  fsp.writeUInt32LE(0x5, 4)
  return oa(0xf, 0, 0xf004, oa(1, 0, 0xf009, Buffer.alloc(16)), oa(2, 0, 0xf00a, fsp))
}
const dg = (...kids: Buffer[]) => oa(0xf, 0, 0xf002, oa(0, 1, 0xf008, Buffer.alloc(8)), oa(0xf, 0, 0xf003, groupHead(), ...kids))
function obj(id: number, ot: number): Buffer {
  const d = Buffer.alloc(26)
  d.writeUInt16LE(0x15, 0)
  d.writeUInt16LE(0x12, 2)
  d.writeUInt16LE(ot, 4)
  d.writeUInt16LE(id, 6)
  return rec(0x005d, d)
}
/** TxO(글 cch 자, 서식 runs 바이트) + 글 Continue(UTF-16) + 서식 Continue */
function txo(text: string): Buffer[] {
  const d = Buffer.alloc(18)
  d.writeUInt16LE(text.length, 10)
  d.writeUInt16LE(16, 12)
  return [rec(0x01b6, d), rec(0x003c, Buffer.concat([Buffer.from([1]), Buffer.from(text, "utf16le")])), rec(0x003c, Buffer.alloc(16))]
}
const MSODRAWINGGROUP = 0x00eb, MSODRAWING = 0x00ec, CONTINUE = 0x003c
const store = () => [rec(MSODRAWINGGROUP, dgg(fbse(pngBlip())))]

describe("XLSX·XLS 시트 그림은 xlsxImages 를 켰을 때만", () => {
  it("XLSX: 끄면(기본) 그림이 없는 통합 문서와 같은 출력, imageAlt 만 켜도 그대로", async () => {
    const plain = await parse(await xlsx(sp("안내")))
    const buf = await xlsx(sp("안내") + pic('<a:blip r:embed="rId1"/>', "관인"), `<Relationship Id="rId1" Type="${REL}/image" Target="../media/image1.png"/>`, { "xl/media/image1.png": PNG })
    for (const opts of [undefined, { imageAlt: true }]) {
      const r = await parse(buf, opts)
      assert.ok(r.success && plain.success)
      assert.equal(r.markdown, plain.markdown)
      assert.deepEqual(r.blocks, plain.blocks)
      assert.equal(r.images, undefined)
      assert.equal(r.warnings, undefined)
    }
    const on = await parse(buf, { xlsxImages: true, imageAlt: true })
    assert.ok(on.success)
    assert.deepEqual(imageBlocks(on), ["image_001.png"])
    assert.match(on.markdown, /\*그림: 관인\*/)
  })

  it("XLS: 끄면(기본) 그림이 없는 통합 문서와 같은 출력", async () => {
    const plain = await parse(makeXls([{ name: "S1", records: [label(0, 0, "본문")] }]))
    const buf = makeXls([{ name: "S1", records: [label(0, 0, "본문"), rec(MSODRAWING, dg(shape(1025, 1))), obj(1, 8)] }], store())
    const r = await parse(buf)
    assert.ok(r.success && plain.success)
    assert.equal(r.markdown, plain.markdown)
    assert.deepEqual(r.blocks, plain.blocks)
    assert.equal(r.images, undefined)
    assert.deepEqual(imageBlocks(await parse(buf, { xlsxImages: true })), ["image_001.png"])
  })
})

describe("XLS 그리기 레코드", () => {
  it("Obj·TxO 뒤 Continue 로 이어진 도형도 같은 그리기로 읽는다", async () => {
    // 글상자(1025) 뒤 그림(1026): 실파일처럼 글상자의 Obj·TxO(글·서식 Continue) 다음 도형은 MsoDrawing 이 아니라 Continue 에 온다
    const all = dg(shape(1025), shape(1026, 1))
    const tail = shape(1026, 1)
    const head = all.subarray(0, all.length - tail.length)
    const r = await parse(makeXls([{ name: "S1", records: [label(0, 0, "본문"), rec(MSODRAWING, head), obj(1, 6), ...txo("안내 글"), rec(CONTINUE, tail), obj(2, 8)] }], store()), { xlsxImages: true })
    assert.ok(r.success)
    assert.match(r.markdown, /안내 글/)
    assert.deepEqual(imageBlocks(r), ["image_001.png"])
    assert.equal(codes(r, "PARTIAL_PARSE").length, 0)
  })

  it("TxO 의 글·서식 Continue 는 그리기로 잇지 않는다 (글이 OfficeArt 머리처럼 보여도)", async () => {
    // 서식 조각 첫 바이트를 그릇 머리(0x000F, 0xF004)처럼 만들어도 TxO 몫이다
    const runs = Buffer.alloc(16)
    runs.writeUInt16LE(0x000f, 0)
    runs.writeUInt16LE(0xf004, 2)
    const t = txo("가")
    t[2] = rec(CONTINUE, runs)
    const all = dg(shape(1025), shape(1026, 1))
    const tail = shape(1026, 1)
    const head = all.subarray(0, all.length - tail.length)
    const r = await parse(makeXls([{ name: "S1", records: [label(0, 0, "본문"), rec(MSODRAWING, head), obj(1, 6), ...t, rec(CONTINUE, tail), obj(2, 8)] }], store()), { xlsxImages: true })
    assert.ok(r.success)
    assert.deepEqual(imageBlocks(r), ["image_001.png"])
  })

  it("잘린 그리기 레코드는 말없이 버리지 않고 PARTIAL_PARSE", async () => {
    const all = dg(shape(1025, 1), shape(1026, 1))
    const r = await parse(makeXls([{ name: "S1", records: [label(0, 0, "본문"), rec(MSODRAWING, all.subarray(0, all.length - 20)), obj(1, 8)] }], store()), { xlsxImages: true })
    assert.ok(r.success)
    assert.match(r.markdown, /본문/)
    const partial = codes(r, "PARTIAL_PARSE")
    assert.equal(partial.length, 1)
    assert.match(partial[0].message, /그리기/)
  })
})

describe("XLSX 바깥 링크 그림", () => {
  it("TargetMode=External 관계·r:link 만 있는 그림은 읽지 않고 주소 없이 SKIPPED_IMAGE, 네트워크 0", async () => {
    const calls: unknown[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (...a: unknown[]) => { calls.push(a); throw new Error("network") }) as typeof fetch
    try {
      const url = "http://example.invalid/secret.png"
      const r = await parse(await xlsx(
        pic('<a:blip r:embed="rId1"/>') + pic('<a:blip r:link="rId2"/>') + pic('<a:blip r:embed="rId3"/>'),
        `<Relationship Id="rId1" Type="${REL}/image" Target="${url}" TargetMode="External"/>`
        + `<Relationship Id="rId2" Type="${REL}/image" Target="${url}" TargetMode="External"/>`
        + `<Relationship Id="rId3" Type="${REL}/image" Target="../media/image1.png"/>`,
        { "xl/media/image1.png": PNG },
      ), { xlsxImages: true })
      assert.ok(r.success)
      assert.deepEqual(imageBlocks(r), ["image_001.png"])
      const skipped = codes(r, "SKIPPED_IMAGE")
      assert.equal(skipped.length, 1, JSON.stringify(skipped))
      assert.match(skipped[0].message, /링크/)
      assert.ok(!skipped[0].message.includes("example.invalid"), skipped[0].message)
      assert.equal(calls.length, 0)
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

describe("그림 경고 상한: 같은 사유는 처음 10건 뒤 한 줄로", () => {
  const skippedOf = (r: Awaited<ReturnType<typeof parse>>) => codes(r, "SKIPPED_IMAGE").map(w => w.message)

  it("XLSX: 없는 그림 파트 30개 → 경고 10줄 + \"20건을 더\" 한 줄, 그림은 그대로", async () => {
    const n = 30
    const r = await parse(await xlsx(
      Array.from({ length: n }, (_, i) => pic(`<a:blip r:embed="r${i}"/>`)).join("") + pic('<a:blip r:embed="ok"/>'),
      Array.from({ length: n }, (_, i) => `<Relationship Id="r${i}" Type="${REL}/image" Target="../media/none${i}.png"/>`).join("")
        + `<Relationship Id="ok" Type="${REL}/image" Target="../media/image1.png"/>`,
      { "xl/media/image1.png": PNG },
    ), { xlsxImages: true })
    assert.ok(r.success)
    assert.deepEqual(imageBlocks(r), ["image_001.png"])
    const skipped = skippedOf(r)
    assert.equal(skipped.length, 11, skipped.join("\n"))
    assert.match(skipped[10], /XLSX 그림 20건을 더 읽지 못했습니다 \(같은 사유: 패키지에 파트가 없음\)/)
  })

  it("ODT: 없는 그림 파트 30개 → 경고 10줄 + 요약 한 줄", async () => {
    const zip = new JSZip()
    zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
    const ns = 'xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:d="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:l="http://www.w3.org/1999/xlink"'
    const frames = Array.from({ length: 30 }, (_, i) => `<t:p><d:frame d:name="f${i}"><d:image l:href="Pictures/none${i}.png"/></d:frame></t:p>`).join("")
    zip.file("content.xml", `<o:document-content ${ns} o:version="1.3"><o:body><o:text><t:p>본문</t:p>${frames}</o:text></o:body></o:document-content>`)
    const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
    assert.ok(r.success)
    const skipped = skippedOf(r)
    assert.equal(skipped.length, 11, skipped.join("\n"))
    assert.match(skipped[10], /ODT 그림 20건을 더 읽지 못했습니다 \(같은 사유: 패키지에 파트가 없음\)/)
  })

  it("XLS: 읽을 수 없는 pib 30개 → 경고 10줄 + 요약 한 줄", async () => {
    const shapes = Array.from({ length: 30 }, (_, i) => shape(1025 + i, 100 + i))
    const r = await parse(makeXls([{ name: "S1", records: [label(0, 0, "본문"), rec(MSODRAWING, dg(...shapes)), obj(1, 8)] }], store()), { xlsxImages: true })
    assert.ok(r.success)
    const skipped = skippedOf(r)
    assert.equal(skipped.length, 11, skipped.join("\n"))
    assert.match(skipped[10], /XLS 그림 20건을 더 읽지 못했습니다 \(같은 사유: 그림 저장소\(BStore\)에 읽을 수 있는 항목이 없음\)/)
  })

  it("PPT: 읽을 수 없는 pib 30개 → 경고 10줄 + 요약 한 줄", async () => {
    const pics = Array.from({ length: 30 }, (_, i) => pptShape({ fopt: fopt([0x4104, 100 + i]) }))
    const r = await parse(deck([{ shapes: [textBox("본문"), ...pics] }], {}))
    assert.ok(r.success)
    const skipped = skippedOf(r)
    assert.equal(skipped.length, 11, skipped.join("\n"))
    assert.match(skipped[10], /PPT 그림 20건을 더 읽지 못했습니다 \(같은 사유: 그림 저장소\(BStore\)에 읽을 수 있는 항목이 없음\)/)
  })

  it("사유가 20가지를 넘으면 나머지 사유는 \"그 밖 사유\" 한 줄로", async () => {
    // 모르는 BLIP 종류 25가지(0xF030~): 사유 문구가 종류마다 다르다
    const blips = Array.from({ length: 25 }, (_, i) => fbse(oa(0, 0, 0xf030 + i, Buffer.alloc(17))))
    const shapes = Array.from({ length: 25 }, (_, i) => shape(1025 + i, i + 1))
    const r = await parse(makeXls([{ name: "S1", records: [label(0, 0, "본문"), rec(MSODRAWING, dg(...shapes)), obj(1, 8)] }], [rec(MSODRAWINGGROUP, dgg(...blips))]), { xlsxImages: true })
    assert.ok(r.success)
    const skipped = skippedOf(r)
    assert.equal(skipped.length, 21, skipped.join("\n"))
    assert.match(skipped[20], /XLS 그림 5건을 더 읽지 못했습니다 \(그 밖 사유\)/)
  })
})

describe("PPT BStore", () => {
  it("FBSE 뒤 바이트가 BLIP 이 아니면 foDelay 가 가리키는 Pictures 자리를 읽는다", async () => {
    const jpeg = pptRec(0xf01d, cat(Buffer.alloc(16, 1), u8(0xff, 0xff, 0xd8, 0xff, 0xe0), Buffer.alloc(64)), 0, 0x46a)
    // 36바이트 머리 뒤에 BLIP 이 아닌 8바이트(쓰레기)
    const fbseTail = pptRec(0xf007, cat(u8(5, 5), Buffer.alloc(16, 9), u16(0xff), u32(0, 1, 0), Buffer.alloc(4), Buffer.alloc(8, 0x11)), 2, 5)
    const r = await parse(deck([{ shapes: [textBox("본문"), pptShape({ fopt: fopt([0x4104, 1]) })] }], { bstore: [fbseTail], pictures: jpeg }))
    assert.ok(r.success)
    assert.deepEqual(imageBlocks(r), ["image_001.jpg"])
    assert.equal(codes(r, "SKIPPED_IMAGE").length, 0)
  })
})
