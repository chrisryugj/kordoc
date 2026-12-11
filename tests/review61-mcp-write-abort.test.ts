/**
 * 61차 리뷰: MCP 쓰기(writeOutputFile)는 멈춘 호출인지(assertToolActive)를 쓰기 시작 전에 한 번만 봤다. 원자 쓰기(4.25.79)로
 * 임시 파일에 다 쓴 뒤 rename 하는데, 쓰는 동안 취소·시간 상한으로 멈춘 호출도 rename 까지 가서 대상 파일을 바꿔 끼웠다.
 * heavyTool 은 이미 "요청이 취소되어 작업을 멈췄습니다" 로 답했는데 파일이 바뀐다(4.25.72 계약: 멈춘 호출은 파일을 쓰지 않는다).
 * 바꿔 끼우기 바로 앞에서 다시 보고 임시 파일만 지운다. 쓰는 도중 SIGTERM 으로 멈춘 프로세스도 임시 파일을 남기지 않는다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { writeOutputFile } from "../src/mcp/shared.js"
import { heavyTool } from "../src/mcp/limits.js"

test("쓰는 도중 취소된 호출은 대상 파일을 바꾸지 않는다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "r61-abort-"))
  try {
    const target = join(dir, "out.json")
    writeFileSync(target, "old")
    const ac = new AbortController()
    let finished!: Promise<unknown>
    const res = await heavyTool({ signal: ac.signal }, async () => {
      finished = writeOutputFile(target, new Uint8Array(48 * 1024 * 1024).fill(66)).catch(e => e)
      setImmediate(() => ac.abort())
      await finished
      return { content: [{ type: "text", text: "완료" }] }
    })
    assert.equal(res.isError, true, "취소 응답")
    const err = await finished
    assert.ok(err instanceof Error, "쓰기는 오류로 끝난다")
    const now = readFileSync(target)
    assert.equal(now.length, 3, `대상 파일 길이 ${now.length} (취소 응답 뒤 바뀜)`)
    assert.deepEqual(readdirSync(dir).filter(n => n.endsWith(".tmp")), [], "임시 파일이 남지 않는다")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("쓰는 도중 SIGTERM 으로 멈춘 프로세스는 임시 파일을 지우고 SIGTERM 으로 끝난다", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "r61-signal-"))
  try {
    const target = join(dir, "out.json")
    writeFileSync(target, "old")
    const child = fileURLToPath(new URL("./review61-mcp-write-signal-child.ts", import.meta.url))
    const r = spawnSync(process.execPath, ["--import", "tsx", child, target], { encoding: "utf8", timeout: 60_000 })
    assert.match(r.stdout, /saw-temp/, `자식이 임시 파일을 보기 전에 끝났다: ${r.stdout} ${r.stderr}`)
    assert.equal(r.signal, "SIGTERM", `자식 종료 status=${r.status} signal=${r.signal}`)
    assert.deepEqual(readdirSync(dir).filter(n => n.endsWith(".tmp")), [], "임시 파일이 남지 않는다")
    assert.equal(readFileSync(target, "utf8"), "old")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
