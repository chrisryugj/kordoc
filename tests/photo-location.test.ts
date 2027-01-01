/** 문서에 든 사진의 촬영 위치(EXIF GPS·XMP): 찾기와, 주소를 가릴 때 지우기 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { findPhotoLocations, markdownToHwpx, hwpxToHwp } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"
import { crc32 } from "../src/redact-scrub.js"

type Entry = { tag: number; type: number; count: number; value: Buffer }

/** TIFF 구조: IFD0(방향·GPS 가리킴)과 GPS IFD */
function exif(le: boolean, gps: Entry[]): Buffer {
  const u16 = (v: number): Buffer => { const b = Buffer.alloc(2); if (le) b.writeUInt16LE(v); else b.writeUInt16BE(v); return b }
  const u32 = (v: number): Buffer => { const b = Buffer.alloc(4); if (le) b.writeUInt32LE(v); else b.writeUInt32BE(v); return b }
  const gpsAt = 8 + 2 + 2 * 12 + 4
  let dataAt = gpsAt + 2 + gps.length * 12 + 4
  const rows: Buffer[] = [], data: Buffer[] = []
  for (const e of gps) {
    const inline = e.value.length <= 4
    rows.push(Buffer.concat([u16(e.tag), u16(e.type), u32(e.count), inline ? Buffer.concat([e.value, Buffer.alloc(4 - e.value.length)]) : u32(dataAt)]))
    if (!inline) { data.push(e.value); dataAt += e.value.length }
  }
  return Buffer.concat([
    Buffer.from(le ? "II" : "MM"), u16(42), u32(8),
    u16(2), u16(0x0112), u16(3), u32(1), u16(6), u16(0), u16(0x8825), u16(4), u32(1), u32(gpsAt), u32(0),
    u16(gps.length), ...rows, u32(0), ...data,
  ])
}
const dms = (le: boolean, d: number, m: number, s: number): Buffer => {
  const b = Buffer.alloc(24)
  ;[d, 1, m, 1, s, 100].forEach((v, i) => (le ? b.writeUInt32LE(v, i * 4) : b.writeUInt32BE(v, i * 4)))
  return b
}
const gpsOf = (le: boolean, zero = false): Entry[] => [
  { tag: 0, type: 1, count: 4, value: Buffer.from([2, 3, 0, 0]) },
  { tag: 1, type: 2, count: 2, value: Buffer.from("N\0") },
  { tag: 2, type: 5, count: 3, value: zero ? dms(le, 0, 0, 0) : dms(le, 37, 32, 1821) },
  { tag: 3, type: 2, count: 2, value: Buffer.from("E\0") },
  { tag: 4, type: 5, count: 3, value: zero ? dms(le, 0, 0, 0) : dms(le, 127, 4, 5533) },
]
const seg = (marker: number, body: Buffer): Buffer => {
  const h = Buffer.from([0xff, marker, 0, 0])
  h.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([h, body])
}
const jpeg = (...segs: Buffer[]): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8]), ...segs, Buffer.from([0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9])])
const exifJpeg = (le: boolean, zero = false): Buffer => jpeg(seg(0xe1, Buffer.concat([Buffer.from("Exif\0\0"), exif(le, gpsOf(le, zero))])))
const xmpJpeg = (): Buffer => jpeg(seg(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<rdf:Description exif:GPSLatitude="37,32.5N" exif:GPSLongitude="127,4.9E" tiff:Make="A"/>')))
const exifPng = (): Buffer => {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]), b = Buffer.alloc(body.length + 8)
    b.writeUInt32BE(data.length, 0); body.copy(b, 4); b.writeUInt32BE(crc32(body), body.length + 4)
    return b
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("eXIf", exif(false, gpsOf(false))), chunk("IEND", Buffer.alloc(0))])
}

const hwpxWith = async (pics: Record<string, Buffer>): Promise<ArrayBuffer> => {
  const zip = await JSZip.loadAsync(await markdownToHwpx("현장 점검 결과"))
  for (const [name, data] of Object.entries(pics)) zip.file(name, data)
  return zip.generateAsync({ type: "arraybuffer" })
}
const entry = async (data: Uint8Array, name: string): Promise<Buffer> => Buffer.from(await (await JSZip.loadAsync(data)).file(name)!.async("uint8array"))

describe("사진의 촬영 위치", () => {
  it("EXIF(양쪽 바이트 순서)·XMP·PNG 에서 찾고, 좌표가 없거나 0 인 사진은 아니다", async () => {
    const doc = await hwpxWith({
      "BinData/image1.jpg": exifJpeg(true), "BinData/image2.jpg": exifJpeg(false), "BinData/image3.jpg": xmpJpeg(), "BinData/image4.png": exifPng(),
      "BinData/image5.jpg": exifJpeg(true, true), "BinData/image6.jpg": jpeg(seg(0xfe, Buffer.from("GPSLatitude"))),
    })
    assert.deepEqual(await findPhotoLocations(doc), ["BinData/image1.jpg", "BinData/image2.jpg", "BinData/image3.jpg", "BinData/image4.png"])
  })

  it("워드 문서의 사진도 본다. 그림이 없는 문서와 다른 형식은 빈 목록", async () => {
    const zip = new JSZip()
    zip.file("word/document.xml", "<w:document/>")
    zip.file("word/media/image1.jpeg", exifJpeg(true))
    assert.deepEqual(await findPhotoLocations(await zip.generateAsync({ type: "arraybuffer" })), ["word/media/image1.jpeg"])
    assert.deepEqual(await findPhotoLocations(await markdownToHwpx("본문")), [])
    assert.deepEqual(await findPhotoLocations(new TextEncoder().encode("%PDF-1.7").buffer as ArrayBuffer), [])
  })

  it("HWP 5.x 의 압축된 그림에서도 찾고 지운다", async () => {
    const hwpx = await markdownToHwpx("현장 사진\n\n![현장](a.jpg)", { images: { "a.jpg": exifJpeg(true) } })
    const hwp = await hwpxToHwp(hwpx)
    const names = await findPhotoLocations(hwp.slice().buffer as ArrayBuffer)
    assert.equal(names.length, 1)
    assert.match(names[0], /^BinData\/BIN/)
    const r = await redactDocument(hwp, { rules: ["address"] })
    assert.deepEqual(r.residual, [])
    assert.deepEqual(await findPhotoLocations(r.data!.slice().buffer as ArrayBuffer), [])
  })

  it("깨진 EXIF(범위를 넘는 자리·항목 수)는 오류 없이 위치 없음", async () => {
    const bad = exifJpeg(true)
    for (let cut = 14; cut < bad.length; cut += 7) {
      const b = Buffer.from(bad)
      b.fill(0xff, cut, Math.min(b.length, cut + 4))
      await findPhotoLocations(await hwpxWith({ "BinData/image1.jpg": b }))
    }
  })

  it("주소를 가리면 위치를 지우고, 사진 크기와 방향 정보는 그대로다", async () => {
    const pics = { "BinData/image1.jpg": exifJpeg(true), "BinData/image2.jpg": xmpJpeg(), "BinData/image3.png": exifPng() }
    const r = await redactDocument(await hwpxWith(pics), { rules: ["address"] })
    assert.deepEqual(r.residual, [])
    assert.deepEqual(r.fileHits.map((h) => [h.rule, h.masked, h.where]), Array(3).fill(["address", "사진의 촬영 위치", "metadata"]))
    assert.deepEqual(await findPhotoLocations(r.data!.slice().buffer as ArrayBuffer), [])
    const out = await entry(r.data!, "BinData/image1.jpg"), src = pics["BinData/image1.jpg"]
    assert.equal(out.length, src.length)
    assert.ok(!out.includes(dms(true, 37, 32, 1821)))
    // IFD0 (방향 6)은 그대로
    const tiff = src.indexOf("II*")
    assert.deepEqual(out.subarray(0, tiff + 38), src.subarray(0, tiff + 38))
    const xmp = await entry(r.data!, "BinData/image2.jpg")
    assert.ok(xmp.includes('tiff:Make="A"') && !xmp.includes("37,32"))
    const png = await entry(r.data!, "BinData/image3.png")
    const at = png.indexOf("eXIf"), len = png.readUInt32BE(at - 4)
    assert.equal(png.readUInt32BE(at + 4 + len), crc32(png.subarray(at, at + 4 + len)))
  })

  it("주소를 가리지 않으면 사진은 그대로다", async () => {
    const r = await redactDocument(await hwpxWith({ "BinData/image1.jpg": exifJpeg(true) }))
    assert.deepEqual(r.fileHits, [])
    assert.equal(r.changed, false)
  })
})
