/**
 * 55차 리뷰 OCR 경로: 자동 OCR 은 받지 않음(M1), 빈 쪽과 손글씨 rec 받기(M2), 다시 읽기 검출 긴 변 상한(M3)
 * 모델 받기는 fetch 를 가로채 부른 주소만 적는다(외부 네트워크 없음). 모델 캐시는 시험마다 새 임시 폴더
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { parse } from "../src/index.js"
import { DEFAULT_BUILTIN_OCR, builtinOcrConfig, recognizeOcrPage } from "../src/ocr/pdf-ocr.js"
import { detInputSize, type OcrPageStats } from "../src/ocr/engine.js"
import { OCR_DET_MODEL, OCR_REC_DICT, OCR_REC_MODEL, getOcrModelsDir } from "../src/ocr/models.js"

/** 스캔 쪽 흉내 PDF: A4 쪽마다 쪽 전체를 덮는 무압축 회색 그림 하나(blank 면 흰 그림), 텍스트층 없음 */
function scanPdf(pages: number, blank = false): ArrayBuffer {
  const W = 300, H = 420, px = Buffer.alloc(W * H, 0xff)
  if (!blank) for (let y = 0; y < H; y += 7) px.fill(0x20, y * W + 10, y * W + W - 10)
  const content = "q 595 0 0 842 0 0 cm /Im1 Do Q"
  const bodies: Buffer[] = [Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"), Buffer.alloc(0)]
  const kids: number[] = []
  for (let i = 0; i < pages; i++) {
    const n = bodies.length + 1
    kids.push(n)
    bodies.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`))
    bodies.push(Buffer.from(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`))
    bodies.push(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${px.length} >>\nstream\n`), px, Buffer.from("\nendstream")]))
  }
  bodies[1] = Buffer.from(`<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(" ")}] /Count ${pages} >>`)
  const parts = [Buffer.from("%PDF-1.4\n")]
  let len = parts[0].length
  const offsets: number[] = []
  bodies.forEach((b, i) => {
    offsets.push(len)
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), b, Buffer.from("\nendobj\n")])
    parts.push(chunk)
    len += chunk.length
  })
  parts.push(Buffer.from(`xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`))
  const all = Buffer.concat(parts)
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length) as ArrayBuffer
}

/** 새 임시 모델 캐시(KORDOC_MODEL_CACHE)와 가로챈 fetch(부른 주소를 적고 503) 아래에서 돈다. ppocr 폴더를 setup 이 채운다 */
async function isolated<T>(setup: (ppocr: string) => void, run: (fetched: string[]) => Promise<T>): Promise<T> {
  const cache = mkdtempSync(join(tmpdir(), "kordoc-r55-"))
  mkdirSync(join(cache, "ppocr"))
  setup(join(cache, "ppocr"))
  const prevCache = process.env.KORDOC_MODEL_CACHE, prevFetch = globalThis.fetch
  const fetched: string[] = []
  process.env.KORDOC_MODEL_CACHE = cache
  globalThis.fetch = (async (url: string | URL) => { fetched.push(String(url)); return new Response("blocked", { status: 503, statusText: "Service Unavailable" }) }) as typeof fetch
  try { return await run(fetched) } finally {
    globalThis.fetch = prevFetch
    if (prevCache === undefined) delete process.env.KORDOC_MODEL_CACHE
    else process.env.KORDOC_MODEL_CACHE = prevCache
    // 심링크는 링크만 지운다(가리키는 모델 파일은 그대로)
    rmSync(cache, { recursive: true, force: true })
  }
}

describe("자동 OCR 은 모델을 받지 않는다 (55차 리뷰 M1)", () => {
  const corrupt = (ppocr: string) => { for (const f of ["det.onnx", "rec_korean.onnx", "rec_korean.yml"]) writeFileSync(join(ppocr, f), "not a model\n") }

  it("캐시 파일이 깨졌으면 ocr 미지정 parse 는 받으러 나가지 않고 NEEDS_OCR 과 모델 캐시 손상 경고만 낸다 (두 번 불러도)", async () => {
    await isolated(corrupt, async fetched => {
      for (let i = 0; i < 2; i++) {
        const r = await parse(scanPdf(1))
        assert.ok(r.success)
        assert.deepEqual(fetched, [])
        const ws = r.warnings ?? []
        assert.ok(ws.some(w => w.code === "NEEDS_OCR"), JSON.stringify(ws))
        assert.ok(ws.some(w => w.code === "OCR_FAILED" && /모델 캐시 손상/.test(w.message)), JSON.stringify(ws))
      }
    })
  })

  it("ocr: true 면 깨진 캐시 파일을 새로 받으러 간다 (OCR 을 켠 호출은 받는다)", async () => {
    await isolated(corrupt, async fetched => {
      await parse(scanPdf(1), { ocr: true })
      assert.ok(fetched.length >= 1)
    })
  })

  it("캐시의 손글씨 rec 가 깨졌으면 자동 OCR 의 손글씨 다시 읽기는 받지 않고 기본 rec 결과를 쓴다", async (t) => {
    const real = getOcrModelsDir()
    const det = join(real, OCR_DET_MODEL.filename), dict = join(real, OCR_REC_DICT.filename)
    if (!existsSync(det) || !existsSync(dict)) { t.skip("OCR 모델 미설치"); return }
    await isolated(ppocr => {
      symlinkSync(det, join(ppocr, OCR_DET_MODEL.filename))
      symlinkSync(dict, join(ppocr, OCR_REC_DICT.filename))
      writeFileSync(join(ppocr, "rec_korean_hw.onnx"), "truncated\n")
    }, async fetched => {
      // 확신도 낮은 쪽(.5)을 내는 가짜 엔진: 손글씨 rec 로 다시 읽을 쪽이다
      const fake = { recognizePage: async () => Array.from({ length: 20 }, (_, i) => ({ text: "가나다라마", x: 0, y: i * 20, w: 50, h: 10, confidence: 0.5 })) } as never
      const items = await recognizeOcrPage(fake, DEFAULT_BUILTIN_OCR, DEFAULT_BUILTIN_OCR.tuning, new Uint8Array(16), 2, 2, { droppedLowConf: 0 })
      assert.deepEqual(fetched, [])
      assert.equal(items.length, 20)
    })
  })
})

describe("빈 쪽과 손글씨 rec 받기 (55차 리뷰 M2)", () => {
  /** 검출 상자 n 개를 확신도 conf 로 읽는 가짜 엔진(n 0 이면 빈 쪽) */
  const pageOf = (n: number, conf = 0.5) => ({
    async recognizePage(_d: Uint8Array, _w: number, _h: number, stats: OcrPageStats) {
      stats.detected = n
      return Array.from({ length: n }, (_, i) => ({ text: "가나다라마", x: 0, y: i * 20, w: 50, h: 10, confidence: conf }))
    },
  }) as never
  /** 손글씨 rec 를 받는 기본 설정(ocr: true) */
  const fetchConfig = builtinOcrConfig({ ocr: true })
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

  it("검출 상자가 없는 빈 쪽은 손글씨 rec 로 다시 읽지 않는다 (받으러 나가지 않음)", async () => {
    await isolated(() => {}, async fetched => {
      for (let i = 0; i < 2; i++) {
        const items = await recognizeOcrPage(pageOf(0), fetchConfig, fetchConfig.tuning, new Uint8Array(16), 2, 2, { droppedLowConf: 0 })
        assert.deepEqual(items, [])
      }
      assert.deepEqual(fetched, [])
    })
  })

  it("확신도 낮은 쪽이 여럿이어도 손글씨 rec 받기는 문서에 한 번, 받지 못하면 기본 인식 결과를 그대로 쓴다", async () => {
    const { newModelFetchGate } = await import("../src/ocr/pdf-ocr.js") as { newModelFetchGate?: () => unknown }
    assert.ok(newModelFetchGate, "문서 단위 받기 문지기(newModelFetchGate) 없음")
    await isolated(() => {}, async fetched => {
      const config = { ...fetchConfig, fetchGate: newModelFetchGate() } as typeof fetchConfig
      for (let i = 0; i < 3; i++) {
        const items = await recognizeOcrPage(pageOf(20), config, config.tuning, new Uint8Array(16), 2, 2, { droppedLowConf: 0 })
        assert.equal(items.length, 20)
      }
      assert.equal(fetched.length, 1, fetched.join(", "))
    })
  })

  it("쪽 제한 시간은 모델 받기를 기다린 시간을 빼고 잰다", async () => {
    const mod = await import("../src/ocr/fetch-gate.js").catch(() => null)
    assert.ok(mod, "fetch-gate 모듈 없음")
    const { ModelFetchGate, withPageTimeout } = mod
    const sel = fetchConfig.handwriting!
    let calls = 0
    const gate = new ModelFetchGate(async () => { calls++; await sleep(2500) })
    // 쪽 일 50ms + 받기 2.5초: 받기를 빼면 제한 1초 안이다
    const page1 = (async () => { await sleep(20); const ok = await gate.ensure(sel); await sleep(30); return ok })()
    assert.equal(await withPageTimeout(page1, 1000, "쪽 타임아웃", gate), true)
    // 다음 쪽은 받기를 다시 하지 않는다
    assert.equal(await withPageTimeout(gate.ensure(sel), 1000, "쪽 타임아웃", gate), true)
    assert.equal(calls, 1)
    // 받기 없이 쪽 일만 1.5초면 제한 시간에 걸린다
    await assert.rejects(withPageTimeout(sleep(1500), 1000, "쪽 타임아웃", gate), /쪽 타임아웃/)
  })

  it("받기가 실패한 모델은 문서 안에서 다시 받지 않는다", async () => {
    const mod = await import("../src/ocr/fetch-gate.js").catch(() => null)
    assert.ok(mod, "fetch-gate 모듈 없음")
    let calls = 0
    const gate = new mod.ModelFetchGate(async () => { calls++; throw new Error("503") })
    assert.equal(await gate.ensure(fetchConfig.handwriting!), false)
    assert.equal(await gate.ensure(fetchConfig.handwriting!), false)
    assert.equal(calls, 1)
  })

  /** 내장 det·rec·사전만 심링크한 캐시(손글씨 rec 없음). 모델이 없으면 null */
  const realBase = () => {
    const real = getOcrModelsDir()
    const files = [OCR_DET_MODEL, OCR_REC_MODEL, OCR_REC_DICT].map(s => join(real, s.filename))
    return files.every(f => existsSync(f)) ? (ppocr: string) => { for (const f of files) symlinkSync(f, join(ppocr, basename(f))) } : null
  }

  it("ocr: true 로 빈 스캔 쪽 2개를 읽어도 손글씨 rec 를 받으러 나가지 않는다 (모델 있을 때만)", { timeout: 60_000 }, async (t) => {
    const setup = realBase()
    if (!setup) { t.skip("OCR 모델 미설치"); return }
    await isolated(setup, async fetched => {
      const r = await parse(scanPdf(2, true), { ocr: true })
      assert.ok(r.success)
      assert.deepEqual(fetched, [])
      assert.ok(!(r.warnings ?? []).some(w => w.code === "OCR_FAILED"), JSON.stringify(r.warnings))
    })
  })

  it("ocr: true 로 확신도 낮은 스캔 쪽 3개를 읽으면 손글씨 rec 받기는 한 번, 쪽 결과는 남는다 (모델 있을 때만)", { timeout: 60_000 }, async (t) => {
    const setup = realBase()
    if (!setup) { t.skip("OCR 모델 미설치"); return }
    const { OcrEngine } = await import("../src/ocr/engine.js")
    const proto = OcrEngine.prototype as unknown as { recognizePage: (...a: unknown[]) => Promise<unknown> }
    const orig = proto.recognizePage
    proto.recognizePage = async (_d: unknown, _w: unknown, _h: unknown, stats?: OcrPageStats) => {
      if (stats) stats.detected = 20
      return Array.from({ length: 20 }, (_, i) => ({ text: "가나다라마바사", x: 100, y: 100 + i * 60, w: 400, h: 40, confidence: 0.5 }))
    }
    try {
      await isolated(setup, async fetched => {
        const r = await parse(scanPdf(3), { ocr: true })
        assert.ok(r.success)
        assert.equal(fetched.length, 1, fetched.join(", "))
        const ws = r.warnings ?? []
        assert.ok(!ws.some(w => w.code === "OCR_FAILED"), JSON.stringify(ws))
        assert.ok(ws.some(w => w.code === "OCR_APPLIED" && /^3개 페이지/.test(w.message)), JSON.stringify(ws))
        assert.match(r.markdown, /가나다라마바사/)
      })
    } finally {
      proto.recognizePage = orig
    }
  })
})

describe("다시 읽기 검출 긴 변 상한 (55차 리뷰 M3)", () => {
  /** 저신뢰로 버린 줄이 많은 쪽(다시 읽기 조건 15줄·15% 넘김)을 내는 가짜 엔진. 부른 검출 긴 변을 적는다 */
  const engine = (seen: number[]) => ({
    async recognizePage(_d: Uint8Array, _w: number, _h: number, stats: { droppedLowConf: number }, tuning: { detLongSide: number }) {
      seen.push(tuning.detLongSide)
      stats.droppedLowConf = 40
      return [{ text: "가", x: 0, y: 0, w: 10, h: 10, confidence: 0.6 }]
    },
  }) as never
  const run = async (side?: number) => {
    const seen: number[] = []
    const config = builtinOcrConfig({ ocr: true, ocrRec: "printed", ...(side ? { ocrDetLongSide: side } : {}) })
    await recognizeOcrPage(engine(seen), config, config.tuning, new Uint8Array(4 * 4 * 4), 4, 4, { droppedLowConf: 0 })
    return seen
  }

  it("ocrDetLongSide 4096 이면 이미 상한이라 다시 읽지 않는다", async () => {
    assert.deepEqual(await run(4096), [4096])
  })

  it("큰 검출은 4096 에서 자른다 (3000 × 5/3 = 5000 → 4096)", async () => {
    assert.deepEqual(await run(3000), [3000, 4096])
  })

  it("기본 960 은 종전대로 1600 으로 다시 읽는다", async () => {
    assert.deepEqual(await run(), [960, 1600])
  })

  it("detInputSize 는 긴 변을 4096 에서 자른다", () => {
    const { dw, dh } = detInputSize(1785, 2526, 6827)
    assert.ok(Math.max(dw, dh) <= 4096, `${dw}×${dh}`)
    assert.deepEqual(detInputSize(1785, 2526, 6827), detInputSize(1785, 2526, 4096))
  })
})
