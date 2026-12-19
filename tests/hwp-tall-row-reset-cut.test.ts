/**
 * 쪽보다 높은 칸 나눔 행에서 흐름이 넘친 줄 바로 앞 줄이 캐시가 가른 글자처럼 놓은 표 줄(되돌림)이고 그 줄이 제 줄 간격보다 적게 남기고 들면
 * 거기서 가른다.
 *
 * rhwp issue5782 방호장치 시험방법 별표(한컴 2022 PDF 12쪽, 같은 바이트의 issue6122 PDF): 7행 내용 칸 넷째 문단 "<표 1>" 줄(높이 13311)을
 * 캐시가 다음 쪽으로 넘겼다(줄 vertpos 0). 흐름은 그 줄이 본문 바닥에 54 남기고 든다고 보아 6쪽에 두었고, 한 줄씩 앞당겨진 끝 쪽 몫이
 * 짧아져 8~12행을 한 쪽에 모아 11쪽이었다. PDF 는 그 줄부터 7쪽, 8쪽 끝 행이 9행, 10행부터 9쪽.
 *
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 그 시험만 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import { flowTableRows, type FlowCellInput, type FlowTable } from "../src/hwp-table-page.js"

describe("쪽보다 높은 칸 나눔 행의 캐시 되돌림", () => {
  const cell = (o: Partial<FlowCellInput>): FlowCellInput => ({ row: 0, rowSpan: 1, height: 0, textWidth: 10000, marginT: 0, marginB: 0, header: false, paras: [], ...o })
  const seg = (v: number, vs = 1000) => ({ v, vs, th: 1000, sp: 600, hs: 10000 })
  // 줄 0~6400 다섯 줄 뒤 캐시가 되돌린 높이 1900 줄(글자처럼 놓은 표 문단, 앞 줄 끝에 이으면 8000~9900, 본문 10000 에 든다), 그 뒤 줄 다섯(10500 부터 넘친다)
  const inline = [{ key: "표", rows: 1 }]
  const paras = [
    { text: "가", segs: [0, 1600, 3200, 4800, 6400].map(v => seg(v)) },
    { text: "", segs: [seg(0, 1900)], inline },
    { text: "나", segs: [2500, 4100, 5700, 7300, 8900].map(v => seg(v)) },
  ]
  it("흐름이 넘친 줄 바로 앞의 되돌린 개체 줄부터 다음 쪽", () => {
    const t: FlowTable = { rows: 1, cells: [cell({ paras })], cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0 }
    const flow = flowTableRows(t, 0, 10000, 0)
    assert.deepEqual(flow?.linePages?.[0], [0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1])
  })
  it("되돌린 줄이 글 줄이면 흐름대로(쪽보다 높은 행)", () => {
    // rhwp issue5966 가맹사업 심사지침(한컴 PDF 142쪽, 옛 캐시): 넘친 줄 바로 앞 되돌린 글 줄(높이 1100)이 33·403·456 남기고 든다(줄 간격 660). PDF 는 흐름대로
    const p2 = [paras[0], { text: "다", segs: [seg(0, 1900)] }, paras[2]]
    const t: FlowTable = { rows: 1, cells: [cell({ paras: p2 })], cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0 }
    const flow = flowTableRows(t, 0, 10000, 0)
    assert.deepEqual(flow?.linePages?.[0], [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1])
  })
  it("되돌린 개체 줄이 제 줄 간격보다 많이 남기고 들면 흐름대로(쪽보다 높은 행)", () => {
    // 되돌린 줄 8000~9200 은 800 남기고 든다(줄 간격 600). 옛 캐시일 수 있다
    const p2 = [paras[0], { text: "", segs: [seg(0, 1200)], inline }, { text: "나", segs: [1800, 3400, 5000, 6600, 8200].map(v => seg(v)) }]
    const t: FlowTable = { rows: 1, cells: [cell({ paras: p2 })], cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0 }
    const flow = flowTableRows(t, 0, 10000, 0)
    assert.deepEqual(flow?.linePages?.[0], [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1])
  })
  it("되돌린 줄이 넘친 줄 두 줄 앞이면 흐름대로(쪽보다 높은 행)", () => {
    // 되돌린 줄 8000~8300, 그 뒤 8900~9400 은 들고 10000~11000 이 넘친다: 되돌림은 넘친 줄 두 줄 앞이라 옛 캐시일 수 있다
    const p2 = [paras[0], { text: "", segs: [seg(0, 300)], inline }, { text: "나", segs: [seg(900, 500), ...[2000, 3600, 5200, 6800, 8400].map(v => seg(v))] }]
    const t: FlowTable = { rows: 1, cells: [cell({ paras: p2 })], cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0 }
    const flow = flowTableRows(t, 0, 10000, 0)
    assert.deepEqual(flow?.linePages?.[0], [0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1])
  })
})

describe("앞 글 문단 끝 줄과 같은 vertpos 에 저장된 글 문단 첫 줄", () => {
  // 0행 8000 아래 1행 칸: 문단0 "가" 0+1200(간격 720), 문단1 "나" 0+1200·1920+1200. 문단1 첫 줄을 문단0 에 겹치지 않고 앞 줄 끝에 이으면
  // 본문 10000 에 들지 않아 다음 쪽이다(rhwp issue5782 4행 "가." 문단: 한컴 PDF 2쪽. 쪽에 한 줄 자리만 남았다)
  const sg = (v: number) => ({ v, vs: 1200, th: 1200, sp: 720, hs: 10000 })
  const table = (h: number): FlowTable => ({
    rows: 2, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0,
    cells: [
      { row: 0, rowSpan: 1, height: 8000, textWidth: 10000, marginT: 0, marginB: 0, header: false, paras: [] },
      { row: 1, rowSpan: 1, height: h, textWidth: 10000, marginT: 0, marginB: 0, header: false, paras: [{ text: "가", segs: [sg(0)] }, { text: "나", segs: [sg(0), sg(1920)] }] },
    ],
  })
  it("칸 저장 높이가 이은 두 줄을 품으면 앞 줄 끝에 이어 흘린다", () => {
    assert.deepEqual(flowTableRows(table(4000), 0, 10000, 0)?.linePages?.[1], [0, 1, 1])
  })
  it("품지 못하면 겹친 줄 그대로(rhwp issue1891 저장 높이 282 칸)", () => {
    assert.deepEqual(flowTableRows(table(2000), 0, 10000, 0)?.linePages?.[1], [0, 0, 1])
  })
})

describe("rhwp issue5782 방호장치 시험방법 별표 (한컴 PDF 12쪽)", () => {
  const doc = fileURLToPath(new URL("../bench/corpus/rhwp/issue5782/2181727_press_guard_test_methods.hwp", import.meta.url))
  it("12쪽, 9행은 8쪽 끝 행이고 10행부터 9쪽", { skip: !existsSync(doc) }, async () => {
    const buf = readFileSync(doc)
    for (const opts of [{}, { reflowPages: true }]) {
      const r = await parse(buf, { rowPages: true, layoutTables: "keep", ...opts })
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(r.metadata?.pageCount, 12)
      const t = r.blocks.find(b => b.table)?.table
      assert.deepEqual([9, 10].map(i => t?.rowPages?.[i]?.start), [8, 9])
    }
  })
  it("갈린 칸 안 떠 있는 표 블록은 앞 칸 글 문단 쪽(7행 \"<표 2>\" 표는 7쪽)", { skip: !existsSync(doc) }, async () => {
    const r = await parse(readFileSync(doc))
    assert.ok(r.success)
    if (!r.success) return
    const tables: Array<{ page?: number; head: string }> = []
    const walk = (bs: typeof r.blocks): void => bs.forEach(b => {
      if (b.table) {
        tables.push({ page: b.pageNumber, head: (b.table.cells[0] ?? []).map(c => c?.text ?? "").join("|") })
        b.table.cells.forEach(row => row?.forEach(c => walk(c?.blocks ?? [])))
      }
    })
    walk(r.blocks)
    assert.equal(tables.find(t => t.head.startsWith("50V 이하의 전원선용 단자") && t.head.includes("9610-4-4"))?.page, 7)
  })
  it("4행 칸 \"가. 방호장치를 각도눈금이…\" 문단은 2쪽(앞 문단 줄과 같은 vertpos 0 에 저장, 1쪽엔 한 줄 자리뿐)", { skip: !existsSync(doc) }, async () => {
    const r = await parse(readFileSync(doc))
    assert.ok(r.success)
    if (!r.success) return
    let page: number | undefined
    const walk = (bs: typeof r.blocks): void => bs.forEach(b => {
      if (page === undefined && (b.text ?? "").startsWith("가. 방호장치를 각도눈금이")) page = b.pageNumber
      b.table?.cells.forEach(row => row?.forEach(c => walk(c?.blocks ?? [])))
    })
    walk(r.blocks)
    assert.equal(page, 2)
  })
})
