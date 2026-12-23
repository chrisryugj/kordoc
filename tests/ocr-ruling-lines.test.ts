import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { detectRulingLines, rulingToPdfLines } from "../src/ocr/ruling-lines.js"

// ─── 합성 래스터 헬퍼 ─────────────────────────────────
// 흰 배경 RGBA 캔버스에 잉크(어두운 픽셀)를 그려 스캔 페이지를 흉내낸다.

function makeCanvas(w: number, h: number): Uint8Array {
  const rgba = new Uint8Array(w * h * 4)
  rgba.fill(255)
  return rgba
}

function ink(rgba: Uint8Array, w: number, x: number, y: number, v = 0) {
  const i = (y * w + x) * 4
  rgba[i] = v; rgba[i + 1] = v; rgba[i + 2] = v; rgba[i + 3] = 255
}

/** 수평선: (x1..x2, y), thickness px */
function drawHLine(rgba: Uint8Array, w: number, x1: number, x2: number, y: number, thick = 2) {
  for (let t = 0; t < thick; t++) for (let x = x1; x <= x2; x++) ink(rgba, w, x, y + t)
}

/** 수직선: (x, y1..y2), thickness px */
function drawVLine(rgba: Uint8Array, w: number, x: number, y1: number, y2: number, thick = 2) {
  for (let t = 0; t < thick; t++) for (let y = y1; y <= y2; y++) ink(rgba, w, x + t, y)
}

/** 채운 사각형 (제목 색상바 등) */
function drawFilledRect(rgba: Uint8Array, w: number, x1: number, y1: number, x2: number, y2: number) {
  for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) ink(rgba, w, x, y)
}

/** 글자 흉내 — 세로 30px 획들이 촘촘히 이어지는 텍스트 밴드 */
function drawTextBand(rgba: Uint8Array, w: number, x1: number, x2: number, yTop: number, glyphH = 30) {
  for (let x = x1; x <= x2; x++) {
    if (x % 8 < 5) for (let y = yTop; y < yTop + glyphH; y++) ink(rgba, w, x, y)
  }
}

const SCALE = 3 // OCR 렌더 스케일 (216dpi)

describe("detectRulingLines — 래스터 괘선 감지", () => {
  it("2×2 그리드의 수평 3·수직 3선을 좌표 오차 ±2px 내로 감지", () => {
    const w = 900, h = 600
    const rgba = makeCanvas(w, h)
    // 그리드: x 100..800, y 100..500, 중간 x=450, y=300
    drawHLine(rgba, w, 100, 800, 100)
    drawHLine(rgba, w, 100, 800, 300)
    drawHLine(rgba, w, 100, 800, 500)
    drawVLine(rgba, w, 100, 100, 500)
    drawVLine(rgba, w, 450, 100, 500)
    drawVLine(rgba, w, 800, 100, 500)

    const { horizontals, verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(horizontals.length, 3, "수평선 3개")
    assert.equal(verticals.length, 3, "수직선 3개")

    const hYs = horizontals.map(s => (s.y1 + s.y2) / 2).sort((a, b) => a - b)
    for (const [i, expect] of [100, 300, 500].entries()) {
      assert.ok(Math.abs(hYs[i] - expect) <= 2, `수평선 y=${expect} (실제 ${hYs[i]})`)
    }
    const vXs = verticals.map(s => (s.x1 + s.x2) / 2).sort((a, b) => a - b)
    for (const [i, expect] of [100, 450, 800].entries()) {
      assert.ok(Math.abs(vXs[i] - expect) <= 2, `수직선 x=${expect} (실제 ${vXs[i]})`)
    }
    // 스팬 확인 (병합셀 그리드 구성에 x/y 범위가 정확해야 함)
    for (const s of horizontals) {
      assert.ok(Math.abs(s.x1 - 100) <= 2 && Math.abs(s.x2 - 800) <= 2, "수평선 x 범위")
    }
  })

  it("채운 사각형(제목 색상바)은 선으로 오탐하지 않음", () => {
    const w = 900, h = 300
    const rgba = makeCanvas(w, h)
    drawFilledRect(rgba, w, 100, 50, 700, 110) // 두께 60px 색상바
    const { horizontals, verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(horizontals.length, 0, "색상바에서 수평선 미검출")
    assert.equal(verticals.length, 0, "색상바에서 수직선 미검출")
  })

  it("텍스트 밴드는 선으로 오탐하지 않음", () => {
    const w = 900, h = 300
    const rgba = makeCanvas(w, h)
    drawTextBand(rgba, w, 100, 800, 100)
    const { horizontals, verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(horizontals.length, 0, "텍스트에서 수평선 미검출")
    assert.equal(verticals.length, 0, "텍스트에서 수직선 미검출")
  })

  it("짧은 장식선(체크박스 등)은 무시", () => {
    const w = 900, h = 300
    const rgba = makeCanvas(w, h)
    // 15pt × scale3 = 45px 미만
    drawHLine(rgba, w, 100, 130, 100)
    drawVLine(rgba, w, 200, 100, 130)
    const { horizontals, verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(horizontals.length, 0)
    assert.equal(verticals.length, 0)
  })

  it("1~2px 끊김(스캔 노이즈)이 있어도 한 선으로 이어 감지", () => {
    const w = 900, h = 300
    const rgba = makeCanvas(w, h)
    drawHLine(rgba, w, 100, 400, 100)
    drawHLine(rgba, w, 403, 800, 100) // 2px 갭
    const { horizontals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(horizontals.length, 1, "갭 너머로 병합")
    assert.ok(Math.abs(horizontals[0].x1 - 100) <= 2 && Math.abs(horizontals[0].x2 - 800) <= 2)
  })

  it("굵은 제목 획(두께 8px·길이 90px)은 선으로 오탐하지 않음", () => {
    const w = 900, h = 300
    const rgba = makeCanvas(w, h)
    drawHLine(rgba, w, 100, 190, 100, 8) // 대형 볼드 글리프 가로획
    drawVLine(rgba, w, 400, 80, 170, 8) // 대형 볼드 글리프 세로획
    const { horizontals, verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(horizontals.length, 0, "굵은 가로획 미검출")
    assert.equal(verticals.length, 0, "굵은 세로획 미검출")
  })

  it("색상바 안 흰 글자 틈새(잉크 포위 슬리버)는 선으로 오탐하지 않음", () => {
    const w = 900, h = 300
    // 남색 바(80..760 × 50..170) 위에 흰 세로 획들 — 붙임 박스 흉내
    const rgba = makeCanvas(w, h)
    drawFilledRect(rgba, w, 80, 50, 760, 170)
    for (let gx = 120; gx <= 720; gx += 40) {
      for (let y = 60; y <= 160; y++) for (let t = 0; t < 20; t++) ink(rgba, w, gx + t, y, 255)
    }
    const { verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(verticals.length, 0, "색상바 틈새 세로 슬리버 미검출")
  })

  it("두 픽셀로 번진 가는 괘선(휘도 200)도 선으로 감지", () => {
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    for (let y = 50; y <= 350; y++) { ink(rgba, w, 450, y, 200); ink(rgba, w, 451, y, 200) }
    const { verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(verticals.length, 1)
  })

  it("옅은 셀 배경 음영(회색 220)은 잉크로 취급하지 않음", () => {
    const w = 900, h = 300
    const rgba = makeCanvas(w, h)
    for (let y = 80; y <= 200; y++) for (let x = 100; x <= 800; x++) ink(rgba, w, x, y, 220)
    const { horizontals, verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(horizontals.length, 0)
    assert.equal(verticals.length, 0)
  })

  it("20% 회색 머리 띠(휘도 204) 안 진한 1px 세로선과 띠에 붙은 테두리를 감지", () => {
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    for (let y = 50; y <= 200; y++) for (let x = 100; x <= 800; x++) ink(rgba, w, x, y, 204)
    drawVLine(rgba, w, 96, 50, 350, 4)
    drawVLine(rgba, w, 801, 50, 350, 4)
    for (const x of [300, 500]) for (let y = 50; y <= 350; y++) ink(rgba, w, x, y, 80)
    const { verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.deepEqual(verticals.filter(v => v.y1 <= 52 && v.y2 >= 348).map(v => Math.round(v.x1)).sort((a, b) => a - b), [98, 300, 500, 803])
  })
  it("윤곽선이 모서리에서 끝나는 외톨이 회색 상자(표지 상자·그림 입체 틀)는 지우지 않아 윤곽이 괘선이 되지 않음", () => {
    const w = 600, h = 400
    const rgba = makeCanvas(w, h)
    for (let y = 100; y <= 300; y++) for (let x = 100; x <= 400; x++) ink(rgba, w, x, y, 204)
    drawVLine(rgba, w, 98, 98, 302)
    drawVLine(rgba, w, 401, 98, 302)
    drawHLine(rgba, w, 98, 402, 98)
    drawHLine(rgba, w, 98, 402, 301)
    const { verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.deepEqual(verticals.filter(v => v.y2 - v.y1 > 100), [])
  })
})

/** 점선 수평선: 점 dot px·간격 gap px, 두께 thick px */
function drawDottedH(rgba: Uint8Array, w: number, x1: number, x2: number, y: number, dot: number, gap: number, thick = 2) {
  for (let x = x1; x <= x2; x += dot + gap) for (let d = 0; d < dot && x + d <= x2; d++) for (let t = 0; t < thick; t++) ink(rgba, w, x + d, y + t)
}

/** 채운 사각형 (휘도 v) */
function fillRect(rgba: Uint8Array, w: number, x1: number, y1: number, x2: number, y2: number, v: number) {
  for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) ink(rgba, w, x, y, v)
}

describe("detectRulingLines — 점선 괘선", () => {
  // 텍스트층은 대시 패턴을 무시해 점선 괘선도 실선으로 받는다 — 래스터는 점 사이 3px 간격에서 끊겨
  // 점선으로 행을 가른 표가 한 행으로 뭉쳤다(changwon-plan2026 정원표). 목차 리더 점은 괘선이 아니다
  it("세로 괘선 사이의 점선 행 구분선(점 3px·간격 3px)을 한 선으로 감지", () => {
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    drawVLine(rgba, w, 100, 50, 350)
    drawVLine(rgba, w, 800, 50, 350)
    drawDottedH(rgba, w, 102, 798, 200, 3, 3)
    const { horizontals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(horizontals.length, 1)
    assert.ok(Math.abs(horizontals[0].x1 - 102) <= 3 && Math.abs(horizontals[0].x2 - 798) <= 3)
  })

  it("목차 리더 점(주기 9px — 점 3px·간격 6px)은 세로 괘선에 닿아도 선이 아님", () => {
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    drawVLine(rgba, w, 100, 50, 350)
    drawDottedH(rgba, w, 102, 798, 200, 3, 6)
    assert.equal(detectRulingLines(rgba, w, h, SCALE).horizontals.length, 0)
  })

  it("세로 괘선 하나에만 닿는 점선(칸 오른쪽에 붙인 숫자 줄의 획)은 버린다", () => {
    // 관보 계속비: "333,500,000" 의 둥근 획 위·아래가 점선 꼴로 잡혀 칸 오른쪽 세로선에만 닿았다
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    drawVLine(rgba, w, 100, 50, 350)
    drawVLine(rgba, w, 800, 50, 350)
    drawDottedH(rgba, w, 718, 798, 200, 3, 3)
    assert.equal(detectRulingLines(rgba, w, h, SCALE).horizontals.length, 0)
  })

  it("수직 괘선에 닿지 않고 떠 있는 점선은 버린다", () => {
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    drawDottedH(rgba, w, 200, 700, 200, 3, 3)
    assert.equal(detectRulingLines(rgba, w, h, SCALE).horizontals.length, 0)
  })
})

describe("detectRulingLines — 채움 경계", () => {
  // 텍스트층은 채움 사각형의 변도 선으로 받는다. 머리 행만 음영 사각형으로 좌우 변이 있는 개방 변 표는 래스터에서
  // 그 변이 없어 가상 테두리가 위아래 두 표를 용접했다(ice-election-cases p5)
  function openTable(rgba: Uint8Array, w: number, top: number, colX: number) {
    fillRect(rgba, w, 100, top, 800, top + 60, 225) // 머리 행 음영 (좌우 변은 채움 경계뿐)
    for (let r = 0; r <= 4; r++) drawHLine(rgba, w, 100, 800, top + 60 + r * 60)
    drawVLine(rgba, w, colX, top + 60, top + 300)
  }
  it("머리 행 음영의 좌우 변을 가로 괘선 끝점에 맞물린 세로선으로 낸다", () => {
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    openTable(rgba, w, 30, 450)
    const { verticals } = detectRulingLines(rgba, w, h, SCALE)
    const sides = verticals.filter(v => v.y2 - v.y1 < 80)
    assert.ok(sides.some(v => Math.abs(v.x1 - 100) <= 3), `왼 변: ${JSON.stringify(verticals)}`)
    assert.ok(sides.some(v => Math.abs(v.x1 - 800) <= 3), `오른 변: ${JSON.stringify(verticals)}`)
  })

  it("칸 안에 떠 있는 단색 로고(표 괘선과 안 맞물림)는 선이 아님", () => {
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    for (let r = 0; r <= 3; r++) drawHLine(rgba, w, 100, 800, 50 + r * 100)
    drawVLine(rgba, w, 100, 50, 350)
    drawVLine(rgba, w, 450, 50, 350)
    drawVLine(rgba, w, 800, 50, 350)
    fillRect(rgba, w, 180, 170, 360, 230, 90) // 칸(150~250) 안 로고
    const { horizontals, verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(horizontals.length, 4)
    assert.equal(verticals.length, 3)
  })

  it("색 머리 띠를 가른 흐린 흰 줄을 본문 세로 괘선과 같은 x 의 세로선으로 낸다", () => {
    // cbe-record-guide: 0.25pt 흰 구분선이 216dpi 에서 1px 미만이라 띠보다 조금 밝은 줄로만 남는다(실측 띠 179 → 줄 223)
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    fillRect(rgba, w, 100, 30, 800, 87, 210)
    fillRect(rgba, w, 450, 30, 450, 87, 235)
    for (let r = 0; r <= 4; r++) drawHLine(rgba, w, 100, 800, 90 + r * 60)
    for (const x of [100, 450, 800]) drawVLine(rgba, w, x, 90, 330)
    const { verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.ok(verticals.some(v => Math.abs(v.x1 - 450) <= 3 && v.y2 <= 92 && v.y1 <= 40), JSON.stringify(verticals))
  })

  it("흰 줄이 블록 경계에 걸쳐 두 픽셀로 번져도 세로선으로 낸다", () => {
    // cbe-record-guide 2쪽: 같은 구분선이 픽셀 653·654 에 208·222 로 나뉘어(띠 176) 3px 블록 둘에 걸쳤다 — 한 블록 폭만 받아 "페이지 | 주요 내용" 이 한 칸
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    fillRect(rgba, w, 100, 30, 800, 87, 210)
    fillRect(rgba, w, 452, 30, 452, 87, 232)
    fillRect(rgba, w, 453, 30, 453, 87, 240)
    for (let r = 0; r <= 4; r++) drawHLine(rgba, w, 100, 800, 90 + r * 60)
    for (const x of [100, 452, 800]) drawVLine(rgba, w, x, 90, 330)
    const { verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.ok(verticals.some(v => Math.abs(v.x1 - 452) <= 3 && v.y2 <= 92 && v.y1 <= 40), JSON.stringify(verticals))
  })

  it("머리 띠 바로 아래가 열 괘선 없는 통칸 행이어도 한 행 아래 세로 괘선과 x 가 맞으면 띠 안 구분선을 받는다", () => {
    // cbe-record-guide 2쪽 둘째 표: "구분 | 페이지 | 주요 내용" 띠 아래 "제2절 …" 통칸 행 — 본문 세로 괘선이 62px 아래에서 시작해 띠 안 구분선이 버려졌다
    const w = 900, h = 400
    const band = (colTop: number) => {
      const rgba = makeCanvas(w, h)
      fillRect(rgba, w, 100, 30, 800, 87, 210)
      fillRect(rgba, w, 452, 30, 453, 87, 240)
      for (let r = 0; r <= 4; r++) drawHLine(rgba, w, 100, 800, 90 + r * 60)
      for (const x of [100, 452, 800]) drawVLine(rgba, w, x, colTop, 330)
      return detectRulingLines(rgba, w, h, SCALE).verticals
    }
    const inBand = (vs: Array<{ x1: number; y1: number; y2: number }>) => vs.some(v => Math.abs(v.x1 - 452) <= 3 && v.y2 <= 92 && v.y1 <= 40)
    assert.ok(inBand(band(150)), JSON.stringify(band(150)))
    // 세로 괘선이 두 행 아래에서 시작하면(사이에 가로 괘선이 하나 더 있다) 같은 표의 열이라는 근거가 없다
    assert.ok(!inBand(band(210)), JSON.stringify(band(210)))
  })

  it("띠 안 밝은 줄이라도 본문 세로 괘선과 x 가 안 맞으면 선이 아님", () => {
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    fillRect(rgba, w, 100, 30, 800, 87, 210)
    fillRect(rgba, w, 300, 30, 300, 87, 235)
    for (let r = 0; r <= 4; r++) drawHLine(rgba, w, 100, 800, 90 + r * 60)
    for (const x of [100, 450, 800]) drawVLine(rgba, w, x, 90, 330)
    const { verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.ok(!verticals.some(v => Math.abs(v.x1 - 300) <= 3), JSON.stringify(verticals))
    // 두 블록에 걸친 밝은 줄도 같다
    fillRect(rgba, w, 300, 30, 300, 87, 210)
    fillRect(rgba, w, 302, 30, 302, 87, 232)
    fillRect(rgba, w, 303, 30, 303, 87, 240)
    const wide = detectRulingLines(rgba, w, h, SCALE).verticals
    assert.ok(!wide.some(v => Math.abs(v.x1 - 302) <= 3), JSON.stringify(wide))
  })

  it("진한 머리 띠 아랫변이 회색 첫 열에서 끊겨도 표 폭 가로선으로, 회색 첫 열 오른쪽 변은 열 경계로 낸다 (비법인 지목별 토지 표)", () => {
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    fillRect(rgba, w, 100, 30, 800, 75, 90) // 진한 머리 띠
    fillRect(rgba, w, 100, 76, 180, 330, 220) // 회색 첫 열 — 띠 아래 왼쪽 끝을 가린다
    for (let r = 1; r <= 4; r++) drawHLine(rgba, w, 100, 800, 90 + r * 60)
    for (const x of [450, 600]) drawVLine(rgba, w, x, 76, 330)
    const { horizontals, verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.ok(horizontals.some(l => Math.abs(l.y1 - 76) <= 3 && l.x1 <= 103 && l.x2 >= 797), JSON.stringify(horizontals))
    assert.ok(verticals.some(v => Math.abs(v.x1 - 181) <= 3 && v.y2 - v.y1 > 200), JSON.stringify(verticals))
  })

  it("짙게 칠한 머리 열 칸 사이 흰 틈을 행 경계 가로선으로 낸다 (지역인재 합격자 표)", () => {
    // 감색 머리 열(흰 글)의 행 경계는 3px 흰 틈뿐이라 잉크 괘선이 칠한 열 앞(x 252)에서 끊겼다
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    fillRect(rgba, w, 100, 30, 250, 120, 60)
    fillRect(rgba, w, 100, 124, 250, 300, 60)
    for (const y of [30, 121, 299]) drawHLine(rgba, w, 252, 800, y)
    for (const x of [252, 800]) drawVLine(rgba, w, x, 30, 300)
    const { horizontals } = detectRulingLines(rgba, w, h, SCALE)
    assert.ok(horizontals.some(l => Math.abs(l.y1 - 122) <= 3 && l.x1 <= 103 && l.x2 >= 247), JSON.stringify(horizontals))
  })

  it("칠한 열까지 이은 행 괘선은 맞닿은 두 조각이 아니라 한 선이다", () => {
    // 틈 조각만 따로 넣으면 표 격자가 두 조각을 잇지 못해 칠한 열 칸이 행마다 갈리지 않았다(합격자 표 "81 남자")
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    fillRect(rgba, w, 100, 40, 250, 120, 60)
    fillRect(rgba, w, 100, 124, 250, 290, 60)
    drawHLine(rgba, w, 252, 800, 121)
    for (const x of [252, 800]) drawVLine(rgba, w, x, 40, 290)
    const { horizontals } = detectRulingLines(rgba, w, h, SCALE)
    assert.ok(horizontals.some(l => Math.abs(l.y1 - 122) <= 3 && l.x1 <= 103 && l.x2 >= 797), JSON.stringify(horizontals))
  })

  it("칠한 칸 하나의 위아래 변(흰 틈 짝 없음)은 행 경계를 늘리지 않는다", () => {
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    fillRect(rgba, w, 100, 30, 250, 300, 60)
    for (const y of [30, 121, 299]) drawHLine(rgba, w, 252, 800, y)
    for (const x of [252, 800]) drawVLine(rgba, w, x, 30, 300)
    const { horizontals } = detectRulingLines(rgba, w, h, SCALE)
    assert.ok(!horizontals.some(l => Math.abs(l.y1 - 122) <= 3 && l.x1 < 240), JSON.stringify(horizontals))
  })

  it("크림색 바탕 쪽(휘도 242)의 흰 상자는 채움이 아니다 — 바탕은 최빈 휘도", () => {
    const w = 900, h = 400
    const rgba = makeCanvas(w, h)
    fillRect(rgba, w, 0, 0, w - 1, h - 1, 242)
    fillRect(rgba, w, 150, 100, 750, 300, 255)
    const { horizontals, verticals } = detectRulingLines(rgba, w, h, SCALE)
    assert.equal(horizontals.length + verticals.length, 0)
  })
})

describe("rulingToPdfLines — 픽셀 → PDF pt 좌표 변환", () => {
  it("y축 뒤집기(bottom-up) + 스케일 환산 + LineSegment 규약(y1==y2, x1<x2)", () => {
    const pdfH = 200 // pt
    const scale = 3
    const ruling = {
      horizontals: [{ x1: 90, y1: 149, x2: 600, y2: 150, thicknessPx: 2 }],
      verticals: [{ x1: 300, y1: 60, x2: 301, y2: 450, thicknessPx: 2 }],
    }
    const { horizontals, verticals } = rulingToPdfLines(ruling, scale, pdfH)

    assert.equal(horizontals.length, 1)
    const hl = horizontals[0]
    assert.equal(hl.y1, hl.y2, "수평선 y1==y2")
    assert.ok(Math.abs(hl.y1 - (pdfH - 150 / scale)) <= 1, `수평선 y pt (실제 ${hl.y1})`)
    assert.ok(hl.x1 < hl.x2 && Math.abs(hl.x1 - 30) <= 1 && Math.abs(hl.x2 - 200) <= 1)

    assert.equal(verticals.length, 1)
    const vl = verticals[0]
    assert.equal(vl.x1, vl.x2, "수직선 x1==x2")
    assert.ok(Math.abs(vl.x1 - 100) <= 1)
    assert.ok(vl.y1 < vl.y2, "수직선 y1<y2 (bottom-up)")
    assert.ok(Math.abs(vl.y1 - (pdfH - 450 / scale)) <= 1 && Math.abs(vl.y2 - (pdfH - 60 / scale)) <= 1)
  })
})

describe("light grid inside a dark frame", () => {
  it("recovers repeated faint rulings while ignoring a faint unframed drawing", () => {
    const w = 800, h = 600, rgba = makeCanvas(w, h)
    drawHLine(rgba, w, 60, 740, 60); drawHLine(rgba, w, 60, 740, 540)
    drawVLine(rgba, w, 60, 60, 540); drawVLine(rgba, w, 740, 60, 540)
    for (const y of [140, 220, 300, 380, 460]) for (let x=60;x<=740;x++) ink(rgba,w,x,y,230)
    for (const x of [280, 500]) for (let y=60;y<=540;y++) ink(rgba,w,x,y,230)
    const lines = detectRulingLines(rgba,w,h,SCALE)
    assert.ok(lines.horizontals.some(l=>Math.abs(l.y1-220)<=2))
    assert.ok(lines.verticals.some(l=>Math.abs(l.x1-280)<=2))
    const blank = makeCanvas(w,h)
    for (const y of [140,220,300,380,460]) for(let x=60;x<=740;x++) ink(blank,w,x,y,230)
    for (const x of [280,500]) for(let y=60;y<=540;y++) ink(blank,w,x,y,230)
    assert.equal(detectRulingLines(blank,w,h,SCALE).horizontals.length,0)
  })

  it("쪽을 넘는 표 — 세로선이 틀 아래로 이어져도 옅은 행 구분선을 받는다", () => {
    // 진한 가로선 60·400 이 틀, 세로선은 바닥 괘선 없이 580 까지. 왼쪽 이름 칸 구분선만 옅고(230) 오른쪽은 진하다
    const w = 800, h = 600, rgba = makeCanvas(w, h)
    drawHLine(rgba, w, 60, 740, 60); drawHLine(rgba, w, 60, 740, 400)
    drawVLine(rgba, w, 60, 60, 580); drawVLine(rgba, w, 740, 60, 580); drawVLine(rgba, w, 200, 60, 580)
    for (const y of [140, 220, 300]) {
      for (let x = 62; x < 200; x++) ink(rgba, w, x, y, 230)
      drawHLine(rgba, w, 200, 740, y, 1)
    }
    const lines = detectRulingLines(rgba, w, h, SCALE)
    for (const y of [140, 220, 300]) assert.ok(lines.horizontals.some(l => Math.abs(l.y1 - y) <= 2 && l.x1 <= 62 && l.x2 >= 738), `y=${y} 전폭`)
  })

  // 옆 테두리 없는 표(검정고시 계획 시험일정표 스캔 판): 가로 괘선 여섯, 연한 색 머리 띠, 진한 열 괘선 하나, 흐려진 열 괘선(휘도 223) 하나
  const openTable = (dark: boolean) => {
    const w = 800, h = 500, rgba = makeCanvas(w, h)
    fillRect(rgba, w, 60, 60, 740, 140, 235)
    for (const y of [60, 140, 200, 260, 320, 380]) drawHLine(rgba, w, 60, 740, y)
    if (dark) drawVLine(rgba, w, 500, 60, 381)
    for (let y = 60; y <= 381; y++) { ink(rgba, w, 250, y, 223); ink(rgba, w, 251, y, 223) }
    return detectRulingLines(rgba, w, h, SCALE)
  }
  it("옆 테두리 없는 표: 진한 열 괘선이 틀을 가로지르면 머리 띠를 지나는 옅은 열 괘선도 받는다", () => {
    const { verticals } = openTable(true)
    assert.ok(verticals.some(v => Math.abs(v.x1 - 250.5) <= 2 && v.y1 <= 64 && v.y2 >= 377), JSON.stringify(verticals))
  })
  it("옆 테두리 없는 표: 진한 열 괘선이 없으면 옅은 줄은 선이 아님", () => {
    const { verticals } = openTable(false)
    assert.ok(!verticals.some(v => Math.abs(v.x1 - 250.5) <= 2), JSON.stringify(verticals))
  })
  it("150dpi 쪽: 가는 행 괘선 위아래 줄 글자 세로 획(2px 틈)은 세로선으로 잇지 않는다", () => {
    // 미래전략포럼 개요 dpi150 판: 20px 획 · 2px 틈 · 2px 행 괘선 · 2px 틈 · 20px 획이 2px 끊김 허용으로 49px 세로선(최소 42px)이 됐다
    const w = 600, h = 300, rgba = makeCanvas(w, h)
    for (const y of [50, 76, 102]) drawHLine(rgba, w, 40, 560, y)
    drawVLine(rgba, w, 40, 50, 103); drawVLine(rgba, w, 560, 50, 103)
    for (const x of [200, 260, 320]) { drawVLine(rgba, w, x, 54, 73, 1); drawVLine(rgba, w, x, 80, 99, 1) }
    const { verticals } = detectRulingLines(rgba, w, h, 150 / 72)
    assert.ok(!verticals.some(v => v.x1 > 100 && v.x1 < 500), JSON.stringify(verticals))
  })
  it("옆 테두리 없는 표: 병합된 첫 열 옆 칸만 가르는 옅은 행 괘선(열 괘선에서 틀 끝까지)을 받는다", () => {
    // 미래전략포럼 개요 스캔 판: 연도 묶음 행 괘선은 전폭, 그 안 차수 행 괘선은 첫 열 괘선(x 200)부터 오른쪽 끝까지 옅게(휘도 225)
    const w = 800, h = 500, rgba = makeCanvas(w, h)
    for (const y of [60, 100, 260, 420]) drawHLine(rgba, w, 60, 740, y)
    for (const x of [200, 300]) drawVLine(rgba, w, x, 60, 421)
    for (const y of [140, 180, 220, 300, 340, 380]) for (let x = 202; x <= 740; x++) ink(rgba, w, x, y, 225)
    const { horizontals } = detectRulingLines(rgba, w, h, SCALE)
    for (const y of [140, 180, 220, 300, 340, 380]) assert.ok(horizontals.some(l => Math.abs(l.y1 - y) <= 2 && l.x1 <= 204 && l.x2 >= 736), `y=${y} ${JSON.stringify(horizontals)}`)
  })
})

it("splits a line at recovered cell boundaries but preserves a merged header", async () => {
  const { splitBoxAtCellRules } = await import("../src/ocr/crop.js")
  const b = { x: 10, y: 20, w: 300, h: 20 }
  const rule = { x1: 160, y1: 10, y2: 100, thicknessPx: 1 }
  const parts = splitBoxAtCellRules(b, [rule])
  assert.equal(parts.length, 2)
  assert.ok(parts[0].x + parts[0].w < rule.x1)
  assert.ok(parts[1].x > rule.x1)
  assert.deepEqual(splitBoxAtCellRules(b, [{ ...rule, y1: 45 }]), [b])
})

it("cuts off a single next-cell glyph read across a cell boundary", async () => {
  const { splitBoxAtCellRules } = await import("../src/ocr/crop.js")
  // "6,796몽" — 이웃 칸 첫 글자 하나(높이보다 좁다)만 세로선 너머에 있다
  const b = { x: 10, y: 20, w: 100, h: 20 }
  const parts = splitBoxAtCellRules(b, [{ x1: 95, y1: 10, y2: 100, thicknessPx: 1 }])
  assert.equal(parts.length, 2)
  assert.ok(parts[1].x > 95 && parts[1].x + parts[1].w === 110)
  // 상자 끝 바로 앞 선(글자 한 획 폭)은 가르지 않는다
  assert.deepEqual(splitBoxAtCellRules(b, [{ x1: 105, y1: 10, y2: 100, thicknessPx: 1 }]), [b])
})
