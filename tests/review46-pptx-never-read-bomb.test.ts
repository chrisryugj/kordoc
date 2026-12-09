/**
 * 재현: PPTX 도 DOCX 와 같다: precheckZipSize 가 ppt/media/*.bin·ppt/embeddings/* 를 "never" 로 합계에서 빼지만
 * p:pic 의 그림 관계가 그 파트를 가리키면 pictureBlock 이 푼다. 누적 상한이 없어 PPTX 상한 100MB 를 넘는다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makePptx, pSlide, pPic } from "./review46-ooxml.js"

const MB = 1024 * 1024
const IMG = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"

async function bomb(ext: string) {
  const zeros = Buffer.alloc(90 * MB)
  const files: Record<string, Uint8Array> = {}
  let shapes = "", rels = ""
  for (let i = 1; i <= 3; i++) {
    files[`ppt/media/image${i}.${ext}`] = zeros
    rels += `<Relationship Id="rIdI${i}" Type="${IMG}" Target="../media/image${i}.${ext}"/>`
    shapes += pPic(`rIdI${i}`)
  }
  return makePptx([{ xml: pSlide(shapes), rels }], files)
}

test("대조: .png 이름이면 사전 검사가 거부", async () => {
  const r = await parse(await bomb("png"))
  assert.equal(r.success, false)
})

test("결함: .bin 이름이면 270MB 를 푼다", async () => {
  const buf = await bomb("bin")
  const r = await parse(buf)
  const extracted = r.success ? (r.images ?? []).reduce((n, im) => n + im.data.length, 0) : 0
  assert.ok(!r.success || extracted <= 100 * MB, `PPTX 상한 100MB 를 넘는 ${(extracted / MB).toFixed(0)}MB 를 풀었다`)
})
