import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import { test } from "node:test"
import { codexAddArgs } from "../src/setup.js"

test("Codex 등록은 폐쇄망과 작업 루트를 별도 인자로 전달한다", () => {
  assert.deepEqual(codexAddArgs({ command: "node", args: ["a b/mcp.js"], env: {
    KORDOC_OFFLINE: "1", KORDOC_ROOT: "C:/work files/x=y",
  } }), ["mcp", "add", "kordoc", "--env", "KORDOC_OFFLINE=1", "--env", "KORDOC_ROOT=C:/work files/x=y", "--", "node", "a b/mcp.js"])
})

test("온라인 등록에 빈 환경 인자를 추가하지 않는다", () => {
  assert.deepEqual(codexAddArgs({ command: "npx", args: ["-y", "kordoc", "mcp"] }),
    ["mcp", "add", "kordoc", "--", "npx", "-y", "kordoc", "mcp"])
})

test("안내 출력 전에 들어온 선택도 처리하고 손상된 설정은 실패로 보고한다", () => {
  const cwd = mkdtempSync(join(tmpdir(), "kordoc-setup-"))
  try {
    writeFileSync(join(cwd, ".mcp.json"), "{broken")
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
    const child = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "setup"], {
      cwd, env: { ...process.env, HOME: cwd, USERPROFILE: cwd }, input: "2\n", encoding: "utf8", timeout: 30000,
    })
    assert.equal(child.status, 1, child.stderr)
    assert.match(child.stderr, /실패 1건/)
    assert.doesNotMatch(child.stdout, /Setup Complete/)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test("Rovo CLI 등록은 사용자 설정을 보존하고 다른 클라이언트에 transport를 추가하지 않는다", () => {
  const cwd = mkdtempSync(join(tmpdir(), "kordoc-setup-"))
  try {
    const home = join(cwd, "user home")
    const path = join(home, ".rovo", "mcp.json")
    mkdirSync(join(home, ".rovo"), { recursive: true })
    const other = { command: "other" }
    writeFileSync(path, JSON.stringify({ mcpServers: { other }, settings: {} }))
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
    const child = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "setup"], {
      cwd, env: { ...process.env, HOME: home, USERPROFILE: home }, input: "2,10\n", encoding: "utf8", timeout: 30000,
    })
    assert.equal(child.status, 0, child.stderr)
    assert.match(child.stdout, /Rovo CLI/)
    const entry = JSON.parse(readFileSync(join(cwd, ".mcp.json"), "utf8")).mcpServers.kordoc
    assert.ok(entry.command)
    assert.equal(entry.transport, undefined)
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
      mcpServers: { other, kordoc: { ...entry, transport: "stdio" } }, settings: {},
    })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
