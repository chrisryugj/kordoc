/**
 * 쪽 아래나 위로 완전히 나간 그림은 싣지 않는다. 한컴 PDF 에도 없다
 * (korea-kr 156782412: 꼬리말 글상자에서 넘친 둘째 표의 그림 셋이 용지 바닥 841.88pt 아래 842.2 ~ 845pt, PDF 에는 첫 표의 그림만)
 * 왼쪽·오른쪽으로 완전히 나간 그림도 같다(rhwp issue7333 aaaaaa: 용지 폭 595.28pt 밖 694.3pt 의 그림이 한컴 2020 PDF 50쪽 어디에도 없다)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
/** 용지 위에서 y 만큼 내리고 왼쪽에서 x 만큼 들인 30 × 20pt 그림(쪽 영역 제한 없음). angle 을 주면 돌린 그림 */
const pic = (y: number, angle = 0, x = 2000): string =>
  `<hp:pic textWrap="IN_FRONT_OF_TEXT">${angle ? `<hp:rotationInfo angle="${angle}" centerX="1500" centerY="1000"/>` : ""}<hp:sz width="3000" height="2000"/>` +
  `<hp:pos treatAsChar="0" flowWithText="0" allowOverlap="1" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="${y >>> 0}" horzOffset="${x >>> 0}"/><hp:outMargin/><hc:img binaryItemIDRef="p"/></hp:pic>`

/** 용지 600 × 800pt 한 쪽에 실린 그림의 위 자리 */
async function tops(body: string): Promise<number[]> {
  const z = new JSZip()
  const secPr = `<hp:secPr><hp:pagePr width="60000" height="80000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr>`
  z.file("Contents/header.xml", head); z.file("BinData/p.png", PNG)
  z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}${body}<hp:t>글</hp:t></hp:run>` +
    `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="58000"/></hp:linesegarray></hp:p></hs:sec>`)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  assert.equal(r.pageSvgs.size, 1)
  const svg = String(r.pageSvgs.get(1))
  return [...svg.slice(svg.indexOf("</defs>")).matchAll(/<use [^>]* y="([-\d.]+)"/g)].map(m => Number(m[1]))
}

describe("render: 쪽 밖 그림", () => {
  it("용지 바닥 아래에서 시작하는 그림과 용지 위로 다 나간 그림은 싣지 않는다", async () => {
    assert.deepEqual(await tops(pic(80000)), [])
    assert.deepEqual(await tops(pic(80500)), [])
    assert.deepEqual(await tops(pic(-2000)), [])
  })
  it("한 점이라도 쪽에 걸친 그림과 쪽 안 그림은 그대로 싣는다", async () => {
    assert.deepEqual(await tops(pic(79990)), [799.9])
    assert.deepEqual(await tops(pic(-1990)), [-19.9])
    assert.deepEqual(await tops(pic(30000) + pic(80500)), [300])
  })
  it("돌린 그림은 쪽 밖이어도 그대로 둔다", async () => {
    assert.equal((await tops(pic(80500, 30))).length, 1)
    assert.equal((await tops(pic(30000, 30, 60500))).length, 1)
  })
  it("용지 오른쪽에서 시작하는 그림과 용지 왼쪽으로 다 나간 그림은 싣지 않고, 한 점이라도 걸치면 싣는다", async () => {
    assert.deepEqual(await tops(pic(30000, 0, 60000)), [])
    assert.deepEqual(await tops(pic(30000, 0, 69430)), [])
    assert.deepEqual(await tops(pic(30000, 0, -3000)), [])
    assert.deepEqual(await tops(pic(30000, 0, 59990)), [300])
    assert.deepEqual(await tops(pic(30000, 0, -2990)), [300])
    assert.deepEqual(await tops(pic(30000) + pic(40000, 0, 60500)), [300])
  })
})
