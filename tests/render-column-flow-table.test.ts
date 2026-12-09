import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="500"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
// 쪽 20000 × 10000, 여백 500 → 본문 19000 × 9000, 2단(간격 1000) → 단 폭 9000
const secPr = `<hp:secPr><hp:pagePr width="20000" height="10000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>` +
  `<hp:ctrl><hp:colPr type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="1" sameGap="1000"/></hp:ctrl>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="500" textheight="500" baseline="425" spacing="300" horzpos="0" horzsize="8000"/></hp:linesegarray>`
const cell = (r: number) => `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>r${r}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
  `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="8000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
const ROWS = 27
const table = `<hp:tbl id="9" textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" rowCnt="${ROWS}" colCnt="1"><hp:sz width="8000" height="9000"/>` +
  `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
  Array.from({ length: ROWS }, (_, r) => `<hp:tr>${cell(r)}</hp:tr>`).join("") + `</hp:tbl>`

describe("render: 지역 좌표 다단 구역의 쪽보다 긴 표", () => {
  it("표는 쪽 대신 다음 단으로 이어지고, 뒤 문단은 표가 끝난 단에 선다", async () => {
    // 행 1000 스물일곱: 단마다 여덟 행(바닥 여유) → 왼쪽·오른쪽 단, 다음 쪽 왼쪽·오른쪽(세 행) — 2쪽. 뒤 문단은 셋째 행 아래 3000
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}${table}<hp:t/></hp:run>${seg(0)}</hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>뒤</hp:t></hp:run>${seg(3000)}</hp:p>`
    const z = new JSZip()
    z.file("Contents/header.xml", head)
    z.file("Contents/section0.xml", `<hs:sec ${ns}>${body}</hs:sec>`)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    assert.equal(r.pageSvgs.size, 2)
    const texts = (n: number) => [...(r.pageSvgs.get(n) ?? "").matchAll(/<text\b[^>]*\bx="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map(m => ({ x: Number(m[1]), t: m[2] }))
    const at = (t: string) => { for (const n of [1, 2]) { const hit = texts(n).find(e => e.t === t); if (hit) return { page: n, right: hit.x >= 100 } } return undefined }
    assert.deepEqual(at("r0"), { page: 1, right: false })
    assert.deepEqual(at("r8"), { page: 1, right: true })
    assert.deepEqual(at("r16"), { page: 2, right: false })
    assert.deepEqual(at("r24"), { page: 2, right: true })
    assert.deepEqual(at("뒤"), { page: 2, right: true })
  })
})

describe("render: 쪽을 넘는 표 뒤 문단의 쪽", () => {
  it("표 끝보다 조금 위라도 쪽 아래 절반에 저장된 뒤 문단은 표가 끝난 쪽에 선다", async () => {
    const secPr1 = `<hp:secPr><hp:pagePr width="20000" height="10000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
    // 1단 본문 9000: 1000 행 열다섯 + 1900 행 → 첫 쪽 여덟 행, 둘째 쪽 일곱 행 + 1900 행(끝 8900). 뒤 문단은 8750(한컴이 잰 표 끝 아래)
    const rows = [...Array(15).fill(1000), 1900]
    const cell1 = (r: number, h: number) => `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>r${r}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
      `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="8000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
    const tbl = `<hp:tbl id="9" textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" rowCnt="${rows.length}" colCnt="1"><hp:sz width="8000" height="8000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      rows.map((h, r) => `<hp:tr>${cell1(r, h)}</hp:tr>`).join("") + `</hp:tbl>`
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr1}${tbl}<hp:t/></hp:run>${seg(0)}</hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>뒤</hp:t></hp:run>${seg(8750)}</hp:p>`
    const z = new JSZip()
    z.file("Contents/header.xml", head)
    z.file("Contents/section0.xml", `<hs:sec ${ns}>${body}</hs:sec>`)
    assert.equal((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.size, 2)
  })
})

describe("render: 옆에 자리가 남는 쪽 넘는 어울림 표", () => {
  it("뒤 문단은 표 옆 흐름 그대로 — 표 끝 쪽으로 옮기지 않는다", async () => {
    const secPr1 = `<hp:secPr><hp:pagePr width="20000" height="10000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
    // 본문 19000 × 9000, 표 폭 15000(옆 4000 남음) 행 1000 열둘 → 두 쪽. 뒤 문단: 표 옆 1600 → 쪽 되돌림 0(둘째 쪽 표 옆) → 쪽 나누기 문단(셋째 쪽)
    const cellS = (r: number) => `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>r${r}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
      `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="15000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
    const tbl = `<hp:tbl id="9" textWrap="SQUARE" pageBreak="TABLE" rowCnt="12" colCnt="1"><hp:sz width="15000" height="8000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      Array.from({ length: 12 }, (_, r) => `<hp:tr>${cellS(r)}</hp:tr>`).join("") + `</hp:tbl>`
    const side = (t: string, v: number, attrs = "") => `<hp:p paraPrIDRef="0" ${attrs}><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="500" textheight="500" baseline="425" spacing="300" horzpos="15000" horzsize="4000"/></hp:linesegarray></hp:p>`
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr1}${tbl}<hp:t/></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="500" textheight="500" baseline="425" spacing="300" horzpos="15000" horzsize="4000"/></hp:linesegarray></hp:p>` +
      side("옆", 1600) + side("옆2", 0) + side("다음", 0, 'pageBreak="1"')
    const z = new JSZip()
    z.file("Contents/header.xml", head)
    z.file("Contents/section0.xml", `<hs:sec ${ns}>${body}</hs:sec>`)
    assert.equal((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.size, 3)
  })
})

describe("render: 쪽 넘는 글 앞으로 표", () => {
  it("본문 폭이어도 뒤 문단을 표 끝 쪽으로 옮기지 않는다 (저장 위치가 되돌아가는 다음 문단이 한 쪽 더 넘어가던 것)", async () => {
    const secPr1 = `<hp:secPr><hp:pagePr width="20000" height="10000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
    // 본문 19000 × 9000. 쪽 아래(5000)에 앵커한 본문 폭 글 앞으로 표 12행 → 다음 쪽 위쪽까지 이어진다.
    // 한컴 저장: 앵커 뒤 빈 문단은 같은 쪽 5800, 그다음 문단은 둘째 쪽 3000(표 꼬리 아래)
    const cellS = (r: number) => `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>r${r}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
      `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="19000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
    const tbl = `<hp:tbl id="9" textWrap="IN_FRONT_OF_TEXT" pageBreak="CELL" rowCnt="12" colCnt="1"><hp:sz width="19000" height="12000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      Array.from({ length: 12 }, (_, r) => `<hp:tr>${cellS(r)}</hp:tr>`).join("") + `</hp:tbl>`
    const line = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="500" textheight="500" baseline="425" spacing="300" horzpos="0" horzsize="19000"/></hp:linesegarray>`
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr1}<hp:t>처음</hp:t></hp:run>${line(0)}</hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run>${line(5000)}</hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"/>${line(5800)}</hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run>${line(3000)}</hp:p>`
    const z = new JSZip()
    z.file("Contents/header.xml", head)
    z.file("Contents/section0.xml", `<hs:sec ${ns}>${body}</hs:sec>`)
    assert.equal((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.size, 2)
    // 쪽 나누기 문단은 표 꼬리 쪽 다음으로 간다 (한컴 PDF: 글 앞 표 꼬리가 채운 쪽 다음 "Ⅱ." 문단)
    const broke = body.replace(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"/>${line(5800)}</hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run>${line(3000)}</hp:p>`,
      `<hp:p paraPrIDRef="0" pageBreak="1"><hp:run charPrIDRef="0"><hp:t>Ⅱ.</hp:t></hp:run>${line(0)}</hp:p>`)
    assert.notEqual(broke, body)
    z.file("Contents/section0.xml", `<hs:sec ${ns}>${broke}</hs:sec>`)
    assert.equal((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.size, 3)
  })
})
