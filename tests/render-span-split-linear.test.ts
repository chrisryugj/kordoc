/**
 * 저장 부분이 많은(칸 줄 vertpos 가 자꾸 되돌아가는) 여러 행 칸 표의 쪽 나눔 시간은 줄 수에 비례한다.
 * 부분마다 칸 줄 전체를 다시 훑어(filter·find) 줄 수 × 부분 수였다: 되돌아가는 줄 3만 2천 개 칸 6.8초, 8천 개 0.45초(15배).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/index.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces><hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
const para = (v: number) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run>${seg(v)}</hp:p>`
const cell = (r: number, c: number, rs: number, h: number, body: string) => `<hp:tc><hp:subList vertAlign="TOP">${body}</hp:subList><hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="${rs}"/><hp:cellSz width="10000" height="${h}"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc>`

/** 4행 병합 칸 하나에 줄 n 개(vertpos 1600·0 번갈아, 줄마다 저장 부분이 갈린다) */
async function spanDoc(n: number): Promise<Uint8Array> {
  const body = Array.from({ length: n }, (_, k) => para(k % 2 ? 0 : 1600)).join("")
  const rows = [cell(0, 0, 4, 200000, body) + cell(0, 1, 1, 50000, para(0)), ...[1, 2, 3].map(r => cell(r, 1, 1, 50000, para(0)))]
  const tbl = `<hp:tbl rowCnt="4" colCnt="2" pageBreak="CELL" textWrap="TOP_AND_BOTTOM"><hp:sz width="20000" height="200000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${rows.map(r => `<hp:tr>${r}</hp:tr>`).join("")}</hp:tbl>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="59528" height="84188"><hp:margin header="0" footer="0" left="5000" right="5000" top="5000" bottom="5000"/></hp:pagePr></hp:secPr>${tbl}</hp:run>${seg(0)}</hp:p></hs:sec>`
  const z = new JSZip(); z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return z.generateAsync({ type: "uint8array" })
}

describe("render: 저장 부분이 많은 여러 행 칸 표", () => {
  it("쪽 나눔 시간은 줄 수에 비례한다", async () => {
    const time = async (n: number): Promise<number> => {
      const buf = await spanDoc(n)
      const t0 = performance.now()
      await renderHwpxPages(buf, { reflow: true })
      return performance.now() - t0
    }
    // 절대 시간 상한은 느린 CI 에서 넘쳐, 줄 4배에 시간이 늘어나는 비율로 본다: 선형이면 약 4배, 제곱이면 약 16배
    const a = Math.max(await time(8000), 50)
    const b = await time(32000)
    assert.ok(b / a < 10, `8천 줄 ${Math.round(a)}ms → 3만 2천 줄 ${Math.round(b)}ms (${(b / a).toFixed(1)}배)`)
  })
})
