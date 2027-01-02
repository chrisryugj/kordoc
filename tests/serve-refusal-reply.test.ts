// 본문을 보내는 중인 요청을 거절해도 클라이언트가 응답을 받는다. 종전엔 응답 직후 소켓을 닫아, 아직 받지 않은 본문이 있으면 연결이 RST 로
// 끊기고 클라이언트가 응답까지 잃었다(맥에서 60번에 3번, 느린 Windows 러너에서는 0.2초에 1바이트씩 보내는 본문에도).
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { once } from "node:events"
import type { IncomingMessage } from "node:http"
import { connect, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { test } from "node:test"
import { bodyChunks } from "../src/serve/http.ts"
import { poll, start, submitJob, testOptions } from "./review62-serve-helpers.ts"

const TRIES = 8
const CHUNK = Buffer.alloc(65_536, 120)
const POST = "POST /v1/jobs HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/octet-stream\r\n"

/** 서버가 닫을 때까지 본문을 쉬지 않고 보내는 클라이언트: 받은 응답과 소켓 오류 코드 */
function push(url: string, head: string, more = CHUNK): Promise<{ reply: string; error: string }> {
  const { hostname, port } = new URL(url)
  return new Promise(resolve => {
    let reply = "", error = ""
    const socket = connect(Number(port), hostname, () => {
      socket.write(head)
      // 1,000번마다 이벤트 루프에 넘긴다. 서버가 더 빨리 받으면 write 가 늘 true 라 반복이 끝나지 않고, 그동안 이 클라이언트는 온 응답을 읽지 못한다(Windows CI)
      const pump = (): void => {
        for (let i = 0; i < 1_000; i++) {
          if (!socket.writable) return
          if (!socket.write(more)) { socket.once("drain", pump); return }
        }
        setImmediate(pump)
      }
      pump()
    })
    const limit = setTimeout(() => socket.destroy(new Error("still open")), 20_000)
    socket.setEncoding("latin1").on("data", chunk => { reply += chunk })
    socket.on("error", (e: NodeJS.ErrnoException) => { error = e.code ?? e.message })
    socket.on("close", () => { clearTimeout(limit); resolve({ reply, error }) })
  })
}

for (const [name, status, head] of [
  ["GET with a body", 400, "GET /v1/jobs/x HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 1000000000\r\n\r\n"],
  ["Content-Length over the limit", 413, `${POST}Content-Length: 1000000000\r\n\r\n`],
  ["chunked upload over the limit", 413, `${POST}Transfer-Encoding: chunked\r\n\r\nFFFFFFF\r\n`],
] as const) {
  test(`the refusal reaches a client that is still sending: ${name}`, testOptions, async () => {
    const dir = await mkdtemp(join(tmpdir(), "kordoc-refusal-"))
    const server = await start(dir, ["--max-upload-bytes", "100000"])
    try {
      for (let i = 0; i < TRIES; i++) {
        const { reply, error } = await push(server.url, head)
        assert.equal(error, "", `try ${i + 1}: ${reply.slice(0, 40)}`)
        assert.match(reply, new RegExp(`^HTTP/1\\.1 ${status} `))
      }
    } finally {
      await server.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })
}

test("a busy client that starts reading two seconds later still gets the refusal", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-refusal-"))
  const server = await start(dir)
  try {
    const { hostname, port } = new URL(server.url)
    const reply = await new Promise<string>(resolve => {
      let got = ""
      const socket = connect(Number(port), hostname, () => { socket.write(`${POST}Content-Length: 1000000000\r\n\r\n`) })
      socket.pause() // 연결되자마자 읽어 두지 않게
      const more = setInterval(() => { if (socket.writable) socket.write(CHUNK) }, 20)
      setTimeout(() => socket.setEncoding("latin1").on("data", chunk => { got += chunk }).resume(), 2_000)
      socket.on("error", () => {}).on("close", () => { clearInterval(more); resolve(got) })
    })
    assert.match(reply, /^HTTP\/1\.1 413 /)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("the upload timeout reply reaches a client that keeps sending, and the upload slot is released", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-refusal-"))
  const server = await start(dir, ["--upload-timeout-ms", "300", "--max-uploads", "1"])
  try {
    for (let i = 0; i < 3; i++) {
      const { reply, error } = await push(server.url, `${POST}Transfer-Encoding: chunked\r\n\r\n`, Buffer.from("1\r\nx\r\n"))
      assert.equal(error, "", `try ${i + 1}: ${reply.slice(0, 40)}`)
      assert.match(reply, /^HTTP\/1\.1 408 /)
    }
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("an upload that stops sending frees its slot as soon as it times out", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-refusal-"))
  const server = await start(dir, ["--upload-timeout-ms", "300", "--max-uploads", "1"])
  const sockets: Socket[] = []
  try {
    const { hostname, port } = new URL(server.url)
    for (const first of ["", "1\r\nx\r\n"]) {
      const socket = connect({ port: Number(port), host: hostname, allowHalfOpen: true })
      sockets.push(socket)
      socket.on("error", () => {}).write(`${POST}Transfer-Encoding: chunked\r\n\r\n${first}`)
      const [reply] = await once(socket, "data")
      assert.match(String(reply), /^HTTP\/1\.1 408 /)
      await submitJob(server.url, "z") // 멈춘 클라이언트가 연결을 놓지 않아도 하나뿐인 자리가 비어 있다
    }
  } finally {
    for (const socket of sockets) socket.destroy()
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("reading a body stops on request, at the end and when the connection drops, and leaves the stream alone", testOptions, async () => {
  for (const how of ["stop", "end", "drop"] as const) {
    const body = new Readable({ read() {} }), stop = new AbortController(), got: string[] = []
    body.push("ab")
    const read = (async () => { for await (const chunk of bodyChunks(body as IncomingMessage, stop.signal)) got.push(String(chunk)) })()
    await new Promise(resolve => setTimeout(resolve, 20)) // 다음 조각을 기다리는 중
    if (how === "stop") stop.abort()
    else if (how === "end") body.push("cd"), body.push(null)
    else body.destroy()
    await read
    assert.deepEqual([how, got.join(""), body.readableEnded, body.destroyed], [how, how === "end" ? "abcd" : "ab", how === "end", how !== "stop"])
    assert.equal(body.listenerCount("readable") + body.listenerCount("error"), 0)
  }
})

test("requests that follow a refused one on the same connection are not served", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-refusal-"))
  const server = await start(dir)
  try {
    const { hostname, port } = new URL(server.url)
    const job = await submitJob(server.url, "z")
    await poll(server.url + job)
    const reply = await new Promise<string>(resolve => {
      let got = ""
      const socket = connect({ port: Number(port), host: hostname, allowHalfOpen: true }, () => {
        socket.write(`GET ${job} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 4\r\n\r\nab`)
      })
      // 거절 응답과 서버의 닫기(FIN)를 받은 뒤에 남은 본문과 다음 요청을 보낸다
      socket.on("end", () => {
        socket.write(`cdDELETE ${job} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`)
        setTimeout(() => socket.destroy(), 300)
      })
      socket.setEncoding("latin1").on("data", chunk => { got += chunk })
      socket.on("error", () => {})
      socket.on("close", () => resolve(got))
    })
    assert.equal(reply.match(/HTTP\/1\.1 \d+/g)?.join(), "HTTP/1.1 400")
    const left = await fetch(server.url + job)
    assert.equal(left.status, 200, await left.text())
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("refused connections that never finish their body cannot crowd out an authenticated request", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-refusal-"))
  const token = "refusal-reply-token-0001"
  const server = await start(dir, ["--max-uploads", "1", "--max-jobs", "1"], { token })
  const { hostname, port } = new URL(server.url)
  const sockets: Socket[] = []
  try {
    // 토큰을 보기 전에 거절되는 요청(Origin)의 머리만 보내고, 거절 응답과 서버의 닫기(FIN)를 받은 뒤에도 연결을 놓지 않는
    // 클라이언트 140개(연결 상한 128). 한꺼번에 열면 머리를 읽기 전에 빈 연결 상한에 걸리므로 하나씩 연다
    for (let i = 0; i < 140; i++) {
      const socket = connect({ port: Number(port), host: hostname, allowHalfOpen: true })
      sockets.push(socket)
      socket.on("error", () => {}).resume()
      socket.write(`${POST}Origin: http://example.com\r\nContent-Length: 1000\r\n\r\n`)
      await new Promise(resolve => socket.once("end", resolve).once("close", resolve))
    }
    const probe = await fetch(`${server.url}/v1/jobs/00000000-0000-4000-8000-000000000000`, {
      headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3_000),
    })
    assert.equal(probe.status, 404)
    await probe.body?.cancel()
  } finally {
    for (const socket of sockets) socket.destroy()
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
