import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (v: number, size = 1000) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="${size}" textheight="${size}" baseline="850" spacing="600" horzpos="0" horzsize="19000"/>`
/** 글자처럼 놓은 그림(그림 바이트 없음) */
const pic = (h: number) => `<hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="10000" height="${h}"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`

async function pages(picH: number) {
  // 본문 39000. 빈 문단 → (새 쪽) 그림 문단 → (새 쪽) 빈 끝 문단
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray></hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic(picH)}</hp:run><hp:linesegarray>${seg(0, 20000)}</hp:linesegarray></hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"/><hp:linesegarray>${seg(0)}</hp:linesegarray></hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.size
}

describe("render: 본문보다 큰 글자처럼 놓은 개체 뒤 빈 끝 문단", () => {
  it("개체가 본문 높이보다 크면 그 쪽을 혼자 채워 뒤 빈 문단 쪽을 찍는다", async () => {
    assert.equal(await pages(100000), 3)
  })
  it("본문 안에 드는 개체 뒤 빈 끝 문단 쪽은 종전대로 찍지 않는다", async () => {
    assert.equal(await pages(30000), 2)
  })
})
