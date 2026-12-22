/**
 * 표 칸·글상자 안에 단 각주를 쪽 아래에 그린다. 본문 문단에 바로 단 각주만 모아 41문서의 표 칸 각주 291개가 쪽 그림에서 빠졌다.
 * 놓는 쪽은 한컴 PDF 짝 34문서의 각주 265개로 확인했다. 표가 시작한 쪽부터 그 쪽 표 조각 아래 남은 자리에 차례로 놓고, 안 들면 다음 쪽이다.
 * 쪽 바닥까지 채우며 칸 안에서도 갈리는 표(CELL)는 참조가 앞 쪽에 있어도 표가 끝나는 쪽(rhwp issue1937_rowbreak_footnote_overpagination
 * 35~41쪽 참조 → 42쪽), 행 단위로 갈려 쪽 바닥이 남는 표(TABLE)는 참조가 뒤 쪽에 있어도 표가 시작하는 쪽(1480000-201900510 197쪽 참조 → 196쪽)이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (v: number, vs = 1000) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="${vs}" textheight="${vs}" baseline="${vs * 0.85}" spacing="0" horzpos="0" horzsize="9000"/></hp:linesegarray>`
const para = (inner: string, v: number, attrs = "") => `<hp:p paraPrIDRef="0"${attrs}><hp:run charPrIDRef="0">${inner}</hp:run>${seg(v)}</hp:p>`
const text = (t: string) => `<hp:t>${t}</hp:t>`
/** 한 줄(높이 900) 각주 */
const note = (t: string) => `<hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${text(t)}</hp:run>${seg(0, 900)}</hp:p></hp:subList></hp:footNote></hp:ctrl>`
/** 한 칸짜리 행들의 표. 떠 있고 위아래로 글을 민다 */
const table = (rows: string[], rowH: number, pageBreak: string) => `<hp:tbl rowCnt="${rows.length}" colCnt="1" textWrap="TOP_AND_BOTTOM" pageBreak="${pageBreak}"><hp:sz width="10000" height="${rows.length * rowH}"/>` +
  `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
  rows.map((c, r) => `<hp:tr><hp:tc><hp:subList vertAlign="TOP">${para(c, 0)}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
    `<hp:cellSz width="10000" height="${rowH}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`).join("") + `</hp:tbl>`

/** 본문 높이 39000. 각주 영역 = 구분선 위 850 + 아래 567 + 각주 900 씩 + 사이 283 */
async function pagesOf(...body: string[]): Promise<string[]> {
  const secPr = `<hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", `<hs:sec ${ns}>${para(secPr + text("HEAD"), 0)}${body.join("")}</hs:sec>`)
  const { pageSvgs } = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...pageSvgs.values()].map(String)
}
/** 글이 그려진 [쪽, 기준선 y] */
const at = (pages: string[], t: string): Array<[number, number]> => pages.flatMap((svg, i) => [...svg.matchAll(new RegExp(`<text x="[^"]*" y="([^"]*)"[^>]*>${t}</text>`, "g"))].map(m => [i + 1, Number(m[1])] as [number, number]))
const pageOf = (pages: string[], ...ts: string[]): number[][] => ts.map(t => at(pages, t).map(([p]) => p))

/** 1쪽 20900 에서 시작해 두 쪽으로 갈리는 30000 높이 표(행 높이 rowH). 표 문단 줄과 뒤 문단은 2쪽 표 아래 bottom 부터 저장된다 */
const split = (pageBreak: string, rowH: number, bottom: number, cells: Record<number, string>, after = "") =>
  pagesOf(para(text("FILL"), 19900), para(table([...Array(30000 / rowH).keys()].map(r => text(`R${r}`) + (cells[r] ?? "")), rowH, pageBreak), bottom), para(text("AFTER") + after, bottom + 1000))

describe("render: 표 칸·글상자 안 각주", () => {
  it("쪽 바닥까지 채우며 갈리는 표(CELL)의 칸 각주는 참조가 앞 쪽에 있어도 표가 끝나는 쪽 아래에 차례로 놓고, 그 쪽 본문 각주는 그 뒤다", async () => {
    const pages = await split("CELL", 7500, 11900, { 0: note("N1"), 3: note("N2") }, note("N3"))
    assert.deepEqual(pageOf(pages, "R0", "R2", "R3", "AFTER"), [[1], [1], [2], [2]])
    // 영역 850 + 567 + 900 × 3 + 283 × 2 = 4683 → 첫 각주 위 500 + 39000 - 3266, 기준선 +765
    assert.deepEqual([at(pages, "N1"), at(pages, "N2"), at(pages, "N3")], [[[2, 369.99]], [[2, 381.82]], [[2, 393.65]]])
    assert.equal(pages.length, 2)
  })
  it("행 단위로 갈려 쪽 바닥이 남는 표(TABLE)의 칸 각주는 참조가 뒤 쪽에 있어도 표가 시작하는 쪽 아래고, 남은 자리가 모자란 각주부터 다음 쪽이다", async () => {
    // 1쪽 표 조각 20900~35900, 남은 각주 자리 39000 - 35900 - 1417 = 1683
    const pages = await split("TABLE", 7500, 15000, { 2: note("N1"), 3: note("N2") }, note("N3"))
    assert.deepEqual(pageOf(pages, "R1", "R2", "N1", "N2", "N3"), [[1], [2], [1], [2], [2]])
    assert.equal(pages.length, 2)
  })
  it("한 쪽에 드는 표의 각주는 그 쪽이고, 표 아래 남은 자리가 모자란 각주부터 다음 쪽이다", async () => {
    // 표 2000~35500, 표 문단 줄 바닥 36500, 남은 각주 자리 39000 - 36500 - 1417 = 1083
    const pages = await pagesOf(para("", 1000), para(table([text("R0") + note("N1") + note("N2")], 33500, "CELL"), 35500), para(text("NEXT"), 0))
    assert.deepEqual(pageOf(pages, "R0", "N1", "N2", "NEXT"), [[1], [1], [2], [2]])
    assert.equal(pages.length, 2)
  })
  it("표 뒤에 이어 같은 문단에 단 각주도 표 조각 아래에 자리가 없으면 다음 쪽이다. 표 위 글줄까지만 보면 표에 겹친다(표 제목의 각주)", async () => {
    // 제목 줄 20900~21900, 그 아래 표 조각 21900~36900, 남은 각주 자리 683
    const below = table([text("R0"), text("R1"), text("R2")], 7500, "TABLE").replace('vertOffset="0"', 'vertOffset="1000"')
    const pages = await pagesOf(para(text("FILL"), 19900), para(below + text("CAP") + note("N1"), 20900), para(text("AFTER"), 7500))
    assert.deepEqual(pageOf(pages, "CAP", "R1", "R2", "N1", "AFTER"), [[1], [1], [2], [2], [2]])
  })
  it("나누지 않는 표가 통째로 다음 쪽에 가면 각주도 그 쪽이다", async () => {
    const pages = await pagesOf(para(text("FILL"), 30000), para(table([text("R0") + note("N1")], 20000, "NONE"), 31000))
    assert.deepEqual(pageOf(pages, "FILL", "R0", "N1"), [[1], [2], [2]])
  })
  it("표 안의 표에 단 각주는 바깥 표를 따른다", async () => {
    const pages = await split("CELL", 7500, 11900, { 1: table([text("IN") + note("N1")], 1000, "TABLE") })
    assert.deepEqual(pageOf(pages, "IN", "N1"), [[1], [2]])
  })
  it("글상자 안 각주는 글상자가 있는 쪽 아래에, 본문 각주와 문서 차례로 놓는다", async () => {
    const box = `<hp:rect textWrap="TOP_AND_BOTTOM"><hp:sz width="10000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:drawText><hp:subList vertAlign="TOP">${para(text("BOX") + note("N1"), 0)}</hp:subList></hp:drawText></hp:rect>`
    const pages = await pagesOf(para(box, 5000), para(text("BODY") + note("N2"), 6000))
    assert.deepEqual([at(pages, "N1"), at(pages, "N2")], [[[1, 381.82]], [[1, 393.65]]])
  })
})
