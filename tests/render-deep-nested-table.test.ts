/**
 * 표를 아홉 번 중첩한 칸 글도 그린다 (docs1094 73498 규제영향분석서: 7×2 표 근거설명 칸 안에 1×1 떠 있는 표를 여덟 번 중첩했고, 그 안 글이
 * 한컴 2020 PDF 21~24쪽을 채운다. 렌더는 그리기 깊이 16 에서 잘라 네 쪽이 빈 칸 틀이었다).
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

/** 1×1 떠 있는 표를 n 번 중첩, 맨 안 칸에 글 "속글" */
function nested(n: number): string {
  if (n === 0) return `<hp:t>속글</hp:t>`
  const w = 9000 - (9 - n) * 200
  return `<hp:tbl rowCnt="1" colCnt="1" textWrap="TOP_AND_BOTTOM"><hp:sz width="${w}" height="2000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList vertAlign="TOP"><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${nested(n - 1)}</hp:run>${seg}</hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="2000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
}

describe("render: 여러 번 중첩한 표", () => {
  it("아홉 번 중첩한 표 안 칸 글도 그린다", async () => {
    const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>` +
      `${nested(9)}</hp:run>${seg}</hp:p></hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    assert.match(r.pageSvgs.get(1) ?? "", />속글<\/text>/)
    assert.ok(!r.scene.warnings.some(w => w.includes("중첩 깊이")), r.scene.warnings.join(" / "))
  })
})
