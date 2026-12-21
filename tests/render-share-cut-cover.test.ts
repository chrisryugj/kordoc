/**
 * 렌더 쪽 나눔: 저장 표 높이(첫 쪽 몫)가 행 안에서 끝나는 표와 본문 아래 끝까지 덮는 용지 기준 그림 (rhwp issue8842 hpv 한컴 2020 PDF 대조).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { renderHwpxPages } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { collectCells, measureTableRowHeights } from "../src/render/para-model.js"
import { planTableRows } from "../src/render/table-pages.js"

const hp = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
const seg = (v: number, w = 9000) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${w}" flags="393216"/></hp:linesegarray>`

describe("render: 저장 표 높이가 행 안에서 끝나는 표", () => {
  // 3000 행 넷, 저장 표 높이 6493 = 셋째 행 위 6000 + 493. 셋째 행 칸은 첫 줄(1000 + 칸 여백 282)을 그 493 에 넣지 못한다
  const tbl = (sz: number) => createXmlParser().parseFromString(`<hp:tbl ${hp} pageBreak="CELL" rowCnt="4" colCnt="1"><hp:sz width="10000" height="${sz}"/><hp:outMargin left="0" right="0" top="0" bottom="140"/>` +
    [0, 1, 2, 3].map(r => `<hp:tr><hp:tc><hp:subList vertAlign="TOP"><hp:p><hp:run><hp:t>칸</hp:t></hp:run>${seg(0)}</hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="3000"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc></hp:tr>`).join("") +
    `</hp:tbl>`, "text/xml").documentElement as unknown as Element
  const pages = (t: Element) => planTableRows(t, collectCells(t), measureTableRowHeights(t), 3400, 0, 10000, 6000).map(ps => ps[0].page)

  it("몫이 끝나는 행의 칸이 몫 안에 첫 줄을 못 넣으면 그 행 위가 갈린 자리라 아래 여백으로 넘치지 않는다", () => {
    // rhwp issue8842 hpv 한컴 2020 PDF 61·62쪽: 16행 표 저장 52211 = 14행까지 51718 + 493, 15·16행은 62쪽
    assert.deepEqual(pages(tbl(6493)), [0, 0, 1, 1])
  })
  it("몫이 그 행 칸 줄을 품으면 몫 뒤 행 하나뿐이라 종전대로 아래 여백 안에 둔다", () => {
    // rhwp issue5941 native-neartop-reset: 몫이 둘째 행 안 2200(칸 줄을 품는다), 셋째 행까지 그 쪽
    assert.deepEqual(pages(tbl(7500)), [0, 0, 0, 0])
  })
})

describe("render: 본문 아래 끝까지 덮는 용지 기준 그림", () => {
  it("그 그림이 덮은 범위에 본문 폭으로 저장된 다음 문단은 다음 쪽", async () => {
    // rhwp issue8842 hpv 한컴 2020 PDF 169·170쪽: 용지 기준 어울림 그림(아래 끝이 본문 밖) 뒤 그림 범위 안 60763 에 저장된 빈 문단부터 170쪽
    // 본문 65762·폭 49606, 본문 위 11339(markdownToHwpx 기본). 그림 용지 12000 ~ 84000, 가로 5000 ~ 55000(옆 틈 없음)
    const pic = `<hp:pic id="9" zOrder="0" numberingType="PICTURE" textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:offset x="0" y="0"/><hp:orgSz width="50000" height="72000"/><hp:curSz width="50000" height="72000"/>` +
      `<hp:sz width="50000" widthRelTo="ABSOLUTE" height="72000" heightRelTo="ABSOLUTE"/><hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="12000" horzOffset="5000"/>` +
      `<hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const pagesOf = async (w: number) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
      const sec = (await zip.file("Contents/section0.xml")!.async("string")).replace("<hp:t>본문</hp:t></hp:run>", `${pic}<hp:t>제목</hp:t></hp:run>${seg(0, 49606)}`)
        .replace("</hs:sec>", `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>둘째</hp:t></hp:run>${seg(50000, w)}</hp:p></hs:sec>`)
      zip.file("Contents/section0.xml", sec)
      const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      return [...r.pageSvgs.entries()].map(([pg, s]) => [pg, ["제목", "둘째"].filter(t => s.includes(t))])
    }
    assert.deepEqual(await pagesOf(49606), [[1, ["제목"]], [2, ["둘째"]]])
    // 그림 옆 좁은 틈에 저장된 줄(본문 폭이 아님)은 그 쪽에 남는다
    assert.deepEqual(await pagesOf(1700), [[1, ["제목", "둘째"]]])
  })
})
