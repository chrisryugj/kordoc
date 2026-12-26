import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { poll, start, submitJob, testOptions, upload } from "./review62-serve-helpers.ts"
import { budget } from "./time-budget.ts"

// 바로 받는 요청도 이 시간 안에 끝나야 한다: 느린 CI 실행기에서는 500ms 를 넘겼다
const limits = ["--workers", "1", "--max-retained-jobs", "1", "--sync-timeout-ms", String(budget(500)), "--job-ttl-ms", "600000"]

async function expectCapacity(response: Response) {
  assert.equal(response.status, 503)
  assert.equal(response.headers.get("location"), null)
  assert.equal((await response.json()).error.code, "CAPACITY")
  const retry = Number(response.headers.get("retry-after"))
  assert.ok(retry > 0)
  return retry
}

test("a full store declines running and queued timeouts but still permits direct results", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-retention-"))
  const server = await start(dir, limits, { worker: "gate-second" })
  try {
    const original = await submitJob(server.url, "one")
    await poll(server.url + original)
    const parse = server.url + "/v1/parse"
    const retry = await expectCapacity(await upload(parse, "held"))
    assert.ok(retry > 500 && retry <= 600)
    await expectCapacity(await upload(parse, "queued"))

    await writeFile(join(dir, "release-worker"), "")
    const direct = await upload(parse, "direct")
    assert.equal(direct.status, 200)
    assert.equal((await direct.json()).markdown, "result 3")
    assert.equal((await poll(server.url + original)).result.markdown, "result 1")
    assert.equal((await fetch(server.url + original, { method: "DELETE" })).status, 204)
    assert.deepEqual(await readdir(join(dir, "files")), [])
    await submitJob(server.url, "next")
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("only one concurrent timeout can take the last retained record", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-retention-"))
  const server = await start(dir, limits, { worker: "hold" })
  try {
    const parse = server.url + "/v1/parse"
    const replies = await Promise.all([upload(parse, "one"), upload(parse, "two")])
    const [rejected, retained] = replies.sort((a, b) => a.status - b.status)
    assert.equal(await expectCapacity(rejected), 1)
    assert.equal(retained.status, 504)
    assert.equal((await retained.json()).error.code, "WAIT_TIMEOUT")
    const path = retained.headers.get("location")
    assert.ok(path)
    assert.equal((await fetch(server.url + path)).status, 200)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a timeout respects a retained record reserved by an unfinished async upload", testOptions, async t => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-retention-"))
  const server = await start(dir, limits, { worker: "hold" })
  const pending = request(server.url + "/v1/jobs", {
    method: "POST", signal: t.signal,
    headers: { "Content-Type": "application/octet-stream", "Content-Length": 1, Expect: "100-continue" },
  })
  try {
    const ready = once(pending, "continue")
    pending.flushHeaders()
    await ready
    assert.equal(await expectCapacity(await upload(server.url + "/v1/parse", "sync")), 1)
    const reply = once(pending, "response")
    pending.end("a")
    const [response] = await reply
    response.resume()
    assert.equal(response.statusCode, 202)
    assert.ok(response.headers.location)
  } finally {
    pending.destroy()
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
