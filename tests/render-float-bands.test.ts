/**
 * 본문 온 폭을 차지하는 떠 있는 개체와 글·다른 표의 자리 (SVG 렌더). 기대값은 같은 꼴 문서를 한컴 2022·2024 에서 저장한 PDF 의 자리다:
 * 앞 문단의 표에 걸치는 뒤 문단의 표(rhwp issue10691 float-table-crosses-band 7종), 쪽 기준 위아래 배치 사각형(rhwp issue7696 page-anchored-band)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { p, pack, sectionPr } from "./helpers/line-cache-doc.js"

type Pos = { v?: number; h?: number; overlap?: boolean; flow?: boolean; rel?: string }
const pos = (o: Pos): string => `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="${o.flow === false ? 0 : 1}" allowOverlap="${o.overlap ? 1 : 0}" holdAnchorAndSO="0" vertRelTo="${o.rel ?? "PARA"}" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${o.v ?? 0}" horzOffset="${o.h ?? 0}"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>`
/** 칸 하나짜리 위아래 배치 표. 칸 글은 name */
const table = (name: string, w: number, h: number, o: Pos = {}): string =>
  `<hp:tbl id="7" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
  `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>${pos(o)}<hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
  `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${p(name, 0, { w: w - 1000 })}</hp:subList>` +
  `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`

/** 글 t 가 그려진 쪽과 기준선 y(HWPUNIT) */
function at(pages: Map<number, string>, t: string): { page: number; y: number } {
  const hit = [...pages].flatMap(([page, svg]) => [...svg.matchAll(/<text x="[^"]*" y="([-\d.]+)"[^>]*>([^<]*)<\/text>/g)].filter(m => m[2] === t).map(m => ({ page, y: +m[1] * 100 })))
  assert.equal(hit.length, 1, `"${t}" ${JSON.stringify(hit)}`)
  return hit[0]
}
const near = (a: number, b: number, what: string): void => assert.ok(Math.abs(a - b) <= 60, `${what}: ${Math.round(a)} ≠ ${b}`)

describe("앞 문단의 표에 걸치는 뒤 문단의 표", () => {
  /** 줄 0…9600 에 글 일곱 줄, 줄 11200 에 글과 표 A(오프셋 4070 → 15270…37171), 글 없는 줄 12800 에 표 B */
  const doc = (b: string, a = table("A", 42520, 21901, { v: 4070 })): Promise<Buffer> =>
    pack(p("G0", 0, { pre: sectionPr() }) + [1, 2, 3, 4, 5, 6].map(k => p(`G${k}`, 1600 * k)).join("") + p("G7", 11200, { pre: a }) + p("", 12800, { pre: b }) + p("Z", 62057))
  const place = async (b: string, a?: string): Promise<{ pages: number; a: number; b: { page: number; y: number }; top: number }> => {
    const { pageSvgs } = await renderHwpxPages(await doc(b, a))
    const ya = at(pageSvgs, "A").y
    // A 의 칸 글에서 표 위(15270)까지의 거리로 B 의 표 위를 잰다
    return { pages: pageSvgs.size, a: ya, b: at(pageSvgs, "B"), top: at(pageSvgs, "B").y - (ya - 15270) }
  }

  it("뒤 표는 앞 표 바로 아래로 밀리고 뒤 글은 저장된 줄 자리에 남는다", async () => {
    const r = await place(table("B", 42520, 24886))
    assert.deepEqual([r.pages, r.b.page], [1, 1])
    near(r.top, 37171, "표 B 위")
  })
  it("밀린 자리에서 본문 바닥을 넘으면 가르지 않고 다음 쪽 맨 위로 간다", async () => {
    const r = await place(table("B", 42520, 40000))
    assert.deepEqual([r.pages, r.b.page], [2, 2])
    near(r.top, 0, "표 B 위")
  })
  for (const [name, b, a] of [
    ["뒤 표가 겹침을 허용", table("B", 42520, 20000, { overlap: true }), undefined],
    ["앞 표가 겹침을 허용", table("B", 42520, 20000), table("A", 42520, 21901, { v: 4070, overlap: true })],
    ["뒤 표가 쪽 영역 제한을 끔", table("B", 42520, 20000, { flow: false }), undefined],
    ["오른쪽에 나란한 표", table("B", 20000, 20000, { h: 22000 }), table("A", 20000, 21901, { v: 4070 })],
    ["왼쪽에 나란한 표", table("B", 20000, 20000), table("A", 20000, 21901, { v: 4070, h: 22000 })],
    ["앞 표 위에 다 드는 표", table("B", 42520, 2400), undefined],
  ] as const) it(`밀지 않는다: ${name}`, async () => {
    const r = await place(b, a)
    assert.deepEqual([r.pages, r.b.page], [1, 1])
    near(r.top, 12800, "표 B 위")
  })
  /** 줄 11200 의 표 A(15270…37171), 뒤 문단 rest, 표 B 의 문단 b. 칸 글로 견준 B 의 표 위 */
  const after = async (rest: string, b: string): Promise<number> => {
    const { pageSvgs } = await renderHwpxPages(await pack(p("G0", 0, { pre: sectionPr() }) + p("", 11200, { pre: table("A", 20000, 21901, { v: 4070 }) }) + rest + b + p("Z", 62057)))
    return at(pageSvgs, "B").y - (at(pageSvgs, "A").y - 15270)
  }
  it("밀린 자리에서 다른 표와 겹치면 그 아래로 한 번 더 밀린다", async () => {
    // 옆에 나란한 C 는 A 보다 아래 45270 까지다
    near(await after(p("", 12800, { pre: table("C", 20000, 30000, { v: 2470, h: 22000 }) }), p("", 14400, { pre: table("B", 42520, 5000) })), 45270, "표 B 위")
    // A 위에 든 C(13300 … 14800)가 뒤 문단의 것이어도 위에 있는 표부터 본다: B 는 C 아래에서 A 에 걸쳐 A 아래로 간다
    near(await after(p("", 12800, { pre: table("C", 42520, 1500, { v: 500 }) }), p("", 13000, { pre: table("B", 42520, 1200) })), 37171, "표 B 위")
  })
  it("앞 쪽의 표나 앞 표 안에서 시작하는 표는 밀지 않는다", async () => {
    // 앞 표의 높이를 한컴보다 크게 어림했을 때다(licbyl 국민연금 연계법 시행규칙 사망신고서 한컴 PDF 2쪽)
    near(await after("", p("", 20000, { pre: table("B", 42520, 5000) })), 20000, "표 B 위")
    near(await after(p("다음 쪽", 0, { brk: "page" }), p("", 12800, { pre: table("B", 42520, 5000) })), 12800, "표 B 위")
  })
})

describe("줄 자리가 저장되지 않은 문서의 쪽 기준 위아래 배치 개체", () => {
  /** 본문 위에서 20000 에 놓인 높이 15000 사각형과 글 마흔 줄 */
  const rect = (rel: string): string => {
    const one = (name: string): string => `<hc:${name} e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>`
    return `<hp:rect id="9" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="9" ratio="0"><hp:offset x="0" y="0"/><hp:orgSz width="42520" height="15000"/><hp:curSz width="0" height="0"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="0" centerY="0" rotateimage="1"/><hp:renderingInfo>${one("transMatrix")}${one("scaMatrix")}${one("rotMatrix")}</hp:renderingInfo><hp:lineShape color="#000000" width="33" style="SOLID" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" headfill="0" tailfill="0" headSz="SMALL_SMALL" tailSz="SMALL_SMALL" outlineStyle="NORMAL" alpha="0"/><hc:pt0 x="0" y="0"/><hc:pt1 x="42520" y="0"/><hc:pt2 x="42520" y="15000"/><hc:pt3 x="0" y="15000"/><hp:sz width="42520" widthRelTo="ABSOLUTE" height="15000" heightRelTo="ABSOLUTE" protect="0"/>${pos({ v: 20000, rel, flow: false })}</hp:rect>`
  }
  const lines = async (rel: string): Promise<{ pages: number; y: number[] }> => {
    const body = (p("L0", 0, { pre: sectionPr() }) + p("L1", 0, { pre: rect(rel) }) + Array.from({ length: 38 }, (_, k) => p(`L${k + 2}`, 0)).join("")).replace(/<hp:linesegarray>.*?<\/hp:linesegarray>/gs, "")
    const { pageSvgs } = await renderHwpxPages(await pack(body), { reflow: true })
    const l0 = at(pageSvgs, "L0").y
    return { pages: pageSvgs.size, y: Array.from({ length: 40 }, (_, k) => at(pageSvgs, `L${k}`)).map(h => (h.page === 1 ? h.y - l0 : -1)) }
  }

  it("같은 쪽의 뒤 글은 띠를 피해 그 아래로 이어진다", async () => {
    const { pages, y } = await lines("PAGE")
    assert.equal(pages, 2)
    const first = y.filter(v => v >= 0)
    // 줄 높이 1000 이 20000 안에 드는 줄까지는 띠 위, 그다음 줄은 35000 부터다
    assert.ok(first.every(v => v + 1000 <= 20000 + 60 || v >= 35000 - 60), first.map(Math.round).join(" "))
    assert.ok(first.some(v => v < 20000) && first.some(v => v >= 35000 - 60))
  })
  it("줄이 저장된 문단에서 쪽이 넘어갔으면 앞 쪽의 띠는 뒤 쪽 글을 밀지 않는다", async () => {
    const bare = (s: string): string => s.replace(/<hp:linesegarray>.*?<\/hp:linesegarray>/s, "")
    const second = Array.from({ length: 14 }, (_, k) => p(`C${k}`, 1600 * k)).join("")
    const { pageSvgs } = await renderHwpxPages(await pack(p("A", 0, { pre: sectionPr() }) + bare(p("B", 0, { pre: rect("PAGE") })) + p("D", 40000) + second + bare(p("U", 0))))
    const u = at(pageSvgs, "U"), c = at(pageSvgs, "C0")
    assert.deepEqual([pageSvgs.size, c.page, u.page], [2, 2, 2])
    near(u.y - c.y, 1600 * 14, "2쪽의 다시 짠 줄")
  })
})
