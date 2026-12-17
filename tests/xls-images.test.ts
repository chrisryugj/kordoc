/**
 * XLS 그림: [MS-XLS] 2.4.171 MsoDrawingGroup(통합 문서 BStore) + 2.4.170 MsoDrawing(시트 OfficeArtDgContainer) 의 그림 도형을
 * 시트 표·글상자 글 뒤 그림 블록과 결과 images 로. 종전엔 그림이 경고 없이 빠졌다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse as parseAny, parseXls as parseXlsAny } from "../src/index.js"
import type { ParseOptions } from "../src/types.js"

// 시트 그림은 xlsxImages 를 켰을 때만 낸다(끄면 출력 불변, review77-sheet-images). 여기 시험은 모두 켜고 본다
const parse = (b: ArrayBuffer, o?: ParseOptions) => parseAny(b, { xlsxImages: true, ...o })
const parseXls = (b: ArrayBuffer, o?: ParseOptions) => parseXlsAny(b, { xlsxImages: true, ...o })
import { label, makeXls, rec } from "./review51-xls.js"

/** 1×1 PNG */
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a2f6e5d10000000049454e44ae426082", "hex")
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9])

/** OfficeArt 레코드 머리(ver·instance·type·len) + 데이터 */
function oa(ver: number, instance: number, type: number, ...data: Buffer[]): Buffer {
  const body = Buffer.concat(data)
  const h = Buffer.alloc(8)
  h.writeUInt16LE(ver | (instance << 4), 0)
  h.writeUInt16LE(type, 2)
  h.writeUInt32LE(body.length, 4)
  return Buffer.concat([h, body])
}

/** 비트맵 BLIP: UID 16바이트 + tag 1바이트 + 파일 ([MS-ODRAW] 2.2.27·2.2.28) */
const pngBlip = (data = PNG) => oa(0, 0x6e0, 0xf01e, Buffer.alloc(16, 1), Buffer.from([0xff]), data)
const jpegBlip = (data = JPEG) => oa(0, 0x46a, 0xf01d, Buffer.alloc(16, 2), Buffer.from([0xff]), data)

/** FBSE: 36바이트 머리 + embeddedBlip ([MS-ODRAW] 2.2.32). foDelay 는 Excel 처럼 아무 값이어도 embeddedBlip 이 이긴다 */
function fbse(btWin32: number, blip: Buffer, foDelay = 0): Buffer {
  const d = Buffer.alloc(36)
  d[0] = btWin32
  d[1] = btWin32
  d.writeUInt32LE(blip.length - 8, 20)
  d.writeUInt32LE(1, 24)
  d.writeUInt32LE(foDelay, 28)
  return oa(2, btWin32, 0xf007, d, blip)
}

/** OfficeArtDggContainer > BStore */
const dgg = (...entries: Buffer[]) => oa(0xf, 0, 0xf000, oa(0xf, entries.length, 0xf001, ...entries))

/** 도형 하나: FSP(지움 플래그) + 주 속성표(pib) + 빈 ClientData */
function shape(spid: number, pib?: number, deleted = false): Buffer {
  const fsp = Buffer.alloc(8)
  fsp.writeUInt32LE(spid, 0)
  fsp.writeUInt32LE(0xa00 | (deleted ? 0x8 : 0), 4)
  const props = pib === undefined ? [] : [pib]
  const fopt = Buffer.alloc(props.length * 6)
  props.forEach((v, k) => { fopt.writeUInt16LE(0x4104, k * 6); fopt.writeUInt32LE(v, k * 6 + 2) })
  return oa(0xf, 0, 0xf004, oa(2, 75, 0xf00a, fsp), oa(3, props.length, 0xf00b, fopt), oa(0, 0, 0xf011))
}

/** 그룹 머리 도형(fGroup·fPatriarch) */
const groupHead = (spid: number) => {
  const fsp = Buffer.alloc(8)
  fsp.writeUInt32LE(spid, 0)
  fsp.writeUInt32LE(0x5, 4)
  return oa(0xf, 0, 0xf004, oa(1, 0, 0xf009, Buffer.alloc(16)), oa(2, 0, 0xf00a, fsp))
}
const group = (...kids: Buffer[]) => oa(0xf, 0, 0xf003, groupHead(1024), ...kids)
const dg = (...kids: Buffer[]) => oa(0xf, 0, 0xf002, oa(0, 1, 0xf008, Buffer.alloc(8)), group(...kids))

/** Obj(0x005D) 의 ftCmo: ot 8 = 그림 */
function obj(id: number, ot = 8): Buffer {
  const d = Buffer.alloc(26)
  d.writeUInt16LE(0x15, 0)
  d.writeUInt16LE(0x12, 2)
  d.writeUInt16LE(ot, 4)
  d.writeUInt16LE(id, 6)
  return rec(0x005d, d)
}

const MSODRAWINGGROUP = 0x00eb, MSODRAWING = 0x00ec, CONTINUE = 0x003c

/** 큰 데이터는 BIFF 레코드 상한(8224바이트)에 맞춰 첫 레코드 + Continue 로 나눈다 */
function split(opcode: number, data: Buffer, size = 8224): Buffer[] {
  const out: Buffer[] = []
  for (let at = 0; at < data.length || at === 0; at += size) out.push(rec(at === 0 ? opcode : CONTINUE, data.subarray(at, at + size)))
  return out
}

const images = (r: Awaited<ReturnType<typeof parse>>) => r.success ? r.blocks.filter(b => b.type === "image").map(b => [b.text, b.pageNumber]) : []

describe("XLS 그림", () => {
  it("그림 도형을 시트 표 뒤 그림 블록과 images 로 낸다", async () => {
    const r = await parseXls(makeXls(
      [{ name: "S1", records: [label(0, 0, "본문"), rec(MSODRAWING, dg(shape(1025, 1))), obj(1)] }],
      [rec(MSODRAWINGGROUP, dgg(fbse(6, pngBlip())))],
    ))
    assert.ok(r.success)
    assert.ok(r.markdown.indexOf("본문") < r.markdown.indexOf("![image](image_001.png)"), r.markdown)
    assert.deepEqual(r.images?.map(i => [i.filename, i.mimeType, i.data.length]), [["image_001.png", "image/png", PNG.length]])
    assert.deepEqual(images(r), [["image_001.png", 1]])
  })

  it("시트 그림 레코드가 Obj 사이로 갈리고 Continue 로 이어져도 하나로 읽는다", async () => {
    // 도형마다 MsoDrawing 을 끊고 그 뒤에 Obj (Excel 이 쓰는 꼴), 그룹 머리 부분은 Continue 로 나눔
    const all = dg(shape(1025, 1), shape(1026, 2))
    const first = all.length - shape(1026, 2).length
    const head = all.subarray(0, first), tail = all.subarray(first)
    const blip = Buffer.alloc(9000, 0x41)
    const big = Buffer.concat([PNG, blip])
    const r = await parseXls(makeXls(
      [{ name: "S1", records: [label(0, 0, "본문"), ...split(MSODRAWING, head, 40), obj(1), rec(MSODRAWING, tail), obj(2)] }],
      split(MSODRAWINGGROUP, dgg(fbse(6, pngBlip(big)), fbse(5, jpegBlip()))),
    ))
    assert.ok(r.success)
    assert.deepEqual(images(r), [["image_001.png", 1], ["image_002.jpg", 1]])
    assert.equal(r.images?.[0].data.length, big.length)
  })

  it("같은 그림을 여러 도형·시트가 쓰면 이름 하나, 그룹 안 도형도 그리는 차례대로", async () => {
    const r = await parseXls(makeXls(
      [
        { name: "S1", records: [label(0, 0, "가"), rec(MSODRAWING, dg(shape(1025, 2), group(shape(1026, 1)), shape(1027, 2))), obj(1), obj(2), obj(3)] },
        { name: "S2", records: [label(0, 0, "나"), rec(MSODRAWING, dg(shape(2049, 1))), obj(1)] },
      ],
      [rec(MSODRAWINGGROUP, dgg(fbse(6, pngBlip()), fbse(5, jpegBlip())))],
    ))
    assert.ok(r.success)
    assert.deepEqual(images(r), [["image_001.jpg", 1], ["image_002.png", 1], ["image_001.jpg", 1], ["image_002.png", 2]])
    assert.equal(r.images?.length, 2)
  })

  it("images: false 면 바이트 없이 자리 표시만, 마크다운은 같다", async () => {
    const buf = makeXls([{ name: "S1", records: [label(0, 0, "본문"), rec(MSODRAWING, dg(shape(1025, 1))), obj(1)] }], [rec(MSODRAWINGGROUP, dgg(fbse(6, pngBlip())))])
    const on = await parseXls(buf)
    const off = await parse(buf, { images: false })
    assert.ok(on.success && off.success)
    assert.equal(off.images, undefined)
    assert.equal(off.markdown, on.markdown)
  })

  it("지운 도형·pib 없는 도형은 그림이 아니고, 읽을 수 없는 pib 는 번호 없이 SKIPPED_IMAGE", async () => {
    const r = await parseXls(makeXls(
      [{ name: "S1", records: [label(0, 0, "본문"), rec(MSODRAWING, dg(shape(1025, 1, true), shape(1026), shape(1027, 9), shape(1028, 1))), obj(1), obj(2), obj(3), obj(4)] }],
      [rec(MSODRAWINGGROUP, dgg(fbse(6, pngBlip())))],
    ))
    assert.ok(r.success)
    assert.deepEqual(images(r), [["image_001.png", 1]])
    const skipped = (r.warnings ?? []).filter(w => w.code === "SKIPPED_IMAGE")
    assert.equal(skipped.length, 1)
    assert.match(skipped[0].message, /XLS 1번째 시트 그림 9번/)
  })

  it("그림 저장소가 없거나 깨진 그리기 레코드는 그림 없이 표만", async () => {
    const r = await parseXls(makeXls([{ name: "S1", records: [label(0, 0, "본문"), rec(MSODRAWING, Buffer.from([1, 2, 3])), obj(1)] }]))
    assert.ok(r.success)
    assert.equal(r.images, undefined)
    assert.match(r.markdown, /본문/)
    // 레코드를 한 바이트씩 잘라 넣어도 던지지 않는다
    const full = dg(shape(1025, 1))
    const store = dgg(fbse(6, pngBlip()))
    for (let n = 0; n <= full.length; n += 7) {
      const t = await parseXls(makeXls([{ name: "S1", records: [label(0, 0, "본문"), rec(MSODRAWING, full.subarray(0, n)), obj(1)] }], [rec(MSODRAWINGGROUP, store.subarray(0, Math.min(store.length, n * 3)))]))
      assert.ok(t.success)
    }
  })

  it("그림 없는 통합 문서는 그대로", async () => {
    const r = await parseXls(makeXls([{ name: "S1", records: [label(0, 0, "본문")] }]))
    assert.ok(r.success)
    assert.equal(r.images, undefined)
    assert.deepEqual(r.blocks.map(b => b.type), ["heading", "table"])
  })
})
