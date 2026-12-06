import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"

const hp = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
const seg = `<hp:lineseg textpos="0" vertpos="0" vertsize="700" textheight="700" baseline="600" spacing="400" horzpos="0" horzsize="900"/>`
const cell = (r: number, c: number) => `<hp:tc><hp:subList><hp:p><hp:run><hp:t>가</hp:t></hp:run><hp:linesegarray>${seg}</hp:linesegarray></hp:p></hp:subList>` +
  `<hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="1000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
const table = (rows: number, cols: number) => createXmlParser().parseFromString(
  `<hp:tbl ${hp} textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" rowCnt="${rows}" colCnt="${cols}"><hp:sz width="${cols * 1000}" height="${rows * 1000}"/>` +
  `<hp:pos treatAsChar="0" vertRelTo="PARA"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
  Array.from({ length: rows }, (_, r) => `<hp:tr>${Array.from({ length: cols }, (_, c) => cell(r, c)).join("")}</hp:tr>`).join("") + `</hp:tbl>`,
  "text/xml").documentElement as unknown as Element

async function pagesOf(t: Element): Promise<number[]> {
  const { planTableRows } = await import("../src/render/table-pages.js")
  const { collectCells, measureTableRowHeights } = await import("../src/render/para-model.js")
  // 표 위 0, 본문 9000: 행 1000 아홉이 바닥에 꼭 맞는다
  return planTableRows(t, collectCells(t), measureTableRowHeights(t), 0, 0, 9000).map(ps => ps[0].page)
}

describe("render: 행으로 나누는 표의 쪽 바닥", () => {
  it("행 바닥이 본문 바닥에서 첫 쪽 20 · 이어진 쪽 100 넘게 떨어져야 그 쪽에 둔다 — 바닥에 꼭 맞는 아홉째 행은 다음 쪽", async () => {
    const pages = await pagesOf(table(18, 1))
    // 쪽마다 여덟 행: 0~7 → 0쪽, 8~15 → 1쪽, 16·17 → 2쪽 (바닥에 꼭 맞게 아홉씩 넣으면 2쪽)
    assert.deepEqual(pages, [...Array(8).fill(0), ...Array(8).fill(1), 2, 2])
  })

  it("칸이 4,096개를 넘는 표도 재고 나눈다 — 한컴은 5만 칸 별표를 162쪽에 그린다(종전엔 행 높이를 못 재 표째 빠졌다)", async () => {
    const pages = await pagesOf(table(420, 10))
    assert.equal(pages.length, 420)
    assert.equal(pages[pages.length - 1], Math.ceil(420 / 8) - 1)
  })
})
