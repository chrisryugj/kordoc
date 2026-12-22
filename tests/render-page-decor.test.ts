/**
 * 쪽 테두리·쪽 배경(secPr pageBorderFill)과 단 구분선의 자리. 값은 한컴 PDF 를 잰 것이다(각 시험에 근거 문서)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const edge = (k: string): string => `<hh:${k} type="SOLID" width="0.12 mm" color="#FF0000"/>`
const seg = (v: number, h = 1000): string => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="${h}" textheight="${h}" baseline="${h * 0.85}" spacing="0" horzpos="0" horzsize="30000"/></hp:linesegarray>`
interface Doc { border?: string; gutter?: string; first?: string; more?: string; brush?: string; seg?: string; para?: number; master?: string; /** 짝수 쪽·홀수 쪽 바탕쪽 */ evenOdd?: [string, string]; /** 구역 시작 쪽 번호 */ start?: number }
/** 400 × 200pt 용지, 본문은 (20, 25)~(370, 183)pt. 쪽마다 SVG */
async function pages(o: Doc): Promise<string[]> {
  const head = `<hh:head ${ns}><hh:borderFills><hh:borderFill id="2">${edge("leftBorder")}${edge("rightBorder")}${edge("topBorder")}${edge("bottomBorder")}<hc:fillBrush>${o.brush ?? '<hc:winBrush faceColor="#1C3D62" hatchColor="#000000" alpha="0"/>'}</hc:fillBrush></hh:borderFill>` +
    `<hh:borderFill id="3"><hc:fillBrush><hc:winBrush faceColor="#00AA00" hatchColor="#000000" alpha="0"/></hc:fillBrush></hh:borderFill></hh:borderFills>` +
    `<hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr><hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:margin><hc:prev value="200" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:paraProperties></hh:head>`
  const masters = o.master ? [["BOTH", o.master]] : o.evenOdd ? [["EVEN", o.evenOdd[0]], ["ODD", o.evenOdd[1]]] : []
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="${o.para ?? 0}"><hp:run charPrIDRef="0"><hp:secPr>${o.start ? `<hp:startNum pageStartsOn="BOTH" page="${o.start}" pic="0" tbl="0" equation="0"/>` : ""}<hp:pagePr width="40000" height="20000" gutterType="${o.gutter ?? "LEFT_ONLY"}"><hp:margin header="1500" footer="500" left="2000" right="3000" top="1000" bottom="1200"/></hp:pagePr>${o.border ?? ""}${masters.map((_, k) => `<hp:masterPage idRef="m${k}"/>`).join("")}</hp:secPr></hp:run>` +
    `<hp:run charPrIDRef="0">${o.first ?? ""}<hp:t>본문</hp:t></hp:run>${o.seg ?? seg(0)}</hp:p>${o.more ?? ""}</hs:sec>`
  const z = new JSZip()
  masters.forEach(([type, xml], k) => z.file(`Contents/masterpage${k}.xml`, `<hm:masterPage ${ns} xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" id="m${k}" type="${type}"><hp:subList>${xml}</hp:subList></hm:masterPage>`))
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return [...(await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.values()]
}
const border = (attrs: string): string => `<hp:pageBorderFill type="BOTH" borderFillIDRef="2" ${attrs}><hp:offset left="500" right="600" top="700" bottom="800"/></hp:pageBorderFill>`
const nextPage = `<hp:p paraPrIDRef="0" pageBreak="1"><hp:run charPrIDRef="0"><hp:t>둘째 쪽</hp:t></hp:run>${seg(0)}</hp:p>`
/** 빨간 선들이 두르는 상자 [왼, 위, 오른, 아래] */
function redBox(svg: string): number[] {
  const at = (l: string, k: string): number => Number(new RegExp(` ${k}="([-\\d.]+)"`).exec(l)![1]), ls = svg.match(/<line [^>]*stroke="#FF0000"[^>]*>/g) ?? []
  const vs = ls.filter(l => at(l, "x1") === at(l, "x2")).map(l => at(l, "x1")), hs = ls.filter(l => at(l, "y1") === at(l, "y2")).map(l => at(l, "y1"))
  return [Math.min(...vs), Math.min(...hs), Math.max(...vs), Math.max(...hs)]
}
/** 쪽 바탕색 상자 [왼, 위, 폭, 높이] */
const backs = (svg: string): number[][] => [...svg.matchAll(/<rect x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)" fill="#1C3D62"/g)].map(m => m.slice(1).map(Number))

describe("render: 쪽 테두리 자리", () => {
  it("textBorder=PAPER 는 본문 영역에서 오프셋만큼 바깥, CONTENT 는 용지 가장자리에서 그만큼 안쪽이다. 이름과 반대다(한컴 PDF 71문서 모두)", async () => {
    // PAPER: rhwp HWP5-nopassword 본문 85.04~524.24pt·오프셋 14.2 → 선 70.88·524.24, CONTENT: 3월 모의고사 오프셋 19.84·56.69 → 선 19.9·56.7
    assert.deepEqual(redBox((await pages({ border: border('textBorder="PAPER" headerInside="0" footerInside="0"') }))[0]), [15, 18, 376, 191])
    assert.deepEqual(redBox((await pages({ border: border('textBorder="CONTENT" headerInside="0" footerInside="0"') }))[0]), [5, 7, 394, 192])
  })
  it("머리말·꼬리말 포함이면 본문 기준 상자가 머리말·꼬리말 영역까지 넓어진다", async () => {
    assert.deepEqual(redBox((await pages({ border: border('textBorder="PAPER" headerInside="1" footerInside="1"') }))[0]), [15, 3, 376, 196])
    assert.deepEqual(redBox((await pages({ border: border('textBorder="CONTENT" headerInside="1" footerInside="1"') }))[0]), [5, 7, 394, 192])
  })
  it("맞쪽 문서의 짝수 쪽은 본문과 함께 옮긴다", async () => {
    const [odd, even] = await pages({ border: border('textBorder="PAPER"'), gutter: "LEFT_RIGHT", more: nextPage })
    assert.deepEqual([redBox(odd)[0], redBox(even)[0], redBox(even)[2]], [15, 25, 386])
  })
})

describe("render: 쪽 배경", () => {
  it("채울 영역은 테두리 자리와 따로다. 종이(PAPER)는 용지 전체다(rhwp NewYear_s_Day 그러데이션, Worldcup_FIFA2010_32 그림, numbering_caret 남색)", async () => {
    const area = async (a: string): Promise<number[][]> => backs((await pages({ border: border(`textBorder="PAPER" fillArea="${a}"`) }))[0])
    assert.deepEqual(await area("PAPER"), [[0, 0, 400, 200]])
    assert.deepEqual(await area("PAGE"), [[20, 25, 350, 158]])
    assert.deepEqual(await area("BORDER"), [[15, 18, 361, 173]])
    assert.deepEqual(await area("NONE"), [])
  })
  /** 용지 왼쪽 위에 떠 있는 한 칸 표. 칸 채움 fill: 2 는 #1C3D62, 3 은 #00AA00 */
  const tbl = (wrap: string, z: number, fill: number): string => `<hp:tbl rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" textWrap="${wrap}" zOrder="${z}"><hp:sz width="5000" height="2000"/><hp:pos treatAsChar="0" vertRelTo="PAPER" horzRelTo="PAPER" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="0" right="0" top="0" bottom="0"/>` +
    `<hp:tr><hp:tc borderFillIDRef="${fill}"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="2000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
  it("글 뒤로 보낸 개체는 쪽 배경 위에 있다", async () => {
    const [svg] = await pages({ border: border('textBorder="PAPER" fillArea="PAPER"'), first: tbl("BEHIND_TEXT", 1, 3) })
    const back = svg.indexOf('fill="#1C3D62"'), cell = svg.indexOf('fill="#00AA00"')
    assert.ok(back > 0 && cell > back, `${back} ${cell}`)
  })
  it("바탕쪽 개체도 본문처럼 글 뒤·글·글 앞 차례, 같은 층은 zOrder 차례로 그린다. 문서 차례로 그려 띠 그림이 제목 글상자를 덮었다(rhwp unmunsan_ch5 2쪽)", async () => {
    const order = async (...objs: string[]): Promise<string[]> => {
      const [svg] = await pages({ master: `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${objs.join("")}<hp:t>바탕글</hp:t></hp:run>${seg(0)}</hp:p>` })
      return [['fill="#1C3D62"', "남색"], ['fill="#00AA00"', "녹색"], [">바탕글<", "글"], [">본문<", "본문"]].map(([k, name]): [number, string] => [svg.indexOf(k), name]).sort((a, b) => a[0] - b[0]).map(e => e[1])
    }
    assert.deepEqual(await order(tbl("IN_FRONT_OF_TEXT", 60, 2), tbl("TOP_AND_BOTTOM", 2, 3)), ["글", "녹색", "남색", "본문"])
    assert.deepEqual(await order(tbl("IN_FRONT_OF_TEXT", 1, 2), tbl("BEHIND_TEXT", 5, 3)), ["녹색", "글", "남색", "본문"])
  })
})

describe("render: 단 구분선", () => {
  /** 단 폭 170pt·간격 10pt 라 구분선은 x 195 */
  const cols = (type = "SOLID"): string => `<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="1" sameGap="1000"><hp:colLine type="${type}" width="0.12 mm" color="#0000FF"/></hp:colPr></hp:ctrl>`
  const line = (v: number, inner = "", attrs = 'paraPrIDRef="0"'): string => `<hp:p ${attrs}><hp:run charPrIDRef="0">${inner}<hp:t>줄</hp:t></hp:run>${seg(v)}</hp:p>`
  /** 구분선마다 [x, 위, 아래] */
  const seps = (svg: string): number[][] => [...svg.matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="\1" y2="([-\d.]+)" stroke="#0000FF"/g)].map(m => m.slice(1).map(Number))
  it("미주만 이어지는 쪽에도 그 쪽 마지막 줄까지 긋는다(3-09월 교육 통합 2022 10~23쪽)", async () => {
    const note = `<hp:ctrl><hp:endNote number="1"><hp:subList>${Array.from({ length: 35 }, (_, k) => line(k * 1000)).join("")}</hp:subList></hp:endNote></hp:ctrl>`
    const pr = (above: number, below: number): string => `<hp:endNotePr><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="0" belowLine="${below}" aboveLine="${above}"/></hp:endNotePr>`
    assert.deepEqual((await pages({ first: cols() + note, border: pr(0, 0) })).map(seps), [[[195, 25, 175]], [[195, 25, 85]]])
    // 미주가 시작한 단은 미주 구분선 위·아래 간격을 한 번 더 센다(3-11월 실전 2024 위 20mm·아래 20mm: 마지막 줄 바닥 811.1 → 924.5, 아래 2mm: 818.45 → 824.3)
    assert.deepEqual((await pages({ first: cols() + note, border: pr(300, 500) })).map(seps), [[[195, 25, 191]], [[195, 25, 85]]])
  })
  it("위에 놓인 자리차지 개체가 첫 줄을 밀었으면 그 첫 줄부터, 문단 위 간격이면 단 위부터다(143E433F 87.86pt, SO-SUEOP 43쪽 106.8pt)", async () => {
    assert.deepEqual(seps((await pages({ first: cols(), seg: seg(283) }))[0]), [[195, 27.83, 37.83]])
    assert.deepEqual(seps((await pages({ first: cols(), seg: seg(200), para: 1 }))[0]), [[195, 25, 37]])
  })
  it("각주가 있는 쪽은 본문 바닥까지 긋는다(143E433F 756.13pt)", async () => {
    const note = `<hp:ctrl><hp:footNote number="1"><hp:subList>${line(0)}</hp:subList></hp:footNote></hp:ctrl>`
    assert.deepEqual(seps((await pages({ first: cols() + note }))[0]), [[195, 25, 183]])
  })
  it("구역 중간에서 시작한 다단 영역의 구분선은 그 영역이 놓인 쪽에만 긋는다(SO-SUEOP 43~46쪽 DASH)", async () => {
    const [one, two] = await pages({ first: '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>', more: line(200, cols("DASH"), 'paraPrIDRef="1" pageBreak="1"') + line(1200) })
    assert.deepEqual([seps(one), seps(two)], [[], [[195, 25, 47]]])
    assert.match(two, /stroke="#0000FF"[^>]*stroke-dasharray=/)
  })
  it("바탕쪽의 다단 구분선은 바탕쪽 글의 첫 줄부터 마지막 줄까지 쪽마다 긋는다(repro-equation-issue7593 시험지 99.17~972.0pt)", async () => {
    const got = await pages({ master: line(0, cols()) + line(14000), more: nextPage })
    assert.deepEqual(got.map(seps), [[[195, 25, 175]], [[195, 25, 175]]])
  })
})

describe("render: 쪽 번호와 홀짝 쪽", () => {
  const pageNum = (pos: string): string => `<hp:ctrl><hp:pageNum pos="${pos}" formatType="DIGIT" sideChar=""/></hp:ctrl>`
  const newNum = (n: number): string => `<hp:ctrl><hp:newNum num="${n}" numType="PAGE"/></hp:ctrl>`
  /** 글 하나의 왼끝(반올림) */
  const at = (svg: string, text: string): number => {
    const m = new RegExp(`<text x="([-\\d.]+)"[^>]*>${text}</text>`).exec(svg)
    assert.ok(m, `글 "${text}" 이 있다`)
    return Math.round(Number(m[1]))
  }
  // 본문은 20~370pt, 함초롬돋움 10pt 숫자 한 자가 5.5pt 다. 한 자리 번호가 오른쪽 끝이면 왼끝이 364.5, 세 자리면 353.4
  it("바깥쪽(OUTSIDE) 번호는 홀수 쪽 오른쪽·짝수 쪽 왼쪽, 안쪽(INSIDE)은 그 반대다(rhwp hwpspec 20·21쪽, fire_inspection_manual)", async () => {
    const [o1, o2] = await pages({ first: pageNum("OUTSIDE_BOTTOM"), more: nextPage })
    assert.deepEqual([at(o1, "1"), at(o2, "2")], [364, 20])
    const [i1, i2] = await pages({ first: pageNum("INSIDE_BOTTOM"), more: nextPage })
    assert.deepEqual([at(i1, "1"), at(i2, "2")], [20, 364])
  })
  it("바깥쪽 위(OUTSIDE_TOP)·안쪽 위(INSIDE_TOP) 번호는 다른 위쪽 자리와 같은 높이다. 아래쪽에 찍혔다", async () => {
    const y = async (pos: string): Promise<number> => Number(/<text x="[^"]*" y="([^"]*)"[^>]*>1<\/text>/.exec((await pages({ first: pageNum(pos) }))[0])![1])
    const top = await y("TOP_CENTER")
    assert.ok(top < 50 && await y("BOTTOM_CENTER") > 150, `용지 높이 200pt, 위쪽 번호 ${top}`)
    assert.deepEqual([await y("OUTSIDE_TOP"), await y("INSIDE_TOP"), await y("TOP_LEFT")], [top, top, top])
  })
  it("구역 시작 쪽 번호(startNum page)부터 센다. 새 번호 컨트롤이 있으면 그것이 이긴다(rhwp unmunsan_ch5 188쪽, b5-adjacent 5쪽, hwpctl_ParameterSetID 1쪽)", async () => {
    const [a, b] = await pages({ start: 188, first: pageNum("OUTSIDE_BOTTOM"), more: nextPage })
    assert.deepEqual([at(a, "188"), at(b, "189")], [20, 353])
    at((await pages({ start: 2, first: pageNum("BOTTOM_CENTER") + newNum(1) }))[0], "1")
  })
  it("맞쪽 여백은 찍는 쪽 번호의 홀짝을 따른다(rhwp 1490000-201900079 10쪽: 열째 쪽이지만 새 번호 1 이라 왼쪽 여백 96pt)", async () => {
    // 왼쪽 여백 20pt·오른쪽 여백 30pt. 옮긴 쪽은 본문이 이동 묶음 안에 있다
    const shifted = (svg: string): boolean => /<g transform="translate\(10 0\)">/.test(svg)
    const more = `<hp:p paraPrIDRef="0" pageBreak="1"><hp:run charPrIDRef="0">${newNum(1)}<hp:t>둘째 쪽</hp:t></hp:run>${seg(0)}</hp:p>` + nextPage
    assert.deepEqual((await pages({ gutter: "LEFT_RIGHT", more })).map(shifted), [false, false, true])
    assert.deepEqual((await pages({ gutter: "LEFT_RIGHT", start: 188, more: nextPage })).map(shifted), [true, false])
    // 쪽 번호도 본문과 함께 옮긴다
    assert.equal(at((await pages({ gutter: "LEFT_RIGHT", start: 188, first: pageNum("OUTSIDE_BOTTOM") }))[0], "188"), 30)
  })
  it("홀짝 바탕쪽도 찍는 쪽 번호로 고른다(rhwp unmunsan_ch5 1·2쪽: 188 이 짝수 바탕쪽)", async () => {
    const line = (t: string): string => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>${seg(0)}</hp:p>`
    const got = await pages({ start: 188, evenOdd: [line("짝수바탕"), line("홀수바탕")], more: nextPage })
    assert.deepEqual(got.map(s => [s.includes("짝수바탕"), s.includes("홀수바탕")]), [[true, false], [false, true]])
  })
})
