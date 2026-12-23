import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="19000"/>`
const para = (t: string, v: number, extra = "") => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${extra}<hp:t>${t}</hp:t></hp:run><hp:linesegarray>${seg(v)}</hp:linesegarray></hp:p>`
/** 쪽 기준 아래 붙임(vertRelTo=PAGE·vertAlign=BOTTOM) 위아래 배치 1×1 표 — 높이 10000 */
const block = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="NONE" rowCnt="1" colCnt="1"><hp:sz width="19000" height="10000"/>` +
  `<hp:pos treatAsChar="0" vertRelTo="PAGE" horzRelTo="COLUMN" vertAlign="BOTTOM" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
  `<hp:tr><hp:tc><hp:subList>${para("발신", 0)}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="19000" height="10000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`

async function pages(secondV: number, hostText = "끝") {
  // 본문 39000. 끝 문단은 쪽 아래 붙임 표의 앵커 — 한컴은 그 줄을 vertpos 0 으로 저장한다
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr><hp:t>처음</hp:t></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray></hp:p>` +
    para("둘째", secondV) + para(hostText, 0, block) + `</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  const y = (n: number, t: string) => { const m = new RegExp(`<text[^>]*\\by="([\\d.]+)"[^>]*>[^<]*${t}`).exec(r.pageSvgs.get(n) ?? ""); return m ? Number(m[1]) : undefined }
  return { n: r.pageSvgs.size, host: y(1, hostText), second: y(1, "둘째") }
}

describe("render: 쪽 아래 붙임 개체를 품은 끝 문단의 저장 줄 0", () => {
  it("앞 줄 끝 + 줄(간격 포함)이 개체 위에 들면 새 쪽이 아니다 — 줄은 앞 줄 아래", async () => {
    // 앞 줄 끝 6000 + 1000 + 600 = 7600, 끝 문단 줄 1600 → 9200 ≤ 39000 − 10000 (한컴 PDF 1쪽, 저장 줄 0)
    const r = await pages(6000)
    assert.equal(r.n, 1)
    assert.ok(r.host !== undefined && r.second !== undefined && r.host > r.second + 10, `끝 줄 y=${r.host}, 앞 줄 y=${r.second}`)
  })
  it("개체 위에 줄이 안 들면 종전대로 새 쪽", async () => {
    // 28000 + 1600 = 29600, + 1600 = 31200 > 29000
    assert.equal((await pages(28000)).n, 2)
  })
})

describe("render: 저장 줄 문단의 쪽 아래 붙임 개체 위에 다시 짜는 문단", () => {
  /** k 번째 채움 문단의 글(한글만: 숫자는 다른 글꼴 조각으로 갈려 그려진다) */
  const label = (k: number): string => `채움${String.fromCharCode(0xac00 + k * 28)}`
  /** 줄이 저장된 첫 문단(쪽 아래 붙임 표의 앵커, withBlock) 뒤에 줄 캐시 없는 문단 n 개. 글이 놓인 쪽 */
  async function fillers(n: number, withBlock: boolean): Promise<{ n: number; pageOf: (t: string) => number }> {
    const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>` +
      `${withBlock ? block : ""}<hp:t>처음</hp:t></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray></hp:p>` +
      Array.from({ length: n }, (_, k) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${label(k)}</hp:t></hp:run></hp:p>`).join("") + `</hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    return { n: r.pageSvgs.size, pageOf: t => [...r.pageSvgs].find(([, svg]) => new RegExp(`<text[^>]*>[^<]*${t}`).test(svg))?.[0] ?? 0 }
  }
  it("뒤 문단은 개체 위까지만 들고 나머지는 다음 쪽", async () => {
    // rhwp issue8525 band_host_spacing_24 한컴 2020 PDF 2쪽(22·23 은 1쪽): 쪽 아래 표 위에 안 드는 끝 줄이 2쪽. 다시 짠 문단의 개체만 세어 모두 1쪽이었다
    // 본문 39000 에 표 10000: 줄 20개(줄마다 1000 이상)는 표가 없으면 한 쪽에 들고, 표가 있으면 29000 위에 드는 줄까지만 1쪽
    const free = await fillers(20, false)
    assert.equal(free.n, 1)
    const r = await fillers(20, true)
    assert.equal(r.n, 2)
    assert.equal(r.pageOf(label(0)), 1)
    assert.equal(r.pageOf(label(19)), 2)
    // 몇 줄뿐이면 그대로 한 쪽
    assert.equal((await fillers(5, true)).n, 1)
  })
})
