/**
 * 칸 줄 모형(cellLines): 글 있는 문단 첫 줄이 앞 줄과 같은 vertpos 에 저장됐고, 그 줄들을 앞 줄 끝에 이은 칸 내용 높이를 칸 저장 높이가 품으면(100 안)
 * 앞 줄 끝에 잇는다. 칸 저장 높이가 한 줄 몫이면 잇지 않는다(그 칸은 줄을 겹쳐 저장한 칸이다).
 *
 * 근거(licbyl 자동차종합검사의 시행 등에 관한 규칙 시설ㆍ장비ㆍ인력기준 별표, 한컴 2020 PDF 6쪽): 칸 높이 5322 "리프트" 행의 "(길이×너비×상승높이×용량)"
 * 문단(0·1920)은 PDF 2쪽 맨 위 두 줄이다. 이어 흘리면 2쪽 "비고" 마지막 줄이 첫 줄에서 66207 아래(PDF 66150, 57 차), 겹쳐 두면 1920 위였다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { cellLines, type FlowCellInput } from "../src/hwp-table-lines.js"
import { flowTableRows } from "../src/hwp-table-page.js"

const seg = (v: number) => ({ v, vs: 1200, th: 1200, sp: 720, hs: 10000 })
const cell = (height: number, paras: FlowCellInput["paras"]): FlowCellInput => ({ row: 0, rowSpan: 1, height, textWidth: 10000, marginT: 141, marginB: 141, header: false, paras })
const lift = [{ text: "리프트", segs: [seg(0)] }, { text: "(길이×너비×상승높이×용량)", segs: [seg(0), seg(1920)] }]

describe("cellLines: 같은 vertpos 글 문단 첫 줄", () => {
  it("칸 저장 높이(5322)가 이은 세 줄을 품으면 앞 줄 끝에 잇는다", () => {
    assert.deepEqual(cellLines(cell(5322, lift), false).lines.map(l => l[0]), [0, 1920, 3840])
  })
  it("칸 저장 높이가 한 줄 몫(1482)이면 잇지 않는다", () => {
    assert.deepEqual(cellLines(cell(1482, lift), false).lines.map(l => l[0]), [0, 0, 1920])
  })
  it("빈 문단의 같은 vertpos 는 잇지 않는다", () => {
    assert.deepEqual(cellLines(cell(5322, [{ text: "리프트", segs: [seg(0)] }, { text: "", segs: [seg(0)] }]), false).lines.map(l => l[0]), [0, 0])
  })
  it("칸 안 되돌림이 있는 칸은 저장 높이와 견줄 수 없어 잇지 않는다", () => {
    const back = [{ text: "가", segs: [seg(3000)] }, { text: "나", segs: [seg(0)] }, { text: "다", segs: [seg(0)] }]
    // "나" 는 되돌림(앞 줄 끝 4920 에 잇는다), "다" 는 같은 vertpos 그대로 겹친다
    assert.deepEqual(cellLines(cell(9000, back), false).lines.map(l => l[0]), [3000, 4920, 4920])
  })
})

describe("licbyl 자동차종합검사의 시행 등에 관한 규칙 시설ㆍ장비ㆍ인력기준 별표 (한컴 2020 PDF 6쪽)", () => {
  const path = "bench/corpus/licbyl-byl2/17799263_자동차종합검사의 시행 등에 관한 규칙_종합검사의 시설ㆍ장비ㆍ인력기준(제14조 관련).hwpx"
  it("\"리프트\" 행은 첫 줄만 1쪽에 두고 이은 두 줄을 2쪽 맨 위로 넘긴다(넘긴 조각 = 두 줄 + 칸 여백)", { skip: !existsSync(path) }, async () => {
    const JSZip = (await import("jszip")).default
    const { DOMParser } = await import("../src/xml/dom.js")
    const { hwpxFlowTable } = await import("../src/hwpx/page-flow-table.js")
    const zip = await JSZip.loadAsync(readFileSync(path))
    const root = new DOMParser().parseFromString(await zip.file("Contents/section0.xml")!.async("string")).documentElement as unknown as Element
    const ft = hwpxFlowTable(root.getElementsByTagName("hp:tbl")[0] as unknown as Element)!
    // 본문 71716, 아래 여백 6236 (pagePr). 11행 "리프트" 를 1쪽 바닥에서 가른 뒤 2쪽 끝 행까지 흘린 표 끝 = 넘긴 조각 3202 + 행 높이
    const f = flowTableRows(ft, ft.outTop, 71716, 6236)!
    assert.deepEqual([f.rowPage[11], f.rowEnd[11], f.rowPage[12]], [0, 1, 1])
    const lines = cellLines(ft.cells.find(c => c.row === 11 && c.paras.some(p => p.text.startsWith("리프트")))!, false).lines
    assert.deepEqual(lines.map(l => l[0]), [0, 1920, 3840])
  })
})
