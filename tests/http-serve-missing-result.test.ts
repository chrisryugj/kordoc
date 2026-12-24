import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fixture, poll, start, testOptions, upload } from "./review62-serve-helpers.ts"

async function submit(url: string, body: Uint8Array | string, key: string) {
  const response = await upload(url + "/v1/jobs", body, { headers: { "Idempotency-Key": key } })
  assert.equal(response.status, 202)
  const path = response.headers.get("location")
  assert.ok(path)
  await response.body?.cancel()
  return path
}

function resultFile(dir: string, path: string) {
  return join(dir, "files", path.slice("/v1/jobs/".length) + ".json")
}

test("restart frees missing results before admission and keeps valid results and failures", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-missing-"))
  let server = await start(dir)
  try {
    const bytes = await readFile(fixture)
    const missing = await submit(server.url, bytes, "lost")
    const kept = await submit(server.url, bytes, "kept")
    const failed = await submit(server.url, "not a document", "failed")
    const { result } = await poll(server.url + missing)
    const size = Buffer.byteLength(JSON.stringify(result))
    assert.equal((await poll(server.url + kept)).status, "succeeded")
    assert.equal((await poll(server.url + failed)).status, "failed")
    await server.stop()
    await rm(resultFile(dir, missing))

    server = await start(dir, ["--max-retained-jobs", "3", "--max-retained-bytes", String(2 * size)])
    const fresh = await submit(server.url, bytes, "new")
    assert.deepEqual((await poll(server.url + fresh)).result, result)
    assert.equal((await fetch(server.url + missing)).status, 404)
    assert.equal(await submit(server.url, bytes, "kept"), kept)
    assert.deepEqual((await poll(server.url + kept)).result, result)
    assert.equal(await submit(server.url, "not a document", "failed"), failed)
    assert.equal((await poll(server.url + failed)).status, "failed")

    assert.equal((await fetch(server.url + fresh, { method: "DELETE" })).status, 204)
    const replacement = await submit(server.url, bytes, "lost")
    assert.notEqual(replacement, missing)
    assert.deepEqual((await poll(server.url + replacement)).result, result)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a missing result releases its key on replay and its record on lookup", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-missing-"))
  const server = await start(dir, ["--max-retained-jobs", "1"])
  try {
    const bytes = await readFile(fixture)
    const first = await submit(server.url, bytes, "one")
    assert.equal((await poll(server.url + first)).status, "succeeded")
    await rm(resultFile(dir, first))
    const next = await submit(server.url, bytes, "one")
    assert.notEqual(next, first)
    assert.equal((await poll(server.url + next)).status, "succeeded")
    await rm(resultFile(dir, next))
    assert.equal((await fetch(server.url + next)).status, 404)
    const third = await submit(server.url, bytes, "other")
    assert.equal((await poll(server.url + third)).status, "succeeded")
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a temporary loss or replacement of the files directory preserves jobs and keys", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-missing-"))
  const files = join(dir, "files")
  const saved = join(dir, "saved")
  let server = await start(dir)
  try {
    const bytes = await readFile(fixture)
    const path = await submit(server.url, bytes, "kept")
    const { result } = await poll(server.url + path)
    assert.ok(result)
    await rename(files, saved)
    for (const replacement of [false, true]) {
      if (replacement) await mkdir(files)
      const lookup = await fetch(server.url + path)
      assert.equal(lookup.status, 503)
      assert.ok(lookup.headers.get("retry-after"))
      assert.equal((await lookup.json()).error.code, "RESULT_STORAGE_UNAVAILABLE")
      const replay = await upload(server.url + "/v1/jobs", bytes, { headers: { "Idempotency-Key": "kept" } })
      assert.equal(replay.status, 503)
      assert.ok(replay.headers.get("retry-after"))
      assert.equal((await replay.json()).error.code, "RESULT_STORAGE_UNAVAILABLE")
    }
    await rename(files, join(dir, "empty"))
    await rename(saved, files)
    assert.equal(await submit(server.url, bytes, "kept"), path)
    assert.deepEqual((await poll(server.url + path)).result, result)
    await server.stop()
    server = await start(dir)
    assert.equal(await submit(server.url, bytes, "kept"), path)
    assert.deepEqual((await poll(server.url + path)).result, result)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
