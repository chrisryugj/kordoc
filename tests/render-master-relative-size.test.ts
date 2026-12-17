/**
 * 바탕쪽 개체의 비율 크기(sz widthRelTo PAGE 등, 0.01% 단위). 구역 본문은 그리기 전에 HWPUNIT 로 바꾸는데 바탕쪽은 바꾸지 않아,
 * 쪽 폭 100%(10000) 선이 100pt 로 자리 잡혔다. 한컴 PDF(가로 쪽, 용지 가운데 정렬 쪽 폭 100% 꼬리 선): x 85 ~ 756, 종전 370.9 ~ 1042.7
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
/** 용지 가운데 정렬, 쪽(본문) 폭 100% 인 채운 사각형(꼬리 선) */
const line = `<hp:rect textWrap="TOP_AND_BOTTOM"><hp:sz width="10000" widthRelTo="PAGE" height="300" heightRelTo="ABSOLUTE"/>` +
  `<hp:pos treatAsChar="0" flowWithText="1" allowOverlap="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="BOTTOM" horzAlign="CENTER" vertOffset="3968" horzOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:fillBrush><hc:winBrush faceColor="#6182D6" hatchColor="#999999" alpha="0"/></hc:fillBrush>` +
  `<hc:pt0 x="0" y="0"/><hc:pt1 x="67180" y="0"/><hc:pt2 x="67180" y="300"/><hc:pt3 x="0" y="300"/></hp:rect>`
// 가로 쪽(84188 × 59528), 왼쪽·오른쪽 여백 8504 → 본문 폭 67180
const secPr = `<hp:secPr><hp:pagePr landscape="NARROWLY" width="59528" height="84188"><hp:margin header="4252" footer="4252" left="8504" right="8504" top="0" bottom="0"/></hp:pagePr><hp:masterPage idRef="masterpage0"/></hp:secPr>`

describe("바탕쪽 개체의 비율 크기", () => {
  it("쪽 폭 100% 선은 본문 폭으로, 용지 가운데에 놓인다", async () => {
    const z = new JSZip()
    z.file("Contents/header.xml", head)
    z.file("Contents/masterpage0.xml", `<masterPage ${ns} id="masterpage0" type="BOTH"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${line}<hp:t/></hp:run>${seg}</hp:p></hp:subList></masterPage>`)
    z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>본문</hp:t></hp:run>${seg}</hp:p></hs:sec>`)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    const svg = String([...r.pageSvgs.values()][0])
    const m = svg.match(/<rect x="([\d.-]+)" y="[\d.-]+" width="([\d.]+)" height="[\d.]+" fill="#6182D6"/)
    assert.ok(m, svg.slice(0, 2000))
    assert.ok(Math.abs(Number(m![1]) - 85.04) < 0.05 && Math.abs(Number(m![2]) - 671.8) < 0.05, `x ${m![1]} 폭 ${m![2]}`)
  })
})
