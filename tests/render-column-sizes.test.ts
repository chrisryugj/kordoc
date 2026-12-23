/** 너비를 따로 적은 단(sameSz="0")의 단 폭·간격: colSz 값은 본문 폭 ÷ 32768 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { DOMParser } from "../src/xml/dom.js"
import JSZip from "jszip"
import { columnAt, columnGeom, columnLeft, columnWidth } from "../src/render/para-model.js"
import { columnWidthIn } from "../src/render/reflow-tables.js"
import { columnLines } from "../src/render/column-regions.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { hwp5SectionToXml } from "../src/render/hwp5-scene.js"
import type { HwpRecord } from "../src/hwp5/record.js"
import { ctrlIdBytes, rec, simplePara } from "./fixtures/hwp5-records.js"

const colPr = (xml: string): Element => new DOMParser().parseFromString(`<r xmlns:hp="h">${xml}</r>`, "text/xml").documentElement!.firstChild as unknown as Element

test("너비가 같은 단은 본문 폭에서 간격을 뺀 몫", () => {
  const g = columnGeom(colPr(`<hp:colPr colCount="2" sameSz="1" sameGap="2836"/>`), 66612)
  assert.deepEqual(g, { n: 2, w: 31888, gap: 2836 })
})

test("너비를 따로 적은 단은 colSz 의 폭·간격을 본문 폭 ÷ 32768 로 읽는다", () => {
  // 종전에는 sameGap 0 만 보고 단 폭을 본문 반(33272.5)으로 잡아 오른쪽 단이 14pt 왼쪽에 놓였다
  const g = columnGeom(colPr(`<hp:colPr colCount="2" sameSz="0" sameGap="0"><hp:colSz width="15685" gap="1397"/><hp:colSz width="15686" gap="0"/></hp:colPr>`), 66545)
  assert.equal(g.n, 2)
  assert.ok(Math.abs(g.w - 31853) < 1, String(g.w))
  assert.ok(Math.abs(g.gap - 2837) < 1, String(g.gap))
  // 둘째 단이 시작하는 자리
  assert.ok(Math.abs(g.w + g.gap - 34690.4) < 1)
})

test("colSz 합이 32768 이 아니면 HWPUNIT 로 읽는다", () => {
  const g = columnGeom(colPr(`<hp:colPr colCount="2" sameSz="0" sameGap="0"><hp:colSz width="20000" gap="2000"/><hp:colSz width="26000" gap="0"/></hp:colPr>`), 48000)
  assert.deepEqual([g.n, g.w, g.gap], [2, 20000, 2000])
})

test("너비가 서로 다른 단 셋: 셋째 단은 앞 두 단의 폭과 간격을 더한 자리다", () => {
  // 첫 단 걸음(폭 + 간격)을 곱하면 좁은 첫 단 뒤의 셋째 단이 22000 에 놓여 둘째 단(11000 ~ 31000) 위에 겹친다
  const g = columnGeom(colPr(`<hp:colPr colCount="3" sameSz="0" sameGap="0"><hp:colSz width="10000" gap="1000"/><hp:colSz width="20000" gap="1000"/><hp:colSz width="6000" gap="0"/></hp:colPr>`), 38000)
  assert.deepEqual(g.xs, [0, 11000, 32000])
  assert.deepEqual(g.ws, [10000, 20000, 6000])
  assert.deepEqual([0, 1, 2].map(c => columnLeft(g, c)), [0, 11000, 32000])
  assert.deepEqual([0, 10999, 11000, 31999, 32000, 37000].map(x => columnAt(g, x)), [0, 1, 1, 2, 2, 2])
  assert.deepEqual([columnWidth(g, 1), columnWidth(g, 2)], [20000, 6000])
  // 너비가 같은 단은 종전 셈 그대로
  const same = columnGeom(colPr(`<hp:colPr colCount="3" sameSz="1" sameGap="1000"/>`), 38000)
  assert.equal(same.xs, undefined)
  assert.deepEqual([columnLeft(same, 2), columnAt(same, 26000), columnWidth(same, 2)], [26000, 2, 12000])
})

/** 본문 380pt(왼쪽 위 10, 10)의 세 단 구역. 문단마다 한 줄이고 세로 자리가 되돌아가 다음 단으로 넘어간다(가로 자리는 단 기준 0) */
async function threeColumns(sizes: string, obj = ""): Promise<string> {
  const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:opf="http://www.idpf.org/2007/opf/"'
  const seg = (w: number, v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="900" textheight="900" baseline="765" spacing="452" horzpos="0" horzsize="${w}"/></hp:linesegarray>`
  const z = new JSZip()
  z.file("Contents/content.hpf", `<opf:package ${ns}><opf:manifest>${obj ? `<opf:item id="p" href="BinData/p.png" media-type="image/png"/>` : ""}</opf:manifest></opf:package>`)
  z.file("Contents/header.xml", `<hh:head ${ns}><hh:charProperties><hh:charPr id="0" height="900"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`)
  z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr>` +
    `<hp:ctrl><hp:colPr type="NEWSPAPER" colCount="3" ${sizes}</hp:colPr></hp:ctrl></hp:run><hp:run charPrIDRef="0">${obj}<hp:t>가</hp:t></hp:run>${seg(10000, 3000)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${obj}<hp:t>나</hp:t></hp:run>${seg(20000, 1500)}</hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${obj}<hp:t>다</hp:t></hp:run>${seg(6000, 0)}</hp:p></hs:sec>`)
  if (obj) z.file("BinData/p.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1)!
}
const textX = (svg: string, ch: string): number => Number(new RegExp(`<text x="([\\d.]+)"[^>]*>${ch}<`).exec(svg)![1])

test("너비가 서로 다른 세 단의 줄은 제 단 왼쪽 끝에서 시작한다", async () => {
  const svg = await threeColumns(`sameSz="0" sameGap="0"><hp:colSz width="10000" gap="1000"/><hp:colSz width="20000" gap="1000"/><hp:colSz width="6000" gap="0"/>`)
  assert.deepEqual(["가", "나", "다"].map(ch => textX(svg, ch)), [10, 120, 330])
  // 너비가 같은 세 단은 (본문 폭 − 간격 × 2) ÷ 3 걸음
  const same = await threeColumns(`sameSz="1" sameGap="1000">`)
  assert.deepEqual(["가", "나", "다"].map(ch => textX(same, ch)), [10, 140, 270])
})

test("너비가 서로 다른 세 단의 단 기준 개체는 앵커 줄이 든 단의 폭 안에 놓인다", async () => {
  // 단 오른쪽 끝에 맞춘 20pt 그림: 단 왼쪽(10 · 120 · 330) + 단 폭(100 · 200 · 60) − 20. 종전에는 첫 단 걸음과 첫 단 폭으로 210 · 310 이었다
  const right = `<hp:pic textWrap="IN_FRONT_OF_TEXT" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"><hp:sz width="2000" height="1000"/>` +
    `<hp:pos treatAsChar="0" flowWithText="1" allowOverlap="1" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="RIGHT" vertOffset="0" horzOffset="0"/><hp:outMargin/><hc:img binaryItemIDRef="p"/></hp:pic>`
  const svg = await threeColumns(`sameSz="0" sameGap="0"><hp:colSz width="10000" gap="1000"/><hp:colSz width="20000" gap="1000"/><hp:colSz width="6000" gap="0"/>`, right)
  const xs = [...svg.slice(svg.indexOf("</defs>")).matchAll(/<use [^>]* x="([\d.]+)"/g)].map(m => Number(m[1]))
  assert.deepEqual(xs, [90, 300, 370])
})

test("너비가 서로 다른 세 단의 구분선은 앞 단 오른쪽 끝과 이 단 왼쪽 끝의 가운데다", () => {
  const p = new DOMParser().parseFromString(`<hp:p xmlns:hp="p"><hp:run><hp:ctrl><hp:colPr colCount="3" sameSz="0" sameGap="0"><hp:colLine type="SOLID" width="0.12 mm" color="#000000"/>` +
    `<hp:colSz width="10000" gap="1000"/><hp:colSz width="20000" gap="1000"/><hp:colSz width="6000" gap="0"/></hp:colPr></hp:ctrl></hp:run>` +
    `<hp:linesegarray><hp:lineseg vertpos="0" vertsize="900" horzpos="0" horzsize="10000"/></hp:linesegarray></hp:p>`, "application/xml").documentElement as unknown as Element
  // 종전 셈(첫 단 걸음 × 단 번호 − 간격 반)이면 둘째 선이 21500 으로 둘째 단 한가운데를 지난다
  assert.deepEqual(columnLines(new Map([[p, [0]]]), { w: 38000, h: 18000 }, () => 0).map(l => l.x), [10500, 31500])
})

test("다시 짜는 문단의 단 폭도 colSz 를 본문 폭 ÷ 32768 로 읽는다", () => {
  const p = (inner: string) => new DOMParser().parseFromString(`<hp:p xmlns:hp="p"><hp:run><hp:ctrl>${inner}</hp:ctrl></hp:run></hp:p>`, "application/xml").documentElement as unknown as Element
  // 종전에는 15685 를 HWPUNIT(55mm)로 읽어 본문 반 폭(31853) 단의 줄이 두 배로 늘었다
  assert.equal(columnWidthIn(p(`<hp:colPr colCount="2" sameSz="0" sameGap="0"><hp:colSz width="15685" gap="1397"/><hp:colSz width="15686" gap="0"/></hp:colPr>`), 66545), 31853)
  assert.equal(columnWidthIn(p(`<hp:colPr colCount="2" sameSz="0" sameGap="0"><hp:colSz width="20000" gap="2000"/><hp:colSz width="26000" gap="0"/></hp:colPr>`), 48000), 20000)
  assert.equal(columnWidthIn(p(`<hp:colPr colCount="2" sameSz="1" sameGap="2836"/>`), 66612), 31888)
  assert.equal(columnWidthIn(p(`<hp:colPr colCount="2" sameSz="0" sameGap="0"/>`), 50000), 50000)
})

test("HWP 레코드의 너비 다른 단 정의는 단마다 폭·간격을 colSz 로 적는다", () => {
  // 단 정의(HWP 5.0 공개 문서 표 141): ctrl id, 속성(bit2-9 단 수, bit12 너비 같음), 너비가 다르면 속성 2 뒤에 단마다 폭·간격(본문 폭 ÷ 32768)
  const cold = (attr: number, rest: number[]): HwpRecord => {
    const b = Buffer.alloc(6 + rest.length * 2)
    ctrlIdBytes("cold").copy(b, 0); b.writeUInt16LE(attr, 4); rest.forEach((v, i) => b.writeUInt16LE(v, 6 + i * 2))
    return rec(0x47, 1, b)
  }
  const xml = (c: HwpRecord) => hwp5SectionToXml(simplePara("글", [{ vertpos: 0, horzsize: 10000 }], { parts: [{ ctrl: "cold" }, "글"], ctrls: [c] }), { tableIds: new Map(), imageRef: () => null, warnings: [] })
  const uneven = xml(cold(3 << 2, [0, 8000, 500, 16000, 500, 7768, 0]))
  assert.match(uneven, /<hp:colPr type="NEWSPAPER" colCount="3" sameSz="0" sameGap="0"><hp:colSz width="8000" gap="500"\/><hp:colSz width="16000" gap="500"\/><hp:colSz width="7768" gap="0"\/><\/hp:colPr>/)
  const g = columnGeom(new DOMParser().parseFromString(uneven.replace(/^[\s\S]*?(<hp:colPr[\s\S]*?<\/hp:colPr>)[\s\S]*$/, `<r xmlns:hp="p">$1</r>`), "application/xml").documentElement.firstChild as unknown as Element, 65536)
  assert.deepEqual(g.xs, [0, 17000, 50000])
  // 너비가 같은 단은 간격만
  assert.match(xml(cold(0x1000 | (2 << 2), [1134])), /<hp:colPr type="NEWSPAPER" colCount="2" sameSz="1" sameGap="1134"\/>/)
})

test("colSz 가 없는 sameSz 0 과 한 단은 종전대로", () => {
  assert.deepEqual(columnGeom(colPr(`<hp:colPr colCount="2" sameSz="0" sameGap="1000"/>`), 50000), { n: 2, w: 24500, gap: 1000 })
  assert.deepEqual(columnGeom(colPr(`<hp:colPr colCount="1" sameSz="1" sameGap="0"/>`), 50000), { n: 1, w: 50000, gap: 0 })
  assert.deepEqual(columnGeom(null, 50000), { n: 1, w: 50000, gap: 0 })
})
