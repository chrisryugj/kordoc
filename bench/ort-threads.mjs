// onnxruntime 스레드 설정 비교(임시): node bench/ort-threads.mjs <pdf> [라운드]
// 설정마다 새 프로세스에서 같은 쪽을 두 번 읽고 두 번째(모델을 올린 뒤)의 벽시계·CPU 시간을 적는다.
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { availableParallelism, cpus } from "node:os"
import { fileURLToPath } from "node:url"

const self = fileURLToPath(import.meta.url)
const args = process.argv.slice(2)

if (args[0] === "child") {
  const [, pdf, pages, mode] = args
  const ort = createRequire(import.meta.url)("onnxruntime-node")
  const orig = ort.InferenceSession.create
  const n = Number(process.env.T || 0), noSpin = process.env.SPIN === "0"
  ort.InferenceSession.create = function (src, opts) {
    const o = { ...opts }
    if (n) o.intraOpNumThreads = n
    if (noSpin) o.extra = { session: { intra_op: { allow_spinning: "0" } } }
    return orig.call(this, src, o)
  }
  const { parse } = await import("../dist/index.js")
  const b = readFileSync(pdf), ab = () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)
  const o = mode === "formula" ? { formulaOcr: true, ocr: "off", pages } : { ocr: "force", pages }
  await parse(ab(), { ...o, pages: pages.split("-")[0] })
  const c0 = process.cpuUsage(), t0 = performance.now()
  const r = await parse(ab(), o)
  const c = process.cpuUsage(c0)
  console.log(JSON.stringify({ wall: (performance.now() - t0) / 1000, cpu: (c.user + c.system) / 1e6, md5: createHash("md5").update(r.markdown ?? String(r.error)).digest("hex").slice(0, 8) }))
  process.exit(0)
}

const run = (env, pdf, pages, mode) => new Promise((ok, no) => {
  const p = spawn(process.execPath, [self, "child", pdf, pages, mode], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] })
  let out = "", err = ""
  p.stdout.on("data", d => (out += d)); p.stderr.on("data", d => (err += d))
  p.on("close", code => { const l = out.trim().split("\n").pop(); try { ok(JSON.parse(l)) } catch { no(new Error(`exit ${code} ${err.slice(-400)}`)) } })
})

const pdf = args[0], rounds = Number(args[1] ?? 2)
console.log(process.platform, process.arch, cpus()[0]?.model, "논리 코어", availableParallelism())
const settings = [["기본", {}], ["스핀 끔", { SPIN: "0" }], ["1", { T: "1" }], ["2", { T: "2" }], ["2 스핀 끔", { T: "2", SPIN: "0" }], ["4 스핀 끔", { T: "4", SPIN: "0" }]]
for (const [mode, pages] of [["formula", "1-3"], ["ocr", "1-3"]]) {
  for (const procs of [1, 4]) {
    for (let round = 1; round <= rounds; round++) {
      for (const [name, env] of settings) {
        const rs = await Promise.all(Array.from({ length: procs }, () => run(env, pdf, pages, mode)))
        const avg = k => (rs.reduce((s, r) => s + r[k], 0) / rs.length).toFixed(2)
        console.log([mode, `프로세스 ${procs}`, `r${round}`, `스레드 ${name}`, `벽시계 ${avg("wall")}`, `CPU ${avg("cpu")}`, [...new Set(rs.map(r => r.md5))].join("/")].join(" | "))
      }
    }
  }
}
