import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"

const hp = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
const seg = (v: number, h = 1000) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="${h}" textheight="${h}" baseline="850" spacing="600" horzpos="0" horzsize="9000"/>`
const para = (segs: string, ctrl = "") => `<hp:p><hp:run>${ctrl}<hp:t>가</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p>`
const cell = (r: number, body: string) => `<hp:tc><hp:subList vertAlign="TOP">${body}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
  `<hp:cellSz width="10000" height="1282"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
const table = (rows: string[]) => createXmlParser().parseFromString(`<hp:tbl ${hp} pageBreak="CELL" rowCnt="${rows.length}" colCnt="1"><hp:sz width="10000" height="8974"/>` +
  `<hp:pos treatAsChar="0" vertRelTo="PARA"/>${rows.map((b, r) => `<hp:tr>${cell(r, b)}</hp:tr>`).join("")}</hp:tbl>`, "text/xml").documentElement as unknown as Element
const COL = `<hp:ctrl><hp:colPr type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`

describe("render: 칸 안 단 정의 문단", () => {
  it("칸 첫 문단이 아닌 단 정의 문단이 줄을 0 부터 다시 세면 쪽 나눔이 아니라 앞 줄 아래에 잇는다", async () => {
    const { cellLineBoxes } = await import("../src/render/table-pages.js")
    const { collectCells } = await import("../src/render/para-model.js")
    const zone = table([para(seg(0)) + para(seg(0, 3000), COL)])
    const bs = cellLineBoxes(collectCells(zone)[0], 70000)
    assert.deepEqual(bs.map(b => b.part), [0, 0])
    assert.equal(bs[1].top, 1600)
    // 단 정의가 없으면 종전대로 한컴이 쪽에서 가른 자리
    const plain = table([para(seg(0)) + para(seg(0, 3000))])
    assert.deepEqual(cellLineBoxes(collectCells(plain)[0], 70000).map(b => b.part), [0, 1])
  })
})

describe("render: 표 이어진 쪽의 낡은 저장 갈림", () => {
  // 한 줄 행(1282) 12개, 본문 10000 → 0~6행이 첫 쪽, 7행부터 둘째 쪽. 두 줄 칸을 첫 줄 뒤에서 갈라 저장한 행(0·0)을 둔다
  const rows = (at: number) => Array.from({ length: 12 }, (_, r) => para(r === at ? seg(0) + seg(0) : seg(0)))
  const plan = async (at: number) => {
    const { planTableRows } = await import("../src/render/table-pages.js")
    const { collectCells, measureTableRowHeights } = await import("../src/render/para-model.js")
    const t = table(rows(at))
    return planTableRows(t, collectCells(t), measureTableRowHeights(t), 0, 0, 10000)
  }
  it("이어진 쪽에서 행 글이 그 쪽에 다 들면 저장 갈림을 따르지 않는다 — 표 첫 쪽에서는 따른다", async () => {
    const late = await plan(9)
    assert.equal(late[9].length, 1)
    assert.equal(late[9][0].page, 1)
    const early = await plan(2)
    assert.equal(early[2].length, 2)
  })
})
