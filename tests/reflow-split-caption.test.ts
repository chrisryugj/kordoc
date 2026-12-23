import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { splitFloatTableRemainder } from "../src/render/reflow-tables.js"

const ns = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
// 1행 1칸 칸 안 나눔 표 — 칸 줄 셋(높이 1000, 간격 600, 끝 4200), 캡션 한 줄(높이 1000)·간격 850
function host(side?: "TOP" | "BOTTOM", mode = "CELL") {
  const segs = [0, 1600, 3200].map(v => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600"/>`).join("")
  const cap = side ? `<hp:caption side="${side}" fullSz="0" width="10000" gap="850" lastWidth="10000"><hp:subList><hp:p><hp:run><hp:t>표 1.</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600"/></hp:linesegarray></hp:p></hp:subList></hp:caption>` : ""
  const xml = `<hp:p ${ns}><hp:run><hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="${mode}" rowCnt="1" colCnt="1"><hp:sz width="10000" height="5904"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${cap}<hp:tr><hp:tc><hp:subList><hp:p><hp:run><hp:t>본문</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="5904"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl></hp:run></hp:p>`
  return createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
}
describe("쪽에서 갈리는 표의 위·아래 캡션", () => {
  // 표 위 3000, 쪽 바닥 7000, 본문 10000. 저장 높이 5904, 캡션 몫 1850(높이 1000 + 간격 850)
  it("아래 캡션은 마지막 조각 뒤에 서고, 앞 쪽 조각도 그 자리를 비운다", () => {
    // 캡션이 없으면 이 쪽 조각 3899(줄 둘), 있으면 2049(줄 하나). 다음 쪽 몫은 남은 저장 높이, 캡션은 그 아래
    assert.equal(splitFloatTableRemainder(host(), 3000, 7000, 10000), 5904 - 3899)
    assert.equal(splitFloatTableRemainder(host("BOTTOM"), 3000, 7000, 10000), 5904 - 2049 + 1850)
  })
  it("위 캡션은 첫 쪽 조각 앞에 한 번만 선다", () => {
    // 캡션 1850 이 표 위를 차지해 첫 줄만 이 쪽에 들고, 이어진 쪽에서는 캡션을 되풀이하지 않는다
    assert.equal(splitFloatTableRemainder(host("TOP"), 3000, 7000, 10000), 5904 - 2049)
  })
  it("첫 줄이 안 들어 표째 다음 쪽으로 가면 위 캡션도 함께 간다", () => {
    // 쪽 바닥 5950 이면 캡션 아래 999 만 남아 첫 줄 1000 이 안 든다. 5951 이면 첫 줄이 들어 가른다
    assert.equal(splitFloatTableRemainder(host("TOP"), 3000, 5950, 10000), 1850 + 5904)
    assert.equal(splitFloatTableRemainder(host("TOP"), 3000, 5951, 10000), 5904 - 1000)
    assert.equal(splitFloatTableRemainder(host("TOP", "TABLE"), 3000, 5950, 10000), 1850 + 5904)
  })
  it("표째 옮긴 쪽에 표가 다 들면 쪽 바닥까지 빈자리 없이 놓고, 넘치면 그 쪽에서 가른다", () => {
    // 본문 7754 = 캡션 1850 + 표 5904. 1 작으면 조각은 7753 − 101 − 1850 까지(줄 셋이 다 들고 남은 102 는 버린다)
    assert.equal(splitFloatTableRemainder(host("TOP"), 3000, 5950, 7754), 7754)
    assert.equal(splitFloatTableRemainder(host("TOP"), 3000, 5950, 7753), 7753 - 101)
  })
})
