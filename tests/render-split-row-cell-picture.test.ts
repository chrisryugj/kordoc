/**
 * render: 칸 나눔 표 행의 칸 안 위아래 배치 그림이 이 쪽에 안 들면 앵커 줄까지 이 쪽, 그림만 다음 쪽 조각 맨 위에 둔다.
 *
 * rhwp issue8627 row461·gap-save, issue8472 cell_picture_row_split(한컴 2020 PDF 2쪽): 쪽 바닥 1×2 표 칸의 라벨 줄은 1쪽, 칸 저장 높이를 넘는
 * 그림은 2쪽. 렌더는 행째 2쪽으로 옮겨 라벨까지 2쪽이었다(쪽 수는 맞고 블록 쪽이 어긋남).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"

const hp = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
const seg = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="800" textheight="800" baseline="680" spacing="640" horzpos="0" horzsize="9000"/>`
const para = (v: number, body: string) => `<hp:p><hp:run>${body}</hp:run><hp:linesegarray>${seg(v)}</hp:linesegarray></hp:p>`
const pic = (h: number, caption = "", vo = 0) => `<hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="9000" height="${h}"/>` +
  `<hp:pos treatAsChar="0" flowWithText="1" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vo}" horzOffset="0"/>${caption}</hp:pic>`
const table = (picH: number, caption = "", sz = 4000) => createXmlParser().parseFromString(
  `<hp:tbl ${hp} pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="${sz}"/><hp:pos treatAsChar="0" vertRelTo="PARA"/>` +
  `<hp:tr><hp:tc><hp:subList vertAlign="TOP">${para(0, "<hp:t>가</hp:t>")}${para(1440, "<hp:t>나</hp:t>")}${para(2880, pic(picH, caption))}</hp:subList>` +
  `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="4000"/><hp:cellMargin left="141" right="141" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`,
  "text/xml").documentElement as unknown as Element

describe("render: 칸 저장 높이를 넘는 칸 안 그림의 칸 나눔", () => {
  it("라벨 줄과 앵커 줄은 이 쪽, 그림은 다음 쪽 조각 맨 위", async () => {
    const { planTableRows } = await import("../src/render/table-pages.js")
    const { collectCells, measureTableRowHeights } = await import("../src/render/para-model.js")
    const t = table(6000)
    const tc = collectCells(t)[0].el
    const picEl = (t as unknown as { getElementsByTagName(n: string): ArrayLike<Element> }).getElementsByTagName("hp:pic")[0]
    // 표 위 5000, 본문 10000: 라벨 두 줄과 앵커 줄(바닥 3680)은 남은 5000 에 들고 그림(2880 + 6000)은 안 든다
    const pieces = planTableRows(t, collectCells(t), measureTableRowHeights(t), 5000, 0, 10000)[0]
    assert.deepEqual(pieces.map(p => [p.page, p.range?.get(tc), p.place?.get(picEl)]), [[0, [0, 3681], undefined], [1, [3681, Number.POSITIVE_INFINITY], 0]])
  })
  it("칸 저장 높이(4000)째로도 이 쪽에 안 들면 행째 다음 쪽(라벨 줄은 다 들어도)", async () => {
    // rhwp issue8627 row2660·row462 한컴 2020 PDF: 쪽 높이만 짧은 같은 표가 라벨까지 2쪽
    const { planTableRows } = await import("../src/render/table-pages.js")
    const { collectCells, measureTableRowHeights } = await import("../src/render/para-model.js")
    const t = table(6000)
    const pieces = planTableRows(t, collectCells(t), measureTableRowHeights(t), 6200, 0, 10000)[0]
    assert.deepEqual(pieces.map(p => p.page), [1])
  })
  it("한컴이 행을 갈라 저장했으면(표 sz 3000 < 칸 4000) 저장 높이째 안 들어도 라벨은 이 쪽", async () => {
    // rhwp issue8627 gap-save 한컴 2020 PDF: 표 sz 12057 < 칸 14897, 라벨 1쪽·그림 2쪽
    const { planTableRows } = await import("../src/render/table-pages.js")
    const { collectCells, measureTableRowHeights } = await import("../src/render/para-model.js")
    const t = table(6000, "", 3000)
    const pieces = planTableRows(t, collectCells(t), measureTableRowHeights(t), 6200, 0, 10000)[0]
    assert.deepEqual(pieces.map(p => p.page), [0, 1])
  })
  it("앵커 줄 아래로 내려 놓은 그림(vertOffset 1500)은 앵커 줄을 이 쪽에 두고 그림만 다음 쪽 조각 위에 옮겨 그린다", async () => {
    // rhwp issue10185 haccp 한컴 2020 PDF 44·45쪽: 칸의 빈 문단 하나에 vertOffset 1489 로 앵커한 그림. 44쪽 바닥에 빈 칸 조각, 그림은 45쪽 맨 위.
    // 가른 자리(그림 상자 위)보다 앵커 줄이 위라 그림을 앵커 줄 자리에 그리면 앞 쪽 바닥 밖으로 삐져나갔다
    const { planTableRows } = await import("../src/render/table-pages.js")
    const { collectCells, measureTableRowHeights } = await import("../src/render/para-model.js")
    const t = createXmlParser().parseFromString(
      `<hp:tbl ${hp} pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="4000"/><hp:pos treatAsChar="0" vertRelTo="PARA"/>` +
      `<hp:tr><hp:tc><hp:subList vertAlign="TOP">${para(0, pic(6000, "", 1500))}</hp:subList>` +
      `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="4000"/><hp:cellMargin left="141" right="141" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`,
      "text/xml").documentElement as unknown as Element
    const tc = collectCells(t)[0].el
    const picEl = (t as unknown as { getElementsByTagName(n: string): ArrayLike<Element> }).getElementsByTagName("hp:pic")[0]
    const pieces = planTableRows(t, collectCells(t), measureTableRowHeights(t), 5000, 0, 10000)[0]
    assert.deepEqual(pieces.map(p => [p.page, p.range?.get(tc)]), [[0, [0, 801]], [1, [801, Number.POSITIVE_INFINITY]]])
    assert.equal(pieces[0].place?.get(picEl), undefined)
    assert.equal(pieces[1].place?.get(picEl), 0)
  })
  it("캡션 있는 그림도 같다", async () => {
    const { planTableRows } = await import("../src/render/table-pages.js")
    const { collectCells, measureTableRowHeights } = await import("../src/render/para-model.js")
    const t = table(6000, `<hp:caption side="BOTTOM"><hp:subList/></hp:caption>`)
    const pieces = planTableRows(t, collectCells(t), measureTableRowHeights(t), 5000, 0, 10000)[0]
    assert.deepEqual(pieces.map(p => p.page), [0, 1])
  })
})
