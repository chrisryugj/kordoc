/**
 * 렌더: 칸이 모두 다시 짠(저장 줄 없는) 문단뿐이고 행이 칸 저장 높이대로인 표가, 저장 높이(sz)와 같은 높이로 본문 바닥을 넘으면 아래 여백에
 * 두지 않고 가른다. 한컴도 그 높이로 새로 짜서 가른다. 한컴이 저장한 표(칸 줄 캐시 있음)는 종전대로 아래 여백 안이면 한 쪽.
 *
 * rhwp issue8690 float_line_rowspan_infront_top·center(한컴 2020 PDF 2쪽): 쪽 맨 위 14행 표 70000(행 5000)이 본문 65762 를 넘자 끝 행과
 * 뒤 문단 "END" 가 2쪽. 렌더는 아래 여백(8504) 안에서 끝난다고 보고 1쪽에 다 그렸다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
// A4, 위 5668 + 머리말 4252, 아래 4252 + 꼬리말 4252: 본문 65762, 아래 여백 8504
const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84186"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="30000"/></hp:linesegarray>`

/** 14행 표(행 5000, 표 70000) 뒤 "END". cached 면 칸·본문 문단에 줄 캐시를 둔다 */
function doc(cached: boolean, pageBreak = "CELL"): string {
  const rows = Array.from({ length: 14 }, (_, r) => `<hp:tr><hp:tc><hp:subList vertAlign="TOP"><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>R${r}</hp:t></hp:run>${cached ? seg(0) : ""}</hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="30000" height="5000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr>`).join("")
  const tbl = `<hp:tbl id="9" textWrap="TOP_AND_BOTTOM" pageBreak="${pageBreak}" rowCnt="14" colCnt="1"><hp:sz width="30000" height="70000"/>` +
    `<hp:pos treatAsChar="0" flowWithText="1" allowOverlap="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${rows}</hp:tbl>`
  // 저장본은 표 하나짜리 서식(아래 여백에 두는 근거와 같은 꼴): 뒤 문단 없이
  return `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}${tbl}</hp:run>${cached ? seg(0) : ""}</hp:p>` +
    (cached ? "" : `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>END</hp:t></hp:run></hp:p>`) + `</hs:sec>`
}

async function render(cached: boolean, pageBreak = "CELL"): Promise<string[]> {
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", doc(cached, pageBreak))
  return [...(await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), cached ? undefined : { reflow: true })).pageSvgs.values()]
}
const pages = async (cached: boolean): Promise<number> => (await render(cached)).length

describe("render: 다시 짠 표가 저장 높이대로 본문 바닥을 넘을 때", () => {
  it("아래 여백에 두지 않고 갈라 2쪽", async () => {
    assert.equal(await pages(false), 2)
  })

  it("한컴이 저장한 같은 표는 종전대로 아래 여백 안이면 한 쪽", async () => {
    assert.equal(await pages(true), 1)
  })

  // 나누지 않는 표는 한컴도 가르지 않는다(rhwp issue8471 pushed_none 한컴 2020 PDF 3쪽: 본문 65762 를 넘는 40행 NONE 표 73960 이
  // 아래 여백까지 한 쪽. 갈라서 끝 다섯 행을 다음 쪽 "N1 끝" 옆에 그렸다). 쪽 맨 위에서도 본문을 넘으면 통째로 다음 쪽이고 뒤 문단은 앵커 쪽에 남는다
  // (rhwp none_table_declared_fits 한컴 2020 PDF 1·2쪽)
  it("다시 짠 나누지 않는 표가 본문을 넘으면 통째로 다음 쪽, 뒤 문단은 앵커 쪽", async () => {
    const svgs = await render(false, "NONE")
    assert.deepEqual(["R0", "R13", "END"].map(t => svgs.findIndex(svg => svg.includes(`>${t}<`))), [1, 1, 0])
    assert.equal(svgs.length, 2)
  })
})
