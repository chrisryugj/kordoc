// 65차: U+2028·U+2029 가 든 문서는 라이브러리가 읽는데 serve 는 늘 500 WORKER_FAILED 였다. 서버가 워커 응답을 node:readline 으로 읽어
// JSON 문자열 안의 이 글자에서도 줄을 나눴다. 응답 한 줄은 \n(0x0A)으로만 끝난다
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { markdownToHwpx, parse } from "../src/index.js"
import { poll, start, submitJob, testOptions, upload } from "./review62-serve-helpers.ts"

test("serve: 줄 구분 문자(U+2028·U+2029·U+0085)가 든 문서도 라이브러리와 같은 결과를 낸다", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r65-"))
  const server = await start(dir, ["--workers", "1"])
  try {
    for (const c of [" ", " ", "\u0085", "   "]) {
      const doc = Buffer.from(await markdownToHwpx(`# 제목\n\n첫 줄${c}둘째 줄\n`))
      const lib = await parse(doc)
      assert.ok(lib.success && lib.markdown.includes(`첫 줄${c}둘째 줄`))
      const res = await upload(server.url + "/v1/parse?blocks=true", doc)
      const body = await res.json()
      assert.equal(res.status, 200, JSON.stringify(body))
      assert.equal(body.markdown, lib.markdown)
      const job = await poll(server.url + await submitJob(server.url, doc))
      assert.equal(job.status, "succeeded")
      assert.equal(job.result.markdown, lib.markdown)
    }
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
