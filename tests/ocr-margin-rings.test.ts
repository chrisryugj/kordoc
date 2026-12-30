import { test } from "node:test"
import assert from "node:assert/strict"
import { marginRings } from "../src/ocr/margin-rings.js"
import type { OcrItem } from "../src/ocr/engine-params.js"

const W = 800, H = 1200
const line = (text: string, x: number, y: number, w: number, h: number, confidence = 0.95): OcrItem => ({ text, x, y, w, h, confidence })
const body = Array.from({ length: 8 }, (_, i) => line("본문 글줄입니다", 100, 200 + i * 60, 500, 30))

/** 흰 쪽에 원을 그린다. thick 은 테두리 두께(px) */
function page(...rings: Array<[x: number, y: number, size: number, thick: number]>): Uint8Array {
  const px = new Uint8Array(W * H * 4).fill(255)
  for (const [x0, y0, size, thick] of rings) {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const r = Math.hypot(x - size / 2 + 0.5, y - size / 2 + 0.5)
      if (r <= size / 2 && r > size / 2 - thick) px.fill(0, ((y0 + y) * W + x0 + x) * 4, ((y0 + y) * W + x0 + x) * 4 + 3)
    }
  }
  return px
}
const texts = (items: OcrItem[], rgba = page()) => [...marginRings([...body, ...items], rgba, W, H)].map(it => `${it.text}@${it.x}`)

test("쪽 위 가장자리의 철 구멍 자국을 뺀다 (#515)", () => {
  assert.deepEqual(texts([line("C", 250, 30, 50, 50), line("C", 500, 30, 50, 50, 0.6)], page([250, 30, 50, 1], [500, 30, 50, 1])), ["C@250", "C@500"])
})

test("획이 굵은 큰 글자 O 는 가장자리에 있어도 남긴다", () => {
  assert.deepEqual(texts([line("O", 250, 30, 50, 50)], page([250, 30, 50, 8])), [])
})

test("쪽 가운데의 원은 구멍 꼴이어도 남긴다", () => {
  assert.deepEqual(texts([line("O", 250, 700, 50, 50)], page([250, 700, 50, 1])), [])
})

test("아래 가장자리에 모인 작은 점 무늬 로고를 묶여 읽힌 줄까지 뺀다 (#515)", () => {
  const logo = [line("C", 400, 1130, 8, 8, 0.99), line("C", 430, 1130, 8, 8), line("O", 400, 1150, 8, 8), line("C0 00", 440, 1140, 60, 28)]
  assert.deepEqual(texts(logo), ["C@400", "C@430", "O@400", "C0 00@440"])
})

test("하나뿐이거나 떨어져 있는 작은 0 과 글자가 섞인 줄은 남긴다", () => {
  assert.deepEqual(texts([line("0", 100, 1130, 8, 12)]), [])
  assert.deepEqual(texts([line("0", 100, 1130, 8, 12), line("0", 400, 1130, 8, 12), line("0", 700, 1130, 8, 12)]), [])
  assert.deepEqual(texts([line("CC", 400, 1130, 20, 28), line("C1", 430, 1130, 8, 8), line("CO2", 460, 1130, 8, 8)]), [])
})

test("본문 줄이 적어 크기를 비교할 수 없는 쪽은 그대로 둔다", () => {
  assert.equal(marginRings([line("C", 250, 30, 50, 50)], page([250, 30, 50, 1]), W, H).size, 0)
})
