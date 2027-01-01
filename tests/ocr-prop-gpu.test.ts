/**
 * GPU 로 읽어도 CPU 로만 읽은 것과 결과가 같은가 — GPU 확률은 끝자리가 다르고, 실행기가 죽거나 틀린 값을 낼 수도 있다.
 * 모델 없이 돈다: 확률맵·출력·줄 읽기를 지어내고 GPU 몫에만 오차나 고장을 넣는다
 */

import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, it, mock } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { certainBoxes, componentBoxes, topSteps } from "../src/ocr/engine-decode.js"
import { DEFAULT_OCR_TUNING, OcrEngine, type OcrPageStats } from "../src/ocr/engine.js"
import { nearScore } from "../src/ocr/engine-params.js"
import { SharedClock, withPageTimeout } from "../src/ocr/fetch-gate.js"
import { LineError, ortPool, OrtPool } from "../src/ocr/ort-pool.js"
import { aboveMean, meanConfidence, recognizeOcrPage, settled } from "../src/ocr/raster-ocr.js"
import { type Gen, gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"

/** 가짜 실행기를 써 두는 곳 */
const work = mkdtempSync(join(tmpdir(), "kordoc-gpu-"))
after(() => rmSync(work, { recursive: true, force: true }))

// ─── 검출 ───

let sure = 0
prop("확률맵의 화소가 eps 안에서 어긋나도, certainBoxes 가 낸 상자는 참값의 상자와 같다", 4000, (g, i) => {
  const w = g.int(8, 28), h = g.int(6, 18), eps = 5e-4, truth = new Float32Array(w * h).fill(0.05)
  /** 네모. 가운데나 왼쪽 위에 딴 덩어리를 품은 모양(고리·ㄱ자)도 만든다 */
  const block = (x: number, y: number, bw: number, bh: number, v: number, hole = 0, corner = false) => {
    for (let dy = 0; dy < bh; dy++) for (let dx = 0; dx < bw; dx++) {
      if (corner ? dx < bw - hole && dy < bh - hole : hole && dx >= hole && dy >= hole && dx < bw - hole && dy < bh - hole) continue
      if (x + dx < w && y + dy < h) truth[(y + dy) * w + x + dx] = v
    }
  }
  // 문턱(0.3)과 평균 문턱(0.6) 언저리 값을 자주 섞는다
  const high = () => g.pick([0.6 + g.num(-1.5, 1.5) * eps, 0.61, 0.75, 0.95]), edge = () => 0.3 + g.num(-1.5, 1.5) * eps
  for (let n = g.int(1, 4); n > 0; n--) {
    const x = g.int(0, w - 3), y = g.int(0, h - 3), bw = g.int(2, 12), bh = g.int(2, 8), v = high()
    if (g.chance(0.7)) { block(x, y, bw, bh, v); continue }
    const corner = g.chance(0.5)
    block(x, y, bw + 7, bh + 7, v, 1, corner)
    block(x + (corner ? 0 : 2), y + (corner ? 0 : 2), 3 + g.int(0, bw), 3 + g.int(0, bh), high())
    if (g.chance(0.5)) for (let k = 1; k < 3; k++) truth[Math.min(h - 1, y + 3) * w + Math.min(w - 1, x + (corner ? 3 + bw : 0) + k)] = edge()
  }
  for (let n = g.chance(0.4) ? g.int(1, 4) : 0; n > 0; n--) truth[g.int(0, w * h - 1)] = edge()
  const lean = g.pick([-0.9, 0, 0.9]), gpu = truth.map(v => v + (lean || g.num(-0.99, 0.99)) * eps), plain = (l: ReturnType<typeof componentBoxes>) => l.map(({ x1, y1, x2, y2 }) => [x1, y1, x2, y2])
  const boxes = certainBoxes(gpu, w, h, 0.3, 0.6, eps)
  if (boxes) assert.deepEqual(plain(boxes), plain(componentBoxes(truth, w, h, 0.3, 0.6)))
  if (boxes?.length) sure++
  if (i === 3999) assert.ok(sure > 1500, `장담한 쪽이 ${sure}건뿐이라 규칙이 비었다`)
})

// ─── 글자 ───

/** 한 시점의 확률 — 합이 1, 1·2위가 자주 붙는다 */
function softmaxRow(g: Gen, C: number): Float32Array {
  const logits = g.times(C, () => g.num(-6, 2)), a = g.int(0, C - 1), b = g.int(0, C - 1), top = g.num(2, 6)
  logits[a] = top
  logits[b] = top - g.pick([0, 0.001, 0.01, 0.03, 0.05, 0.5, 3])
  const sum = logits.reduce((s, v) => s + Math.exp(v), 0)
  return Float32Array.from(logits, v => Math.exp(v) / sum)
}

prop("절반 넘는 값에서 멈추는 훑기는 끝까지 훑은 것과 같은 글자를 고른다", 2000, g => {
  const C = g.int(2, 40), T = g.int(1, 6), rows = g.times(T, () => softmaxRow(g, C)), pad = g.int(0, 3) * C
  const data = new Float32Array(pad + T * C)
  rows.forEach((r, t) => data.set(r, pad + t * C))
  const { best, p } = topSteps(data, pad, T, C, true)
  rows.forEach((r, t) => {
    const top = r.indexOf(Math.max(...r))
    assert.equal(best[t], top)
    assert.equal(p[t], r[top])
  })
})

prop("GPU 의 로그 확률비가 0.016 까지 어긋나도, 붙었다(close)고 하지 않은 줄의 글자는 CPU 와 같다", 4000, g => {
  const C = g.int(2, 30), cpu = softmaxRow(g, C), noisy = cpu.map(v => v * Math.exp(g.num(-0.008, 0.008))), sum = noisy.reduce((s, v) => s + v, 0)
  const gpu = topSteps(noisy.map(v => v / sum), 0, 1, C, true)
  if (!gpu.close) assert.equal(gpu.best[0], topSteps(cpu, 0, 1, C, true).best[0])
})

// ─── 쪽 ───

const WORDS = ["사업 개요", "추진 계획", "1,234", "37,369,00", "12.1/18.1", "○", "×", "- 12 -", "3.", "·군의원 선거구", "(1) 접수", "대", "2023 2024p", "합계"]

let pages = 0, noisyReads = 0, closeCalls = 0
prop("줄 신뢰도가 오차 상한 안에서 흔들려도 쪽의 글·상자·버린 줄은 CPU 로만 읽은 것과 같다", 80, async (g, i) => {
  const paper = new Paper(600, 330), rows = g.int(2, 5), boxes: Array<{ x: number; y: number; w: number; h: number }> = []
  for (let r = 0; r < rows; r++) for (let x = g.int(10, 60); x < 480; ) {
    const h = g.int(16, 30), tall = g.chance(0.08) ? 2 : 1, w = Math.min(590 - x, g.pick([20, 60, 140, 250])), y = 20 + r * 62
    for (let k = 0; k < tall; k++) for (let at = x - 3; at < x + w; at += 14) paper.rect(at, y + 3 + k * h, 9, h - 6, 30)
    boxes.push({ x, y, w, h: h * tall })
    x += w + g.pick([1, 4, 60, 200])
  }
  const slackOf = g.pick([1e-5, 1e-3, 6e-3]), same = g.num(0.52, 0.94), opts = { flipProbe: g.chance(0.5), redetect: g.chance(0.5), chars: g.chance(0.3) ? 0 : undefined }
  /** 상자·돌림·배율마다 정해진 참값 — 신뢰도가 서로 붙은 읽기가 많다 */
  const exact = (job: { box: object; rot: number; keep?: boolean; stretch?: number }) => {
    const key = JSON.stringify([job.box, job.rot, job.keep ?? false, job.stretch ?? 0])
    const q = gen([...key].reduce((s, c) => (Math.imul(s, 31) + c.charCodeAt(0)) | 0, i) >>> 0), text = q.pick(WORDS)
    const confidence = q.chance(0.5) ? same + q.pick([0, 0.01, 0.06, 0.1]) * q.pick([-1, 1]) + q.num(-1, 1) * slackOf : q.num(0.2, 1)
    return { text, confidence: Math.min(1, confidence), steps: [...text].map((_, c) => c * 4), stepPx: 3, shake: q.num(-1, 1) }
  }
  const read = async (gpu: boolean) => {
    const engine = Object.create(OcrEngine.prototype), stats: OcrPageStats = { droppedLowConf: 0, dropped: [] }
    engine.detect = async () => boxes.map(b => ({ ...b }))
    engine.recognizeJobs = async (_rgba: Uint8Array, _w: number, jobs: Parameters<typeof exact>[0][], _best: number, _alt: number | undefined, page: { limit: number; slack: number; each: Map<number, number> }) => jobs.map(job => {
      const { shake, ...r } = exact(job), shaken = r.confidence + shake * slackOf
      if (gpu && slackOf > page.limit) closeCalls++
      if (!gpu || slackOf > page.limit || nearScore(shaken, slackOf)) return r
      noisyReads++
      page.slack = Math.max(page.slack, slackOf)
      page.each.set(shaken, slackOf)
      return { ...r, confidence: shaken }
    })
    const tuning = { ...DEFAULT_OCR_TUNING, ...opts, ...(gpu ? {} : { slack: 0 }) }
    const items = await recognizeOcrPage(engine, { models: undefined as never, tuning }, tuning, paper.rgba, paper.w, paper.h, stats)
    // 신뢰도 숫자만 오차 상한 안에서 다를 수 있다
    const plain = JSON.parse(JSON.stringify([items, stats.dropped, stats.droppedLowConf, stats.pageRotation ?? null], (k, v) => k === "confidence" || k === "slack" ? undefined : v))
    return { plain, confidence: items.map(it => it.confidence) }
  }
  const cpu = await read(false), gpu = await read(true)
  assert.deepEqual(gpu.plain, cpu.plain)
  gpu.confidence.forEach((v, k) => assert.ok(Math.abs(v - cpu.confidence[k]) <= slackOf * 1.001, `신뢰도 ${cpu.confidence[k]} → ${v}`))
  pages += Number(cpu.confidence.length > 0)
  if (i === 79) assert.ok(pages > 40 && noisyReads > 400 && closeCalls > 40, `읽은 쪽 ${pages}, 흔들린 읽기 ${noisyReads}, 다시 읽은 줄 ${closeCalls} 뿐이라 규칙이 비었다`)
})

let reread = 0, kept = 0
prop("두 읽기의 평균 신뢰도를 견준 답은 줄마다 오차가 있어도 CPU 로만 읽은 것과 같고, 오차가 큰 줄만 다시 읽는다", 3000, async (g, i) => {
  // 오차가 한쪽으로 몰리면 평균도 그만큼 밀린다. 값을 손본 줄(own 없음)은 쪽에서 가장 나쁜 오차로 쳐야 한다
  const lines = (lean: number) => g.times(g.int(1, 12), () => ({ text: g.word(g.pick([1, 2, 30])), confidence: g.num(0.5, 1), slack: g.pick([1e-5, 1e-3, 6e-3, 1e-2]), shake: lean || g.num(-1, 1), own: g.chance(0.8) }))
  const lean = g.pick([-0.999, 0, 0.999]), a = lines(lean), b = lines(-lean), mean = (l: typeof a) => meanConfidence(l as never), shift = mean(b) - mean(a) + g.pick([0, 1e-4, 2e-3, 6e-3, 0.05]) * g.pick([-1, 1])
  a.forEach(l => { l.confidence += shift })
  let runs = 0, cpu = 0
  const answer = await settled(async limit => {
    assert.ok(++runs < 6)
    cpu = 0
    const [x, y] = [a, b].map(l => {
      let worst = 0
      const each = new Map<number, number>(), items = l.map(({ text, confidence, slack, shake, own }) => {
        if (slack > limit) { cpu++; if (own) each.set(confidence, 0); return { text, confidence } }
        worst = Math.max(worst, slack)
        if (own) each.set(confidence + shake * slack, slack)
        return { text, confidence: confidence + shake * slack }
      }) as never[]
      return { items, stats: { droppedLowConf: 0, slack: { worst, each } } }
    })
    return aboveMean(meanConfidence(x.items), meanConfidence(y.items), x, y)
  })
  assert.equal(answer, mean(a) > mean(b))
  if (runs > 1) { reread += cpu; kept += a.length + b.length - cpu }
  if (i === 2999) assert.ok(reread > 1000 && kept > 1000, `다시 읽은 줄 ${reread}, 그대로 쓴 줄 ${kept}`)
})

// ─── 풀 ───

/** 모델 실행기를 흉내 낸 모듈. 줄의 첫 화소로 글자가 정해지고, GPU 몫(webgpu)에만 FAULT 대로 오차나 고장이 난다 */
const FAKE_ORT = `
import { existsSync } from "node:fs"
let runs = 0, last
export class Tensor { constructor(type, data, dims) { Object.assign(this, { data, dims }) } }
export const InferenceSession = { async create(source, { executionProviders: [ep] }) {
  const gpu = ep === "webgpu", fault = gpu ? process.env.KORDOC_TEST_FAULT : ""
  if (fault === "open") throw new Error("GPU 없음")
  return { inputNames: ["x"], outputNames: ["y"], async run({ x: { data, dims: [n, , , w] } }) {
    if (fault === "die" && ++runs > 2) process.kill(process.pid, "SIGKILL")
    if (fault === "throw" && ++runs > 2) throw new Error("GPU 계산 실패")
    if (fault === "hang" && ++runs > 2) await new Promise(() => {})
    if (!gpu && existsSync(process.env.KORDOC_TEST_CPU_DOWN ?? "")) await new Promise(ok => setTimeout(ok, 20)).then(() => { throw new Error("CPU 계산 실패") })
    if (source === "틀린 모델") throw new Error("Resize 계산 실패")
    // 앞 줄의 출력을 쥔 채 다음 줄을 읽으면 워커마다 메모리가 쌓인다
    if (last?.length && last.buffer.transfer) throw new Error("다 쓴 출력을 돌려주지 않았다")
    const T = 4, C = 6, out = new Float32Array(n * T * C).fill(0.02), size = data.length / n
    for (let i = 0; i < n; i++) for (let t = 0; t < T; t++) {
      const c = (Math.round((data[i * size] + 1) * 127.5) + t + (fault === "wrong" ? 1 : 0)) % C
      out[(i * T + t) * C + c] = 0.9 + (gpu ? 0.001 : 0)
    }
    last = out
    return { y: { data: out, dims: [n, T, C] } }
  } }
} }
`

prop("GPU 가 못 열리거나 죽거나 멎거나 틀린 값을 내도 줄은 모두 끝나고, 글자는 CPU 가 읽은 것과 같다", 18, async (g, i) => {
  const fault = ["", "open", "die", "throw", "wrong", "hang"][i % 6], file = join(mkdtempSync(join(work, "kordoc-ort-")), "ort.mjs")
  writeFileSync(file, FAKE_ORT)
  process.env.KORDOC_TEST_FAULT = fault
  const pool = Object.assign(new OrtPool(pathToFileURL(file).href, true), fault === "hang" ? { silentMs: 1000 } : {}), model = { key: "m", source: "m.onnx", softmax: true }
  try {
    let approx = 0
    for (let round = 0; round < 4; round++) {
      const lines = g.times(g.int(20, 90), () => ({ value: g.int(0, 255), exact: g.chance(0.2), width: g.pick([320, 328]) }))
      const outs = await Promise.all(lines.map(({ value, exact, width }) => pool.read(model, { rgb: new Uint8Array(3 * 48 * 320).fill(value), w: 320, width }, exact)))
      outs.forEach(({ steps, approx: byGpu }, k) => {
        assert.deepEqual([...steps!.best], [0, 1, 2, 3].map(t => (lines[k].value + t) % 6), `${fault || "정상"} ${k}`)
        assert.ok(!(byGpu && lines[k].exact), "정확한 값을 달라고 한 줄을 GPU 가 읽었다")
        assert.ok(Math.abs(steps!.p[0] - 0.9) < (byGpu ? 0.002 : 1e-6))
        approx += Number(byGpu ?? false)
      })
      // GPU 가 첫 줄의 견줌을 마칠 때까지 기다린다
      while ((pool as unknown as { gpu: string }).gpu === "check") await delay(10)
    }
    if (!fault) assert.ok(approx > 0, "GPU 로 읽은 줄이 없어 규칙이 비었다")
    if (fault === "open" || fault === "wrong") assert.equal(approx, 0, "견줌에서 떨어진 GPU 의 값을 썼다")
  } finally {
    pool.close()
    delete process.env.KORDOC_TEST_FAULT
  }
})

it("GPU 가 켜진 뒤 CPU 워커가 고장 나면 CPU 가 맡은 줄만 실패를 돌려받고 프로세스는 산다", async () => {
  // 견주려고 CPU 에도 맡긴 줄의 실패를 받는 곳이 없으면 여기서 처리되지 않은 거절로 시험이 깨진다
  const file = join(mkdtempSync(join(work, "kordoc-ort-")), "ort.mjs"), model = { key: "m", source: "m.onnx", softmax: true }
  const line = (value: number) => ({ rgb: new Uint8Array(3 * 48 * 320).fill(value), w: 320, width: 320 })
  writeFileSync(file, FAKE_ORT.replace("last = out", "if (gpu) await new Promise(ok => setTimeout(ok, 60))\n    last = out"))
  process.env.KORDOC_TEST_CPU_DOWN = file + ".고장"
  const pool = new OrtPool(pathToFileURL(file).href, true)
  try {
    // GPU 는 읽었거나 기다리는 줄이 48개가 되면 열린다. 워커 여덟이 두 줄씩 가져간 줄은 치지 않아, 60줄이면 늦게 뜬 워커가 있을 때 열리지 않은 채 끝났다
    await Promise.all(Array.from({ length: 100 }, (_, k) => pool.read(model, line(k), false)))
    for (let waited = 0; !pool.ready; waited += 10) {
      assert.ok(waited < 30_000, "GPU 가 켜지지 않았다")
      await delay(10)
    }
    writeFileSync(file + ".고장", "")
    const outs = await Promise.allSettled(Array.from({ length: 200 }, (_, k) => pool.read(model, line(k), k % 50 === 0)))
    outs.forEach((o, k) => {
      if (k % 50 === 0) assert.equal(o.status, "rejected")
      else if (o.status === "fulfilled") assert.equal(o.value.steps!.best[0], k % 6)
      else assert.match(o.reason.message, /CPU 계산 실패/)
    })
    assert.ok(outs.filter(o => o.status === "fulfilled").length > 180)
  } finally {
    pool.close()
    delete process.env.KORDOC_TEST_CPU_DOWN
  }
})

it("KORDOC_ORT_THREADS 를 크게 줘도 CPU 워커는 여덟을 넘지 않는다", () => {
  const saved = process.env.KORDOC_ORT_THREADS
  try {
    for (const [set, size] of [["1", 1], ["3", 3], ["8", 8], ["64", 8]] as const) {
      process.env.KORDOC_ORT_THREADS = set
      assert.equal((new OrtPool("file:///없음", false) as unknown as { size: number }).size, size)
    }
  } finally {
    if (saved === undefined) delete process.env.KORDOC_ORT_THREADS
    else process.env.KORDOC_ORT_THREADS = saved
  }
})

it("모델이 틀려 실패한 줄은 그 줄만 실패하고, 실행기를 못 여는 고장과 갈린다", async () => {
  const file = join(mkdtempSync(join(work, "kordoc-ort-")), "ort.mjs"), line = { rgb: new Uint8Array(3 * 48 * 320), w: 320, width: 320 }
  writeFileSync(file, FAKE_ORT)
  const pool = new OrtPool(pathToFileURL(file).href, false), lost = new OrtPool(pathToFileURL(file + ".없음").href, false), good = { key: "m", source: "m.onnx", softmax: true }
  try {
    await assert.rejects(pool.read({ key: "x", source: "틀린 모델", softmax: true }, line, false), (e: Error) => e instanceof LineError && /Resize 계산 실패/.test(e.message))
    assert.deepEqual([...(await pool.read(good, line, false)).steps!.best], [0, 1, 2, 3])
    await assert.rejects(lost.read(good, line, false), (e: Error) => !(e instanceof LineError))
  } finally { for (const p of [pool, lost]) p.close() }
  // 엔진은 그 오류를 그대로 내고 풀을 접지 않는다
  const engine = Object.assign(Object.create(OcrEngine.prototype), { recModel: { key: "깨진 모델", source: new Uint8Array(64), softmax: true }, recSession: { open: async () => { throw new Error("모델을 열 수 없다") } } })
  const shared = ortPool()
  assert.ok(shared)
  await assert.rejects(engine.computeLine(line, false), /모델을 열 수 없다/)
  assert.equal(ortPool(), shared)
  shared.close()
})

it("GPU 오차를 재 본 크기를 넘는 쪽은 켜져 있는 GPU 에도 맡기지 않는다", async () => {
  const shared = ortPool()!, asked: number[] = [], saved = shared.read
  const engine = Object.assign(Object.create(OcrEngine.prototype), { detModel: { key: "det", source: "det.onnx", softmax: true, gpuArea: 1600 * 1152 }, gpuPages: 1 })
  Object.assign(shared, { gpu: "on", read: async (_: unknown, { width, height }: { width: number; height: number }) => { asked.push(width); return { data: new Float32Array(width * height) } } })
  try {
    for (const [w, h] of [[960, 704], [1600, 1152], [1152, 1600], [4096, 96], [1920, 1376], [2560, 1792], [4096, 2912]]) {
      const boxes = await engine.gpuBoxes(new Uint8Array(0), w, h, DEFAULT_OCR_TUNING)
      assert.deepEqual(boxes, w * h <= 1600 * 1152 ? [] : null, `${w}×${h}`)
    }
    assert.deepEqual(asked, [960, 1600, 1152, 4096])
  } finally {
    Object.assign(shared, { gpu: "off", read: saved })
    shared.close()
  }
})

// ─── 쪽 제한 시간 ───

prop("함께 읽는 쪽이 몇이든 제 몫의 일이 제한 시간 안이면 다 읽고, 넘거나 멎은 쪽만 끊긴다. 받기를 기다린 시간은 어느 쪽에서도 빠진다", 60, async g => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
    const t0 = Date.now(), from = g.int(0, 100) * 10, until = from + g.pick([0, g.int(1, 200) * 10])
    const clock = new SharedClock({ heldMs: (now = Date.now()) => Math.max(0, Math.min(now - t0, until) - from) })
    const pages = g.times(g.int(1, 3), () => ({ start: g.int(0, 60) * 10, work: g.pick([g.int(1, 95) * 10, g.int(106, 200) * 10, Infinity]), done: 0, outcome: "", finish: () => {} }))
    for (let t = 0; pages.some(p => !p.outcome); t += 10) {
      assert.ok(t < 20_000, "끊기지 않는 쪽이 있다")
      for (const p of pages.filter(p => p.start === t)) {
        const read = new Promise<string>(ok => { p.finish = () => ok("읽음") })
        void clock.count(withPageTimeout(read, 1000, "끊음", clock)).catch((e: Error) => e.message).then(v => { p.outcome = v })
      }
      // 계산은 읽는 쪽끼리 고르게 나눠 쓴다. 받는 동안은 모두 멈춘다
      const active = pages.filter(p => p.start <= t && !p.outcome)
      for (const p of active) if (t < from || t >= until) p.done += 10 / active.length
      mock.timers.tick(10)
      for (const p of active) if (p.done >= p.work) p.finish()
      for (let k = 0; k < 12; k++) await null
    }
    for (const p of pages) assert.equal(p.outcome, p.work > 1000 ? "끊음" : "읽음", JSON.stringify({ pages, from, until }))
  } finally { mock.timers.reset() }
})

// ─── MLX ───

/** mlx-worker 의 주고받는 꼴을 흉내 낸 실행 파일 — 답을 잘게 쪼개 보내고, FAULT 대로 고장을 낸다 */
const FAKE_MLX = `#!${process.execPath}
const fault = process.env.KORDOC_TEST_FAULT
if (fault === "missing") { console.error("Traceback\\nModuleNotFoundError: No module named 'mlx'"); process.exit(1) }
let have = Buffer.alloc(0), runs = 0
const send = (head, body) => {
  const text = Buffer.from(JSON.stringify({ ...head, bytes: body.length })), size = Buffer.alloc(4); size.writeUInt32LE(text.length)
  const all = Buffer.concat([size, text, body]), cut = [1, 3, 7, all.length][runs % 4]
  process.stdout.write(all.subarray(0, cut)); process.stdout.write(all.subarray(cut))
}
process.stdin.on("end", () => process.exit(0)).on("data", part => {
  have = Buffer.concat([have, part])
  for (;;) {
    if (have.length < 4) return
    const at = 4 + have.readUInt32LE(0); if (have.length < at) return
    const job = JSON.parse(have.toString("utf8", 4, at)); if (have.length < at + job.bytes) return
    const value = have[at]; have = have.subarray(at + job.bytes); runs++
    if (fault === "die" && runs > 2) process.kill(process.pid, "SIGKILL")
    if (fault === "hang" && runs > 2) continue
    if (fault === "throw" && runs > 2) { send({ id: job.id, error: "ValueError: 고장" }, Buffer.alloc(0)); continue }
    if (fault === "noise" && runs === 3) process.stdout.write(value % 2 ? "warn\\n" : "\\0\\0\\0\\0")
    const best = Int32Array.from([0, 1, 2, 3], t => (value + t + (fault === "wrong" || fault === "late" && runs > 1 ? 1 : 0)) % 6), p = new Float32Array(4).fill(0.901)
    send({ id: job.id, T: 4, C: 6, close: false }, Buffer.concat([Buffer.from(best.buffer), Buffer.from(p.buffer)]))
  }
})
`

/** MLX 는 맥에서만 쓴다. 가짜 파이썬은 `#!` 로 시작하는 파일이라 Windows 가 띄우지 못한다 */
const mlxProp: typeof prop = process.platform === "win32" ? rule => void it.skip(rule) : prop

mlxProp("MLX 가 없거나 죽거나 멎거나 틀린 값이나 딴 글을 내면 까닭을 알리고 다음 실행기로 읽는다. 줄은 모두 끝나고, 처음부터 틀린 값은 하나도 쓰지 않는다", 16, async (g, i) => {
  const fault = ["", "missing", "die", "throw", "wrong", "hang", "noise", "late"][i % 8], dir = mkdtempSync(join(work, "kordoc-mlx-")), file = join(dir, "ort.mjs"), python = join(dir, "python")
  // 다음 실행기(WebGPU)는 늘 멀쩡하다 — 고장은 MLX 에만 낸다
  writeFileSync(file, FAKE_ORT.replace("process.env.KORDOC_TEST_FAULT", '""').replace("last = out", fault === "late" ? "if (!gpu) await new Promise(ok => setTimeout(ok, 100))\n    last = out" : "last = out"))
  writeFileSync(python, FAKE_MLX, { mode: 0o755 })
  process.env.KORDOC_TEST_FAULT = fault
  const said: string[] = [], write = process.stderr.write
  process.stderr.write = ((s: string) => { said.push(String(s)); return true }) as typeof write
  const pool = new OrtPool(pathToFileURL(file).href, true, python), model = { key: "m", source: "m.onnx", softmax: true }
  // 1초는 MLX 에만: 시험이 몰리면 다음 실행기는 켜지는 데만 1초를 넘겨 멀쩡한데도 버려졌다
  if (fault === "hang") Object.defineProperty(pool, "silentMs", { get: () => said.some(s => s.includes("MLX 를 쓸 수 없어")) ? 60_000 : 1000 })
  try {
    let approx = 0
    for (let round = 0; round < 4; round++) {
      const lines = g.times(fault === "late" ? 200 : g.int(20, 90), () => ({ value: g.int(0, 255), exact: g.chance(0.2) }))
      const outs = await Promise.all(lines.map(({ value, exact }) => pool.read(model, { rgb: new Uint8Array(3 * 48 * 320).fill(value), w: 320, width: 320 }, exact)))
      outs.forEach(({ steps, approx: byGpu }, k) => {
        // 도중에 틀리기 시작한 것은 다음에 견줄 줄(64줄마다)에서 드러난다
        if (fault !== "late" || !byGpu) assert.deepEqual([...steps!.best], [0, 1, 2, 3].map(t => (lines[k].value + t) % 6), `${fault || "정상"} ${k}`)
        approx += Number(byGpu ?? false)
      })
      while ((pool as unknown as { gpu: string }).gpu === "check") await delay(10)
    }
    assert.ok(approx > 0, "GPU 로 읽은 줄이 없어 규칙이 비었다")
    const warned = said.filter(s => s.includes("MLX 를 쓸 수 없어"))
    assert.equal(warned.length, fault ? 1 : 0, said.join(""))
    if (fault === "missing") assert.match(warned[0], /No module named 'mlx'/)
    if (fault === "hang") assert.match(warned[0], /1초 동안 답이 없습니다/)
    if (fault === "noise") assert.match(warned[0], /답의 꼴이 틀립니다/)
    // 견줄 줄 여럿이 한꺼번에 어긋나도 MLX 만 버린다
    if (fault) assert.equal((pool as unknown as { gpu: string }).gpu, "on", "멀쩡한 다음 실행기까지 버렸다")
  } finally {
    process.stderr.write = write
    pool.close()
    delete process.env.KORDOC_TEST_FAULT
  }
})

it("MLX 프로세스의 오류 글이 끝났다는 신호보다 늦게 와도 그 글을 이유로 알린다", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(work, "kordoc-mlx-")), file = join(dir, "ort.mjs"), python = join(dir, "python")
  writeFileSync(file, FAKE_ORT.replace("process.env.KORDOC_TEST_FAULT", '""'))
  writeFileSync(python, `#!/bin/sh\n(sleep 0.3; echo "ModuleNotFoundError: No module named 'mlx'" >&2) &\nexit 1\n`, { mode: 0o755 })
  const said: string[] = [], write = process.stderr.write
  process.stderr.write = ((s: string) => { said.push(String(s)); return true }) as typeof write
  const pool = new OrtPool(pathToFileURL(file).href, true, python), model = { key: "m", source: "m.onnx", softmax: true }
  try {
    const outs = await Promise.all([3, 4, 5].map(value => pool.read(model, { rgb: new Uint8Array(3 * 48 * 320).fill(value), w: 320, width: 320 }, false)))
    assert.deepEqual(outs.map(o => o.steps!.best[0]), [3, 4, 5])
    for (const until = Date.now() + 5000; !said.some(x => x.includes("MLX 를 쓸 수 없어")) && Date.now() < until;) await delay(20)
    assert.match(said.join(""), /MLX 를 쓸 수 없어.*No module named 'mlx'/)
  } finally {
    process.stderr.write = write
    pool.close()
  }
})

it("MLX 를 처음 견줄 때 CPU 가 고장 나 있어도 기다리던 줄은 모두 끝난다", async () => {
  const dir = mkdtempSync(join(work, "kordoc-mlx-")), file = join(dir, "ort.mjs"), python = join(dir, "python")
  writeFileSync(file, FAKE_ORT)
  writeFileSync(python, FAKE_MLX, { mode: 0o755 })
  process.env.KORDOC_TEST_CPU_DOWN = file
  const pool = new OrtPool(pathToFileURL(file).href, true, python), model = { key: "m", source: "m.onnx", softmax: true }
  try {
    const all = Promise.allSettled(Array.from({ length: 100 }, (_, k) => pool.read(model, { rgb: new Uint8Array(3 * 48 * 320).fill(k), w: 320, width: 320 }, false)))
    assert.ok(await Promise.race([all, delay(15_000, null, { ref: false })]), "끝나지 않는 줄이 있다")
  } finally {
    pool.close()
    delete process.env.KORDOC_TEST_CPU_DOWN
  }
})
