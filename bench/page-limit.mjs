// 임시: 네 프로세스가 함께 수식 쪽을 읽을 때 쪽 제한 시간마다 빠지는 쪽 수. node bench/page-limit.mjs <pdf>
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { fileURLToPath } from "node:url"
const self = fileURLToPath(import.meta.url), [first, ...rest] = process.argv.slice(2)
if (first === "child") {
  const { parse } = await import("../dist/index.js")
  const b = readFileSync(rest[0]), t0 = performance.now()
  const r = await parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), { formulaOcr: true, ocr: "off", pages: rest[1] })
  console.log(JSON.stringify({ wall: (performance.now() - t0) / 1000, md5: createHash("md5").update(r.markdown ?? "").digest("hex").slice(0, 8), warn: (r.warnings ?? []).map(w => w.code + ":" + String(w.message).slice(0, 70)) }))
  process.exit(0)
}
const run = env => new Promise((ok, no) => {
  const p = spawn(process.execPath, [self, "child", first, "1-3"], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"] })
  let out = ""; p.stdout.on("data", d => (out += d)); p.on("close", c => { try { ok(JSON.parse(out.trim().split("\n").pop())) } catch { no(new Error("exit " + c)) } })
})
console.log(process.platform, "논리 코어", availableParallelism())
for (const [procs, threads, limit] of [[1, 1, 600], [4, 1, 60], [4, 1, 120], [2, 1, 60], [2, 2, 60], [4, 2, 120]]) {
  const rs = await Promise.all(Array.from({ length: procs }, () => run({ KORDOC_ORT_THREADS: String(threads), KORDOC_OCR_PAGE_TIMEOUT_SEC: String(limit) })))
  console.log(`프로세스 ${procs} | 스레드 ${threads} | 쪽 제한 ${limit} | 벽시계 ${rs.map(r => r.wall.toFixed(0)).join("/")} | ${rs.map(r => r.md5).join("/")} | 경고 ${rs.map(r => r.warn.length).join("/")} ${rs[0].warn[0] ?? ""}`)
}
