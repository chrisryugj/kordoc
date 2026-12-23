/**
 * 렌더: 새 쪽 첫 줄에 앵커한 용지 기준 위 정렬 어울림 그림인데 앞 쪽 첫 줄이 이 그림 바닥 자리에 저장됐고, 앞 쪽에 놓인 다른 용지 기준 개체로는
 * 그 자리가 설명되지 않으면 그림은 앞 쪽에 그린다. 한컴은 문단을 앞 쪽에서 짜며 그림을 먼저 놓고, 그림에 밀린 앞 쪽 줄 뒤에 앵커 줄이 들지 않아
 * 줄만 다음 쪽으로 보냈다.
 *
 * rhwp issue8842 hpv_cohort_final_report(한컴 2020 PDF 172·173쪽): 172쪽 첫 줄 61656 = image81(용지 기준 7187, 높이 62969) 바닥 − 본문 위 8500,
 * image81 의 앵커 줄은 173쪽 첫 줄 62532(= 뒤 문단 image82 바닥). 한컴은 image81 을 172쪽, image82 를 173쪽에 그린다. 렌더는 둘 다 173쪽에
 * 겹쳐 그려 172쪽이 비었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
// A4, 위 5668 + 머리말 4252 = 본문 위 9920, 본문 높이 65762
const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84186"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr>`
/** 용지 기준 7000 에 놓은 높이 50000 그림: 바닥 57000 − 본문 위 9920 = 본문 좌표 47080 */
const pic = (k: number) => `<hp:pic id="${k}" textWrap="SQUARE"><hp:sz width="40000" height="50000"/><hp:pos treatAsChar="0" flowWithText="1" allowOverlap="1" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="7000" horzOffset="${7000 + k}"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="p"/></hp:pic>`
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
const p = (t: string, v: number, pics = "", lead = "") => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${lead}${pics}<hp:t>${t}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520"/></hp:linesegarray></hp:p>`

/** 쪽마다 그림 자리(x,y pt). 그림마다 가로 자리를 1 HWPUNIT 씩 달리했다 */
async function picsByPage(ownOnC: boolean): Promise<string[][]> {
  const ps = [p("HEAD", 0, "", secPr), p("H2", 60000),
    // 둘째 쪽: 첫 줄이 그림 바닥 자리(47080)
    p("C1", 47080, ownOnC ? pic(1) : ""), p("C2", 48680),
    // 셋째 쪽 첫 줄에 앵커한 그림 A
    p("ANCHOR", 0, pic(2)), p("D1", 1600)]
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${ps.join("")}</hs:sec>`); z.file("BinData/p.png", png)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => [...s.matchAll(/data-kordoc-type="image"[^>]*>\s*<use href="#[^"]*" x="([\d.]+)" y="([\d.]+)"/g)].map(m => `${m[1]},${m[2]}`))
}

describe("render: 앞 쪽 줄을 민 용지 기준 그림", () => {
  it("새 쪽 첫 줄에 앵커했어도 앞 쪽 첫 줄이 그 바닥 자리면 앞 쪽에 그린다", async () => {
    assert.deepEqual(await picsByPage(false), [[], ["70.02,70"], []])
  })

  it("앞 쪽에 앵커한 같은 그림이 그 자리를 설명하면 제 앵커 쪽에 그린다", async () => {
    assert.deepEqual(await picsByPage(true), [[], ["70.01,70"], ["70.02,70"]])
  })
})
