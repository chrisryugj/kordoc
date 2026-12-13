/**
 * HWP→HWPX: 각주·미주 번호 모양 0x80(4가지 문자 차례로 반복)·0x81(사용자 지정 문자 반복)은 HWP 공개 문서 표 134 의
 * 각주/미주 전용 값이다. HWPX autoNumFormat 의 SYMBOL·USER_CHAR 로 쓴다(종전: 표 밖 값이라 DIGIT).
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { secPrXml } from "../src/hwp5/to-hwpx/section.js"
import { otherControlXml } from "../src/hwp5/to-hwpx/notes.js"
import type { ConvertContext } from "../src/hwp5/to-hwpx/controls.js"
import type { RecNode } from "../src/hwp5/to-hwpx/util.js"

const ctx = { tailMasters: [], memoShapes: 0 } as unknown as ConvertContext
const node = (tagId: number, data: Buffer, kids: RecNode[] = []): RecNode => ({ rec: { tagId, level: 0, data }, kids })

/** 각주/미주 모양(표 133): 속성 u32 + 사용자 기호·앞·뒤 장식 WCHAR + 시작 번호 + 구분선 … 26바이트 */
function noteShape(format: number, user = 0): RecNode {
  const d = Buffer.alloc(26)
  d.writeUInt32LE(format, 0)
  d.writeUInt16LE(user, 4)
  d.writeUInt16LE(0x29, 8)
  d.writeUInt16LE(1, 10)
  return node(0x4a, d)
}

describe("HWP→HWPX 각주·미주 번호 모양 0x80·0x81", () => {
  it("구역 각주·미주 모양: 0x80 → SYMBOL, 0x81 → USER_CHAR(사용자 기호는 userChar)", () => {
    const secd = Buffer.alloc(38)
    secd.write("dces", 0, "ascii")
    const xml = secPrXml(node(0x47, secd, [noteShape(0x80), noteShape(0x81, 0x2a)]), ctx)
    assert.match(xml, /<hp:footNotePr><hp:autoNumFormat type="SYMBOL" userChar=""/)
    assert.match(xml, /<hp:endNotePr><hp:autoNumFormat type="USER_CHAR" userChar="\*"/)
  })

  it("자동 번호(atno) 모양도 같다, 표 안 값은 그대로", () => {
    const atno = (format: number, user = 0) => {
      const d = Buffer.alloc(16)
      d.write("onta", 0, "ascii")
      d.writeUInt32LE(1 | (format << 4), 4) // 번호 종류 1 = 각주
      d.writeUInt16LE(1, 8)
      d.writeUInt16LE(user, 10)
      return otherControlXml("atno", node(0x47, d), ctx)!.xml
    }
    assert.match(atno(0x80), /<hp:autoNumFormat type="SYMBOL"/)
    assert.match(atno(0x81, 0x2a), /<hp:autoNumFormat type="USER_CHAR" userChar="\*"/)
    assert.match(atno(16), /<hp:autoNumFormat type="DECAGON_CIRCLE_HANJA"/)
  })
})
