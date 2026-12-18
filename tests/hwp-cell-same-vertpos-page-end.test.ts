import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

// licbyl 허용물질 별표(한컴 PDF 17쪽): 틀 표의 "2) 병해충 관리를 위해 사용 가능한 물질" 칸은 빈 첫 문단과 그 글 문단이 같은 vertpos 0 에 저장됐다.
// 한컴은 빈 문단만 4쪽 바닥에 남기고 글 문단을 5쪽 맨 위에 찍었다(행 높이 흐름도 다음 행 "번호" 를 5쪽에 둔다). 흐름 쪽 수가 칸 되돌림 수와 달라
// 칸 문단 쪽을 되돌림 수로만 세면 4쪽이었다. 흘린 쪽 끝 행의 칸 되돌림은 캐시가 쪽 바닥에서 가른 자리다.
const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const face = `<hh:font id="0" face="굴림체" type="TTF"/>`
const none = (side: string) => `<hh:${side}Border type="NONE" width="0.12 mm" color="#000000"/>`
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL">${face}</hh:fontface><hh:fontface lang="LATIN">${face}</hh:fontface></hh:fontfaces>` +
  `<hh:borderFills><hh:borderFill id="1">${["left", "right", "top", "bottom"].map(none).join("")}</hh:borderFill></hh:borderFills>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="46000" flags="393216"/></hp:linesegarray>`
const para = (t: string, v: number) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${t ? `<hp:t>${t}</hp:t>` : ""}</hp:run>${seg(v)}</hp:p>`
const ROW = 2000, ROWS = 110

/** 110행(세 쪽) 칸 나눔 틀 표. split 행 칸은 빈 문단과 글 "SPLIT" 문단을 같은 0 에 저장했다 */
async function doc(split: number): Promise<Uint8Array> {
  const tc = (r: number) => `<hp:tr><hp:tc borderFillIDRef="1"><hp:subList>${r === split ? para("", 0) + para("SPLIT", 0) : para(`R${r}`, 0)}</hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="47000" height="${ROW}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr>`
  const tbl = `<hp:tbl id="T" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" repeatHeader="0" rowCnt="${ROWS}" colCnt="1" cellSpacing="0" borderFillIDRef="1"><hp:sz width="47000" widthRelTo="ABSOLUTE" height="72000" heightRelTo="ABSOLUTE"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="141" right="141" top="141" bottom="141"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>${[...Array(ROWS).keys()].map(tc).join("")}</hp:tbl>`
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84188"><hp:margin header="0" footer="0" gutter="0" left="5669" right="4252" top="5669" bottom="4252"/></hp:pagePr></hp:secPr>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>Head</hp:t></hp:run>${seg(0)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run>${seg(1600)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>Tail</hp:t></hp:run>${seg(70000)}</hp:p></hs:sec>`
  const z = new JSZip()
  z.file("mimetype", "application/hwp+zip")
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return z.generateAsync({ type: "uint8array" })
}
const pageOf = async (split: number, text: string): Promise<number | undefined> =>
  (await parse(await doc(split))).blocks.find(b => b.text?.includes(text))?.pageNumber

describe("endsPageAt: 흘린 쪽 끝 행", () => {
  it("가르지 않은 행이 쪽 끝이면 참, 흐름이 쪽마다 가른 행은 거짓(흐름의 줄 쪽이 맞다)", async () => {
    const { endsPageAt } = await import("../src/hwp-table-page.js")
    assert.equal(endsPageAt([0, 0, 1], [0, 0, 1], 1, 1), true)
    assert.equal(endsPageAt([0, 0, 0], [0, 0, 0], 1, 1), false)
    // licbyl 도로교통법 기능시험 별표: 1쪽에서 시작해 3쪽까지 흘린 틀 칸 행(되돌림 둘), 다음 행 3쪽 — 칸 문단은 흐름의 줄 쪽
    assert.equal(endsPageAt([0, 1, 3], [0, 3, 3], 1, 2), false)
  })
})

describe("parse: 같은 vertpos 에 다시 적은 칸 글 문단", () => {
  it("흘린 쪽 끝 행이면 흘린 행 쪽 다음 쪽(앞 쪽 나눔이 칸 되돌림 없이 행 사이에서 일어나도)", async () => {
    // 표 위 1741, 행 2000: 1쪽 R0~R35, 2쪽 R36~R72, R73 부터 3쪽. 2쪽 끝 행 칸의 같은 0 글 문단은 3쪽(되돌림 수로만 세면 2쪽)
    const got = [await pageOf(30, "R36"), await pageOf(30, "R72"), await pageOf(30, "R73"), await pageOf(72, "SPLIT"), await pageOf(35, "SPLIT")]
    assert.deepEqual(got, [2, 2, 3, 3, 2])
  })
})
