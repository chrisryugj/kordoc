/**
 * 60차 리뷰: #319(4.25.78) 뒤에도 남은 "여러 쪽 어울림(SQUARE) 나눔 표 뒤 문단이 표 위에 겹친다" 꼴 셋.
 * 조판 캐시 없는 HWPX(다시 짜기)에서 쪽 나눔(svg-render renderSectionToPages)과 다시 짜기(reflow stripZone)의 옆 자리 판정이 어긋난다.
 *  가. 가운데 둔 표: 옆 자리 양쪽 1200 씩. 쪽 나눔은 합(2400 ≥ 1440)으로 "옆에 글 듦", 다시 짜기는 큰 쪽(1200 < 1440)으로 "표 뒤로".
 *      뒤 문단이 둘째 쪽 맨 위 표 위에 그려진다.
 *  나. 표 첫 행 + 바깥 아래 여백이 앵커 쪽에 안 들어 표째 다음 쪽으로 가는 경우(앞 문단 둘): 다시 짜기는 splitWhole(tEl)이라
 *      틈 영역을 잇지 않고, 쪽 나눔은 옆 틈 1801 ≥ 1440 이라 뒤 문단을 밀지 않는다. 뒤 문단이 둘째·셋째 쪽 표 위에 온 폭으로 그려진다.
 *  다. 앵커 문단에 글이 있는 경우: #319 의 carryStrip 은 빈 앵커 문단만 다뤄, 글 있는 앵커는 종전처럼 둘째 쪽까지만 막고
 *      셋째 쪽부터 뒤 문단이 온 폭으로 표 위에 그려진다(폭 20000 좁은 표도 같다).
 * 셋 다 4.25.77(#319 앞)에서도 같다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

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

interface Opt { width: number; horzAlign?: string; pre?: string[]; anchorText?: string }
/** #319 시험과 같은 문서(2열 7행 어울림 표, 바깥 아래 여백 1920, 높이 17000 용지)에 변형만 */
async function render(o: Opt): Promise<Map<number, string>> {
  const w0 = Math.floor(o.width / 2), w1 = o.width - w0
  const cell = (r: number, c: number) => `<hp:tc borderFillIDRef="1"><hp:subList vertAlign="CENTER"><hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>R${r}C${c}</hp:t></hp:run></hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${c ? w1 : w0}" height="2202"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
  const rows = [...Array(7).keys()].map(r => `<hp:tr>${cell(r, 0)}${cell(r, 1)}</hp:tr>`).join("")
  const tbl = `<hp:tbl id="1001" textWrap="SQUARE" textFlow="BOTH_SIDES" pageBreak="CELL" repeatHeader="0" rowCnt="7" colCnt="2" cellSpacing="0"><hp:sz width="${o.width}" height="15414"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="${o.horzAlign ?? "LEFT"}" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="1920"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>${rows}</hp:tbl>`
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="17000"><hp:margin header="0" footer="0" gutter="0" left="${ML}" right="4252" top="5669" bottom="4252"/></hp:pagePr></hp:secPr>`
  const para = (t: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p>`
  const pre = o.pre ?? ["Example table"]
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>${pre[0]}</hp:t></hp:run></hp:p>` + pre.slice(1).map(para).join("") +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}${o.anchorText ? `<hp:t>${o.anchorText}</hp:t>` : ""}</hp:run></hp:p>` + FOLLOW.map(para).join("") + `</hs:sec>`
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
function tableBoxes(pages: Map<number, string>): Map<number, { x0: number; x1: number; y0: number; y1: number }> {
  const out = new Map<number, { x0: number; x1: number; y0: number; y1: number }>()
  for (const [page, svg] of pages) {
    const ls = [...svg.matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"/g)].map(m => m.slice(1, 5).map(Number))
    if (!ls.length) continue
    out.set(page, { x0: Math.min(...ls.flatMap(l => [l[0], l[2]])), x1: Math.max(...ls.flatMap(l => [l[0], l[2]])), y0: Math.min(...ls.flatMap(l => [l[1], l[3]])), y1: Math.max(...ls.flatMap(l => [l[1], l[3]])) })
  }
  return out
}
function overlaps(pages: Map<number, string>): string[] {
  const boxes = tableBoxes(pages), hits: string[] = []
  for (const f of texts(pages).filter(t => FOLLOW.includes(t.t))) {
    const b = boxes.get(f.page)
    if (b && f.x < b.x1 - 0.5 && f.x + f.w > b.x0 + 0.5 && f.y > b.y0 + 0.5 && f.y - 12 < b.y1 - 0.5) hits.push(`${f.page}쪽 ${f.t}@(${f.x},${f.y})`)
  }
  return hits
}
function assertAllCells(pages: Map<number, string>): void {
  assert.equal(texts(pages).filter(t => /^R\dC\d$/.test(t.t)).length, 14)
}

describe("60차: 어울림 나눔 표 뒤 문단 겹침(#319 남은 꼴)", () => {
  it("가. 가운데 표(옆 자리 양쪽 1200, 합 2400): 뒤 문단이 표와 겹치지 않는다", async () => {
    const pages = await render({ width: BODY_W - 2400, horzAlign: "CENTER" })
    assertAllCells(pages)
    assert.deepEqual(overlaps(pages), [])
  })
  it("나. 표째 다음 쪽으로 간 표(앞 문단 둘, 옆 틈 1801): 뒤 문단이 표와 겹치지 않는다", async () => {
    const pages = await render({ width: 47806, pre: ["p1", "p2"] })
    assertAllCells(pages)
    assert.deepEqual(overlaps(pages), [])
  })
  it("다. 글 있는 앵커 문단(옆 틈 1801): 셋째 쪽부터도 뒤 문단이 표와 겹치지 않는다", async () => {
    const pages = await render({ width: 47806, anchorText: "앵커 글 줄" })
    assertAllCells(pages)
    assert.deepEqual(overlaps(pages), [])
  })
  it("다'. 글 있는 앵커 문단, 좁은 표(폭 20000): 셋째 쪽 뒤 문단이 표와 겹치지 않는다", async () => {
    const pages = await render({ width: 20000, anchorText: "앵커 글 줄" })
    assertAllCells(pages)
    assert.deepEqual(overlaps(pages), [])
  })
})
