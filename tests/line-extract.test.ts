/**
 * closeOpenTableEdges (개방변 표 테두리 합성) 단위 테스트.
 *
 * 회귀: 끝점 정렬 그룹핑이 폭만 보고 y-간격 제약이 없어, 위아래로 쌓인 두 개방변 표를
 * yMin~yMax 관통 가상 수직테두리로 "용접"하고 사이 본문을 거대 병합셀로 흡수하던 자료손상.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { PageArtwork } from "../src/ocr/page-artwork.js"
import { closeOpenTableEdges, extractLines, preprocessLines } from "../src/pdf/line-detector.js"
import type { LineSegment } from "../src/pdf/line-detector.js"
import { OPS } from "../src/pdf/ops.js"

const h = (y: number): LineSegment => ({ x1: 100, y1: y, x2: 500, y2: y, lineWidth: 0.5 })
const v = (x: number, y1: number, y2: number): LineSegment => ({ x1: x, y1, x2: x, y2, lineWidth: 0.5 })

describe("extractLines — 같은 색 채움에 가려진 괘선", () => {
  function drawing() {
    const ops: number[] = [], args: unknown[][] = []
    function fill(...boxes: number[][]) {
      ops.push(OPS.constructPath, OPS.fill)
      args.push([boxes.map(() => OPS.rectangle), boxes.flat()], [])
    }
    return { ops, args, fill }
  }

  it("기운 칸은 복원하고 같은 색 글자 윤곽에 나란한 획은 보정한 채 둔다", () => {
    for (const neighbor of ["없음", "앞", "뒤", "다른 색", "멀리", "수평"]) {
      const rise = neighbor === "수평" ? 0 : 1
      const art = new PageArtwork(64, 64)
      const draw = (points: number[], shade = 204) => {
        const path = [OPS.moveTo, ...new Array(points.length / 2 - 1).fill(OPS.lineTo), OPS.closePath]
        return extractLines([OPS.setFillRGBColor, OPS.constructPath, OPS.fill],
          [[shade, shade, shade], [path, points], []], art.fill)
      }
      const outline = () => {
        const y = neighbor === "멀리" ? 46 : 33
        draw([16, y, 40, y, 40, y + 4, 20, y + 4, 20, y + 12, 16, y + 12], neighbor === "다른 색" ? 180 : 204)
      }
      if (neighbor === "앞") outline()
      const { fillRects } = draw([16, 24, 40, 24 + rise, 40, 30 + rise, 16, 30])
      if (neighbor !== "없음" && neighbor !== "앞") outline()
      assert.equal(fillRects.length, 1) // 표 추출에는 기존 기울기 허용 오차를 쓴다.
      assert.ok(art.prepare([]))
      const data = new Uint8Array(64 * 64 * 4).fill(255)
      const out = data.slice()
      for (let x = 16; x < 40; x++) {
        const top = 34 - (x >= 28 ? rise : 0)
        for (let y = top; y < top + 6; y++) data.set([204, 204, 204], (y * 64 + x) * 4)
      }
      art.keepShading(data, out, 64, 64)
      if (neighbor === "앞" || neighbor === "뒤") assert.ok(out.every(v => v === 255), neighbor)
      else assert.deepEqual(out, data, neighbor)
    }
  })

  it("작은 사각형이 많은 그림에서 매번 앞의 모든 사각형을 읽지 않는다", () => {
    const { ops, args, fill } = drawing()
    const count = 2048
    for (let i = 0; i < count; i++) fill([(i % 64) * 9, Math.floor(i / 64) * 9, 5, 5])
    // 벽시계 대신 채움 좌표를 읽은 횟수를 센다. 이전 전수 비교는 x1만 400만 번 넘게 읽었다.
    let reads = 0
    const { fillRects } = extractLines(ops, args, r => {
      assert.ok(!Array.isArray(r))
      const x = r.x1
      Object.defineProperty(r, "x1", { get() { reads++; return x } })
    })
    assert.equal(fillRects.length, count)
    assert.ok(reads < count * 256, `왼쪽 좌표를 ${reads}번 읽음`)
  })

  it("색과 그리기 순서, 0.5pt 경계와 넓은 채움을 구별한다", () => {
    const { ops, args, fill } = drawing()
    for (let i = 0; i < 300; i++) fill([i * 8, 400, 5, 5])
    fill([32.25, 32.25, 15.125, 8])
    fill([31.75, 31.75, 16.125, 1]) // 양끝이 허용 오차에 걸림
    fill([31.625, 33, 16, 1]) // 왼쪽이 오차 밖
    fill([100, 40, 32, 10], [101, 44, 25, 1]) // 같은 경로끼리는 가리지 않음
    fill([101, 47, 25, 1])
    fill([5000, 100, -10000, 20])
    fill([-34, 106, 22, 1])
    fill([-64, 140, 23, 600])
    fill([-60, 200, 18, 1])
    ops.push(OPS.setFillRGBColor)
    args.push([0, 0, 180])
    fill([32, 37, 15, 1]) // 다른 색
    const { horizontals } = extractLines(ops, args)
    const rules = horizontals.filter(l => l.y1 % 1 === 0.5).map(l => [l.x1, l.y1, l.x2])
    assert.deepEqual(rules, [[31.625, 33.5, 47.625], [101, 44.5, 126], [32, 37.5, 47]])
  })

  it("먼저 칠한 배경 뒤에 쌓인 사각형과 두 축 모두 긴 채움을 찾는다", () => {
    const { ops, args, fill } = drawing()
    fill([0, 0, 800, 600])
    for (let i = 0; i < 300; i++) fill([i, 100, 12, 8])
    fill([780, 100, 20.5, 8])
    fill([785, 101, 16, 1]) // 첫 배경 밖으로 1pt 나와도 직전 채움에 가려짐
    fill([-32.25, -40, 26, 7.5])
    fill([-32, -32, 21, 0.25]) // 왼쪽 아래는 경계에 있지만 윗변은 허용 오차 밖
    fill([-32, -33, 21, 1]) // 윗변이 정확히 경계
    fill([100, 101, 15, 1])
    fill([-1e9, -1e9, 2e9, 2e9])
    fill([-99, -200, 100, 1])
    const { horizontals } = extractLines(ops, args)
    const lines = horizontals.filter(l => l.y1 % 1 !== 0).map(l => [l.x1, l.y1, l.x2])
    assert.deepEqual(lines, [[-32.25, -32.5, -6.25], [-32, -31.875, -11]])
  })
})

describe("closeOpenTableEdges — 상하 스택 표 용접 방지", () => {
  it("스택된 두 개방변 표를 사이 본문 관통 테두리로 용접하지 않는다", () => {
    // 표 A: y660/680/700, 표 B: y560/580/600 (둘 다 x100~500, 좌우 테두리 없음)
    // 사이 본문 프로즈: y600~660
    const horizontals = [h(560), h(580), h(600), h(660), h(680), h(700)]
    const verticals = [v(300, 560, 600), v(300, 660, 700)]  // 각 표의 내부 수직선
    const result = closeOpenTableEdges(horizontals, verticals)
    const synth = result.filter(s => !verticals.includes(s))

    // 프로즈 간격(600~660)을 관통하는 합성 테두리가 없어야 한다 (용접 금지)
    const welds = synth.filter(s => s.y1 <= 600 && s.y2 >= 660)
    assert.equal(welds.length, 0, `표 사이를 용접하는 테두리 발생: ${JSON.stringify(welds)}`)
    // 각 표는 개별적으로 닫혀야 한다 (표당 좌우 2개 → 4개)
    assert.equal(synth.length, 4, `표별 좌우 테두리가 합성돼야 함: ${JSON.stringify(synth)}`)
    // 합성 테두리는 표 A(660~700) 또는 표 B(560~600) 한쪽에만 걸쳐야 함
    for (const s of synth) {
      const inB = s.y1 >= 560 - 1 && s.y2 <= 600 + 1
      const inA = s.y1 >= 660 - 1 && s.y2 <= 700 + 1
      assert.ok(inA || inB, `테두리가 한 표 안에 있어야 함: ${JSON.stringify(s)}`)
    }
  })

  it("연속 단일 개방변 표에는 y-간격 분할이 발동하지 않는다 (무회귀)", () => {
    // 균일 간격(20) 단일 표 — 분할 없이 표 전체를 닫는 좌우 테두리 2개
    const horizontals = [h(600), h(620), h(640), h(660)]
    const verticals = [v(300, 600, 660)]
    const result = closeOpenTableEdges(horizontals, verticals)
    const synth = result.filter(s => !verticals.includes(s))

    assert.equal(synth.length, 2, `단일 표는 좌우 테두리 2개: ${JSON.stringify(synth)}`)
    for (const s of synth) {
      assert.ok(s.y1 <= 601 && s.y2 >= 659, `테두리가 표 전체(600~660)를 닫아야 함: ${JSON.stringify(s)}`)
    }
  })

  it("한 행만 유난히 큰 간격은 분할하지 않는다 (한쪽 괘선 수 부족)", () => {
    // 3줄 + 큰 간격 + 1줄: 아래쪽이 최소 괘선 수(3) 미만이라 쪼개지 않음 → 단일 표 유지
    const horizontals = [h(600), h(620), h(640), h(760)]
    const verticals = [v(300, 600, 760)]
    const result = closeOpenTableEdges(horizontals, verticals)
    const synth = result.filter(s => !verticals.includes(s))
    // 분할되지 않고 전체 y범위(600~760)를 닫는 테두리
    const spanning = synth.filter(s => s.y1 <= 601 && s.y2 >= 759)
    assert.ok(spanning.length >= 1, `단일 표로 유지돼 전체를 닫아야 함: ${JSON.stringify(synth)}`)
  })

  it("병합 큰 행에 관통 수직선이 있으면 분할하지 않는다 (pline-1)", () => {
    // 위 3괘선 + 병합 큰 행(140~200, 60pt) + 아래 3괘선. 병합 셀 좌우 구분선이 밴드를
    // 관통하면 표 내부이므로 단일 표로 유지 — 정당한 개방변 표를 두 표로 절단하던 회귀 방지.
    const horizontals = [h(100), h(120), h(140), h(200), h(220), h(240)]
    const verticals = [v(300, 100, 240)]
    const result = closeOpenTableEdges(horizontals, verticals)
    const synth = result.filter(s => !verticals.includes(s))
    const spanning = synth.filter(s => s.y1 <= 101 && s.y2 >= 239)
    assert.ok(spanning.length >= 1, `병합 행 관통 수직선이 있으면 단일 표(y100~240): ${JSON.stringify(synth)}`)
  })

  it("표 밖 관통 수직선(여백선)은 별개 표 용접의 다리로 인정하지 않는다 (pline-2 국소화)", () => {
    // 표 A: y660/680/700, 표 B: y560/580/600 (x100~500). 무관한 좌측 여백선 v(40)이 프로즈
    // 간격(600~660)을 세로로 관통해도 표 x범위 밖이므로 #3 분할을 막지 않아야 한다.
    const horizontals = [h(560), h(580), h(600), h(660), h(680), h(700)]
    const verticals = [v(300, 560, 600), v(300, 660, 700), v(40, 540, 720)]
    const result = closeOpenTableEdges(horizontals, verticals)
    const synth = result.filter(s => !verticals.includes(s))
    const welds = synth.filter(s => s.y1 <= 600 && s.y2 >= 660)
    assert.equal(welds.length, 0, `표 밖 여백선이 별개 표를 용접하면 안 됨: ${JSON.stringify(welds)}`)
    assert.equal(synth.length, 4, `표별 좌우 테두리 4개 유지: ${JSON.stringify(synth)}`)
  })
})

describe("dropShadingStacks — 플러시 테두리 삼킴 방지 (리뷰 #12)", () => {
  const hl = (y: number, w: number): LineSegment => ({ x1: 100, y1: y, x2: 500, y2: y, lineWidth: w })

  it("스택과 x범위·근접이 동일해도 폭이 다른 말단 테두리는 살린다", () => {
    const stack: LineSegment[] = []
    for (let i = 0; i < 20; i++) stack.push(hl(101.5 + i * 0.5, 0.1))
    const lines = [hl(100, 0.75), ...stack, hl(112.5, 0.75)] // 패딩 0 글상자 상하변
    const { horizontals } = preprocessLines(lines, [])
    const ys = horizontals.map(l => l.y1)
    assert.ok(ys.includes(100), "상변 테두리가 스택과 함께 드랍됨")
    assert.ok(ys.includes(112.5), "하변 테두리가 스택과 함께 드랍됨")
    assert.ok(!ys.some(y => y > 101 && y < 112), "그라디언트 스택은 드랍돼야 함")
  })

  it("폭까지 같아도 내부 pitch보다 크게 벌어진 말단은 테두리로 살린다", () => {
    const stack: LineSegment[] = []
    for (let i = 0; i < 20; i++) stack.push(hl(101.5 + i * 0.5, 0.1))
    const lines = [hl(100, 0.1), ...stack] // 같은 0.1pt 폭, 1.5pt 간격(내부 0.5pt의 3배)
    const { horizontals } = preprocessLines(lines, [])
    assert.ok(horizontals.some(l => l.y1 === 100), "pitch-이질 말단이 드랍됨")
  })

  it("순수 스택(테두리 없음)은 기존대로 전부 드랍", () => {
    const stack: LineSegment[] = []
    for (let i = 0; i < 26; i++) stack.push(hl(200 + i * 0.5, 0.1))
    const { horizontals } = preprocessLines(stack, [])
    assert.equal(horizontals.length, 0)
  })

  it("동폭이어도 fromFill 스택 사이 stroke 테두리는 살린다 (pline-3)", () => {
    // 그라디언트 밴드를 fill rect 스택으로 그리면 fill 선분이 마지막 stroke 폭(0.75)을
    // 상속해 테두리와 동폭이 된다 — 폭 판별만으론 상하변을 못 살린다. fromFill 로 구분.
    const stack: LineSegment[] = []
    for (let i = 0; i < 20; i++) stack.push({ x1: 100, y1: 101.5 + i * 0.5, x2: 500, y2: 101.5 + i * 0.5, lineWidth: 0.75, fromFill: true })
    const top: LineSegment = { x1: 100, y1: 100.9, x2: 500, y2: 100.9, lineWidth: 0.75, fromFill: false }
    const bot: LineSegment = { x1: 100, y1: 112.1, x2: 500, y2: 112.1, lineWidth: 0.75, fromFill: false }
    const { horizontals } = preprocessLines([top, ...stack, bot], [])
    const ys = horizontals.map(l => l.y1)
    assert.ok(ys.includes(100.9), "상변 stroke 테두리 보존(동폭이어도 fromFill 구분)")
    assert.ok(ys.includes(112.1), "하변 stroke 테두리 보존")
    assert.ok(!ys.some(y => y > 101 && y < 112), "fill 스택은 드랍")
  })
})

describe("closeOpenTableEdges — 굵은 바깥 테두리로 쌓인 두 표 가르기", () => {
  // 표마다 위·머리 아래·바닥 괘선만 — 본문 행 간격(255)이 표 사이 간격(72)보다 커 중앙값으로는 못 가른다(1인당 지역내총생산 만원 / 달러)
  const hw = (y: number, lineWidth: number): LineSegment => ({ x1: 100, y1: y, x2: 500, y2: y, lineWidth })
  const verticals = [v(300, 75, 385), v(300, 457, 726)]

  it("다리 없는 띠의 위아래 선이 둘 다 굵으면 두 표로 닫는다", () => {
    const horizontals = [hw(75, 1.44), hw(368, 0.72), hw(385, 1.44), hw(457, 1.44), hw(712, 0.72), hw(726, 1.44)]
    const synth = closeOpenTableEdges(horizontals, verticals).filter(s => !verticals.includes(s))
    assert.equal(synth.filter(s => s.y1 <= 385 && s.y2 >= 457).length, 0, `표 사이를 잇는 테두리: ${JSON.stringify(synth)}`)
    assert.equal(synth.length, 4)
  })
  it("굵기가 같으면 종전대로 한 표 — 굵은 선 하나뿐인 띠도 가르지 않는다", () => {
    const same = [hw(75, 1), hw(368, 1), hw(385, 1), hw(457, 1), hw(712, 1), hw(726, 1)]
    assert.ok(closeOpenTableEdges(same, verticals).some(s => !verticals.includes(s) && s.y1 <= 76 && s.y2 >= 725))
    const one = [hw(75, 1.44), hw(368, 0.72), hw(385, 0.72), hw(457, 1.44), hw(712, 0.72), hw(726, 1.44)]
    assert.ok(closeOpenTableEdges(one, verticals).some(s => !verticals.includes(s) && s.y1 <= 76 && s.y2 >= 725))
    // 굵기가 들쭉날쭉한 스캔 서식 — 띠 아래쪽에 가는 안쪽 선이 없으면 표 한 벌이 아니다(개발행위 허가신청서 scan)
    const form = [hw(75, 1.44), hw(368, 1.44), hw(385, 1.44), hw(457, 1.44), hw(712, 0.72), hw(726, 1.44)]
    assert.ok(closeOpenTableEdges(form, verticals).some(s => !verticals.includes(s) && s.y1 <= 76 && s.y2 >= 725))
  })
  it("바깥 묶음이 가른 띠는 첫 열이 열린 안쪽 괘선 묶음도 넘지 않는다", () => {
    // 안쪽 행 괘선(x 120~)은 아래 표 몫이 두 줄뿐이라 제 간격으로는 못 가른다 — 그 묶음의 합성 변이 두 표를 이었다(고용 동향 교육·보건복지 표)
    const hi = (y: number, lineWidth: number): LineSegment => ({ x1: 120, y1: y, x2: 500, y2: y, lineWidth })
    const outer = [hw(75, 1.44), hw(158, 0.72), hw(194, 1.44), hw(316, 1.44), hw(416, 0.72), hw(449, 1.8)]
    const inner = [hi(125, 0.72), hi(141, 0.72), hi(333, 0.36), hi(350, 0.72), hi(366, 0.72), hi(383, 0.36), hi(400, 0.36)]
    const vs = [v(300, 75, 194), v(300, 316, 449)]
    const synth = closeOpenTableEdges([...outer, ...inner], vs).filter(s => !vs.includes(s))
    assert.equal(synth.filter(s => s.y1 <= 200 && s.y2 >= 310).length, 0, `표 사이를 잇는 테두리: ${JSON.stringify(synth)}`)
  })
})
