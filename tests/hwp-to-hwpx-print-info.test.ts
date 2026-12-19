/**
 * HWP→HWPX settings.xml 인쇄 설정(PrintInfo): 머리말·꼬리말 자동 인쇄(0x400e·0x400a), 재단선(0x401a), 철끈 구멍(0x401d)도
 * DOC_DATA 인쇄 묶음(0x0207)의 값을 옮긴다. 종전엔 짝 문서가 모두 0 이라 항목을 가를 수 없어 거짓·0 으로 고정했다.
 * 항목 대응은 rhwp #10423 이 값을 모두 다르게 둔 견본을 한글 2022 로 HWPX 저장해 확인한 것이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { printInfoXml } from "../src/hwp5/to-hwpx/header.js"

/** 매개변수 묶음: 묶음 id u16·항목 수 i16·빈칸 u16, 항목 id u16·형식 u16·값 u32 */
function paramSet(id: number, items: Array<[number, number, number]>): Buffer {
  const head = Buffer.alloc(6)
  head.writeUInt16LE(id, 0)
  head.writeInt16LE(items.length, 2)
  return Buffer.concat([head, ...items.map(([iid, type, v]) => {
    const b = Buffer.alloc(8)
    b.writeUInt16LE(iid, 0)
    b.writeUInt16LE(type, 2)
    b.writeUInt32LE(v, 4)
    return b
  })])
}
const item = (xml: string, name: string): string | undefined => xml.match(new RegExp(`name="${name}" type="[a-z]+">([^<]*)<`))?.[1]

describe("HWP→HWPX PrintInfo", () => {
  it("머리말·꼬리말 자동 인쇄·재단선·철끈 구멍 값을 옮긴다", () => {
    const data = paramSet(0x0207, [[0x4006, 6, 4], [0x400a, 6, 1], [0x400e, 6, 1], [0x401a, 6, 2], [0x401d, 6, 3], [0x401f, 7, 90], [0x4020, 7, 80]])
    const xml = printInfoXml([{ tagId: 0x1b, level: 0, data }])
    assert.equal(item(xml, "PrintAutoFootNote"), "true")
    assert.equal(item(xml, "PrintAutoHeadNote"), "true")
    assert.equal(item(xml, "PrintMethod"), "4")
    assert.equal(item(xml, "PrintCropMark"), "2")
    assert.equal(item(xml, "BinderHoleType"), "3")
    assert.equal(item(xml, "ZoomX"), "90")
    assert.equal(item(xml, "ZoomY"), "80")
  })

  it("값이 0 이면 종전과 같은 글(거짓·0)", () => {
    const data = paramSet(0x0207, [[0x4006, 6, 0], [0x400a, 6, 0], [0x400e, 6, 0], [0x401a, 6, 0], [0x401d, 6, 0], [0x401f, 7, 100], [0x4020, 7, 100]])
    assert.equal(printInfoXml([{ tagId: 0x1b, level: 0, data }]),
      '<config:config-item-set name="PrintInfo"><config:config-item name="PrintAutoFootNote" type="boolean">false</config:config-item>'
      + '<config:config-item name="PrintAutoHeadNote" type="boolean">false</config:config-item><config:config-item name="PrintMethod" type="short">0</config:config-item>'
      + '<config:config-item name="PrintCropMark" type="short">0</config:config-item><config:config-item name="BinderHoleType" type="short">0</config:config-item>'
      + '<config:config-item name="ZoomX" type="short">100</config:config-item><config:config-item name="ZoomY" type="short">100</config:config-item></config:config-item-set>')
  })
})
