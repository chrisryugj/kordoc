/**
 * 머리말·꼬리말 영역. 값은 한컴 PDF 다: 용지 기준 개체는 rhwp pic-in-head-02 2쪽 머리말 그림·issue7333 aaaaaa 2쪽 꼬리말 로고·exam_math 6·7쪽 머리말 번호,
 * 목록 세로 정렬은 calendar_year·KTX·hwp3-sample19 등 꼬리말 13문서.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const HEAD = `<hh:head ${ns}><hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (v: number, x = 0): string => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="${x}" horzsize="${30000 - x}"/></hp:linesegarray>`
const run = (inner: string): string => `<hp:run charPrIDRef="0">${inner}</hp:run>`
const para = (inner: string, line = seg(0)): string => `<hp:p paraPrIDRef="0">${run(inner)}${line}</hp:p>`
/** 크기 4000×1000 인 사각형 */
const rect = (pos: string, wrap = "IN_FRONT_OF_TEXT", w = 4000, h = 1000): string => `<hp:rect textWrap="${wrap}"><hp:sz width="${w}" height="${h}"/><hp:pos treatAsChar="0" flowWithText="0" allowOverlap="1" ${pos}/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:lineShape color="#FF0000" width="100" style="SOLID"/><hp:pt0 x="0" y="0"/><hp:pt1 x="${w}" y="0"/><hp:pt2 x="${w}" y="${h}"/><hp:pt3 x="0" y="${h}"/></hp:rect>`

/** 용지 400×500pt. 왼 60·오른 40, 위 30, 머리말 50, 아래 20, 꼬리말 45 → 머리말 영역 (60, 30) 300×50, 꼬리말 영역 (60, 435) 300×45 */
async function page(kind: "header" | "footer" | "body", inner: string, align = "TOP", attrs = ""): Promise<string> {
  const z = new JSZip()
  const list = kind === "body" ? "" : `<hp:ctrl><hp:${kind} id="1" applyPageType="BOTH"><hp:subList vertAlign="${align}">${inner}</hp:subList></hp:${kind}></hp:ctrl>`
  z.file("Contents/header.xml", HEAD)
  z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0">${run(`<hp:secPr><hp:pagePr width="40000" height="50000"${attrs}><hp:margin header="5000" footer="4500" left="6000" right="4000" top="3000" bottom="2000"/></hp:pagePr></hp:secPr>${list}<hp:t>본문</hp:t>`)}${seg(0)}</hp:p>${kind === "body" ? inner : ""}</hs:sec>`)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1)!
}
/** 빨간 사각형의 왼쪽 위(pt) */
const box = (svg: string): [number, number] => {
  const el = /<(?:rect|path|polygon)[^>]*#FF0000[^>]*>/i.exec(svg)![0]
  const at = /translate\(([\d.-]+)[ ,]([\d.-]+)\)/.exec(el) ?? /\bx="([\d.-]+)" y="([\d.-]+)"/.exec(el) ?? /(?:points="|d="M)([\d.-]+)[ ,]([\d.-]+)/.exec(el)
  return [Number(at![1]), Number(at![2])]
}
const text = (svg: string, t: string): [number, number] => { const m = new RegExp(`<text x="([\\d.]+)" y="([\\d.]+)"[^>]*>${t}<`).exec(svg)!; return [Number(m[1]), Number(m[2])] }
const near = (a: number[], b: number[]): void => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 0.02, `${a} ≠ ${b}`))

describe("render: 머리말·꼬리말 안의 용지 기준 개체", () => {
  const LT = 'vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="700" horzOffset="300"'
  const RB = 'vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="BOTTOM" horzAlign="RIGHT" vertOffset="700" horzOffset="300"'
  it("용지가 아니라 머리말·꼬리말 영역에서 잰다", async () => {
    near(box(await page("header", para(rect(LT)))), [60 + 3, 30 + 7])
    near(box(await page("footer", para(rect(LT)))), [60 + 3, 435 + 7])
    near(box(await page("header", para(rect(RB)))), [360 - 3 - 40, 80 - 7 - 10])
    near(box(await page("footer", para(rect(RB)))), [360 - 3 - 40, 480 - 7 - 10])
    near(box(await page("footer", para(rect('vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="CENTER" horzAlign="CENTER" vertOffset="0" horzOffset="0"')))), [60 + 130, 435 + 17.5])
  })
  it("본문에서는 용지다", async () => {
    near(box(await page("body", para(rect(LT), seg(1600)))), [3, 7])
    near(box(await page("body", para(rect(RB), seg(1600)))), [400 - 3 - 40, 500 - 7 - 10])
  })
  it("줄을 다시 짤 때도 그 영역에서 잰 자리만큼 글을 민다", async () => {
    // 왼쪽 300 에 놓인 폭 4000 어울림 사각형 옆: 글은 4300 부터(용지에서 재면 영역 왼쪽 밖이라 글이 밀리지 않는다)
    const svg = await page("footer", para(rect('vertRelTo="PARA" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="300"', "SQUARE", 4000, 3000) + "<hp:t>옆글</hp:t>", ""))
    near(text(svg, "옆글"), [60 + 43, 435 + 8.5])
  })
})

describe("render: 머리말·꼬리말 목록의 세로 정렬", () => {
  const two = para("<hp:t>첫줄</hp:t>") + para("<hp:t>끝줄</hp:t>", seg(1600))
  it("아래 정렬은 영역 높이에서 내용 높이를 뺀 만큼, 가운데 정렬은 그 절반을 내린다", async () => {
    // 내용 높이 = 마지막 줄 위 1600 + 줄 높이 1000(줄 간격은 빼고) = 26pt. 꼬리말 45 − 26 = 19, 머리말 50 − 26 = 24
    near(text(await page("footer", two), "첫줄"), [60, 435 + 8.5])
    near(text(await page("footer", two, "BOTTOM"), "첫줄"), [60, 435 + 19 + 8.5])
    near(text(await page("footer", two, "CENTER"), "첫줄"), [60, 435 + 9.5 + 8.5])
    near(text(await page("header", two, "BOTTOM"), "첫줄"), [60, 30 + 24 + 8.5])
  })
  it("용지 기준 개체도 목록과 같이 내려가고, 내용 높이에는 들지 않는다", async () => {
    const pos = 'vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="2000" horzOffset="0"'
    const svg = await page("footer", para(`${rect(pos, "IN_FRONT_OF_TEXT", 4000, 2500)}<hp:t>한줄</hp:t>`), "BOTTOM")
    near(text(svg, "한줄"), [60, 435 + 35 + 8.5])
    near(box(svg), [60, 435 + 35 + 20])
  })
  it("문단에 걸린 어울림 개체의 바닥이 줄보다 아래면 그 바닥까지가 내용이다", async () => {
    const pos = 'vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="500" horzOffset="0"'
    const svg = await page("footer", para(`${rect(pos.replace("PARA", "PARA"), "SQUARE", 4000, 3000).replace('flowWithText="0"', 'flowWithText="1"')}<hp:t>한줄</hp:t>`, seg(0, 4000)), "BOTTOM")
    near(text(svg, "한줄"), [100, 435 + 45 - 35 + 8.5])
  })
  it("내용이 영역보다 크면 옮기지 않는다", async () => {
    near(text(await page("footer", para("<hp:t>첫줄</hp:t>") + para("<hp:t>끝줄</hp:t>", seg(4000)), "BOTTOM"), "첫줄"), [60, 435 + 8.5])
  })
})
