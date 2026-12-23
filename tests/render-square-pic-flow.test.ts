/**
 * 렌더: 한 문단에 앵커한 겹침 금지(allowOverlap 0) 문단 기준 어울림 그림 둘 이상은 가로로 겹치는 앞 그림 아래로 쌓이고, 남은 자리에 안 들면
 * 다음 쪽 본문 맨 위에서 이어 쌓인다. 겹침 허용 그림은 종전대로 제자리에 겹친다.
 *
 * rhwp issue8842 hpv_cohort_final_report(한컴 2020 PDF 211~234쪽): 한 문단에 자리 0/0 으로 앵커한 42520×60110 그림 24장이 쪽마다 한 장이고
 * 둘째부터 본문 맨 위다(저장 줄도 쪽마다 그림 옆 3480 폭). 렌더는 앵커 자리에 24장을 겹쳐 그려 212쪽부터 비었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
// A4, 왼쪽·오른쪽 8504, 위 5668 + 머리말 4252, 아래 4252 + 꼬리말 4252: 본문 42520 × 65762, 본문 위 99.2pt
const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84186"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr>`
const pic = (k: number, overlap: string) => `<hp:pic id="${k}" textWrap="SQUARE"><hp:sz width="30000" height="50000"/><hp:pos treatAsChar="0" flowWithText="1" allowOverlap="${overlap}" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="p"/></hp:pic>`
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
const seg = (v: number, h: number, w: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="${h}" horzsize="${w}"/></hp:linesegarray>`
const para = (t: string, v: number) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>${seg(v, 30000, 12520)}</hp:p>`

/** 쪽마다 그림 자리(x,y pt) */
async function picsByPage(overlap: string): Promise<string[][]> {
  // 앵커 문단 줄 1600, 뒤 쪽들의 저장 줄은 그림 옆 좁은 폭(한컴 저장본처럼)
  const ps = [`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>HEAD</hp:t></hp:run>${seg(0, 0, 42520)}</hp:p>`,
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic(1, overlap)}${pic(2, overlap)}${pic(3, overlap)}<hp:t>ANCHOR</hp:t></hp:run>${seg(1600, 30000, 12520)}</hp:p>`,
    para("B1", 3200), para("C1", 0), para("C2", 1600), para("D1", 0), para("D2", 1600)]
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${ps.join("")}</hs:sec>`); z.file("BinData/p.png", png)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => [...s.matchAll(/data-kordoc-type="image"[^>]*>\s*<use href="#[^"]*" x="([\d.]+)" y="([\d.]+)"/g)].map(m => `${m[1]},${m[2]}`))
}

describe("render: 한 문단의 겹침 금지 어울림 그림 여럿", () => {
  it("앞 그림 아래 남은 자리에 안 드는 그림은 다음 쪽 본문 맨 위, 쪽마다 한 장", async () => {
    // 첫 그림은 문단 위(본문 위 99.2pt + 줄 16pt), 둘째·셋째는 다음 쪽들 본문 맨 위
    assert.deepEqual(await picsByPage("0"), [["85.04,115.2"], ["85.04,99.2"], ["85.04,99.2"]])
  })

  it("겹침 허용 그림은 제자리에 겹친다", async () => {
    assert.deepEqual(await picsByPage("1"), [["85.04,115.2", "85.04,115.2", "85.04,115.2"], [], []])
  })
})
