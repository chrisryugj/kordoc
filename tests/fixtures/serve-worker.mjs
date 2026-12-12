import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { Server } from "node:http"
import { createInterface } from "node:readline"
import { setTimeout as delay } from "node:timers/promises"

const { searchParams } = new URL(import.meta.url)
const socketTimeoutMs = Number(searchParams.get("socketTimeoutMs"))
if (process.argv[2] === "serve" && socketTimeoutMs) {
  const { setTimeout } = Server.prototype
  Server.prototype.setTimeout = function (_milliseconds, callback) {
    return setTimeout.call(this, socketTimeoutMs, callback)
  }
}

if (process.argv[2] === "parse-worker") {
  const input = createInterface({ input: process.stdin })
  process.once("disconnect", () => process.exit())
  process.stdout.write(JSON.stringify({ ready: true, protocol: 2, capabilities: ["parse"] }) + "\n")
  for await (const line of input) {
    const { id, cmd } = JSON.parse(line)
    if (cmd !== "parse") process.exit(1)
    appendFileSync(searchParams.get("attempts"), "parse\n")
    const mode = searchParams.get("mode")
    if (mode === "crash") process.exit(1)
    if (mode === "provider") {
      const { KORDOC_ORT_PROVIDERS, KORDOC_OFFLINE, KORDOC_NO_HANCOM } = process.env
      const markdown = JSON.stringify([KORDOC_ORT_PROVIDERS, KORDOC_OFFLINE, KORDOC_NO_HANCOM])
      const result = { success: true, fileType: "hwpx", markdown, warnings: [] }
      process.stdout.write(JSON.stringify({ id, result }) + "\n")
    }
    // 메모리 상한 시험: 첫 시도만 메모리를 키운다. 상한이 없어도 600MB 에서 멈추고 답한다(시험 기계 보호)
    if (mode === "grow-once" || mode === "heap-once") {
      const first = readFileSync(searchParams.get("attempts"), "utf8").split("\n").filter(Boolean).length === 1
      const keep = []
      if (first && mode === "grow-once") for (let i = 0; i < 36; i++) { keep.push(Buffer.alloc(16 * 1024 * 1024, 1)); await delay(25) }
      if (first && mode === "heap-once") for (let i = 0; i < 15; i++) keep.push(Array.from({ length: 1_000_000 }, (_, k) => ({ k })))
      const markdown = JSON.stringify({ pid: process.pid, kept: keep.length })
      process.stdout.write(JSON.stringify({ id, result: { success: true, fileType: "hwpx", markdown, warnings: [] } }) + "\n")
    }
    if (mode === "gate-second") {
      if (id === 2) {
        while (!existsSync(searchParams.get("release"))) await delay(10)
      }
      const result = { success: true, fileType: "hwpx", markdown: `result ${id}`, warnings: [], blocks: [] }
      process.stdout.write(JSON.stringify({ id, result }) + "\n")
    }
  }
  process.exit(0)
}
