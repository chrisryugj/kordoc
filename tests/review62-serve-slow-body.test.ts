// 62차: GET 에 본문(Content-Length)을 붙이고 조금씩 흘리면, 응답 뒤 keep-alive 로 남은 본문을 버리며 연결을 끝없이 잡았다.
// requestTimeout 0 이고 소켓 유휴 시간(60초)은 바이트가 올 때마다 새로 잰다(75초 실측: 클라이언트가 끊을 때까지 열림).
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { once } from "node:events"
import { connect, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { budget } from "./time-budget.ts"
import { start, submitJob, testOptions } from "./review62-serve-helpers.ts"

test("a GET that trickles a body is rejected and closed", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, ["--upload-timeout-ms", "1000"])
  const { hostname, port } = new URL(server.url)
  let socket: Socket | undefined
  let reply = ""
  let trickle: NodeJS.Timeout | undefined
  try {
    const path = await submitJob(server.url, "z")
    socket = connect(Number(port), hostname)
    socket.on("error", () => {})
    socket.setEncoding("utf8").on("data", chunk => { reply += chunk })
    await once(socket, "connect", { signal: AbortSignal.timeout(5_000) })
    socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 100000000\r\n\r\n`)
    const started = Date.now()
    const open = socket
    trickle = setInterval(() => { if (!open.destroyed) open.write("x") }, 200)
    const closed = await Promise.race([
      new Promise<boolean>(resolve => open.once("close", () => resolve(true))),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), budget(6_000))),
    ])
    assert.ok(closed, `connection still open after ${Date.now() - started}ms of trickled GET body`)
    assert.match(reply, /^HTTP\/1\.1 400 /)
    assert.match(reply, /INVALID_REQUEST/)
  } finally {
    clearInterval(trickle)
    socket?.destroy()
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a GET without a body still answers", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir)
  try {
    const path = await submitJob(server.url, "z")
    const lookup = await fetch(server.url + path, { headers: { "content-length": "0" } })
    assert.equal(lookup.status, 200)
    await lookup.body?.cancel()
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
