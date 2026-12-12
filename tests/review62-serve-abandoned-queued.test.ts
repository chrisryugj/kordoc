// 62차: 동기 요청이 대기열에 있는 동안 연결이 끊겨도 그 작업은 끝까지 파싱된 뒤 버려졌다(#327 은 결과만 치웠다).
// 워커 1개·파싱 1초에서 300ms 에 포기한 동기 요청 5건 뒤 비동기 작업이 5.1초 뒤에 끝났다.
import assert from "node:assert/strict"
import { readdir, readFile, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { attempts, fixture, poll, start, submitJob, testOptions, upload } from "./review62-serve-helpers.ts"

async function waitForAttempts(dir: string, count: number) {
  for (let i = 0; i < 500 && await attempts(dir) < count; i++) await delay(10)
  assert.equal(await attempts(dir), count)
}

/** 워커가 두 번째 작업을 잡고 있는 동안 동기 요청 하나를 대기열에 넣는다 */
async function queueSyncBehindHeldJob(url: string, dir: string, bytes: Uint8Array, signal: AbortSignal) {
  await poll(url + await submitJob(url, bytes))
  const held = await submitJob(url, bytes)
  await waitForAttempts(dir, 2)
  const pending = upload(url + "/v1/parse", bytes, { signal })
  for (let i = 0; i < 500; i++) {
    const files = await readdir(join(dir, "files"))
    if (files.filter(name => name.endsWith(".upload")).length === 2) break
    await delay(10)
  }
  return { held, pending }
}

test("a synchronous job abandoned while queued is removed without parsing", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, ["--workers", "1"], { worker: "gate-second" })
  const controller = new AbortController()
  try {
    const bytes = await readFile(fixture)
    const { held, pending } = await queueSyncBehindHeldJob(server.url, dir, bytes, controller.signal)
    controller.abort()
    await assert.rejects(pending, { name: "AbortError" })
    for (let i = 0; i < 500; i++) {
      const files = await readdir(join(dir, "files"))
      if (files.filter(name => name.endsWith(".upload")).length === 1) break
      assert.ok(i < 499, "the abandoned upload was not removed")
      await delay(10)
    }

    await writeFile(join(dir, "release-worker"), "")
    await poll(server.url + held)
    await poll(server.url + await submitJob(server.url, bytes))
    assert.equal(await attempts(dir), 3)
  } finally {
    controller.abort()
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a queued synchronous job left by a crashed server is not parsed after restart", {
  ...testOptions, skip: testOptions.skip || (process.platform === "win32" && "SIGKILL test requires POSIX signals"),
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  let server = await start(dir, ["--workers", "1"], { worker: "gate-second" })
  const controller = new AbortController()
  try {
    const bytes = await readFile(fixture)
    const { held, pending } = await queueSyncBehindHeldJob(server.url, dir, bytes, controller.signal)
    pending.catch(() => {})
    process.kill(server.pid, "SIGKILL")
    await server.stop()
    await writeFile(join(dir, "release-worker"), "")

    server = await start(dir, ["--workers", "1"], { worker: "gate-second" })
    await poll(server.url + held)
    await poll(server.url + await submitJob(server.url, bytes))
    assert.equal(await attempts(dir), 4)
  } finally {
    controller.abort()
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
