import { it } from "node:test"
import assert from "node:assert/strict"
import { pixelLimitWarning } from "../src/render/section-prep.js"
import { MAX_PIXELS } from "../src/image/transcode.js"

/** 머리(SOF0)에 가로·세로만 적고 size 바이트로 채운 JPEG 꼴 */
function jpegHead(w: number, h: number, size: number): Uint8Array {
  const b = new Uint8Array(size)
  b.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03], 0)
  return b
}

it("기본 상한: 압축 크기에 걸맞은 실제 사진(6,000만 화소·70만 바이트)은 그리고, 폭탄 꼴(4억 화소·5만 바이트)은 뺀다", () => {
  assert.equal(pixelLimitWarning("photo.jpg", jpegHead(10000, 6000, 700_000), MAX_PIXELS), undefined)
  assert.match(pixelLimitWarning("bomb.jpg", jpegHead(20000, 20000, 50_000), MAX_PIXELS) ?? "", /초과로 생략/)
  assert.match(pixelLimitWarning("thin.jpg", jpegHead(10000, 6000, 100_000), MAX_PIXELS) ?? "", /초과로 생략/)
})

it("직접 준 상한은 사진이어도 지킨다", () => {
  assert.match(pixelLimitWarning("photo.jpg", jpegHead(10000, 6000, 700_000), 30_000_000) ?? "", /초과로 생략/)
})
