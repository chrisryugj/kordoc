/**
 * 재현: DOCX ZIP 사전 검사(precheckZipSize)는 "never" 파트(word/media/*.bin·*.mp4, word/embeddings/*)를 합계에서 빼지만
 * 본문 a:blip 이 그 파트를 가리키면 buildImageMap 이 그대로 푼다. 엔트리마다 상한(256MB)만 있고 누적 상한이 없어
 * DOCX 상한(100MB)을 몇 배 넘는 바이트가 메모리에 올라간다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeDocx, blipPara, IMAGE_REL } from "./review46-ooxml.js"

const MB = 1024 * 1024
const ENTRY = 90 * MB // 엔트리 하나는 엔트리 상한 아래
const N = 3           // 합계 270MB > DOCX 상한 100MB

async function bomb(ext: string) {
  const zeros = Buffer.alloc(ENTRY)
  const files: Record<string, Uint8Array> = {}
  let rels = "", body = ""
  for (let i = 1; i <= N; i++) {
    files[`word/media/image${i}.${ext}`] = zeros
    rels += `<Relationship Id="rIdImg${i}" Type="${IMAGE_REL}" Target="media/image${i}.${ext}"/>`
    body += blipPara(`rIdImg${i}`)
  }
  return makeDocx(body, { relationships: rels, files })
}

test("대조: 같은 크기를 .png 로 두면 사전 검사가 거부한다", async () => {
  const buf = await bomb("png")
  const r = await parse(buf)
  assert.equal(r.success, false)
  assert.match(String(!r.success && r.error), /비압축 크기 초과/)
})

test("결함: .bin 이름이면 사전 검사를 비켜 가고 270MB 를 다 푼다(누적 상한 없음)", async () => {
  const buf = await bomb("bin")
  const before = process.memoryUsage().rss
  const r = await parse(buf)
  const extracted = r.success ? (r.images ?? []).reduce((n, im) => n + im.data.length, 0) : 0
  // 기대: 실패(ZIP bomb) 이거나, 풀어 낸 양이 DOCX 상한 100MB 이하
  assert.ok(!r.success || extracted <= 100 * MB, `DOCX 상한 100MB 를 넘는 ${(extracted / MB).toFixed(0)}MB 를 풀었다`)
})
