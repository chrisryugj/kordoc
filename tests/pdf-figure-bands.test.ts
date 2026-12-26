/**
 * 그림 옆 단 가르기(page-regions figureColumnBands) — 그림·캡션이 한쪽 단에 서고 다른 단에 본문이 흐르는 쪽.
 * 한 단 끝줄이 옆 단 맨 아래보다 아래면 꼬리(쪽 꼬리말)로 두 단 뒤에 읽는다. 같은 단 줄 간격으로 이어진 줄은 꼬리가 아니다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { figureColumnBands } from "../src/pdf/page-regions.js"
import { xyCutOrder } from "../src/pdf/xy-cut.js"
import type { NormItem } from "../src/pdf/text-line.js"

const item = (text: string, x: number, y: number, w: number, fontSize = 9): NormItem =>
  ({ text, x, y, w, h: fontSize, fontSize, fontName: "f", isHidden: false })

describe("figureColumnBands — 단 끝줄과 쪽 꼬리말", () => {
  it("옆 단 캡션보다 아래로 내려온 문단 끝 두 줄은 그 단과 함께 읽는다 (ODL 133)", () => {
    // 왼 단 본문 14pt 간격, 오른 단 그림 + 캡션 세 줄(212~232), 아래 전폭 문단
    const left = Array.from({ length: 18 }, (_, k) => item(`body line ${k}`, 56.69, 446.77 - k * 14, 273.61))
    const items = [
      item("Sportfishing. Among those who fish for sport, only 27% of U.S. anglers are female", 56.69, 470, 462.61),
      ...left,
      item("respond, “Whatever I’m fishing for,” and her favorite place to fish", 56.69, 194.77, 273.61),
      item("was “Wherever I am.”", 56.69, 180.77, 88.16),
      item("Figure 7.5: Georgina Ballantine holds the British", 339.31, 231.64, 173.34, 8),
      item("record for a 64-pound rod-caught salmon from", 339.31, 222.04, 170.05, 8),
      item("River Tay, Scotland in 1922.", 339.31, 212.44, 99.09, 8),
      item("Most avid bass anglers can identify Roland Martin, Bill Dance, and Jimmy Houston, who dominated competitive", 56.69, 157.77, 462.61),
    ]
    const bands = figureColumnBands(items, [{ x: 339.31, y: 245, w: 180, h: 190 }])
    assert.ok(bands)
    const texts = bands.map(g => g.map(i => i.text))
    const column = texts.findIndex(g => g.includes("body line 17"))
    assert.ok(texts[column].includes("was “Wherever I am.”"), JSON.stringify(texts))
    assert.ok(texts.findIndex(g => g.some(t => t.startsWith("Figure 7.5"))) > column)
  })

  it("큰 틈 뒤 쪽 꼬리말은 두 단 뒤로 (ODL 140 \"312 | Grouper …\")", () => {
    const items = [
      ...Array.from({ length: 22 }, (_, k) => item(`left ${k}`, 56.69, 400 - k * 14, 220)),
      ...Array.from({ length: 24 }, (_, k) => item(`right ${k}`, 280.94, 400 - k * 14, 238.36)),
      item("312 | Grouper and Spawning Aggregations", 56.69, 39.82, 158.28, 8),
    ]
    const bands = figureColumnBands(items, [])
    assert.ok(bands)
    const texts = bands.map(g => g.map(i => i.text))
    assert.deepEqual(texts.at(-1), ["312 | Grouper and Spawning Aggregations"])
    assert.ok(texts[0].includes("left 21") && texts[1].includes("right 23"), JSON.stringify(texts.map(g => g.slice(-1))))
  })

  it("전폭 줄의 반 토막 하나는 단이 아니다 — 낱말 틈에서 가르지 않는다 (KS X ISO 704 21쪽)", () => {
    // 위 전폭 본문 아홉 줄, 첫 낱말만 11pt 로 잡혀 전폭으로 안 잡힌 문단 끝 줄(양쪽 정렬 낱말 틈 6.8pt), 왼쪽만 있는 마지막 줄, 쪽 번호
    const words: Array<[string, number, number]> = [["확장", 63.9, 19], ["에는", 82.9, 19], ["‘광마우스’의", 108.7, 53.2], ["확장이", 168.6, 28.5],
      ["포함되는데,", 203.9, 50.3], ["이는", 260.9, 19], ["‘컴퓨터", 286.7, 31.3], ["마우스’로", 324.9, 40.8], ["분류된", 372.4, 28.6], ["일부", 407.7, 19],
      ["객체가", 433.6, 28.5], ["‘광마우스’로도", 468.8, 62.7]]
    const items = [
      ...Array.from({ length: 9 }, (_, k) => item(`full line ${k}`, 63.9, 400 - k * 16, 467.6, 10)),
      ...words.map(([t, x, w], k) => item(t, x, 155.3, w, k === 0 ? 11 : 10)),
      item("분류될 수 있기 때문이다(아래 보기 1 참조).", 63.9, 139.2, 196.8, 10),
      item("12", 63.9, 56.3, 12.2, 11),
    ]
    const bands = figureColumnBands(items, [])
    const band = (t: string) => bands?.findIndex(g => g.some(i => i.text === t)) ?? -1
    assert.equal(band("이는"), band("‘컴퓨터"), JSON.stringify(bands?.map(g => g.map(i => i.text))))
  })

  /** "앞말 → 뒷말" 줄 rows 와 그 위의 전폭 본문 열 줄. 화살표는 x 274, 뒷말은 x 288 에서 시작한다 */
  const arrows = (rows: Array<[string, string]>) => [
    ...Array.from({ length: 10 }, (_, k) => item(`full line ${k}`, 85, 400 - k * 16, 390, 10)),
    ...rows.flatMap(([a, b], k) => [...(a ? [item(a, 105, 201 - k * 16, 100, 10)] : []), item(b, 288, 201 - k * 16, 106, 10)]),
    // 화살표는 뒷말과 다른 글꼴이라 글 뒤에 따로 온 조각이고 밑줄이 1pt 낮다
    ...rows.flatMap(([a, b], k) => a && b !== "오른쪽 단 글" ? [item(["→", "⇢", "⇨", "➠"][k % 4], 274, 200 - k * 16, 10, 10)] : []),
  ]
  const joined = (groups: NormItem[][], a: string, b: string) => groups.some(g => g.some(i => i.text === a) && g.some(i => i.text === b))

  it("앞말마다 화살표 뒷말이 같은 줄에 놓인 목록은 두 단이 아니다", () => {
    const list: Array<[string, string]> = [["● 공직선거관리규칙", "규칙"], ["● 지방교육자치법", "교자법"], ["", "(부칙 포함)"], ["● 선거관리위원회", "선관위"]]
    assert.equal(figureColumnBands(arrows(list), []), null)
    const cut = xyCutOrder(arrows(list).slice(10), 15)
    for (const [a, b] of list) if (a) assert.ok(joined(cut, a, b), JSON.stringify(cut.map(g => g.map(i => i.text))))
    // 화살표 없는 줄이 하나라도 나란하면 두 단이다
    const columns = figureColumnBands(arrows([...list, ["왼쪽 단 글", "오른쪽 단 글"]]), [])
    assert.ok(columns && !joined(columns, "● 공직선거관리규칙", "규칙"))
  })
})
