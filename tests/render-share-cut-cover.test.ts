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

describe("render: 한컴이 갈라 저장한 한 행 표의 그림 행", () => {
  it("칸 저장 높이가 그림을 품어도 첫 쪽 몫(sz)이 이 쪽에 들면 그림과 아래 캡션은 다음 조각 맨 위", () => {
    // 간장 기증자 중간진도보고서 한컴 2024 PDF 23·24쪽: 52230 에 앵커한 1×1 표 sz 18257·칸 36782, 세로 오프셋 −52790 그림(아래 캡션)이 24쪽 맨 위
    const pic = `<hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="37169" height="24791"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="-52790" horzOffset="1471"/>` +
      `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:caption side="BOTTOM" gap="850"><hp:subList><hp:p><hp:run><hp:t>그림 23.</hp:t></hp:run>${seg(0)}</hp:p></hp:subList></hp:caption></hp:pic>`
    const t = createXmlParser().parseFromString(`<hp:tbl ${hp} pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="45067" height="18257"/><hp:pos treatAsChar="0" vertRelTo="PARA"/><hp:outMargin left="283" right="283" top="283" bottom="283"/>` +
      `<hp:tr><hp:tc><hp:subList vertAlign="CENTER"><hp:p><hp:run>${pic}</hp:run>${seg(0)}</hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
      `<hp:cellSz width="45067" height="36782"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element
    const plan = planTableRows(t, collectCells(t), measureTableRowHeights(t), 59310, 6237, 71714, 6237)
    assert.deepEqual(plan[0].map(p => p.page), [0, 1])
    // 빈 앵커 줄은 앞 조각, 그림은 다음 조각 맨 위다(이어진 쪽 표 위 6237 + 283, 칸 위 여백 141). 조각은 그림 + 캡션 + 칸 여백
    assert.equal(plan[0][1].y, 6520)
    assert.deepEqual([...(plan[0][1].range?.values() ?? [])], [[1001, Number.POSITIVE_INFINITY]])
    assert.deepEqual([plan[0][0].place?.size ?? 0, ...(plan[0][1].place?.values() ?? [])], [0, 6520 + 141])
    assert.equal(plan[0][1].h, 141 + 24791 + 850 + 1000 + 141)
  })
})
