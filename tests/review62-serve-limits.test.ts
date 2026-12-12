// 62차: 서로 맞지 않는 상한(한 건 > 합계)을 검사하지 않아, 대기 총량보다 큰 파일은 빈 서버에서도 영원히
// 503 Retry-After: 1 이었고(413 이어야 함), 보관 총량보다 큰 결과는 RESULT_CAPACITY 로 재시도를 부추겼다.
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fixture, poll, start, submitJob, testOptions, upload } from "./review62-serve-helpers.ts"

test("an upload larger than the pending total is rejected as too large", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, ["--max-upload-bytes", "1000", "--max-pending-bytes", "100"])
  try {
    const large = await upload(server.url + "/v1/jobs", "x".repeat(200))
    assert.equal(large.status, 413, await large.clone().text())
    assert.equal((await large.json()).error.code, "UPLOAD_TOO_LARGE")
    const fits = await upload(server.url + "/v1/jobs", "x".repeat(100))
    assert.equal(fits.status, 202)
    await fits.body?.cancel()
    assert.match(server.stderr(), /--max-upload-bytes \(1000\) is larger than --max-pending-bytes \(100\)/)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a result larger than the retained total fails as too large, not as a capacity retry", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, ["--max-retained-bytes", "10"])
  try {
    const job = await poll(server.url + await submitJob(server.url, await readFile(fixture)))
    assert.equal(job.status, "failed")
    assert.equal(job.error.code, "RESULT_TOO_LARGE")
    assert.match(server.stderr(), /--max-result-bytes \(\d+\) is larger than --max-retained-bytes \(10\)/)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
