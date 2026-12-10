/**
 * 55차 리뷰 L2: 모델 받기 실패를 알리는 문장. 받기 실패는 KordocError "모델 받기 실패(사유)" 로, 사용자 문장에 전체 주소를 넣지 않는다.
 * 이미지 입력은 원인이 "문서 처리 중 오류" 로 가려지지 않고, OCR 을 켠 PDF 호출엔 "ocr: true 로 다시" 대신 실패 사유를 싣는다.
 * 받기가 멈추면(받은 바이트 없이 일정 시간) 끊는다. fetch 는 가로챈다(외부 네트워크 없음), 모델 캐시는 새 임시 폴더
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import sharp from "sharp"
import { z } from "zod"
import { parse } from "../src/index.js"
import { ensureModelsIn } from "../src/pdf/formula/models.js"
import { OCR_DET_MODEL } from "../src/ocr/models.js"
import { registerParseTools } from "../src/mcp/tools-parse.js"
import { KordocError } from "../src/utils.js"
import { scanPdf } from "./fixtures/scan-pdf.js"
import { budget } from "./time-budget.js"

type FetchMode = "503" | "reject" | "hang" | "silent-body"
/** fetch 를 가로챈다: 503 응답 · 연결 실패(TypeError fetch failed, 원인 ENOTFOUND) · 응답 없음(신호로 끊으면 실제 fetch 처럼 실패) ·
 *  머리만 오고 몸이 오지 않음 */
function fakeFetch(mode: FetchMode, fetched: string[]): typeof fetch {
  return ((url: string | URL, init?: RequestInit) => {
    fetched.push(String(url))
    if (mode === "reject") return Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }))
    if (mode === "hang") return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }))
    if (mode === "silent-body") return Promise.resolve(new Response(new ReadableStream({ start() {} })))
    return Promise.resolve(new Response("blocked", { status: 503, statusText: "Service Unavailable" }))
  }) as typeof fetch
}

/** 새 임시 폴더(모델 캐시·작업 파일)와 가로챈 fetch 아래에서 돈다 */
async function isolated<T>(mode: FetchMode, run: (dir: string, fetched: string[]) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r55-err-"))
  const prevCache = process.env.KORDOC_MODEL_CACHE, prevFetch = globalThis.fetch
  const fetched: string[] = []
  process.env.KORDOC_MODEL_CACHE = join(dir, "cache")
  globalThis.fetch = fakeFetch(mode, fetched)
  try { return await run(dir, fetched) } finally {
    globalThis.fetch = prevFetch
    if (prevCache === undefined) delete process.env.KORDOC_MODEL_CACHE
    else process.env.KORDOC_MODEL_CACHE = prevCache
    rmSync(dir, { recursive: true, force: true })
  }
}

/** 받기 실패 문장 공통 조건: KordocError, "모델 받기 실패(", 전체 주소·영어 원문 없음 */
function assertDownloadError(e: unknown, why: RegExp): true {
  assert.ok(e instanceof KordocError, String(e))
  assert.match(e.message, /모델 받기 실패\(/)
  assert.match(e.message, why)
  assert.doesNotMatch(e.message, /https?:\/\/|\/resolve\/|fetch failed/)
  return true
}

describe("모델 받기 실패 문장 (55차 리뷰 L2)", () => {
  it("HTTP 오류는 호스트와 상태 코드만 (주소 없음)", async () => {
    await isolated("503", async dir => {
      await assert.rejects(ensureModelsIn(join(dir, "m"), [OCR_DET_MODEL]), e => assertDownloadError(e, /huggingface\.co HTTP 503/))
    })
  })

  it("연결 실패는 영어 원문 대신 '연결 실패'와 원인 코드", async () => {
    await isolated("reject", async dir => {
      await assert.rejects(ensureModelsIn(join(dir, "m"), [OCR_DET_MODEL]), e => assertDownloadError(e, /연결 실패 ENOTFOUND/))
    })
  })

  it("응답이 오지 않거나 몸이 오지 않으면 일정 시간 뒤 끊는다", { timeout: 10_000 }, async () => {
    for (const mode of ["hang", "silent-body"] as const) {
      await isolated(mode, async dir => {
        const t0 = Date.now()
        await assert.rejects(ensureModelsIn(join(dir, "m"), [OCR_DET_MODEL], undefined, { stallMs: 300 }), e => assertDownloadError(e, /응답 없음/))
        assert.ok(Date.now() - t0 < budget(5000))
      })
    }
  })

  it("이미지 입력: 받기 실패 사유가 '문서 처리 중 오류'로 가려지지 않는다", async () => {
    const png = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#fff" } }).png().toBuffer()
    for (const mode of ["503", "reject"] as const) {
      await isolated(mode, async () => {
        const r = await parse(png)
        assert.equal(r.success, false)
        assert.match(r.success ? "" : r.error, /모델 받기 실패\(huggingface\.co (HTTP 503|연결 실패 ENOTFOUND)/)
      })
    }
  })

  it("PDF ocr: true: OCR_FAILED 는 받기 실패 사유, NEEDS_OCR 은 'ocr: true 로 다시' 대신 사유", async () => {
    await isolated("reject", async () => {
      const r = await parse(scanPdf(1), { ocr: true })
      assert.ok(r.success)
      const ws = r.warnings ?? []
      const failed = ws.find(w => w.code === "OCR_FAILED")
      assert.ok(failed, JSON.stringify(ws))
      assert.match(failed.message, /모델 받기 실패\(huggingface\.co 연결 실패/)
      assert.doesNotMatch(failed.message, /fetch failed|https?:\/\//)
      const needs = ws.find(w => w.code === "NEEDS_OCR")
      assert.ok(needs, JSON.stringify(ws))
      assert.doesNotMatch(needs.message, /ocr: true \(CLI --ocr-mode on\) 로 다시/)
      assert.match(needs.message, /모델 받기 실패/)
    })
  })

  it("MCP parse_document: ocr: true 로 부른 이미지 기반 PDF 에 '재시도 가능' 안내를 하지 않는다", async () => {
    let callback: (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }> = async () => ({ content: [] })
    let shape: Record<string, z.ZodTypeAny> = {}
    registerParseTools({ tool(name: string, ...args: any[]) { if (name === "parse_document") { shape = args[1]; callback = args.at(-1) } } } as any)
    await isolated("503", async dir => {
      const pdf = join(dir, "scan.pdf")
      writeFileSync(pdf, Buffer.from(scanPdf(1)))
      const r = await callback(z.object(shape).parse({ file_path: pdf, ocr: true }))
      const text = r.content.map(c => c.text).join("\n")
      assert.doesNotMatch(text, /ocr: true 로 재시도|ocr: true \(CLI --ocr-mode on\) 로 다시/, text.slice(0, 400))
      assert.match(text, /모델 받기 실패\(huggingface\.co HTTP 503/)
    })
  })
})
