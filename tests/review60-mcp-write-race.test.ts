/**
 * 60차 리뷰: MCP 쓰기(writeOutputFile)는 대상이 있으면 열고 truncate(0) 한 뒤 처음부터 썼다. 무거운 도구는 동시 2개(TOOL_CONCURRENCY)라
 * 같은 output_path 로 두 호출이 겹치면 앞 호출이 쓰는 동안 뒤 호출이 잘라내고 제 바이트를 0 부터 덮어, 결과가 어느 쪽도 아닌 섞인
 * 파일이 됐다(둘 다 성공으로 답한다). 8MB 'A' 와 64KB 'B' 를 함께 300번: 149번 섞임.
 * 고친 뒤: 같은 폴더 임시 파일에 다 쓰고 rename 으로 바꿔 끼운다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync, linkSync, chmodSync, statSync, readdirSync, symlinkSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeOutputFile } from "../src/mcp/shared.js"

test("MCP writeOutputFile: 같은 경로 동시 쓰기 결과는 두 내용 중 하나와 같다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r60-race-"))
  try {
    const A = Buffer.alloc(8 * 1024 * 1024, 0x41), B = Buffer.alloc(64 * 1024, 0x42)
    let mixed = 0
    const p = join(dir, "out.hwpx")
    for (let k = 0; k < 40; k++) {
      await Promise.all([writeOutputFile(p, A), writeOutputFile(p, B)])
      const got = readFileSync(p)
      if (!got.equals(A) && !got.equals(B)) mixed++
    }
    assert.equal(mixed, 0, `40번 중 ${mixed}번 섞인 파일`)
    assert.deepEqual(readdirSync(dir), ["out.hwpx"], "임시 파일이 남지 않는다")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("MCP writeOutputFile: 있던 파일의 권한은 이어받고, 대상이 다른 파일의 하드 링크여도 그 파일은 그대로다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r60-race-"))
  try {
    const out = join(dir, "out.hwpx"), other = join(dir, "other.hwpx")
    writeFileSync(other, "original")
    linkSync(other, out)
    if (process.platform !== "win32") chmodSync(out, 0o640)
    await writeOutputFile(out, "new")
    assert.equal(readFileSync(out, "utf-8"), "new")
    assert.equal(readFileSync(other, "utf-8"), "original")
    if (process.platform !== "win32") assert.equal(statSync(out).mode & 0o777, 0o640)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("MCP writeOutputFile: 대상이 심볼릭 링크·폴더면 종전처럼 거절하고 임시 파일을 남기지 않는다", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r60-race-"))
  try {
    const victim = join(dir, "victim.hwpx"), link = join(dir, "link.hwpx")
    writeFileSync(victim, "original")
    try { symlinkSync(victim, link) } catch { t.skip("심볼릭 링크 미지원"); return }
    await assert.rejects(writeOutputFile(link, "x"), /심볼릭 링크/)
    assert.equal(readFileSync(victim, "utf-8"), "original")
    await assert.rejects(writeOutputFile(dir, "x"), /일반 파일/)
    assert.deepEqual(readdirSync(dir).sort(), ["link.hwpx", "victim.hwpx"])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
