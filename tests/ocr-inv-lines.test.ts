/** 줄 가르기·표지의 숨은 불변조건. 식으로 닫히는 것은 bench/ocr-proofs/lines.smt2 가 증명하고, 여기서는 진짜 함수를 돌려 본다 */

import { it } from "node:test"
import assert from "node:assert/strict"
import { type Gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { type OcrItem, closingParens, joinGapLeaders, midBlankRow, placeholderSquares, rereadDecimalPair, rowHeadBoxes, rowHeadDashes, rowTailBoxes, valleyRow } from "../src/ocr/engine.js"
import { components, grayAt } from "../src/ocr/ink.js"
import {
  type Band, checkboxFrames, edgeTrim, grayCrop, inkBounds, inkMap, inkStats, leaderRuns, leadingBullet, splitRowBands, stackedGlyphBands, tallInkRuns, valleyBands,
} from "../src/ocr/line-split.js"

const read = (text: string, x: number, y: number, w: number, h: number): OcrItem => ({ text, x, y, w, h, confidence: 0.9 })
const crop = (p: Paper) => { const gray = p.gray(); return [gray, p.w, p.h, inkStats(gray)] as const }
/** 값 n 개를 늘어놓는 모든 꼴 */
const tuples = (values: number[], n: number): number[][] => (n ? tuples(values, n - 1).flatMap(t => values.map(v => [...t, v])) : [[]])

// ─── 휘도와 잉크 ───

it("잉크는 어두운 잉크면 문턱 이하, 밝은 잉크면 문턱 초과인 휘도다. 문턱·극성·휘도 전부에서 열 지도와 성분 번호가 같은 판정을 쓴다", () => {
  const shades = Uint8Array.from({ length: 256 }, (_, v) => v)
  for (let threshold = 0; threshold < 256; threshold++) for (const darkInk of [true, false]) {
    const ink = { threshold, darkInk, contrast: 1, inkRatio: 0.5 }, { on, cols } = inkMap(shades, 256, 1, ink), { label } = components(shades, 256, 1, ink)
    assert.ok(shades.every(v => { const want = v <= threshold === darkInk; return on(v, 0) === want && cols[v] === +want && label[v] > 0 === want }), `${threshold} ${darkInk}`)
  }
}) // lines-09

it("한 색 상자는 문턱 127·대비 0 이라 127 이하 색이면 통째로 잉크이고, 두 색부터는 문턱 양쪽에 화소가 있어 대비가 1 이상, 잉크 비율이 0 초과 0.5 이하다", () => {
  for (let v = 0; v < 256; v++) {
    const gray = new Uint8Array(6).fill(v), ink = inkStats(gray)
    assert.deepEqual([ink, inkMap(gray, 3, 2, ink).cols[0]], [{ threshold: 127, darkInk: true, contrast: 0, inkRatio: 0 }, v <= 127 ? 2 : 0])
  }
  assert.deepEqual(inkStats(new Uint8Array(0)), { threshold: 127, darkInk: true, contrast: 0, inkRatio: 0 })
  for (const n of [2, 3, 4, 5]) for (const t of tuples([0, 1, 127, 128, 254, 255], n)) if (new Set(t).size > 1) {
    const { threshold, contrast, inkRatio } = inkStats(Uint8Array.from(t))
    assert.ok(t.some(v => v <= threshold) && t.some(v => v > threshold) && contrast >= 1 && inkRatio > 0 && inkRatio <= 0.5, String(t))
  }
}) // lines-05 lines-06 lines-07 lines-08

it("휘도의 rank 번째는 줄 세운 배열의 rank 번째다", () => {
  for (let n = 1; n <= 6; n++) for (const t of tuples([0, 1, 254, 255], n)) assert.deepEqual(t.map((_, rank) => grayAt(Uint8Array.from(t), rank)), [...t].sort((a, b) => a - b), String(t))
}) // lines-49

prop("떠낸 상자의 화소는 쪽 그 자리의 휘도다", 60, g => {
  const w = g.int(1, 40), h = g.int(1, 30), rgba = Uint8Array.from(g.times(w * h * 4, () => g.int(0, 255))), x = g.int(0, w - 1), y = g.int(0, h - 1), b = { x, y, w: g.int(1, w - x), h: g.int(1, h - y) }
  const luma = (i: number) => Math.floor((rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) / 256)
  assert.deepEqual([...grayCrop(rgba, w, b)], g.times(b.w * b.h, i => luma(((y + Math.floor(i / b.w)) * w + x + i % b.w) * 4)))
}) // lines-03

it("5×3 흑백 그림 전부에서 성분은 8이웃으로 닿은 화소이고 첫 화소 차례로 선다", () => {
  const w = 5, h = 3, ink = { threshold: 127, darkInk: true, contrast: 255, inkRatio: 0.5 }
  for (let bits = 0; bits < 1 << w * h; bits++) {
    const gray = Uint8Array.from({ length: w * h }, (_, i) => (bits >> i & 1 ? 0 : 255)), group = new Int32Array(w * h), want: object[] = [], firsts: number[] = [], { comps, label } = components(gray, w, h, ink)
    gray.forEach((v, start) => {
      if (v || group[start]) return
      const own = [start], b = { x0: w, x1: 0, y0: h, y1: 0 }
      group[start] = start + 1
      for (const p of own) {
        const x = p % w, y = (p - x) / w
        Object.assign(b, { x0: Math.min(b.x0, x), x1: Math.max(b.x1, x + 1), y0: Math.min(b.y0, y), y1: Math.max(b.y1, y + 1) })
        for (let q = 0; q < w * h; q++) if (!gray[q] && !group[q] && Math.abs(q % w - x) < 2 && Math.abs(Math.floor(q / w) - y) < 2) { group[q] = group[start]; own.push(q) }
      }
      if (b.y1 - b.y0 < h * 0.85 && b.x1 - b.x0 < w * 0.85) { want.push(b); firsts.push(start + 1) }
    })
    assert.deepEqual(comps.map(({ id: _, ...b }) => b), want)
    comps.forEach(({ id }, i) => { for (let p = 0; p < w * h; p++) if (group[p] === firsts[i]) assert.equal(label[p], id) })
    assert.ok(label.every((v, p) => v > 0 === group[p] > 0))
  }
}) // lines-12 lines-13

// ─── 상자 가르기 ───

/** 괘선·번짐·빗살·띠·점줄·글씨 무늬를 아무렇게나 겹친 상자. 셋에 하나는 흑백을 뒤집는다 */
function clutter(g: Gen): Paper {
  const w = g.int(3, 90), h = g.int(3, 64), dark = g.chance(0.7), p = new Paper(w, h, dark ? 255 : 0), ink = dark ? 0 : 255, rect = (x: number, y: number, a: number, b: number) => p.rect(x, y, a, b, ink)
  const parts: Array<() => unknown> = [
    () => { for (const x of g.pick([[0], [w - 1], [0, w - 1]])) { rect(x, 0, 1, h); rect(x ? w - 2 : 1, g.int(0, h >> 1), 1, g.int(1, h >> 1)) } },
    () => { for (let x = g.int(0, 6), step = g.int(2, 9); x < w; x += step) rect(x, g.pick([0, 0, 3]), 1, h) },
    () => rect(0, g.int(0, h - 1), w, g.int(1, 3)),
    () => { for (let x = 0, y = g.int(0, h - 1), step = g.int(2, 7); x < w; x += step) rect(x, y, step >> 1, g.int(1, 2)) },
    () => { const x = g.int(0, w - 1), y = g.int(0, h - 1), a = g.int(1, w), b = g.int(1, h); for (let r = 0; r < b; r++) for (let c = r % 3; c < a; c += 3) rect(x + c, y + r, 1, 1) },
    () => g.times(g.int(1, 9), () => rect(g.int(0, w - 1), g.int(0, h - 1), g.int(1, 9), g.int(1, 9))),
  ]
  g.times(g.int(0, 4), () => g.pick(parts)())
  return p
}

prop("어떤 상자든 행 띠·잉크 외곽·잘라낸 구간·리더·덩어리는 상자 안의 빈 데 없는 구간이고 차례로 서서 겹치지 않는다", 1000, g => {
  const p = clutter(g), { w, h } = p, args = crop(p), [gray, , , ink] = args
  const within = (b: Band) => assert.ok(b.x0 >= 0 && b.x0 < b.x1 && b.x1 <= w && b.y0 >= 0 && b.y0 < b.y1 && b.y1 <= h, JSON.stringify(b))
  const apart = (v: number[][], gap: number) => v.forEach(([a, b], i) => assert.ok(a >= (i ? v[i - 1][1] + gap : 0) && a < b && b <= (gap ? h : w), JSON.stringify(v)))
  const bands = splitRowBands(...args, 0.45), stack = stackedGlyphBands(...args), trim = edgeTrim(...args), valley = valleyRow(...args), map = inkMap(...args)
  bands.forEach(within)
  apart(bands.map(b => [b.y0, b.y1]), 1)
  if (bands.length < 2) assert.deepEqual([bands.length, bands[0].x0, bands[0].x1], [1, 0, w])
  else for (const b of bands) for (const x of [b.x0, b.x1 - 1]) assert.ok(!map.rule(x) && g.times(b.y1 - b.y0, i => map.on(x, b.y0 + i)).some(Boolean)) // 글 잉크 열에서 열고 닫는다
  within(inkBounds(...args))
  if (stack) assert.ok(stack.length > 1 && stack.length < 5)
  if (trim) within(trim)
  if (valley) assert.ok(valley[0] >= 7 && h - valley[1] >= 7)
  apart(leaderRuns(...args, 4), 0)
  const y = g.int(0, h - 1)
  assert.equal(map.text(y), g.times(w, x => map.on(x, y) && !map.rule(x)).filter(Boolean).length) // 행의 글 잉크는 괘선 열 밖 잉크다
  const runs = tallInkRuns(...args)
  apart(runs.map(r => [r.x0, r.x1]), 0)
  assert.equal(runs.length > 0, components(gray, w, h, ink).comps.length > 0)
  for (const k of [2, 3, 4]) {
    const cut = valleyBands(...args, k)
    cut?.forEach(within)
    if (cut) assert.deepEqual([cut.length, cut[0].y0, ...cut.map(b => b.y1)], [k, 0, ...cut.slice(1).map(b => b.y0), h])
  }
}) // lines-15 lines-16 lines-19 lines-21 lines-22 lines-24 lines-25 lines-26 lines-31 lines-39 lines-40 lines-43 lines-45 lines-46 lines-47 lines-70

it("괘선과 그 옆 번짐만 든 상자는 글이 없는 상자다: 외곽은 상자 전체이고 세로쓰기도 아니며, 세로선만 늘어선 상자는 테두리를 자르지 않는다", () => {
  const smudged = new Paper(60, 40).rect(0, 0, 1, 40).rect(59, 0, 1, 40).rect(1, 10, 1, 10).rect(58, 12, 1, 12), comb = new Paper(60, 50)
  for (let x = 5; x <= 50; x += 5) comb.rect(x, 0, 1, 50)
  assert.deepEqual(inkBounds(...crop(smudged)), { x0: 0, x1: 60, y0: 0, y1: 40 })
  assert.equal(stackedGlyphBands(...crop(smudged)), null)
  assert.equal(edgeTrim(...crop(comb)), null)
  assert.deepEqual(inkBounds(...crop(comb)), { x0: 0, x1: 60, y0: 0, y1: 50 })
}) // lines-31 lines-35 lines-40 lines-46

it("번진 괘선은 바로 옆 한 열까지만 괘선이다", () => {
  for (const turn of [false, true]) {
    const p = new Paper(60, 40).rect(turn ? 59 : 0, 0, 1, 40).rect(turn ? 56 : 1, 0, 3, 25).rect(turn ? 20 : 25, 10, 15, 12)
    assert.deepEqual(inkBounds(...crop(p)), turn ? { x0: 20, x1: 58, y0: 0, y1: 25 } : { x0: 2, x1: 40, y0: 0, y1: 25 })
  }
}) // lines-34

prop("같은 상자를 여러 판정이 돌려 써도 결과가 같다: 기억해 둔 성분을 아무도 고치지 않는다", 150, g => {
  const s = g.int(12, 24), p = g.chance(0.5) ? clutter(g) : new Paper(140, 40).frame(g.int(20, 40), g.int(2, 12), s, s, g.int(1, 2)).rect(80, 8, 4, 22).rect(95, 8, 4, 22)
  const gray = p.gray(), { w, h } = p, ink = Object.freeze(inkStats(gray)), at = g.int(0, w)
  for (const mode of ["detected", "tight"] as const) { const { comps } = components(gray, w, h, ink, mode); comps.forEach(Object.freeze); Object.freeze(comps) }
  const uses: Array<(v: Uint8Array) => unknown> = [v => leaderRuns(v, w, h, ink, 4), v => leadingBullet(v, w, h, ink, at)]
  for (const f of [tallInkRuns, edgeTrim, inkBounds, stackedGlyphBands, checkboxFrames, midBlankRow, components]) uses.push(v => f(v, w, h, ink))
  for (const f of g.shuffle(uses)) assert.deepEqual(f(gray), f(gray.slice()))
}) // lines-14 lines-57

it("위아래로만 달라지는 상자에는 세로 변이 없어 체크 칸도 없다", () => {
  for (let seed = 1; seed < 200; seed++) {
    const gray = Uint8Array.from({ length: 80 * 40 }, (_, i) => (Math.floor(i / 80) * seed % 7 < 3 ? 0 : 255))
    assert.deepEqual(checkboxFrames(gray, 80, 40, inkStats(gray)), [])
  }
}) // lines-58

// ─── 표지 ───

prop("줄 밖 잉크 무리의 상자는 네 쪽 여백이 같고 쪽 끝에서 잘린다", 150, g => {
  const h = g.int(14, 40), y = g.int(0, 14), below = g.int(0, 14), p = new Paper(g.int(300, 500), y + h + below), tall = g.int(Math.ceil(h * 0.6), h), top = y + g.int(0, h - tall), wide = g.int(4, h)
  const want = (x: number, pad: number) => { const l = Math.max(0, x - pad), t = Math.max(0, top - pad); return [{ x: l, y: t, w: Math.min(p.w, x + wide + pad) - l, h: Math.min(p.h, top + tall + pad) - t }] }
  const head = g.chance(0.5), x = head ? g.int(1, 60) : g.int(150, Math.floor(p.w * 0.95) - wide), line = [read("사업 개요", head ? x + wide + h + g.int(3, 20) : 20, y, 100, h)]
  p.rect(x, top, wide, tall)
  if (head && x > line[0].x - 4 * h) assert.deepEqual(rowHeadBoxes(p.rgba, p.w, line), want(x, Math.max(4, Math.round(tall * 0.3))))
  if (!head) assert.deepEqual(rowTailBoxes(p.rgba, p.w, line), want(x, 4))
}) // lines-02 lines-63 lines-64 lines-65

prop("4000 화소까지의 성분은 훑는 차례와 상관없다: 쪽을 좌우로 뒤집으면 네모 무리도 그대로 뒤집힌다", 40, g => {
  const s = g.int(12, 50), p = new Paper(16 * s, s + 30)
  for (let x = 5; x + s < p.w - 5; x += s + g.int(3, 2 * s)) { p.frame(x, 10, s, s, 1); if (g.chance(0.5)) p.rect(x + s + g.int(1, s), 10 + (s >> 1), g.int(4, s), g.int(2, 6)) }
  const flipped = p.rgba.map((_, i) => p.rgba[(Math.floor(i / 4 / p.w) * p.w + p.w - 1 - Math.floor(i / 4) % p.w) * 4 + i % 4])
  const [found, mirrored] = [p.rgba, flipped].map(rgba => placeholderSquares(rgba, p.w, p.h, []))
  assert.ok(found.length)
  assert.deepEqual(mirrored.reverse().map(o => ({ ...o, x: p.w - o.x - o.w, text: [...o.text].reverse().join("") })), found)
}) // lines-75

it("열린 괄호 줄이 쪽 끝에 닿거나 뒤 조각의 가운데가 비면 닫는 괄호를 내지 않는다", () => {
  const p = new Paper(200, 60).rect(150, 12, 2, 10).rect(150, 34, 2, 10)
  assert.deepEqual(closingParens(p.rgba, p.w, [read("(전화", 20, 10, 100, 36)]), [])
  for (const w of [178, 179, 180]) assert.deepEqual(closingParens(p.rgba, p.w, [read("(전화", 20, 10, w, 36)]), [])
}) // lines-79 lines-80

prop("리더 틈 잇기는 왼쪽 아이템을 그 자리에서 늘리며 가까운 쪽 번호부터 붙이고, 아이템 차례를 섞어도 같은 줄이 된다", 40, g => {
  const p = new Paper(700, 200), h = 20, rows = g.times(3, i => [[g.word(3), 10, 60], [String(g.int(1, 99)), 260, 20], [String(g.int(1, 99)), 520, 20]].map(([text, x, w]) => read(text as string, x as number, 10 + 60 * i, w as number, h)))
  for (const o of rows.flat()) p.rect(o.x, o.y, o.w, o.h)
  for (let x = 80; x < 510; x += 8) if (x < 250 || x > 290) for (const [o] of rows) p.rect(x, o.y + 14, 3, 3)
  const mixed = g.shuffle(rows.flat()), titles = rows.map(([title]) => title), want = rows.map(([title, a, b]) => ({ ...title, w: 530, text: `${title.text}\t${a.text}\t${b.text}` }))
  const got = joinGapLeaders(p.rgba, p.w, mixed)
  assert.ok(got.length === 3 && got.every(o => titles.includes(o)))
  assert.deepEqual(titles, want)
}) // lines-68 lines-69

prop("줄 묶기는 아이템 차례만 같으면 늘 같은 표지를 낸다", 200, g => {
  const p = new Paper(g.int(200, 400), g.int(40, 90)), items = g.times(g.int(1, 3), () => { const w = g.int(20, 120), h = g.int(12, 36); return read(g.pick(["가나", "(가나", "1 가"]), g.int(0, p.w - w), g.int(0, p.h - h), w, h) })
  g.times(g.int(1, 3), () => p.rect(g.int(0, p.w - 2), g.int(0, p.h - 2), g.int(2, 30), g.pick([2, g.int(8, 40)])))
  for (const f of [rowHeadDashes, rowTailBoxes, rowHeadBoxes, closingParens]) {
    const out = f(p.rgba, p.w, items)
    assert.deepEqual(f(p.rgba.slice(), p.w, items.map(o => ({ ...o }))), out)
    assert.ok(out.every(b => b.x >= 0 && b.y >= 0 && b.w > 0 && b.h > 0 && b.x + b.w <= p.w && b.y + b.h <= p.h), JSON.stringify(out))
  }
}) // lines-59 lines-62

it("점이 빠진 수 짝을 다시 읽다 놓친 부호는 원래 자리에 돌려놓는다", () => {
  for (const [was, now, want] of [["-31/1.8", "3.1/1.8", "-3.1/1.8"], ["-121/-18.1", "12.1/-18.1", "-12.1/-18.1"], ["−31/1.8", "−3.1/1.8", "−3.1/1.8"], ["31/−1.8", "3.1/1.8", "3.1/−1.8"], ["31/1.8", "-3.1/1.8", "-3.1/1.8"]]) {
    assert.equal(rereadDecimalPair(was, now), want)
  }
}) // lines-82
