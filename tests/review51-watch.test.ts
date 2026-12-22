/**
 * 51차 리뷰: 폴더 감시 웹훅·대기 큐·폐쇄망 감사 문서. 웹훅은 127.0.0.1 에 띄운 서버로만 보낸다(바깥 통신 없음).
 * CLI 시험은 tests/helpers/watch-webhook-preload.mjs 로 요청을 HOOK_PORT 로 돌린다
 */

import { describe, it, test } from "node:test"
import assert from "node:assert/strict"
import { createServer as createHttpServer, type Server } from "node:http"
import { createServer as createNetServer, type Socket } from "node:net"
import type { AddressInfo } from "node:net"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { postWebhookToAddress, createTaskQueue } from "../src/watch.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { budget } from "./time-budget.js"

const LOCAL = { address: "127.0.0.1", family: 4 }
const settleWithin = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise.then(() => "resolved", () => "rejected"), delay(ms).then(() => "pending")])
const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port

/** 머리 한 줄을 보낸 뒤 머리 글자를 intervalMs 마다 1바이트씩 흘리고 끝내지 않는 수신측(유휴 시간 검사로는 못 끊는다) */
async function headerTrickleServer(intervalMs: number) {
  const sockets = new Set<Socket>()
  const timers: NodeJS.Timeout[] = []
  let requests = 0
  const server = createNetServer(socket => {
    sockets.add(socket)
    socket.on("error", () => {})
    socket.once("data", () => {
      requests++
      socket.write("HTTP/1.1 200 OK\r\nX-Slow: ")
      timers.push(setInterval(() => socket.write("a"), intervalMs))
    })
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  return {
    port: portOf(server),
    requests: () => requests,
    close() { timers.forEach(clearInterval); sockets.forEach(s => s.destroy()); server.close() },
  }
}

describe("웹훅 응답 판정과 기한", () => {
  it("HTTP 500 응답은 실패다 (종전엔 상태 코드를 보지 않아 성공)", async () => {
    const server = createHttpServer((req, res) => { req.resume(); req.on("end", () => { res.statusCode = 500; res.end("down") }) })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    try {
      await assert.rejects(postWebhookToAddress(new URL(`http://hook.example.test:${portOf(server)}/notify`), LOCAL, "{}"), /500/)
    } finally {
      server.close()
    }
  })

  it("응답 몸통을 3초마다 1바이트씩 흘려도 상태 줄을 받으면 끝난다 (종전엔 25초 넘게 안 끝남)", { timeout: 30_000 }, async () => {
    const timers: NodeJS.Timeout[] = []
    const server: Server = createHttpServer((req, res) => {
      req.resume()
      req.on("end", () => { res.writeHead(200); res.write("."); timers.push(setInterval(() => res.write("."), 3_000)) })
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    try {
      const state = await settleWithin(postWebhookToAddress(new URL(`http://hook.example.test:${portOf(server)}/notify`), LOCAL, "{}"), 12_000)
      assert.equal(state, "resolved")
    } finally {
      timers.forEach(clearInterval)
      server.closeAllConnections()
      server.close()
    }
  })

  it("응답 머리를 조금씩 흘리는 수신측은 전체 기한에 끊는다 (종전 유휴 기한은 바이트가 올 때마다 다시 셌다)", { timeout: 30_000 }, async () => {
    const slow = await headerTrickleServer(300)
    try {
      const started = performance.now()
      const state = await settleWithin(postWebhookToAddress(new URL(`http://hook.example.test:${slow.port}/notify`), LOCAL, "{}", 1_500), 8_000)
      assert.equal(state, "rejected")
      assert.ok(performance.now() - started < budget(6_000))
    } finally {
      slow.close()
    }
  })
})

test("대기 큐에 파일 8만 개를 넣어도 수 초 안 (종전 배열 includes 로 30초)", { timeout: 120_000 }, () => {
  const enqueue = createTaskQueue(3, () => new Promise<void>(() => {}))
  const started = performance.now()
  for (let i = 0; i < 80_000; i++) enqueue(`incoming/2026/12/민원접수_${String(i).padStart(6, "0")}.hwpx`)
  const ms = performance.now() - started
  assert.ok(ms < budget(3_000), `${Math.round(ms)}ms`)
})

// ─── kordoc watch 전체 경로 ───────────────────────────

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const preload = new URL("./helpers/watch-webhook-preload.mjs", import.meta.url).href

/** 웹훅을 HOOK_PORT 로 돌린 kordoc watch 를 띄운다 */
function startWatch(input: string, output: string, hookPort: number) {
  const env: NodeJS.ProcessEnv = { ...process.env, HOOK_PORT: String(hookPort) }
  delete env.KORDOC_OFFLINE
  const child = spawn(process.execPath, ["--import", "tsx", "--import", preload, cli, "watch", input, "-d", output, "--webhook", "http://hook.example.invalid/"], {
    stdio: ["ignore", "ignore", "pipe"],
    env,
  })
  let logs = ""
  child.stderr.setEncoding("utf8").on("data", chunk => { logs += chunk })
  const exited = once(child, "exit")
  const waitFor = async (predicate: () => boolean, ms = 20_000) => {
    const deadline = Date.now() + ms
    while (!predicate() && child.exitCode === null && Date.now() < deadline) await delay(50)
    assert.ok(predicate(), logs)
  }
  return { child, exited, logs: () => logs, waitFor }
}

test("웹훅 5xx 는 다시 보내고, 4xx 와 끝내 실패한 5xx 는 실패를 기록한다 (종전엔 상태 코드를 보지 않고 한 번만)", { timeout: 90_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r51-hook-status-"))
  const input = join(dir, "input"), output = join(dir, "output")
  mkdirSync(input)
  const seen: string[] = []
  const server = createHttpServer((req, res) => {
    let body = ""
    req.setEncoding("utf8").on("data", chunk => { body += chunk })
    req.on("end", () => {
      const file = JSON.parse(body).file as string
      seen.push(file)
      const tries = seen.filter(f => f === file).length
      res.statusCode = file === "gone.hwpx" ? 404 : file === "down.hwpx" ? 503 : tries === 1 ? 500 : 200
      res.end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const run = startWatch(input, output, portOf(server))
  try {
    await run.waitFor(() => run.logs().includes("[kordoc watch]"))
    await delay(100)
    for (const name of ["retry", "gone", "down"]) writeFileSync(join(input, `${name}.hwpx`), Buffer.from(await markdownToHwpx(`${name} 문서`)))
    await run.waitFor(() => (run.logs().match(/webhook 전송 실패/g) ?? []).length >= 2, 40_000)
    await delay(1_500) // 더 보내는 것이 있다면 도착할 시간
    const count = (file: string) => seen.filter(f => f === file).length
    assert.deepEqual([count("retry.hwpx"), count("gone.hwpx"), count("down.hwpx")], [2, 1, 3], run.logs())
    assert.match(run.logs(), /webhook 전송 실패[^\n]*gone\.hwpx[^\n]*HTTP 404[^\n]*1번 보냄/)
    assert.match(run.logs(), /webhook 전송 실패[^\n]*down\.hwpx[^\n]*HTTP 503[^\n]*3번 보냄/)
    assert.doesNotMatch(run.logs(), /webhook 전송 실패[^\n]*retry\.hwpx/)
  } finally {
    run.child.kill()
    await run.exited
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("웹훅 수신측이 응답을 끝내지 않아도 다음 파일 변환이 계속된다 (종전엔 변환 칸 3개가 웹훅에 묶여 4번째부터 멈춤)", { timeout: 90_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r51-hook-slow-"))
  const input = join(dir, "input"), output = join(dir, "output")
  mkdirSync(input)
  const slow = await headerTrickleServer(500)
  const run = startWatch(input, output, slow.port)
  try {
    await run.waitFor(() => run.logs().includes("[kordoc watch]"))
    await delay(100)
    for (let i = 1; i <= 6; i++) writeFileSync(join(input, `doc${i}.hwpx`), Buffer.from(await markdownToHwpx(`문서 ${i}`)))
    await run.waitFor(() => existsSync(output) && readdirSync(output).filter(f => f.endsWith(".md")).length === 6, 30_000)
    for (let i = 1; i <= 6; i++) assert.ok(readFileSync(join(output, `doc${i}.md`), "utf8").includes(`문서 ${i}`))
    await run.waitFor(() => slow.requests() >= 1) // 느린 수신측에 실제로 묶여 있는 중
  } finally {
    run.child.kill()
    await run.exited
    slow.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// ─── 폐쇄망 감사 문서 ─────────────────────────────────

describe("폐쇄망 문서의 아웃바운드 감사", () => {
  const root = fileURLToPath(new URL("../", import.meta.url))
  const doc = readFileSync(join(root, "docs/offline-deployment.md"), "utf8")
  const watchSrc = readFileSync(join(root, "src/watch.ts"), "utf8")
  const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line)
  const sourceFiles = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? sourceFiles(join(folder, e.name)) : e.name.endsWith(".ts") ? [join(folder, e.name)] : [])

  it("문서의 소스 grep 이 watch.ts 의 실제 전송 코드(주석 아님)를 찾는다", () => {
    const patterns = [...doc.matchAll(/^grep -rnE '([^']+)' src\b/gm)].map(m => new RegExp(m[1]))
    assert.ok(patterns.length > 0, "문서에 소스 grep 이 없다")
    const hits = new Map<string, string[]>()
    for (const file of sourceFiles(join(root, "src"))) {
      const lines = readFileSync(file, "utf8").split("\n").filter(line => !isComment(line) && patterns.some(re => re.test(line)))
      if (lines.length) hits.set(relative(root, file).split("\\").join("/"), lines)
    }
    // 웹훅은 node:http·node:https request 로 보낸다: 그 import 줄이 주석이 아닌 코드로 잡혀야 한다
    assert.ok(hits.get("src/watch.ts")?.some(line => /request/.test(line)), JSON.stringify([...hits.keys()]))
    assert.ok(hits.has("src/pdf/formula/models.ts"))
  })

  it("차단 안내가 watch 에 있는 출력 옵션을 가리킨다", () => {
    const hint = /assertNetworkAllowed\("webhook 전송", "([^"]+)"\)/.exec(watchSrc)?.[1] ?? ""
    const commands = readFileSync(join(root, "src/cli/commands-docs.ts"), "utf8")
    const watchCommand = commands.slice(commands.indexOf('.command("watch'), commands.indexOf('.command("fill'))
    const options = hint.match(/--[a-z-]+/g) ?? []
    assert.ok(options.length > 0, hint)
    for (const option of options) assert.ok(watchCommand.includes(`"${option}`) || watchCommand.includes(` ${option} `) || watchCommand.includes(`, ${option}`), `${option} 은 watch 옵션이 아니다: ${hint}`)
  })
})
