import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { restoreGlyphs, ringAsks, ringGlyph } from "../src/ocr/glyph-restore.js"

// 160×40 상자 흰 바탕. 글자 칸 20px(stepPx 10, 칸 k 가운데 = steps 2k+1 → x 20k+15) — ocr-ring-digit 과 같은 틀
const W = 160, H = 40
function page(draw: (set: (x: number, y: number) => void) => void): Uint8Array {
  const rgba = new Uint8Array(W * H * 4).fill(255)
  draw((x, y) => { const p = (Math.round(y) * W + Math.round(x)) * 4; rgba[p] = rgba[p + 1] = rgba[p + 2] = 0 })
  return rgba
}
const rect = (set: (x: number, y: number) => void, x0: number, y0: number, x1: number, y1: number) => {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) set(x, y)
}
/** 칸 0 고리(가운데 15, 반지름 13) */
const ring = (set: (x: number, y: number) => void) => {
  for (let y = 7; y <= 33; y++) for (let x = 2; x <= 28; x++) { const d = Math.hypot(x - 15, y - 20); if (d <= 13 && d >= 11.5) set(x, y) }
}
/** 칸 1~3 한글 글자(높이 28) */
const hangul = (set: (x: number, y: number) => void) => { for (const k of [1, 2, 3]) rect(set, 20 * k + 10, 6, 20 * k + 28, 34) }
const box = { x: 0, y: 0, w: W, h: H }
const steps = [1, 3, 5, 7]

describe("원문자 자모·영문 — 사전에 없는 ㉠·ⓐ (수능 국어)", () => {
  it("고리 속 글자만 읽은 홀로 선 영문·자모를 원문자로", () => {
    const rgba = page(set => { ring(set); rect(set, 10, 14, 20, 26); hangul(set) })
    assert.equal(restoreGlyphs(rgba, W, box, "a방패연", steps, 10), "ⓐ방패연")
    assert.equal(restoreGlyphs(rgba, W, box, "C방패연", steps, 10), "ⓒ방패연")
    assert.equal(restoreGlyphs(rgba, W, box, "ㄴ방패연", steps, 10), "㉡방패연")
  })
  it("옅은 1px 고리도 고리다(Otsu 문턱에선 끊기는 회색 선, 수능 \"㉡그러나\")", () => {
    const rgba = page(set => { rect(set, 10, 14, 20, 26); hangul(set) })
    for (let y = 7; y <= 33; y++) for (let x = 2; x <= 28; x++) {
      const d = Math.hypot(x - 15, y - 20)
      if (d <= 13 && d >= 11.5) { const p = (y * W + x) * 4; rgba[p] = rgba[p + 1] = rgba[p + 2] = 110 }
    }
    assert.equal(restoreGlyphs(rgba, W, box, "ㄴ그러나", steps, 10), "㉡그러나")
  })
  it("고리가 없으면 그대로", () => {
    const rgba = page(set => { rect(set, 10, 14, 20, 26); hangul(set) })
    assert.equal(restoreGlyphs(rgba, W, box, "a방패연", steps, 10), "a방패연")
  })
  it("고리 자리에 글자가 없거나 ①~⑨ 로 읽힌 고리만 다시 읽고, 속 홀자모는 획 자리로 가른다", () => {
    const rgba = page(set => { ring(set); rect(set, 9, 13, 21, 15); rect(set, 19, 13, 21, 27); hangul(set) })
    const none = ringAsks(rgba, W, box, "방패연", [3, 5, 7], 10)
    assert.equal(none.length, 1)
    assert.equal(none[0].jamo, "ㄱ")
    assert.equal(ringAsks(rgba, W, box, "②방패연", steps, 10).length, 1)
    assert.equal(ringAsks(rgba, W, box, "가방패연", steps, 10).length, 0)
  })
  it("다시 읽은 원문자를 고리 자리 ①~⑨ 와 바꾸고, 빠진 자리엔 넣는다", () => {
    const rgba = page(set => { hangul(set) })
    assert.equal(restoreGlyphs(rgba, W, box, "②방패연", steps, 10, {}, [{ x0: 2, x1: 28, glyph: "ⓐ" }]), "ⓐ방패연")
    assert.equal(restoreGlyphs(rgba, W, box, "방패연", [3, 5, 7], 10, {}, [{ x0: 2, x1: 28, glyph: "㉠" }]), "㉠방패연")
  })
  it("붙은 두 원문자 — 빠진 ㉠ 을 앞 ① 뒤에 넣고, ① 고리가 그 칸을 덮어쓰지 않는다(\"①㉠:\")", () => {
    const rgba = page(set => { hangul(set) })
    const rings = [{ x0: 30, x1: 50, glyph: "㉠" }, { x0: 2, x1: 28, glyph: "①" }]
    assert.equal(restoreGlyphs(rgba, W, box, "①:다른", [1, 7, 9, 11], 10, {}, rings), "①㉠:다른")
  })
})

describe("ringGlyph — 고리 속 글자 → 원문자", () => {
  it("숫자·자모·가나다·영문", () => {
    assert.equal(ringGlyph("2"), "②")
    assert.equal(ringGlyph("ㄷ"), "㉢")
    assert.equal(ringGlyph("나"), "㉯")
    assert.equal(ringGlyph("e"), "ⓔ")
    assert.equal(ringGlyph("S"), "ⓢ")
    assert.equal(ringGlyph("B"), "Ⓑ")
  })
  it("음절·네모로 읽은 홀자모는 획 자리 판정을 쓴다(신뢰도와 상관없이)", () => {
    assert.equal(ringGlyph("그", "ㄱ", 0.3), "㉠")
    assert.equal(ringGlyph("□", "ㅁ", 0.4), "㉤")
    assert.equal(ringGlyph("그"), null)
  })
  it("이중 원 속 o·0·ㅇ 과 낮은 신뢰도는 버린다", () => {
    assert.equal(ringGlyph("o"), null)
    assert.equal(ringGlyph("0"), null)
    assert.equal(ringGlyph("x", null, 0.3), null)
  })
})

describe("원문자 바로 뒤가 숫자 — \"④ 8세\" 를 \"48세\" 로 읽은 줄 (#530)", () => {
  // stepPx 1: 자리 = 글자 가운데 x
  const read = (draw: Parameters<typeof page>[0], text: string, xs: number[]) => restoreGlyphs(page(draw), W, box, text, xs, 1)
  const digit = (set: (x: number, y: number) => void, cx: number, w = 8) => rect(set, cx - w / 2, 12, cx + w / 2, 28)
  const word = (set: (x: number, y: number) => void) => { for (const x of [70, 96]) rect(set, x, 6, x + 20, 34) }
  /** 두 자리 수 "10" — 세로 획 하나와 속 빈 0 */
  const ten = (set: (x: number, y: number) => void) => { rect(set, 8, 13, 10, 27); rect(set, 13, 13, 21, 27) }

  it("고리 안 숫자만 원문자로 바꾸고, 벌어져 있으면 띄운다", () => {
    assert.equal(read(set => { ring(set); digit(set, 15); digit(set, 50); word(set) }, "48세이", [15, 50, 80, 106]), "④ 8세이")
    assert.equal(read(set => { ring(set); digit(set, 15); digit(set, 36); word(set) }, "48세이", [15, 36, 80, 106]), "④8세이")
    assert.equal(read(set => { ring(set); digit(set, 15); digit(set, 44); digit(set, 54); word(set) }, "718세이", [15, 44, 54, 80, 106]), "⑦ 18세이")
  })
  it("모델이 이미 원문자로 읽고 붙인 것도 띄운다", () => {
    assert.equal(read(set => { ring(set); digit(set, 15); digit(set, 50); word(set) }, "④8세이", [15, 50, 80, 106]), "④ 8세이")
    assert.equal(read(set => { ring(set); digit(set, 15); digit(set, 50); word(set) }, "④ 8세이", [15, 32, 50, 80, 106]), "④ 8세이")
  })
  it("한 고리에 든 두 숫자는 ⑩~⑳", () => {
    assert.equal(read(set => { ring(set); ten(set); digit(set, 36); word(set) }, "103교대", [9, 17, 36, 80, 106]), "⑩3교대")
  })
  it("고리가 뒤 숫자와 맞닿아도 ⑩", () => {
    const hollow = (set: (x: number, y: number) => void) => { for (const x of [8, 14, 20]) rect(set, x, 8, x + 2, 32) }
    assert.equal(read(set => { ring(set); hollow(set); rect(set, 28, 18, 40, 21); digit(set, 36); word(set) }, "103교대", [9, 18, 36, 80, 106]), "⑩3교대")
  })
  it("맞닿아 한 덩어리가 된 수는 고리가 아니다 — 620 을 6⑳ 으로 바꿨다", () => {
    const joined = (set: (x: number, y: number) => void) => {
      for (const x of [2, 10, 18, 26]) rect(set, x, 9, x + 2, 31)
      for (const y of [7, 31]) for (const x of [6, 13, 21]) rect(set, x, y, x + 3, y + 2)
      for (const y of [9, 29]) rect(set, 2, y, 28, y + 2)
    }
    assert.equal(read(set => { joined(set); word(set) }, "620건당", [7, 15, 23, 80, 106]), "620건당")
    assert.equal(read(set => { joined(set); word(set) }, "200건당", [7, 15, 23, 80, 106]), "200건당")
  })
  it("고리 없는 수와 네모 칸 속 수는 그대로", () => {
    assert.equal(read(set => { digit(set, 15); digit(set, 36); word(set) }, "48세이", [15, 36, 80, 106]), "48세이")
    const frame = (set: (x: number, y: number) => void) => { rect(set, 2, 7, 28, 9); rect(set, 2, 31, 28, 33); rect(set, 2, 7, 4, 33); rect(set, 26, 7, 28, 33) }
    assert.equal(read(set => { frame(set); digit(set, 15); digit(set, 36); word(set) }, "48세이", [15, 36, 80, 106]), "48세이")
  })
  it("고리 하나를 두 글자로 읽었거나 \"1\" 하나로 읽은 자리는 속을 다시 읽어 ⑩~⑳ 으로", () => {
    const rgba = page(set => { ring(set); ten(set); word(set) })
    assert.equal(ringAsks(rgba, W, box, "1①교대", [9, 17, 80, 106], 1).length, 1)
    assert.equal(ringAsks(rgba, W, box, "1교대", [15, 80, 106], 1).length, 1)
    assert.equal(ringAsks(rgba, W, box, "10교대", [9, 17, 80, 106], 1).length, 0)
    assert.equal(restoreGlyphs(rgba, W, box, "1①교대", [9, 17, 80, 106], 1, {}, [{ x0: 2, x1: 28, glyph: "⑩" }]), "⑩교대")
    assert.equal(ringGlyph("10"), "⑩")
    assert.equal(ringGlyph("20"), "⑳")
    assert.equal(ringGlyph("25"), null)
  })
})
