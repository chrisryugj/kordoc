/**
 * 렌더: 저장 줄을 쓰는 글 없는 문단의 위아래 배치 표(줄 아래로 띄운 표) 뒤에 줄 정보 없는(다시 짜는) 문단이 오면 그 문단은 표 아래부터 짠다.
 * 표가 쪽을 넘으면 다음 쪽 표 나머지 바로 아래.
 *
 * rhwp issue9983 deleted-row(한컴 2024 PDF 82쪽): 6쪽 67678 줄 아래 448 띄운 1행 칸 나눔 표가 7쪽으로 갈리고, 줄 정보 없는 "② 이해관계자 의견수렴" 은
 * 7쪽 표 나머지 바로 아래다. 다시 짜기가 저장 줄 바로 뒤(68278)에 짜서 6쪽 표 위에 겹치거나(표를 가르지 않을 때) 7쪽 바닥에 그렸다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
// 용지 높이 71000, 위 여백 500·아래 여백 3000: 본문 67500
const secPr = `<hp:secPr><hp:pagePr width="20000" height="71000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="3000"/></hp:pagePr></hp:secPr>`
const seg = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/>`
const cached = (t: string, v: number, lead = "") => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${lead}<hp:t>${t}</hp:t></hp:run><hp:linesegarray>${seg(v)}</hp:linesegarray></hp:p>`
const uncached = (t: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p>`

/** 60000 의 글 없는 줄 아래 448 띄운 1행 칸 나눔 표(칸 줄 여섯, 칸 높이 9600, 저장 높이 sz), 뒤에 줄 정보 없는 두 문단. 쪽마다 [글, y] */
async function pages(sz: number): Promise<Array<Array<[string, number]>>> {
  const lines = Array.from({ length: 6 }, (_, k) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸${k + 1}</hp:t></hp:run><hp:linesegarray>${seg(k * 1600)}</hp:linesegarray></hp:p>`).join("")
  const tbl = `<hp:tbl id="7" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="9000" height="${sz}"/>` +
    `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="448"/><hp:outMargin left="0" right="0" top="141" bottom="141"/>` +
    `<hp:tr><hp:tc><hp:subList>${lines}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
    `<hp:cellSz width="9000" height="9600"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
  const sec = `<hs:sec ${ns}>${cached("앞글", 58400, secPr)}${cached("", 60000, tbl)}${uncached("뒷글")}${uncached("끝글")}</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => [...s.matchAll(/<text x="[^"]+" y="([^"]+)"[^>]*>([^<]+)</g)].map(m => [m[2], Number(m[1])] as [string, number]))
}
const texts = (ps: Array<Array<[string, number]>>) => ps.map(p => p.map(([t]) => t).sort())
const yOf = (p: Array<[string, number]>, t: string) => p.find(([x]) => x === t)?.[1] ?? NaN

describe("render: 저장 줄 문단의 띄운 위아래 배치 표 뒤 다시 짜는 문단", () => {
  it("표가 다음 쪽으로 갈리면(저장 높이 6900 = 첫 쪽 몫) 뒤 문단은 다음 쪽 표 나머지 바로 아래", async () => {
    const ps = await pages(6900)
    assert.deepEqual(texts(ps), [["앞글", "칸1", "칸2", "칸3", "칸4"], ["끝글", "뒷글", "칸5", "칸6"]])
    // 표 나머지(칸5·칸6) 바로 아래. 쪽 바닥(저장 줄 뒤 자리)이 아니다
    assert.ok(yOf(ps[1], "뒷글") > yOf(ps[1], "칸6") && yOf(ps[1], "뒷글") < yOf(ps[1], "칸6") + 30, JSON.stringify(ps[1]))
  })

  it("표가 아래 여백 안에서 끝나 가르지 않으면 뒤 문단은 표에 겹치지 않고 다음 쪽 맨 위", async () => {
    const ps = await pages(9600)
    assert.deepEqual(texts(ps), [["앞글", "칸1", "칸2", "칸3", "칸4", "칸5", "칸6"], ["끝글", "뒷글"]])
    assert.ok(yOf(ps[1], "뒷글") < 20, JSON.stringify(ps[1]))
  })
})
