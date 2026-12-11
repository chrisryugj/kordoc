/**
 * 61차 리뷰: MCP 원자 쓰기(writeOutputFile, 4.25.79)의 임시 파일 이름은 "." + 대상 이름 + "." + pid + "." + 12자 + ".tmp" 라
 * 대상 이름보다 25자 안팎 길었다. 파일 이름 한 마디 상한(NAME_MAX 255바이트)에 가까운 대상(영문 235자 + 확장자, 한글이면 80자 = 240바이트)은
 * 대상 자체는 만들 수 있는데 임시 파일을 못 만들어 ENAMETOOLONG 으로 실패했다(종전 제자리 쓰기는 썼다). 임시 이름은 짧은 고정 꼴.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { writeOutputFile } from "../src/mcp/shared.js"

test("이름이 긴(240바이트) 대상도 쓸 수 있다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "r61-long-"))
  try {
    for (const name of ["a".repeat(235) + ".json", "가".repeat(78) + ".json"]) {
      const target = join(dir, name)
      writeFileSync(target, "old") // 대상 이름 자체는 파일 시스템이 받는다
      await writeOutputFile(target, "new")
      assert.equal(readFileSync(target, "utf8"), "new")
    }
    assert.equal(readdirSync(dir).filter(n => n.endsWith(".tmp")).length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
