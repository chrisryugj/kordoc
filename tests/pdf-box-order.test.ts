/** 한 칸 상자의 변: 제목 꼬리표의 짧은 변이 한 칸 상자가 되어 그 폭에 드는 짧은 줄만 먼저 나왔다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { OPS } from "../src/pdf/ops.js"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import { frameLayoutBoxes } from "../src/pdf/frame-cell-blocks.js"
import type { NormItem } from "../src/pdf/text-line.js"

const word = (text: string, x: number, y: number, w: number, fontSize = 14): NormItem =>
  ({ text, x, y, w, h: fontSize, fontSize, fontName: "F", isHidden: false })
const box = (x: number, y: number, w: number, h: number) => [[OPS.rectangle], [x, y, w, h]]
const rule = (x1: number, y1: number, x2: number, y2: number) => [[OPS.moveTo, OPS.lineTo], [x1, y1, x2, y2]]
const blocksOf = (items: NormItem[], paths: unknown[][]) => extractPageBlocksWithLines(items, 1, {
  fnArray: paths.flatMap(() => [OPS.constructPath, OPS.stroke]),
  argsArray: paths.flatMap(p => [p, []]),
}, 595, 842)
const texts = (items: NormItem[], paths: unknown[][]) =>
  blocksOf(items, paths).map(b => b.text ?? b.table!.cells.flat().map(c => c.text).join("|"))

/** 본문 석 줄 */
const body = (tag: string, y: number) => [0, 1, 2].map(k => word(`❍ ${tag} ${k + 1}번째 줄의 추진 내용`, 72, y - k * 20, 300))

describe("상자가 놓인 쪽의 읽는 순서", () => {
  it("한쪽 변이 짧은 선뿐인 칸은 상자가 아니다 (둥근 상자의 왼쪽 변과 제목 꼬리표의 오른쪽 변)", () => {
    const items = [word("기관 간 이관", 100, 654, 80, 12), word("Q 기관이 폐지되면 기록물은 어디로 이관해야 하는지 알려 주세요", 100, 620, 380, 12),
      word("☞", 100, 590, 12, 12), word("사무를 이어받는 기관으로 이관하는 것이 원칙입니다", 122, 590, 370, 12),
      word("② 사무를 넘겨받은 기관", 100, 560, 150, 12), word("이어받는 기관이 없으면 상급 기관의 기록관으로 이관합니다", 100, 530, 380, 12)]
    // 뒤의 두 선은 상자 오른쪽 아래의 장식이다. 선이 만나는 점이 넷은 되어야 격자를 찾는다
    const rules = [rule(85, 660, 496, 660), rule(85, 64, 468, 64), rule(85, 64, 85, 667), rule(275, 643, 275, 667), rule(519, 524, 539, 524), rule(539, 358, 539, 524)]
    const got = texts(items, rules)
    assert.ok(got.findIndex(t => t.startsWith("Q 기관이")) < got.findIndex(t => t.startsWith("☞")), JSON.stringify(got))
    // 같은 자리에서 오른쪽 변이 상자 높이의 절반을 넘으면 상자다
    const tall = texts(items, rules.map((r, k) => k === 3 ? rule(275, 300, 275, 667) : r))
    assert.ok(tall.findIndex(t => t.startsWith("☞")) < tall.findIndex(t => t.startsWith("Q 기관이")), JSON.stringify(tall))
  })

  it("그림자가 6pt 어긋나게 깔린 상자도 상자다", () => {
    // 격자 변은 상자 변과 그림자 변의 평균이라 어느 선에서도 3pt 떨어져 있다
    const [frame] = frameLayoutBoxes(blocksOf([word("추진 방향", 200, 222, 60), ...body("본문", 180)], [box(184, 217, 224, 24), box(190, 211, 224, 24)]))
    assert.ok(frame.width > 200, JSON.stringify(frame))
  })
})
