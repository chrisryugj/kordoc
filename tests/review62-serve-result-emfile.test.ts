// 62차: 결과 파일을 쓸 때 열린 파일 수 한도(EMFILE)에 걸리면 재시도 없이 RESULT_STORAGE_FAILED 로 영구 실패했다.
// 파싱은 성공했는데 잠깐의 자원 부족으로 결과를 버린다.
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { attempts, fixture, poll, start, submitJob, testOptions } from "./review62-serve-helpers.ts"

const emfile = new URL("./helpers/serve-emfile-preload.mjs", import.meta.url)

test("a result write that hits the open file limit is retried", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, ["--workers", "1"], { worker: "gate-second", preloads: [emfile] })
  try {
    const bytes = await readFile(fixture)
    await poll(server.url + await submitJob(server.url, bytes))
    const held = await submitJob(server.url, bytes)
    for (let i = 0; i < 500 && await attempts(dir) < 2; i++) await delay(10)
    assert.equal(await attempts(dir), 2)

    await writeFile(join(dir, "emfile"), "")
    await writeFile(join(dir, "release-worker"), "")
    await delay(500)
    await rm(join(dir, "emfile"))
    const job = await poll(server.url + held)
    assert.equal(job.status, "succeeded", JSON.stringify(job))
    assert.equal(job.result.markdown, "result 2")
    assert.equal(await attempts(dir), 2)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a result write that keeps hitting the open file limit fails after a few tries", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, ["--workers", "1"], { worker: "gate-second", preloads: [emfile] })
  try {
    const bytes = await readFile(fixture)
    await poll(server.url + await submitJob(server.url, bytes))
    const held = await submitJob(server.url, bytes)
    for (let i = 0; i < 500 && await attempts(dir) < 2; i++) await delay(10)
    await writeFile(join(dir, "emfile"), "")
    await writeFile(join(dir, "release-worker"), "")
    const job = await poll(server.url + held)
    assert.equal(job.status, "failed")
    assert.equal(job.error.code, "RESULT_STORAGE_FAILED")
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
