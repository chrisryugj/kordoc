import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { reflowSection } from "../src/render/reflow.js"
import { splitFloatTableRemainder } from "../src/render/reflow-tables.js"

const NS = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
const head = `<hh:head ${NS}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="바탕"/></hh:fontface></hh:fontfaces><hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/><hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const seg = (v: number, w: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${w}"/></hp:linesegarray>`
/** 칸 줄 하나짜리 행 n개(행 1000) — 위아래 배치 칸 안 나눔 표 */
const rows = (n: number, w: number) => Array.from({ length: n }, (_, r) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>행</hp:t></hp:run>${seg(0, w)}</hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`).join("")
const inner = (n: number, w: number) => `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="${n}" colCnt="1"><hp:sz width="${w}" height="${n * 1000}"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${rows(n, w)}</hp:tbl>`
/** 칸 하나짜리 칸 안 나눔 표 — 칸 문단 하나에 앵커한 n행 표(저장 sz·칸 높이는 첫 쪽 몫 9000) */
const frame = (wrap: string, n: number, w: number) => `<hp:tbl textWrap="${wrap}" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="${w}" height="9000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
  `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner(n, w)}<hp:t/></hp:run>${seg(0, w)}</hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="9000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`

describe("칸 안 표가 쪽에서 갈리는 칸 안 나눔 표", () => {
  it("칸 줄이 다 들어도 줄에 앵커한 표가 갈리면 표는 다음 쪽 나머지 행 아래에서 끝난다", () => {
    const p = createXmlParser().parseFromString(`<hp:p ${NS} paraPrIDRef="0"><hp:run charPrIDRef="0">${frame("TOP_AND_BOTTOM", 15, 8000)}<hp:t/></hp:run></hp:p>`, "text/xml").documentElement as unknown as Element
    // 쪽 10000: 첫 쪽 9행(바닥 여유 101 안), 다음 쪽 6행 → 6000. 종전엔 칸 줄이 첫 쪽에 다 들어 표를 첫 쪽에서 끝내고 온 높이 15000 을 돌려줬다
    assert.equal(splitFloatTableRemainder(p, 0, 10000, 10000), 6000)
  })
})

describe("쪽보다 큰 어울림 나눔 표 옆 틈", () => {
  it("쪽 나누기 빈 문단의 표 옆 틈(2000)에 뒤 문단이 쪽마다 흐르고, 다음 쪽 표 아래부터 온 폭", () => {
    const after = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p>`.repeat(12)
    const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>앞</hp:t></hp:run></hp:p>` +
      `<hp:p paraPrIDRef="0" pageBreak="1"><hp:run charPrIDRef="0">${frame("SQUARE", 15, 8000)}<hp:t/></hp:run></hp:p>${after}</hs:sec>`, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 10000, BODY_H: 10000 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const first = (p: Element) => Array.from(p.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!.getElementsByTagName("hp:lineseg")[0]
    const at = ps.slice(2).map(p => `${first(p).getAttribute("vertpos")}@${first(p).getAttribute("horzpos")}`)
    // 첫 쪽: 표 옆 틈(8000~)에 1600 간격으로 다섯 줄(빈 문단 줄 0 다음), 다음 쪽: 표 나머지 6000 까지 틈에 네 줄, 그 아래 온 폭
    // (종전엔 표를 쪽보다 크다고 다음 쪽으로 옮겨 틈을 버리고 뒤 문단을 표 나머지 아래 한 줄로 몰았다)
    assert.deepEqual(at, ["1600@8000", "3200@8000", "4800@8000", "6400@8000", "8000@8000", "0@8000", "1600@8000", "3200@8000", "4800@8000", "6400@0", "8000@0", "0@0"])
  })
})
