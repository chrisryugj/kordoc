/**
 * kordoc MCP 무거운 도구(파싱·렌더·변환·생성·검수)의 취소·시간 상한·동시 실행 상한 (55차 리뷰).
 * 클라이언트가 취소(notifications/cancelled)하거나 시간 상한을 넘은 호출은 바로 오류로 답하고, 같은 신호를 parse 의 `signal` 로 넘겨
 * 쪽 사이에서 멈춘다. 신호를 보지 않는 일(렌더·변환)은 끝날 때까지 칸을 차지해 동시에 도는 일이 상한을 넘지 않고, 멈춘 호출은 파일을 쓰지 않는다.
 * 종전엔 0.3초 만에 취소한 2,000쪽 PDF 파싱이 CPU 9.6초를 더 썼고, 수식 OCR 파싱 4개를 함께 부르면 수식 모델이 4벌 올라갔다
 */
import { AsyncLocalStorage } from "node:async_hooks"
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { KordocError } from "../utils.js"

/** 한 호출의 시간 상한(차례 기다림 포함) */
export const TOOL_TIME_LIMIT_MS = 10 * 60_000
/** 무거운 도구를 동시에 돌리는 수. 넘는 호출은 차례를 기다린다 */
export const TOOL_CONCURRENCY = 2

let running = 0
const waiting: Array<() => void> = []
/** 도는 호출의 신호: 쓰기(writeOutputFile)가 멈춘 호출인지 본다 */
const current = new AsyncLocalStorage<AbortSignal>()

/** 지금 무거운 도구로 도는 수(시험용) */
export const runningTools = (): number => running

function acquire(signal: AbortSignal): Promise<void> {
  // 이미 멈춘 호출은 abort 사건이 다시 오지 않는다: 종전엔 칸이 빌 때까지 기다렸다가 본문을 끝까지 돌렸다
  if (signal.aborted) return Promise.reject(signal.reason)
  if (running < TOOL_CONCURRENCY) {
    running++
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const go = () => { signal.removeEventListener("abort", drop); resolve() }
    const drop = () => { waiting.splice(waiting.indexOf(go), 1); reject(signal.reason) }
    waiting.push(go)
    signal.addEventListener("abort", drop, { once: true })
  })
}

/** 칸을 기다리는 다음 호출에 그대로 넘기거나 비운다 */
function release(): void {
  const next = waiting.shift()
  if (next) next()
  else running--
}

/** 멈춘(취소·시간 상한) 호출이면 쓰지 않는다 */
export function assertToolActive(): void {
  if (current.getStore()?.aborted) throw new KordocError("취소되었거나 시간 상한을 넘은 호출이라 파일을 쓰지 않습니다")
}

/**
 * 도구 본문을 차례·시간 상한·취소 아래에서 돌린다. extra 는 SDK 가 넘기는 요청 정보(signal), 없으면(시험의 직접 호출) 시간 상한만.
 * 본문은 받은 signal 을 parse 에 넘긴다
 */
export async function heavyTool(
  extra: { signal?: AbortSignal } | undefined,
  run: (signal: AbortSignal) => Promise<CallToolResult>,
  limitMs = TOOL_TIME_LIMIT_MS,
): Promise<CallToolResult> {
  const timeout = AbortSignal.timeout(limitMs)
  const signal = extra?.signal ? AbortSignal.any([extra.signal, timeout]) : timeout
  const stopped = (): CallToolResult => ({
    content: [{
      type: "text",
      text: timeout.aborted
        ? `작업이 시간 상한(${Math.round(limitMs / 1000)}초)을 넘어 멈췄습니다. 쪽 범위(pages)를 줄이거나 문서를 나눠 다시 시도하세요.`
        : "요청이 취소되어 작업을 멈췄습니다.",
    }],
    isError: true,
  })
  try {
    await acquire(signal)
  } catch {
    return stopped()
  }
  const work = current.run(signal, () => run(signal))
  work.then(release, release)
  const halted = new Promise<null>(resolve => {
    if (signal.aborted) resolve(null)
    else signal.addEventListener("abort", () => resolve(null), { once: true })
  })
  return (await Promise.race([work, halted])) ?? stopped()
}
