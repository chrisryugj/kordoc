/**
 * 구역 끝 미주가 단과 쪽을 넘어 이어지는 자리. 한컴이 저장한 미주 줄은 단을 넘긴 줄부터 다음 단 맨 위를 0 으로 다시 세므로, 되돌아간 줄은 앞 줄 뒤에
 * 놓아 보고 단 바닥을 넘을 때만 다음 단으로 보낸다. 2단 시험지 해설의 한컴 PDF 28짝에서 PDF 와 같은 단에 놓인 줄이 91.0% → 96.9%,
 * 세로 4pt 안에 든 줄이 61.7% → 78.6% 가 됐다(같은 판으로 저장하고 찍은 hwpx 14짝은 99.3% 이상).
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { reflowSection } from "../src/render/reflow.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { endNoteLayout, type EndNotes } from "../src/render/page-stories.js"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
/** 줄 [vertpos, 높이, 저장된 vertsize] */
type Line = [v: number, h?: number, vs?: number]
const segs = (...ls: Line[]) => `<hp:linesegarray>${ls.map(([v, h = 1000, vs = h]) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="${vs}" textheight="${h}" baseline="${h * 0.85}" spacing="200" horzpos="0" horzsize="9000"/>`).join("")}</hp:linesegarray>`
const p = (inner: string, ...ls: Line[]) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run>${ls.length ? segs(...ls) : ""}</hp:p>`
const t = (s: string) => `<hp:t>${s}</hp:t>`
const endNote = (...paras: string[]) => `<hp:ctrl><hp:endNote number="1"><hp:subList>${paras.join("")}</hp:subList></hp:endNote></hp:ctrl>`
const footNote = (s: string) => `<hp:ctrl><hp:footNote number="1"><hp:subList>${p(t(s), [0])}</hp:subList></hp:footNote></hp:ctrl>`
/** 떠 있고 글을 위아래로 미는 개체의 자리 */
const floating = (h: number) => `<hp:sz width="8000" height="${h}"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="100" bottom="100"/>`
const cell = (inner: string, r: number, h: number) => `<hp:tr><hp:tc><hp:subList vertAlign="TOP">${p(inner, [0])}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
  `<hp:cellSz width="8000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`
const table = (cells: string[], h: number) => `<hp:tbl rowCnt="${cells.length}" colCnt="1" textWrap="TOP_AND_BOTTOM" pageBreak="CELL">${floating(h)}${cells.map((c, r) => cell(c, r, h)).join("")}</hp:tbl>`

/** 2단(단 폭 9000, 간격 1000), 본문 높이 20000 인 구역. 미주는 본문 끝 줄 바닥 + 위 300 + 아래 200 부터, 사이 400 */
const section = (line: string, ...body: string[]) => `<hs:sec ${ns}>` + p(`<hp:secPr><hp:pagePr width="20000" height="21000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr>` +
  `<hp:endNotePr>${line}<hp:noteSpacing betweenNotes="400" belowLine="200" aboveLine="300"/></hp:endNotePr></hp:secPr><hp:ctrl><hp:colPr colCount="2" sameGap="1000"/></hp:ctrl>${t("HEAD")}`, [0]) + body.join("") + `</hs:sec>`
const NONE = `<hp:noteLine type="NONE"/>`

/** 문단마다 줄 [쪽, 세로, 단] */
function flow(...notes: string[]): { at: Array<Array<[number, number, number]>>; out: EndNotes } {
  const root = createXmlParser().parseFromString(section(NONE, p(t("BODY") + notes.join(""), [2000])), "text/xml").documentElement as unknown as Element
  const pages = new Map(Array.from(root.childNodes as unknown as Element[]).map((q): [Element, number[]] => [q, [0]]))
  const out = endNoteLayout(root, pages, { ML: 500, MT: 500, BODY_W: 19000, BODY_H: 20000 })!
  return { out, at: out.paras.map(q => (Array.from(q.p.getElementsByTagName("hp:lineseg")) as unknown as Element[]).filter(s => s.parentNode?.parentNode === q.p).map((s, i) => [q.pages[i], Number(s.getAttribute("vertpos")), Number(s.getAttribute("horzpos")) / 10000])) }
}
async function draw(xml: string): Promise<string[]> {
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", xml)
  return [...(await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.values()].map(String)
}
/** 글이 그려진 [쪽, x, y] */
const at = (pages: string[], s: string): number[][] => pages.flatMap((svg, i) => [...svg.matchAll(new RegExp(`<text x="([^"]*)" y="([^"]*)"[^>]*>${s}</text>`, "g"))].map(m => [i + 1, Number(m[1]), Number(m[2])]))
const rulesOf = (svg: string): string[] => [...svg.matchAll(/<line x1="([^"]*)" y1="([^"]*)" x2="([^"]*)" y2="\2" stroke="#59b859" stroke-width="([^"]*)"/gi)].map(m => m.slice(1).join(" "))

describe("render: 미주가 단을 넘는 자리", () => {
  it("줄 높이는 textheight 다. 옛 높이가 남은 vertsize 로는 단 바닥에 드는 줄까지 다음 단으로 갔다", () => {
    // 본문 끝 3000 + 500. 셋째 줄 18000 + 1000 은 들고 넷째 줄은 다음 단 맨 위
    assert.deepEqual(flow(endNote(p(t("가"), [0], [13000]), p(t("나"), [14500, 1000, 8000], [0, 8000]))).at, [[[0, 3500, 0], [0, 16500, 0]], [[0, 18000, 0], [0, 0, 1]]])
  })
  it("되돌아간 자리가 0 이 아니면 그 단 맨 위에 갈린 표의 나머지 행이 있다. 자리가 넉넉히 남은 줄은 낡은 캐시라 앞 줄 뒤에 잇는다", () => {
    // 앞 단에 20000 - 18200 = 1800 이 남았지만 저장 자리 3155 는 다음 단의 것이다
    assert.deepEqual(flow(endNote(p(t("가"), [0], [13500]), p(t("나"), [3155], [4355]))).at, [[[0, 3500, 0], [0, 17000, 0]], [[0, 3155, 1], [0, 4355, 1]]])
    assert.deepEqual(flow(endNote(p(t("가"), [0], [6000]), p(t("나"), [3155], [4355]))).at, [[[0, 3500, 0], [0, 9500, 0]], [[0, 10700, 0], [0, 11900, 0]]])
  })
  it("단 바닥에 안 드는 떠 있는 개체는 다음 단 맨 위로 옮기고 이 단의 뒤 줄은 밀지 않으며, 다음 단 첫 줄은 개체 아래다", async () => {
    const box = `<hp:rect textWrap="TOP_AND_BOTTOM">${floating(6000)}<hp:drawText lastWidth="8000"><hp:subList vertAlign="TOP">${p(t("BOX"), [0])}</hp:subList><hp:textMargin left="0" right="0" top="0" bottom="0"/></hp:drawText></hp:rect>`
    const drawn = await draw(section(NONE, p(t("BODY") + endNote(p(t("N1"), [0], [13000]), p(box, [14200])) + endNote(p(t("N2"), [0])), [2000])))
    // 오른쪽 단 왼끝 500 + 10000, 다음 미주는 그 단 6200(개체 아래)
    assert.deepEqual([at(drawn, "BOX"), at(drawn, "N2")], [[[1, 105, 14.5]], [[1, 105, 75.5]]])
    const near = flow(endNote(p(t("가"), [0], [13000]), p(box, [14200]), p(t("다"), [15400])), endNote(p(t("라"), [0])))
    assert.deepEqual(near.at.slice(1), [[[0, 17700, 0]], [[0, 18900, 0]], [[0, 6200, 1]]])
    assert.deepEqual([...near.out.floats.values()], [{ page: 0, dx: 10000, y: 600 }])
    // 마지막 단에서 넘친 개체는 다음 쪽 첫 단으로 가고 그 쪽까지 센다
    const far = flow(endNote(p(t("가"), [0], [16000], [0], [14000]), p(box, [15200])))
    assert.deepEqual([[...far.out.floats.values()], far.out.pageCount], [[{ page: 1, dx: -10000, y: 600 }], 2])
    // 글이 있는 문단은 줄이 개체 아래로 밀려 저장돼 개체가 줄 위에 있다
    assert.equal(flow(endNote(p(t("가"), [0], [13000]), p(box + t("나"), [14200]))).out.floats.size, 0)
  })
  it("단 바닥을 넘는 표는 남은 행을 다음 단 맨 위에 잇는다. 쪽 단위로 갈라 다음 쪽 첫 단에 그렸다", async () => {
    // 표 문단 줄 16700, 첫 행 16800 ~ 18800 만 들고 두 행은 오른쪽 단 맨 위(본문 위 + 바깥 위 여백)
    const pages = await draw(section(NONE, p(t("BODY") + endNote(p(t("N1"), [0], [12000]), p(table([t("R0"), t("R1"), t("R2")], 2000), [13200])), [2000])))
    assert.deepEqual([at(pages, "R0"), at(pages, "R1"), at(pages, "R2")], [[[1, 5, 181.5]], [[1, 105, 14.5]], [[1, 105, 34.5]]])
    assert.equal(pages.length, 1)
  })
  it("표 칸·글상자 안에 단 미주도 문서 차례대로 함께 놓는다", async () => {
    const pages = await draw(section(NONE, p(t("BODY") + endNote(p(t("N1"), [0])) + table([t("R0") + endNote(p(t("N2"), [0]))], 2000) + endNote(p(t("N3"), [0])), [2000])))
    assert.deepEqual(["N1", "N2", "N3"].map(s => at(pages, s)), [[[1, 5, 48.5]], [[1, 5, 62.5]], [[1, 5, 76.5]]])
  })
  it("각주가 든 쪽에서 본문이 끝나면 미주는 다음 쪽 맨 위부터이고 구분선이 없다", async () => {
    const line = `<hp:noteLine length="4000" type="SOLID" width="0.12 mm" color="#59B859"/>`
    const body = (more: string): string => section(line, p(t("BODY") + more + endNote(p(t("N1"), [0])), [2000]))
    const pages = await draw(body(footNote("F1")))
    assert.deepEqual([at(pages, "N1"), pages.flatMap(rulesOf)], [[[2, 5, 13.5]], []])
    const plain = await draw(body(""))
    assert.deepEqual([at(plain, "N1"), plain.map(rulesOf)], [[[1, 5, 48.5]], [["5 38 45 0.34"]]])
  })
  it("구분선은 선 종류대로 긋고, 단보다 긴 길이는 단 폭까지다", async () => {
    const pages = await draw(section(`<hp:noteLine length="14692344" type="THICK_SLIM" width="0.7 mm" color="#59B859"/>`, p(t("BODY") + endNote(p(t("N1"), [0])), [2000])))
    assert.deepEqual(rulesOf(pages[0]), ["5 37.5 95 0.99", "5 38.74 95 0.50"])
  })
  it("구분선 색 none 은 흰 선이다. 검은 선으로 그어 한컴 PDF 에 안 보이는 선이 나왔다(rhwp title-table-then-inline-table)", async () => {
    const stroke = async (color: string): Promise<string[]> => {
      const pages = await draw(section(`<hp:noteLine length="4000" type="SOLID" width="0.12 mm"${color}/>`, p(t("BODY") + endNote(p(t("N1"), [0])), [2000])))
      return [...pages[0].matchAll(/<line x1="5" y1="38" x2="45" y2="38" stroke="([^"]*)"/g)].map(m => m[1].toLowerCase())
    }
    assert.deepEqual([await stroke(` color="none"`), await stroke(` color="#000000"`), await stroke("")], [["#ffffff"], ["#000000"], ["#000000"]])
  })
})

describe("reflow: 줄이 저장된 미주", () => {
  /** 다시 짠 뒤 미주마다 줄 자리. 줄 없는 글 줄은 높이 1000 + 간격 600 */
  const reflowed = (...notes: string[]): number[][] => {
    const root = createXmlParser().parseFromString(section(NONE, p(t("BODY") + notes.join(""), [2000]), p(t("줄 없음"))), "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 19000, BODY_H: 20000 })
    return Array.from(root.getElementsByTagName("hp:endNote") as unknown as Element[]).map(n => Array.from(n.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => Number(s.getAttribute("vertpos"))))
  }
  it("줄 없는 문단이 섞인 구역에서도 한컴이 저장한 미주 줄은 그대로 두고, 줄 없는 미주는 저장된 미주가 끝난 자리부터 흘린다", () => {
    // 둘째 단의 17500 을 첫 단에서 센 자리로 보아 단 맨 위로 다시 적었다. 다음 미주는 18500 + 400 부터라 한 줄만 든다
    assert.deepEqual(reflowed(endNote(p(t("가"), [0], [13000]), p(t("나"), [0], [17500])), endNote(p(t("다")), p(t("라")))), [[0, 13000, 0, 17500], [0, 0]])
  })
  it("저장된 줄이 되돌아가지 않고 단 바닥을 넘으면 그 줄이 다음 단 맨 위다", () => {
    // 다음 미주는 둘째 단 2200 + 400 부터라 열한 줄까지 든다
    const [, next] = reflowed(endNote(p(t("가"), [0], [13000]), p(t("나"), [17000], [18200])), endNote(...Array<string>(12).fill(p(t("다")))))
    assert.deepEqual(next.slice(-2), [16000, 0])
  })
})
