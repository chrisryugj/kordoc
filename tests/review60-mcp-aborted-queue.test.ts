/**
 * 60차 리뷰: heavyTool 의 차례 기다리기(acquire)가 이미 취소된 signal 로 들어오면 abort 사건이 다시 오지 않아, 칸이 빌 때까지
 * 기다렸다가 본문을 끝까지 돌렸다(응답은 "취소되어 멈췄습니다", 칸은 본문이 끝날 때까지 차지). 칸이 비어 있으면 바로 본문을 돌렸다.
 * 차례에 들기 전에 signal.aborted 를 본다
 */
import { test, after } from "node:test"
import assert from "node:assert/strict"
import { heavyTool, runningTools, TOOL_CONCURRENCY } from "../src/mcp/limits.js"

const keepAlive = setInterval(() => {}, 1_000)
after(() => clearInterval(keepAlive))
const ok = (text: string) => ({ content: [{ type: "text" as const, text }] })

test("heavyTool: 이미 취소된 호출은 칸을 기다리지도 본문을 돌리지도 않는다", async () => {
  let open!: () => void
  const gate = new Promise<void>(r => { open = r })
  const jobs = Array.from({ length: TOOL_CONCURRENCY }, () => heavyTool(undefined, async () => { await gate; return ok("끝") }))
  assert.equal(runningTools(), TOOL_CONCURRENCY)
  let ran = 0
  const res = await Promise.race([
    heavyTool({ signal: AbortSignal.abort() }, async () => { ran++; return ok("돌았다") }),
    new Promise<"waiting">(r => setTimeout(() => r("waiting"), 300)),
  ])
  open()
  await Promise.all(jobs)
  assert.notEqual(res, "waiting", "칸이 빌 때까지 기다렸다")
  assert.equal(ran, 0)
  assert.equal(res !== "waiting" && res.isError, true)
  // 칸이 비어 있어도 돌리지 않는다
  const idle = await heavyTool({ signal: AbortSignal.abort() }, async () => { ran++; return ok("돌았다") })
  assert.equal(idle.isError, true)
  assert.equal(ran, 0)
  assert.equal(runningTools(), 0)
})
