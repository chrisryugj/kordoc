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
import { labelSst, sstOne, xls } from "./review56-amp-build.js"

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

/** 슬라이드마다 도형들, 바깥 개체 목록, 저장소 레코드들(persist 번호 10 부터).
 *  alias 는 더 둘 persist 번호: [persist 번호, 저장소 차례, 그 저장소 앞에서 뗀 바이트] (한 자리·안쪽 자리를 가리키는 손상·악성 표) */
function deck(slides: Buffer[][], embeds: Buffer[], storages: Buffer[], bstore?: Buffer[], alias: [number, number, number][] = []): ArrayBuffer {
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
  const storageAt: number[] = []
  storages.forEach((s, k) => { storageAt.push(at); put(s, 10 + k) })
  for (const [id, k, delta] of alias) offsets.push([id, storageAt[k] + delta])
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

  it("같은 개체를 도형 여럿이 가리키면 낼 때마다 본문 글자 예산에 센다: 900만 자 시트를 두 도형이 내면 문서 글자 상한에 걸린다", async () => {
    // 3만 자 글 하나를 300칸이 가리키는 시트(900만 자): 한 번은 상한 안, 두 번이면 1,600만 자를 넘는다
    const book = Buffer.from(xls({ globals: sstOne(30_000, 300), sheet: Array.from({ length: 300 }, (_, r) => labelSst(r, 0, 0)) }))
    const one = await read(deck([[oleShape(1)]], [embed(1, 10)], [storage(book)]), { charts: true })
    assert.deepEqual(captions(one), [["엑셀 개체: SS", 1]])
    const twice = await parse(deck([[oleShape(1)], [oleShape(1)]], [embed(1, 10)], [storage(book)]), { charts: true })
    assert.equal(twice.success, false)
    assert.match(twice.success ? "" : twice.error, /글자 수 크기 초과/)
  })

  it("무압축 저장소도 바이트 합계 상한에 센다: 10MB 저장소 안쪽 자리를 가리키는 persist 번호 8개(합계 80MB)", async () => {
    const L = 10 * 1024 * 1024, K = 8
    // k 번째 저장소 레코드 머리는 앞 레코드 몸 맨 앞(겹친 레코드): 파일은 10MB 인데 레코드 길이 합은 80MB
    const nest = cat(...Array.from({ length: K }, (_, k) => cat(u16(0), u16(0x1011), u32(8 * (K - 1 - k) + L))), Buffer.alloc(L))
    const ids = Array.from({ length: K }, (_, k) => k + 1)
    const file = deck([ids.map(id => oleShape(id))], ids.map(id => embed(id, 9 + id)), [nest], undefined, ids.slice(1).map(id => [9 + id, 0, 8 * (id - 1)]))
    const r = await read(file, { charts: true })
    assert.equal(r.blocks.length, 0)
    assert.ok(r.warnings?.some(w => w.message.includes("바이트 합계 상한")), JSON.stringify(r.warnings))
  })

  it("persist 번호 여럿이 한 저장소 자리를 가리켜도 그 저장소는 한 번만 읽어 상한에 한 번만 센다", async () => {
    // 끝에 10MB 를 덧붙인 저장소: 자리마다 다시 세면 일곱 번째부터 64MB 를 넘는다
    const padded = cat(MINUTES, Buffer.alloc(10 * 1024 * 1024))
    const ids = Array.from({ length: 8 }, (_, k) => k + 1)
    const file = deck([ids.map(id => oleShape(id))], ids.map(id => embed(id, 9 + id)), [storage(padded)], undefined, ids.slice(1).map(id => [9 + id, 0, 0]))
    const r = await read(file, { charts: true })
    assert.equal(captions(r).length, 8)
    assert.ok(!r.warnings?.some(w => w.message.includes("OLE 개체")), JSON.stringify(r.warnings))
  })

  it("깨진 OLE 입력은 표 없이 넘어간다: 짧은 atom, 다른 종류 레코드, 잘린 복합 문서, 깨진 zlib, 모르는 instance, 링크 개체, 지운 도형", async () => {
    const halfBook = MINUTES.subarray(0, MINUTES.length >>> 1)
    const shortAtom = box(0x0fcc, [rec(0x0fc3, u32(1, 0, 3, 3), 1)])
    // 링크 개체(ExOleLinkContainer 0x0FCE): 바깥 파일을 가리키므로 읽지 않는다(저장소가 통합 문서여도)
    const link = box(0x0fce, [rec(0x0fc3, u32(1, 1, 9, 3, 15, 0), 1)])
    const deleted = box(0xf004, [box(0xf011, [rec(0x0bc1, u32(10))]), rec(0xf00a, u32(1024, 0xa08), 2, 1)])
    const shortRef = box(0xf004, [fsp, box(0xf011, [rec(0x0bc1, u16(4))])])
    const file = deck(
      [[oleShape(3), shortRef, oleShape(4), oleShape(5), oleShape(6), oleShape(7), oleShape(8), oleShape(9), deleted, textShape("끝")]],
      [shortAtom, embed(4, 2), embed(5, 10), embed(6, 11), embed(7, 12), embed(8, 13), link, embed(10, 14)],
      [storage(halfBook), rec(0x1011, cat(u32(100), Buffer.from("zlib 아님")), 0, 1),rec(0x1011, u32(10), 0, 1), rec(0x1011, MINUTES, 0, 2), storage(MINUTES), storage(MINUTES)],
    )
    const r = await read(file, { charts: true })
    assert.deepEqual(r.blocks.map(b => b.type), ["paragraph"])
    assert.ok(r.warnings?.some(w => w.message.includes("압축 저장소를 풀지 못했습니다")), JSON.stringify(r.warnings))
  })
})
