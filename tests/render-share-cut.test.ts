/**
 * 렌더: 첫 쪽 몫으로 저장된 표 높이(첫 행 안에서 가른 표)는 아래 여백 안에서 끝나도 가른다 (parse flowTableRows shareCut 과 같은 판정).
 *
 * rhwp issue5699 37787 규제영향분석서(한컴 2020 PDF 49쪽): 13쪽 바닥 53851 에서 시작하는 1행 칸 나눔 표의 저장 높이 18755 는 칸 높이 20219 보다
 * 작고, 표 위에서 저장 높이만큼 내려간 자리가 본문 바닥 72848 근처다. 한컴은 남은 행 조각을 14쪽 맨 위에 그려 14쪽이 빈 쪽이고 문단 앞 쪽 나눔
 * "< 규제의 개요 >" 는 15쪽이다. 렌더는 표를 아래 여백에 다 두어 14쪽에 제목을 찍었다(같은 일이 27쪽에 한 번 더, 47쪽).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
// 용지 높이 71000, 위 여백 500·아래 여백 3000: 본문 67500, 아래 여백 넘침 여유 3000
const secPr = `<hp:secPr><hp:pagePr width="20000" height="71000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="3000"/></hp:pagePr></hp:secPr>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
const para = (t: string, v: number, attrs = "", lead = "") => `<hp:p paraPrIDRef="0" ${attrs}><hp:run charPrIDRef="0">${lead}<hp:t>${t}</hp:t></hp:run>${seg(v)}</hp:p>`

/** 49000 에 앵커한 1행 칸 나눔 표(칸 높이 20000, 저장 높이 declared), 뒤에 쪽 나누기 문단. 쪽마다 든 글 */
async function pages(declared: number): Promise<string[][]> {
  const cell = `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>표칸</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="9000" height="20000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
  const tbl = `<hp:tbl id="7" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="9000" height="${declared}"/>` +
    `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr>${cell}</hp:tr></hp:tbl>`
  const sec = `<hs:sec ${ns}>${para("앞글", 0, "", secPr)}${para("", 49000, "", tbl)}${para("뒷글", 0, 'pageBreak="1"')}</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => ["앞글", "표칸", "뒷글"].filter(t => s.includes(`>${t}<`)))
}

describe("render: 첫 쪽 몫으로 저장된 표 높이", () => {
  it("첫 행 안에서 끝나는 저장 높이(18300, 칸 20000)면 남은 행 조각이 다음 쪽, 쪽 나누기 문단은 그다음 쪽", async () => {
    assert.deepEqual(await pages(18300), [["앞글", "표칸"], [], ["뒷글"]])
  })

  it("저장 높이가 행 높이와 같으면 아래 여백 안에서 끝나는 표는 가르지 않는다", async () => {
    assert.deepEqual(await pages(20000), [["앞글", "표칸"], ["뒷글"]])
  })
})
