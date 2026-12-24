/**
 * 모델 계산을 부르는 스레드 밖으로 나눈다.
 *
 * onnxruntime-node 의 run 은 부른 스레드를 막고, 한 줄을 스레드 열 개로 쪼개 읽으면 두 배 빨라지는 대신 CPU 를 1.4배 쓴다(M1 Max).
 * 워커마다 계산 스레드 하나로 줄을 통째로 읽으면 CPU 총량이 줄고 여러 줄이 함께 끝난다. 워커를 못 만드는 환경은 부르는 쪽이 제 스레드에서 읽는다.
 *
 * 맥(arm64)은 줄이 많이 쌓이면 GPU(WebGPU)로 넘긴다: CPU 를 열다섯 배 덜 쓴다. onnxruntime 문서가 아직 실험 단계라고 적은 실행기라 딴 프로세스에서
 * 돌린다. 거기서 죽어도 CPU 로 이어 읽고, Metal 을 두 스레드가 함께 써서 프로세스가 죽는 일(실측)도 부르는 쪽에 번지지 않는다.
 * GPU 확률은 CPU 와 끝자리가 다르다. 읽기가 그 차로 갈릴 수 있는 줄은 부르는 쪽이 CPU 로 다시 읽는다(steps.close, engine readCrop)
 */

import { type ChildProcess, spawn } from "node:child_process"
import { createRequire } from "node:module"
import { availableParallelism } from "node:os"
import { basename } from "node:path"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { REC_HEIGHT, fillRecInput } from "./crop.js"
import { type Steps, topSteps } from "./engine-decode.js"
import { NO_SPINNING, ortProvidersSetting, ortThreads } from "./runtime-env.js"

/** 모델 하나 — source 는 캐시 파일 경로 또는 SHA-256 을 대조한 바이트, key 가 같으면 같은 모델이다. softmax: 출력이 확률이다 */
export interface ModelRef { key: string; source: string | Uint8Array; softmax: boolean }

/** 읽을 줄 그림(RGB, 높이 REC_HEIGHT) — width 까지 오른쪽을 0 으로 채워 읽는다. full: 시점마다 모든 글자의 확률을 받는다 */
export interface LineInput { rgb: Uint8Array; w: number; width: number; full?: boolean }

/** 줄 하나를 계산한 것. approx: GPU 로 계산해 CPU 와 끝자리가 다를 수 있다 */
export interface LineOutput { T: number; C: number; steps?: Steps; data?: Float32Array; approx?: true }

interface Job { model: ModelRef; line: LineInput; exact: boolean; resolve: (out: LineOutput) => void; reject: (e: Error) => void }
interface Runner { gpu: boolean; jobs: Map<number, Job>; sent: Set<string>; post: (m: object) => void; hold: (busy: boolean) => void; stop: () => void }

/** 폭이 같은 줄들을 한 번에 읽는다 (CommonJS 글로 워커·GPU 프로세스·이 스레드가 함께 쓴다) */
const READ_SRC = `
const fill = ${fillRecInput}, top = ${topSteps}, sessions = new Map()
async function read(ort, options, jobs) {
  const { key, source, softmax, width } = jobs[0], size = 3 * ${REC_HEIGHT} * width, x = new Float32Array(size * jobs.length)
  if (!sessions.has(key)) sessions.set(key, ort.InferenceSession.create(source, options))
  const s = await sessions.get(key)
  jobs.forEach((j, i) => fill(j.rgb, j.w, width, x.subarray(i * size, (i + 1) * size)))
  const { data, dims: [, T, C] } = (await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", x, [jobs.length, 3, ${REC_HEIGHT}, width]) }))[s.outputNames[0]]
  return jobs.map(({ id, full }, i) => full ? { id, T, C, data: data.slice(i * T * C, (i + 1) * T * C) } : { id, T, C, steps: top(data, i * T * C, T, C, softmax) })
}`

/** 워커 본문. busy[0] 은 네이티브 코드를 도는 워커 수, busy[1] 은 프로세스가 끝나는 중이라는 표시다(아래 exit) */
const WORKER_SRC = `
const { parentPort, workerData: { url, options, busy } } = require("node:worker_threads")
${READ_SRC}
parentPort.on("message", async job => {
  let out = []
  Atomics.add(busy, 0, 1)
  try {
    if (!Atomics.load(busy, 1)) out = await read(await import(url), options, [job])
  } catch (e) {
    out = [{ id: job.id, error: String((e && e.message) || e) }]
  }
  // 답을 보내면 부모가 바로 워커를 닫을 수 있다. 표시를 먼저 내린다
  Atomics.sub(busy, 0, 1)
  Atomics.notify(busy, 0)
  for (const r of out) parentPort.postMessage(r)
})`

/** GPU 프로세스 본문. 기다리는 줄 가운데 폭이 같은 것을 GPU_BATCH 줄까지 묶어 읽는다. 부모가 끝나면 따라 끝난다 */
const GPU_BATCH = 8
const GPU_SRC = `
${READ_SRC}
const waiting = []; let running = false
process.on("disconnect", () => process.exit(0))
process.on("message", async job => {
  waiting.push(job)
  if (running) return
  running = true
  await null
  while (waiting.length) {
    const same = waiting.filter(j => j.width === waiting[0].width && j.key === waiting[0].key).slice(0, ${GPU_BATCH})
    for (const j of same) waiting.splice(waiting.indexOf(j), 1)
    try {
      for (const r of await read(await import(process.argv[1]), JSON.parse(process.argv[2]), same)) process.send(r)
    } catch (e) {
      for (const { id } of same) process.send({ id, error: String((e && e.message) || e) })
    }
    await new Promise(setImmediate)
  }
  running = false
})`

/** 할 일이 없으면 워커를 닫을 때까지(ms): 워커마다 모델을 따로 올려 70MB 안팎을 쓴다 */
const IDLE_MS = 15_000
/** 읽었거나 기다리는 줄이 이만큼 되면 GPU 를 연다. 여는 데 1초 안팎이라 한두 쪽에는 손해다 */
const GPU_AFTER = 48
/** GPU 로 읽은 줄 이만큼마다 한 줄을 CPU 로도 읽어 견준다. 처음 한 줄도 견준다 */
const GPU_AUDIT = 64
/** 견준 두 읽기에서 시점 확률이 이만큼 넘게 다르면 GPU 를 믿지 않는다 (실제 줄 3,575개의 최대 차 0.0028) */
const GPU_TOLERANCE = 0.01

const agree = (a: Steps, b: Steps): boolean => a.best.length === b.best.length && a.best.every((c, t) => c === b.best[t] && Math.abs(a.p[t] - b.p[t]) <= GPU_TOLERANCE)

class OrtPool {
  private readonly busy = new Int32Array(new SharedArrayBuffer(8))
  private readonly runners = new Set<Runner>()
  private readonly queue: Job[] = []
  private readonly size = ortThreads() ?? Math.max(1, Math.min(8, Math.floor(availableParallelism() * 0.8)))
  /** off: 쓰지 않는다 · wait: 줄이 쌓이면 연다 · check: 첫 줄을 CPU 와 견주는 중 · on */
  private gpu: "off" | "wait" | "check" | "on"
  private served = 0
  private byGpu = 0
  private nextId = 0
  private idle?: NodeJS.Timeout

  constructor(private readonly url: string, gpu: boolean) {
    this.gpu = gpu ? "wait" : "off"
    // 계산 도중 워커 환경을 헐면 네이티브 예외로 프로세스가 죽는다(rc 134). 끝나기 직전에 도는 줄(길어야 수백 ms)을 기다린다
    process.once("exit", () => {
      Atomics.store(this.busy, 1, 1)
      for (let left = 40; left > 0; left--) {
        const n = Atomics.load(this.busy, 0)
        if (n <= 0) return
        Atomics.wait(this.busy, 0, n, 100)
      }
    })
  }

  /** 줄 하나를 계산한다. exact: CPU 로 읽는다 */
  read(model: ModelRef, line: LineInput, exact: boolean): Promise<LineOutput> {
    return new Promise((resolve, reject) => {
      this.queue.push({ model, line, exact: exact || line.full === true || !model.softmax, resolve, reject })
      this.pump()
    })
  }

  private pump(): void {
    clearTimeout(this.idle)
    const sample = this.gpu === "wait" && this.served + this.queue.length >= GPU_AFTER && this.queue.find(j => !j.exact)
    if (sample) this.openGpu(sample)
    for (const r of [...this.runners].sort((a, b) => Number(b.gpu) - Number(a.gpu) || a.jobs.size - b.jobs.size)) this.feed(r)
    const cpus = () => [...this.runners].filter(r => !r.gpu)
    // GPU 가 맡으면 정확한 값을 읽을 CPU 워커 하나만 남긴다
    if (this.gpu === "on") for (const r of cpus().filter(r => !r.jobs.size).slice(1)) this.shut(r)
    try {
      while (cpus().length < this.size && this.queue.some(j => this.takes(false, j))) this.feed(this.openCpu())
    } catch (e) {
      for (const j of this.queue.splice(0)) j.reject(e as Error)
    }
    if (![...this.runners].some(r => r.jobs.size)) this.idle = setTimeout(() => this.close(), IDLE_MS).unref()
  }

  /** GPU 가 켜져 있으면 줄은 GPU 가 읽고 CPU 는 정확한 값이 필요한 줄만 읽는다 */
  private takes(gpu: boolean, j: Job): boolean {
    return gpu ? this.gpu === "on" && !j.exact : this.gpu !== "on" || j.exact
  }

  /** 줄이 넉넉하면 더 맡겨 둔다. 부르는 스레드가 다른 일을 하는 동안 워커가 놀지 않는다 */
  private feed(r: Runner): void {
    const depth = r.gpu ? GPU_BATCH * 4 : this.queue.length > this.size ? 2 : 1
    while (r.jobs.size < depth) {
      const k = this.queue.findIndex(j => this.takes(r.gpu, j))
      if (k < 0) return
      const job = this.queue.splice(k, 1)[0]
      this.send(r, r.gpu && ++this.byGpu % GPU_AUDIT === 0 ? this.audited(job) : job)
    }
  }

  private send(r: Runner, job: Job): void {
    const id = this.nextId++
    if (!r.jobs.size) r.hold(true)
    r.jobs.set(id, job)
    // 모델은 처음 한 번만 보낸다 (로컬 모델은 십수 MB 바이트다)
    const { source, ...model } = job.model
    r.post({ id, ...model, ...job.line, ...(r.sent.has(model.key) ? {} : { source }) })
    r.sent.add(model.key)
  }

  private openCpu(): Runner {
    const options = { graphOptimizationLevel: "all", logSeverityLevel: 3, executionProviders: ["cpu"], intraOpNumThreads: 1, extra: NO_SPINNING }
    const worker = new Worker(WORKER_SRC, { eval: true, execArgv: [], workerData: { url: this.url, options, busy: this.busy } })
    return this.wire(worker, { gpu: false, post: m => worker.postMessage(m), hold: on => on ? worker.ref() : worker.unref(), stop: () => void worker.terminate() })
  }

  /** GPU 프로세스를 열고 기다리던 줄 하나를 CPU 와 함께 읽어 견준다. 값이 맞을 때만 GPU 로 넘긴다 */
  private openGpu(sample: Job): void {
    this.gpu = "check"
    const options = { graphOptimizationLevel: "all", logSeverityLevel: 3, executionProviders: ["webgpu"], intraOpNumThreads: 1, extra: NO_SPINNING }
    let child: ChildProcess
    try {
      child = spawn(process.execPath, ["-e", GPU_SRC, this.url, JSON.stringify(options)], { stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced", env: { ...process.env, NODE_OPTIONS: "" } })
    } catch { return this.dropGpu() } // 프로세스를 못 만드는 환경(권한 제한)
    const r = this.wire(child, { gpu: true, post: m => void child.send(m), hold: on => { for (const h of [child, child.channel]) on ? h?.ref() : h?.unref() }, stop: () => void child.kill() })
    // 견줌에서 떨어지거나 죽으면 audited 와 wire 가 GPU 를 끈다. 그 줄은 어느 쪽이든 CPU 가 읽은 값을 받는다
    const { resolve } = sample
    this.send(r, this.audited({ ...sample, resolve: () => { if (this.gpu === "check") this.gpu = "on"; this.pump() }, reject: () => {} }, new Promise(ok => { sample.resolve = out => { ok(out); resolve(out) } })))
  }

  /** GPU 로 읽은 것을 CPU 로도 읽어 견주고, CPU 값을 낸다. 어긋나면 GPU 를 끈다 */
  private audited(job: Job, cpu?: Promise<LineOutput>): Job {
    cpu ??= new Promise((resolve, reject) => { this.queue.push({ ...job, exact: true, resolve, reject }) })
    const settle = (steps?: Steps) => cpu.then(out => { if (!steps || !agree(out.steps!, steps)) this.dropGpu(); job.resolve(out) }).catch(job.reject)
    return { ...job, resolve: out => void settle(out.steps), reject: () => void settle() }
  }

  /** GPU 를 그만 쓴다. 맡겼던 줄은 CPU 가 읽는다 */
  private dropGpu(): void {
    this.gpu = "off"
    for (const r of [...this.runners]) if (r.gpu) { this.shut(r); this.queue.unshift(...r.jobs.values()) }
    this.pump()
  }

  private wire(w: Worker | ChildProcess, how: Omit<Runner, "jobs" | "sent">): Runner {
    const r: Runner = { ...how, jobs: new Map(), sent: new Set() }
    this.runners.add(r)
    w.on("message", ({ id, error, ...out }: LineOutput & { id: number; error?: string }) => {
      const job = r.jobs.get(id)
      if (!job || !this.runners.has(r)) return
      if (r.gpu && error !== undefined) return this.dropGpu()
      r.jobs.delete(id)
      if (!r.jobs.size) r.hold(false)
      this.served++
      if (error === undefined) job.resolve(r.gpu ? { ...out, approx: true } : out)
      else job.reject(new Error(error))
      this.pump()
    })
    const lost = (e: Error) => {
      if (!this.runners.has(r)) return
      if (r.gpu) return this.dropGpu()
      this.runners.delete(r)
      for (const job of r.jobs.values()) job.reject(e)
      this.pump()
    }
    // 띄우지 못한 프로세스는 오류를 두 번 낸다(ENOENT, 이어 보낸 줄의 EPIPE)
    w.on("error", lost)
    w.on("exit", (code: number | null) => lost(new Error(`모델 계산 워커가 끝났습니다 (코드 ${code})`)))
    return r
  }

  private shut(r: Runner): void {
    this.runners.delete(r)
    r.stop()
  }

  private close(): void {
    for (const r of [...this.runners]) this.shut(r)
    if (this.gpu !== "off") this.gpu = "wait"
    this.served = 0
  }
}

let pool: OrtPool | null | undefined

/** 프로세스에서 함께 쓰는 풀. EP 를 `cpu` 로 지정하면 GPU 없이 돌고, 다른 EP 를 지정하면 null 이라 부르는 쪽이 제 세션으로 읽는다 */
export function ortPool(): OrtPool | null {
  if (pool !== undefined) return pool
  const eps = ortProvidersSetting()?.toLowerCase()
  const gpu = !eps && process.platform === "darwin" && process.arch === "arm64" && basename(process.execPath) === "node"
  return pool = eps && eps !== "cpu" ? null : new OrtPool(pathToFileURL(createRequire(import.meta.url).resolve("onnxruntime-node")).href, gpu)
}

/** 워커를 못 쓰는 환경(권한 제한·번들)에서는 풀을 접고 까닭을 한 번 알린다. 뒤로는 부르는 쪽 스레드가 읽어 결과는 같고 느리다 */
export function giveUpOrtPool(e: unknown): void {
  if (pool === null) return
  pool = null
  process.stderr.write(`[kordoc-ocr] 모델 계산 워커를 쓸 수 없어 한 스레드로 읽습니다: ${(e as Error).message}\n`)
}
