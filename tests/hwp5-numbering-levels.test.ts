/**
 * HWP5 문단 번호의 8~10수준과 십간 번호(甲·乙·丙).
 * 문단 모양의 수준 칸(속성 1 비트 25~27)은 3비트라 한/글은 8~10수준도 7수준(6)으로 적고, 진짜 수준(0~9)은 레코드 끝 4바이트에 둔다.
 * 그 칸만 읽던 파서는 8~10수준 문단에 7수준 번호를 붙였다. 번호 모양 코드(HWP 표 43)는 0~16 이라 5비트인데 4비트만 읽어 16(甲)이 0(1·2·3)이 됐다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseDocInfo, readRecords, TAG_NUMBERING, TAG_DOC_PARA_SHAPE } from "../src/hwp5/record.js"
import { NumberingState, expandNumberingFormat } from "../src/hwp5/numbering.js"
import { headerXml } from "../src/hwp5/to-hwpx/header.js"

const rec = (tagId: number, data: Buffer): Buffer => {
  const head = Buffer.alloc(4)
  head.writeUInt32LE(tagId | (data.length << 20), 0)
  return Buffer.concat([head, data])
}
const u32 = (...ns: number[]): Buffer => { const b = Buffer.alloc(ns.length * 4); ns.forEach((n, i) => b.writeUInt32LE(n, i * 4)); return b }
/** 한 수준: 머리 정보 12바이트(속성 비트 5~9 가 번호 모양) + 형식 문자열 */
const level = (format: number, text: string): Buffer => {
  const len = Buffer.alloc(2)
  len.writeUInt16LE(text.length, 0)
  return Buffer.concat([u32(format << 5), Buffer.alloc(8), len, Buffer.from(text, "utf16le")])
}
/** 한/글 5.1 꼴: 7수준 + 시작 번호 + 수준별 시작 번호 7 + 8~10수준 셋 + 시작 번호 셋 */
const numberingRecord = (): Buffer => Buffer.concat([
  ...[1, 2, 3, 4, 5, 6, 7].map(n => level(n === 1 ? 16 : 0, `^${n}.`)),
  Buffer.from([1, 0]), u32(1, 1, 1, 1, 1, 1, 1),
  level(9, "^8"), level(10, "^9)"), level(3, "(^10)"), u32(1, 3, 1),
])
const paraShape = (bits: number, tail: number | undefined): Buffer => {
  const b = Buffer.alloc(tail === undefined ? 54 : 58)
  b.writeUInt32LE(((2 << 23) | (bits << 25)) >>> 0, 0)
  b.writeUInt16LE(1, 30)
  if (tail !== undefined) b.writeUInt32LE(tail, 54)
  return b
}
const docInfo = () => parseDocInfo(readRecords(Buffer.concat([
  rec(TAG_NUMBERING, numberingRecord()),
  ...[[0, 0], [6, 7], [6, 8], [6, 9], [3, 0]].map(([b, t]) => rec(TAG_DOC_PARA_SHAPE, paraShape(b, t))),
  rec(TAG_DOC_PARA_SHAPE, paraShape(6, undefined)),
])))

describe("HWP5 문단 번호 8~10수준·십간", () => {
  it("문단 수준은 레코드 끝 값까지 본다(끝 값이 없거나 0 이면 종전 칸)", () => {
    assert.deepEqual(docInfo().paraShapes.map(p => p.paraLevel), [0, 7, 8, 9, 3, 6])
  })

  it("8~10수준은 제 번호 형식과 시작 번호를 쓴다", () => {
    const def = docInfo().numberings[0]
    assert.deepEqual(def.levelFormats.slice(7), ["^8", "^9)", "(^10)"])
    const state = new NumberingState()
    const label = (lv: number): string => expandNumberingFormat(def.levelFormats[lv], state.advance(1, lv), def)
    assert.deepEqual([0, 7, 7, 8, 9, 9, 7, 8].map(label), ["甲.", "㉮", "㉯", "ㄷ)", "(i)", "(ii)", "㉰", "ㄷ)"])
  })

  it("십간 번호: 1수준 甲·乙·丙", () => {
    const def = docInfo().numberings[0]
    assert.deepEqual([1, 2, 3].map(n => expandNumberingFormat("^1.", [n], def)), ["甲.", "乙.", "丙."])
  })

  it("HWP→HWPX: 십간은 DECAGON_CIRCLE_HANJA, 수준은 파서와 같다", () => {
    const records = [{ tagId: TAG_NUMBERING, level: 0, data: numberingRecord() },
      ...[[6, 8], [3, 0]].map(([b, t]) => ({ tagId: TAG_DOC_PARA_SHAPE, level: 0, data: paraShape(b, t) }))]
    const xml = headerXml(records, { path: "", pageInherit: 0, footnoteInherit: 0 }, id => `image${id}`, 1)
    assert.match(xml, /<hh:paraHead start="1" level="1"[^>]*numFormat="DECAGON_CIRCLE_HANJA"/)
    assert.deepEqual([...xml.matchAll(/<hh:heading type="NUMBER" idRef="1" level="(\d)"/g)].map(m => m[1]), ["8", "3"])
  })
})
