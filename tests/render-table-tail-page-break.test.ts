import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { renderHwpxPages } from "../src/render/svg-render.js"

// rhwp task2287 교육과정 지도 문서(한컴 PDF 415쪽)에서 렌더가 405쪽이던 원인 넷.
// 1. 두 행 병합 법령 칸이 둘째 행 안에서 쪽마다 갈려 저장됐는데(칸 줄 vertpos 되돌아감) 행째 한 쪽에 그려 칸 글이 쪽 밖까지 나갔다
// 2. 첫 칸만 머리 칸인 머리 행 반복 표의 첫 행을 되풀이하지 않았다(칸이 다 머리 칸인 행만 셌다)
// 3. 머리 행 아래 첫 몸 행이 쪽 바닥에 안 드는 행 나눔 표가 머리 행만 앞 쪽에 남겼다(한컴: 캡션·머리 행째 다음 쪽 맨 위)
// 4. 여러 쪽 표 꼬리가 쪽 위쪽에서 끝나면 그 아래에 저장된 쪽 나누기 문단을 꼬리 쪽에 두었다
const hp = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
const line = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/>`
const cell = (r: number, c: number, rs: number, h: number, segs: number[], header = false) =>
  `<hp:tc header="${header ? 1 : 0}"><hp:subList><hp:p><hp:run><hp:t>가</hp:t></hp:run><hp:linesegarray>${segs.map(line).join("")}</hp:linesegarray></hp:p></hp:subList>` +
  `<hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="${rs}"/><hp:cellSz width="10000" height="${h}"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc>`
const parse = (xml: string) => createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element

describe("render: 쪽을 넘는 표 행 계획", () => {
  it("마지막 행 안에서 쪽마다 갈라 저장한 여러 행 칸은 그 행을 저장 부분대로 쪽마다 가른다", async () => {
    const { planTableRows } = await import("../src/render/table-pages.js")
    const { collectCells, measureTableRowHeights } = await import("../src/render/para-model.js")
    // 두 행 병합 칸: 첫 부분 네 줄(바닥 5800), 둘째 부분 두 줄, 셋째 부분 한 줄. 옆 칸은 행마다 한 줄, 둘째 행이 높다
    const tbl = parse(`<hp:tbl ${hp} pageBreak="CELL" rowCnt="2" colCnt="2"><hp:sz width="20000" height="7000"/><hp:pos treatAsChar="0" vertRelTo="PARA"/>` +
      `<hp:tr>${cell(0, 0, 2, 34000, [0, 1600, 3200, 4800, 0, 1600, 0])}${cell(0, 1, 1, 2000, [0])}</hp:tr><hp:tr>${cell(1, 1, 1, 32000, [0])}</hp:tr></hp:tbl>`)
    const plan = planTableRows(tbl, collectCells(tbl), measureTableRowHeights(tbl), 0, 0, 7000).map(ps => ps.map(p => [p.page, p.y, p.h]))
    // 둘째 행: 1쪽은 쪽 맨 아래(7000 − 101)까지, 2쪽 한 쪽, 3쪽은 마지막 부분 한 줄 + 칸 여백(1000 + 282)
    assert.deepEqual(plan, [[[0, 0, 2000]], [[0, 2000, 4899], [1, 0, 6899], [2, 0, 1282]]])
  })

  it("행 나눔 표의 되풀이 머리 행(첫 칸만 머리 칸이어도)은 제가 들면 첫 몸 행이 안 들어도 이 쪽에 남고, 제가 안 들면 표째 다음 쪽", async () => {
    const { planTableRows, repeatHeaderRows } = await import("../src/render/table-pages.js")
    const { collectCells, measureTableRowHeights } = await import("../src/render/para-model.js")
    const tbl = parse(`<hp:tbl ${hp} pageBreak="TABLE" repeatHeader="1" rowCnt="3" colCnt="2"><hp:sz width="20000" height="6000"/><hp:pos treatAsChar="0" vertRelTo="PARA"/>` +
      [0, 1, 2].map(r => `<hp:tr>${cell(r, 0, 1, 2000, [0], r === 0)}${cell(r, 1, 1, 2000, [0])}</hp:tr>`).join("") + `</hp:tbl>`)
    const cells = collectCells(tbl)
    assert.equal(repeatHeaderRows(tbl, cells, 3), 1)
    const plan = (ty: number) => planTableRows(tbl, cells, measureTableRowHeights(tbl), ty, 0, 7000).map(ps => ps.map(p => [p.page, p.y]))
    // 표 위 3000: 머리 행(2000)은 들지만 첫 몸 행이 7000 을 넘는다. 다음 쪽 몸 행은 되풀이한 머리 행 아래 2000 부터
    assert.deepEqual(plan(3000), [[[0, 3000]], [[1, 2000]], [[1, 4000]]])
    // 표 위 5001: 머리 행도 안 든다
    assert.deepEqual(plan(5001), [[[1, 0]], [[1, 2000]], [[1, 4000]]])
    // 표 위 1000: 몸 행 둘이 든다. 종전대로 이 쪽에서 가른다
    assert.deepEqual(plan(1000).map(ps => ps[0][0]), [0, 0, 0])
  })
})

// 쪽 위 5669, 본문 74267(A4 세로, 아래 여백 4252)
const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const face = `<hh:font id="0" face="굴림체" type="TTF"/>`
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL">${face}</hh:fontface><hh:fontface lang="LATIN">${face}</hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="49000" flags="393216"/></hp:linesegarray>`
const OM = 141, ROW = 2000
function tbl(name: string, rows: number, opts: { vo?: number; caption?: string; side?: string; header?: boolean } = {}): string {
  const tc = (r: number) => `<hp:tr><hp:tc header="${opts.header && r === 0 ? 1 : 0}"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${name}-${r}</hp:t></hp:run>` +
    `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="46000" flags="393216"/></hp:linesegarray></hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="47000" height="${ROW}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr>`
  const cap = opts.caption ? `<hp:caption side="${opts.side ?? "TOP"}" fullSz="0" width="8504" gap="850" lastWidth="47000"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${opts.caption}</hp:t></hp:run>${seg(0)}</hp:p></hp:subList></hp:caption>` : ""
  return `<hp:tbl id="${name}" textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" repeatHeader="${opts.header ? 1 : 0}" rowCnt="${rows}" colCnt="1" cellSpacing="0">` +
    `<hp:sz width="47000" widthRelTo="ABSOLUTE" height="${rows * ROW}" heightRelTo="ABSOLUTE"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${opts.vo ?? 0}" horzOffset="0"/>` +
    `<hp:outMargin left="${OM}" right="${OM}" top="${OM}" bottom="${OM}"/>${cap}<hp:inMargin left="510" right="510" top="141" bottom="141"/>${[...Array(rows).keys()].map(tc).join("")}</hp:tbl>`
}
async function hwpx(body: string): Promise<Uint8Array> {
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84188"><hp:margin header="0" footer="0" gutter="0" left="5669" right="4252" top="5669" bottom="4252"/></hp:pagePr></hp:secPr>`
  const z = new JSZip()
  z.file("mimetype", "application/hwp+zip")
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>Head</hp:t></hp:run>${seg(0)}</hp:p>${body}</hs:sec>`)
  return z.generateAsync({ type: "uint8array" })
}
const pageOf = (pages: Map<number, string>, text: string): number[] => [...pages].filter(([, svg]) => svg.includes(`>${text}</text>`)).map(([p]) => p)

describe("render: 여러 쪽 표 뒤 쪽 나누기 문단과 표째 넘어간 캡션 표", () => {
  it("표 꼬리가 쪽 위쪽에서 끝나도 쪽 나누기 문단은 꼬리 쪽 다음 쪽", async () => {
    // T1 40행: 1쪽 36행, 2쪽 4행(꼬리 바닥 ~8300). 쪽 나누기 문단 P2 는 제 표 T2(7행) 아래 14282 에 저장된다
    const doc = await hwpx(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl("T1", 40)}<hp:t/></hp:run>${seg(1600)}</hp:p>` +
      `<hp:p paraPrIDRef="0" pageBreak="1"><hp:run charPrIDRef="0">${tbl("T2", 7)}<hp:t>Next</hp:t></hp:run>${seg(OM + 7 * ROW + OM)}</hp:p>`)
    const { pageSvgs } = await renderHwpxPages(doc)
    assert.equal(pageSvgs.size, 3)
    assert.deepEqual(pageOf(pageSvgs, "T1-39"), [2])
    assert.deepEqual(pageOf(pageSvgs, "T2-0"), [3])
    assert.deepEqual(pageOf(pageSvgs, "Next"), [3])
  })

  it("머리 행도 안 드는 자리의 위 캡션 표는 캡션째 다음 쪽 맨 위, 앵커 쪽 뒤 문단은 앵커 쪽, 되돌린 문단은 표 아래", async () => {
    // 앵커 줄 68000, 표 위 = 줄 + 바깥 위 141 + 오프셋 2980, 캡션 1000 + 간격 850 아래 머리 행 바닥 74971 이 본문 74267 을 넘는다
    const capH = 1000 + 850, bottom = OM + capH + 4 * ROW + OM
    const doc = await hwpx(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl("T1", 4, { vo: 2980, caption: "CAP", header: true })}<hp:t/></hp:run>${seg(68000)}</hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>Stay</hp:t></hp:run>${seg(69600)}</hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>Tail</hp:t></hp:run>${seg(bottom)}</hp:p>`)
    const { pageSvgs } = await renderHwpxPages(doc)
    assert.equal(pageSvgs.size, 2)
    assert.deepEqual(pageOf(pageSvgs, "CAP"), [2])
    assert.deepEqual(pageOf(pageSvgs, "T1-0"), [2])
    assert.deepEqual(pageOf(pageSvgs, "Stay"), [1])
    assert.deepEqual(pageOf(pageSvgs, "Tail"), [2])
    // 캡션은 머리 행 위
    const y = (t: string) => Number(pageSvgs.get(2)!.match(new RegExp(`y="([-\\d.]+)"[^>]*>${t}</text>`))![1])
    assert.ok(y("CAP") < y("T1-0") && y("T1-3") < y("Tail"), `CAP ${y("CAP")} T1-0 ${y("T1-0")} Tail ${y("Tail")}`)
  })

  it("쪽을 넘은 표의 아래 캡션은 표가 끝나는 쪽의 마지막 행 아래에 찍는다. 첫 쪽에서 표 높이만큼 내려 용지 밖에 있었다(rhwp hwpspec 20쪽 '표 6 제어 문자')", async () => {
    const y = (svg: string, t: string): number => Number(svg.match(new RegExp(`y="([-\\d.]+)"[^>]*>${t}</text>`))![1])
    const doc = (rows: number, extra = {}) => hwpx(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl("T1", rows, { caption: "CAP", side: "BOTTOM", ...extra })}<hp:t/></hp:run>${seg(1600)}</hp:p>`)
    const { pageSvgs } = await renderHwpxPages(await doc(40))
    assert.deepEqual([pageOf(pageSvgs, "CAP"), pageOf(pageSvgs, "T1-39")], [[2], [2]])
    // 행 글 기준선에서 행 바닥까지 20 − 1.41 − 8.5 = 10.09pt, 그 아래 간격 8.5pt + 캡션 기준선 8.5pt
    const gap = (svg: string, last: string): number => Math.round((y(svg, "CAP") - y(svg, last)) * 10) / 10
    assert.equal(gap(pageSvgs.get(2)!, "T1-39"), 27.1)
    // 한 쪽에 다 드는 표도 같은 거리다
    const one = (await renderHwpxPages(await doc(3))).pageSvgs
    assert.deepEqual([one.size, gap(one.get(1)!, "T1-2")], [1, 27.1])
  })
})
