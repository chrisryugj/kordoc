/** 거친 스캔의 획을 기호로 한 번 더 읽지 않는다: 원문자 고리의 옆 획을 괄호로, 끊긴 획 끝을 붙임표·가운뎃점으로 (glyph-restore.ts, #499 덧붙임) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { restoreGlyphs } from "../src/ocr/glyph-restore.js"

type Set2 = (x: number, y: number) => void
// 200×40 상자 흰 바탕, 글자 간격 20px
const W = 200, H = 40, box = { x: 0, y: 0, w: W, h: H }
function page(draw: (set: Set2) => void): Uint8Array {
  const rgba = new Uint8Array(W * H * 4).fill(255)
  draw((x, y) => { const p = (y * W + x) * 4; rgba[p] = rgba[p + 1] = rgba[p + 2] = 0 })
  return rgba
}
const rect = (set: Set2, x0: number, y0: number, x1: number, y1: number) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) set(x, y) }
const syllable = (set: Set2, x: number) => rect(set, x, 6, x + 16, 34)
/** 가운데 (cx, 20), 반지름 13 인 고리와 그 안의 1 */
const circledOne = (set: Set2, cx: number) => {
  for (let y = 7; y <= 33; y++) for (let x = cx - 13; x <= cx + 13; x++) { const d = Math.hypot(x - cx, y - 20); if (d <= 13 && d >= 11) set(x, y) }
  rect(set, cx - 1, 12, cx + 2, 28)
}
/** 글자마다 가운데 x 를 준다 (stepPx 1) */
const read = (rgba: Uint8Array, text: string, at: number[]) => restoreGlyphs(rgba, W, box, text, at, 1)

describe("원문자 고리의 옆 획", () => {
  it("괄호 조각이 따로 없으면 괄호를 뺀다", () => {
    const rgba = page(set => { circledOne(set, 40); for (const x of [58, 80, 102]) syllable(set, x) })
    assert.equal(read(rgba, "①)사용자", [40, 51, 66, 88, 110]), "①사용자")
    assert.equal(read(rgba, "(①)사용자", [29, 40, 51, 66, 88, 110]), "①사용자")
  })
  it("인쇄된 괄호는 그대로 둔다", () => {
    const rgba = page(set => { rect(set, 20, 6, 23, 34); circledOne(set, 40); rect(set, 57, 6, 60, 34); for (const x of [68, 90, 112]) syllable(set, x) })
    assert.equal(read(rgba, "(①)사용자", [21, 40, 58, 76, 98, 120]), "(①)사용자")
  })
})

describe("글자에서 끊긴 획 끝", () => {
  const line = (mark: (set: Set2) => void) => page(set => { for (const x of [10, 32, 80, 102]) syllable(set, x); mark(set) })
  const at = [18, 40, 64, 88, 110]
  it("왼쪽 글자에서 1px 떨어진 가로획은 붙임표가 아니다", () => {
    assert.equal(read(line(set => rect(set, 49, 19, 56, 22)), "직장 내규", at), "직장 내규")
  })
  it("왼쪽 글자에서 1px 떨어진 점은 가운뎃점이 아니다", () => {
    assert.equal(read(line(set => rect(set, 49, 18, 53, 22)), "조합 필요", at), "조합 필요")
  })
  it("두 글자의 가운데에 놓인 점은 가운뎃점이다", () => {
    assert.equal(read(line(set => rect(set, 62, 18, 66, 22)), "조합 필요", at), "조합·필요")
  })
})
