/**
 * 61차 리뷰: 어울림 표 옆 자리 공용 판정(para-model floatSpanX, 4.25.79)이 용지 기준 가로 자리(horzRelTo="PAPER")를 단 기준처럼 쟀다.
 * 그리기는 PAPER 표를 용지 왼쪽 + horzOffset 에 두는데 floatSpanX 는 horzOffset 을 본문(단) 왼쪽에서 쟀다.
 * 용지 왼쪽 + 왼 여백(5669)에 둔 본문 폭 − 1000 표(실제 옆 틈: 오른쪽 1000 뿐)를 floatSpanX 는 [5669, 5669 + 폭] 으로 보아
 * 왼쪽 틈 5669 ≥ 1440 → "옆에 글 듦". 다시 짜기·쪽 나눔 모두 뒤 문단을 표 왼쪽 띠에 흘렸고, 그 띠는 실제로 표가 그려진 자리다.
 * 같은 표를 horzRelTo="COLUMN" horzOffset 0 으로 두면(그리는 자리 같음) 뒤 문단은 표 아래로 간다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { floatSpanX } from "../src/render/para-model.js"
import { DOMParser } from "../src/xml/dom.js"
const JSZip = createRequire(new URL("../package.json", import.meta.url))("jszip")

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const face = `<hh:font id="0" face="굴림체" type="TTF"/>`
const edge = (side: string) => `<hh:${side}Border type="SOLID" width="0.12 mm" color="#000000"/>`
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL">${face}</hh:fontface><hh:fontface lang="LATIN">${face}</hh:fontface></hh:fontfaces>` +
  `<hh:borderFills><hh:borderFill id="1">${["left", "right", "top", "bottom"].map(edge).join("")}</hh:borderFill></hh:borderFills>` +
  `<hh:charProperties><hh:charPr id="0" height="1200"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/><hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="BREAK_WORD"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr>` +
  `<hh:paraPr id="1"><hh:align horizontal="CENTER"/><hh:lineSpacing type="PERCENT" value="130"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const ML = 5669, BODY_W = 59528 - 5669 - 4252
const FOLLOW = ["Follow b1", "Follow b2", "Follow b3", "Follow b4", "Follow b5", "Follow b6", "Follow b7", "Follow b8"]
const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="17000"><hp:margin header="0" footer="0" gutter="0" left="${ML}" right="4252" top="5669" bottom="4252"/></hp:pagePr></hp:secPr>`

function tableXml(hRel: "PAPER" | "COLUMN", horzOffset: number): string {
  const width = BODY_W - 1000, w0 = Math.floor(width / 2), w1 = width - w0
  const cell = (r: number, c: number) => `<hp:tc borderFillIDRef="1"><hp:subList vertAlign="CENTER"><hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>R${r}C${c}</hp:t></hp:run></hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${c ? w1 : w0}" height="2202"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
  const rows = [...Array(7).keys()].map(r => `<hp:tr>${cell(r, 0)}${cell(r, 1)}</hp:tr>`).join("")
  return `<hp:tbl id="1001" textWrap="SQUARE" textFlow="BOTH_SIDES" pageBreak="CELL" repeatHeader="0" rowCnt="7" colCnt="2" cellSpacing="0"><hp:sz width="${width}" height="15414"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" vertRelTo="PARA" horzRelTo="${hRel}" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="${horzOffset}"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="1920"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>${rows}</hp:tbl>`
}

async function render(hRel: "PAPER" | "COLUMN", horzOffset: number): Promise<Map<number, string>> {
  const para = (t: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>Example table</hp:t></hp:run></hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tableXml(hRel, horzOffset)}</hp:run></hp:p>` + FOLLOW.map(para).join("") + `</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), { reflow: true })).pageSvgs
}

interface Txt { page: number; x: number; y: number; w: number; t: string }
function texts(pages: Map<number, string>): Txt[] {
  const out: Txt[] = []
  for (const [page, svg] of pages) for (const m of svg.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)"([^>]*)>([^<]*)<\/text>/g)) {
    const w = m[3].match(/textLength="([\d.]+)"/)
    out.push({ page, x: +m[1], y: +m[2], w: w ? +w[1] : m[4].length * 6, t: m[4] })
  }
  return out
}
function overlaps(pages: Map<number, string>): string[] {
  const hits: string[] = []
  for (const [page, svg] of pages) {
    const ls = [...svg.matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"/g)].map(m => m.slice(1, 5).map(Number))
    if (!ls.length) continue
    const b = { x0: Math.min(...ls.flatMap(l => [l[0], l[2]])), x1: Math.max(...ls.flatMap(l => [l[0], l[2]])), y0: Math.min(...ls.flatMap(l => [l[1], l[3]])), y1: Math.max(...ls.flatMap(l => [l[1], l[3]])) }
    for (const f of texts(new Map([[page, svg]])).filter(t => FOLLOW.includes(t.t))) {
      if (f.x < b.x1 - 0.5 && f.x + f.w > b.x0 + 0.5 && f.y > b.y0 + 0.5 && f.y - 12 < b.y1 - 0.5) hits.push(`${page}쪽 ${f.t}@(${f.x},${f.y}) 표 x ${b.x0}~${b.x1}`)
    }
  }
  return hits
}

describe("61차: 용지 기준 어울림 표의 옆 자리", () => {
  it("floatSpanX: 용지 기준 가로 자리는 용지 왼쪽에서 잰다(본문 좌표로 왼 여백만큼 당김)", () => {
    const doc = new DOMParser().parseFromString(`<hs:sec ${ns}><hp:p>${secPr}${tableXml("PAPER", ML)}${tableXml("COLUMN", 0)}</hp:p></hs:sec>`, "text/xml")
    const [paper, column] = [...doc.getElementsByTagName("hp:tbl")] as Element[]
    const width = BODY_W - 1000
    assert.deepEqual(floatSpanX(paper, width, BODY_W), [0, width])
    assert.deepEqual(floatSpanX(paper, width, BODY_W), floatSpanX(column, width, BODY_W))
  })
  it("대조: 단 기준 같은 자리 표는 뒤 문단이 겹치지 않는다", async () => {
    assert.deepEqual(overlaps(await render("COLUMN", 0)), [])
  })
  it("용지 기준(horzOffset = 왼 여백) 표도 뒤 문단이 겹치지 않는다", async () => {
    assert.deepEqual(overlaps(await render("PAPER", ML)), [])
  })
})
