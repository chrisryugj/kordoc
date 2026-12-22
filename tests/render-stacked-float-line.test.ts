/**
 * 렌더: 문단 위에서 쌓인 제 위아래 배치 표들이 첫 줄 자리를 덮고 다음 쪽까지 이어지면 줄은 표들이 끝난 뒤다. 줄을 덮은 첫 표가 앵커 쪽 안에서 끝나도
 * 그 아래 쌓인 표가 다음 쪽으로 가면 같다.
 *
 * rhwp issue6946 44529 물류정책 시행규칙 개정안(한컴 2020 PDF 13쪽): 한 문단에 앵커한 신고서 앞쪽 표(67751, 7쪽)와 뒤쪽 표(67090, 8쪽),
 * 그 문단 줄(vertpos 0)의 글자처럼 놓은 명령서 표(69464)는 9쪽이다. 렌더는 첫 표가 쪽을 넘지 않는다고 보아 줄을 7쪽에 두어 명령서를 신고서 위에
 * 겹쳐 그리고 한 쪽 모자랐다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
// 용지 높이 71000, 위아래 여백 500: 본문 70000
const secPr = `<hp:secPr><hp:pagePr width="20000" height="71000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
const seg = (v: number, h = 1000) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="${h}" textheight="${h}" baseline="850" spacing="600" horzpos="0" horzsize="19000"/></hp:linesegarray>`
const tbl = (t: string, h: number, tac: string) => `<hp:tbl id="${h}" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="19000" height="${h}"/>` +
  `<hp:pos treatAsChar="${tac}" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
  `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
  `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="19000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`

describe("render: 쌓인 제 표들이 덮은 첫 줄", () => {
  it("첫 표는 앵커 쪽에서 끝나고 쌓인 둘째 표가 다음 쪽이면 줄(글자처럼 놓은 표)은 그다음 쪽", async () => {
    // 표1 60000(1쪽), 표2 50000(1쪽 표1 아래에 안 들어 2쪽), 줄 0 의 인라인 표 65000 은 3쪽. 다음 문단은 4쪽
    const p0 = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}${tbl("표1", 60000, "0")}${tbl("표2", 50000, "0")}${tbl("인라인", 65000, "1")}<hp:t></hp:t></hp:run>${seg(0, 65000)}</hp:p>`
    const p1 = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run>${seg(0)}</hp:p>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${p0}${p1}</hs:sec>`)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    const names = ["표1", "표2", "인라인", "다음"]
    assert.deepEqual([...r.pageSvgs.values()].map(s => names.filter(t => s.includes(`>${t}<`))), [["표1"], ["표2"], ["인라인"], ["다음"]])
  })
})
