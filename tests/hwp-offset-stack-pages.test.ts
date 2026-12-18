import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

// rhwp issue3587 연구 노트 labnote-001-cp-02(한컴 2020 PDF 4쪽): 실험 서식 셋이 저마다 한 문단에 머리 표·본문 표(세로 오프셋 −6937)·바닥 표
// (오프셋 1275)를 쌓았다. 세 문단의 앵커 줄은 모두 76450 = 세 표를 오프셋 없이 쌓은 높이(첫 문단은 쪽 나누기)라 되돌아가지 않는다.
// 한컴은 서식마다 한 쪽에 찍었다. parse 는 오프셋 있는 표를 쌓기로 보지 않아 둘째 서식을 첫 서식 쪽에 두고 3쪽이었다
const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const face = `<hh:font id="0" face="굴림체" type="TTF"/>`
const solid = (side: string) => `<hh:${side}Border type="SOLID" width="0.12 mm" color="#000000"/>`
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL">${face}</hh:fontface><hh:fontface lang="LATIN">${face}</hh:fontface></hh:fontfaces>` +
  `<hh:borderFills><hh:borderFill id="1">${["left", "right", "top", "bottom"].map(solid).join("")}</hh:borderFill></hh:borderFills>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="53000" flags="393216"/></hp:linesegarray>`
const OM = 283
function tbl(name: string, rows: number, rowH: number, vo: number): string {
  const tc = (r: number) => `<hp:tr><hp:tc borderFillIDRef="1"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${name}-${r}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="53000" height="${rowH}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr>`
  return `<hp:tbl id="${name}" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" repeatHeader="1" rowCnt="${rows}" colCnt="1" cellSpacing="0" borderFillIDRef="1"><hp:sz width="53000" widthRelTo="ABSOLUTE" height="${rows * rowH}" heightRelTo="ABSOLUTE"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vo < 0 ? 2 ** 32 + vo : vo}" horzOffset="0"/>` +
    `<hp:outMargin left="${OM}" right="${OM}" top="${OM}" bottom="${OM}"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>${[...Array(rows).keys()].map(tc).join("")}</hp:tbl>`
}
/** 서식 하나: 머리 표 2×3263, 본문 표 34×1848(오프셋 −6937), 바닥 표 2×2697(오프셋 1275). 쌓은 높이 = 76450 */
const form = (k: number) => tbl(`H${k}`, 2, 3263, 0) + tbl(`B${k}`, 34, 1848, -6937) + tbl(`F${k}`, 2, 2697, 1275)
async function doc(): Promise<Uint8Array> {
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84188"><hp:margin header="0" footer="0" gutter="0" left="2834" right="2834" top="2834" bottom="2834"/></hp:pagePr></hp:secPr>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>Head</hp:t></hp:run>${seg(0)}</hp:p>` +
    [1, 2, 3].map(k => `<hp:p paraPrIDRef="0"${k === 1 ? ` pageBreak="1"` : ""}><hp:run charPrIDRef="0">${form(k)}<hp:t/></hp:run>${seg(76450)}</hp:p>`).join("") + `</hs:sec>`
  const z = new JSZip()
  z.file("mimetype", "application/hwp+zip")
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return z.generateAsync({ type: "uint8array" })
}

describe("세로 오프셋 표가 든 쌓인 서식 문단(같은 앵커 줄)", () => {
  it("parse: 서식마다 한 쪽(쌓은 높이가 앵커 줄과 맞으면 오프셋 표도 쌓기)", async () => {
    const r = await parse(await doc(), { layoutTables: "keep" })
    assert.equal(r.metadata?.pageCount, 4)
    assert.deepEqual(r.blocks.filter(b => b.type === "table").map(b => b.pageNumber), [2, 2, 2, 3, 3, 3, 4, 4, 4])
  })
})
