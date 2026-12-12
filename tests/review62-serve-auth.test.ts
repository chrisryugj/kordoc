// 62차: 1글자 토큰도 아무 말 없이 받았고, 401 에 속도 제한이 없어 루프백에서 초당 5,099번 토큰을 맞혀 볼 수 있었다.
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { start, testOptions } from "./review62-serve-helpers.ts"

const missing = "/v1/jobs/00000000-0000-4000-8000-000000000000"

test("a short token starts with a warning", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const server = await start(dir, [], { token: "a" })
  try {
    assert.match(server.stderr(), /Warning: KORDOC_SERVE_TOKEN is shorter than 16 characters/)
    const ok = await fetch(server.url + missing, { headers: { authorization: "Bearer a" } })
    assert.equal(ok.status, 404)
    await ok.body?.cancel()
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("failed bearer tokens are slowed down per address", testOptions, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  const token = "review62-auth-token-long-enough"
  const server = await start(dir, [], { token })
  try {
    assert.doesNotMatch(server.stderr(), /Warning/)
    let rejected = 0
    let throttled = 0
    const end = Date.now() + 2_000
    await Promise.all(Array.from({ length: 8 }, async (_, worker) => {
      for (let n = 0; Date.now() < end; n++) {
        const reply = await fetch(server.url + missing, { headers: { authorization: `Bearer guess-${worker}-${n}` } })
        await reply.body?.cancel()
        if (reply.status === 401) rejected++
        else {
          assert.equal(reply.status, 429)
          assert.equal(reply.headers.get("retry-after"), "1")
          throttled++
          await delay(50)
        }
      }
    }))
    // 주소마다 늦추는 실패 4건 × 1초: 2초 동안 401 은 많아야 12건 남짓이다(종전 1만 건 넘음)
    assert.ok(rejected <= 16, `${rejected} wrong tokens answered with 401 in 2s`)
    assert.ok(throttled > 0)

    await delay(1_200)
    const ok = await fetch(server.url + missing, { headers: { authorization: `Bearer ${token}` } })
    assert.equal(ok.status, 404)
    await ok.body?.cancel()
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
