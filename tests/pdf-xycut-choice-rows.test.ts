/**
 * 시험지 보기 줄("① 2  ② 2√2      ③ 4")은 탭 자리 사이가 3em 을 넘어도 한 줄이다. 아래 줄 "④ … ⑤ …" 가 짧아 생긴 세로 빈틈으로
 * ③ 만 떼어 ④⑤ 뒤에 읽었다(수학 시험지 PDF)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { xyCutOrder } from "../src/pdf/xy-cut.js"
import type { NormItem } from "../src/pdf/text-line.js"

const item = (text: string, x: number, y: number, w: number, fs = 10): NormItem =>
  ({ text, x, y, w, h: fs, fontSize: fs, fontName: "F1", isHidden: false })
const order = (items: NormItem[]) => xyCutOrder(items, 15).flat().map(i => i.text)

describe("PDF XY-cut 보기 번호 줄", () => {
  it("머리 줄의 원 번호를 이어 받는 꼬리(③)는 같은 줄로 읽는다", () => {
    const rows = [
      item("문1）", 26, 756, 22), item("의 값은?", 70, 756, 44),
      item("①", 26, 741, 10), item("2", 40, 741, 6), item("②", 90, 741, 10), item("2√2", 104, 741, 35), item("③", 185, 741, 10), item("4", 197, 741, 6),
      item("④", 26, 726, 10), item("4√2", 40, 726, 30), item("⑤", 90, 726, 10), item("8", 104, 726, 20),
    ]
    const got = order(rows)
    assert.ok(got.indexOf("③") < got.indexOf("④"), got.join("|"))
  })

  it("이어 받지 않는 꼬리는 종전대로 가른다", () => {
    const rows = [
      item("문1）", 26, 756, 22), item("의 값은?", 70, 756, 44),
      item("①", 26, 741, 10), item("2", 40, 741, 6), item("②", 90, 741, 10), item("2√2", 104, 741, 35), item("⑤", 185, 741, 10), item("4", 197, 741, 6),
      item("④", 26, 726, 10), item("4√2", 40, 726, 30), item("③", 90, 726, 10), item("8", 104, 726, 20),
    ]
    const got = order(rows)
    assert.ok(got.indexOf("⑤") > got.indexOf("④"), got.join("|"))
  })
})
