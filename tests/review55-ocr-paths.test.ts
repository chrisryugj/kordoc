/**
 * 55차 리뷰 OCR 경로 — 다시 읽기 검출 긴 변 상한(M3)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { builtinOcrConfig, recognizeOcrPage } from "../src/ocr/pdf-ocr.js"
import { detInputSize } from "../src/ocr/engine.js"

describe("다시 읽기 검출 긴 변 상한 (55차 리뷰 M3)", () => {
  /** 저신뢰로 버린 줄이 많은 쪽(다시 읽기 조건 15줄·15% 넘김)을 내는 가짜 엔진 — 부른 검출 긴 변을 적는다 */
  const engine = (seen: number[]) => ({
    async recognizePage(_d: Uint8Array, _w: number, _h: number, stats: { droppedLowConf: number }, tuning: { detLongSide: number }) {
      seen.push(tuning.detLongSide)
      stats.droppedLowConf = 40
      return [{ text: "가", x: 0, y: 0, w: 10, h: 10, confidence: 0.6 }]
    },
  }) as never
  const run = async (side?: number) => {
    const seen: number[] = []
    const config = builtinOcrConfig({ ocr: true, ocrRec: "printed", ...(side ? { ocrDetLongSide: side } : {}) })
    await recognizeOcrPage(engine(seen), config, config.tuning, new Uint8Array(4 * 4 * 4), 4, 4, { droppedLowConf: 0 })
    return seen
  }

  it("ocrDetLongSide 4096 이면 이미 상한이라 다시 읽지 않는다", async () => {
    assert.deepEqual(await run(4096), [4096])
  })

  it("큰 검출은 4096 에서 자른다 (3000 × 5/3 = 5000 → 4096)", async () => {
    assert.deepEqual(await run(3000), [3000, 4096])
  })

  it("기본 960 은 종전대로 1600 으로 다시 읽는다", async () => {
    assert.deepEqual(await run(), [960, 1600])
  })

  it("detInputSize 는 긴 변을 4096 에서 자른다", () => {
    const { dw, dh } = detInputSize(1785, 2526, 6827)
    assert.ok(Math.max(dw, dh) <= 4096, `${dw}×${dh}`)
    assert.deepEqual(detInputSize(1785, 2526, 6827), detInputSize(1785, 2526, 4096))
  })
})
