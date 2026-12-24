/**
 * 좁은 상자의 오른쪽 변에 바짝 붙어 끝나는 OCR 글줄: OCR 글줄 상자는 잉크 외곽이라 칸 안에 다 들어 있어도 오른쪽 변 2pt 안에서 끝난다.
 * 폭 120pt 미만 격자는 그런 줄을 "변에 걸친 큰 글"로 보고 뺐고, 조직도 상자(폭 20pt)에 쌓인 줄 가운데 폭이 반 pt 넓은 두 줄만
 * 상자에서 빠져 쪽 끝 문단으로 갔다("산업 / 재해 / 보험 / 재심 / … / 보상"). OCR 쪽은 변을 넘는 줄만 뺀다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import type { NormItem } from "../src/pdf/text-line.js"
import type { LineSegment } from "../src/pdf/line-types.js"

const line = (x1: number, y1: number, x2: number, y2: number): LineSegment => ({ x1, y1, x2, y2, lineWidth: 0.5 })
const horizontals = [line(178, 300, 198, 300), line(178, 200, 198, 200)], verticals = [line(178, 200, 178, 300), line(198, 200, 198, 300)]
function read(fontName: string, wide = { x: 180, w: 16.5 }): string {
  const it = (text: string, y: number, w: number, x = 180): NormItem => ({ text, x, y, w, h: 9, fontSize: 9, fontName, isHidden: false })
  const items = [it("산업", 285, 15.3), it("재해", 272, 15.3), it("보상", 259, wide.w, wide.x), it("보험", 246, 15.3), it("재심", 233, 15.3), it("소속기관", 320, 60, 100), it("아래 글", 180, 60, 100)]
  return extractPageBlocksWithLines(items, 1, { fnArray: [], argsArray: [] }, 595, 842, { horizontals, verticals }).map(b => b.text ?? b.type).join(" ")
}

describe("좁은 상자의 오른쪽 변에 붙은 OCR 글줄", () => {
  it("변 안에서 끝나는 줄은 상자 글로 제자리에 읽는다", () => {
    assert.equal(read("ocr"), "소속기관 산업 재해 보상 보험 재심 아래 글")
  })
  it("상자만큼 넓은 줄은 변에 걸친 글로 보고 뺀다", () => {
    // 시험지 쪽 번호 상자는 테두리째 한 줄("3 4")로 검출된다: 상자 글로 두면 두 단 판정이 흔들려 왼쪽 단 문항이 오른쪽 단 뒤로 갔다
    assert.equal(read("ocr", { x: 177.8, w: 20.1 }), "소속기관 산업 재해 보험 재심 보상 아래 글")
  })
  it("상자 안 두 줄의 검출 상자가 세로로 겹쳐도 윗줄부터 읽는다", () => {
    // 지도 이름표 "제주 / 빌레못동굴": 아랫줄 상자(높이 15)가 윗줄(높이 8)까지 물었다. 윗줄을 아랫줄의 첨자로 보고 이어 "빌레못동굴제주" 가 됐다
    const box = { horizontals: [line(157, 774, 196, 774), line(157, 753, 196, 753)], verticals: [line(157, 753, 157, 774), line(196, 753, 196, 774)] }
    const it2 = (text: string, x: number, y: number, w: number, h: number): NormItem => ({ text, x, y, w, h, fontSize: Math.round(h / 0.9), fontName: "ocr", isHidden: false })
    const items = [it2("제주", 170, 759, 14, 8), it2("빌레못동굴", 159, 751, 36, 15), it2("아래 글", 100, 700, 60, 9)]
    const out = extractPageBlocksWithLines(items, 1, { fnArray: [], argsArray: [] }, 595, 842, box).map(b => b.text ?? b.type).join(" ")
    assert.equal(out, "제주 빌레못동굴 아래 글")
  })
  it("텍스트층 쪽의 판정은 그대로다", () => {
    assert.equal(read("F"), "소속기관 산업 재해 보험 재심 보상 아래 글")
  })
})
