/**
 * 65차 리뷰: HWP5 압축 스트림은 끝에 푼 내용의 CRC32 와 크기를 적어 두는데 보지 않아, 저장 장치 오류로 한 비트가 바뀐 구역이 다른 글로 읽혀도
 * 경고가 없었다(실문서 128건 중 96건). 이제 값이 다르면 글은 그대로 내고 PARTIAL_PARSE 로 알린다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { deflateRawSync, inflateRawSync } from "node:zlib"
import { convertToHwpx, parse } from "../src/index.js"
import { compressWithTail } from "../src/roundtrip/hwp5-patch.js"
import { docInfo, pack, para, u32 } from "./review65-hwp5.js"

const text = "사회적 이목이 집중된 사안과 예산 1,234,567원의 집행 내역"
const body = Buffer.concat([para([text]), para(["둘째 문단은 그대로 둔다"])])
const info = compressWithTail(docInfo())
const warned = async (section: Buffer, rawInfo = info): Promise<string[]> => {
  const r = await parse(pack([], { compressed: true, rawInfo, rawSections: [section] }))
  assert.ok(r.success)
  return (r.warnings ?? []).filter(w => w.code === "PARTIAL_PARSE").map(w => w.message)
}
/** 한 비트를 바꿔도 끝까지 풀리지만 내용이 달라지는 첫 자리 */
function flip(stream: Buffer, raw: Buffer): Buffer {
  for (let at = 20; at < stream.length - 8; at++) for (let bit = 0; bit < 8; bit++) {
    const b = Buffer.from(stream)
    b[at] ^= 1 << bit
    try { const out = inflateRawSync(b); if (out.length === raw.length && !out.equals(raw)) return b } catch { /* 안 풀리는 자리 */ }
  }
  throw new Error("바꿀 자리가 없다")
}

test("한 비트 바뀐 구역: 읽은 글은 내고 검사값이 다르다고 알린다, 변환도 partial", async () => {
  const good = compressWithTail(body), bad = flip(good, body)
  assert.deepEqual(await warned(good), [])
  assert.match((await warned(bad)).join(), /섹션 1의 저장된 검사값\(CRC32\)이 푼 내용과 달라/)
  const c = await convertToHwpx(pack([], { compressed: true, rawInfo: info, rawSections: [bad] }))
  assert.equal(c.partial, true)
})

test("DocInfo 검사값이 다르면 알린다", async () => {
  const raw = docInfo()
  assert.match((await warned(compressWithTail(body), flip(compressWithTail(raw), raw))).join(), /문서 정보\(DocInfo\)의 저장된 검사값/)
})

test("꼬리가 없거나 CRC 칸이 0이면 알리지 않는다(다른 도구·전자결재 저장본)", async () => {
  const z = deflateRawSync(body)
  assert.deepEqual(await warned(z), [])
  assert.deepEqual(await warned(Buffer.concat([z, u32(0, body.length)])), [])
  assert.deepEqual(await warned(Buffer.concat([z, Buffer.alloc(155)])), [])
})
