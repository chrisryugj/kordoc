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
