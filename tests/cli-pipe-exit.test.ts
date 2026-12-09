/**
 * CLI 표준 출력이 파이프일 때 큰 JSON 을 쓰고 바로 끝나도(process.exit) 잘리지 않는다.
 * 파이프 쓰기가 비동기라 맥에서 64KB 에서 잘려(lint --json 이 표기법 위반 많은 문서에서 깨진 JSON) 앱의 결재 전 점검 전체가 실패했다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { markdownToHwpx } from "../src/index.js"

describe("CLI 파이프 출력", () => {
  it("lint --json 의 큰 출력(64KB 넘게)이 파이프로 다 온다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-pipe-"))
    const rows = Array.from({ length: 400 }, (_, i) => `| ${i + 1} | 총무과 | 2026.${(i % 12) + 1}.${(i % 28) + 1}. | 참석 |`)
    const file = join(dir, "명단.hwpx")
    writeFileSync(file, Buffer.from(await markdownToHwpx(["# 명단", "", "| 연번 | 부서 | 일자 | 비고 |", "| --- | --- | --- | --- |", ...rows].join("\n"))))
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "lint", file, "--json", "--numbers", "--styles"], { stdio: ["pipe", "pipe", "pipe"] })
      const chunks: Buffer[] = []
      child.stdout.on("data", (d: Buffer) => chunks.push(d))
      child.on("error", reject)
      child.on("close", () => resolve(Buffer.concat(chunks).toString("utf8")))
      child.stdin.end("")
    })
    assert.ok(Buffer.byteLength(out) > 65536, `출력 ${Buffer.byteLength(out)}바이트`)
    assert.doesNotThrow(() => JSON.parse(out.trim()))
  })
})
