/**
 * header.xml 의 구역 수(secCnt)가 구역 파일보다 적으면 그 수만큼만 연다 (rhwp hwpx-02 한컴 PDF 5쪽: secCnt 1 에 구역 파일 둘,
 * 둘째 구역 글이 PDF 에 없다. 렌더는 둘째 구역을 6쪽에 그렸다).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = (cnt: string) => `<hh:head ${ns} version="1.4"${cnt}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const secPr = `<hp:secPr><hp:pagePr width="20000" height="10000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
const para = (t: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>${t}</hp:t></hp:run>` +
  `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p>`

async function pages(cnt: string): Promise<string[]> {
  const z = new JSZip()
  z.file("Contents/header.xml", head(cnt))
  z.file("Contents/section0.xml", `<hs:sec ${ns}>${para("첫 구역")}</hs:sec>`)
  z.file("Contents/section1.xml", `<hs:sec ${ns}>${para("둘째 구역")}</hs:sec>`)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => (s.includes("둘째 구역") ? "둘째" : s.includes("첫 구역") ? "첫" : "?"))
}

describe("render: header 구역 수", () => {
  it("secCnt 1 에 구역 파일이 둘이면 첫 구역만 그린다", async () => {
    assert.deepEqual(await pages(' secCnt="1"'), ["첫"])
  })

  it("secCnt 가 구역 파일 수와 같거나 없으면 모두 그린다", async () => {
    assert.deepEqual(await pages(' secCnt="2"'), ["첫", "둘째"])
    assert.deepEqual(await pages(""), ["첫", "둘째"])
  })
})
