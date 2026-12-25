/**
 * 구역 중간 단 영역(다단 설정 나누기)의 줄 자리와 쪽 (HWP·HWPX 파서, 렌더).
 *
 * - 영역 줄은 영역 위부터 0 으로 다시 적힌다: 되돌아갈 때마다 쪽으로 세면 단마다 쪽이 늘었다(rhwp treatise sample 한컴 2020 PDF 7쪽이 파서 15쪽)
 * - 영역 위 = 앞 줄 바닥 + 구역 정의의 단 사이 간격(rhwp shortcut 간격 2000, wide_paper_table_two_columns 간격 1134)
 * - 배분 다단의 단 나누기는 여기까지를 단마다 나누고 그 아래에서 새로 시작하라는 뜻이다(rhwp shortcut 한컴 2020 PDF 3쪽)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, hwpxToHwp } from "../src/index.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { placeColumnZones, type ZoneColumns, type ZoneParagraph } from "../src/hwp-column-zones.js"

const columns = (n: number, balanced = false): ZoneColumns => ({ n, w: 20000, balanced, left: c => c * 21000 })
const line = (v: number, h = 0): ZoneParagraph["lines"][number] => ({ v, h, vs: 1000, hs: 20000 })
const zp = (vs: number[], o: Partial<ZoneParagraph> = {}): ZoneParagraph => ({ pageBreak: false, columnBreak: false, lines: vs.map(v => line(v)), ...o })

describe("placeColumnZones", () => {
  it("영역은 앞 줄 바닥에서 단 사이 간격만큼 아래에서 시작하고, 되돌아간 줄은 다음 단이다", () => {
    const at = placeColumnZones(columns(1), [zp([0, 1600]), zp([0, 1600, 0], { columns: columns(2) }), zp([0], { columns: columns(1) })], 60000, 2000)
    assert.deepEqual(at?.map(p => p.map(l => [l.v, l.h, l.turn])), [
      [[0, 0, false], [1600, 0, false]],
      [[4600, 0, false], [6200, 0, false], [4600, 21000, true]],
      [[9200, 0, false]],
    ])
  })

  it("배분 다단의 단 나누기는 같은 쪽 아래에서 새로 시작하고, 앞 줄과 같은 자리의 줄은 다음 단이다", () => {
    const b = columns(2, true)
    const at = placeColumnZones(columns(1), [zp([0]), zp([0, 1400], { columns: b }), zp([0, 1400]), zp([0], { columnBreak: true, lines: [line(0, 1000)] }), zp([], { lines: [line(0, 2000)] })], 60000, 2000)
    assert.deepEqual(at?.map(p => p.map(l => [l.v, l.h, l.turn])), [
      [[0, 0, false]],
      [[3000, 0, false], [4400, 0, false]],
      [[3000, 21000, true], [4400, 21000, false]],
      [[7400, 1000, false]],
      [[7400, 23000, true]],
    ])
  })

  it("쪽 나누기 문단은 앞 줄과 같은 0 에 저장돼도 새 쪽 맨 위이고, 다음 영역은 그 아래다", () => {
    const at = placeColumnZones(columns(1), [zp([0]), zp([0], { columns: columns(1) }), zp([0], { pageBreak: true }), zp([0], { columns: columns(2) })], 60000, 2000)
    assert.deepEqual(at?.map(p => p[0].v), [0, 3000, 0, 3000])
  })

  it("단 수가 바뀌지 않으면 옮기지 않는다", () => {
    assert.equal(placeColumnZones(columns(1), [zp([0]), zp([0], { columns: columns(1) })], 60000, 2000), null)
  })
})

const NS = `xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"`

async function pack(sectionBody: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`)
  zip.file("Contents/content.hpf", `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version=""><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`)
  zip.file("Contents/header.xml", `<?xml version="1.0" encoding="UTF-8"?><hh:head ${NS} version="1.4" secCnt="1"><hh:refList><hh:fontfaces itemCnt="1"><hh:fontface lang="HANGUL" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface></hh:fontfaces><hh:charProperties itemCnt="1"><hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"><hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/></hh:charPr></hh:charProperties><hh:paraProperties itemCnt="1"><hh:paraPr id="0"><hh:align horizontal="LEFT" vertical="BASELINE"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${NS}>${sectionBody}</hs:sec>`)
  return zip.generateAsync({ type: "nodebuffer" })
}

const BETWEEN = 2000
const cols = (n: number, type = "NEWSPAPER") => `<hp:ctrl><hp:colPr id="" type="${type}" layout="LEFT" colCount="${n}" sameSz="1" sameGap="${n > 1 ? 1000 : 0}"/></hp:ctrl>`
// 본문 42520 × 65764
const secPr = `<hp:secPr textDirection="HORIZONTAL" spaceColumns="${BETWEEN}" tabStop="8000" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr>${cols(1)}`
/** 줄 하나 문단: 자리 v, 폭 w */
const p = (t: string, v: number, o: { pre?: string; brk?: "page" | "column"; w?: number } = {}) =>
  `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="${o.brk === "page" ? 1 : 0}" columnBreak="${o.brk === "column" ? 1 : 0}" merged="0"><hp:run charPrIDRef="0">${o.pre ?? ""}<hp:t>${t}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${o.w ?? 42520}" flags="393216"/></hp:linesegarray></hp:p>`
const half = { w: 20760 }

/** 높이 2000 인 행 40개(80000)의 떠 있는 표 */
const longTable = (w: number): string => {
  const rows = Array.from({ length: 40 }, (_, r) => `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${p("칸", 0, { w: w - 300 })}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="2000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr>`).join("")
  return `<hp:tbl id="7" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="40" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0"><hp:sz width="${w}" widthRelTo="ABSOLUTE" height="80000" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>${rows}</hp:tbl>`
}

/** 글 있는 문단마다 쪽 (HWPX 와, 그것을 옮긴 HWP) */
async function pagesOf(body: string): Promise<{ hwpx: number[]; hwp: number[] }> {
  const hwpx = await pack(body)
  const of = async (buf: Buffer): Promise<number[]> => { const r = await parse(buf); assert.ok(r.success); return r.success ? r.blocks.filter(b => b.text).map(b => b.pageNumber ?? 0) : [] }
  return { hwpx: await of(hwpx), hwp: await of(Buffer.from(await hwpxToHwp(hwpx))) }
}
const same = (pages: number[]): { hwpx: number[]; hwp: number[] } => ({ hwpx: pages, hwp: pages })
const yOf = (svg: string, ch: string): number => Number(new RegExp(`<text[^>]*\\by="([\\d.]+)"[^>]*>[^<]*${ch}`).exec(svg)?.[1] ?? Number.NaN)

describe("구역 중간 단 영역이 있는 문서의 쪽", () => {
  it("제목 1단 뒤 2단 영역: 단이 바뀔 때마다 쪽이 늘지 않고, 마지막 단 다음에서 되돌아가면 새 쪽이다", async () => {
    const body = p("제", 0, { pre: secPr }) + p("가", 0, { pre: cols(2), ...half }) + p("나", 60000, half) + p("다", 0, half) + p("라", 60000, half) + p("마", 0, half) + p("바", 0, { brk: "column", ...half })
    assert.deepEqual(await pagesOf(body), same([1, 1, 1, 1, 1, 2, 2]))
  })

  it("뒤에 2단 영역이 있어도 1단 부분의 여러 쪽 표는 행 높이로 쪽을 넘긴다", async () => {
    // 1600 에서 시작하는 2000 × 40행: 1쪽에 32행, 나머지 16000 은 2쪽. 표 문단 줄은 그 아래
    const body = p("제", 0, { pre: secPr }) + p("", 16000, { pre: longTable(40000) }) + p("뒤", 17600) + p("가", 0, { pre: cols(2), ...half }) + p("나", 0, half)
    assert.deepEqual(await pagesOf(body), same([1, 2, 2, 2]))
  })

  it("2단 영역의 긴 표는 옆 단에서 계속된다: 1단으로 시작한 구역이어도 쪽을 넘기지 않는다", async () => {
    // 영역 위 3000 아래 왼쪽 단에 31행, 나머지 18000 은 오른쪽 단. 표 문단 줄은 그 아래
    const body = p("제", 0, { pre: secPr }) + p("", 18000, { pre: cols(2) + longTable(20000), ...half }) + p("뒤", 19600, half) + p("끝", 0, { pre: cols(1) })
    assert.deepEqual(await pagesOf(body), same([1, 1, 1]))
  })

  it("배분 다단의 단 나누기는 쪽을 넘기지 않고, 한 줄씩 나뉜 단도 같은 쪽이다", async () => {
    const two = cols(2, "BALANCED_NEWSPAPER")
    const body = p("제", 0, { pre: secPr }) + p("가", 0, { pre: two, ...half }) + p("나", 1600, half) + p("다", 0, half) + p("라", 1600, half) + p("마", 0, { brk: "column", ...half }) + p("바", 0, half) + p("끝", 0, { pre: cols(1) })
    assert.deepEqual(await pagesOf(body), same(Array(8).fill(1)))
    const r = await renderHwpxPages(await pack(body))
    assert.equal(r.pageSvgs.size, 1)
    const svg = r.pageSvgs.get(1)!, y = (ch: string): number => Math.round((yOf(svg, ch) - yOf(svg, "제")) * 100)
    // 줄 높이 1000 + 간격 2000 아래마다 새 영역
    assert.deepEqual(["가", "나", "다", "라", "마", "바", "끝"].map(y), [3000, 4600, 3000, 4600, 7600, 7600, 10600])
  })

  it("한 줄짜리 단 영역이 잇달아 모두 0 에 저장돼도 망가진 줄 캐시가 아니다: 저장 자리 그대로 한 쪽", async () => {
    const two = cols(2, "BALANCED_NEWSPAPER")
    const body = p("제", 0, { pre: secPr }) + p("가", 0, { pre: two, ...half }) + p("나", 0, half) + p("다", 0, { pre: cols(1) }) + p("라", 0, { pre: two, ...half }) + p("마", 0, half)
    assert.deepEqual(await pagesOf(body), same(Array(6).fill(1)))
    const r = await renderHwpxPages(await pack(body))
    assert.equal(r.pageSvgs.size, 1)
    assert.ok(!r.warnings?.length, r.warnings?.join())
    const svg = r.pageSvgs.get(1)!
    assert.deepEqual(["가", "나", "다", "라", "마"].map(ch => Math.round((yOf(svg, ch) - yOf(svg, "제")) * 100)), [3000, 3000, 6000, 9000, 9000])
  })
})
