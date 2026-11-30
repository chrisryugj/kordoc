/** 어두운 바탕(휴대폰 사진) 쪽의 래스터 괘선 감지 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { detectRulingLines } from "../src/ocr/ruling-lines.js"

describe("어두운 바탕 사진의 괘선", () => {
  // 1px = 1pt. 종이 휘도 200(위)에서 130(아래)까지 그늘진 사진 — 괘선은 바탕보다 70 어둡다
  const W = 400, H = 300
  function photo(): Uint8Array {
    const g = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
      const paper = Math.round(200 - 70 * y / H)
      for (let x = 0; x < W; x++) {
        const p = (y * W + x) * 4
        g[p] = g[p + 1] = g[p + 2] = paper; g[p + 3] = 255
      }
    }
    const ink = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const p = (y * W + x) * 4
        g[p] = g[p + 1] = g[p + 2] = Math.max(0, g[p] - 80)
      }
    }
    for (const y of [40, 100, 160, 220, 280]) ink(30, y, 370, y + 2)
    for (const x of [30, 120, 250, 368]) ink(x, 40, x + 2, 282)
    return g
  }
  it("바탕이 고정 잉크 문턱보다 어두워도 긴 괘선을 찾는다", () => {
    const lines = detectRulingLines(photo(), W, H, 1)
    assert.ok(lines.horizontals.filter(l => l.x2 - l.x1 >= 300).length >= 5, `가로 ${lines.horizontals.length}`)
    assert.ok(lines.verticals.filter(l => l.y2 - l.y1 >= 200).length >= 4, `세로 ${lines.verticals.length}`)
  })
})
