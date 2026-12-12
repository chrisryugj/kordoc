// 62차: chunked 업로드의 1바이트 조각마다 대기 용량 SQL 집계와 파일 쓰기를 불러 512KiB 에 서버 CPU 8초가 들었다.
import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { budget } from "./time-budget.ts"
import { fixture, poll, start, testOptions, upload } from "./review62-serve-helpers.ts"

/** body 를 chunk 바이트씩 chunked 조각으로 보내고 응답 머리 첫 줄과 Location 을 돌려준다 */
async function chunkedUpload(url: string, body: Buffer, chunk: number, headers = "") {
  const { hostname, port } = new URL(url)
  const socket = connect(Number(port), hostname)
  socket.on("error", () => {})
  try {
    await once(socket, "connect", { signal: AbortSignal.timeout(5_000) })
    let reply = ""
    const done = new Promise<void>(resolve => socket.setEncoding("utf8").on("data", data => {
      reply += data
      if (reply.includes("}")) resolve()
    }))
    socket.write(`POST /v1/jobs HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/octet-stream\r\n${headers}Transfer-Encoding: chunked\r\n\r\n`)
    const pieces: Buffer[] = []
    for (let at = 0; at < body.length; at += chunk) {
      const part = body.subarray(at, at + chunk)
      pieces.push(Buffer.from(part.length.toString(16) + "\r\n"), part, Buffer.from("\r\n"))
      if (pieces.length >= 3 * 4096) {
        if (!socket.write(Buffer.concat(pieces))) await once(socket, "drain")
        pieces.length = 0
      }
    }
    pieces.push(Buffer.from("0\r\n\r\n"))
    socket.write(Buffer.concat(pieces))
    await done
    return { status: reply.split("\r\n")[0], location: /\r\nlocation: (\S+)/i.exec(reply)?.[1] }
  } finally {
    socket.destroy()
  }
}

test("1-byte chunked uploads do not cost a database query and a write per byte", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir)
  try {
    const started = Date.now()
    const { status } = await chunkedUpload(server.url, Buffer.alloc(256 * 1024, "x"), 1)
    const elapsed = Date.now() - started
    assert.match(status, / 202 /)
    assert.ok(elapsed < budget(1_500), `256KiB in 1-byte chunks took ${elapsed}ms`)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("small chunked pieces store the same bytes and idempotency digest", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir)
  try {
    const bytes = await readFile(fixture)
    const whole = await upload(server.url + "/v1/jobs", bytes, { headers: { "idempotency-key": "r62-chunks" } })
    assert.equal(whole.status, 202)
    const path = whole.headers.get("location")
    await whole.body?.cancel()
    const job = await poll(server.url + path)
    assert.equal(job.status, "succeeded")

    const pieces = await chunkedUpload(server.url, bytes, 7, "Idempotency-Key: r62-chunks\r\n")
    assert.match(pieces.status, / 202 /)
    assert.equal(pieces.location, path)
    const fresh = await chunkedUpload(server.url, bytes, 7)
    assert.ok(fresh.location)
    assert.equal((await poll(server.url + fresh.location)).result.markdown, job.result.markdown)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
