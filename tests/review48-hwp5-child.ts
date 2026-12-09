/** 48차 리뷰 압축 폭탄 시험의 자식 프로세스: 파일 하나를 parseHwp5Document 로 읽고 최대 RSS(MB)·결과를 JSON 한 줄로 */
import { readFileSync } from "node:fs"
import { parseHwp5Document } from "../src/hwp5/parser.js"

const buf = readFileSync(process.argv[2])
const base = process.resourceUsage().maxRSS
let out: Record<string, unknown>
try {
  const r = parseHwp5Document(buf)
  out = { ok: true, mdLen: r.markdown.length, images: r.images?.length ?? 0, warnings: r.warnings?.map(w => `${w.code} ${w.message}`) ?? [] }
} catch (e) {
  out = { ok: false, error: (e as Error).message }
}
out.baseRssMB = Math.round(base / 1024)
out.maxRssMB = Math.round(process.resourceUsage().maxRSS / 1024)
console.log(JSON.stringify(out))
