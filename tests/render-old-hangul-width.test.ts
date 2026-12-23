import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import sharp from "sharp"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { DEFAULT_CHAR, hwpFaceToCssStack } from "../src/render/head-styles.js"
import { NO_SPREAD, partAttrs, textParts } from "../src/render/text-run.js"
import { fillHollow, rasterizePageSvg } from "../src/render/rasterize.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
async function drawnWidth(text: string): Promise<number> {
  const seg = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="18000"/></hp:linesegarray>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr><hp:t>${text}</hp:t></hp:run>${seg}</hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const svg = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? ""
  const m = svg.match(/<text [^>]*textLength="([\d.]+)"[^>]*>/)
  assert.ok(m, "글 줄")
  return Number(m[1])
}

describe("render: 옛한글 자모 폭", () => {
  it("첫소리 뒤 가운뎃소리·끝소리 자모는 한 글자로 합쳐 잰다 — 조판(reflow)과 같은 폭", async () => {
    // ᄒ+ᆞ+ᆫ = 한 글자 몫: 종전엔 자모 셋을 따로 재 두 글자 몫만큼 넓게 그렸다
    assert.equal(await drawnWidth("ᄒᆞᆫ글"), await drawnWidth("ᄒ글"))
  })
})

describe("render: 함초롬바탕 보통 굵기 파일에 비어 있는 옛한글 음절", () => {
  const H = "\u1112\u119e", HN = H + "\u11ab"
  it("쪽 SVG 에는 자모를 합치는 규칙(rlig)을 끄라고 적는다. 켜면 Chromium 이 ᄒᆞ·ᄒᆞᆫ 을 빈칸으로 그린다", () => {
    const attrs = (text: string, face: string): string => {
      const st = { ...DEFAULT_CHAR, face, fontFamily: hwpFaceToCssStack(face), height: 1000 }
      return textParts(text, st).map(p => partAttrs(p, 0, 0, st, NO_SPREAD, s => s).attrs.join(" ")).join("\n")
    }
    const off = /style="font-feature-settings:'rlig' 0"/
    for (const face of ["함초롬바탕", "한양신명조", "맑은 고딕"]) for (const text of [HN + "글", H, "\uf53a글"]) assert.match(attrs(text, face), off, `${face} ${text}`)
    for (const text of ["한글", "\u1100\u119e\u11af", "\u1112\u1161\u11ab"]) assert.doesNotMatch(attrs(text, "함초롬바탕"), /style=/, text)
    // 획이 굵은 글꼴의 옛한글은 진하게 찍는다(한컴 2024 PDF 의 한양견고딕·한양견명조 "ᄒᆞᆫ글". rhwp HWP5-nopassword-123456 1쪽)
    for (const [face, bold] of [["한양견고딕", true], ["한양견명조", true], ["한양신명조", false], ["함초롬바탕", false]] as const) {
      const [han, ...rest] = attrs("\uf53a글", face).split("\n")
      assert.equal(han.includes(`font-weight="bold"`), bold, face)
      for (const a of rest) assert.doesNotMatch(a, /font-weight/, face)
    }
  })
  it("래스터는 그 음절을 빈칸으로 두지 않는다", async () => {
    const svg = (text: string, family: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 60" width="60pt" height="60pt"><rect width="60" height="60" fill="#fff"/>` +
      `<text x="10" y="45" font-size="36" font-family="${family}">${text}</text></svg>`
    for (const text of [H, HN, H + "\u11af"]) for (const family of ["'HCR Batang'", "'HCR Dotum'"]) {
      const { data } = await rasterizePageSvg(svg(text, family), 60, 60)
      const px = await sharp(data).removeAlpha().greyscale().raw().toBuffer()
      assert.ok(px.reduce((n, v) => n + (v < 128 ? 1 : 0), 0) > 40, `${family} ${[...text].map(c => c.codePointAt(0)!.toString(16))}`)
    }
  })
  it("바꿔 그리는 것은 그 두 음절뿐이다", () => {
    assert.equal(fillHollow(`${H}고 ${HN}글 ${H}\u11af ${H}\u11a8 \u1100\u119e`), `\uf537고 \uf53a글 ${H}\u11af ${H}\u11a8 \u1100\u119e`)
  })
})
