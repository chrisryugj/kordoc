/**
 * 큰 그림이 든 쪽의 PNG·JPEG 래스터. 쪽 SVG 는 그림을 data URI 로 싣는데, XML 읽기의 기본 한도(속성 하나 10MB)를 넘는 그림이
 * 하나만 있어도 쪽 전체가 "문서 처리 중 오류" 로 끝났다(1.5MB 넘는 실문서 HWPX 133건 가운데 21건).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import sharp from "sharp"
import { rasterImages, rasterSvgImages, type SvgImageCache } from "../src/render/raster-images.js"
import { rasterizePageSvg, rasterizeSvg, type SharpLike } from "../src/render/rasterize.js"

const W = 1800, H = 1600
const noise = await sharp(randomBytes(W * H * 3), { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer()
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100pt" height="100pt"><rect width="100" height="100" fill="#fff"/>` +
  `<image x="0" y="0" width="50" height="100" preserveAspectRatio="none" href="data:image/png;base64,${noise.toString("base64")}"/></svg>`

/** 그림 자리(왼쪽 절반)는 잡음이라 흰색이 아니고 오른쪽 절반은 흰색이다 */
async function assertDrawn(data: Buffer): Promise<void> {
  const { data: px, info } = await sharp(data).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const mean = (x: number) => {
    let s = 0
    for (let y = 0; y < info.height; y++) s += px[(y * info.width + x) * info.channels]
    return s / info.height
  }
  assert.ok(mean(Math.floor(info.width / 4)) < 200, "그림이 그려져야 한다")
  assert.ok(mean(Math.floor(info.width * 3 / 4)) > 250, "그림 밖은 흰색")
}

test("10MB 를 넘는 그림이 든 쪽도 래스터한다", async () => {
  assert.ok(svg.length > 10_500_000, `${svg.length}`)
  await assertDrawn((await rasterizeSvg(svg, 100, 100)).png)
  await assertDrawn((await rasterizePageSvg(svg, 100, 100)).data)
  await assertDrawn((await rasterizePageSvg(svg, 100, 100, { format: "jpeg" })).data)
})

test("쪽을 그린 뒤 libvips 연산 캐시를 비운다(읽은 SVG 와 푼 그림이 쪽 열댓 장까지 남았다)", async () => {
  const limits = () => { const { memory, items } = sharp.cache() as { memory: { max: number }; items: { current: number; max: number } }; return [memory.max, items.max, items.current] }
  const before = limits()
  await rasterizePageSvg(svg, 100, 100)
  assert.deepEqual(limits(), [before[0], before[1], 0])
  await rasterizeSvg(svg, 100, 100)
  assert.equal(limits()[2], 0)
})

test("쪽끼리 함께 쓰려고 드는 그림은 32MB 까지: 넘으면 먼저 바꾼 것부터 놓는다", async () => {
  // 문서가 가진 그림 수·바이트에 상한이 없으므로 PNG 로 바꾼 그림을 모두 들면 그림 수만큼 는다
  const cache: SvgImageCache = new Map()
  const held = () => [...cache.values()].reduce((n, v) => n + (v && v !== "keep" ? v.bytes.length : 0), 0)
  const bmp = (): Buffer => {
    const b = randomBytes(54 + 3000 * 900)
    b.fill(0, 0, 54); b.write("BM", 0, "latin1"); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14)
    b.writeInt32LE(1000, 18); b.writeInt32LE(900, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28)
    return b
  }
  const one = async (bytes: Buffer) => (await rasterSvgImages(sharp as unknown as SharpLike, [{ bytes, mime: "image/bmp" }], cache, []))[0]!
  const first = bmp(), made = await one(first)
  assert.equal(await one(first), made, "들고 있는 동안은 다시 바꾸지 않는다")
  let last = first
  for (let i = 0; i < 14; i++) await one(last = bmp())
  assert.ok(held() > 24 * 1048576 && held() <= 32 * 1048576, `${held()}`)
  const again = await one(last)
  assert.equal(await one(last), again)
  assert.notEqual(await one(first), made, "먼저 바꾼 그림은 놓았다")
})

test("DOCTYPE 이 든 SVG 는 엔티티 확장 한도를 그대로 둔다", async () => {
  const ents = Array.from({ length: 9 }, (_, i) => `<!ENTITY e${i + 1} "${`&e${i};`.repeat(10)}">`).join("")
  const bomb = `<!DOCTYPE svg [<!ENTITY e0 "xxxxxxxxxx">${ents}]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="10pt" height="10pt"><text>&e9;</text></svg>`
  await assert.rejects(rasterizeSvg(bomb, 10, 10))
})

// ─── 그림 화소가 많은 쪽 ────────────────────

/** 1,260만 화소 그림(두 장이면 줄이는 기준 1,600만을 넘는다). 천천히 바뀌는 색에 detail 이면 2화소 격자를 얹는다 */
const PW = 4200, PH = 3000
const photo = (detail: boolean, shift = 0) => {
  const px = Buffer.alloc(PW * PH * 3)
  for (let y = 0, o = 0; y < PH; y++) for (let x = 0; x < PW; x++, o += 3) {
    const dark = detail && ((x >> 1) + (y >> 1)) % 2 ? 0 : 1
    px[o] = dark * (x * 255 / PW); px[o + 1] = dark * (y * 255 / PH); px[o + 2] = dark * ((shift + x / 8 + y / 8) % 256)
  }
  return sharp(px, { raw: { width: PW, height: PH, channels: 3 } })
}
const symbol = (id: string, mime: string, b: Buffer) => `<symbol id="${id}" viewBox="0 0 100 100" preserveAspectRatio="none"><image width="100" height="100" preserveAspectRatio="none" href="data:image/${mime};base64,${b.toString("base64")}"/></symbol>`
/** 600 × 400pt 쪽: 왼쪽 절반에 a, 오른쪽 절반에 b */
const pageOf = (defs: string, a: string, b: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400" width="600pt" height="400pt"><defs>${defs}</defs><rect width="600" height="400" fill="white"/>${a}${b}</svg>`
const use = (id: string, x: number) => `<use href="#${id}" x="${x}" y="0" width="300" height="400"/>`
/** 그림을 줄이지 않고 그린 화소와 쪽 래스터의 화소를 왼쪽·오른쪽 절반마다 견준다: [평균 차, 가장 큰 차] */
async function halves(svg: string): Promise<Array<[number, number]>> {
  const full = await sharp(Buffer.from(svg), { density: 72, unlimited: true }).removeAlpha().raw().toBuffer()
  const page = await rasterizePageSvg(svg, 600, 400, { maxWidthPx: 600 })
  assert.deepEqual([page.widthPx, page.heightPx], [600, 400])
  const px = await sharp(page.data).removeAlpha().raw().toBuffer()
  return [0, 300].map(x0 => {
    let sum = 0, most = 0
    for (let y = 0; y < 400; y++) for (let o = (y * 600 + x0) * 3, end = o + 900; o < end; o++) { const d = Math.abs(px[o] - full[o]); sum += d; if (d > most) most = d }
    return [sum / (300 * 400 * 3), most]
  })
}

test("그림 화소가 많은 쪽은 그림을 줄여 그린다: 줄이지 않은 것과 화소가 거의 같다(색 프로필·EXIF 방향도 librsvg 처럼 보지 않는다)", async () => {
  const p3 = await photo(false).withMetadata({ orientation: 6 }).withIccProfile("p3").jpeg({ quality: 95 }).toBuffer()
  const clear = await photo(false, 60).joinChannel(await sharp({ create: { width: PW, height: PH, channels: 3, background: "#808080" } }).toColourspace("b-w").raw().toBuffer(), { raw: { width: PW, height: PH, channels: 1 } }).png({ compressionLevel: 1 }).toBuffer()
  const [a, b] = await halves(pageOf(symbol("bin1", "jpeg", p3) + symbol("bin2", "png", clear), use("bin1", 0), use("bin2", 300)))
  assert.ok(a[0] < 1.5 && a[1] < 16, `색 프로필·방향이 든 JPEG ${a}`)
  assert.ok(b[0] < 1.5 && b[1] < 16, `반투명 PNG ${b}`)
})

test("일부만 크게 보이는 그림은 보이는 부분의 화소로 재고, CMYK JPEG 는 그대로 둔다", async () => {
  const fine = await photo(true).png({ compressionLevel: 1 }).toBuffer()
  const cmyk = await photo(false).toColourspace("cmyk").jpeg({ quality: 95 }).toBuffer()
  // 가로·세로 1/8 만 잘라 절반 쪽에 채운다: 보이는 화소 525 × 375
  const crop = `<svg x="0" y="0" width="300" height="400" viewBox="10 10 52.5 37.5" preserveAspectRatio="none"><use href="#bin1" x="0" y="0" width="420" height="300"/></svg>`
  const [a, b] = await halves(pageOf(symbol("bin1", "png", fine) + symbol("bin2", "jpeg", cmyk), crop, use("bin2", 300)))
  assert.deepEqual(a, [0, 0])
  assert.deepEqual(b, [0, 0])
})

test("CMYK JPEG 를 그대로 두어도 한 쪽에 남는 화소 합은 6,400만까지다", async () => {
  const rgb = sharp({ create: { width: 5000, height: 4000, channels: 3, background: "#4080c0" } })
  const cmyk = await rgb.clone().toColourspace("cmyk").jpeg().toBuffer(), photos = await rgb.clone().jpeg().toBuffer()
  // 2,000만 화소 열여섯 장: 그대로 두는 몫을 따로 세면 줄인 그림과 합해 8,600만이 남는다
  const images = Array.from({ length: 16 }, (_, i) => ({ bytes: i % 2 ? cmyk : photos, mime: "image/jpeg" }))
  const out = await rasterImages(sharp as unknown as SharpLike, { svg: "", images }, new Map(), [])
  const left = await Promise.all(out.map(async img => { const m = await sharp(img!.bytes).metadata(); return m.width! * m.height! }))
  const total = left.reduce((a, b) => a + b, 0)
  assert.ok(total <= 64_000_000 * 1.01, `${total}`)
  assert.ok(left.filter(n => n === 20_000_000).length > 0, "몫 안의 CMYK 는 그대로 둔다")
})
