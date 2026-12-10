/**
 * 55차 리뷰 M4: 삽입 그림 OCR 이 같은 그림을 참조마다 다시 읽고, 문서당 그림 수 상한이 없었다(같은 PNG 400번 참조 13KB HWPX 54초).
 * OCR 은 OcrProvider 로 대신해 부른 수만 센다(모델 없음)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import * as embedded from "../src/ocr/embedded-image-ocr.js"
import type { IRBlock, ParseWarning } from "../src/types.js"

const png = async (w: number, h: number) => new Uint8Array(await sharp({ create: { width: w, height: h, channels: 3, background: "#fff" } }).png().toBuffer())
const image = (data: Uint8Array, filename: string, pageNumber: number): IRBlock => ({ type: "image", text: filename, pageNumber, imageData: { data, mimeType: "image/png", filename } })
/** 상한(종전 코드엔 없다) */
const MAX = (embedded as { MAX_EMBEDDED_OCR_IMAGES?: number }).MAX_EMBEDDED_OCR_IMAGES ?? 100

describe("삽입 그림 OCR 되풀이와 상한 (55차 리뷰 M4)", () => {
  it("같은 그림을 40번 참조해도 OCR 은 한 번, 글은 참조마다 그 그림 뒤에 넣는다", async () => {
    let calls = 0
    const ocr = async () => { calls++; return "그림 속 글" }
    const data = await png(200, 80)
    const blocks = Array.from({ length: 40 }, (_, i) => image(data, `image_${i}.png`, i + 1))
    assert.equal(await embedded.ocrEmbeddedImages(blocks, { ocr }, []), true)
    assert.equal(calls, 1)
    assert.equal(blocks.length, 80)
    for (let i = 0; i < 40; i++) {
      assert.equal(blocks[2 * i].type, "image")
      assert.equal(blocks[2 * i + 1].text, "그림 속 글")
      assert.equal(blocks[2 * i + 1].pageNumber, i + 1)
    }
    // 참조마다 다른 블록 객체
    assert.notEqual(blocks[1], blocks[3])
  })

  it("문서당 OCR 그림 수 상한을 넘는 그림은 읽지 않고 PARTIAL_PARSE 경고 하나를 낸다", async () => {
    let calls = 0
    const ocr = async () => { calls++; return "글" }
    const blocks: IRBlock[] = []
    for (let i = 0; i < MAX + 3; i++) blocks.push(image(await png(40 + i, 30), `image_${i}.png`, 1))
    const warnings: ParseWarning[] = []
    assert.equal(await embedded.ocrEmbeddedImages(blocks, { ocr }, warnings), true)
    assert.equal(calls, MAX)
    const w = warnings.filter(x => x.code === "PARTIAL_PARSE")
    assert.equal(w.length, 1, JSON.stringify(warnings))
    assert.match(w[0].message, /상한/)
    assert.match(w[0].message, /그림 3개/)
  })
})
