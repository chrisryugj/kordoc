import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { glyphWidth } from "../src/render/reflow.js"

describe("reflow: 글꼴 빈칸 — 한글 글꼴에 빈칸 폭이 없을 때", () => {
  it("영문 글꼴의 빈칸을 영문 상대 크기·장평으로 잰다(신명 중명조 + Times New Roman 106% → 0.25em × 1219 = 304)", () => {
    const st = { height: 1150, bold: false, italic: false, underline: false, ratio: 95, spacing: -5, face: "신명 중명조", hft: true, fontSpace: true,
      latin: { face: "Times New Roman", ratio: 100, spacing: 0, rel: 106 } }
    assert.equal(glyphWidth(" ", st as never).w, 304)
    // 한글 글꼴에 빈칸 폭이 있으면 그것 — 함초롬바탕 0.3em × ⌊1150/4⌋ × 장평 95% = 4·⌊81.8⌋ = 324(빈칸 자간은 영문 값 0)
    assert.equal(glyphWidth(" ", { ...st, face: "함초롬바탕" } as never).w, 324)
  })
})
