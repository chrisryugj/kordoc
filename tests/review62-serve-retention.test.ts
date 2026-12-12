// 62차: 끝난 비동기 기록이 --max-retained-jobs 를 채우면 결과를 남기지 않는 동기 요청까지 503 이었고,
// 기록이 풀리는 시각과 무관하게 Retry-After: 1 이었으며, 받아 간 기록을 보관 기간 전에 지울 길이 없었다.
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { poll, start, submitJob, testOptions, upload } from "./review62-serve-helpers.ts"

const limits = ["--workers", "1", "--max-retained-jobs", "2", "--job-ttl-ms", "600000"]

async function fill(url: string) {
  const paths = []
  for (let i = 0; i < 2; i++) {
    const path = await submitJob(url, "z" + i)
    await poll(url + path)
    paths.push(path)
  }
  return paths
}

test("finished async records do not block synchronous parsing", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, limits)
  try {
    await fill(server.url)
    const sync = await upload(server.url + "/v1/parse", "not a document")
    const body = await sync.json()
    assert.equal(sync.status, 422, JSON.stringify(body))
    assert.equal(body.error.code, "UNSUPPORTED_FORMAT")
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("503 for full job records advertises when the oldest record expires", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, limits)
  try {
    await fill(server.url)
    const rejected = await upload(server.url + "/v1/jobs", "z")
    assert.equal(rejected.status, 503)
    await rejected.body?.cancel()
    const retryAfter = Number(rejected.headers.get("retry-after"))
    assert.ok(retryAfter > 500 && retryAfter <= 600, `Retry-After ${retryAfter}s while the oldest record expires in ~600s`)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("DELETE frees a finished job record before it expires", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, limits, { token: "review62-retention-token-0001" })
  const headers = { authorization: "Bearer review62-retention-token-0001" }
  try {
    const paths = []
    for (let i = 0; i < 2; i++) {
      const added = await upload(server.url + "/v1/jobs", "z" + i, { headers })
      assert.equal(added.status, 202)
      paths.push(added.headers.get("location")!)
      await added.body?.cancel()
      for (let n = 0; n < 1_000; n++) {
        const job = await (await fetch(server.url + paths[i], { headers })).json()
        if (job.status === "failed") break
        assert.ok(n < 999)
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    }
    const full = await upload(server.url + "/v1/jobs", "z", { headers })
    assert.equal(full.status, 503)
    await full.body?.cancel()

    const unauthorized = await fetch(server.url + paths[0], { method: "DELETE" })
    assert.equal(unauthorized.status, 401)
    await unauthorized.body?.cancel()
    const invalid = await fetch(server.url + "/v1/jobs/not-a-uuid", { method: "DELETE", headers })
    assert.equal(invalid.status, 404)
    await invalid.body?.cancel()
    const removed = await fetch(server.url + paths[0], { method: "DELETE", headers })
    assert.equal(removed.status, 204)
    const gone = await fetch(server.url + paths[0], { headers })
    assert.equal(gone.status, 404)
    await gone.body?.cancel()
    const again = await fetch(server.url + paths[0], { method: "DELETE", headers })
    assert.equal(again.status, 404)
    await again.body?.cancel()

    const admitted = await upload(server.url + "/v1/jobs", "z", { headers })
    assert.equal(admitted.status, 202)
    await admitted.body?.cancel()
    const put = await fetch(server.url + paths[1], { method: "PUT", headers })
    assert.equal(put.status, 405)
    assert.equal(put.headers.get("allow"), "GET, DELETE")
    await put.body?.cancel()
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("DELETE refuses a job that has not finished", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, ["--workers", "1"], { worker: "hold" })
  try {
    const path = await submitJob(server.url, "z")
    const busy = await fetch(server.url + path, { method: "DELETE" })
    assert.equal(busy.status, 409)
    assert.equal((await busy.json()).error.code, "JOB_NOT_FINISHED")
    assert.equal((await fetch(server.url + path).then(r => r.json())).jobId, path.slice("/v1/jobs/".length))
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
