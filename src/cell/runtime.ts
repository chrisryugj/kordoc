import { Worker } from "node:worker_threads"
import type { ErrorCode } from "../types.js"
import { KordocError } from "../utils.js"
import { MAX_SHEETS, type Cell8Workbook, workerReply } from "./projection.js"

const MAX_WORKERS = 2
const MAX_JOBS = 8
const MiB = 1024 * 1024
const MAX_INPUT_MIB = 64
const MAX_OUTPUT_MIB = 16
const MAX_ADMITTED_BYTES = 128 * MiB
const JOB_TIMEOUT_MS = 40_000
const IDLE_TIMEOUT_MS = 30_000

type ReadOptions = {
  charts?: boolean
  metadataOnly?: boolean
  sheetIndices?: number[]
}
type Job = {
  bytes: Uint8Array<ArrayBuffer>
  size: number
  options: ReadOptions
  resolve: (workbook: Cell8Workbook) => void
  reject: (error: KordocError) => void
}

const workers = new Set<Cell8Worker>()
const pending: Job[] = []
let jobs = 0
let admittedBytes = 0

export async function readCell8(buffer: ArrayBuffer, options: ReadOptions): Promise<Cell8Workbook> {
  const size = buffer.byteLength
  if (size > MAX_INPUT_MIB * MiB) throw new KordocError(`한셀 파일의 입력 크기 상한(${MAX_INPUT_MIB} MiB)을 초과했습니다`)
  if (jobs >= MAX_JOBS || admittedBytes + size > MAX_ADMITTED_BYTES) {
    throw new KordocError("한셀 파싱 작업이 처리 한도를 초과했습니다. 완료 후 다시 시도하세요")
  }
  // A Worker transfer detaches its buffer. Copy the caller's buffer before the transfer.
  const bytes = new Uint8Array(buffer).slice()
  jobs++
  admittedBytes += size
  return new Promise((resolve, reject) => {
    pending.push({ bytes, size, options, resolve, reject })
    dispatch()
  })
}

function release(job: Job): void {
  jobs--
  admittedBytes -= job.size
}

function dispatch(): void {
  while (pending.length > 0) {
    const idle = [...workers].find(worker => worker.idle)
    if (!idle && workers.size >= MAX_WORKERS) return
    const job = pending.shift()
    if (!job) return
    try {
      const worker = idle ?? new Cell8Worker()
      workers.add(worker)
      worker.run(job)
    } catch {
      release(job)
      job.reject(new KordocError("한셀 파싱 작업을 시작할 수 없습니다"))
    }
  }
}

const runtimeErrors = new Map<string, [ErrorCode, string]>([
  ["encrypted", ["ENCRYPTED", "암호화된 한셀 파일은 파싱할 수 없습니다"]],
  ["output_limit", ["OUTPUT_TOO_LARGE", `한셀 결과 크기 상한(${MAX_OUTPUT_MIB} MiB)을 초과했습니다. 페이지 범위를 줄여 다시 시도하세요`]],
  ["resource_limit", ["PARSE_ERROR", "한셀 파일의 처리 한도를 초과했습니다"]],
  ["unsupported", ["UNSUPPORTED_FORMAT", "지원하지 않는 한셀 파일 형식입니다"]],
  ["invalid_workbook", ["CORRUPTED", "한셀 파일의 통합 문서를 읽을 수 없습니다"]],
])
const loadError = () => new KordocError("한셀 WASM 런타임을 불러올 수 없습니다. 패키지 설치를 확인하세요", "MISSING_DEPENDENCY")
const workerError = () => new KordocError("한셀 파싱 작업을 완료할 수 없습니다")

class Cell8Worker {
  private readonly thread = new Worker(new URL("./untack-worker.mjs", import.meta.url), { execArgv: ["--no-warnings"] })
  private active?: Job
  private timer?: NodeJS.Timeout
  private retiring = false
  private retirementError?: KordocError

  constructor() {
    this.thread.on("message", (payload: unknown) => this.receive(payload))
    this.thread.on("messageerror", () => this.retire(workerError()))
    this.thread.on("error", error => this.retire(
      "code" in error && (error.code === "MODULE_NOT_FOUND" || error.code === "ERR_MODULE_NOT_FOUND") ? loadError() : workerError(),
    ))
    this.thread.on("exit", () => {
      clearTimeout(this.timer)
      if (this.active) {
        // A retry in the rejection handler must see the released job and byte allowance.
        release(this.active)
        this.active.reject(this.retirementError ?? workerError())
        this.active = undefined
      }
      workers.delete(this)
      dispatch()
    })
  }

  get idle(): boolean {
    return !this.active && !this.retiring
  }

  run(job: Job): void {
    this.active = job
    try {
      clearTimeout(this.timer)
      this.thread.ref()
      this.timer = setTimeout(() => this.retire(new KordocError("한셀 파싱 시간이 처리 한도를 초과했습니다")), JOB_TIMEOUT_MS)
      this.thread.postMessage({
        bytes: job.bytes,
        options: { ...job.options, sheetLimit: MAX_SHEETS },
        maxOutputBytes: MAX_OUTPUT_MIB * MiB,
      }, [job.bytes.buffer])
    } catch {
      this.retire(workerError())
    }
  }

  private receive(payload: unknown): void {
    const job = this.active
    if (!job || this.retiring) return
    const response = workerReply.safeParse(payload)
    if (!response.success) {
      this.retire(new KordocError("한셀 리더의 결과 형식이 올바르지 않습니다"))
      return
    }
    const reply = response.data
    if (reply.kind === "load") {
      this.retire(loadError())
      return
    }

    this.active = undefined
    release(job)
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.retire(), IDLE_TIMEOUT_MS).unref()
    this.thread.unref()

    if (reply.kind === "success") job.resolve(reply.workbook)
    else {
      const known = reply.code && runtimeErrors.get(reply.code)
      job.reject(known ? new KordocError(known[1], known[0]) : workerError())
    }
    dispatch()
  }

  private retire(error?: KordocError): void {
    if (this.retiring) return
    this.retiring = true
    clearTimeout(this.timer)
    this.retirementError = error
    void this.thread.terminate()
  }
}
