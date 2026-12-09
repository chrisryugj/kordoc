import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (v: number, w = 19000) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${w}"/></hp:linesegarray>`
const col = (n: number) => `<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="${n}" sameSz="1" sameGap="${n > 1 ? 1000 : 0}"/></hp:ctrl>`
const para = (text: string, v: number, extra = "", attrs = "", w = 19000) => `<hp:p paraPrIDRef="0"${attrs}><hp:run charPrIDRef="0">${extra}<hp:t>${text}</hp:t></hp:run>${seg(v, w)}</hp:p>`
/** 본문 19000 × 39000, 1단으로 시작 */
const sec = (body: string) => `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>${col(1)}<hp:t>제목</hp:t></hp:run>${seg(0)}</hp:p>${body}</hs:sec>`
async function render(section: string) {
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", section)
  return renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
}
/** 쪽 SVG 에서 그 글자가 든 text 의 x·y (그려진 좌표) */
function textAt(svg: string, ch: string): { x: number; y: number } | undefined {
  const m = new RegExp(`<text[^>]*\\bx="([\\d.]+)"[^>]*\\by="([\\d.]+)"[^>]*>[^<]*${ch}`).exec(svg)
  return m ? { x: Number(m[1]), y: Number(m[2]) } : undefined
}

describe("render: 구역 중간 단 영역(다단 설정 나누기)", () => {
  it("제목 1단 뒤 2단 영역은 같은 쪽 제목 아래, 단 나누기 뒤 오른쪽 단은 옆에: 영역 기준 vertpos·단 기준 horzpos 로 저장돼도 쪽이 늘지 않는다", async () => {
    // 한컴 저장 꼴: 2단 영역 첫 줄 vertpos 0, 단 나누기 뒤 오른쪽 단 첫 줄도 vertpos 0·horzpos 0 (단 폭 9000)
    const r = await render(sec(
      para("왼", 0, col(2), "", 9000) + para("왼둘", 1600, "", "", 9000) +
      para("오", 0, "", ' columnBreak="1"', 9000) + para("오둘", 1600, "", "", 9000)))
    assert.equal(r.pageSvgs.size, 1)
    const svg = r.pageSvgs.get(1)!
    const title = textAt(svg, "제"), left = textAt(svg, "왼"), right = textAt(svg, "오")
    assert.ok(title && left && right)
    // 영역은 제목 아래, 오른쪽 단은 왼쪽 단과 같은 높이에서 단 폭 + 간격(10000)만큼 오른쪽
    assert.ok(left.y > title.y)
    assert.equal(Math.round(right.y), Math.round(left.y))
    assert.ok(right.x > left.x)
  })

  it("오른쪽 단 문단의 단 기준 표도 오른쪽 단에 놓는다: 줄만 옮기면 단 안 표가 첫 단 자리에 겹쳐 그려졌다", async () => {
    // 한컴 저장 꼴(3단 서식: 단마다 표 하나). 오른쪽 단 문단의 표는 단 기준(horzRelTo COLUMN) 가로 0
    const tbl = (name: string) => `<hp:tbl rowCnt="1" colCnt="1" textWrap="TOP_AND_BOTTOM" pageBreak="CELL"><hp:sz width="8000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${name}</hp:t></hp:run>${seg(0, 8000)}</hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="8000" height="3000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const r = await render(sec(
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${col(2)}${tbl("왼표")}<hp:t/></hp:run>${seg(3000, 9000)}</hp:p>` +
      `<hp:p paraPrIDRef="0" columnBreak="1"><hp:run charPrIDRef="0">${tbl("오표")}<hp:t/></hp:run>${seg(3000, 9000)}</hp:p>`))
    assert.equal(r.pageSvgs.size, 1)
    const svg = r.pageSvgs.get(1)!, left = textAt(svg, "왼표"), right = textAt(svg, "오표")
    assert.ok(left && right)
    // 단 폭 9000 + 간격 1000 = 100pt 오른쪽
    assert.ok(right.x - left.x > 90, `왼 ${left.x} 오 ${right.x}`)
  })

  it("앞 내용 아래에 영역 첫 줄이 들지 않으면 영역은 다음 쪽 맨 위에서 시작한다", async () => {
    // 1단 내용이 37500 + 1000 + 간격 600 = 39100 까지 → 영역 첫 줄은 본문 39000 에 들지 않는다
    const r = await render(sec(para("앞", 37500) + para("왼", 0, col(2), "", 9000) + para("오", 0, "", ' columnBreak="1"', 9000)))
    assert.equal(r.pageSvgs.size, 2)
    assert.ok(textAt(r.pageSvgs.get(2)!, "왼") && textAt(r.pageSvgs.get(2)!, "오"))
  })

  it("구역 중간 단 정의가 없거나 단 수가 그대로면 손대지 않는다: 되돌아감은 종전대로 새 쪽", async () => {
    const r = await render(sec(para("가", 1600) + para("나", 0, col(1))))
    assert.equal(r.pageSvgs.size, 2)
  })
})
