/**
 * header.xml 의 구역 수(secCnt)가 구역 파일보다 적으면 그 수만큼만 연다 (rhwp hwpx-02 한컴 PDF 5쪽: secCnt 1 에 구역 파일 둘,
 * 둘째 구역 글이 PDF 에 없다. 렌더는 둘째 구역을 6쪽에 그렸고 parse 는 6쪽이라고 냈다).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = (cnt: string) => `<hh:head ${ns} version="1.4"${cnt}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const secPr = `<hp:secPr><hp:pagePr width="20000" height="10000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
const para = (t: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>${t}</hp:t></hp:run>` +
  `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p>`

async function doc(cnt: string, second = para("둘째 구역")): Promise<Uint8Array> {
  const z = new JSZip()
  z.file("Contents/header.xml", head(cnt))
  z.file("Contents/section0.xml", `<hs:sec ${ns}>${para("첫 구역")}</hs:sec>`)
  z.file("Contents/section1.xml", `<hs:sec ${ns}>${second}</hs:sec>`)
  return z.generateAsync({ type: "uint8array" })
}

async function pages(cnt: string): Promise<string[]> {
  const r = await renderHwpxPages(await doc(cnt))
  return [...r.pageSvgs.values()].map(s => (s.includes("둘째 구역") ? "둘째" : s.includes("첫 구역") ? "첫" : "?"))
}

describe("render: header 구역 수", () => {
  it("secCnt 1 에 구역 파일이 둘이면 첫 구역만 그린다", async () => {
    assert.deepEqual(await pages(' secCnt="1"'), ["첫"])
  })

  it("secCnt 가 구역 파일 수와 같거나 없으면 모두 그린다", async () => {
    assert.deepEqual(await pages(' secCnt="2"'), ["첫", "둘째"])
    assert.deepEqual(await pages(""), ["첫", "둘째"])
  })
})

describe("parse: header 구역 수", () => {
  const read = async (cnt: string, second?: string, pages?: string) => {
    const r = await parse(Buffer.from(await doc(cnt, second)), { pages })
    assert.ok(r.success)
    return { mode: r.metadata?.pageMode, count: r.metadata?.pageCount, blocks: r.blocks.map(b => [b.text, b.pageNumber]), warned: (r.warnings ?? []).some(w => w.code === "INVISIBLE_TEXT") }
  }

  it("구역 수를 넘는 구역은 글만 내고 쪽에 넣지 않으며 경고한다", async () => {
    assert.deepEqual(await read(' secCnt="1"'), { mode: "layout", count: 1, blocks: [["첫 구역", 1], ["둘째 구역", undefined]], warned: true })
    assert.deepEqual((await read(' secCnt="1"', undefined, "1")).blocks, [["첫 구역", 1]])
  })

  it("열지 않는 구역의 줄 캐시가 없어도 앞 구역의 쪽 번호를 버리지 않는다", async () => {
    const bare = para("둘째 구역").replace(/<hp:linesegarray>.*<\/hp:linesegarray>/, "")
    assert.deepEqual(await read(' secCnt="1"', bare), { mode: "layout", count: 1, blocks: [["첫 구역", 1], ["둘째 구역", undefined]], warned: true })
  })

  it("구역 수가 파일 수와 같거나 없으면 구역마다 쪽을 더한다", async () => {
    for (const cnt of [' secCnt="2"', "", ' secCnt="9"']) assert.deepEqual(await read(cnt), { mode: "layout", count: 2, blocks: [["첫 구역", 1], ["둘째 구역", 2]], warned: false }, cnt)
  })
})
