/** 65차 pdf-order-1: 가운데 제목이 왼쪽의 짧은 본문 줄 뒤에 나오던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { xyCutOrder } from "../src/pdf/xy-cut.js"
import type { NormItem } from "../src/pdf/text-line.js"
import { makePdf, text, width } from "./review65-pdf-helpers.js"

const read = async (title: string, size: number, body: string[], gap: number, lead: number) => {
  const r = await parse(makePdf([{ content: text((595 - width(title, size)) / 2, 760, title, size) + body.map((s, i) => text(72, 760 - gap - i * lead, s, 11)).join("") }]), { ocr: false })
  assert.ok(r.success)
  return r.markdown.split("\n").filter(Boolean).map(s => s.replace(/^#+ /, ""))
}

describe("왼쪽 본문보다 위에 있는 제목은 먼저 읽는다", () => {
  for (const gap of [16, 24, 40, 60]) it(`제목과 본문 사이 ${gap}pt`, async () => {
    assert.deepEqual(await read("휴관 안내", 24, ["12월 25일 휴관", "1월 1일 휴관"], gap, 30), ["휴관 안내", "12월 25일 휴관", "1월 1일 휴관"])
    assert.deepEqual(await read("위임장", 20, ["성명:", "주소:", "연락처:", "위임 내용:"], gap, 30), ["위임장", "성명:", "주소:", "연락처:", "위임 내용:"])
  })

  it("나란한 두 단은 종전대로 왼쪽 단부터", () => {
    const item = (t: string, x: number, y: number): NormItem => ({ text: t, x, y, w: 200, h: 10, fontSize: 10, fontName: "f", isHidden: false })
    const left = Array.from({ length: 8 }, (_, i) => item(`왼쪽 ${i}`, 50, 700 - i * 14)), right = Array.from({ length: 8 }, (_, i) => item(`오른쪽 ${i}`, 320, 730 - i * 14))
    assert.equal(xyCutOrder([...left, ...right], 15).flat()[0].text, "왼쪽 0")
  })
})
