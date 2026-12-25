/** 괘선 불변조건 — 뒤에 적은 id 는 bench/ocr-proofs/ruling.smt2 와 같은 번호다. 식으로 닫히는 것은 거기서 증명하고 여기서는 진짜 함수를 돌린다 */

import { it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { transformSync } from "esbuild"
import { type Gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import type { Box } from "../src/ocr/crop.js"
import { rescueEmptyCells } from "../src/ocr/empty-cell-rescue.js"
import { DEFAULT_OCR_TUNING, OcrEngine, type OcrItem } from "../src/ocr/engine.js"
import { PageArtwork } from "../src/ocr/page-artwork.js"
import { ocrOnePage } from "../src/ocr/pdf-ocr.js"
import { detectRulingLines, type RulingLines } from "../src/ocr/ruling-lines.js"
import { rereadStackedCells } from "../src/ocr/stacked-cell-lines.js"
import { WatermarkFilter } from "../src/ocr/watermark.js"
import { extractImageRegions } from "../src/pdf/image-regions.js"
import { OPS } from "../src/pdf/ops.js"

/** 내보내지 않은 함수까지 꺼낸 ruling-lines */
const source = readFileSync(new URL("../src/ocr/ruling-lines.ts", import.meta.url), "utf8").replace("../pdf/large-arrays.js", new URL("../src/pdf/large-arrays.ts", import.meta.url).href)
const inner = await import(`data:text/javascript,${encodeURIComponent(transformSync(`${source}\nexport { dropCellShading, linkRuns, pieces }`, { loader: "ts" }).code)}`)

const all = (n: number) => Array.from({ length: n }, (_, i) => i)
const find = (p: Paper, scale = 3, opts = {}) => detectRulingLines(p.rgba, p.w, p.h, scale, opts)
/** 가로선은 y:왼끝~오른끝, 세로선은 x:위끝~아래끝 */
const rows = (r: RulingLines) => r.horizontals.map(l => `${l.y1}:${l.x1}~${l.x2}`).sort()
const cols = (r: RulingLines) => r.verticals.map(l => `${l.x1}:${l.y1}~${l.y2}`).sort()

/** 가로줄 ys·세로줄 xs 를 두께 t 로 그은 표 */
function table(p: Paper, xs: number[], ys: number[], t = 1, v = 0) {
  for (const y of ys) p.rect(xs[0], y, xs.at(-1)! - xs[0] + t, t, v)
  for (const x of xs) p.rect(x, ys[0], t, ys.at(-1)! - ys[0] + t, v)
  return p
}

/** 쪽을 뒤집어 찾은 선을 되돌리면 뒤집지 않고 찾은 선과 같다 */
function mirrors(p: Paper, turn: (x: number, y: number) => number[], name: string) {
  const q = new Paper(p.w, p.h)
  for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) { const [a, b] = turn(x, y); q.rgba.set(p.rgba.subarray((y * p.w + x) * 4, (y * p.w + x) * 4 + 4), (b * p.w + a) * 4) }
  const ends = (r: RulingLines, back = (x: number, y: number) => [x, y]) => [...r.horizontals, ...r.verticals].map(l => [back(l.x1, l.y1), back(l.x2, l.y2)].sort(([a, b], [c, d]) => a - c || b - d).join(" ~ ")).sort()
  assert.deepEqual(ends(find(q), turn), ends(find(p)), name)
}

const seg = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, thicknessPx: 1 })
/** 네 변을 두른 칸의 괘선 */
const frame = (x1: number, y1: number, x2: number, y2: number): RulingLines => ({ horizontals: [seg(x1, y1, x2, y1), seg(x1, y2, x2, y2)], verticals: [seg(x1, y1, x1, y2), seg(x2, y1, x2, y2)] })
/** 빈 칸 다시 읽기가 잘라 읽은 그림의 크기들 (두른 여백 16px 은 뺀다) */
async function asked(p: Paper, ruling: RulingLines) {
  const seen: string[] = []
  await rescueEmptyCells({ recognizePage: async (_rgba, w, h) => { seen.push(`${w - 32}×${h - 32}`); return [] } }, DEFAULT_OCR_TUNING, p.rgba, p.w, p.h, ruling, [])
  return seen
}

// ─── 반례를 고친 것 ───

it("투명한 화소는 색이 무엇이든 흰 종이다", async () => {
  const p = table(new Paper(600, 600), [100, 300, 500], [100, 300, 500], 2, 60), want = find(p)
  for (let i = 0; i < p.rgba.length; i += 4) if (p.rgba[i] === 255) p.rgba.fill(0, i, i + 4)
  assert.equal(want.horizontals.length + want.verticals.length, 6)
  assert.deepEqual(find(p), want)
  assert.deepEqual(await asked(p, frame(110, 110, 250, 200)), [])
}) // ruling-03

it("칠한 칸에서 나온 행 괘선은 쪽을 위아래로 뒤집어도 같은 곳에서 잘린다", () => {
  for (const [above, below] of [[60, 2], [60, 3], [60, 1], [60, 60]]) {
    const p = new Paper(420, 201).rect(20, 100 - above, 120, above + 1 + below).rect(20, 100, 380, 1)
    for (const x of [200, 300, 399]) p.rect(x, 10, 1, 180)
    mirrors(p, (x, y) => [x, 200 - y], `위 ${above} 아래 ${below}`)
  }
}) // ruling-23

it("한 행 칸 구분선은 쪽을 좌우로 뒤집어도 같이 받거나 버린다", () => {
  for (const t of [1, 2, 4]) for (const smear of [178, 179, 180 + t, 181 + t]) {
    const p = table(new Paper(360, 200), [20, 340], [50, 105]).rect(20, 10, 1, 180).rect(340, 10, 1, 180).rect(180, 50, t, 56)
    for (let y = 58; y < 97; y += 4) p.rect(smear, y, 1, 1)
    for (const x of [80, 240]) for (let k = 0; k < 30; k += 3) p.rect(x + k, 70, 1, 15)
    mirrors(p, (x, y) => [359 - x, y], `두께 ${t} 번짐 ${smear}`)
  }
}) // ruling-24

it("150dpi 쪽에서 2px 씩 끊긴 짧은 획은 세로 괘선이 아니다", () => {
  const p = table(new Paper(600, 300), [50, 550], [100, 138]).rect(50, 40, 1, 200).rect(550, 40, 1, 200)
  for (const x of [150, 420]) for (let k = 0; k < 30; k += 3) p.rect(x + k, 112, 1, 16)
  for (let y = 100; y <= 138; y += 8) p.rect(300, y, 1, Math.min(6, 139 - y))
  assert.deepEqual(cols(find(p, 150 / 72)), ["50:40~239", "550:40~239"])
  assert.deepEqual(cols(find(p.rect(300, 100, 1, 39), 150 / 72)), ["300:100~138", "50:40~239", "550:40~239"])
}) // ruling-26

it("겹선이나 굵은 괘선으로 닫힌 빈 칸은 읽지 않고, 글이 있으면 괘선을 뺀 안쪽만 읽는다", async () => {
  for (const [t, second, scale, size] of [[1, 3, 3, "142×91"], [8, 0, 300 / 72, "141×91"], [9, 0, 300 / 72, "141×91"], [10, 0, 300 / 72, "140×90"]] as const) {
    const p = table(new Paper(1800, 2500), [100, 250, 400], [100, 200], t)
    if (second) for (const y of [100, 200]) p.rect(100, y + 2, 301, second)
    assert.deepEqual(await asked(p, find(p, scale)), [], `${t}px 빈 칸`)
    assert.deepEqual(await asked(p.rect(150, 140, 40, 20), find(p, scale)), [size])
  }
}) // ruling-41

it("위아래로 떨어진 다른 표의 세로선은 칸을 가르지 않는다. 칸에 든 표의 세로선은 가른다", async () => {
  const p = new Paper(1200, 1200).rect(140, 130, 60, 20), cell = frame(100, 100, 300, 200), beside = (y: number) => ({ ...cell, verticals: [...cell.verticals, seg(210, y, 210, y + 60)] })
  assert.deepEqual([await asked(p, cell), await asked(p, beside(900)), await asked(p, beside(120))], [["192×92"], ["192×92"], []])
}) // ruling-42

it("쪽 끝 칸을 여백까지 문 상자로 읽어도 글 자리는 쪽 안이다", async () => {
  const read = (it: Box) => rescueEmptyCells({ recognizePage: async () => [{ text: "가", confidence: 1, ...it }] }, DEFAULT_OCR_TUNING, new Paper(500, 400).rect(0, 0, 60, 40).rgba, 500, 400, frame(0, 0, 100, 60), [])
  assert.deepEqual(await read({ x: 2, y: 20, w: 60, h: 30 }), [{ text: "가", confidence: 1, x: 0, y: 8, w: 50, h: 30 }])
  assert.deepEqual(await read({ x: 16, y: 20, w: 60, h: 30 }), [{ text: "가", confidence: 1, x: 4, y: 8, w: 60, h: 30 }])
}) // ruling-45

it("12만 행이 넘는 긴 쪽의 옅은 회색 띠도 읽는다", () => {
  assert.deepEqual(find(new Paper(7, 130_000).rect(2, 0, 3, 130_000, 200), 1), { horizontals: [], verticals: [] })
}) // ruling-74

// ─── 조각·런·면 ───

/** 01 글자열에서 pattern 에 맞는 토막들의 [시작, 끝] */
const spans = (line: string, pattern: RegExp) => [...line.matchAll(pattern)].map(m => [m.index, m.index + m[0].length - 1])

it("런은 잉크 조각을 틈 gap 까지 이은 것 가운데 min 이상인 것이다. dash 보다 긴 조각은 점선을 끊는다", () => {
  const links = [1, 2].flatMap(gap => [1, 4, 8].flatMap(min => [Infinity, 3].map(dash => ({ gap, min, dash }))))
  for (let bits = 0; bits < 1 << 13; bits++) {
    const line = bits.toString(2).padStart(13, "0"), seg = spans(line, /1+/g).flat()
    for (const link of links) {
      const dots = link.dash < Infinity ? line.replace(/1{4,}/g, m => "-".repeat(m.length)) : line, runs = spans(dots, link.gap > 1 ? /1(?:0{0,2}1)*/g : /1(?:0?1)*/g)
      assert.deepEqual(inner.linkRuns(seg, link), runs.filter(([a, b]) => b - a + 1 >= link.min).map(([lo, hi]) => ({ lo, hi })), `${line} ${JSON.stringify(link)}`)
    }
  }
}) // ruling-13 ruling-15

it("가로 조각은 행마다, 세로 조각은 열마다 이어진 잉크의 양 끝이다", () => {
  // 조각은 그 줄의 이웃한 화소만 보고 정하므로 4×3·3×4 그림 전부면 된다
  for (const [w, h] of [[4, 3], [3, 4]]) for (let bits = 0; bits < 1 << 12; bits++) {
    const mask = Uint8Array.from({ length: 12 }, (_, i) => bits >> i & 1), lines = [...all(h).map(y => all(w).map(x => mask[y * w + x])), ...all(w).map(x => all(h).map(y => mask[y * w + x]))]
    assert.equal(inner.pieces(mask, all(12), w, h).flat().join(" "), lines.map(line => spans(line.join(""), /1+/g).flat()).join(" "))
  }
}) // ruling-73

let dropped = 0
prop("칸 음영은 창의 절반 넘게 옅은 화소들이 이어진 면째로만 빠지고, 다른 잉크는 그대로다", 80, (g, n) => {
  const w = 44, h = 34, ink = new Uint8Array(w * h), xs = [2, g.int(12, 18), g.int(26, 40)], ys = [2, g.int(8, 14), g.int(18, 30)]
  const fill = (x: number, y: number, wide: number, tall: number, v: number) => { for (let b = y; b < Math.min(h, y + tall); b++) ink.fill(v, b * w + x, b * w + Math.min(w, x + wide)) }
  for (const i of [0, 1]) for (const k of [0, 1]) if (g.chance(0.6)) fill(xs[i] + 1, ys[k] + 1, xs[i + 1] - xs[i] - 1, ys[k + 1] - ys[k] - 1, 2)
  for (const x of xs) if (g.chance(0.9)) fill(x, 2, 1, ys[2] + g.int(-1, 3), 1)
  for (const y of ys) if (g.chance(0.8)) fill(2, y, xs[2] - 1, 1, 1)
  for (let k = g.int(0, 9); k--;) fill(g.int(0, w - 1), g.int(0, h - 1), g.int(1, 5), g.int(1, 5), g.int(0, 2))
  const was = ink.slice(), light = all(w * h).filter(p => ink[p] === 2)
  /** p 를 가운데 둔 5×5 창 (쪽 밖은 뺀다) */
  const around = (p: number) => all(25).map(k => [p % w + k % 5 - 2, Math.floor(p / w) + Math.floor(k / 5) - 2]).filter(([x, y]) => x >= 0 && y >= 0 && x < w && y < h)
  const flat = new Set(light.filter(p => around(p).filter(([x, y]) => was[y * w + x] === 2).length * 2 > around(p).length))
  inner.dropCellShading(ink, light, w, h, 1)
  for (const p of all(w * h)) {
    if (!flat.has(p)) { assert.equal(ink[p], was[p]); continue }
    assert.ok(ink[p] === 0 || ink[p] === 2)
    for (const q of [p + 1, p + w]) if (flat.has(q) && (q !== p + 1 || q % w)) assert.equal(ink[p], ink[q], "이어진 화소는 함께 빠진다")
    if (!ink[p]) dropped++
  }
  if (n === 79) assert.ok(dropped > 1000, `빠진 화소 ${dropped}`)
}) // ruling-08 ruling-09

// ─── 쪽 전체 ───

/** 표 둘과 칠한 칸·점선·얼룩이 섞인 쪽 */
function scene(g: Gen) {
  const p = new Paper(700, 500, g.pick([255, 255, 240, 200]))
  for (const [left, top] of [[g.int(0, 40), g.int(0, 30)], [g.int(100, 300), g.int(240, 280)]]) {
    const xs = [left], ys = [top]
    for (let k = g.int(2, 4); k--;) { xs.push(xs.at(-1)! + g.int(24, 90)); ys.push(ys.at(-1)! + g.int(18, 48)) }
    table(p, xs, ys, g.int(1, 3), g.pick([0, 60, 200, 225]))
    for (let i = 0; i + 1 < xs.length; i++) for (let k = 0; k + 1 < ys.length; k++) {
      const kind = g.int(0, 6)
      if (!kind) p.rect(xs[i], ys[k], xs[i + 1] - xs[i], ys[k + 1] - ys[k], g.pick([40, 180, 204, 225]))
      if (kind > 3) p.rect(xs[i] + 8, ys[k] + 7, 9, 7)
      if (kind === 1) for (let x = xs[i]; x < xs[i + 1]; x += 4) p.rect(x, ys[k] + 9, 2, 1)
    }
  }
  for (let k = g.int(0, 30); k--;) p.rect(g.int(0, 700), g.int(0, 500), g.pick([1, 2, 60]), g.pick([1, 2, 40]), g.pick([0, 120, 215]))
  return p
}

let lines = 0, cells = 0
prop("찾은 괘선은 모두 쪽 안에서 축에 나란하고 두께가 1 이상이다. 그 괘선으로 닫힌 칸은 쪽 안의 네모로 겹치지 않게 한 번씩 잘려 나오고, 준 줄은 바뀌지 않는다", 60, async (g, n) => {
  const p = scene(g), ruling = find(p, g.pick([1, 150 / 72, 3, 300 / 72]), { slopeTolerant: g.chance(0.3) })
  for (const [list, vertical] of [[ruling.horizontals, false], [ruling.verticals, true]] as const) for (const { x1, y1, x2, y2, thicknessPx } of list) {
    const inside = x1 >= 0 && y1 >= 0 && x2 < p.w && y2 < p.h && [x1, y1, x2, y2].every(v => Number.isInteger(v * 2)) && thicknessPx >= 1
    assert.ok(inside && (vertical ? x1 === x2 && y1 < y2 : y1 === y2 && x1 < x2), JSON.stringify([x1, y1, x2, y2, thicknessPx]))
    lines++
  }
  const items = g.times(g.int(0, 3), () => Object.freeze({ text: "글", x: g.int(0, 600), y: g.int(0, 400), w: 50, h: 12, confidence: 1 }))
  const found = await rescueEmptyCells({ recognizePage: async (_rgba, w, h) => [{ text: "", x: 16, y: 16, w: w - 32, h: h - 32, confidence: 1 }] }, DEFAULT_OCR_TUNING, p.rgba, p.w, p.h, ruling, Object.freeze(items) as OcrItem[])
  found.forEach((a, k) => {
    assert.ok([a.x, a.y, a.w, a.h].every(Number.isInteger) && a.x >= 4 && a.y >= 4 && a.w >= 8 && a.h >= 8 && a.x + a.w <= p.w - 5 && a.y + a.h <= p.h - 5)
    for (const b of [...found.slice(0, k), ...items]) assert.ok(a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h)
    cells++
  })
  if (n === 59) assert.ok(lines > 500 && cells > 60, `선 ${lines} 칸 ${cells}`)
}) // ruling-21 ruling-30 ruling-38 ruling-43 ruling-46

it("화소가 모자란 배열은 빠진 자리를 흰 종이로 읽고, 어떤 크기의 쪽에서도 끝난다", () => {
  const p = table(new Paper(300, 300), [20, 120, 220], [20, 120, 220], 2), short = p.rgba.slice(0, 300 * 150 * 4)
  assert.deepEqual(detectRulingLines(short, 300, 300, 3), find(p.rect(0, 150, 300, 150, 255)))
  for (let w = 0; w < 9; w++) for (let h = 0; h < 9; h++) for (const v of [0, 200]) for (const scale of [0.1, 1, 3, 16.7]) assert.ok(find(new Paper(w, h, v), scale))
}) // ruling-02 ruling-35

// ─── 쌓인 줄 ───

prop("줄 상자를 그대로 읽으면 못 읽은 줄까지 상자마다 하나씩, 준 차례로 나온다", 20, async g => {
  const p = new Paper(400, 400), boxes: Box[] = g.times(g.int(1, 8), k => ({ x: 10, y: 10 + k * 40, w: 60 + k * 10, h: 30 })), text = boxes.map(() => g.pick(["", g.word(2)]))
  const engine = Object.assign(Object.create(OcrEngine.prototype), { recognizeJobs: async (_rgba: Uint8Array, _w: number, jobs: { box: Box }[]) => jobs.map(({ box }) => ({ text: text[boxes.indexOf(box)], confidence: 1, steps: [0, 1], stepPx: 8 })) })
  assert.deepEqual((await engine.recognizeLines(p.rgba, p.w, boxes)).map((r: OcrItem | null) => r?.text ?? ""), text)
}) // ruling-52

let swaps = 0
prop("큰 칸과 그 안의 작은 칸에 쌓인 줄을 다시 읽어도 줄은 한 번만 바뀐다. 뺀 줄은 준 줄이고, 뺀 것이 있으면 새 줄이 있으며, 확신하던 글은 새 줄 하나에 남는다", 60, async (g, n) => {
  const inset = g.int(4, 6), word = g.times(g.int(4, 5), () => g.word(2)), foot = 124 + word.length * 32, p = new Paper(480, 300), line = (text: string, i: number, confidence: number): OcrItem => ({ text, x: 112 + inset, y: 108 + inset + i * 32, w: 48, h: 24, confidence })
  word.forEach((w, i) => { const { x, y, h } = line(w, i, 1); for (let c = 0; c < 48; c += 6) p.rect(x + c, y, 3, h) })
  const outer = frame(100, 100, 184, foot), nested = frame(100 + inset, 100 + inset, 184 - inset, 170 + inset), ruling = { horizontals: g.shuffle([...outer.horizontals, ...nested.horizontals]), verticals: g.shuffle([...outer.verticals, ...nested.verticals]) }
  const body = g.times(8, i => ({ text: "본문 글줄입니다", x: 250, y: 20 + i * 32, w: 200, h: 24, confidence: 0.99 })), had = word.flatMap((w, i) => g.pick([[], [line(w, i, 0.99)], [line("운열", i, 0.7)], [line(`${w}과`, i, g.pick([0.7, 0.99]))]])), items = [...body, ...had]
  const recognizeLines = async (_rgba: Uint8Array, _w: number, boxes: Box[]) => boxes.map(b => ({ ...b, text: word[Math.floor((b.y + b.h / 2 - 108 - inset) / 32)], confidence: 0.99 }))
  const { add, drop } = await rereadStackedCells({ recognizePage: async () => [], recognizeLines }, DEFAULT_OCR_TUNING, p.rgba, p.w, p.h, ruling, items)
  assert.equal(new Set(add.map(t => t.text)).size, add.length)
  assert.ok([...drop].every(t => had.includes(t)) && !add.some(t => items.includes(t)) && (!drop.size || add.length))
  for (const t of drop) if (t.confidence > 0.9) assert.ok(add.some(o => o.text.includes(t.text)))
  if (add.length) swaps++
  if (n === 59) assert.ok(swaps > 15, `바꾼 상자 ${swaps}`)
}) // ruling-54 ruling-55 ruling-56

// ─── 도형 보호 ───

prop("그래프 도형의 단면 128곳은 모두 값이 있다: 단면마다 두 변 사이는 도형 안이고 바깥은 밖이다. 두 번 준비해도 보호할 것이 같다", 60, g => {
  const art = new PageArtwork(200, 200), kept = art as unknown as { charts: { covers: (x: number, y: number) => boolean }[]; fills: object[]; images: object[] }
  const n = g.int(12, 40), step = g.pick([2, 3.25]), top = all(n + 1).map(() => g.num(60, 120)), path = [...top.map((y, i) => [20 + i * step, y]), [20 + n * step, 20], [20, 20]]
  art.fill(path.map(([x1, y1], i) => { const [x2, y2] = path[(i + 1) % path.length]; return { x1, y1, x2, y2 } }), 0xbbccdd, 1, false)
  for (let i = 0; i < 128; i++) {
    const at = n * (i + 0.5) / 128, k = Math.floor(at), y = top[k] + (top[k + 1] - top[k]) * (at - k)
    assert.deepEqual([20.01, (20 + y) / 2, y - 0.01, 19.9, y + 0.1].map(v => kept.charts[0].covers(20 + at * step, v)), [true, true, true, false, false], `단면 ${i}`)
  }
  art.figures.push({ x1: 50, y1: 150, x2: 90, y2: 180 })
  const prepare = () => [art.prepare([{ x1: 5, y1: 5, x2: 30, y2: 40 }]), [...kept.images], [...kept.fills]]
  assert.deepEqual(prepare(), prepare())
}) // ruling-60 ruling-64

prop("PDF 그림 영역은 뒤집히거나 돌아가도 왼쪽 아래에서 오른쪽 위로 선 네모다. 삽화 넓이 예산이 음수로 늘지 않는다", 60, g => {
  const ops = [OPS.constructPath, OPS.clip, OPS.endPath, OPS.transform, OPS.paintImageXObject], args = [[[OPS.rectangle], [0, 0, g.num(-50, 50), g.num(-50, 50)]], [], [], g.times(6, () => g.num(-90, 90)), []]
  for (const r of extractImageRegions(ops, args, g.chance(0.5))) assert.ok(r.x1 < r.x2 && r.y1 < r.y2)
}) // ruling-65

prop("채움 칸을 되돌리면 화소는 채움색에 가까워지기만 하고 한 번 더 불러도 같다. 채널은 빨강·초록·파랑 차례다", 40, g => {
  const art = new PageArtwork(40, 40), rgb = [g.int(130, 180), g.int(190, 250), g.int(130, 180)], p = new Paper(40, 40), far = (d: Uint8Array, i: number) => rgb.reduce((n, v, c) => n + Math.abs(d[i + c] - v), 0)
  art.fill({ x1: 5, y1: 5, x2: 30, y2: 30 }, rgb[0] << 16 | rgb[1] << 8 | rgb[2], 1)
  art.prepare([])
  for (let y = 10; y < 35; y++) for (let x = 5; x < 30; x++) p.rgba.set(g.chance(0.95) ? rgb : g.times(3, () => g.int(0, 255)), (y * 40 + x) * 4)
  const was = p.rgba.map((v, i) => i % 4 < 3 && g.chance(0.5) ? g.int(0, 255) : v), out = was.slice()
  art.keepShading(p.rgba, out, 40, 40)
  for (let i = 0; i < out.length; i += 4) assert.ok(far(out, i) <= (far(p.rgba, i) ? far(was, i) : 0))
  const once = out.slice()
  art.keepShading(p.rgba, out, 40, 40)
  assert.deepEqual(out, once)
}) // ruling-67

it("내장 OCR 이 읽은 쪽 그림은 빨강과 파랑이 제자리로 돌아와 나온다", async () => {
  const p = new Paper(90, 60)
  for (let i = 0; i < p.rgba.length; i += 4) p.rgba.set([200 + i % 7, 100, 30], i)
  const page = { getOriginalSize: () => ({ originalWidth: 30, originalHeight: 20 }), render: async () => ({ data: p.rgba.slice(), width: 90, height: 60 }) }
  const { raster } = await ocrOnePage(page as never, 1, "builtin", { recognizePage: async () => [] }, [], false, undefined, undefined, undefined, true)
  assert.deepEqual(raster!.data, p.rgba)
}) // ruling-68

it("워터마크 보정은 칸이 있는 성분만 삽화에 견주고, 견주는 동안 격자 농도를 고치지 않는다", () => {
  const p = new Paper(600, 600), art = new PageArtwork(600, 600), project = art.project, sizes: number[] = []
  for (let k = 0; k < 3; k++) for (let i = 0; i < 200; i++) p.rect(80 + i + k * 120, 300 - i + k * 90, 1, 14, 190)
  art.fill({ x1: 400, y1: 100, x2: 480, y2: 160 }, 0xbebebe, 1)
  art.prepare([])
  art.project = (w, h, step, tones, colors, tolerance) => {
    const was = [tones.slice(), colors.slice()], n = Math.floor(w / step) * Math.floor(h / step), ask = project.call(art, w, h, step, tones, colors, tolerance)
    return (left, top, right, bottom, tiles, size) => {
      assert.deepEqual([tones, colors], was)
      assert.ok(tiles.subarray(0, size).every(i => i >= 0 && i < n))
      sizes.push(size)
      return ask(left, top, right, bottom, tiles, size)
    }
  }
  new WatermarkFilter().apply(p.rgba, 600, 600, "export", undefined, art)
  assert.ok(sizes.length >= 3 && Math.min(...sizes) >= 24, `${sizes}`)
}) // ruling-70 ruling-71
