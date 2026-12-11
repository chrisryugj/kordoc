/** 열린 변 합성 — 끝점만 닿은 이웃 상자 세로변은 변을 닫지 않는다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { closeOpenTableEdges } from "../src/pdf/line-extract.js"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import type { LineSegment } from "../src/pdf/line-types.js"

const h = (y: number, x1: number, x2: number): LineSegment => ({ x1, y1: y, x2, y2: y, lineWidth: 0.5 })
const v = (x: number, y1: number, y2: number): LineSegment => ({ x1: x, y1, x2: x, y2, lineWidth: 0.5 })

describe("열린 변 합성", () => {
  // 왼쪽 행 머리 열이 바깥 세로선 없이 열린 서식 — 전폭 괘선(511·609·710·712)과 행 머리 열 경계 세로선(122)
  const body = [h(511, 59, 543), h(609, 59, 542), h(710, 59, 542), h(712, 59, 542), h(545, 122, 542), h(577, 122, 542)]
  const inner = [v(122, 511, 710), v(178, 511, 710)]
  it("같은 폭 상자가 위 끝에 붙어 그 세로변이 변 일부만 덮으면, 덮이지 않은 본문 띠의 열린 변을 닫는다", () => {
    // 서식 맨 위 접수번호 상자(712~734) — 같은 폭이라 괘선 묶음에 함께 들고, 세로변은 제 띠만 덮는다
    const box = [h(734, 59, 542), v(60, 713, 734), v(541, 713, 734)]
    const vs = [...inner, ...box.slice(1)]
    const synth = closeOpenTableEdges([...body, box[0]], vs, true).slice(vs.length)
    assert.ok(synth.some(l => Math.abs(l.x1 - 59) <= 1 && Math.min(l.y1, l.y2) <= 512 && Math.max(l.y1, l.y2) >= 709),
      `왼쪽 변(59)을 본문 띠에 합성해야 한다: ${JSON.stringify(synth)}`)
  })

  it("세로선이 묶음 높이를 다 덮으면 종전대로 닫힌 변이다", () => {
    const vs = [...inner, v(59, 511, 712), v(542, 511, 712)]
    assert.equal(closeOpenTableEdges(body, vs, true).length, vs.length)
  })

  it("위아래로 따로 닫힌 두 표 사이 띠는 닫지 않는다", () => {
    // 같은 폭 표 둘(100~160, 200~260) — 각자 바깥 세로선이 있고, 안쪽 세로선은 제 표 안에서 끝난다
    const hs = [h(100, 59, 542), h(130, 59, 542), h(160, 59, 542), h(200, 59, 542), h(230, 59, 542), h(260, 59, 542)]
    const vs = [v(59, 100, 160), v(542, 100, 160), v(300, 100, 160), v(59, 200, 260), v(542, 200, 260), v(300, 200, 260)]
    assert.equal(closeOpenTableEdges(hs, vs, true).length, vs.length)
  })

  it("머리 행만 양옆 세로선이 있는 같은 폭 표 둘이 위아래로 놓여도 두 표를 잇지 않는다", () => {
    // 표마다 머리 행(160~150, 260~250)만 양옆 세로선이 있다 — 안쪽 세로선이 머리 행 세로선과 겹쳐 그 변은 표 자기 변이다
    const hs = [h(100, 59, 542), h(130, 59, 542), h(150, 59, 542), h(160, 59, 542), h(200, 59, 542), h(230, 59, 542), h(250, 59, 542), h(260, 59, 542)]
    const vs = [v(59, 150, 160), v(542, 150, 160), v(59, 250, 260), v(542, 250, 260), v(300, 100, 160), v(300, 200, 260)]
    assert.equal(closeOpenTableEdges(hs, vs, true).length, vs.length)
  })

  it("머리 행 세로변이 본문 띠 사이에 끼어 있으면(위아래로 쌓인 표) 본문 띠를 따로 닫지 않는다", () => {
    // 본문 띠(78~114, 136~158)는 안쪽 세로선만, 그 사이 머리 행(114~136)만 양옆 세로선이 있다
    const hs = [h(78, 57, 453), h(114, 57, 453), h(136, 57, 453), h(158, 57, 453)]
    const vs = [v(57, 114, 136), v(453, 114, 136), v(200, 78, 114), v(200, 136, 158)]
    assert.equal(closeOpenTableEdges(hs, vs, true).length, vs.length)
  })

  it("위아래 두 닫힌 상자를 잇는 짧은 연결선 사이 틈은 닫지 않는다(조직도 부서 상자)", () => {
    // 부서 이름 상자(556~600)와 팀 상자(401~540) — 같은 폭이라 한 괘선 묶음이고, 가운데 연결선(539~556)이 두 상자 사이 틈을 잇는다
    const hs = [h(401, 59, 131), h(540, 59, 131), h(556, 59, 131), h(600, 59, 131)]
    const vs = [v(59, 401, 540), v(131, 401, 540), v(59, 555, 600), v(131, 555, 600), v(95, 539, 556)]
    assert.equal(closeOpenTableEdges(hs, vs, true).length, vs.length)
  })

  it("안쪽 세로선이 한 행(괘선 두 줄)뿐인 띠는 닫지 않는다 — 아래 다른 상자와 한 격자로 붙지 않게", () => {
    // 첨부서류 한 행(244~277)은 안쪽 세로선만 있고, 바로 아래 처리 절차 띠(223~238)는 양옆이 닫혀 있다
    const hs = [h(153, 44, 525), h(223, 44, 524), h(238, 44, 524), h(244, 44, 525), h(277, 44, 525), h(313, 43, 526)]
    const vs = [v(44, 223, 238), v(524, 223, 238), v(150, 244, 277), v(440, 244, 277)]
    assert.equal(closeOpenTableEdges(hs, vs, true).length, vs.length)
  })

  it("행 사이 괘선이 행 머리 열에서 끊겨 묶음에 안 들어도 두 행 띠면 닫는다", () => {
    // 제출서류·확인사항 두 행(141~365) — 행 사이 괘선(250)은 행 머리 열(58~120) 오른쪽부터. 위에 같은 폭 상자(119~134)가 붙어 있다
    const hs = [h(59, 58, 537), h(119, 58, 536), h(134, 58, 536), h(141, 58, 537), h(250, 120, 537), h(365, 58, 537)]
    const vs = [v(58, 119, 134), v(536, 119, 134), v(120, 141, 365), v(400, 141, 365)]
    const synth = closeOpenTableEdges(hs, vs, true).slice(vs.length)
    assert.ok(synth.some(l => Math.abs(l.x1 - 58) <= 1 && Math.min(l.y1, l.y2) <= 142 && Math.max(l.y1, l.y2) >= 364), JSON.stringify(synth))
  })

  it("fillPartialEdges 를 끄면 종전대로 변 일부만 덮여도 닫힌 변으로 본다", () => {
    const box = [h(734, 59, 542), v(60, 713, 734), v(541, 713, 734)]
    const vs = [...inner, ...box.slice(1)]
    assert.equal(closeOpenTableEdges([...body, box[0]], vs).length, vs.length)
  })
})

describe("열린 변 합성 — 돌려 세운 OCR 쪽", () => {
  // 서식 맨 위 접수번호 상자(712~734)와 행 머리 열이 열린 본문 표(511~710). 행 머리 "전에"는 왼쪽 열린 열에 있다
  const hs = [h(511, 59, 542), h(609, 59, 542), h(710, 59, 542), h(712, 59, 542), h(734, 59, 542), h(560, 122, 542), h(660, 122, 542)]
  const vs = [v(122, 511, 710), v(300, 511, 710), v(60, 712, 734), v(541, 712, 734), v(290, 712, 734)]
  const word = (text: string, x: number, y: number, fontName = "ocr") => ({ text, x, y, w: 8 * [...text].length, h: 8, fontSize: 8, fontName, isHidden: false })
  const items = [word("접수번호", 70, 720), word("신고일", 300, 720), word("전에", 80, 640), word("구분", 140, 680), word("세대주", 140, 630),
    word("주소", 140, 580), word("가", 320, 680), word("나", 320, 630), word("다", 320, 580), word("라", 140, 530), word("마", 320, 530)]
  const labelInTable = (unrotated: boolean) => {
    const blocks = extractPageBlocksWithLines(structuredClone(items), 1, { fnArray: [], argsArray: [] }, 595, 842,
      { horizontals: structuredClone(hs), verticals: structuredClone(vs), ...(unrotated ? { unrotated: true as const } : {}) })
    // 괘선 격자 칸(칸 bbox 있음)에 들었는가 — 격자 밖이면 글 정렬로 묶은 표나 문단이 된다
    return blocks.some(b => b.table?.cells.flat().some(c => c.text.includes("전에") && !!c.bbox))
  }
  it("돌리지 않은 쪽은 다른 상자 세로변 아래 열린 변을 닫아 행 머리를 표에 넣는다", () => {
    assert.equal(labelInTable(true), true)
  })
  it("기울기를 바로잡으며 돌린 쪽은 기존대로 둔다 — 세로선이 덜 잡혀 다른 표와 붙거나 표가 갈렸다", () => {
    assert.equal(labelInTable(false), false)
  })
  it("텍스트층은 OCR용 보정 표시가 있어도 원래 격자를 유지한다", () => {
    const read = (unrotated: boolean) => extractPageBlocksWithLines(
      items.map(i => ({ ...i, fontName: "F" })), 1, { fnArray: [], argsArray: [] }, 595, 842,
      { horizontals: structuredClone(hs), verticals: structuredClone(vs), ...(unrotated ? { unrotated: true as const } : {}) })
    const original = read(false)
    assert.ok(original.some(b => b.type === "table"))
    assert.ok(!original.some(b => b.table?.cells.flat().some(c => c.text.includes("전에") && !!c.bbox)))
    assert.deepEqual(read(true), original)
  })
})
