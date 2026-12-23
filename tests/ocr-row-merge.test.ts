import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { mergeRowOverlaps } from "../src/ocr/row-merge.js"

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
