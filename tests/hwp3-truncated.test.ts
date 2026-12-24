/** 뒤가 잘린 HWP3 는 앞부분을 내고 알린다. 본문이 한 덩어리로 압축돼 있어, 끝이 조금만 잘려도 문서 전체가 압축 폭탄 오류(DECOMPRESSION_BOMB)였다 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { deflateRawSync } from "node:zlib"
import { parse } from "../src/index.js"

const END = Buffer.alloc(43) // 문단 리스트 끝 (char_count 0)
function para(text: string): Buffer {
  const header = Buffer.alloc(43)
  header[0] = 1
  header.writeUInt16LE(text.length + 1, 1)
  const chars = Buffer.alloc((text.length + 1) * 2)
  ;[...text, "\r"].forEach((c, i) => chars.writeUInt16LE(c.charCodeAt(0), i * 2))
  return Buffer.concat([header, chars])
}
/** 머리(서명 30 + 문서 정보 128 + 요약 1008) 뒤에 압축한 본문 */
function file(packed: Buffer): Buffer {
  const signature = Buffer.alloc(30)
  signature.write("HWP Document File V3.00", "ascii")
  const info = Buffer.alloc(128)
  info[124] = 1 // 압축
  return Buffer.concat([signature, info, Buffer.alloc(1008), packed])
}
const open = (data: Buffer) => parse(new Uint8Array(data).buffer)

// 줄마다 다른 글이라 압축해도 자른 자리와 읽은 줄 수가 비례한다
const lines = Array.from({ length: 200 }, (_, i) => `Line ${i} ${(i * 7919 % 1000003).toString(36)} ${(i * 104729 % 999983).toString(36)}`)
const packed = deflateRawSync(Buffer.concat([Buffer.alloc(16), ...lines.map(para), END, Buffer.alloc(4)]))

it("HWP3 뒤가 잘리면 앞부분과 PARTIAL_PARSE", async () => {
  const whole = await open(file(packed))
  assert.ok(whole.success)
  assert.equal(whole.warnings, undefined)
  assert.deepEqual(whole.blocks.map(b => b.text), lines)

  const cut = await open(file(packed.subarray(0, packed.length >> 1)))
  assert.ok(cut.success)
  const got = cut.blocks.map(b => b.text)
  assert.ok(got.length > 50 && got.length < 150, `${got.length}줄`)
  const last = got.pop()!
  assert.deepEqual(got, lines.slice(0, got.length))
  assert.ok(lines[got.length].startsWith(last!), `잘린 줄도 읽은 데까지: ${last}`)
  assert.ok(cut.warnings?.some(w => w.code === "PARTIAL_PARSE" && w.message.includes("잘려")))
})

it("HWP3 압축 데이터가 깨졌으면 CORRUPTED", async () => {
  const broken = await open(file(Buffer.concat([Buffer.from([0x07]), packed]))) // 없는 블록 종류
  assert.ok(!broken.success)
  assert.equal(broken.code, "CORRUPTED")
})
