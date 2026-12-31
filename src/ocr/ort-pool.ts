/**
 * 모델 계산을 부르는 스레드 밖으로 나눈다.
 *
 * onnxruntime-node 의 run 은 부른 스레드를 막고, 한 줄을 스레드 열 개로 쪼개 읽으면 두 배 빨라지는 대신 CPU 를 1.4배 쓴다(M1 Max).
 * 워커마다 계산 스레드 하나로 줄을 통째로 읽으면 CPU 총량이 줄고 여러 줄이 함께 끝난다. 워커를 못 만드는 환경은 부르는 쪽이 제 스레드에서 읽는다.
 *
 * 맥(arm64)은 줄이 많이 쌓이면 GPU(WebGPU)로 넘긴다: CPU 를 열다섯 배 덜 쓴다. onnxruntime 문서가 아직 실험 단계라고 적은 실행기라 딴 프로세스에서
 * 돌린다. 거기서 죽어도 CPU 로 이어 읽고, Metal 을 두 스레드가 함께 써서 프로세스가 죽는 일(실측)도 부르는 쪽에 번지지 않는다.
 * KORDOC_MLX_PYTHON 을 주면 WebGPU 대신 MLX 로 읽는다(mlx-worker.ts). 못 쓰면 까닭을 알리고 WebGPU 로 읽는다.
 * GPU 확률은 CPU 와 끝자리가 다르다. 읽기가 그 차로 갈릴 수 있는 줄은 부르는 쪽이 CPU 로 다시 읽는다(steps.close, engine readCrop)
 */

import { type ChildProcess, spawn } from "node:child_process"
import { createRequire } from "node:module"
import { availableParallelism } from "node:os"
import { basename } from "node:path"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { REC_HEIGHT, detInput, fillRecInput } from "./crop.js"
import { type Steps, topSteps } from "./engine-decode.js"
import { DET_MEAN, DET_STD } from "./engine-params.js"
import { MLX_SRC } from "./mlx-worker.js"
import { disableOrtTelemetry, mlxPython, NO_SPINNING, ocrPageTimeoutMs, ortProvidersSetting, ortThreads } from "./runtime-env.js"

/** 모델 하나 — source 는 캐시 파일 경로 또는 SHA-256 을 대조한 바이트, key 가 같으면 같은 모델이다. softmax: 출력이 확률이다 */
export interface ModelRef { key: string; source: string | Uint8Array; softmax: boolean }

/** 읽을 줄 그림(RGB, 높이 REC_HEIGHT) — width 까지 오른쪽을 0 으로 채워 읽는다. full: 시점마다 모든 글자의 확률을 받는다.
 *  height 가 있으면 검출할 쪽 그림이다: GPU 로만 재고 확률맵(data)을 받는다 */
export interface LineInput { rgb: Uint8Array; w: number; width: number; full?: boolean; height?: number }

/** 줄 하나를 계산한 것. approx: GPU 로 계산해 CPU 와 끝자리가 다를 수 있다 */
export interface LineOutput { T: number; C: number; steps?: Steps; data?: Float32Array; approx?: true }

interface Job { model: ModelRef; line: LineInput; exact: boolean; resolve: (out: LineOutput) => void; reject: (e: Error) => void }
interface Runner { gpu: boolean; depth: number; jobs: Map<number, Job>; sent: Set<string>; post: (m: object) => void; hold: (busy: boolean) => void; stop: () => void; silent?: NodeJS.Timeout }

/** 풀은 멀쩡한데 이 모델이나 이 줄의 계산이 실패했다 — 다른 문서는 풀에서 계속 읽는다 */
export class LineError extends Error {}

/** 폭이 같은 줄들을 한 번에 읽는다 (CommonJS 글로 워커·GPU 프로세스·이 스레드가 함께 쓴다) */
const READ_SRC = `
const fill = ${fillRecInput}, det = ${detInput}, top = ${topSteps}, sessions = new Map()
// 출력은 줄 하나에 십수 MB 다. GC 를 기다리면 워커마다 100MB 넘게 쌓여 다 쓴 자리를 바로 돌려준다 (Node 20 에는 transfer 가 없다)
const free = (...arrays) => { for (const a of arrays) a.buffer.transfer?.(0) }
async function read(ort, options, jobs) {
  const { id, rgb, key, source, softmax, width, height } = jobs[0], size = 3 * ${REC_HEIGHT} * width
  if (!sessions.has(key)) sessions.set(key, ort.InferenceSession.create(source, options))
  const s = await sessions.get(key), run = async (x, dims) => (await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", x, dims) }))[s.outputNames[0]]
  if (height) return [{ id, data: (await run(det(rgb, width * height, ${JSON.stringify(DET_MEAN)}, ${JSON.stringify(DET_STD)}), [1, 3, height, width])).data }]
  const x = new Float32Array(size * jobs.length)
  jobs.forEach((j, i) => fill(j.rgb, j.w, width, x.subarray(i * size, (i + 1) * size)))
  const { data, dims: [, T, C] } = await run(x, [jobs.length, 3, ${REC_HEIGHT}, width])
  const out = jobs.map(({ id, full }, i) => full ? { id, T, C, data: data.slice(i * T * C, (i + 1) * T * C) } : { id, T, C, steps: top(data, i * T * C, T, C, softmax) })
  free(x, data)
  return out
}`

/** 워커 본문. busy[0] 은 네이티브 코드를 도는 워커 수, busy[1] 은 프로세스가 끝나는 중이라는 표시다(아래 exit) */
const WORKER_SRC = `
const { parentPort, workerData: { url, options, busy } } = require("node:worker_threads")
${READ_SRC}
parentPort.on("message", async job => {
  let out = [], ort
  Atomics.add(busy, 0, 1)
  try {
    if (!Atomics.load(busy, 1)) out = await read(ort = await import(url), options, [job])
  } catch (e) {
    out = [{ id: job.id, error: String((e && e.message) || e), broken: !ort }]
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
    const [a] = waiting, same = a.height ? [a] : waiting.filter(j => j.width === a.width && j.key === a.key).slice(0, ${GPU_BATCH})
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
/** MLX 는 폭이 다른 줄도 넓은 묶음 하나로 읽는다. 다음 묶음까지 고를 줄이 있어야 묶음이 찬다 */
const MLX_DEPTH = 96
/** GPU 가 켜져 있을 때 기다리는 줄 이만큼마다 CPU 워커 하나. 워커를 열어 모델을 올리는 값이 줄 두 개를 읽는 값이다 */
const LINES_PER_CPU = 4
/** GPU 로 읽은 줄 이만큼마다 한 줄을 CPU 로도 읽어 견준다. 처음 한 줄도 견준다 */
const GPU_AUDIT = 64
/** 맡긴 일이 있는데 GPU 프로세스가 이만큼(ms) 답이 없으면 멎은 것으로 보고 끈다. 쪽 제한 시간 안에 CPU 가 이어 읽을 틈을 남긴다 */
const GPU_SILENT_MS = Math.max(5_000, Math.min(20_000, ocrPageTimeoutMs(120_000) / 4))
/** 견준 두 읽기에서 시점 확률이 이만큼 넘게 다르면 GPU 를 믿지 않는다 (실제 줄 3,575개의 최대 차 0.0028) */
const GPU_TOLERANCE = 0.01

const agree = (a: Steps, b: Steps): boolean => a.best.length === b.best.length && a.best.every((c, t) => c === b.best[t] && Math.abs(a.p[t] - b.p[t]) <= GPU_TOLERANCE)

/** 모델 계산을 맡는 워커와 GPU 프로세스들 — url 은 onnxruntime-node 모듈 (테스트용 export: 가짜 모듈로 고장을 낸다) */
export class OrtPool {
  private readonly busy = new Int32Array(new SharedArrayBuffer(8))
  private readonly runners = new Set<Runner>()
  private readonly queue: Job[] = []
  private readonly silentMs = GPU_SILENT_MS
  /** CPU 워커 수의 상한. 워커마다 모델을 따로 올리므로 코어가 많아도 여덟까지만 연다 */
  private readonly size = Math.max(1, Math.min(8, ortThreads() ?? Math.floor(availableParallelism() * 0.8)))
  /** off: 쓰지 않는다 · wait: 줄이 쌓이면 연다 · check: 첫 줄을 CPU 와 견주는 중 · on */
  private gpu: "off" | "wait" | "check" | "on"
  /** 써 볼 GPU 실행기 — 앞의 것이 안 되면 다음 것 */
  private readonly drivers: Array<"mlx" | "webgpu">
  private served = 0
  private byGpu = 0
  private nextId = 0
  private idle?: NodeJS.Timeout

  constructor(private readonly url: string, gpu: boolean, private readonly python?: string) {
    this.drivers = gpu ? python ? ["mlx", "webgpu"] : ["webgpu"] : []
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

  /** 검출을 맡길 GPU 가 켜져 있다 */
  get ready(): boolean { return this.gpu === "on" }

  /** 줄 하나를 계산한다. exact: CPU 로 읽는다 */
  read(model: ModelRef, line: LineInput, exact: boolean): Promise<LineOutput> {
    return new Promise((resolve, reject) => {
      this.queue.push({ model, line, exact: exact || line.full === true || !model.softmax, resolve, reject })
      this.pump()
    })
  }

  private pump(): void {
    clearTimeout(this.idle)
    const sample = this.gpu === "wait" && (this.mlx || this.served + this.queue.length >= GPU_AFTER) && this.queue.find(j => !j.exact)
    if (sample) this.openGpu(sample)
    for (const r of [...this.runners].sort((a, b) => Number(b.gpu) - Number(a.gpu) || a.jobs.size - b.jobs.size)) this.feed(r)
    const cpus = () => [...this.runners].filter(r => !r.gpu)
    // GPU 가 맡으면 정확한 값을 읽을 CPU 워커 하나만 남긴다
    if (this.gpu === "on") for (const r of cpus().filter(r => !r.jobs.size).slice(1)) this.shut(r)
    try {
      for (let left; (left = this.queue.filter(j => this.takes(false, j)).length) && cpus().length < Math.min(this.size, this.gpu === "on" ? Math.ceil(left / LINES_PER_CPU) : left + cpus().length);) this.feed(this.openCpu())
    } catch (e) {
      for (const j of this.queue.splice(0)) j.reject(e as Error)
    }
    if (![...this.runners].some(r => r.jobs.size)) this.idle = setTimeout(() => this.close(), IDLE_MS).unref()
  }

  /** 지금 쓸 GPU 실행기가 MLX 다. 금방 열려 첫 줄부터 열고, 여는 동안 줄을 기다리게 한다(CPU 워커 여덟을 띄우는 것보다 싸다) */
  private get mlx(): boolean { return this.drivers[0] === "mlx" }

  /** GPU 가 켜져 있으면 줄은 GPU 가 읽고 CPU 는 정확한 값이 필요한 줄만 읽는다 */
  private takes(gpu: boolean, j: Job): boolean {
    return gpu ? this.gpu === "on" && !j.exact : j.exact || this.gpu !== "on" && !this.mlx
  }

  /** 줄이 넉넉하면 더 맡겨 둔다. 부르는 스레드가 다른 일을 하는 동안 워커가 놀지 않는다 */
  private feed(r: Runner): void {
    const depth = r.gpu ? r.depth : this.queue.length > this.size ? 2 : 1
    while (r.jobs.size < depth) {
      const k = this.queue.findIndex(j => this.takes(r.gpu, j))
      if (k < 0) return
      const job = this.queue.splice(k, 1)[0]
      this.send(r, r.gpu && !job.line.height && ++this.byGpu % GPU_AUDIT === 0 ? this.audited(job, r) : job)
    }
  }

  private send(r: Runner, job: Job): void {
    const id = this.nextId++
    if (!r.jobs.size) r.hold(true)
    r.jobs.set(id, job)
    if (!r.silent) this.watch(r)
    // 모델은 처음 한 번만 보낸다 (로컬 모델은 십수 MB 바이트다)
    const { source, ...model } = job.model
    r.post({ id, ...model, ...job.line, ...(r.sent.has(model.key) ? {} : { source }) })
    r.sent.add(model.key)
  }

  /** 멎은 GPU 프로세스를 알아본다. 답을 받을 때마다 다시 잰다 */
  private watch(r: Runner): void {
    clearTimeout(r.silent)
    r.silent = undefined
    if (!r.gpu || !r.jobs.size) return
    const timer = r.silent = setTimeout(() => {
      // 이 스레드가 오래 막혀 있었으면 와 있는 답부터 받는다
      setImmediate(() => { if (r.silent === timer && this.runners.has(r)) this.dropGpu(new Error(`${this.silentMs / 1000}초 동안 답이 없습니다`)) })
    }, this.silentMs)
  }

  /** 모아 둔 자리(arena·pattern)는 가장 긴 줄만큼 커진 채 워커마다 남는다. 끄면 A3 스캔의 최대 메모리가 2.9GB 에서 2.1GB 로 줄고 시간은 같다 */
  private openCpu(): Runner {
    const options = { graphOptimizationLevel: "all", logSeverityLevel: 3, executionProviders: ["cpu"], intraOpNumThreads: 1, enableCpuMemArena: false, enableMemPattern: false, extra: NO_SPINNING }
    const worker = new Worker(WORKER_SRC, { eval: true, execArgv: [], workerData: { url: this.url, options, busy: this.busy } })
    return this.wire(worker, { gpu: false, depth: 1, post: m => worker.postMessage(m), hold: on => on ? worker.ref() : worker.unref(), stop: () => void worker.terminate() })
  }

  /** GPU 프로세스를 열고 기다리던 줄 하나를 CPU 와 함께 읽어 견준다. 값이 맞을 때만 GPU 로 넘긴다 */
  private openGpu(sample: Job): void {
    this.gpu = "check"
    let r: Runner
    try {
      r = this.mlx ? this.openMlx() : this.openWebGpu()
    } catch (e) { return this.dropGpu(e as Error) } // 프로세스를 못 만드는 환경(권한 제한)
    // 견줌에서 떨어지거나 죽으면 audited 와 wire 가 GPU 를 끈다. 그 줄은 어느 쪽이든 CPU 가 읽은 값을 받는다
    const { resolve, reject } = sample, cpu = new Promise<LineOutput>((ok, no) => {
      Object.assign(sample, { exact: true, resolve: (out: LineOutput) => { ok(out); resolve(out) }, reject: (e: Error) => { no(e); reject(e) } })
    })
    this.send(r, this.audited({
      ...sample,
      resolve: () => { if (this.runners.has(r)) this.gpu = "on"; this.pump() },
      reject: () => { if (this.runners.has(r)) this.dropGpu(new Error("견줄 CPU 값을 얻지 못했습니다")) },
    }, r, cpu))
  }

  private openWebGpu(): Runner {
    const options = { graphOptimizationLevel: "all", logSeverityLevel: 3, executionProviders: ["webgpu"], intraOpNumThreads: 1, extra: NO_SPINNING }
    const child = spawn(process.execPath, ["-e", GPU_SRC, this.url, JSON.stringify(options)], { stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced", env: { ...process.env, NODE_OPTIONS: "" } })
    return this.wire(child, { gpu: true, depth: GPU_BATCH * 4, post: m => void child.send(m), hold: on => { for (const h of [child, child.channel]) on ? h?.ref() : h?.unref() }, stop: () => void child.kill("SIGKILL") })
  }

  /** -I: 읽는 문서의 폴더나 PYTHONPATH 에 놓인 같은 이름의 모듈을 들여오지 않는다 */
  private openMlx(): Runner {
    const child = spawn(this.python!, ["-I", "-c", MLX_SRC], { stdio: ["pipe", "pipe", "pipe"] })
    child.on("error", () => {}) // 띄우지 못하면(EMFILE) 파이프가 없어 아래에서 던지고, 그 뒤에 오는 error 는 받을 곳이 없다
    const { stdin, stdout, stderr } = child
    let said = ""
    stderr.setEncoding("utf8").on("data", (s: string) => { said = (said + s).slice(-2000) })
    stdin.on("error", () => {}) // 죽은 프로세스에 쓴 것(EPIPE)은 exit 이 알린다
    const take = framed((head, bytes) => child.emit("message", head.T === undefined ? { ...head, data: new Float32Array(bytes) }
      : { ...head, steps: { best: new Int32Array(bytes, 0, head.T), p: Float64Array.from(new Float32Array(bytes, head.T * 4, head.T)), close: head.close } }))
    stdout.on("data", (part: Buffer) => { try { take(part) } catch (e) { child.emit("error", new Error(`답의 꼴이 틀립니다: ${(e as Error).message}`)) } })
    const post = ({ rgb, ...head }: Partial<LineInput>) => { for (const part of [frame({ ...head, bytes: rgb!.byteLength }), rgb!]) stdin.write(part) }
    const pipes = [child, stdin, stdout, stderr] as Array<{ ref?: () => void; unref?: () => void }>
    return this.wire(child, { gpu: true, depth: MLX_DEPTH, post, hold: on => { for (const h of pipes) on ? h.ref?.() : h.unref?.() }, stop: () => void child.kill("SIGKILL") }, () => said.trim().split("\n").pop())
  }

  /** GPU(r)로 읽은 것을 CPU 로도 읽어 견주고, CPU 값을 낸다. 어긋나면 그 GPU 를 끈다 */
  private audited(job: Job, r: Runner, cpu?: Promise<LineOutput>): Job {
    cpu ??= new Promise((resolve, reject) => { this.queue.push({ ...job, exact: true, resolve, reject }) })
    cpu.catch(() => {}) // GPU 답보다 먼저 실패해도 받을 곳이 있게 한다. 실패는 settle 이 전한다
    const settle = (steps?: Steps) => cpu.then(out => { if (steps && this.runners.has(r) && !agree(out.steps!, steps)) this.dropGpu(new Error("CPU 와 다른 값을 냈습니다")); job.resolve(out) }).catch(job.reject)
    return { ...job, resolve: out => void settle(out.steps), reject: () => void settle() }
  }

  /** 이 GPU 실행기를 그만 쓴다. 맡겼던 줄은 CPU 나 다음 실행기가 읽고, 쪽 검출은 돌려보낸다 */
  dropGpu(why: Error): void {
    const name = { mlx: "MLX", webgpu: "WebGPU" }, was = this.drivers.shift(), next = this.drivers[0]
    if (was) process.stderr.write(`[kordoc-ocr] ${name[was]} 를 쓸 수 없어 ${next ? name[next] : "CPU"} 로 읽습니다: ${why.message}\n`)
    this.gpu = this.drivers.length ? "wait" : "off"
    for (const r of [...this.runners]) if (r.gpu) { this.shut(r); this.queue.unshift(...r.jobs.values()) }
    for (const j of this.queue.splice(0)) j.line.height ? j.reject(new Error("GPU 를 쓸 수 없습니다")) : this.queue.push(j)
    this.pump()
  }

  /** note: 끝난 까닭을 더 알면 준다 */
  private wire(w: Worker | ChildProcess, how: Omit<Runner, "jobs" | "sent">, note?: () => string | undefined): Runner {
    const r: Runner = { ...how, jobs: new Map(), sent: new Set() }
    this.runners.add(r)
    w.on("message", ({ id, error, broken, ...out }: LineOutput & { id: number; error?: string; broken?: boolean }) => {
      const job = r.jobs.get(id)
      if (!job || !this.runners.has(r)) return
      if (r.gpu && error !== undefined) return this.dropGpu(new Error(error))
      r.jobs.delete(id)
      this.watch(r)
      if (!r.jobs.size) r.hold(false)
      this.served++
      if (error === undefined) job.resolve(r.gpu ? { ...out, approx: true } : out)
      else job.reject(broken ? new Error(error) : new LineError(error))
      this.pump()
    })
    const lost = (e: Error) => {
      if (!this.runners.has(r)) return
      if (r.gpu) return this.dropGpu(new Error(note?.() || e.message))
      this.runners.delete(r)
      for (const job of r.jobs.values()) job.reject(e)
      this.pump()
    }
    // 띄우지 못한 프로세스는 오류를 두 번 낸다(ENOENT, 이어 보낸 줄의 EPIPE)
    w.on("error", lost)
    // 오류 글은 exit 뒤에 오기도 한다: 이유를 적어 주는 프로세스는 파이프까지 닫힌 close 를 기다린다
    w.on(note ? "close" : "exit", (code: number | null) => lost(new Error(`모델 계산 워커가 끝났습니다 (코드 ${code})`)))
    return r
  }

  private shut(r: Runner): void {
    clearTimeout(r.silent)
    this.runners.delete(r)
    r.stop()
  }

  close(): void {
    for (const r of [...this.runners]) this.shut(r)
    if (this.gpu !== "off") this.gpu = "wait"
    this.served = 0
  }
}

/** 길이를 앞에 붙인 머리 (mlx-worker.ts 의 주고받는 꼴) */
function frame(head: object): Buffer {
  const text = Buffer.from(JSON.stringify(head)), size = Buffer.alloc(4)
  size.writeUInt32LE(text.length)
  return Buffer.concat([size, text])
}

type Head = { id: number; bytes: number; T: number; close: boolean }

/** 이어 오는 조각을 모아 머리와 값이 다 온 것부터 넘긴다 */
function framed(take: (head: Head, bytes: ArrayBuffer) => void): (chunk: Buffer) => void {
  let parts: Buffer[] = [], have = 0, need = 4
  return chunk => {
    parts.push(chunk)
    have += chunk.length
    while (have >= need) {
      const all = Buffer.concat(parts), text = 4 + all.readUInt32LE(0)
      if (text > 1 << 16) throw new Error("머리가 너무 깁니다") // 표준 출력에 딴 글이 섞였다
      const head: Head | undefined = all.length >= text ? JSON.parse(all.toString("utf8", 4, text)) : undefined, end = text + (head?.bytes ?? 0)
      if (!head || all.length < end) { parts = [all]; need = head ? end : text; return }
      take(head, new Uint8Array(all.subarray(text, end)).buffer)
      parts = [all.subarray(end)]
      have = all.length - end
      need = 4
    }
  }
}

let pool: OrtPool | null | undefined

/** 프로세스에서 함께 쓰는 풀. EP 를 `cpu` 로 지정하면 GPU 없이 돌고, 다른 EP 를 지정하면 null 이라 부르는 쪽이 제 세션으로 읽는다 */
export function ortPool(): OrtPool | null {
  if (pool !== undefined) return pool
  disableOrtTelemetry() // 엔진 없이 풀만 연 프로세스에서는 통계 스레드가 살아 있어, 프로세스가 끝날 때 이미 풀린 잠금을 써서 죽었다
  const eps = ortProvidersSetting()?.toLowerCase()
  const gpu = !eps && process.platform === "darwin" && process.arch === "arm64" && basename(process.execPath) === "node"
  try {
    return pool = eps && eps !== "cpu" ? null : new OrtPool(pathToFileURL(createRequire(import.meta.url).resolve("onnxruntime-node")).href, gpu, mlxPython())
  } catch (e) { // CommonJS 한 파일로 묶은 앱에는 import.meta.url 이 없다
    giveUpOrtPool(e)
    return null
  }
}

/** 워커를 못 쓰는 환경(권한 제한·번들)에서는 풀을 접고 까닭을 한 번 알린다. 뒤로는 부르는 쪽 스레드가 읽어 결과는 같고 느리다 */
export function giveUpOrtPool(e: unknown): void {
  if (pool === null) return
  pool = null
  process.stderr.write(`[kordoc-ocr] 모델 계산 워커를 쓸 수 없어 한 스레드로 읽습니다: ${(e as Error).message}\n`)
}
