/**
 * 렌더: 옆에 글 들 틈 없는 어울림(SQUARE) 표도 위아래 배치처럼 제 문단 줄을 표 아래로 민다. 문단 위에서 시작한 그 표가 쪽을 넘어 끝나는 자리
 * (표 끝 쪽 좌표)에 줄이 저장됐으면 표는 문단 위에서 시작하고 줄은 표 끝 쪽이다(글 있는 문단도).
 *
 * rhwp issue1891 external_bindata_link(한컴 2020 PDF 70쪽): 27쪽 "<주거약자법 시행령(…안전기준)>" 뒤 문단의 온 폭 어울림 표(저장 28848)가
 * 28쪽 62735 에서 끝나고 그 문단 글 "<…편의시설 설치기준)>" 줄이 62735 에 저장됐다. 다음 문단의 어울림 표는 28쪽 그 줄 아래 64335 에서 시작해
 * 30쪽 18568 에서 끝나고, 그 문단 글 줄이 18568 이다. 렌더는 첫 줄을 27쪽 62735(표 위)에, 둘째 문단을 29쪽에 놓아 두 쪽에 걸쳐 겹치고 한 쪽 늘었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
// 용지 71000 × 20000, 여백 500·500·500·3000: 본문 19000 × 67500
const secPr = `<hp:secPr><hp:pagePr width="20000" height="71000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="3000"/></hp:pagePr></hp:secPr>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="19000"/></hp:linesegarray>`
const para = (t: string, v: number, lead = "") => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${lead}<hp:t>${t}</hp:t></hp:run>${seg(v)}</hp:p>`
const row = (t: string, r: number) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
  `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="19000" height="40000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`

/** 앞글(0) 뒤 문단 위(1600)에 앵커한 온 폭 2행 표(행 40000 둘, 행 나눔, 저장 높이 = 첫 쪽 몫 40000): 둘째 행은 다음 쪽 0~40000. 문단 줄은 40000 */
async function pages(wrap: string): Promise<string[][]> {
  const tbl = `<hp:tbl id="7" textWrap="${wrap}" textFlow="BOTH_SIDES" pageBreak="TABLE" rowCnt="2" colCnt="1"><hp:sz width="19000" height="40000"/>` +
    `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${row("행1", 0)}${row("행2", 1)}</hp:tbl>`
  const sec = `<hs:sec ${ns}>${para("앞글", 0, secPr)}${para("앵커글", 40000, tbl)}${para("뒷글", 41600)}</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => ["앞글", "행1", "행2", "앵커글", "뒷글"].filter(t => s.includes(`>${t}<`)))
}

describe("render: 문단 위에서 시작해 쪽을 넘는 제 표 끝에 저장된 글 있는 앵커 줄", () => {
  it("옆 틈 없는 어울림 표: 표는 문단 위, 앵커 줄과 뒤 문단은 표 끝 쪽", async () => {
    assert.deepEqual(await pages("SQUARE"), [["앞글", "행1"], ["행2", "앵커글", "뒷글"]])
  })

  it("위아래 배치 표도 같다", async () => {
    assert.deepEqual(await pages("TOP_AND_BOTTOM"), [["앞글", "행1"], ["행2", "앵커글", "뒷글"]])
  })

  it("다음 쪽으로 되돌려 저장된 줄의 어울림 표는 앞 문단 끝에서 시작한다(표 끝 = 줄)", async () => {
    const r2 = (t: string, r: number, h: number) => row(t, r).replace('height="40000"', `height="${h}"`)
    // 앞 문단 끝 41600 에서 시작하는 2행 표(20000·30000): 첫 행 61600 까지 2쪽, 둘째 행 다음 쪽 0~30000. 문단 줄은 30000(앞 줄 40000 보다 위)
    const tbl = `<hp:tbl id="8" textWrap="SQUARE" textFlow="BOTH_SIDES" pageBreak="TABLE" rowCnt="2" colCnt="1"><hp:sz width="19000" height="20000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${r2("디행1", 0, 20000)}${r2("디행2", 1, 30000)}</hp:tbl>`
    const first = `<hp:tbl id="7" textWrap="SQUARE" textFlow="BOTH_SIDES" pageBreak="TABLE" rowCnt="2" colCnt="1"><hp:sz width="19000" height="40000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${row("행1", 0)}${row("행2", 1)}</hp:tbl>`
    const sec = `<hs:sec ${ns}>${para("앞글", 0, secPr)}${para("앵커글", 40000, first)}${para("디글", 30000, tbl)}${para("끝글", 31600)}</hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    const got = [...r.pageSvgs.values()].map(s => ["앞글", "행1", "행2", "앵커글", "디행1", "디행2", "디글", "끝글"].filter(t => s.includes(`>${t}<`)))
    assert.deepEqual(got, [["앞글", "행1"], ["행2", "앵커글", "디행1"], ["디행2", "디글", "끝글"]])
  })
})
