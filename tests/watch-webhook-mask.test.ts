/** webhook URL 마스킹 — Slack·Discord 웹훅 URL 은 경로·쿼리 자체가 비밀이라 로그·오류에 남기지 않는다 */

import { describe, it, test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { maskWebhookUrl } from "../src/watch.js"

const SECRET_PATH = "SECRET_PATH_TOKEN"
const SECRET_QUERY = "SECRET_QUERY_KEY"

describe("maskWebhookUrl", () => {
  it("경로와 쿼리의 비밀을 가리고 호스트는 남긴다", () => {
    const out = maskWebhookUrl(`https://hooks.example.com/services/T000/B000/${SECRET_PATH}?key=${SECRET_QUERY}`)
    assert.ok(!out.includes(SECRET_PATH), out)
    assert.ok(!out.includes(SECRET_QUERY), out)
    assert.ok(out.includes("hooks.example.com"), out)
  })

  it("userinfo(user:pass@)를 남기지 않는다", () => {
    const out = maskWebhookUrl("https://alice:SECRET_PASSWORD@hooks.example.com/hook")
    assert.ok(!out.includes("SECRET_PASSWORD"), out)
    assert.ok(!out.includes("alice"), out)
    assert.ok(out.includes("hooks.example.com"), out)
  })

  it("해시 조각의 비밀도 가린다", () => {
    const out = maskWebhookUrl("https://hooks.example.com/hook#SECRET_FRAGMENT")
    assert.ok(!out.includes("SECRET_FRAGMENT"), out)
  })

  it("포트는 남겨서 어느 서버인지 알아볼 수 있게 한다", () => {
    const out = maskWebhookUrl(`https://hooks.example.com:8443/hook/${SECRET_PATH}`)
    assert.ok(out.includes("hooks.example.com:8443"), out)
    assert.ok(!out.includes(SECRET_PATH), out)
  })

  it("비밀이 없는 URL 도 호스트는 알아볼 수 있다", () => {
    assert.ok(maskWebhookUrl("https://api.example.com").includes("api.example.com"))
  })

  it("URL 로 읽히지 않는 입력은 그대로 되돌려 주지 않는다", () => {
    const out = maskWebhookUrl(`not a url ${SECRET_PATH}`)
    assert.ok(!out.includes(SECRET_PATH), out)
  })
})

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

/** `kordoc watch` 를 띄워 stderr 를 모은다 — 네트워크는 KORDOC_OFFLINE 으로 막고 감시 폴더는 비워 둔다 */
function runWatch(webhook: string) {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-webhook-mask-"))
  const child = spawn(process.execPath, ["--import", "tsx", cli, "watch", dir, "--webhook", webhook], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, KORDOC_OFFLINE: "1" },
  })
  let logs = ""
  child.stderr.setEncoding("utf8").on("data", chunk => { logs += chunk })
  child.stdout.resume()
  const exited = once(child, "close")
  return { child, exited, dir, logs: () => logs }
}

test("watch 시작 로그에 webhook 의 경로·쿼리 비밀이 남지 않는다", { timeout: 30000 }, async () => {
  const run = runWatch(`https://hooks.example.com/services/T000/B000/${SECRET_PATH}?key=${SECRET_QUERY}`)
  try {
    const deadline = Date.now() + 15000
    while (!run.logs().includes("웹훅:") && run.child.exitCode === null && Date.now() < deadline) await delay(50)
    assert.ok(run.logs().includes("웹훅:"), run.logs())
    assert.ok(run.logs().includes("hooks.example.com"), run.logs())
    assert.ok(!run.logs().includes(SECRET_PATH), run.logs())
    assert.ok(!run.logs().includes(SECRET_QUERY), run.logs())
  } finally {
    run.child.kill("SIGTERM")
    await run.exited
    rmSync(run.dir, { recursive: true, force: true })
  }
})

test("watch 가 URL 형식 오류로 멈춰도 오류 메시지에 입력 원문이 남지 않는다", { timeout: 30000 }, async () => {
  const run = runWatch(`not a url ${SECRET_PATH}`)
  try {
    const [code] = await run.exited
    assert.notEqual(code, 0)
    assert.ok(run.logs().includes("webhook"), run.logs())
    assert.ok(!run.logs().includes(SECRET_PATH), run.logs())
  } finally {
    rmSync(run.dir, { recursive: true, force: true })
  }
})
