/**
 * .ppt 안 엑셀 개체(OLE)를 charts 옵션으로 시트 표로 ([MS-PPT] 2.7.7 ExObjRefAtom, 2.10.12 ExOleObjAtom, 2.10.27 ExOleEmbedContainer,
 * 2.10.34~2.10.36 ExOleObjStg). 저장소는 저장소에 있는 .xls 픽스처(복합 문서 + Workbook 스트림)를 그대로 끼운다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { deflateSync } from "node:zlib"
import { parse } from "../src/index.js"
import { box, cat, cfbFile, OTHER, rec, text, u16, u32, u8 } from "./review65-ppt-build.js"
import { budget } from "./time-budget.js"

const MINUTES = readFileSync(new URL("./fixtures/xls/minutes.xls", import.meta.url))
const BUDGET = readFileSync(new URL("./fixtures/xls/budget.xls", import.meta.url))

/** 바깥 개체 저장소(ExOleObjStg): compressed 면 4바이트 풀린 크기 + zlib, 아니면 그대로 */
const storage = (bytes: Buffer, compressed = false, declared = bytes.length) =>
  compressed ? rec(0x1011, cat(u32(declared), deflateSync(bytes)), 0, 1) : rec(0x1011, bytes)
/** 끼운 OLE 개체(ExOleEmbedContainer): ExOleEmbedAtom + ExOleObjAtom(drawAspect, type 0 = 끼움, exObjId, subType 3 = Excel, persistIdRef) */
const embed = (id: number, persistId: number) => box(0x0fcc, [rec(0x0fcd, Buffer.alloc(16)), rec(0x0fc3, u32(1, 0, id, 3, persistId, 0), 1)])

const fsp = rec(0xf00a, u32(1024, 0xa00), 2, 1)
/** OLE 개체 도형: ClientData 의 ExObjRefAtom, pib 가 있으면 미리보기 그림 */
const oleShape = (id: number, pib?: number) => box(0xf004, [fsp,
  ...(pib ? [rec(0xf00b, cat(u16(0x4104), u32(pib)), 3, 1)] : []),
  box(0xf011, [rec(0x0bc1, u32(id))])])
const textShape = (s: string) => box(0xf004, [fsp, box(0xf00d, text(OTHER, s))])
const drawing = (shapes: Buffer[]) => box(0x040c, [box(0xf002, [box(0xf003, [box(0xf004, [rec(0xf009, Buffer.alloc(16), 1), rec(0xf00a, u32(1, 0x5), 2)]), ...shapes])])])

/** 슬라이드마다 도형들, 바깥 개체 목록, 저장소 레코드들(persist 번호 10 부터) */
function deck(slides: Buffer[][], embeds: Buffer[], storages: Buffer[], bstore?: Buffer[]): ArrayBuffer {
  const MAIN = 0x80000000
  const entry = (persistId: number, id: number) => rec(0x03f3, u32(persistId, 0, 0, id, 0))
  const slideAtom = (master: number) => rec(0x03ef, cat(Buffer.alloc(12), u32(master, 0), Buffer.alloc(4)), 2)
  const mainPersist = 2 + slides.length
  const parts: Buffer[] = []
  const offsets: [number, number][] = []
  let at = 0
  const put = (b: Buffer, id?: number) => { if (id !== undefined) offsets.push([id, at]); parts.push(b); at += b.length }
  put(box(0x03e8, [
    rec(0x03e9, cat(Buffer.alloc(32), u16(1), Buffer.alloc(6)), 1),
    box(0x0409, [rec(0x040a, u32(embeds.length)), ...embeds]),
    ...(bstore ? [box(0x040b, [box(0xf000, [box(0xf001, bstore, bstore.length)])])] : []),
    box(0x0ff0, [entry(mainPersist, MAIN)], 1),
    box(0x0ff0, slides.map((_, i) => entry(2 + i, 256 + i)), 0),
  ]), 1)
  slides.forEach((shapes, i) => put(box(0x03ee, [slideAtom(MAIN), drawing(shapes)]), 2 + i))
  put(box(0x03f8, [slideAtom(0)]), mainPersist)
  storages.forEach((s, k) => put(s, 10 + k))
  const dirAt = at
  put(rec(0x1772, cat(...offsets.map(([id, off]) => u32(id | (1 << 20), off)))))
  const editAt = at
  put(rec(0x0ff5, cat(u32(0), u8(0, 0, 0, 3), u32(0, dirAt, 1, 100), Buffer.alloc(4))))
  return cfbFile(cat(...parts), editAt)
}

async function read(file: ArrayBuffer, options?: Parameters<typeof parse>[1]) {
  const r = await parse(file, options)
  assert.ok(r.success, r.success ? "" : r.error)
  return r
}
const captions = (r: Awaited<ReturnType<typeof read>>) => r.blocks.filter(b => b.type === "table").map(b => [b.table?.caption, b.pageNumber])

describe("PPT 엑셀 개체 (charts)", () => {
  it("charts 를 켜면 엑셀 개체 자리에 시트 표(캡션 \"엑셀 개체: 시트 이름\"), 끄면 종전대로", async () => {
    const file = deck([[textShape("앞 글"), oleShape(1), textShape("뒤 글")]], [embed(1, 10)], [storage(MINUTES)])
    const on = await read(file, { charts: true })
    assert.deepEqual(on.blocks.map(b => b.type), ["paragraph", "table", "paragraph"])
    assert.deepEqual(captions(on), [["엑셀 개체: 회의록", 1]])
    assert.match(on.markdown, /회의일시 \| 2025년 4월 29일/)
    const off = await read(file)
    assert.deepEqual(off.blocks.map(b => b.type), ["paragraph", "paragraph"])
  })

  it("압축 저장소(recInstance 1, zlib)도 풀어 읽고, 같은 개체를 두 슬라이드가 가리키면 한 번 읽어 쪽마다 낸다", async () => {
    const file = deck([[oleShape(7)], [oleShape(7)]], [embed(7, 10)], [storage(BUDGET, true)])
    const r = await read(file, { charts: true })
    assert.deepEqual(captions(r), [["엑셀 개체: 2025년 예산", 1], ["엑셀 개체: 2025년 예산", 2]])
  })

  it("개체 번호 여럿이 한 압축 저장소를 가리켜도 한 번만 푼다: 풀 크기 상한을 넘는 저장소 하나를 가리키는 도형 2,000개", async () => {
    // 풀린 크기를 64MB 로 적은 압축 저장소(실제로는 0 으로 채운 64MB 가 넘게 풀린다)
    const bomb = rec(0x1011, cat(u32(64 * 1024 * 1024), deflateSync(Buffer.alloc(64 * 1024 * 1024 + 1))), 0, 1)
    const N = 2000
    const file = deck([Array.from({ length: N }, (_, i) => oleShape(i + 1))], Array.from({ length: N }, (_, i) => embed(i + 1, 10)), [bomb])
    const t0 = performance.now()
    const r = await read(file, { charts: true })
    const ms = performance.now() - t0
    assert.equal(r.blocks.length, 0)
    assert.equal(r.warnings?.filter(w => w.message.includes("압축 저장소를 풀지 못했습니다")).length, 1)
    assert.ok(ms < budget(5_000), `${Math.round(ms)}ms`)
  })

  it("엑셀이 아니거나 못 읽는 개체는 표를 내지 않고 미리보기 그림을 그대로 낸다", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("미리보기")])
    // FBSE 가 BLIP 을 품는다(foDelay 없이): rgbUid 16바이트 + 태그 1바이트 뒤가 그림
    const blip = rec(0xf01e, cat(Buffer.alloc(16, 1), u8(0xff), png), 0, 0x6e0)
    const fbse = rec(0xf007, cat(u8(6, 6), Buffer.alloc(16, 9), u16(0xff), u32(blip.length, 1, 0), u8(0, 0, 0, 0), blip), 2, 6)
    const notWorkbook = Buffer.from("이건 복합 문서가 아니다")
    const file = deck([[oleShape(1, 1)]], [embed(1, 10)], [storage(notWorkbook)], [fbse])
    const r = await read(file, { charts: true })
    assert.deepEqual(r.blocks.map(b => b.type), ["image"])
  })

  it("풀린 크기를 넘는 압축 저장소·자리 없는 persist 번호는 경고 또는 표 없이 넘어가고, layoutTables keep 이면 내지 않는다", async () => {
    // 적은 풀린 크기(100바이트)보다 크게 풀리는 저장소: 상한에서 멈춰 읽지 않는다
    const file = deck([[oleShape(1), oleShape(2), textShape("끝")]], [embed(1, 10), embed(2, 99)], [storage(MINUTES, true, 100)])
    const r = await read(file, { charts: true })
    assert.deepEqual(r.blocks.map(b => b.type), ["paragraph"])
    assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && w.message.includes("OLE 개체 1번")), JSON.stringify(r.warnings))
    const keep = await read(deck([[oleShape(1)]], [embed(1, 10)], [storage(MINUTES)]), { charts: true, layoutTables: "keep" })
    assert.deepEqual(keep.blocks.filter(b => b.type === "table"), [])
  })
})
