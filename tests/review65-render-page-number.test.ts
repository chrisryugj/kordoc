/**
 * 65차 리뷰 render-pagenum-1: 앞 구역에서 새 번호(newNum)로 다시 센 쪽 번호를 다음 구역이 잇지 않고 문서 쪽 수를 찍었다(한컴 PDF "1 2 3 4" ↔ 렌더 "1 3 4 5").
 * render-pagenum-2: 표 칸에 든 쪽 번호 위치·새 번호·감추기와 꼬리말 쪽 번호 필드(autoNum PAGE)를 읽지 않아 번호가 통째로 빠졌다.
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

const table = (cell: string) => `<hp:tbl id="1" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1"><hp:sz width="9000" height="1000" widthRelTo="ABSOLUTE" heightRelTo="ABSOLUTE"/><hp:pos treatAsChar="1"/>` +
  `<hp:tr><hp:tc borderFillIDRef="1"><hp:subList>${para(cell)}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="9000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`

test("표 칸에 든 쪽 번호 위치로 모든 쪽에 번호를 찍는다", async () => {
  assert.deepEqual(labels(await pagesOf(para(SEC + table(PN + t("보도자료"))) + para(t("둘째"), 1) + para(t("셋째"), 1))), ["- 1 -", "- 2 -", "- 3 -"])
})

test("표 칸에 든 새 번호·감추기", async () => {
  const hide = `<hp:ctrl><hp:pageHiding hideHeader="0" hideFooter="0" hideMasterPage="0" hideBorder="0" hideFill="0" hidePageNum="1"/></hp:ctrl>`
  assert.deepEqual(labels(await pagesOf(para(SEC + PN + table(hide + t("표지"))) + para(table(NEW + t("본문")), 1) + para(t("셋째"), 1))), [".", "- 1 -", "- 2 -"])
})

test("쪽 번호 위치는 위치 컨트롤이 없는 다음 구역에도 이어진다", async () => {
  assert.deepEqual(labels(await pagesOf(para(SEC + PN + t("본문")) + para(t("둘째"), 1), para(SEC + t("붙임")), para(SEC + t("붙임 2")))), ["- 1 -", "- 2 -", "- 3 -", "- 4 -"])
  // 앞 구역이 위치를 없음으로 두면 다음 구역도 찍지 않는다
  assert.deepEqual(labels(await pagesOf(para(SEC + PN.replace("BOTTOM_CENTER", "NONE") + t("본문")), para(SEC + t("붙임")))), [".", "."])
})

test("꼬리말 쪽 번호 필드는 쪽마다 그 번호", async () => {
  const field = `<hp:ctrl><hp:autoNum num="1" numType="PAGE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl>`
  const footer = `<hp:ctrl><hp:footer id="1" applyPageType="BOTH"><hp:subList>${para(t("기관 ") + field + t(" 쪽"))}</hp:subList></hp:footer></hp:ctrl>`
  const pages = await pagesOf(para(SEC + footer + t("표지")) + para(NEW + t("본문"), 1) + para(t("둘째"), 1))
  const foot = (s: string) => [...s.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1].replace(/<[^>]+>/g, "")).join("").match(/기관\s*(\d+)\s*쪽/)?.[1]
  assert.deepEqual(pages.map(foot), ["1", "1", "2"])
})

test("꼬리말 안에 든 쪽 번호 위치는 본문 위치가 아니다", async () => {
  const footer = (body: string) => `<hp:footer id="1" applyPageType="BOTH"><hp:subList>${para(body)}</hp:subList></hp:footer>`
  const sec = SEC.replace("</hp:secPr>", footer(PN + t("기관")) + "</hp:secPr>")
  assert.deepEqual(labels(await pagesOf(para(sec + `<hp:ctrl>${footer(PN + t("기관"))}</hp:ctrl>` + t("본문")))), ["."])
})

test("쪽 번호 위치가 여럿이면 그 쪽까지 나온 마지막 것", async () => {
  const none = PN.replace("BOTTOM_CENTER", "NONE")
  assert.deepEqual(labels(await pagesOf(para(SEC + none + PN + t("본문")) + para(t("둘째"), 1) + para(none + t("셋째"), 1))), ["- 1 -", "- 2 -", "."])
})

test("머리말의 떠 있는 글상자 안 쪽 번호 필드도 쪽마다 그 번호", async () => {
  // 떠 있는 개체는 본문 뒤에 그려, 모든 쪽이 구역 마지막 쪽 번호로 찍혔다(홀짝 머리말이 2쪽에 "8", 3쪽에 "7")
  const field = `<hp:ctrl><hp:autoNum num="1" numType="PAGE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl>`
  const box = `<hp:rect id="9" zOrder="3" textWrap="IN_FRONT_OF_TEXT"><hp:sz width="5000" height="2000" widthRelTo="ABSOLUTE" heightRelTo="ABSOLUTE"/>` +
    `<hp:pos treatAsChar="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="3000" horzOffset="3000"/>` +
    `<hp:drawText lastWidth="5000"><hp:subList>${para(t("쪽 ") + field + t(" 번"))}</hp:subList></hp:drawText></hp:rect>`
  const header = `<hp:ctrl><hp:header id="1" applyPageType="BOTH"><hp:subList>${para(box + t("머리"))}</hp:subList></hp:header></hp:ctrl>`
  const pages = await pagesOf(para(SEC + header + t("하나")) + para(t("둘"), 1) + para(t("셋"), 1))
  const got = pages.map((s) => [...s.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1].replace(/<[^>]+>/g, "")).join("").match(/쪽\s*(\d+)\s*번/)?.[1])
  assert.deepEqual(got, ["1", "2", "3"])
})
