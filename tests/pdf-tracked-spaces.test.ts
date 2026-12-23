/** 자간을 줄인 줄의 공백 — 글자마다 따로 찍힌 한글이 같은 만큼 겹칠 때 그 겹침을 기준으로 낱말 사이 공백을 되살린다 (src/pdf/text-line.ts trackedSpaces) */

import { it } from "node:test"
import assert from "node:assert/strict"
import { mergeLineSimple, lineTracking, borrowedTracking } from "../src/pdf/text-line.js"
import { cellTextToString } from "../src/pdf/cell-text.js"
import { WrapLexicon } from "../src/pdf/line-wrap.js"

// 청년일자리 회복방안 각주 — 글자 폭 7.97, 글자 간격 6.12(겹침 1.85), "원"·"수" 사이만 7.68
const g = (text: string, fx: number, fw = 7.97) => ({ text, x: Math.round(fx), y: 534, w: Math.round(fw), h: 9, fontSize: 9, fontName: "F", fx, fw })

it("restores the word space hidden by condensed tracking (\"20만원 수준\")", () => {
  const line = [g("20", 348, 7.74), g("만", 354.72), g("원", 360.84), g("수", 368.52), g("준", 374.64), g(")", 380.88, 2.42),
    g("1", 460.2, 4.38), g("만", 463.56), g("원", 469.68), g("수", 477.36), g("준", 483.48)]
  assert.equal(mergeLineSimple(line as never), "20만원 수준)\t1만원 수준")
})

it("adds nothing without consistent overlap, and never after brackets or before digits", () => {
  const plain = [g("만", 100), g("원", 108), g("수", 118), g("준", 126)]
  assert.equal(mergeLineSimple(plain as never), "만원 수준")
  const line = [g("(", 335.52, 3.18), g("일", 337.8, 11.04), g("부", 345.6, 11.04), g("이", 356.16, 11.04), g("상", 363.96, 11.04), g("6", 372, 5)]
  assert.equal(mergeLineSimple(line.map(i => ({ ...i, fontSize: 11 })) as never).startsWith("(일부"), true)
})

it("measures a space hint against exact coordinates — a comma overprinted on the space glyph stays attached (\"55만원,\")", () => {
  const w = (text: string, fx: number, fw: number, hasSpaceBefore = false) => ({ text, x: Math.round(fx), y: 759, w: Math.round(fw), h: 13, fontSize: 13, fontName: "F", fx, fw, ...(hasSpaceBefore ? { hasSpaceBefore } : {}) })
  assert.equal(mergeLineSimple([w("55", 331.25, 14.13), w("만원", 345.44, 25.27), w(",", 370.65, 4.15, true)] as never), "55만원,")
  // 반올림 전 좌표가 없으면 종전대로 반올림 틈(1pt)으로 띄운다
  assert.equal(mergeLineSimple([{ text: "만원", x: 345, y: 759, w: 25, h: 13, fontSize: 13, fontName: "F" }, { text: ",", x: 371, y: 759, w: 4, h: 13, fontSize: 13, fontName: "F", hasSpaceBefore: true }] as never), "만원 ,")
})

it("a short cell line borrows the overlap measured on another line of the same font size (\"65세 이상\")", () => {
  // 노인일자리 보도자료 표 칸: 글자 폭 11.04·글자 간격 7.8(겹침 3.24), "세"·"이" 틈 0.6. 한글 이웃이 "이"·"상" 하나라 제 줄로는 기준이 안 선다
  const c = (text: string, fx: number, fw = 11.04) => ({ text, x: Math.round(fx), y: 500, w: Math.round(fw), h: 11, fontSize: 11, fontName: "F", fx, fw })
  const cell = [c("65", 100, 11.5), c("세", 110.2), c("이", 121.84), c("상", 129.64)]
  const box = { x1: 90, x2: 200 }
  assert.equal(cellTextToString(cell as never, { box }), "65세이상")
  // 같은 쪽 본문 줄에서 겹침 3.24 를 쟀다
  const body = ["참", "여", "노", "인"].map((t, k) => c(t, 300 + 7.8 * k))
  assert.deepEqual(lineTracking(body as never), { fontSize: 11, shift: body[1].fx - (body[0].fx + body[0].fw) })
  const lex = new WrapLexicon()
  const t = lineTracking(body as never)!
  lex.addTracking(t.fontSize, t.shift)
  assert.equal(cellTextToString(cell as never, { box, lex }), "65세 이상")
  // 글자 크기가 다르거나 겹침이 5% 넘게 다른 줄에서는 빌리지 않는다
  const other = new WrapLexicon()
  other.addTracking(11, -1.2)
  other.addTracking(14, -3.24)
  assert.equal(cellTextToString(cell as never, { box, lex: other }), "65세이상")
  // 자간을 안 줄인 칸(겹침 표본 없음)과 제 표본끼리 어긋난 줄은 빌리지 않는다
  const plain = [c("만", 100), c("원", 111.04), c("수", 122.5), c("준", 133.54)]
  assert.equal(borrowedTracking(plain as never, (fs, d) => lex.tracking(fs, d)), null)
  const uneven = [c("가", 100), c("나", 107.8), c("다", 117.5)]
  assert.equal(borrowedTracking(uneven as never, (fs, d) => lex.tracking(fs, d)), null)
})
