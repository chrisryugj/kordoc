// kordoc serve 의 HTTP 응답·요청 검사 도우미(server.ts 에서 나눔): 오류 응답, 루프백 판정, 쿼리 옵션 검사, 본문 읽기
import type { IncomingMessage, ServerResponse } from "node:http"
import { isIP } from "node:net"
import { queryOptions } from "./types.js"

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfter = 1) {
    super(message)
  }
}

export function capacity(retryAfter?: number) {
  return new HttpError(503, "CAPACITY", "The service is at capacity. Retry later.", retryAfter)
}

/** 요청 하나가 겪는 일시적 자원 부족(디스크·할당량·열린 파일 수). 서비스를 멈추지 않고 503 으로 답한다 */
export function isResourceLimit(error: unknown): boolean {
  return error instanceof Error && "code" in error &&
    (error.code === "ENOSPC" || error.code === "EDQUOT" || error.code === "EMFILE" || error.code === "ENFILE")
}

export function sendJson(res: ServerResponse, status: number, body: unknown, close = false) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(close ? { Connection: "close" } : {}),
  })
  res.end(JSON.stringify(body))
}

export function sendError(res: ServerResponse, error: HttpError) {
  if (res.destroyed || res.writableEnded) return
  if (error.status === 503 || error.status === 429) res.setHeader("Retry-After", String(error.retryAfter))
  sendJson(res, error.status, { error: { code: error.code, message: error.message } }, true)
}

export function isLoopback(host: string) {
  if (host === "localhost" || isIP(host) === 4 && host.startsWith("127.")) return true
  return isIP(host) === 6 && new URL(`http://[${host.split("%", 1)[0]}]`).hostname === "[::1]"
}

export function isLoopbackHeader(header: string | undefined) {
  const host = /^([A-Za-z\d.-]+|\[[A-Fa-f\d:]+\])(?::\d{1,5})?$/.exec(header ?? "")?.[1]
  return !!host && isLoopback(host.toLowerCase().replace(/^\[|\]$/g, ""))
}

export function checkedOptions(url: URL) {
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

/**
 * 요청 본문을 조각마다 준다. 본문이 끝나거나 연결이 끊기거나 stop 이 울리면 끝나고, 요청과 소켓은 그대로 둔다.
 * req.iterator() 는 다음 조각을 기다리는 동안 멈출 길이 없고, 응답을 보낸 뒤에는 소켓이 닫혀도 Node 가 그 요청을 끝내 주지 않는다
 */
export async function* bodyChunks(req: IncomingMessage, stop: AbortSignal): AsyncGenerator<unknown, void> {
  let wake = () => {}
  const woken = () => wake()
  const events = ["readable", "end", "error", "close"]
  for (const event of events) req.on(event, woken)
  stop.addEventListener("abort", woken)
  try {
    while (!stop.aborted && !req.destroyed) {
      const chunk: unknown = req.read()
      if (chunk !== null) yield chunk
      else if (req.readableEnded) return
      else await new Promise<void>(resolve => { wake = resolve })
    }
  } finally {
    for (const event of events) req.off(event, woken)
    stop.removeEventListener("abort", woken)
  }
}
