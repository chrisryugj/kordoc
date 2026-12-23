/**
 * 값을 안 채운 누름틀의 안내문이 빠져 줄이 달라지는 문단: 줄을 다시 나누고 뒤 글을 올린다
 * (한컴 PDF: rhwp 56345_regulatory_impact_analysis 7·16쪽, issue-986-receipt 1쪽, issue1893_clickhere_field_roundtrip 1쪽)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { budget } from "./time-budget.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:borderFills><hh:borderFill id="1"/></hh:borderFills>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr><hh:charPr id="1" height="2000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr><hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:breakSetting pageBreakBefore="1"/></hh:paraPr>` +
  `<hh:paraPr id="2"><hh:align horizontal="LEFT"/><hh:margin><hc:left value="1000" unit="HWPUNIT"/><hc:right value="1000" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:paraProperties></hh:head>`
const run = (inner: string): string => `<hp:run charPrIDRef="0">${inner}</hp:run>`
const text = (t: string): string => run(`<hp:t>${t}</hp:t>`)
/** 안내문이 그대로 남은 누름틀(dirty 1 이면 채운 값). 시작과 끝이 저마다 8자리를 차지한다 */
const guide = (t: string, dirty = 0): string =>
  run(`<hp:ctrl><hp:fieldBegin id="7" type="CLICK_HERE" dirty="${dirty}"><hp:parameters cnt="1" name=""><hp:stringParam name="Direction">${t}</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>`) +
  text(t) + run(`<hp:ctrl><hp:fieldEnd beginIDRef="7"/></hp:ctrl>`)
/** 저장된 줄: [textpos, vertpos][]. 10pt 160% */
const lines = (at: [number, number][], width = 10000, height = 1000): string =>
  `<hp:linesegarray>${at.map(([t, v]) => `<hp:lineseg textpos="${t}" vertpos="${v}" vertsize="${height}" textheight="${height}" baseline="${height * 0.85}" spacing="600" horzpos="0" horzsize="${width}"/>`).join("")}</hp:linesegarray>`
const p = (inner: string, at: [number, number][], attrs = "", width?: number, height?: number): string => `<hp:p paraPrIDRef="0" ${attrs}>${inner}${lines(at, width, height)}</hp:p>`
/** 쪽: 글 영역 100pt × 75pt(다섯 줄), 왼쪽 위 (10, 5)pt */
const secPr = (extra = '<hp:ctrl><hp:colPr type="NEWSPAPER" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>'): string => run(`<hp:secPr><hp:pagePr width="12000" height="8500"><hp:margin header="0" footer="0" left="1000" right="1000" top="500" bottom="500"/></hp:pagePr></hp:secPr>${extra}`)

/** 그린 글: [쪽, 본문 위에서 잰 줄 위(HWPUNIT, 10pt 줄), 글]. 위에서 아래로 */
async function drawn(body: string): Promise<[number, number, string][]> {
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${body}</hs:sec>`)
  const out: [number, number, string][] = []
  for (const [page, svg] of (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs)
    for (const m of String(svg).matchAll(/<text x="[\d.]+" y="([\d.]+)"[^>]*>([^<]*)<\/text>/g)) if (m[2].trim()) out.push([page, Math.round(Number(m[1]) * 100) - 500 - 850, m[2]])
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1])
}
const first = p(secPr() + text("머리"), [[0, 0]])
/** 폭 100pt 에는 열 자, 80pt 에는 여덟 자가 든다 */
const G = "안내문이두줄에걸친누름틀의글자"
const LETTERS = "가나다라마바사아자차카타파하"

describe("render: 안내문이 빠져 줄이 달라지는 문단", () => {
  it("줄을 다시 나누고 뒤 글을 올린다. 다음 쪽 첫 문단도 자리가 나면 올라오고, 쪽 나누기 뒤는 그대로다", async () => {
    const body = (dirty: number): string => first + p(guide(G, dirty), [[0, 1600], [18, 3200]]) + p(text("둘째"), [[0, 4800]]) + p(text("셋째"), [[0, 6400]]) +
      p(text("넷째"), [[0, 0]]) + p(text("다섯째"), [[0, 1600]]) + p(text("여섯째"), [[0, 0]], 'pageBreak="1"') + p(text("일곱째"), [[0, 1700]])
    assert.deepEqual(await drawn(body(0)), [[1, 0, "머리"], [1, 3200, "둘째"], [1, 4800, "셋째"], [1, 6400, "넷째"], [2, 0, "다섯째"], [3, 0, "여섯째"], [3, 1700, "일곱째"]])
    // 고친 필드(dirty)는 값이라 저장된 줄 그대로다
    assert.deepEqual((await drawn(body(1))).filter(t => t[2].endsWith("째")), [[1, 4800, "둘째"], [1, 6400, "셋째"], [2, 0, "넷째"], [2, 1600, "다섯째"], [3, 0, "여섯째"], [3, 1700, "일곱째"]])
  })
  it("단 나누기와 문단 앞 쪽 나누기에서도 다시 놓기를 그친다", async () => {
    const tail = (attrs: string, pr = 0): string => first + p(guide(G), [[0, 1600], [18, 3200]]) + p(text("앞"), [[0, 4800]]) +
      p(text("뒤"), [[0, 0]], attrs).replace('paraPrIDRef="0"', `paraPrIDRef="${pr}"`) + p(text("끝"), [[0, 1700]])
    for (const body of [tail('columnBreak="1"'), tail("", 1)]) assert.deepEqual(await drawn(body), [[1, 0, "머리"], [1, 3200, "앞"], [2, 0, "뒤"], [2, 1700, "끝"]])
  })
  it("안내문 앞뒤에 글이 있으면 남은 글로 줄을 나눈다", async () => {
    const got = await drawn(first + p(text(LETTERS.slice(0, 5)) + guide("안내문글") + text(LETTERS.slice(5)), [[0, 1600], [26, 3200]]) + p(text("뒤"), [[0, 4800]]))
    assert.equal(got.filter(t => t[1] === 1600).map(t => t[2]).join(""), LETTERS.slice(0, 10))
    assert.deepEqual(got.slice(-2), [[1, 3200, LETTERS.slice(10)], [1, 4800, "뒤"]])
  })
  it("자리만 올라가는 뒤 문단은 저장된 자리에서 줄을 나눈다. 줄 폭이 다르면 새로 나눈다", async () => {
    const got = (width: number) => drawn(first + p(guide(G), [[0, 1600], [18, 3200]]) + p(text(LETTERS), [[0, 4800], [6, 6400]], "", width))
    assert.deepEqual((await got(10000)).slice(1), [[1, 3200, LETTERS.slice(0, 6)], [1, 4800, LETTERS.slice(6)]])
    assert.deepEqual((await got(9000)).slice(1), [[1, 3200, LETTERS.slice(0, 10)], [1, 4800, LETTERS.slice(10)]])
  })
  it("안내문이 줄 시작을 바꾸지 않는 문단은 저장된 줄 그대로다", async () => {
    // 저장된 줄은 우리가 나눈 줄과 다르다(여섯째 글자에서). 끝에 든 안내문은 있으나 없으나 줄이 같다
    const tail = await drawn(first + p(text(LETTERS) + guide("값"), [[0, 1600], [6, 3300]]) + p(text("뒤"), [[0, 5000]]))
    assert.deepEqual(tail.slice(1), [[1, 1600, LETTERS.slice(0, 6)], [1, 3300, LETTERS.slice(6)], [1, 5000, "뒤"]])
    // 이미 안내문 없이 나눈 줄
    const bare = await drawn(first + p(guide("안내문글") + text(LETTERS), [[0, 1600], [30, 3300]]) + p(text("뒤"), [[0, 5000]]))
    assert.deepEqual(bare.slice(1), [[1, 1600, LETTERS.slice(0, 10)], [1, 3300, LETTERS.slice(10)], [1, 5000, "뒤"]])
  })
  it("한 줄짜리와 개체 옆을 흐르는 줄은 저장된 줄 그대로다", async () => {
    const one = first + p(guide("한줄") + text("값"), [[0, 1700]]) + p(text("뒤"), [[0, 3500]])
    assert.deepEqual(await drawn(one), [[1, 0, "머리"], [1, 1700, "값"], [1, 3500, "뒤"]])
    // 우리 폭으로는 두 줄이어도 저장된 줄이 하나면 하나다
    const tight = await drawn(first + p(guide("안내문글") + text(LETTERS), [[0, 1700]]) + p(text("뒤"), [[0, 3500]]))
    assert.deepEqual(tight.map(t => t[1]), [0, 1700, 3500])
    const beside = first + p(guide(G), [[0, 1600], [13, 3200]]).replace('horzsize="10000"', 'horzsize="5000"') + p(text("뒤"), [[0, 4800]])
    assert.deepEqual((await drawn(beside)).at(-1), [1, 4800, "뒤"])
    const right = first + p(guide(G), [[0, 1600], [13, 3200], [18, 4800]], "", 5000).replace(/horzpos="0"/g, 'horzpos="5000"') + p(text("뒤"), [[0, 6400]])
    assert.deepEqual((await drawn(right)).at(-1), [1, 6400, "뒤"])
  })
  /** 오른쪽 절반을 차지하는 어울림 사각형 */
  const square = (vertOffset: number, h: number): string =>
    run(`<hp:rect textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="5000" height="${h}"/><hp:pos treatAsChar="0" flowWithText="1" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vertOffset}" horzOffset="5000"/><hp:outMargin/></hp:rect>`)
  it("같은 쪽 앞 문단에 어울림 개체가 있으면 저장된 줄 그대로고, 쪽이 바뀌면 다시 놓는다", async () => {
    const guided = (v: number): string => p(guide("안내문두줄글자"), [[0, v], [13, v + 1600]], "", 5000) + p(text(LETTERS), [[0, v + 3200], [10, v + 4800]])
    const same = await drawn(p(secPr() + square(1600, 3000) + text("머리"), [[0, 0]]) + guided(1600))
    assert.deepEqual(same, [[1, 0, "머리"], [1, 4800, LETTERS.slice(0, 10)], [1, 6400, LETTERS.slice(10)]])
    const next = await drawn(p(secPr() + square(1600, 3000) + text("머리"), [[0, 0]]) + p(text("끝"), [[0, 6400]]) + p(guide(G), [[0, 0], [18, 1600]]) + p(text("뒤"), [[0, 3200]]))
    assert.deepEqual(next.slice(-1), [[2, 1600, "뒤"]])
    // 글을 옆에 두지 않는 개체(위아래 배치, 글자처럼 취급)는 막지 않는다
    for (const [box, h] of [[square(0, 1000).replace("SQUARE", "TOP_AND_BOTTOM"), 1000], [square(0, 1000).replace('treatAsChar="0"', 'treatAsChar="1"'), 0]] as const) {
      const got = await drawn(p(secPr() + box + text("머리"), [[0, h]]) + p(guide(G), [[0, h + 1600], [18, h + 3200]]) + p(text("뒤"), [[0, h + 4800]]))
      assert.deepEqual(got.at(-1), [1, h + 3200, "뒤"])
    }
  })
  it("안내문 문단에 앵커한 어울림 개체 옆으로 올라온 글은 저장된 자리가 아니라 남은 폭에서 나눈다", async () => {
    // 20pt 글은 저장된 자리 4800 에서는 개체(4200~4800) 아래, 3200 으로 올라오면 옆이다
    const big = p(text(LETTERS.slice(0, 7)), [[0, 4800], [5, 8000]], "", undefined, 2000).replace('charPrIDRef="0"', 'charPrIDRef="1"')
    const got = await drawn(first + p(square(2600, 600) + guide(G), [[0, 1600], [26, 3200]]) + big)
    assert.equal(got[1][2], LETTERS.slice(0, 2))
  })
  it("다단 구역의 본문 문단은 저장된 줄 그대로다", async () => {
    const body = p(secPr('<hp:ctrl><hp:colPr type="NEWSPAPER" colCount="2" sameSz="1" sameGap="1000"/></hp:ctrl>') + text("머리"), [[0, 0]], "", 4500) +
      p(guide("안내문두줄글"), [[0, 1600], [12, 3200]], "", 4500) + p(text("뒤"), [[0, 4800]], "", 4500)
    assert.deepEqual((await drawn(body)).at(-1), [1, 4800, "뒤"])
  })

  const cell = (row: number, inner: string): string =>
    `<hp:tr><hp:tc borderFillIDRef="1" hasMargin="0"><hp:subList vertAlign="TOP">${inner}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${row}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="8000" height="1000"/></hp:tc></hp:tr>`
  /** 여백 없는 표(폭 80pt). 위아래 배치거나 글자처럼 취급 */
  const table = (rows: string[], h: number, inline: boolean): string =>
    run(`<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="${rows.length}" colCnt="1" borderFillIDRef="1" pageBreak="CELL"><hp:sz width="8000" height="${h}"/><hp:pos treatAsChar="${inline ? 1 : 0}" flowWithText="1" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin/><hp:inMargin left="0" right="0" top="0" bottom="0"/>${rows.join("")}</hp:tbl>`)
  const cp = (inner: string, at: [number, number][] = [[0, 0]], height?: number): string => p(inner, at, "", 8000, height)
  /** 안내문 두 줄(2600)이 저장 높이 1000 을 키운 행과 "아래" 행. 안내문이 빠지면 2000 */
  const grown = (dirty = 0): string[] => [cell(0, cp(guide(G, dirty), [[0, 0], [16, 1600]])), cell(1, cp(text("아래")))]
  it("표 칸이면 행과 표가 낮아지고, 같은 문단의 아래 표와 뒤 문단도 올라간다", async () => {
    const body = (dirty: number): string => p(secPr() + table(grown(dirty), 3600, false) + table([cell(0, cp(text("다음 표")))], 1000, false), [[0, 4600]]) + p(text("뒤"), [[0, 6200]])
    assert.deepEqual((await drawn(body(1))).slice(-3), [[1, 2600, "아래"], [1, 3600, "다음 표"], [1, 6200, "뒤"]])
    assert.deepEqual(await drawn(body(0)), [[1, 1000, "아래"], [1, 2000, "다음 표"], [1, 4600, "뒤"]])
  })
  it("글자처럼 취급하는 표는 줄 높이도 낮아지고, 표 안의 표면 바깥 표도 낮아진다", async () => {
    const host = (inner: string): string => first + p(inner, [[0, 1600]], "", undefined, 3600) + p(text("뒤"), [[0, 5800]])
    const nested = table([cell(0, cp(table(grown(), 3600, true), [[0, 0]], 3600))], 3600, true)
    for (const body of [host(table(grown(), 3600, true)), host(nested)]) assert.deepEqual(await drawn(body), [[1, 0, "머리"], [1, 2600, "아래"], [1, 4200, "뒤"]])
    // 칸에 남은 글이 두 줄이면 행은 그 두 줄만큼이고, 쪽 나누기 뒤는 그대로다
    const rest = table([cell(0, cp(guide("안내문글") + text(LETTERS), [[0, 0], [24, 1600], [32, 3200]]))], 4200, true)
    const got = await drawn(first + p(rest, [[0, 1600]], "", undefined, 4200) + p(text("뒤"), [[0, 6400]]) + p(text("새 쪽"), [[0, 0]], 'pageBreak="1"') + p(text("끝"), [[0, 1700]]))
    assert.deepEqual(got.slice(-3), [[1, 4800, "뒤"], [2, 0, "새 쪽"], [2, 1700, "끝"]])
  })
  it("칸 안 뒤 문단은 칸 안에서 올라가고, 행 높이가 그대로면 표 밖은 저장된 줄 그대로다", async () => {
    const rows = [cell(0, cp(guide(G), [[0, 0], [16, 1600]]) + cp(text("칸 뒤"), [[0, 3200]])).replace('height="1000"/></hp:tc>', 'height="4500"/></hp:tc>'), cell(1, cp(text("아래")))]
    const body = p(secPr() + table(rows, 5500, false), [[0, 0]]) + p(text("뒤"), [[0, 5600]])
    assert.deepEqual(await drawn(body), [[1, 1600, "칸 뒤"], [1, 4500, "아래"], [1, 5600, "뒤"]])
  })
  it("칸 폭은 문단 좌우 여백까지 센다", async () => {
    const narrow = `<hp:p paraPrIDRef="2">${guide(G) + text(LETTERS)}${lines([[0, 0], [6, 1600], [12, 3200], [18, 4800], [36, 6400]], 6000).replace(/horzpos="0"/g, 'horzpos="1000"')}</hp:p>`
    const got = await drawn(p(secPr() + table([cell(0, narrow)], 7400, false), [[0, 0]]))
    assert.deepEqual(got.map(t => t[2]), [LETTERS.slice(0, 6), LETTERS.slice(6, 12), LETTERS.slice(12)])
  })
  it("저장 높이가 행 합과 다른 표의 저장 높이는 고치지 않는다", async () => {
    const got = await drawn(p(secPr() + table(grown(), 5000, false) + table([cell(0, cp(text("다음 표")))], 1000, false), [[0, 6000]]))
    assert.deepEqual(got, [[1, 1000, "아래"], [1, 5000, "다음 표"]])
  })
  it("줄 기록이 없는 문단이 섞여도 된다", async () => {
    const bare = (q: string): string => q.replace(/<hp:linesegarray>(?:(?!<hp:linesegarray>).)*$/, "</hp:p>")
    const nested = first + p(table([cell(0, bare(cp(table(grown(), 3600, true), [[0, 0]], 3600)))], 3600, true), [[0, 1600]], "", undefined, 3600) + p(text("뒤"), [[0, 5800]])
    assert.deepEqual((await drawn(nested)).map(t => t[2]), ["머리", "아래", "뒤"])
    assert.deepEqual((await drawn(first + p(guide(G), [[0, 1600], [18, 3200]]) + bare(p(text("둘째"), [[0, 4800]])) + p(text("셋째"), [[0, 6400]]))).slice(1), [[1, 3200, "둘째"], [1, 4800, "셋째"]])
  })
  it("머리말과 글상자 안에서는 그 안의 뒤 글만 올라간다", async () => {
    const inner = `<hp:subList textWidth="10000" textHeight="4000" vertAlign="TOP">${p(guide(G), [[0, 0], [18, 1600]])}${p(text("안쪽"), [[0, 3200]])}</hp:subList>`
    const box = run(`<hp:rect textWrap="IN_FRONT_OF_TEXT"><hp:sz width="10000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:drawText lastWidth="10000"><hp:textMargin left="0" right="0" top="0" bottom="0"/>${inner}</hp:drawText></hp:rect>`)
    const headed = secPr(`<hp:ctrl><hp:header id="1" applyPageType="BOTH">${inner}</hp:header></hp:ctrl>`)
    for (const runs of [headed, secPr() + box]) {
      const got = await drawn(p(runs + text("첫째"), [[0, 0]]) + p(text("둘째"), [[0, 1700]]))
      assert.deepEqual(got.filter(t => t[2] !== "안쪽"), [[1, 0, "첫째"], [1, 1700, "둘째"]])
      assert.equal(got.find(t => t[2] === "안쪽")?.[1], 1600, runs.slice(0, 200))
    }
  })
  it("안내문 칸이 많은 표도 칸 수의 제곱으로 늘지 않는다", { timeout: budget(60000) }, async () => {
    const n = 4000, rows = Array.from({ length: n }, (_, r) => cell(r, cp(guide(G), [[0, 0], [16, 1600]])))
    const t0 = performance.now()
    await drawn(p(secPr() + table(rows, 2600 * n, false), [[0, 0]]) + p(text("뒤"), [[0, 1600]]))
    assert.ok(performance.now() - t0 < budget(15000), `${Math.round(performance.now() - t0)}ms`)
  })
})
