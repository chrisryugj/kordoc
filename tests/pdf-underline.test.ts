import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markUnderlineItems, wrapUnderlineRuns } from "../src/pdf/underline.js"
import type { NormItem } from "../src/pdf/text-line.js"
import type { LineSegment } from "../src/pdf/line-types.js"

// 밑줄 = baseline 바로 아래 밀착한 얇은 수평선. 표 괘선 오탐 방어 4겹
// (수직선 접촉·동일 스팬 반복·런 union 밀착·컬럼급 구멍) 검증.

const item = (text: string, x: number, y: number, w: number, h = 12): NormItem =>
  ({ text, x, y, w, h, fontSize: h, fontName: "Test", isHidden: false })

const hline = (x1: number, x2: number, y: number, lineWidth = 0.5): LineSegment =>
  ({ x1, y1: y, x2, y2: y, lineWidth })

const vline = (x: number, y1: number, y2: number, lineWidth = 0.5): LineSegment =>
  ({ x1: x, y1, x2: x, y2, lineWidth })

describe("markUnderlineItems — 기본 매칭", () => {
  it("baseline 2pt 아래 선 → underline 마킹", () => {
    const items = [item("밑줄 제목", 100, 700, 80)]
    markUnderlineItems(items, [hline(98, 182, 698)], [])
    assert.equal(items[0].underline, true)
  })

  it("CJK 전각 박스 하단(0.6em 아래) 선도 마킹", () => {
    const items = [item("한글밑줄", 100, 700, 80, 12)]
    markUnderlineItems(items, [hline(99, 181, 700 - 7.2)], [])
    assert.equal(items[0].underline, true)
  })

  it("허용 깊이(0.72em)보다 깊은 선은 미마킹 — 아랫줄 영역", () => {
    const items = [item("본문", 100, 700, 80, 12)]
    markUnderlineItems(items, [hline(99, 181, 700 - 10)], [])
    assert.equal(items[0].underline, undefined)
  })

  it("글자 중심을 지나는 선(취소선 영역)은 밑줄 아님", () => {
    const items = [item("삭제 텍스트", 100, 700, 80, 12)]
    markUnderlineItems(items, [hline(99, 181, 704.8)], [])
    assert.equal(items[0].underline, undefined)
  })

  it("굵은 선(>2pt)은 배경 채움/테두리 — 미마킹", () => {
    const items = [item("제목", 100, 700, 80)]
    markUnderlineItems(items, [hline(98, 182, 698, 3.0)], [])
    assert.equal(items[0].underline, undefined)
  })

  it("텍스트 없는 밑줄(폼 빈칸)은 무해 통과", () => {
    const items = [item("이름:", 100, 700, 30)]
    markUnderlineItems(items, [hline(140, 300, 698)], [])
    assert.equal(items[0].underline, undefined)
  })
})

describe("markUnderlineItems — 표 괘선 오탐 방어", () => {
  it("긴 셀 테두리 안쪽에서 반복되는 본문 밑줄은 행 괘선이 아니다", () => {
    const items = [item("개정 첫째 조문", 115, 700, 184), item("개정 둘째 조문", 115, 675, 184), item("개정 셋째 조문", 115, 650, 184)]
    const rules = [hline(115, 299, 698), hline(115, 299, 673), hline(115, 299, 648)]
    const found = markUnderlineItems(items, rules, [vline(100, 600, 730), vline(300, 600, 730)])
    assert.equal(found.length, 3)
    for (const i of items) assert.equal(i.underline, true)
  })

  it("긴 셀에서도 테두리에 닿는 가로선은 표 괘선으로 지킨다", () => {
    const items = [item("셀 텍스트", 115, 700, 184)]
    assert.deepEqual(markUnderlineItems(items, [hline(100, 300, 698)], [vline(100, 600, 730), vline(300, 600, 730)]), [])
    assert.equal(items[0].underline, undefined)
  })

  it("여러 셀을 가로지르는 선은 안쪽 테두리 증거로 밑줄을 복원하지 않는다", () => {
    const items = [item("긴 제목", 115, 700, 184)]
    assert.deepEqual(markUnderlineItems(items, [hline(115, 299, 698)], [vline(100, 600, 730), vline(200, 600, 730), vline(300, 600, 730)]), [])
  })

  it("수직선이 접촉하는 수평선(셀 하변)은 미마킹", () => {
    const items = [item("셀 텍스트", 100, 700, 80)]
    const verticals = [vline(98, 690, 715), vline(182, 690, 715)]
    markUnderlineItems(items, [hline(98, 182, 698)], verticals)
    assert.equal(items[0].underline, undefined)
  })

  it("텍스트 union을 크게 벗어나는 전폭 구분선은 미마킹", () => {
    const items = [item("제목", 100, 700, 60)]
    markUnderlineItems(items, [hline(50, 500, 698)], [])
    assert.equal(items[0].underline, undefined)
  })

  it("매칭 런 사이 컬럼급 구멍 → 표 행 괘선으로 판정, 미마킹", () => {
    const items = [item("좌측", 100, 700, 40), item("우측", 400, 700, 40)]
    markUnderlineItems(items, [hline(98, 442, 698)], [])
    assert.equal(items[0].underline, undefined)
    assert.equal(items[1].underline, undefined)
  })

  it("동일 스팬 수평선 3+ 레벨 반복(수평 괘선 서식) → 미마킹", () => {
    const items = [
      item("첫 행 텍스트", 100, 700, 200),
      item("둘째 행 텍스트", 100, 675, 200),
      item("셋째 행 텍스트", 100, 650, 200),
    ]
    const rules = [hline(95, 305, 698), hline(95, 305, 673), hline(95, 305, 648)]
    markUnderlineItems(items, rules, [])
    for (const i of items) assert.equal(i.underline, undefined)
  })

  it("상하변이 마주보는 배지/칩 박스(라운드 모서리)의 하변은 미마킹", () => {
    // 라운드 배지: 상하변만 직선으로 추출되고 좌우변은 곡선이라 수직선이 없다
    const items = [item("일반", 500, 700, 24)]
    const rules = [hline(495, 530, 698), hline(495, 530, 712)]
    markUnderlineItems(items, rules, [])
    assert.equal(items[0].underline, undefined)
  })

  it("긴 표 칸 안의 라운드 배지도 상변짝 방어를 유지한다", () => {
    const items = [item("일반", 500, 700, 24)]
    const rules = [hline(495, 530, 698), hline(495, 530, 712)]
    assert.deepEqual(markUnderlineItems(items, rules, [vline(400, 600, 750), vline(550, 600, 750)]), [])
    assert.equal(items[0].underline, undefined)
  })

  it("위쪽에 폭이 크게 다른 선(표 하변 등)이 있어도 밑줄은 유지", () => {
    const items = [item("개정 문구", 100, 700, 80)]
    const rules = [hline(98, 182, 698), hline(50, 550, 715)]
    markUnderlineItems(items, rules, [])
    assert.equal(items[0].underline, true)
  })

  it("단어 간격 수준의 다중 런은 하나의 밑줄로 마킹", () => {
    const items = [item("개정", 100, 700, 24), item("조문", 130, 700, 24)]
    markUnderlineItems(items, [hline(99, 155, 698)], [])
    assert.equal(items[0].underline, true)
    assert.equal(items[1].underline, true)
  })
})

describe("wrapUnderlineRuns — <u> 래핑", () => {
  it("연속 run은 하나의 <u>...</u>로 감싼다", () => {
    const items = [item("개정", 100, 700, 24), item("조문", 130, 700, 24)]
    for (const i of items) i.underline = true
    wrapUnderlineRuns(items)
    assert.equal(items[0].text, "<u>개정")
    assert.equal(items[1].text, "조문</u>")
  })

  it("같은 줄에서 1em 넘게 떨어진 구간은 별도 run — 사이 텍스트 오염 방지", () => {
    const items = [item("앞구간", 100, 700, 40), item("뒷구간", 300, 700, 40)]
    for (const i of items) i.underline = true
    wrapUnderlineRuns(items)
    assert.equal(items[0].text, "<u>앞구간</u>")
    assert.equal(items[1].text, "<u>뒷구간</u>")
  })

  it("OCR 글은 밑줄 표지 없이 평문 (래스터 괘선이 로고 글 밑에 닿아도)", () => {
    const items = [{ ...item("FamilyMart", 100, 700, 60), fontName: "ocr" }]
    items[0].underline = true
    wrapUnderlineRuns(items)
    assert.equal(items[0].text, "FamilyMart")
  })

  it("마킹 없는 아이템은 건드리지 않는다", () => {
    const items = [item("본문", 100, 700, 40)]
    wrapUnderlineRuns(items)
    assert.equal(items[0].text, "본문")
  })
})

// OCR 글상자는 잉크 외곽이라 밑줄이 상자 밑변 언저리(위아래 2pt)에 온다 — 칸 안 여러 줄 밑줄이 행 괘선으로 남아 표가 줄마다 갈렸다 (#497)
describe("markUnderlineItems — OCR 글", () => {
  const ocr = (text: string, x: number, y: number, w: number, h = 13): NormItem => ({ ...item(text, x, y, w, h), fontName: "ocr" })
  const cell = [vline(58, 400, 780), vline(298, 400, 780), vline(538, 400, 780)]
  const lines = [700, 684, 668, 652]

  it("상자 밑변보다 위에 걸린 밑줄 — 같은 폭이 여러 줄 되풀이돼도 밑줄", () => {
    const items = lines.map(y => ocr("병원은 조합원의 정당한 활동을", 304, y - 1, 200))
    assert.equal(markUnderlineItems(items, lines.map(y => hline(304, 504, y)), cell).length, 4)
    // 글자층 글은 기준선보다 1pt 넘게 위에 있는 선을 밑줄로 보지 않는다
    assert.equal(markUnderlineItems(lines.map(y => item("병원은 조합원의 정당한 활동을", 304, y - 1.5, 200)), lines.map(y => hline(304, 504, y)), cell).length, 0)
  })

  it("오른 끝이 칸 세로선에 닿아 찍힌 밑줄 — 왼 끝은 칸 안에서 시작", () => {
    const rules = lines.map(y => hline(299.5, 538, y))
    assert.equal(markUnderlineItems(lines.map(y => ocr("하여 니코틴 중독을 일으키는", 301, y + 0.8, 235)), rules, cell).length, 4)
  })

  it("양끝이 세로선에 닿은 행 괘선과 글에서 떨어진 상자 밑변은 밑줄이 아니다", () => {
    const rules = lines.map(y => hline(298, 538, y))
    assert.equal(markUnderlineItems(lines.map(y => ocr("하여 니코틴 중독을 일으키는", 300, y + 0.8, 236)), rules, cell).length, 0)
    // 그래프 범례 상자: 밑변이 글에서 2.7pt 아래, 오른 끝만 그래프 틀에 닿는다
    assert.equal(markUnderlineItems([ocr("1985년 2023년", 482, 702.7, 53, 5)], [hline(480, 538, 700)], cell).length, 0)
  })
})
