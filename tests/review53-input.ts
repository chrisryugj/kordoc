/**
 * 53차 리뷰 입력 안전 시험 공용: 그림 폭탄(RLE BMP·PCX·WMF 속 RLE DIB) 바이트와, 자식 프로세스를 RSS 감시 아래 돌리는 실행기.
 * 그림 폭탄은 부모 프로세스에서 풀지 않는다. 자식은 0.2초마다 ps 로 RSS 를 보아 상한(기본 3GB)을 넘으면 SIGKILL 한다
 */
import { spawn, execFileSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** 헤더만 w×h 이고 본문은 EOB(00 01) 하나뿐인 RLE8 BMP(팔레트 1색). 60바이트 */
export function rleBmp(w: number, h: number): Uint8Array {
  const out = new Uint8Array(60), v = new DataView(out.buffer)
  out.set([0x42, 0x4d]); v.setUint32(2, 60, true); v.setUint32(10, 58, true)
  v.setUint32(14, 40, true); v.setInt32(18, w, true); v.setInt32(22, h, true); v.setUint16(26, 1, true); v.setUint16(28, 8, true)
  v.setUint32(30, 1, true) // BI_RLE8
  v.setUint32(34, 2, true); v.setUint32(46, 1, true) // 본문 2바이트, 팔레트 1색
  out.set([0xff, 0xff, 0xff, 0], 54) // 흰색
  out.set([0, 1], 58) // EOB
  return out
}

/** 8비트 회색 PCX w×h: 본문은 63바이트 반복 쌍(C0|63, 값)만. 6000×6000 이면 1.1MB 이고 deflate 하면 1KB 남짓 */
export function pcxBomb(w: number, h: number, value = 0x80): Uint8Array {
  const raw = w * h, pairs = Math.ceil(raw / 63)
  const out = new Uint8Array(128 + pairs * 2), v = new DataView(out.buffer)
  out[0] = 0x0a; out[1] = 5; out[2] = 1; out[3] = 8
  v.setUint16(8, w - 1, true); v.setUint16(10, h - 1, true); v.setUint16(12, 72, true); v.setUint16(14, 72, true)
  out[65] = 1; v.setUint16(66, w, true); v.setUint16(68, 1, true)
  for (let i = 0; i < pairs; i++) { out[128 + i * 2] = 0xff; out[129 + i * 2] = value }
  return out
}

/** 비트맵 하나만 그리는 WMF(STRETCHDIB). DIB 는 rleBmp 의 BITMAPINFO + 본문(EOB) */
export function wmfRle(w: number, h: number): Uint8Array {
  const dib = rleBmp(w, h).subarray(14) // 46바이트
  const rec = new Uint8Array(6 + 22 + dib.length), rv = new DataView(rec.buffer)
  rv.setUint32(0, rec.length / 2, true); rv.setUint16(4, 0x0f43, true)
  rv.setUint32(6, 0x00cc0020, true) // SRCCOPY
  rv.setUint16(10, 0, true) // DIB_RGB_COLORS
  rv.setInt16(12, h, true); rv.setInt16(14, w, true) // 소스 높이·너비
  rv.setInt16(20, h, true); rv.setInt16(22, w, true) // 대상 높이·너비
  rec.set(dib, 28)
  const eof = Uint8Array.from([3, 0, 0, 0, 0, 0])
  const head = new Uint8Array(18), hv = new DataView(head.buffer)
  hv.setUint16(0, 1, true); hv.setUint16(2, 9, true); hv.setUint16(4, 0x300, true)
  hv.setUint32(6, (18 + rec.length + eof.length) / 2, true); hv.setUint32(12, rec.length / 2, true)
  const out = new Uint8Array(18 + rec.length + eof.length)
  out.set(head); out.set(rec, 18); out.set(eof, 18 + rec.length)
  return out
}

export interface Guarded { status: number | null; signal: string | null; killed?: string; psMaxRssMB: number; out?: Record<string, unknown>; stdout: string; stderr: string; ms: number }

/**
 * node --import tsx <script> args 를 자식으로 띄우고 마지막 stdout 줄(JSON)을 돌려준다. ps 로 0.2초마다 RSS 를 보아 maxRssMB 를 넘거나
 * timeoutMs 가 지나면 SIGKILL(killed 에 까닭). input 을 주면 표준 입력으로 쓰고 닫는다
 */
export function runGuarded(script: string, args: string[], { maxRssMB = 3072, timeoutMs = 120_000, input }: { maxRssMB?: number; timeoutMs?: number; input?: string } = {}): Promise<Guarded> {
  return new Promise(done => {
    const t0 = performance.now()
    const child = spawn(process.execPath, ["--import", "tsx", script, ...args], { stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] })
    if (input !== undefined) { child.stdin!.on("error", () => {}); child.stdin!.end(input) }
    let stdout = "", stderr = "", psMax = 0, killed: string | undefined
    child.stdout.on("data", d => { stdout += d })
    child.stderr.on("data", d => { stderr += d })
    const poll = setInterval(() => {
      let kb = 0
      try { kb = Number(execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)], { encoding: "utf8" }).trim()) || 0 } catch { return }
      psMax = Math.max(psMax, kb)
      if (kb > maxRssMB * 1024) { killed = `RSS ${Math.round(kb / 1024)}MB`; child.kill("SIGKILL") }
    }, 200)
    const timer = setTimeout(() => { killed = `${timeoutMs}ms`; child.kill("SIGKILL") }, timeoutMs)
    child.on("close", (status, signal) => {
      clearInterval(poll); clearTimeout(timer)
      const last = stdout.trim().split("\n").pop()
      let out: Record<string, unknown> | undefined
      try { out = last ? JSON.parse(last) : undefined } catch { /* 끝 줄이 JSON 이 아니면 out 없음 */ }
      done({ status, signal, killed, psMaxRssMB: Math.round(psMax / 1024), out, stdout: stdout.slice(-2000), stderr: stderr.slice(-2000), ms: Math.round(performance.now() - t0) })
    })
  })
}

export const testDir = dirname(fileURLToPath(import.meta.url))
export const childScript = (name: string) => join(testDir, name)
