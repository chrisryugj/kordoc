/**
 * 60차 리뷰 결과 JSON 시험의 자식 프로세스: 문서 하나를 parse 만(parse) 하거나 CLI --format json(cli, 셋째 인자가 있으면 -o 경로)으로 바꾸고
 * 결과·걸린 시간·최대 RSS(MB)를 JSON 한 줄로. 부모가 RSS 상한(runGuarded)을 건다
 */
import { parse } from "../src/index.js"
import { convertFiles } from "../src/cli/convert.js"

const [mode, path, output] = process.argv.slice(2)
const t0 = performance.now()
let out: Record<string, unknown>
try {
  if (mode === "parse") {
    const r = await parse(path)
    out = { success: r.success }
  } else {
    let text = ""
    const ok = await convertFiles([path], { format: "json", silent: true, ...(output ? { output } : {}) }, t => { text += t })
    const head = ok && output ? {} : (JSON.parse(text) as { success?: boolean; code?: string; error?: string })
    out = { success: ok, code: head.code, error: head.error }
  }
} catch (e) {
  out = { success: false, error: `${(e as Error).name}: ${(e as Error).message}`.slice(0, 300) }
}
out.ms = Math.round(performance.now() - t0)
out.maxRssMB = Math.round(process.resourceUsage().maxRSS / 1024)
console.log(JSON.stringify(out))
process.exit(0)
