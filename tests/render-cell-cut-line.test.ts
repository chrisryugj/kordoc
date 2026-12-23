/**
 * 셀 나눔선(표 서식 breakCellSeparateLine): 쪽에서 잘린 칸의 자른 자리에 칸 테두리 대신 표 서식의 대각선 선을 긋고, 선이 없으면 비운다
 * (한컴 PDF: rhwp 16418295_square_rowbreak_table 1·2쪽은 선 없음, tac_object_host_line_height 는 칸 0.12mm·나눔선 0.1mm 에서 0.24pt)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
/** cut: 셀 나눔선 켬, diag: 대각선 선, side: 네 변 선 */
const fill = (id: number, cut: number, diag: string, side = "NONE"): string => {
  const edge = (k: string, type: string, w = "0.4 mm", color = "#000000"): string => `<hh:${k} type="${type}" width="${w}" color="${color}"/>`
  return `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="${cut}">${["leftBorder", "rightBorder", "topBorder", "bottomBorder"].map(k => edge(k, side)).join("")}${diag ? edge("diagonal", diag, "0.1 mm", "#FF0000") : ""}</hh:borderFill>`
}
const [CELL, OFF, BLANK, LINE, HEAD] = [1, 2, 3, 4, 5]
const head = `<hh:head ${ns}><hh:borderFills>${fill(CELL, 0, "", "SOLID")}${fill(OFF, 0, "SOLID")}${fill(BLANK, 1, "")}${fill(LINE, 1, "SOLID")}${fill(HEAD, 0, "", "SOLID").replace(/#000000/g, "#0000FF")}</hh:borderFills>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const run = (inner: string): string => `<hp:run charPrIDRef="0">${inner}</hp:run>`
const p = (inner: string, v: number): string =>
  `<hp:p paraPrIDRef="0">${inner}<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="5000"/></hp:linesegarray></hp:p>`
/** n 줄짜리 칸. 쪽에는 다섯 줄이 들고 여섯째 줄부터 다음 쪽이다 */
const cell = (ca: number, ra: number, rs: number, n: number, extra = "", inner?: string): string =>
  `<hp:tc borderFillIDRef="${CELL}" hasMargin="0" ${extra}><hp:subList vertAlign="TOP">${inner ?? Array.from({ length: n }, (_, k) => p(run(`<hp:t>글${k}</hp:t>`), (k % 5) * 1600)).join("")}</hp:subList>` +
  `<hp:cellAddr colAddr="${ca}" rowAddr="${ra}"/><hp:cellSpan colSpan="1" rowSpan="${rs}"/><hp:cellSz width="5000" height="${rs * 1000}"/></hp:tc>`
const table = (own: number, rows: string[], cols = 1, attrs = ""): string =>
  run(`<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="${rows.length}" colCnt="${cols}" borderFillIDRef="${own}" pageBreak="CELL" ${attrs}><hp:sz width="${cols * 5000}" height="${rows.length * 1000}"/><hp:pos treatAsChar="0" flowWithText="1" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin/><hp:inMargin left="0" right="0" top="0" bottom="0"/>${rows.map(r => `<hp:tr>${r}</hp:tr>`).join("")}</hp:tbl>`)

/** 쪽마다 [맨 위 가로선들, 맨 아래 가로선들, 그 사이 가로선들]. 선은 "x1-x2 굵기 색" */
async function cuts(tbl: string): Promise<[string[], string[], string[]][]> {
  const secPr = run(`<hp:secPr><hp:pagePr width="12000" height="9000"><hp:margin header="0" footer="0" left="1000" right="1000" top="500" bottom="500"/></hp:pagePr></hp:secPr>`)
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${p(secPr + tbl, 0)}</hs:sec>`)
  return [...(await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.values()].map(svg => {
    const a = (s: string, k: string): string => new RegExp(` ${k}="([^"]*)"`).exec(s)![1]
    const ls = [...String(svg).matchAll(/<line[^>]*\/>/g)].map(m => m[0]), ys = ls.filter(l => a(l, "x1") === a(l, "x2")).flatMap(l => [+a(l, "y1"), +a(l, "y2")])
    const top = Math.min(...ys), end = Math.max(...ys), at = (on: (y: number) => boolean): string[] => ls.filter(l => a(l, "y1") === a(l, "y2") && on(+a(l, "y1")))
      .map(l => `${Math.round(+a(l, "x1"))}-${Math.round(+a(l, "x2"))} ${(+a(l, "stroke-width")).toFixed(2)} ${a(l, "stroke")}`).sort()
    return [at(y => y < top + 0.5), at(y => y > end - 0.5), at(y => y >= top + 0.5 && y <= end - 0.5)]
  })
}
const EDGE = "9-61 1.13 #000000", CUT = "9-61 0.28 #FF0000"

describe("render: 셀 나눔선", () => {
  const one = (own: number): string => table(own, [cell(0, 0, 1, 7)])
  it("나눔선을 안 쓰는 표는 자른 자리에도 칸 테두리를 긋는다", async () => {
    assert.deepEqual(await cuts(one(OFF)), [[[EDGE], [EDGE], []], [[EDGE], [EDGE], []]])
  })
  it("나눔선을 쓰는 표는 자른 자리에 표 서식의 대각선 선을, 선이 없으면 아무것도 긋지 않는다", async () => {
    assert.deepEqual(await cuts(one(LINE)), [[[EDGE], [CUT], []], [[CUT], [EDGE], []]])
    assert.deepEqual(await cuts(one(BLANK)), [[[EDGE], [], []], [[], [EDGE], []]])
  })
  it("세 쪽에 걸친 칸은 가운데 쪽 위아래가 모두 자른 자리다", async () => {
    assert.deepEqual(await cuts(table(BLANK, [cell(0, 0, 1, 12)])), [[[EDGE], [], []], [[], [], []], [[], [EDGE], []]])
  })
  it("병합 칸이 잘려도 그 쪽에서 끝난 옆 칸과 다음 쪽에서 시작한 옆 칸은 제 테두리다", async () => {
    const got = await cuts(table(BLANK, [cell(0, 0, 2, 7) + cell(1, 0, 1, 5), cell(1, 1, 1, 2)], 2))
    assert.deepEqual([got[0][1], got[1][0]], [["59-111 1.13 #000000"], ["59-111 1.13 #000000"]])
  })
  it("되풀이한 머리 행은 제 테두리다", async () => {
    const top = cell(0, 0, 1, 1, 'header="1"').replace(`borderFillIDRef="${CELL}"`, `borderFillIDRef="${HEAD}"`), blue = EDGE.replace("#000000", "#0000FF")
    const got = await cuts(table(BLANK, [top, cell(0, 1, 1, 9)], 1, 'repeatHeader="1"'))
    // 머리 행의 위 변과 아래 변은 두 쪽 모두 제 테두리, 그 아래 칸은 시작한 쪽에만 위 변이 있다
    assert.deepEqual([got[0], got[1][0], got[1][2]], [[[blue], [], [EDGE, blue]], [blue], [blue]])
  })
  it("되풀이한 머리 행 바로 아래는 머리 행의 선만 긋는다. 머리 행이 처음 놓인 쪽에서는 아래 칸의 위 변도 긋는다", async () => {
    // 한컴 PDF: 두 선이 다른 2,406칸(새 행 1,252·이어진 칸 1,154). 표본 1342000 의 겹줄 머리 행 아래에 칸 선이 하나 더 있었다
    const top = cell(0, 0, 1, 1, 'header="1"').replace(`borderFillIDRef="${CELL}"`, `borderFillIDRef="${HEAD}"`), blue = EDGE.replace("#000000", "#0000FF")
    const cutRow = [cell(0, 1, 1, 9)], newRow = [cell(0, 1, 1, 4).replace('height="1000"/></hp:tc>', 'height="6500"/></hp:tc>'), cell(0, 2, 1, 2)]
    for (const own of [OFF, BLANK, LINE]) for (const rows of [cutRow, newRow]) {
      const got = await cuts(table(own, [top, ...rows], 1, 'repeatHeader="1"'))
      assert.equal(got.length, 2)
      assert.deepEqual([got[0][2], got[1][0], got[1][2]], [[EDGE, blue], [blue], [blue]], `${own} ${rows.length}`)
    }
    // 머리 행이 둘이면 사이 선은 그대로 두고 둘째 행 바로 아래만
    const two = [top, top.replace('rowAddr="0"', 'rowAddr="1"'), cell(0, 2, 1, 8)]
    for (const own of [OFF, BLANK]) assert.deepEqual((await cuts(table(own, two, 1, 'repeatHeader="1"')))[1], [[blue], [EDGE], [blue, blue]], `${own}`)
    // 그 아래 행부터는 두 칸의 선을 모두 긋는다
    const last = cell(0, 3, 1, 1).replace(`borderFillIDRef="${CELL}"`, `borderFillIDRef="${HEAD}"`)
    assert.deepEqual((await cuts(table(OFF, [top, ...newRow, last], 1, 'repeatHeader="1"')))[1], [[blue], [blue], [EDGE, blue, blue]])
  })
  it("표 안의 표는 제 표 서식을 따른다", async () => {
    const nest = (outer: number, inner: number): string => table(outer, [cell(0, 0, 1, 0, "", p(table(inner, [cell(0, 0, 1, 7)]), 0))])
    // 둘째 쪽 맨 위는 바깥 칸과 안쪽 칸의 자른 자리다
    for (const [outer, inner, want] of [[BLANK, BLANK, []], [BLANK, LINE, [CUT]], [OFF, LINE, [CUT, EDGE]], [LINE, OFF, [CUT, EDGE]]] as const)
      assert.deepEqual((await cuts(nest(outer, inner)))[1][0], want, `${outer} ${inner}`)
  })
})
