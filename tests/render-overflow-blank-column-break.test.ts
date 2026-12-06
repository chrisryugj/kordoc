import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (v: number, h = 1000) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="${h}" textheight="${h}" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
const para = (t: string, v: number, attrs = "") => `<hp:p paraPrIDRef="0" ${attrs}><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>${seg(v)}</hp:p>`
// 본문 9000: 글 줄 0·1600·…·8000 이 쪽을 채우고, 빈 문단이 쪽 바닥에 안 들어 새 쪽 0, 뒤 나누기 문단도 0
async function pages(breakAttr: string): Promise<number> {
  const body = Array.from({ length: 5 }, (_, i) => para(`가${i + 1}`, (i + 1) * 1600)).join("") + para("", 0) + para("나", 0, breakAttr)
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="10000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr><hp:t>가0</hp:t></hp:run>${seg(0)}</hp:p>${body}</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.size
}

describe("render: 쪽 바닥에서 넘어간 빈 문단 뒤 나누기 문단", () => {
  it("단 나누기 문단은 넘어간 빈 문단과 같은 쪽 — 쪽 나누기 문단은 종전대로 빈 문단 쪽 다음 새 쪽", async () => {
    assert.equal(await pages('columnBreak="1"'), 2)
    assert.equal(await pages('pageBreak="1"'), 3)
  })
})
