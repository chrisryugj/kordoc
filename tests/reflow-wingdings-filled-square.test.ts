import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { glyphWidth } from "../src/render/reflow.js"
import { fontAdvanceEm1000 } from "../src/hwpx/font-metrics.js"

describe("Wingdings 채운 사각 기호의 대체 폭", () => {
  it("F06E의 hmtx1529/upem2048을 정수 PDF 폭746으로 미리 버리지 않는다", () => {
    assert.equal(fontAdvanceEm1000("맑은 고딕", 0xf06e), 1529 / 2048 * 1000)
    const style = { height: 1300, face: "맑은 고딕", bold: false, italic: false, underline: false, ratio: 100, spacing: 0 }
    assert.equal(glyphWidth("\uf06e", style).w, 972)
  })
  it("일반 사각 기호와 원래 글꼴의 명시적 폭은 유지한다", () => {
    assert.equal(fontAdvanceEm1000("맑은 고딕", 0x25a0), 1000)
    assert.equal(fontAdvanceEm1000("한컴 고딕", 0xf0a7), 458)
  })
  it("함초롬 글꼴 문단의 기호도 Wingdings 폭이다", () => {
    // 한컴 PDF(rhwp biz_plan 5쪽): 함초롬바탕 11pt 글머리 U+F09F 는 5.04pt 다. 전각 0.97em 으로 재면 뒤 글이 5.6pt 오른쪽으로 밀렸다
    const w = (face: string, cps: number[], drawn = false) => cps.map(cp => glyphWidth(String.fromCodePoint(cp), { height: 1100, face, bold: false, italic: false, underline: false, ratio: 100, spacing: 0 }, true, drawn).w)
    for (const face of ["함초롬바탕", "함초롬돋움"]) for (const drawn of [false, true]) assert.deepEqual(w(face, [0xf09f, 0xf09e, 0xf0a0, 0xf076, 0xf0e8], drawn), [504, 344, 344, 980, 1176], face)
    // 기호 글꼴 자리가 아닌 사용자 영역 글자는 전각 그대로
    assert.deepEqual(w("함초롬바탕", [0xe000, 0xf01f, 0xf100]), [1068, 1068, 1068])
  })
})
