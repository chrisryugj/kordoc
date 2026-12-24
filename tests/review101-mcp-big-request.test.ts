/**
 * 101차 리뷰: MCP 서버의 큰 요청.
 *  가. 요청 한 줄이 10MB(SDK 기본 상한)를 넘으면 서버가 오류도 로그도 없이 종료 코드 0 으로 끝나, 받는 쪽은 이유도 모르고 연결을 잃었다.
 *  나. kordoc mcp(설치 마법사가 등록하는 꼴)는 표준 출력이 막힘 쓰기라, 큰 답을 읽지 않은 채 큰 요청을 이어 보내면 서로 기다리며 멈췄다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { markdownToHwpx } from "../src/index.js"

test("가. 10MB 넘는 요청에도 서버가 끝나지 않고 도구 스키마의 오류로 답한다", { timeout: 60_000 }, async () => {
  const child = spawn(process.execPath, ["--import", "tsx", "src/mcp.ts"], { stdio: ["pipe", "pipe", "pipe"] })
  try {
    let out = "", err = ""
    child.stderr.setEncoding("utf8").on("data", (d: string) => { err += d })
    const answers = new Map<number, (m: any) => void>()
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      out += d
      for (let i = out.indexOf("\n"); i !== -1; i = out.indexOf("\n")) {
        const m = JSON.parse(out.slice(0, i))
        out = out.slice(i + 1)
        answers.get(m.id)?.(m)
      }
    })
    const exited = new Promise<never>((_, reject) => child.once("exit", code => reject(new Error(`서버가 끝남 (${code}) ${err}`))))
    exited.catch(() => {})
    const ask = (id: number, method: string, params: unknown) => {
      const answer = new Promise<any>(resolve => answers.set(id, resolve))
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
      return Promise.race([answer, exited])
    }
    await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })
    child.stdin.write("JSON 이 아닌 줄\n")
    const big = await ask(2, "tools/call", { name: "lint_document", arguments: { text: "가".repeat(3_800_000) } })
    assert.equal(big.result.isError, true)
    assert.match(big.result.content[0].text, /1000000/)
    assert.deepEqual((await ask(3, "ping", {})).result, {})
    assert.match(err, /\[kordoc-mcp\] 요청 오류: /)
  } finally {
    child.removeAllListeners("exit")
    child.kill()
  }
})

test("나. kordoc mcp: 큰 답을 아직 읽지 않은 클라이언트의 다음 큰 요청도 읽는다", { timeout: 60_000, skip: process.platform === "win32" && "윈도우 파이프는 Node 가 늘 막힘 쓰기로 둔다" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r101-mcp-"))
  const doc = join(dir, "a.hwpx")
  writeFileSync(doc, Buffer.from(await markdownToHwpx(Array.from({ length: 4_500 }, (_, i) => `${i}번째 문단입니다. 관내 시설 안전 점검 결과를 적습니다.`).join("\n\n"))))
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "mcp"], { stdio: ["pipe", "pipe", "ignore"] })
  try {
    const send = (m: object) => new Promise<void>(resolve => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n", () => resolve()))
    child.stdout.pause()
    await send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } })
    await send({ method: "notifications/initialized" })
    await send({ id: 2, method: "tools/call", params: { name: "parse_document", arguments: { file_path: doc } } })
    await once(child.stdout, "readable") // 첫 답이 오기 시작했다. 읽지 않고 두면 표준 출력 파이프가 찬다
    await new Promise(r => setTimeout(r, 3_000))
    const sent = await Promise.race([send({ id: 3, method: "ping", params: { pad: "가".repeat(300_000) } }).then(() => true), new Promise(r => setTimeout(() => r(false), 10_000))])
    assert.equal(sent, true, "서버가 표준 입력을 읽지 않는다")
  } finally {
    child.kill("SIGKILL")
    rmSync(dir, { recursive: true, force: true })
  }
})
