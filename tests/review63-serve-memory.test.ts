// 63차: kordoc serve 파싱 워커 자식에 메모리 상한이 없었다(무거운 문서 하나가 호스트 메모리를 다 쓸 수 있었다).
// 워커를 V8 힙 상한(--worker-heap-mb → --max-old-space-size)으로 띄우고, 작업 중 RSS 를 재어 --worker-rss-mb 를 넘으면
// 그 작업을 WORKER_MEMORY_LIMIT 로 실패시키고(다시 시도하지 않는다) 다음 작업은 새 워커가 받는다.
// 시험 워커는 상한이 없어도 600MB 안에서 멈추고 답한다(작은 상한 256MB·힙 96MB 로 시험)
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fixture, poll, start, submitJob, testOptions, upload } from "./review62-serve-helpers.ts"

test("RSS 상한을 넘은 작업은 WORKER_MEMORY_LIMIT(동기 422)로 한 번만 시도하고, 다음 작업은 새 워커가 처리한다", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r63-"))
  const server = await start(dir, ["--workers", "1", "--worker-rss-mb", "256"], { worker: "grow-once" as never })
  try {
    const body = await readFile(fixture)
    const sync = await upload(server.url + "/v1/parse", body, { signal: AbortSignal.timeout(30_000) })
    assert.equal(sync.status, 422, await sync.clone().text())
    assert.equal((await sync.json()).error.code, "WORKER_MEMORY_LIMIT")
    assert.equal(await readFile(join(dir, "worker-attempts.log"), "utf8"), "parse\n")
    const next = await poll(server.url + await submitJob(server.url, body))
    assert.equal(next.status, "succeeded", JSON.stringify(next))
    assert.equal(JSON.parse(next.result.markdown).kept, 0)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("V8 힙 상한을 넘은 작업도 WORKER_MEMORY_LIMIT 로 한 번만 시도한다", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r63-"))
  const server = await start(dir, ["--workers", "1", "--worker-heap-mb", "96", "--worker-rss-mb", "0"], { worker: "heap-once" as never })
  try {
    const body = await readFile(fixture)
    const job = await poll(server.url + await submitJob(server.url, body))
    assert.equal(job.status, "failed", JSON.stringify(job))
    assert.equal(job.error.code, "WORKER_MEMORY_LIMIT")
    assert.equal(await readFile(join(dir, "worker-attempts.log"), "utf8"), "parse\n")
    const next = await poll(server.url + await submitJob(server.url, body))
    assert.equal(next.status, "succeeded", JSON.stringify(next))
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("상한 설정값 검사: 힙 64MiB 미만·음수 RSS 상한은 시작을 거부한다", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r63-"))
  try {
    await assert.rejects(start(dir, ["--worker-heap-mb", "32"]), /serve did not start[\s\S]*Expected an integer from 64/)
    await assert.rejects(start(dir, ["--worker-rss-mb", "-1"]), /serve did not start/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
