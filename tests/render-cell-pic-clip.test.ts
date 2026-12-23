/**
 * 칸을 넘는 그림: 칸 바깥 변에서 잘리고, 크기를 고정한 표(sz protect)는 칸 안쪽 아래 변에서도 잘린다. 글은 잘리지 않는다
 * (한컴 PDF: 156776114 4쪽 왼쪽 3.72pt, 156776047 13쪽 아래 2.88pt)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
const run = (inner: string): string => `<hp:run charPrIDRef="0">${inner}</hp:run>`
const p = (inner: string): string =>
  `<hp:p paraPrIDRef="0">${run(inner)}<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p>`
/** x: 가로 오프셋, attrs: hp:pos 속성(글자처럼 취급이면 자리는 줄이 정한다) */
const pos = (inline: boolean, x: number, flow = 1): string =>
  `<hp:pos treatAsChar="${inline ? 1 : 0}" flowWithText="${flow}" allowOverlap="1" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="${x >>> 0}"/><hp:outMargin/>`
const pic = (w: number, h: number, inline = true, x = 0, flow = 1): string =>
  `<hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="${w}" height="${h}"/>${pos(inline, x, flow)}<hc:img binaryItemIDRef="p"/></hp:pic>`
/** 칸 하나짜리 표. 칸 여백은 네 변 모두 500 */
const table = (w: number, h: number, inner: string, protect = 0, at = pos(true, 0)): string =>
  `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="${w}" height="${h}" protect="${protect}"/>${at}<hp:inMargin left="500" right="500" top="500" bottom="500"/>` +
  `<hp:tr><hp:tc hasMargin="0"><hp:subList vertAlign="TOP">${inner}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="${h}"/></hp:tc></hp:tr></hp:tbl>`

/** 그림마다 [상자, 보이는 상자]와 자르기 묶음 안에 든 글. 쪽 왼쪽 위가 (0, 0), 본문은 (10, 10)pt 에서 시작한다 */
async function draw(body: string): Promise<{ pics: { box: number[]; seen: number[] }[]; cutText: string[] }> {
  const z = new JSZip()
  const secPr = `<hp:secPr><hp:pagePr width="60000" height="80000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr>`
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${p(secPr + body)}</hs:sec>`); z.file("BinData/p.png", PNG)
  const svg = String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1))
  const n = (s: string, k: string): number => Number(new RegExp(` ${k}="([-\\d.]+)"`).exec(s)![1])
  const clips = new Map([...svg.matchAll(/<clipPath id="(cclip[^"]*)">(<rect [^>]*>)/g)].map(m => [m[1], m[2]] as const))
  const pics: { box: number[]; seen: number[] }[] = [], cutText: string[] = [], open: (string | undefined)[] = []
  for (const m of svg.slice(svg.indexOf("</defs>")).matchAll(/<g\b[^>]*>|<\/g>|<use [^>]*>|<text [^>]*>([^<]*)/g)) {
    if (m[0] === "</g>") { open.pop(); continue }
    if (m[0].startsWith("<g")) { open.push(clips.get(/url\(#(cclip[^)]*)\)/.exec(m[0])?.[1] ?? "")); continue }
    const cut = open.filter(c => c !== undefined)
    if (m[0].startsWith("<text")) { if (cut.length) cutText.push(m[1]); continue }
    const box = [n(m[0], "x"), n(m[0], "y"), n(m[0], "x") + n(m[0], "width"), n(m[0], "y") + n(m[0], "height")]
    pics.push({ box, seen: cut.reduce((b, c) => [Math.max(b[0], n(c!, "x")), Math.max(b[1], n(c!, "y")), Math.min(b[2], n(c!, "x") + n(c!, "width")), Math.min(b[3], n(c!, "y") + n(c!, "height"))], box) })
  }
  return { pics, cutText }
}
const seen = async (body: string): Promise<number[][]> => (await draw(body)).pics.map(q => q.seen)

describe("render: 칸을 넘는 그림", () => {
  it("글자처럼 취급하는 그림은 칸 오른쪽 바깥 변까지 보이고, 안쪽 여백만 넘으면 다 보인다", async () => {
    // 표는 가로 10~110, 칸 안은 15 부터
    assert.deepEqual((await seen(table(10000, 5000, p(pic(12000, 2000)))))[0].filter((_, i) => i % 2 === 0), [15, 110])
    const [fit] = (await draw(table(10000, 5000, p(pic(9400, 2000))))).pics
    assert.deepEqual(fit.seen, fit.box)
    assert.equal(fit.box[2], 109)
  })
  it("떠 있는 그림은 왼쪽도 잘리고, 쪽 영역 제한을 끈 그림은 안 잘린다", async () => {
    assert.deepEqual((await seen(table(10000, 5000, p(pic(12000, 2000, false, -900)))))[0].filter((_, i) => i % 2 === 0), [10, 110])
    assert.deepEqual((await seen(table(10000, 5000, p(pic(8000, 2000, false, -900)))))[0].filter((_, i) => i % 2 === 0), [10, 86])
    const [out] = (await draw(table(10000, 5000, p(pic(12000, 2000, false, -900, 0))))).pics
    assert.deepEqual(out.seen, out.box)
    // 글자처럼 취급하는 그림은 그 설정과 상관없이 잘린다(한컴 PDF 2장)
    assert.equal((await seen(table(10000, 5000, p(pic(12000, 2000, true, 0, 0)))))[0][2], 110)
  })
  it("같은 칸의 글은 자르지 않는다", async () => {
    const got = await draw(table(10000, 5000, p(`<hp:t>긴 글</hp:t>${pic(12000, 2000)}`)))
    assert.equal(got.pics[0].seen[2], 110)
    assert.deepEqual(got.cutText, [])
  })
  it("크기를 고정한 표는 칸 안쪽 아래 변에서도 자르고, 고정하지 않은 표는 세로로 자르지 않는다", async () => {
    const [fixed] = (await draw(table(10000, 5000, p(pic(8000, 6000, false)), 1))).pics, [free] = (await draw(table(10000, 5000, p(pic(8000, 6000, false)), 0))).pics
    const top = fixed.box[1]
    assert.deepEqual([fixed.box[3] - top, Math.round(fixed.seen[3] - top)], [60, 40])
    assert.deepEqual(free.seen, free.box)
    // 칸 안에 드는 그림은 그대로다
    const [fit] = (await draw(table(10000, 5000, p(pic(8000, 4000, false)), 1))).pics
    assert.deepEqual(fit.seen, fit.box)
  })
  it("칸 안 표의 그림은 바깥 칸에서도 잘리고, 칸을 벗어난 표의 그림은 제 칸에서만 잘린다", async () => {
    const inner = (flow: number): string => table(20000, 3000, p(pic(30000, 1000)), 0, pos(false, 0, flow))
    assert.equal((await seen(table(10000, 5000, p(inner(1)))))[0][2], 110)
    const [out] = await seen(table(10000, 5000, p(inner(0))))
    assert.ok(out[2] > 200, `제 칸 오른쪽까지 ${out[2]}`)
  })
  it("칸 안 글상자의 그림은 칸에서 자르지 않는다", async () => {
    const box = `<hp:rect textWrap="IN_FRONT_OF_TEXT"><hp:sz width="20000" height="3000"/>${pos(false, 0)}<hp:drawText lastWidth="20000"><hp:textMargin left="0" right="0" top="0" bottom="0"/><hp:subList>${p(pic(15000, 1000))}</hp:subList></hp:drawText><hc:pt0 x="0" y="0"/><hc:pt1 x="20000" y="0"/><hc:pt2 x="20000" y="3000"/><hc:pt3 x="0" y="3000"/></hp:rect>`
    const [q] = (await draw(table(10000, 5000, p(box)))).pics
    assert.deepEqual(q.seen, q.box)
    // 글상자 뒤 칸 그림은 다시 잘린다
    assert.equal((await seen(table(10000, 5000, p(box + pic(12000, 2000)))))[1][2], 110)
  })
  it("표 뒤 본문의 그림은 자르지 않는다", async () => {
    const [a, b] = (await draw(table(10000, 5000, p(pic(12000, 2000))) + pic(30000, 2000, false))).pics.sort((x, y) => (x.box[2] - x.box[0]) - (y.box[2] - y.box[0]))
    assert.equal(a.seen[2], 110)
    assert.deepEqual(b.seen, b.box)
  })
})
