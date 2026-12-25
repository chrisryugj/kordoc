/**
 * 행 사이에서 쪽을 넘는 표의 쪽 복원 (#369).
 *
 * 칸 안 줄이 되돌아가지 않아(행 경계에서만 쪽이 바뀌어) 조판 캐시에 쪽 흔적이 없는 표를 행 높이로 흘려
 * 쪽을 센다. 기대값은 이슈 첨부의 한컴 인쇄본(한컴오피스 2020)에서 잰 값이고, 문서는 같은 성질로 시험 안에서 만든다:
 *  - 공고문: 장 9개(쪽 나누기) + 제10장 총괄표(204행, 나눔 TABLE, 머리 행 되풀이, 칸 저장 높이 282,
 *    칸 줄 폭이 칸보다 넓은 합성 캐시) + 부칙. 인쇄본 19쪽, 광역비교-021 11쪽, 광역비교-100 14쪽, 광역장비-26·부칙 19쪽
 *  - 8행 표: 칸 나눔(CELL), 칸 높이 12000, 칸 줄 없음. 인쇄본 2쪽, item3 1쪽, item4·item7 2쪽
 */

import { describe, it } from "node:test"
import { readFile } from "node:fs/promises"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { loadRhwp } from "../src/hwpx/rhwp.js"
import { loadSharp } from "../src/image/webp.js"
import { parse, hwpxToHwp } from "../src/index.js"
import { bandBreaks, flowTableRows, markRepeatHeader, markRowPages, splitRowPagedTables, type FlowCellInput, type FlowTable } from "../src/hwp-table-page.js"
import type { IRCell, IRTable, RowPageRange } from "../src/types.js"
import { tableRowRanges } from "../src/pdf/table-pages.js"
import { detectHwp5SectionPages } from "../src/hwp5/page-boundary.js"
import type { HwpRecord } from "../src/hwp5/record.js"
import { CELL_PAGES } from "../src/table/layout-frames.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`

async function pack(...sections: string[]): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`)
  const items = sections.map((_, i) => `<opf:item id="section${i}" href="Contents/section${i}.xml" media-type="application/xml"/>`).join("")
  const refs = sections.map((_, i) => `<opf:itemref idref="section${i}"/>`).join("")
  zip.file("Contents/content.hpf", `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version=""><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>${items}</opf:manifest><opf:spine>${refs}</opf:spine></opf:package>`)
  zip.file("Contents/header.xml", `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.4" secCnt="${sections.length}"></hh:head>`)
  sections.forEach((body, i) => zip.file(`Contents/section${i}.xml`, `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${SEC_NS}>${body}</hs:sec>`))
  return zip.generateAsync({ type: "nodebuffer" })
}

const seg = (v: number, horz = 42520) =>
  `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${horz}" flags="393216"/>`

const p = (text: string, v: number | null, o: { pageBreak?: boolean; lead?: string } = {}) =>
  `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="${o.pageBreak ? 1 : 0}" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${o.lead ?? ""}${text ? `<hp:t>${text}</hp:t>` : ""}</hp:run>${v === null ? "" : `<hp:linesegarray>${seg(v)}</hp:linesegarray>`}</hp:p>`

const secPr = (paper: string, margin: string) =>
  `<hp:secPr textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:pagePr landscape="WIDELY" ${paper} gutterType="LEFT_ONLY"><hp:margin ${margin}/></hp:pagePr></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`

interface Cell { text: string; header?: boolean; height: number; width: number; margin: [number, number]; lines: boolean }

function table(rows: Cell[][], o: { pageBreak: string; repeatHeader: boolean; height: number; width: number; outMargin: string; vertAlign: string }): string {
  const tr = rows.map((cells, r) => `<hp:tr>${cells.map((c, col) =>
    `<hp:tc name="" header="${c.header ? 1 : 0}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${o.vertAlign}" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${p(c.text, c.lines ? 0 : null)}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${c.width}" height="${c.height}"/><hp:cellMargin left="${c.margin[0]}" right="${c.margin[0]}" top="${c.margin[1]}" bottom="${c.margin[1]}"/></hp:tc>`).join("")}</hp:tr>`).join("")
  return `<hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="${o.pageBreak}" repeatHeader="${o.repeatHeader ? 1 : 0}" rowCnt="${rows.length}" colCnt="${rows[0].length}" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
    `<hp:sz width="${o.width}" widthRelTo="ABSOLUTE" height="${o.height}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin ${o.outMargin}/><hp:inMargin left="510" right="510" top="141" bottom="141"/>${tr}</hp:tbl>`
}

/** #369 공고문과 같은 성질: 칸 줄 폭(42520)이 칸(8390)보다 넓은 합성 캐시라 칸 글 줄 수를 글자 폭으로 다시 잰다 */
function noticeXml(): string {
  const c = (text: string, header = false): Cell => ({ text, header, height: 282, width: 8390, margin: [510, 141], lines: true })
  const rows: Cell[][] = [
    ["연도", "사업", "항목", "지원 한도", "행 식별자"].map(t => c(t, true)),
    ["2025년", "광역형", "정밀장비비", "320만 원", "광역장비-25"].map(t => c(t)),
    ["2026년", "광역형", "기술자문비", "85만 원", "광역자문-26"].map(t => c(t)),
  ]
  for (let n = 1; n <= 198; n++) {
    const id = String(n).padStart(3, "0")
    rows.push(["2026년", "광역형", `광역비교품목${id}`, `${30 + (n % 50)}만 원`, `광역비교-${id}`].map(t => c(t)))
  }
  rows.push(["2026년", "광역형", "정밀장비비", "480만 원", "광역장비-26"].map(t => c(t)))
  rows.push(["2026년", "광역형", "시험인증비", "95만 원", "광역인증-26"].map(t => c(t)))
  rows.push(["2026년", "광역형", "특수운송비", "64만 원", "광역운송-26"].map(t => c(t)))
  let body = ""
  for (let ch = 1; ch <= 9; ch++) {
    const lead = ch === 1 ? secPr(`width="59528" height="84186"`, `header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"`) : ""
    body += p(`제${ch}장 운영 지침`, 0, { pageBreak: ch > 1, lead })
    body += p(`본 장은 ${ch}번째 기본 지침을 설명하는 가상 안내문입니다.`, 1600)
  }
  body += p("제10장 광역형 연도별·비목별 지원 한도 총괄표 (가상 문서)", 0, { pageBreak: true })
  body += p("", 1600, { lead: table(rows, { pageBreak: "TABLE", repeatHeader: true, height: 261528, width: 41950, outMargin: `left="283" right="283" top="283" bottom="283"`, vertAlign: "CENTER" }) })
  body += p("부칙: 본 가상 공고문의 지원 한도 총괄표는 공고일 기준 예산 편성에 적용합니다.", 800)
  return body
}

/** 8행 표: 칸 나눔(CELL), 칸 줄 없음, 칸 저장 높이 12000 */
function eightRowsTable(prefix = "item"): string {
  const c = (text: string, width: number, header = false): Cell => ({ text, header, height: 12000, width, margin: [141, 141], lines: false })
  const rows: Cell[][] = [[c("ID", 17936, true), c("Item", 26064, true)]]
  for (let n = 0; n < 8; n++) rows.push([c(String(n), 17936), c(`${prefix}${n}`, 26064)])
  return table(rows, { pageBreak: "CELL", repeatHeader: false, height: 108000, width: 44000, outMargin: `left="0" right="0" top="0" bottom="1600"`, vertAlign: "TOP" })
}

function eightRowsXml(tables = [eightRowsTable()]): string {
  return p("Items", 0, { lead: secPr(`width="59528" height="84188"`, `header="2835" footer="2835" gutter="0" left="5670" right="4252" top="8504" bottom="4252"`) }) +
    p("", 1600, { lead: tables.join("") })
}

async function chartTable(body: string, text: string, ...sections: string[]): Promise<Buffer> {
  const donor = await JSZip.loadAsync(await readFile(new URL("./fixtures/hwpx-chart-render/height-17000.hwpx", import.meta.url)))
  const section = await donor.file("Contents/section0.xml")!.async("string")
  const control = section.match(/<hp:switch>[\s\S]*?<\/hp:switch>/)?.[0]
  assert.ok(control)
  const chart = control.replace('height="17000"', 'height="8000"').replace('width="32250"', 'width="18000"')
  const zip = await JSZip.loadAsync(await pack(body.replace(`${text}</hp:t>`, `${text}</hp:t>${chart}`), ...sections))
  const manifest = await zip.file("Contents/content.hpf")!.async("string")
  zip.file("Contents/content.hpf", manifest.replace("</opf:manifest>", '<opf:item id="chart1" href="Chart/chart1.xml" media-type="application/xml"/></opf:manifest>'))
  zip.file("Chart/chart1.xml", await donor.file("Chart/chart1.xml")!.async("nodebuffer"))
  return zip.generateAsync({ type: "nodebuffer" })
}

describe("HWPX 표 안 차트 그림", { skip: !(await loadRhwp()) || !(await loadSharp()) }, () => {
  const repeated = eightRowsTable().replace('repeatHeader="0"', 'repeatHeader="1"')

  async function images(buf: Buffer, pages?: string, opts: { reflowPages?: boolean } = {}) {
    const r = await parse(buf, { charts: true, chartImages: true, pages, ...opts })
    assert.ok(r.success, r.success ? undefined : r.error)
    return r.images?.map(i => i.filename) ?? []
  }

  it("마지막 행의 차트는 그 행이 놓인 2쪽에만 나온다", async () => {
    const buf = await chartTable(eightRowsXml(), "item7")
    assert.deepEqual(await images(buf), ["image_chart_2_1.png"])
    assert.deepEqual(await images(buf, "1"), [])
    assert.deepEqual(await images(buf, "2"), ["image_chart_2_1.png"])
  })

  it("중첩 표의 차트는 바깥 표의 칸이 놓인 쪽에 나온다", async () => {
    const body = eightRowsXml().replace("item7</hp:t>", `item7</hp:t>${eightRowsTable("inner")}`)
    assert.deepEqual(await images(await chartTable(body, "inner0")), ["image_chart_2_1.png"])
  })

  it("반복 머리 행 차트는 그 표가 이어진 쪽에만 한 번씩 나온다", async () => {
    const buf = await chartTable(eightRowsXml([repeated, eightRowsTable("next")]), "Item")
    assert.deepEqual(await images(buf), ["image_chart_1_1.png", "image_chart_2_1.png"])
    assert.deepEqual(await images(buf, "2"), ["image_chart_2_1.png"])
    assert.deepEqual(await images(await chartTable(eightRowsXml(), "Item")), ["image_chart_1_1.png"])
  })

  it("앞 쪽에서 시작한다고 추정한 표도 행을 표시한 쪽에만 차트를 싣는다", async () => {
    const shifted = (table: string, first: number, next: number) => eightRowsXml([table])
      .replace('vertpos="0"', `vertpos="${first}"`).replace('vertpos="1600"', `vertpos="${next}"`)
    const once = await chartTable(shifted(eightRowsTable(), 49000, 37600), "Item")
    assert.deepEqual(await images(once, "1"), [])
    assert.deepEqual(await images(once, "2"), ["image_chart_2_1.png"])
    const header = await chartTable(shifted(repeated, 62000, 61600), "Item")
    assert.deepEqual(await images(header), ["image_chart_2_1.png", "image_chart_3_1.png"])
  })

  it("섹션 근사에서는 반복 머리 행 차트도 한 번만 나온다", async () => {
    const buf = await chartTable(eightRowsXml([repeated]), "Item", p("캐시 없는 구역", null))
    assert.deepEqual(await images(buf, undefined, { reflowPages: false }), ["image_chart_1_1.png"])
  })

  it("문서 끝에 모은 OLE 차트가 표 행의 쪽을 바꾸지 않는다", async () => {
    const donor = await JSZip.loadAsync(await readFile(new URL("./fixtures/hwpx-chart-render/ole-control.hwpx", import.meta.url)))
    const section = await donor.file("Contents/section0.xml")!.async("string")
    const ole = section.match(/<hp:ole\b[\s\S]*?<\/hp:ole>/)![0]
      .replace("<hp:ole ", '<hp:ole xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" ')
      .replace('width="32250"', 'width="18000"').replace('height="18750"', 'height="8000"')
      .replace('treatAsChar="0"', 'treatAsChar="1"').replace('textWrap="SQUARE"', 'textWrap="TOP_AND_BOTTOM"')
    // 표 뒤의 저장 줄은 셋째 쪽으로 넘어가지만 재조판하면 두 쪽이라 차트는 문서 끝에만 실린다.
    const body = eightRowsXml().replace("item7</hp:t>", `item7</hp:t>${ole}`) + p("after", 50001) + p("next", 0)
    const zip = await JSZip.loadAsync(await pack(body))
    const manifest = await zip.file("Contents/content.hpf")!.async("string")
    zip.file("Contents/content.hpf", manifest.replace("</opf:manifest>", '<opf:item id="ole1" href="BinData/ole1.ole" media-type="application/ole"/></opf:manifest>'))
    zip.file("BinData/ole1.ole", await donor.file("BinData/ole1.ole")!.async("nodebuffer"))
    const r = await parse(await zip.generateAsync({ type: "nodebuffer" }), { chartImages: true })
    assert.ok(r.success)
    assert.match(r.markdown, /image_chart_/)
    assert.ok(r.pages?.every(page => !page.markdown.includes("image_chart_")))
    assert.deepEqual(r.pages.filter(page => page.markdown.includes("item7")).map(page => page.pageNumber), [2])
  })
})

const pageOf = (blocks: Array<{ text?: string; pageNumber?: number; table?: unknown }>, needle: string) =>
  blocks.find(b => (b.text ?? "").includes(needle))?.pageNumber

async function formats(xml: string): Promise<Array<[string, Buffer]>> {
  const hwpx = await pack(xml)
  return [["hwpx", hwpx], ["hwp", Buffer.from(await hwpxToHwp(hwpx))]]
}

describe("행 사이에서 쪽을 넘는 표의 쪽 복원 (#369)", () => {
  it("공고문: 전체 19쪽, 표 뒤 부칙 19쪽, 표 행은 제 쪽 pages[] 에", async () => {
    for (const [fmt, buf] of await formats(noticeXml())) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageMode, "layout", fmt)
      assert.equal(r.metadata?.pageCount, 19, fmt)
      assert.equal(pageOf(r.blocks, "부칙"), 19, fmt)
      assert.ok(!r.warnings?.some(w => w.code === "PAGE_BOUNDARY_APPROXIMATE"), fmt)
      const page = (n: number) => r.pages?.find(x => x.pageNumber === n)?.markdown ?? ""
      assert.equal(r.pages?.length, 19, fmt)
      assert.match(page(10), /광역장비-25/, fmt)
      assert.match(page(11), /광역비교-021/, fmt)
      assert.doesNotMatch(page(10), /광역비교-021/, fmt)
      assert.match(page(14), /광역비교-100/, fmt)
      assert.match(page(19), /광역장비-26/, fmt)
      assert.match(page(19), /부칙/, fmt)
      assert.doesNotMatch(page(11), /부칙/, fmt)
      // 문서 블록은 표 하나 그대로(쪽별 사영만 가른다)
      assert.equal(r.blocks.filter(b => b.type === "table").length, 1, fmt)
      assert.match(r.markdown, /광역비교-001[\s\S]*광역운송-26/, fmt)
    }
  })

  it("공고문: pages 필터가 표가 이어지는 쪽의 행과 부칙을 그 쪽에서 낸다", async () => {
    for (const [fmt, buf] of await formats(noticeXml())) {
      const r19 = await parse(buf, { pages: "19", plain: true })
      assert.ok(r19.success, fmt)
      if (!r19.success) continue
      assert.match(r19.markdown, /부칙/, fmt)
      assert.match(r19.markdown, /광역장비-26/, fmt)
      assert.doesNotMatch(r19.markdown, /광역비교-100/, fmt)
      const r11 = await parse(buf, { pages: "11", plain: true })
      assert.ok(r11.success, fmt)
      if (!r11.success) continue
      assert.doesNotMatch(r11.markdown, /부칙/, fmt)
      assert.match(r11.markdown, /광역비교-021/, fmt)
    }
  })

  it("머리 행 반복 표는 이어진 쪽 pages[] 조각 앞에 머리 행을 다시 붙인다(문서 markdown·blocks 는 그대로)", async () => {
    for (const [fmt, buf] of await formats(noticeXml())) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      const page = (n: number) => r.pages?.find(x => x.pageNumber === n)?.markdown ?? ""
      // 인쇄본처럼 11~19쪽 표도 머리 행으로 시작한다
      for (const n of [11, 14, 19]) assert.match(page(n), /^\| 연도 \| 사업 \| 항목 \| 지원 한도 \| 행 식별자 \|/m, `${fmt} ${n}쪽`)
      // 문서 표에는 머리 행이 한 번만
      assert.equal(r.markdown.match(/행 식별자/g)?.length, 1, fmt)
      assert.equal(r.blocks.find(b => b.type === "table")?.table?.rows, 204, fmt)
      // pages 필터도 같은 조각
      const r14 = await parse(buf, { pages: "14", plain: true })
      assert.ok(r14.success, fmt)
      if (r14.success) assert.match(r14.markdown, /행 식별자[\s\S]*광역비교-100/, fmt)
    }
  })

  it("머리 행 반복을 끈 표는 머리 칸이 있어도 이어진 쪽에 붙이지 않는다", async () => {
    // 8행 표: 첫 행 칸 header="1" 이지만 repeatHeader="0"
    for (const [fmt, buf] of await formats(eightRowsXml())) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.doesNotMatch(r.pages?.find(x => x.pageNumber === 2)?.markdown ?? "", /\| ID \| Item \|/, fmt)
    }
  })

  // 칸 [행, 열, 행 병합, 열 병합, 글, 머리 칸] 으로 IR 격자를 짠다. 병합에 덮인 자리는 빌더처럼 빈 칸 객체
  const irTable = (rows: number, cols: number, anchors: [number, number, number, number, string, boolean?][]): IRTable => {
    const cells: IRCell[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ text: "", colSpan: 1, rowSpan: 1 })))
    for (const [r, c, rs, cs, text, isHeader] of anchors) {
      for (let dr = 0; dr < rs; dr++) for (let dc = 0; dc < cs; dc++) cells[r + dr][c + dc] = { text: "", colSpan: 1, rowSpan: 1 }
      cells[r][c] = { text, rowSpan: rs, colSpan: cs, ...(isHeader ? { isHeader } : {}) }
    }
    return { rows, cols, cells, hasHeader: true }
  }
  const pageHeads = (t: IRTable, rowPages: number[]) => {
    markRowPages(t, rowPages)
    markRepeatHeader(t)
    return splitRowPagedTables([{ type: "table", table: t }]).map(b => b.table!.cells.map(row => row[0].text || row.find(c => c.text)?.text || "").join("/"))
  }
  const body = (from: number, n: number, cols: number) => Array.from({ length: n }, (_, k) => [from + k, 0, 1, cols, `본문${k + 1}`] as [number, number, number, number, string])

  it("머리 행 반복: 병합된 머리 칸(덮인 자리)도 머리 행이다", () => {
    // 행 0: 구분(2행 병합) · 기간(2열 병합), 행 1: 시작 · 끝 → 머리 행 2개
    const t = irTable(6, 3, [[0, 0, 2, 1, "구분", true], [0, 1, 1, 2, "기간", true], [1, 1, 1, 1, "시작", true], [1, 2, 1, 1, "끝", true], ...body(2, 4, 3)])
    assert.deepEqual(pageHeads(t, [1, 1, 1, 1, 2, 2]), ["구분/시작/본문1/본문2", "구분/시작/본문3/본문4"])
  })

  it("머리 행 반복: 머리 칸이 하나라도 있는 행이 머리 행, 그 행에서 시작해 아래로 걸친 칸이 있으면 그 행까지", () => {
    // 행 0: 머리 칸 하나 + 보통 칸(2행 병합) → 행 0·1 을 되풀이
    const t = irTable(6, 2, [[0, 0, 1, 1, "항목", true], [0, 1, 2, 1, "교과"], [1, 0, 1, 1, "세부"], ...body(2, 4, 2)])
    assert.deepEqual(pageHeads(t, [1, 1, 1, 2, 2, 2]), ["항목/세부/본문1", "항목/세부/본문2/본문3/본문4"])
  })

  it("머리 행 반복: 맨 위 행에 머리 칸이 없으면 되풀이하지 않는다", () => {
    const t = irTable(5, 2, [[0, 0, 1, 2, "제목"], [1, 0, 1, 1, "가", true], [1, 1, 1, 1, "나", true], ...body(2, 3, 2)])
    assert.deepEqual(pageHeads(t, [1, 1, 1, 2, 2]), ["제목/가/본문1", "본문2/본문3"])
  })

  it("8행 표: 2쪽, item3 은 1쪽, item4·item7 은 2쪽", async () => {
    for (const [fmt, buf] of await formats(eightRowsXml())) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageCount, 2, fmt)
      const page = (n: number) => r.pages?.find(x => x.pageNumber === n)?.markdown ?? ""
      assert.match(page(1), /item3/, fmt)
      assert.doesNotMatch(page(1), /item4/, fmt)
      assert.match(page(2), /item4/, fmt)
      assert.match(page(2), /item7/, fmt)
      assert.ok(!r.warnings?.some(w => w.code === "PAGE_BOUNDARY_APPROXIMATE"), fmt)
    }
  })

  it("한 쪽에 드는 표와 조판 캐시 없는 문서는 그대로", async () => {
    const c = (text: string): Cell => ({ text, height: 2000, width: 20000, margin: [141, 141], lines: true })
    const small = p("머리", 0, { lead: secPr(`width="59528" height="84188"`, `header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"`) }) +
      p("", 1600, { lead: table([[c("a"), c("b")], [c("c"), c("d")]], { pageBreak: "CELL", repeatHeader: false, height: 4000, width: 40000, outMargin: `left="0" right="0" top="0" bottom="0"`, vertAlign: "TOP" }) }) +
      p("뒤 문단", 6000)
    for (const [fmt, buf] of await formats(small)) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageCount, 1, fmt)
      assert.equal(pageOf(r.blocks, "뒤 문단"), 1, fmt)
    }
    // 조판 캐시 없는 문서(줄 없음)는 reflowPages false 면 섹션 근사 그대로
    const bare = p("머리", null, { lead: secPr(`width="59528" height="84188"`, `header="0" footer="0" gutter="0" left="8504" right="8504" top="5668" bottom="4252"`) }) + p("뒤", null)
    const r = await parse(await pack(bare), { reflowPages: false })
    assert.ok(r.success)
    if (r.success) assert.equal(r.metadata?.pageMode, "section")
  })

  it("행 높이 근거가 없는 용지보다 높은 표만 경고하고, 글자처럼 취급하는 표(쪽에서 안 갈림)는 경고하지 않는다", async () => {
    const lead = secPr(`width="59528" height="84188"`, `header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"`)
    const c: Cell = { text: "칸", height: 0, width: 40000, margin: [141, 141], lines: false }
    const tall = table([[c]], { pageBreak: "CELL", repeatHeader: false, height: 108000, width: 40000, outMargin: `left="0" right="0" top="0" bottom="0"`, vertAlign: "TOP" })
    const warns = async (tbl: string) => {
      const r = await parse(await pack(p("머리", 0, { lead }) + p("", 1600, { lead: tbl }) + p("뒤", 3200)))
      return r.success ? (r.warnings ?? []).filter(w => w.code === "PAGE_BOUNDARY_APPROXIMATE").map(w => w.page) : undefined
    }
    assert.deepEqual(await warns(tall), [1])
    assert.deepEqual(await warns(tall.replace(`treatAsChar="0"`, `treatAsChar="1"`)), [])
  })

  it("한 문단의 둘째 표는 앞 표가 끝난 쪽, 그 표 아래에서 이어 흘린다", async () => {
    // 첫 표: 1쪽 다섯 행 + 2쪽 네 행(바닥 49600). 둘째 표: 2쪽에 한 행, 3쪽 다섯 행, 4쪽 세 행
    for (const [fmt, buf] of await formats(eightRowsXml([eightRowsTable("first"), eightRowsTable("second")]))) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageCount, 4, fmt)
      const page = (n: number) => r.pages?.find(x => x.pageNumber === n)?.markdown ?? ""
      assert.match(page(2), /first7/, fmt)
      assert.match(page(3), /second0/, fmt)
      assert.match(page(4), /second7/, fmt)
    }
  })

  it("섹션 근사로 되돌린 문서는 표 칸에 조판 쪽 표시를 남기지 않는다", async () => {
    const r = await parse(await pack(eightRowsXml(), p("캐시 없는 구역", null)), { reflowPages: false })
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageMode, "section")
    const t = r.blocks.find(b => b.type === "table")?.table
    assert.ok(t)
    assert.ok(t!.cells.flat().every(c => !c || !CELL_PAGES.has(c)))
  })

  it("칸 안 앞 줄과 같은 vertpos 0 으로 다시 오는 칸 문단은 쪽 나눔이다(첫 줄만 앞 쪽에 남긴 칸)", async () => {
    const lead = secPr(`width="59528" height="84188"`, `header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"`)
    // 칸 줄: 0 | 0, 1600 | 0 → 쪽 나눔 둘(앞 쪽에 첫 줄 하나, 둘째 쪽에 두 줄, 셋째 쪽에 한 줄). 행 저장 높이가 본문보다 커 행 높이로는 흘리지 않는다
    const cellPara = (text: string, v: number) => p(text, v)
    const tblOf = (paras: string, h = 200000) => `<hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
      `<hp:sz width="42520" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>` +
      `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
      `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>` +
      `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">` +
      paras +
      `</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42520" height="${h}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
    const tbl = tblOf(cellPara("1. 쪽 바닥 한 줄", 0) + cellPara("가. 다음 쪽 첫 줄", 0) + cellPara("나. 다음 쪽 둘째 줄", 1600) + cellPara("다. 셋째 쪽", 0))
    for (const [fmt, buf] of await formats(p("머리", 0, { lead }) + p("", 60000, { lead: tbl }) + p("표 뒤 글", 3200))) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageCount, 3, fmt)
      assert.equal(pageOf(r.blocks, "표 뒤 글"), 3, fmt)
    }
    // 칸 첫 문단이 아닌 단 정의 문단은 줄을 0 부터 다시 센다: 같은 vertpos 0 이어도 같은 쪽(한 쪽에 드는 3000 표)
    const colPr = `<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`
    const zone = tblOf(cellPara("칸 첫 문단", 0) + p("둘째 단 정의 문단", 0, { lead: colPr }), 3000)
    for (const [fmt, buf] of await formats(p("머리", 0, { lead }) + p("", 1600, { lead: zone }) + p("표 뒤 글", 4600))) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (r.success) assert.equal(r.metadata?.pageCount, 1, fmt)
    }
  })

  it("쪽 아래 절반에 같은 vertpos 로 겹쳐 저장된 빈 문단은 새 쪽이 아니다", async () => {
    const lead = secPr(`width="59528" height="84188"`, `header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"`)
    const r = await parse(await pack(p("머리", 0, { lead }) + p("바닥 글", 60000) + p("", 60000) + p("", 60000)))
    assert.ok(r.success)
    if (r.success) assert.equal(r.metadata?.pageCount, 1)
  })
})

// ─── 쪽 흐름 모델 (hwp-table-page.ts) ───────────────

const fcell = (row: number, height: number, o: Partial<FlowCellInput> & { lines?: number[] } = {}): FlowCellInput => ({
  row, rowSpan: 1, height, textWidth: 10000, marginT: 0, marginB: 0, header: false,
  paras: o.lines ? [{ text: "글", segs: o.lines.map(v => ({ v, vs: 1000, th: 1000, sp: 600, hs: 10000 })) }] : [],
  ...o,
})
const ftable = (cells: FlowCellInput[], o: Partial<FlowTable> = {}): FlowTable => ({
  rows: Math.max(...cells.map(c => c.row + c.rowSpan)), cells, cellSplit: false, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0, ...o,
})

describe("flowTableRows", () => {
  const rows10 = Array.from({ length: 10 }, (_, r) => fcell(r, 10000))

  it("나눔(TABLE): 행 바닥이 본문 바닥을 넘으면 그 행부터 다음 쪽, 되풀이 머리 행 아래에서 잇는다", () => {
    assert.deepEqual(flowTableRows(ftable(rows10), 0, 50000, 0)?.rowPage, [0, 0, 0, 0, 1, 1, 1, 1, 2, 2])
    const head = [fcell(0, 10000, { header: true }), ...Array.from({ length: 9 }, (_, r) => fcell(r + 1, 10000))]
    // 이어진 쪽은 머리 행(10000) 아래라 쪽마다 세 행
    assert.deepEqual(flowTableRows(ftable(head, { repeatHeader: true }), 0, 50000, 0)?.rowPage, [0, 0, 0, 0, 1, 1, 1, 2, 2, 2])
    // 첫 행에 머리 칸 하나 + 보통 칸: 행째 되풀이(인쇄본), 이어진 쪽 자리도 머리 행만큼 준다
    const mixed = [fcell(0, 10000, { header: true }), fcell(0, 10000), ...Array.from({ length: 9 }, (_, r) => fcell(r + 1, 10000))]
    assert.deepEqual(flowTableRows(ftable(mixed, { repeatHeader: true }), 0, 50000, 0)?.rowPage, [0, 0, 0, 0, 1, 1, 1, 2, 2, 2])
  })

  it("한 쪽에 들거나 아래 여백 안에서 끝나는 표는 가르지 않는다", () => {
    assert.equal(flowTableRows(ftable(rows10), 0, 100000, 0)?.pages, 0)
    assert.equal(flowTableRows(ftable(rows10), 0, 98000, 4000)?.pages, 0)
  })

  it("칸 나눔(CELL): 행을 칸 줄 경계에서 갈라 남은 줄을 다음 쪽에", () => {
    const tall = fcell(1, 0, { lines: [0, 1600, 3200, 4800, 6400, 8000] })
    const flow = flowTableRows(ftable([fcell(0, 6000), tall], { cellSplit: true }), 0, 10000, 0)
    assert.equal(flow?.pages, 1)
    // 둘째 행은 첫 쪽에서 시작해(줄 둘) 다음 쪽으로 이어진다
    assert.deepEqual(flow?.rowPage, [0, 0])
    // 칸 글이 끝나는 쪽 (#373)
    assert.deepEqual(flow?.rowEnd, [0, 1])
    // 칸 글은 다 들고 행 높이만 다음 쪽으로 넘친 행은 글이 끝난 쪽이 끝이다
    const roomy = flowTableRows(ftable([fcell(0, 6000), fcell(1, 6000, { lines: [0] })], { cellSplit: true }), 0, 10000, 0)
    assert.deepEqual([roomy?.rowPage, roomy?.rowEnd], [[0, 0], [0, 0]])
  })

  it("칸 나눔: 가를 줄이 지금 자리와 같은 vertpos 에서 시작하면 더 가르지 않고 끝난다 (깨진 캐시에서 멈추지 않음)", () => {
    const seg = (v: number, vs: number) => ({ v, vs, th: 1000, sp: 0, hs: 10000 })
    const broken = fcell(1, 0, { paras: [{ text: "글", segs: [seg(0, 1000), seg(1600, 1000), seg(1600, 7600)] }] })
    const flow = flowTableRows(ftable([fcell(0, 6000), broken], { cellSplit: true, outBottom: 3000 }), 0, 10000, 0)
    assert.equal(flow?.pages, 1)
    assert.deepEqual(flow?.rowPage, [0, 0])
  })

  it("행 높이 근거가 없거나 한 쪽보다 높은 행이면 흘리지 않고, sz 가 안쪽 행 경계면 거기서 가른다", () => {
    assert.equal(flowTableRows(ftable([fcell(0, 0), fcell(1, 0)]), 0, 50000, 0), null)
    assert.equal(flowTableRows(ftable([fcell(0, 60000)]), 0, 50000, 0), null)
    const cached = Array.from({ length: 10 }, (_, r) => fcell(r, 10000, { lines: [0] }))
    // sz 가 안쪽 행 경계면 한컴이 거기서 가른 첫 쪽 몫
    assert.deepEqual(flowTableRows(ftable(cached, { declared: 10000 }), 0, 50000, 0)?.rowPage, [0, 1, 1, 1, 1, 2, 2, 2, 2, 3])
    assert.equal(flowTableRows(ftable(cached, { declared: 40000 }), 0, 50000, 0)?.pages, 2)
  })

  it("음수(uint32) 칸 저장 높이는 내용 높이로, 몇 칸만 넓은 줄은 합성 캐시가 아니다", () => {
    const neg = [fcell(0, 2 ** 32 - 5000, { lines: [0] }), fcell(1, 1000)]
    assert.equal(flowTableRows(ftable(neg), 0, 50000, 0)?.end, 2000)
    const few = [fcell(0, 1000, { lines: [0] }), fcell(1, 1000, { lines: [0] }), fcell(2, 1000, { lines: [0] })]
    few[0].paras[0].segs[0].hs = 40000
    few[0].paras[0].text = "가".repeat(80)
    assert.equal(flowTableRows(ftable(few), 0, 50000, 0)?.synthetic, false)
  })
})

// ─── HWP5 칸 여백 (LIST_HEADER 속성 bit 16) ──────────

function hwp5TableSection(ownMargin: boolean): HwpRecord[] {
  const rec = (tagId: number, level: number, data: Buffer): HwpRecord => ({ tagId, level, size: data.length, data })
  const seg = (v: number): Buffer => { const b = Buffer.alloc(36); b.writeInt32LE(v, 4); b.writeInt32LE(1000, 8); b.writeInt32LE(1000, 12); b.writeInt32LE(600, 20); b.writeInt32LE(10000, 28); return b }
  const pageDef = Buffer.alloc(40)
  pageDef.writeUInt32LE(30000, 0); pageDef.writeUInt32LE(22000, 4) // 여백 0 → 본문 높이 22000
  const ctrl = Buffer.alloc(46)
  ctrl.write(" lbt", 0, "latin1")
  ctrl.writeUInt32LE((2 << 3) | (1 << 21), 4) // 문단 기준 · 위아래 배치
  ctrl.writeUInt32LE(20000, 16); ctrl.writeUInt32LE(20000, 20) // sz 높이 = 첫 쪽 몫(네 행)
  const tbl = Buffer.alloc(30)
  tbl.writeUInt32LE(1, 0); tbl.writeUInt16LE(5, 4); tbl.writeUInt16LE(1, 6)
  tbl.writeUInt16LE(2000, 14); tbl.writeUInt16LE(2000, 16) // 표 안 여백 위·아래 2000
  const cell = (row: number): HwpRecord[] => {
    const lh = Buffer.alloc(47)
    lh.writeUInt16LE(1, 0)
    lh.writeUInt32LE(ownMargin ? 1 << 16 : 0, 4)
    lh.writeUInt16LE(row, 10); lh.writeUInt16LE(1, 12); lh.writeUInt16LE(1, 14)
    lh.writeUInt32LE(20000, 16); lh.writeUInt32LE(4000, 20)
    for (const o of [24, 26, 28, 30]) lh.writeUInt16LE(141, o)
    return [rec(0x48, 2, lh), rec(0x42, 2, Buffer.alloc(24)), rec(0x45, 3, seg(0))]
  }
  return [
    rec(0x42, 0, Buffer.alloc(24)), rec(0x45, 1, seg(0)), rec(0x47, 1, Buffer.from("dces", "latin1")), rec(0x49, 2, pageDef),
    rec(0x42, 0, Buffer.alloc(24)), rec(0x45, 1, seg(1600)), rec(0x47, 1, ctrl), rec(0x4d, 2, tbl),
    ...[0, 1, 2, 3, 4].flatMap(cell),
    rec(0x42, 0, Buffer.alloc(24)), rec(0x45, 1, seg(5100)),
  ]
}

describe("HWP5 칸 여백", () => {
  it("칸 여백 지정 비트가 없으면 표 안 여백으로 행 높이를 잰다", () => {
    // 표 안 여백 2000×2 + 줄 1000 = 행 5000: 표 위 1600 아래 네 행이 첫 쪽, 다섯째 행과 표 뒤 문단이 둘째 쪽
    const d = detectHwp5SectionPages(hwp5TableSection(false))
    assert.equal(d.pages, 2)
    assert.deepEqual(d.pageAtPara, [0, 0, 1])
    assert.deepEqual([...d.rowPages.values()], [[0, 0, 0, 0, 1]])
    // 칸 여백(141)을 쓰면 행은 저장 높이 4000, 표 위 1600 + 20000 이 한 쪽
    assert.equal(detectHwp5SectionPages(hwp5TableSection(true)).pages, 1)
  })
})

// ─── 칸 안 쪽 나눔(신호 3)·캐시 판정 ─────────────────

describe("칸 안 쪽 나눔과 조판 캐시 판정", () => {
  it("여러 행 칸과 옆 열 칸의 같은 쪽 나눔을 두 번 세지 않는다", () => {
    const c = (row: number, col: number, resets: number, rowSpan = 1) => ({ row, col, resets, rowSpan })
    // 병합 없는 표는 행마다 최댓값의 합
    assert.equal(bandBreaks([c(0, 0, 1), c(0, 1, 2), c(1, 0, 3), c(1, 1, 0)]), 5)
    // 1~2행을 묶는 칸(되돌림 5) 옆 열의 2행 칸(3): 같은 쪽들을 지나니 묶음은 5, 0행 1 을 더해 6(행마다 더하면 9)
    assert.equal(bandBreaks([c(0, 0, 0), c(0, 1, 1), c(1, 0, 0, 2), c(1, 1, 5, 2), c(1, 2, 0), c(2, 2, 3)]), 6)
  })

  const lead = secPr(`width="59528" height="84188"`, `header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"`)
  /** 칸 줄이 한 번 되돌아가는(칸 안에서 쪽을 넘은) 1×1 표 */
  const splitTable = (wrap: string) => table([[{ text: "칸", height: 1000, width: 40000, margin: [141, 141], lines: true }]], { pageBreak: "CELL", repeatHeader: false, height: 60000, width: 40000, outMargin: `left="0" right="0" top="0" bottom="0"`, vertAlign: "TOP" })
    .replace(`textWrap="TOP_AND_BOTTOM"`, `textWrap="${wrap}"`)
    .replace(/(<hp:subList[^>]*>)<hp:p /, `$1<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>앞</hp:t></hp:run><hp:linesegarray>${seg(50000)}</hp:linesegarray></hp:p><hp:p `)

  it("글을 밀지 않는 표(글 앞으로)의 칸 안 쪽 나눔은 뒤 글의 쪽을 밀지 않는다", async () => {
    const doc = (wrap: string) => pack(p("머리", 0, { lead }) + p("", 1600, { lead: splitTable(wrap) }) + p("같은 쪽 뒤 글", 3200) + p("둘째 쪽", 0))
    const front = await parse(await doc("IN_FRONT_OF_TEXT"))
    assert.ok(front.success)
    // 표는 2쪽까지 이어지지만 뒤 글은 제 줄 캐시대로: 1쪽 뒤 글, 2쪽에서 새 쪽
    if (front.success) assert.deepEqual([front.metadata?.pageCount, pageOf(front.blocks, "같은 쪽 뒤 글"), pageOf(front.blocks, "둘째 쪽")], [2, 1, 2])
    const push = await parse(await doc("TOP_AND_BOTTOM"))
    assert.ok(push.success)
    if (push.success) assert.equal(pageOf(push.blocks, "같은 쪽 뒤 글"), 2)
  })

  it("한 문단에 칸 안에서 쪽을 넘는 표가 둘이면 쪽 나눔을 더한다", async () => {
    const two = splitTable("TOP_AND_BOTTOM") + splitTable("TOP_AND_BOTTOM")
    const r = await parse(await pack(p("머리", 0, { lead }) + p("", 1600, { lead: two })))
    assert.ok(r.success)
    if (r.success) assert.equal(r.metadata?.pageCount, 3)
  })

  it("쪽 나누기 없이 vertpos 0 문단이 다섯 넘게 잇다른 캐시(한컴 캐시일 수 없음)는 섹션 근사", async () => {
    const r = await parse(await pack(["하나", "둘", "셋", "넷", "다섯", "여섯"].map((t, i) => p(t, 0, i ? {} : { lead })).join("")), { reflowPages: false })
    assert.ok(r.success)
    if (r.success) assert.equal(r.metadata?.pageMode, "section")
    // 넷도 같다(rhwp metafile-tone-controls 한컴 PDF 1쪽: 한 줄 문단 넷이 모두 0). 쪽 높이 개체가 든 문단이면 문단마다 쪽이다(hwp-stale-cache.test.ts)
    const four = await parse(await pack(["하나", "둘", "셋", "넷"].map((t, i) => p(t, 0, i ? {} : { lead })).join("")))
    assert.ok(four.success)
    if (four.success) assert.deepEqual([four.metadata?.pageMode, four.metadata?.pageCount], ["reflow", 1])
  })

  it("다단 구역의 표는 쪽 흐름에 넣지 않는다", async () => {
    const twoCol = eightRowsXml().replace(`colCount="1"`, `colCount="2"`)
    const r = await parse(await pack(twoCol))
    assert.ok(r.success)
    if (r.success) assert.equal(r.metadata?.pageCount, 1)
  })

  it("칸 안 되돌림보다 행 높이로 흘린 쪽이 많으면 그 쪽 수(행 사이 쪽 나눔도 센다)", async () => {
    // 1행 칸이 한 번 되돌아가고(칸 안 쪽 나눔 1), 그 뒤 12000 행 여덟이 행 사이로 두 쪽을 더 넘는다
    const rows: Cell[][] = [[{ text: "긴 칸", height: 1000, width: 40000, margin: [141, 141], lines: true }]]
    for (let n = 0; n < 8; n++) rows.push([{ text: `행${n}`, height: 12000, width: 40000, margin: [141, 141], lines: true }])
    const tbl = table(rows, { pageBreak: "CELL", repeatHeader: false, height: 60000, width: 40000, outMargin: `left="0" right="0" top="0" bottom="0"`, vertAlign: "TOP" })
      .replace(/(<hp:subList[^>]*>)<hp:p /, `$1<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>앞</hp:t></hp:run><hp:linesegarray>${seg(50000)}</hp:linesegarray></hp:p><hp:p `)
    const r = await parse(await pack(p("머리", 0, { lead }) + p("", 1600, { lead: tbl })))
    assert.ok(r.success)
    if (r.success) assert.ok((r.metadata?.pageCount ?? 0) >= 3)
  })
})

describe("HWP·HWPX 표 행별 쪽 범위 (rowPages, #373)", () => {
  const span = (x: RowPageRange): string => `${x.start}-${x.end}:${x.source}`
  const lead = secPr(`width="59528" height="84188"`, `header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"`)
  const ranges = async (buf: Buffer): Promise<string[][]> => {
    const r = await parse(buf, { rowPages: true })
    assert.ok(r.success)
    return r.success ? r.blocks.filter(b => b.table).map(b => b.table!.rowPages!.map(span)) : []
  }

  it("공고문: 행 23·102·201 은 11·14·19쪽(layout), 머리 행은 10쪽 한 번. 끄면 출력이 같고 켜도 마크다운·쪽별 마크다운은 그대로", async () => {
    for (const [fmt, buf] of await formats(noticeXml())) {
      const on = await parse(buf, { rowPages: true }), off = await parse(buf), no = await parse(buf, { rowPages: false })
      assert.ok(on.success && off.success && no.success, fmt)
      if (!on.success || !off.success || !no.success) continue
      const t = on.blocks.find(b => b.table)!.table!
      assert.equal(t.rowPages!.length, 204, fmt)
      const at = (id: string) => t.cells.findIndex(row => row.at(-1)!.text === id)
      assert.deepEqual(["광역비교-021", "광역비교-100", "광역장비-26"].map(id => [at(id), span(t.rowPages![at(id)])]),
        [[23, "11-11:layout"], [102, "14-14:layout"], [201, "19-19:layout"]], fmt)
      assert.equal(span(t.rowPages![0]), "10-10:layout", fmt)
      assert.equal(on.blocks.find(b => b.table)!.pageNumber, 10, fmt)
      assert.equal(on.markdown, off.markdown, fmt)
      assert.deepEqual(on.pages, off.pages, fmt)
      assert.ok(off.blocks.every(b => !b.table || !("rowPages" in b.table)), fmt)
      assert.equal(JSON.stringify(no), JSON.stringify(off), fmt)
    }
  })

  it("공고문 pages 필터: 그 쪽 조각 표 앞에 되풀이한 머리 행은 그 쪽(layout)", async () => {
    for (const [fmt, buf] of await formats(noticeXml())) {
      const r = await parse(buf, { rowPages: true, pages: "14" })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      const t = r.blocks.find(b => b.table)!.table!
      assert.equal(t.cells[0].at(-1)!.text, "행 식별자", fmt)
      assert.deepEqual([...new Set(t.rowPages!.map(span))], ["14-14:layout"], fmt)
    }
  })

  it("8행 표(칸 나눔): item3 1쪽, item4·item7 2쪽", async () => {
    for (const [fmt, buf] of await formats(eightRowsXml())) {
      const [rp] = await ranges(buf)
      assert.deepEqual([rp[4], rp[5], rp[8]], ["1-1:layout", "2-2:layout", "2-2:layout"], fmt)
    }
  })

  it("한 쪽에 드는 표는 그 쪽(layout)", async () => {
    const c = (text: string): Cell => ({ text, height: 2000, width: 20000, margin: [141, 141], lines: true })
    const small = p("머리", 0, { lead }) +
      p("", 1600, { lead: table([[c("a"), c("b")], [c("c"), c("d")]], { pageBreak: "CELL", repeatHeader: false, height: 4000, width: 40000, outMargin: `left="0" right="0" top="0" bottom="0"`, vertAlign: "TOP" }) })
    for (const [fmt, buf] of await formats(small)) assert.deepEqual(await ranges(buf), [["1-1:layout", "1-1:layout"]], fmt)
  })

  it("용지보다 높은데 행 쪽을 세지 못한 표(PAGE_BOUNDARY_APPROXIMATE)는 inferred", async () => {
    const c: Cell = { text: "칸", height: 0, width: 40000, margin: [141, 141], lines: false }
    const tall = table([[c], [{ ...c, text: "둘째" }]], { pageBreak: "CELL", repeatHeader: false, height: 108000, width: 40000, outMargin: `left="0" right="0" top="0" bottom="0"`, vertAlign: "TOP" })
    const buf = await pack(p("머리", 0, { lead }) + p("", 1600, { lead: tall }) + p("뒤", 3200))
    assert.deepEqual(await ranges(buf), [["1-1:inferred", "1-1:inferred"]])
  })

  it("행 높이로 흘리지 못한 표: 본문 중간에서 끝나면 그 쪽(layout), 저장 높이가 본문 바닥까지 닿으면 inferred", async () => {
    const c: Cell = { text: "칸", height: 0, width: 40000, margin: [141, 141], lines: false }
    const tbl = (height: number) => table([[c], [{ ...c, text: "둘째" }]], { pageBreak: "CELL", repeatHeader: false, height, width: 40000, outMargin: `left="0" right="0" top="0" bottom="0"`, vertAlign: "TOP" })
    for (const [height, want] of [[4000, "layout"], [64000, "inferred"]] as const) {
      for (const [fmt, buf] of await formats(p("머리", 0, { lead }) + p("", 1600, { lead: tbl(height) }) + p("뒤", 3200))) {
        const r = await parse(buf, { rowPages: true })
        assert.ok(r.success, fmt)
        if (!r.success) continue
        assert.ok(!r.warnings?.some(w => w.code === "PAGE_BOUNDARY_APPROXIMATE"), `${fmt} ${height}`)
        assert.deepEqual(r.blocks.find(b => b.table)!.table!.rowPages!.map(span), [`1-1:${want}`, `1-1:${want}`], `${fmt} ${height}`)
      }
    }
  })

  it("칸 안에서 쪽을 넘었다고 셌지만 행 쪽을 모르는 표는 inferred", async () => {
    const split = table([[{ text: "칸", height: 1000, width: 40000, margin: [141, 141], lines: true }]], { pageBreak: "CELL", repeatHeader: false, height: 60000, width: 40000, outMargin: `left="0" right="0" top="0" bottom="0"`, vertAlign: "TOP" })
      .replace(/(<hp:subList[^>]*>)<hp:p /, `$1<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>앞</hp:t></hp:run><hp:linesegarray>${seg(50000)}</hp:linesegarray></hp:p><hp:p `)
    const buf = await pack(p("머리", 0, { lead }) + p("", 1600, { lead: split }))
    const r = await parse(buf, { rowPages: true })
    assert.ok(r.success)
    if (r.success) assert.equal(r.metadata?.pageCount, 2)
    assert.deepEqual(await ranges(buf), [["1-1:inferred"]])
  })

  it("칸 나눔(CELL)으로 칸 줄이 다음 쪽까지 이어진 행은 1-2쪽 (파싱 끝까지)", async () => {
    const c = (text: string, height: number): Cell => ({ text, height, width: 40000, margin: [141, 141], lines: true })
    const lines = Array.from({ length: 19 }, (_, k) => p(`줄${k + 1}`, (k + 1) * 1600)).join("")
    const tbl = table([[c("머리 칸", 50000)], [c("줄0", 1000)]], { pageBreak: "CELL", repeatHeader: false, height: 60000, width: 40000, outMargin: `left="0" right="0" top="0" bottom="0"`, vertAlign: "TOP" })
      .replace(`<hp:t>줄0</hp:t></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray></hp:p>`, `<hp:t>줄0</hp:t></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray></hp:p>${lines}`)
    for (const [fmt, buf] of await formats(p("머리", 0, { lead }) + p("", 1600, { lead: tbl }) + p("뒤", 0, { pageBreak: true }))) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageMode, "layout", fmt)
      assert.deepEqual(r.blocks.find(b => b.table)!.table!.rowPages!.map(span), ["1-1:layout", "1-2:layout"], fmt)
    }
  })

  it("조판 캐시가 본문 표 높이를 담지 않으면(표 뒤 문단이 표 바로 아래 저장) 그 문단부터 표 행 높이로 다시 흘린다: 경고 없음, 행은 layout", async () => {
    const c = (text: string, height: number): Cell => ({ text, height, width: 40000, margin: [141, 141], lines: true })
    const tall = (h: number) => table(Array.from({ length: 10 }, (_, k) => [c(`행${k}`, h)]), { pageBreak: "CELL", repeatHeader: false, height: h * 10, width: 40000, outMargin: `left="0" right="0" top="0" bottom="0"`, vertAlign: "TOP" })
    const doc = (h: number, after: number) => p("머리", 0, { lead }) + p("", 1600, { lead: tall(h) }) + p("뒤 문단", after)
    // [행 높이, 뒤 문단 저장 자리, 뒤 문단 쪽, 쪽 수]: 본문 65764 에 든 표(44000)는 1쪽, 넘는 표(66000)는 행을 2쪽으로 넘기고 뒤 문단도 2쪽
    for (const [h, after, page, pages] of [[4400, 3200, 1, 1], [4400, 46000, 1, 1], [6600, 3200, 2, 2]] as const) {
      for (const [fmt, buf] of await formats(doc(h, after))) {
        const r = await parse(buf, { rowPages: true })
        assert.ok(r.success, fmt)
        if (!r.success) continue
        assert.deepEqual(r.warnings?.filter(x => x.code === "PAGE_BOUNDARY_APPROXIMATE") ?? [], [], `${fmt} ${h} ${after}`)
        assert.equal(r.blocks.find(b => b.table)!.table!.rowPages![0].source, "layout", `${fmt} ${h} ${after}`)
        assert.equal(pageOf(r.blocks, "뒤 문단"), page, `${fmt} ${h} ${after}`)
        assert.equal(r.metadata?.pageCount, pages, `${fmt} ${h} ${after}`)
        assert.equal(r.pages?.length, pages, `${fmt} ${h} ${after}`)
      }
    }
  })

  it("칸 나눔으로 칸 글이 다음 쪽까지 이어진 행은 start < end", () => {
    const t: IRTable = { rows: 2, cols: 1, cells: [[{ text: "머리", colSpan: 1, rowSpan: 1 }], [{ text: "긴 칸 글", colSpan: 1, rowSpan: 1 }]], hasHeader: true }
    markRowPages(t, [3, 3], [3, 4])
    assert.deepEqual(tableRowRanges(t, 3, "layout")!.map(span), ["3-3:layout", "3-4:layout"])
  })
})

describe("빈 앵커 줄만 다음 쪽으로 넘어간 HWPX 표 (#381)", () => {
  // 한컴 2020 재저장본 n18.hwpx: 본문 65762, 제목 끝 6280, 머리 포함 19행 × 2990, 바깥 아래 1600.
  // 표 아래 남은 1072에 앵커 줄(1692)이 들어가지 않는다. 인쇄본의 둘째 쪽은 비어 있다.
  function anchored(o: { paper?: number; explicit?: boolean; text?: string; height?: number; lines?: boolean } = {}) {
    const lead = secPr(`width="59528" height="${o.paper ?? 84188}"`, 'header="2835" footer="2835" gutter="0" left="5670" right="4252" top="8504" bottom="4252"')
    const line = (v: number, w: number, h = 1692, spacing = 1016) =>
      `<hp:lineseg textpos="0" vertpos="${v}" vertsize="${h}" textheight="${h}" spacing="${spacing}" horzpos="0" horzsize="${w}" flags="393216"/>`
    const title = p("Items", 800, { lead }).replace(seg(800), line(800, 49604, 3044, 2436))
    const rows = Array.from({ length: 19 }, (_, i) => (i ? [String(i - 1), `item${i - 1}`] : ["ID", "Item"]).map((text): Cell =>
      ({ text, header: !i, height: 1500, width: 22000, margin: [510, 141], lines: o.lines ?? true })))
    const tbl = table(rows, { pageBreak: "CELL", repeatHeader: false, height: o.height ?? 56810, width: 44000,
      outMargin: 'left="0" right="0" top="0" bottom="1600"', vertAlign: "CENTER" })
    return title + p(o.text ?? "", 0, { pageBreak: o.explicit, lead: tbl.replaceAll(seg(0), line(0, 20980)) }).replace(seg(0), line(0, 49604))
  }

  it("18행과 머리 행은 1쪽에 두고 빈 2쪽도 전체 쪽수에 센다", async () => {
    const buf = await pack(anchored())
    const r = await parse(buf, { plain: true, rowPages: true })
    assert.ok(r.success)
    assert.equal(r.metadata?.pageCount, 2)
    const block = r.blocks.find(b => b.table)
    assert.equal(block?.pageNumber, 1)
    assert.deepEqual(block?.table?.rowPages, Array(19).fill({ start: 1, end: 1, source: "layout" }))
    const items = Array.from({ length: 18 }, (_, i) => `item${i}`)
    assert.deepEqual(r.pages?.find(x => x.pageNumber === 1)?.markdown.match(/item\d+/g), items)
    assert.doesNotMatch(r.pages?.find(x => x.pageNumber === 2)?.markdown ?? "", /item\d/)
    const first = await parse(buf, { pages: "1" })
    assert.ok(first.success)
    assert.deepEqual(first.markdown.match(/item\d+/g), items)
  })

  it("표 뒤 문단은 앵커 줄과 같은 2쪽에 남긴다", async () => {
    const r = await parse(await pack(anchored() + p("후속 문단", 2708)))
    assert.ok(r.success)
    assert.equal(pageOf(r.blocks, "후속 문단"), 2)
    assert.ok(!r.warnings?.some(w => w.code === "PAGE_BOUNDARY_APPROXIMATE"))
    assert.equal(r.blocks.find(b => b.table)?.pageNumber, 1)
  })

  it("명시적 쪽 나눔, 본문 글, 여유 공간, 표 넘침, 높이 근거 불일치는 기존 쪽을 따른다", async () => {
    const controls = {
      explicit: anchored({ explicit: true }),
      text: anchored({ text: "본문" }),
      fits: anchored({ paper: 84808 }), // 앵커 줄까지 정확히 들어간다
      overflow: anchored({ paper: 83115 }), // 표 아래 여백이 1 모자란다
      mismatch: anchored({ height: 56809 }),
      noLines: anchored({ lines: false }),
      locked: anchored().replace('holdAnchorAndSO="0"', 'holdAnchorAndSO="1"'),
      secondObject: anchored().replace("</hp:tbl>", "</hp:tbl><hp:ctrl/>"),
    }
    for (const [name, xml] of Object.entries(controls)) {
      const r = await parse(await pack(xml), { rowPages: true })
      assert.ok(r.success)
      assert.equal(r.blocks.find(b => b.table)?.pageNumber, 2, name)
    }
  })
})

// ─── #381 한컴 재저장본: 앵커 줄이 쪽 되돌림 없이 뒤 쪽에 저장된 표, HWP 레코드 ──────────

/** #381 첨부 한컴 2020 재저장본과 같은 성질: 본문 65762, 제목 줄 800(3044 + 간격 2436), 칸 줄 1692 + 간격 1016, 표 아래 바깥 여백 1600 */
interface Resaved { items: number; cellH: number; declared: number; anchorV: number }

const RESAVED_LEAD = secPr(`width="59528" height="84188"`, `header="2835" footer="2835" gutter="0" left="5670" right="4252" top="8504" bottom="4252"`)
const resavedLine = (v: number, w: number, h = 1692, spacing = 1016) =>
  `<hp:lineseg textpos="0" vertpos="${v}" vertsize="${h}" textheight="${h}" spacing="${spacing}" horzpos="0" horzsize="${w}" flags="393216"/>`

function resavedXml(o: Resaved): string {
  const title = p("Items", 800, { lead: RESAVED_LEAD }).replace(seg(800), resavedLine(800, 49604, 3044, 2436))
  const rows = Array.from({ length: o.items + 1 }, (_, i) => (i ? [String(i - 1), `item${i - 1}`] : ["ID", "Item"]).map((text): Cell =>
    ({ text, header: !i, height: o.cellH, width: 22000, margin: [141, 141], lines: true })))
  const tbl = table(rows, { pageBreak: "CELL", repeatHeader: false, height: o.declared, width: 44000, outMargin: `left="0" right="0" top="0" bottom="1600"`, vertAlign: "TOP" })
  return title + p("", o.anchorV, { lead: tbl.replaceAll(seg(0), resavedLine(0, 20000)) }).replace(seg(o.anchorV), resavedLine(o.anchorV, 49604))
}

/** resavedXml 과 같은 구역의 HWP 레코드 (칸 줄까지 담는다. hwpxToHwp 는 칸 줄을 옮기지 않는다) */
function resavedHwp5(o: Resaved): HwpRecord[] {
  const rec = (tagId: number, level: number, data: Buffer): HwpRecord => ({ tagId, level, size: data.length, data })
  const line = (v: number, vs: number, sp: number, hs: number): Buffer => {
    const b = Buffer.alloc(36)
    b.writeInt32LE(v, 4); b.writeInt32LE(vs, 8); b.writeInt32LE(vs, 12); b.writeInt32LE(sp, 20); b.writeInt32LE(hs, 28)
    return b
  }
  const pageDef = Buffer.alloc(40)
  ;[59528, 84188, 5670, 4252, 8504, 4252, 2835, 2835].forEach((v, k) => pageDef.writeUInt32LE(v, k * 4))
  const ctrl = Buffer.alloc(46)
  ctrl.write(" lbt", 0, "latin1")
  ctrl.writeUInt32LE((2 << 3) | (2 << 8) | (1 << 13) | (2 << 18) | (1 << 21), 4) // 문단 기준·위 정렬·본문 안·절대 높이·위아래 배치
  ctrl.writeUInt32LE(44000, 16); ctrl.writeUInt32LE(o.declared, 20); ctrl.writeUInt16LE(1600, 34)
  const tbl = Buffer.alloc(30)
  tbl.writeUInt32LE(2, 0); tbl.writeUInt16LE(o.items + 1, 4); tbl.writeUInt16LE(2, 6) // 칸 나눔
  const cell = (row: number, col: number, text: string): HwpRecord[] => {
    const lh = Buffer.alloc(47)
    lh.writeUInt16LE(1, 0)
    lh.writeUInt32LE((1 << 16) | (row ? 0 : 1 << 18), 4)
    lh.writeUInt16LE(col, 8); lh.writeUInt16LE(row, 10); lh.writeUInt16LE(1, 12); lh.writeUInt16LE(1, 14)
    lh.writeUInt32LE(22000, 16); lh.writeUInt32LE(o.cellH, 20)
    for (const off of [24, 26, 28, 30]) lh.writeUInt16LE(141, off)
    return [rec(0x48, 2, lh), rec(0x42, 2, Buffer.alloc(24)), rec(0x43, 3, Buffer.from(text, "utf16le")), rec(0x45, 3, line(0, 1692, 1016, 20000))]
  }
  const rows = Array.from({ length: o.items + 1 }, (_, i) => i ? [String(i - 1), `item${i - 1}`] : ["ID", "Item"])
  return [
    rec(0x42, 0, Buffer.alloc(24)), rec(0x43, 1, Buffer.from("Items", "utf16le")), rec(0x45, 1, line(800, 3044, 2436, 49604)),
    rec(0x47, 1, Buffer.from("dces", "latin1")), rec(0x49, 2, pageDef),
    rec(0x42, 0, Buffer.alloc(24)), rec(0x45, 1, line(o.anchorV, 1692, 1016, 49604)), rec(0x47, 1, ctrl), rec(0x4d, 2, tbl),
    ...rows.flatMap((cols, r) => cols.flatMap((text, c) => cell(r, c, text))),
  ]
}

describe("앵커 줄이 쪽 되돌림 없이 뒤 쪽에 저장된 표와 HWP 앵커 줄 (#381)", () => {
  const items = (md: string | undefined) => (md ?? "").match(/item\d+\b/g) ?? []
  const perPage = (r: { pages?: Array<{ pageNumber: number; markdown: string }> }, n: number) =>
    Array.from({ length: n }, (_, k) => items(r.pages?.find(x => x.pageNumber === k + 1)?.markdown).length)

  it("8행(높은 칸) 재저장본: 앵커 줄 52019 는 표가 넘어간 2쪽이다. 데이터 행 4/4, 2쪽 (한컴 2020 PDF)", async () => {
    const r = await parse(await pack(resavedXml({ items: 8, cellH: 12000, declared: 57581, anchorV: 52019 })), { rowPages: true })
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageMode, "layout")
    assert.equal(r.metadata?.pageCount, 2)
    assert.deepEqual(perPage(r, 2), [4, 4])
    const t = r.blocks.find(b => b.table)
    assert.equal(t?.pageNumber, 1)
    assert.deepEqual(t?.table?.rowPages?.map(x => x.start), [1, 1, 1, 1, 1, 2, 2, 2, 2])
    assert.ok(!r.warnings?.some(w => w.code === "PAGE_BOUNDARY_APPROXIMATE"))
  })

  it("26행 재저장본(대조): 행 높이로 흘린 표가 줄 자리에서 끝나지 않으면 종전대로 줄 자리 표, 데이터 행 18/8", async () => {
    // 저장 표 높이 56810 = 머리 포함 19행 × 2990, 앵커 줄 25520 = 8행 × 2990 + 1600, 저장본 미리보기 그림도 1쪽 18행이다.
    // 같은 파일의 한컴 인쇄본 한 부는 행 간격 1974 로 26행 1쪽이었다(#380 같은 원본 반복 인쇄도 18/8 셋, 26 하나)
    const r = await parse(await pack(resavedXml({ items: 26, cellH: 1500, declared: 56810, anchorV: 25520 })), { rowPages: true })
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageCount, 2)
    assert.deepEqual(perPage(r, 2), [18, 8])
  })

  it("#381 첨부 한컴 2020 재저장본 그대로: n18 18/0·8행 4/4 (한컴 PDF), 26행 18/8 (저장 조판)", async () => {
    // tests/fixtures/issue381: 이슈 첨부 repro.tar.xz 의 HWPX(SHA-256 a3e09ba6…·8774f206…·682860d5…). 인쇄 PDF 는 넣지 않았다
    for (const [name, pages, want] of [["n18", 2, [18, 0]], ["8-rows", 2, [4, 4]], ["26-rows", 2, [18, 8]]] as const) {
      const r = await parse(readFileSync(fileURLToPath(new URL(`./fixtures/issue381/${name}.hwpx`, import.meta.url))), { rowPages: true })
      assert.ok(r.success, name)
      if (!r.success) continue
      assert.equal(r.metadata?.pageMode, "layout", name)
      assert.equal(r.metadata?.pageCount, pages, name)
      assert.deepEqual(perPage(r, 2), want, name)
      assert.equal(r.blocks.find(b => b.table)?.pageNumber, 1, name)
      assert.ok(!r.warnings?.length, name)
    }
  })

  it("HWP 레코드도 같다: n18 은 표가 1쪽(앵커 줄만 2쪽), 8행은 행 4/4, 26행은 18/8", () => {
    const n18 = detectHwp5SectionPages(resavedHwp5({ items: 18, cellH: 1500, declared: 56810, anchorV: 0 }))
    assert.deepEqual([n18.pageAtPara, n18.pages], [[0, 0], 2])
    const eight = detectHwp5SectionPages(resavedHwp5({ items: 8, cellH: 12000, declared: 57581, anchorV: 52019 }))
    assert.deepEqual([eight.pageAtPara, eight.pages, [...eight.rowPages.values()]], [[0, 0], 2, [[0, 0, 0, 0, 0, 1, 1, 1, 1]]])
    const rows26 = detectHwp5SectionPages(resavedHwp5({ items: 26, cellH: 1500, declared: 56810, anchorV: 25520 }))
    assert.deepEqual([rows26.pageAtPara, rows26.pages], [[0, 0], 2])
    // n18 대조: 저장 높이가 행 높이 합과 다르면 앵커 줄 쪽(2쪽)
    assert.deepEqual(detectHwp5SectionPages(resavedHwp5({ items: 18, cellH: 1500, declared: 56809, anchorV: 0 })).pageAtPara, [0, 1])
  })
})

// ─── #380 칸 줄 정보 없는 글 칸 ──────────

describe("칸 줄 정보가 없는 글 칸의 표는 저장 높이로 센 쪽이 불확실하면 경고한다 (#380)", () => {
  /** 이슈 재현 문서와 같은 성질: 제목·앵커 줄만 있고 칸 줄은 없다. 27행 2열, 칸 높이 1500, 칸 나눔, 표 높이 40500 */
  const doc = (items: number, cellH = 1500) => {
    const rows = Array.from({ length: items + 1 }, (_, i) => (i ? [String(i), `item${i - 1}`] : ["ID", "Item"]).map((text): Cell =>
      ({ text, header: !i, height: cellH, width: 22000, margin: [510, 141], lines: false })))
    const tbl = table(rows, { pageBreak: "CELL", repeatHeader: false, height: cellH * (items + 1), width: 44000, outMargin: `left="0" right="0" top="0" bottom="1600"`, vertAlign: "CENTER" })
    return p("Items", 0, { lead: RESAVED_LEAD }) + p("", 1600, { lead: tbl })
  }
  const approx = (w?: Array<{ code: string; page?: number }>) => (w ?? []).filter(x => x.code === "PAGE_BOUNDARY_APPROXIMATE").map(x => x.page)

  it("다문단 칸 뒤에 앵커 바로 아래 저장된 문단이 있어도 같은 쪽부터 경고한다", async () => {
    // #380 인쇄본에서 칸당 3문단인 8행은 7/1행, 4행은 한 쪽. 뒤 문단의 줄 위치가 표 높이를 뺀 경우도 비교한다.
    for (const n of [8, 4]) {
      const xml = doc(n).replace(/<hp:t>item\d+<\/hp:t><\/hp:run><\/hp:p>/g, s => s + p("detail", null).repeat(2))
      for (const tail of ["", p("뒤 문단", 3200)]) {
        for (const [fmt, buf] of await formats(xml + tail)) {
          const label = `${fmt} ${n}행 뒤 문단 ${!!tail}`
          const r = await parse(buf, { rowPages: true })
          assert.ok(r.success, label)
          assert.equal(r.metadata?.pageCount, 1, label)
          assert.deepEqual(approx(r.warnings), n === 8 ? [1] : [], label)
          const rows = r.blocks.find(b => b.table)?.table?.rowPages
          assert.equal(rows?.length, n + 1, label)
          assert.ok(rows?.every(row => row.source === (n === 8 ? "inferred" : "layout")), label)
          if (tail) assert.equal(pageOf(r.blocks, "뒤 문단"), 1, label)
        }
      }
    }
  })

  it("다시 흘릴 때도 칸의 작은 글자 크기를 유지해 경고를 더하지 않는다", async () => {
    const zip = await JSZip.loadAsync(await pack(doc(26) + p("뒤 문단", 3200)))
    zip.file("Contents/header.xml", '<hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"><hh:refList><hh:charProperties><hh:charPr id="0" height="500"/></hh:charProperties></hh:refList></hh:head>')
    const r = await parse(await zip.generateAsync({ type: "nodebuffer" }))
    assert.ok(r.success)
    assert.deepEqual(approx(r.warnings), [])
  })

  it("키운 칸 글로 다시 흘린 표는 아래 여백에 기대지 않는다 (#392)", async () => {
    // #392 한컴 2020 인쇄본: 7pt 26행(이슈 첨부와 같은 바이트)은 세 번 중 두 번 25/1행, 23·24행은 한 쪽.
    // 키운 행 2382 로 표 바닥 1600 + 27 × 2382 이 본문 65762 를 152 넘는다. 쪽 번호는 저장 높이째(한 쪽)다
    const fixture = readFileSync(fileURLToPath(new URL("./fixtures/issue392/small26.hwpx", import.meta.url)))
    // 대조군: 같은 문서에서 끝 두 행을 뺀 24행
    const zip = await JSZip.loadAsync(fixture)
    const sec = await zip.file("Contents/section0.xml")!.async("string")
    const cut = sec.lastIndexOf("<hp:tr>", sec.lastIndexOf("<hp:tr>") - 1)
    zip.file("Contents/section0.xml", (sec.slice(0, cut) + sec.slice(sec.indexOf("</hp:tbl>", cut))).replace('rowCnt="27"', 'rowCnt="25"').replace('height="40500"', 'height="37500"'))
    const small24 = await zip.generateAsync({ type: "nodebuffer" })
    const cases: Array<[string, Buffer, number[]]> = []
    for (const [name, hwpx, want] of [["26행", fixture, [1]], ["24행", small24, []]] as const) {
      cases.push([name, hwpx, [...want]], [`${name} hwp`, Buffer.from(await hwpxToHwp(hwpx)), [...want]])
    }
    for (const [label, buf, want] of cases) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, label)
      assert.equal(r.metadata?.pageCount, 1, label)
      assert.deepEqual(approx(r.warnings), want, label)
      const rows = r.blocks.find(b => b.table)?.table?.rowPages
      assert.equal(rows?.length, label.startsWith("26") ? 27 : 25, label)
      assert.ok(rows?.every(row => row.start === 1 && row.end === 1 && row.source === (want.length ? "inferred" : "layout")), label)
    }
  })

  it("26행: 저장 높이로는 한 쪽이지만 칸 글 높이에 따라 쪽이 갈린다. 1쪽부터 경고, 행 쪽은 inferred, pages 2 는 경고와 함께 빈 결과", async () => {
    for (const [fmt, buf] of await formats(doc(26))) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageMode, "layout", fmt)
      assert.deepEqual(approx(r.warnings), [1], fmt)
      assert.ok(r.blocks.find(b => b.table)?.table?.rowPages?.every(x => x.source === "inferred"), fmt)
      const p2 = await parse(buf, { pages: "2" })
      assert.ok(p2.success, fmt)
      if (!p2.success) continue
      assert.equal(p2.markdown, "", fmt)
      assert.deepEqual(approx(p2.warnings), [1], fmt)
      assert.ok(p2.warnings?.some(w => w.code === "PARTIAL_PARSE"), fmt)
    }
  })

  it("칸 글이 커져도 쪽이 바뀌지 않는 표, 저장 높이가 칸 글을 넉넉히 담는 표는 경고하지 않는다", async () => {
    for (const xml of [doc(10), doc(8, 12000)]) {
      for (const [fmt, buf] of await formats(xml)) {
        const r = await parse(buf)
        assert.ok(r.success, fmt)
        if (r.success) assert.deepEqual(approx(r.warnings), [], fmt)
      }
    }
  })
})

// ─── 줄 아래에 매단 표: 끝 쪽으로 넘긴 행 조각·문단 위 간격 ──────────

describe("줄 아래에 매단 쪽 넘김 표의 뒤 문단과 첫 쪽 몫", () => {
  const cell = (text: string, height: number): Cell => ({ text, height, width: 40000, margin: [141, 141], lines: true })
  const opts = (pageBreak: string, height: number) => ({ pageBreak, repeatHeader: false, height, width: 40000, outMargin: `left="0" right="0" top="0" bottom="0"`, vertAlign: "TOP" })

  it("칸 나눔으로 끝 쪽 맨 위에 넘긴 행 조각만큼 위에 저장된 뒤 문단은 표 끝 쪽이다 (rhwp issue1133 쪽 번호 대조군 한컴 2020 PDF 3쪽)", async () => {
    // 본문 65762, 표 위 1600: 둘째 행 끝 62600 에서 셋째 행 둘째 줄(2100~3500)이 넘쳐 조각 1682 를 2쪽 맨 위로, 넷째 행 10000 → 끝 11682.
    // 캐시는 셋째 행을 1쪽에 다 담은 조판이라 뒤 문단이 10000 에 있다
    const two = `<hp:linesegarray>${resavedLine(0, 20000, 1400, 700)}${resavedLine(2100, 20000, 1400, 700)}</hp:linesegarray>`
    const tbl = table([[cell("행0", 30000)], [cell("행1", 31000)], [cell("행2", 6000)], [cell("행3", 10000)]], opts("CELL", 64141))
      .replace(`<hp:t>행2</hp:t></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray>`, `<hp:t>행2</hp:t></hp:run>${two}`)
    const doc = (after: number) => p("머리", 0, { lead: RESAVED_LEAD }) + p("", 1600, { lead: tbl }) + p("뒤 문단", after)
    const r = await parse(await pack(doc(10000)), { rowPages: true })
    assert.ok(r.success)
    if (!r.success) return
    assert.deepEqual(r.blocks.find(b => b.table)?.table?.rowPages?.map(x => x.start), [1, 1, 1, 2])
    assert.equal(pageOf(r.blocks, "뒤 문단"), 2)
    assert.equal(r.metadata?.pageCount, 2)
    // 대조: 조각보다 더 위(9000)에 저장된 뒤 문단은 종전대로 다음 쪽
    const far = await parse(await pack(doc(9000)))
    assert.ok(far.success)
    if (far.success) assert.equal(pageOf(far.blocks, "뒤 문단"), 3)
  })

  it("저장 표 높이(첫 쪽 몫)가 줄 자리에서는 첫 쪽에 안 들고 앞 문단 끝에서는 들면 표는 앞 문단 끝에서 시작한다 (korea-kr 보도자료 한컴 2024 PDF 6쪽)", async () => {
    // 앞 문단 끝 1600, 위 간격 1000 뒤 줄 2600. 첫 쪽 몫 63600 = 두 행: 줄 자리에서 흘리면 둘째 행이 66200 으로 넘쳐 2쪽, 앞 문단 끝에서는 65200 으로 1쪽
    const tbl = table([[cell("행0", 32000)], [cell("행1", 31600)], [cell("행2", 20000)]], opts("TABLE", 63600))
    const doc = (anchor: number) => p("머리", 0, { lead: RESAVED_LEAD }) + p("", anchor, { lead: tbl })
    for (const [fmt, buf] of await formats(doc(2600))) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.deepEqual(r.blocks.find(b => b.table)?.table?.rowPages?.map(x => x.start), [1, 1, 2], fmt)
      assert.equal(r.metadata?.pageCount, 2, fmt)
    }
    // 대조: 첫 쪽 몫이 행 경계와 맞지 않으면(63000) 종전대로 줄 자리에서 흘린다
    const off = await parse(await pack(doc(2600).replace(`height="63600"`, `height="63000"`)), { rowPages: true })
    assert.ok(off.success)
    if (off.success) assert.deepEqual(off.blocks.find(b => b.table)?.table?.rowPages?.map(x => x.start), [1, 2, 2])
  })
})
