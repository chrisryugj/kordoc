/**
 * 61차 리뷰: MCP 원자 쓰기(writeOutputFile, 4.25.79)의 권한.
 *  가. 있던 대상이 0600(본인만 읽기)이어도 임시 파일은 0666 & ~umask(보통 0644)로 만들고 다 쓴 뒤에야 chmod 했다.
 *      쓰는 동안 같은 폴더의 다른 사용자가 임시 파일을 열 수 있고, 연 fd 는 chmod 뒤에도 읽힌다(종전 제자리 쓰기는 0600 그대로).
 *  나. 읽기 전용(0444) 대상: 종전 open("w") 는 EACCES 로 거절했는데, 폴더 쓰기 권한만으로 rename 해 바꿔 끼웠다(0444 그대로).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, chmodSync, readdirSync, statSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { writeOutputFile } from "../src/mcp/shared.js"

test("가. 0600 대상을 덮는 동안 임시 파일도 다른 사용자가 읽을 수 없다", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "r61-mode-"))
  try {
    const target = join(dir, "out.json")
    writeFileSync(target, "secret-old")
    chmodSync(target, 0o600)
    const seen: number[] = []
    let done = false
    const poll = (): void => {
      if (done) return
      for (const n of readdirSync(dir)) if (n.endsWith(".tmp")) { try { seen.push(statSync(join(dir, n)).mode & 0o777) } catch { /* 이미 rename */ } }
      if (!done) setImmediate(poll)
    }
    setImmediate(poll)
    await writeOutputFile(target, new Uint8Array(64 * 1024 * 1024).fill(65))
    done = true
    assert.equal(statSync(target).mode & 0o777, 0o600, "끝난 파일은 0600")
    assert.ok(seen.length > 0, "쓰는 동안 임시 파일을 봤다")
    const loose = seen.filter(m => (m & 0o077) !== 0)
    assert.equal(loose.length, 0, `임시 파일 권한 ${[...new Set(seen)].map(m => m.toString(8)).join(",")}: 다른 사용자 읽기 허용`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("가-2. 새 대상은 종전처럼 기본 권한(0666 & ~umask)으로 만든다", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "r61-mode-"))
  try {
    const target = join(dir, "new.json"), probe = join(dir, "probe.json")
    writeFileSync(probe, "x")
    await writeOutputFile(target, "{}")
    assert.equal(statSync(target).mode & 0o777, statSync(probe).mode & 0o777)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("나. 읽기 전용 대상은 덮지 않는다(종전처럼 거절)", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "r61-ro-"))
  try {
    const target = join(dir, "keep.json")
    writeFileSync(target, "read-only original")
    chmodSync(target, 0o444)
    await assert.rejects(writeOutputFile(target, "new"), /쓰기 권한/)
    assert.equal(readFileSync(target, "utf8"), "read-only original")
    assert.deepEqual(readdirSync(dir), ["keep.json"], "임시 파일을 남기지 않는다")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
