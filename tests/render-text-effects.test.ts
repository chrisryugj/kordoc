/**
 * 글자 그림자(비연속·연속)·양각·음각·외곽선. 한컴 PDF 는 본문 글보다 먼저 같은 글을 옮긴 자리에 찍는다. 값은 코퍼스와 rhwp 표본의 한컴 PDF
 * (그림자 148문서·양각과 음각 35문서)에서 잰 자리 차이다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const LANGS = ["HANGUL", "LATIN", "HANJA", "JAPANESE", "OTHER", "SYMBOL", "USER"]
const all = (v: number): string => LANGS.map(l => `${l.toLowerCase()}="${v}"`).join(" ")
const shadow = (type: string, pct: number, color = "#C0C0C0"): string => `<hh:shadow type="${type}" color="${color}" offsetX="${pct}" offsetY="${pct}"/>`

/** 글자 모양 하나로 된 문단들의 쪽 SVG 와 경고 */
async function page(text: string, o: { face?: string; height?: number; extra?: string; attrs?: string; rel?: number; paras?: number }): Promise<{ svg: string; warnings: string[] }> {
  const head = `<hh:head ${ns}><hh:fontfaces>${LANGS.map(l => `<hh:fontface lang="${l}"><hh:font id="0" face="${o.face ?? "HY헤드라인M"}" type="TTF"/></hh:fontface>`).join("")}</hh:fontfaces>` +
    `<hh:charProperties><hh:charPr id="0" height="${o.height ?? 2000}" ${o.attrs ?? ""}><hh:fontRef ${all(0)}/><hh:ratio ${all(100)}/><hh:spacing ${all(0)}/><hh:relSz ${all(o.rel ?? 100)}/>${o.extra ?? ""}</hh:charPr></hh:charProperties>` +
    `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
  const para = (first: boolean): string => `<hp:p paraPrIDRef="0">${first ? `<hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="60000" height="80000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run>` : ""}` +
    `<hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="2000" textheight="2000" baseline="1700" spacing="600" horzpos="0" horzsize="58000"/></hp:linesegarray></hp:p>`
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", `<hs:sec ${ns}>${Array.from({ length: o.paras ?? 1 }, (_, i) => para(i === 0)).join("")}</hs:sec>`)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return { svg: [...r.pageSvgs.values()].join(""), warnings: r.scene.warnings }
}
interface Glyphs { x: number; y: number; fill: string; attrs: string }
/** 같은 글이 찍힌 차례대로의 자리와 색 */
const prints = (svg: string, text: string): Glyphs[] => [...svg.matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)].filter(m => m[2] === text).map(m => ({
  x: Number(/(?:^| )x="([-\d.]+)"/.exec(m[1])![1]), y: Number(/(?:^| )y="([-\d.]+)"/.exec(m[1])![1]), fill: /fill="([^"]+)"/.exec(m[1])?.[1] ?? "#000000", attrs: m[1],
}))
/** 본문 글(맨 끝)에서 잰 [가로, 세로, 색] */
const offsets = (g: Glyphs[]): Array<[number, number, string]> => { const m = g[g.length - 1]; return g.slice(0, -1).map(q => [Math.round((q.x - m.x) * 100) / 100, Math.round((q.y - m.y) * 100) / 100, q.fill]) }

describe("render: 글자 그림자", () => {
  it("비연속 그림자는 글자 크기의 offset %만큼 옮긴 같은 글을 먼저 찍는다(16pt 5%: 한컴 PDF 0.72~0.84pt)", async () => {
    const { svg } = await page("붙임", { height: 1600, attrs: `textColor="#FFFFFF"`, extra: shadow("DROP", 5) }), g = prints(svg, "붙임")
    assert.deepEqual(offsets(g), [[0.8, 0.8, "#C0C0C0"]])
    assert.equal(g[1].fill, "#FFFFFF")
    // 화면 읽기에는 본문 글만 남긴다
    assert.match(svg, /<g aria-hidden="true"><text [^>]*fill="#C0C0C0"/)
  })
  it("줄 높이가 큰 글꼴은 그만큼 멀다(함초롬바탕 22pt 10%: 3.48pt, 한컴 윤체 B 20pt 13%: 4.68pt)", async () => {
    const [[x]] = offsets(prints((await page("개요", { face: "함초롬바탕", height: 2200, extra: shadow("DROP", 10) })).svg, "개요"))
    assert.ok(Math.abs(x - 3.48) < 0.07, `${x}`)
    const wide = offsets(prints((await page("노선도", { face: "한컴 윤체 B", extra: shadow("CONTINUOUS", 13) })).svg, "노선도")), end = wide[wide.length - 1][0]
    assert.ok(Math.abs(end - 4.68) < 0.07, `${end}`)
  })
  it("상대 크기는 거리에 들지 않고 첨자 크기는 든다(HY헤드라인M 38pt·90% 8%: 3.0pt)", async () => {
    const far = (g: Glyphs[]): number => offsets(g)[0][0]
    assert.equal(far(prints((await page("계획", { height: 3800, rel: 90, extra: shadow("DROP", 8) })).svg, "계획")), 3.04)
    assert.equal(far(prints((await page("주", { height: 1000, extra: `<hh:supscript/>${shadow("DROP", 50)}` })).svg, "주")), 3.2)
  })
  it("연속 그림자는 본문 자리부터 끝까지 이어 찍는다. 한 칸이 0.36pt 를 넘지 않아 계단이 보이지 않는다(32pt 8%: 2.52pt)", async () => {
    const o = offsets(prints((await page("업무보고", { height: 3200, extra: shadow("CONTINUOUS", 8, "#CCCCCC") })).svg, "업무보고"))
    assert.deepEqual(o[o.length - 1], [2.56, 2.56, "#CCCCCC"])
    assert.equal(o.length, 8)
    o.forEach(([x], i) => assert.ok(x - (i ? o[i - 1][0] : 0) <= 0.361))
  })
  it("그림자 없음(NONE)과 모르는 종류는 본문 글만 찍는다", async () => {
    for (const t of ["NONE", "constructor"]) assert.equal(prints((await page("글", { extra: shadow(t, 10) })).svg, "글").length, 1)
  })
  it("연속 그림자로 채운 문서는 그림자 몫만 줄이고 본문은 모두 그린다", async () => {
    const text = "가나다라마바사아자차카타파하".repeat(2), { svg, warnings } = await page(text, { extra: shadow("CONTINUOUS", 100), paras: 1200 })
    assert.equal(prints(svg, text).filter(g => g.fill === "#000000").length, 1200)
    assert.ok(svg.length < 12e6, `${svg.length}`)
    assert.equal(warnings.filter(w => /그림자/.test(w)).length, 1)
  })
})

describe("render: 양각·음각·외곽선", () => {
  it("양각은 오른쪽 아래 회색·왼쪽 위 흰색을 먼저 찍는다. 거리는 크기의 2%(20pt: 0.36pt, 30pt: 0.6pt)", async () => {
    assert.deepEqual(offsets(prints((await page("계획", { extra: "<hh:emboss/>" })).svg, "계획")), [[0.4, 0.4, "#999999"], [-0.4, -0.4, "#FFFFFF"]])
  })
  it("음각은 그 반대다(rhwp basic/interview 1쪽 면접: 한컴 윤고딕 250 32pt, 1.2pt)", async () => {
    const o = offsets(prints((await page("면접", { face: "한컴 윤고딕 250", height: 3200, attrs: `textColor="#FF0000"`, extra: "<hh:engrave/>" })).svg, "면접"))
    assert.deepEqual(o.map(q => q[2]), ["#FFFFFF", "#999999"])
    assert.ok(Math.abs(o[0][0] - 1.2) < 0.03 && Math.abs(o[1][0] + 1.2) < 0.03, JSON.stringify(o))
  })
  it("외곽선 글자는 속이 비고 글자색 가는 선이다(rhwp SO-SUEOP 9쪽 아내)", async () => {
    const [g] = prints((await page("아내", { attrs: `textColor="#0000FF"`, extra: `<hh:outline type="SOLID"/>` })).svg, "아내")
    assert.match(g.attrs, /fill="none" stroke="#0000FF" stroke-width="0.12"/)
    assert.ok(!/stroke/.test(prints((await page("아내", { extra: `<hh:outline type="NONE"/>` })).svg, "아내")[0].attrs))
  })
})
