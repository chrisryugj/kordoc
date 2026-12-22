/**
 * 쪽 그림의 문단 테두리·배경(hh:border). 자리는 같은 판 한컴 PDF 에서 잰 규칙이다(근거 문서는 src/render/para-border.ts)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:opf="http://www.idpf.org/2007/opf/"'
const side = (k: string, on: boolean): string => `<hh:${k}Border type="${on ? "SOLID" : "NONE"}" width="0.4 mm" color="#FF0000"/>`
/** 서식: 네 변 빨간 실선(box)과 채움 */
const fillXml = (id: number, box: boolean, brush = ""): string => `<hh:borderFill id="${id}">${["left", "right", "top", "bottom"].map(k => side(k, box)).join("")}${brush ? `<hc:fillBrush>${brush}</hc:fillBrush>` : ""}</hh:borderFill>`
const paint = (color: string): string => `<hc:winBrush faceColor="${color}" hatchColor="#000000" alpha="0"/>`
const FILLS = fillXml(1, false) + fillXml(2, true) + fillXml(3, true) + fillXml(4, false, paint("#DDEEFF")) + fillXml(5, false, paint("#FFEEDD")) +
  fillXml(6, false, '<hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="p" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush>')

interface Para { fill?: number; off?: [number, number, number, number]; connect?: boolean; ignore?: boolean; ml?: number; mr?: number; sb?: number; sa?: number }
const geom = (o: Para, id: number): string => {
  const [l, r, t, b] = o.off ?? [0, 0, 0, 0], m = (k: string, v = 0): string => `<hc:${k} value="${v}" unit="HWPUNIT"/>`
  return `<hh:paraPr id="${id}"><hh:align horizontal="LEFT"/><hh:margin>${m("intent")}${m("left", o.ml)}${m("right", o.mr)}${m("prev", o.sb)}${m("next", o.sa)}</hh:margin>` +
    `<hh:border borderFillIDRef="${o.fill ?? 1}" offsetLeft="${l}" offsetRight="${r}" offsetTop="${t}" offsetBottom="${b}" connect="${o.connect ? 1 : 0}" ignoreMargin="${o.ignore ? 1 : 0}"/></hh:paraPr>`
}
/** 줄: [세로 자리, 가로 자리, 폭]. 줄 높이 10pt, 줄 간격 6pt */
type Line = [number, number?, number?]
const segs = (lines: Line[], w: number): string => `<hp:linesegarray>${lines.map(([v, x = 0, lw = w], i) => `<hp:lineseg textpos="${i}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="${x}" horzsize="${lw}"/>`).join("")}</hp:linesegarray>`
const para = (id: number, lines: Line[], text = "가".repeat(lines.length), body = "", w = 38000): string => `<hp:p paraPrIDRef="${id}"><hp:run charPrIDRef="0">${body}<hp:t>${text}</hp:t></hp:run>${segs(lines, w)}</hp:p>`

/** 쪽 400 × 200pt, 여백 10pt(본문 왼쪽 위 (10, 10)) */
async function draw(geoms: Para[], body: string, images: Record<string, Uint8Array> = {}): Promise<Map<number, string>> {
  const z = new JSZip(), ids = Object.keys(images)
  for (const id of ids) z.file(`BinData/${id}.bmp`, images[id])
  z.file("Contents/content.hpf", `<opf:package ${ns}><opf:manifest>${ids.map(id => `<opf:item id="${id}" href="BinData/${id}.bmp" media-type="image/bmp" isEmbeded="1"/>`).join("")}</opf:manifest></opf:package>`)
  z.file("Contents/header.xml", `<hh:head ${ns}><hh:borderFills>${FILLS}</hh:borderFills><hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties>${[{}, ...geoms].map(geom).join("")}</hh:paraProperties></hh:head>`)
  const sec = '<hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr>'
  z.file("Contents/section0.xml", `<hs:sec ${ns}>${body.replace("<hp:run ", `<hp:run charPrIDRef="0">${sec}</hp:run><hp:run `)}</hs:sec>`)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs
}
const one = async (g: Para[], body: string): Promise<string> => (await draw(g, body)).get(1)!
const num = (s: string, k: string): number => Number(new RegExp(`(?:^| )${k}="([^"]*)"`).exec(s)![1])
/** 빨간 선을 [왼, 위, 오른, 아래]로. 세로선 먼저 */
const red = (svg: string): number[][] => [...svg.matchAll(/<line ([^>]*stroke="#FF0000"[^>]*)\/>/g)].map(m => ["x1", "y1", "x2", "y2"].map(k => Math.round(num(m[1], k) * 10) / 10))
const upright = (l: number[]): boolean => l[0] === l[2]
const across = (svg: string): number[] => red(svg).filter(l => !upright(l)).map(l => l[1])
const rects = (svg: string, color: string): number[][] => [...svg.matchAll(new RegExp(`<rect ([^>]*fill="${color}"[^>]*)/>`, "g"))].map(m => ["x", "y", "width", "height"].map(k => num(m[1], k)))

describe("render: 문단 테두리·배경의 자리", () => {
  const spaced: Para = { fill: 2, off: [200, 300, 400, 500], ml: 3000, mr: 2000, sb: 800, sa: 700 }
  it("여백 무시가 꺼져 있으면 단 폭 ± 간격이고 문단 위아래 간격과 마지막 줄 간격까지 든다", async () => {
    const svg = await one([{}, spaced], para(1, [[0]]) + para(2, [[2400, 3000, 33000], [4000, 3000, 33000]]))
    const v = red(svg).filter(upright)
    assert.deepEqual(v.map(l => l[0]), [8, 393])
    // 위: 첫 줄 24 − 위 간격 8 − 간격 4, 아래: 마지막 줄 끝 50 + 줄 간격 6 + 아래 간격 7 + 간격 5
    assert.deepEqual(across(svg), [22, 78])
  })
  it("여백 무시가 켜져 있으면 문단 글 영역 ± 간격이고 위아래 간격은 들지 않는다", async () => {
    const svg = await one([{}, { ...spaced, ignore: true }], para(1, [[0]]) + para(2, [[2400, 3000, 33000], [4000, 3000, 33000]]))
    assert.deepEqual(red(svg).filter(upright).map(l => l[0]), [38, 373])
    assert.deepEqual(across(svg), [30, 65])
  })
  it("쪽 맨 위 문단은 줄 자리에 없는 위 간격을 상자에 넣지 않는다", async () => {
    assert.deepEqual(across(await one([{ fill: 2, sb: 800 }], para(1, [[0]]))), [10, 26])
  })
  it("개체 옆으로 좁아진 줄에서도 상자는 단 폭이다", async () => {
    const svg = await one([{ fill: 2 }], para(1, [[0, 0, 20000], [1600, 0, 20000], [3200]]))
    assert.deepEqual(red(svg).filter(upright).map(l => l[0]), [10, 390])
    assert.equal(across(svg).length, 2)
  })
  it("칸 안 문단은 칸 안쪽 폭에 그린다", async () => {
    const cell = `<hp:tbl rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1"><hp:sz width="20000" height="5000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr><hp:tc borderFillIDRef="1"><hp:subList vertAlign="TOP">${para(1, [[0, 1000, 16000]], "가", "", 16000)}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="20000" height="5000"/><hp:cellMargin left="500" right="500" top="300" bottom="300"/></hp:tc></hp:tr></hp:tbl>`
    const line = '<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="5000" textheight="5000" baseline="4250" spacing="0" horzpos="0" horzsize="38000"/></hp:linesegarray>'
    const svg = await one([{ fill: 2, ml: 1000, mr: 2000 }], `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${cell}</hp:run>${line}</hp:p>`)
    assert.deepEqual(red(svg).filter(upright).map(l => l[0]), [15, 205])
  })
})

describe("render: 문단 테두리를 함께 쓰는 문단과 갈린 상자", () => {
  const box: Para = { fill: 2, off: [0, 0, 300, 300], connect: true }
  const two = para(1, [[1000]]) + para(2, [[2600]])
  it("테두리 연결인 이웃은 서식 번호가 달라도 모양이 같으면 상자 하나다", async () => {
    assert.deepEqual(across(await one([box, { ...box, fill: 3 }], two)), [17, 55])
  })
  it("연결이 꺼졌거나 모양이 다르면 상자가 따로다", async () => {
    assert.equal(across(await one([box, { ...box, connect: false }], two)).length, 4)
    assert.deepEqual(across(await one([box, { ...box, fill: 4 }], two)), [17, 39])
  })
  it("쪽에서 갈린 자리에는 가로선이 없다. 다음 쪽이 새 문단으로 시작해도 같다", async () => {
    const split = await draw([box], para(1, [[1000], [2600], [0], [1600]]))
    assert.deepEqual(across(split.get(1)!), [17]); assert.deepEqual(across(split.get(2)!), [45])
    // 줄마다 쪽을 다 채우면 다음 쪽 줄의 세로 자리가 앞 줄과 같다
    const tall = (await draw([box], para(1, [[0], [0]]).replaceAll('vertsize="1000" textheight="1000"', 'vertsize="15000" textheight="15000"')))
    assert.deepEqual([across(tall.get(1)!), across(tall.get(2)!)], [[7], [169]])
    const next = await draw([box, box], para(1, [[15000]]) + para(2, [[0]]))
    assert.deepEqual(across(next.get(1)!), [157]); assert.deepEqual(across(next.get(2)!), [29])
  })
})

describe("render: 문단 배경", () => {
  it("배경은 글보다 먼저 그린다", async () => {
    const svg = await one([{ fill: 4 }], para(1, [[0]], "글"))
    assert.deepEqual(rects(svg, "#DDEEFF"), [[10, 10, 380, 16]])
    assert.ok(svg.includes(">글<")); assert.ok(svg.indexOf("#DDEEFF") < svg.indexOf(">글<"))
  })
  it("맞닿은 배경은 뒤 문단 배경 아래로 0.3pt 겹쳐 가는 줄이 보이지 않는다", async () => {
    const svg = await one([{ fill: 4 }, { fill: 5 }], para(1, [[0]]) + para(2, [[1600]]))
    assert.deepEqual(rects(svg, "#DDEEFF"), [[10, 10, 380, 16.3]]); assert.deepEqual(rects(svg, "#FFEEDD"), [[10, 26, 380, 16]])
    assert.ok(svg.indexOf("#DDEEFF") < svg.indexOf("#FFEEDD"))
  })
  it("상자를 함께 쓰는 문단의 배경은 저마다 위아래 간격까지 칠한다", async () => {
    const g: Para = { fill: 4, off: [0, 0, 300, 300], connect: true }
    assert.deepEqual(rects(await one([g, g], para(1, [[1000]]) + para(2, [[2600]])), "#DDEEFF"), [[10, 17, 380, 22], [10, 33, 380, 22]])
  })
  it("문단 배경에만 쓰는 그림도 싣는다", async () => {
    const b = Buffer.alloc(54 + 16, 0x80)
    b.fill(0, 0, 54); b.write("BM", 0, "latin1"); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14)
    b.writeInt32LE(2, 18); b.writeInt32LE(2, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28)
    const svg = (await draw([{ fill: 6 }], para(1, [[0]]), { p: new Uint8Array(b) })).get(1)!
    assert.match(svg, /<use href="#bin\d+" x="10" y="10" width="380" height="16"/)
    assert.match(svg, /data:image\//)
  })
  it("테두리도 배경도 없는 서식은 아무것도 그리지 않는다", async () => {
    const plain = await one([{}], para(1, [[0]])), none = await one([{ fill: 1, off: [100, 100, 100, 100] }], para(1, [[0]]))
    assert.equal(none, plain)
  })
})

describe("render: 머리말·꼬리말의 떠 있는 개체", () => {
  it("글 앞 개체도 본문보다 먼저 그려 본문 문단 배경 아래에 놓인다(한컴 PDF 짝 11건 40쪽)", async () => {
    const band = '<hp:rect zOrder="9" textWrap="IN_FRONT_OF_TEXT"><hp:sz width="30000" height="500"/><hp:pos treatAsChar="0" vertRelTo="PAPER" horzRelTo="PAPER" vertOffset="2000" horzOffset="2000"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:lineShape color="#00AA00" width="100" style="SOLID"/><hc:fillBrush><hc:winBrush faceColor="#00AA00" alpha="0"/></hc:fillBrush><hc:pt0 x="0" y="0"/><hc:pt1 x="30000" y="0"/><hc:pt2 x="30000" y="500"/><hc:pt3 x="0" y="500"/></hp:rect>'
    const footer = `<hp:ctrl><hp:footer id="1" applyPageType="BOTH"><hp:subList textWidth="38000" textHeight="1000"><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${band}<hp:t/></hp:run>${segs([[0]], 38000)}</hp:p></hp:subList></hp:footer></hp:ctrl>`
    const svg = await one([{ fill: 4 }], para(1, [[0], [1600]], "가나", footer))
    assert.ok(svg.includes("#00AA00")); assert.ok(svg.indexOf("#00AA00") < svg.indexOf("#DDEEFF"))
  })
})
