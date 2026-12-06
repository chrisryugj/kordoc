import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const secPr = `<hp:secPr><hp:pagePr width="20000" height="10000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
const seg = (v: number, h = 1000) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="${h}" textheight="${h}" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`

async function render(sec: string) {
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${sec}</hs:sec>`)
  return renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
}

describe("render: 구역 파일 하나에 구역 정의가 여럿", () => {
  it("구역 정의가 든 최상위 문단마다 새 구역(새 쪽) — 한 구역 스트림에 구역 나누기를 거듭한 HWP 를 바꾼 꼴", async () => {
    const p = (t: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>${t}</hp:t></hp:run>${seg(0)}</hp:p>`
    assert.equal((await render(p("가") + p("나") + p("다"))).pageSvgs.size, 3)
  })
})

describe("render: 종이·단 기준 크기 개체", () => {
  it("크기 기준이 종이면 값은 0.01% 비율 — 종이 너비 50% 그림은 종이 너비의 절반으로 그린다", async () => {
    const pic = (w: number, rel: string) => `<hp:pic id="1" textWrap="TOP_AND_BOTTOM"><hp:orgSz width="1000" height="1000"/><hp:curSz width="0" height="0"/>` +
      `<hp:sz width="${w}" widthRelTo="${rel}" height="4000" heightRelTo="ABSOLUTE"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="COLUMN"/>` +
      `<hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const doc = (w: number, rel: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}${pic(w, rel)}<hp:t/></hp:run>${seg(0, 4000)}</hp:p>`
    const regionW = async (w: number, rel: string) => {
      const r = await render(doc(w, rel))
      const pics = r.scene.regions.filter((x: { type: string }) => x.type === "image")
      return Math.round(pics[0]?.regions[0]?.width ?? 0)
    }
    // 종이 너비 20000 의 50% = 10000 HWPUNIT = 100pt. 그대로 읽으면 5000 HWPUNIT = 50pt
    assert.equal(await regionW(5000, "PAPER"), 100)
    assert.equal(await regionW(5000, "ABSOLUTE"), 50)
  })
})
