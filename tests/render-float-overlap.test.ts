import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
/** 저장 줄: [글자 자리, 세로 자리, 줄 높이(기본 1000)] 목록 */
const segs = (...at: Array<[number, number, number?]>) => `<hp:linesegarray>${at.map(([t, v, h = 1000]) => `<hp:lineseg textpos="${t}" vertpos="${v}" vertsize="${h}" textheight="${h}" baseline="${h * 0.85}" spacing="600" horzpos="0" horzsize="19000"/>`).join("")}</hp:linesegarray>`
const para = (body: string, lines = "", attrs = "") => `<hp:p paraPrIDRef="0" ${attrs}><hp:run charPrIDRef="0">${body}</hp:run>${lines}</hp:p>`
const t = (s: string) => `<hp:t>${s}</hp:t>`
type Cell = { h: number; body: string }
/** 칸 하나짜리 행으로 된 떠 있는 표. sz 는 행 높이 합 */
const tbl = (rows: Cell[], o: { wrap?: string; split?: string; vo?: number; om?: number; w?: number; inline?: boolean } = {}) => {
  const om = o.om ?? 0, w = o.w ?? 19000
  return `<hp:tbl rowCnt="${rows.length}" colCnt="1" textWrap="${o.wrap ?? "TOP_AND_BOTTOM"}" pageBreak="${o.split ?? "CELL"}"><hp:sz width="${w}" height="${rows.reduce((a, r) => a + r.h, 0)}"/>` +
    `<hp:pos treatAsChar="${o.inline ? 1 : 0}" flowWithText="1" allowOverlap="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="${o.vo ?? 0}" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="${om}" bottom="${om}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/>` +
    rows.map((r, i) => `<hp:tr><hp:tc><hp:subList>${r.body}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${i}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="${r.h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`).join("") + `</hp:tbl>`
}
const row = (name: string, h: number): Cell => ({ h, body: para(t(name), segs([0, 0])) })
const pagePr = `<hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
/** 쪽 설정만 든 1쪽과 새 쪽에서 시작하는 문단: 컨트롤 자리를 0 부터 적는다 */
const newPage = (body: string, lines: string) => para(pagePr + t("머리"), segs([0, 0])) + para(body, lines, 'pageBreak="1"')
/** 본문 19000 × 39000 문서를 그려 글마다 [쪽(1부터), 본문 위에서 잰 글 밑선(HWPUNIT)] */
async function draw(body: string): Promise<{ pages: number; at: (s: string) => Array<[number, number]> }> {
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", `<hs:sec ${ns}>${body}</hs:sec>`)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return {
    pages: r.pageSvgs.size,
    at: s => [...r.pageSvgs].flatMap(([p, svg]) => [...svg.matchAll(/<text\b[^>]*\by="([\d.-]+)"[^>]*>(.*?)<\/text>/g)]
      .filter(m => m[2].replace(/<[^>]*>/g, "").includes(s)).map((m): [number, number] => [p, Math.round(Number(m[1]) * 100 - 500)])),
  }
}

describe("render: 같은 문단이나 앞 문단의 표와 겹쳐 그리던 떠 있는 표", () => {
  it("앞 줄 안쪽에 저장된 첫 줄이 새 쪽 맨 위의 제 표에 밀린 자리면 새 쪽이다: 표는 세로 오프셋을 지킨다", async () => {
    // 앞 문단: 0 에서 35000 을 차지하는 글자처럼 놓은 표 줄. 뒤 문단 첫 줄 33226 = 오프셋 2660 + 표 30000 + 바깥 여백 566
    const tall = segs([0, 0]).replace('vertsize="1000" textheight="1000" baseline="850"', 'vertsize="35000" textheight="35000" baseline="29750"')
    const r = await draw(para(pagePr + tbl([row("앞표", 35000)], { inline: true }), tall) + para(tbl([row("뒤표", 30000)], { vo: 2660, om: 283 }) + t(""), segs([0, 33226])))
    assert.equal(r.pages, 2)
    assert.deepEqual(r.at("앞표").map(x => x[0]), [1])
    assert.deepEqual(r.at("뒤표"), [[2, 2660 + 283 + 850]])
  })

  it("어울림 표가 쪽을 넘으면 같은 문단의 위아래 배치 표는 그 표 아래에서 시작한다", async () => {
    // 문단 위 1600: 어울림 표 6행 48000 은 2쪽 10701 에서 끝난다. 위아래 표 30000 은 그 아래 남은 자리에 안 들어 3쪽 맨 위
    const r = await draw(para(pagePr + t("머리"), segs([0, 0])) + para(tbl([..."가나다라마바"].map(k => row(`어울${k}`, 8000)), { wrap: "SQUARE" }) + tbl([row("위아래", 30000)], { split: "NONE" }) + t(""), segs([0, 36000])))
    assert.deepEqual(r.at("어울바").map(x => x[0]), [2])
    assert.deepEqual(r.at("위아래"), [[3, 850]])
  })

  it("글자처럼 놓은 표 뒤의 첫 위아래 배치 표가 본문보다 조금 커도 남은 자리에 안 들면 다음 쪽 맨 위다", async () => {
    const big = (s: string) => tbl([row(s, 39500)], { split: "NONE" })
    const r = await draw(newPage(tbl([row("인라인", 30000)], { inline: true }) + big("첫째") + big("둘째") + t(""), segs([0, 0], [8, 31000])))
    assert.deepEqual(r.at("인라인").map(x => x[0]), [2])
    assert.deepEqual(r.at("첫째"), [[3, 850]])
    assert.deepEqual(r.at("둘째"), [[4, 850]])
  })

  it("글 앞 표는 표 글자가 든 줄에서 잰다. 그 줄 뒤에 글이 있어도 같다", async () => {
    // 줄을 채운 글자처럼 놓은 표 10000 뒤의 빈칸이 둘째 줄 10600 으로 간다. 글 앞 표를 문단 위에 두어 앞 표를 덮었다
    const doc = (after: string) => draw(newPage(tbl([row("앞표", 10000)], { inline: true }) + t("      ") + tbl([row("글앞", 5000)], { wrap: "IN_FRONT_OF_TEXT", vo: 700 }) + t(after), segs([0, 0, 10000], [10, 10600])))
    for (const after of ["", "뒷글"]) assert.deepEqual((await doc(after)).at("글앞"), [[2, 12150]], after || "뒤 글 없음")
  })

  it("앞 쪽에 이어지는 자리로 저장된 쪽 나누기 문단은 새 쪽 맨 위에서 시작하고, 제 표에 밀린 자리면 표가 맨 위다", async () => {
    // 1600 은 5000 짜리 표에 밀린 자리가 아니라 앞 쪽 줄 다음 자리다. 뒤 문단 3200 도 그만큼 올라간다
    const doc = (v: number, next: number) => draw(para(pagePr + t("머리"), segs([0, 0])) + para(tbl([row("표글", 5000)], { wrap: "SQUARE" }) + t(""), segs([0, v]), 'pageBreak="1"') + para(t("다음"), segs([0, next])))
    const stale = await doc(1600, 3200)
    assert.deepEqual([stale.at("표글"), stale.at("다음")], [[[2, 850]], [[2, 2450]]])
    const pushed = await draw(newPage(tbl([row("표글", 5000)]) + t(""), segs([0, 5000])) + para(t("다음"), segs([0, 6600])))
    assert.deepEqual([pushed.at("표글"), pushed.at("다음")], [[[2, 850]], [[2, 7450]]])
  })

  it("글 뒤 표는 앵커 줄이 다음 쪽으로 간 줄이면 그 쪽 그 줄 자리에 놓인다", async () => {
    const r = await draw(newPage(tbl([row("앞표", 38000)], { inline: true }) + tbl([row("뒷표", 5000)], { wrap: "BEHIND_TEXT", vo: 700 }) + t(""), segs([0, 0], [8, 0])))
    assert.deepEqual(r.at("앞표").map(x => x[0]), [2])
    assert.deepEqual(r.at("뒷표"), [[3, 1550]])
  })

  it("끝 행 칸 줄이 되돌아가고 바닥이 가른 조각의 바닥과 같은 표는 첫 쪽 몫만 적힌 표다", async () => {
    // 앞 문단 끝 4600, 바깥 여백 200: 표 위 4800, 조각 바닥 = 39000 − 200 − 101 = 38699 → 저장 높이 33899. 2쪽 나머지 1000 + 여백 200 × 2 = 줄 1400
    const last: Cell = { h: 2700, body: para(t("끝행앞"), segs([0, 0])) + para(t("끝행뒤"), segs([0, 0])) }
    const r = await draw(para(pagePr + t("머리"), segs([0, 3000])) + para(tbl([row("첫행", 31199), last], { om: 200 }) + t("표 뒤 글"), segs([0, 1400])))
    assert.deepEqual(r.at("첫행").map(x => x[0]), [1])
    assert.deepEqual(r.at("끝행앞").map(x => x[0]), [1])
    assert.deepEqual(r.at("끝행뒤").map(x => x[0]), [2])
    assert.deepEqual(r.at("표 뒤 글"), [[2, 2250]])
  })

  it("밀리지 않은 줄의 안 드는 표는 다음 쪽 맨 위, 줄은 제자리다", async () => {
    const r = await draw(para(pagePr + t("머리"), segs([0, 0])) + para(t("앞글"), segs([0, 34000])) + para(tbl([row("표칸", 5000)], { split: "NONE" }) + t("자료 줄"), segs([0, 35600])) + para(t("뒷글"), segs([0, 5000])))
    assert.deepEqual(r.at("자료 줄"), [[1, 36450]])
    assert.deepEqual(r.at("표칸"), [[2, 850]])
    assert.deepEqual(r.at("뒷글"), [[2, 5850]])
  })

  it("줄을 민 것이 더 아래까지 뻗은 어울림 표면 위아래 배치 표는 문단 위에 놓인다", async () => {
    const sq = tbl([row("큰표", 20000)], { wrap: "SQUARE", vo: 5000 }).replace('allowOverlap="0"', 'allowOverlap="1"')
    const r = await draw(para(pagePr + t("머리"), segs([0, 0])) + para(tbl([row("작은표", 3000)]) + sq + t("표 뒤 글"), segs([0, 26600])))
    assert.deepEqual(r.at("작은표"), [[1, 2450]])
    assert.deepEqual(r.at("큰표"), [[1, 7450]])
    assert.deepEqual(r.at("표 뒤 글"), [[1, 27450]])
  })

  it("줄 정보 없는 문단이 글 아래로 내려 둔 표를 품으면 저장된 뒤 문단은 그 표 아래에 남는다", async () => {
    const r = await draw(para(pagePr + t("머리"), segs([0, 0])) + para(tbl([row("표칸", 6000)], { vo: 2000 }) + t("줄 없는 제목")) + para(t("뒷글"), segs([0, 9600])))
    assert.deepEqual(r.at("표칸").map(x => x[0]), [1])
    const [[, top]] = r.at("표칸"), [[page, y]] = r.at("뒷글")
    assert.equal(page, 1)
    assert.ok(y >= top + 6000, `뒷글 ${y} 표 첫 줄 ${top}`)
  })

  it("칸 안 앞 문단의 어울림 표 바닥에 저장된 줄의 표는 그 줄부터라 칸이 쪽을 넘으면 갈린다", async () => {
    // 2쪽 맨 위 틀 칸 안: 어울림 표 25000(줄 0) → 뒤 문단 줄 25000 에 앵커한 행 6000 × 4 표. 저장 높이는 첫 쪽 몫 13000 만 적혔다
    const second = tbl([..."가나다라"].map(k => row(`안쪽${k}`, 6000)), { w: 18000 }).replace('height="24000"', 'height="13000"')
    const cell: Cell = { h: 300, body: para(tbl([row("어울림", 25000)], { wrap: "SQUARE", w: 18000 }) + t(""), segs([0, 0])) + para(second + t(""), segs([0, 25000])) }
    const r = await draw(newPage(tbl([cell]) + t(""), segs([0, 0])) + para(t("뒷글"), segs([0, 12000])))
    assert.equal(r.pages, 3)
    assert.deepEqual(r.at("안쪽가"), [[2, 25850]])
    assert.deepEqual(r.at("안쪽라").map(x => x[0]), [3])
    assert.deepEqual(r.at("뒷글"), [[3, 12850]])
  })
})
