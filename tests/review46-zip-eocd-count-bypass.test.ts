/**
 * 재현: precheckZipSize 는 EOCD 의 엔트리 수만큼만 중앙 디렉터리를 센다. JSZip 은 EOCD 수와 상관없이
 * 중앙 디렉터리 기록을 끝까지 읽는다. EOCD 엔트리 수를 1 로 낮추면 합계 검사·엔트리 수 상한(500)을 모두 비켜 간다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { precheckZipSize } from "../src/utils.js"
import { makeDocx, blipPara, IMAGE_REL, patchEocdCount, p } from "./review46-ooxml.js"

const MB = 1024 * 1024

test("결함: EOCD 엔트리 수를 1 로 고치면 DOCX 그림 270MB 가 사전 검사를 지난다", async () => {
  const zeros = Buffer.alloc(90 * MB)
  const files: Record<string, Uint8Array> = {}
  let rels = "", body = ""
  for (let i = 1; i <= 3; i++) {
    files[`word/media/image${i}.png`] = zeros
    rels += `<Relationship Id="rIdImg${i}" Type="${IMAGE_REL}" Target="media/image${i}.png"/>`
    body += blipPara(`rIdImg${i}`)
  }
  const honest = await makeDocx(body, { relationships: rels, files })
  const r0 = await parse(honest)
  assert.equal(r0.success, false, "대조: 정직한 EOCD 는 거부")
  const forged = patchEocdCount(honest, 1)
  const r = await parse(forged)
  const extracted = r.success ? (r.images ?? []).reduce((n, im) => n + im.data.length, 0) : 0
  assert.equal(r.success, false, `EOCD 위조본이 통과해 ${(extracted / MB).toFixed(0)}MB 를 풀었다`)
})

test("결함: EOCD 엔트리 수를 1 로 고치면 엔트리 수 상한(500)도 비켜 간다", async () => {
  const zip = new JSZip()
  for (let i = 0; i < 2000; i++) zip.file(`x/${i}.xml`, "<a/>")
  const buf = await zip.generateAsync({ type: "nodebuffer" })
  assert.throws(() => precheckZipSize(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)), /엔트리 수 초과/, "대조: 정직한 EOCD")
  const forged = patchEocdCount(buf, 1)
  const loaded = await JSZip.loadAsync(forged)
  assert.throws(() => precheckZipSize(forged.buffer.slice(forged.byteOffset, forged.byteOffset + forged.length)), /엔트리 수 초과/, "위조 EOCD 가 엔트리 수 상한을 지났다")
})
