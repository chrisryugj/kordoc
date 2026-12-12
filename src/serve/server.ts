import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import { open } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { isIP, type Socket } from "node:net"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { setTimeout as delay } from "node:timers/promises"
import { JobStore, type SucceededJob, type TerminalJob } from "./store.js"
import { jobError, jobId, parserErrorCode, queryOptions, type JobOptions, type ServeOptions } from "./types.js"
import { ParseWorker } from "./worker.js"

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfter = 1) {
    super(message)
  }
}

function capacity(retryAfter?: number) {
  return new HttpError(503, "CAPACITY", "The service is at capacity. Retry later.", retryAfter)
}

/** 요청 하나가 겪는 일시적 자원 부족(디스크·할당량·열린 파일 수). 서비스를 멈추지 않고 503 으로 답한다 */
function isResourceLimit(error: unknown): boolean {
  return error instanceof Error && "code" in error &&
    (error.code === "ENOSPC" || error.code === "EDQUOT" || error.code === "EMFILE" || error.code === "ENFILE")
}

function sendJson(res: ServerResponse, status: number, body: unknown, close = false) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(close ? { Connection: "close" } : {}),
  })
  res.end(JSON.stringify(body))
}

function sendError(res: ServerResponse, error: HttpError) {
  if (res.destroyed || res.writableEnded) return
  if (error.status === 503 || error.status === 429) res.setHeader("Retry-After", String(error.retryAfter))
  sendJson(res, error.status, { error: { code: error.code, message: error.message } }, true)
}

function isLoopback(host: string) {
  if (host === "localhost" || isIP(host) === 4 && host.startsWith("127.")) return true
  return isIP(host) === 6 && new URL(`http://[${host.split("%", 1)[0]}]`).hostname === "[::1]"
}

function isLoopbackHeader(header: string | undefined) {
  const host = /^([A-Za-z\d.-]+|\[[A-Fa-f\d:]+\])(?::\d{1,5})?$/.exec(header ?? "")?.[1]
  return !!host && isLoopback(host.toLowerCase().replace(/^\[|\]$/g, ""))
}

function checkedOptions(url: URL) {
  const params = Object.fromEntries(url.searchParams)
  if (Object.keys(params).length !== [...url.searchParams].length) {
    throw new HttpError(400, "INVALID_OPTIONS", "Query options must not repeat.")
  }
  const result = queryOptions.safeParse(params)
  if (!result.success) {
    throw new HttpError(400, "INVALID_OPTIONS", "Use only ocr=false|true|force, blocks=false|true, and ascending page ranges.")
  }
  return result.data
}

/** 연결한 뒤 첫 요청 머리를 다 보내야 하는 시간 */
const FIRST_REQUEST_TIMEOUT_MS = 5_000
/** 길이를 모르는 업로드가 한 번에 잡는 대기 용량 */
const RESERVE_STEP_BYTES = 1024 * 1024
/** 업로드 조각을 모아 파일에 쓰는 크기 */
const WRITE_BATCH_BYTES = 64 * 1024
/** 이보다 짧은 토큰은 시작할 때 경고한다 */
const MIN_TOKEN_LENGTH = 16
/** 인증 실패 응답을 늦추는 시간과, 한 주소에서 늦추는 중인 실패가 이만큼이면 토큰을 보지 않고 429 */
const AUTH_FAILURE_DELAY_MS = 1_000
const AUTH_FAILURES_PER_ADDRESS = 4
/** 결과 파일 쓰기가 일시적 자원 부족에 걸렸을 때 시도 횟수와 간격 */
const RESULT_WRITE_ATTEMPTS = 3
const RESULT_WRITE_RETRY_MS = 1_000
const sha256 = (value: string) => createHash("sha256").update(value).digest()
const jobUrl = (id: string) => `/v1/jobs/${id}`

export async function serve(options: ServeOptions) {
  const [major, minor] = process.versions.node.split(".").map(Number)
  if (major < 24 || major === 24 && minor < 15) {
    throw new Error("kordoc serve requires Node.js 24.15.0 or later.")
  }

  const host = options.host.toLowerCase() === "localhost" ? "127.0.0.1" : options.host
  if (!isIP(host)) throw new Error("--host must be an IP address or localhost.")
  const loopback = isLoopback(host)
  const token = process.env.KORDOC_SERVE_TOKEN
  if (!token && !loopback) throw new Error("Set KORDOC_SERVE_TOKEN before binding to a non-loopback address.")
  if (token && (token.length > 4096 || !/^[A-Za-z\d._~+/-]+=*$/.test(token))) {
    throw new Error("KORDOC_SERVE_TOKEN must be a valid bearer token.")
  }
  // 이미 쓰는 짧은 토큰을 막으면 재시작이 깨지므로 경고만 한다
  if (token && token.length < MIN_TOKEN_LENGTH) {
    process.stderr.write(`[kordoc] Warning: KORDOC_SERVE_TOKEN is shorter than ${MIN_TOKEN_LENGTH} characters. Use a long random value such as the output of "openssl rand -base64 32".\n`)
  }

  // 한 건 상한이 합계 상한보다 크면 그 사이 크기는 언제 다시 보내도 503 이다. 합계 상한으로 줄여 413·RESULT_TOO_LARGE 로 답한다.
  // 이미 쓰는 설정이 재시작에서 멈추지 않게 거부하지 않고 경고한다.
  const limits = { ...options, host }
  for (const [one, total, oneFlag, totalFlag] of [
    ["maxUploadBytes", "maxPendingBytes", "--max-upload-bytes", "--max-pending-bytes"],
    ["maxResultBytes", "maxRetainedBytes", "--max-result-bytes", "--max-retained-bytes"],
  ] as const) {
    if (limits[one] <= limits[total]) continue
    process.stderr.write(`[kordoc] Warning: ${oneFlag} (${limits[one]}) is larger than ${totalFlag} (${limits[total]}). Using ${limits[total]}.\n`)
    limits[one] = limits[total]
  }

  const service = new ParseService(limits, loopback, token ? sha256(token) : undefined)
  await service.run()
}

type WorkerSlot = { worker: ParseWorker; task?: Promise<void> }
type ClaimedJob = NonNullable<ReturnType<JobStore["claim"]>>

class ParseService {
  private readonly store: JobStore
  private readonly slots: WorkerSlot[]
  private readonly ocrLimit: number
  private readonly waiters = new Map<string, (job: TerminalJob) => void>()
  private readonly requests = new Set<Promise<void>>()
  private readonly unsent = new Map<Socket, NodeJS.Timeout>()
  private readonly server
  private stop = () => {}
  private stopping = false
  private failure?: Error
  private uploads = 0
  private reservedInputs = 0
  private reservedInputBytes = 0
  private reservedResultBytes = 0
  private runningOcr = 0
  private readonly authFailures = new Map<string, number>()

  constructor(private readonly options: ServeOptions, private readonly loopback: boolean, private readonly tokenHash?: Buffer) {
    this.store = new JobStore(options.dataDir)
    this.slots = Array.from({ length: options.workers }, () => ({
      worker: new ParseWorker(options.jobTimeoutMs, options.maxResultBytes, { heapMb: options.workerHeapMb, rssMb: options.workerRssMb }),
    }))
    this.ocrLimit = Math.min(options.ocrWorkers, Math.max(1, options.workers - 1))
    // 요청 하나를 다 받는 시간 상한. 업로드는 --upload-timeout-ms 가 먼저 408 로 끊고, 이 상한은 그 밖의 느린 요청을 끊는다.
    this.server = createServer({
      headersTimeout: 10_000, requestTimeout: Math.max(10_000, options.uploadTimeoutMs + 5_000), connectionsCheckingInterval: 1_000,
    })
    this.server.maxConnections = Math.max(128, options.maxUploads + options.maxJobs + 32)
    this.server.setTimeout(60_000)
    // 요청 머리를 하나도 다 보내지 않은 연결은 인증 전이라 누구나 열 수 있다. 수와 시간을 따로 묶어
    // 빈 연결로 maxConnections 를 채워 정상 요청을 끊지 못하게 한다. 넘치면 가장 오래 기다린 연결부터 닫는다.
    const limit = Math.max(16, Math.floor(this.server.maxConnections / 4))
    this.server.on("connection", (socket: Socket) => {
      this.unsent.set(socket, setTimeout(() => this.dropUnsent(socket), FIRST_REQUEST_TIMEOUT_MS))
      socket.once("close", () => this.sent(socket))
      if (this.unsent.size > limit) this.dropUnsent(this.unsent.keys().next().value!)
    })
  }

  /** 요청 머리를 다 받은 연결은 빈 연결 상한에서 뺀다 */
  private sent(socket: Socket) {
    clearTimeout(this.unsent.get(socket))
    this.unsent.delete(socket)
  }

  private dropUnsent(socket: Socket) {
    this.sent(socket)
    socket.destroy()
  }

  async run() {
    const stop = new Promise<void>(resolve => { this.stop = resolve })
    const onSignal = () => this.halt()
    let expiry: NodeJS.Timeout | undefined
    let shutdownRequested = false
    try {
      await new Promise<void>((resolve, reject) => {
        this.server.once("error", reject)
        this.server.listen(this.options.port, this.options.host, () => {
          this.server.off("error", reject)
          this.server.on("error", error => this.halt(error))
          resolve()
        })
      })
      this.store.recover()
      this.store.prune(this.options.jobTtlMs)
      if (!this.ocrLimit) {
        const count = this.store.disableOcr()
        if (count > 0) {
          process.stderr.write(`[kordoc] OCR disabled: ${count} pending OCR job${count === 1 ? "" : "s"} failed and the input files were removed.\n`)
        }
      }
      this.server.on("request", this.receive)
      this.server.on("checkContinue", this.receive)
      process.on("SIGINT", onSignal)
      process.on("SIGTERM", onSignal)
      const address = this.server.address()
      if (!address || typeof address === "string") throw new Error("Could not determine server address.")
      const host = isIP(address.address) === 6 ? `[${address.address}]` : address.address
      process.stderr.write(`[kordoc] Listening on http://${host}:${address.port}\n`)
      expiry = setInterval(() => {
        try { this.store.prune(this.options.jobTtlMs) } catch (error) { this.halt(error) }
      }, Math.min(60_000, Math.max(1_000, this.options.jobTtlMs)))
      // 앞 실행에서 조회 주소를 받지 못한 동기 작업은 받을 사람이 없다. recover() 가 도는 작업을 대기열로 돌려 두었다.
      for (const job of this.store.unpublishedJobs()) {
        if (job.status === "queued" || job.status === "running") this.store.cancelQueued(job.id)
        else this.store.remove(job.id)
      }
      this.pump()
      await stop
      shutdownRequested = true
    } finally {
      this.stopping = true
      process.off("SIGINT", onSignal)
      process.off("SIGTERM", onSignal)
      clearInterval(expiry)
      this.server.close()
      this.server.closeAllConnections()
      await Promise.allSettled([
        ...this.requests, ...this.slots.flatMap(slot => [slot.task, slot.worker.retire()]),
      ])
      try {
        if (shutdownRequested && !this.failure) this.store.releaseRunning()
      } finally {
        this.store.close()
      }
    }
    if (this.failure) throw this.failure
  }

  private halt(error?: unknown) {
    if (error !== undefined) this.failure ??= error instanceof Error ? error : new Error("Service failed.")
    if (this.stopping) return
    this.stopping = true
    this.stop()
  }

  private receive = (req: IncomingMessage, res: ServerResponse) => {
    this.sent(req.socket)
    res.on("timeout", () => {
      if (res.headersSent) res.destroy()
    })
    const task = this.route(req, res).catch(error => {
      if (res.headersSent) res.destroy()
      else if (error instanceof HttpError) sendError(res, error)
      else sendError(res, new HttpError(500, "INTERNAL_ERROR", "The service could not complete the request."))
      if (!(error instanceof HttpError)) this.halt(error)
    }).finally(() => this.requests.delete(task))
    this.requests.add(task)
  }

  private async authorize(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.origin !== undefined || this.loopback && !isLoopbackHeader(req.headers.host)) {
      throw new HttpError(403, "FORBIDDEN", "Browser origins and non-loopback Host headers on a loopback listener are forbidden.")
    }
    if (!this.tokenHash) return
    // 토큰 맞히기를 늦춘다: 실패는 1초 뒤에 답하고, 한 주소가 늦추는 중인 실패를 다 채우면 토큰을 보지 않고 429.
    // 연결을 많이 열어도 주소마다 초당 시도 수가 묶이고, 늦추는 연결도 주소마다 몇 개뿐이다.
    const address = req.socket.remoteAddress ?? ""
    const failures = this.authFailures.get(address) ?? 0
    if (failures >= AUTH_FAILURES_PER_ADDRESS) {
      throw new HttpError(429, "TOO_MANY_REQUESTS", "Too many failed authentication attempts. Retry later.")
    }
    const token = /^Bearer (\S{1,4096})$/i.exec(req.headers.authorization ?? "")?.[1]
    if (!token || !timingSafeEqual(this.tokenHash, sha256(token))) {
      this.authFailures.set(address, failures + 1)
      try {
        await delay(AUTH_FAILURE_DELAY_MS)
      } finally {
        const left = this.authFailures.get(address)! - 1
        if (left) this.authFailures.set(address, left)
        else this.authFailures.delete(address)
      }
      res.setHeader("WWW-Authenticate", "Bearer")
      throw new HttpError(401, "UNAUTHORIZED", "A valid bearer token is required.")
    }
  }

  private async route(req: IncomingMessage, res: ServerResponse) {
    await this.authorize(req, res)
    // 본문은 POST 만 읽는다. 읽지 않는 본문을 받아 두면 keep-alive 연결이 그 본문을 버리는 동안 묶인다.
    if (req.method !== "POST" && (req.headers["transfer-encoding"] !== undefined || (req.headers["content-length"] ?? "0") !== "0")) {
      throw new HttpError(400, "INVALID_REQUEST", "Only POST requests may carry a body.")
    }
    if (this.stopping) throw capacity()
    if (!req.url?.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) {
      throw new HttpError(400, "INVALID_REQUEST", "The request target must be a local path.")
    }
    const url = new URL(req.url, "http://localhost")
    const sync = url.pathname === "/v1/parse"
    if (req.method === "POST" && (sync || url.pathname === "/v1/jobs")) {
      const options = checkedOptions(url)
      if (options.ocr !== "false" && !this.ocrLimit) {
        throw new HttpError(400, "OCR_DISABLED", "OCR is disabled on this service.")
      }
      const id = await this.submit(req, res, options, sync)
      if (!sync) {
        res.setHeader("Location", jobUrl(id))
        sendJson(res, 202, { jobId: id })
        return
      }

      const job = await this.waitForJob(id, res)
      if (res.destroyed) {
        // 대기열에 있으면 아무도 받지 않을 파싱을 하지 않게 바로 지우고, 이미 도는 작업은 끝난 뒤 지운다.
        if (job) this.store.remove(id)
        else if (!this.store.cancelQueued(id)) this.discardWhenFinished(id)
        return
      }
      if (!job) {
        this.store.publish(id)
        res.setHeader("Location", jobUrl(id))
        sendJson(res, 504, { jobId: id, error: { code: "WAIT_TIMEOUT", message: "The job is still processing." } })
        return
      }
      try {
        if (job.status === "failed" && job.error === "RESULT_CAPACITY") {
          const { code, message } = jobError(job.error)
          sendError(res, new HttpError(503, code, message))
        } else if (job.status === "failed") {
          let status = 500
          if (job.error === "WORKER_TIMEOUT") status = 504
          else if (job.error === "WORKER_MEMORY_LIMIT") status = 422
          else if (parserErrorCode.safeParse(job.error).success && job.error !== "FILE_NOT_FOUND") status = 422
          sendJson(res, status, { error: jobError(job.error) })
        } else await this.sendResult(res, job, false)
      } finally {
        this.store.remove(id)
      }
      return
    }

    const jobsPrefix = "/v1/jobs/"
    const id = url.pathname.startsWith(jobsPrefix) ? jobId.safeParse(url.pathname.slice(jobsPrefix.length)) : undefined
    if (req.method === "GET" && id?.success) {
      if (url.search) throw new HttpError(400, "INVALID_OPTIONS", "Job lookups do not accept query options.")
      this.store.prune(this.options.jobTtlMs)
      const job = this.store.get(id.data)
      if (job?.status === "succeeded") await this.sendResult(res, job, true)
      else if (job) {
        sendJson(res, 200, {
          jobId: job.id, status: job.status, ...(job.status === "failed" ? { error: jobError(job.error) } : {}),
        })
      } else throw new HttpError(404, "NOT_FOUND", "Job not found.")
      return
    }
    if (req.method === "DELETE" && id?.success) {
      if (url.search) throw new HttpError(400, "INVALID_OPTIONS", "Job deletions do not accept query options.")
      this.store.prune(this.options.jobTtlMs)
      const job = this.store.get(id.data)
      if (!job) throw new HttpError(404, "NOT_FOUND", "Job not found.")
      if (job.status !== "succeeded" && job.status !== "failed") {
        throw new HttpError(409, "JOB_NOT_FINISHED", "Only finished jobs can be deleted.")
      }
      // 받아 간 결과를 보관 기간 전에 지워 기록·결과 보관 한도를 비운다. 멱등성 키도 함께 지워진다.
      this.store.remove(id.data)
      res.writeHead(204, { "Cache-Control": "no-store" })
      res.end()
      return
    }

    if (sync || url.pathname === "/v1/jobs" || id?.success) {
      res.setHeader("Allow", id?.success ? "GET, DELETE" : "POST")
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed for this endpoint.")
    }
    throw new HttpError(404, "NOT_FOUND", "Endpoint not found.")
  }

  private async submit(req: IncomingMessage, res: ServerResponse, options: JobOptions, sync: boolean) {
    if (req.headers["content-type"]?.trim().toLowerCase() !== "application/octet-stream" || req.headers["content-encoding"] !== undefined) {
      throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Send raw document bytes as application/octet-stream.")
    }
    const rawKey = req.headers["idempotency-key"]
    if (rawKey !== undefined && (sync || typeof rawKey !== "string" || !/^[\x21-\x2B\x2D-\x7E]{1,128}$/.test(rawKey))) {
      throw new HttpError(400, "INVALID_IDEMPOTENCY_KEY", "Use a single printable Idempotency-Key on POST /v1/jobs.")
    }
    const length = req.headers["content-length"] === undefined ? undefined : Number(req.headers["content-length"])
    const tooLarge = () => new HttpError(413, "UPLOAD_TOO_LARGE", "The document exceeds the upload size limit.")
    if (length !== undefined && length > this.options.maxUploadBytes) throw tooLarge()
    if (this.uploads >= this.options.maxUploads) throw capacity()

    this.store.prune(this.options.jobTtlMs)
    const existing = rawKey ? this.store.findKey(rawKey) : undefined
    const id = existing?.id ?? randomUUID()
    let reserved = 0
    // step 이 있으면 남은 자리가 허락하는 만큼 step 단위로 넉넉히 잡아, 길이를 모르는 업로드가 조각마다 SQL 로 집계하지 않게 한다
    const reserveBytes = (bytes: number, step = 0) => {
      const free = this.options.maxPendingBytes - this.store.counts().pendingBytes - this.reservedInputBytes
      if (bytes > free) throw capacity()
      const grant = Math.min(free, Math.max(bytes, step), this.options.maxUploadBytes - reserved)
      this.reservedInputBytes += grant
      reserved += grant
    }
    if (!existing) {
      const { jobs, pending } = this.store.counts()
      if (pending + this.reservedInputs >= this.options.maxJobs) throw capacity()
      // 동기 요청은 응답과 함께 기록을 지우므로 끝난 기록 수 한도에 묶지 않는다.
      // 비동기 요청은 가장 오래된 끝난 기록이 보관 기간을 다 채울 때까지 기다리라고 알린다.
      if (!sync && jobs + this.reservedInputs >= this.options.maxRetainedJobs) {
        const oldest = this.store.oldestFinished()
        throw capacity(oldest === undefined ? 1 : Math.max(1, Math.ceil((oldest + this.options.jobTtlMs - Date.now()) / 1000)))
      }
      if (length !== undefined) reserveBytes(length)
      this.reservedInputs++
    }

    this.uploads++
    let inserted = false
    let ownsFile = false
    const timer = setTimeout(() => {
      if (!req.complete) res.once("finish", () => req.destroy())
      sendError(res, new HttpError(408, "UPLOAD_TIMEOUT", "The upload exceeded its time limit."))
    }, this.options.uploadTimeoutMs)
    try {
      const file = existing ? undefined : await open(this.store.inputPath(id), "wx", 0o600)
      ownsFile = file !== undefined
      const hash = createHash("sha256").update(JSON.stringify(options)).update("\0")
      let size = 0
      // 작은 조각은 모아서 해시하고 파일에 쓴다
      let batch: Buffer[] = []
      let batchBytes = 0
      const flush = async () => {
        const data = Buffer.concat(batch, batchBytes)
        batch = []
        batchBytes = 0
        hash.update(data)
        await file?.writeFile(data)
      }
      try {
        if (req.headers.expect?.toLowerCase() === "100-continue" && !res.writableEnded) res.writeContinue()
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          if (!Buffer.isBuffer(chunk)) throw new Error("Unexpected upload stream encoding.")
          if (res.writableEnded) throw new HttpError(408, "UPLOAD_TIMEOUT", "The upload exceeded its time limit.")
          size += chunk.length
          if (size > this.options.maxUploadBytes) throw tooLarge()
          if (file && size > reserved) reserveBytes(size - reserved, RESERVE_STEP_BYTES)
          batch.push(chunk)
          batchBytes += chunk.length
          if (batchBytes >= WRITE_BATCH_BYTES) await flush()
        }
        if (!req.complete || res.writableEnded || this.stopping) {
          throw new HttpError(400, "INCOMPLETE_UPLOAD", "The upload did not complete.")
        }
        clearTimeout(timer)
        if (size === 0) throw new HttpError(400, "EMPTY_UPLOAD", "Send a document in the request body.")
        if (batchBytes) await flush()
        await file?.sync()
      } catch (error) {
        if (req.aborted || req.destroyed && !req.complete) {
          throw new HttpError(400, "INCOMPLETE_UPLOAD", "The upload did not complete.")
        }
        throw error
      } finally {
        await file?.close()
      }

      const digest = hash.digest("hex")
      if (rawKey) this.store.prune(this.options.jobTtlMs)
      const duplicate = rawKey ? this.store.findKey(rawKey) : undefined
      if (existing && !duplicate) throw new HttpError(503, "RETRY_UPLOAD", "The original job expired. Retry the upload.")
      if (duplicate) {
        if (duplicate.digest !== digest) {
          throw new HttpError(409, "IDEMPOTENCY_CONFLICT", "This key was used with different document bytes or options.")
        }
        return duplicate.id
      }
      if (this.stopping) throw capacity()
      this.store.syncFiles()
      this.store.insert(id, options, size, rawKey, digest, sync)
      inserted = true
      this.pump()
      return id
    } catch (error) {
      if (isResourceLimit(error)) throw capacity()
      throw error
    } finally {
      clearTimeout(timer)
      if (ownsFile && !inserted) this.store.removeInput(id)
      this.uploads--
      this.reservedInputBytes -= reserved
      if (!existing) this.reservedInputs--
    }
  }

  private discardWhenFinished(id: string) {
    this.waiters.set(id, () => {
      this.waiters.delete(id)
      this.store.remove(id)
    })
  }

  private waitForJob(id: string, res: ServerResponse): Promise<TerminalJob | undefined> {
    const job = this.store.get(id)
    if (job?.status === "succeeded" || job?.status === "failed") return Promise.resolve(job)
    if (res.destroyed) return Promise.resolve(undefined)
    return new Promise(resolve => {
      const finish = (job?: TerminalJob) => {
        clearTimeout(timer)
        res.off("close", disconnected)
        this.waiters.delete(id)
        resolve(job)
      }
      const disconnected = () => finish()
      const timer = setTimeout(disconnected, this.options.syncTimeoutMs)
      this.waiters.set(id, finish)
      res.once("close", disconnected)
    })
  }

  private async sendResult(res: ServerResponse, job: SucceededJob, wrapped: boolean) {
    let result: ReturnType<JobStore["openResult"]>
    try {
      result = this.store.openResult(job)
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        throw new HttpError(404, "NOT_FOUND", "Job result not found.")
      }
      if (isResourceLimit(error)) throw capacity()
      throw error
    }
    try {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      })
      res.flushHeaders()
      if (wrapped) {
        const envelope = async function* () {
          yield `{"jobId":"${job.id}","status":"succeeded","result":`
          yield* result
          yield "}"
        }
        await pipeline(Readable.from(envelope()), res)
      } else await pipeline(result, res)
    } catch (error) {
      if (!(error instanceof Error && "code" in error &&
          (error.code === "ERR_STREAM_PREMATURE_CLOSE" || error.code === "ECONNRESET" || error.code === "EPIPE"))) throw error
    } finally {
      result.destroy()
    }
  }

  private pump() {
    if (this.stopping) return
    try {
      for (const slot of this.slots) {
        if (slot.task) continue
        const job = this.store.claim(this.runningOcr < this.ocrLimit)
        if (!job) break
        const ocr = job.options.ocr !== "false"
        if (ocr) this.runningOcr++
        slot.task = this.runJob(slot.worker, job).catch(error => this.halt(error)).finally(() => {
          if (ocr) this.runningOcr--
          slot.task = undefined
          this.pump()
        })
      }
    } catch (error) { this.halt(error) }
  }

  private async runJob(worker: ParseWorker, job: ClaimedJob) {
    const outcome = await worker.run(this.store.inputPath(job.id), job.options)
    if (this.stopping) return
    let terminal: TerminalJob | undefined
    switch (outcome.kind) {
      case "retry": terminal = this.store.retryOrFail(job, outcome.error); break
      case "failure": terminal = this.store.fail(job.id, outcome.error); break
      case "success": terminal = await this.saveResult(job.id, outcome.json); break
      default: throw new Error("Unexpected parser outcome", { cause: outcome satisfies never })
    }
    if (terminal) this.waiters.get(job.id)?.(terminal)
  }

  private async saveResult(id: string, json: string): Promise<TerminalJob | undefined> {
    const size = Buffer.byteLength(json)
    if (size > this.options.maxResultBytes) return this.store.fail(id, "RESULT_TOO_LARGE")
    this.store.prune(this.options.jobTtlMs)
    if (size + this.reservedResultBytes + this.store.retainedBytes() > this.options.maxRetainedBytes) {
      return this.store.fail(id, "RESULT_CAPACITY")
    }
    this.reservedResultBytes += size
    try {
      // 열린 파일 수·디스크 같은 일시적 자원 부족은 잠시 뒤 다시 써 본다. 멈추는 중이면 작업을 도는 상태로 두어
      // 종료 처리가 대기열로 돌려놓게 한다.
      for (let attempt = 1; ; attempt++) {
        try {
          await this.store.writeResult(id, json)
          break
        } catch (error) {
          if (!isResourceLimit(error) || attempt === RESULT_WRITE_ATTEMPTS) return this.store.fail(id, "RESULT_STORAGE_FAILED")
        }
        if (this.stopping) return
        await delay(RESULT_WRITE_RETRY_MS)
        if (this.stopping) return
      }
      return this.store.succeed(id, size)
    } finally {
      this.reservedResultBytes -= size
    }
  }
}
