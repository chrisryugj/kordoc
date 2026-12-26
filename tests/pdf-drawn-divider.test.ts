/**
 * 쪽 가운데에 그은 단 구분선 (src/pdf/ruled-columns.ts drawnColumnDivider): 시험지는 두 단 사이에 세로선을 긋는다. 글과 상자의 배치만 보면
 * 왼쪽 지문이 상자에 든 쪽, 문항이 두셋뿐인 쪽, 두 단의 줄 높이가 같은 쪽에서 두 단을 오가며 읽었다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { OPS } from "../src/pdf/ops.js"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import { drawnColumnDivider, splitAtDivider } from "../src/pdf/ruled-columns.js"
import type { LineSegment } from "../src/pdf/line-types.js"
import type { NormItem } from "../src/pdf/text-line.js"

const W = 595, H = 842
const seg = (x1: number, y1: number, x2: number, y2: number): LineSegment => ({ x1, y1, x2, y2, lineWidth: 0.5 })
const at = (x: number, y: number, w = 180) => ({ x, y, w, h: 12 })
/** 두 단에 석 줄씩 */
const columns = [700, 500, 300].flatMap(y => [at(60, y), at(320, y - 7)])
const middle = seg(298, 80, 298, 760)
const found = (boxes = columns, verticals = [middle], horizontals: LineSegment[] = []) => drawnColumnDivider(horizontals, verticals, W, H, boxes)

describe("쪽 가운데에 그은 단 구분선", () => {
  it("양쪽에 글이 셋씩 있으면 단 구분선이다. 선 위의 머리글과 아래의 쪽 번호는 선을 가로질러도 된다", () => {
    assert.deepEqual(found(), { x: 298, top: 760, bottom: 80 })
    assert.ok(found([...columns, at(200, 790, 200), at(280, 40, 40)]))
  })

  it("쪽 높이의 절반이 안 되는 선(도표의 축)과 쪽 가장자리에 가까운 선은 아니다", () => {
    const short = [700, 600, 500].flatMap(y => [at(60, y), at(320, y - 7)])
    assert.equal(found(short, [seg(298, 380, 298, 760)]), null)
    assert.ok(found(short, [seg(298, 330, 298, 760)]))
    assert.equal(found([700, 500, 300].flatMap(y => [at(60, y, 100), at(200, y - 7)]), [seg(180, 80, 180, 760)]), null)
  })

  it("위아래 끝이 같은 세로선이 더 있으면 표의 열 선이다", () => {
    assert.equal(found(columns, [seg(50, 80, 50, 760), middle, seg(545, 80, 545, 760)]), null)
    assert.ok(found(columns, [seg(50, 500, 50, 760), middle]))
  })

  it("가로선이 가로지르거나 글이 선을 넘으면 아니다", () => {
    assert.equal(found(columns, [middle], [seg(50, 400, 545, 400)]), null)
    assert.ok(found(columns, [middle], [seg(50, 760, 545, 760), seg(50, 400, 290, 400)]))
    assert.equal(found([...columns, at(200, 400, 200)]), null)
  })

  it("선 끝 밖에도 두 단의 글이 석 줄 넘게 있으면 본문 가운데의 짧은 선이다", () => {
    const above = (ys: number[]) => ys.flatMap(y => [at(60, y), at(320, y)])
    assert.equal(found([...columns, ...above([770, 790, 810])]), null)
    assert.ok(found([...columns, ...above([770, 790])]))
    // 한쪽 단 위에만 있는 글은 머리글이다
    assert.ok(found([...columns, at(60, 770), at(60, 790), at(60, 810)]))
  })

  it("한쪽에 글이 둘뿐이면 아니다", () => {
    assert.equal(found(columns.slice(1)), null)
    assert.equal(found(columns.slice(0, 5)), null)
  })

  it("머리글, 왼쪽 단, 오른쪽 단, 꼬리글 차례로 나눈다", () => {
    const head = [at(200, 790, 90), at(302, 790, 90)], foot = [at(290, 40, 20)]
    const left = columns.filter(c => c.x < 298), right = columns.filter(c => c.x > 298)
    assert.deepEqual(splitAtDivider([...columns, ...foot, ...head], found()!), [head, left, right, foot])
  })
})

const word = (text: string, x: number, y: number, w: number, fontSize = 11): NormItem => ({ text, x, y, w, h: fontSize, fontSize, fontName: "F", isHidden: false })
const texts = (items: NormItem[], ...boxes: number[][]) => {
  const paths = [...boxes.map(b => [[OPS.rectangle], b]), [[OPS.moveTo, OPS.lineTo], [298, 80, 298, 760]]]
  return extractPageBlocksWithLines(items, 1, {
    fnArray: paths.flatMap(() => [OPS.constructPath, OPS.stroke]), argsArray: paths.flatMap(p => [p, []]),
  }, W, H).map(b => b.text ?? b.table!.cells.flat().map(c => c.text).join("|"))
}
/** 문항 하나: 물음과 답지 다섯 */
const question = (n: number, x: number, y: number) =>
  [word(`${n}. 윗글과 맞는 것은?`, x, y, 180), ...["①", "②", "③", "④", "⑤"].map((m, k) => word(`${m} ${n}번 답지`, x + 12, y - 24 - k * 18, 150))]
const answered = (n: number) => [`${n}. 윗글과 맞는 것은?`, ...["①", "②", "③", "④", "⑤"].map(m => `${m} ${n}번 답지`)]

describe("구분선이 있는 시험지 쪽의 읽는 순서", () => {
  it("왼쪽 단의 지문이 상자에 들어 있어도 왼쪽 단을 다 읽고 오른쪽 단을 읽는다", () => {
    const passage = Array.from({ length: 12 }, (_, k) => word(`지문 ${k + 1}번째 줄의 글이 이어진다`, 60, 716 - k * 18, 200))
    const got = texts([word("[1~3] 다음 글을 읽고 답하시오.", 50, 744, 180), ...passage, ...question(1, 50, 470), ...question(2, 310, 744), ...question(3, 310, 560)], [52, 508, 220, 222])
    assert.equal(got[0], "[1~3] 다음 글을 읽고 답하시오.")
    assert.deepEqual(got.slice(-18), [1, 2, 3].flatMap(answered), JSON.stringify(got))
  })

  it("문항이 적어 글만으로 단을 알 수 없는 쪽도 단마다 읽고, 가운데의 머리글은 한 줄로 둔다", () => {
    const got = texts([word("수학 영역(확", 200, 780, 96, 16), word("률과 통계)", 297, 780, 90, 16), ...question(27, 50, 740), ...question(28, 310, 740)])
    assert.deepEqual(got, ["수학 영역(확률과 통계)", ...answered(27), ...answered(28)])
  })

  it("줄 높이가 같은 두 단을 표로 묶지 않는다", () => {
    const got = texts([22, 23].flatMap((n, k) => question(n, 50, 740 - k * 160)).concat([24, 25].flatMap((n, k) => question(n, 310, 740 - k * 160))), [320, 300, 200, 60])
    assert.deepEqual(got.filter(t => t.includes("답지") || t.includes("윗글")), [22, 23, 24, 25].flatMap(answered), JSON.stringify(got))
  })

  it("구분선이 단보다 짧으면 선 밖의 문항을 머리글로 묶지 않는다", () => {
    const paths = [[[OPS.moveTo, OPS.lineTo], [298, 80, 298, 560]]]
    const got = extractPageBlocksWithLines([...question(1, 50, 740), ...question(2, 50, 500), ...question(3, 310, 740), ...question(4, 310, 500)], 1, {
      fnArray: paths.flatMap(() => [OPS.constructPath, OPS.stroke]), argsArray: paths.flatMap(p => [p, []]),
    }, W, H).map(b => b.text ?? "").join("\n")
    // 선 위의 1번과 3번을 머리글로 묶으면 3번의 답지가 2번 문항보다 먼저 나온다
    assert.ok(got.indexOf("2. 윗글과 맞는 것은?") < got.indexOf("① 3번 답지"), got)
  })

  it("왼쪽 단의 글이 구분선을 1pt 넘어도 왼쪽 단으로 읽는다", () => {
    // 단 구분선 판정은 선을 2pt 까지 넘는 글을 받는데, 단 순서를 정할 때는 선에 걸친 묶음으로 보아 오른쪽 단의 윗부분이 먼저 나왔다
    const q23 = question(23, 50, 580)
    q23[1] = word("① 23번 답지", 62, 556, 237) // 오른끝 299, 선은 x 298
    const got = texts([...question(22, 50, 740), ...q23, ...question(24, 310, 740), ...question(25, 310, 580)], [320, 300, 200, 60])
    assert.deepEqual(got.filter(t => t.includes("답지") || t.includes("윗글")), [22, 23, 24, 25].flatMap(answered), JSON.stringify(got))
  })

  it("상자가 있는 쪽에서도 선 위의 머리글을 먼저, 선 아래의 꼬리글을 맨 뒤에 읽는다", () => {
    // 머리글은 오른쪽 단 위에, 꼬리글은 왼쪽 단 아래에 있다. 단에 넣으면 머리글이 왼쪽 단 뒤로, 꼬리글이 오른쪽 단 앞으로 간다
    const got = texts([word("제2교시 수학 영역", 400, 790, 140, 14), ...question(1, 50, 740), ...question(2, 50, 560), ...question(3, 310, 740), ...question(4, 310, 560),
      word("이 문제지의 저작권은 가온교육원에 있습니다.", 50, 50, 230, 9)], [320, 300, 200, 60])
    assert.equal(got[0], "제2교시 수학 영역")
    assert.equal(got.at(-1), "이 문제지의 저작권은 가온교육원에 있습니다.")
    assert.deepEqual(got.filter(t => t.includes("답지") || t.includes("윗글")), [1, 2, 3, 4].flatMap(answered), JSON.stringify(got))
  })
})
