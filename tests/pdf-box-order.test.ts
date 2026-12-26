/**
 * 상자가 놓인 쪽의 읽는 순서: 번호 상자·나란한 상자 띠·상자 옆 단. 글 묶음이 상자 위에서 시작해 상자 밑까지 이어지면 상자 글이 본문보다 뒤에 나왔고,
 * 제목 꼬리표의 짧은 변이 한 칸 상자가 되어 짧은 줄만 먼저 나왔다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { OPS } from "../src/pdf/ops.js"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import { leftFirst, splitUnderBoxes } from "../src/pdf/box-order.js"
import { frameLayoutBoxes, recordFrameReadingUnit } from "../src/pdf/frame-cell-blocks.js"
import type { NormItem } from "../src/pdf/text-line.js"
import type { IRBlock } from "../src/types.js"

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
const lines = (tag: string) => [1, 2, 3].map(k => `❍ ${tag} ${k}번째 줄의 추진 내용`)

describe("상자가 놓인 쪽의 읽는 순서", () => {
  it("쪽 가운데 번호 상자는 그 오른쪽 제목 바로 앞에 온다", () => {
    // 제목이 상자 글보다 1pt 높고 제목과 그 밑의 본문이 한 묶음이라, 묶음 높이로만 차례를 정하면 번호가 쪽 끝으로 갔다
    const items = [...body("위쪽", 760), word("6", 82, 462, 10, 16), word("성과 관리 체계 강화", 120, 463, 170, 16), ...body("아래쪽", 436)]
    assert.deepEqual(texts(items, [box(72, 456, 30, 26)]), [...lines("위쪽"), "6", "성과 관리 체계 강화", ...lines("아래쪽")])
  })

  it("나란한 상자 셋은 높이가 2pt 달라도 왼쪽부터 읽고, 본문은 그 뒤에 온다", () => {
    const band = [word("사업 내용", 90, 700, 60, 13), word("2025년", 260, 702, 50, 15), word("2026년", 430, 702, 50, 15)]
    const boxes = [box(80, 694, 100, 26), box(240, 694, 100, 26), box(410, 694, 100, 26)]
    assert.deepEqual(texts([...band, ...body("본문", 672)], boxes), ["사업 내용", "2025년", "2026년", ...lines("본문")])
  })

  it("높이가 뚜렷하게 다른 두 상자는 오른쪽 것이 높으면 오른쪽부터 읽는다", () => {
    const items = [word("왼쪽 상자", 90, 660, 60), word("오른쪽 상자", 430, 702, 60), ...body("본문", 620)]
    assert.deepEqual(texts(items, [box(80, 652, 100, 30), box(410, 694, 100, 30)]).slice(0, 2), ["오른쪽 상자", "왼쪽 상자"])
  })

  it("왼쪽 단의 글상자 자리에서 오른쪽 단의 문제와 답지를 나누지 않는다", () => {
    const col = (x: number, y: number, head: string) =>
      [word(head, x, y, 180, 11), ...["①", "②", "③", "④", "⑤"].map((m, k) => word(`${m} ${head[0]}번 답지`, x + 12, y - 24 - k * 18, 150, 11))]
    const passage = Array.from({ length: 12 }, (_, k) => word(`지문 ${k + 1}번째 줄의 글이 이어진다`, 60, 716 - k * 18, 200, 11))
    const got = texts([word("[1~3] 다음 글을 읽고 답하시오.", 50, 764, 180, 11), ...passage,
      ...col(50, 470, "1. 윗글과 맞는 것은?"), ...col(310, 764, "2. 알맞은 것은?"), ...col(310, 560, "3. 옳지 않은 것은?")], [box(52, 508, 220, 222)])
    const at = got.indexOf("2. 알맞은 것은?")
    assert.deepEqual(got.slice(at + 1, at + 6), ["①", "②", "③", "④", "⑤"].map(m => `${m} 2번 답지`), JSON.stringify(got))
  })

  it("왼쪽 단의 위쪽 절반이 상자여도 왼쪽 단을 다 읽고 오른쪽 단을 읽는다", () => {
    const left = Array.from({ length: 14 }, (_, k) => word(`왼쪽 단의 글 ${k}`, 60, 340 - k * 20, 220, 11))
    const right = Array.from({ length: 32 }, (_, k) => word(`오른쪽 단의 글 ${k}`, 310, 727 - k * 20, 220, 11))
    const got = texts([word("상자 글", 70, 700, 100, 11), ...left, ...right], [box(60, 370, 220, 360)])
    assert.deepEqual(got.map(t => t.slice(0, 4)), ["상자 글", "왼쪽 단", "오른쪽 "], JSON.stringify(got))
  })

  it("목록 값과 메모가 한 단처럼 보여도 그 사이를 지나는 줄을 나누지 않는다", () => {
    const tasks = Array.from({ length: 12 }, (_, k) => word(`○ 할 일 ${k}`, 71, 700 - k * 30, 180))
    const values = Array.from({ length: 7 }, (_, k) => word(`: ’26. ${k + 1}.`, 340, 700 - k * 30, 170))
    const notes = Array.from({ length: 5 }, (_, k) => word(`메모 ${k}`, 340, 505 - k * 30, 170))
    const budget = [word("○ 사 업 비", 71, 340, 80), word(": 783백만 원(국비 300백만 원,", 160, 340, 185), word("도비 483백만 원)", 352, 340, 100)]
    const got = texts([word("추진 계획", 80, 740, 70), ...tasks, ...values, ...notes, ...budget], [box(71, 732, 100, 30)])
    assert.ok(got.includes("○ 사 업 비 : 783백만 원(국비 300백만 원, 도비 483백만 원)"), JSON.stringify(got))
  })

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

/** 글 한 덩이. 왼끝·위 변·오른끝·아래 변 */
const chunk = (text: string, left: number, top: number, right: number, bottom: number): IRBlock =>
  ({ type: "paragraph", text, bbox: { page: 1, x: left, y: bottom, width: right - left, height: top - bottom } })
/** 상자 글. 자리는 글이 아니라 상자의 네 변이다 */
const frame = (...at: Parameters<typeof chunk>): IRBlock[] => {
  const block = chunk(...at), sides = block.bbox!
  block.bbox = { page: 1, x: sides.x + 5, y: sides.y + 5, width: sides.width - 10, height: sides.height - 10 }
  recordFrameReadingUnit([block], sides)
  return [block]
}
const parts = (unit: IRBlock[], ...boxes: IRBlock[][]) => splitUnderBoxes(unit, boxes).map(p => p.map(b => b.text))

describe("글 묶음을 상자 자리에서 나누기", () => {
  const above = chunk("위쪽 본문", 72, 760, 372, 700), below = chunk("아래쪽 본문", 72, 440, 372, 380)

  it("상자 오른쪽에 나란한 제목부터 아래쪽이다", () => {
    assert.deepEqual(parts([above, chunk("제목", 120, 476, 290, 460), below], frame("6", 72, 482, 102, 456)), [["위쪽 본문"], ["제목", "아래쪽 본문"]])
  })

  it("상자 밑에서 상자와 가로로 겹치는 덩이부터 아래쪽이다", () => {
    assert.deepEqual(parts([above, below], frame("상자", 72, 600, 372, 500)), [["위쪽 본문"], ["아래쪽 본문"]])
    // 왼쪽 단의 상자는 오른쪽 단의 글을 나누지 않는다
    assert.deepEqual(parts([chunk("오른쪽 단 위", 400, 760, 540, 700), chunk("오른쪽 단 아래", 400, 440, 540, 380)], frame("상자", 72, 600, 372, 500)), [["오른쪽 단 위", "오른쪽 단 아래"]])
  })

  it("한 묶음에 상자가 둘이면 두 번 나눈다", () => {
    const unit = [above, chunk("둘째 제목", 120, 656, 290, 640), chunk("가운데 본문", 72, 620, 372, 560), chunk("셋째 제목", 120, 476, 290, 460), below]
    assert.deepEqual(parts(unit, frame("2", 72, 662, 102, 636), frame("3", 72, 482, 102, 456)), [["위쪽 본문"], ["둘째 제목", "가운데 본문"], ["셋째 제목", "아래쪽 본문"]])
  })

  it("뒤에 상자 위쪽 글이 남아 있으면 나누지 않는다 (왼쪽 단 끝 뒤에 오른쪽 단 첫 줄이 이어지는 시험지)", () => {
    const unit = [above, chunk("= 2 이다.", 72, 480, 130, 466), chunk("오른쪽 단 첫 줄", 400, 764, 540, 750)]
    assert.deepEqual(parts(unit, frame("보기", 72, 600, 372, 500)), [["위쪽 본문", "= 2 이다.", "오른쪽 단 첫 줄"]])
  })
})

describe("나란한 단위의 차례", () => {
  const sorted = (...units: IRBlock[][]) => {
    leftFirst(units, u => u[0].bbox!.y + u[0].bbox!.height)
    return units.map(u => u[0].text)
  }

  it("맨 위 높이 차가 글자 크기 차이만큼이면 왼쪽부터, 그보다 크면 위에서부터 읽는다", () => {
    const right = [chunk("오른쪽", 300, 700, 500, 600)]
    assert.deepEqual(sorted(right, [chunk("왼쪽", 72, 691, 280, 600)]), ["왼쪽", "오른쪽"])
    assert.deepEqual(sorted(right, [chunk("왼쪽", 72, 688, 280, 600)]), ["오른쪽", "왼쪽"])
  })

  it("가로로 겹치는 단위는 차례를 바꾸지 않는다", () => {
    assert.deepEqual(sorted([chunk("위", 200, 700, 500, 600)], [chunk("아래", 72, 695, 280, 590)]), ["위", "아래"])
  })
})
