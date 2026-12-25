/**
 * OCR 엔진 성질 시험 — 검출 상자 가르기·합치기·다시 읽기, 줄 머리 기호 판정, 글자·후보 결과가 언제나 지키는 규칙.
 * 모델 대신 상자와 읽기를 정해 둔 가짜 검출기·인식기를 단다. 모델 받기와 이미지는 ocr-prop-engine-2, 수식과 추론 런타임은 ocr-prop-engine-3 에 있다
 */

import assert from "node:assert/strict"
import { it } from "node:test"
import sharp from "sharp"
import { prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { parse } from "../src/index.js"
import { cliOcrEngineOptions } from "../src/cli/convert.js"
import { toParseOptions } from "../src/cli/parse-worker-v2.js"
import { componentBoxes, ctcDecode, DEFAULT_OCR_TUNING, detInputSize, lineChars, OcrEngine, type OcrItem, type OcrPageStats, type OcrTuning } from "../src/ocr/engine.js"
import { ctcCandidates } from "../src/ocr/ctc-beam.js"
import type { Box } from "../src/ocr/crop.js"
import type { LineJob } from "../src/ocr/engine-params.js"
import { rescueEmptyCells } from "../src/ocr/empty-cell-rescue.js"
import { getOcrModelStatus, parseCharacterDict } from "../src/ocr/models.js"
import { validateOcrOptions } from "../src/ocr/options.js"
import { builtinOcrConfig, DEFAULT_BUILTIN_OCR, ocrOnePage, pageLines, toOcrLine } from "../src/ocr/pdf-ocr.js"
import { WatermarkFilter } from "../src/ocr/watermark.js"

/** 읽은 글과 글자 가운데 x 들 — at 이 없으면 상자를 글자 수로 고르게 나눈 자리로 본다 */
interface Read { text: string; confidence: number; at?: number[] }
type Reader = (job: LineJob) => Read | null
type CellRules = Array<{ x1: number; y1: number; y2: number; thicknessPx: number }>

/** 글자 대안과 읽기 후보를 몇 개 달라고 하나 — 가짜 인식기는 이 수를 넘겨받은 읽기에만 글자와 후보를 단다 */
const EXTRAS = { chars: 3, lineCandidates: 4 }

/** 정해 둔 상자와 읽기로 도는 엔진. jobs 는 인식기가 받은 일이다 */
function fakeEngine(boxes: Box[], read: Reader) {
  const engine = Object.create(OcrEngine.prototype)
  const jobs: LineJob[] = []
  engine.detect = async () => boxes
  engine.recognizeJobs = async (_rgba: Uint8Array, _width: number, asked: LineJob[], ...rest: unknown[]) => asked.map(job => {
    jobs.push(job)
    const got = read(job)
    if (!got) return null
    const { text, confidence, at } = got
    const chars = [...text]
    return {
      text,
      confidence,
      steps: at?.map(x => x - job.box.x - 0.5) ?? chars.map((_, i) => i),
      stepPx: at ? 1 : job.box.w / chars.length,
      ...(rest.includes(EXTRAS.chars) && { charScores: chars.map(() => ({ confidence })) }),
      ...(rest.includes(EXTRAS.lineCandidates) && { candidates: [{ text, probability: confidence }] }),
    }
  })
  return { engine, jobs }
}

/** 정해 둔 상자와 읽기로 쪽을 읽는다 */
async function readPage(paper: Paper, boxes: Box[], read: Reader, tuning: Partial<OcrTuning> = {}, cells: CellRules = []) {
  const { engine, jobs } = fakeEngine(boxes, read)
  const stats: OcrPageStats = { droppedLowConf: 0 }
  const items: OcrItem[] = await engine.recognizePage(paper.rgba, paper.w, paper.h, stats, { ...DEFAULT_OCR_TUNING, ...tuning }, cells)
  // 검출 상자 수를 늘 알려야 빈 쪽을 손글씨 모델로 다시 읽지 않는다 // 39f6541d
  assert.equal(stats.detected, boxes.length)
  return { texts: items.map(i => i.text), items, jobs }
}

/** 글자마다 H 꼴 조각 하나로 글을 그리고 글자 가운데 x 들을 돌려준다 */
function write(paper: Paper, text: string, x: number, y: number, size: number): number[] {
  const bar = Math.max(2, size >> 3)
  const width = Math.round(size * 0.8)
  return [...text].map((c, i) => {
    const left = x + Math.round(i * size * 1.2)
    if (c.trim()) paper.rect(left, y, bar, size).rect(left + width - bar, y, bar, size).rect(left, y + (size >> 1), width, bar)
    return left + width / 2
  })
}

/** 세로 획이 고르게 선 글줄 */
function strokes(paper: Paper, x1: number, x2: number, y1: number, y2: number): void {
  for (let x = x1; x + 4 <= x2; x += 9) paper.rect(x, y1, 4, y2 - y1)
}

const middle = (b: Box) => b.y + b.h / 2

// ── 검출

prop("검출 조각마다 감싼 상자가 하나씩 나오고 3000개를 넘긴 만큼만 버렸다고 알린다", 6, async (g, i) => {
  const zoom = g.int(1, 2)
  const side = 320
  const count = i % 2 ? g.int(3001, 4096) : g.int(1001, 3000)
  const paper = new Paper(side * zoom, side * zoom)
  const dots = g.times(count, k => [k % 64 * 5 * zoom, Math.floor(k / 64) * 5 * zoom])
  // 점마다 빨강·초록·파랑 가운데 하나만 어둡다
  dots.forEach(([x, y], k) => {
    for (let py = y; py < y + 3 * zoom; py++) for (let px = x; px < x + 3 * zoom; px++) paper.rgba[(py * paper.w + px) * 4 + k % 3] = 0
  })
  const engine = Object.create(OcrEngine.prototype)
  engine.sharp = sharp
  engine.ort = { Tensor: class { constructor(readonly type: string, readonly data: Float32Array) {} } }
  // 어느 빛이든 어두운 화소를 글자로 보는 검출기
  const darkest = (data: Float32Array, at: number) => Math.min(data[at], data[side * side + at], data[2 * side * side + at])
  engine.det = {
    inputNames: ["in"],
    outputNames: ["out"],
    run: async (given: { in: { data: Float32Array } }) => ({ out: { data: Float32Array.from({ length: side * side }, (_, at) => darkest(given.in.data, at) < 0 ? 0.9 : 0) } }),
  }
  const stats = { droppedLowConf: 0, truncatedBoxes: 0 }
  const boxes: Box[] = await engine.detect(paper.rgba, paper.w, paper.h, { ...DEFAULT_OCR_TUNING, detLongSide: side }, stats)
  assert.deepEqual([boxes.length, stats.truncatedBoxes], [Math.min(count, 3000), Math.max(0, count - 3000)])
  boxes.forEach((b, k) => {
    const [x, y] = dots[k]
    const dot = 3 * zoom
    const covers = b.x <= x && b.y <= y && b.x + b.w >= x + dot && b.y + b.h >= y + dot
    assert.ok(covers && b.w <= 2 * dot + 2 && b.h <= 2 * dot + 2, `${k} ${JSON.stringify(b)}`)
  })
}) // 36be3d31

prop("검출 입력 두 변은 32~4096 의 32 배수이고 긴 변은 요청값에 맞추되 짧은 변이 글자를 잃을 만큼 줄지 않는다", 120, g => {
  const long = g.int(16, 9000)
  const short = Math.max(16, Math.round(long / g.pick([1, 1.4, 3, 12, 25, 55])))
  const asked = g.pick([960, g.int(32, 4096), g.int(4097, 9000)])
  const { dw, dh } = detInputSize(long, short, asked)
  assert.ok([dw, dh].every(v => v % 32 === 0 && v >= 32 && v <= 4096), `${dw}×${dh}`)
  assert.deepEqual(detInputSize(short, long, asked), { dw: dh, dh: dw })
  const limit = Math.min(asked, 4096)
  const fit = short * limit / long
  if (fit >= 80) return assert.ok(Math.abs(dw - limit) <= 16 && Math.abs(dh - fit) <= 16, `${dw}×${dh}`)
  // 짧은 변이 80px 밑으로 줄 띠는 80 을 32 배수로 맞춘 96 이다. 77·154·303 처럼 80/변×변 이 소수 오차로 80 에 못 미치는 변은 지금 64 가 된다
  const exact = short * (80 / short) >= 80
  assert.ok(dh >= (exact ? 96 : 64) || dw === 4096, `${long}×${short} → ${dw}×${dh}`)
}) // 4c44b03d 13c31707

prop("이어진 확률 조각은 외곽 상자 하나가 되고 흐리거나 티끌인 조각은 빠지며 위에서 아래로 놓인다", 40, g => {
  const side = 60
  const map = new Float32Array(side * side)
  const want: number[][] = []
  for (let k = 0; k < 9; k++) {
    const [x1, y1] = [k % 3 * 20 + g.int(1, 4), Math.floor(k / 3) * 20 + g.int(1, 4)]
    const [w, h] = [g.int(1, 12), g.int(1, 12)]
    const p = g.pick([0.29, 0.31, 0.59, 0.61, 0.95])
    for (let y = y1; y < y1 + h; y++) map.fill(p, y * side + x1, y * side + x1 + w)
    if (p > 0.6 && (w >= 3 || h >= 3)) want.push([y1, x1, y1 + h - 1, x1 + w - 1])
  }
  const got = componentBoxes(map, side, side).map(b => [b.y1, b.x1, b.y2, b.x2])
  assert.deepEqual(got, want.sort((a, b) => a[0] - b[0] || a[1] - b[1]))
})

// ── 인식 모델의 출력 읽기

/** 시점마다 blank·가·나·ab·공백 의 확률 */
const TOKENS = ["가", "나", "ab"]
const CLASSES = TOKENS.length + 2
const tokenText = (c: number) => c > TOKENS.length ? " " : TOKENS[c - 1] ?? ""

/** 합이 1 이 되게 나눈다 */
function shares(raw: number[]): number[] {
  const sum = raw.reduce((a, b) => a + b) || 1
  return raw.map(v => Math.fround(v / sum))
}

prop("가장 확률 높은 글자를 이은 글과 신뢰도·대안·시점이 나오고 확률이 아닌 출력은 시점마다 정규화한다", 40, g => {
  const rows = g.times(g.int(1, 9), () => shares(g.times(CLASSES, () => g.num(0.0001, 1) ** 4)))
  const limit = g.int(0, 3)
  const decode = (data: number[], alternatives?: number) => ctcDecode(Float32Array.from(data), rows.length, CLASSES, TOKENS, alternatives)
  // 이어진 같은 글자는 하나다 — 글자 c 가 시점 from 부터 to 앞까지 이어진다
  const best = rows.map(row => row.indexOf(Math.max(...row)))
  const runs = best.flatMap((c, from) => {
    if (!c || c === best[from - 1]) return []
    const end = best.findIndex((d, t) => t > from && d !== c)
    return [{ c, from, to: end < 0 ? rows.length : end }]
  })
  const got = decode(rows.flat(), limit)
  if (!runs.length) return assert.equal(got, null)
  const want = runs.flatMap(({ c, from, to }) => {
    const row = rows[from]
    // 한 글자짜리만 서로 대안이 된다
    const others = tokenText(c).length > 1 ? [] : [1, 2, 4].filter(k => k !== c && row[k] >= 0.001).sort((a, b) => row[b] - row[a])
    const alternatives = others.slice(0, limit).map(k => ({ text: tokenText(k), confidence: row[k] }))
    return [...tokenText(c)].map(() => ({ step: (from + to - 1) / 2, confidence: row[c], alternatives }))
  })
  const { charScores, ...plain } = got!
  assert.equal(plain.text, runs.map(r => tokenText(r.c)).join(""))
  assert.ok(Math.abs(plain.confidence - runs.reduce((sum, r) => sum + rows[r.from][r.c], 0) / runs.length) < 1e-6)
  assert.deepEqual(charScores!.map((s, k) => ({ step: plain.steps[k], alternatives: [], ...s })), want)
  assert.deepEqual(decode(rows.flat()), plain)

  // 글자 상자는 시점이 줄 상자 밖이어도 줄 상자 안을 왼쪽부터 빈틈없이 채운다
  const box = { x: g.int(-5, 9), y: g.int(0, 9), w: g.int(1, 12), h: g.int(1, 9) }
  const chars = lineChars(plain.text, plain.steps, charScores!, 0, 1, box)!
  assert.equal(chars.map(c => c.text).join(""), plain.text)
  let x = box.x
  for (const { box: b } of chars) {
    assert.ok(b.w >= 0)
    assert.deepEqual([b.x, b.y, b.h], [x, box.y, box.h])
    x += b.w
  }
  assert.equal(x, box.x + box.w)
  assert.equal(lineChars(plain.text, plain.steps.slice(1), charScores!, 0, 1, box), null)

  // 로짓으로 바꿔 넣어도 확률은 같다. 0.001 언저리 대안은 계산 오차로 드나들어 견주지 않는다
  const logits = decode(rows.flat().map(v => Math.log(v) + 20), limit)!
  assert.deepEqual([logits.text, logits.steps], [plain.text, plain.steps])
  const scores = (r: NonNullable<typeof got>) => r.charScores!.flatMap(s => [s.confidence, ...(s.alternatives ?? []).map(a => a.confidence)]).filter(p => p > 0.0011)
  const [a, b] = [scores(logits), scores(got!)]
  assert.equal(a.length, b.length)
  a.forEach((p, k) => assert.ok(Math.abs(p - b[k]) < 1e-4))
})

prop("읽기 후보의 확률은 그 글이 되는 모든 정렬의 확률 합이고 높은 것부터 겹치지 않게 나온다", 30, g => {
  const steps = g.int(1, 4)
  const zero = g.chance(0.4)
  const rows = g.times(steps, () => shares(g.times(CLASSES, () => zero && g.chance(0.4) ? 0 : g.num(0.05, 1))))
  const truth = new Map<string, number>()
  const walk = (t: number, p: number, last: number, text: string): void => {
    if (!p) return
    if (t === steps) return void (text.trim() && truth.set(text.trim(), (truth.get(text.trim()) ?? 0) + p))
    rows[t].forEach((v, c) => walk(t + 1, p * v, c, c === last ? text : text + tokenText(c)))
  }
  walk(0, 1, -1, "")
  const data = Float32Array.from(rows.flat())
  const all = ctcCandidates(data, steps, CLASSES, TOKENS, 999)
  assert.ok(all.every((c, k) => (!k || all[k - 1].probability >= c.probability) && c.probability <= truth.get(c.text)! + 1e-6))
  // 시점 둘까지는 버리는 정렬이 없다
  if (steps < 3) {
    for (const [text, p] of truth) if (p > 1e-3) assert.ok(Math.abs(all.find(c => c.text === text)!.probability - p) < 1e-6, text)
    assert.equal(all[0]?.text, [...truth].sort((a, b) => b[1] - a[1])[0]?.[0])
  }
  assert.deepEqual(ctcCandidates(data, steps, CLASSES, TOKENS, 2), all.slice(0, 2))
  assert.deepEqual(ctcCandidates(data, steps, CLASSES, TOKENS, 0), [])
  const first = ctcCandidates(data.map(v => Math.log(v) + 20), steps, CLASSES, TOKENS, 1)
  if (!zero) assert.deepEqual(first.map(c => c.text), all.slice(0, 1).map(c => c.text))
  // 시점이 아주 많아도 확률이 0 으로 꺼지지 않는다
  if (steps > 1) return
  const long = g.times(900, t => t % 2 ? [0.6, 0.4, 0, 0, 0] : [0.4, 0, 0.6, 0, 0]).flat()
  assert.ok(ctcCandidates(Float32Array.from(long), 900, CLASSES, TOKENS, 2).length)
})

prop("사전은 따옴표와 줄 끝 꼴이 무엇이든 목록의 글자를 차례대로 읽고 다음 항목에서 멈춘다", 20, g => {
  const chars = g.shuffle(["가", "7", ":", "'", "#", " ", '"', "ᄀ"])
  const end = g.pick(["\n", "\r\n"])
  const pad = " ".repeat(g.int(0, 3))
  const quote = (c: string) => /[가ᄀ]/.test(c) && g.chance(0.5) ? c : `'${c === "'" ? "''" : c}'`
  const list = chars.map(c => `${pad}${g.pick(["", "  "])}- ${quote(c)}`)
  assert.deepEqual(parseCharacterDict(["PostProcess:", `${pad}character_dict:`, ...list, `${pad}next: 1`, `${pad}- 나`].join(end)), chars)
  assert.deepEqual(parseCharacterDict(`Global:${end}  model: x`), [])
})

// ── 상자를 가르거나 합쳐 다시 읽기

prop("버린 두 줄 상자는 줄마다 다시 읽어 글자 둘 이상을 확신한 줄만 제자리에 한 번씩 남는다", 40, async g => {
  const size = g.int(24, 40)
  const gap = g.int(3, 8)
  const inCell = g.chance(0.5)
  const ratio = g.pick([g.num(1.7, 1.95), g.num(2.1, 2.9), g.num(3.1, 9)])
  const both = { x: 150, y: 120, w: Math.floor(size * ratio), h: size * 2 + gap }
  const cut = both.y + size
  const [right, bottom] = [both.x + both.w, both.y + both.h]
  const paper = new Paper(560, 300)
  strokes(paper, both.x + 8, right - 8, both.y + 4, cut)
  strokes(paper, both.x + 12, right - 8, cut + gap, bottom - 4)
  const line = () => g.pick([
    { text: g.word(3), confidence: 0.95 },
    { text: "a1", confidence: 0.9 },
    { text: g.pick(["s", "가", "---"]), confidence: 0.95 },
    { text: g.word(4), confidence: 0.89 },
  ])
  // 아랫줄은 검출기가 따로 잡아 이미 읽었을 수도 있다
  const found = g.chance(0.3)
  const lines = [line(), found ? { text: g.word(3), confidence: 0.95 } : line()]
  const below = { ...both, y: cut + gap, h: size }
  const sides = inCell ? [both.x - 3, right + 3] : []
  const read: Reader = ({ box }) => box.h > both.h * 0.7 ? { text: g.word(2), confidence: 0.2 } : lines[middle(box) < cut ? 0 : 1]
  const { items } = await readPage(paper, found ? [both, below] : [both], read, {}, sides.map(x1 => ({ x1, y1: both.y - 10, y2: bottom + 10, thicknessPx: 2 })))
  // 칸 안에서는 줄 높이의 두 배, 밖에서는 세 배 넘게 넓어야 가른다
  const split = ratio > (inCell ? 2 : 3)
  const sure = lines.filter((l, i) => found && i || split && l.confidence >= 0.9 && l.text.length > 1 && l.text !== "---")
  assert.deepEqual(items.map(i => [i.text, middle(i) > cut]), sure.map(l => [l.text, l === lines[1]]))
}) // 9119c2f2 58574396 b4578b5d

prop("문턱을 넘겨 읽혔어도 두 줄을 덮은 상자는 다른 줄이 이미 덮은 조각을 빼고 모두 더 확신해 읽을 때만 줄마다 갈린다", 24, async (g, i) => {
  const size = g.int(30, 44)
  const both = { x: 35, y: 500, w: 370, h: Math.ceil(size * g.num(1.15, 1.6)) }
  const half = both.y + (both.h >> 1)
  const paper = new Paper(480, 660)
  const others = g.times(5, k => ({ x: 35, y: 40 + k * 70, w: 370, h: size }))
  for (const b of others) strokes(paper, 40, 400, b.y + 5, b.y + size - 5)
  strokes(paper, 40, 380, both.y + 3, half - 1)
  strokes(paper, 44, 330, half + 1, both.y + both.h - 3)
  // 줄 사이가 비어 있거나 획 하나가 두 줄을 잇는다
  if (i % 2) paper.rect(200, half - 1, g.int(18, 24), 2)
  // 상자보다 0.1 넘게, 적어도 0.85 는 확신해야 한다. 이미 0.9 로 읽은 상자는 가르지 않는다
  const doubtful = g.pick([g.num(0.5, 0.74), g.num(0.78, 0.88)])
  const before = i % 8 === 7 ? 0.9 : doubtful
  const need = Math.max(before + 0.1, 0.85)
  const sure = g.times(2, () => g.chance(0.7))
  // 아랫줄은 검출기가 따로 잡아 이미 읽었을 수도 있다
  const found = !sure[1] && g.chance(0.5)
  const [whole, top, bottom] = [g.word(8), g.word(6), g.word(6)]
  const read: Reader = ({ box, keep }) => {
    if (box.y < both.y) return { text: g.word(5), confidence: 0.97 }
    if (box.h === both.h) return { text: whole, confidence: keep ? 0.1 : before }
    if (found && box.h === size) return { text: bottom, confidence: 0.97 }
    const k = box.y === both.y ? 0 : 1
    return { text: [top, bottom][k], confidence: sure[k] ? Math.min(1, need + 0.01) : need - 0.02 }
  }
  const { texts, items } = await readPage(paper, [...others, both, ...(found ? [{ ...both, y: half + 1, h: size }] : [])], read)
  const split = before < 0.9 && sure[0] && (sure[1] || found)
  assert.deepEqual(texts.slice(5), [split ? top : whole, ...(found || split ? [bottom] : [])])
  if (split) assert.ok(items[5].y + items[5].h <= items[6].y)
}) // 9c5f0d71

prop("겹쳐 잡은 두 상자는 합쳐 읽은 글이 바깥 글자와 띄어쓰기를 지키고 더 또렷할 때만 한 줄이 된다", 30, async g => {
  const paper = new Paper(480, 120)
  const [left, right] = [`${g.word(3)} ${g.word(2)}`, `${g.word(2)} ${g.word(3)}`]
  const weak = g.num(0.5, 0.8)
  const strong = weak + g.num(0.05, 0.15)
  strokes(paper, 40, 400, 45, 75)
  const [a, b] = [{ x: 35, y: 40, w: 200, h: 40 }, { x: g.int(194, 206), y: 40, w: 205, h: 40 }]
  // 둘째 상자는 안 읽히기도 한다
  const next = g.chance(0.3) ? null : { text: right, confidence: strong }
  const seamLost = `${left.slice(0, -2)}${right.slice(2)}`
  // 표는 [합쳐 읽은 글, 신뢰도, 둘 다 읽혔을 때 합치나, 하나만 읽혔을 때 합치나]
  const [text, confidence, withBoth, withOne] = g.pick<[string, number, boolean, boolean]>([
    [left + right, strong + 0.02, true, true],
    [left + right, weak + 0.02, true, true],
    [left + right, weak - 0.02, false, false],
    [seamLost, strong + 0.02, true, true],
    [seamLost, weak + 0.02, false, true],
    [g.word(3) + left.slice(3) + right, strong + 0.02, false, false],
    [(left + right).replace(/ /g, ""), strong + 0.02, false, true],
  ])
  const { texts } = await readPage(paper, g.shuffle([a, b]), ({ box, keep }) => {
    if (keep) return null
    if (box.w > 300) return { text, confidence }
    return box.x === a.x ? { text: left, confidence: weak } : next
  })
  const apart = next ? [left, right] : [left]
  assert.deepEqual(texts, (next ? withBoth : withOne) ? [text] : apart)
}) // d8197677

prop("글자 하나가 위아래 이웃 줄 조각을 문 세로 상자는 글자만 남긴 자리를 읽는다", 15, async g => {
  const paper = new Paper(300, 400)
  const size = g.int(34, 50)
  const scrap = g.int(3, 5)
  const box = { x: 100, y: 100, w: size + 8, h: Math.max(Math.ceil((size + 8) * 1.55), size + 2 * (scrap + g.int(8, 14))) }
  const y = box.y + ((box.h - size) >> 1)
  const bottom = box.y + box.h - scrap
  write(paper, "보", box.x + 4, y, size)
  paper.rect(box.x + g.int(4, 12), box.y, 20, scrap).rect(box.x + 8, bottom, 20, scrap)
  const { texts, jobs } = await readPage(paper, [box], () => ({ text: "보", confidence: 0.95 }))
  assert.deepEqual(texts, ["보"])
  for (const { box: b } of jobs) assert.ok(b.y >= box.y + scrap && b.y <= y && b.y + b.h >= y + size && b.y + b.h <= bottom, JSON.stringify(b))
}) // 2763e90e

prop("천 단위가 어긋난 수는 늘려 읽은 수가 바를 때만 바뀌고 숫자 밖 글자까지 다르면 원래 숫자를 차례로 품어야 한다", 30, async g => {
  const paper = new Paper(400, 80)
  strokes(paper, 20, 300, 20, 50)
  const unit = g.pick(["", "원"])
  const head = `${g.pick(["", "△"])}${g.int(1, 99)}`
  const groups = g.times(g.int(1, 3), () => String(g.int(100, 999)))
  const whole = [head, ...groups].join(",") + unit
  // 묶음 하나에서 숫자 하나가 빠져 읽혔다
  const at = g.int(0, groups.length - 1)
  const cut = g.int(0, 2)
  const first = [head, ...groups.map((d, i) => i === at ? d.slice(0, cut) + d.slice(cut + 1) : d)].join(",") + unit
  const sure = (text: string) => ({ text, confidence: 0.86 })
  const doubtful = { text: whole, confidence: 0.84 }
  const another = `|${head.replace(/\d+/, d => String(+d + 1))},999${unit}`
  // 표는 [1.6배로 늘린 읽기, 2.2배로 늘린 읽기, 바뀌나]
  const [near, far, fixed] = g.pick<[Read, Read, boolean]>([
    [sure(whole), sure("0"), true],
    [sure(first), sure(whole), true],
    [sure(`|${whole}`), sure("0"), true],
    [sure(whole.replace(",", " ,")), sure(first), false],
    [doubtful, doubtful, false],
    [sure(another), sure(first), false],
  ])
  const { texts } = await readPage(paper, [{ x: 15, y: 15, w: 290, h: 40 }], ({ stretch = 1 }) => {
    if (stretch === 1) return { text: first, confidence: 0.9 }
    return stretch > 2 ? far : near
  })
  assert.deepEqual(texts, [fixed ? whole : first])
}) // c4cbdffd

prop("흐리게 읽힌 표시 기호는 같은 열이나 행에 같은 크기로 확신한 같은 기호가 있을 때만 남는다", 30, async g => {
  const paper = new Paper(400, 400)
  const size = g.int(20, 30)
  const mark = g.pick(["×", "○", "△"])
  const low = g.num(0.2, 0.49)
  const step = g.int(60, 120)
  // 표는 [가로로 떨어진 만큼, 세로로 떨어진 만큼, 크기 배율, 확신한 기호, 짝이 되나]
  const [dx, dy, scale, other, aligned] = g.pick<[number, number, number, string, boolean]>([
    [0, step, 1, mark, true],
    [-step, 0, 1, mark, true],
    [step, step, 1, mark, false],
    [0, step, 1.5, mark, false],
    [0, step, 1, "◇", false],
  ])
  const cross = (cx: number, cy: number, s: number): Box => {
    const [x, y] = [cx - (s >> 1), cy - (s >> 1)]
    paper.stroke(x, y, x + s, y + s, 3).stroke(x + s, y, x, y + s, 3)
    return { x: x - 4, y: y - 4, w: s + 8, h: s + 8 }
  }
  const faint = cross(180, 180, size)
  const clear = cross(180 + dx, 180 + dy, Math.round(size * scale))
  const { texts } = await readPage(paper, [faint, clear], ({ box }) =>
    box.x === faint.x && box.y === faint.y ? { text: mark, confidence: low } : { text: other, confidence: 0.9 })
  assert.deepEqual(texts.sort(), [other, ...(aligned && low >= 0.3 ? [mark] : [])].sort())
}) // 6c17bf11

prop("겹쳐 빈 글로 읽힌 글줄은 이웃도 비었거나 확신해 읽혔을 때만 쪽마다 16개까지 가운데를 다시 읽어 확신한 글을 글자·후보와 함께 낸다", 18, async (g, i) => {
  const pitch = g.int(14, 16)
  // 겹친 빈 줄 여럿, 그 아래 이미 읽힌 낮은 줄 하나와 그 줄에 겹친 빈 줄 하나
  const many = [g.int(2, 6), 15, 16][i % 3]
  const [known, lone] = [many, many + 1]
  const start = 40 + many * pitch + 60
  const rows = [...g.times(many, k => 40 + k * pitch), start, start + pitch]
  const paper = new Paper(360, start + 80)
  for (const cy of rows) strokes(paper, 55, 300, cy - 4, cy + 4)
  const boxes = rows.map((cy, k) => k === known ? { x: 50, y: cy - 12, w: 255, h: 24 } : { x: 50, y: cy - 16, w: 255, h: 32 })
  // 첫 줄 자리에 다른 검출이 하나 더 있으면 그 줄은 다시 읽지 않는다
  const doubled = g.chance(0.3)
  if (doubled) boxes.push({ x: 80, y: rows[0] - 16, w: 190, h: 32 })
  const words = rows.map(() => `${g.word(4)} ${g.word(2)}`)
  const confidence = rows.map(() => g.pick([0.98, 0.98, 0.7]))
  const read: Reader = ({ box }) => {
    const k = rows.indexOf(middle(box))
    return k !== known && box.h > 24 ? null : { text: words[k], confidence: confidence[k] }
  }
  const blanks = many + 1 + Number(doubled)
  const restored = (k: number) => blanks <= 16 && confidence[k] > 0.9 && (k === lone ? confidence[known] > 0.9 : !(doubled && k === 0))
  const { texts, items } = await readPage(paper, boxes, read, { ...EXTRAS, retryWatermarkRows: true })
  assert.deepEqual(texts, words.filter((_, k) => k === known || restored(k)))
  for (const it of items) assert.deepEqual([it.chars?.map(c => c.text).join(""), it.candidates?.[0].text], [it.text, it.text])
  assert.deepEqual((await readPage(paper, boxes, read)).texts, [words[known]])
})

prop("겹쳐 빈 글로 읽힌 글줄은 거르개가 배경 무늬를 지운 쪽에서만 다시 읽는다", 3, async g => {
  const side = 360
  const pitch = g.int(14, 16)
  const rows = g.times(g.int(2, 4), k => 116 + k * pitch)
  const words = rows.map(() => g.word(5))
  const boxes = rows.map(cy => ({ x: 50, y: cy - 16, w: 255, h: 32 }))
  const { engine } = fakeEngine(boxes, ({ box }) => box.h > 24 ? null : { text: words[rows.indexOf(middle(box))], confidence: 0.98 })
  const shade = g.int(190, 200)
  const readRows = async (marked: boolean, filter?: WatermarkFilter) => {
    const paper = new Paper(side, side)
    if (marked) for (let x = 50; x < 285; x++) paper.rect(x, side - 10 - x, 1, 15, shade)
    for (const cy of rows) strokes(paper, 55, 300, cy - 4, cy + 5)
    const size = { originalWidth: side / 3, originalHeight: side / 3 }
    const page = { getOriginalSize: () => size, render: async () => ({ ...size, width: side, height: side, data: paper.rgba }) }
    const config = { ...DEFAULT_BUILTIN_OCR, handwriting: undefined, lines: true as const, watermark: !!filter }
    const { lines } = await ocrOnePage(page, 1, "builtin", engine, [], false, undefined, undefined, config, false, filter)
    return lines!.lines.map(l => l.text)
  }
  assert.deepEqual(await readRows(true, new WatermarkFilter()), words)
  assert.deepEqual([await readRows(true), await readRows(false, new WatermarkFilter())], [[], []])
})

// ── 줄 머리·칸 기호

prop("이중 고리만 든 상자는 무엇으로 얼마나 흐리게 읽었든 ◎ 하나다", 15, async g => {
  const size = g.int(28, 48)
  const paper = new Paper(80, 80).ring(40, 40, size * 0.45, 1.5).ring(40, 40, size * 0.22, 1.5)
  const box = { x: 40 - (size >> 1) - 4, y: 40 - (size >> 1) - 4, w: size + 8, h: size + 8 }
  const { texts } = await readPage(paper, [box], job => job.box.w === box.w ? { text: g.pick(["O", "0", "©"]), confidence: g.num(0.1, 0.9) } : null)
  assert.deepEqual(texts.map(t => t.trim()), ["◎"])
}) // 258a9b7c

prop("줄 머리 마름모는 딴 기호로 읽었든 빠뜨렸든 본문 앞에 한 번 붙는다", 15, async g => {
  const paper = new Paper(420, 100)
  const body = g.word(g.int(4, 6))
  const half = g.int(10, 13)
  const mark = g.pick(["◆", "◇", "◈"])
  const at = write(paper, body, 80, 30, 30)
  const diamond = (r: number) => { for (let k = -r; k <= r; k++) paper.rect(54 - r + Math.abs(k), 45 + k, 2 * (r - Math.abs(k)) + 1, 1) }
  if (mark === "◆") diamond(half)
  else for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) paper.stroke(54 + a * half, 45, 54, 45 + b * half, 2)
  if (mark === "◈") diamond(4)
  const wrong = g.pick(["", "√", "☆", "*"])
  const { texts } = await readPage(paper, [{ x: 36, y: 25, w: 380, h: 40 }], () => ({ text: wrong + body, confidence: 0.95, at: wrong ? [54, ...at] : at }))
  assert.deepEqual(texts, [`${mark} ${body}`])
}) // c6cc87ac

prop("상자 왼쪽에 떨어진 네모는 그 사이에 다른 글이 없으면 본문 앞에 붙고 상자가 네모까지 넓어진다", 15, async g => {
  const paper = new Paper(420, 100)
  const body = g.word(g.int(4, 6))
  const size = g.int(27, 30)
  const x = g.int(20, 28)
  paper.frame(x, 32, size, size, 1)
  const at = [...write(paper, body, 80, 32, 30), ...write(paper, "가", 80 + body.length * 36, 28, 38)]
  const line = { x: 76, y: 24, w: 340, h: 46 }
  const between = g.chance(0.3)
  if (between) paper.rect(64, 40, 5, 12)
  const { items, texts } = await readPage(paper, between ? [line, { x: 60, y: 34, w: 13, h: 24 }] : [line], ({ box }) =>
    box.w > 20 ? { text: `${body}가`, confidence: 0.95, at } : { text: "1", confidence: 0.9 })
  if (between) return assert.ok(texts.includes(`${body}가`))
  assert.deepEqual([texts, items[0].x], [[`□ ${body}가`], x])
}) // 847cd728

prop("빗금 하나만 든 칸은 괄호·쌍점을 지어 읽어도 '/' 이고 다른 획이 더 있으면 읽은 글 그대로다", 15, async g => {
  const paper = new Paper(120, 80)
  const size = g.int(24, 40)
  const more = g.chance(0.4)
  const text = g.pick(["(/:", "(/", "/:", "/)", "(/;"])
  paper.stroke(40, 20 + size, 40 + size / 2, 20, 3)
  if (more) paper.rect(48 + size / 2, 20, 4, size)
  const places: Record<string, number> = { "/": 40 + size / 4, "(": 38 }
  const at = [...text].map(c => places[c] ?? 50 + size / 2)
  const { texts } = await readPage(paper, [{ x: 30, y: 12, w: 70, h: size + 16 }], () => ({ text, confidence: 0.9, at }))
  assert.deepEqual(texts, [more ? text : "/"])
}) // 60c5e89e

prop("이웃 줄 끝자락을 지운 자리에서만 읽힌 줄 머리 가운뎃점은 신뢰도가 어느 쪽이 높든 글 앞에 남는다", 15, async g => {
  const paper = new Paper(300, 80)
  const text = g.word(g.int(3, 5))
  const confidence = g.num(0.6, 0.9)
  const at = write(paper, text, 40, 26, 26)
  paper.rect(28, 38, 2, 2).rect(40, 16, g.int(60, 90), 2)
  const { texts, jobs } = await readPage(paper, [{ x: 20, y: 16, w: 200, h: 42 }], ({ keep }) =>
    keep ? { text: `·${text}`, confidence: confidence + g.num(-0.05, 0.05), at: [29, ...at] } : { text, confidence, at })
  assert.ok(jobs.some(j => j.keep))
  assert.deepEqual(texts, [`·${text}`])
}) // bec25b6e

prop("목차 한 줄은 리더 앞뒤에서 상자가 끊기거나 점·쌍점이 묻거나 '…' 로 시작해 읽혀도 '제목 … 쪽 번호' 하나로 이어진다", 25, async (g, i) => {
  const paper = new Paper(1100, 90)
  const size = 30
  const title = g.word(g.int(3, 5))
  const page = String(g.int(1, 999))
  const junk = () => g.pick(["", ":", "·", "•."])
  // 끊긴 뒤 상자는 점 셋과 덧붙은 글로 시작하기도 한다. 점 셋은 리더로 가르지 않아 글과 함께 '…' 로 읽힌다
  const more = i % 4 === 1 ? g.word(2) : ""
  const split = !!more || g.chance(0.6)
  const stray = !more && g.chance(0.5)
  const start = 20 + title.length * 36
  write(paper, title, 20, 30, size)
  if (stray) paper.rect(start + 14, 36, 4, 4).rect(start + 14, 50, 4, 4)
  if (more) for (let k = 0; k < 3; k++) paper.rect(start + 20 + k * 14, 43, 4, 4)
  write(paper, more, start + 70, 30, size)
  const dots = start + (more ? 70 + more.length * 36 + 14 : stray ? 40 : 14)
  const count = g.int(6, 14)
  for (let k = 0; k < count; k++) paper.rect(dots + k * 14, 43, 4, 4)
  const end = dots + count * 14 + g.int(6, 20)
  write(paper, page, end, 30, size)
  const right = end + page.length * 36
  const next = start + (more ? 14 : 8)
  const cuts = split ? [[14, start - 4], [next, right + 6]] : [[14, right + 6]]
  const boxes = cuts.map(([x1, x2]) => ({ x: x1, y: 22, w: x2 - x1, h: 46 }))
  const { texts, jobs } = await readPage(paper, boxes, ({ box }) => {
    if (box.x + box.w > end + 10) return { text: junk() + page, confidence: 0.95 }
    const text = box.x < start - 20 ? title + junk() : more ? `…${more}` : junk()
    return text ? { text, confidence: 0.95 } : null
  })
  assert.deepEqual(texts, [[title, more, page].filter(Boolean).join(" … ")])
  assert.ok(jobs.every(j => !j.rot))
}) // 1f79a602

prop("줄 앞뒤에 검출되지 않은 글자는 다시 읽어 장 번호나 쪽 번호 꼴일 때만 넣는다", 30, async g => {
  const paper = new Paper(560, 90)
  const body = g.word(g.int(3, 6))
  const size = g.int(24, 32)
  const front = g.chance(0.6)
  const left = 160
  const right = left + body.length * Math.round(size * 1.2)
  write(paper, body, left, 30, size)
  write(paper, "가", front ? left - g.int(50, 75) : right + g.int(45, 80), 30, size)
  const chapters: Array<[string, boolean]> = [["Ⅱ.", true], ["III.", true], ["12 .", true], ["3", false], ["가.", false], ["123.", false], ["||", false]]
  const pages: Array<[string, boolean]> = [["3", true], ["1234", true], ["3.", false], ["가", false], ["12345", false]]
  const [text, ok] = g.pick(front ? chapters : pages)
  const confidence = g.pick([0.45, 0.55, 0.95])
  const { texts } = await readPage(paper, [{ x: left - 6, y: 24, w: right - left + 6, h: size + 12 }], ({ box }) =>
    box.x < left - 10 || box.x > right ? { text, confidence } : { text: body, confidence: 0.95 })
  assert.deepEqual(texts.sort(), [body, ...(ok && confidence > 0.5 ? [text] : [])].sort())
}) // 87cf5842

prop("숫자 앞에 읽지 못한 키 큰 모양이 서 있으면 줄을 버리거나 △ 를 붙이고 없으면 읽은 숫자 그대로다", 30, async g => {
  const paper = new Paper(320, 70)
  const digits = String(g.int(1, 9999))
  const at = write(paper, digits, 80, 20, 28)
  // 괄호는 읽었고 막대와 △ 는 읽지 못했다
  const [bracket, sign, want] = g.pick([["", "", digits], ["", "△", `△${digits}`], ["", "막대", undefined], ["(", "막대", undefined]])
  if (sign === "△") paper.stroke(40, 46, 54, 21, 2).stroke(54, 21, 68, 46, 2).stroke(40, 46, 68, 46, 2)
  if (sign === "막대") paper.rect(58, 20, 5, 28)
  if (bracket) paper.rect(40, 20, 4, 28)
  const box = { x: 30, y: 12, w: 270, h: 44 }
  const blank = { ...box, h: 43 }
  const read: Reader = job => job.box.h === box.h ? { text: bracket + digits, confidence: 0.95, at: bracket ? [42, ...at] : at } : null
  const [line, none] = await fakeEngine([], read).engine.recognizeLines(paper.rgba, paper.w, [box, blank])
  assert.deepEqual([line?.text, none], [want, null])
}) // 0772fa25

// ── 옵션과 줄 결과

it("글자·읽기 후보 옵션은 ocrLines 와 함께 0~5 만 받고 엔진 설정으로 옮긴다", async () => {
  const lines = { ocrLines: true } as const
  for (const key of ["ocrChars", "ocrLineCandidates"] as const) {
    for (const bad of [-1, 6, 2.5, "3", null, ...(key === "ocrChars" ? [] : [true])]) {
      assert.match(validateOcrOptions({ ...lines, [key]: bad }) ?? "", new RegExp(`${key} 는 .*0~5 정수`))
      assert.throws(() => toParseOptions({ ...lines, [key]: bad }, "/x"), { code: "INVALID_OPTIONS" })
      assert.throws(() => builtinOcrConfig({ ...lines, [key]: bad as never }), new RegExp(key))
    }
    for (const alone of [{ [key]: 3 }, { [key]: 3, ocrLines: false }]) assert.match(validateOcrOptions(alone) ?? "", /ocrLines 와 함께/)
    for (const good of [{ [key]: 0 }, { ...lines, [key]: 1 }, { ocrLines: "all", [key]: 5 }] as const) assert.equal(validateOcrOptions(good), null)
    assert.deepEqual(toParseOptions({ ...lines, [key]: 3 }, "/x"), { filePath: "/x", ...lines, [key]: 3 })
    assert.deepEqual(cliOcrEngineOptions({ ...lines, [key]: "3" }), { ...lines, [key]: 3 })
    assert.match(validateOcrOptions(cliOcrEngineOptions({ ...lines, [key]: "abc" })) ?? "", /"abc"/)
    const rejected = await parse(Buffer.from("%PDF-1.4\n"), { ...lines, [key]: 6 })
    assert.match(rejected.success ? "" : rejected.error, new RegExp(key))
    // 끄면 기본 설정 객체 그대로다
    assert.equal(builtinOcrConfig({ ...lines, [key]: 0 }).tuning, DEFAULT_OCR_TUNING)
    assert.equal(builtinOcrConfig({ [key]: 0 }), DEFAULT_BUILTIN_OCR)
  }
  assert.equal(validateOcrOptions({ ocrChars: false }), null)
  assert.deepEqual(cliOcrEngineOptions({ ...lines, ocrChars: true }), { ...lines, ocrChars: true })
  assert.equal(builtinOcrConfig({ ...lines, ocrChars: false }).tuning, DEFAULT_OCR_TUNING)
  assert.equal(DEFAULT_OCR_TUNING.detLongSide, 960)
  const { tuning } = builtinOcrConfig({ ...lines, ocrChars: true, ocrLineCandidates: 2, ocrDetLongSide: 1280 })
  assert.deepEqual(tuning, { ...DEFAULT_OCR_TUNING, chars: 0, lineCandidates: 2, detLongSide: 1280 })
})

prop("줄 결과는 상자와 신뢰도를 옮기고 글자·후보는 있을 때만 실으며 빈 칸 다시 읽기는 글자 상자도 줄과 함께 옮긴다", 10, async g => {
  const box = { x: g.int(1, 40), y: g.int(1, 40), w: 30, h: 10 }
  const text = g.word(2)
  const item: OcrItem = { text, ...box, confidence: 0.9 }
  const extra = { chars: [{ text, box, confidence: 0.9 }], candidates: [{ text, probability: 0.8 }] }
  assert.deepEqual(toOcrLine(item), { text, box, confidence: 0.9 })
  assert.deepEqual(toOcrLine({ ...item, ...extra }), { text, box, confidence: 0.9, ...extra })
  const { lines } = pageLines(1, 100, 100, 3, 0, [item], [{ ...item, ...extra, y: 50 }])
  assert.deepEqual(lines.map(l => [l.dropped, l.chars, l.candidates]), [[undefined, undefined, undefined], [true, extra.chars, extra.candidates]])
  // 괘선으로 닫힌 빈 칸 하나를 다시 읽는다
  const [x, y] = [g.int(60, 200), g.int(60, 200)]
  const paper = new Paper(900, 700)
  for (let k = 0; k < 20; k++) paper.rect(x + 20 + k * 3, y + 30, 1, 20)
  const side = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, thicknessPx: 1 })
  const ruling = {
    horizontals: [side(x, y, x + 100, y), side(x, y + 100, x + 100, y + 100)],
    verticals: [side(x, y, x, y + 100), side(x + 100, y, x + 100, y + 100)],
  }
  const reader = { recognizePage: async () => [{ ...item, ...extra }] }
  const [moved] = await rescueEmptyCells(reader, DEFAULT_OCR_TUNING, paper.rgba, paper.w, paper.h, ruling, [])
  // 칸 안쪽에 두른 흰 여백 때문에 칸 자리보다 조금 왼쪽 위다
  assert.ok(moved.x > x - 20 && moved.x < x + 45 && moved.y > y - 20 && moved.y < y + 45)
  assert.deepEqual(moved.chars![0].box, { ...box, x: moved.x, y: moved.y })
})

it("모델이 있으면 글·목차 줄·△ 숫자·세로로 쌓인 글을 읽는다", async t => {
  if (!(await getOcrModelStatus()).every(s => s.verified)) return t.skip("OCR 모델 미설치")
  const text = (x: number, y: number, size: number, value: string) => `<text x="${x}" y="${y}" font-size="${size}" font-family="sans-serif">${value}</text>`
  const stack = [..."국균도시"].map((c, k) => text(40, 30 + k * 34, 18, c) + text(120, 30 + k * 34, 18, `${(k + 1) * 1234},567`)).join("")
  const bars = `<rect x="30" y="0" width="2" height="170"/><rect x="100" y="0" width="2" height="170"/>`
  const pages: Array<[number, number, string, string[]]> = [
    [420, 80, text(20, 52, 32, "대한민국 정부 2026"), ["대한민국", "2026"]],
    [1400, 90, text(30, 58, 34, `Ⅱ. 대내외 여건 ${"·".repeat(8)}141`), ["여건 … 141"]],
    [600, 80, text(30, 52, 30, "△400,352") + text(330, 52, 30, "1,246,820"), ["△400,352", "|1,246,820"]],
    [800, 170, bars + stack, ["국", "도"]],
  ]
  const engine = await OcrEngine.create()
  try {
    for (const [w, h, body, wanted] of pages) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="white"/>${body}</svg>`
      const pixels = new Uint8Array(await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer())
      const items = await engine.recognizePage(pixels, w, h)
      const read = items.map(i => i.text).join("|")
      for (const want of wanted) assert.ok(read.includes(want), `${want}: ${read}`)
      if (h === 170) assert.ok(items.filter(i => i.x < 100).every(i => i.x >= 32 && i.h <= 30))
    }
  } finally { await engine.destroy() }
})
