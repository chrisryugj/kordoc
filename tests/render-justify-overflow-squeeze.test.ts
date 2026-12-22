import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { fitTextLength } from "../src/render/rasterize.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr><hh:charPr id="1" height="1000"><hh:fontRef hangul="0" latin="0"/><hh:bold/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (tp: number, v: number, w: number) => `<hp:lineseg textpos="${tp}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${w}"/>`

// 양쪽 정렬 두 줄 문단의 첫 줄 "가나다라 마바사아|자차카타" — 함초롬바탕 한글 972·빈칸 500, 자연 폭 12,164. 둘째 run 의 x(pt)
async function secondRunX(width: number): Promise<number> {
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr><hp:t>머리</hp:t></hp:run><hp:linesegarray>${seg(0, 0, 30000)}</hp:linesegarray></hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가나다라 마바사아</hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>자차카타</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t>파하</hp:t></hp:run>` +
    `<hp:linesegarray>${seg(0, 1600, width)}${seg(13, 3200, width)}</hp:linesegarray></hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const svg = String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? "")
  return Number(svg.match(/<text x="([\d.]+)"[^>]*>자차카타<\/text>/)?.[1])
}

describe("render: 넘친 양쪽 정렬 줄 줄이기", () => {
  it("남는 폭은 빈칸에만 나눈다(+336)", async () => {
    assert.ok(Math.abs(await secondRunX(12500) - (5 + (8276 + 336) / 100)) < 0.01)
  })
  it("모자라면 빈칸은 제 폭의 20% 까지만, 나머지는 글자 사이마다 똑같이(모자람 1164 → 빈칸 −100, 글자 12개의 사이 11곳 −96.73)", async () => {
    // 한컴 PDF 넘친 줄 587개: 줄 끝 글자 뒤에는 줄이는 몫이 없다(글자 수로 나누면 끝 글자 자리가 가운데값 55, 사이 수로 나누면 4 HWPUNIT 다르다)
    const x = await secondRunX(11000)
    assert.ok(Math.abs(x - (5 + (8276 - 100 - 8 * 1064 / 11) / 100)) < 0.01, String(x))
  })
})

describe("render: 넘친 가운데 정렬 줄", () => {
  it("빈칸 없는 가운데 정렬 마지막 줄도 모자람을 글자 사이마다 똑같이 줄인다", async () => {
    const ns2 = ns
    const head2 = head.replace('<hh:align horizontal="JUSTIFY"/>', '<hh:align horizontal="CENTER"/>')
    const sec = `<hs:sec ${ns2}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr><hp:t>머리</hp:t></hp:run><hp:linesegarray>${seg(0, 0, 30000)}</hp:linesegarray></hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가나다라</hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>마바</hp:t></hp:run><hp:linesegarray>${seg(0, 1600, 5232)}</hp:linesegarray></hp:p></hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head2); z.file("Contents/section0.xml", sec)
    const svg = String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? "")
    // 자연 폭 5832(972 × 6) 이 줄 폭 5232 를 600 넘친다 — 글자 6개의 사이 다섯 곳 −120, 둘째 run 은 줄 시작 + (972 − 120) × 4
    const x = Number(svg.match(/<text x="([\d.]+)"[^>]*>마바<\/text>/)?.[1])
    assert.ok(Math.abs(x - (5 + (972 - 120) * 4 / 100)) < 0.01, String(x))
  })
})

describe("render: 배분 정렬·빈칸 없는 양쪽 정렬 줄 벌리기", () => {
  /** 한 문단(줄마다 글 하나)을 래스터 직전 꼴로 바꿔 글자마다 x(pt, 줄 왼쪽 끝 기준) */
  async function glyphX(align: string, lines: string[], width: number): Promise<string> {
    let at = 0
    const segs = lines.map((l, i) => { const t = seg(at, 1600 * (i + 1), width); at += l.length; return t }).join("")
    const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr></hp:run></hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${lines.join("")}</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p></hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head.replace('horizontal="JUSTIFY"', `horizontal="${align}"`)); z.file("Contents/section0.xml", sec)
    const svg = fitTextLength(String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? ""))
    return [...svg.matchAll(/<tspan x="([\d.]+)"[^>]*>([^<]+)<\/tspan>/g)].filter(m => m[2].trim()).map(m => `${m[2]}${(Number(m[1]) - 5).toFixed(1)}`).join(" ")
  }
  it("배분 정렬은 남는 폭을 빈칸까지 모든 글자 사이에 똑같이 나눠 끝 글자가 줄 끝에 닿는다(licbyl 18253769 1쪽)", async () => {
    // "가1 다" 자연 폭 972 + 550 + 500 + 972 = 2994, 줄 폭 5994: 사이 세 곳에 1000 씩
    assert.equal(await glyphX("DISTRIBUTE", ["가1 다"], 5994), "가0.0 119.7 다50.2")
  })
  it("빈칸 없는 양쪽 정렬 중간 줄은 글자 사이에 나누고, 마지막 줄은 벌리지 않는다(licbyl 15971359 1쪽 '제공')", async () => {
    // 종전에는 글자 폭을 배율로 늘여 끝 글자 뒤에도 남는 폭이 생겼다('제 공 ')
    assert.equal(await glyphX("JUSTIFY", ["가나", "다라"], 3944), "가0.0 나29.7 다0.0 라9.7")
  })
  it("나눔 정렬은 빈칸에만 나누고, 빈칸 없는 마지막 줄은 제 폭 그대로다(rhwp 21_언어_기출 2쪽 '<보 기>')", async () => {
    // 글꼴 폭 970 과 조판 폭 972 의 차이만큼 끝 글자가 0.02pt 뒤(19.44 → 19.46, 54.44 → 54.46)다
    assert.equal(await glyphX("DISTRIBUTE_SPACE", ["가나다"], 6416), "가0.0 나9.7 다19.5")
    assert.equal(await glyphX("DISTRIBUTE_SPACE", ["가나 다"], 6416), "가0.0 나9.7 다54.5")
  })
})
