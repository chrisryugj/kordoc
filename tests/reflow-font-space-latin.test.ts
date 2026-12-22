import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { drawnWidth, glyphWidth } from "../src/render/reflow-glyph.js"
import type { RenderCharStyle, RenderLangStyle } from "../src/render/head-styles.js"

/** 글꼴 빈칸을 쓰는 글자 모양(장평 100·자간 0). 영문 칸을 안 주면 한글 칸과 같다 */
const style = (face: string, latin?: Partial<RenderLangStyle>, over: Partial<RenderCharStyle> = {}): RenderCharStyle =>
  ({ height: 1000, bold: false, italic: false, underline: false, ratio: 100, spacing: 0, face, fontSpace: true, ...(latin ? { latin: { face, ratio: 100, spacing: 0, rel: 100, ...latin } } : {}), ...over })
const blank = (st: RenderCharStyle): number => glyphWidth(" ", st).w

describe("reflow: 글꼴 빈칸(useFontSpace=1)은 영문 칸 글꼴의 빈칸", () => {
  it("영문 상대 크기·장평으로 잰다(신명 중명조 + Times New Roman 106% → 0.25em × 1219 = 304)", () => {
    const over = { height: 1150, ratio: 95, spacing: -5, hft: true }
    assert.equal(blank(style("신명 중명조", { face: "Times New Roman", rel: 106 }, over)), 304)
    assert.equal(blank(style("신명 중명조", { face: "Times New Roman", rel: 106, ratio: 90 }, over)), 272) // 4·⌊250·304·90/10⁵⌋
    assert.equal(blank(style("신명 중명조", { face: "Times New Roman", rel: 106, spacing: -10 }, over)), 272) // 자간도 영문 값: 304 + 4·MulDiv(76, −10, 100)
  })
  it("한글 글꼴의 빈칸 폭을 알아도 영문 글꼴의 것이다", () => {
    // 한컴 PDF 의 빈칸: 휴먼명조(제 빈칸 0.5em) + HCI Poppy 0.251em 34곳, + AmeriGarmnd BT 0.243em 108곳, 함초롬바탕(0.3em) + 굴림 0.333em
    assert.equal(blank(style("휴먼명조", { face: "HCI Poppy" })), 252) // 4·MulDiv(250, 250, 1000)
    assert.equal(blank(style("휴먼명조", { face: "AmeriGarmnd BT" })), 248)
    assert.equal(blank(style("함초롬바탕", { face: "굴림" })), 332)
    assert.equal(blank(style("맑은 고딕", { face: "휴먼명조" })), 500)
    assert.equal(blank(style("함초롬바탕", { face: "한양신명조", hft: true })), 500)
    assert.equal(blank(style("함초롬바탕", { face: "돋움체" })), 500) // 고정폭
  })
  it("글꼴 파일에서 뽑은 폭표의 빈칸도 쓴다", () => {
    // 한컴 PDF: 한컴바탕 0.333em 13곳, HY견고딕 0.334em 44곳, KoPubWorld돋움체 Bold 0.296em 11곳, HY울릉도M 0.331em 8곳
    assert.deepEqual(["한컴바탕", "HY견고딕", "KoPubWorld돋움체 Bold", "HY울릉도M", "Haansoft Batang", "돋움체"].map(f => blank(style(f))), [332, 332, 292, 332, 332, 500])
  })
  it("영문 글꼴의 빈칸 폭을 모르면 한글 글꼴의 것, 그것도 모르면 반각으로 둔다", () => {
    assert.equal(blank(style("함초롬바탕", { face: "모르는 글꼴" })), 300)
    assert.equal(blank(style("함초롬바탕", { face: "신명 중고딕", hft: true })), 300) // 폭표는 있지만 빈칸은 안 잰 글꼴
    assert.equal(blank(style("모르는 글꼴")), 500)
    assert.equal(blank(style("신명 세고딕", undefined, { hft: true })), 500)
  })
  it("쪽 그림에서 폭표 없는 글꼴의 빈칸은 다른 글자처럼 한컴바탕의 0.333em 이다", () => {
    // 글꼴 없는 PC 의 한컴 PDF: -윤명조110·120, a로케트, 나눔스퀘어, 휴먼우린체 자리의 빈칸 326곳이 Haansoft Batang 0.333em
    assert.equal(drawnWidth(" ", style("-윤명조110")).w, 332)
    assert.equal(drawnWidth(" ", style("함초롬바탕", { face: "모르는 글꼴" })).w, 332)
    assert.equal(drawnWidth(" ", style("신명 세고딕", undefined, { hft: true })).w, 500)
    assert.equal(drawnWidth(" ", style("휴먼명조", { face: "HCI Poppy" })).w, 252)
  })
})
