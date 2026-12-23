import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { splitFloatTableRemainder, splitMovedLast } from "../src/render/reflow-tables.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { reflowSection } from "../src/render/reflow.js"

const ns = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
function host(lines: number[], mode = "CELL", extra = "", margins = 0, height = 5904) {
  const segs = lines.map(v => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600"/>`).join("")
  const xml = `<hp:p ${ns}><hp:run><hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="${mode}" rowCnt="1" colCnt="1"><hp:sz width="10000" height="${height}"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p><hp:run>${extra}<hp:t>본문</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="${height}"/><hp:cellMargin left="0" right="0" top="${margins}" bottom="${margins}"/></hp:tc></hp:tr></hp:tbl></hp:run></hp:p>`
  return createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
}
describe("칸 나눔 표의 빈 높이와 실제 남은 내용", () => {
  // 표 위 3000, 쪽 바닥 6000: 이 쪽 조각은 남은 높이에서 101 을 뺀 2899 까지
  it("글이 모두 앞쪽에 들어도 남은 저장 높이가 1282 이상이면 다음 쪽 맨 위 빈 조각으로 넘긴다", () => {
    // 한컴 PDF: aift 19·24쪽 바닥에서 남은 3289·5559 가 다음 쪽 맨 위에 빈 틀로 서고 뒤 글이 그 아래에 온다. 37787_regulatory_impact 12·25·38·48쪽의 3701 도 같다
    const p = host([0, 1600])
    assert.equal(splitFloatTableRemainder(p, 3000, 6000, 10000), 5904 - 2899)
    assert.equal(splitMovedLast, true)
    assert.deepEqual(Array.from(p.getElementsByTagName("hp:lineseg"), s => Number(s.getAttribute("vertpos"))), [0, 1600])
    assert.equal(splitFloatTableRemainder(host([0, 1600], "CELL", "", 0, 2899 + 1282), 3000, 6000, 10000), 1282)
  })
  it("남은 저장 높이가 1282 보다 작으면 버리고 표는 그 쪽 바닥에서 끝난다", () => {
    // 한컴 PDF: lips_small_business_loan_notice 5쪽의 1041, 21217935_simsa_jipyo 4쪽의 1186 은 다음 쪽에 자리를 남기지 않는다
    assert.equal(splitFloatTableRemainder(host([0, 1600], "CELL", "", 0, 2899 + 1281), 3000, 6000, 10000), 6000 - 101)
    assert.equal(splitMovedLast, false)
  })
  it("다음 쪽에 바깥 여백만 남긴 조각을 두지 않는다 — 뒤 문단은 새 쪽 0", () => {
    // 칸 줄 둘(바닥 2600) + 칸 여백 141×2 는 쪽에 들지만, 저장된 행 높이 7800 + 바깥 아래 283 이 본문 7000 을 넘는다. 남은 1184 는 버린다(종전: 뒤 문단 283)
    const NS = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
    const head = `<hh:head ${NS}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="바탕"/></hh:fontface></hh:fontfaces><hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
    const paras = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p>`.repeat(2)
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="7800"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="283"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="7800"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
    const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 7000 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    assert.equal(Number(ps[1].getElementsByTagName("hp:lineseg")[0].getAttribute("vertpos")), 0)
  })
  it("실제로 남은 줄은 다음 쪽 첫 줄부터 배치하고, 그 조각은 남은 저장 높이만큼 선다", () => {
    const p = host([0, 1600, 3200])
    assert.equal(splitFloatTableRemainder(p, 3000, 6000, 10000), 5904 - 2899)
    assert.deepEqual(Array.from(p.getElementsByTagName("hp:lineseg"), s => Number(s.getAttribute("vertpos"))), [0, 1600, 0])
  })
  it("한 줄도 못 넣으면 행째 옮기고, 조판된 줄이 없는 칸은 빈 높이로 가른다", () => {
    assert.equal(splitFloatTableRemainder(host([0]), 5500, 6000, 10000), 5904)
    assert.equal(splitFloatTableRemainder(host([]), 3000, 6000, 10000), 5904 - 2899)
  })
  it("행 단위 나눔은 내용이 짧아도 저장 높이를 유지한다", () => {
    assert.equal(splitFloatTableRemainder(host([0, 1600], "TABLE"), 3000, 6000, 10000), 5904)
  })
  it("칸 위아래 여백 때문에 줄이 안 들면 실제 남은 높이에 포함한다", () => {
    assert.equal(splitFloatTableRemainder(host([0, 1600], "CELL", "", 300), 3000, 6000, 10000), 5904 - 2899)
    assert.equal(splitFloatTableRemainder(host([0, 1600], "CELL", "", 300, 4400), 3000, 6000, 10000), 300 + 1000 + 300)
  })
  it("글과 그림이 든 칸의 그림이 안 들면 행째 옮기고, 저장 높이는 드는 행이면 그림만 다음 쪽이다", () => {
    const pic = '<hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="1000" height="4000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin top="0" bottom="0"/></hp:pic>'
    // rhwp issue8627 한컴 2020 PDF: row462·row2660 은 라벨까지 2쪽, row461·gap-save 는 라벨 1쪽·그림 2쪽
    assert.equal(splitFloatTableRemainder(host([0], "CELL", pic), 3000, 6000, 10000), 5904)
    assert.equal(splitFloatTableRemainder(host([0], "CELL", pic, 0, 2800), 3000, 6000, 10000), 4000)
  })
})
