/**
 * 본문 각주가 있는 쪽에서 시작해 쪽을 넘는 표는 첫 쪽 조각이 각주 영역 위에서 끝난다. 종전에는 본문 바닥까지 채워 행이 각주와 겹치고 뒤 쪽 행이 그만큼 위에 섰다.
 * 한컴 저장 줄(표 뒤 문단의 자리)과 PDF 로 확인한 문서 11건: rhwp issue1937 trim_n1_F01·F04, issue8520 scaffold_table_footnote, report 81쪽,
 * employment_service_interim 39쪽, senior-employment 12쪽, issue1937_rowbreak 33쪽 등
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const text = (t: string) => `<hp:t>${t}</hp:t>`
/** 문단. 줄은 [글자 자리, vertpos, 높이 = 1000] */
const para = (inner: string, ...lines: Array<[number, number, number?]>) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run><hp:linesegarray>` +
  lines.map(([tp, v, h = 1000]) => `<hp:lineseg textpos="${tp}" vertpos="${v}" vertsize="${h}" textheight="${h}" baseline="${h * 0.85}" spacing="0" horzpos="0" horzsize="9000"/>`).join("") + `</hp:linesegarray></hp:p>`
/** 한 줄(높이 1000) 각주. 하나면 영역 = 구분선 위 850 + 아래 567 + 1000 = 2417, 둘이면 사이 283 과 1000 을 더한 3700 */
const note = (t: string) => `<hp:ctrl><hp:footNote number="1"><hp:subList>${para(text(t), [0, 0])}</hp:subList></hp:footNote></hp:ctrl>`

interface Cell { r: number; c?: number; span?: number; h: number; body: string }
interface Opt { mode?: string; flow?: string; inline?: boolean; vo?: number }
/** 떠 있고 위아래로 글을 미는 표. 앵커 줄 아래 1000(vo)에 놓인다. 칸 여백과 바깥 여백은 없다 */
function table(cells: Cell[], o: Opt = {}): string {
  const rows = Math.max(...cells.map(c => c.r + (c.span ?? 1))), cols = Math.max(...cells.map(c => c.c ?? 0)) + 1
  const total = Array.from({ length: rows }, (_, r) => cells.find(c => c.r === r && !c.span)?.h ?? 0).reduce((a, b) => a + b, 0)
  return `<hp:tbl rowCnt="${rows}" colCnt="${cols}" textWrap="TOP_AND_BOTTOM" pageBreak="${o.mode ?? "CELL"}"><hp:sz width="10000" height="${total}"/>` +
    `<hp:pos treatAsChar="${o.inline ? 1 : 0}" flowWithText="${o.flow ?? 1}" vertRelTo="PARA" horzRelTo="PARA" vertOffset="${o.vo ?? 1000}" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
    Array.from({ length: rows }, (_, r) => `<hp:tr>${cells.filter(c => c.r === r).map(c => `<hp:tc><hp:subList vertAlign="TOP">${c.body}</hp:subList><hp:cellAddr colAddr="${c.c ?? 0}" rowAddr="${r}"/>` +
      `<hp:cellSpan colSpan="1" rowSpan="${c.span ?? 1}"/><hp:cellSz width="${10000 / cols}" height="${c.h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`).join("")}</hp:tr>`).join("") + `</hp:tbl>`
}
const one = (t: string) => para(text(t), [0, 0])
/** 높이 h 인 한 칸짜리 행 n 개. 글은 R0, R1, … */
const rows = (n: number, h: number, o?: Opt, name = "R") => table(Array.from({ length: n }, (_, r) => ({ r, h, body: one(`${name}${r}`) })), o)

/** 본문 0~39000(용지 위에서 500) */
async function pagesOf(...body: string[]): Promise<string[]> {
  const secPr = `<hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", `<hs:sec ${ns}>${para(secPr + text("HEAD"), [0, 0])}${body.join("")}</hs:sec>`)
  const { pageSvgs } = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...pageSvgs.values()].map(String)
}
/** 글이 그려진 [쪽, 줄 위 자리(본문 기준 HWPUNIT)] */
const at = (pages: string[], t: string): Array<[number, number]> => pages.flatMap((svg, i) =>
  [...svg.matchAll(new RegExp(`<text x="[^"]*" y="([^"]*)"[^>]*>${t}</text>`, "g"))].map(m => [i + 1, Math.round(Number(m[1]) * 100 - 850 - 500)] as [number, number]))
const where = (pages: string[], ...ts: string[]) => ts.map(t => at(pages, t)[0])

/** 1쪽 20900 에서 시작하는 표. 앞 문단에 before, 표 문단에서 표 앞에 ahead, 표 뒤에 after 각주 */
const split = (tbl: string, before = "", ahead = "", after = "") => pagesOf(para(text("FILL") + before, [0, 18900]), para(text("CAP") + ahead + tbl + after, [0, 19900]))

describe("render: 본문 각주가 있는 쪽에서 시작하는 표", () => {
  it("칸 나눔 표는 앞 문단 각주의 영역 위에서 갈린다. 각주가 둘이면 사이 간격까지 넣는다", async () => {
    // 행 7500 넷: 20900, 28400, 35900 … 각주가 없으면 셋째 행이 맨 아래 38899(본문 바닥 − 101)까지 2999 만 서고 나머지 4501 은 2쪽
    assert.deepEqual(where(await split(rows(4, 7500)), "R0", "R1", "R2", "R3"), [[1, 20900], [1, 28400], [1, 35900], [2, 4501]])
    // 각주 하나(2417): 맨 아래 36482 까지 582 라 셋째 행 첫 줄(1000)이 안 든다
    assert.deepEqual(where(await split(rows(4, 7500), note("N")), "R0", "R1", "R2", "R3"), [[1, 20900], [1, 28400], [2, 0], [2, 7500]])
    // 행 6500: 셋째 행은 33900. 각주 하나면 36482 까지 2582, 둘(3700)이면 35199 까지 1299 만 선다. 나머지 3918·5201 은 2쪽
    assert.deepEqual(where(await split(rows(4, 6500), note("N")), "R2", "R3"), [[1, 33900], [2, 3918]])
    assert.deepEqual(where(await split(rows(4, 6500), note("N") + note("M")), "R2", "R3"), [[1, 33900], [2, 5201]])
  })
  it("행 단위로 나누는 표와 나누지 않는 표도 각주 영역에 걸리지 않는다", async () => {
    // 행 4200 넷의 바닥 37700 은 본문에는 들고 각주 위(36583)에는 안 든다
    assert.deepEqual(where(await split(rows(4, 4200, { mode: "TABLE" })), "R3"), [[1, 33500]])
    assert.deepEqual(where(await split(rows(4, 4200, { mode: "TABLE" }), note("N")), "R2", "R3"), [[1, 29300], [2, 0]])
    assert.deepEqual(where(await split(rows(4, 4200, { mode: "NONE" }), note("N")), "R0", "R3"), [[2, 0], [2, 12600]])
  })
  it("같은 문단에서는 표보다 먼저 나온 각주만 표를 막는다. 표 뒤에 단 각주는 표가 끝나는 쪽 아래로 간다(간장 기증자 보고서 94·95쪽, 저장 줄 8048)", async () => {
    // 각주 하나의 글은 본문 바닥에서 1000 위
    assert.deepEqual(where(await split(rows(4, 7500), "", "", note("N")), "R2", "R3", "N"), [[1, 35900], [2, 4501], [2, 38000]])
    assert.deepEqual(where(await split(rows(4, 7500), "", note("N")), "R2", "R3", "N"), [[2, 0], [2, 7500], [1, 38000]])
  })
  it("쪽 영역 제한을 끈 표(flowWithText 0)와 글자처럼 취급하는 표는 각주를 보지 않는다", async () => {
    assert.deepEqual(where(await split(rows(4, 7500, { flow: "0" }), note("N")), "R2", "R3"), [[1, 35900], [2, 4501]])
    const inline = async (n: string) => where(await pagesOf(para(text("FILL") + n, [0, 19900]), para(rows(4, 4200, { inline: true }), [0, 20900, 16800])), "R0", "R3")
    assert.deepEqual(await inline(note("N")), await inline(""))
    assert.deepEqual((await inline(note("N"))).map(([page]) => page), [1, 1])
  })
  it("각주는 참조 글자가 든 줄의 쪽 몫이다", async () => {
    // 앞 문단의 첫 줄은 1쪽 아래, 둘째 줄은 2쪽 맨 위. 표는 2쪽 2000 에서 시작한다. 행 7500 다섯째는 32000: 2쪽 각주가 있으면 36482 까지 서고
    // 남은 3018 이 3쪽에 간다. 없으면 38899 까지고 남은 601 은 버린다
    const doc = async (first: string, second: string) => {
      const pages = await pagesOf(para(text("가나") + first + text("다라마바사아자차") + second + text("카"), [0, 34000], [10, 0]), para(text("CAP") + rows(5, 7500), [0, 1000]))
      return [...where(pages, "R4"), pages.length]
    }
    assert.deepEqual(await doc(note("N"), ""), [[2, 32000], 2])
    assert.deepEqual(await doc("", note("N")), [[2, 32000], 3])
  })
  it("갈린 칸 안의 표와 병합 칸의 글도 각주 영역 위에서 끝난다", async () => {
    // 바깥 한 칸 안에 행 4000 여섯짜리 표. 안쪽 조각 맨 아래는 바깥 맨 아래에서 101 을 더 뺀 자리: 각주가 없으면 38798, 있으면 36381
    const nested = table([{ r: 0, h: 24000, body: para(rows(6, 4000, { vo: 0 }, "I") + "<hp:t/>", [0, 0]) }])
    assert.deepEqual(where(await split(nested), "I3", "I4", "I5"), [[1, 32900], [1, 36900], [2, 2102]])
    assert.deepEqual(where(await split(nested, note("N")), "I3", "I4", "I5"), [[1, 32900], [2, 0], [2, 4000]])
    // 왼쪽 두 행 칸의 줄 열두 개(높이 1600). 20900 + 1600 × 9 + 1000 = 36300 까지 열 줄, 각주가 없으면 열한 줄
    const lines = Array.from({ length: 12 }, (_, i) => para(text(`L${String.fromCharCode(65 + i)}`), [0, i * 1600])).join("")
    const merged = table([{ r: 0, h: 20000, span: 2, body: lines }, { r: 0, c: 1, h: 10000, body: one("A") }, { r: 1, c: 1, h: 10000, body: one("B") }])
    assert.deepEqual(where(await split(merged), "LJ", "LK", "LL"), [[1, 35300], [1, 36900], [2, 0]])
    assert.deepEqual(where(await split(merged, note("N")), "LJ", "LK", "LL"), [[1, 35300], [2, 0], [2, 1600]])
  })
  it("한 문단에 쌓인 표도 각주 영역 위에서 갈리고, 뒤 표는 각주 위에 다 들 때만 그 쪽이다", async () => {
    // 20900 부터 한 쪽보다 긴 행 7500 여섯짜리 표, 그 아래 한 행 표
    const long = rows(6, 7500) + rows(1, 3000, { vo: 46000 }, "S")
    assert.deepEqual(where(await split(long), "R1", "R2", "S0"), [[1, 28400], [1, 35900], [2, 27001]])
    assert.deepEqual(where(await split(long, note("N")), "R1", "R2", "S0"), [[1, 28400], [2, 0], [2, 30000]])
    // 앞 표 아래 남은 자리에 안 드는 뒤 표는 표째 다음 쪽이다. 남은 자리도 각주 위까지다: 25900 부터 12000 은 37900 까지
    const next = rows(1, 5000, {}, "S") + rows(2, 6000, { vo: 6000 })
    assert.deepEqual(where(await split(next), "S0", "R0", "R1"), [[1, 20900], [1, 25900], [1, 31900]])
    assert.deepEqual(where(await split(next, note("N")), "S0", "R0", "R1"), [[1, 20900], [2, 0], [2, 6000]])
  })
})

/** 줄 정보 없는 문단 */
const raw = (inner: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`
const NEXT = raw(text("NEXT"))
/** 1쪽 19900 에서 시작하는 줄 정보 없는 표 문단과 뒤 문단. 앞 문단은 저장 줄이고 before 각주를 단다 */
const flowed = (tbl: string, before = "", ahead = "", after = "") => pagesOf(para(text("FILL") + before, [0, 18900]), raw(ahead + tbl + after + "<hp:t/>"), NEXT)

describe("render: 각주가 있는 쪽에서 다시 짠 표", () => {
  const four = (o: Opt = {}) => rows(4, 7500, { vo: 0, ...o })
  // 19900 부터 행 7500 넷: 각주가 없으면 38899 까지 18999 가 서고 나머지 11001 이 2쪽. 각주 하나(2417)면 16582 와 13418, 둘(3700)이면 셋째 행부터 2쪽
  it("앞 문단과 표 앞 각주만 첫 쪽 바닥을 올린다", async () => {
    assert.deepEqual(where(await flowed(four()), "R3", "NEXT"), [[2, 3501], [2, 11001]])
    assert.deepEqual(where(await flowed(four(), note("N")), "R3", "NEXT", "N"), [[2, 5918], [2, 13418], [1, 38000]])
    assert.deepEqual(where(await flowed(four(), "", note("N")), "R3", "NEXT", "N"), [[2, 5918], [2, 13418], [1, 38000]])
    assert.deepEqual(where(await flowed(four(), note("N") + note("M")), "R2", "R3", "NEXT", "N", "M"), [[2, 0], [2, 7500], [2, 15000], [1, 36717], [1, 38000]])
  })
  it("표 뒤에 단 각주와 칸 안 각주는 표가 끝나는 쪽 아래다", async () => {
    assert.deepEqual(where(await flowed(four(), "", "", note("N")), "R3", "NEXT", "N"), [[2, 3501], [2, 11001], [2, 38000]])
    assert.deepEqual(where(await flowed(four(), note("M"), "", note("N")), "R3", "NEXT", "N", "M"), [[2, 5918], [2, 13418], [2, 38000], [1, 38000]])
    const inCell = table(Array.from({ length: 4 }, (_, r) => ({ r, h: 7500, body: para(text(`R${r}`) + (r === 0 ? note("K") : ""), [0, 0]) })), { vo: 0 })
    assert.deepEqual(where(await flowed(inCell), "R3", "NEXT", "K"), [[2, 3501], [2, 11001], [2, 38000]])
    assert.deepEqual(where(await flowed(inCell, note("N")), "R3", "NEXT", "N", "K"), [[2, 5918], [2, 13418], [1, 38000], [2, 38000]])
  })
  it("쪽 영역 제한을 끈 표는 각주를 보지 않는다", async () => {
    assert.deepEqual(where(await flowed(four({ flow: "0" }), note("N")), "NEXT", "N"), [[2, 11001], [1, 38000]])
  })
  it("행 단위로 나누는 표도 같은 쪽에서 끝난다", async () => {
    for (const n of ["", note("N")]) assert.deepEqual(where(await flowed(four({ mode: "TABLE" }), n), "R2", "R3", "NEXT"), [[2, 0], [2, 7500], [2, 15000]])
  })
  it("쪽에 걸친 저장 문단의 각주는 참조 글자가 든 줄의 쪽에서만 바닥을 올린다", async () => {
    // 앞 문단의 둘째 줄이 2쪽 맨 위라 표는 2쪽 1000 에서 시작한다. 행 7800 다섯은 40000 까지: 38899 까지 서고 나머지 1101 은 버린다
    const doc = (first: string, second: string) => pagesOf(para(text("가나") + first + text("다라마바사아자차") + second + text("카"), [0, 34000], [10, 0]), raw(rows(5, 7800, { vo: 0 }) + "<hp:t/>"), NEXT)
    assert.deepEqual(where(await doc(note("N"), ""), "R4", "NEXT"), [[2, 32200], [3, 0]])
    // 2쪽에 각주가 있으면 36482 까지 서고 3518 이 3쪽에 간다
    assert.deepEqual(where(await doc("", note("N")), "R4", "NEXT"), [[2, 32200], [3, 3518]])
  })
  it("저장 줄 표 문단의 표가 쪽을 넘으면 뒤에 다시 짜는 문단은 그 표 바로 아래고, 각주는 놓인 쪽에서만 센 바닥을 올린다", async () => {
    // 20900 부터 17999, 나머지 12001
    const doc = (ahead: string, after: string, ...more: string[]) => pagesOf(para(text("FILL"), [0, 18900]), para(ahead + rows(4, 7500) + after + "<hp:t/>", [0, 19900]), ...more, NEXT)
    assert.deepEqual(where(await doc("", ""), "NEXT"), [[2, 12001]])
    assert.deepEqual(where(await doc(note("N"), ""), "NEXT", "N"), [[2, 15000], [1, 38000]])
    assert.deepEqual(where(await doc("", note("N")), "NEXT", "N"), [[2, 12001], [2, 38000]])
    // 이어서 다시 짠 둘째 표(30000)는 12001 에서 시작한다. 2쪽 각주가 있으면 36482 까지 24481, 없으면 38899 까지 26898
    const second = raw(rows(4, 7500, { vo: 0 }, "S") + "<hp:t/>")
    assert.deepEqual(where(await doc("", note("N"), second), "NEXT"), [[3, 5519]])
    assert.deepEqual(where(await doc("", "", second), "NEXT"), [[3, 3102]])
  })
})
