/**
 * 차트 그림용 rhwp 조판(chart-images.ts). rhwp 는 동기 wasm 이라 큰 문서를 조판하는 동안 이벤트 루프를 막고 시간 상한 타이머도 돌지 못한다.
 * 그래서 worker 스레드(HWP 저장 to-hwp.ts 와 같은 rhwp 자산)에서 돌리고, 문서 크기에 맞춘 시간 상한·JS 힙 상한(resourceLimits)·
 * wasm 메모리 상한을 넘거나 취소 신호가 오면 스레드를 끝낸다. 부르는 쪽은 ChartLayoutStopped 를 받아 차트 그림만 접고 본문은 그대로 낸다.
 * worker 스레드를 만들 수 없는 환경(worker_threads 를 비운 번들 등)에서는 같은 스레드에서 돌고, 그때는 시간 상한이 없다
 */
import type { ChartLayoutBatch } from "./chart-batch.js"
import { loadRhwp, loadRhwpWorkerAssets, type RhwpWorkerAssets } from "../hwpx/rhwp.js"

/** 쪽 조판 자료(레이어 트리·컨트롤 배치) JSON 글자 상한. 넘는 쪽은 차트를 찾지 않는다 */
export const MAX_LAYER_CHARS = 16 * 1024 * 1024
/** worker 의 wasm 메모리 상한 */
const MAX_WASM_BYTES = 1536 * 1024 * 1024
/** worker 의 JS 힙(레이어 트리 글) 상한 */
const MAX_OLD_GENERATION_MB = 512

/** 시간 상한: 30초 + 입력 1MB 마다 10초, 많아야 5분 (코퍼스 HWP·HWPX 4,165개 중 가장 오래 걸린 문서가 3초) */
export function chartLayoutTimeoutMs(inputBytes: number): number {
  return Math.min(300_000, 30_000 + Math.ceil(inputBytes / 1_048_576) * 10_000)
}

/** 시간·메모리 상한이나 취소로 조판을 멈췄다 (reason 은 경고 문구에 쓴다) */
export class ChartLayoutStopped extends Error {
  constructor(readonly reason: string) { super(reason) }
}

/** 시험용: rhwp 자산 바꾸기(가짜 조판), 시간 상한, worker 끄기, 연 문서 수 */
export const chartLayoutTesting: { assets?: RhwpWorkerAssets; timeoutMs?: number; noWorker?: boolean; opened: number } = { opened: 0 }

export interface ChartLayoutDoc {
  pageCount(): Promise<number>
  pageInfo(index: number): Promise<string>
  /** 쪽 컨트롤 배치 JSON(OLE 컨트롤만 남긴다). 상한을 넘으면 null */
  oleControls(index: number): Promise<string | null>
  /** 쪽 레이어 트리의 차트 rawSvg 연산. 상한을 넘으면 null */
  chartOperations(index: number): Promise<unknown[] | null>
  free(): Promise<void>
}

export interface ChartLayoutEngine {
  open(input: Uint8Array, password?: string): Promise<ChartLayoutDoc>
  close(): void
}

// 아래 두 함수는 worker 본문에 글로 옮겨 넣는다(toString): 바깥 이름을 쓰지 않는다

/** 레이어 트리 JSON → 차트 표지가 든 rawSvg 연산 (원래 차례대로). 상한을 넘으면 null */
function chartOperationsOf(json: string, maxChars: number): unknown[] | null {
  if (json.length > maxChars) return null
  const tree = JSON.parse(json) as { root?: unknown }
  if (!tree || typeof tree.root !== "object" || tree.root === null) throw new Error("Invalid layer tree")
  const marker = /hwp-(?:ooxml|ole)-chart|data-ole-chart-presentation/
  const out: unknown[] = []
  const stack: unknown[] = [tree.root]
  while (stack.length > 0) {
    const layer = stack.pop() as { ops?: unknown; children?: unknown; child?: unknown } | null
    if (!layer || typeof layer !== "object") continue
    if (Array.isArray(layer.ops)) {
      for (const op of layer.ops as Array<{ type?: unknown; svg?: unknown } | null>) {
        if (op && typeof op === "object" && op.type === "rawSvg" && typeof op.svg === "string" && marker.test(op.svg)) out.push(op)
      }
    }
    if (Array.isArray(layer.children)) for (let i = layer.children.length - 1; i >= 0; i--) stack.push(layer.children[i])
    if ("child" in layer) stack.push(layer.child)
  }
  return out
}

/** 컨트롤 배치 JSON → OLE 컨트롤만 남긴 JSON. 꼴이 다르면 그대로 둔다(부르는 쪽 검사가 거른다) */
function oleControlsOf(json: string, maxChars: number): string | null {
  if (json.length > maxChars) return null
  let layout: { controls?: unknown }
  try { layout = JSON.parse(json) } catch { return json }
  if (!layout || !Array.isArray(layout.controls)) return json
  return JSON.stringify({ ...layout, controls: layout.controls.filter(c => c && typeof c === "object" && (c as { type?: unknown }).type === "ole") })
}

interface RhwpDocLike {
  pageCount(): number
  getPageInfo(index: number): string
  getPageControlLayout(index: number): string
  getPageLayerTreeWithProfile(index: number, profile: string, omitImages?: boolean, omitFonts?: boolean): string
  free(): void
}

/** 같은 스레드 조판 (worker 를 못 쓸 때) */
function sameThreadEngine(rhwp: NonNullable<Awaited<ReturnType<typeof loadRhwp>>>): ChartLayoutEngine {
  return {
    async open(input, password) {
      chartLayoutTesting.opened++
      const doc: RhwpDocLike = password ? rhwp.HwpDocument.openWithPassword(input, password) : new rhwp.HwpDocument(input)
      return {
        pageCount: async () => doc.pageCount(),
        pageInfo: async index => doc.getPageInfo(index),
        oleControls: async index => oleControlsOf(doc.getPageControlLayout(index), MAX_LAYER_CHARS),
        chartOperations: async index => chartOperationsOf(doc.getPageLayerTreeWithProfile(index, "screen", true, true), MAX_LAYER_CHARS),
        free: async () => doc.free(),
      }
    },
    close() {},
  }
}

/** worker 본문(eval, CommonJS): rhwp 를 열고 문서 핸들별 요청에 답한다. 요청마다 wasm 메모리를 본다 */
const WORKER_SRC = `
const { parentPort, workerData } = require("node:worker_threads")
const chartOperationsOf = (${chartOperationsOf.toString()})
const oleControlsOf = (${oleControlsOf.toString()})
;(async () => {
  let rhwp, memory
  try {
    rhwp = await import(workerData.url)
    const exports = await rhwp.default({ module_or_path: workerData.module })
    memory = exports && exports.memory
  } catch (e) {
    parentPort.postMessage({ fatal: String((e && e.message) || e) })
    return
  }
  const docs = new Map()
  let next = 1
  parentPort.on("message", m => {
    try {
      let value
      if (m.op === "open") {
        docs.set(next, m.password ? rhwp.HwpDocument.openWithPassword(m.bytes, m.password) : new rhwp.HwpDocument(m.bytes))
        value = next++
      } else {
        const doc = docs.get(m.doc)
        if (!doc) throw new Error("closed document")
        if (m.op === "pageCount") value = doc.pageCount()
        else if (m.op === "pageInfo") value = doc.getPageInfo(m.index)
        else if (m.op === "oleControls") value = oleControlsOf(doc.getPageControlLayout(m.index), workerData.maxChars)
        else if (m.op === "chartOperations") value = chartOperationsOf(doc.getPageLayerTreeWithProfile(m.index, "screen", true, true), workerData.maxChars)
        else if (m.op === "free") { docs.delete(m.doc); doc.free() }
      }
      if (memory && memory.buffer && memory.buffer.byteLength > workerData.maxWasmBytes) parentPort.postMessage({ id: m.id, memory: true })
      else parentPort.postMessage({ id: m.id, value })
    } catch (e) {
      parentPort.postMessage({ id: m.id, error: String((e && e.message) || e) })
    }
  })
  parentPort.postMessage({ ready: true })
})()
`

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

/** worker 조판. 만들지 못하면(worker_threads 가 없거나 스레드가 뜨지 못함) null */
async function workerEngine(assets: RhwpWorkerAssets, timeoutMs: number, signal?: AbortSignal, batch?: ChartLayoutBatch): Promise<ChartLayoutEngine | null> {
  const threads = await import("node:worker_threads").catch(() => null)
  if (!threads?.Worker || chartLayoutTesting.noWorker) return null
  const idle = batch?.take()
  let worker: InstanceType<typeof threads.Worker>
  try {
    worker = idle ?? new threads.Worker(WORKER_SRC, {
      eval: true,
      workerData: { url: assets.url, module: assets.module, maxChars: MAX_LAYER_CHARS, maxWasmBytes: MAX_WASM_BYTES },
      resourceLimits: { maxOldGenerationSizeMb: MAX_OLD_GENERATION_MB },
    })
  } catch {
    return null
  }
  const pending = new Map<number, Pending>()
  let nextId = 1
  let failed = false
  let openDocs = 0
  let stopped: ChartLayoutStopped | undefined
  const clearDeadline = (): void => {
    clearTimeout(timer)
    signal?.removeEventListener("abort", onAbort)
  }
  const stop = (error: ChartLayoutStopped): void => {
    if (stopped) return
    stopped = error
    clearDeadline()
    void worker.terminate()
    for (const { reject } of pending.values()) reject(error)
    pending.clear()
  }
  const seconds = Math.max(1, Math.round(timeoutMs / 1000))
  const timer = setTimeout(() => stop(new ChartLayoutStopped(`차트 조판이 시간 상한(${seconds}초)을 넘어`)), timeoutMs)
  const onAbort = (): void => stop(new ChartLayoutStopped("요청이 취소되어"))
  if (signal?.aborted) onAbort()
  else signal?.addEventListener("abort", onAbort, { once: true })

  // 스레드가 뜨기를 기다린다: 뜨지 못하면 같은 스레드로 돌린다(시간 상한 때문에 뜨는 데 걸린 시간도 상한에 든다)
  const ready = idle || await new Promise<boolean>(resolve => {
    const finish = (ok: boolean) => {
      worker.off("message", onMessage)
      worker.off("error", onError)
      worker.off("exit", onError)
      resolve(ok)
    }
    const onMessage = (m: { ready?: boolean }) => finish(!!m.ready)
    const onError = () => finish(false)
    worker.once("message", onMessage)
    worker.once("error", onError)
    worker.once("exit", onError)
  })
  if (stopped) throw stopped
  if (!ready) {
    clearDeadline()
    void worker.terminate()
    return null
  }
  const onMessage = (m: { id?: number; value?: unknown; error?: string; memory?: boolean }) => {
    const call = m.id !== undefined ? pending.get(m.id) : undefined
    if (!call) return
    pending.delete(m.id!)
    if (m.memory) {
      const error = new ChartLayoutStopped(`차트 조판이 메모리 상한(${MAX_WASM_BYTES / 1048576}MB)을 넘어`)
      stop(error)
      call.reject(error)
    } else if (m.error !== undefined) {
      failed = true
      call.reject(new Error(m.error))
    } else call.resolve(m.value)
  }
  const onError = (e: Error & { code?: string }) => stop(new ChartLayoutStopped(e.code === "ERR_WORKER_OUT_OF_MEMORY"
    ? `차트 조판이 메모리 상한(${MAX_OLD_GENERATION_MB}MB)을 넘어` : "차트 조판 스레드가 멈춰"))
  const onExit = () => stop(new ChartLayoutStopped("차트 조판 스레드가 끝나"))
  worker.on("message", onMessage)
  worker.on("error", onError)
  worker.on("exit", onExit)

  const call = <T>(message: Record<string, unknown>, transfer?: ArrayBuffer[]): Promise<T> => {
    if (stopped) return Promise.reject(stopped)
    const id = nextId++
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      worker.postMessage({ ...message, id }, transfer ?? [])
    })
  }
  return {
    async open(input, password) {
      chartLayoutTesting.opened++
      const bytes = new Uint8Array(input) // 사본을 넘긴다(부르는 쪽 버퍼를 떼어 가지 않는다)
      openDocs++
      const doc = await call<number>({ op: "open", bytes, password }, [bytes.buffer])
      return {
        pageCount: () => call<number>({ op: "pageCount", doc }),
        pageInfo: index => call<string>({ op: "pageInfo", doc, index }),
        oleControls: index => call<string | null>({ op: "oleControls", doc, index }),
        chartOperations: index => call<unknown[] | null>({ op: "chartOperations", doc, index }),
        free: () => call<void>({ op: "free", doc }).then(() => { openDocs-- }, () => undefined),
      }
    },
    close() {
      if (stopped) return
      const closed = new ChartLayoutStopped("차트 조판을 마쳐")
      if (!batch || failed || openDocs || pending.size) return stop(closed)
      stopped = closed
      clearDeadline()
      worker.off("message", onMessage)
      worker.off("error", onError)
      worker.off("exit", onExit)
      batch.release(worker)
    },
  }
}

/** 조판 엔진: worker 를 먼저, 못 쓰면 같은 스레드. @rhwp/core 가 없으면 null */
export async function openChartLayout(inputBytes: number, signal?: AbortSignal, batch?: ChartLayoutBatch): Promise<ChartLayoutEngine | null> {
  const assets = chartLayoutTesting.assets ?? await loadRhwpWorkerAssets().catch(() => null)
  if (assets) {
    const engine = await workerEngine(assets, chartLayoutTesting.timeoutMs ?? chartLayoutTimeoutMs(inputBytes), signal, batch)
    if (engine) return engine
  }
  const rhwp = await loadRhwp().catch(() => null)
  return rhwp ? sameThreadEngine(rhwp) : null
}
