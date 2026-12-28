/** 눕힌 스캔 쪽은 세운 뒤에 기울기를 잰다 (src/ocr/raster-ocr.ts readUpright) */

import { it } from "node:test"
import assert from "node:assert/strict"
import { rotateQuarter, rotateRgba } from "../src/ocr/deskew.js"
import type { OcrPageStats } from "../src/ocr/engine-params.js"
import type { PageRecognizer } from "../src/ocr/engine.js"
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
