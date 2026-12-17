/**
 * PNG·JPEG 래스터의 그림 형식. 쪽 SVG 는 그림 원본을 data URI 로 그대로 싣는데, 래스터에 쓰는 sharp 의 librsvg 는 PNG·JPEG(그리고 MIME 이
 * 바이트와 맞을 때)만 그린다(2.63 실측: BMP·GIF·WebP·TIFF, JPEG 로 적힌 PNG 는 빈 자리). 한컴 저장본 꼬리말 로고(BMP)가 PNG 에서 빠졌다.
 * 래스터 직전에 그 그림들을 PNG 로 바꾸고, 바꿀 수 없는 그림은 그대로 두고 경고한다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import { rasterizePageSvg, rasterizeSvg } from "../src/render/rasterize.js"

/** 빨간 10x10 24비트 BMP(BITMAPINFOHEADER, 아래에서 위로) */
function redBmp(): Buffer {
  const w = 10, h = 10, row = 32, size = 54 + row * h, b = Buffer.alloc(size)
  b.write("BM", 0); b.writeUInt32LE(size, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14); b.writeInt32LE(w, 18); b.writeInt32LE(h, 22)
  b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.writeUInt32LE(row * h, 34)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) b[54 + y * row + x * 3 + 2] = 255
  return b
}
const red = () => sharp({ create: { width: 10, height: 10, channels: 3, background: { r: 255, g: 0, b: 0 } } })
const page = (mime: string, bytes: Buffer): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20pt" height="20pt">` +
  `<rect width="20" height="20" fill="#fff"/><image x="0" y="0" width="20" height="20" preserveAspectRatio="none" href="data:${mime};base64,${bytes.toString("base64")}"/></svg>`

async function centre(png: Buffer): Promise<number[]> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const o = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels
  return [data[o], data[o + 1], data[o + 2]]
}

for (const [name, mime, bytes] of [
  ["BMP", "image/bmp", async () => redBmp()],
  ["GIF", "image/gif", async () => red().gif().toBuffer()],
  ["WebP", "image/webp", async () => red().webp().toBuffer()],
  ["TIFF(MIME 은 JPEG 로 적힘)", "image/jpeg", async () => red().tiff().toBuffer()],
  ["PNG(MIME 은 JPEG 로 적힘)", "image/jpeg", async () => red().png().toBuffer()],
] as const) {
  test(`래스터는 ${name} 그림도 그린다`, async () => {
    const svg = page(mime, await bytes())
    const a = await rasterizePageSvg(svg, 20, 20)
    const [r, g, b] = await centre(a.data)
    assert.ok(r > 200 && g < 60 && b < 60, `가운데 화소 ${r},${g},${b}`)
    assert.equal(a.warnings, undefined)
    const [r2, g2, b2] = await centre((await rasterizeSvg(svg, 20, 20)).png)
    assert.ok(r2 > 200 && g2 < 60 && b2 < 60, `rasterizeSvg 가운데 화소 ${r2},${g2},${b2}`)
  })
}

test("바꿀 수 없는 그림(EMF)은 그대로 두고 경고한다", async () => {
  // EMF 머리(EMR_HEADER, 서명 " EMF")만 있는 바이트
  const emf = Buffer.alloc(88); emf.writeUInt32LE(1, 0); emf.writeUInt32LE(88, 4); emf.write(" EMF", 40, "latin1")
  const a = await rasterizePageSvg(page("image/jpeg", emf), 20, 20)
  assert.equal((await centre(a.data)).join(","), "255,255,255")
  assert.equal(a.warnings?.length, 1)
  assert.match(a.warnings![0], /그림/)
})
