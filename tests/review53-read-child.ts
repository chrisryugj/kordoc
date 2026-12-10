/**
 * 53차 리뷰 입력 파일 시험의 자식 프로세스: 실제 /dev/zero·FIFO 를 진입점 하나로 읽고 결과·걸린 시간·최대 RSS(MB)를 JSON 한 줄로.
 * argv: read|worker|parse|cli|mcp|detect, 경로
 * 고치기 전 코드로 돌리지 않는다. 그래도 비동기 읽기가 끝없이 자라면 RSS 1GB 에서 스스로 끝낸다(부모도 ps 로 본다)
 */
import { readInputFile } from "../src/shared/input-file.js"
import { parseWorkerFile } from "../src/cli/worker-parse.js"
import { parse } from "../src/index.js"
import { convertFiles } from "../src/cli/convert.js"
import { detectFormatFromHeader, readValidatedFile, PARSE_EXTENSIONS } from "../src/mcp/shared.js"

const [entry, path] = process.argv.slice(2)
const watchdog = setInterval(() => {
  if (process.memoryUsage.rss() > 1024 * 1024 * 1024) {
    console.log(JSON.stringify({ ok: false, abort: "rss" }))
    process.exit(3)
  }
}, 20)
const t0 = performance.now()
let out: Record<string, unknown>
try {
  if (entry === "read") out = { ok: true, bytes: (await readInputFile(path)).byteLength }
  else if (entry === "worker" || entry === "parse") {
    const r = entry === "worker" ? await parseWorkerFile(path, {}) : await parse(path)
    out = { ok: true, success: r.success, error: r.success ? undefined : r.error, code: r.success ? undefined : r.code }
  } else if (entry === "cli") {
    let text = ""
    const ok = await convertFiles([path], { silent: true }, t => { text += t })
    out = { ok: true, success: ok, error: (JSON.parse(text) as { error?: string }).error }
  } else if (entry === "mcp") out = { ok: true, bytes: (await readValidatedFile(path, undefined, PARSE_EXTENSIONS)).buffer.byteLength }
  else out = { ok: true, format: detectFormatFromHeader(path) }
} catch (e) {
  out = { ok: false, error: `${(e as Error).name}: ${(e as Error).message}`.slice(0, 300) }
}
clearInterval(watchdog)
out.ms = Math.round(performance.now() - t0)
out.maxRssMB = Math.round(process.resourceUsage().maxRSS / 1024)
console.log(JSON.stringify(out))
process.exit(0)
