/**
 * 55차 리뷰 수식 OCR 경로 — 쪽 렌더 화소 상한(H1)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { FormulaPipeline } from "../src/pdf/formula/pipeline.js"
import { MAX_OCR_PIXELS } from "../src/ocr/pdf-ocr.js"

type Frame = { width: number; height: number; data: Uint8Array; pxPerPt?: number }

/** 모델 없이 쪽 렌더 단계만 보는 파이프라인 — 인식은 받은 래스터와 배율만 적는다 */
function stubPipeline(frames: Frame[]): any {
  const p = Object.create(FormulaPipeline.prototype)
  p.opts = { scale: 2, maxRegionsPerPage: 50, pageTimeoutMs: 60_000 }
  p.recognizeFrame = async (f: Frame, _page: number, pxPerPt?: number) => { frames.push({ ...f, pxPerPt }); return [] }
  return p
}

/** 쪽 크기만 있는 가짜 pdfium 쪽 — 요청 배율을 적고, 큰 래스터를 만들지 않으려고 화소 하나(BGRA 1,2,3,4)를 넘긴다 */
function fakePage(w: number, h: number, scales: number[], data = new Uint8Array([1, 2, 3, 4])): any {
  return {
    getOriginalSize: () => ({ originalWidth: w, originalHeight: h }),
    render: async ({ scale, render }: { scale: number; render: (o: { data: Uint8Array; width: number; height: number }) => Promise<Uint8Array> }) => {
      scales.push(scale)
      return { data: await render({ data, width: 1, height: 1 }), width: 1, height: 1 }
    },
  }
}

describe("수식 OCR 쪽 렌더 화소 상한 (55차 리뷰 H1)", () => {
  it("6000pt 쪽은 OCR 래스터 상한(2400만 화소) 안의 배율로 그리고, 줄였다고 결과에 적는다", async () => {
    const scales: number[] = [], frames: Frame[] = []
    const r = await stubPipeline(frames).processPage(1, fakePage(6000, 6000, scales))
    assert.equal(scales.length, 1)
    const px = Math.ceil(6000 * scales[0]) ** 2
    assert.ok(px <= MAX_OCR_PIXELS * 1.001, `배율 ${scales[0]} → ${(px / 1e6).toFixed(0)}M 화소 (상한 ${MAX_OCR_PIXELS / 1e6}M)`)
    assert.equal(r.downscaled, true)
    // 여러 줄 식 줄 띠(큰 괄호 높이) 판정도 줄인 배율로
    assert.equal(frames[0].pxPerPt, scales[0])
  })

  it("A4·A2 쪽은 종전 2배율 그대로, 줄였다는 표시 없음", async () => {
    for (const [w, h] of [[595, 842], [1191, 1684]]) {
      const scales: number[] = [], frames: Frame[] = []
      const r = await stubPipeline(frames).processPage(1, fakePage(w, h, scales))
      assert.deepEqual(scales, [2])
      assert.equal(r.downscaled, undefined)
      assert.equal(frames[0].pxPerPt, 2)
    }
  })

  it("BGRA → RGBA 는 렌더 버퍼를 제자리에서 바꾼다 (종전 사본과 같은 값, 사본은 만들지 않음)", async () => {
    const data = new Uint8Array([1, 2, 3, 4]), frames: Frame[] = []
    await stubPipeline(frames).processPage(1, fakePage(595, 842, [], data))
    assert.deepEqual([...frames[0].data], [3, 2, 1, 4])
    assert.equal(frames[0].data, data)
  })
})
