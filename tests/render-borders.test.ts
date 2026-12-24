/**
 * 쪽 그림의 표 테두리·대각선·표 영역(hp:cellzone)과 채움(면색·무늬·그러데이션·그림), 그림 효과.
 * 값은 한컴 PDF 의 선·색을 잰 것이다(각 시험에 근거 문서)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import sharp from "sharp"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { boxFillSvg, type PaintHost } from "../src/render/fill-paint.js"
import { rasterizePageSvg } from "../src/render/rasterize.js"
import { EdgeLines, lineSvg } from "../src/render/line-style.js"
import { fillBrushXml } from "../src/hwp5/to-hwpx/header.js"
import { Cur } from "../src/hwp5/to-hwpx/util.js"
import { budget } from "./time-budget.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:opf="http://www.idpf.org/2007/opf/"'
/** 네 변(왼·오른·위·아래)은 "종류 굵기 색", 없으면 NONE */
interface Fill { l?: string; r?: string; t?: string; b?: string; brush?: string; diag?: string; back?: string; slash?: string; center?: string }
const side = (k: string, v = "NONE 0.1 #000000"): string => { const [type, w, color] = v.split(" "); return `<hh:${k} type="${type}" width="${w} mm" color="${color}"/>` }
const bfXml = (id: number, f: Fill): string => `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="${f.center ?? "NONE"}">${f.slash ?? '<hh:slash type="NONE" Crooked="0" isCounter="0"/>'}${f.back ?? '<hh:backSlash type="NONE" Crooked="0" isCounter="0"/>'}` +
  side("leftBorder", f.l) + side("rightBorder", f.r) + side("topBorder", f.t) + side("bottomBorder", f.b) + (f.diag ? side("diagonal", f.diag) : "") + (f.brush ? `<hc:fillBrush>${f.brush}</hc:fillBrush>` : "") + `</hh:borderFill>`
const all = (v: string): Fill => ({ l: v, r: v, t: v, b: v })

/** 칸마다 서식 번호를 적은 표. 칸은 50 × 20pt, 표 왼쪽 위는 (10, 10)pt */
interface TableOpts { zones?: string; own?: number; head?: string }
const table = (rows: number[][], o: TableOpts = {}): string => {
  const w = rows[0].length * 5000, h = rows.length * 2000
  return `<hp:tbl rowCnt="${rows.length}" colCnt="${rows[0].length}" cellSpacing="0" borderFillIDRef="${o.own ?? 1}"><hp:sz width="${w}" height="${h}"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="0" right="0" top="0" bottom="0"/>` +
    (o.zones ? `<hp:cellzoneList>${o.zones}</hp:cellzoneList>` : "") +
    rows.map((r, ra) => `<hp:tr>${r.map((id, ca) => `<hp:tc borderFillIDRef="${id}"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="${ca}" rowAddr="${ra}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="2000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`).join("")}</hp:tr>`).join("") + `</hp:tbl>`
}
const zone = (r0: number, c0: number, r1: number, c1: number, id: number): string => `<hp:cellzone startRowAddr="${r0}" startColAddr="${c0}" endRowAddr="${r1}" endColAddr="${c1}" borderFillIDRef="${id}"/>`

interface PageOpts { fills?: Fill[]; images?: Record<string, Uint8Array>; page?: string }
/** 본문 한 문단짜리 쪽의 SVG. 서식 1 은 빈 서식, fills 는 2 부터 */
async function page(body: string, o: PageOpts = {}): Promise<string> {
  const head = `<hh:head ${ns}><hh:borderFills>${bfXml(1, {})}${(o.fills ?? []).map((f, k) => bfXml(k + 2, f)).join("")}</hh:borderFills>` +
    `<hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
  const lineH = Number(/<hp:sz width="\d+" height="(\d+)"/.exec(body)![1])
  const seg = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="${lineH}" textheight="${lineH}" baseline="${lineH * 0.85}" spacing="0" horzpos="0" horzsize="38000"/></hp:linesegarray>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr>${o.page ?? ""}</hp:secPr></hp:run><hp:run charPrIDRef="0">${body}</hp:run>${seg}</hp:p></hs:sec>`
  const z = new JSZip(), ids = Object.keys(o.images ?? {})
  for (const id of ids) z.file(`BinData/${id}.bmp`, o.images![id])
  z.file("Contents/content.hpf", `<opf:package ${ns}><opf:manifest>${ids.map(id => `<opf:item id="${id}" href="BinData/${id}.bmp" media-type="image/bmp" isEmbeded="1"/>`).join("")}</opf:manifest></opf:package>`)
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? ""
}
/** 24비트 단색 BMP */
function bmp(w: number, h: number): Uint8Array {
  const row = Math.ceil(w * 3 / 4) * 4, b = Buffer.alloc(54 + row * h, 0x80)
  b.fill(0, 0, 54); b.write("BM", 0, "latin1"); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14)
  b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28)
  return new Uint8Array(b)
}
interface L { x1: number; y1: number; x2: number; y2: number; w: number; color: string; dash?: string }
const linesOf = (svg: string): L[] => [...svg.matchAll(/<line ([^>]*)\/>/g)].map(m => {
  const a = (k: string): string => new RegExp(`(?:^| )${k}="([^"]*)"`).exec(m[1])?.[1] ?? ""
  return { x1: +a("x1"), y1: +a("y1"), x2: +a("x2"), y2: +a("y2"), w: +a("stroke-width"), color: a("stroke"), ...(a("stroke-dasharray") ? { dash: a("stroke-dasharray") } : {}) }
})
const near = (a: number, b: number, tol = 0.02): void => assert.ok(Math.abs(a - b) <= tol, `${a} ≈ ${b}`)
const mm = (v: number): number => v * 72 / 25.4

describe("render: 테두리 선 종류", () => {
  it("이중선 0.5mm 는 굵기의 1/4 인 선 둘을 0.75배 띄워 긋는다. 종전엔 굵은 한 줄이었다(156775717 21쪽)", async () => {
    const ls = linesOf(await page(table([[2]]), { fills: [{ t: "DOUBLE_SLIM 0.5 #112233" }] }))
    assert.deepEqual(ls.map(l => [l.w, l.color]), [[0.35, "#112233"], [0.35, "#112233"]])
    near(ls[0].y1, 10 - mm(0.5) * 0.375); near(ls[1].y1, 10 + mm(0.5) * 0.375)
  })
  it("SLIM_THICK 은 위·왼쪽이 가는 선, THICK_SLIM 은 굵은 선, 세 줄 선은 가운데가 굵다", () => {
    const w = (type: string): number[] => linesOf(lineSvg(0, 0, 1000, 0, { type, widthPt: 4, color: "#000" })).map(l => l.w)
    assert.deepEqual(w("SLIM_THICK"), [1, 2])
    assert.deepEqual(w("THICK_SLIM"), [2, 1])
    assert.deepEqual(w("SLIM_THICK_SLIM"), [0.62, 1.54, 0.62])
  })
  it("DASH 는 짧고 DOT 이 길다. 조각은 dasharray 로만 적어 긴 선도 글이 늘지 않는다", () => {
    const d = (type: string, len = 1000): string | undefined => linesOf(lineSvg(0, 0, len, 0, { type, widthPt: 1, color: "#000" }))[0].dash
    assert.equal(d("DASH"), "1.42,2.13"); assert.equal(d("DOT"), "7.09,4.25"); assert.equal(d("LONG_DASH"), "14.17,4.25")
    assert.equal(d("DASH_DOT"), "14.17,4.25,1.42,4.25"); assert.equal(d("CIRCLE"), "0,2"); assert.equal(d("SOLID"), undefined)
    assert.ok(lineSvg(0, 0, 1e9, 0, { type: "DASH", widthPt: 0.01, color: "#000" }).length < 200)
    assert.ok(lineSvg(0, 0, 1e9, 0, { type: "WAVE", widthPt: 0.01, color: "#000" }).length < 200_000)
  })
})

describe("render: 표 테두리 선 합치기와 모서리", () => {
  it("같은 모양 선은 한 줄로 합쳐, 2 × 2 표가 세로 셋·가로 셋", async () => {
    const ls = linesOf(await page(table([[2, 2], [2, 2]]), { fills: [all("SOLID 0.4 #000000")] }))
    assert.equal(ls.length, 6)
    assert.deepEqual(ls.map(l => l.x1 === l.x2), [true, true, true, false, false, false])
    // 가로 실선은 세로선 굵기의 절반만큼 더 나가고 세로 실선은 가로선 가운데에서 끝난다(짝 979자리)
    near(ls[3].x1, 10 - mm(0.4) / 2); near(ls[3].x2, 110 + mm(0.4) / 2); near(ls[0].y1, 10); near(ls[0].y2, 50)
  })
  it("이웃 칸이 서로 다른 선이면 둘 다 긋고 아래·오른 칸 선이 위에 온다", async () => {
    const ls = linesOf(await page(table([[2], [3]]), { fills: [{ b: "SOLID 1.0 #FF0000" }, { t: "SOLID 0.12 #0000FF" }] }))
    assert.deepEqual(ls.map(l => [l.y1, l.color]), [[30, "#FF0000"], [30, "#0000FF"]])
  })
  it("여러 줄 선에 닿는 실선은 그 가장자리에서 멈춘다(rhwp hwpx-h-03 3·4쪽)", async () => {
    const W = mm(1), ls = linesOf(await page(table([[2, 2]]), { fills: [{ t: "DOUBLE_SLIM 1.0 #000000", l: "SOLID 0.12 #000000", r: "SOLID 0.12 #000000" }] }))
    const v = ls.filter(l => l.x1 === l.x2)
    assert.equal(v.length, 3)
    for (const l of v) near(l.y1, 10 + W / 2)
  })
  it("이중선끼리 만나는 모서리는 바깥 줄은 바깥 줄, 안쪽 줄은 안쪽 줄에 닿는다(licbyl 17597043)", async () => {
    const W = mm(1), ls = linesOf(await page(table([[2]]), { fills: [all("DOUBLE_SLIM 1.0 #000000")] })), top = ls.filter(l => l.y1 === l.y2 && l.y1 < 20).sort((a, b) => a.y1 - b.y1)
    assert.equal(ls.length, 8)
    near(top[0].x1, 10 - W / 2); near(top[0].x2, 60 + W / 2)
    near(top[1].x1, 10 + W / 4); near(top[1].x2, 60 - W / 4)
  })
  it("옆 변에 선이 없어도(NONE) 그 변 굵기의 절반만큼 가로선이 나간다(rhwp 113424 5쪽 1.5mm)", async () => {
    const [top] = linesOf(await page(table([[2]]), { fills: [{ l: "NONE 1.5 #000000", r: "NONE 1.5 #000000", t: "SOLID 3.0 #0080C0" }] }))
    near(top.x1, 10 - mm(1.5) / 2); near(top.x2, 60 + mm(1.5) / 2)
    const [wide] = linesOf(await page(table([[2]]), { fills: [{ l: "NONE 1.5 #000000", r: "NONE 1.5 #000000", t: "DOUBLE_SLIM 1.0 #0080C0" }] }))
    near(wide.x1, 10 - mm(1.5) / 2)
  })
  it("위아래 칸이 같은 선을 주는 경계의 왼 끝은 위 칸의 변, 오른 끝은 굵은 변을 따른다(156775819 4쪽)", async () => {
    const side2 = (w: number): Fill => ({ l: `NONE ${w} #000000`, r: `NONE ${w} #000000` }), line = "SOLID 0.3 #000000"
    const [thinUp] = linesOf(await page(table([[2], [3]]), { fills: [{ ...side2(0.1), b: line }, { ...side2(0.7), t: line }] }))
    near(thinUp.x1, 10 - mm(0.1) / 2); near(thinUp.x2, 60 + mm(0.7) / 2)
    const [thickUp] = linesOf(await page(table([[2], [3]]), { fills: [{ ...side2(0.7), b: line }, { ...side2(0.1), t: line }] }))
    near(thickUp.x1, 10 - mm(0.7) / 2); near(thickUp.x2, 60 + mm(0.7) / 2)
  })
  it("선이 많은 표도 선마다 온 표를 훑지 않는다", () => {
    const lines = new EdgeLines(), e = { type: "SOLID", widthPt: 0.3, color: "#000" }, e2 = { ...e, type: "DOUBLE_SLIM" }
    for (let r = 0; r < 300; r++) for (let c = 0; c < 300; c++) { lines.add(c * 100, r * 100, c * 100 + 100, r * 100, (r + c) % 2 ? e : e2); lines.add(c * 100, r * 100, c * 100, r * 100 + 100, e) }
    const t0 = performance.now()
    let n = 0
    for (const s of lines.lines()) if (s) n++
    assert.ok(n > 40_000)
    assert.ok(performance.now() - t0 < budget(6000))
  })
})

describe("render: 대각선과 가운데선", () => {
  const diag = "SOLID 0.12 #0000FF", on = 'Crooked="0" isCounter="0"/>'
  it("backSlash 는 \\, slash 는 / 로 긋는다. 대각선 정의(hh:diagonal)가 없으면 긋지 않는다", async () => {
    const back = { back: `<hh:backSlash type="CENTER" ${on}` }, slash = { slash: `<hh:slash type="CENTER" ${on}` }
    const one = async (f: Fill): Promise<number[][]> => linesOf(await page(table([[2]]), { fills: [f] })).map(l => [l.x1, l.y1, l.x2, l.y2])
    assert.deepEqual(await one({ ...back, diag }), [[10, 10, 60, 30]])
    assert.deepEqual(await one({ ...slash, diag }), [[60, 10, 10, 30]])
    assert.deepEqual(await one(back), [])
    assert.deepEqual(await one({ ...back, diag: "NONE 0.12 #000000" }), [])
  })
  it("꺾은 대각선은 가운데 높이의 40%~60% 를 지난다(rhwp 대각선샘플)", async () => {
    // 꺾임은 slash 쪽 속성에 적힌다
    const ls = linesOf(await page(table([[2]]), { fills: [{ diag, back: `<hh:backSlash type="CENTER" ${on}`, slash: '<hh:slash type="NONE" Crooked="1" isCounter="0"/>' }] }))
    assert.deepEqual(ls.map(l => [l.x1, l.y1, l.x2, l.y2]), [[10, 10, 30, 20], [30, 20, 40, 20], [40, 20, 60, 30]])
  })
  it("가운데선은 centerLine 이 있을 때 slash 의 비트대로 가로(1)·세로(2)를 긋는다", async () => {
    const at = async (bits: number): Promise<number[][]> => linesOf(await page(table([[2]]), { fills: [{ diag, center: "CROSS", slash: `<hh:slash type="NONE" Crooked="${bits}" isCounter="0"/>` }] })).map(l => [l.x1, l.y1, l.x2, l.y2])
    assert.deepEqual(await at(1), [[10, 20, 60, 20]]); assert.deepEqual(await at(2), [[35, 10, 35, 30]]); assert.equal((await at(3)).length, 2)
  })
})

describe("render: 표 영역(hp:cellzone)", () => {
  const fills: Fill[] = [{ ...all("SOLID 0.12 #000000") }, { ...all("SOLID 0.7 #FF0000"), brush: '<hc:winBrush faceColor="#FFEE00" hatchColor="#000000" alpha="0"/>' }, { brush: '<hc:winBrush faceColor="#00EEFF" hatchColor="#000000" alpha="0"/>' }]
  it("영역 배경은 칸 배경 아래, 영역 테두리는 둘레에만 칸 선 다음에 그린다", async () => {
    const svg = await page(table([[2, 2, 2], [2, 4, 2], [2, 2, 2]], { zones: zone(0, 0, 1, 1, 3) }), { fills })
    const rects = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" fill="(#\w+)"/g)].map(m => m.slice(1))
    assert.deepEqual(rects.slice(-2), [["10", "10", "100", "40", "#FFEE00"], ["60", "30", "50", "20", "#00EEFF"]])
    const ls = linesOf(svg), red = ls.filter(l => l.color === "#FF0000")
    assert.equal(red.length, 4)
    assert.ok(ls.slice(-4).every(l => l.color === "#FF0000"))
    assert.deepEqual(red.map(l => [Math.round(l.x1), l.y1, Math.round(l.x2), l.y2]), [[10, 10, 10, 50], [110, 10, 110, 50], [9, 10, 111, 10], [9, 50, 111, 50]])
  })
  it("영역 수를 부풀린 표도 정해진 만큼만 훑는다", async () => {
    const t0 = performance.now()
    await page(table(Array.from({ length: 40 }, () => new Array(40).fill(2)), { zones: zone(0, 0, 39, 39, 3).repeat(60_000) }), { fills })
    assert.ok(performance.now() - t0 < budget(20_000))
  })
})

describe("render: 면 채움", () => {
  it("표 자체 서식은 면만 칠하고 선은 긋지 않는다(licbyl 18194893 8쪽)", async () => {
    const svg = await page(table([[1, 1]], { own: 2 }), { fills: [{ ...all("SOLID 0.4 #000000"), brush: '<hc:winBrush faceColor="#E5E5E5" alpha="0"/>' }] })
    assert.match(svg, /<rect x="10" y="10" width="100" height="20" fill="#E5E5E5"/)
    assert.equal(linesOf(svg).length, 0)
  })
  it("맞닿은 같은 색 칸 사이에 옅은 줄이 없고, 색이 바뀌는 자리는 반 화소 안에서 한 번에 바뀐다(편람 249쪽)", async () => {
    const color = (c: string): Fill => ({ brush: `<hc:winBrush faceColor="${c}" alpha="0"/>` })
    // 칸은 50 × 20pt 이고 (10, 10)pt 에서 시작한다. 셋째 열만 색이 다르다
    const svg = await page(table([[2, 2, 3], [2, 2, 3], [2, 2, 3]]), { fills: [color("#808080"), color("#202020")] })
    for (const maxWidthPx of [530, 799, 1071]) {
      const { data: png, scale } = await rasterizePageSvg(svg, 400, 200, { maxWidthPx })
      const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true }), bad: string[] = []
      for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
        const cx = (x + 0.5) / scale, cy = (y + 0.5) / scale, near = [10, 110, 160].some(v => Math.abs(cx - v) < 0.02) || [10, 70].some(v => Math.abs(cy - v) < 0.02)
        if (near || cx < 10 || cx > 160 || cy < 10 || cy > 70) continue
        const got = data[(y * info.width + x) * info.channels], want = cx < 110 ? 0x80 : 0x20
        if (got !== want) bad.push(`(${cx.toFixed(1)}, ${cy.toFixed(1)}) ${got}`)
      }
      assert.equal(bad.length, 0, `폭 ${maxWidthPx}: ${bad.length}화소, ${bad.slice(0, 4).join(" ")}`)
    }
  })
  it("무늬·그러데이션·바둑판 그림 배경도 화소에 맞추고, 가로나 세로가 3pt 보다 작은 띠는 굵기가 달라 보이지 않게 그대로 둔다", async () => {
    const crisp = (svg: string): boolean[] => (svg.match(/<rect [^>]*fill="(?:#808080|url\(#paint\d+\))"[^>]*>/g) ?? []).map(r => r.includes(' shape-rendering="crispEdges"'))
    const fills = [{ brush: '<hc:winBrush faceColor="#808080" hatchColor="#FF0000" hatchStyle="SLASH" alpha="0"/>' }, grad('type="LINEAR" angle="0" centerX="50" centerY="50" step="2" stepCenter="50" alpha="0"'),
      { brush: '<hc:imgBrush mode="TILE"><hc:img binaryItemIDRef="p" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush>' }]
    assert.deepEqual(crisp(await page(table([[2, 3, 4]]), { fills, images: { p: bmp(20, 8) } })), [true, true, true, true])
    const strip = (w: number, h: number): string => boxFillSvg({ fill: "#808080" }, { x: 0, y: 0, w, h }, {} as PaintHost)
    assert.deepEqual([strip(5000, 300), strip(5000, 283), strip(288, 5000)].flatMap(crisp), [true, false, false])
  })
  it("투명도(alpha)는 불투명도로 적고, 다 투명하면 칠하지 않는다", async () => {
    const at = async (a: number): Promise<string> => page(table([[2]]), { fills: [{ brush: `<hc:winBrush faceColor="#123456" alpha="${a}"/>` }] })
    assert.match(await at(128), /fill="#123456" fill-opacity="0.498"/)
    assert.ok(!(await at(255)).includes("#123456"))
  })
  it("무늬 이름은 모양과 거꾸로다: SLASH 가 \\, BACK_SLASH 가 /(rhwp issue8978)", async () => {
    const d = async (h: string): Promise<string> => /<pattern [^>]*><path [^>]*d="([^"]*)"/.exec(await page(table([[2]]), { fills: [{ brush: `<hc:winBrush faceColor="none" hatchColor="#FF0000" hatchStyle="${h}" alpha="0"/>` }] }))![1]
    assert.match(await d("SLASH"), /^M3-1L9 5/); assert.match(await d("BACK_SLASH"), /^M9-1L-1 9/)
  })
  it("HWP 무늬 값 2 는 SLASH, 3 은 BACK_SLASH, 6 이상은 무늬가 없다", () => {
    const style = (v: number): string | undefined => { const b = Buffer.alloc(24); b.writeUInt32LE(1, 0); b.writeInt32LE(v, 12); return /hatchStyle="(\w+)"/.exec(fillBrushXml(new Cur(b), () => ""))?.[1] }
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6, -1].map(style), ["HORIZONTAL", "VERTICAL", "SLASH", "BACK_SLASH", "CROSS", "CROSS_DIAGONAL", undefined, undefined])
  })
  const grad = (a: string, colors = '<hc:color value="#FF0000"/><hc:color value="#0000FF"/>'): Fill => ({ brush: `<hc:gradation ${a}>${colors}</hc:gradation>` })
  it("선형 그러데이션: 중심이 첫 색, 양 끝이 끝 색이고 step 띠로 끊긴다", async () => {
    const svg = await page(table([[2]]), { fills: [grad('type="LINEAR" angle="0" centerX="50" centerY="50" step="2" colorNum="2" stepCenter="50" alpha="0"')] })
    const g = /<linearGradient [^>]*x1="([\d.-]+)" y1="([\d.-]+)" x2="([\d.-]+)" y2="([\d.-]+)">(.*?)<\/linearGradient>/.exec(svg)!
    assert.deepEqual(g.slice(1, 5).map(Number), [25, 20, 25, 0])
    assert.deepEqual([...g[5].matchAll(/offset="([\d.]+)" stop-color="(#\w+)"/g)].map(m => `${m[1]} ${m[2]}`), ["0 #0000FF", "0.25 #0000FF", "0.25 #FF0000", "0.5 #FF0000", "0.5 #FF0000", "0.75 #FF0000", "0.75 #0000FF", "1 #0000FF"])
  })
  it("원형 그러데이션 반지름은 가장 먼 꼭짓점까지, 색 수를 부풀려도 64개만 쓴다", async () => {
    const svg = await page(table([[2]]), { fills: [grad('type="RADIAL" angle="0" centerX="0" centerY="0" step="255" colorNum="5000" stepCenter="50" alpha="0"', '<hc:color value="#FF0000"/>'.repeat(5000))] })
    near(Number(/<radialGradient [^>]* r="([\d.]+)"/.exec(svg)![1]), Math.hypot(50, 20))
    assert.ok([...svg.matchAll(/<stop /g)].length <= 64)
  })
  it("같은 채움을 쓰는 칸이 많아도 정의는 하나다", async () => {
    const svg = await page(table([[2, 2, 2], [2, 2, 2]]), { fills: [grad('type="LINEAR" angle="90" centerX="50" centerY="50" step="255" stepCenter="50" alpha="0"')] })
    assert.equal([...svg.matchAll(/<linearGradient /g)].length, 1)
    assert.equal([...svg.matchAll(/fill="url\(#paint\d+\)"/g)].length, 6)
  })
})

describe("render: 그림 채움과 그림 효과", () => {
  const img = (mode: string, look = 'bright="0" contrast="0" effect="REAL_PIC" alpha="0"'): Fill => ({ brush: `<hc:imgBrush mode="${mode}"><hc:img binaryItemIDRef="p" ${look}/></hc:imgBrush>` })
  const use = (svg: string): number[] => /<use href="#bin\d+" x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)"/.exec(svg)!.slice(1).map(Number)
  it("비율 유지(ZOOM)는 배율을 1% 단위로 올려 가운데에, 맞춤(TOTAL)은 상자에 늘인다", async () => {
    const images = { p: bmp(100, 100) } // 75 × 75pt → 높이 20pt 에 26.7% → 27%
    assert.deepEqual(use(await page(table([[2]]), { fills: [img("ZOOM")], images })), [24.88, 10, 20.25, 20.25])
    assert.deepEqual(use(await page(table([[2]]), { fills: [img("TOTAL")], images })), [10, 10, 50, 20])
  })
  it("가운데 놓는 그림은 제 크기, 상자보다 큰 방향만 준다", async () => {
    assert.deepEqual(use(await page(table([[2]]), { fills: [img("CENTER")], images: { p: bmp(20, 8) } })), [27.5, 17, 15, 6])
    assert.deepEqual(use(await page(table([[2]]), { fills: [img("LEFT_TOP")], images: { p: bmp(200, 8) } })), [10, 10, 50, 6])
  })
  it("바둑판은 제 크기 그림 하나를 무늬 한 칸으로 되풀이한다. 무늬 속 좌표는 무늬 칸이 원점이다(편람 255쪽)", async () => {
    const svg = await page(table([[2]]), { fills: [img("TILE")], images: { p: bmp(20, 8) } })
    assert.match(svg, /<pattern id="paint\d+" patternUnits="userSpaceOnUse" x="10" y="10" width="15" height="6"><use href="#bin\d+" x="0" y="0" width="15" height="6"\/><\/pattern>/)
    assert.match(svg, /<rect x="10" y="10" width="50" height="20" fill="url\(#paint\d+\)"/)
  })
  it("밝기·명암은 색 행렬로, 회색조는 밝기값으로 건다(rhwp 143E433F503322BD33: 원본 0 이 197, 98 이 245)", async () => {
    const m = async (look: string): Promise<number[]> => (/feColorMatrix type="matrix" values="([^"]*)"/.exec(await page(table([[2]]), { fills: [img("TOTAL", look)], images: { p: bmp(4, 4) } }))?.[1] ?? "").split(" ").slice(0, 5).map(Number)
    const [r, , , , off] = await m('bright="70" contrast="-50" effect="REAL_PIC" alpha="0"')
    near((r * 0 + off) * 255, 197, 1); near((r * 98 / 255 + off) * 255, 245, 2)
    assert.deepEqual(await m('bright="10" contrast="0" effect="REAL_PIC" alpha="0"'), [1, 0, 0, 0, 0.1])
    assert.deepEqual(await m('bright="0" contrast="0" effect="GRAY_SCALE" alpha="0"'), [0.299, 0.587, 0.114, 0, 0])
  })
  it("그림 개체의 투명도·흑백도 그린다. 효과가 없으면 감싸지 않는다(rhwp pr-149)", async () => {
    const pic = (look: string): string => `<hp:pic><hp:sz width="4000" height="2000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="p" ${look}/></hp:pic>`
    const at = async (look: string): Promise<string> => page(pic(look), { images: { p: bmp(4, 4) } })
    assert.match(await at('bright="0" contrast="0" effect="REAL_PIC" alpha="127"'), /<g opacity="0.502">\s*<use href="#bin/)
    assert.match(await at('bright="0" contrast="0" effect="BLACK_WHITE" alpha="0"'), /<feFuncR type="discrete" tableValues="0 1"\/>/)
    assert.ok(!(await at('bright="0" contrast="0" effect="REAL_PIC" alpha="0"')).includes("filter"))
  })

  /** (10, 10)pt 에 놓인 40 × 20pt 그림 */
  const pic = (inner: string): Promise<string> => page(`<hp:pic><hp:sz width="4000" height="2000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="p"/>${inner}</hp:pic>`, { images: { p: bmp(4, 4) } })
  const rects = (svg: string): string[] => svg.match(/<rect [^>]*fill="none"[^>]*\/>/g) ?? []
  it("그림 개체의 테두리는 바깥 끝이 그림 상자에 맞는다(보도자료 156782482 2쪽: 0.85pt 선이 상자 안쪽). 종전엔 긋지 않았다", async () => {
    const border = (o: string): string => `<hp:lineShape color="#203A7B" ${o}/>`
    assert.deepEqual(rects(await pic(border('width="100" style="SOLID"'))), ['<rect x="10.5" y="10.5" width="39" height="19" fill="none" stroke="#203A7B" stroke-width="1.00"/>'])
    assert.deepEqual(rects(await pic(border('width="100" style="NONE"'))), [])
    assert.deepEqual(rects(await pic("")), [])
    // 점선(DASH)은 도형과 달리 둥근 끝까지 굵기의 3배를 켜고 1배를 끈다. 오른쪽 위에서 아래로 돌고 첫 켬은 굵기의 반을 띄운다
    // (156775717 16쪽 1.13pt: 켬 3.24·주기 4.32, rhwp mogef-family-announcement-2026 4쪽 0.28pt: 켬 0.72·주기 0.96)
    const dashed = /<path d="M49\.46 10\.54L[^>]*>/.exec(await pic(border('width="113" style="DASH" endCap="ROUND"')))?.[0]
    assert.equal(dashed, '<path d="M49.46 10.54L49.46 29.46L10.54 29.46L10.54 10.54L49.46 10.54Z" fill="none" stroke="#203A7B" stroke-width="1.08" stroke-linecap="round" stroke-dasharray="2.16,2.16" stroke-dashoffset="-1.08"/>')
  })
  it("imgDim 없는 그림의 자르기 값은 화소 × 75 공간이다(보도자료 156765983: 376×98 화소에 28200 × 7380). 종전엔 orgSz 로 보아 로고가 확대되거나 작아졌다", async () => {
    const cut = async (org: string, clip: string): Promise<string[]> => {
      const svg = await page(`<hp:pic><hp:orgSz ${org}/><hp:sz width="4000" height="2000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="p"/><hp:imgClip ${clip}/><hp:imgDim dimwidth="0" dimheight="0"/></hp:pic>`, { images: { p: bmp(40, 20) } })
      return [/<svg x="[^>]*viewBox="([^"]*)"/.exec(svg)?.[1] ?? "", /<use href="#bin\d+" ([^/]*)\/>/.exec(svg)![1]]
    }
    const whole = ["", 'x="10" y="10" width="40" height="20"'], part = ["0 3 30 9", 'x="0" y="0" width="30" height="15"']
    assert.deepEqual(await cut('width="6000" height="3000"', 'left="0" right="3000" top="0" bottom="1500"'), whole)
    assert.deepEqual(await cut('width="2000" height="1000"', 'left="0" right="3000" top="300" bottom="1200"'), part)
    // 위·오른쪽 값이 바뀐 변환본은 한컴도 온 그림을 그린다(rhwp 156564340-ip-dispute-mediation, 156638890-logo-textbox)
    assert.deepEqual(await cut('width="2000" height="1000"', 'left="0" right="300" top="3000" bottom="1200"'), whole)
    // 그림을 다른 것으로 바꿔 넣은 문서(화소보다 자르기 상자가 크다)는 orgSz 를 본다(rhwp wmf_fill_shapes)
    assert.deepEqual(await cut('width="8000" height="4000"', 'left="0" right="4000" top="0" bottom="4000"'), ["0 0 40 40", 'x="0" y="0" width="80" height="40"'])
  })
  const shadow = (o = "", inner ='<hp:skew x="0" y="0"/><hp:scale x="1" y="1"/>'): string =>
    `<hp:effects><hp:shadow style="OUTSIDE" alpha="0.8" radius="400" direction="45" distance="1000" ${o}>${inner}<hp:effectsColor type="RGB"><hp:rgb r="16" g="32" b="48"/></hp:effectsColor></hp:shadow></hp:effects>`.replace(/ (\w+)="[^"]*"(?=[^>]* \1=")/g, "")
  it("그림 그림자는 방향으로 옮긴 상자를 반지름만큼 흐리고 투명도를 건다(rhwp aift 25쪽, Worldcup_FIFA2010_32). 종전엔 그리지 않았다", async () => {
    const svg = await pic(shadow()), at = svg.indexOf("<g transform=\"translate(17.47 17.47)\"><rect")
    assert.ok(at > 0 && at < svg.indexOf("<use "), svg)
    assert.match(svg, /<rect width="39.2" height="19.2" fill="#102030" fill-opacity="0.2" filter="url\(#(paint\d+)\)"\/>/)
    assert.match(svg, /<filter id="paint\d+" filterUnits="userSpaceOnUse" x="-6" y="-6" width="51.2" height="31.2"[^>]*><feGaussianBlur stdDeviation="2"\/>/)
    assert.match(await pic(shadow('direction="90" distance="300"')), /<g transform="translate\(10.4 13.4\)"><rect/)
  })
  it("표본이 없어 뜻을 확인하지 못한 그림자(안쪽·크기·기울기)와 터무니없는 반지름은 그리지 않는다", async () => {
    for (const s of [shadow('style="INSIDE"'), shadow("", '<hp:skew x="0" y="0"/><hp:scale x="2" y="1"/>'), shadow("", '<hp:skew x="10" y="0"/><hp:scale x="1" y="1"/>'), shadow('radius="1e9"'), shadow('distance="NaN"'), shadow('alpha="1"'), shadow().replace('type="RGB"', 'type="SCHEME"')])
      assert.ok(!(await pic(s)).includes("<filter"), s)
  })
  it("부드러운 가장자리는 반지름의 0.62배 안쪽에서 절반으로 옅어진다(rhwp interview 1쪽·picture_soft_edge)", async () => {
    const svg = await pic('<hp:effects><hp:softEdge radius="500"/></hp:effects>')
    assert.match(svg, /<g mask="url\(#(paint\d+)\)">\s*<use href="#bin/)
    assert.match(svg, /<mask id="paint\d+" maskUnits="userSpaceOnUse" x="10" y="10" width="40" height="20"><g transform="translate\(13.1 13.1\)"><rect width="33.8" height="13.8" fill="#fff" filter="url\(#paint\d+\)"\/>/)
    assert.match(svg, /<feGaussianBlur stdDeviation="1.5"\/>/)
  })
  it("흐릴 넓이는 문서마다 A4 서른 쪽까지다. 넘으면 그림자와 흐림만 빼고 그림은 그린다(큰 그림 수백 장이면 래스터가 수십 초 걸린다)", async () => {
    // 모두 용지 왼쪽 위에 겹쳐 둔다: 용지 밖으로 완전히 나간 그림은 싣지 않는다
    const one = `<hp:pic textWrap="IN_FRONT_OF_TEXT"><hp:sz width="80000" height="80000"/><hp:pos treatAsChar="0" vertRelTo="PAPER" horzRelTo="PAPER"/><hc:img binaryItemIDRef="p"/>`, images = { p: bmp(4, 4) }
    const shades = await page(`${one}${shadow()}</hp:pic>`.repeat(60), { images }), soft = await page(`${one}<hp:effects><hp:softEdge radius="500"/></hp:effects></hp:pic>`.repeat(60), { images })
    const count = (svg: string, what: string): number => svg.split(what).length - 1
    assert.deepEqual([count(shades, "<use href=\"#bin"), count(shades, " filter=\"url(")], [60, 22])
    assert.deepEqual([count(soft, "<use href=\"#bin"), count(soft, "<g mask=")], [60, 23])
  })
})

describe("render: 쪽마다 쓰는 정의만 싣는다", () => {
  it("이 쪽이 쓰지 않는 서식의 그림은 읽지도 싣지도 않는다", async () => {
    const images = { p: bmp(4, 4), q: bmp(5, 5) }, b = (id: string): Fill => ({ brush: `<hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="${id}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush>` })
    const svg = await page(table([[2]]), { fills: [b("p"), b("q")], images })
    assert.equal([...svg.matchAll(/data:image\/bmp/g)].length, 1)
  })
})
