/** 눕힌 스캔 쪽은 세운 뒤에 기울기를 잰다 (src/ocr/raster-ocr.ts readUpright) */

import { it } from "node:test"
import assert from "node:assert/strict"
import { rotateQuarter, rotateRgba } from "../src/ocr/deskew.js"
import type { Box } from "../src/ocr/crop.js"
import { DEFAULT_OCR_TUNING, type LineJob, type OcrPageStats } from "../src/ocr/engine-params.js"
import type { PageRecognizer } from "../src/ocr/engine.js"
import { PageRead } from "../src/ocr/page-read.js"
import { builtinOcrConfig, readUpright } from "../src/ocr/raster-ocr.js"
import { Paper } from "./helpers/paper.js"

/** 글줄이 가로로 걸친 행 수의 평균 — 기울수록 커진다 */
function lineSpread(rgba: Uint8Array, w: number, h: number): number {
  const inked = Array.from({ length: h }, (_, y) => { for (let x = 0; x < w; x++) if (rgba[(y * w + x) * 4] < 128) return true; return false })
  return inked.filter(Boolean).length / 20
}

it("눕혀 스캔한 0.4° 기운 쪽을 세워서 편 다음 읽고, 돌린 각을 돌려준다", async () => {
  const W = 1500, H = 1050, p = new Paper(W, H)
  for (let k = 0; k < 20; k++) for (let x = 100; x < 1400; x += 24) p.rect(x, 60 + k * 48, 15, 16)
  const skewed = rotateRgba(p.rgba, W, H, 0.4), lying = rotateQuarter(skewed, W, H, 90)
  const reads: number[] = []
  const engine = { recognizePage: async (rgba: Uint8Array, w: number, h: number, stats: OcrPageStats, t: { orientPage: boolean }) => {
    if (t.orientPage) stats.pageRotation = 270
    else reads.push(lineSpread(rgba, w, h))
    return []
  } } as unknown as PageRecognizer
  const read = await readUpright(engine, builtinOcrConfig({ ocrRec: "printed" }), { rgba: lying.rgba, width: lying.width, height: lying.height, angle: 0, scale: 3, turnedScale: 3 })
  assert.deepEqual([read.turned, read.width, read.height], [true, W, H])
  assert.ok(Math.abs(read.angle + 0.4) < 0.06, `각 ${read.angle}`)
  assert.ok(lineSpread(skewed, W, H) > 24 && reads[0] < 20, `글줄 높이 ${lineSpread(skewed, W, H)} → ${reads[0]}`)
  assert.equal(lineSpread(read.rgba, W, H), reads[0], "돌려주는 쪽 그림도 편 것이다")
})

/** 상자마다 돌린 각의 신뢰도를 정해 두고 쪽을 돌릴 각과, 표본으로 읽은 줄 수를 낸다 */
async function turnOf(boxes: Box[], confidence: Partial<Record<LineJob["rot"], number>>) {
  let asked = 0
  const reader = new PageRead(async jobs => (asked += jobs.length, jobs.map(j => ({ text: "가", confidence: confidence[j.rot] ?? 0, steps: [0], stepPx: 1 }))), new Uint8Array(4), 1, 1, DEFAULT_OCR_TUNING, { limit: 0, slack: 0 })
  return { turn: await reader.turned(boxes), asked }
}
const row = (n: number, w: number, h: number): Box[] => Array.from({ length: n }, (_, i) => ({ x: i * 60, y: 0, w, h }))

it("줄이 적거나 네모난 상자가 많이 섞인 눕힌 쪽도 돌린다", async () => {
  for (const [tall, square] of [[4, 0], [18, 0], [12, 30]]) for (const rot of [90, 270] as const) {
    const { turn } = await turnOf([...row(tall, 30, 400), ...row(square, 30, 30)], { 0: 0.1, [rot]: 0.95 })
    assert.equal(turn, rot, `세로 ${tall} 네모 ${square}`)
  }
})

it("가로로 긴 상자가 세로의 절반을 넘거나 세로 상자가 셋뿐이면 돌려 읽어 보지 않는다", async () => {
  for (const boxes of [[...row(16, 30, 400), ...row(10, 400, 30)], row(3, 30, 400)]) assert.deepEqual(await turnOf(boxes, { 90: 0.95 }), { turn: undefined, asked: 0 })
})
