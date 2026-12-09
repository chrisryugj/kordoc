/**
 * 재현(CLI): 변환(kordoc 파일 -o)·convert(to-hwpx)·redact 는 출력=입력을 거부하는데 patch·memo 는 -o 가 입력과 같으면
 * 원본을 덮어쓴다(MCP 와 같은 비일관). CLI 는 사용자가 경로를 정하므로 MCP 보다 낮게 본다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { writeFileSync, readFileSync, mkdtempSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createHash } from "node:crypto"
import { markdownToHwpx } from "../src/index.js"

const CLI = join(import.meta.dirname, "..", "src", "cli.ts")
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex")
const run = (args: string[]) => {
  try { return { code: 0, out: execFileSync(process.execPath, ["--import", "tsx", CLI, ...args], { cwd: import.meta.dirname, stdio: "pipe", encoding: "utf-8" }) } }
  catch (e: any) { return { code: e.status as number, out: String(e.stderr) } }
}

test("CLI: 변환 -o 입력과 같으면 거부(대조) · patch/memo 는 덮어씀", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-"))
  const src = join(dir, "원본.hwpx")
  writeFileSync(src, Buffer.from(await markdownToHwpx("# 제목\n\n본문 문장입니다.\n")))
  const before = sha(src)
  const conv = run([src, "-o", src, "--silent"])
  assert.equal(sha(src), before)
  writeFileSync(join(dir, "edit.md"), "# 제목\n\n고친 문장입니다.\n")
  const patch = run(["patch", src, join(dir, "edit.md"), "-o", src, "--silent"])
  const afterPatch = sha(src)
  const memo = run(["memo", src, "--anchor", "고친", "--text", "메모", "-o", src, "--silent"])
  assert.equal(afterPatch, before, "patch -o 입력 경로가 원본을 덮어썼다")
})
