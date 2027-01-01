/**
 * Windows-1252 글: Node 20 의 TextDecoder 는 0x80~0x9F 를 제어 글자로 낸다. XLS 코드페이지 1252 글과 WMF 문자 집합 0 글이 Node 판과 상관없이 같아야 한다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { decodeCp1252 } from "../src/shared/cp1252.js"
import { decodeText } from "../src/render/wmf-svg.js"

describe("Windows-1252 해독", () => {
  it("0x80~0x9F 는 표의 글자, 나머지는 같은 번호의 글자", () => {
    assert.equal(decodeCp1252(Uint8Array.of(0x31, 0x30, 0x96, 0x32, 0x30, 0x80, 0xe9, 0x99)), "10–20€é™")
    const all = decodeCp1252(Uint8Array.from({ length: 256 }, (_, i) => i))
    assert.equal(all.length, 256)
    for (let b = 0; b < 256; b++) if (b < 0x80 || b > 0x9f) assert.equal(all.charCodeAt(b), b)
    assert.deepEqual([...all].flatMap((c, b) => b >= 0x80 && b <= 0x9f && c.charCodeAt(0) === b ? [b] : []), [0x81, 0x8d, 0x8f, 0x90, 0x9d])
  })

  it("큰 버퍼의 한 조각만 읽는다", () => {
    assert.equal(decodeCp1252(Uint8Array.of(0x41, 0x93, 0x42, 0x94, 0x43).subarray(1, 4)), "“B”")
  })

  it("WMF 글: 서유럽(0)·기호(2) 문자 집합", () => {
    assert.equal(decodeText(Uint8Array.of(0x95, 0x20, 0x41), 0), "• A")
    assert.equal(decodeText(Uint8Array.of(0x85), 2), "…")
  })
})
