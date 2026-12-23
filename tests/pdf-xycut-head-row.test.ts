/**
 * 양끝에 벌려 쓴 머리 줄(왼쪽 기관 이름 · 오른쪽 과목 번호)은 두 단이 아니다 — 그 줄을 다 읽고 아래 글을 읽는다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { xyCutOrder } from "../src/pdf/xy-cut.js"
import type { NormItem } from "../src/pdf/text-line.js"

const item = (text: string, x: number, y: number, w: number, fs = 10): NormItem =>
  ({ text, x, y, w, h: fs, fontSize: fs, fontName: "F1", isHidden: false })
const order = (items: NormItem[]) => xyCutOrder(items, 15).flat().map(i => i.text)

describe("PDF XY-cut 양끝에 벌려 쓴 머리 줄", () => {
  it("오른쪽 끝 조각을 왼쪽 아래 제목보다 먼저 읽는다", () => {
    const got = order([
      item("MOHAVE COMMUNITY COLLEGE", 80, 752, 168, 14), item("BIO181", 497, 752, 43, 12),
      item("Cellular Replication", 244, 721, 124, 16),
    ])
    assert.deepEqual(got, ["MOHAVE COMMUNITY COLLEGE", "BIO181", "Cellular Replication"])
  })

  it("왼쪽 끝 조각뿐인 머리 줄도 줄을 먼저 읽는다", () => {
    const got = order([
      item("BIO181", 80, 752, 43, 12), item("MOHAVE COMMUNITY COLLEGE", 372, 752, 168, 14),
      item("Cellular Replication", 300, 721, 124, 16),
    ])
    assert.deepEqual(got, ["BIO181", "MOHAVE COMMUNITY COLLEGE", "Cellular Replication"])
  })

  it("양쪽에 아래 글이 있는 두 단은 종전대로 왼쪽 단부터 읽는다", () => {
    const got = order([
      item("Left head", 80, 752, 120), item("Right head", 372, 752, 120),
      item("Left body line", 80, 721, 160), item("Right body line", 372, 721, 160),
    ])
    assert.deepEqual(got, ["Left head", "Left body line", "Right head", "Right body line"])
  })

  it("윗줄이 문단 첫 줄이면(줄 사이 틈 없음) 떼지 않는다", () => {
    const got = order([
      item("Paragraph first line of the left column", 80, 752, 200), item("Note", 497, 752, 30),
      item("second line of the same paragraph", 80, 740, 190),
      item("third line of the same paragraph", 80, 728, 180),
    ])
    assert.equal(got[got.length - 1], "Note", got.join("|"))
  })
})
