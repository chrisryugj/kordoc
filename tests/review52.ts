/** 52차 리뷰 시험 공용: 시간 사례를 자식 프로세스로 돌린다(옛 코드의 제곱 시간이 시험 프로세스를 붙잡지 않게 시간 상한으로 끊는다) */
import { execFileSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const CHILD = join(dirname(fileURLToPath(import.meta.url)), "review52-child.ts")

export interface ChildOut { ms: number; len: number; head: string }

/** 사례 하나를 자식으로. 시간 상한(기본 20초)에 끊기거나 죽으면 ms 는 Infinity */
export function runCase(name: string, timeoutMs = 20_000): ChildOut {
  try {
    const out = execFileSync(process.execPath, ["--import", "tsx", CHILD, name],
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: 1 << 20, stdio: ["ignore", "pipe", "pipe"] })
    return JSON.parse(out.trim().split("\n").pop()!)
  } catch (e) {
    return { ms: Infinity, len: -1, head: `끊김: ${(e as Error).message.slice(0, 120)}` }
  }
}
