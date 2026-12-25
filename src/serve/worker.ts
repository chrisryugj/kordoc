import { spawn, type ChildProcess } from "node:child_process"
import { on } from "node:events"
import type { Writable } from "node:stream"
import { z } from "zod"
import type { FileType } from "../types.js"
import { parserErrorCode, type JobErrorCode, type JobOptions } from "./types.js"
import { processRss } from "./rss.js"
import { readLines } from "../shared/read-lines.js"

const fileType = z.enum({
  hwpx: "hwpx", hwp: "hwp", hwp3: "hwp3", hwpml: "hwpml", pdf: "pdf",
  xlsx: "xlsx", xls: "xls", docx: "docx", pptx: "pptx", ppt: "ppt", odt: "odt", image: "image", unknown: "unknown",
} satisfies { [Kind in FileType]: Kind })

const ready = z.object({ ready: z.literal(true), protocol: z.literal(2), capabilities: z.array(z.string()) })
const answer = z.union([
  z.object({ id: z.number(), result: z.discriminatedUnion("success", [
    z.object({
      success: z.literal(true), markdown: z.string(), fileType,
      warnings: z.array(z.unknown()), blocks: z.array(z.unknown()).optional(),
    }),
    z.object({ success: z.literal(false), code: z.string().optional() }),
  ]) }),
  z.object({ id: z.number(), error: z.object({ code: z.string() }) }),
])

type Outcome =
  | { kind: "success"; json: string }
  | { kind: "failure"; error: JobErrorCode }
  | { kind: "retry"; error: JobErrorCode }

type WorkerConnection = {
  child: ChildProcess
  stdin: Writable
  closed: Promise<void>
  lines: ReturnType<typeof readLines>
  lastId: number
  /** RSS 상한을 넘어 서버가 끈 워커 */
  overMemory: boolean
  /** 표준 오류에 V8 힙 상한 초과("heap out of memory")가 찍혔다 */
  heapOom: boolean
  /** 표준 오류 끝 조각(조각 경계에 걸친 문구를 찾으려고) */
  stderrTail: string
}

/** 파싱 워커 메모리 상한. heapMb 는 V8 힙(--max-old-space-size), rssMb 는 상주 메모리(0 이면 감시하지 않음) */
export interface WorkerMemory {
  heapMb: number
  rssMb: number
}

const MiB = 1024 * 1024
/** 작업 중 워커 RSS 를 재는 간격 */
const RSS_SAMPLE_MS = 250
/** 작업을 마친 워커의 RSS 가 상한의 이 비율을 넘으면 다음 작업 전에 새 워커로 바꾼다(앞 작업이 남긴 메모리로 다음 작업이 상한에 걸리지 않게) */
const RSS_RECYCLE_RATIO = 0.5
const HEAP_OOM = /heap out of memory|Reached heap limit/i

const inherited = new Set([
  "PATH", "SYSTEMROOT", "WINDIR", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
  "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "NODE_OPTIONS", "NODE_PATH",
  "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "XDG_CACHE_HOME",
  "KORDOC_MODEL_CACHE", "KORDOC_ORT_PROVIDERS", "KORDOC_ORT_THREADS", "KORDOC_MLX_PYTHON", "KORDOC_OCR_PAGE_TIMEOUT_SEC", "KORDOC_MAX_UNZIP_MB", "KORDOC_ROOT",
])
class WorkerTimeout extends Error {}

export class ParseWorker {
  private connection?: WorkerConnection
  private readonly wireLimit: number

  constructor(private readonly timeoutMs: number, resultLimit: number, private readonly memory: WorkerMemory) {
    // Leave room for the protocol envelope and control frames. The server checks the exact public JSON size.
    this.wireLimit = resultLimit + 4 * 1024
  }

  async run(file: string, options: JobOptions): Promise<Outcome> {
    let timer: NodeJS.Timeout | undefined
    let watch: NodeJS.Timeout | undefined
    let connection: WorkerConnection | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new WorkerTimeout()), this.timeoutMs)
    })
    try {
      connection = this.connection ?? this.start()
      watch = this.watchMemory(connection)
      const outcome = await Promise.race([this.exchange(connection, file, options), timeout])
      clearInterval(watch)
      // Protocol 2 tracks seen IDs, so recycle workers after a bounded number of requests.
      if (this.connection?.lastId === 4_096) await this.retire()
      else if (this.memory.rssMb && ((await processRss(connection.child.pid!)) ?? 0) > this.memory.rssMb * MiB * RSS_RECYCLE_RATIO) await this.retire()
      return outcome
    } catch (error) {
      clearInterval(watch)
      if (connection) {
        connection.child.kill("SIGKILL")
        await connection.closed
      }
      await this.retire()
      // 메모리 상한(RSS 감시가 끈 워커·V8 힙 상한 초과)은 다시 시도해도 같다: 그 작업을 실패로
      if (connection && (connection.overMemory || connection.heapOom)) return { kind: "failure", error: "WORKER_MEMORY_LIMIT" }
      return { kind: "retry", error: error instanceof WorkerTimeout ? "WORKER_TIMEOUT" : "WORKER_FAILED" }
    } finally {
      clearTimeout(timer)
      clearInterval(watch)
    }
  }

  /** 작업 중 워커 RSS 를 일정 간격으로 재고 상한을 넘으면 워커를 끈다(응답을 기다리던 exchange 가 끊겨 run 이 실패로 낸다) */
  private watchMemory(connection: WorkerConnection): NodeJS.Timeout | undefined {
    if (!this.memory.rssMb) return undefined
    let sampling = false
    const timer = setInterval(() => {
      if (sampling) return
      sampling = true
      void processRss(connection.child.pid!).then(rss => {
        sampling = false
        if (rss !== undefined && rss > this.memory.rssMb * MiB && !connection.overMemory) {
          connection.overMemory = true
          connection.child.kill("SIGKILL")
        }
      })
    }, RSS_SAMPLE_MS)
    timer.unref()
    return timer
  }

  async retire() {
    const connection = this.connection
    if (!connection) return
    connection.child.kill("SIGKILL")
    await connection.closed
  }

  private start(): WorkerConnection {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => inherited.has(key.toUpperCase())))
    // 힙 상한은 서버 실행 인자·NODE_OPTIONS 의 값보다 뒤에 두어 이 값이 쓰인다
    const child = spawn(process.execPath, [
      ...process.execArgv, `--max-old-space-size=${this.memory.heapMb}`,
      process.argv[1], "parse-worker", "--protocol", "2", "--max-response-bytes", String(this.wireLimit),
    ], { stdio: ["pipe", "pipe", "pipe", "ipc"], env: { ...env, KORDOC_OFFLINE: "1", KORDOC_NO_HANCOM: "1" }, windowsHide: true })
    child.on("error", () => {})
    const { stdin, stdout, stderr } = child
    if (!stdin || !stdout || !stderr) {
      child.kill("SIGKILL")
      throw new Error("Could not open worker pipes")
    }
    stdin.on("error", () => {})
    stderr.on("error", () => {})
    // 응답 한 줄은 \n 으로만 끝난다. 종전 node:readline 은 본문의 U+2028·U+2029 에서도 줄을 나눠, 그 글자가 든 문서가 늘 WORKER_FAILED 였다.
    // stdout 을 바로 for await 로 읽지 않는다: 읽다 만 바이트가 남으면 끝난 워커의 close 가 오지 않아 closed 를 끝없이 기다린다
    const chunks = on(stdout, "data", { close: ["end", "close"] } as { signal?: AbortSignal })
    const lines = readLines((async function* () { for await (const [chunk] of chunks) yield chunk as Buffer })(), this.wireLimit)
    const closed = new Promise<void>(resolve => child.once("close", () => {
      if (this.connection?.child === child) this.connection = undefined
      resolve()
    }))
    let bytes = 0
    stdout.on("data", (chunk: Buffer) => {
      const newline = chunk.indexOf(10)
      if (bytes + (newline === -1 ? chunk.length : newline) > this.wireLimit) child.kill("SIGKILL")
      bytes = newline === -1 ? bytes + chunk.length : chunk.length - chunk.lastIndexOf(10) - 1
    })
    const connection: WorkerConnection = { child, stdin, closed, lines, lastId: 0, overMemory: false, heapOom: false, stderrTail: "" }
    // 표준 오류는 버리고 힙 상한 초과 문구만 찾는다(그 뒤에 수 KB 의 스택이 찍힌다)
    stderr.setEncoding("utf8").on("data", (chunk: string) => {
      const text = connection.stderrTail + chunk
      if (HEAP_OOM.test(text)) connection.heapOom = true
      connection.stderrTail = text.slice(-64)
    })
    this.connection = connection
    return connection
  }

  private async exchange(connection: WorkerConnection, file: string, options: JobOptions): Promise<Outcome> {
    const next = async () => {
      const frame = await connection.lines.next()
      if (frame.done || frame.value.line === undefined) throw new Error("Invalid worker frame")
      const value: unknown = JSON.parse(frame.value.line)
      return value
    }

    if (connection.lastId === 0) {
      const hello = ready.parse(await next())
      if (!hello.capabilities.includes("parse")) throw new Error("Worker lacks parse capability")
    }
    const id = ++connection.lastId
    const includeBlocks = options.blocks === "true"
    const request = JSON.stringify({
      id, cmd: "parse", file,
      transport: { result: includeBlocks ? "blocks" : "markdown" },
      options: {
        images: false,
        ocr: options.ocr === "force" ? "force" : options.ocr === "true",
        pages: options.pages,
      },
    })
    await new Promise<void>((resolve, reject) => {
      connection.stdin.write(request + "\n", error => error ? reject(error) : resolve())
    })
    const message = answer.parse(await next())
    if (message.id !== id) throw new Error("Unexpected worker response ID")
    if ("error" in message) {
      if (message.error.code === "RESPONSE_TOO_LARGE") return { kind: "failure", error: "RESULT_TOO_LARGE" }
      throw new Error("Invalid worker response")
    }
    if (!message.result.success) {
      const code = parserErrorCode.safeParse(message.result.code)
      return { kind: "failure", error: code.success ? code.data : "PARSE_ERROR" }
    }
    const { markdown, fileType, warnings, blocks } = message.result
    if (includeBlocks && blocks === undefined) throw new Error("Worker response is missing blocks")
    const json = JSON.stringify({ markdown, fileType, warnings, ...(includeBlocks ? { blocks } : {}) })
    return { kind: "success", json }
  }
}
