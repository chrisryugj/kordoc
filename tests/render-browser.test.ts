/**
 * 쪽 SVG 를 브라우저에 띄워 글자가 빠짐없이 나오는지 본다. 좌표만 읽는 시험은 브라우저가 빈칸을 합치거나 버리는 것을 찾지 못한다
 * (조각 앞·뒤 빈칸이 사라진 채 배포된 적이 있다). 실제 문서를 한컴 PDF 와 화소로 비교하는 것은 bench/verify-screen.mjs 가 한다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { findChromiumPath } from "../src/print/renderer.js"
import { renderHwpxPages } from "../src/render/svg-render.js"

const CHROMIUM = process.env.PUPPETEER_EXECUTABLE_PATH ?? findChromiumPath()
const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
const run = (text: string, id = 0): string => `<hp:run charPrIDRef="${id}"><hp:t>${text}</hp:t></hp:run>`

/** 문단마다 한 줄인 쪽. 문단 모양 0 은 왼쪽, 1 은 양쪽, 2 는 가운데 정렬이고 글자 모양 1 은 진하게라 두 run 은 조각이 갈린다 */
async function pageSvg(paras: Array<[align: number, runs: string]>): Promise<string> {
  const head = `<hh:head ${ns}><hh:charProperties><hh:charPr id="0" height="1000"/><hh:charPr id="1" height="1000"><hh:bold/></hh:charPr></hh:charProperties>` +
    `<hh:paraProperties>${["LEFT", "JUSTIFY", "CENTER"].map((a, i) => `<hh:paraPr id="${i}"><hh:align horizontal="${a}"/></hh:paraPr>`).join("")}</hh:paraProperties></hh:head>`
  const page = `<hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run>`
  const sec = `<hs:sec ${ns}>${paras.map(([align, runs], i) => `<hp:p paraPrIDRef="${align}">${i ? "" : page}${runs}<hp:linesegarray><hp:lineseg textpos="0" vertpos="${i * 1600}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="38000"/></hp:linesegarray></hp:p>`).join("")}</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1)!
}

describe("render: 브라우저가 그린 쪽", { skip: !CHROMIUM }, () => {
  it("쪽에 적힌 글자를 하나도 버리지 않는다", async () => {
    const svg = await pageSvg([
      [0, run("앞 글 ") + run("진한 글", 1) + run(" 뒤 글")],
      [1, run("  이어진  빈칸이   있는 줄 ") + run("끝", 1)],
      [2, run("(금 ") + run("1,000", 1) + run(" 원)")],
      [0, `<hp:run charPrIDRef="0"><hp:t>묶음<hp:nbSpace/>빈칸 <hp:fwSpace/>고정폭<hp:tab width="2000" leader="0" type="1"/> 탭 뒤</hp:t></hp:run>`],
      [0, run("1 &lt; 2 &amp; 3 𠀀 ☑ ")],
    ])
    const puppeteer = await import("puppeteer-core")
    const browser = await puppeteer.default.launch({ executablePath: CHROMIUM!, headless: true, timeout: 90_000, args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu"] })
    try {
      const page = await browser.newPage()
      await page.setContent(`<!doctype html><meta charset="utf-8">${svg}`)
      const drawn = await page.evaluate(() => [...document.querySelectorAll("text")].map(t => [t.textContent!, t.getNumberOfChars()] as const))
      assert.ok(drawn.length >= 10, `글 조각 ${drawn.length}개`)
      assert.deepEqual(drawn.filter(([text, n]) => n !== text.length).map(([text, n]) => `${JSON.stringify(text)} ${text.length}자 중 ${n}자`), [])
    } finally {
      await browser.close()
    }
  })
})
