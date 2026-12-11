/**
 * 61차 리뷰: CLI `pack build` 는 MCP build_agency_pack 과 달리 같은 견본 파일을 거르지 않고(경로 수만큼 메모리에 올림) 견본 크기 합 상한
 * (256MB)도 없었다. MCP 처럼 파일 정체(dev·ino)로 한 번씩만 읽고, 읽기 전에 크기 합을 본다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, linkSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { markdownToHwpx } from "../src/index.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], { encoding: "utf8", timeout: 120_000 })

test("같은 견본 파일(같은 경로·하드 링크)은 한 번만 쓰고, 크기 합 256MB 를 넘으면 읽기 전에 거절한다", { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "r61-pack-"))
  try {
    const sample = join(dir, "견본.hwpx")
    writeFileSync(sample, new Uint8Array(await markdownToHwpx("# 제목\n\n□ 추진 배경\n\n ㅇ 내용")))
    linkSync(sample, join(dir, "링크.hwpx"))
    const out = join(dir, "기관.kpack")
    const r = run("pack", "build", sample, sample, join(dir, "링크.hwpx"), "--name", "기관", "-o", out)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /같은 견본 파일 2건은 한 번만/)
    assert.ok(existsSync(out))

    // 크기만 큰 성긴 파일(디스크·메모리를 쓰지 않는다): 읽기 전에 크기 합으로 거절
    const big = join(dir, "큰견본.hwpx")
    writeFileSync(big, "")
    truncateSync(big, 257 * 1024 * 1024)
    const b = run("pack", "build", big, "--name", "기관", "-o", join(dir, "큰.kpack"))
    assert.notEqual(b.status, 0)
    assert.match(b.stderr, /256MB/)
    assert.equal(existsSync(join(dir, "큰.kpack")), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
