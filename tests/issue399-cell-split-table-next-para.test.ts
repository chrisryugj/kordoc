import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { parse } from "../src/index.js"

// #399 제보 문서(제안요청서) 목차 쪽 번호가 "4. 사업수행 조건"(51)부터 렌더·parse 보다 1쪽 많던 것: 목차가 맞았다.
// SFR-001 표는 칸 줄이 쪽에서 되돌아가 두 쪽(끝 75544)에 걸치고, 다음 SFR-002 표 문단의 줄은 제 표(47285 + 바깥 여백)에 밀려 47567 에 저장됐다.
// 이 줄은 앞 표 끝보다 한참 위라 앞 표 끝 쪽일 수 없다(그 쪽이면 두 표가 겹친다) — 다음 쪽이다. 쪽 아래 절반이라 같은 쪽에 두던 규칙은
// 잰 표 끝이 조금(100 남짓) 낮을 때의 것이다.
const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const face = `<hh:font id="0" face="굴림체" type="TTF"/>`
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL">${face}</hh:fontface><hh:fontface lang="LATIN">${face}</hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const seg = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="1000" horzpos="0" horzsize="46000" flags="393216"/>`
const OM = 141, ROW = 2000
/** 한 칸 표: 칸 글 줄 vertpos 를 segs 로(되돌아가면 한컴이 쪽에서 가른 칸) */
function cellTable(name: string, segs: number[], cellH: number, sz: number): string {
  const paras = segs.map((v, k) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${name}-${k}</hp:t></hp:run><hp:linesegarray>${seg(v)}</hp:linesegarray></hp:p>`).join("")
  return `<hp:tbl id="${name}" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0"><hp:sz width="47000" widthRelTo="ABSOLUTE" height="${sz}" heightRelTo="ABSOLUTE"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="${OM}" right="${OM}" top="${OM}" bottom="${OM}"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>` +
    `<hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="47000" height="${cellH}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
}
function rowsTable(name: string, rows: number): string {
  const tc = (r: number) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${name}-${r}</hp:t></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray></hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="47000" height="${ROW}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr>`
  return `<hp:tbl id="${name}" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" repeatHeader="0" rowCnt="${rows}" colCnt="1" cellSpacing="0"><hp:sz width="47000" widthRelTo="ABSOLUTE" height="${rows * ROW}" heightRelTo="ABSOLUTE"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="${OM}" right="${OM}" top="${OM}" bottom="${OM}"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>${[...Array(rows).keys()].map(tc).join("")}</hp:tbl>`
}
const ls = (v: number) => `<hp:linesegarray>${seg(v)}</hp:linesegarray>`
async function doc(): Promise<Uint8Array> {
  // 본문 74267. T1 칸: 첫 쪽 35줄(0~68000), 다음 쪽 32줄(0~62000) — 끝 쪽 표 바닥 ~63500. T2 20행(40282)에 밀린 P2 줄 40282 는 아래 절반
  const part0 = [...Array(35).keys()].map(k => k * 2000), part1 = [...Array(32).keys()].map(k => k * 2000)
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84188"><hp:margin header="0" footer="0" gutter="0" left="5669" right="4252" top="5669" bottom="4252"/></hp:pagePr></hp:secPr>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>Head</hp:t></hp:run>${ls(0)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${cellTable("T1", [...part0, ...part1], 133282, 70000)}<hp:t/></hp:run>${ls(1600)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${rowsTable("T2", 20)}<hp:t/></hp:run>${ls(OM + 20 * ROW + OM)}</hp:p>` +
    `<hp:p paraPrIDRef="0" pageBreak="1"><hp:run charPrIDRef="0"><hp:t>Next</hp:t></hp:run>${ls(0)}</hp:p></hs:sec>`
  const z = new JSZip()
  z.file("mimetype", "application/hwp+zip")
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return z.generateAsync({ type: "uint8array" })
}
const pageOf = (pages: Map<number, string>, text: string): number[] => [...pages].filter(([, svg]) => svg.includes(`>${text}</text>`)).map(([p]) => p)

describe("#399 칸 줄 되돌림으로 쪽을 넘은 표 뒤, 표 끝보다 한참 위에 저장된 문단", () => {
  it("렌더: 앞 표 끝 쪽이 아니라 그다음 쪽(두 표가 겹치지 않는다)", async () => {
    const { pageSvgs } = await renderHwpxPages(await doc())
    assert.deepEqual(pageOf(pageSvgs, "T1-66"), [2])
    assert.deepEqual(pageOf(pageSvgs, "T2-0"), [3])
    assert.deepEqual(pageOf(pageSvgs, "Next"), [4])
    assert.equal(pageSvgs.size, 4)
  })

  it("parse: 쪽 수와 표 블록 쪽도 렌더와 같다", async () => {
    const r = await parse(await doc())
    assert.equal(r.metadata?.pageCount, 4)
    const tables = r.blocks.filter(b => b.type === "table")
    assert.deepEqual(tables.map(b => b.pageNumber), [1, 3])
  })
})
