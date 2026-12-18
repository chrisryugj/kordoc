import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { parse } from "../src/index.js"

// #399: 한 문단에 앵커한 위아래 배치 표 여럿(제안요청서 성능 요구사항 PER-005·006·007)이 쪽을 넘을 때 앞 표와 같은 자리에 겹쳐 그려지던 것.
// 제보 파일과 같은 꼴(조판 캐시 있음): 빈 앵커 문단 P1 의 표 T1 은 제자리 줄 아래로 뻗고, 빈 앵커 문단 P2 의 표 T2·T3·T4 는 차례로 쌓인다.
// 한컴 저장 줄: P2 줄 = T1 바닥 + T2(앞 표 아래에 든 표만 줄을 민다), 남은 자리에 안 드는 T3 은 다음 쪽 맨 위, T4 는 그 아래(세로 오프셋 932 는 앞 표 아래로 쌓여 묻힌다).
// 다음 쪽 첫 빈 문단 P3 줄 = T3 + T4
const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const face = `<hh:font id="0" face="굴림체" type="TTF"/>`
const edge = (side: string) => `<hh:${side}Border type="SOLID" width="0.12 mm" color="#000000"/>`
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL">${face}</hh:fontface><hh:fontface lang="LATIN">${face}</hh:fontface></hh:fontfaces>` +
  `<hh:borderFills><hh:borderFill id="1">${["left", "right", "top", "bottom"].map(edge).join("")}</hh:borderFill></hh:borderFills>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const MT = 5669, BODY_H = 84188 - 5669 - 4252, OM = 141, ROW = 2000
const seg = (v: number, w = 49000) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${w}" flags="393216"/>`

/** 이름 name 의 rows 행 1열 위아래 배치 표(행 2000, 칸 글 "name-r") */
function tbl(name: string, rows: number, vertOffset = 0): string {
  const cell = (r: number) => `<hp:tr><hp:tc borderFillIDRef="1"><hp:subList vertAlign="CENTER"><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${name}-${r}</hp:t></hp:run>` +
    `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="46000" flags="393216"/></hp:linesegarray></hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="47000" height="${ROW}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr>`
  return `<hp:tbl id="${name}" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" pageBreak="CELL" repeatHeader="1" rowCnt="${rows}" colCnt="1" cellSpacing="0" borderFillIDRef="1">` +
    `<hp:sz width="47000" widthRelTo="ABSOLUTE" height="${rows * ROW}" heightRelTo="ABSOLUTE"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vertOffset}" horzOffset="0"/>` +
    `<hp:outMargin left="${OM}" right="${OM}" top="${OM}" bottom="${OM}"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>${[...Array(rows).keys()].map(cell).join("")}</hp:tbl>`
}
const whole = (rows: number) => OM + rows * ROW + OM

/** 표 행 수: T1 20(40282), T2 15(30282). 앵커 쪽 41882 + 30282 = 72164 ≤ 74267, T3 15 는 안 들어 다음 쪽, T4 10 은 그 아래 */
const R = { t1: 20, t2: 15, t3: 15, t4: 10 }
const p1Line = 1600, p2Line = p1Line + whole(R.t1) + whole(R.t2), p3Line = whole(R.t3) + whole(R.t4)

async function doc(cache = true): Promise<Uint8Array> {
  const ls = (v: number) => cache ? `<hp:linesegarray>${seg(v)}</hp:linesegarray>` : ""
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84188"><hp:margin header="0" footer="0" gutter="0" left="5669" right="4252" top="${MT}" bottom="4252"/></hp:pagePr></hp:secPr>`
  const sec = `<hs:sec ${ns}>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>Head</hp:t></hp:run>${ls(0)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl("T1", R.t1)}<hp:t/></hp:run>${ls(p1Line)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl("T2", R.t2)}${tbl("T3", R.t3)}${tbl("T4", R.t4, 932)}<hp:t/></hp:run>${ls(p2Line)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"/>${ls(p3Line)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>Tail</hp:t></hp:run>${ls(p3Line + 1600)}</hp:p></hs:sec>`
  const z = new JSZip()
  z.file("mimetype", "application/hwp+zip")
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return z.generateAsync({ type: "uint8array" })
}

/** 대조군: 앞 줄 끝(1600)부터 쌓은 표 둘의 바닥에 줄이 있다(70164, 둘째 표 하나 더는 안 드는 자리). 둘 다 앵커 쪽 */
async function docSame(): Promise<Uint8Array> {
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84188"><hp:margin header="0" footer="0" gutter="0" left="5669" right="4252" top="${MT}" bottom="4252"/></hp:pagePr></hp:secPr>`
  const sec = `<hs:sec ${ns}>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>Head</hp:t></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray></hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl("T1", 20)}${tbl("T2", 14)}<hp:t/></hp:run><hp:linesegarray>${seg(1600 + whole(20) + whole(14))}</hp:linesegarray></hp:p></hs:sec>`
  const z = new JSZip()
  z.file("mimetype", "application/hwp+zip")
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return z.generateAsync({ type: "uint8array" })
}

/** 첫 표부터 안 드는 꼴(한컴 PDF 연구 노트): 줄 = 앞 문단 표 바닥(69882), T2·T3 은 모두 다음 쪽 맨 위부터, 뒤 글은 그 아래 */
async function docNone(): Promise<Uint8Array> {
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84188"><hp:margin header="0" footer="0" gutter="0" left="5669" right="4252" top="${MT}" bottom="4252"/></hp:pagePr></hp:secPr>`
  const floor = 1600 + whole(34)
  const sec = `<hs:sec ${ns}>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>Head</hp:t></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray></hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl("T1", 34)}<hp:t/></hp:run><hp:linesegarray>${seg(1600)}</hp:linesegarray></hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl("T2", 4)}${tbl("T3", 5, 1275)}<hp:t/></hp:run><hp:linesegarray>${seg(floor)}</hp:linesegarray></hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>Tail</hp:t></hp:run><hp:linesegarray>${seg(whole(4) + whole(5))}</hp:linesegarray></hp:p></hs:sec>`
  const z = new JSZip()
  z.file("mimetype", "application/hwp+zip")
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return z.generateAsync({ type: "uint8array" })
}

/** 쪽마다 표 이름별 칸 글 기준선 y 범위 */
function tableRows(pages: Map<number, string>): Map<string, { page: number; y0: number; y1: number }[]> {
  const out = new Map<string, { page: number; y0: number; y1: number }[]>()
  for (const [page, svg] of pages) for (const m of svg.matchAll(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>(T\d)-\d+<\/text>/g)) {
    const list = out.get(m[2]) ?? []
    const y = +m[1], last = list.find(e => e.page === page)
    if (last) { last.y0 = Math.min(last.y0, y); last.y1 = Math.max(last.y1, y) } else list.push({ page, y0: y, y1: y })
    out.set(m[2], list)
  }
  return out
}

describe("#399 한 문단의 쌓인 위아래 배치 표가 쪽을 넘을 때", () => {
  it("조판 캐시: 앞 문단 표 아래에서 쌓기 시작하고, 남은 자리에 안 드는 표는 다음 쪽 맨 위, 뒤 표는 그 아래로 이어진다", async () => {
    const { pageSvgs } = await renderHwpxPages(await doc())
    assert.equal(pageSvgs.size, 2)
    const rows = tableRows(pageSvgs)
    const at = (name: string) => { const r = rows.get(name) ?? []; assert.equal(r.length, 1, `${name} 쪽 ${JSON.stringify(r)}`); return r[0] }
    const [t1, t2, t3, t4] = ["T1", "T2", "T3", "T4"].map(at)
    assert.deepEqual([t1.page, t2.page, t3.page, t4.page], [1, 1, 2, 2])
    // 칸 글 첫 기준선 = 표 위 + 행 안 자리. 표 위끼리 비교한다(같은 행 꼴)
    const pt = (v: number) => v / 100
    assert.ok(Math.abs(t2.y0 - t1.y0 - pt(whole(R.t1))) < 0.5, `T2 는 T1 아래: T1 ${t1.y0}, T2 ${t2.y0}`)
    assert.ok(Math.abs(t4.y0 - t3.y0 - pt(whole(R.t3))) < 0.5, `T4 는 T3 아래: T3 ${t3.y0}, T4 ${t4.y0}`)
    // T3 은 다음 쪽 본문 위 + 바깥 위 여백(첫 행 글은 표 위에서 T1 과 같은 거리)
    assert.ok(Math.abs((t3.y0 - pt(MT + OM)) - (t1.y0 - pt(MT + p1Line + OM))) < 0.5, `T3 위 ${t3.y0}`)
    // 뒤 글 "Tail" 은 둘째 쪽 T4 아래
    const tail = [...(pageSvgs.get(2) ?? "").matchAll(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>Tail<\/text>/g)].map(m => +m[1])
    assert.equal(tail.length, 1)
    assert.ok(tail[0] > t4.y1, `Tail ${tail[0]} 은 T4 끝 ${t4.y1} 아래`)
    assert.ok(BODY_H > p2Line)
  })

  it("조판 캐시 없음(다시 짜기): 한컴 저장 줄과 같은 자리, 줄은 앵커 쪽에 든 표 아래, 다음 쪽 글은 넘어간 표 아래", async () => {
    const cached = tableRows((await renderHwpxPages(await doc())).pageSvgs)
    const { pageSvgs } = await renderHwpxPages(await doc(false))
    assert.equal(pageSvgs.size, 2)
    assert.deepEqual([...tableRows(pageSvgs)], [...cached])
    const tail = [...(pageSvgs.get(2) ?? "").matchAll(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>Tail<\/text>/g)].map(m => +m[1])
    assert.equal(tail.length, 1)
    assert.ok(tail[0] > cached.get("T4")![0].y1)
    const r = await parse(await doc(false), { reflowPages: true })
    assert.equal(r.metadata?.pageMode, "reflow")
    assert.deepEqual(["T1", "T2", "T3", "T4"].map(n => r.blocks.find(b => b.type === "table" && JSON.stringify(b.table).includes(`${n}-0`))?.pageNumber), [1, 1, 2, 2])
  })

  it("대조군: 줄이 앞 줄 끝부터 쌓은 표 모두의 바닥이면 표는 앵커 쪽에 남는다(렌더·parse 모두 1쪽)", async () => {
    const { pageSvgs } = await renderHwpxPages(await docSame())
    assert.equal(pageSvgs.size, 1)
    const rows = tableRows(pageSvgs)
    const t1 = rows.get("T1")![0], t2 = rows.get("T2")![0]
    assert.ok(Math.abs(t2.y0 - t1.y0 - whole(20) / 100) < 0.5, `T2 는 T1 바로 아래: ${t1.y0}, ${t2.y0}`)
    const r = await parse(await docSame())
    assert.equal(r.metadata?.pageCount, 1)
    assert.deepEqual(["T1", "T2"].map(n => r.blocks.find(b => b.type === "table" && JSON.stringify(b.table).includes(`${n}-0`))?.pageNumber), [1, 1])
  })

  it("줄이 앞 문단 표 바닥이고 첫 표부터 안 들면 쌓인 표 모두 다음 쪽 맨 위부터 차례로", async () => {
    const { pageSvgs } = await renderHwpxPages(await docNone())
    assert.equal(pageSvgs.size, 2)
    const rows = tableRows(pageSvgs)
    const [t1, t2, t3] = ["T1", "T2", "T3"].map(n => { const r = rows.get(n) ?? []; assert.equal(r.length, 1, `${n} ${JSON.stringify(r)}`); return r[0] })
    assert.deepEqual([t1.page, t2.page, t3.page], [1, 2, 2])
    assert.ok(Math.abs((t2.y0 - (MT + OM) / 100) - (t1.y0 - (MT + 1600 + OM) / 100)) < 0.5, `T2 는 둘째 쪽 맨 위: ${t2.y0}`)
    assert.ok(Math.abs(t3.y0 - t2.y0 - whole(4) / 100) < 0.5, `T3 는 T2 바로 아래: ${t2.y0}, ${t3.y0}`)
  })

  it("parse: 다음 쪽으로 간 쌓인 표 블록과 쪽별 사영은 다음 쪽", async () => {
    const r = await parse(await doc())
    assert.equal(r.metadata?.pageCount, 2)
    const pageOf = (name: string) => r.blocks.find(b => b.type === "table" && JSON.stringify(b.table).includes(`${name}-0`))?.pageNumber
    assert.deepEqual(["T1", "T2", "T3", "T4"].map(pageOf), [1, 1, 2, 2])
    const md = (n: number) => r.pages?.find(pg => pg.pageNumber === n)?.markdown ?? ""
    assert.deepEqual(["T1", "T2", "T3", "T4"].map(n => [md(1).includes(`${n}-0`), md(2).includes(`${n}-0`)]), [[true, false], [true, false], [false, true], [false, true]])
  })
})
