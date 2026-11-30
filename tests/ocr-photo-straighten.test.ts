/**
 * 사진 바로 세우기 (deskew.ts straightenPhoto·estimateWideSkew, crop.ts 180° crop).
 *
 * 잠근 계약:
 *  1. estimateWideSkew: 글줄 쪽을 5° 밖으로 크게 돌려도(−30°·20°·86°) 그 각을 ±0.3° 로 되찾는다
 *  2. straightenPhoto: 흰 바탕에 바로 선 쪽은 그대로(null) · 흰 바탕의 범위 안 작은 기울기(3°)도 쪽 기울기에 맡긴다(null)
 *  3. straightenPhoto: 크게 돌린 쪽은 넓힌 캔버스로 돌리고 다시 재면 0° 근처
 *  4. straightenPhoto: 어두운 배경 위 작은 종이는 종이 테두리를 글줄로 보지 않고, 글자 영역만 잘라 낸다
 *  5. rotateQuarter 180·lineCrop 180: 위아래를 뒤집는다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { estimateWideSkew, straightenPhoto, rotateRgbaExpand, rotateQuarter } from "../src/ocr/deskew.js"
import { lineCrop } from "../src/ocr/crop.js"

/** 바탕 bg 위 (px, py) 에 흰 종이(pw×ph)와 그 안 "글줄"(짧은 검은 막대 열) */
function page(w: number, h: number, opt: { bg?: number; px?: number; py?: number; pw?: number; ph?: number } = {}): Uint8Array {
  const { bg = 255, px = 0, py = 0, pw = w, ph = h } = opt
  const rgba = new Uint8Array(w * h * 4)
  for (let i = 0; i < rgba.length; i += 4) { rgba[i] = rgba[i + 1] = rgba[i + 2] = bg; rgba[i + 3] = 255 }
  for (let y = py; y < py + ph; y++) for (let x = px; x < px + pw; x++) { const i = (y * w + x) * 4; rgba[i] = rgba[i + 1] = rgba[i + 2] = 245 }
  for (let line = 0; py + 40 + line * 30 + 14 < py + ph - 30; line++) {
    const y0 = py + 40 + line * 30
    for (let x = px + 30; x < px + pw - 30; x++) {
      if (x % 14 > 10) continue
      for (let y = y0; y < y0 + 14; y++) { const i = (y * w + x) * 4; rgba[i] = rgba[i + 1] = rgba[i + 2] = 20 }
    }
  }
  return rgba
}

describe("estimateWideSkew", () => {
  for (const deg of [-30, 20, 86]) {
    it(`${deg}° 로 돌린 쪽의 각을 되찾는다`, () => {
      const r = rotateRgbaExpand(page(500, 700), 500, 700, deg)
      const e = estimateWideSkew(r.rgba, r.width, r.height)
      // rotateRgbaExpand(deg) 로 기울인 쪽은 −deg 로 돌려야 선다
      assert.ok(Math.abs(e.angle + deg) <= 0.3, `${e.angle} vs ${-deg}`)
    })
  }
})

describe("straightenPhoto", () => {
  it("흰 바탕에 바로 선 쪽·작게 기운 쪽은 그대로 둔다", () => {
    assert.equal(straightenPhoto(page(500, 700), 500, 700), null)
    const r = rotateRgbaExpand(page(500, 700), 500, 700, 3)
    assert.equal(straightenPhoto(r.rgba, r.width, r.height), null)
  })

  it("크게 돌린 쪽은 바로 세운다", () => {
    const r = rotateRgbaExpand(page(500, 700), 500, 700, -25)
    const p = straightenPhoto(r.rgba, r.width, r.height)
    assert.ok(p)
    assert.ok(Math.abs(estimateWideSkew(p.rgba, p.width, p.height).angle) <= 0.3)
  })

  it("어두운 배경 위 종이는 테두리 대신 글줄 각을 찾고 글자 영역만 잘라 낸다", () => {
    const flat = page(1000, 1200, { bg: 60, px: 300, py: 250, pw: 400, ph: 700 })
    const r = rotateRgbaExpand(flat, 1000, 1200, 12)
    // 넓힌 귀퉁이 흰색을 배경색으로 — 책상 위 사진처럼
    for (let i = 0; i < r.rgba.length; i += 4) if (r.rgba[i] === 255 && r.rgba[i + 1] === 255) r.rgba[i] = r.rgba[i + 1] = r.rgba[i + 2] = 60
    const e = estimateWideSkew(r.rgba, r.width, r.height)
    assert.ok(Math.abs(e.angle + 12) <= 0.3, `${e.angle}`)
    const p = straightenPhoto(r.rgba, r.width, r.height)
    assert.ok(p)
    assert.ok(p.width < r.width * 0.6 && p.height < r.height * 0.8, `${p.width}×${p.height} of ${r.width}×${r.height}`)
  })
})

describe("180° 뒤집기", () => {
  it("rotateQuarter 180 은 픽셀 순서를 뒤집는다", () => {
    const rgba = new Uint8Array([1, 1, 1, 255, 2, 2, 2, 255, 3, 3, 3, 255, 4, 4, 4, 255])
    const r = rotateQuarter(rgba, 2, 2, 180)
    assert.deepEqual([r.width, r.height], [2, 2])
    assert.deepEqual([...r.rgba].filter((_, i) => i % 4 === 0), [4, 3, 2, 1])
  })

  it("lineCrop 180 은 위아래·좌우를 바꿔 읽는다", () => {
    // 4×2 상자: 왼쪽 위만 검다
    const w = 4, h = 2, rgba = new Uint8Array(w * h * 4).fill(255)
    rgba[0] = rgba[1] = rgba[2] = 0
    const box = { x: 0, y: 0, w, h }
    const a = lineCrop(rgba, w, box, 0), b = lineCrop(rgba, w, box, 180)
    assert.equal(a.w, b.w)
    // 0° 는 왼쪽 위가 어둡고, 180° 는 오른쪽 아래가 어둡다
    assert.ok(a.rgb[0] < 200 && b.rgb[0] > 200)
    assert.ok(b.rgb[b.rgb.length - 3] < 200)
  })
})
