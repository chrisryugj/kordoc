/**
 * 61차 리뷰: `render-worker`·`parse-worker`(protocol 1)는 readline 으로 요청을 읽어 한 줄 상한이 없었다. 줄바꿈 없는 입력을 끝없이 모아
 * 워커 메모리가 입력만큼 늘었다(protocol 2 는 요청 한 줄 8MB 상한으로 REQUEST_TOO_LARGE). protocol 2 와 같은 상한으로 줄을 자르고,
 * 넘은 줄은 오류 응답 하나를 내고 버린 뒤 다음 요청을 받는다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

async function talk(cmd: string, chunks: Array<string | Buffer>): Promise<Array<Record<string, unknown>>> {
  const child = spawn(process.execPath, ["--import", "tsx", CLI, cmd], { stdio: ["pipe", "pipe", "ignore"] })
  let out = ""
  child.stdout.on("data", d => { out += d.toString() })
  for (const c of chunks) if (!child.stdin.write(c)) await new Promise(r => child.stdin.once("drain", r))
  child.stdin.end()
  await new Promise(r => child.on("close", r))
  return out.trim().split("\n").filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
}

const big = Buffer.alloc(9 * 1024 * 1024, 0x61) // protocol 2 기본 상한(8MB)을 넘는 한 줄

for (const cmd of ["parse-worker", "render-worker"]) {
  test(`${cmd}: 상한(8MB)을 넘는 요청 줄은 오류 응답 하나로 버리고 다음 요청을 받는다`, { timeout: 120_000 }, async () => {
    const lines = await talk(cmd, [big, Buffer.from("\n"), '{"id":7}\n', '{"cmd":"quit"}\n'])
    assert.equal(lines[0]?.ready, true)
    assert.match(String(lines[1]?.error), /상한/, JSON.stringify(lines[1]).slice(0, 200))
    // 다음 요청은 그대로 받는다(file 이 없으니 오류지만 id 를 돌려준다)
    assert.equal(lines[2]?.id, 7)
    assert.equal(lines.length, 3)
  })
}
