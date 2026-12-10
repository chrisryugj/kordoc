/**
 * 53차 리뷰 큰 입력 시험의 자식 프로세스 (review53-watch.ts 가 띄운다). 결과를 JSON 한 줄로.
 * argv: 시나리오와 크기
 *  lineseg N      : 문단 N 개 섹션에 문단마다 편집 하나 → changedLinesegRemovalSplices 시간
 *  session N      : 문단 N 개 HWPX 를 세션으로 열고 문단 N 개를 한 번에 고친 시간
 *  patch N        : 같은 문서를 patchHwpx 로 문단 N 개 고친 시간
 *  frames R C     : R×C 틀 표(첫 열만 글, 칸마다 네 변 보임) → unframeLayoutTables 시간
 */
import JSZip from "jszip"
import { changedLinesegRemovalSplices, type SpliceEdit } from "../src/roundtrip/source-map.js"
import { markdownToHwpx, parse, patchHwpx, HwpxSession } from "../src/index.js"
import { unframeLayoutTables, CELL_EDGES } from "../src/table/layout-frames.js"
import type { IRCell } from "../src/types.js"

const [kind, a, b] = process.argv.slice(2)
const N = Number(a)
const timed = async <T>(fn: () => T | Promise<T>): Promise<[T, number]> => { const t = performance.now(); const r = await fn(); return [r, Math.round(performance.now() - t)] }
const LINESEG = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`

/** 문단 N 개 HWPX (문단마다 줄 배치 캐시) */
async function manyParas(n: number): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("머리 문단"))
  const x = await zip.file("Contents/section0.xml")!.async("string")
  const firstEnd = x.indexOf("</hp:p>") + "</hp:p>".length
  const parts: string[] = []
  for (let k = 0; k < n; k++) parts.push(`<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>문단 ${k} 본문</hp:t></hp:run>${LINESEG}</hp:p>`)
  zip.file("Contents/section0.xml", x.slice(0, firstEnd) + parts.join("") + "</hs:sec>")
  return new Uint8Array(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }))
}

let out: Record<string, unknown>
if (kind === "lineseg") {
  const parts: string[] = [`<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">`]
  const edits: SpliceEdit[] = []
  let len = parts[0].length
  for (let k = 0; k < N; k++) {
    const head = `<hp:p id="${k}"><hp:run charPrIDRef="0"><hp:t>`, text = `글${k}`
    edits.push({ start: len + head.length, end: len + head.length + text.length, replacement: "고침" })
    const p = `${head}${text}</hp:t></hp:run>${LINESEG}</hp:p>`
    parts.push(p)
    len += p.length
  }
  parts.push("</hs:sec>")
  const [removed, ms] = await timed(() => changedLinesegRemovalSplices(parts.join(""), edits))
  out = { ms, removed: removed.length }
} else if (kind === "session") {
  const s = await HwpxSession.open(await manyParas(N))
  const edits = s.blocks.flatMap((blk, i) => (blk.text?.startsWith("문단 ") ? [{ blockIndex: i, newText: blk.text.replace("본문", "고침") }] : []))
  const [r, ms] = await timed(() => s.patchBlocks(edits, { verify: false }))
  out = { ms, ok: r.success, applied: r.applied, skipped: r.skipped.length }
} else if (kind === "patch") {
  const u8 = await manyParas(N)
  const base = await parse(u8)
  if (!base.success) throw new Error(base.error)
  const [r, ms] = await timed(() => patchHwpx(u8, base.markdown.replace(/본문/g, "고침"), { verify: false }))
  out = { ms, ok: r.success, applied: r.applied, skipped: r.skipped.length }
} else if (kind === "frames") {
  const R = N, C = Number(b)
  const all = { t: true, b: true, l: true, r: true }
  const cells: IRCell[][] = []
  for (let r = 0; r < R; r++) {
    const row: IRCell[] = []
    for (let c = 0; c < C; c++) {
      const cell: IRCell = { text: c === 0 ? `행${r}` : "", colSpan: 1, rowSpan: 1 }
      CELL_EDGES.set(cell, all)
      row.push(cell)
    }
    cells.push(row)
  }
  const [res, ms] = await timed(() => unframeLayoutTables([{ type: "table", table: { rows: R, cols: C, cells, hasHeader: false } }]))
  const t = res[0]?.table
  out = { ms, blocks: res.length, rows: t?.rows, cols: t?.cols }
} else {
  throw new Error(`모르는 시나리오: ${kind}`)
}
console.log(JSON.stringify(out))
