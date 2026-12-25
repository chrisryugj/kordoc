/**
 * OCR 엔진의 숨은 불변조건 — 식으로 닫히지 않아 진짜 함수로 확인하는 것과, 깨졌다가 고친 것. 식으로 닫히는 것은 bench/ocr-proofs/core.smt2 에 있다.
 * 모델 없이 돈다: 쪽은 읽기를 정해 둔 인식기로, 줄은 시점마다 글자를 정해 둔 모델로 읽는다
 */

import assert from "node:assert/strict"
import { it } from "node:test"
import { badThousands, type CharScore, componentBoxes, ctcDecode, DEFAULT_OCR_TUNING, getOcrEngine, joinGapLeaders, OcrEngine, type OcrItem, type OcrTuning, rereadNumberText } from "../src/ocr/engine.js"
import { median, topSteps } from "../src/ocr/engine-decode.js"
import { DET_MEAN, DET_STD, type LineJob } from "../src/ocr/engine-params.js"
import { bandBoxes, type Box, detInput, fillRecInput } from "../src/ocr/crop.js"
import { restoreGlyphs, ringAsks } from "../src/ocr/glyph-restore.js"
import { grayAt, inkStats } from "../src/ocr/ink.js"
import { stackedGlyphBands } from "../src/ocr/line-split.js"
import { DEFAULT_OCR_MODELS } from "../src/ocr/models.js"
import type { LineInput } from "../src/ocr/ort-pool.js"
import { lineJobs, PageRead } from "../src/ocr/page-read.js"
import { dateCommas, dateDots, joinDigitGroups, joinLeaderItems, restoreSymbols, smartQuotes } from "../src/ocr/postprocess.js"
import { mergedParts, mergeRowOverlaps } from "../src/ocr/row-merge.js"
import { findOcrTextGaps } from "../src/ocr/text-gaps.js"
import { ctcCandidates } from "../src/ocr/ctc-beam.js"
import { type Gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"

type Read = { text: string; confidence: number; charScores?: CharScore[] }

/** 검출 상자와 읽기를 정해 두고 쪽을 읽는다 */
async function readPage(paper: Paper, boxes: Box[], read: (job: LineJob) => Read | null, tuning: Partial<OcrTuning> = {}) {
  const engine = Object.create(OcrEngine.prototype), stats = { droppedLowConf: 0, dropped: [] as OcrItem[] }
  engine.detect = async () => boxes
  engine.recognizeJobs = async (_rgba: Uint8Array, _width: number, asked: LineJob[]) => asked.map(job => {
    const got = read(job)
    return got && { steps: [...got.text].map((_, i) => i), stepPx: job.box.w / [...got.text].length, ...got }
  })
  const items: OcrItem[] = await engine.recognizePage(paper.rgba, paper.w, paper.h, stats, { ...DEFAULT_OCR_TUNING, ...tuning })
  return { items, stats }
}

/** 시점마다 고를 글자 번호(0 은 빈칸)를 정해 둔 모델로 줄을 읽는 엔진 */
function modelEngine(dict: string[], pick: (line: LineInput, t: number, T: number) => number) {
  return Object.assign(Object.create(OcrEngine.prototype), { reads: new Map(), dict, recModel: { softmax: true }, computeLine: async (line: LineInput) => {
    const T = line.width / 8, C = dict.length + 2, data = new Float32Array(T * C)
    for (let t = 0; t < T; t++) data[t * C + pick(line, t, T)] = 0.9
    return { T, C, data, steps: line.full ? undefined : topSteps(data, 0, T, C, true) }
  } })
}

/** 세로 획이 고르게 선 글줄 */
const strokes = (paper: Paper, x: number, y: number, w: number, h: number) => { for (let at = x; at + 4 <= x + w; at += 9) paper.rect(at, y, 4, h) }

/** 획·점·괘선·고리가 아무렇게나 놓인 그림 */
function doodle(g: Gen, w: number, h: number): Paper {
  const paper = new Paper(w, h)
  for (let n = g.int(2, 14); n > 0; n--) {
    const x = g.int(0, w - 4), y = g.int(0, h - 4), size = g.int(6, 26)
    g.pick([() => paper.rect(x, y, g.int(2, 24), g.int(2, 20)), () => paper.stroke(x, y, x + g.int(-24, 24), y + size), () => paper.ring(x, y, size / 2, 2), () => paper.rect(x, 0, 2, h), () => paper.rect(0, y, w, 2)])()
  }
  return paper
}
const someBox = (g: Gen, W: number, H: number, w = g.int(8, W), h = g.int(8, Math.min(H, 60))): Box => ({ x: g.int(0, W - w), y: g.int(0, H - h), w, h })
const within = (a: Box, b: Box) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h
/** 값 n 개를 늘어놓는 모든 꼴 */
const every = (n: number, values: number[]): number[][] => n ? every(n - 1, values).flatMap(v => values.map(x => [...v, x])) : [[]]

// ── 깨졌다가 고친 것

it("줄 머리 가운뎃점을 지운 crop 에서 가져와도 글자마다 상자가 있다", async () => {
  const paper = new Paper(300, 80).rect(28, 38, 2, 2).rect(40, 16, 80, 2)
  const read = (text: string, steps: number[]) => ({ text, confidence: 0.8, charScores: [...text].map(c => ({ confidence: c === "·" ? 0.7 : 0.9 })), steps, stepPx: 1 })
  for (const x of [40, 80, 120]) paper.rect(x, 26, 20, 26)
  const { items: [line] } = await readPage(paper, [{ x: 20, y: 16, w: 200, h: 42 }], ({ keep }) => keep ? read(" ·군의원", [2, 9, 30, 70, 110]) : read("군의원", [30, 70, 110]), { chars: 0 })
  assert.deepEqual(line.chars?.map(c => [c.text, c.confidence, c.box.x]), [["·", 0.7, 28], ["군", 0.9, 40], ["의", 0.9, 71], ["원", 0.9, 111]])
}) // core-17

it("채운 자리에 지어낸 글자만 남은 줄은 못 읽은 줄이다", async () => {
  // 상자 높이를 다 채운 획은 괘선으로 빠져 키 큰 덩어리가 하나도 없다
  const paper = new Paper(80, 60).rect(20, 20, 4, 40).rect(20, 38, 12, 4), engine = modelEngine(["7"], (_, t, T) => Number(t === T - 1))
  assert.deepEqual(await engine.recognizeJobs(paper.rgba, paper.w, [{ box: { x: 18, y: 20, w: 16, h: 40 }, rot: 0, group: 0 }]), [null])
}) // core-22

prop("두 상자가 함께 문 가운데 줄은 갈라 다시 읽어도 한 번만 나오고, 아래가 빈 상자에서 빈 조각을 읽지 않는다", 10, async (g, i) => {
  const size = g.int(20, 30), pitch = size + g.int(14, 20), paper = new Paper(420, 60 + 6 * pitch), words = g.times(6, () => g.word(5)), weak = i % 2 ? 0.2 : 0.6
  words.forEach((_, k) => strokes(paper, 20, 20 + k * pitch, 360, size))
  const lines = (from: number, n: number, more = 0) => ({ x: 10, y: 16 + from * pitch, w: 380, h: (n - 1) * pitch + size + 8 + more })
  // 둘째 상자는 가운데 줄과 아랫줄을 물었거나 가운데 줄만 물었다
  const boxes = g.shuffle([lines(0, 2), ...g.chance(0.5) ? [lines(1, 2)] : [lines(1, 1), lines(2, 1)], lines(3, 1), lines(4, 1), lines(5, 1, 30)])
  const { items } = await readPage(paper, boxes, ({ box }) => {
    const text = box.h > size + 30 ? "뭉갠 글줄" : box.h ? words[Math.floor((box.y + box.h / 2 - 16) / pitch)] : "빈 조각"
    return text ? { text, confidence: text[0] === "뭉" ? weak : 0.95 } : null
  })
  assert.deepEqual(items.map(i => i.text), i % 2 ? words : [...words.slice(0, 5), "뭉갠 글줄"])
}) // core-05 core-29

it("같은 열의 기호를 보고 되살린 표지는 버린 줄에서 빠진다", async () => {
  const paper = new Paper(300, 300).ring(114, 114, 11, 2).ring(114, 164, 11, 2).ring(214, 264, 7, 2), boxes = [[100, 100], [100, 150], [200, 250]].map(([x, y]) => ({ x, y, w: 28, h: 28 }))
  const { items, stats } = await readPage(paper, boxes, ({ box }) => ({ text: "○", confidence: box.y === 100 ? 0.9 : 0.44 }))
  assert.deepEqual([items.map(i => i.y), stats.dropped.map(d => d.y), stats.droppedLowConf], [[103, 153], [257], 1])
}) // core-30

prop("확률이 아닌 출력은 가장 큰 값이 0~1 이어도 음수가 섞였으면 정규화한다 — 신뢰도와 읽기 후보가 같은 규칙이다", 60, g => {
  const row = Float32Array.from([-3, g.num(0.05, 1), -g.num(0, 4), g.num(-4, 0.04)]), [{ probability }] = ctcCandidates(row, 1, 4, ["가", "나"], 1), read = ctcDecode(row, 1, 4, ["가", "나"], 2)!
  assert.ok(Math.abs(read.confidence - probability) < 1e-6)
  assert.ok(read.charScores![0].alternatives!.every(a => a.confidence > 0 && a.confidence < read.confidence))
}) // core-49

it("검출 모델이 입력보다 작은 확률맵을 내면 엉뚱한 상자를 내지 않고 까닭을 알린다", async () => {
  const engine = Object.create(OcrEngine.prototype)
  engine.ort = { Tensor: class {} }
  engine.det = { inputNames: ["in"], outputNames: ["out"], run: async () => ({ out: { data: new Float32Array(16 * 16) } }) }
  await assert.rejects(engine.detMap(new Uint8Array(64 * 64 * 3), 64, 64), /OCR det 출력/)
}) // core-57

// ── 상자와 작업

prop("쪽을 읽는 작업은 묶음마다 상자 하나이고 지운 crop 바로 뒤에 같은 상자의 원본이 오며 결과는 위에서 아래로 놓인 유한한 상자다", 40, async g => {
  const paper = doodle(g, 420, 260), boxes = g.times(g.int(1, 9), () => someBox(g, 420, 250)), word = () => g.pick([g.word(4), "1,23", "·"])
  const reader: any = new PageRead(async jobs => jobs.map(j => g.chance(0.15) ? null : { text: word(), confidence: g.num(0.1, 1), steps: [], stepPx: 1 }), paper.rgba, 420, 260, DEFAULT_OCR_TUNING, { limit: 0, slack: 0 })
  const plan: LineJob[] = reader.plan(boxes), owner = new Map<number, Box>(), rereadLost = reader.rereadLost
  plan.forEach((j, i) => {
    assert.equal(owner.get(j.group) ?? j.box, j.box)
    owner.set(j.group, j.box)
    if (j.keep) assert.deepEqual([plan[i + 1].box, plan[i + 1].keep, plan[i + 1].group], [j.box, undefined, j.group])
  })
  // 버린 상자와 빈 상자는 따로다
  reader.rereadLost = (lost: Box[], blank: Box[]) => { assert.ok(!lost.some(b => blank.includes(b))); return rereadLost.call(reader, lost, blank) }
  const items: OcrItem[] = await reader.lines(boxes, [])
  items.forEach((it, i) => assert.ok([it.x, it.y, it.w, it.h].every(Number.isFinite) && (!i || items[i - 1].y < it.y || items[i - 1].y === it.y && items[i - 1].x <= it.x)))
  const groups = g.times(g.int(0, 5), () => g.times(g.int(1, 4), () => someBox(g, 400, 200)))
  reader.ask = async (jobs: LineJob[]) => jobs.map(j => j.box)
  assert.deepEqual(await reader.readGroups(groups), groups)
}) // core-27 core-67 core-71 core-72

prop("고리 속 상자는 줄 안이고 쌓인 글자는 띠마다 상자가 있으며 지운 crop 에는 남긴 자리가 있다", 150, g => {
  const size = g.int(9, 20), n = g.int(2, 4), w = size + g.int(3, 9), h = n * (size + 6), tall = new Paper(w, h), cx = g.int(20, 180), line = new Paper(200, 50).ring(cx, 25, g.int(11, 16), 1.5).rect(cx - 3, 20, 2, 9), page = { x: 0, y: 0, w: 200, h: 50 }
  for (let k = 0; k < n; k++) tall.rect(g.int(0, 3), k * (size + 6) + 3, g.int(2, size), size)
  const gray = tall.gray(), bands = stackedGlyphBands(gray, w, h, inkStats(gray))
  if (bands) assert.equal(bandBoxes({ x: 0, y: 0, w, h }, bands, h).length, bands.length)
  for (const { box } of ringAsks(line.rgba, 200, page, "가", [0], 0)) assert.ok(within(box, page) && box.w * box.h > 0)
  // 글줄 위아래에 이웃 줄 끝자락, 양옆에 칸 테두리
  const cell = new Paper(200, 50).rect(g.int(0, 8), 0, 2, 50).rect(g.int(190, 197), 0, 2, 50).rect(g.int(20, 60), 0, g.int(20, 90), g.int(1, 4)).rect(g.int(20, 60), 47, g.int(0, 90), 3)
  for (const x of [30, 70, 110]) cell.rect(x, 14, 22, g.int(16, 24))
  const crop = cell.gray(), [{ keep: k }] = lineJobs(page, 0, crop, inkStats(crop), DEFAULT_OCR_TUNING)
  if (k) assert.ok(k.x0 < k.x1 && k.y0 < k.y1 && within({ x: k.x0, y: k.y0, w: k.x1 - k.x0, h: k.y1 - k.y0 }, page))
}) // core-08 core-14 core-73

prop("겹친 상자를 이어도 잃는 상자가 없고 다시 이으면 그대로이며 되돌린 목록은 합친 상자나 원 상자뿐이다", 60, async g => {
  const paper = new Paper(300, 120), boxes = g.times(g.int(2, 6), () => someBox(g, 300, 110, g.int(30, 150), g.int(24, 34)))
  for (const b of boxes) strokes(paper, b.x + 2, b.y + 5, b.w - 4, b.h - 10)
  const merged = mergeRowOverlaps(paper.rgba, 300, boxes), parts = mergedParts(boxes, merged), engine = Object.create(OcrEngine.prototype)
  assert.deepEqual(mergeRowOverlaps(paper.rgba, 300, merged), merged)
  for (const b of boxes) assert.ok(merged.includes(b) || [...parts].some(([u, own]) => own.includes(b) && within(b, u)))
  engine.recognizeJobs = async (_r: unknown, _w: number, jobs: LineJob[]) => jobs.map(() => g.chance(0.3) ? null : { text: g.word(3), confidence: g.num(0, 1) })
  const kept: Box[] = await engine.confirmRowMerges(paper.rgba, 300, boxes, merged, DEFAULT_OCR_TUNING)
  assert.ok(kept.every(b => merged.includes(b) || boxes.includes(b)) && boxes.every(b => kept.some(k => within(b, k))))
}) // core-26 core-32 core-38

// ── 줄 인식

prop("줄 결과는 작업 차례대로이고 글자·시점·점수의 수가 같으며 함께 읽은 줄이나 쪽에 매이지 않고 래스터를 바꾸지 않는다", 25, async g => {
  const dict = ["가", "7", ".", "ab", "(cid:"], pages = g.times(2, () => doodle(g, 160, 100)), before = pages.map(p => p.rgba.slice())
  const pick = ({ rgb, w }: LineInput, t: number, T: number) => { const c = rgb[(24 * w + Math.min(w - 1, t * 8)) * 3] % 9; return t > T - 3 ? 2 : c < 7 ? c : 0 }
  const jobs = pages.map(() => g.times(g.int(1, 8), i => ({ box: someBox(g, 160, 90), rot: g.pick([0, 0, 90, 180]), group: i }))), read = (e: any, k: number, asked = jobs[k]) => e.recognizeJobs(pages[k].rgba, 160, asked, 0, 0)
  const engine = modelEngine(dict, pick), alone = [await read(engine, 0), await read(engine, 1)], order = g.shuffle(jobs[0].keys())
  engine.reads.clear()
  assert.deepEqual(await Promise.all([read(engine, 0), read(engine, 1)]), alone)
  assert.deepEqual(await read(modelEngine(dict, pick), 0, order.map(i => jobs[0][i])), order.map(i => alone[0][i]))
  assert.deepEqual(pages.map(p => p.rgba), before)
  for (const r of alone.flat()) if (r) assert.ok(r.text && new Set([[...r.text].length, r.steps.length, r.charScores.length]).size === 1)
}) // core-16 core-21 core-68 core-69

it("GPU 가 NaN 만 내거나 빈 줄로 읽은 줄은 CPU 가 다시 읽는다", async () => {
  const engine = modelEngine(["가"], (_, t) => Number(t === 2)), cpu = engine.computeLine, box = { x: 0, y: 0, w: 60, h: 40 }
  for (const v of [NaN, 0]) {
    engine.reads.clear()
    engine.computeLine = async (line: LineInput, exact: boolean) => exact ? cpu(line) : { T: 40, C: 3, approx: true, steps: topSteps(new Float32Array(120).fill(v), 0, 40, 3, true) }
    const [read] = await engine.recognizeJobs(new Paper(60, 40).rgba, 60, [{ box, rot: 0, group: 0 }], 0, undefined, { limit: 1, slack: 0, each: new Map() })
    assert.equal(read.text, "가")
  }
}) // core-56

it("엔진은 모델 선택마다 하나이고 못 만든 것만 잊는다", async () => {
  const create = OcrEngine.create, get = (path: string) => getOcrEngine({ ...DEFAULT_OCR_MODELS, rec: { file: { path, sha256: "0" } } })
  let made = 0, broken = true
  OcrEngine.create = async models => { made++; await null; if (broken && JSON.stringify(models).includes("b.onnx")) throw new Error("없음"); return {} as OcrEngine }
  try {
    const [a, ...bs] = await Promise.allSettled([get("a.onnx"), get("b.onnx"), get("b.onnx")])
    assert.deepEqual([a.status, ...bs.map(b => b.status), made], ["fulfilled", "rejected", "rejected", 2])
    broken = false
    assert.equal(await get("a.onnx"), (a as PromiseFulfilledResult<OcrEngine>).value)
    await get("b.onnx")
    await get("b.onnx")
    assert.equal(made, 3)
  } finally { OcrEngine.create = create }
}) // core-41

// ── 정의역을 다 센 것

it("4×3 확률맵 4,096개에서 성분 상자는 이웃을 따라 채운 것과 같고 문턱을 못 넘은 자리가 NaN 이어도 같다", () => {
  for (let bits = 0; bits < 4096; bits++) {
    const cells = [...Array(12).keys()], left = new Set(cells.filter(p => bits >> p & 1))
    const fill = (p: number): number[] => left.delete(p) ? [p, ...p % 4 ? fill(p - 1) : [], ...p % 4 < 3 ? fill(p + 1) : [], ...fill(p - 4), ...fill(p + 4)] : []
    const want = cells.map(fill).filter(at => at.length).map(at => { const xs = at.map(p => p % 4), ys = at.map(p => p >> 2); return [Math.min(...ys), Math.min(...xs), Math.max(...ys), Math.max(...xs)] })
    for (const low of [0.1, NaN]) assert.deepEqual(componentBoxes(Float32Array.from(cells, p => bits >> p & 1 ? 0.9 : low), 4, 3).map(b => [b.y1, b.x1, b.y2, b.x2]), want.filter(([y1, x1, y2, x2]) => y2 - y1 > 1 || x2 - x1 > 1).sort((a, b) => a[0] - b[0] || a[1] - b[1]))
  }
}) // core-36 core-55

it("모델 입력은 채널마다 값 하나의 함수이며 작은 상자의 대비·중앙값이 정의와 같다", () => {
  const plane = 256, rgb = Uint8Array.from({ length: plane * 3 }, (_, i) => Math.floor(i / 3) * [1, 7, 13][i % 3] % 256), det = detInput(rgb, plane, DET_MEAN, DET_STD), rec = new Float32Array(plane * 3)
  fillRecInput(rgb, plane, plane, rec)
  for (let v = 0; v < 256; v++) for (let c = 0; c < 3; c++) {
    const value = rgb[v * 3 + 2 - c]
    assert.deepEqual([det[c * plane + v], rec[c * plane + v]], [Math.fround((value / 255 - DET_MEAN[c]) / DET_STD[c]), Math.fround(value / 127.5 - 1)])
  }
  for (let n = 1; n <= 6; n++) for (const values of every(n, [0, 1, 254, 255])) {
    const gray = Uint8Array.from(values), { contrast, inkRatio } = inkStats(gray), flat = values.every(v => v === values[0])
    assert.ok(median(gray) === grayAt(gray, (n - 1) >> 1) && (flat ? !contrast && !inkRatio : contrast > 0 && contrast <= 255 && inkRatio > 0 && inkRatio <= 0.5))
  }
}) // core-46 core-58 core-59

it("따옴표·글자 여섯 자까지의 모든 글에서 곧은 따옴표가 남지 않고 글자 수가 같다", () => {
  for (let n = 0; n <= 6; n++) for (const v of every(n, [0, 1, 2, 3, 4, 5])) { const text = v.map(k => "'\"가2 ("[k]).join(""), out = smartQuotes(text); assert.ok(!/['"]/.test(out) && out.length === n) }
}) // core-63

// ── 글

prop("글자 틈은 글 안의 자리와 상자 안의 구간이고 왼쪽부터 놓인다", 200, g => {
  const paper = new Paper(260, 40), box = { x: 10, y: 4, w: 240, h: 32 }, chars = g.times(g.int(1, 8), () => g.pick(["가", "7", " ", ",", "🄰"])), read = chars.join(""), text = read.replace(/ /g, g.pick(["", "  "])).trim()
  chars.forEach((c, i) => { if (c.trim()) paper.rect(20 + i * 28, 10, g.int(4, 26), 20) })
  findOcrTextGaps(paper.rgba, 260, box, read, text, chars.map((_, i) => 20 + i * 28 - g.int(0, 6)), 1).forEach((v, i, all) => assert.ok(v.at > 0 && text[v.at].trim() && v.left >= box.x && v.left < v.right && v.right <= box.x + box.w && (!i || v.at > all[i - 1].at && v.left >= all[i - 1].right)))
}) // core-23 core-24

prop("줄 잇기는 점·공백 밖의 글자를 잃지 않고 후처리는 숫자를 바꾸거나 지어내지 않으며 바로잡은 수는 다시 어긋나지 않는다", 800, g => {
  const some = (n: number, from: ArrayLike<string>) => g.times(g.int(1, n), () => g.pick(from)).join(""), letters = (list: Array<{ text: string }>) => [...list.map(i => i.text).join("").replace(/[\s.:·…]/g, "")].sort().join("")
  const items = g.times(g.int(1, 6), i => ({ text: some(3, ["가", "12", ".", "…", ":", " ", "3", "·"]), x: i * 60 + g.int(0, 9), y: g.int(0, 9), w: 50, h: 20, confidence: 1 })), all = letters(items)
  assert.equal(letters(joinGapLeaders(new Paper(500, 40).rgba, 500, items.map(i => ({ ...i })))), all)
  assert.equal(letters(joinLeaderItems(items, new Map(items.map(i => [i, { lead: g.chance(0.3), trail: g.chance(0.3) }])))), all)
  const mess = some(24, [..."01239,,,.. ~’", "2021, 1", "385, 426"])
  for (const fix of [dateCommas, joinDigitGroups, dateDots]) assert.equal(fix(mess).replace(/\D/g, ""), mess.replace(/\D/g, ""))
  const read = some(5, "가OoIl|[「·①△ℓ"), glyphs = restoreGlyphs(doodle(g, 90, 40).rgba, 90, { x: 0, y: 0, w: 90, h: 40 }, read, [...read].map((_, i) => i * 18), 1)
  assert.doesNotMatch(restoreSymbols(glyphs), /\d/)
  // 천 단위가 어긋난 수: 한 자가 빠졌고 앞뒤 글자가 다르게 읽혔다
  const whole = g.int(1000, 99999999).toLocaleString("en-US"), at = g.int(1, whole.length - 1), old = `△${whole.slice(0, at)}${whole.slice(at + 1)}원`, now = g.pick(["|", "△", ""]) + whole, fixed = rereadNumberText(old, now)
  if (fixed) assert.ok(!badThousands(fixed))
}) // core-28 core-33 core-62 core-65

it("기호 복원은 2천 자 글도 제곱 시간 안에 끝난다", () => {
  const from = process.cpuUsage()
  for (const bit of ["*", ",", "2021, "]) restoreSymbols(bit.repeat(2000 / bit.length) + "가")
  assert.ok(process.cpuUsage(from).user < 3e6)
}) // core-66
