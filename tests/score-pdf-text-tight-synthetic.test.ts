import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { mergeLineSimple } from "../src/pdf/text-line.js"
import type { TextItem } from "../src/pdf/line-types.js"
import { cellTextToString } from "../src/pdf/line-detector.js"

const item = (text: string, x: number, w: number, fx: number, fw: number, extra: Partial<TextItem> = {}): TextItem =>
  ({ text, x, y: 699, w, h: 10, fontSize: 10, fontName: "f", fx, fw, ...extra })

describe("mergeLineSimple: 틈이 좁은 합성 공백", () => {
  it("공백 글리프 없는 합성 공백이라도 반올림 전 틈이 공백 문턱 밑이면 붙인다 (돋움체 보도자료 머리 27.(목))", () => {
    // 산림청 보도자료 1쪽 실측: "목" 508.884+9.955, ")" 519.918 (틈 1.08pt = 0.11em), 엔진이 틈에 공백을 만들었다
    const line = [
      item("2026. 8. 27.(", 437, 72, 437.2, 71.6),
      item("목", 509, 10, 508.884205, 9.954605),
      item(")", 520, 5, 519.918225, 4.9773025, { hasSpaceBefore: true, syntheticSpace: true }),
    ]
    assert.equal(mergeLineSimple(line), "2026. 8. 27.(목)")
  })

  it("표 칸 글에서도 붙인다 (보도자료 머리 표 칸)", () => {
    const cell = [
      item("2026. 8. 27.(", 437, 72, 437.2, 71.6),
      item("목", 509, 10, 508.884205, 9.954605),
      item(")", 520, 5, 519.918225, 4.9773025, { hasSpaceBefore: true, syntheticSpace: true }),
    ]
    assert.equal(cellTextToString(cell), "2026. 8. 27.(목)")
  })

  it("쉼표 앞 합성 공백은 원문이 띄어 쓴 곳이 섞여 그대로 둔다", () => {
    const comma = [item("폴리플렉스", 100, 50, 100, 50), item(",", 151, 3, 151.1, 3, { hasSpaceBefore: true, syntheticSpace: true })]
    assert.equal(mergeLineSimple(comma), "폴리플렉스 ,")
  })

  it("공백 글리프가 있는 자리와 틈이 넓은 합성 공백은 그대로 띄운다", () => {
    const glyph = [item("가", 100, 10, 100, 10), item("나", 111, 10, 111.1, 10, { hasSpaceBefore: true, syntheticSpace: false })]
    assert.equal(mergeLineSimple(glyph), "가 나")
    const wide = [item("가", 100, 10, 100, 10), item("나", 113, 10, 112.5, 10, { hasSpaceBefore: true, syntheticSpace: true })]
    assert.equal(mergeLineSimple(wide), "가 나")
  })
})
