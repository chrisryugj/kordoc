/**
 * OCR 엔진 성질 시험 셋째 — 수식 인식과 추론 런타임, 모델 출력을 글로 옮기는 길, 압축 폭탄 쪽이 언제나 지키는 규칙.
 * 수식 모델과 onnxruntime 은 정해 둔 답을 내는 가짜로 바꿔 단다
 */

// 엔진보다 먼저 돌아 환경 변수를 지운다. 엔진을 들여온 뒤에도 비어 있어야 한다
import "data:text/javascript,delete process.env.ORT_DISABLE_TELEMETRY"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { register } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, it } from "node:test"
import { deflateSync } from "node:zlib"
import * as pdfium from "@hyzyla/pdfium"
import sharp from "sharp"
import { prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { parse } from "../src/index.js"
import type { Box } from "../src/ocr/crop.js"
import { DEFAULT_OCR_TUNING, type OcrItem } from "../src/ocr/engine.js"
import { applyImageFormulas, replaceFormulaItems } from "../src/ocr/image-formula.js"
import { MAX_OCR_PIXELS } from "../src/ocr/pdf-ocr.js"
import { createOrtSession, disableOrtTelemetry, ocrPageTimeoutMs, ortProviderCandidates, ortThreads } from "../src/ocr/runtime-env.js"
import { guardedCopy } from "../src/pdf/hayro.js"
import { checkContentBombs, guardPdfInput } from "../src/pdf/input-guard.js"
import { ALL_FORMULA_MODELS, ensureFormulaModels } from "../src/pdf/formula/models.js"
import { FormulaPipeline, getFormulaPipeline } from "../src/pdf/formula/pipeline.js"
import { postProcessLatex } from "../src/pdf/formula/postprocess.js"
import type { ParseWarning } from "../src/types.js"

const telemetryAfterImport = process.env.ORT_DISABLE_TELEMETRY

const buffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
/** 읽는 데 성공한 결과의 경고 */
async function warningsOf(...args: Parameters<typeof parse>): Promise<ParseWarning[]> {
  const r = await parse(...args)
  assert.ok(r.success)
  return r.warnings ?? []
}

const work = mkdtempSync(join(tmpdir(), "kordoc-engine-3-"))
after(() => rmSync(work, { recursive: true, force: true }))

/** 환경 변수를 바꿔 돌리고 되돌린다. undefined 는 지운다 */
async function withEnv<T>(values: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const set = (given: typeof values) => {
    for (const [key, value] of Object.entries(given)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]))
  set(values)
  try { return await run() } finally { set(saved) }
}

/** 내용이 같은 40pt 정사각 쪽 n 개 PDF */
function smallPdf(n: number, content: Uint8Array = Buffer.alloc(0), filter = ""): ArrayBuffer {
  const pages = Array.from({ length: n }, (_, k) => k + 4)
  const head = [
    "%PDF-1.4",
    "1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj",
    `2 0 obj <</Type /Pages /Kids [${pages.map(k => `${k} 0 R`).join(" ")}] /Count ${n}>> endobj`,
    ...pages.map(k => `${k} 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 40 40] /Contents 3 0 R>> endobj`),
    `3 0 obj <</Length ${content.length}${filter}>>`,
    "stream\n",
  ].join("\n")
  return buffer(Buffer.concat([Buffer.from(head), content, Buffer.from("\nendstream\nendobj\ntrailer <</Root 1 0 R>>\n")]))
}

// ── 수식

prop("길이 한도에서 잘린 수식 인식 글도 짝 없는 역슬래시로 끝나지 않는다", 60, g => {
  const tail = "\\".repeat(g.int(0, 4))
  const out = postProcessLatex(`\\frac{a}{${g.pick("bcd")}}${g.pick(["", "+x^{2}"])}${g.pick(["", " "])}${tail}${g.pick(["", " "])}`)
  assert.ok(out.startsWith("\\frac{a}") && out.match(/\\*$/)![0].length % 2 === 0, out)
}) // 3e6f6e6d

prop("수식 영역에 덮인 글은 제자리에서 닫히는 $ 식 하나로 바뀌고 글줄에 낀 식은 앞뒤 글을 남긴다", 100, g => {
  const [front, back] = [g.word(g.int(0, 5)), g.word(g.int(0, 5))]
  const marks = g.times(g.int(1, 8), () => g.pick(["$", "\\", "\\\\", "<img", "</b", "<!", "](", "a", "^2", "\\$"])).join("")
  // 표는 [OCR 이 읽은 글, 수식 모델이 읽은 글, 식인가]. 번호 상자·영어 낱말로 읽힌 영역과 한글을 덮은 영역은 식이 아니다
  const [garbled, latex, formula] = g.pick<[string, string, boolean]>([
    ["y={+3", `x=${marks}`, true],
    ["y={", `x^{2}${marks}`, true],
    ["17", "\\fbox{17}=", false],
    ["nd,", "\\mathrm{nd~in}=1", false],
    ["가나다", "x=1", false],
    ["ab", "ab", false],
  ])
  const text = front + garbled + back
  const line: OcrItem = { text, x: 10, y: 100, w: text.length * 20, h: 20, confidence: 0.9, chars: [], candidates: [] }
  const below = { ...line, y: 140 }
  const at = 10 + front.length * 20
  const bbox = { x1: at, y1: 98, x2: at + garbled.length * 20, y2: 122 }
  const kind = g.chance(0.5) ? "display" : "inline"
  const out = replaceFormulaItems([line, below], [{ bbox, latex, kind }])
  if (!formula) return assert.deepEqual(out, [line, below])
  const span = out.pop()!
  // 줄을 반 넘게 덮은 식은 줄째 바꾼다
  const rest = garbled.length * 2 >= text.length ? [] : [front, back].filter(Boolean)
  const kept = rest.map(t => [t, t === front ? 10 : bbox.x2, t.length * 20, undefined])
  assert.deepEqual(out.map(o => [o.text, o.x, o.w, o.chars?.length]), [...kept, [below.text, 10, below.w, 0]])
  const fence = kind === "display" ? "$$" : "$"
  assert.ok(span.math && span.x === at && span.text.startsWith(fence) && span.text.endsWith(fence))
  const body = span.text.slice(fence.length, -fence.length)
  assert.match(body, /^(?:[^$\\]|\\[^])*$/)
  assert.doesNotMatch(body, /<[A-Za-z/!?]|\]\(/)
}) // 20a6a53b

/** 모델 대신 정해 둔 함수를 단 수식 파이프라인 */
const formulaPipeline = (parts: Record<string, unknown>, pageTimeoutMs = 60_000) =>
  Object.assign(Object.create(FormulaPipeline.prototype), { opts: { scale: 2, maxRegionsPerPage: 50, pageTimeoutMs }, pdfiumMod: pdfium, sharp, ...parts })

type Failure = { page: number; message: string }

prop("수식 OCR 은 고른 쪽만 읽고 못 읽거나 제한 시간을 넘긴 쪽마다 번호와 까닭을 한 번 알리며 나머지 쪽 결과는 남긴다", 6, async (g, i) => {
  const fates = g.shuffle(["초과", "인식 실패", "읽음", "읽음"]).slice(0, g.int(2, 4))
  // 모든 쪽을 읽거나, 읽지 않을 쪽을 남기고 고른다. 문서에 없는 쪽 번호도 섞는다
  const all = fates.map((_, k) => k + 1)
  const chosen = i % 2 ? null : new Set([0, 9, ...g.shuffle(all).slice(g.int(1, all.length - 1))])
  const signals: AbortSignal[] = []
  const recognizeFrame = async (_frame: unknown, page: number, _scale: number, _failures: unknown, signal: AbortSignal) => {
    signals[page] = signal
    if (fates[page - 1] === "인식 실패") throw new Error("인식 실패")
    return fates[page - 1] === "초과" ? new Promise(() => {}) : []
  }
  const failures: Failure[] = []
  const pages = await formulaPipeline({ recognizeFrame }, 700).runOnBuffer(smallPdf(fates.length), chosen, undefined, failures)
  const asked = all.filter(page => chosen?.has(page) ?? true).map(page => [page, fates[page - 1]] as const)
  const [read, missed] = [asked.filter(([, fate]) => fate === "읽음"), asked.filter(([, fate]) => fate !== "읽음")]
  assert.deepEqual(pages.map((p: { pageNumber: number }) => p.pageNumber), read.map(([page]) => page))
  const notices = failures.map(f => [f.page, f.message.match(/^페이지 (\d+) .*(초과|인식 실패)$/)?.slice(1).join()])
  assert.deepEqual(notices, missed.map(([page, fate]) => [page, `${page},${fate}`]))
  // 고르지 않은 쪽은 넘기지 않고, 시간을 넘긴 쪽의 인식은 신호로 멈춘다
  const stopped = new Map(asked.map(([page, fate]) => [page, fate === "초과"]))
  assert.deepEqual(all.map(page => signals[page]?.aborted), all.map(page => stopped.get(page)))
}) // 68af7aa9

prop("수식 영역은 다섯 줄부터 줄마다, 그 밖은 통째로 읽고 못 읽은 영역 수를 알리며 신호가 꺼지면 실패로 적지 않고 바로 멈춘다", 12, async g => {
  const paper = new Paper(768, 768)
  const areas = g.times(g.int(1, 3), k => ({ lines: g.pick([1, 4, 5, 6]), broken: g.chance(0.3), y: 20 + k * 250 }))
  for (const { lines, y } of areas) for (let r = 0; r < lines; r++) paper.rect(80, y + 8 + r * 36, 240, 18)
  // 인코더를 부를 때마다 어느 영역을 읽는가. 한 번 읽을 때 디코더는 네 번 돈다
  const reads = areas.flatMap(({ lines, broken }, k) => Array<number>(lines > 4 && !broken ? lines : 1).fill(k))
  const total = reads.filter(k => !areas[k].broken).length * 4
  const last = g.chance(0.4) && total ? g.int(1, total) : 0
  const stop = new AbortController()
  let read = 0
  let steps = 0
  const tensor = (dims: number[], data: number[]) => ({ type: "float32", dims, data: Float32Array.from(data) })
  // 영역마다 가운데 x·y, 너비, 높이, 글줄 안 점수, 별행 점수
  const found = areas.map(a => [200, a.y + 115, 260, 230, 0, 0.9])
  const pipeline = formulaPipeline({
    ort: { Tensor: class {} },
    mfd: { run: async () => ({ out: tensor([1, 6, areas.length], [0, 1, 2, 3, 4, 5].flatMap(c => found.map(row => row[c]))) }) },
    encoder: { run: async () => {
      if (areas[reads[read++]].broken) throw new Error("모델 고장")
      return { hidden: tensor([1, 1, 384], Array(384).fill(0)) }
    } },
    decoder: { run: async () => {
      if (++steps === last) stop.abort()
      return { logits: tensor([1, 1, 4], steps % 4 ? [0, 0, 0, 1] : [0, 0, 1, 0]) }
    } },
    tokenizer: { decode: () => "x^{2}=y" },
  })
  const failures: Failure[] = []
  const run = pipeline.recognizeFrame({ width: 768, height: 768, data: paper.rgba }, 3, 2, failures, stop.signal)
  if (last && last < total) {
    await assert.rejects(run, { name: "AbortError" })
    return assert.deepEqual([steps, failures], [last, []])
  }
  const formulas = (await run).map((r: { latex: string }) => r.latex.split("x^{2}=y").length - 1)
  assert.deepEqual(formulas, areas.map(a => a.broken ? 0 : a.lines > 4 ? a.lines : 1))
  const broken = areas.filter(a => a.broken).length
  assert.deepEqual(failures, broken ? [{ page: 3, message: `페이지 3 수식 영역 ${broken}개 인식 실패: 모델 고장` }] : [])
}) // 68af7aa9

prop("수식 쪽은 OCR 래스터 화소 상한 안에서 두 배로 그려 붉은빛과 푸른빛을 제자리에서 바꾸고 줄였을 때만 표시한다", 40, async g => {
  const size = { originalWidth: g.int(300, 9000), originalHeight: g.int(300, 9000) }
  const data = Uint8Array.of(1, 2, 3, 4)
  let given: unknown[] = []
  const pipeline = formulaPipeline({ recognizeFrame: async (frame: { data: Uint8Array }, ...rest: unknown[]) => {
    given = [frame.data, ...rest]
    return []
  } })
  // 화소 하나만 넘기는 가짜 pdfium 쪽
  let scale = 0
  const render = async (o: { scale: number; render: (raw: object) => Promise<Uint8Array> }) => {
    scale = o.scale
    return { data: await o.render({ data, width: 1, height: 1 }), width: 1, height: 1 }
  }
  const { signal } = new AbortController()
  const { downscaled } = await pipeline.processPage(1, { getOriginalSize: () => size, render }, undefined, signal)
  const want = Math.min(2, Math.sqrt(MAX_OCR_PIXELS / (size.originalWidth * size.originalHeight)))
  assert.ok(Math.abs(scale - want) < 1e-9, `${scale} ≉ ${want}`)
  assert.equal(downscaled, scale < 2 ? true : undefined)
  assert.ok(given[0] === data && given[2] === scale && given[4] === signal)
  assert.deepEqual([...data], [3, 2, 1, 4])
})

prop("수식 파이프라인은 동시에 몇 번을 불러도 한 번만 만들고 만들지 못한 뒤에는 다시 만든다", 3, async (g, i) => {
  // 만든 파이프라인은 모듈에 남으므로 입력마다 모듈을 새로 들여온다
  const fresh: typeof import("../src/pdf/formula/pipeline.js") = await import(`../src/pdf/formula/pipeline.js?fresh=${i}`)
  const failing = g.int(0, 2)
  let made = 0
  fresh.FormulaPipeline.create = async () => {
    if (++made <= failing) throw new Error("모델 없음")
    return formulaPipeline({})
  }
  for (let round = 1; round <= failing + 2; round++) {
    const got = await Promise.allSettled(g.times(g.int(2, 8), () => fresh.getFormulaPipeline()))
    assert.equal(made, Math.min(round, failing + 1))
    assert.equal(new Set(got.map(r => r.status === "fulfilled" ? r.value : r.status)).size, 1)
    assert.equal(got[0].status, round > failing ? "fulfilled" : "rejected")
  }
}) // 68af7aa9

it("수식을 켠 문서는 못 읽은 쪽마다 경고를 내고 이미지 수식과 파이프라인 하나를 나눠 쓰며 확인한 모델은 다시 해시하지 않는다", async () => {
  // 가짜 모델 파일을 맞는 파일로 여기게 한다
  mkdirSync(join(work, "pix2text"))
  const saved = ALL_FORMULA_MODELS.map(spec => spec.sha256)
  for (const spec of ALL_FORMULA_MODELS) {
    spec.sha256 = createHash("sha256").update("모델").digest("hex")
    writeFileSync(join(work, "pix2text", spec.filename), "모델")
  }
  const create = FormulaPipeline.create
  let made = 0
  FormulaPipeline.create = async () => {
    made++
    return formulaPipeline({})
  }
  try {
    await withEnv({ KORDOC_MODEL_CACHE: work }, async () => {
      const shared: any = await getFormulaPipeline()
      shared.recognizeFrame = async () => { throw new Error("인식 실패") }
      const pdf = smallPdf(2, Buffer.from("BT /F1 12 Tf 4 20 Td (x = a + b) Tj ET"))
      const failed = (await warningsOf(pdf, { formulaOcr: true, ocr: false })).filter(w => w.code === "PARTIAL_PARSE")
      assert.deepEqual(failed.map(w => [w.page, w.message.includes("인식 실패")]), [[1, true], [2, true]])
      shared.recognizeFrame = async () => []
      const warnings: ParseWarning[] = []
      await applyImageFormulas([], new Uint8Array(4800).fill(255), 40, 30, warnings)
      assert.deepEqual([warnings, made], [[], 1])
      const phases: string[] = []
      await ensureFormulaModels(p => phases.push(p.phase))
      assert.deepEqual(phases, [])
    })
  } finally {
    FormulaPipeline.create = create
    ALL_FORMULA_MODELS.forEach((spec, k) => { spec.sha256 = saved[k] })
  }
}) // 68af7aa9

// ── 추론 런타임

/** ?fake 로 들여온 엔진 모듈만 받는 가짜 onnxruntime 이 적는 것과 세션이 하는 계산 */
interface Tensor { data: Float32Array; dims: number[] }
const runtime = {
  loaded: [] as Array<string | undefined>,
  sessions: [] as Array<{ providers: string[]; telemetry?: string; memory?: boolean }>,
  released: 0,
  run: (_input: Tensor): Tensor => { throw new Error("읽지 않는 시험") },
}
Object.assign(globalThis, { fakeRuntime: runtime })
const LOADED = "const runtime = globalThis.fakeRuntime; runtime.loaded.push(process.env.ORT_DISABLE_TELEMETRY);"
const FAKES = {
  "onnxruntime-node": `${LOADED}
    export class Tensor { constructor(type, data, dims) { Object.assign(this, { type, data, dims }) } }
    export const InferenceSession = { async create(_model, options) {
      const providers = options.executionProviders
      runtime.sessions.push({ providers, telemetry: process.env.ORT_DISABLE_TELEMETRY, memory: options.enableMemPattern })
      if (providers[0] === "bogus" || process.env.KORDOC_ORT_PROVIDERS === "auto" && providers[0] !== "cpu") throw new Error("no such EP: " + providers)
      return { inputNames: ["x"], outputNames: ["y"], run: async ({ x }) => ({ y: runtime.run(x) }), release: async () => { runtime.released++ } }
    } }`,
  "@huggingface/tokenizers": `${LOADED} export class Tokenizer {}`,
}
register(`data:text/javascript,${encodeURIComponent(`const fakes = ${JSON.stringify(FAKES)}
export const resolve = (name, context, next) => context.parentURL?.includes("?fake") && fakes[name]
  ? { url: "data:text/javascript," + encodeURIComponent(fakes[name]), shortCircuit: true } : next(name, context)`)}`)

/** 가짜 런타임을 받는 두 엔진과 여는 세션 수 */
const ENGINES = [
  { load: async () => (await import("../src/pdf/formula/pipeline.js?fake" as string)).FormulaPipeline, sessions: 3 },
  { load: async () => (await import("../src/ocr/engine.js?fake" as string)).OcrEngine, sessions: 2 },
]

/** 사전과 토크나이저만 든 모델 캐시 */
function modelCache(dict: string[]): string {
  const cache = mkdtempSync(join(work, "models-"))
  for (const folder of ["ppocr", "pix2text"]) mkdirSync(join(cache, folder))
  writeFileSync(join(cache, "ppocr", "rec_korean.yml"), ["character_dict:", ...dict.map(c => `- ${c}`), ""].join("\n"))
  writeFileSync(join(cache, "pix2text", "tokenizer.json"), "{}")
  return cache
}

it("OCR 과 수식 엔진을 들여오기만 해서는 런타임도 사용 기록 환경 변수도 건드리지 않는다", async () => {
  assert.equal(telemetryAfterImport, undefined)
  for (const { load } of ENGINES) await load()
  assert.deepEqual(runtime.loaded, [])
}) // 1b8c8617

prop("OCR 과 수식 엔진은 런타임을 불러오기 전에 사용 기록 전송을 끄고 정한 EP 를 앞에서부터 써 세션을 열고 연 만큼 닫는다", 16, async (g, i) => {
  const { load, sessions } = ENGINES[i % 2]
  const engine = await load()
  // 표는 [정한 EP, 열린 세션이 쓰는 EP]
  const [asked, opened] = g.pick<[string | undefined, string[] | null]>([
    [undefined, ["cpu"]],
    ["cuda, CPU", ["cuda", "cpu"]],
    ["dml,cpu", ["dml", "cpu"]],
    ["auto", ["cpu"]],
    ["bogus", null],
  ])
  Object.assign(runtime, { sessions: [], released: 0 })
  const env = { KORDOC_MODEL_CACHE: modelCache(["가"]), KORDOC_ORT_PROVIDERS: asked, ORT_DISABLE_TELEMETRY: g.pick([undefined, "0", "false"]) }
  await withEnv(env, async () => {
    if (opened) await (await engine.create()).destroy()
    else await assert.rejects(engine.create(), /bogus/)
  })
  assert.ok([...runtime.loaded, ...runtime.sessions.map(s => s.telemetry)].every(v => v === "1"))
  if (!opened) return
  const used = runtime.sessions.filter(s => String(s.providers) === String(opened))
  assert.ok(used.length > 0 && used.every(s => s.memory === (asked === "dml,cpu" ? false : undefined)))
  assert.equal(runtime.released, used.length)
  // EP 를 정하지 않으면 줄 인식 세션은 다른 곳에서 열 수 있다
  if (asked) assert.equal(used.length, sessions)
  // auto 는 GPU 부터 해 보고 CPU 로 내려온다
  if (asked === "auto") assert.ok(runtime.sessions.length >= sessions)
}) // 1b8c8617

it("런타임 환경 변수는 EP 목록·스레드 수·쪽 제한 시간으로 읽고 잘못된 값은 기본값이다", async () => {
  const [cpu, cuda, dml, gpu] = [["cpu"], ["cuda", "cpu"], ["dml", "cpu"], ["webgpu", "cpu"]]
  const settings: Array<[string[][], ...Parameters<typeof ortProviderCandidates>]> = [
    [[cpu], undefined],
    [[cpu], " , "],
    [[cuda], " CUDA, cpu "],
    [[dml, gpu, cpu], "auto", "win32", "x64"],
    [[dml, gpu, cpu], "auto", "win32", "arm64"],
    [[gpu, cpu], "auto", "darwin", "arm64"],
    [[cuda, gpu, cpu], "AUTO", "linux", "x64"],
    [[cuda, cpu], "auto", "linux", "arm64"],
    [[cpu], "auto", "freebsd", "x64"],
  ]
  for (const [want, ...args] of settings) assert.deepEqual(ortProviderCandidates(...args), want, String(args))
  assert.deepEqual(["1", " 2 ", "16"].map(v => ortThreads(v)), [1, 2, 16])
  for (const bad of ["", "0", "-1", "1.5", "2x", "auto", "1e3"]) assert.equal(ortThreads(bad), undefined, bad)
  assert.equal(ocrPageTimeoutMs(60_000, "300"), 300_000)
  for (const bad of [undefined, "", "0", "-5", "90s"]) assert.equal(ocrPageTimeoutMs(60_000, bad), 60_000, bad)
  type Options = { intraOpNumThreads?: number; extra?: unknown }
  const options = (threads: string | undefined, given: Options = {}) =>
    withEnv({ KORDOC_ORT_THREADS: threads }, () => createOrtSession(async (o: Options) => o, given))
  const plain = await options(undefined)
  assert.deepEqual([plain.extra, "intraOpNumThreads" in plain], [{ session: { intra_op: { allow_spinning: "0" } } }, false])
  assert.equal((await options("2")).intraOpNumThreads, 2)
  assert.equal((await options("2", { intraOpNumThreads: 3 })).intraOpNumThreads, 3)
  // 브라우저처럼 process 가 없어도 된다
  const { process: node } = globalThis
  try {
    Object.assign(globalThis, { process: undefined })
    disableOrtTelemetry()
  } finally { globalThis.process = node }
})

// ── 모델 출력을 글로

/** 사전 색 — 글자마다 다른 색 조각으로 그리면 가짜 인식 모델이 그 색을 글자로 읽는다 */
const INKS: Array<[string, number[]]> = [["가", [0, 0, 0]], ["나", [200, 0, 0]], ["다", [0, 120, 0]], ["라", [0, 0, 200]], ["마", [160, 0, 160]]]

/** 가운데 높이의 색을 8px 마다 글자로 읽는 인식 모델. 두 자 이하라 130px 뒤를 0 으로 채운 입력에는 끝에 글자 하나를 지어낸다 */
function readInks({ data, dims: [, , h, w] }: Tensor): Tensor {
  const steps = w >> 3
  const classes = INKS.length + 2
  const out = new Float32Array(steps * classes).fill(0.02)
  const short = data[130] === 0
  for (let t = 0; t < steps; t++) {
    const bgr = [0, 1, 2].map(c => (data[c * h * w + (h >> 1) * w + t * 8 + 4] + 1) * 127.5)
    const ink = INKS.findIndex(([, rgb]) => rgb.every((v, c) => Math.abs(v - bgr[2 - c]) < 30))
    out[t * classes + (short && t === steps - 1 ? 1 : ink + 1)] = 0.88
  }
  return { data: out, dims: [1, steps, classes] }
}

prop("그린 글자 차례가 그대로 글이 되고 글자 상자는 줄 상자를 빈틈없이 나누며 검출 상자가 온 차례에 매이지 않는다", 12, async g => {
  const paper = new Paper(900, 900)
  const want: Array<{ text: string; centers: number[] }> = []
  const boxes: Box[] = []
  for (let r = g.int(0, 5); r >= 0; r--) {
    const size = g.int(24, 40)
    const [x, y] = [g.int(20, 60), 20 + r * 146]
    const inks = g.times(g.int(1, 9), () => g.pick(INKS))
    // 두세 자는 세로로 쌓기도 한다. 쌓인 글자는 글자마다 한 줄이 된다
    const tall = (inks.length === 2 || inks.length === 3) && g.chance(0.4)
    const pitch = Math.round(size * (tall ? 1.3 : 1.6))
    inks.forEach(([, rgb], k) => {
      const [left, top] = tall ? [x, y + k * pitch] : [x + k * pitch, y]
      for (let py = top; py < top + size; py++) for (let px = left; px < left + size; px++) paper.rgba.set(rgb, (py * paper.w + px) * 4)
    })
    const lines = tall ? inks.map(([text]) => ({ text, centers: [x + size / 2] }))
      : [{ text: inks.map(([c]) => c).join(""), centers: inks.map((_, k) => x + k * pitch + size / 2) }]
    want.unshift(...lines)
    const pad = Math.round(size * 0.4)
    const long = (inks.length - 1) * pitch + size + 2 * pad
    boxes.push({ x: x - pad, y: y - pad, w: tall ? size + 2 * pad : long, h: tall ? long : size + 2 * pad })
  }
  runtime.run = readInks
  const env = { KORDOC_MODEL_CACHE: modelCache(INKS.map(([c]) => c)), KORDOC_ORT_PROVIDERS: "cuda,cpu", ORT_DISABLE_TELEMETRY: undefined }
  const items: OcrItem[] = await withEnv(env, async () => {
    const engine = await (await ENGINES[1].load()).create()
    engine.detect = async () => g.shuffle(boxes)
    return engine.recognizePage(paper.rgba, paper.w, paper.h, undefined, { ...DEFAULT_OCR_TUNING, postprocess: false, chars: 0, lineCandidates: 2 })
  })
  assert.deepEqual(items.map(i => i.text), want.map(l => l.text))
  items.forEach((item, k) => {
    assert.ok(Math.abs(item.confidence - 0.88) < 0.01)
    assert.ok(item.candidates![0].text.startsWith(item.text))
    let x = item.x
    item.chars!.forEach(({ box }, i) => {
      const center = want[k].centers[i]
      assert.ok(box.x === x && box.x <= center && box.x + box.w >= center, `${item.text} ${i} ${JSON.stringify(box)}`)
      x += box.w
    })
    assert.equal(x, item.x + item.w)
  })
})

// ── 압축 폭탄

it("압축 폭탄이 든 쪽은 OCR 함수에도 pdfium 에도 넘기지 않고 알리며 다른 쪽은 그대로 읽는다", async () => {
  const notice = "페이지 1: 압축 폭탄이 의심되는 스트림이 있어 OCR 하지 않았습니다"
  for (const [mb, calls] of [[65, 0], [0, 1]]) {
    const content = Buffer.concat([Buffer.from("0 0 m 10 10 l S\n"), Buffer.alloc(mb << 20, 32)])
    const pdf = smallPdf(1, deflateSync(content, { level: 9 }), " /Filter /FlateDecode")
    let asked = 0
    const ocr = async () => {
      asked++
      return "글"
    }
    const warnings = await warningsOf(pdf.slice(0), { ocr })
    assert.equal(asked, calls)
    assert.equal(warnings.some(w => w.message.includes(notice)), !calls)
    const copy = new Uint8Array(pdf.slice(0))
    const guard = guardPdfInput(copy)
    await checkContentBombs(copy, guard)
    assert.equal(guard.contentBombs, 1 - calls)
    // pdfium 은 훑으며 고친 사본을 받고, 고친 데가 없으면 원본을 받는다
    const given = guardedCopy(pdf, guard.edits)
    assert.ok(calls ? given === pdf : Buffer.compare(new Uint8Array(given), copy) === 0)
  }
})
