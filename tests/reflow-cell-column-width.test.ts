/**
 * 다시 짜는 칸의 줄 폭은 그리기와 같은 열 경계에서 나온다(tableColumns)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { reflowSection } from "../src/render/reflow.js"

const NS = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
const head = `<hh:head ${NS}><hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
/** 칸 = [열, 걸친 열 수, 저장된 너비]. 칸 여백은 좌우 100 */
type Cell = [number, number, number]

/** 줄 정보가 없는 표를 다시 짜서 칸마다 줄 폭을 돌려준다 */
function lineWidths(width: number, rows: Cell[][], spacing = 0): number[] {
  const tr = rows.map((row, r) => `<hp:tr>${row.map(([c, span, w]) => `<hp:tc hasMargin="0"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>글</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="${span}" rowSpan="1"/><hp:cellSz width="${w}" height="1000"/></hp:tc>`).join("")}</hp:tr>`).join("")
  const xml = `<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:tbl rowCnt="${rows.length}" colCnt="3" cellSpacing="${spacing}"><hp:sz width="${width}" height="2000"/><hp:pos treatAsChar="1"/><hp:inMargin left="100" right="100" top="100" bottom="100"/>${tr}</hp:tbl></hp:run></hp:p></hs:sec>`
  const root = createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
  reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
  return Array.from(root.getElementsByTagName("hp:subList")).map(s => Number(s.getElementsByTagName("hp:lineseg")[0].getAttribute("horzsize")))
}

describe("다시 짜기: 칸의 줄 폭", () => {
  // 첫 열의 200 은 좌우 여백 200 + 283 보다 좁다. 줄 폭의 하한은 1440 이다
  const rows: Cell[][] = [[[0, 1, 200], [1, 1, 5000], [2, 1, 5000]], [[0, 2, 5200], [2, 1, 5000]]]
  it("넓혀 조판한 표(표 너비가 넓힌 끝)는 넓힌 열에 걸친 칸도 넓다", () => {
    // 두 열 칸 483 + 5000 − 200 = 5283(줄 폭은 4 단위로 내린다). 한컴 저장본: fragment_ghost_vrules 18번째 표에서 너비 20528 로 적힌 18열 칸의 줄 폭이 20576 이다
    assert.deepEqual(lineWidths(10483, rows), [1440, 4800, 4800, 5280, 4800])
  })
  it("저장된 너비로 조판한 표는 저장된 너비다", () => {
    assert.deepEqual(lineWidths(10200, rows), [1440, 4800, 4800, 5000, 4800])
  })
  it("칸 간격이 있는 표에서 세 열에 걸친 칸은 열 사이 간격 둘만 더 넓다", () => {
    // 표 너비 15800 = 15000 + 200 × 4, 칸은 15400
    assert.deepEqual(lineWidths(15800, [[[0, 1, 5000], [1, 1, 5000], [2, 1, 5000]], [[0, 3, 15400]]], 200), [4800, 4800, 4800, 15200])
  })
})
