import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (v: number, w = 9000) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${w}"/></hp:linesegarray>`
/** 칸 안 떠 있는 표(문단 기준, 높이 h) */
const floatTbl = (h: number) => `<hp:tbl rowCnt="1" colCnt="1" textWrap="TOP_AND_BOTTOM" pageBreak="CELL"><hp:sz width="8000" height="${h}"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
  `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>표</hp:t></hp:run>${seg(0, 8000)}</hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="8000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`

describe("render: 쪽에서 갈린 가운데 정렬 칸의 첫 쪽 조각", () => {
  it("첫 쪽 조각을 맞출 때 칸 안 떠 있는 표 바닥도 센다: 줄만 보고 남는 높이를 크게 잡아 글을 쪽 아래로 밀지 않는다", async () => {
    // 본문 39000. 칸(가운데 정렬) 첫 문단 줄 하나에 높이 36000 표가 앵커하고, 뒤 다섯 문단은 한컴이 다음 쪽으로 갈라 저장(vertpos 0 부터)했다.
    // 첫 쪽 조각 내용 바닥 = 표 바닥 36000: 줄 바닥(1000)만 보면 글이 남는 높이 절반만큼(약 190pt) 내려가 쪽 밖으로 넘쳤다(한컴 PDF: 칸 첫 줄이 표 바로 위)
    const cell = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${floatTbl(36000)}<hp:t>앞</hp:t></hp:run>${seg(0)}</hp:p>` +
      [0, 1600, 3200, 4800, 6400].map(v => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run>${seg(v)}</hp:p>`).join("")
    const outer = `<hp:tbl rowCnt="1" colCnt="1" textWrap="TOP_AND_BOTTOM" pageBreak="CELL"><hp:sz width="10000" height="39000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr><hp:tc><hp:subList vertAlign="CENTER">${cell}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="46000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>${outer}<hp:t/></hp:run>${seg(39000, 19000)}</hp:p></hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    const svg = r.pageSvgs.get(1)!
    const m = /<text[^>]*\by="([\d.]+)"[^>]*>[^<]*앞/.exec(svg)
    assert.ok(m, "첫 쪽에 칸 첫 줄이 있다")
    // 첫 쪽 조각 높이 39000 − 내용 36000 = 남는 3000 의 절반(15pt) 아래: 줄 바닥만 보면 약 190pt 아래
    assert.equal(r.pageSvgs.size, 2)
    assert.ok(Number(m[1]) < 40, `칸 첫 줄 y=${m[1]}`)
  })
})
