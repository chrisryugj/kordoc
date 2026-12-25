/**
 * 저장된 줄 자리만으로는 쪽을 알 수 없는 표의 쪽 수 (HWP·HWPX 파서). 기대값은 같은 꼴 문서를 한컴에서 저장한 PDF 의 쪽 수이고,
 * 렌더(render/table-pages.ts·svg-section.ts)와 같은 판정이다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { cellLines } from "../src/hwp-table-lines.js"
import { followerNextPage, inGapAbove } from "../src/hwp-table-page.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { hwpCachedPages, longTable, p, pack, readBoth, sectionPr } from "./helpers/line-cache-doc.js"

/** 칸 하나짜리 표. inner: 칸 문단들 */
const table = (w: number, h: number, inner: string, o: { split?: string; inline?: boolean; rel?: string; align?: string } = {}): string =>
  `<hp:tbl id="7" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="${o.split ?? "NONE"}" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
  `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>` +
  `<hp:pos treatAsChar="${o.inline ? 1 : 0}" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="${o.rel ?? "PARA"}" horzRelTo="PARA" vertAlign="${o.align ?? "TOP"}" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
  `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${inner}</hp:subList>` +
  `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
/** 자리 v 에 저장된 줄 하나짜리 칸 문단들 */
const lines = (...v: number[]): string => v.map(x => p("칸 글", x, { w: 20000 })).join("")
/** 높이가 h 인 줄(글자처럼 놓은 개체의 줄) */
const tall = (para: string, h: number): string => para.replace(/(.*)vertsize="\d+" textheight="\d+"/s, `$1vertsize="${h}" textheight="${h}"`)
const head = p("제목", 0, { pre: sectionPr() })

const pagesOf = async (body: string): Promise<number[]> => {
  const { hwpx, hwp } = await readBoth(body, r => r.metadata!.pageCount!)
  return [hwpx, hwp, (await renderHwpxPages(await pack(body))).pageSvgs.size]
}

describe("쪽에서 가르지 않는 표", () => {
  // licbyl 5·18민주유공자 교육지원 신청서 한컴 PDF 2쪽: 둘째 쪽 표의 칸 글이 2단이라 3쪽으로 나왔다
  const twoColumns = lines(0, 1600, 3200, 0, 1600, 3200)
  it("칸 안에서 줄이 되돌아가도 쪽이 늘지 않는다: 나누지 않는 표", async () => {
    assert.deepEqual(await pagesOf(head + p("", 1600, { pre: table(42000, 6000, twoColumns) }) + p("끝", 9200)), [1, 1, 1])
  })
  it("칸 안에서 줄이 되돌아가도 쪽이 늘지 않는다: 글자처럼 놓은 표", async () => {
    assert.deepEqual(await pagesOf(head + tall(p("", 1600, { pre: table(42000, 6000, twoColumns, { split: "CELL", inline: true }) }), 6000) + p("끝", 8200)), [1, 1, 1])
  })
})

describe("칸 안 중첩 표가 쪽을 여럿 넘는 표", () => {
  /** 높이 2000 인 행 62개. 저장 높이는 첫 쪽 몫 10000 */
  const nested = (() => {
    const one = table(40000, 2000, p("칸", 0, { w: 39000 }), { split: "CELL" })
    const row = one.slice(one.indexOf("<hp:tr>"), one.indexOf("</hp:tbl>"))
    return one.replace(row, Array.from({ length: 62 }, (_, r) => row.replace('rowAddr="0"', `rowAddr="${r}"`)).join("")).replace('rowCnt="1"', 'rowCnt="62"').replace('height="2000" heightRelTo', 'height="10000" heightRelTo')
  })()
  // rhwp kaf_table_section 한컴 PDF 44쪽: 중첩 표 뒤 칸 문단이 끝 쪽 자리에 저장돼 중첩 표가 차지한 쪽이 빠졌다
  it("뒤 칸 문단이 끝 쪽 자리에 저장돼도 중첩 표의 쪽을 모두 넣는다", async () => {
    const outer = table(42000, 11600, p("", 0, { pre: nested, w: 41000 }) + p("칸 끝", 50000, { w: 41000 }), { split: "CELL" })
    const body = head + Array.from({ length: 33 }, (_, k) => p("글", 1600 * (k + 1))).join("") + p("", 54400, { pre: outer })
    const { hwpx, hwp } = await readBoth(body, r => r.metadata!.pageCount!)
    assert.deepEqual([hwpx, hwp], [3, 3])
  })
  it("뒤 칸 문단이 행을 다 쌓은 높이 아래에 저장됐으면 캐시가 이미 중첩 표를 담았다", () => {
    const seg = (v: number) => ({ v, vs: 1000, th: 1000, sp: 600, hs: 40000 })
    const cell = (row: number, height: number, paras: object[]) => ({ row, rowSpan: 1, height, textWidth: 40000, marginT: 0, marginB: 0, header: false, paras })
    const rows62 = { rows: 62, cells: Array.from({ length: 62 }, (_, r) => cell(r, 2000, [{ text: "칸", segs: [seg(0)] }])), cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 10000, vertOffset: 0 }
    const grown = (next: number) => cellLines(cell(0, 11600, [{ text: "", segs: [seg(0)], nest: [rows62] }, { text: "칸 끝", segs: [seg(next)] }]) as never, false).grown
    // 저장 높이 10000, 행을 다 쌓은 높이 124000
    assert.deepEqual([grown(12000), grown(13001), grown(122999), grown(123000)], [false, true, true, false])
  })
})

describe("한 문단에 앵커한 표 둘의 줄이 모두 0 에 저장된 문서", () => {
  // rhwp issue1663 한컴 2020 PDF 2쪽: 본문 65762 에 높이 60000·58800
  const two = (w: number): string => p("", 0, { pre: sectionPr() + table(w, 60000, lines(0), { split: "CELL" }) + table(w, 58800, lines(0), { split: "CELL" }) }) + p("", 0) + p("", 0) + p("", 0)
  it("나란히 놓일 수 없는 폭이면 둘째 표가 다음 쪽이다", async () => {
    assert.deepEqual(await pagesOf(two(24000)), [2, 2, 2])
  })
  it("본문 폭 절반 아래 표 둘은 옆에 놓일 수 있어 쌓지 않는다", () => {
    const t = { rows: [], outTop: 0, outBottom: 0, declared: 58800, vertOffset: 0 } as never
    const at = (wide: boolean) => followerNextPage(t, { segV: 0, paraTop: 0, hasText: false, body: 65764, floor: 0, prevBottom: 60000, prevSum: 60000, wide })
    assert.deepEqual([at(true), at(false)], ["own", null])
  })
  it("둘 가운데 하나가 좁거나 뒤 표를 위로 올려 놓았으면 쌓지 않는다", async () => {
    const t = (w: number, h: number, vo = 0, ho = 0) => table(w, h, lines(0), { split: "CELL" }).replace('vertOffset="0" horzOffset="0"', `vertOffset="${vo}" horzOffset="${ho}"`)
    const pages = async (a: string, b: string) => {
      const body = p("", 0, { pre: sectionPr() + a + b }) + p("", 0) + p("", 0)
      return [(await readBoth(body, r => r.metadata!.pageCount!)).hwpx, await hwpCachedPages(body)]
    }
    assert.deepEqual(await pages(t(24000, 60000), t(24000, 58800)), [2, 2])
    assert.deepEqual(await pages(t(18000, 60000), t(24000, 58800, 0, 18000)), [1, 1])
    assert.deepEqual(await pages(t(24000, 60000), t(18000, 58800, 0, 24000)), [1, 1])
    assert.deepEqual(await pages(t(24000, 60000), t(24000, 58800, 2 ** 32 - 2000)), [1, 1])
  })
})

describe("본문보다 조금 높은 글자처럼 놓은 표", () => {
  // rhwp kaf_table_section 한컴 PDF 44쪽: 본문은 넘고 아래 여백까지는 드는 43965 짜리 표 줄이 앞 쪽 바닥 47350 에 저장됐다
  it("줄이 앞 쪽 아래에 저장됐으면 다음 쪽이고, 0 에 저장된 뒤 문단은 그다음 쪽이다", async () => {
    assert.deepEqual(await pagesOf(head + tall(p("", 60000, { pre: table(40000, 66000, lines(0), { split: "CELL", inline: true }) }), 66000) + p("끝", 0)), [3, 3, 3])
  })
})

describe("쪽 아래에 붙인 표를 품은 구역 끝 문단", () => {
  // rhwp task2098 page_bottom_fixed_anchor 한컴 2020 PDF 1쪽: 그 줄은 쪽과 상관없이 0 에 저장된다
  const doc = (last: number): string => head + p("본문", last) + p("", 0, { pre: table(40000, 10000, lines(0), { rel: "PAGE", align: "BOTTOM" }) })
  it("앞 줄 아래에 이은 줄이 표 위에 들면 같은 쪽이고, 안 들면 다음 쪽이다", async () => {
    // 본문 65764 − 표 10000 = 55764. 줄 하나는 1600
    assert.deepEqual(await pagesOf(doc(6000)), [1, 1, 1])
    assert.deepEqual(await pagesOf(doc(52564)), [1, 1, 1])
    assert.deepEqual(await pagesOf(doc(52565)), [2, 2, 2])
  })
})

describe("세로 오프셋만큼 내려와 쪽을 넘긴 표", () => {
  it("앞 줄 바로 아래에서 시작해 표 위에서 끝나는 문단만 빈자리에 든다", () => {
    const at = (first: number, bottom: number, before = 0) => inGapAbove({ page: 0, top: 9600 }, first, bottom, 3200, before)
    assert.deepEqual([at(3200, 9700), at(3200, 9701), at(3500, 4500), at(3501, 4501), at(3700, 4700, 200), at(3100, 4100), at(3099, 4099)], [true, false, true, false, true, true, false])
  })
  // rhwp issue3637 regulatory_impact_nested_table_escape 한컴 PDF 18 ~ 20쪽: 표 위에 남은 글을 표가 끝난 쪽으로 보내고 그 뒤 문단에서 쪽을 하나 더 넘겼다
  /** 줄 1600 에서 8000 내려온 표: 첫 쪽에 28행, 둘째 쪽에 12행(바닥 24000) */
  const doc = (above: number[], next: number): string => head + p("표 제목", 1600, { pre: longTable(42000).replace('vertOffset="0"', 'vertOffset="8000"') })
    + above.map((v, k) => p(`위 ${k + 1}`, v)).join("") + p("표 뒤", next)
  const pages = (body: string) => readBoth(body, r => [r.metadata!.pageCount!, ...["위 1", "위 2", "위 3", "위 4", "표 뒤"].flatMap(t => r.blocks.find(b => b.text === t)?.pageNumber ?? [])])
  it("표 위에 들어가는 글은 앵커 쪽, 되돌아간 글부터 표가 끝난 쪽이다", async () => {
    const at = await pages(doc([3200, 4800, 6400, 8000], 24000))
    assert.deepEqual(at, { hwpx: [2, 1, 1, 1, 1, 2], hwp: [2, 1, 1, 1, 1, 2] })
  })
  it("표 끝이 그 글보다 위여도 쪽을 더 넘기지 않는다", async () => {
    // 줄 25600 에서 8000 내려온 표: 첫 쪽에 16행, 둘째 쪽에 8행(바닥 16000)
    const body = head + Array.from({ length: 15 }, (_, k) => p("글", 1600 * (k + 1))).join("")
      + p("표 제목", 25600, { pre: longTable(42000, 24).replace('vertOffset="0"', 'vertOffset="8000"') }) + p("위 1", 27200) + p("위 2", 28800) + p("표 뒤", 16000)
    const at = await pages(body)
    assert.deepEqual(at, { hwpx: [2, 1, 1, 2], hwp: [2, 1, 1, 2] })
  })
})
