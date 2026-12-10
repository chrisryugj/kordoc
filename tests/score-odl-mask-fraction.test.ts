/** 1비트 그림 마스크로 찍은 분수 막대(TeX 계열 PDF) → `$\frac{…}{…}$` (ODL 032~034·143~145) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { maskBars } from "../src/pdf/fraction-bars.js"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import { OPS } from "../src/pdf/ops.js"
import type { NormItem } from "../src/pdf/text-line.js"

const item = (text: string, x: number, y: number, w: number, fontSize = 10): NormItem =>
  ({ text, x, y, w, h: fontSize, fontSize, fontName: "F", isHidden: false })

/** 그림 한 장을 [w 0 0 h x y] 행렬로 찍는 연산 목록 */
const paint = (masks: Array<[number, number, number, number, boolean?]>) => {
  const fnArray: number[] = [], argsArray: unknown[][] = []
  for (const [x, y, w, h, plain] of masks) {
    fnArray.push(OPS.save, OPS.transform, plain ? OPS.paintImageXObject : OPS.paintImageMaskXObject, OPS.restore)
    argsArray.push([], [w, 0, 0, h, x, y], ["m", 1, 1], [])
  }
  return { fnArray, argsArray }
}

describe("그림 마스크 분수 막대", () => {
  it("얇고 넓은 마스크만 막대 후보다 — 두꺼운 마스크·짧은 점·일반 그림은 아니다", () => {
    const { fnArray, argsArray } = paint([[268, 156.46, 69, 0.48], [100, 100, 50, 20], [50, 50, 2, 0.48], [300, 300, 60, 0.48, true]])
    const bars = maskBars(fnArray, argsArray)
    assert.equal(bars.length, 1)
    assert.equal(Math.round(bars[0].x1), 268)
    assert.equal(Math.round(bars[0].x2), 337)
    assert.ok(Math.abs(bars[0].y1 - 156.7) < 0.01)
  })

  it("막대 위·아래 글을 식 줄 제자리의 분수로 접는다 — 막대가 글 폭에 딱 맞아도(수치해석 교재 Q f (h))", () => {
    // 143: 식 줄 기준선 154, 분자 기준선 161(막대 위 4.3pt), 분모 147(막대 아래 9.7pt), 막대 268~337 @156.7
    const items = [item("Q(h) =", 226, 154, 36), item("f(x + h) − f(x)", 269, 161, 66), item("h", 300, 147, 5), item(", h > 0,", 338, 154, 40)]
    const blocks = extractPageBlocksWithLines(items, 1, paint([[268, 156.46, 69, 0.48]]), 595, 842)
    const text = blocks.map(b => b.text ?? "").join("\n")
    assert.match(text, /Q\(h\) = \$\\frac\{f\(x \+ h\) − f\(x\)\}\{h\}\$, h > 0,/, text)
  })

  it("분수는 조각 차례의 제자리에 — 분자보다 낮고 식 줄보다 높은 첨자가 있어도 식 줄에 든다 (144 \"M = ⟨분수⟩ + O(h^{p+1})\")", () => {
    // 조각은 위→아래 차례: 분자(250) · 첨자 p+1(247) · 식 줄(243) · 분모(236), 막대 252~323 @245.6
    const items = [item("2Q(h) − Q(2h)", 252, 250, 71), item("p+1", 355, 247, 14, 8), item("M =", 227, 243, 21), item("+ O(h", 326, 243, 28),
      item(").", 370, 243, 6), item("2p − 1", 274, 236, 27)]
    const blocks = extractPageBlocksWithLines(items, 1, paint([[252, 245.36, 71, 0.48]]), 595, 842)
    const text = blocks.map(b => b.text ?? "").join("\n")
    assert.match(text, /M = \$\\frac\{2Q\(h\) − Q\(2h\)\}\{2p − 1\}\$ \+ O\(h/, text)
  })

  it("막대가 글자 크기보다 짧은 d/dt 도 분수다", () => {
    // 032: 막대 62~72 @228.1, "d" 위 4.7pt, "dt" 아래 10.3pt (11pt)
    const items = [item("d", 64, 232.8, 6, 11), item("dt", 62, 217.8, 10, 11), item("L = 0.", 76, 225, 30, 11)]
    const blocks = extractPageBlocksWithLines(items, 1, paint([[62, 227.86, 10, 0.48]]), 595, 842)
    const text = blocks.map(b => b.text ?? "").join("\n")
    assert.ok(text.includes("$\\frac{d}{dt}$"), text)
  })
})
