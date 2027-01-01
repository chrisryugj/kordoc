import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { PageRead } from "../src/ocr/page-read.js"
import { DEFAULT_OCR_TUNING } from "../src/ocr/engine-params.js"
import { fractionText } from "../src/ocr/fractions.js"
import type { Box } from "../src/ocr/crop.js"

// 300×60 흰 바탕의 한 줄. 글자 칸 30px(stepPx 10, 칸 k 가운데 = steps 3k+1 → x 30k+15), 한글 높이 36
const W = 300, H = 60
type Put = (x0: number, y0: number, x1: number, y1: number) => void
const page = (draw: (put: Put) => void) => {
  const rgba = new Uint8Array(W * H * 4).fill(255)
  draw((x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) rgba.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3) })
  return rgba
}
const hangul = (put: Put, ...cells: number[]) => { for (const k of cells) { put(30 * k + 3, 12, 30 * k + 7, 48); put(30 * k + 3, 44, 30 * k + 27, 48) } }
/** 칸 k 의 분수: 가로줄 폭 14, 위아래 수는 키 12 */
const fraction = (put: Put, k: number) => {
  const x = 30 * k + 8
  put(x + 5, 15, x + 8, 27); put(x, 29, x + 14, 31); put(x + 2, 33, x + 12, 36); put(x + 2, 33, x + 5, 45); put(x + 2, 42, x + 12, 45)
}
/** 줄 상자는 line 으로, 키 20px 아래 상자는 위·아래 차례로 parts 로 읽는 가짜 인식기 */
async function read(rgba: Uint8Array, line: { text: string; steps: number[] }, parts: [string, string], confidence = 0.95) {
  const asked: Box[] = []
  const reader = new PageRead(async jobs => jobs.map(j => {
    if (j.box.h > 20) return { ...line, confidence: 0.95, stepPx: 10 }
    asked.push(j.box)
    return { text: parts[j.box.y < 28 ? 0 : 1], confidence, steps: [0], stepPx: 10 }
  }), rgba, W, H, { ...DEFAULT_OCR_TUNING, tightBoxes: false }, { limit: 0, near: false } as never)
  const items = await reader.lines([{ x: 0, y: 4, w: W, h: 52 }], [])
  return { text: items.map(i => i.text).join("\n"), asked }
}
const at = (...cells: number[]) => cells.map(k => 3 * k + 1)

describe("위아래로 쌓은 분수 (#538)", () => {
  const rgba = page(put => { hangul(put, 0, 1, 5, 6, 7); fraction(put, 3) })

  it("한 글자로 잘못 읽은 분수를 위·아래로 나눠 읽어 1/2 로 적는다", async () => {
    const { text, asked } = await read(rgba, { text: "월급 2 개월수", steps: [1, 4, 7, 10, 13, 16, 19, 22] }, ["1", "2"])
    assert.equal(text, "월급 1/2 개월수")
    assert.equal(asked.length, 2)
  })
  it("빠뜨린 분수는 앞뒤 글자 사이에 넣고 벌어진 쪽을 띄운다", async () => {
    assert.equal((await read(rgba, { text: "월급개월수", steps: at(0, 1, 5, 6, 7) }, ["3", "4"])).text, "월급 3/4 개월수")
    assert.equal((await read(rgba, { text: "월급 개월수", steps: [1, 4, 10, 16, 19, 22] }, ["3", "4"])).text, "월급 3/4 개월수")
  })
  it("바로 옆이 숫자면 띄워 적는다 — 붙이면 2½ 이 21/2 로 다른 수가 된다", async () => {
    const tight = page(put => { hangul(put, 0, 1); put(85, 12, 97, 48); fraction(put, 3); put(125, 12, 137, 48); hangul(put, 5, 6) })
    assert.equal((await read(tight, { text: "월급23개월", steps: [1, 4, 8, 12, 16, 19] }, ["1", "2"])).text, "월급2 1/2 3개월")
    assert.equal((await read(tight, { text: "월급2x3개월", steps: [1, 4, 8, 10, 12, 16, 19] }, ["1", "2"])).text, "월급2 1/2 3개월")
  })
  it("분수 바로 옆의 연산 기호는 지우지 않는다", async () => {
    // 분수는 x 98~112. 자리 9 는 x 95, 11 은 x 115
    assert.equal((await read(rgba, { text: "월급=개월수", steps: [1, 4, 9, 16, 19, 22] }, ["2", "3"])).text, "월급= 2/3 개월수")
    assert.equal((await read(rgba, { text: "월급x개월수", steps: [1, 4, 11, 16, 19, 22] }, ["1", "4"])).text, "월급 1/4 x개월수")
    assert.equal((await read(rgba, { text: "월급x개월수", steps: [1, 4, 10, 16, 19, 22] }, ["1", "4"])).text, "월급 1/4 개월수")
  })
  it("이웃한 글 상자 둘이 분수에서 겹치면 온전히 보이는 상자에만 적는다", async () => {
    const reader = new PageRead(async jobs => jobs.map(j => {
      const of = (text: string, steps: number[]) => ({ text, steps, confidence: 0.95, stepPx: 10 })
      return j.box.h <= 20 ? of(j.box.y < 28 ? "1" : "2", [0]) : j.box.x === 0 ? of("월급1", at(0, 1, 3)) : of("2개월", at(0, 2, 3))
    }), page(put => { hangul(put, 0, 1, 5, 6); fraction(put, 3) }), W, H, { ...DEFAULT_OCR_TUNING, tightBoxes: false }, { limit: 0, near: false } as never)
    const items = await reader.lines([{ x: 0, y: 4, w: 110, h: 52 }, { x: 90, y: 4, w: 150, h: 52 }], [])
    assert.equal(items.map(i => i.text).join(" "), "월급 1/2 개월")
  })
  it("그 자리를 영문·한자로 읽었으면 나눠 읽지 않는다 — e·H 도 가운데 가로줄이 있다", async () => {
    for (const c of ["e", "H", "三"]) {
      const { text, asked } = await read(rgba, { text: `월급${c}개월수`, steps: at(0, 1, 3, 5, 6, 7) }, ["1", "2"])
      assert.deepEqual([text.replace(/ /g, ""), asked.length], [`월급${c}개월수`, 0])
    }
  })
  it("한글 한 자로 읽은 좁은 자리는 두 수가 또렷하고 1 보다 작은 분수일 때만 바꾼다 — ½ 을 늘 로 읽었다", async () => {
    const line = { text: "월급늘개월수", steps: at(0, 1, 3, 5, 6, 7) }
    const text = async (parts: [string, string], confidence?: number) => (await read(rgba, line, parts, confidence)).text.replace(/ /g, "")
    assert.equal(await text(["1", "2"]), "월급1/2개월수")
    assert.equal(await text(["1", "2"], 0.8), "월급늘개월수")
    assert.equal(await text(["3", "2"]), "월급늘개월수")
    assert.equal(await text(["0", "2"]), "월급늘개월수")
  })
  it("위·아래가 수로 읽히지 않거나 확신이 낮으면 읽은 글 그대로 둔다", async () => {
    const line = { text: "월급2개월수", steps: at(0, 1, 3, 5, 6, 7) }
    assert.equal((await read(rgba, line, ["ㄱ", "2"])).text, "월급2개월수")
    assert.equal((await read(rgba, line, ["1", "2"], 0.3)).text, "월급2개월수")
  })
  it("잉크가 번져 두 수와 가로줄이 맞닿은 분수는 가로줄이 두 수보다 넓고 두 수가 또렷할 때만 바꾼다", async () => {
    const line = { text: "월급2개월수", steps: at(0, 1, 3, 5, 6, 7) }
    const joined = (wide: number) => page(put => {
      hangul(put, 0, 1, 5, 6, 7)
      put(102 - wide, 15, 106 + wide, 29); put(98, 29, 112, 31); put(102 - wide, 31, 106 + wide, 45)
    })
    assert.equal((await read(joined(1), line, ["1", "4"])).text, "월급 1/4 개월수")
    assert.equal((await read(joined(1), line, ["1", "4"], 0.8)).text, "월급2개월수")
    assert.equal((await read(joined(1), line, ["3", "2"])).text, "월급2개월수")
    // 8·e 처럼 위아래가 가로줄만큼 넓은 글자
    assert.equal((await read(joined(4), line, ["1", "4"])).asked.length, 0)
  })
  it("가로줄이 없거나 위아래 한쪽뿐인 모양은 분수가 아니다", async () => {
    const line = { text: "월급2개월수", steps: at(0, 1, 3, 5, 6, 7) }
    const two = page(put => { hangul(put, 0, 1, 5, 6, 7); put(103, 15, 106, 27); put(100, 33, 110, 45) })
    const under = page(put => { hangul(put, 0, 1, 5, 6, 7); put(103, 15, 106, 40); put(98, 42, 112, 44) })
    for (const g of [two, under]) assert.equal((await read(g, line, ["1", "2"])).asked.length, 0)
  })
  it("빗금 분수는 왼쪽 위와 오른쪽 아래를 따로 읽는다 — ¼ 을 14 로 읽었다", async () => {
    const slash = page(put => {
      hangul(put, 0, 1, 5, 6, 7)
      put(97, 14, 100, 28)
      for (let y = 14; y < 46; y++) put(118 - Math.round((y - 14) * 0.6), y, 120 - Math.round((y - 14) * 0.6), y + 1)
      put(112, 32, 114, 41); put(112, 39, 122, 41); put(118, 32, 121, 46)
    })
    const { text, asked } = await read(slash, { text: "월급14개월수", steps: [1, 4, 10, 11, 16, 19, 22] }, ["1", "4"])
    assert.deepEqual([text, asked.length], ["월급 1/4 개월수", 2])
    assert.equal((await read(slash, { text: "월급¼개월수", steps: at(0, 1, 3, 5, 6, 7) }, ["1", "4"])).text, "월급¼개월수")
  })
  it("분자·분모는 서로 다른 한두 자리 수이고 분모는 1 이 아니다. 가는 세로획 하나는 분자 1 이다", () => {
    const wide = { x: 0, y: 0, w: 10, h: 12 }, thin = { ...wide, w: 4 }
    const text = (top: string, bottom: string, part = wide) => fractionText({ parts: [part, wide], strict: false }, [top, bottom].map(t => ({ text: t, confidence: 0.95 })), 0.5)
    assert.deepEqual([["1", "2"], [" 3", "10 "], ["1", "1"], ["3", "3"], ["0", "2"], ["l", "2"], ["100", "3"]].map(([a, b]) => text(a, b)), ["1/2", "3/10", null, null, null, null, null])
    assert.deepEqual([text("|", "2", thin), text("", "4", thin), text("2", "|", thin)], ["1/2", "1/4", null])
  })
})
