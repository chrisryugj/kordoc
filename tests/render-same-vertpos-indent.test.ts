/**
 * 렌더: 1단 구역에서 앞 문단과 같은 vertpos 에 저장된 문단 첫 줄은 들여 써서 horzpos 가 커도 새 쪽이다.
 *
 * rhwp issue8677 1411000 최종보고서(한컴 2020 PDF 111쪽): 부록 서식 쪽마다 쪽만 한 글자처럼 놓은 표 문단이 vertpos 0 에 저장됐는데,
 * "Ⅳ. 국별 천연가스 수입" 두 문단만 왼쪽 여백 200 이라 줄 horzpos 가 200 이다. 같은 vertpos 를 새 쪽으로 읽는 규칙이 horzpos 가 앞 줄보다
 * 크면(어울림 줄 조각·다음 단) 넘기지 않아 두 서식이 앞 쪽에 겹쳐 그려지고 두 쪽 모자랐다(109쪽).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
// 용지 높이 71000, 위아래 여백 500: 본문 70000
const secPr = `<hp:secPr><hp:pagePr width="20000" height="71000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
/** 줄 높이 60000 인 한 줄 문단(쪽만 한 줄) */
const para = (t: string, h: number, lead = "") => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${lead}<hp:t>${t}</hp:t></hp:run>` +
  `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="60000" textheight="60000" baseline="51000" spacing="1200" horzpos="${h}" horzsize="${19000 - h}"/></hp:linesegarray></hp:p>`

async function pages(h2: number): Promise<string[][]> {
  const sec = `<hs:sec ${ns}>${para("첫서식", 0, secPr)}${para("둘서식", h2)}${para("셋서식", 0)}</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...r.pageSvgs.values()].map(s => ["첫서식", "둘서식", "셋서식"].filter(t => s.includes(`>${t}<`)))
}

describe("render: 1단 구역의 같은 vertpos 문단 첫 줄", () => {
  it("들여 쓴 문단(horzpos 200)도 앞 문단과 같은 vertpos 0 이면 새 쪽", async () => {
    assert.deepEqual(await pages(200), [["첫서식"], ["둘서식"], ["셋서식"]])
  })

  it("horzpos 가 같으면 종전대로 새 쪽", async () => {
    assert.deepEqual(await pages(0), [["첫서식"], ["둘서식"], ["셋서식"]])
  })

  it("앞 줄 오른쪽 끝 뒤에서 시작하는 문단은 앞 문단 옆에 놓인 것이라 같은 쪽(rhwp issue2019 floating_form)", async () => {
    const line = (t: string, h: number, lead = "") => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${lead}<hp:t>${t}</hp:t></hp:run>` +
      `<hp:linesegarray><hp:lineseg textpos="0" vertpos="12395" vertsize="1200" textheight="1200" baseline="1020" spacing="485" horzpos="${h}" horzsize="5000"/></hp:linesegarray></hp:p>`
    const sec = `<hs:sec ${ns}>${line("왼글", 0, secPr)}${line("오른글", 6000)}</hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    assert.equal(r.pageSvgs.size, 1)
  })
})
