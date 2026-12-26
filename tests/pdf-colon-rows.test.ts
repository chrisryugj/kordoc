/**
 * "○ 할 일 … : 날짜" 목록. 값이 한 자리에 맞춰 떨어져 있어도 두 단이나 표가 아니라 한 줄씩 적은 목록이다. 업무계획 PDF 에서 할 일이 모두 먼저 나오고
 * 날짜가 뒤에 몰려 어느 일의 날짜인지 알 수 없었다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { columnGutter, listRows, xyCutOrder } from "../src/pdf/xy-cut.js"
import { detectColumnGutter } from "../src/pdf/two-column.js"
import { figureColumnBands } from "../src/pdf/page-regions.js"
import { frameColumnTextBands } from "../src/pdf/frame-cell-blocks.js"
import { detectColumns } from "../src/pdf/columns.js"
import { detectClusterTables } from "../src/pdf/cluster-detector.js"
import { extractPageBlocksFallback } from "../src/pdf/page-fallback.js"
import { groupByY, type NormItem } from "../src/pdf/text-line.js"

const item = (text: string, x: number, y: number, w: number, fs = 14): NormItem =>
  ({ text, x, y, w, h: fs, fontSize: fs, fontName: "F", isHidden: false })

/** 할 일 줄과 오른쪽 값. 줄 간격 22pt, 값은 x 417 */
const PLAN: Array<[string, string]> = [
  ["○ 용역 착수", ": ’26. 1."], ["○ 관계 기관 협의", ": ’26. 2. ∼ 3."], ["○ 주민 설명회 개최", ": ’26. 4."], ["○ 용역 준공", ": ’26. 11."],
]
const plan = (rows = PLAN) => rows.flatMap(([a, b], k) => [item(a, 71, 400 - k * 22, a.length * 12), item(b, 417, 400 - k * 22, 70)])
/** 읽은 차례에서 할 일 바로 뒤가 제 날짜인가 */
const paired = (texts: string[]) => PLAN.every(([a, b]) => texts[texts.indexOf(a) + 1] === b)
const order = (items: NormItem[]) => xyCutOrder(items, 15).flatMap(g => groupByY([...g].sort((p, q) => q.y - p.y || p.x - q.x)).flat()).map(i => i.text)

describe("PDF 쌍점으로 시작하는 값", () => {
  it("할 일마다 같은 줄의 값을 바로 뒤에 읽는다", () => {
    const got = order(plan())
    assert.ok(paired(got), got.join("|"))
  })

  it("제목 줄 오른쪽 끝에 단위 표기가 있어도 값은 제 할 일 뒤에 읽는다", () => {
    const got = order([...plan(), item("□ 연도별 투자계획", 57, 300, 130), item("(단위 : 백만 원)", 446, 295, 80)])
    assert.ok(paired(got), got.join("|"))
  })

  it("옆에 다른 단이 있어도 값은 제 할 일 뒤에 두고, 오른쪽 단 글만 따로 읽는다", () => {
    for (const right of ["오른쪽 단의 이어지는 글", "단위사업별 집행 실적"]) {
      const got = order([...plan(), item("왼쪽 단의 이어지는 글", 71, 312, 150), item(right, 417, 312, 160)])
      assert.ok(paired(got) && got.indexOf(right) === got.length - 1, got.join("|"))
    }
    // 사진 설명이 목록 줄 사이의 높이에 있어도 목록을 다 읽은 뒤에 읽는다
    const got = order([...plan(), item("사진 설명", 417, 389, 60), item("사진 출처", 417, 345, 60), item("왼쪽 단의 이어지는 글", 71, 312, 150), item("오른쪽 단의 이어지는 글", 417, 312, 160)])
    assert.deepEqual(got.slice(-4), ["왼쪽 단의 이어지는 글", "사진 설명", "사진 출처", "오른쪽 단의 이어지는 글"])
  })

  it("글머리가 없는 왼쪽 글은 오른쪽 글의 이름으로 보지 않는다 (차트 축 이름과 범례, ODL 183)", () => {
    const names = ["첫째 막대", "둘째 막대", "셋째 막대"], legend = [": 재현율", ": 정밀도", "평균"]
    const got = order(names.flatMap((t, k) => [item(t, 71, 400 - k * 22, 60), item(legend[k], 417, 400 - k * 22, 60)]))
    assert.deepEqual(got, [...names, ...legend])
  })

  it("글머리 없는 이름표도 값이 모두 쌍점으로 시작하면 한 줄씩 읽는다", () => {
    const names = ["회사명", "대표자", "소재지"], values = [": 가온상사", ": 김가온", ": 가온시 한빛로 1"]
    const got = order(names.flatMap((t, k) => [item(t, 71, 400 - k * 22, 60), item(values[k], 417, 400 - k * 22, 90)]))
    assert.deepEqual(got, names.flatMap((t, k) => [t, values[k]]))
  })

  it("쌍점 앞에 부호 값이 있어도 쌍점으로 시작하는 값과 같은 자리에서 시작하면 값이다", () => {
    const left = [item("• 첫째 비트", 71, 400, 70), item("• 둘째 비트", 71, 378, 70), item("• 셋째 비트", 71, 356, 70)]
    const right = [item(": 예약", 300, 400, 40), item("(0x01) : 있음", 301, 378, 80), item("(0x02) : 있음", 340, 356, 80)]
    assert.deepEqual([...listRows(left, right)].map(i => i.text), ["• 첫째 비트", ": 예약", "• 둘째 비트", "(0x01) : 있음"])
  })

  it("OCR 이 보기 두 줄을 쌍점 한 글자로 읽은 넓은 조각은 값이 아니다 (수능 국어)", () => {
    const left = ["① 왼쪽 단의 보기", "② 왼쪽 단의 보기"].map((t, k) => item(t, 71, 400 - k * 22, 200))
    const right = (w: number) => [item(":", 300, 400, w), item("② 오른쪽 단의 보기", 300, 378, 160)]
    assert.equal(listRows(left, right(160)).size, 0)
    // 값을 비워 둔 서식 줄("1. 명칭 :")의 쌍점은 값의 자리다
    assert.equal(listRows(left, right(4)).size, 4)
  })

  it("목록 위에 나란히 놓인 상자 글은 목록보다 먼저 읽는다", () => {
    const got = order([item("사업 내용", 90, 440, 60), item("2025년", 430, 440, 50), ...plan()])
    assert.ok(paired(got), got.join("|"))
    assert.deepEqual(got.slice(0, 2), ["사업 내용", "2025년"])
  })

  it("단 사이를 지나는 할 일과 그 값은 한 단에 둔다", () => {
    const long = item("○ 장애인 편의시설 설치 공사 발주", 71, 420, 260), when = item(": ’26. 5.", 417, 420, 70)
    const sides = frameColumnTextBands([long, when, ...plan(), item("오른쪽 단 글", 417, 300, 80)], [], 300)
    assert.deepEqual(sides.map(g => g.map(i => i.text)), [[long, when, ...plan()].map(i => i.text), ["오른쪽 단 글"]])
  })

  it("그림 설명이 선 단 옆의 목록도 값을 함께 읽는다", () => {
    const items = [...Array.from({ length: 22 }, (_, k) => item(k < 3 ? `- 할 일 ${k}` : `왼쪽 글 ${k}`, 57, 400 - k * 14, k < 3 ? 60 : 200, 9)),
      ...Array.from({ length: 24 }, (_, k) => item(k < 3 ? `: ’26. ${k + 1}.` : `오른쪽 글 ${k}`, 281, 400 - k * 14, k < 3 ? 50 : 238, 9))]
    const bands = figureColumnBands(items, [])?.map(g => g.map(i => i.text))
    assert.ok(bands && [0, 1, 2].every(k => bands[0].includes(`: ’26. ${k + 1}.`)), JSON.stringify(bands))
    assert.ok(bands[1].includes("오른쪽 글 3") && !bands[0].includes("오른쪽 글 3"))
  })

  it("목록 값이 더해져야만 보이는 단 사이는 단 사이가 아니다", () => {
    const left = Array.from({ length: 14 }, (_, k) => item(`○ 할 일 ${k}`, 71, 700 - k * 30, 180))
    const values = Array.from({ length: 8 }, (_, k) => item(`: ’26. ${k + 1}.`, 340, 700 - k * 30, 170))
    const notes = Array.from({ length: 5 }, (_, k) => item(`상자 글 ${k}`, 340, 445 - k * 30, 170))
    const rects = [...left, ...values, ...notes].map(({ x, y, w, h }) => ({ x, y, w, h }))
    assert.ok(detectColumnGutter(rects) !== null)
    assert.equal(columnGutter([...left, ...values, ...notes]), null)
    // 값이 아닌 글이면 두 단이다
    const prose = values.map((v, k) => ({ ...v, text: `오른쪽 글 ${k}` }))
    assert.equal(columnGutter([...left, ...prose, ...notes]), detectColumnGutter(rects))
  })

  it("값과 메모가 한 단처럼 보여도 할 일과 값을 한 줄로 읽는다", () => {
    const tasks = Array.from({ length: 12 }, (_, k) => item(`○ 할 일 ${k}`, 71, 700 - k * 30, 180))
    const values = Array.from({ length: 7 }, (_, k) => item(`: ’26. ${k + 1}.`, 340, 700 - k * 30, 170))
    const notes = Array.from({ length: 5 }, (_, k) => item(`메모 ${k}`, 340, 505 - k * 30, 170))
    const items = [...tasks, ...values, ...notes].sort((a, b) => b.y - a.y || a.x - b.x)
    assert.ok(detectColumnGutter(items.map(({ x, y, w, h }) => ({ x, y, w, h }))) !== null)
    const texts = extractPageBlocksFallback(items, 1, true).map(b => (b.text ?? "표").replace(/\s+/g, " "))
    for (const [k, v] of values.entries()) assert.ok(texts.some(t => t.startsWith(`○ 할 일 ${k} ${v.text}`)), JSON.stringify(texts))
  })

  it("한 단의 위쪽 절반이 상자여도 단 사이를 찾는다", () => {
    const left = Array.from({ length: 14 }, (_, k) => item(k ? `왼쪽 글 ${k}` : "○ 접수 기간", 60, 340 - k * 20, 220, 11))
    const right = (first: string) => Array.from({ length: 32 }, (_, k) => item(`오른쪽 글 ${k}`, 310, 727 - k * 20, 220, 11)).concat(item(first, 310, 340, 220, 11))
    const upper = [{ x: 60, y: 370, w: 220, h: 360 }]
    // 목록 줄을 빼고 다시 볼 때도 상자를 함께 본다
    for (const first of ["오른쪽 단의 줄", ": ’26. 1."]) {
      assert.equal(columnGutter([...left, ...right(first)]), null)
      assert.ok(columnGutter([...left, ...right(first)], upper) !== null, first)
    }
  })

  it("값의 자리는 열이 아니다: 할 일·담당 부서·날짜 세 조각을 세 열로 보지 않는다", () => {
    const lines = (date: string) => groupByY(PLAN.flatMap(([a], k) => [item(a, 71, 400 - k * 22, 100), item("(기획예산과)", 230, 400 - k * 22, 80), item(date, 417, 400 - k * 22, 60)]))
    assert.equal(detectColumns(lines(": ’26. 1.")), null)
    assert.deepEqual(detectColumns(lines("’26. 1.")), [71, 230, 417])
    // 위쪽 상자 띠가 세 자리를 만들어도, 목록 줄이 날짜 조각까지 더해야 세 자리를 채우면 열이 아니다
    const band = [430, 452, 474].flatMap(y => [item("2025년", 324, y, 41), item("2026년", 463, y, 41)])
    const dated = PLAN.flatMap(([t], k) => [item(t, 71, 400 - k * 22, 100), item(":", 330, 400 - k * 22, 4), item("’26.", 338, 400 - k * 22, 24), item(`${k + 1}.`, 463, 400 - k * 22, 12)])
    assert.equal(detectColumns(groupByY([...band, ...dated].sort((p, q) => q.y - p.y))), null)
    // 날짜가 월·일로 나뉘어 와도 숫자 조각은 앞 쌍점의 값이고, 값 뒤에 글로 시작하는 조각은 제 열이다
    const split = (...tail: string[]) => groupByY(PLAN.flatMap(([a], k) => [item(a, 71, 400 - k * 22, 100), item(": ’26.", 230, 400 - k * 22, 30), ...tail.map((t, n) => item(t, 330 + n * 90, 400 - k * 22, 40))]))
    assert.equal(detectColumns(split("1.", "2.")), null)
    assert.deepEqual(detectColumns(split("기획팀", "김가온")), [71, 330, 420])
  })

  it("이름과 쌍점 값이 든 줄이 있으면 표가 아니라 목록이다", () => {
    assert.deepEqual(detectClusterTables(plan(), 1), [])
    // 이름이 길어 값과 가까운 줄은 한 칸에 통째로 든다
    assert.deepEqual(detectClusterTables([...plan(), item("○ 장애인 편의시설 설치 및 유지보수 공사 발주 : ’26. 5.", 71, 312, 416)], 1), [])
    // 위에 제목 줄이 있어도, 날짜의 월·일이 다른 칸으로 나뉘어도 같다
    assert.deepEqual(detectClusterTables([item("추진 내용", 71, 422, 60), item("추진 시기", 417, 422, 60), ...plan()], 1), [])
    const split = PLAN.flatMap(([a], k) => [item(a, 71, 400 - k * 22, 100), item(": ’26.", 330, 400 - k * 22, 30), item(`${k + 1}.`, 400, 400 - k * 22, 12), item(`${k + 2}.`, 450, 400 - k * 22, 12)])
    assert.deepEqual(detectClusterTables(split, 1), [])
  })

  it("목록 줄이 하나뿐이어도 위의 상자 띠나 밑의 담당자 줄과 한 표가 되지 않는다", () => {
    const boxes = [["2025년", "2026년"], ["320건", "330건"], ["3,900개소", "4,000개소"]].flatMap((r, k) => r.map((t, c) => item(t, 150 + c * 220, 500 - k * 18, 60)))
    const staff = [item("기획실", 68, 312, 40), item("기획팀장 김가온", 228, 312, 90), item("담당자 이나래", 428, 312, 80)]
    const budget = item("○ 사 업 비 : 40억 원", 71, 420, 140), target = [item("○ 대", 71, 400, 30), item("상 : 2,583개소", 150, 400, 100)]
    assert.deepEqual(detectClusterTables([...boxes, item("□ 사업개요", 57, 440, 80), budget, ...target], 1), [])
    assert.deepEqual(detectClusterTables([...plan(PLAN.slice(0, 1)), ...staff.map(i => ({ ...i, y: 378 })), ...staff.map(i => ({ ...i, y: 356 }))], 1), [])
  })

  it("표에 낀 단위 표기와 참고 줄은 목록 줄이 아니다", () => {
    const rows = [["구분", "2025년", "2026년"], ["첫째 연구", "가온 연구소", "나래 연구소"], ["둘째 연구", "가온 대학교", "나래 대학교"], ["셋째 연구", "다온 연구소", "라온 연구소"]]
    const at = (k: number) => 420 - k * 24
    for (const note of [item("(단위 : 억 원)", 417, at(1), 60, 12), item("※ 자료 : 가온시 결산서", 71, at(1), 130, 12), item("* 셋째 연구 : 새로 시작", 71, at(1), 130, 12)]) {
      const items = rows.flatMap((r, k) => r.map((t, c) => item(t, [71, 230, 417][c], at(k ? k + 1 : 0), t.length * 7, 12)))
      const cells = detectClusterTables([...items, note], 1)[0]?.table.cells.map(row => row.map(c => c.text).filter(t => t))
      assert.deepEqual(cells, [rows[0], [note.text], ...rows.slice(1)], note.text)
    }
  })

  it("두 칸 이상 찬 행이 하나뿐이면 표가 아니지만, 그 행이 머리 행이면 표다", () => {
    const row = (y: number, ...cells: Array<[string, number, number]>) => cells.map(([t, x, w]) => item(t, x, y, w, 10))
    const head = row(400, ["넣은 물질", 60, 60], ["가라앉은 덩어리의 크기와 빠르기", 230, 190])
    const names = ["칼륨", "나트륨", "칼슘", "비교"].flatMap((t, k) => row(384 - k * 16, [t, 60, 30]))
    assert.deepEqual(detectClusterTables([...head, ...names], 1)[0]?.table.cells[0].map(c => c.text), ["넣은 물질", "가라앉은 덩어리의 크기와 빠르기"])
    // 쪽 끝의 담당자 줄이 바로 위의 본문 줄, 밑의 쪽 번호와 묶인 후보. 열 자리는 쪽 위의 날짜와 단위 표기에서 왔다
    const foot = [item("산책로 조성 공사", 94, 350, 161), item("26. 10.", 442, 350, 44), item("사업비 투자계획", 91, 308, 128), item("(단위: 백만 원)", 456, 308, 83),
      item("❍", 73, 132, 15), item("주민과 방문객이 함께 이용하는 산책 환경을 만들어 관광 활성화에 이바지", 96, 132, 443),
      item("자연 환경과 연계한 체험 거리", 94, 104, 259), item("를 늘", 362, 104, 33), item("려 감", 391, 104, 33), item(".", 437, 104, 13),
      item("관광정책실", 68, 71, 55, 11), item("담당자 이나래", 428, 71, 116, 11), item("- 136 -", 286, 38, 40, 10)]
    assert.deepEqual(detectClusterTables(foot, 1), [])
  })

  it("열이 맞아도 표가 되지 않은 글은 줄마다 한 문단이다", () => {
    // 할 일·값·부서·담당자가 줄마다 같은 자리에 있어 세 열이 보이지만 쌍점 값 목록이라 표가 아니다
    const rows = PLAN.flatMap(([a, b], k) => [item(a, 71, 400 - k * 22, 100), item(b, 230, 400 - k * 22, 60), item("기획팀", 330, 400 - k * 22, 36), item("김가온", 420, 400 - k * 22, 36)])
    assert.deepEqual(detectColumns(groupByY(rows)), [71, 330, 420])
    const blocks = extractPageBlocksFallback(rows, 1)
    assert.deepEqual(blocks.map(b => (b.text ?? "표").replace(/\s+/g, " ")), PLAN.map(([a, b]) => `${a} ${b} 기획팀 김가온`))
    // 날짜가 조각으로 온 목록도 열 표가 되지 않는다
    const split = PLAN.flatMap(([a], k) => [item(a, 71, 400 - k * 22, 100), item(": ’26.", 330, 400 - k * 22, 30), item(`${k + 1}.`, 400, 400 - k * 22, 12), item(`${k + 2}.`, 450, 400 - k * 22, 12)])
    assert.deepEqual(extractPageBlocksFallback(split, 1).map(b => b.type), PLAN.map(() => "paragraph"))
  })

  it("쪽 글로 내면 할 일과 값이 한 문단에 있다", () => {
    const texts = extractPageBlocksFallback([item("□ 추진계획", 57, 430, 80), ...plan()], 1).map(b => b.text ?? "")
    for (const [a, b] of PLAN) assert.ok(texts.some(t => t.includes(a.replace("○ ", "")) && t.includes(b)), JSON.stringify(texts))
  })
})
