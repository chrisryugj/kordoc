import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { promisify } from "node:util"

const run = promisify(execFile)

/**
 * 다른 프로세스의 상주 메모리(RSS, 바이트). Node 에 남의 프로세스 메모리를 재는 API 가 없어 운영체제별로 읽는다:
 * Linux 는 /proc/<pid>/status 의 VmRSS, Windows 는 tasklist 의 메모리 칸, 그 밖(macOS·BSD)은 ps. 끝난 프로세스·읽기 실패는 undefined
 */
export async function processRss(pid: number): Promise<number | undefined> {
  try {
    if (process.platform === "linux") {
      const kb = /^VmRSS:\s+(\d+)\s+kB/m.exec(await readFile(`/proc/${pid}/status`, "utf8"))?.[1]
      return kb === undefined ? undefined : Number(kb) * 1024
    }
    if (process.platform === "win32") {
      // "image","pid","session","#","12,345 K": 마지막 칸의 숫자(천 단위 구분자는 로캘마다 다르다)
      const { stdout } = await run("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { windowsHide: true, timeout: 5_000 })
      const kb = /"([^"]*)"\s*$/.exec(stdout.trim())?.[1].replace(/\D/g, "")
      return kb ? Number(kb) * 1024 : undefined
    }
    const { stdout } = await run("ps", ["-o", "rss=", "-p", String(pid)], { timeout: 5_000 })
    const kb = stdout.trim()
    return /^\d+$/.test(kb) ? Number(kb) * 1024 : undefined
  } catch {
    return undefined
  }
}
