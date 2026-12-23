/**
 * 렌더: 구역 끝 문단에 앵커한 쪽 영역 안 개체(문단 기준·위 정렬·flowWithText 1)가 본문 아래 끝을 넘으면 개체만 다음 쪽 본문 맨 위에 그린다.
 * 앵커 문단 글은 제자리다. 글 앞으로·글 뒤로 개체와 위아래 배치 도형(그림 밖)이 그렇다. 쪽 영역 제한을 끈 개체(flowWithText 0)는 넘쳐도 제자리.
 *
 * rhwp issue8660(한컴 2020 PDF): 30줄 뒤 마지막 문단 "ANCHOR" 에 오프셋 15770 으로 앵커한 글 앞으로 그림(2067)이 본문 바닥을 75 넘자 그림만
 * 2쪽 맨 위(15695 로 꼭 맞으면 1쪽). 같은 자리 위아래 배치 사각형도 2쪽 맨 위. 렌더는 1쪽 바닥 아래 여백에 그렸다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
// A4, 위 5668 + 머리말 4252, 아래 4252 + 꼬리말 4252: 본문 위 9920(99.2pt), 높이 65762
const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84186"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520"/></hp:linesegarray>`
const obj = (tag: string, wrap: string, vo: number, flow = "1") => `<hp:${tag} id="7" textWrap="${wrap}"><hp:sz width="1908" height="2067"/>` +
  `<hp:pos treatAsChar="0" flowWithText="${flow}" allowOverlap="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vo}" horzOffset="20000"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${tag === "pic" ? `<hc:img binaryItemIDRef="p"/>` : ""}</hp:${tag}>`
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")

/** 쪽마다 개체 자리(y pt) */
async function objPages(o: string): Promise<string[][]> {
  // 30줄(1600 씩) 뒤 마지막 문단 줄 48000
  const lines = Array.from({ length: 30 }, (_, k) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${k ? "" : secPr}<hp:t>L${k}</hp:t></hp:run>${seg(k * 1600)}</hp:p>`).join("")
  const last = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${o}<hp:t>ANCHOR</hp:t></hp:run>${seg(48000)}</hp:p>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${lines}${last}</hs:sec>`); z.file("BinData/p.png", png)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => [...s.matchAll(/data-kordoc-type="(?:image|shape)"[^>]*>\s*<(?:rect|path|g|use)[^>]*?\by="([\d.]+)"/g)].map(m => m[1]))
}

describe("render: 구역 끝 쪽 영역 안 개체가 본문 바닥을 넘을 때", () => {
  it("글 앞으로 그림이 넘으면 그림만 다음 쪽 본문 맨 위, 꼭 맞으면 제자리", async () => {
    // 48000 + 15770 + 2067 = 65837 > 65762 → 2쪽 99.2pt. 15695 면 65762 꼭 맞아 1쪽 99.2 + 480 + 156.95 = 736.15pt
    assert.deepEqual(await objPages(obj("pic", "IN_FRONT_OF_TEXT", 15770)), [[], ["99.2"]])
    assert.deepEqual(await objPages(obj("pic", "IN_FRONT_OF_TEXT", 15695)), [["736.15"]])
  })

  it("위아래 배치 사각형도 다음 쪽 맨 위, 쪽 영역 제한을 끈 그림은 제자리", async () => {
    assert.deepEqual((await objPages(obj("rect", "TOP_AND_BOTTOM", 16595))).map(p => p.length), [0, 1])
    // 99.2 + 480 + 165.95
    assert.deepEqual(await objPages(obj("pic", "IN_FRONT_OF_TEXT", 16595, "0")), [["745.15"]])
  })
})
