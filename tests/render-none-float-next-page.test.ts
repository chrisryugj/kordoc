/**
 * 나누지 않는(NONE) 위아래 배치 표가 앵커 쪽에 안 들어 다음 쪽으로 통째 가면, 뒤에 쪽을 되돌려(vertpos 리셋) 저장된 문단은 그 표 아래에
 * 들 때만 표 쪽, 아니면 그다음 쪽이다 (rhwp issue6795 1341000 사이버대학 신청서 한컴 PDF 12~14쪽: 인라인 표 줄 뒤 앵커 줄 51636 의 54417 표가
 * 13쪽에 혼자, vertpos 0 에 저장된 다음 문단의 인라인 표는 14쪽. 13쪽에 두어 두 표가 겹치고 끝까지 한 쪽 모자랐다).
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
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
const para = (t: string, v: number, lead = "") => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${lead}<hp:t>${t}</hp:t></hp:run>${seg(v)}</hp:p>`
const cell = (t: string, h: number) => `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
  `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="9000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
const tbl = (t: string, h: number, tac: string) => `<hp:tbl id="7" textWrap="TOP_AND_BOTTOM" pageBreak="NONE" rowCnt="1" colCnt="1"><hp:sz width="9000" height="${h}"/>` +
  `<hp:pos treatAsChar="${tac}" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr>${cell(t, h)}</hp:tr></hp:tbl>`
const line = (tp: number, v: number, h: number) => `<hp:lineseg textpos="${tp}" vertpos="${v}" vertsize="${h}" textheight="${h}" baseline="850" spacing="600" horzpos="0" horzsize="9000"/>`

/** 새 쪽 앵커 문단: 줄 0 에 인라인 표 50000, 줄 50600 에 나누지 않는 표 52000 의 앵커 글자. 뒤 문단을 next 에 저장. 쪽마다 든 글 */
async function pages(next: number): Promise<string[][]> {
  const anchor = `<hp:p paraPrIDRef="0" pageBreak="1"><hp:run charPrIDRef="0">${tbl("인라인", 50000, "1")}${tbl("표칸", 52000, "0")}<hp:t></hp:t></hp:run>` +
    `<hp:linesegarray>${line(0, 0, 50000)}${line(8, 50600, 1000)}</hp:linesegarray></hp:p>`
  const sec = `<hs:sec ${ns}>${para("앞글", 0, secPr)}${anchor}${para("뒷글", next)}</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => ["앞글", "인라인", "표칸", "뒷글"].filter(t => s.includes(`>${t}<`)))
}

/** 아래 여백 3000(본문 67500) 쪽에서 두 행(34000 씩, 합 68000) 나누지 않는 표를 앞과 같이 앵커하고 뒤 문단을 0 에 저장. 쪽마다 든 글 */
async function tallPages(): Promise<string[][]> {
  const sp = secPr.replace('bottom="500"', 'bottom="3000"')
  const row = (t: string, r: number) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="9000" height="34000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`
  const tall = `<hp:tbl id="9" textWrap="TOP_AND_BOTTOM" pageBreak="NONE" rowCnt="2" colCnt="1"><hp:sz width="9000" height="68000"/>` +
    `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${row("행1", 0)}${row("행2", 1)}</hp:tbl>`
  const anchor = `<hp:p paraPrIDRef="0" pageBreak="1"><hp:run charPrIDRef="0">${tbl("인라인", 50000, "1")}${tall}<hp:t></hp:t></hp:run>` +
    `<hp:linesegarray>${line(0, 0, 50000)}${line(8, 50600, 1000)}</hp:linesegarray></hp:p>`
  const sec = `<hs:sec ${ns}>${para("앞글", 0, sp)}${anchor}${para("뒷글", 0)}</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => ["앞글", "인라인", "행1", "행2", "뒷글"].filter(t => s.includes(`>${t}<`)))
}

/** 줄 캐시 없는(다시 짜는) 문서: 채움 20줄 뒤 빈 문단에 남은 자리에 안 드는 나누지 않는 표 52000, 뒤 "끝", 쪽 나누기 "다음". 쪽마다 든 글 */
async function reflowPages(): Promise<string[][]> {
  const plain = (t: string, pb = "0", lead = "") => `<hp:p paraPrIDRef="0" pageBreak="${pb}"><hp:run charPrIDRef="0">${lead}<hp:t>${t}</hp:t></hp:run></hp:p>`
  const fills = Array.from({ length: 20 }, (_, k) => plain(`채움${k + 1}`)).join("")
  const anchor = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl("표칸", 52000, "0").replace(seg(0), "")}<hp:t></hp:t></hp:run></hp:p>`
  const sec = `<hs:sec ${ns}>${plain("머리", "0", secPr)}${fills}${anchor}${plain("끝")}${plain("다음", "1")}</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), { reflow: true })
  return [...r.pageSvgs.values()].map(s => ["머리", "표칸", "다음"].filter(t => s.includes(`>${t}<`)))
}

/** 쪽 맨 위 빈 문단에 선언 69300(68800 + 500)인 두 행 NONE 표, 끝 행 글 줄 1200 으로 잰 높이가 본문 70000 을 넘는다. 뒤 문단을 1000 에 저장 */
async function topPages(nextBreak = false, lead = ""): Promise<string[][]> {
  const row = (t: string, r: number, h: number, lh: number) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>` +
    `<hp:linesegarray>${line(0, 0, lh)}</hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
    `<hp:cellSz width="9000" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr>`
  const t = `<hp:tbl id="11" textWrap="TOP_AND_BOTTOM" pageBreak="NONE" rowCnt="2" colCnt="1"><hp:sz width="9000" height="69300"/>` +
    `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${row("큰행", 0, 68800, 1000)}${row("끝행", 1, 500, 1200)}</hp:tbl>`
  const anchor = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}${lead}${t}<hp:t></hp:t></hp:run>${seg(0)}</hp:p>`
  const next = nextBreak ? para("뒷글", 1000).replace('<hp:p paraPrIDRef="0">', '<hp:p paraPrIDRef="0" pageBreak="1">') : para("뒷글", 1000)
  const sec = `<hs:sec ${ns}>${anchor}${next}</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => ["뒷글", "큰행", "끝행"].filter(x => s.includes(`>${x}<`)))
}

describe("render: 다음 쪽으로 통째 간 나누지 않는 위아래 배치 표 뒤 문단", () => {
  // 쪽 맨 위 표도 잰 높이가 본문을 넘고, 한컴 저장본이 뒤 문단을 표 아래로 밀지 않고 앵커 줄 바로 뒤에 이어 저장했으면 표는 다음 쪽 맨 위
  // (rhwp task2097 none_table_declared_fits 한컴 2020 PDF 2쪽: 선언 69700 인 NONE 표가 끝 행 글로 본문 70018 을 넘자 2쪽, "AFTER TABLE" 은 1쪽)
  it("쪽 맨 위 나누지 않는 표가 본문을 넘고 뒤 문단이 이어 저장됐으면 표만 다음 쪽", async () => {
    assert.deepEqual(await topPages(), [["뒷글"], ["큰행", "끝행"]])
  })

  // 뒤 문단이 쪽 나누기면 저장 자리가 표 자리 안이어도 한컴이 표를 옮겼다는 표지가 아니다(쪽 나누기 문단은 1500 같은 값으로도 저장된다).
  // 옮기면 1쪽이 비고 2쪽에서 표와 뒤 문단이 겹쳤다
  it("뒤 문단이 쪽 나누기면 표를 옮기지 않는다", async () => {
    assert.deepEqual(await topPages(true), [["큰행", "끝행"], ["뒷글"]])
  })

  // 다단 구역은 단 흐름이 따로라 이 규칙을 걸지 않는다. 지역 좌표 2단에서 옮긴 표가 없는 쪽을 가리켜 그리기가 예외로 멈췄다
  it("2단 구역에서는 표를 옮기지 않고 그리기가 멈추지 않는다", async () => {
    const colPr2 = `<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="1" sameGap="1000"/></hp:ctrl>`
    assert.deepEqual(await topPages(false, colPr2), [["뒷글", "큰행", "끝행"]])
  })

  // 다시 짠 문단에는 걸지 않는다: 다시 짜기는 표를 앵커 자리 높이로 세어 뒤 문단을 새 쪽 0 에 짠다. 되돌린 문단으로 읽어 표 쪽 다음으로 보내면
  // 한 쪽 늘었다(rhwp issue8471 pushed_none 한컴 2020 PDF 8쪽: 채움 20줄 뒤 30행 NONE 표가 7쪽, 쪽 나누기 "N4 머리" 는 8쪽. 렌더 9쪽)
  it("다시 짠 뒤 문단은 표 쪽 다음으로 보내지 않는다", async () => {
    assert.deepEqual(await reflowPages(), [["머리"], ["표칸"], ["다음"]])
  })

  // 본문보다 조금 큰 표도 가르지 않고 다음 쪽 맨 위에서 아래 여백으로 넘쳐 그린다(같은 1341000 한컴 PDF 13쪽: 본문 53292 에 바깥 여백까지 54697 인
  // "B. 수익용기본재산" 표가 본문 바닥 아래 약 1265 까지 한 쪽. 끝 두 행을 다음 쪽으로 갈라 한 쪽 늘었다)
  it("본문보다 조금 큰 나누지 않는 표는 다음 쪽 한 쪽에 다 그린다", async () => {
    assert.deepEqual(await tallPages(), [["앞글"], ["인라인"], ["행1", "행2"], ["뒷글"]])
  })

  it("쪽을 되돌려 표 위 자리(vertpos 0)에 저장된 뒤 문단은 표 쪽 다음 쪽이다", async () => {
    assert.deepEqual(await pages(0), [["앞글"], ["인라인"], ["표칸"], ["뒷글"]])
  })

  it("되돌리지 않고 이어 저장된 뒤 문단은 앵커 쪽에 남는다", async () => {
    assert.deepEqual(await pages(53000), [["앞글"], ["인라인", "뒷글"], ["표칸"]])
  })
})
