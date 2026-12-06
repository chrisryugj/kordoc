import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { reflowSection } from "../src/render/reflow.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="굴림체"/></hh:fontface></hh:fontfaces><hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:lineSpacing type="PERCENT" value="160"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const txt = (t: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p>`
const pic = (vo: number, ho = 0) => `<hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="3000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="${vo}" horzOffset="${ho}"/></hp:pic>`
/** 최상위 문단마다 제 줄 vertpos */
function bodyTops(sec: string, BODY_H: number): number[][] {
  const root = createXmlParser().parseFromString(`<hs:sec ${ns}>${sec}</hs:sec>`, "text/xml").documentElement as unknown as Element
  reflowSection(root, parseRenderStyles(head), { BODY_W: 10000, BODY_H })
  return Array.from(root.childNodes as unknown as Element[]).filter(p => p.localName === "p")
    .map(p => Array.from(p.getElementsByTagName("hp:lineseg")).filter(s => s.parentNode?.parentNode === p).map(s => Number(s.getAttribute("vertpos"))))
}

describe("조판: 인라인 표 줄에 겹친 위아래 배치 개체", () => {
  const tbl = `<hp:tbl rowCnt="1" colCnt="1" textWrap="TOP_AND_BOTTOM"><hp:sz width="9000" height="4000"/><hp:pos treatAsChar="1" vertRelTo="PARA"/><hp:tr><hp:tc><hp:subList>${txt("가")}</hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="9000" height="4000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
  const sec = (vo: number) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}${pic(vo, 6000)}<hp:t/></hp:run></hp:p>${txt("나")}`
  it("인라인 줄 높이 안에 겹친 개체는 줄을 밀지 않고 문단 바닥만 민다 — 줄 아래에서 시작하는 개체는 종전대로 띠", () => {
    // 오프셋 2000 < 인라인 표 4000: 줄 0 그대로, 다음 문단은 개체 바닥 5000 (종전엔 줄이 5000 으로 밀려 다음 문단 9600)
    assert.deepEqual(bodyTops(sec(2000), 70000), [[0], [5000]])
    // 오프셋 5000 ≥ 4000: 띠 — 줄 0, 다음 문단은 띠 아래 8000
    assert.deepEqual(bodyTops(sec(5000), 70000), [[0], [8000]])
  })
})

describe("조판: 칸 안 나눔 행의 다음 쪽 조각", () => {
  it("넘어가는 줄에 앵커한 위아래 배치 개체 바닥까지 다음 쪽 조각이다 — 표 뒤 문단이 그 아래", () => {
    const rows = Array.from({ length: 8 }, (_, i) => txt(`다${i}`)).join("") + `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic(0)}<hp:t>라</hp:t></hp:run></hp:p>`
    const big = `<hp:tbl rowCnt="1" colCnt="1" textWrap="TOP_AND_BOTTOM" pageBreak="CELL"><hp:sz width="9000" height="9000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:tr><hp:tc><hp:subList vertAlign="TOP">${rows}</hp:subList>` +
      `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="9000" height="9000"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
    // 다음 쪽 줄 0·1600·3200 — 마지막 줄의 그림 3200 + 3000 + 칸 여백 282 = 6482 (줄 바닥만 세면 4482)
    assert.deepEqual(bodyTops(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${big}<hp:t/></hp:run></hp:p>${txt("마")}`, 10000), [[0], [6482]])
  })
})
