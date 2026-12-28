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
/** "사": 줄 높이의 0.6배인 첫소리와 떨어진 세로획 */
const sa = (set: Set2, x: number) => { rect(set, x, 11, x + 11, 28); rect(set, x + 13, 6, x + 16, 34) }
/** 가운데 (cx, 20), 반지름 13 인 고리와 그 안의 1 */
const circledOne = (set: Set2, cx: number) => {
  for (let y = 7; y <= 33; y++) for (let x = cx - 13; x <= cx + 13; x++) { const d = Math.hypot(x - cx, y - 20); if (d <= 13 && d >= 11) set(x, y) }
  rect(set, cx - 1, 12, cx + 2, 28)
}
/** 글자마다 가운데 x 를 준다 (stepPx 1) */
const read = (rgba: Uint8Array, text: string, at: number[]) => restoreGlyphs(rgba, W, box, text, at, 1)

describe("원문자 고리의 옆 획", () => {
  it("괄호 조각이 따로 없으면 괄호를 뺀다", () => {
    const rgba = page(set => { circledOne(set, 40); sa(set, 58); for (const x of [80, 102]) syllable(set, x) })
    assert.equal(read(rgba, "①)사용자", [40, 51, 66, 88, 110]), "①사용자")
    assert.equal(read(rgba, "(①)사용자", [29, 40, 51, 66, 88, 110]), "①사용자")
  })
  it("인쇄된 괄호는 그대로 둔다", () => {
    const rgba = page(set => { rect(set, 20, 6, 23, 34); circledOne(set, 40); rect(set, 57, 6, 60, 34); for (const x of [68, 90, 112]) syllable(set, x) })
    assert.equal(read(rgba, "(①)사용자", [21, 40, 58, 76, 98, 120]), "(①)사용자")
  })
  it("앞에서 연 괄호를 닫는 괄호는 고리에 닿아 있어도 둔다", () => {
    const rgba = page(set => { for (const x of [4, 26]) syllable(set, x); rect(set, 48, 6, 51, 34); syllable(set, 56); circledOne(set, 90) })
    assert.equal(read(rgba, "개발(제①)", [12, 34, 50, 64, 90, 102]), "개발(제①)")
  })
  it("휜 끝이 고리 상자와 겹치거나 고리에 닿은 괄호도 괄호다", () => {
    // 괄호 끝이 고리 위아래로 3px 들어온다. 줄을 넘어온 괄호라 여는 괄호는 앞줄에 있다
    const bracket = (set: Set2, x: number) => { rect(set, x + 5, 9, x + 8, 32); rect(set, x, 4, x + 6, 9); rect(set, x, 32, x + 6, 37) }
    const near = page(set => { circledOne(set, 40); bracket(set, 50); for (const x of [68, 90]) syllable(set, x) })
    assert.equal(read(near, "①)사용", [40, 55, 76, 98]), "①)사용")
    const joined = page(set => { circledOne(set, 40); rect(set, 52, 18, 60, 22); rect(set, 58, 6, 61, 34); sa(set, 68); syllable(set, 90) })
    assert.equal(read(joined, "①)사용", [40, 59, 76, 98]), "①)사용")
    // 여는 괄호가 앞 글자에 닿았고 닫는 괄호는 다음 줄에 있다
    const glued = page(set => { syllable(set, 4); rect(set, 20, 18, 24, 22); rect(set, 22, 6, 25, 34); circledOne(set, 42); for (const x of [68, 90]) syllable(set, x) })
    assert.equal(read(glued, "자(①기재", [12, 24, 42, 76, 98]), "자(①기재")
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
