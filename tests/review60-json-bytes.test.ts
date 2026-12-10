/**
 * 60차 리뷰: 파서는 같은 그림을 가리키는 블록들이 버퍼 하나를 함께 쓰는데(HWP 도형 반복), 결과 JSON(CLI --format json·watch·parse-worker)은
 * 블록마다 base64 를 다시 싣는다. 합이 V8 문자열 한계를 넘는 문서도 한계에 닿을 때까지 이어 붙인 뒤에야 실패했다.
 * base64 합만으로 한계를 넘으면 직렬화 전에 실패한다. 한계 안이면 결과 글은 종전과 같다 (CLI 는 review60-json-cli)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { stringifyWithBase64 } from "../src/shared/bytes-json.js"

test("한계 안이면 종전 직렬화와 글자 하나 다르지 않다", () => {
  const img = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 250])
  const value = { success: true, markdown: "가", blocks: [{ type: "image", imageData: { data: img } }, { type: "image", imageData: { data: img } }], images: [{ data: img }], buf: Buffer.from("ab") }
  const old = (space?: number) => JSON.stringify(value, (_k, v) => v instanceof Uint8Array ? Buffer.from(v).toString("base64") : v, space)
  assert.equal(stringifyWithBase64(value), old())
  assert.equal(stringifyWithBase64(value, { space: 2 }), old(2))
})

test("함께 쓰는 버퍼의 base64 합이 한계를 넘으면 base64 를 하나도 만들지 않고 RangeError", () => {
  const img = new Uint8Array(4 * 1024 * 1024)
  const blocks = Array.from({ length: 200 }, () => ({ type: "image", imageData: { data: img } }))
  const toString = Buffer.prototype.toString
  let encoded = 0
  Buffer.prototype.toString = function (this: Buffer, ...a: Parameters<Buffer["toString"]>) {
    if (a[0] === "base64") encoded++
    return toString.apply(this, a)
  } as Buffer["toString"]
  try {
    assert.throws(() => stringifyWithBase64({ blocks }), (e: unknown) => e instanceof RangeError && /Invalid string length/.test(e.message))
    assert.throws(() => stringifyWithBase64({ blocks: blocks.slice(0, 10) }, { limit: 1000 }), RangeError)
  } finally {
    Buffer.prototype.toString = toString
  }
  assert.equal(encoded, 0)
})

test("omitBlockBytes: 블록 imageData 의 바이트만 빼고 images 의 바이트와 한계 셈은 그대로", () => {
  const img = new Uint8Array(4 * 1024 * 1024)
  const blocks = Array.from({ length: 200 }, () => ({ type: "image", text: "image_001.png", imageData: { data: img, mimeType: "image/png", filename: "BIN0001.png" } }))
  const json = JSON.parse(stringifyWithBase64({ blocks, images: [{ filename: "a.png", data: Uint8Array.from([1, 2, 3]) }] }, { omitBlockBytes: true }))
  assert.deepEqual(json.blocks[0], { type: "image", text: "image_001.png", imageData: { mimeType: "image/png", filename: "BIN0001.png" } })
  assert.equal(json.images[0].data, "AQID")
  // 원본 블록은 그대로
  assert.equal(blocks[0].imageData.data, img)
})
