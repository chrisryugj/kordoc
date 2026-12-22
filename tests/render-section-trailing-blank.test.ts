import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const secPr = `<hp:secPr><hp:pagePr width="20000" height="10000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
const para = (t: string, v: number, lead = "") => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${lead}<hp:t>${t}</hp:t></hp:run>${seg(v)}</hp:p>`
// 본문 9000 을 거의 채우는 떠 있는 표 (행 둘 × 4000)
const cell = (r: number) => `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
  `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="9000" height="4000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
const table = `<hp:tbl id="7" textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" rowCnt="2" colCnt="1"><hp:sz width="9000" height="8000"/>` +
  `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr>${cell(0)}</hp:tr><hp:tr>${cell(1)}</hp:tr></hp:tbl>`

async function pages(sec0: string): Promise<number> {
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", `<hs:sec ${ns}>${sec0}</hs:sec>`)
  z.file("Contents/section1.xml", `<hs:sec ${ns}>${para("다음 구역", 0, secPr)}</hs:sec>`)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.size
}

describe("render: 가운데 구역 끝의 빈 문단 쪽", () => {
  it("쪽 줄이 넘쳐 넘어간 빈 문단은 그 쪽을 찍는다 — 다음 구역은 그다음 쪽", async () => {
    const lines = Array.from({ length: 5 }, (_, i) => para(`가${i + 1}`, (i + 1) * 1600)).join("")
    assert.equal(await pages(para("가0", 0, secPr) + lines + para("", 0)), 3)
  })

  it("쪽 바닥 아래에 감춰 저장된 빈 문단 줄이 있어도 내용 줄이 본문에 들면 넘어간 빈 문단 쪽을 찍는다", async () => {
    // rhwp issue10066 고용동향 2021.12 한컴 2020 PDF 4쪽: 본문 72850 에 든 목차 표 줄(72683) 뒤 빈 문단 둘이 73683 에 감춰지고, 쪽 번호 감추기 빈
    // 문단이 다음 쪽 0. 감춘 빈 줄이 본문을 넘는다고 보아 그 쪽을 지워 다음 구역이 한 쪽 앞이었다
    const lines = Array.from({ length: 5 }, (_, i) => para(`가${i + 1}`, (i + 1) * 1600)).join("")
    assert.equal(await pages(para("가0", 0, secPr) + lines + para("", 9200) + para("", 9200) + para("", 0)), 3)
  })

  it("쪽 높이 떠 있는 표 뒤에 저장 vertpos 0 으로 넘어간 빈 문단 쪽은 찍지 않는다", async () => {
    assert.equal(await pages(para("", 0, secPr + table) + para("", 0)), 2)
  })
})

describe("render: 쪽 바닥에 겹쳐 저장된 빈 줄", () => {
  it("쪽 바닥을 넘친 빈 문단 뒤에 조금 위로 저장된 빈 문단은 새 쪽이 아니다 — 다음 글 문단만 새 쪽", async () => {
    // 본문 9000: 글 줄이 8000 까지, 빈 문단 8600(바닥 넘침) 뒤 빈 문단 8100, 그다음 글이 새 쪽 0
    const body = Array.from({ length: 5 }, (_, i) => para(`가${i + 1}`, (i + 1) * 1600)).join("") + para("", 8600) + para("", 8100) + para("나", 0)
    const z = new JSZip()
    z.file("Contents/header.xml", head)
    z.file("Contents/section0.xml", `<hs:sec ${ns}>${para("가0", 0, secPr)}${body}</hs:sec>`)
    assert.equal((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.size, 2)
  })
})
