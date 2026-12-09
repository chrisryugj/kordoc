/**
 * 51차 리뷰 HWP5·HWPX 표 칸 예산 시험의 자식 프로세스: 합성 문서를 parse() 로 읽고 시간·최대 RSS(MB)·표 수·표지 수·경고를 JSON 한 줄로.
 * argv: 형식(hwp5|hwpx), 표 모양(stair|wide), 표 수, 크기
 */
import { parse } from "../src/index.js"
import { MARK, hwp5Doc, hwpxDoc, hwpxTable, staircase, wideRows } from "./review51-hwp5.js"

const [format, kind, tablesS, sizeS] = process.argv.slice(2)
const shape = kind === "stair" ? staircase(Number(sizeS)) : wideRows(Number(sizeS))
const tables = Array.from({ length: Number(tablesS) }, () => shape)
const buf = format === "hwp5" ? new Uint8Array(hwp5Doc(tables)).buffer : await hwpxDoc(tables.map(t => hwpxTable(t)))
const base = process.resourceUsage().maxRSS
const t = performance.now()
const r = await parse(buf)
const ms = Math.round(performance.now() - t)
console.log(JSON.stringify({
  ok: r.success,
  fileKB: Math.round(buf.byteLength / 1024),
  ms,
  baseRssMB: Math.round(base / 1024),
  maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
  tables: r.success ? r.blocks.filter(b => b.type === "table").length : -1,
  marks: r.success ? r.markdown.split(MARK).length - 1 : -1,
  warnings: r.success ? (r.warnings ?? []).map(w => `${w.code} ${w.message}`) : [r.error],
}))
