// 62차 serve 리뷰 시험 공용 도우미. tests/http-serve.test.ts 의 start() 를 줄였다.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
export const fixture = new URL("./fixtures/dummy.hwpx", import.meta.url)
const [major, minor] = process.versions.node.split(".").map(Number)
export const testOptions = {
  skip: major > 24 || (major === 24 && minor >= 15) ? false : "serve requires Node.js 24.15+",
  timeout: 60_000,
}

type StartOptions = { token?: string; worker?: "gate-second" | "hold"; preloads?: URL[] }

export async function start(dataDir: string, args: string[] = [], options: StartOptions = {}) {
  const env = { ...process.env }
  delete env.KORDOC_SANDBOX
  delete env.KORDOC_SERVE_TOKEN
  if (options.token) env.KORDOC_SERVE_TOKEN = options.token
  const preloads = [...options.preloads ?? []]
  if (options.worker) {
    const preload = new URL("./fixtures/serve-worker.mjs", import.meta.url)
    preload.searchParams.set("mode", options.worker)
    preload.searchParams.set("attempts", join(dataDir, "worker-attempts.log"))
    preload.searchParams.set("release", join(dataDir, "release-worker"))
    preloads.push(preload)
  }
  if (preloads.length) {
    env.NODE_OPTIONS = [env.NODE_OPTIONS, ...preloads.map(path => `--import=${path.href}`)].filter(Boolean).join(" ")
  }
  const child = spawn(process.execPath, ["--import", "tsx", cli, "serve", "--port", "0", "--data-dir", dataDir, ...args], {
    env, stdio: ["ignore", "ignore", "pipe", "ipc"],
  })
  let stderr = ""
  let done = false
  const exited = new Promise<number | null>(resolve => child.once("close", code => { done = true; resolve(code) }))
  child.stderr!.setEncoding("utf8").on("data", chunk => { stderr += chunk })
  const stop = async () => {
    if (!done) child.kill()
    const deadline = setTimeout(() => child.kill("SIGKILL"), 5_000)
    try { return await exited } finally { clearTimeout(deadline) }
  }
  for (let i = 0; i < 1_000 && !done; i++) {
    const url = /http:\/\/127\.0\.0\.1:\d+/.exec(stderr)?.[0]
    if (url) return { url, stop, pid: child.pid!, stderr: () => stderr }
    await delay(10)
  }
  await stop()
  assert.fail(`serve did not start: ${stderr}`)
}

export function upload(url: string, body: Uint8Array | string, options: { headers?: Record<string, string>; signal?: AbortSignal } = {}) {
  return fetch(url, {
    method: "POST", body, headers: { "content-type": "application/octet-stream", ...options.headers },
    signal: options.signal ?? AbortSignal.timeout(15_000),
  })
}

export async function submitJob(url: string, body: Uint8Array | string) {
  const added = await upload(url + "/v1/jobs", body)
  assert.equal(added.status, 202, await added.clone().text())
  const path = added.headers.get("location")
  await added.body?.cancel()
  assert.ok(path)
  return path
}

export async function poll(url: string) {
  for (let i = 0; i < 1_000; i++) {
    const job = await (await fetch(url, { signal: AbortSignal.timeout(5_000) })).json()
    if (job.status === "succeeded" || job.status === "failed") return job
    await delay(10)
  }
  assert.fail("job did not finish")
}

export async function attempts(dir: string) {
  const log = await readFile(join(dir, "worker-attempts.log"), "utf8").catch(() => "")
  return log.split("\n").filter(Boolean).length
}
