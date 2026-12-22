/**
 * 렌더: 홀수·짝수 쪽 머리말은 쪽 번호(새 번호로 다시 센 인쇄 번호)의 홀짝으로 고른다. 문서 안 쪽 차례의 홀짝이 아니다.
 *
 * rhwp issue10455 cheonan-waste-plan-full-252p(한컴 2020 PDF): 구역 0 의 hp:newNum num="1" 뒤로 PDF 23쪽(인쇄 4)·25쪽(인쇄 6)은 짝수 쪽 머리말,
 * 24쪽(인쇄 5)은 홀수 쪽 머리말이다. 렌더는 쪽 차례(23·25 홀수)로 골라 반대로 놓았다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
const para = (body: string, pageBreak = 0) => `<hp:p paraPrIDRef="0" pageBreak="${pageBreak}"><hp:run charPrIDRef="0">${body}</hp:run>${seg}</hp:p>`
const header = (type: string, text: string) => `<hp:ctrl><hp:header id="0" applyPageType="${type}"><hp:subList vertAlign="TOP">${para(`<hp:t>${text}</hp:t>`)}</hp:subList></hp:header></hp:ctrl>`

describe("render: 쪽 번호를 다시 센 문서의 홀짝 머리말", () => {
  it("새 번호 뒤 쪽은 인쇄 번호의 홀짝으로 머리말을 고른다", async () => {
    const sec = `<hs:sec ${ns}>` +
      para(`<hp:secPr><hp:pagePr width="59528" height="84189"><hp:margin header="4000" footer="0" left="5669" right="5669" top="5669" bottom="2834"/></hp:pagePr></hp:secPr>` +
        `${header("ODD", "HODD")}${header("EVEN", "HEVEN")}<hp:t>표지</hp:t>`) +
      // 둘째 쪽부터 1 로 다시 센다: 쪽 차례 2·3·4 = 인쇄 1·2·3
      para(`<hp:ctrl><hp:newNum num="1" numType="PAGE"/></hp:ctrl><hp:t>본문</hp:t>`, 1) +
      para(`<hp:t>본문 둘째 쪽</hp:t>`, 1) + para(`<hp:t>본문 셋째 쪽</hp:t>`, 1) + `</hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
    const pages = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs
    const hd = (n: number) => pages.get(n)?.match(/>(HODD|HEVEN)<\/text>/)?.[1]
    assert.deepEqual([1, 2, 3, 4].map(hd), ["HODD", "HODD", "HEVEN", "HODD"])
  })
})

describe("render: 앞 구역 머리말 잇기", () => {
  it("구역이 정의하지 않은 홀짝 머리말은 앞 구역 것을 잇는다", async () => {
    // rhwp issue10455 cheonan-waste-plan 한컴 2020 PDF: 셋째 구역(246~252쪽)은 250쪽에서 홀수 쪽 머리말만 새로 정한다. 246쪽(번호 227)은
    // 첫 구역의 홀수 쪽 머리말, 251쪽(번호 232)은 첫 구역의 짝수 쪽 머리말을 찍는다. 렌더는 구역마다 따로 세어 두 쪽 머리말이 비었다
    const pagePr = `<hp:pagePr width="59528" height="84189"><hp:margin header="4000" footer="0" left="5669" right="5669" top="5669" bottom="2834"/></hp:pagePr>`
    const sec0 = `<hs:sec ${ns}>` + para(`<hp:secPr>${pagePr}</hp:secPr>${header("ODD", "HODD")}${header("EVEN", "HEVEN")}<hp:t>첫 쪽</hp:t>`) +
      para(`<hp:t>둘째 쪽</hp:t>`, 1) + `</hs:sec>`
    // 둘째 구역: 셋째 쪽(홀수)·넷째 쪽(짝수)은 앞 구역 머리말, 다섯째 쪽에서 홀수 쪽 머리말만 새로
    const sec1 = `<hs:sec ${ns}>` + para(`<hp:secPr>${pagePr}</hp:secPr><hp:t>셋째 쪽</hp:t>`) + para(`<hp:t>넷째 쪽</hp:t>`, 1) +
      para(`${header("ODD", "HODD2")}<hp:t>다섯째 쪽</hp:t>`, 1) + para(`<hp:t>여섯째 쪽</hp:t>`, 1) + `</hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head.replace("<hh:head ", '<hh:head secCnt="2" ')); z.file("Contents/section0.xml", sec0); z.file("Contents/section1.xml", sec1)
    const pages = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs
    const hd = (n: number) => pages.get(n)?.match(/>(HODD2?|HEVEN)<\/text>/)?.[1]
    assert.deepEqual([1, 2, 3, 4, 5, 6].map(hd), ["HODD", "HEVEN", "HODD", "HEVEN", "HODD2", "HEVEN"])
  })
})
