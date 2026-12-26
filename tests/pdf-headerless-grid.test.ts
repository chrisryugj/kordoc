import { describe, it } from "node:test"
import assert from "node:assert/strict"
import type { NormItem } from "../src/pdf/text-line.js"
import { extractPageBlocksFallback } from "../src/pdf/page-fallback.js"
import { detectHeaderlessGrids } from "../src/pdf/cluster-grid.js"
import { budget } from "./time-budget.js"

/** 낱말마다 조각 하나. 한글 11pt, 숫자·부호 6pt, 빈칸 4pt */
const words = (x: number, y: number, text: string, fontName = "f1"): NormItem[] => {
  const out: NormItem[] = []
  for (const word of text.split(" ")) {
    const w = [...word].reduce((n, c) => n + (/[가-힣]/.test(c) ? 11 : 6), 0)
    out.push({ text: word, x, y, w, h: 11, fontSize: 11, fontName, isHidden: false, hasSpaceBefore: out.length > 0 })
    x += w + 4
  }
  return out
}
const NAMES = ["홍길동", "김가온", "이나래", "박다온"]
/** 머리 줄 없는 명부: 이름 | 주소(두 줄이면 동·호가 다음 줄) | 관계 */
const roster = (wrapped: boolean, n = 4, font = "f1"): NormItem[] => NAMES.slice(0, n).flatMap((name, i) => {
  const y = 740 - i * 40
  return [...words(50, y, name, font), ...words(150, y, `가온시 한빛구 자양로 ${117 + i}${wrapped ? "," : ""}`, font),
    ...(wrapped ? words(150, y - 14, `${101 + i}동 ${1004 + i}호`, font) : []), ...words(470, y, i ? "세대원" : "세대주", font)]
})
const texts = (items: NormItem[]): string[][] => extractPageBlocksFallback(items, 1, true).flatMap(b => b.table?.cells.map(r => r.map(c => c.text)) ?? [])

describe("머리 줄 없는 격자", () => {
  it("모든 줄이 같은 세 자리에 놓인 명부를 표로 읽는다", () => {
    assert.deepEqual(texts(roster(false)), NAMES.map((n, i) => [n, `가온시 한빛구 자양로 ${117 + i}`, i ? "세대원" : "세대주"]))
  })
  it("칸 안에서 꺾인 둘째 줄은 그 칸에 넣는다", () => {
    assert.deepEqual(texts(roster(true)), NAMES.map((n, i) => [n, `가온시 한빛구 자양로 ${117 + i}, ${101 + i}동 ${1004 + i}호`, i ? "세대원" : "세대주"]))
  })
  it("두 줄뿐이면 표로 보지 않는다", () => {
    assert.deepEqual(texts(roster(false, 2)), [])
  })
  it("긴 글이 든 열이 둘 이상이면 세 단 본문이라 표로 보지 않는다", () => {
    const line = ["우리 시는 올해 예산을 늘려", "복지 시설을 새로 짓기로", "하고 부지를 찾고 있으며"]
    assert.deepEqual(texts([0, 1, 2, 3, 4].flatMap(i => [40, 220, 400].flatMap((x, c) => words(x, 700 - i * 16, line[(i + c) % 3])))), [])
  })
  it("전화번호처럼 숫자가 긴 열은 긴 글로 세지 않는다", () => {
    const items = NAMES.flatMap((name, i) => [...words(50, 700 - i * 20, name), ...words(150, 700 - i * 20, `010-1234-${5670 + i}`), ...words(300, 700 - i * 20, `가온시 한빛구 자양로 ${117 + i}`)])
    assert.deepEqual(detectHeaderlessGrids(items, 1).map(t => t.table.rows), [4])
  })
  it("어느 끝도 맞지 않는 열이 있으면 격자가 아니다", () => {
    const items = [0, 1, 2, 3].flatMap(i => [...words(50, 700 - i * 20, "가온시"), ...words(200 + i * 13, 700 - i * 20, "한빛구"), ...words(400, 700 - i * 20, "자양로")])
    assert.deepEqual(detectHeaderlessGrids(items, 1), [])
  })
  it("정렬이 다른 첫 줄은 빼고 격자를 찾는다", () => {
    const items = [...words(62, 760, "가"), ...words(230, 760, "나"), ...words(480, 760, "다"), ...roster(false)]
    assert.deepEqual(detectHeaderlessGrids(items, 1).map(t => t.table.rows), [4])
  })
  it("다음 줄이 멀리 떨어져 있거나 옆 열을 침범하면 거기서 끝난다", () => {
    const far = [...roster(false), ...words(50, 400, "최라온"), ...words(150, 400, "가온시 한빛구 자양로 121"), ...words(470, 400, "세대원")]
    assert.deepEqual(detectHeaderlessGrids(far, 1).map(t => t.table.rows), [4])
    const wide = [...roster(false), ...words(50, 606, "이 명부는 가온시 한빛구 주민센터가 만들었다")]
    assert.deepEqual(detectHeaderlessGrids(wide, 1).map(t => t.table.rows), [4])
    assert.ok(!JSON.stringify(detectHeaderlessGrids(wide, 1)[0].table).includes("주민센터"))
    const below = [...roster(false), ...words(50, 590, "이상")]
    assert.ok(!JSON.stringify(detectHeaderlessGrids(below, 1)[0].table).includes("이상"))
  })
  it("열 자리가 다른 격자가 이어지면 따로 낸다", () => {
    const next = NAMES.flatMap((name, i) => [...words(95, 580 - i * 20, name), ...words(350, 580 - i * 20, `${20 + i}`), ...words(540, 580 - i * 20, "참석")])
    assert.deepEqual(detectHeaderlessGrids([...roster(false), ...next], 1).map(t => t.table.rows), [4, 4])
  })
  it("열끼리 겹치면 격자가 아니다", () => {
    const line = (y: number, spans: [number, number][]) => spans.map(([x, w]) => ({ ...words(x, y, "가온")[0], w }))
    const items = [0, 1, 2, 3].flatMap(i => line(700 - i * 20, i % 2 ? [[50, 30], [245, 10], [290, 140]] : [[50, 30], [200, 100], [330, 60]]))
    assert.deepEqual(detectHeaderlessGrids(items, 1), [])
  })
  it("두 열은 다른 판정에 맡긴다", () => {
    assert.deepEqual(detectHeaderlessGrids(NAMES.flatMap((name, i) => [...words(50, 700 - i * 20, name), ...words(200, 700 - i * 20, "세대원")]), 1), [])
  })
  it("표 감지를 끄면 글로 낸다", () => {
    assert.ok(extractPageBlocksFallback(roster(false), 1, true, false).every(b => b.type !== "table"))
  })
  it("다른 판정이 더 잘게 나눈 표를 가로막지 않는다", () => {
    const ls = (y: number, user: string, group: string) => ["dr-xr-xr-x", "0", user, group, "0", "Jan", "00", "00:00", "0"]
      .map((text, c) => ({ ...words([50, 120, 135, 185, 240, 250, 275, 295, 330][c], y, text)[0], w: text.length * 5, fontSize: 10, h: 10 }))
    const items = [0, 1, 2, 3, 4].flatMap(i => ls(700 - i * 16, i % 2 ? "root" : "liw", i % 2 ? "root" : "users"))
    assert.deepEqual(detectHeaderlessGrids(items, 1).map(t => t.table.cols), [3])
    // 본문 줄이 위에 있으면 쪽 전체가 아니라 읽기 순서로 나눈 덩이에서 표를 찾는다
    const prose = [0, 1, 2].flatMap(i => words(50, 800 - i * 14, "다음은 명령을 실행했을 때 화면에 나오는 글이다 자세한 설명은 뒤에 적는다"))
    for (const page of [items, [...prose, ...items]]) {
      const cols = extractPageBlocksFallback(page, 1, true).flatMap(b => b.table?.cols ?? [])
      assert.ok(cols.length > 0 && cols.every(n => n === 9), String(cols))
    }
  })
  it("격자가 아닌 줄이 만 개 넘어도 줄 수에 비례해 끝난다", () => {
    const items = Array.from({ length: 16000 }, (_, i) => [...words(50, 1e6 - i * 14, "가온시"), ...words(200 + (i * 7) % 40, 1e6 - i * 14, "한빛구"), ...words(400, 1e6 - i * 14, "자양로")]).flat()
    const t = performance.now()
    assert.deepEqual(detectHeaderlessGrids(items, 1), [])
    assert.ok(performance.now() - t < budget(1000))
  })
  it("OCR 글은 종전 판정을 그대로 쓴다", () => {
    assert.deepEqual(texts(roster(false, 4, "ocr")), [])
  })
})
