/**
 * 압축 안 된 BMP → PNG(bmpRowsToPng): 쪽 SVG 가 큰 BMP 를 base64 로 그대로 실으면 원본의 1.33배였다. 화소를 RGBA 로 다 펴지 않고 행째 옮겨
 * 누르므로 드는 메모리는 조각과 눌린 결과뿐이고, 화소 값은 그대로여야 한다. 32비트(BI_RGB)의 넷째 바이트는 브라우저·한컴 PDF 처럼 보지 않는다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { randomFillSync } from "node:crypto"
import { createRequire, syncBuiltinESMExports } from "node:module"
import sharp from "sharp"
import { bmpRowsToPng } from "../src/image/bmp-png.js"

type Rgb = [number, number, number]

/** 화소 함수대로 BMP 를 만든다. palette 는 8비트 이하의 색표(화소 함수는 색 번호를 낸다) */
function bmp(w: number, h: number, bits: number, px: (x: number, y: number) => Rgb | number, o: { topDown?: boolean; palette?: Rgb[]; fourth?: (x: number, y: number) => number; headerSize?: number; compression?: number } = {}): Uint8Array {
  const hs = o.headerSize ?? 40, pal = o.palette ?? []
  const stride = ((w * bits + 31) >>> 5) * 4, off = 14 + hs + pal.length * 4
  const b = Buffer.alloc(off + stride * h)
  b.write("BM", 0, "latin1"); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(off, 10); b.writeUInt32LE(hs, 14)
  b.writeInt32LE(w, 18); b.writeInt32LE(o.topDown ? -h : h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(bits, 28); b.writeUInt32LE(o.compression ?? 0, 30)
  b.writeUInt32LE(pal.length === 1 << bits ? 0 : pal.length, 46)
  pal.forEach(([r, g, bl], i) => b.set([bl, g, r, 0], 14 + hs + i * 4))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const row = off + (o.topDown ? y : h - 1 - y) * stride, v = px(x, y)
    if (typeof v === "number") { const bit = x * bits; b[row + (bit >> 3)] |= v << (8 - bits - (bit & 7)) }
    else { const at = row + x * (bits >> 3); b.set([v[2], v[1], v[0]], at); if (bits === 32) b[at + 3] = o.fourth?.(x, y) ?? 0 }
  }
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
}

async function pixels(png: Uint8Array): Promise<{ w: number; h: number; alpha: boolean; at: (x: number, y: number) => number[] }> {
  const { data, info } = await sharp(png).toColourspace("srgb").raw().toBuffer({ resolveWithObject: true })
  return { w: info.width, h: info.height, alpha: info.channels === 4 || info.channels === 2, at: (x, y) => { const o = (y * info.width + x) * info.channels; return info.channels < 3 ? [data[o], data[o], data[o]] : [data[o], data[o + 1], data[o + 2]] } }
}

/** PNG 머리의 비트 수·색 종류 */
const ihdr = (png: Uint8Array): [number, number] => [png[24], png[25]]
const color = (x: number, y: number): Rgb => [(x * 7 + y * 3) & 255, (x * 5 + y * 11) & 255, (x * y) & 255]

describe("bmpRowsToPng", () => {
  it("24·32비트: 화소 값이 그대로다(아래에서 위로·위에서 아래로, 4바이트 맞춤이 안 되는 너비, 조각 경계를 넘는 높이)", async () => {
    for (const bits of [24, 32]) for (const topDown of [false, true]) for (const [w, h] of [[1, 1], [3, 5], [37, 23], [701, 400]]) {
      const png = bmpRowsToPng(bmp(w, h, bits, color, { topDown, fourth: (x, y) => (x + y) & 255 }))!
      assert.deepEqual(ihdr(png), w === 1 ? [8, 0] : [8, 2], `${bits}비트 ${w}x${h}`)
      const p = await pixels(png)
      assert.deepEqual([p.w, p.h, p.alpha], [w, h, false], "투명도를 만들지 않는다")
      for (let y = 0; y < h; y += h > 50 ? 13 : 1) for (let x = 0; x < w; x += w > 50 ? 17 : 1) assert.deepEqual(p.at(x, y), color(x, y), `${bits}비트 ${w}x${h} (${x},${y})`)
    }
  })

  it("앞 행과 똑같은 행이 이어져도 화소가 그대로다", async () => {
    // 10행마다 바뀌는 가로줄: 같은 행 지름길과 다른 행이 섞인다
    const px = (x: number, y: number): Rgb => color(x, Math.floor(y / 10))
    const p = await pixels(bmpRowsToPng(bmp(50, 95, 24, px))!)
    for (let y = 0; y < 95; y++) for (let x = 0; x < 50; x += 7) assert.deepEqual(p.at(x, y), px(x, y), `(${x},${y})`)
  })

  it("세 색이 모두 같은 그림(흑백 스캔)은 회색 PNG 로 싣고 화소는 그대로다", async () => {
    const px = (x: number, y: number): Rgb => { const v = (x * 13 + y) & 255; return [v, v, v] }
    const png = bmpRowsToPng(bmp(61, 40, 24, px))!
    assert.deepEqual(ihdr(png), [8, 0])
    const p = await pixels(png)
    for (let y = 0; y < 40; y++) for (let x = 0; x < 61; x += 5) assert.deepEqual(p.at(x, y), px(x, y))
  })

  it("1·4·8비트: 색표째 옮긴다. 색표에 없는 번호는 검정", async () => {
    const pal: Rgb[] = [[255, 0, 0], [0, 128, 0], [10, 20, 230], [250, 250, 1], [7, 77, 177]]
    for (const [bits, colors] of [[1, 2], [4, 5], [8, 5]] as const) for (const topDown of [false, true]) {
      const px = (x: number, y: number) => (x * 3 + y) % (bits === 1 ? 2 : colors + 1)
      const png = bmpRowsToPng(bmp(35, 9, bits, px, { palette: pal.slice(0, colors), topDown }))!
      assert.deepEqual(ihdr(png), [bits, 3])
      const p = await pixels(png)
      for (let y = 0; y < 9; y++) for (let x = 0; x < 35; x++) assert.deepEqual(p.at(x, y), pal.slice(0, colors)[px(x, y)] ?? [0, 0, 0], `${bits}비트 (${x},${y})`)
    }
  })

  it("행을 그대로 옮길 수 없는 BMP 는 null: V5 머리(넷째 바이트가 알파)·압축·마스크·12바이트 머리·잘린 파일·BMP 아님", () => {
    const ok = bmp(8, 8, 32, color)
    assert.ok(bmpRowsToPng(ok))
    assert.equal(bmpRowsToPng(bmp(8, 8, 32, color, { headerSize: 124 })), null)
    for (const compression of [1, 2, 3, 6]) assert.equal(bmpRowsToPng(bmp(8, 8, 32, color, { compression })), null)
    assert.equal(bmpRowsToPng(bmp(8, 8, 16, () => 0)), null)
    const core = bmp(8, 8, 24, color); core[14] = 12
    assert.equal(bmpRowsToPng(core), null)
    assert.equal(bmpRowsToPng(ok.subarray(0, ok.length - 1)), null)
    assert.equal(bmpRowsToPng(Uint8Array.of(1, 2, 3)), null)
    const wide = bmp(8, 8, 24, color); new DataView(wide.buffer, wide.byteOffset).setInt32(18, 0x7fffffff, true)
    assert.equal(bmpRowsToPng(wide), null, "너비만 크게 적은 머리")
  })

  it("눌러도 줄지 않는 그림은 상한을 넘는 조각에서 그만둔다", () => {
    const noise = bmp(2000, 1000, 24, () => [0, 0, 0])
    randomFillSync(noise, 54)
    const zlib = createRequire(import.meta.url)("node:zlib"), orig = zlib.deflateRawSync
    let calls = 0
    zlib.deflateRawSync = (...a: unknown[]) => { calls++; return orig(...a) }
    syncBuiltinESMExports()
    try {
      assert.equal(bmpRowsToPng(noise, noise.length), null, "PNG 가 원본보다 크다")
      const all = calls
      assert.ok(all > 20, `조각 ${all}개`)
      calls = 0
      assert.equal(bmpRowsToPng(noise, noise.length / 10), null)
      assert.ok(calls < all / 5, `상한이 1/10 이면 조각 ${calls}개(다 누르면 ${all}개)`)
    } finally { zlib.deflateRawSync = orig; syncBuiltinESMExports() }
  })
})
