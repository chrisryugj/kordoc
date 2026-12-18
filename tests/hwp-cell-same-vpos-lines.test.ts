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
import { flowTableRows, type FlowTable } from "../src/hwp-table-page.js"
import { parse } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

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

describe("flowTableRows: 행 높이만 조금 넘치는 행의 가운데 정렬 칸", () => {
  // 0행 7600, 1행 높이 2531 에 한 줄(칸 내용 1482), 2행 2000. 본문 9600: 위 정렬이면 1행 줄 바닥 1341 이 남은 2000 에 들고,
  // 가운데 정렬이면 524 내려앉아 넘친다
  const table = (align?: "CENTER", rows = 3): FlowTable => ({
    rows, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0,
    cells: [cell(7600, [{ text: "위", segs: [seg(0)] }]), { ...cell(2531, [{ text: "2. 검사장비", segs: [seg(0)] }]), row: 1, ...(align ? { align } : {}) },
      { ...cell(2000, [{ text: "아래", segs: [seg(0)] }]), row: 2 }].slice(0, rows),
  })
  it("가운데 정렬: 행째 다음 쪽", () => assert.deepEqual(flowTableRows(table("CENTER"), 0, 9600, 0)?.rowPage, [0, 1, 1]))
  it("위 정렬: 이 쪽 바닥까지(종전)", () => assert.deepEqual(flowTableRows(table(), 0, 9600, 0)?.rowPage, [0, 0, 1]))
  it("표 끝 행은 가운데 정렬이어도 이 쪽 바닥까지", () => assert.deepEqual(flowTableRows(table("CENTER", 2), 0, 9600, 0)?.rowPage, [0, 0]))
})

describe("licbyl 자동차종합검사의 시행 등에 관한 규칙 시설ㆍ장비ㆍ인력기준 별표 (한컴 2020 PDF 6쪽)", () => {
  const pageOf = (blocks: IRBlock[], head: string): number | undefined => {
    for (const b of blocks) {
      if ((b.text ?? "").startsWith(head)) return b.pageNumber
      for (const row of b.table?.cells ?? []) for (const c of row ?? []) { const p = c?.blocks ? pageOf(c.blocks, head) : undefined; if (p !== undefined) return p }
    }
    return undefined
  }
  for (const fmt of ["hwpx", "hwp"]) {
    const path = `bench/corpus/licbyl-byl2/17799263_자동차종합검사의 시행 등에 관한 규칙_종합검사의 시설ㆍ장비ㆍ인력기준(제14조 관련).${fmt}`
    it(`${fmt}: "2. 검사장비" 3쪽, "가. 검사장비는 관능" 4쪽`, { skip: !existsSync(path) }, async () => {
      const r = await parse(readFileSync(path))
      assert.ok(r.success && r.metadata?.pageCount === 6)
      assert.deepEqual([pageOf(r.blocks, "2. 검사장비"), pageOf(r.blocks, "가. 검사장비는 관능")], [3, 4])
    })
  }
})
