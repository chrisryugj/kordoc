/** kordoc CLI 명령: 상주 파싱 워커 (parse-worker) */

import { resolve } from "path"
import type { ParseOptions, ParseResult } from "../types.js"
import { VERSION, sanitizeError, classifyError, routeConsoleToStderr } from "../utils.js"
import type { Command } from "commander"
import { parseWorkerFile } from "./worker-parse.js"
import { stringifyWithBase64 } from "../shared/bytes-json.js"

/** 요청·응답 필드가 바뀌면 올린다. 호스트가 ready 줄로 호환을 판단한다 */
export const PARSE_WORKER_PROTOCOL = 1

interface ParseWorkerRequest {
  id?: number
  cmd?: string
  file?: string
  /** false 면 이미지 바이트를 싣지 않는다 (ParseOptions.images) */
  images?: boolean
  /** "off"(자동 인식도 끔) | "auto"(OCR 필요 페이지만) | "force"(전 페이지) */
  ocr?: "off" | "auto" | "force"
  formulaOcr?: boolean
  password?: string | null
}

export function workerOptions(req: ParseWorkerRequest & { file: string }) {
  const absPath = resolve(req.file)
  const options: ParseOptions & { filePath: string } = { filePath: absPath }
  if (req.images === false) options.images = false
  if (req.ocr === "force") options.ocr = "force"
  else if (req.ocr === "auto") options.ocr = true
  else if (req.ocr === "off") options.ocr = false
  if (req.formulaOcr) options.formulaOcr = true
  if (req.password) options.password = req.password
  return options
}

async function parseOne(req: ParseWorkerRequest & { file: string }): Promise<ParseResult> {
  const options = workerOptions(req)
  return parseWorkerFile(options.filePath, options)
}

export function registerWorkerCommands(program: Command): void {
  program
    .command("parse-worker")
    .description("상주 파싱 워커: stdin NDJSON 요청 → 한 줄 JSON 응답 (프로세스 유지, 파일마다 node 를 새로 띄우는 비용 제거)")
    .option("--protocol <version>", "프로토콜 버전: 1(기본) | 2(Java·Python SDK — ParseOptions·이미지 파일 전송, docs/parse-worker-protocol.md)", "1")
    .option("--max-request-bytes <n>", "protocol 2: 요청 한 줄 상한 바이트")
    .option("--max-response-bytes <n>", "protocol 2: 응답 한 줄 상한 바이트")
    .action(async (opts: { protocol: string; maxRequestBytes?: string; maxResponseBytes?: string }) => {
      if (opts.protocol === "2") {
        if (process.connected) process.once("disconnect", () => process.exit(0))
        const limit = (v: string | undefined, name: string): number | undefined => {
          if (v === undefined) return undefined
          const n = Number(v)
          if (!/^\d+$/.test(v) || !Number.isSafeInteger(n) || n < 1) {
            process.stderr.write(`[kordoc] ${name} 는 양의 정수여야 합니다: ${v}\n`)
            process.exit(2)
          }
          return n
        }
        const maxRequestBytes = limit(opts.maxRequestBytes, "--max-request-bytes")
        const maxResponseBytes = limit(opts.maxResponseBytes, "--max-response-bytes")
        routeConsoleToStderr()
        const { runParseWorkerV2 } = await import("./parse-worker-v2.js")
        await runParseWorkerV2({ maxRequestBytes, maxResponseBytes })
        process.exit(0)
      }
      if (opts.protocol !== "1") {
        // CLI 단건 실행 등으로 조용히 대체하지 않는다 — 호스트가 엔진 버전 불일치를 바로 알게
        process.stderr.write(`[kordoc] 지원하지 않는 parse-worker protocol: ${opts.protocol} (1, 2)\n`)
        process.exit(2)
      }
      // 프로토콜(NDJSON, 한 줄 = 한 메시지):
      //  시작 {"ready":true,"version":"4.14.3","protocol":1}
      //  요청 {"id":1,"file":"a.hwpx","images":false,"ocr":"off","formulaOcr":false,"password":null}
      //  응답 {"id":1,"rss":123456789,"result":{…}}: result 는 --format json 과 같은 ParseResult (실패도 success:false 로)
      //       {"id":1,"error":"…"}: 요청 자체가 잘못됐을 때
      //  {"cmd":"quit"} 또는 stdin 닫힘으로 종료. rss 는 호스트가 워커 교체 시점을 정하는 데 쓴다.
      // pdfjs 등이 console 로 찍는 경고가 stdout 프로토콜 줄을 깨지 않게 stderr 로 돌린다
      routeConsoleToStderr()
      // 요청 한 줄 상한은 protocol 2 와 같다: 종전 readline 은 줄바꿈 없는 입력을 끝없이 모아 워커 메모리가 입력만큼 늘었다
      const { readLines, DEFAULT_MAX_REQUEST_BYTES } = await import("./parse-worker-v2.js")
      // 이미지 바이트는 --format json 과 같게 base64 로
      const write = (o: unknown): void => void process.stdout.write(stringifyWithBase64(o) + "\n")
      write({ ready: true, version: VERSION, protocol: PARSE_WORKER_PROTOCOL })
      for await (const { line, tooLarge } of readLines(process.stdin, DEFAULT_MAX_REQUEST_BYTES)) {
        if (tooLarge) { write({ error: `요청이 상한(${DEFAULT_MAX_REQUEST_BYTES}바이트)을 넘습니다` }); continue }
        const t = line!.trim()
        if (!t) continue
        let req: ParseWorkerRequest
        // 비JSON 라인도 응답은 낸다. 무음 삼킴이면 id 를 기다리는 호스트가 영구 대기
        try { req = JSON.parse(t) } catch { write({ error: "잘못된 JSON 라인" }); continue }
        if (req === null || typeof req !== "object") { write({ error: "JSON 객체가 아닙니다" }); continue }
        if (req.cmd === "quit") break
        const id = req.id
        if (typeof req.file !== "string" || !req.file) { write({ id, error: "file 필수" }); continue }
        const result = await parseOne({ ...req, file: req.file })
        try {
          write({ id, rss: process.memoryUsage.rss(), result })
        } catch (err) {
          // 직렬화 한계(이미지 수백 장 base64 등, #65)는 실패 JSON 계약으로
          write({ id, rss: process.memoryUsage.rss(), result: { success: false, fileType: result.fileType, error: sanitizeError(err), code: classifyError(err) } })
        }
      }
      // 파이프 stdout 은 맥·윈도에서 비동기라 바로 exit 하면 마지막 응답이 잘린다. 다 비운 뒤 끝낸다.
      // pdfjs 등이 남긴 핸들이 있어도 워커는 끝낸다 (호스트가 죽어 stdin 이 닫힌 경우의 고아 방지)
      await new Promise<void>((done) => process.stdout.write("", () => done()))
      process.exit(0)
    })
}
