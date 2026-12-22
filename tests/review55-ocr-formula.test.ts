/**
 * 55차 리뷰 수식 OCR 경로: 쪽 렌더 화소 상한(H1), 파이프라인 수명과 실패 보고(L1)
 * 파이프라인 만들기(FormulaPipeline.create)는 모델을 올리지 않는 가짜로 바꾸고 만든 수만 센다. 모델 받기는 fetch 를 가로챈다(외부 네트워크 없음)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FormulaPipeline } from "../src/pdf/formula/pipeline.js"
import { ALL_FORMULA_MODELS, ensureFormulaModels, getFormulaModelsDir } from "../src/pdf/formula/models.js"
import { MAX_OCR_PIXELS } from "../src/ocr/pdf-ocr.js"
import { applyImageFormulas } from "../src/ocr/image-formula.js"
import { DEFAULT_OCR_MODELS, ensureOcrModelsFor } from "../src/ocr/models.js"
import { parse } from "../src/index.js"
import type { ParseWarning } from "../src/types.js"

const pdfiumMod = await import("@hyzyla/pdfium")
/** 가짜 파이프라인을 만든 수와 쪽 인식 동작(시험마다 바꾼다) */
let creates = 0
let frameImpl: () => Promise<unknown[]> = async () => []
;(FormulaPipeline as unknown as { create: () => Promise<unknown> }).create = async () => {
  creates++
  const p = Object.create(FormulaPipeline.prototype)
  p.opts = { scale: 2, maxRegionsPerPage: 50, pageTimeoutMs: 60_000 }
  p.pdfiumMod = pdfiumMod
  // 종전 코드는 만들 때 pdfium 을 열어 둔다
  p.pdfium = await pdfiumMod.PDFiumLibrary.init()
  p.recognizeFrame = () => frameImpl()
  return p
}

/** 수식 모델이 캐시에 있나(검증은 ensureFormulaModels 가 한다) */
const formulaModelsPresent = () => ALL_FORMULA_MODELS.every(s => existsSync(join(getFormulaModelsDir(), s.filename)))

/** 글줄 한 줄짜리 쪽 n 개 PDF */
function textPdf(pages: number): Buffer {
  const bodies: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
  const kids: number[] = []
  for (let i = 0; i < pages; i++) {
    const content = `BT /F1 12 Tf 72 720 Td (x = a + b ${i}) Tj ET`
    kids.push(bodies.length + 1)
    bodies.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${bodies.length + 2} 0 R >>`)
    bodies.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  }
  bodies[1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(" ")}] /Count ${pages} >>`
  let out = "%PDF-1.4\n"
  const offsets: number[] = []
  bodies.forEach((b, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${b}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`
  out += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, "latin1")
}

type Frame = { width: number; height: number; data: Uint8Array; pxPerPt?: number }

/** 모델 없이 쪽 렌더 단계만 보는 파이프라인. 인식은 받은 래스터와 배율만 적는다 */
function stubPipeline(frames: Frame[]): any {
  const p = Object.create(FormulaPipeline.prototype)
  p.opts = { scale: 2, maxRegionsPerPage: 50, pageTimeoutMs: 60_000 }
  p.recognizeFrame = async (f: Frame, _page: number, pxPerPt?: number) => { frames.push({ ...f, pxPerPt }); return [] }
  return p
}

/** 쪽 크기만 있는 가짜 pdfium 쪽. 요청 배율을 적고, 큰 래스터를 만들지 않으려고 화소 하나(BGRA 1,2,3,4)를 넘긴다 */
function fakePage(w: number, h: number, scales: number[], data = new Uint8Array([1, 2, 3, 4])): any {
  return {
    getOriginalSize: () => ({ originalWidth: w, originalHeight: h }),
    render: async ({ scale, render }: { scale: number; render: (o: { data: Uint8Array; width: number; height: number }) => Promise<Uint8Array> }) => {
      scales.push(scale)
      return { data: await render({ data, width: 1, height: 1 }), width: 1, height: 1 }
    },
  }
}

describe("수식 OCR 쪽 렌더 화소 상한 (55차 리뷰 H1)", () => {
  it("6000pt 쪽은 OCR 래스터 상한(2400만 화소) 안의 배율로 그리고, 줄였다고 결과에 적는다", async () => {
    const scales: number[] = [], frames: Frame[] = []
    const r = await stubPipeline(frames).processPage(1, fakePage(6000, 6000, scales))
    assert.equal(scales.length, 1)
    const px = Math.ceil(6000 * scales[0]) ** 2
    assert.ok(px <= MAX_OCR_PIXELS * 1.001, `배율 ${scales[0]} → ${(px / 1e6).toFixed(0)}M 화소 (상한 ${MAX_OCR_PIXELS / 1e6}M)`)
    assert.equal(r.downscaled, true)
    // 여러 줄 식 줄 띠(큰 괄호 높이) 판정도 줄인 배율로
    assert.equal(frames[0].pxPerPt, scales[0])
  })

  it("A4·A2 쪽은 종전 2배율 그대로, 줄였다는 표시 없음", async () => {
    for (const [w, h] of [[595, 842], [1191, 1684]]) {
      const scales: number[] = [], frames: Frame[] = []
      const r = await stubPipeline(frames).processPage(1, fakePage(w, h, scales))
      assert.deepEqual(scales, [2])
      assert.equal(r.downscaled, undefined)
      assert.equal(frames[0].pxPerPt, 2)
    }
  })

  it("BGRA → RGBA 는 렌더 버퍼를 제자리에서 바꾼다 (종전 사본과 같은 값, 사본은 만들지 않음)", async () => {
    const data = new Uint8Array([1, 2, 3, 4]), frames: Frame[] = []
    await stubPipeline(frames).processPage(1, fakePage(595, 842, [], data))
    assert.deepEqual([...frames[0].data], [3, 2, 1, 4])
    assert.equal(frames[0].data, data)
  })
})

describe("수식 OCR 파이프라인 수명과 실패 보고 (55차 리뷰 L1)", () => {
  it("쪽 실패(시간 초과·렌더·인식 예외)를 결과 경고(PARTIAL_PARSE)로 낸다 (수식 모델 있을 때만)", async (t) => {
    if (!formulaModelsPresent()) { t.skip("수식 모델 미설치"); return }
    frameImpl = async () => { throw new Error("시험용 인식 실패") }
    try {
      const r = await parse(textPdf(2), { formulaOcr: true, ocr: false })
      assert.ok(r.success)
      const ws = (r.warnings ?? []).filter(w => w.code === "PARTIAL_PARSE" && /수식/.test(w.message))
      assert.deepEqual(ws.map(w => w.page), [1, 2], JSON.stringify(r.warnings))
      assert.match(ws[0].message, /시험용 인식 실패/)
    } finally {
      frameImpl = async () => []
    }
  })

  it("파이프라인은 프로세스에서 한 번 만들어 함께 쓴다 (동시 parse 둘·이미지 수식 둘, 수식 모델 있을 때만)", async (t) => {
    if (!formulaModelsPresent()) { t.skip("수식 모델 미설치"); return }
    const rgba = new Uint8Array(40 * 30 * 4).fill(255), warnings: ParseWarning[] = []
    const before = creates
    await Promise.all([
      parse(textPdf(1), { formulaOcr: true, ocr: false }),
      parse(textPdf(1), { formulaOcr: true, ocr: false }),
      applyImageFormulas([], rgba, 40, 30, warnings),
      applyImageFormulas([], rgba, 40, 30, warnings),
    ])
    assert.deepEqual(warnings, [])
    // 앞 시험이 만든 것까지 셈: 이 파일에서 한 번
    assert.ok(creates <= 1 && creates - before <= 1, `만든 수 ${creates} (이 시험 ${creates - before})`)
  })

  it("한 번 검증한 수식 모델은 다시 검증(해시)하지 않는다 (수식 모델 있을 때만)", async (t) => {
    if (!formulaModelsPresent()) { t.skip("수식 모델 미설치"); return }
    await ensureFormulaModels()
    const phases: string[] = []
    await ensureFormulaModels(p => phases.push(p.phase))
    assert.deepEqual(phases, [])
  })

  it("같은 모델 파일을 동시에 받으려는 호출은 받기 하나를 같이 기다린다 (요청 한 번)", async () => {
    const cache = mkdtempSync(join(tmpdir(), "kordoc-r55-"))
    const prevCache = process.env.KORDOC_MODEL_CACHE, prevFetch = globalThis.fetch
    const fetched: string[] = []
    process.env.KORDOC_MODEL_CACHE = cache
    globalThis.fetch = ((url: string | URL) => {
      fetched.push(String(url))
      return new Promise<Response>(r => setTimeout(() => r(new Response("blocked", { status: 503 })), 200))
    }) as typeof fetch
    try {
      const rs = await Promise.allSettled([ensureOcrModelsFor(DEFAULT_OCR_MODELS), ensureOcrModelsFor(DEFAULT_OCR_MODELS)])
      assert.deepEqual(rs.map(r => r.status), ["rejected", "rejected"])
      assert.equal(fetched.length, 1, fetched.join(", "))
    } finally {
      globalThis.fetch = prevFetch
      if (prevCache === undefined) delete process.env.KORDOC_MODEL_CACHE
      else process.env.KORDOC_MODEL_CACHE = prevCache
      rmSync(cache, { recursive: true, force: true })
    }
  })
})

describe("수식 OCR 쪽 제한 시간", () => {
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

  it("시간을 넘긴 쪽은 신호를 꺼 뒤에서 하던 인식도 멈추고, 다음 쪽은 읽는다", async () => {
    const signals: AbortSignal[] = [], failures: Array<{ page: number; message: string }> = []
    const p = Object.create(FormulaPipeline.prototype)
    p.opts = { scale: 2, maxRegionsPerPage: 50, pageTimeoutMs: 40 }
    p.pdfiumMod = pdfiumMod
    p.processPage = async (pageNumber: number, _page: unknown, _failures: unknown, signal: AbortSignal) => {
      signals.push(signal)
      if (pageNumber === 1) await sleep(200)
      return { pageNumber, regions: [] }
    }
    const pages = await p.runOnBuffer(textPdf(2), null, undefined, failures)
    assert.deepEqual(pages.map((r: { pageNumber: number }) => r.pageNumber), [2])
    assert.deepEqual(failures.map(f => f.page), [1])
    assert.match(failures[0].message, /제한 시간 0\.04초 초과/)
    assert.deepEqual(signals.map(s => s.aborted), [true, false])
  })

  /** 영역 상자(검출기 768 좌표의 가운데 x·y, 너비, 높이)만 정해 두고, 디코더가 끝 토큰(2)을 내지 않아 멈추지 않으면 식마다 512단계를 푸는 파이프라인 */
  async function endlessPipeline(boxes: number[][], display: boolean, onStep: (step: number) => void) {
    const tensor = (dims: number[], data: Float32Array) => ({ type: "float32", dims, data })
    const n = { encoded: 0, steps: 0 }
    const p = Object.create(FormulaPipeline.prototype)
    p.opts = { scale: 2, maxRegionsPerPage: 50, pageTimeoutMs: 60_000 }
    p.sharp = (await import("sharp")).default
    p.ort = { Tensor: class { constructor(readonly type: string, readonly data: unknown, readonly dims: number[]) {} } }
    const rows = [0, 1, 2, 3].flatMap(k => boxes.map(b => b[k]))
    p.mfd = { run: async () => ({ output: tensor([1, 6, boxes.length], new Float32Array([...rows, ...boxes.map(() => display ? 0 : 0.9), ...boxes.map(() => display ? 0.9 : 0)])) }) }
    p.encoder = { run: async () => { n.encoded++; return { last_hidden_state: tensor([1, 1, 384], new Float32Array(384)) } } }
    p.decoder = { run: async () => { onStep(++n.steps); return { logits: tensor([1, 1, 4], new Float32Array([0, 0, 0, 1])) } } }
    p.tokenizer = { decode: () => "x" }
    return { p, n }
  }
  const white = (w: number, h: number) => ({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(255) })

  it("꺼진 신호를 보면 풀던 식을 그만두고 남은 영역도 읽지 않는다. 신호가 없으면 끝까지 읽는다", async () => {
    const stop = new AbortController(), failures: Array<{ page: number; message: string }> = []
    const { p, n } = await endlessPipeline([[200, 100, 80, 30], [200, 300, 80, 30]], false, s => { if (s === 5) stop.abort() })
    await assert.rejects(p.recognizeFrame(white(768, 768), 1, 2, failures, stop.signal), { name: "AbortError" })
    assert.deepEqual(n, { encoded: 1, steps: 5 })
    assert.deepEqual(failures, [])
    // 이미지 OCR 은 신호 없이 부른다
    assert.equal((await p.recognizeFrame(white(768, 768), 1, 2)).length, 2)
    assert.equal(n.encoded, 3)
  })

  it("마지막 식에서 꺼져도 인식 실패로 적지 않는다 (제한 시간 경고와 겹치지 않게)", async () => {
    const stop = new AbortController(), failures: Array<{ page: number; message: string }> = []
    const { p } = await endlessPipeline([[200, 100, 80, 30]], false, s => { if (s === 5) stop.abort() })
    await assert.rejects(p.recognizeFrame(white(768, 768), 1, 2, failures, stop.signal), { name: "AbortError" })
    assert.deepEqual(failures, [])
  })

  it("줄마다 나눠 읽는 여러 줄 식도 줄 안에서 멈춘다", async () => {
    const stop = new AbortController()
    const { p, n } = await endlessPipeline([[200, 200, 300, 300]], true, s => { if (s === 5) stop.abort() })
    // 높이 20 인 글줄 여섯
    const f = white(768, 768)
    for (let line = 0; line < 6; line++) for (let y = 70 + line * 45; y < 90 + line * 45; y++) for (let x = 80; x < 320; x++) f.data.fill(0, (y * 768 + x) * 4, (y * 768 + x) * 4 + 3)
    await assert.rejects(p.recognizeFrame(f, 1, 2, undefined, stop.signal), { name: "AbortError" })
    assert.deepEqual(n, { encoded: 1, steps: 5 })
    n.steps = 100
    await p.recognizeFrame(f, 1, 2)
    assert.equal(n.encoded, 7)
  })

  it("쪽 처리는 받은 신호를 인식에 넘긴다", async () => {
    const stop = new AbortController(), seen: unknown[] = []
    const p = stubPipeline([])
    p.recognizeFrame = async (...args: unknown[]) => { seen.push(args[4]); return [] }
    await p.processPage(1, fakePage(595, 842, []), undefined, stop.signal)
    assert.deepEqual(seen, [stop.signal])
  })
})
