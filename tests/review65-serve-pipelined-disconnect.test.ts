// 65차: 한 연결에 요청을 잇달아 보내고(파이프라이닝) 끊으면, 차례를 기다리던 응답은 소켓을 배정받지 못해 close 가 오지 않아 결과 파일 핸들이
// 서버가 끝날 때까지 남았고(요청 6,000건에 5,968개), 그 요청들을 기다리던 종료 처리가 끝나지 않아 도는 작업의 재시도 횟수를 돌려놓지 못했다(#338)
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { attempts, fixture, poll, start, submitJob, testOptions } from "./review62-serve-helpers.ts"
import { budget } from "./time-budget.js"

const posix = { ...testOptions, skip: testOptions.skip || (process.platform === "win32" && "orderly shutdown test requires POSIX signals") }

async function until(check: () => boolean | Promise<boolean>, message: string) {
  for (const end = Date.now() + 5_000; Date.now() < end;) {
    if (await check()) return
    await delay(10)
  }
  assert.fail(message)
}

const uploads = async (dir: string) => (await readdir(join(dir, "files"))).filter(name => name.endsWith(".upload")).length

/** 서버 프로세스가 연 결과 파일 수 */
const openResults = (pid: number) => execFileSync("lsof", ["-p", String(pid)], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  .split("\n").filter(line => line.trimEnd().endsWith(".json") && line.includes("files")).length
const hasLsof = (() => { try { execFileSync("lsof", ["-p", String(process.pid)], { stdio: "ignore" }); return true } catch { return false } })()

const post = (bytes: Buffer) => Buffer.concat([
  Buffer.from(`POST /v1/parse HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/octet-stream\r\nContent-Length: ${bytes.length}\r\n\r\n`), bytes,
])

test("serve: 잇달아 보낸 조회를 읽지 않고 끊어도 결과 파일을 닫고, 정상 종료가 도는 작업을 attempts 0 으로 대기열에 돌려놓는다 (#338)", posix, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r65-"))
  // 읽기 버퍼보다 큰 결과를 실제 워커로 만들어 두고, 작업을 놓아 주지 않는 워커로 다시 시작한다
  let server = await start(dir, ["--workers", "1"])
  try {
    const bytes = await readFile(fixture)
    const large = Array.from({ length: 8_000 }, (_, i) => `문단 ${i} 가나다라마바사아자차카타파하 가나다라마바사아자차카타파하`).join("\n\n")
    const done = await submitJob(server.url, Buffer.from(await markdownToHwpx(large)))
    await poll(server.url + done)
    assert.equal(await server.stop(), 0)
    server = await start(dir, ["--workers", "1"], { worker: "gate-second" })
    await poll(server.url + await submitJob(server.url, bytes))
    const held = await submitJob(server.url, bytes) // 워커가 놓아 주지 않는 작업
    await until(async () => await attempts(dir) === 2, "the second job did not start")

    // 맨 앞 동기 요청이 대기열에서 기다리는 동안 뒤의 조회 200건은 차례를 기다린다
    const socket = connect(Number(new URL(server.url).port), "127.0.0.1")
    await once(socket, "connect")
    socket.write(Buffer.concat([post(bytes), Buffer.from(`GET ${done} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`.repeat(200))]))
    await until(async () => await uploads(dir) === 2, "the pipelined upload was not accepted")
    if (hasLsof) await until(() => openResults(server.pid) > 0, "the pipelined lookups did not start")
    else await delay(500)
    socket.destroy()
    await until(async () => await uploads(dir) === 1, "the abandoned synchronous job was not removed")
    if (hasLsof) await until(() => openResults(server.pid) === 0, `result files still open: ${openResults(server.pid)}`)

    const stopping = Date.now()
    assert.equal(await server.stop(), 0, server.stderr())
    assert.ok(Date.now() - stopping < budget(4_000), `shutdown took ${Date.now() - stopping}ms`) // 요청 대기 상한(5초)에 기대지 않는다
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
    const db = new DatabaseSync(join(dir, "jobs.sqlite"))
    try {
      assert.deepEqual({ ...db.prepare("SELECT status, attempts FROM jobs WHERE id = ?").get(held.split("/").at(-1)) }, { status: "queued", attempts: 0 })
    } finally { db.close() }
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("serve: 차례를 기다리던 동기 요청도 연결이 끊기면 대기열에서 지운다", posix, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r65-"))
  const server = await start(dir, ["--workers", "1"], { worker: "gate-second" })
  try {
    const bytes = await readFile(fixture)
    await poll(server.url + await submitJob(server.url, bytes))
    await submitJob(server.url, bytes)
    await until(async () => await attempts(dir) === 2, "the second job did not start")
    const socket = connect(Number(new URL(server.url).port), "127.0.0.1")
    await once(socket, "connect")
    socket.write(Buffer.concat([post(bytes), post(bytes), post(bytes)]))
    await until(async () => await uploads(dir) === 4, "the pipelined uploads were not accepted")
    await delay(100)
    socket.destroy()
    await until(async () => await uploads(dir) === 1, "the abandoned synchronous jobs were not removed")
    assert.equal(await server.stop(), 0, server.stderr())
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
