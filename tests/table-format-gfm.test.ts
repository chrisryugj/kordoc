/** tableFormat: "gfm" — 모든 표를 HTML 없이 GFM 파이프 표로, 셀 안 표는 부모 뒤 독립 표 + 관계 표지 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import MarkdownIt from "markdown-it"
import { parse, markdownToHwpx, blocksToChunks, blocksToPages } from "../src/index.js"
import { blocksToMarkdown } from "../src/table/builder.js"
import type { IRBlock, IRCell, IRTable } from "../src/types.js"

const GFM = { tableFormat: "gfm" } as const

const c = (text: string, extra?: Partial<IRCell>): IRCell => ({ text, colSpan: 1, rowSpan: 1, ...extra })
const tbl = (cells: IRCell[][], extra?: Partial<IRTable>): IRTable =>
  ({ rows: cells.length, cols: cells[0].length, cells, hasHeader: true, ...extra })
const tableBlock = (table: IRTable, pageNumber?: number): IRBlock => ({ type: "table", table, ...(pageNumber ? { pageNumber } : {}) })
/** 셀 안에 글 + 표들 */
const nestCell = (text: string, ...tables: IRTable[]): IRCell =>
  c(text, { blocks: [{ type: "paragraph", text }, ...tables.map(tableBlock)] })

/** 부모 2×2 의 (1,1) 칸에 자식 표 */
const oneLevel = (): IRBlock[] => [tableBlock(tbl([
  [c("구분"), c("내용")],
  [c("예산"), nestCell("총액", tbl([[c("항목"), c("금액")], [c("인건비"), c("100")]]))],
  [c("기간"), c("1년")],
]))]

const markerIds = (md: string) => [...md.matchAll(/<!-- <table id="(t\d+)" parent_id="(t\d+)" \/> -->/g)].map(m => [m[1], m[2]])
const cellMarkers = (md: string) => [...md.matchAll(/<!-- <table parent_id="(t\d+)" child_id="(t\d+)" \/> -->/g)].map(m => [m[1], m[2]])

describe("tableFormat gfm — 표 렌더", () => {
  it("병합 칸 표 → 파이프 표, <table 없음, 열 수 유지 (가로 병합은 시작 칸에만, 세로 병합은 덮인 행에 채움)", () => {
    const md = blocksToMarkdown([tableBlock(tbl([
      [c("구분", { colSpan: 2 }), c(""), c("값")],
      [c("가", { rowSpan: 2 }), c("나"), c("1")],
      [c(""), c("다"), c("2")],
    ]))], GFM)
    assert.ok(!md.includes("<table"))
    assert.equal(md, [
      "| 구분 |  | 값 |",
      "| --- | --- | --- |",
      "| 가 | 나 | 1 |",
      "| 가 | 다 | 2 |",
    ].join("\n"))
  })

  it("중첩 표 1단 → 루트 id 표지, 부모 셀 표지, 자식 표 앞 표지, 자식 표는 부모 뒤", () => {
    assert.equal(blocksToMarkdown(oneLevel(), GFM), [
      "<!-- <table id=\"t1\" /> -->",
      "| 구분 | 내용 |",
      "| --- | --- |",
      "| 예산 | 총액 <!-- <table parent_id=\"t1\" child_id=\"t2\" /> --> |",
      "| 기간 | 1년 |",
      "",
      "<!-- <table id=\"t2\" parent_id=\"t1\" /> -->",
      "| 항목 | 금액 |",
      "| --- | --- |",
      "| 인건비 | 100 |",
    ].join("\n"))
  })

  it("중첩 표 3단 → 전위 깊이 우선 순서, id·parent_id 연쇄", () => {
    const leaf = tbl([[c("손자"), c("L3")]])
    const mid = tbl([[c("자식"), nestCell("L2", leaf)]])
    const sib = tbl([[c("자식2"), c("L2b")]])
    const blocks = [tableBlock(tbl([[c("부모"), nestCell("L1", mid)], [c("둘째"), nestCell("L1b", sib)]]))]
    const md = blocksToMarkdown(blocks, GFM)
    assert.ok(md.startsWith("<!-- <table id=\"t1\" /> -->\n| 부모 |"))
    assert.equal((md.match(/<!-- <table id="t\d+" \/> -->/g) ?? []).length, 1) // 루트만 부모 없는 표지
    assert.deepEqual(markerIds(md), [["t2", "t1"], ["t3", "t2"], ["t4", "t1"]])
    assert.deepEqual(cellMarkers(md), [["t1", "t2"], ["t1", "t4"], ["t2", "t3"]])
    // 출력 순서: 부모 → 자식(t2) → 손자(t3) → 자식2(t4)
    const order = ["| 부모 |", "| 자식 |", "| 손자 |", "| 자식2 |"].map(s => md.indexOf(s))
    assert.deepEqual([...order].sort((a, b) => a - b), order)
    assert.ok(order.every(i => i >= 0))
  })

  it("한 셀에 중첩 표 2개 → 표지 2개, 셀 안 순서대로 출력", () => {
    const a = tbl([[c("A표"), c("1")]])
    const b = tbl([[c("B표"), c("2")]])
    const md = blocksToMarkdown([tableBlock(tbl([[c("머리"), c("칸")], [c("몸"), nestCell("앞글", a, b)]]))], GFM)
    assert.match(md, /\| 앞글 <!-- <table parent_id="t1" child_id="t2" \/> --> <!-- <table parent_id="t1" child_id="t3" \/> --> \|/)
    assert.ok(md.indexOf("| A표 |") < md.indexOf("| B표 |"))
    assert.deepEqual(markerIds(md), [["t2", "t1"], ["t3", "t1"]])
  })

  it("renderAsTable 1열 표 → 파이프 표", () => {
    const md = blocksToMarkdown([tableBlock(tbl([[c("항목")], [c("값1")], [c("값2")]], { renderAsTable: true }))], GFM)
    assert.equal(md, "| 항목 |\n| --- |\n| 값1 |\n| 값2 |")
  })

  it("셀 안 구분선은 빼고 문단은 <br> 로 잇는다", () => {
    const md = blocksToMarkdown([tableBlock(tbl([[c("가"), c("나")], [c("다"), c("위\n아래", {
      blocks: [{ type: "paragraph", text: "위" }, { type: "separator" }, { type: "paragraph", text: "아래" }],
    })]]))], GFM)
    assert.match(md, /\| 다 \| 위<br>아래 \|/)
    assert.ok(!md.includes("<table") && !md.includes("<hr"))
  })

  it("markdown-it 렌더 — 표 수 = IR 표 수, 표지 뒤 표가 밀리지 않는다", () => {
    const leaf = tbl([[c("손자"), c("L3")], [c("x"), c("y")]])
    const blocks: IRBlock[] = [
      { type: "paragraph", text: "앞 문단" },
      tableBlock(tbl([[c("부모", { colSpan: 2 }), c("")], [c("칸"), nestCell("L1", tbl([[c("자식"), nestCell("L2", leaf)]]))]])),
      { type: "paragraph", text: "뒤 문단" },
    ]
    const html = new MarkdownIt({ html: true }).render(blocksToMarkdown(blocks, GFM))
    assert.equal((html.match(/<table>/g) ?? []).length, 3)
    // 표지는 주석으로만 남고 표 행이 원문 그대로 새지 않는다
    assert.ok(!/<p>[^<]*\|/.test(html))
    assert.ok(html.includes("<td>y</td>"))
    assert.ok(html.includes("<p>뒤 문단</p>"))
  })
})

describe("tableFormat gfm — 세로 병합 채우기", () => {
  /** 인건비 rowSpan 3, 운영비 rowSpan 2, 임차·위탁 rowSpan 2 · colSpan 2 */
  const mixed = (): IRBlock[] => [tableBlock(tbl([
    [c("구분"), c("항목"), c("금액"), c("비고")],
    [c("인건비", { rowSpan: 3 }), c("책임"), c("100"), c("")],
    [c(""), c("선임"), c("80"), c("")],
    [c(""), c("연구원"), c("60"), c("")],
    [c("운영비", { rowSpan: 2 }), c("임차·위탁", { rowSpan: 2, colSpan: 2 }), c(""), c("2건")],
    [c(""), c(""), c(""), c("")],
  ]))]

  it("rowSpan 은 덮인 행마다 같은 값, colSpan 은 시작 칸에만", () => {
    assert.equal(blocksToMarkdown(mixed(), GFM), [
      "| 구분 | 항목 | 금액 | 비고 |",
      "| --- | --- | --- | --- |",
      "| 인건비 | 책임 | 100 |  |",
      "| 인건비 | 선임 | 80 |  |",
      "| 인건비 | 연구원 | 60 |  |",
      "| 운영비 | 임차·위탁 |  | 2건 |",
      "| 운영비 | 임차·위탁 |  |  |",
    ].join("\n"))
  })

  it("rowSpan 이 표 끝을 넘으면 표 끝에서 자른다", () => {
    const md = blocksToMarkdown([tableBlock(tbl([[c("머리"), c("값")], [c("넘침", { rowSpan: 5 }), c("1")], [c(""), c("2")]]))], GFM)
    assert.equal(md, "| 머리 | 값 |\n| --- | --- |\n| 넘침 | 1 |\n| 넘침 | 2 |")
  })

  it("세로 병합 칸 안 중첩 표 → 표지는 시작 행에만, 자식 표 1회, 덮인 행은 표지 없는 글", () => {
    const child = tbl([[c("자식"), c("v")]])
    const md = blocksToMarkdown([tableBlock(tbl([
      [c("구분"), c("값")],
      [nestCell("병합 글", child), c("1")],
      [c(""), c("2")],
    ].map((row, r) => r === 1 ? [{ ...row[0], rowSpan: 2 }, row[1]] : row)))], GFM)
    assert.match(md, /\| 병합 글 <!-- <table parent_id="t1" child_id="t2" \/> --> \| 1 \|\n\| 병합 글 \| 2 \|/)
    assert.equal(cellMarkers(md).length, 1)
    assert.equal((md.match(/\| 자식 \|/g) ?? []).length, 1)
    assert.deepEqual(markerIds(md), [["t2", "t1"]])
  })

  it("같은 IR 을 기본 경로로 렌더하면 종전 HTML 그대로", () => {
    assert.equal(blocksToMarkdown(mixed()), [
      "<table>",
      "<tr><th>구분</th><th>항목</th><th>금액</th><th>비고</th></tr>",
      "<tr><td rowspan=\"3\">인건비</td><td>책임</td><td>100</td><td></td></tr>",
      "<tr><td>선임</td><td>80</td><td></td></tr>",
      "<tr><td>연구원</td><td>60</td><td></td></tr>",
      "<tr><td rowspan=\"2\">운영비</td><td colspan=\"2\" rowspan=\"2\">임차·위탁</td><td>2건</td></tr>",
      "<tr><td></td></tr>",
      "</table>",
    ].join("\n"))
  })
})

describe("tableFormat gfm — 표 id 일관성", () => {
  it("IR 에 markdownId 로 남는다 (원본 sourceId 와 별개)", () => {
    const blocks = oneLevel()
    blocks[0].table!.sourceId = "123"
    blocksToMarkdown(blocks, GFM)
    const parent = blocks[0].table!
    assert.equal(parent.markdownId, "t1")
    assert.equal(parent.sourceId, "123")
    assert.equal(parent.cells[1][1].blocks![1].table!.markdownId, "t2")
  })

  const twoPages = (): IRBlock[] => [
    { type: "paragraph", text: "1쪽", pageNumber: 1 },
    ...oneLevel().map(b => ({ ...b, pageNumber: 1 })),
    { type: "paragraph", text: "2쪽", pageNumber: 2 },
    tableBlock(tbl([[c("둘째 표"), nestCell("안", tbl([[c("둘째 자식"), c("v")]]))]]), 2),
  ]

  it("쪽이 다른 표 → 전체 Markdown 과 pages[].markdown 의 id 일치", () => {
    const blocks = twoPages()
    const full = blocksToMarkdown(blocks, GFM)
    const pages = blocksToPages(blocks, bs => blocksToMarkdown(bs, GFM))!
    assert.deepEqual(markerIds(full), [["t2", "t1"], ["t4", "t3"]])
    assert.deepEqual(markerIds(pages[0].markdown), [["t2", "t1"]])
    assert.deepEqual(markerIds(pages[1].markdown), [["t4", "t3"]])
  })

  it("blocksToChunks 결과의 id 가 전체 Markdown 과 일치", () => {
    const blocks = twoPages()
    const chunks = blocksToChunks(blocks, GFM)
    const tableChunks = chunks.filter(ch => ch.type === "table")
    assert.equal(tableChunks.length, 2)
    assert.deepEqual(markerIds(tableChunks[1].text), [["t4", "t3"]])
    assert.equal(tableChunks.map(ch => ch.text).join("\n\n"), blocksToMarkdown(blocks.filter(b => b.type === "table"), GFM))
  })
})

describe("tableFormat gfm — 옵션", () => {
  it("htmlTables 와 함께 지정하면 실패", async () => {
    const hwpx = await markdownToHwpx("# 제목\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n")
    const res = await parse(hwpx, { htmlTables: true, tableFormat: "gfm" })
    assert.equal(res.success, false)
    assert.ok(!res.success && /htmlTables/.test(res.error))
  })

  it("옵션 미지정 → 종전 HTML 출력 그대로", () => {
    assert.equal(blocksToMarkdown(oneLevel()), [
      "<table>",
      "<tr><th>구분</th><th>내용</th></tr>",
      "<tr><td>예산</td><td>총액<br><table>",
      "<tr><th>항목</th><th>금액</th></tr>",
      "<tr><td>인건비</td><td>100</td></tr>",
      "</table></td></tr>",
      "<tr><td>기간</td><td>1년</td></tr>",
      "</table>",
    ].join("\n"))
    const blocks = oneLevel()
    blocksToMarkdown(blocks)
    assert.equal(blocks[0].table!.markdownId, undefined) // 기본 렌더는 IR 도 건드리지 않는다
  })
})

describe("tableFormat gfm — 머리 행 표지", () => {
  /** 원본이 머리 칸으로 표시한 칸 */
  const h = (text: string, extra?: Partial<IRCell>): IRCell => c(text, { isHeader: true, ...extra })
  const headerMarkers = (md: string) =>
    [...md.matchAll(/<!-- <table id="(t\d+)"(?: parent_id="(t\d+)")? header_rows="(\d+)" \/> -->/g)].map(m => [m[1], m[2], Number(m[3])])

  it("머리 칸이 두 행에 표시된 표 → 표 윗줄에 머리 행 수", () => {
    const md = blocksToMarkdown([tableBlock(tbl([
      [h("구분"), h("2024년")],
      [h("단위"), h("억 원")],
      [c("가"), c("1")],
    ]))], GFM)
    assert.equal(md, [
      '<!-- <table id="t1" header_rows="2" /> -->',
      "| 구분 | 2024년 |",
      "| --- | --- |",
      "| 단위 | 억 원 |",
      "| 가 | 1 |",
    ].join("\n"))
  })

  it("병합된 머리 행 → 머리 칸이 걸친 자리는 그 머리 칸을 따른다", () => {
    const md = blocksToMarkdown([tableBlock(tbl([
      [h("구분", { rowSpan: 2 }), h("2024년", { colSpan: 2 }), c("")],
      [c(""), h("매출"), h("이익")],
      [c("가"), c("1"), c("2")],
    ]))], GFM)
    assert.equal(md, [
      '<!-- <table id="t1" header_rows="2" /> -->',
      "| 구분 | 2024년 |  |",
      "| --- | --- | --- |",
      "| 구분 | 매출 | 이익 |",
      "| 가 | 1 | 2 |",
    ].join("\n"))
  })

  it("머리 칸이 걸쳐 내려왔을 뿐인 행은 머리 행이 아니다", () => {
    // 첫 행에만 표시됐다: 둘째 행은 '구분'이 걸쳤을 뿐 제 칸은 보통 칸이다 (본문 행일 수 있다)
    const md = blocksToMarkdown([tableBlock(tbl([
      [h("구분", { rowSpan: 2 }), h("2024년", { colSpan: 2 }), c("")],
      [c(""), c("매출"), c("이익")],
      [c("가"), c("1"), c("2")],
    ]))], GFM)
    assert.equal(md, "| 구분 | 2024년 |  |\n| --- | --- | --- |\n| 구분 | 매출 | 이익 |\n| 가 | 1 | 2 |")
  })

  it("머리 행의 칸이 본문 행까지 걸쳐도 표시된 행까지만 센다", () => {
    const md = blocksToMarkdown([tableBlock(tbl([
      [h("구분"), h("값")],
      [h("단위", { rowSpan: 2 }), h("원")],
      [c(""), c("1")],
      [c("나"), c("2")],
    ]))], GFM)
    assert.equal(md.split("\n")[0], '<!-- <table id="t1" header_rows="2" /> -->')
  })

  it("머리 칸과 보통 칸이 섞인 행(행 이름 열)은 머리 행이 아니다", () => {
    const md = blocksToMarkdown([tableBlock(tbl([[h("가"), c("1")], [h("나"), c("2")], [h("다"), c("3")]]))], GFM)
    assert.equal(md, "| 가 | 1 |\n| --- | --- |\n| 나 | 2 |\n| 다 | 3 |")
  })

  it("머리 행이 한 줄이거나 표시가 없으면 표지를 달지 않는다", () => {
    for (const first of [h, c]) {
      const md = blocksToMarkdown([tableBlock(tbl([[first("구분"), first("값")], [c("가"), c("1")], [c("나"), c("2")]]))], GFM)
      assert.equal(md, "| 구분 | 값 |\n| --- | --- |\n| 가 | 1 |\n| 나 | 2 |")
    }
  })

  it("모든 행이 머리 칸이면 적지 않는다 (표 전체를 제목 칸으로 지정한 문서)", () => {
    const md = blocksToMarkdown([tableBlock(tbl([[h("구분"), h("값")], [h("단위"), h("원")]]))], GFM)
    assert.deepEqual(headerMarkers(md), [])
    assert.match(md, /^\| 구분 \| 값 \|$/m)
  })

  it("중첩 표 → 루트·자식 표지에 속성으로 붙는다", () => {
    const child = tbl([[h("항목"), h("금액")], [h("단위"), h("원")], [c("인건비"), c("100")]])
    const md = blocksToMarkdown([tableBlock(tbl([
      [h("구분"), h("내용")],
      [h("번호"), h("설명")],
      [c("예산"), nestCell("총액", child)],
    ]))], GFM)
    assert.deepEqual(headerMarkers(md), [["t1", undefined, 2], ["t2", "t1", 2]])
    assert.deepEqual(cellMarkers(md), [["t1", "t2"]])
  })

  it("파이프 표에서 빠진 머리 행은 세지 않는다", () => {
    // 둘째 행은 글 없는 세로 병합 칸에 통째로 덮여 그려지지 않는다 → 그려진 머리 행은 두 줄
    const md = blocksToMarkdown([tableBlock(tbl([
      [h("", { rowSpan: 2 }), h("", { rowSpan: 2 })],
      [c(""), c("")],
      [h("구분"), h("값")],
      [c("가"), c("1")],
    ]))], GFM)
    assert.equal(md, [
      '<!-- <table id="t1" header_rows="2" /> -->',
      "|  |  |",
      "| --- | --- |",
      "| 구분 | 값 |",
      "| 가 | 1 |",
    ].join("\n"))
  })

  it("1열 표는 머리 행이 두 줄이어도 종전처럼 줄로 푼다 — 파이프 표로 그려질 때만 표지", () => {
    const rows = [[h("구분")], [h("단위")], [c("가")]]
    assert.equal(blocksToMarkdown([tableBlock(tbl(rows))], GFM), "구분\n단위\n가")
    const md = blocksToMarkdown([tableBlock({ ...tbl(rows), renderAsTable: true })], GFM)
    assert.equal(md, '<!-- <table id="t1" header_rows="2" /> -->\n| 구분 |\n| --- |\n| 단위 |\n| 가 |')
  })

  it("옵션이 없으면 표지를 달지 않는다", () => {
    const md = blocksToMarkdown([tableBlock(tbl([[h("구분"), h("값")], [h("단위"), h("원")], [c("가"), c("1")]]))])
    assert.equal(md, "| 구분 | 값 |\n| --- | --- |\n| 단위 | 원 |\n| 가 | 1 |")
  })

  it("HWPX 머리 칸 → parse 결과와 쪽별 Markdown 에 같은 표지", async () => {
    const hwpx = await markdownToHwpx('<table><tr><th rowspan="2">구분</th><th colspan="2">2024년</th></tr>' +
      "<tr><th>매출</th><th>이익</th></tr><tr><td>가</td><td>1</td><td>2</td></tr></table>")
    // 생성기는 첫 행만 머리 칸으로 쓴다: 둘째 행은 '구분'이 걸쳤을 뿐이라 표지가 없다
    const firstOnly = await parse(hwpx, GFM)
    assert.ok(firstOnly.success)
    assert.deepEqual(headerMarkers(firstOnly.markdown), [])
    // 둘째 행 칸도 머리 칸으로 표시한 문서
    const zip = await JSZip.loadAsync(hwpx), section = "Contents/section0.xml"
    const rows = (await zip.file(section)!.async("string")).split(/(?=<hp:tr\b)/)
    rows[2] = rows[2].replaceAll('header="0"', 'header="1"')
    zip.file(section, rows.join(""))
    const res = await parse(await zip.generateAsync({ type: "nodebuffer" }), GFM)
    assert.ok(res.success)
    assert.ok(res.markdown.includes('<!-- <table id="t1" header_rows="2" /> -->\n| 구분 | 2024년 |  |'), res.markdown)
    assert.ok(res.pages?.length)
    for (const p of res.pages) assert.deepEqual(headerMarkers(p.markdown), [["t1", undefined, 2]])
  })
})

describe("tableFormat gfm — 종단 (parse)", () => {
  /** deep-nested-table.test.ts 와 같은 입력 — 2×2 표의 오른쪽 위 칸에 다음 단 */
  const nestHtml = (n: number): string => n === 0 ? "" :
    `<table><tr><td>L${n} 항목</td><td>L${n} 내용${n > 1 ? "<br>" + nestHtml(n - 1) : ""}</td></tr>` +
    `<tr><td>L${n} 비고</td><td>L${n} 값</td></tr></table>`

  it("HWPX 3단 중첩표 → 표지 연쇄, 전위 순서, 쪽·청크 id 일치", async () => {
    const hwpx = await markdownToHwpx(`# 제목\n\n${nestHtml(3)}\n`)
    const res = await parse(hwpx, GFM)
    assert.ok(res.success)
    assert.ok(!res.markdown.replace(/<!--[\s\S]*?-->/g, "").includes("<table")) // 표지 주석 밖에 HTML 표가 없다
    assert.deepEqual(markerIds(res.markdown), [["t2", "t1"], ["t3", "t2"]])
    assert.deepEqual(cellMarkers(res.markdown), [["t1", "t2"], ["t2", "t3"]])
    const order = ["| L3 항목 |", "| L2 항목 |", "| L1 항목 |"].map(s => res.markdown.indexOf(s))
    assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2])
    for (const p of res.pages ?? []) {
      for (const ids of markerIds(p.markdown)) assert.ok(markerIds(res.markdown).some(m => m[0] === ids[0] && m[1] === ids[1]))
    }
    const chunk = blocksToChunks(res.blocks, GFM).find(ch => ch.type === "table")!
    assert.deepEqual(markerIds(chunk.text), [["t2", "t1"], ["t3", "t2"]])
    const html = new MarkdownIt({ html: true }).render(res.markdown)
    assert.equal((html.match(/<table>/g) ?? []).length, 3)
  })
})
