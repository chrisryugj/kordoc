/**
 * OCR 줄 맞춤 (#141) — 같은 줄 조각의 박스 아래 끝이 글자 크기·숫자 하강부로 몇 pt 씩 어긋나도 한 줄로 묶는다.
 * 고정 데이터: 감열지 영수증 사진(796×1238, 2px/pt)을 내장 PP-OCRv5 로 인식한 박스 그대로.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { ocrItemsToBlocks, groupOcrLines } from "../src/ocr/pdf-ocr.js"
import { blocksToMarkdown } from "../src/table/builder.js"

const RECEIPT: Array<[string, number, number, number, number]> = [
  ["-MART", 43, 23, 365, 100],
  ["대 한 민 국", 425, 33, 331, 40],
  ["등할인점", 480, 71, 273, 56],
  ["탄현점", 121, 160, 126, 60],
  ["이마트", 25, 161, 128, 68],
  ["128-85-48537 대표: 최병렬", 275, 163, 455, 78],
  ["일산구", 149, 219, 103, 48],
  ["덕이 203-1 (031)927-1234", 275, 222, 458, 57],
  ["고양시", 26, 225, 100, 42],
  ["http://www.emartaal1.com", 22, 266, 426, 46],
  ["영수증을 지참하시면", 24, 363, 331, 38],
  ["교환/환불시더욱 편리합니다.", 23, 399, 489, 47],
  ["(등 록】 2010-03-24 21:17 P0S 번호: 1016", 23, 496, 706, 40],
  ["상품코드", 20, 583, 193, 37],
  ["단 가수량", 360, 586, 193, 38],
  ["금액", 626, 588, 102, 37],
  ["001 _A3리필속지(20매)", 17, 673, 387, 45],
  ["1,300  2", 375, 711, 156, 45],
  ["*8809074396277", 17, 717, 247, 34],
  ["2,600", 638, 723, 89, 36],
  ["002 합지D링3공바인다(70m)", 16, 750, 508, 58],
  ["*8809074397502", 16, 807, 247, 33],
  ["2,500  10", 372, 809, 157, 35],
  ["25,000", 619, 811, 107, 36],
  ["부가세과세 물품가액", 19, 894, 350, 37],
  ["25,091", 619, 899, 102, 36],
  ["상품가격에 이미 포함된", 17, 937, 386, 39],
  ["부가세(", 426, 941, 117, 36],
  ["2,509)", 618, 943, 104, 36],
  ["합", 20, 973, 65, 46],
  ["계", 303, 983, 58, 37],
  ["27,600", 512, 986, 208, 35],
  ["상품코드앞* 표시가 되어 있는 품목은", 15, 1070, 654, 50],
  ["부가세 과세 품목입니다.", 15, 1114, 400, 39],
]
const items = RECEIPT.map(([text, x, y, w, h]) => ({ text, x, y, w, h, confidence: 0.95 }))

describe("OCR 줄 맞춤 (#141)", () => {
  const blocks = ocrItemsToBlocks(items, 1, 796 / 2, 1238 / 2, 2)
  const md = blocksToMarkdown(blocks)

  it("한 줄 조각을 왼쪽부터 한 문단으로 — 위쪽 y 순으로 뒤집히지 않는다", () => {
    assert.match(md, /이마트\s+탄현점\s+128-85-48537 대표: 최병렬/, md)
    assert.match(md, /고양시\s+일산구\s+덕이 203-1/, md)
  })

  it("품목 두 줄 묶음이 표 행에서 섞이지 않는다 — 바코드·단가·금액이 한 행", () => {
    const table = blocks.find(b => b.type === "table")?.table
    assert.ok(table, md)
    const rows = table.cells.map(r => r.map(c => c?.text ?? "").join(" | "))
    const barcode1 = rows.find(r => r.includes("*8809074396277"))
    assert.ok(barcode1 && barcode1.includes("1,300") && barcode1.includes("2,600"), rows.join("\n"))
    assert.ok(!barcode1.includes("002"), rows.join("\n"))
    const item2 = rows.find(r => r.includes("002"))
    assert.ok(item2 && !item2.includes("880907439"), rows.join("\n"))
    const total = rows.find(r => r.includes("27,600"))
    assert.ok(total && /합/.test(total), rows.join("\n"))
  })
})

describe("OCR 줄 맞춤 — 두 단 글은 좌우 줄을 묶지 않는다 (ODL 141)", () => {
  // 두 단 카드 인포그래픽: 왼쪽·오른쪽 카드의 글줄이 높이 차 0.3줄 안으로 엇비슷하게 놓였다(틈 7.1배·20배)
  const card = [
    { text: "each of us decide what happens to our own creations", x: 612, y: 3720, w: 1190, h: 46, confidence: 0.95 },
    { text: "a presentation in class—that's a fair use situation.", x: 2129, y: 3712, w: 1150, h: 44, confidence: 0.95 },
    { text: "We're all both consumers and creators of creative", x: 640, y: 2230, w: 1120, h: 45, confidence: 0.95 },
    { text: "Copyright gives a lot of protection, but it also has", x: 2460, y: 2221, w: 1180, h: 44, confidence: 0.95 },
    // 오른쪽 카드 번호 — 짧은 상자가 두 단 사이에 놓여도 다리가 되지 않는다
    { text: "6", x: 2200, y: 2215, w: 40, h: 60, confidence: 0.95 },
  ]
  it("긴 글줄끼리 멀리 떨어지면 다른 줄", () => {
    const lines = groupOcrLines(card).map(l => l.map(j => card[j].text))
    assert.ok(!lines.some(l => l.some(t => t.startsWith("We’re") || t.startsWith("We're")) && l.some(t => t.startsWith("Copyright"))), JSON.stringify(lines))
    assert.ok(!lines.some(l => l.some(t => t.startsWith("each")) && l.some(t => t.startsWith("a presentation"))), JSON.stringify(lines))
  })
  it("높이가 두 배 넘게 다른 상자(아이콘·QR 잡음)와는 묶지 않는다", () => {
    const junk = [
      { text: "다", x: 3518, y: 5760, w: 41, h: 36, confidence: 0.5 },
      { text: "i", x: 3546, y: 5765, w: 27, h: 14, confidence: 0.5 },
      { text: "!’", x: 317, y: 5198, w: 135, h: 172, confidence: 0.5 },
      { text: "permission.", x: 711, y: 5266, w: 250, h: 62, confidence: 0.95 },
    ]
    assert.deepEqual(groupOcrLines(junk).map(l => l.length), [1, 1, 1, 1])
  })
  it("두 행에 걸친 키 큰 칸 상자는 줄 높이 중앙값으로 잰다 — 작은 숫자 상자 하나 때문에 제 행을 놓치지 않는다 (changwon-plan2026 \"3/8\")", () => {
    const rows = [
      { text: "21/19", x: 378, y: 2251, w: 128, h: 76, confidence: 0.9 }, { text: "1/1", x: 879, y: 2255, w: 74, h: 56, confidence: 0.9 },
      { text: "3/6", x: 1031, y: 2252, w: 89, h: 79, confidence: 0.9 }, { text: "7/4", x: 1186, y: 2253, w: 93, h: 72, confidence: 0.9 },
      { text: "7/2", x: 1350, y: 2254, w: 82, h: 73, confidence: 0.9 }, { text: "3/8", x: 1497, y: 2243, w: 100, h: 137, confidence: 0.9 },
      { text: "29/28", x: 377, y: 2295, w: 130, h: 81, confidence: 0.9 }, { text: "11/8", x: 1184, y: 2302, w: 101, h: 74, confidence: 0.9 },
    ]
    const lines = groupOcrLines(rows).map(l => l.map(i => rows[i].text))
    assert.ok(lines.some(l => l.includes("21/19") && l.includes("3/8")), JSON.stringify(lines))
  })
  it("차트 범례 라벨과 멀리 떨어진 축 눈금은 중심이 반쯤 어긋나면 다른 줄 (ODL 128·140·057)", () => {
    const chart = [
      { text: "observed", x: 686, y: 1761, w: 107, h: 19, confidence: 0.9 }, { text: "5", x: 187, y: 1770, w: 11, h: 17, confidence: 0.9 },
      { text: "Vulnerable", x: 570, y: 1193, w: 97, h: 16, confidence: 0.9 }, { text: "1%", x: 387, y: 1197, w: 24, h: 22, confidence: 0.9 },
      { text: "Biogas", x: 1116, y: 419, w: 78, h: 25, confidence: 0.9 }, { text: "300", x: 278, y: 429, w: 44, h: 19, confidence: 0.9 },
    ]
    assert.deepEqual(groupOcrLines(chart, true).map(l => l.length), [1, 1, 1, 1, 1, 1])
    // 원그래프 값과 범례는 0.31 어긋나 — 같은 줄 (ODL 148, 정답 순서)
    const pie = [{ text: "Project Manager", x: 1107, y: 1911, w: 157, h: 20, confidence: 0.9 }, { text: "18.9%", x: 745, y: 1918, w: 58, h: 16, confidence: 0.9 }]
    assert.deepEqual(groupOcrLines(pie, true).map(l => l.length), [2])
    // 쪽 전체 OCR 은 이 규칙을 걸지 않는다 — 기울어진 서식의 먼 칸은 쪽이 기운 만큼 중심이 어긋난다(열화 OCR web051 skew-2)
    assert.deepEqual(groupOcrLines(chart).map(l => l.length), [2, 2, 2])
  })
  it("신뢰도 높은 박스는 높이가 두 배 넘게 달라도 같은 줄 — 체크 표 옆 라벨, 기울어 키가 커진 글줄 (열화 OCR web068 skew+1)", () => {
    const check = [{ text: "√", x: 1032, y: 869, w: 28, h: 28, confidence: 1 }, { text: "단기 육아휴직", x: 1073, y: 854, w: 272, h: 58, confidence: 0.96 }]
    assert.deepEqual(groupOcrLines(check).map(l => l.length), [2])
  })
  it("숫자가 30% 넘는 금액 칸은 긴 글줄로 보지 않는다 — 예산 표 행의 항목명과 먼 금액이 한 줄 (열화 OCR goesan-budget-2013 skew+3)", () => {
    const row = [{ text: "○폐 계량기 매각 수입", x: 306, y: 1558, w: 269, h: 21, confidence: 0.95 }, { text: "경정4,200,000원", x: 856, y: 1558, w: 199, h: 21, confidence: 0.95 },
      { text: "4,200", x: 1216, y: 1558, w: 63, h: 20, confidence: 0.95 }, { text: "300", x: 1463, y: 1559, w: 37, h: 19, confidence: 0.95 },
      { text: "3,900", x: 1650, y: 1558, w: 62, h: 20, confidence: 0.95 }]
    assert.deepEqual(groupOcrLines(row).map(l => l.length), [5])
  })
  it("폭이 높이의 7배가 안 되는 서식 라벨은 긴 글줄로 보지 않는다 — 같은 행의 먼 라벨과 한 줄 (열화 OCR web048 dpi150)", () => {
    const row = [{ text: "3.대리인이될자의", x: 158, y: 392, w: 245, h: 31, confidence: 0.95 }, { text: "성명", x: 402, y: 391.5, w: 63, h: 32, confidence: 0.95 },
      { text: "주민등록번호", x: 750, y: 395.5, w: 147, h: 24, confidence: 0.95 }]
    assert.deepEqual(groupOcrLines(row).map(l => l.length), [3])
  })
  it("그림 영역은 줄 기준선을 맞춰도 키 큰 칸 상자의 위 끝을 지켜 윗행 칸으로 번지지 않는다 (ODL 110 \"14\"·\"15\" 가 한 칸 \"1415\")", () => {
    const cells = [
      { text: "1.138E-06", x: 661, y: 1556, w: 122, h: 34, confidence: 0.9 }, { text: "6.580E-07", x: 1407, y: 1556, w: 121, h: 34, confidence: 0.9 },
      { text: "15", x: 336, y: 1554, w: 26, h: 53, confidence: 0.9 }, { text: "40", x: 1081, y: 1571, w: 27, h: 19, confidence: 0.9 },
    ]
    const blocks = ocrItemsToBlocks(cells, 1, 1600 / 2, 2000 / 2, 2, undefined, false, undefined, true)
    const box = blocks.find(b => b.text?.includes("15"))?.bbox
    assert.ok(box, JSON.stringify(blocks))
    // 위 끝 1554px → PDF y = (2000 - 1554) / 2 = 223pt — 상자가 그 위로 올라가지 않는다
    assert.ok(box.y + box.height <= 223.5, JSON.stringify(box))
  })
  it("범례 한 줄의 긴 라벨은 먼저 만난 줄 순서와 무관하게 한 줄 (ODL 059 원그래프 범례)", () => {
    const legend = [
      { text: "Waste materials", x: 1146, y: 652.5, w: 161.5, h: 17.5, confidence: 0.95 },
      { text: "Unutilised wood General wood", x: 630, y: 652.5, w: 321.5, h: 17.5, confidence: 0.95 },
      { text: "Construction", x: 991, y: 653.5, w: 158, h: 16.5, confidence: 0.95 },
      { text: "Biogas", x: 508, y: 653.5, w: 63, h: 21, confidence: 0.95 },
    ]
    assert.deepEqual(groupOcrLines(legend).map(l => l.length), [4])
  })
  it("영수증 품목 행(짧은 숫자 칸과 6.9배 틈)은 그대로 한 줄", () => {
    const lines = groupOcrLines(items).map(l => l.map(j => items[j].text))
    assert.ok(lines.some(l => l.includes("부가세과세 물품가액") && l.includes("25,091")), JSON.stringify(lines))
    assert.ok(lines.some(l => l.includes("합") && l.includes("계") && l.includes("27,600")), JSON.stringify(lines))
  })
})

describe("OCR 줄 맞춤: 칸 경계", () => {
  const H = 800
  const line = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1: H - Math.max(y1, y2), x2, y2: H - Math.min(y1, y2), lineWidth: 1 })
  // 가운데 네 열은 "규모" 아래에 작은 칸 넷이 있고 나머지 열은 두 줄 높이 머리 칸이다
  const xs = [150, 217, 289, 354, 426, 538, 640, 757, 860, 960, 1060]
  const ruling = {
    horizontals: [line(150, 204, 1060, 204), line(217, 236, 538, 236), line(150, 272, 1060, 272), line(150, 320, 1060, 320)],
    verticals: xs.map((x, i) => line(x, i > 1 && i < 5 ? 236 : 204, x, 320)),
  }
  const box = (text: string, x: number, y: number, w = 47, h = 22) => ({ text, x, y, w, h, confidence: 0.97 })
  const tall = [box("구분", 162, 227), box("기능", 566, 227), box("기점", 785, 227), box("종점", 887, 227), box("등급", 231, 243), box("류별", 298, 243), box("폭원", 460, 243)]
  const values = ["기정", "대로", "3", "7", "30", "보조", "1,200", "가온동", "나래동", "일반"].map((t, i) => box(t, xs[i] + 12, 285, 14 * t.length))
  const heads = (items: ReturnType<typeof box>[]) => {
    const table = ocrItemsToBlocks([...tall, ...items, ...values], 1, 1200, H, 1, ruling).find(b => b.type === "table")!.table!
    return table.cells.slice(0, 2).map(row => row.map(c => c.text))
  }
  const want = [["구분", "규모", "", "", "", "기능", "연장\n(m)", "기점", "종점", "사용\n형태"], ["", "등급", "류별", "번호", "폭원", "", "", "", "", ""]]

  it("위로 넓게 잡힌 아래 칸 상자가 두 줄 높이 머리 칸과 한 줄로 묶여도 윗칸으로 올라가지 않는다 (관보 토지조서 \"번호\")", () => {
    assert.deepEqual(heads([box("규모", 353, 210, 48, 30), box("번호", 367, 230, 46, 35), box("연장", 675, 213), box("(m)", 675, 241), box("사용", 987, 213), box("형태", 987, 241)]), want)
  })

  it("아래로 넓게 잡힌 윗칸 상자도 아래 칸으로 내려가지 않는다 (관보 토지조서 \"규모\")", () => {
    assert.deepEqual(heads([box("규모", 353, 213, 48, 27), box("번호", 367, 243), box("연장", 675, 223, 47, 31), box("(m)", 675, 251, 40, 20), box("사용", 987, 223, 47, 31), box("형태", 987, 251, 47, 20)]), want)
  })

  it("세로 괘선이 없는 분수선은 칸 경계가 아니다: 번호와 분자가 한 줄로 남는다 (수능 수학 \"③ 3π\")", () => {
    const row = [box("3π-4", 326, 762, 87, 33), box("②", 560, 763, 60, 44), box("3π-2", 609, 763, 87, 42), box("3π", 916, 763, 31, 21), box("①", 277, 778, 50, 29), box("③", 844, 778, 28, 29)]
    const under = [box("π+8", 892, 794, 76, 31), box("π+4", 337, 803, 65, 21), box("π+6", 620, 804, 65, 21)]
    // 200dpi 로 그린 B4 쪽. 단을 나누는 세로선도, 아래쪽 표의 세로선도 분수선과 만나지 않는다
    const scale = 200 / 72, pt = (x1: number, y1: number, x2: number, y2: number) => ({ x1: x1 / scale, y1: 1191 - y2 / scale, x2: x2 / scale, y2: 1191 - y1 / scale, lineWidth: 1 })
    const bars = [[326, 412], [609, 695], [892, 967]].map(([x1, x2]) => pt(x1, 794, x2, 794))
    const text = ocrItemsToBlocks([...row, ...under], 1, 842, 1191, scale, { horizontals: bars, verticals: [pt(1169, 407, 1169, 2964), pt(930, 1800, 930, 2100)] }).map(b => b.text).join("\n")
    assert.match(text, /③ ?3π$/m, text)
  })

  it("옆 칸에만 있는 괘선은 이 칸의 줄을 나누지 않는다 (규격 표 \"101x108x110 (101x174x83)\")", () => {
    // 왼쪽 열은 두 칸으로 나뉘고 오른쪽 열은 두 줄 높이 한 칸이다
    const grid = { horizontals: [line(100, 200, 500, 200), line(100, 240, 250, 240), line(100, 280, 500, 280)], verticals: [100, 250, 500].map(x => line(x, 200, x, 280)) }
    const cells = [box("가온", 150, 210), box("나래", 150, 250), box("101x108x110", 262, 222, 110, 20), box("(101x174x83)", 380, 222, 112, 34)]
    const table = ocrItemsToBlocks(cells, 1, 1200, H, 1, grid).find(b => b.type === "table")!.table!
    assert.deepEqual(table.cells.map(row => row.map(c => c.text)), [["가온", "101x108x110 (101x174x83)"], ["나래", ""]])
  })
})
