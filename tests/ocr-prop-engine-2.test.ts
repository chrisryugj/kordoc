/**
 * OCR 엔진 성질 시험 둘째 — 모델 받기, 쪽·이미지 입력, 삽입 그림, 이미지 형식이 언제나 지키는 규칙.
 * 모델 받기는 fetch 를 가로채 네트워크 없이 보고, 인식은 가짜 엔진과 사용자 OCR 함수로 대신한다
 */

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, it, mock } from "node:test"
import { fileURLToPath } from "node:url"
import sharp from "sharp"
import { OPS } from "pdfjs-dist/legacy/build/pdf.mjs"
import { prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { scanPdf } from "./fixtures/scan-pdf.js"
import { figurePdf, scanFixtures } from "./fixtures/sdk-docs.js"
import { parse } from "../src/index.js"
import { dropBlankImages } from "../src/image/blank.js"
import { convertImages } from "../src/image/format.js"
import { dcxPages, pcxToRgba } from "../src/image/pcx.js"
import { bmpToRgba, decodeInBudget, encodePng, MAX_RLE_PIXELS_PER_BYTE, newPixelBudget, pixelBudgetWarning } from "../src/image/transcode.js"
import { MAX_EMBEDDED_OCR_IMAGES, ocrEmbeddedImages } from "../src/ocr/embedded-image-ocr.js"
import { OcrEngine, type OcrPageStats } from "../src/ocr/engine.js"
import type { LineJob } from "../src/ocr/engine-params.js"
import { ModelFetchGate, withPageTimeout } from "../src/ocr/fetch-gate.js"
import { decodeToRgba, imagePageCount, imageScale } from "../src/ocr/image-ocr.js"
import { DEFAULT_OCR_MODELS, getOcrModelStatus, OCR_DET_MODEL, OCR_HANDWRITING_FALLBACK_REC_MODEL, OCR_REC_DICT, OCR_REC_MODEL, unreadyOcrModels, type OcrModelSelection } from "../src/ocr/models.js"
import { builtinOcrConfig, MAX_OCR_PIXELS, newModelFetchGate, recognizeOcrPage } from "../src/ocr/pdf-ocr.js"
import { ensureCachedModels, ensureModelsIn, type ModelSpec } from "../src/pdf/formula/models.js"
import { extractImageRegions } from "../src/pdf/image-regions.js"
import type { IRBlock, ParseWarning } from "../src/types.js"
import { registerParseTools } from "../src/mcp/tools-parse.js"
import { KordocError } from "../src/utils.js"

const buffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const png = (p: Paper) => encodePng(p.w, p.h, p.rgba)
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms))
const near = (a: number, b: number, slack: number) => assert.ok(Math.abs(a - b) <= slack, `${a} ≉ ${b}`)
/** 읽는 데 성공한 결과 */
async function readDoc(...args: Parameters<typeof parse>) {
  const r = await parse(...args)
  assert.ok(r.success)
  return { ...r, warnings: r.warnings ?? [] }
}

const work = mkdtempSync(join(tmpdir(), "kordoc-engine-"))
const realFetch = globalThis.fetch
const realCache = process.env.KORDOC_MODEL_CACHE
/** 가로챈 받기와 모델 캐시를 되돌린다 */
function restoreModels(): void {
  globalThis.fetch = realFetch
  if (realCache === undefined) delete process.env.KORDOC_MODEL_CACHE
  else process.env.KORDOC_MODEL_CACHE = realCache
}
after(() => {
  restoreModels()
  rmSync(work, { recursive: true, force: true })
})

let folders = 0
/** 새 모델 캐시를 쓰고 받기를 가로챈다 — fetched 에 받으러 간 주소가 쌓인다 */
function isolate(respond: (signal: AbortSignal, url: string) => Promise<Response> = async () => new Response("blocked", { status: 503 })) {
  const cache = join(work, String(folders++))
  const fetched: string[] = []
  mkdirSync(join(cache, "ppocr"), { recursive: true })
  process.env.KORDOC_MODEL_CACHE = cache
  globalThis.fetch = ((url: string, init: RequestInit) => {
    fetched.push(url)
    return respond(init.signal!, url)
  }) as typeof fetch
  return { cache, fetched }
}

const sha256 = (content: string) => createHash("sha256").update(content).digest("hex")
const modelOf = (content: string, filename = "model.onnx"): ModelSpec =>
  ({ name: "시험 모델", filename, url: `https://models.example/repo/${filename}`, sha256: sha256(content), sizeMb: 0 })

/** 돌리는 동안 엔진 만들기를 바꿔 둔다 */
async function withEngine(engine: object, run: () => Promise<void>): Promise<void> {
  const create = OcrEngine.create
  OcrEngine.create = async () => engine as OcrEngine
  try { await run() } finally { OcrEngine.create = create }
}

// ── 모델 받기

prop("모델 받기가 어떤 까닭으로 실패해도 오류 글은 '모델 받기 실패(까닭)' 이고 주소와 영어 원문이 없다", 15, async (g, i) => {
  const status = g.int(400, 599)
  const broken = Object.assign(new Error("read https://models.example/repo/model.onnx"), { code: "ECONNRESET" })
  const unreachable = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } })
  const causes: Array<[string, () => Promise<Response>]> = [
    [`models.example HTTP ${status}`, async () => new Response("", { status })],
    ["models.example 연결 실패 ENOTFOUND", async () => { throw unreachable }],
    ["받는 중 중단 ECONNRESET", async () => new Response(new ReadableStream({ pull: c => c.error(broken) }))],
    ["크게 넘음", async () => new Response(new Uint8Array(9 << 20))],
    ["SHA256 mismatch", async () => new Response("다른 파일")],
  ]
  const [why, respond] = causes[i % 5]
  const { cache } = isolate(respond)
  await assert.rejects(ensureModelsIn(cache, [modelOf("모델")]), (e: Error) => {
    assert.ok(e instanceof KordocError && e.message.startsWith("시험 모델 모델 받기 실패(") && e.message.includes(why), String(e))
    assert.doesNotMatch(e.message, /https?:|\/repo\/|fetch failed/)
    return true
  })
}) // bc562466

prop("모델 받기는 받은 바이트 없이 한도가 지날 때만 끊고 조각이 이어지면 오래 걸려도 끝까지 받는다", 1, async () => {
  const content = "조각".repeat(9)
  const bytes = Buffer.from(content)
  const size = bytes.length / 6
  const { cache } = isolate(async (signal, url) => {
    const stop = Number(url.match(/([-\d]+)\.onnx$/)![1])
    if (stop < 0) return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
    let sent = 0
    return new Response(new ReadableStream({ async pull(stream) {
      if (sent === 6) return stream.close()
      if (sent === stop) return new Promise(() => {})
      await sleep(150)
      stream.enqueue(bytes.subarray(sent * size, ++sent * size))
    } }))
  })
  // 멈추는 자리: -1 은 응답 전, 0 은 머리만 온 뒤, 3 은 세 조각 뒤, 6 은 멈추지 않음
  await Promise.all([-1, 0, 3, 6].map(async stop => {
    const got = ensureModelsIn(cache, [modelOf(content, `${stop}.onnx`)], undefined, { stallMs: 600 }).then(() => "받음", (e: Error) => e.message)
    const want = stop === 6 ? /^받음$/ : /모델 받기 실패\(models\.example \d+초 동안 응답 없음\)/
    assert.match(await Promise.race([got, sleep(4000).then(() => "끊지 않음")]), want, `조각 ${stop}`)
  }))
}) // bc562466

prop("같은 모델을 동시에 준비하는 호출은 받기 하나를 함께 기다리고 확인한 파일은 바뀌기 전까지 다시 해시하지 않는다", 12, async g => {
  const good = g.chance(0.6)
  const content = g.word(5)
  const spec = modelOf(content)
  const { cache, fetched } = isolate(async () => {
    await sleep(10)
    return good ? new Response(content) : new Response("", { status: 503 })
  })
  const phases: string[] = []
  const prepare = () => ensureCachedModels(cache, [spec], p => phases.push(p.phase)).then(() => true, () => false)
  const calls = g.int(2, 6)
  assert.deepEqual(await Promise.all(g.times(calls, prepare)), Array(calls).fill(good))
  assert.equal(fetched.length, 1)
  if (!good) return
  phases.length = 0
  await prepare()
  assert.deepEqual(phases, [])
  const file = join(cache, spec.filename)
  writeFileSync(file, "바뀐 파일")
  utimesSync(file, 1, 1)
  await prepare()
  assert.equal(fetched.length, 2)
}) // 68af7aa9

prop("자동 OCR 은 캐시가 없거나 깨져도 모델을 받으러 나가지 않고 쓸 수 없는 파일 이름을 낸다", 6, async g => {
  const { cache, fetched } = isolate()
  const folder = join(cache, "ppocr")
  const contents: Record<string, string> = { "빈 파일": "", 깨짐: "not a model", 맞음: "모델" }
  const bad: string[] = []
  const source = (name: string) => {
    const state = g.pick(["없음", "빈 파일", "깨짐", "맞음"])
    const path = join(folder, name)
    if (state !== "없음") writeFileSync(path, contents[state])
    // 로컬 파일의 내용은 엔진이 열 때 대조한다
    const local = g.chance(0.3)
    if (local ? state === "없음" || state === "빈 파일" : state !== "맞음") bad.push(name)
    return local ? { file: { path, sha256: "" } } : { spec: modelOf("모델", name) }
  }
  assert.deepEqual(await unreadyOcrModels({ det: source("a.onnx"), rec: source("b.onnx"), dict: source("c.yml") }), bad)
  const corrupt = g.chance(0.5)
  if (corrupt) for (const name of ["det.onnx", "rec_korean.onnx", "rec_korean.yml"]) writeFileSync(join(folder, name), "not a model")
  const { warnings } = await readDoc(scanPdf(1))
  assert.ok(warnings.some(w => w.code === "NEEDS_OCR"))
  assert.equal(warnings.some(w => w.code === "OCR_FAILED" && w.message.includes("모델 캐시 손상")), corrupt)
  assert.deepEqual(fetched, [])
  await parse(scanPdf(1), { ocr: true })
  assert.ok(fetched.length)
}) // 70be2cfd

prop("한 문서에서 같은 모델 선택은 한 번만 받아 보고 받지 못한 것도 기억한다", 20, async g => {
  const choices: OcrModelSelection[] = g.times(3, k => ({ ...DEFAULT_OCR_MODELS, rec: { spec: modelOf("", `${k}.onnx`) } }))
  const reachable = choices.map(() => g.chance(0.5))
  const asked: OcrModelSelection[] = []
  const gate = new ModelFetchGate(async sel => {
    asked.push(sel)
    await sleep(1)
    if (!reachable[choices.indexOf(sel)]) throw new Error("503")
  })
  const calls = g.times(g.int(2, 6), () => g.pick(choices))
  const answers: boolean[] = []
  if (g.chance(0.5)) answers.push(...await Promise.all(calls.map(sel => gate.ensure(sel))))
  else for (const sel of calls) answers.push(await gate.ensure(sel))
  assert.deepEqual(answers, calls.map(sel => reachable[choices.indexOf(sel)]))
  assert.deepEqual(asked, [...new Set(calls)])
}) // 39f6541d

prop("손글씨 모델은 흐리게 읽힌 쪽이 있을 때만 문서에 한 번 받으러 가고 받지 못하면 먼저 읽은 글을 쓴다", 12, async g => {
  const { cache, fetched } = isolate()
  const auto = g.chance(0.3)
  const config = { ...builtinOcrConfig(auto ? undefined : { ocr: true }), fetchGate: newModelFetchGate() }
  // 깨진 파일은 없는 것과 같다
  const corrupt = g.chance(0.5) ? [OCR_DET_MODEL, OCR_REC_DICT, OCR_HANDWRITING_FALLBACK_REC_MODEL] : []
  for (const spec of corrupt) writeFileSync(join(cache, "ppocr", spec.filename), "not a model")
  // 0 은 아무것도 검출하지 못한 빈 쪽이다
  const pages = g.times(4, () => g.pick([0, 0.5, 0.97]))
  for (const confidence of pages) {
    const items = g.times(confidence ? 20 : 0, k => ({ text: g.word(5), x: 0, y: k * 20, w: 50, h: 10, confidence }))
    const recognizePage = async (_rgba: Uint8Array, _w: number, _h: number, stats?: OcrPageStats) => {
      stats!.detected = items.length
      return items
    }
    assert.equal(await recognizeOcrPage({ recognizePage }, config, config.tuning, new Uint8Array(16), 2, 2, { droppedLowConf: 0 }), items)
  }
  assert.equal(fetched.length, !auto && pages.includes(0.5) ? 1 : 0)
}) // 39f6541d

it("스캔 PDF 의 흐린 쪽 둘은 손글씨 모델 받기 하나를 나눠 쓰고 먼저 읽은 글을 남긴다", async () => {
  const { cache, fetched } = isolate()
  const specs = [OCR_DET_MODEL, OCR_REC_MODEL, OCR_REC_DICT]
  const saved = specs.map(s => s.sha256)
  for (const spec of specs) {
    spec.sha256 = sha256("모델")
    writeFileSync(join(cache, "ppocr", spec.filename), "모델")
  }
  const items = Array.from({ length: 20 }, (_, k) => ({ text: "흐린 글", x: 100, y: 100 + k * 60, w: 400, h: 40, confidence: 0.5 }))
  const recognizePage = async (_rgba: unknown, _w: number, _h: number, stats: OcrPageStats) => {
    stats.detected = 20
    return items
  }
  // 검출 모델을 파일로 골라 이 가짜 엔진이 다른 시험에 남지 않게 한다
  const ocrDet = { path: join(cache, "ppocr", OCR_DET_MODEL.filename), sha256: OCR_DET_MODEL.sha256 }
  try {
    await withEngine({ recognizePage, destroy: async () => {} }, async () => {
      const r = await readDoc(scanPdf(2), { ocr: true, ocrDet })
      assert.ok(r.markdown.includes("흐린 글") && r.warnings.every(w => w.code !== "OCR_FAILED"))
      assert.equal(fetched.length, 1)
    })
  } finally { specs.forEach((spec, k) => { spec.sha256 = saved[k] }) }
}) // 39f6541d

prop("쪽 제한 시간은 모델 받기를 기다린 시간을 뺀 쪽 일이 한도를 넘을 때만 걸린다", 30, async g => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
    let fetching = 0
    const gate = new ModelFetchGate(() => sleep(fetching) as Promise<void>)
    // 둘째 쪽의 시간에는 앞 쪽이 받기를 기다린 시간이 섞이지 않는다
    for (const name of ["1.onnx", "2.onnx"]) {
      const [before, rest] = g.times(2, () => g.int(0, 90) * 10)
      const models = { ...DEFAULT_OCR_MODELS, rec: { spec: modelOf("", name) } }
      fetching = g.pick([0, g.int(1, 400) * 10])
      const page = async () => {
        await sleep(before)
        if (fetching) await gate.ensure(models)
        await sleep(rest)
        return "읽음"
      }
      let outcome = ""
      void withPageTimeout(page(), 1005, "시간 초과", gate).catch((e: Error) => e.message).then(v => { outcome = v })
      for (let t = 0; t < 700 && !outcome; t++) {
        mock.timers.tick(10)
        for (let k = 0; k < 12; k++) await null
      }
      assert.equal(outcome, before + rest > 1005 ? "시간 초과" : "읽음", `${name} ${before} + 받기 ${fetching} + ${rest}`)
    }
  } finally { mock.timers.reset() }
}) // 39f6541d

prop("손글씨 다시 읽기는 검출기와 사전을 무엇으로 골랐든 그대로 두고 인식 모델만 바꾼다", 40, g => {
  const file = (name: string) => ({ path: `/models/${name}`, sha256: "a".repeat(64) })
  const { models, handwriting } = builtinOcrConfig({
    ocr: g.pick([true, undefined]),
    ocrRec: g.pick(["auto", undefined]),
    ocrDet: g.pick([undefined, "mobile", "server", "medium", file("det")]),
    ocrRecDict: g.pick([undefined, file("dict")]),
  })
  assert.deepEqual(handwriting, { det: models.det, dict: models.dict, rec: { spec: OCR_HANDWRITING_FALLBACK_REC_MODEL } })
  // 인쇄 인식을 고르면 다시 읽지 않는다
  const printed = builtinOcrConfig({ ocr: true, ocrRec: "printed" })
  assert.deepEqual([printed.models, printed.handwriting], [DEFAULT_OCR_MODELS, undefined])
}) // 196c2dbd

it("모델을 받지 못하면 이미지·스캔 PDF·MCP 가 모두 그 까닭을 알리고 ocr 을 다시 켜 보라고 하지 않는다", async () => {
  const { cache } = isolate()
  const reason = /모델 받기 실패\(huggingface\.co HTTP 503/
  const image = await parse(buffer(png(new Paper(400, 200))))
  assert.match(image.success ? "" : image.error, reason)
  const { warnings } = await readDoc(scanPdf(1), { ocr: true })
  for (const code of ["OCR_FAILED", "NEEDS_OCR"]) assert.match(warnings.find(w => w.code === code)!.message, reason)
  const file = join(cache, "scan.pdf")
  writeFileSync(file, Buffer.from(scanPdf(1)))
  let call = async (_args: object): Promise<{ content: Array<{ text: string }> }> => ({ content: [] })
  const tool = (name: string, ...rest: unknown[]) => { if (name === "parse_document") call = rest.at(-1) as typeof call }
  registerParseTools({ tool } as never)
  const answer = (await call({ file_path: file, ocr: true })).content.map(c => c.text).join("\n")
  assert.match(answer, reason)
  const again = /ocr: true (로 재시도|\(CLI --ocr-mode on\) 로 다시)/
  for (const text of [answer, ...warnings.map(w => w.message)]) assert.doesNotMatch(text, again)
}) // bc562466

// ── 이미지 입력

prop("이미지 배율은 적힌 해상도, 종이 판형, 216dpi 차례로 정하고 기울어진 쪽은 4·6배판으로 보지 않는다", 60, g => {
  const dpi = g.int(100, 600)
  // 190×260mm 쪽도 4·6배판(188×257)으로 본다
  const [slack, ...size] = g.pick([[0.0008, 210, 297], [0.0008, 215.9, 279.4], [0.0008, 188, 257], [0.015, 190, 260]])
  const [w, h] = g.shuffle(size.map(mm => Math.round(mm / 25.4 * dpi)))
  near(imageScale(w, h, g.pick([undefined, 72, 96, 99, 1201])) * 72 / dpi, 1, slack)
  assert.equal(imageScale(w, h, dpi), dpi / 72)
  assert.equal(imageScale(w, Math.round(w * g.pick([1, 1.2, 1.5, 5]))), 3)
  // A4 를 2~3° 돌려 넓힌 캔버스는 4·6배판과 비가 같다
  const turn = g.num(2, 3) * Math.PI / 180
  const zoom = g.num(2.85, 3.15)
  const [cos, sin] = [Math.cos(turn) * zoom, Math.sin(turn) * zoom]
  assert.equal(imageScale(Math.round(595 * cos + 842 * sin), Math.round(842 * cos + 595 * sin), undefined, true), 3)
}) // 66293c79

prop("사진은 방향 표시가 무엇이든 바로 선 그림으로 풀린다", 16, async (g, i) => {
  const turn = i % 8 + 1
  const [w, h] = [g.int(3, 8) * 8, g.int(3, 8) * 8]
  const shade = (x: number, y: number) => (y < h / 2 ? [0, 90] : [170, 250])[x < w / 2 ? 0 : 1]
  // 바로 선 그림의 어느 자리를 눕혀 저장한 (a, b) 에 담나 — EXIF 방향 1~8
  const stored = (a: number, b: number) => [
    [a, b], [w - 1 - a, b], [w - 1 - a, h - 1 - b], [a, h - 1 - b],
    [b, a], [w - 1 - b, a], [w - 1 - b, h - 1 - a], [b, h - 1 - a],
  ][turn - 1]
  const [width, height] = turn > 4 ? [h, w] : [w, h]
  const paper = new Paper(width, height)
  for (let b = 0; b < height; b++) for (let a = 0; a < width; a++) {
    const [x, y] = stored(a, b)
    paper.rect(a, b, 1, 1, shade(x, y))
  }
  const raw = sharp(paper.rgba, { raw: { width, height, channels: 4 } }).removeAlpha()
  const got = await decodeToRgba(buffer(await raw.withMetadata({ orientation: turn }).jpeg({ quality: 98 }).toBuffer()))
  assert.deepEqual([got.width, got.height, got.shrink], [w, h, 1])
  for (const [x, y] of [[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3]]) near(got.data[(y * w + x) * 4], shade(x, y), 30)
}) // 36be3d31

prop("화소 상한을 넘는 그림은 비율을 지켜 상한 안으로 줄이고 줄인 배율을 알린다", 1, async g => {
  const [width, height] = [g.int(5000, 6000), g.int(5000, 5600)]
  const blank = sharp({ create: { width, height, channels: 3, background: "#fff" } })
  const got = await decodeToRgba(buffer(await blank.png({ compressionLevel: 1 }).toBuffer()))
  const pixels = got.width * got.height
  assert.ok(pixels <= MAX_OCR_PIXELS && pixels > MAX_OCR_PIXELS * 0.99)
  near(got.shrink, got.width / width, 1e-9)
  near(got.width / got.height, width / height, 0.01)
}) // 36be3d31

prop("괘선 표 이미지는 검출기가 한 행을 통째로 잡아도 칸마다 제 글이 든다", 8, async g => {
  const cols = g.times(g.int(2, 5), () => g.int(120, 180))
  const rows = g.int(2, 6)
  const xs = cols.reduce((at, w) => [...at, at.at(-1)! + w], [30])
  const right = xs.at(-1)!
  const words = g.times(rows, () => cols.map(() => g.word(3)))
  const paper = new Paper(right + 32, rows * 60 + 62)
  for (let r = 0; r <= rows; r++) paper.rect(30, 30 + r * 60, right - 28, 2)
  for (const x of xs) paper.rect(x, 30, 2, rows * 60)
  words.forEach((row, r) => row.forEach((_, c) => {
    for (let k = 0; k < 3; k++) paper.frame(xs[c] + 25 + k * 26, 48 + r * 60, 20, 24, 3)
  }))
  const engine = Object.create(OcrEngine.prototype)
  engine.detect = async () => words.map((_, r) => ({ x: 38, y: 42 + r * 60, w: right - 46, h: 36 }))
  engine.recognizeJobs = async (_rgba: Uint8Array, _w: number, jobs: LineJob[]) => jobs.map(({ box }) => {
    const row = words[Math.floor((box.y - 30) / 60)] ?? []
    const text = row.filter((_, c) => xs[c] + 60 > box.x && xs[c] + 60 < box.x + box.w).join(" ")
    return text ? { text, confidence: 0.95, steps: [...text].map((_, i) => i), stepPx: box.w / text.length } : null
  })
  // 해상도를 적어 둔다. 적지 않으면 가로세로 비가 종이 판형과 비슷한 표는 배율을 쪽 크기로 잡아 표가 사라진다
  const raw = sharp(paper.rgba, { raw: { width: paper.w, height: paper.h, channels: 4 } })
  const image = await raw.withMetadata({ density: 216 }).png().toBuffer()
  const file = { path: join(work, `${folders++}.onnx`), sha256: "0".repeat(64) }
  await withEngine(engine, async () => {
    const r = await readDoc(buffer(image), { ocr: true, ocrDet: file, ocrRec: file, ocrRecDict: file })
    assert.deepEqual(r.blocks.flatMap(b => b.table?.cells.map(row => row.map(c => c.text)) ?? []), words)
  })
}) // 6b84e0d1

prop("사용자 OCR 함수가 준 글의 $ 와 태그 글자는 이미지든 스캔 PDF 든 글이 있는 쪽의 그림이든 마크다운에서 글자로 남는다", 6, async (g, i) => {
  const text = `값 $${g.int(1, 99)} ~ $${g.int(1, 99)} <sub>${g.word(2)}</sub>`
  const picture = new Paper(84, 26).rect(10, 5, 40, 16)
  const jpeg = () => sharp(picture.rgba, { raw: { width: 84, height: 26, channels: 4 } }).resize(840, 260).removeAlpha().jpeg().toBuffer()
  const doc = [() => buffer(png(picture)), () => scanPdf(1), async () => buffer(figurePdf(await jpeg()))][i % 3]
  const r = await readDoc(await doc(), { ocr: async () => text })
  assert.ok(r.markdown.replace(/\\/g, "").includes(text), r.markdown)
  assert.doesNotMatch(r.markdown, /(?<!\\)(\$|<\/?sub>)/)
}) // 05352ee5

prop("폼 안의 그림 자리는 폼 행렬을 따라 옮겨지고 폼이 끝난 뒤의 그림은 제자리다", 60, g => {
  type Op = [number, unknown[]?]
  const picture = () => [g.num(20, 200), 0, 0, g.num(20, 200), g.num(0, 200), g.num(0, 200)]
  const [first, second] = [picture(), picture()]
  const form = [g.num(0.3, 2), 0, 0, g.num(0.3, 2), g.num(-50, 50), g.num(-50, 50)]
  const draw = (at: number[]): Op[] => [[OPS.save], [OPS.transform, at], [OPS.paintImageXObject], [OPS.restore]]
  const regions = (ops: Op[]) => extractImageRegions(ops.map(([op]) => op), ops.map(([, args]) => args ?? []))
  const [inside, outside] = regions([[OPS.paintFormXObjectBegin, [form, null]], ...draw(first), [OPS.paintFormXObjectEnd], ...draw(second)])
  const [plain] = regions(draw(first))
  near(inside.x1, plain.x1 * form[0] + form[4], 1e-6)
  near(inside.y2, plain.y2 * form[3] + form[5], 1e-6)
  assert.deepEqual([outside], regions(draw(second)))
}) // 36be3d31

// ── 문서 그림

/** 끝 표시뿐인 RLE BMP — 본문 bytes 바이트가 w×h 화소를 그린다 */
function rleBmp(w: number, h: number, bytes: number): Uint8Array {
  const file = new Uint8Array(58 + bytes)
  const view = new DataView(file.buffer)
  file.set([0x42, 0x4d])
  for (const [at, value] of [[10, 58], [14, 40], [18, w], [22, h], [28, 8], [30, 1], [46, 1]]) view.setUint32(at, value, true)
  file.set([0, 1], 58)
  return file
}

prop("RLE BMP 는 백만 화소와 압축 바이트마다 1024화소 가운데 큰 쪽까지만 풀린다", 12, g => {
  const [w, h] = [g.int(700, 1600), g.int(700, 1600)]
  const bytes = g.int(2, 1800)
  const budget = newPixelBudget()
  const got = bmpToRgba(rleBmp(w, h, bytes), budget)
  const over = w * h > Math.max(1_000_000, bytes * MAX_RLE_PIXELS_PER_BYTE)
  assert.deepEqual([got && [got.width, got.height], budget.over], [over ? null : [w, h], over])
}) // 44285332

prop("문서 그림 예산은 서로 다른 그림의 화소 합을 넘지 않게 풀고 못 푼 그림은 이름마다 한 번 세어 알린다", 40, g => {
  const budget = newPixelBudget()
  budget.left = 5000
  // 푼 그림의 화소 수와 못 푼 이름
  const opened = new Map<string, number>()
  const missed = new Set<string>()
  for (let k = 0; k < 12; k++) {
    const name = g.pick("abcdefgh")
    const [w, h] = [g.int(10, 60), g.int(10, 60)]
    const fits = w * h <= budget.left
    const got = decodeInBudget(budget, name, b => bmpToRgba(rleBmp(w, h, 2), b))
    assert.equal(!!got, opened.has(name) || fits)
    if (!got) missed.add(name)
    else if (!opened.has(name)) opened.set(name, w * h)
  }
  assert.equal([...opened.values()].reduce((a, b) => a + b, 0) + budget.left, 5000)
  assert.equal(pixelBudgetWarning(budget)?.message.match(/그림 (\d+)개/)?.[1], missed.size ? String(missed.size) : undefined)
}) // 44285332

prop("삽입 그림은 서로 다른 그림마다 한 번만 읽고 글은 그 그림을 참조한 자리마다 바로 뒤에 따로 붙는다", 24, async g => {
  // 24px 보다 좁은 그림과 벡터 그림은 읽지 않는다
  const picture = (text: string, w: number, h: number) => ({ text, read: Math.min(w, h) >= 24, mimeType: "image/png", data: png(new Paper(w, h)) })
  const vector = { text: "", read: false, mimeType: "image/x-wmf", data: Uint8Array.of(1, 2, 3) }
  const pool = [picture("첫 글", 40, 24), picture("둘째 글", 24, 40), picture("", 50, 50), picture("장식", 23, 60), picture("장식", 60, 23), vector]
  const used = g.times(g.int(3, 20), () => g.pick(pool))
  const blocks = used.map(({ data, mimeType }, k): IRBlock => {
    const image: IRBlock = { type: "image", text: `${k}`, pageNumber: k + 1, imageData: { data, mimeType, filename: `${k}` } }
    if (g.chance(0.7)) return image
    return { type: "table", pageNumber: k + 1, table: { rows: 1, cols: 1, hasHeader: false, cells: [[{ text: "", colSpan: 1, rowSpan: 1, blocks: [image] }]] } }
  })
  const flat = () => blocks.flatMap(b => b.table?.cells[0][0].blocks ?? [b])
  // 모델이 없으면 첫 그림에서 그만둔다
  const broken = g.chance(0.15)
  const given: Uint8Array[] = []
  const ocr = async (data: Uint8Array) => {
    given.push(data)
    if (broken) throw new Error("모델 없음")
    return pool.find(p => Buffer.compare(p.data, data) === 0)!.text
  }
  const warnings: ParseWarning[] = []
  const before = structuredClone(blocks)
  for (const off of [undefined, false]) assert.equal(await ocrEmbeddedImages(blocks, { ocr: off }, warnings), false)
  assert.deepEqual([blocks, warnings], [before, []])
  const added = used.map(p => p.read && !broken ? p.text : "")
  assert.equal(await ocrEmbeddedImages(blocks, { ocr }, warnings), added.some(Boolean))
  const want = added.flatMap((text, k) => [["image", `${k}`, k + 1], ...(text ? [["paragraph", text, k + 1]] : [])])
  assert.deepEqual(flat().map(b => [b.type, b.text, b.pageNumber]), want)
  assert.equal(new Set(flat()).size, flat().length)
  const readable = new Set(used.filter(p => p.read)).size
  const failed = broken && readable > 0
  assert.equal(given.length, failed ? 1 : readable)
  const reached = failed ? used.slice(0, used.findIndex(p => p.read)) : used
  const vectors = reached.filter(p => p === vector).length
  const notices = [...(vectors ? [["SKIPPED_IMAGE", `${vectors}`]] : []), ...(failed ? [["OCR_FAILED", undefined]] : [])]
  assert.deepEqual(warnings.map(w => [w.code, w.message.match(/^(\d+)개/)?.[1]]), notices)
}) // 5f07216a

prop("삽입 그림은 문서마다 100개까지만 읽고 읽지 않은 서로 다른 그림 수를 경고 하나로 알린다", 1, async g => {
  const extra = g.int(1, 5)
  const pictures = g.times(MAX_EMBEDDED_OCR_IMAGES + extra, k => png(new Paper(24, 24, k)))
  const blocks = [...pictures, ...pictures.slice(-extra)].map((data, k): IRBlock => ({ type: "image", text: `${k}`, imageData: { data, mimeType: "image/png", filename: `${k}` } }))
  const warnings: ParseWarning[] = []
  let calls = 0
  await ocrEmbeddedImages(blocks, { ocr: async () => `글 ${++calls}` }, warnings)
  assert.equal(calls, 100)
  assert.deepEqual(warnings.map(w => [w.code, w.message.match(/그림 (\d+)개는 읽지 않음/)?.[1]]), [["PARTIAL_PARSE", `${extra}`]])
}) // 5f07216a

// ── 이미지 형식

const fixture = (name: string) => buffer(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)))
type Pixels = { data: Uint8Array; width: number }
/** (x, y) 화소의 RGB */
const rgbAt = (p: Pixels, x: number, y: number) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 3)]
async function pixels(image: Uint8Array): Promise<Pixels> {
  const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data), width: info.width }
}

/** 화소마다 색 번호나 RGB 를 담은 PCX — 머리 16색은 검정·흰색·빨강·초록 */
function pcx(bits: number, planes: number, rows: number[][][]): Uint8Array {
  const width = rows[0].length
  const line = Math.ceil(width * bits / 16) * 2
  const head = new Uint8Array(128)
  const view = new DataView(head.buffer)
  head.set([10, 5, 1, bits])
  head.set([0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 255, 0], 16)
  head[65] = planes
  for (const [at, value] of [[8, width - 1], [10, rows.length - 1], [12, 300], [66, line]]) view.setUint16(at, value, true)
  const body: number[] = []
  for (const row of rows) for (let p = 0; p < planes; p++) {
    const bytes = new Uint8Array(line)
    row.forEach((px, x) => {
      if (bits === 8) bytes[x] = px[p]
      else bytes[x >> 3] |= (px[0] >> p & 1) << 7 - x % 8
    })
    for (const b of bytes) body.push(...(b >= 0xc0 ? [0xc1, b] : [b]))
  }
  return Uint8Array.from([...head, ...body])
}

prop("PCX 는 색 꼴이 무엇이든 그린 화소 그대로 풀리고 잘리면 풀리지 않으며 DCX 는 쪽마다 나뉜다", 24, async (g, i) => {
  const base = [[0, 0, 0], [255, 255, 255], [255, 0, 0], [0, 255, 0]]
  const palette = g.times(256, () => g.times(3, () => g.int(0, 255)))
  // 비트 수, 판 수, 가장 큰 값, 화소 값이 나타내는 색
  const kinds: Array<{ bits: number; planes: number; top: number; color: (px: number[]) => number[] }> = [
    { bits: 1, planes: 1, top: 1, color: ([a]) => base[a] },
    { bits: 1, planes: 2, top: 3, color: ([a]) => base[a] },
    { bits: 8, planes: 1, top: 255, color: ([a]) => [a, a, a] },
    { bits: 8, planes: 1, top: 255, color: ([a]) => palette[a] },
    { bits: 8, planes: 3, top: 255, color: px => px },
  ]
  const k = g.int(0, 4)
  const { bits, planes, top, color } = kinds[k]
  const [w, h] = [g.int(1, 20), g.int(1, 5)]
  const rows = g.times(h, () => g.times(w, () => g.times(3, () => g.int(0, top))))
  const body = pcx(bits, planes, rows)
  // 색표는 파일 끝에 붙는다
  const got = pcxToRgba(k === 3 ? Uint8Array.from([...body, 12, ...palette.flat()]) : body)!
  assert.deepEqual([got.width, got.height, got.dpi, [...got.data]], [w, h, 300, rows.flat().flatMap(px => [...color(px), 255])])
  assert.equal(pcxToRgba(body.subarray(0, -1)), null)
  if (i) return
  const head = Buffer.from([0xb1, 0x68, 0xde, 0x3a, 16, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  const dcx = Buffer.concat([head, body, pcx(1, 1, [[[0], [1], [0]]])])
  dcx.writeUInt32LE(16 + body.length, 8)
  const r = await readDoc(buffer(dcx), { ocr: false })
  assert.deepEqual([r.pageCount, r.images!.length], [2, 2])
  const second = await pixels(r.images![1].data)
  assert.deepEqual([0, 1, 2].map(x => rgbAt(second, x, 0)[0]), [0, 255, 0])
  // 같은 쪽을 두 번 가리키면 받지 않는다
  dcx.writeUInt32LE(16, 8)
  assert.deepEqual(dcxPages(dcx), [])
})

it("여러 쪽 TIFF 는 쪽마다 풀어 그림 블록과 LLM 이 읽는 그림과 글을 낸다", async () => {
  // 64×48 세 쪽 — k 쪽은 x = k*20+2 부터 16px 이 검다
  const tif = fixture("image-3page-g4.tif")
  const black = (p: Pixels) => [0, 1, 2].filter(k => rgbAt(p, k * 20 + 10, 24)[0] === 0)
  assert.equal(await imagePageCount(tif), 3)
  for (const k of [0, 1, 2]) {
    const page = await decodeToRgba(tif, k)
    assert.deepEqual([black(page), page.density], [[k], 200])
  }
  const seen: unknown[] = []
  const all = await readDoc(tif, { ocr: async (img, page, mime) => {
    seen.push([page, mime, img[1]])
    return `쪽 ${page}`
  } })
  assert.equal(all.pageCount, 3)
  assert.deepEqual(all.blocks.map(b => [b.pageNumber, b.text]), [1, 2, 3].flatMap(k => [[k, `image_00${k}.png`], [k, `쪽 ${k}`]]))
  assert.deepEqual(seen, [1, 2, 3].map(k => [k, "image/png", 0x50]))
  assert.deepEqual(black(await pixels(all.images![1].data)), [1])
  const second = await readDoc(tif, { ocr: false, pages: "2", imageFormat: "webp" })
  assert.deepEqual([second.markdown, second.images![0].mimeType, seen.length], ["![image](image_002.webp)", "image/webp", 3])
  // 머리에 40000×40000 이라고 적힌 두 쪽 TIFF 는 풀지 않는다
  const tags = [[256, 4, 40000], [257, 4, 40000], [258, 3, 1], [259, 3, 4], [262, 3, 0], [273, 4, 8], [278, 4, 40000], [279, 4, 1]]
  const size = 6 + tags.length * 12
  const huge = Buffer.alloc(8 + 2 * size)
  huge.write("II*\0\b", "latin1")
  for (const at of [8, 8 + size]) {
    huge.writeUInt16LE(tags.length, at)
    tags.forEach(([tag, type, value], k) => {
      const entry = at + 2 + k * 12
      huge.writeUInt16LE(tag, entry)
      huge.writeUInt16LE(type, entry + 2)
      huge.writeUInt32LE(1, entry + 4)
      huge.writeUInt32LE(value, entry + 8)
    })
    huge.writeUInt32LE(at === 8 ? 8 + size : 0, at + size - 4)
  }
  const big = await readDoc(buffer(huge), { ocr: false })
  assert.ok(!big.blocks.length && big.warnings.some(w => w.code === "PARTIAL_PARSE" && w.message.includes("픽셀 합계 상한")))
})

it("HEIC·AVIF 도 풀고 LLM 이 읽는 PNG 는 바이트 그대로 내며 읽지 못하는 형식은 이름을 대고 거절한다", async () => {
  // 왼쪽 반 빨강·오른쪽 반 파랑
  const file = fixture("image-red-blue.heic")
  const heic = await decodeToRgba(file)
  for (const [x, want] of [[10, [255, 0, 0]], [54, [0, 0, 255]]] as const) rgbAt(heic, x, 24).forEach((v, c) => near(v, want[c], 40))
  const images = [{ filename: "a.heic", data: new Uint8Array(file), mimeType: "image/heic" }]
  const blocks: IRBlock[] = [{ type: "image", text: "a.heic" }]
  assert.ok(await convertImages(blocks, images, undefined, []) && blocks[0].text === "a.png" && images[0].data[1] === 0x50)
  // AVIF 를 푼 뒤 libvips 캐시는 비우고 정해 둔 한도는 지킨다
  const before = sharp.cache()
  sharp.cache({ memory: 77, files: 7, items: 77 })
  try {
    const avif = await sharp({ create: { width: 32, height: 32, channels: 3, background: "green" } }).avif().toBuffer()
    assert.equal((await decodeToRgba(buffer(avif))).width, 32)
    const { memory, files, items } = sharp.cache()
    assert.deepEqual([memory.max, files.max, items.max, items.current], [77, 7, 77, 0])
  } finally { sharp.cache({ memory: before.memory.max, files: before.files.max, items: before.items.max }) }
  const small = png(new Paper(8, 8))
  const same = await readDoc(buffer(small), { ocr: false })
  assert.ok(same.markdown === "![image](image_001.png)" && Buffer.compare(same.images![0].data, small) === 0)
  const jp2 = await parse(buffer(Uint8Array.of(0, 0, 0, 12, 0x6a, 0x50, 0x20, 0x20, 13, 10, 0x87, 10, ...Array(52).fill(0))))
  assert.ok(!jp2.success && jp2.code === "UNSUPPORTED_FORMAT" && jp2.error.includes("JPEG 2000"))
})

it("비트맵 하나만 그리는 WMF 는 PNG 로 바꾸고 선이 섞이거나 일부만 그리면 그대로 두며 아무것도 그리지 않으면 뺀다", async () => {
  const words = (...values: number[]) => {
    const b = Buffer.alloc(values.length * 2)
    values.forEach((v, k) => b.writeUInt16LE(v, k * 2))
    return b
  }
  const record = (op: number, body: Buffer) => Buffer.concat([words(3 + body.length / 2, 0, op), body])
  const wmf = (...records: Buffer[]) => {
    const body = Buffer.concat([...records, words(3, 0, 0)])
    return new Uint8Array(Buffer.concat([words(1, 9, 0x300, 9 + body.length / 2, 0, 0, 0, 0, 0), body]))
  }
  // 2×1 화소(빨강·파랑)를 그리는 비트맵 레코드 — 원본에서 w 화소만 쓴다
  const bitmap = (w: number) => {
    const draw = words(0x20, 0xcc, 0, 1, w, 0, 0, 1, 2, 0, 0)
    const info = words(40, 0, 2, 0, 1, 0, 1, 24, ...Array(12).fill(0))
    return record(0x0f43, Buffer.concat([draw, info, Buffer.from([0, 0, 255, 255, 0, 0, 0, 0])]))
  }
  const setup = record(0x020c, words(0, 0))
  const line = record(0x0325, words(2, 0, 0, 5, 5))
  const files = [wmf(setup, bitmap(2)), wmf(bitmap(2), line), wmf(bitmap(1)), wmf(setup)]
  const images = files.map((data, k) => ({ filename: `${k}.wmf`, data, mimeType: "image/wmf" }))
  const warnings: ParseWarning[] = []
  await convertImages([], images, undefined, warnings)
  assert.deepEqual(images.map(i => i.filename), ["0.png", "1.wmf", "2.wmf", "3.wmf"])
  const drawn = await pixels(images[0].data)
  assert.deepEqual([0, 1].map(x => rgbAt(drawn, x, 0)), [[255, 0, 0], [0, 0, 255]])
  assert.ok(warnings.some(w => w.message.includes("그림 3개는 PNG 로 바꾸지 못해")))
  await dropBlankImages([], images, [])
  assert.deepEqual(images.map(i => i.filename), ["0.png", "1.wmf", "2.wmf"])
})

// ── 진짜 모델로 끝까지

/** JSON 으로 오간 결과 — hidden 필드는 뺀다 */
const wire = (value: unknown, ...hidden: string[]) => JSON.parse(JSON.stringify(value, (key, v) => {
  if (hidden.includes(key)) return undefined
  return v instanceof Uint8Array ? Buffer.from(v).toString("base64") : v
}))

/** 명령을 띄워 input 을 주고 표준 출력을 받는다 */
function cli(args: string[], input = ""): Promise<string> {
  const [entry, cwd] = ["../src/cli.ts", ".."].map(path => fileURLToPath(new URL(path, import.meta.url)))
  return new Promise(done => {
    const child = spawn(process.execPath, ["--import", "tsx", entry, ...args], { cwd, stdio: ["pipe", "pipe", "ignore"] })
    const out: Buffer[] = []
    child.stdout.on("data", d => out.push(d)).on("end", () => done(Buffer.concat(out).toString()))
    child.stdin.end(input)
  })
}

it("모델이 있으면 스캔 쪽을 저절로 읽고 글자·후보를 켜도 나머지 결과가 같으며 CLI 와 워커도 같은 답을 낸다", async t => {
  restoreModels()
  const { png: image, pdf } = (await scanFixtures())!
  const unread = await readDoc(pdf, { ocr: false })
  assert.ok(!unread.markdown.includes("대한민국"))
  if (!(await getOcrModelStatus()).every(s => s.verified)) return t.skip("OCR 모델 미설치")
  const both = { ocrChars: 3, ocrLineCandidates: 3 }
  const off = await readDoc(pdf, { ocrLines: "all" })
  const on = await readDoc(pdf, { ocrLines: "all", ...both })
  assert.ok(on.markdown.includes("대한민국"))
  assert.deepEqual(wire(on, "chars", "candidates"), wire(off))
  for (const { text, box, chars = [], candidates = [] } of on.ocrLines![0].lines) {
    assert.equal(chars.map(c => c.text).join(""), text)
    assert.ok(chars[0].box.x === box.x && chars.every(c => (c.alternatives?.length ?? 0) <= 3))
    assert.ok(candidates.length <= 3 && candidates[0].text.replace(/\s/g, "") === text.replace(/\s/g, ""))
  }
  const file = join(work, "스캔 그림.png")
  writeFileSync(file, image)
  const options = { ocrLines: true, ...both }
  const want = wire(await parse(file, options))
  const ask = (id: number, given: object) => JSON.stringify({ id, cmd: "parse", file, options: given }) + "\n"
  const [printed, worker] = await Promise.all([
    cli([file, "--format", "json", "--silent", "--ocr-lines", "--ocr-chars", "3", "--ocr-line-candidates", "3"]),
    cli(["parse-worker", "--protocol", "2"], ask(1, options) + ask(2, { ocrChars: 2 })),
  ])
  assert.deepEqual(JSON.parse(printed), want)
  const [, first, second] = worker.trim().split("\n").map(line => JSON.parse(line))
  assert.deepEqual([first.result, second.error.code], [want, "INVALID_OPTIONS"])
})
