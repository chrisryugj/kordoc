/**
 * HWP 5.0.2.5 미만 문단 번호 정의(HWPTAG_NUMBERING)는 7수준 정의 뒤 시작 번호(u16)에서 끝나고,
 * 5.0.2.5 부터 붙는 수준별 시작 번호(u32×7)가 없다. 한/글은 그 시작 번호를 1수준 시작 번호로 쓰고
 * 2수준 아래는 1부터 센다(rhwp #10073, 한컴 2020 인쇄 PDF 로 확인한 동작).
 * kordoc 은 시작 번호를 일곱 수준 모두에 넣었고, HWP→HWPX 변환은 1수준 paraHead 를 start="1" 로 써서
 * 변환본이 1부터 매겨졌다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseDocInfo, readRecords, TAG_NUMBERING } from "../src/hwp5/record.js"
import { headerXml } from "../src/hwp5/to-hwpx/header.js"

function rec(tagId: number, data: Buffer): Buffer {
  const head = Buffer.alloc(4)
  head.writeUInt32LE(tagId | (data.length << 20), 0)
  return Buffer.concat([head, data])
}

/** 7수준(머리 정보 12바이트 + 빈 형식 문자열) 뒤에 시작 번호만 있는 5.0.2.5 미만 레코드 */
function pre5025Numbering(start: number): Buffer {
  const parts: Buffer[] = []
  for (let lv = 0; lv < 7; lv++) parts.push(Buffer.alloc(12), Buffer.alloc(2))
  const s = Buffer.alloc(2)
  s.writeUInt16LE(start, 0)
  parts.push(s)
  return Buffer.concat(parts)
}

describe("HWP 5.0.2.5 미만 문단 번호 시작 번호", () => {
  it("파서: 시작 번호는 1수준에만, 2수준 아래는 1", () => {
    const docInfo = parseDocInfo(readRecords(rec(TAG_NUMBERING, pre5025Numbering(26))))
    assert.deepEqual(docInfo.numberings[0].startNumbers, [26, 1, 1, 1, 1, 1, 1])
  })

  it("HWP→HWPX: 1수준 paraHead start 는 시작 번호, 나머지 수준은 1", () => {
    const data = pre5025Numbering(26)
    const xml = headerXml([{ tagId: TAG_NUMBERING, level: 0, data }], { path: "", pageInherit: 0, footnoteInherit: 0 }, id => `image${id}`, 1)
    const numbering = xml.slice(xml.indexOf("<hh:numbering "), xml.indexOf("</hh:numbering>"))
    const starts = [...numbering.matchAll(/<hh:paraHead start="(\d+)"/g)].map(m => m[1])
    assert.equal(starts.length, 10)
    assert.deepEqual(starts, ["26", "1", "1", "1", "1", "1", "1", "1", "1", "1"])
  })
})
