/**
 * 다시 짜기가 쪽에서 가르는 표의 칸이 이미 한컴이 갈라 저장한 칸일 때 (rhwp issue8891 facility_pollution 한컴 2020 PDF 대조).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { splitFloatTableRemainder } from "../src/render/reflow-tables.js"

const hp = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
const seg = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="300" horzpos="0" horzsize="9000"/>`

describe("render: 다시 짜기가 가르는 칸의 저장 갈림", () => {
  it("되돌아간 줄을 이어 편 뒤 가른다 — 같은 자리에서 가르면 쪽 나눔은 하나", () => {
    // 캐시 없는 문단의 1행 표, 칸 줄은 한컴이 셋째 줄 뒤에서 갈라 저장(0·1300·2600 | 0·1300·2600·3900·5200). 남은 자리에 세 줄이 든다
    const vs = [0, 1300, 2600, 0, 1300, 2600, 3900, 5200]
    const paras = vs.map((v, i) => `<hp:p><hp:run><hp:t>줄${i}</hp:t></hp:run><hp:linesegarray>${seg(v)}</hp:linesegarray></hp:p>`).join("")
    const p = createXmlParser().parseFromString(`<hp:p ${hp}><hp:run><hp:tbl pageBreak="CELL" textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="10000" height="3882"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList vertAlign="TOP">${paras}</hp:subList>` +
      `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="10682"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl></hp:run></hp:p>`, "text/xml").documentElement as unknown as Element
    splitFloatTableRemainder(p, 5000, 10000, 20000)
    const after = Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => Number(s.getAttribute("vertpos")))
    assert.deepEqual(after, [0, 1300, 2600, 0, 1300, 2600, 3900, 5200])
  })
})
