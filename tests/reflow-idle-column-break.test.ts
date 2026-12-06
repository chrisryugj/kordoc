import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { reflowSection } from "../src/render/reflow.js"

const NS = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${NS}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="바탕"/></hh:fontface></hh:fontfaces><hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const row = (r: number) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>행</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="8000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`
/** 3행 위아래 배치 표 문단 → 빈 단 나누기 문단 → (뒤 문단) */
function place(after: string): string[] {
  const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="3" colCnt="1"><hp:sz width="8000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${[0, 1, 2].map(row).join("")}</hp:tbl>`
  const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>앞</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p>` +
    `<hp:p paraPrIDRef="0" columnBreak="1"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p>${after}</hs:sec>`, "text/xml").documentElement as unknown as Element
  reflowSection(root, parseRenderStyles(head), { BODY_W: 10000, BODY_H: 20000 })
  return Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").slice(2).map(p => Array.from(p.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!.getElementsByTagName("hp:lineseg")[0].getAttribute("vertpos")!)
}

describe("떠 있는 표 뒤 빈 단 나누기 문단", () => {
  it("구역 끝이면 넘기지 않고 표 아래에 남는다(한컴 저장본: 103행 별표 뒤 구역 끝 빈 단 나누기 문단이 같은 쪽 41288)", () => {
    assert.deepEqual(place(""), ["4600"])
  })
  it("뒤가 쪽 나누기 문단이어도 넘기지 않는다(한컴 저장본: 2단 별표 표 뒤 빈 단 나누기 문단 28030, 다음 문단이 쪽 나누기)", () => {
    assert.deepEqual(place(`<hp:p paraPrIDRef="0" pageBreak="1"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p>`), ["4600", "0"])
  })
  it("뒤에 글이 이어지면 종전대로 새 쪽(단) 맨 위", () => {
    assert.deepEqual(place(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p>`), ["0", "1600"])
  })
})
