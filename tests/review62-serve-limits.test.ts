// 62차: 서로 맞지 않는 상한(한 건 > 합계)을 검사하지 않아, 대기 총량보다 큰 파일은 빈 서버에서도 영원히
// 503 Retry-After: 1 이었고(413 이어야 함), 보관 총량보다 큰 결과는 RESULT_CAPACITY 로 재시도를 부추겼다.
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { markdownToHwpx } from "../src/index.js"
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

test("sync parsing returns 422 above the result limit and succeeds at the limit", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-result-size-"))
  let server = await start(dir)
  try {
    const bytes = await readFile(fixture)
    const plain = await upload(server.url + "/v1/parse", bytes)
    assert.equal(plain.status, 200)
    const expected = await plain.text()
    await server.stop()

    server = await start(dir, ["--max-result-bytes", String(Buffer.byteLength(expected))])
    // 블록을 넣으면 결과 JSON 한도를, 긴 본문은 워커의 응답 한도까지 넘는다.
    const long = Buffer.from(await markdownToHwpx("가".repeat(10_000)))
    for (const [query, body] of [["?blocks=true", bytes], ["", long]] as const) {
      const large = await upload(server.url + "/v1/parse" + query, body)
      assert.equal(large.status, 422, await large.clone().text())
      assert.equal((await large.json()).error.code, "RESULT_TOO_LARGE")
      assert.equal(large.headers.has("retry-after"), false)
    }
    const fits = await upload(server.url + "/v1/parse", bytes)
    assert.equal(fits.status, 200)
    assert.equal(await fits.text(), expected)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
