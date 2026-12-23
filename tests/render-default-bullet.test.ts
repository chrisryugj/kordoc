/**
 * 정의 없는 글머리표(heading BULLET idRef="0"): 한컴은 ● 와 반 글자 간격을 찍고 글을 그 뒤에서 시작한다
 * (rhwp issue8842 hpv_cohort 한컴 2020 PDF 7쪽: 11pt 문단의 ● 폭 11.03pt, 글은 16.4pt 들어가 시작)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:opf="http://www.idpf.org/2007/opf/"'
const HEAD = '<hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0"/>'

/** 9pt 글 한 줄. 본문 왼쪽 위는 (10, 10)pt */
async function page(heading: string, bullets = ""): Promise<string> {
  const z = new JSZip()
  z.file("Contents/content.hpf", `<opf:package ${ns}><opf:manifest></opf:manifest></opf:package>`)
  z.file("Contents/header.xml", `<hh:head ${ns}><hh:charProperties><hh:charPr id="0" height="900"/></hh:charProperties><hh:bullets>${bullets}</hh:bullets>` +
    `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/>${heading}</hh:paraPr></hh:paraProperties></hh:head>`)
  z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run>` +
    `<hp:run charPrIDRef="0"><hp:t>글</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="900" textheight="900" baseline="765" spacing="452" horzpos="0" horzsize="38000"/></hp:linesegarray></hp:p></hs:sec>`)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1)!
}
const textX = (svg: string, ch: string): number => Number(new RegExp(`<text x="([\\d.]+)"[^>]*>${ch}<`).exec(svg)![1])

describe("render: 정의 없는 글머리표", () => {
  it("정의 번호 0 이면 ● 를 찍고 글은 그 폭과 반 글자 뒤에서 시작한다", async () => {
    const svg = await page(`<hh:heading type="BULLET" idRef="0" level="0"/>`, `<hh:bullet id="1" char="-" useImage="0">${HEAD}</hh:bullet>`)
    assert.equal(textX(svg, "●"), 10)
    // ● 와 50% 간격을 적은 글머리표 정의와 같은 자리다
    const same = await page(`<hh:heading type="BULLET" idRef="1" level="0"/>`, `<hh:bullet id="1" char="●" useImage="0">${HEAD}</hh:bullet>`)
    assert.equal(textX(svg, "글"), textX(same, "글"))
    assert.ok(textX(svg, "글") > 10 + 9 * 0.9 + 4.5 && textX(svg, "글") <= 10 + 9 + 4.5, String(textX(svg, "글")))
  })
  it("정의가 있는 번호는 그 글머리표 그대로, 없는 다른 번호와 글머리표 아닌 문단은 머리가 없다", async () => {
    const own = await page(`<hh:heading type="BULLET" idRef="1" level="0"/>`, `<hh:bullet id="1" char="■" useImage="0">${HEAD}</hh:bullet>`)
    assert.equal(textX(own, "■"), 10); assert.ok(!own.includes("●"))
    for (const h of [`<hh:heading type="BULLET" idRef="7" level="0"/>`, `<hh:heading type="NONE" idRef="0" level="0"/>`]) {
      const svg = await page(h)
      assert.ok(!svg.includes("●")); assert.equal(textX(svg, "글"), 10)
    }
  })
})
