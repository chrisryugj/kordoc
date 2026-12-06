import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
/** 한 행(높이 h) 위아래 배치 표 — 가로 x, 세로 오프셋 vo */
const tbl = (name: string, x: number, vo: number, h: number) => `<hp:tbl rowCnt="1" colCnt="1" textWrap="TOP_AND_BOTTOM" pageBreak="CELL"><hp:sz width="4000" height="${h}"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="${vo}" horzOffset="${x}"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
  `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${name}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="4000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`

describe("render: 같은 문단에 나란히 앵커한 위아래 배치 표 둘", () => {
  it("쪽 앞 패스도 그리기처럼 문단 위부터 쌓은 자리로 잰다 — 줄 아래로 보지 않아 다음 쪽 나누기 앞에 빈 쪽이 없다", async () => {
    // 본문 39000. 앞 문단 끝 21600 에서 문단 시작, 왼쪽 표 A(오프셋 0, 5000)·오른쪽 표 B(오프셋 6000, 5000) — 줄은 표 아래 33000 에 저장.
    // B 를 줄 아래(33000 + 6000)로 보면 쪽 바닥을 넘어 다음 쪽 나누기 문단이 셋째 쪽으로 갔다(한컴 PDF: 오프셋 13322 표가 문단 위 + 오프셋 자리)
    const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr><hp:t>가</hp:t></hp:run>${seg(20000)}</hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl("A", 0, 0, 5000)}${tbl("B", 6000, 6000, 5000)}<hp:t/></hp:run>${seg(33000)}</hp:p>` +
      `<hp:p paraPrIDRef="0" pageBreak="1"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run>${seg(0)}</hp:p></hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    assert.equal(r.pageSvgs.size, 2)
  })
})
