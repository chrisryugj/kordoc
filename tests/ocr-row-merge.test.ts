import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { mergeRowOverlaps, mergedParts } from "../src/ocr/row-merge.js"
import { OcrEngine, DEFAULT_OCR_TUNING } from "../src/ocr/engine.js"

const W = 200, H = 80
type Rect = [x0: number, y0: number, x1: number, y1: number]
/** 흰 바탕에 검은 네모를 그린 RGBA 쪽 */
function page(rects: Rect[]): Uint8Array {
  const rgba = new Uint8Array(W * H * 4).fill(255)
  for (const [x0, y0, x1, y1] of rects) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) rgba.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3)
  return rgba
}
/** 글자 대신 쓰는 획 4px 네모 테두리 — 속을 채우면 상자 넓이의 절반이 잉크라 잉크·바탕 판정이 뒤집힌다 */
const glyph = (x0: number, y0: number, x1: number, y1: number): Rect[] => [[x0, y0, x1, y0 + 4], [x0, y1 - 4, x1, y1], [x0, y0, x0 + 4, y1], [x1 - 4, y0, x1, y1]]
/** 높이 30 글자 넷이 한 줄에 — x 10~40, 50~80, 90~120, 130~160 */
const glyphs = (y = 20): Rect[][] => [10, 50, 90, 130].map(x => glyph(x, y, x + 30, y + 30))

describe("mergeRowOverlaps — 글자 하나를 나눠 문 검출 상자", () => {
  it("셋째 글자를 두 상자가 함께 물면 감싼 상자 하나로 합친다", () => {
    const boxes = [{ x: 4, y: 12, w: 122, h: 46 }, { x: 84, y: 12, w: 82, h: 46 }]
    assert.deepEqual(mergeRowOverlaps(page(glyphs().flat()), W, boxes), [{ x: 4, y: 12, w: 162, h: 46 }])
  })
  it("세 상자가 차례로 글자를 나눠 물면 한 상자가 되고, 합친 자리는 먼저 나온 쪽이다", () => {
    const boxes = [{ x: 84, y: 12, w: 82, h: 46 }, { x: 0, y: 0, w: 8, h: 8 }, { x: 44, y: 12, w: 82, h: 46 }, { x: 4, y: 12, w: 82, h: 46 }]
    assert.deepEqual(mergeRowOverlaps(page(glyphs().flat()), W, boxes), [{ x: 4, y: 12, w: 162, h: 46 }, { x: 0, y: 0, w: 8, h: 8 }])
    // 뒤에 나온 상자가 앞 상자와 합쳐져도 자리는 앞쪽
    const late = [{ x: 0, y: 0, w: 8, h: 8 }, { x: 4, y: 12, w: 122, h: 46 }, { x: 0, y: 70, w: 8, h: 8 }, { x: 84, y: 12, w: 82, h: 46 }]
    assert.deepEqual(mergeRowOverlaps(page(glyphs().flat()), W, [late[0], late[3], late[2], late[1]]), [late[0], { x: 4, y: 12, w: 162, h: 46 }, late[2]])
  })
  it("겹침은 글자 높이의 절반이 문턱이다", () => {
    const rgba = page(glyphs().flat())
    const right = { x: 84, y: 12, w: 82, h: 46 }
    // 왼쪽 상자가 셋째 글자(90~120, 높이 30)를 12px 묾 → 그대로, 16px 묾 → 합침
    assert.equal(mergeRowOverlaps(rgba, W, [{ x: 4, y: 12, w: 98, h: 46 }, right]).length, 2)
    assert.deepEqual(mergeRowOverlaps(rgba, W, [{ x: 4, y: 12, w: 102, h: 46 }, right]), [{ x: 4, y: 12, w: 162, h: 46 }])
  })
  it("되팽창 여백만 겹치거나 이웃 글자 끝자락만 문 상자는 그대로 둔다", () => {
    const rgba = page(glyphs().flat())
    // 여백만 겹침(잉크 10~80 과 90~160)
    const pad = [{ x: 4, y: 12, w: 84, h: 46 }, { x: 84, y: 12, w: 82, h: 46 }]
    assert.deepEqual(mergeRowOverlaps(rgba, W, pad), pad)
    // 왼쪽 상자가 셋째 글자를 6px 만 묾 — 글자 높이 절반(15px)에 못 미친다
    const sliver = [{ x: 4, y: 12, w: 92, h: 46 }, { x: 84, y: 12, w: 82, h: 46 }]
    assert.deepEqual(mergeRowOverlaps(rgba, W, sliver), sliver)
  })
  it("위아래로 어긋난 줄·포개진 상자·세로로 긴 상자는 합치지 않는다", () => {
    // 아랫줄 글자가 윗줄 상자 x 범위에 걸친다 — 세로 중심 차가 글자 높이의 0.2배를 넘는다
    const twoRows = page([...glyphs(4).slice(0, 3), ...glyphs(40).slice(2)].flat())
    const rows = [{ x: 4, y: 0, w: 122, h: 40 }, { x: 84, y: 36, w: 82, h: 40 }]
    assert.deepEqual(mergeRowOverlaps(twoRows, W, rows), rows)
    const rgba = page(glyphs().flat())
    // 좁은 상자의 잉크를 넓은 상자가 다 덮는다 — 포개진 조각은 인식 뒤 단계(dropNestedFragments)의 몫
    const nested = [{ x: 4, y: 12, w: 162, h: 46 }, { x: 84, y: 12, w: 42, h: 46 }]
    assert.deepEqual(mergeRowOverlaps(rgba, W, nested), nested)
    // 세로로 긴 상자(높이 76 ≥ 폭 48 × 1.5)가 셋째 글자를 16px 나눠 물었다 — 같은 겹침의 가로 상자는 위 시험에서 합쳐진다
    const tall = [{ x: 4, y: 12, w: 102, h: 46 }, { x: 84, y: 0, w: 48, h: 76 }]
    assert.deepEqual(mergeRowOverlaps(rgba, W, tall), tall)
  })
  it("글자보다 낮은 선·붙임표 조각과 높이가 다른 글줄은 합치지 않는다", () => {
    // 높이 8 조각 넷(12px 미만)
    const dashes = page([10, 50, 90, 130].flatMap(x => glyph(x, 30, x + 30, 38)))
    const low = [{ x: 4, y: 22, w: 122, h: 24 }, { x: 84, y: 22, w: 82, h: 24 }]
    assert.deepEqual(mergeRowOverlaps(dashes, W, low), low)
    // 왼쪽 글자 높이 30, 오른쪽 넷째 글자만 높이 50(셋째 글자를 함께 문 오른쪽 상자의 잉크 높이 50 — 비 0.6)
    const mixed = page([...glyphs().slice(0, 3).flat(), ...glyph(130, 10, 160, 60)])
    const sizes = [{ x: 4, y: 12, w: 122, h: 46 }, { x: 84, y: 4, w: 82, h: 62 }]
    assert.deepEqual(mergeRowOverlaps(mixed, W, sizes), sizes)
  })
  it("겹친 구간에 칸 경계 세로 괘선이 지나면 이웃 칸 글이라 합치지 않는다", () => {
    // 글자 10~40, 50~86 │ 94~130 — 괘선 x 89~91 이 쪽 높이를 다 지난다
    const cells = [...glyph(10, 20, 40, 50), ...glyph(50, 20, 86, 50), ...glyph(94, 20, 130, 50)]
    const boxes = [{ x: 4, y: 12, w: 100, h: 46 }, { x: 76, y: 12, w: 60, h: 46 }]
    assert.deepEqual(mergeRowOverlaps(page([...cells, [89, 0, 92, H]]), W, boxes), boxes)
    // 괘선이 없으면 같은 상자가 합쳐진다
    assert.deepEqual(mergeRowOverlaps(page(cells), W, boxes), [{ x: 4, y: 12, w: 132, h: 46 }])
    // 왼쪽 상자가 괘선을 넘어 이웃 칸 첫 글자를 물었다 — 겹친 구간(94~112)은 괘선 오른쪽이다
    const across = [{ x: 4, y: 12, w: 108, h: 46 }, { x: 92, y: 12, w: 44, h: 46 }]
    assert.deepEqual(mergeRowOverlaps(page([...cells, [89, 0, 92, H]]), W, across), across)
    assert.deepEqual(mergeRowOverlaps(page(cells), W, across), [{ x: 4, y: 12, w: 132, h: 46 }])
  })
})

describe("합친 상자는 읽어 보고 받는다", () => {
  const left = { x: 4, y: 12, w: 122, h: 46 }, right = { x: 84, y: 12, w: 82, h: 46 }, speck = { x: 0, y: 0, w: 8, h: 8 }
  const union = { x: 4, y: 12, w: 162, h: 46 }
  type Read = [text: string, confidence: number]
  /** 인식기 대신 상자 폭마다 정해 둔 글·신뢰도를 돌려주는 엔진 (122 = 왼쪽, 82 = 오른쪽, 162 = 합친 상자) */
  const confirm = (reads: Record<number, Read>, boxes = [left, speck, right]) => {
    const engine = Object.create(OcrEngine.prototype)
    engine.recognizeJobs = async (_: Uint8Array, __: number, jobs: Array<{ box: { w: number } }>) =>
      jobs.map(j => (reads[j.box.w] ? { text: reads[j.box.w][0], confidence: reads[j.box.w][1], steps: [], stepPx: 1 } : null))
    const rgba = page(glyphs().flat())
    return engine.confirmRowMerges(rgba, W, boxes, mergeRowOverlaps(rgba, W, boxes), DEFAULT_OCR_TUNING)
  }
  it("mergedParts 는 합친 상자마다 원 상자를 검출 순서로 준다", () => {
    const boxes = [right, speck, left], merged = mergeRowOverlaps(page(glyphs().flat()), W, boxes)
    assert.deepEqual([...mergedParts(boxes, merged)], [[union, [right, left]]])
    assert.equal(mergedParts(boxes, boxes).size, 0)
    // 다른 합친 상자 안에 포개진 원 상자도 합친 상자 하나에만 든다
    const big = { x: 0, y: 0, w: 190, h: 70 }
    assert.deepEqual([...mergedParts([right, left, speck], [big, union])], [[big, [right, left, speck]], [union, []]])
  })
  it("합친 줄이 원 상자 어느 것보다 또렷이 읽히면 합친 상자로 읽는다", async () => {
    // 반쪽 글자를 다른 글자로 읽은 두 상자 — 합친 줄은 원 상자 글과 다르지만 가장 또렷하다
    assert.deepEqual(await confirm({ 122: ["함평록", 0.79], 82: ["경축제 관광재단", 0.92], 162: ["함평축제 관광재단", 0.99] }), [union, speck])
    // 원 상자가 이음매 밖 글자까지 틀리게 읽었어도("AI" → "A") 합친 줄이 가장 또렷하면 받는다
    assert.deepEqual(await confirm({ 122: ["“A를ㅎ", 0.79], 82: ["공부하고 도전하는", 0.98], 162: ["“AI를 공부하고 도전하는", 0.997] }), [union, speck])
    // 가장 또렷한 원 상자에 못 미치면 되돌린다
    assert.deepEqual(await confirm({ 122: ["“A를ㅎ", 0.79], 82: ["공부하고 도전하는", 0.98], 162: ["“AI를 공부하고 도전하는", 0.97] }), [left, right, speck])
  })
  it("원 상자 글을 이음매 글자만 빼고 그대로 담으면 가장 흐린 원 상자보다 또렷하기만 해도 받는다", async () => {
    // 오른쪽 상자는 따로도 또렷하다(0.99) — 합친 줄(0.98)이 왼쪽 끝의 조각 글자 "고" 만 지웠다
    assert.deepEqual(await confirm({ 122: ["02-01 고", 0.91], 82: ["교통수단별", 0.99], 162: ["02-01 교통수단별", 0.98] }), [union, speck])
    // 가장 흐린 원 상자보다도 흐리면 되돌린다
    assert.deepEqual(await confirm({ 122: ["02-01 고", 0.91], 82: ["교통수단별", 0.99], 162: ["02-01 교통수단별", 0.9] }), [left, right, speck])
  })
  it("따로 읽어 멀쩡한 두 줄은 원 상자로 되돌린다", async () => {
    // 합친 줄이 이음매 밖 글자를 바꿔 읽고(Ⅱ → ||) 또렷하지도 않다
    assert.deepEqual(await confirm({ 122: ["[표 Ⅱ-19] 현황", 0.93], 82: ["64", 0.62], 162: ["[표 ||-19] 현황64", 0.71] }), [left, right, speck])
    // 원 상자 글을 그대로 담아도 가장 또렷한 쪽·가장 흐린 쪽 어느 것보다도 흐리면 되돌린다(글자 크기가 다른 두 줄)
    assert.deepEqual(await confirm({ 122: ["PDF", 0.998], 82: ["스캔·도장", 0.993], 162: ["PDF스캔·도장", 0.984] }), [left, right, speck])
    // 맨 오른쪽 상자 글의 뒤 절반이 달라져도 되돌린다
    assert.deepEqual(await confirm({ 122: ["가나다", 0.9], 82: ["라마바사", 0.9], 162: ["가나다라마비서", 0.99] }), [left, right, speck])
    // 안 읽힌 원 상자는 견줌에서 뺀다 — 읽힌 쪽(0.95)보다 흐린 합친 줄을 받지 않는다
    assert.deepEqual(await confirm({ 122: ["가나다", 0.95], 162: ["가나다ㅁ", 0.4] }), [left, right, speck])
    // 합친 줄이 이음매에서 먼 글자를 잃으면 신뢰도가 높아도 되돌린다("홀수형" + "(Odd…" → "수_(Odd…")
    assert.deepEqual(await confirm({ 122: ["홀수형", 0.9], 82: ["(Odd number type)", 0.93], 162: ["수(Odd number type)", 0.95] }), [left, right, speck])
    // 낱말 사이가 붙어 읽혀도 되돌린다("통 458-0622 가족상담 070-…" → "통458-0622가족상담070-…")
    assert.deepEqual(await confirm({ 122: ["공 통", 0.84], 82: ["통 458 가족상담 070", 0.97], 162: ["공 통458가족상담070", 0.99] }), [left, right, speck])
    // 합친 줄이 안 읽혀도 되돌린다
    assert.deepEqual(await confirm({ 122: ["가나", 0.6], 82: ["다라", 0.6] }), [left, right, speck])
  })
  it("합친 것이 없으면 인식기를 부르지 않는다", async () => {
    const apart = [{ x: 4, y: 12, w: 84, h: 46 }, { x: 84, y: 12, w: 82, h: 46 }]
    const engine = Object.create(OcrEngine.prototype)
    engine.recognizeJobs = async () => { throw new Error("부르면 안 된다") }
    const rgba = page(glyphs().flat())
    assert.deepEqual(await engine.confirmRowMerges(rgba, W, apart, mergeRowOverlaps(rgba, W, apart), DEFAULT_OCR_TUNING), apart)
  })
})
