import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { parse } from "../src/index.js"

// rhwp issue5679 위임전결규정(한컴 2020 PDF 103쪽): 세 쪽 66행 표 뒤 빈 문단이 30681 에 저장됐고 렌더·parse 가 잰 표 끝은 32887 이었다.
// 표 끝보다 위(쪽 위 절반)라 다음 쪽으로 보내 "5. 특별민원심사과" 부터 끝까지 한 쪽씩 밀렸다(104쪽). 개체 없는 문단이 쪽 맨 위가 아닌 자리에
// 잰 표 끝보다 조금(3000 안) 위로 저장됐으면 잰 표 끝이 길었던 것이다: 그 쪽, 표 끝 아래
const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const face = `<hh:font id="0" face="굴림체" type="TTF"/>`
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL">${face}</hh:fontface><hh:fontface lang="LATIN">${face}</hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="49000" flags="393216"/></hp:linesegarray>`
const OM = 141, ROW = 2000, ROWS = 80
const tbl = () => `<hp:tbl id="T" textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" repeatHeader="0" rowCnt="${ROWS}" colCnt="1" cellSpacing="0"><hp:sz width="47000" widthRelTo="ABSOLUTE" height="70000" heightRelTo="ABSOLUTE"/>` +
  `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
  `<hp:outMargin left="${OM}" right="${OM}" top="${OM}" bottom="${OM}"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>` +
  [...Array(ROWS).keys()].map(r => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>T-${r}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="47000" height="${ROW}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr>`).join("") + `</hp:tbl>`
/** 80행 표: 3쪽 9행(잰 표 끝 18141). 뒤 빈 문단 줄은 blankV */
async function doc(blankV: number): Promise<Uint8Array> {
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84188"><hp:margin header="0" footer="0" gutter="0" left="5669" right="4252" top="5669" bottom="4252"/></hp:pagePr></hp:secPr>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>Head</hp:t></hp:run>${seg(0)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl()}<hp:t/></hp:run>${seg(1600)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"/>${seg(blankV)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>Next</hp:t></hp:run>${seg(blankV + 1600)}</hp:p></hs:sec>`
  const z = new JSZip()
  z.file("mimetype", "application/hwp+zip")
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return z.generateAsync({ type: "uint8array" })
}
const pageOf = (pages: Map<number, string>, text: string): number[] => [...pages].filter(([, svg]) => svg.includes(`>${text}</text>`)).map(([p]) => p)

describe("여러 쪽 표 뒤 개체 없는 문단이 잰 표 끝보다 조금 위에 저장됐을 때", () => {
  it("렌더·parse: 표 끝 쪽에 둔다(잰 표 끝이 2000 남짓 길었던 것)", async () => {
    const { pageSvgs } = await renderHwpxPages(await doc(16000))
    assert.deepEqual(pageOf(pageSvgs, "T-79"), [3])
    assert.deepEqual(pageOf(pageSvgs, "Next"), [3])
    assert.equal(pageSvgs.size, 3)
    const r = await parse(await doc(16000))
    assert.equal(r.metadata?.pageCount, 3)
    assert.equal(r.blocks.find(b => b.text === "Next")?.pageNumber, 3)
  })
  it("대조군: 쪽 맨 위(2000 안)에 저장된 문단은 다음 쪽", async () => {
    const { pageSvgs } = await renderHwpxPages(await doc(0))
    assert.deepEqual(pageOf(pageSvgs, "Next"), [4])
    const r = await parse(await doc(0))
    assert.equal(r.blocks.find(b => b.text === "Next")?.pageNumber, 4)
  })
})
