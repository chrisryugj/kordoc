/**
 * 개체 없는 글 문단만 든 구역: 저장 줄(합성 표지 없음)도 쪽마다 되감기지 않고 본문 높이를 넘으면 그 줄부터 다음 쪽(pastBody).
 *
 * rhwp issue3798 page_end_trailing_spill HWPX(한컴 2020 PDF 2쪽): 본문 70018 에 줄 0·2400…67200 다음 71400 이 되감김 없이 적혔다. 한컴은
 * 71400 "다음쪽본문01" 부터 2쪽. 개체(표)가 있는 구역은 표 흐름이 쪽을 따로 세므로 그대로 둔다(issue3587 c-transport 서식 표 구역 4쪽).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { DOMParser } from "../src/xml/dom.js"
import { detectHwpxSectionPages } from "../src/hwpx/page-boundary.js"

const NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="2834" footer="2834" gutter="0" left="5669" right="5669" top="4251" bottom="4251"/></hp:pagePr></hp:secPr>`
const para = (v: number, first = false, obj = "") => `<hp:p pageBreak="0"><hp:run>${first ? secPr : ""}${obj}<hp:t>글${v}</hp:t></hp:run>` +
  `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1200" textheight="1200" baseline="1020" spacing="1200" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`
const root = (obj = "") => {
  const vs = [...Array(29).keys()].map(k => k * 2400).concat([71400, 73800])
  const xml = `<hs:sec ${NS}>${vs.map((v, i) => para(v, i === 0, i === 1 ? obj : "")).join("")}</hs:sec>`
  return new DOMParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
}

describe("글 문단만 든 구역의 되감김 없는 저장 줄", () => {
  it("본문 70018 을 넘은 줄 71400 부터 2쪽", () => {
    const r = root()
    const d = detectHwpxSectionPages(r)
    assert.equal(d.pages, 2)
    const ps = Array.from(r.getElementsByTagName("hp:p") as unknown as Element[])
    assert.deepEqual([28, 29, 30].map(i => d.paraPage.get(ps[i])), [0, 1, 1])
  })
  it("개체가 있는 구역은 그대로(합성 표지 있는 줄만)", () => {
    const pic = `<hp:pic><hp:sz width="1000" height="1000"/><hp:pos treatAsChar="1" vertRelTo="PARA"/></hp:pic>`
    assert.equal(detectHwpxSectionPages(root(pic)).pages, 1)
  })
})
