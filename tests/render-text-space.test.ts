/**
 * 글 조각의 앞·뒤 빈칸. 크롬·엣지(145~159)는 맨 바깥 svg 의 xml:space="preserve" 를 글에 적용하지 않아 조각 앞·뒤 빈칸이 사라지고,
 * 폭 맞춤(textLength)이 남은 글자를 그 폭까지 벌려 글자 자리가 밀렸다. <text> 에 직접 적은 것만 지킨다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
const run = (text: string, id = 0): string => `<hp:run charPrIDRef="${id}"><hp:t>${text}</hp:t></hp:run>`

/** 한 줄짜리 쪽의 글 조각: [글, <text> 속성]. 글자 모양 0 은 보통, 1 은 진하게라 두 run 은 조각이 갈린다 */
async function texts(runs: string): Promise<Array<[text: string, attrs: string]>> {
  const head = `<hh:head ${ns}><hh:charProperties><hh:charPr id="0" height="1000"/><hh:charPr id="1" height="1000"><hh:bold/></hh:charPr></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run>${runs}` +
    `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="38000"/></hp:linesegarray></hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const svg = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1)!
  return [...svg.matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)].map(m => [m[2], m[1]])
}
const kept = (attrs: string): boolean => /(^| )xml:space="preserve"/.test(attrs)

describe("render: 글 조각의 앞·뒤 빈칸", () => {
  it("앞이나 뒤에 빈칸이 있는 조각은 <text> 에 빈칸을 지키라고 적는다", async () => {
    const got = new Map(await texts(run("앞 글 ") + run("진한글", 1) + run(" 뒤 글자")))
    assert.deepEqual([...got.keys()], ["앞 글 ", "진한글", " 뒤 글자"])
    assert.ok(kept(got.get("앞 글 ")!), "뒤 빈칸"); assert.ok(kept(got.get(" 뒤 글자")!), "앞 빈칸")
    // 줄어들 빈칸이 없는 조각은 그대로 둔다(글마다 적으면 쪽이 커진다)
    assert.ok(!kept(got.get("진한글")!))
  })
  it("글자 자리를 읽는 쪽이 보는 x·y 는 여전히 맨 앞이다", async () => {
    for (const [, attrs] of await texts(run(" 앞 ") + run("뒤", 1))) assert.match(attrs, /^x="[\d.]+" y="[\d.]+" /)
  })
})
