/**
 * HWPX → HWP 5.0 (바이너리). kordoc 은 HWPX 를 만들고, HWP 로 저장할 때만 rhwp(@rhwp/core WASM)로 옮긴다.
 * @rhwp/core 는 optional peer dep(풀면 32MB) — 없으면 KordocError(조치 안내).
 *
 * rhwp 변환은 동기 wasm 이라 도는 동안 이벤트 루프를 막는다. 큰 문서에서 초선형이라(원고 6만 자 17.8초, 12만 자 200초 넘음)
 * 서버(MCP)가 통째로 멈추고 시간 상한 타이머도 못 돌았다. `worker: true` 면 worker 스레드에서 돌리고, 시간 상한·취소 신호에
 * 스레드를 끝낸다(MCP·CLI 경로). 라이브러리 기본은 종전처럼 같은 스레드다
 */

import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { KordocError } from "../utils.js"

interface RhwpExport { contentLoss(): string; takeBytes(): Uint8Array; free(): void }
interface RhwpDocument { exportHwpWithReport(): RhwpExport; free(): void }
interface Rhwp {
  default(input: { module_or_path: Uint8Array }): Promise<unknown>
  HwpDocument: new (data: Uint8Array) => RhwpDocument
}

export interface HwpxToHwpOptions {
  /** HWP 로 옮기며 빠진 내용(rhwp 손실 보고)을 여기에 더한다 */
  warnings?: string[]
  /** worker 스레드에서 옮긴다(이벤트 루프를 막지 않는다). 기본 false: 같은 스레드 */
  worker?: boolean
  /** worker 시간 상한(밀리초). 넘으면 스레드를 끝내고 KordocError */
  timeoutMs?: number
  /** worker 를 끝낼 취소 신호(MCP 요청 취소·도구 시간 상한) */
  signal?: AbortSignal
}

const LOSS_LABEL: Record<string, string> = {
  binaryContentEmptied: "첨부 내용 비움",
  controlOmitted: "개체 빠짐",
  metadataReduced: "속성 줄어듦",
}

const MISSING = "HWP 저장에는 @rhwp/core 가 필요합니다 (npm install @rhwp/core). HWPX 는 없이 됩니다"

let loading: Promise<Rhwp> | null = null

function loadRhwp(): Promise<Rhwp> {
  loading ??= (async () => {
    let rhwp: Rhwp
    try {
      rhwp = (await import("@rhwp/core")) as unknown as Rhwp
    } catch {
      throw new KordocError(MISSING)
    }
    // wasm 은 패키지 안 파일을 넘긴다 — 넘기지 않으면 fetch 로 찾는다
    await rhwp.default({ module_or_path: await readFile(createRequire(import.meta.url).resolve("@rhwp/core/rhwp_bg.wasm")) })
    return rhwp
  })()
  loading.catch(() => { loading = null })
  return loading
}

/** worker 에 넘길 rhwp 모듈 주소와 한 번 컴파일한 wasm(스레드마다 다시 컴파일하지 않는다) */
let workerAssets: Promise<{ url: string; module: WebAssembly.Module }> | null = null

function loadWorkerAssets(): Promise<{ url: string; module: WebAssembly.Module }> {
  workerAssets ??= (async () => {
    const req = createRequire(import.meta.url)
    let entry: string, wasmPath: string
    try {
      entry = req.resolve("@rhwp/core")
      wasmPath = req.resolve("@rhwp/core/rhwp_bg.wasm")
    } catch {
      throw new KordocError(MISSING)
    }
    return { url: pathToFileURL(entry).href, module: await WebAssembly.compile(new Uint8Array(await readFile(wasmPath))) }
  })()
  workerAssets.catch(() => { workerAssets = null })
  return workerAssets
}

/** worker 스레드 본문(eval, CommonJS): rhwp 를 열어 한 문서를 옮기고 바이트와 손실 보고를 돌려준다 */
const WORKER_SRC = `
const { parentPort, workerData } = require("node:worker_threads")
;(async () => {
  try {
    const rhwp = await import(workerData.url)
    await rhwp.default({ module_or_path: workerData.module })
    const doc = new rhwp.HwpDocument(workerData.hwpx)
    try {
      const out = doc.exportHwpWithReport()
      try {
        const loss = out.contentLoss()
        parentPort.postMessage({ loss, bytes: out.takeBytes() })
      } finally { out.free() }
    } finally { doc.free() }
  } catch (e) {
    parentPort.postMessage({ error: String((e && e.message) || e) })
  }
})()
`

async function convertInWorker(hwpx: Uint8Array, options: HwpxToHwpOptions): Promise<{ loss: string; bytes: Uint8Array }> {
  const { url, module } = await loadWorkerAssets()
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new KordocError("HWP 변환을 멈췄습니다 (요청 취소)"))
    const worker = new Worker(WORKER_SRC, { eval: true, workerData: { url, module, hwpx } })
    let done = false
    let timer: NodeJS.Timeout | undefined
    const finish = (settle: () => void): void => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      options.signal?.removeEventListener("abort", onAbort)
      void worker.terminate()
      settle()
    }
    const onAbort = (): void => finish(() => reject(new KordocError("HWP 변환을 멈췄습니다 (요청 취소)")))
    if (options.timeoutMs) {
      const s = Math.round(options.timeoutMs / 1000)
      timer = setTimeout(() => finish(() => reject(new KordocError(`HWP 변환이 시간 상한(${s}초)을 넘어 멈췄습니다. 문서를 나눠 저장하거나 HWPX 로 저장하세요`))), options.timeoutMs)
    }
    options.signal?.addEventListener("abort", onAbort, { once: true })
    worker.once("message", (m: { error?: string; loss?: string; bytes?: Uint8Array }) =>
      finish(() => (m.error !== undefined ? reject(new Error(m.error)) : resolve({ loss: m.loss!, bytes: m.bytes! }))))
    worker.once("error", (e) => finish(() => reject(e)))
    worker.once("exit", (code) => finish(() => reject(new KordocError(`HWP 변환 스레드가 결과 없이 끝났습니다 (코드 ${code})`))))
  })
}

function pushLosses(lossJson: string, options?: HwpxToHwpOptions): void {
  const losses = (JSON.parse(lossJson) as { losses?: { code?: string; subject?: string }[] }).losses ?? []
  if (losses.length && options?.warnings) {
    const kinds = [...new Set(losses.map((l) => `${LOSS_LABEL[l.code ?? ""] ?? l.code}${l.subject ? `(${l.subject})` : ""}`))]
    options.warnings.push(`HWP 로 옮기며 빠진 내용 ${losses.length}건: ${kinds.join(", ")}`)
  }
}

export async function hwpxToHwp(hwpx: Uint8Array | ArrayBuffer, options?: HwpxToHwpOptions): Promise<Uint8Array> {
  const data = hwpx instanceof Uint8Array ? hwpx : new Uint8Array(hwpx)
  if (options?.worker) {
    const { loss, bytes } = await convertInWorker(data, options)
    pushLosses(loss, options)
    return bytes
  }
  const { HwpDocument } = await loadRhwp()
  const doc = new HwpDocument(data)
  try {
    const out = doc.exportHwpWithReport()
    try {
      pushLosses(out.contentLoss(), options)
      return out.takeBytes()
    } finally {
      out.free()
    }
  } finally {
    doc.free()
  }
}
