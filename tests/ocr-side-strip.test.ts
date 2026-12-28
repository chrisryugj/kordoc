/** 쪽 바깥 띠의 색인 탭을 본문에서 떼어 쪽 끝 문단으로 (src/ocr/side-strip.ts) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { ocrItemsToBlocks } from "../src/ocr/pdf-ocr.js"
import type { OcrItem } from "../src/ocr/engine-params.js"
import { sideStrips } from "../src/ocr/side-strip.js"

const W = 1786, H = 2526, SCALE = 3
const line = (text: string, x: number, y: number, w: number, h = 40): OcrItem => ({ text, x, y, w, h, confidence: 0.95 })
const body = [300, 520, 740, 960, 1180, 1400, 1620, 1840, 2060].map((y, i) => line(`제${i + 1}조에 따라 병원은 조합원의 근로 조건을 성실하게 지켜야 한다.`, 220, y, 1200))
const tabs = ["총칙", "조합 활동", "단체 교섭", "인사", "임금", "부칙"].map((t, i) => line(t, 1680, 310 + i * 330, 80, 30))

describe("색인 탭", () => {
  it("본문 문단에 섞이지 않고 쪽 끝 문단 하나로 나온다", () => {
    const blocks = ocrItemsToBlocks([...body, ...tabs], 1, W / SCALE, H / SCALE, SCALE)
    assert.equal(blocks.at(-1)?.text, "총칙 · 조합 활동 · 단체 교섭 · 인사 · 임금 · 부칙")
    assert.ok(blocks.slice(0, -1).every(b => b.type !== "table" && !/총칙|부칙|단체 교섭/.test(b.text ?? "")))
  })
  it("숫자 열, 짧은 띠, 글이 적은 쪽, 본문 줄이 닿는 띠, 표 괘선이 건너온 띠는 떼지 않는다", () => {
    const none = (items: OcrItem[], rules?: Parameters<typeof sideStrips>[3]) => assert.deepEqual(sideStrips(items, W, H, rules, SCALE), [])
    none([...body, ...tabs.map((t, i) => ({ ...t, text: String(i * 5) }))])
    none([...body, ...tabs.map((t, i) => ({ ...t, y: 300 + i * 60 }))])
    none([...body.slice(0, 2), ...tabs])
    none([...body, line("오른쪽 끝까지 닿는 긴 본문 줄이 하나 있다", 220, 2200, 1500), ...tabs])
    none([...body, ...tabs], [{ x1: 70, y1: 500, x2: 580, y2: 500, lineWidth: 1 }])
    assert.equal(sideStrips([...body, ...tabs], W, H, [], SCALE).length, 1)
  })
  it("눕힌 장식 글씨를 숫자로 잘못 읽은 띠는 짧아도 뗀다: 확신이 낮다", () => {
    const vague = ["10", "요", "10", "므"].map((t, i) => ({ ...line(t, 1675, 820 + i * 90, 30, 24), confidence: 0.74 }))
    assert.deepEqual(sideStrips([...body, ...vague], W, H, [], SCALE), [vague])
    assert.deepEqual(sideStrips([...body, ...vague.map(v => ({ ...v, confidence: 0.97 }))], W, H, [], SCALE), [])
  })
})
