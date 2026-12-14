/**
 * 65차 리뷰 render-pagenum-1: 앞 구역에서 새 번호(newNum)로 다시 센 쪽 번호를 다음 구역이 잇지 않고 문서 쪽 수를 찍었다(한컴 PDF "1 2 3 4" ↔ 렌더 "1 3 4 5").
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
const para = (body: string, pageBreak = 0) => `<hp:p paraPrIDRef="0" pageBreak="${pageBreak}"><hp:run charPrIDRef="0">${body}</hp:run>${seg}</hp:p>`
const SEC = `<hp:secPr><hp:pagePr width="59528" height="84189"><hp:margin header="2834" footer="2834" left="5669" right="5669" top="5669" bottom="4252"/></hp:pagePr></hp:secPr>`
const PN = `<hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl>`
const NEW = `<hp:ctrl><hp:newNum num="1" numType="PAGE"/></hp:ctrl>`
const t = (s: string) => `<hp:t>${s}</hp:t>`

async function pagesOf(...sections: string[]): Promise<string[]> {
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  sections.forEach((s, i) => z.file(`Contents/section${i}.xml`, `<hs:sec ${ns}>${s}</hs:sec>`))
  const { pageSvgs } = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...pageSvgs.keys()].sort((a, b) => a - b).map((n) => pageSvgs.get(n)!)
}
const labels = (pages: string[]) => pages.map((s) => s.match(/>(- \d+ -)<\/text>/)?.[1] ?? ".")

test("새 번호로 시작한 구역 다음 구역은 그 번호를 잇는다", async () => {
  const pages = await pagesOf(
    para(SEC + t("표지")) + para(t("목차"), 1),
    para(SEC + PN + NEW + t("본문 1")) + para(t("본문 2"), 1),
    para(SEC + PN + t("붙임 1")) + para(t("붙임 2"), 1),
    para(SEC + PN + t("붙임 3")))
  assert.deepEqual(labels(pages), [".", ".", "- 1 -", "- 2 -", "- 3 -", "- 4 -", "- 5 -"])
})

test("쪽 번호 위치가 없는 구역의 새 번호도 다음 구역이 잇는다", async () => {
  assert.deepEqual(labels(await pagesOf(para(SEC + t("표지")), para(SEC + NEW + t("간지")), para(SEC + PN + t("본문")))), [".", ".", "- 2 -"])
})

test("새 번호가 없으면 종전처럼 문서 쪽 수", async () => {
  assert.deepEqual(labels(await pagesOf(para(SEC + t("표지")), para(SEC + PN + t("본문")) + para(t("둘째"), 1), para(SEC + PN + t("셋째")))), [".", "- 2 -", "- 3 -", "- 4 -"])
})
