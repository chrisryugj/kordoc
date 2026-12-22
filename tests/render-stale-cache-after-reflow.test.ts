/**
 * 렌더: 다시 짠(줄 정보 없는) 문단 뒤 저장 줄 문단의 저장 자리는 앞 문단의 옛 높이 기준이다. 다시 짠 끝보다 2000 넘게 위에 저장됐어도 그 자리가
 * 본문 맨 위 근처(2000 안)가 아니고 다시 짠 문단이 시작한 자리보다 아래면 같은 쪽이다. 다시 짠 끝 아래로 옮긴다.
 *
 * rhwp issue8282 tac_picture_square_textbox_left_overlap(한컴 2020 PDF 1쪽): 다시 짠 첫 문단이 여섯 줄(끝 13047)인데 "다음 문단" 저장 줄은
 * 9847 이다(두 줄 적게 센 옛 자리). 2000 넘게 위라 새 쪽으로 읽어 2쪽이었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
// 용지 71000 × 20000, 여백 500: 본문 19000 × 70000
const secPr = `<hp:secPr><hp:pagePr width="20000" height="71000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
// 줄 정보 없는 문단: 한 줄 열 글자 남짓(본문 19000), 여섯 줄쯤
const long = "가나다라마바사아자차카타파하".repeat(5)

/** 다시 짤 앞글 문단 뒤 "다음" 문단을 v 에 저장. 쪽마다 든 글 */
async function pages(v: number): Promise<string[][]> {
  const p0 = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>${long}</hp:t></hp:run></hp:p>`
  const p1 = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="19000"/></hp:linesegarray></hp:p>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${p0}${p1}</hs:sec>`)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => ["가나", "다음"].filter(t => s.includes(t)))
}

/** 본문 대부분을 채우는 다시 짤 앞글 뒤, 쪽 아래 붙임 위아래 배치 표(30000, 결재란 꼴)가 든 "다음" 끝 문단을 3200 에 저장. 쪽마다 든 글 */
async function bottomTablePages(): Promise<string[][]> {
  // 앞글은 본문 48000 쯤까지(서른 줄), 표 위(40000) 아래다
  const p0 = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>${long.repeat(8)}</hp:t></hp:run></hp:p>`
  const cell =`<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>결재</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="19000"/></hp:linesegarray></hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="19000" height="30000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
  const tbl = `<hp:tbl id="5" textWrap="TOP_AND_BOTTOM" pageBreak="NONE" rowCnt="1" colCnt="1"><hp:sz width="19000" height="30000"/>` +
    `<hp:pos treatAsChar="0" flowWithText="0" vertRelTo="PAGE" horzRelTo="PAGE" vertAlign="BOTTOM" horzAlign="LEFT" vertOffset="0" horzOffset="500"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr>${cell}</hp:tr></hp:tbl>`
  const p1 = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t>다음</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="3200" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="19000"/></hp:linesegarray></hp:p>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${p0}${p1}</hs:sec>`)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => ["가나", "다음", "결재"].filter(t => s.includes(t)))
}

describe("render: 다시 짠 문단 뒤 낡은 저장 줄", () => {
  // 옮긴 문단이 쪽 아래 붙임 개체 위에 들지 않으면 같은 쪽이 아니다: 종전대로 저장 자리(되돌림)로 두어 쪽 프리패스가 개체와 함께 다음 쪽으로 보낸다
  // (아차산메아리 게재 요청 공문: 다시 짠 본문 끝이 쪽 아래쪽인데 3200 대에 저장된 끝 문단을 그 아래로 옮겨, 쪽 아래 결재란 표가 "붙임" 줄 위에 겹쳤다)
  it("쪽 아래 붙임 개체 위에 들지 않으면 옮기지 않고 다음 쪽", async () => {
    assert.deepEqual(await bottomTablePages(), [["가나"], ["다음", "결재"]])
  })

  it("다시 짠 끝보다 2000 넘게 위에 저장됐어도 본문 맨 위 근처가 아니면 같은 쪽", async () => {
    assert.deepEqual(await pages(3200), [["가나", "다음"]])
  })

  it("본문 맨 위(0)에 저장된 줄은 종전대로 새 쪽", async () => {
    assert.deepEqual(await pages(0), [["가나"], ["다음"]])
  })
})
