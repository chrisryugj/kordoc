/**
 * 글을 밀지 않는 문단 기준 개체(글 앞·글 뒤)의 자리. 기대값은 한글 맥 12.30 화면에서 잰 규칙이다:
 * 기준은 개체가 든 줄의 위, 첫 줄이면 거기서 문단 위 간격만큼 위. 줄이 위아래 배치 개체에 밀렸으면 쪽 영역 제한을 끈 것(flowWithText 0)만 밀린 자리.
 * 칸 안에서 제한을 끈 개체는 표 글자가 든 본문 줄이 기준이고, 표가 다음 쪽으로 넘어가도 그 줄의 쪽에 그린다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const paraPr = (id: number, prev: number): string => `<hh:paraPr id="${id}"><hh:align horizontal="LEFT"/><hh:margin><hc:prev value="${prev}" unit="HWPUNIT"/></hh:margin></hh:paraPr>`
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties><hh:paraProperties>${paraPr(0, 0)}${paraPr(1, 2000)}</hh:paraProperties></hh:head>`

// 본문 왼쪽 1000·위 2000, 본문 높이 20000
const LEFT = 1000, TOP = 2000
const line = (textpos: number, v: number, h = 0): string => `<hp:lineseg textpos="${textpos}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="${h}" horzsize="18000"/>`
const t = (s: string): string => `<hp:run charPrIDRef="0"><hp:t>${s}</hp:t></hp:run>`
const p = (body: string, lines: string, para = 0): string => `<hp:p paraPrIDRef="${para}">${body}<hp:linesegarray>${lines}</hp:linesegarray></hp:p>`
/** 떠 있는 사각형(채움색으로 찾는다) */
const box = (color: string, flow: 0 | 1, { wrap = "IN_FRONT_OF_TEXT", v = 0, x = 0, h = 500 } = {}): string =>
  `<hp:run charPrIDRef="0"><hp:rect textWrap="${wrap}"><hp:sz width="700" height="${h}"/><hp:pos treatAsChar="0" flowWithText="${flow}" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="${v}" horzOffset="${x}"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:lineShape color="#000000" width="0" style="NONE"/><hc:fillBrush><hc:winBrush faceColor="${color}"/></hc:fillBrush>` +
  `<hc:pt0 x="0" y="0"/><hc:pt1 x="700" y="0"/><hc:pt2 x="700" y="${h}"/><hc:pt3 x="0" y="${h}"/></hp:rect></hp:run>`
const cell = (row: number, sub: string, h: number): string => `<hp:tr><hp:tc><hp:subList vertAlign="TOP">${sub}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${row}"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
  `<hp:cellSz width="10000" height="${h}"/><hp:cellMargin left="200" right="200" top="100" bottom="100"/></hp:tc></hp:tr>`
const table = (cells: string[], h: number): string => `<hp:run charPrIDRef="0"><hp:tbl rowCnt="${cells.length}" colCnt="1" textWrap="TOP_AND_BOTTOM" pageBreak="CELL"><hp:sz width="10000" height="${h * cells.length}"/>` +
  `<hp:pos treatAsChar="0" flowWithText="1" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${cells.map((c, r) => cell(r, c, h)).join("")}</hp:tbl></hp:run>`

/** 색마다 그려진 쪽(1부터)과 왼쪽 위(HWPUNIT, 본문 왼쪽 위에서) */
async function places(body: string, sec = ""): Promise<Record<string, number[]>> {
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="24000"><hp:margin header="0" footer="0" left="${LEFT}" right="1000" top="${TOP}" bottom="2000"/></hp:pagePr></hp:secPr>${sec}</hp:run>${t("앞")}<hp:linesegarray>${line(0, 0)}</hp:linesegarray></hp:p>${body}</hs:sec>`)
  const out: Record<string, number[]> = {}
  for (const [page, svg] of (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs) {
    for (const m of svg.matchAll(/<(?:rect|polygon|path)\b[^>]*fill="(#[0-9A-F]{6})"[^>]*>/gi)) {
      const xy = /points="(-?[\d.]+)[ ,](-?[\d.]+)/.exec(m[0]) ?? /\bd="M\s*(-?[\d.]+)[ ,](-?[\d.]+)/.exec(m[0]) ?? [0, /\bx="(-?[\d.]+)/.exec(m[0])?.[1], /\by="(-?[\d.]+)/.exec(m[0])?.[1]]
      out[m[1]] = [page, Math.round(Number(xy[1]) * 100) - LEFT, Math.round(Number(xy[2]) * 100) - TOP]
    }
  }
  return out
}
const RED = "#FF0000", BLUE = "#0000FF"

describe("render: 글을 밀지 않는 문단 기준 개체의 기준 줄", () => {
  it("둘째 줄에 든 개체는 뒤에 글이 있어도 둘째 줄 위가 기준이다", async () => {
    const r = await places(p(t("가나다라마바") + box(RED, 0) + box(BLUE, 1, { v: 300 }) + t("사아자차"), line(0, 1600) + line(4, 3200)))
    assert.deepEqual([r[RED], r[BLUE]], [[1, 0, 3200], [1, 0, 3500]])
  })
  it("첫 줄에 든 개체는 문단 위 간격 앞(문단 영역 위)이 기준이다", async () => {
    const r = await places(p(t("가") + box(RED, 0) + box(BLUE, 1) + t("나"), line(0, 3600), 1))
    assert.deepEqual([r[RED], r[BLUE]], [[1, 0, 1600], [1, 0, 1600]])
  })
  it("위아래 배치 개체에 밀린 줄: 제한을 끈 개체는 밀린 줄 위, 켠 개체는 밀리기 전 자리", async () => {
    const r = await places(p(t("가") + box("#00FF00", 1, { wrap: "TOP_AND_BOTTOM", h: 3000 }) + box(RED, 0) + box(BLUE, 1) + t("나"), line(0, 4600)))
    assert.deepEqual([r[RED], r[BLUE]], [[1, 0, 4600], [1, 0, 1600]])
  })
  it("음수 오프셋은 제한을 끈 개체만 줄 위로 올라간다", async () => {
    const r = await places(p(t("가나다라마바") + box(RED, 0, { v: -700 }) + box(BLUE, 1, { v: -700 }), line(0, 1600) + line(4, 3200)))
    assert.deepEqual([r[RED], r[BLUE]], [[1, 0, 2500], [1, 0, 3200]])
  })
  it("새 단 첫 줄에 든 개체는 앞 단 끝이 아니라 그 단 맨 위가 기준이다", async () => {
    const cols = '<hp:ctrl><hp:colPr type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="1" sameGap="1000"/></hp:ctrl>'
    const first = p(t("가".repeat(40)), Array.from({ length: 11 }, (_, i) => line(i * 3, 1600 * (i + 1))).join(""))
    const r = await places(first + p(t("나") + box(RED, 0) + box(BLUE, 1) + t("다"), line(0, 0, 9500)), cols)
    assert.deepEqual([r[RED], r[BLUE]], [[1, 9500, 0], [1, 9500, 0]])
  })
})

describe("render: 칸 안에서 쪽 영역 제한을 끈 글 앞 개체", () => {
  const inCell = (obj: string): string => p(t("칸") + obj, line(0, 0))
  it("칸이 아니라 표 글자가 든 본문 줄·본문 왼쪽이 기준이고, 켠 개체는 칸 안이 기준이다", async () => {
    const r = await places(p(table([inCell(""), inCell(box(RED, 0, { v: 450, x: 900 }) + box(BLUE, 1, { v: 450, x: 900 }))], 2000), line(0, 5600)))
    assert.deepEqual(r[RED], [1, 900, 5600 + 450], "표가 밀어낸 줄 위")
    assert.deepEqual(r[BLUE], [1, 200 + 900, 1600 + 2000 + 100 + 450], "둘째 행 칸 안")
  })
  it("표가 다음 쪽으로 넘어가면 둘째 쪽 칸의 개체도 표 글자가 든 줄의 쪽에 그린다", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => inCell(i === 11 ? box(RED, 0, { v: 450, x: 900 }) + box(BLUE, 1, { x: 900 }) : ""))
    const r = await places(p(table(rows, 2000), line(0, 1600)))
    assert.equal(r[RED][0], 1, "제한을 끈 개체는 표가 시작한 쪽")
    assert.equal(r[BLUE][0], 2, "켠 개체는 칸이 있는 쪽")
  })
})
