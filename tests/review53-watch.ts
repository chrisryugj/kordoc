/**
 * 53차 리뷰 큰 입력 시험 공용: 자식 프로세스로 돌리고 0.2초마다 ps 로 자식 RSS 를 보아 3GB 를 넘으면 SIGKILL 한다(기계 메모리 보호).
 * 자식은 결과를 JSON 한 줄로 낸다
 */
import { spawn, execFileSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const CHILD = join(dirname(fileURLToPath(import.meta.url)), "review53-child.ts")
const RSS_LIMIT_KB = 3 * 1024 * 1024

export interface Watched { out: Record<string, unknown>; maxRssMB: number; killed: boolean }

export function runWatched(args: string[], timeoutMs = 120_000): Promise<Watched> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--import", "tsx", CHILD, ...args], { stdio: ["ignore", "pipe", "pipe"] })
    let stdout = "", stderr = "", maxKB = 0, killed = false
    p.stdout.on("data", d => { stdout += d })
    p.stderr.on("data", d => { stderr += d })
    const started = Date.now()
    const timer = setInterval(() => {
      let kb = 0
      try { kb = Number(execFileSync("ps", ["-o", "rss=", "-p", String(p.pid)], { encoding: "utf8" }).trim()) || 0 } catch { /* 끝남 */ }
      maxKB = Math.max(maxKB, kb)
      if (kb > RSS_LIMIT_KB || Date.now() - started > timeoutMs) { killed = true; p.kill("SIGKILL") }
    }, 200)
    p.on("close", code => {
      clearInterval(timer)
      const maxRssMB = Math.round(maxKB / 1024)
      if (killed) return resolve({ out: {}, maxRssMB, killed })
      const line = stdout.trim().split("\n").pop() ?? ""
      if (code !== 0 || !line.startsWith("{")) return reject(new Error(`자식 실패 (${code}): ${stderr.slice(-2000)}`))
      resolve({ out: JSON.parse(line), maxRssMB, killed })
    })
  })
}
