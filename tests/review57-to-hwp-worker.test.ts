/**
 * 57차 리뷰 H5: hwpxToHwp(@rhwp/core 0.9.0 동기 wasm)가 큰 문서에서 초선형이라(원고 6만 자 17.8초, 12만 자 200초 넘음) 도는 동안
 * 이벤트 루프를 막았다. MCP 서버 전체가 멈추고 10분 상한 타이머도 못 돌았다. worker: true 면 worker 스레드에서 돌리고,
 * 시간 상한·취소 신호에 스레드를 끝낸다(MCP generate_document·CLI 경로가 쓴다).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, hwpxToHwp, parse } from "../src/index.js"
import { budget } from "./time-budget.js"

const bigTable = async () => {
  const row = "|" + "a|".repeat(10)
  return markdownToHwpx([row, "|" + "-|".repeat(10), ...Array(1360).fill(row)].join("\n"))
}

test("hwpxToHwp worker: 같은 스레드 변환과 같은 HWP 를 내고 손실 경고도 같다", async () => {
  const hwpx = await markdownToHwpx("# 제목\n\n본문 **굵게**\n\n| a | b |\n|---|---|\n| 1 | 2 |")
  const w1: string[] = [], w2: string[] = []
  const a = await hwpxToHwp(hwpx, { warnings: w1 })
  const b = await hwpxToHwp(hwpx, { warnings: w2, worker: true })
  assert.deepEqual(w2, w1)
  const pa = await parse(a), pb = await parse(b)
  assert.ok(pa.success && pb.success)
  if (pa.success && pb.success) assert.equal(pb.markdown, pa.markdown)
  assert.equal(b.byteLength, a.byteLength)
})

test("hwpxToHwp worker: 칸 1.4만 개 표(원고 3만 자)를 옮기는 동안 이벤트 루프를 막지 않는다", async () => {
  const hwpx = await bigTable()
  await hwpxToHwp(await markdownToHwpx("가"), { worker: true })
  let lag = 0
  const t0 = performance.now()
  const tick = setTimeout(() => { lag = performance.now() - t0 }, 50)
  const out = await hwpxToHwp(hwpx, { worker: true })
  clearTimeout(tick)
  // 고치기 전(같은 스레드): 3.9초 동안 타이머가 돌지 못했다
  assert.ok(lag > 0 && lag < budget(1000), `타이머 지연 ${Math.round(lag)}ms`)
  assert.ok(out.byteLength > 0)
})

test("hwpxToHwp worker: 시간 상한을 넘으면 스레드를 끝내고 알린다", async () => {
  const hwpx = await bigTable()
  const t0 = performance.now()
  await assert.rejects(hwpxToHwp(hwpx, { worker: true, timeoutMs: 200 }), /시간 상한\(0초\)|시간 상한/)
  assert.ok(performance.now() - t0 < budget(2000), `${Math.round(performance.now() - t0)}ms`)
})

test("hwpxToHwp worker: 취소 신호에 스레드를 끝낸다(MCP 도구 시간 상한·요청 취소)", async () => {
  const hwpx = await bigTable()
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 150)
  const t0 = performance.now()
  await assert.rejects(hwpxToHwp(hwpx, { worker: true, signal: ac.signal }), /요청 취소/)
  assert.ok(performance.now() - t0 < budget(2000), `${Math.round(performance.now() - t0)}ms`)
  const done = new AbortController()
  done.abort()
  await assert.rejects(hwpxToHwp(hwpx, { worker: true, signal: done.signal }), /요청 취소/)
})
