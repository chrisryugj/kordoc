import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { measureTableRowHeights } from "../src/render/para-model.js"

const hp = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const pic = `<hp:pic id="1" textWrap="TOP_AND_BOTTOM"><hp:sz width="20000" height="19275"/><hp:pos treatAsChar="1" vertRelTo="PARA"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="x"/></hp:pic>`
const line = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="19275" textheight="19275" baseline="16384" spacing="600" horzpos="0" horzsize="20000"/></hp:linesegarray>`
/** 그림 19275 를 담은 칸 19274(여백 141 둘) — 표 sz 를 주면 그 값, 아니면 칸 높이 합 */
const table = (sz: number, saved: boolean) => createXmlParser().parseFromString(
  `<hp:tbl ${hp} rowCnt="1" colCnt="1"><hp:sz width="20000" height="${sz}"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc>` +
  `<hp:subList vertAlign="CENTER"><hp:p><hp:run>${pic}<hp:t/></hp:run>${saved ? line : ""}</hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
  `<hp:cellSz width="20000" height="19274"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element

describe("render: 표 높이가 칸 저장 높이 합과 같은 표", () => {
  it("한컴이 줄을 저장한 칸은 내용이 넘쳐도 행을 키우지 않는다(sz 19274 = 칸 높이)", () => {
    assert.deepEqual(measureTableRowHeights(table(19274, true)), [19274])
  })
  it("줄이 없는 칸(채움·패치로 글이 바뀐 칸)은 한컴이 다시 짜니 키운다", () => {
    assert.deepEqual(measureTableRowHeights(table(19274, false)), [19274 + 282 + 1])
  })
  it("sz 가 키운 높이와 같은 표(칸 높이만 낡음)는 종전대로 키운다", () => {
    assert.deepEqual(measureTableRowHeights(table(19557, true)), [19557])
  })
  it("키운 몫을 병합 칸의 나머지 행이 내주면 합이 같아도 키운다(별지 서식 한컴 PDF: 저장 282 인 두 줄 행 28.7pt, 다음 행 31.6pt)", () => {
    const cell = (row: number, col: number, h: number, lines: number, span = 1): string =>
      `<hp:tc><hp:subList vertAlign="CENTER"><hp:p><hp:run><hp:t>가나</hp:t></hp:run><hp:linesegarray>${Array.from({ length: lines }, (_, i) =>
        `<hp:lineseg textpos="${i}" vertpos="${i * 1300}" vertsize="1000" textheight="1000" baseline="850" spacing="300" horzpos="0" horzsize="5000"/>`).join("")}</hp:linesegarray></hp:p></hp:subList>` +
      `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="1" rowSpan="${span}"/><hp:cellSz width="5000" height="${h}"/><hp:cellMargin left="283" right="283" top="283" bottom="283"/></hp:tc>`
    const t = createXmlParser().parseFromString(`<hp:tbl ${hp} rowCnt="2" colCnt="2"><hp:sz width="10000" height="6018"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr>${cell(0, 0, 6018, 1, 2)}${cell(0, 1, 282, 2)}</hp:tr><hp:tr>${cell(1, 1, 2332, 1)}</hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element
    assert.deepEqual(measureTableRowHeights(t), [2866, 3152])
  })
})

describe("render: 떠 있는 표", () => {
  it("sz 가 칸 높이와 같아도 내용으로 키운다(쪽을 넘은 표의 sz·칸 높이는 첫 쪽 몫뿐 — 칸 줄이 되돌아간 표)", () => {
    const lines = [0, 1600, 3200, 0, 1600].map((v, i) => `<hp:lineseg textpos="${i}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="20000"/>`).join("")
    const t = createXmlParser().parseFromString(
      `<hp:tbl ${hp} rowCnt="1" colCnt="1" pageBreak="CELL"><hp:sz width="20000" height="4882"/><hp:pos treatAsChar="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc>` +
      `<hp:subList vertAlign="TOP"><hp:p><hp:run><hp:t>가나다라마</hp:t></hp:run><hp:linesegarray>${lines}</hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
      `<hp:cellSz width="20000" height="4882"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element
    assert.ok(measureTableRowHeights(t)[0] > 4882)
  })
})
