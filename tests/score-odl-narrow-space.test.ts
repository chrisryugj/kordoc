/** 폭이 거의 없는 공백 글리프 뒤 낱말 틈 — 반올림 좌표뿐인 PDF 의 양끝 맞춘 빽빽한 줄 (ODL 010·011·042) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { normalizeItems, mergeLineSimple, type PdfTextItem } from "../src/pdf/text-line.js"

const ti = (str: string, x: number, y: number, width: number, size: number): PdfTextItem =>
  ({ str, transform: [size, 0, 0, size, x, y], width, height: size })

/** 한컴 외 PDF 는 반올림 좌표만 쓴다(parser preciseGaps) */
const coarse = (raw: PdfTextItem[]) => {
  const items = normalizeItems(raw)
  for (const it of items) { delete it.fx; delete it.fw }
  return mergeLineSimple(items)
}

describe("좁은 공백 글리프 낱말 경계", () => {
  it("공백 0.1pt + 틈 0.9pt(0.1em)는 낱말 사이다 — \"importance of men\" (ODL 042 실측)", () => {
    assert.equal(coarse([ti("importance", 70.87, 701, 58.84, 10), ti(" ", 129.71, 701, 0.1, 10), ti("of", 130.72, 701, 9.66, 10),
      ti(" ", 140.38, 701, 0.1, 10), ti("men", 141.39, 701, 23.44, 10)]), "importance of men")
  })

  it("11pt 줄 틈 0.98pt 도 — \"cultural coincidence,\" (ODL 011 실측)", () => {
    assert.equal(coarse([ti("cultural", 90.65, 330, 32.74, 11), ti(" ", 123.39, 330, 0.09, 11), ti("coincidence,", 124.36, 330, 53.31, 11)]), "cultural coincidence,")
  })

  it("수식 글자 사이 공백(0.06pt + 틈 0.33pt)은 낱말 경계가 아니다 — \"N\" \"LL\" (ODL 030)", () => {
    assert.equal(coarse([ti("N", 180.5, 232, 7.67, 10), ti(" ", 188.17, 232, 0.06, 10), ti("LL", 188.56, 232, 8.27, 10)]), "NLL")
  })

  it("공백 글리프가 다음 글자를 덮으면 낱말 경계가 아니다", () => {
    assert.equal(coarse([ti("ab", 100, 300, 10, 10), ti(" ", 110.2, 300, 0.1, 10), ti("cd", 110.25, 300, 10, 10)]), "abcd")
  })
})
