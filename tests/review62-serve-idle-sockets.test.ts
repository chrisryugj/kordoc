// 62차: 인증 전 빈 연결(요청 머리를 보내지 않음)이 maxConnections(작은 설정에서 128)를 채우면
// 토큰을 가진 정상 요청이 headersTimeout(10초) 동안 ECONNRESET 이었다.
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { connect, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { budget } from "./time-budget.ts"
import { start, testOptions } from "./review62-serve-helpers.ts"

const token = "review62-idle-socket-token-01"
const missing = "/v1/jobs/00000000-0000-4000-8000-000000000000"

async function openIdle(url: string) {
  const { hostname, port } = new URL(url)
  const socket = connect(Number(port), hostname)
  socket.on("error", () => {})
  await new Promise(resolve => socket.once("connect", resolve))
  return socket
}

test("idle unauthenticated sockets cannot crowd out an authenticated request", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, ["--max-uploads", "1", "--max-jobs", "1"], { token })
  const sockets: Socket[] = []
  try {
    for (let i = 0; i < 140; i++) sockets.push(await openIdle(server.url))
    await delay(300)
    const probe = await fetch(server.url + missing, {
      headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3_000),
    })
    assert.equal(probe.status, 404)
    await probe.body?.cancel()
    assert.ok(sockets[0].destroyed || sockets[0].readableEnded, "the oldest idle socket should be closed first")
  } finally {
    for (const socket of sockets) socket.destroy()
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a socket that never sends a request head is closed quickly", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir)
  let socket: Socket | undefined
  try {
    socket = await openIdle(server.url)
    const started = Date.now()
    const closed = await Promise.race([
      new Promise<boolean>(resolve => socket!.once("close", () => resolve(true))),
      delay(budget(8_000), false),
    ])
    assert.ok(closed, `idle socket still open after ${Date.now() - started}ms`)
  } finally {
    socket?.destroy()
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
