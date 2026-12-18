/**
 * 틀 칸 안 칸 나눔 중첩 표(조판 캐시가 높이를 담지 않은 표)의 여러 칸 행 쪽 (HWP·HWPX).
 *
 * - 두 줄 이상인 칸이 있는 여러 칸 행은 칸마다 줄 사이에서 가른다: licbyl 벌점관리기준 별표(한컴 PDF 16쪽) 틀 칸 안 75행 표의 "라) 그 밖의
 *   구조부에" 행은 첫 줄이 4쪽 바닥, 나머지가 5쪽이다. 행째 넘기면 쪽 바닥 행마다 한 쪽씩 늦어 "다. 그 밖의 건설엔지니어링사업자" 문단이 13쪽(PDF 12)
 * - 칸 줄은 줄 간격까지 이 쪽에 들어야 한다: 같은 PDF 10·11쪽, 두 줄 행 "나) 기록유지 또는 보고" 는 첫 줄만 들 자리에서 통째 11쪽
 * - 칸 문단 안에서 앞 줄과 같은 vertpos 인 줄([0, 0])은 캐시가 그 줄부터 다음 쪽에 둔 줄이다: "다) 건설사업관리기술인 지시사항의" 행은 첫 줄만 5쪽
 * - 갈린 칸은 다음 쪽에서 칸 위 여백과 다시 그린 머리 행 아래에서 잇는다: rhwp issue1891_external_bindata_link(한컴 2020 PDF 70쪽) 대비표
 * - 캐시가 높이를 담은 틀 칸 안 중첩 표는 앵커 문단 쪽이다: licbyl 상표법 시행규칙 국제출원서(한컴 PDF 17쪽)
 * - 끝 쪽 칸 뒤 문단의 중첩 표가 칸 줄로 저장 높이보다 자라 본문을 넘으면 한 쪽 더: 같은 PDF 17쪽(16쪽 끝 3×5 표의 바닥)
 *
 * 기대값은 한컴 PDF 에서 잰 쪽이다. 코퍼스(bench/corpus, gitignore) 문서가 없으면 그 시험만 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import { flowTableRows, grownTailSpills, linePageMarks, type FlowCellInput, type FlowSeg, type FlowTable } from "../src/hwp-table-page.js"
import type { IRBlock } from "../src/types.js"

const seg = (v: number): FlowSeg => ({ v, vs: 1000, th: 1000, sp: 600, hs: 10000 })
const cell = (row: number, segs: number[], o: Partial<FlowCellInput> = {}): FlowCellInput => ({
  row, rowSpan: 1, height: 0, textWidth: 10000, marginT: 0, marginB: 0, header: false,
  paras: [{ text: "글", segs: segs.map(seg) }], ...o,
})
const table = (cells: FlowCellInput[], o: Partial<FlowTable> = {}): FlowTable => ({
  rows: Math.max(...cells.map(c => c.row + c.rowSpan)), cells, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0, ...o,
})

/**
 * 틀 표(1행 1칸): "앞 글" 0, 중첩 표 앵커 문단 1600, "뒤 글" 2600(앵커 줄 바로 아래: 캐시가 표 높이를 담지 않았다).
 * 중첩 표 2열: 0행 = 세 줄 칸 + 한 줄 칸(높이 4200, 표 위 1600 에서 5800 까지), 1행 = row1 줄 칸 + 한 줄 칸
 */
function frame(row1: number[]): { ft: FlowTable; nest: FlowTable } {
  const nest = table([cell(0, [0, 1600, 3200]), cell(0, [0]), cell(1, row1), cell(1, [0])], { declared: 5000 })
  const host: FlowCellInput = {
    row: 0, rowSpan: 1, height: 0, textWidth: 10000, marginT: 0, marginB: 0, header: false,
    paras: [{ text: "앞 글", segs: [seg(0)] }, { text: "", segs: [seg(1600)], nest: [{ ...nest, vertOffset: 0 }] }, { text: "뒤 글", segs: [seg(2600)] }],
  }
  return { ft: table([host]), nest: host.paras[1].nest![0] }
}

const rowsOf = (ft: FlowTable, nest: FlowTable, body: number) => {
  const flow = flowTableRows(ft, 0, body, 0)
  assert.ok(flow)
  const marks = linePageMarks(ft, flow)
  return { rows: marks.rows.get(nest), paras: marks.paras.get(ft.cells[0]) }
}

describe("틀 칸 안 칸 나눔 중첩 표의 여러 칸 행", () => {
  it("두 줄 칸이 있는 행은 줄 사이에서 가른다: 1행 첫 줄은 1쪽, 둘째 줄과 뒤 글은 2쪽", () => {
    // 1행 줄 5800–6800(간격까지 7400), 7400–8400. 본문 8000
    const { ft, nest } = frame([0, 1600])
    const { rows, paras } = rowsOf(ft, nest, 8000)
    assert.deepEqual(rows, [0, 0])
    assert.deepEqual(paras, [0, 0, 1])
  })

  it("줄 간격까지 들지 않는 첫 줄은 행째 다음 쪽", () => {
    // 1행 첫 줄 바닥 6800 은 본문 7200 안이지만 줄 간격(600)까지는 7400
    const { ft, nest } = frame([0, 1600])
    assert.deepEqual(rowsOf(ft, nest, 7200).rows, [0, 1])
  })

  it("칸 문단의 [0, 0] 줄은 캐시가 다음 쪽에 둔 줄이다: 둘째 줄과 뒤 글 2쪽", () => {
    // 둘째 줄을 첫 줄 아래(7400)로 잇고 되돌림으로 본다. 겹쳐 두면 뒤 글이 6800 에서 끝나 한 쪽(본문 9000)에 다 들었다
    const { ft, nest } = frame([0, 0])
    const { rows, paras } = rowsOf(ft, nest, 9000)
    assert.deepEqual(rows, [0, 0])
    assert.deepEqual(paras, [0, 0, 1])
  })

  it("머리 행 반복 표를 가르면 다음 쪽 맨 위에 머리 행 높이만큼 내려 잇는다", () => {
    // 0행(머리 칸, 1000) 아래 1행 네 줄(2600–8400), 뒤 글 8400–9400. 본문 7000: 셋째 줄(5800)부터 다음 쪽, 다음 쪽은 머리 행 1000 아래에서
    // 3600 을 더 흘려 4600 에서 끝난다(머리 행을 빼면 3600)
    const nest = table([cell(0, [0], { header: true }), cell(0, [0], { header: true }), cell(1, [0, 1600, 3200, 4800]), cell(1, [0])], { declared: 5000, repeatHeader: true })
    const host: FlowCellInput = {
      row: 0, rowSpan: 1, height: 0, textWidth: 10000, marginT: 0, marginB: 0, header: false,
      paras: [{ text: "앞 글", segs: [seg(0)] }, { text: "", segs: [seg(1600)], nest: [{ ...nest, vertOffset: 0 }] }, { text: "뒤 글", segs: [seg(2600)] }],
    }
    const flow = flowTableRows(table([host]), 0, 7000, 0)
    assert.equal(flow?.pages, 1)
    assert.equal(flow?.end, 4600)
  })

  it("한 줄 칸들의 행은 행째 넘긴다", () => {
    const { ft, nest } = frame([0])
    // 1행(5800–6800) 바닥이 본문 6500 을 넘는다
    assert.deepEqual(rowsOf(ft, nest, 6500).rows, [0, 1])
  })
})

const pageOf = (blocks: IRBlock[], head: string): number | undefined => {
  for (const b of blocks) {
    if ((b.text ?? "").startsWith(head)) return b.pageNumber
    for (const row of b.table?.cells ?? []) for (const c of row ?? []) {
      const p = c?.blocks ? pageOf(c.blocks, head) : undefined
      if (p !== undefined) return p
    }
  }
  return undefined
}

describe("끝 쪽 칸 뒤 문단의 중첩 표가 저장 높이보다 자라 본문을 넘으면 한 쪽 더 (grownTailSpills)", () => {
  // 틀 칸: "앞 글" 50000, 캐시가 쪽을 넘긴 빈 문단 0(끝 쪽)에 위아래 배치 1행 표(저장 높이 60000, 칸 줄 lines 개 × 1000)
  const frameWith = (lines: number): FlowTable => {
    const nest = table([{ ...cell(0, []), paras: [{ text: "", segs: Array.from({ length: lines }, (_, k) => ({ ...seg(k * 1000), sp: 0 })) }], marginT: 141, marginB: 141 }], { declared: 60000 })
    return table([{ ...cell(0, []), height: 130000, marginT: 141, marginB: 141, paras: [{ text: "앞 글", segs: [seg(50000)] }, { text: "", segs: [seg(0)], nest: [{ ...nest, vertOffset: 0 }] }] }])
  }
  it("칸 줄로 잰 표 70282(저장 60000)는 본문 65764 를 넘는다", () => {
    assert.equal(grownTailSpills(frameWith(70), 65764), true)
  })
  it("저장 높이대로 드는 표(칸 줄 59 줄)는 넘지 않는다", () => {
    assert.equal(grownTailSpills(frameWith(59), 65764), false)
  })
  it("본문이 자란 표를 품으면 넘지 않는다", () => {
    assert.equal(grownTailSpills(frameWith(70), 75686), false)
  })
})

describe("캐시가 높이를 담은 틀 칸 안 중첩 표는 앵커 문단 쪽", () => {
  // licbyl 상표법 시행규칙 국제출원서(한컴 PDF 17쪽): 틀 칸 빈 문단에 붙은 위아래 배치 표들. 칸 문단은 쪽마다 캐시 되돌림(0)으로 넘어가는데 표 블록은
  // 틀 표가 시작한 쪽에 남아 쪽 바닥 다음 표들이 한 쪽씩 앞이었다
  const base = "licbyl/18194893_상표법 시행규칙_국제출원서"
  for (const fmt of ["hwpx", "hwp"]) {
    const path = fileURLToPath(new URL(`../bench/corpus/${base}.${fmt}`, import.meta.url))
    it(`${fmt}: 표 블록과 뒤 문단이 PDF 쪽`, { skip: !existsSync(path) }, async () => {
      const r = await parse(readFileSync(path))
      assert.ok(r.success)
      if (!r.success) return
      const tableOf = (head: string) => r.blocks.find(b => b.type === "table" && (b.table?.cells[0] ?? []).some(c => (c?.text ?? "").startsWith(head)))?.pageNumber
      assert.equal(tableOf("(c)"), 2)
      assert.equal(pageOf(r.blocks, "3. ENTITLEMENT TO FILE"), 3)
      assert.equal(pageOf(r.blocks, "7. THE MARK"), 5)
      assert.equal(pageOf(r.blocks, "8. COLOR(S) CLAIMED"), 6)
      assert.equal(pageOf(r.blocks, "11. DESIGNATIONS"), 9)
      // 16쪽 끝 3×5 표(저장 69064, 칸 줄로 72394)가 바닥을 넘어 17쪽 맨 위에 남는다
      assert.equal(r.metadata?.pageCount, 17)
    })
  }
})

describe("rhwp issue1891_external_bindata_link (한컴 2020 PDF 70쪽)", () => {
  const path = fileURLToPath(new URL("../bench/corpus/rhwp/issue1891_external_bindata_link.hwpx", import.meta.url))
  it("갈린 칸 안 표 행은 다음 쪽 칸 위 여백 아래에서 잇는다: 대비표 \"나) 장애인등의 이용이 가능한 샤워실\" 10쪽", { skip: !existsSync(path) }, async () => {
    const r = await parse(readFileSync(path))
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageCount, 70)
    assert.equal(pageOf(r.blocks, "나) 장애인등의 이용이 가능한 샤워실"), 10)
    assert.equal(pageOf(r.blocks, "가) 장애인등의 이용이 가능한 욕실"), 9)
  })
})

describe("licbyl 건설기술 진흥법 시행령 벌점관리기준 별표 (한컴 PDF 16쪽)", () => {
  const base = "licbyl-byl2/18177393_건설기술 진흥법 시행령_건설공사 등의 벌점관리기준(제87조제5항 관련)"
  for (const fmt of ["hwpx", "hwp"]) {
    const path = fileURLToPath(new URL(`../bench/corpus/${base}.${fmt}`, import.meta.url))
    it(`${fmt}: 틀 칸 안 표 행과 표 뒤 문단이 PDF 쪽`, { skip: !existsSync(path) }, async () => {
      const r = await parse(readFileSync(path), { rowPages: true })
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(r.metadata?.pageCount, 16)
      const tables = r.blocks.filter(b => b.type === "table")
      const startOf = (lead: string) => {
        for (const b of tables) {
          const i = b.table!.cells.findIndex(row => row.some(c => (c?.text ?? "").replace(/\s+/g, "").startsWith(lead)))
          if (i >= 0) return b.table!.rowPages?.[i]?.start
        }
        return undefined
      }
      // 줄 사이에서 갈린 행(첫 줄 쪽)과 통째 넘어간 두 줄 행
      assert.equal(startOf("라)그밖의구조부에구조물의허용균열폭보다작은"), 4)
      assert.equal(startOf("다)건설사업관리기술인지시사항의"), 5)
      assert.equal(startOf("나)품질관리계획또는품질시험계획과다르게"), 6)
      assert.equal(startOf("가)시공자가제출한계획또는시험성과에대한검토를"), 9)
      assert.equal(startOf("나)기록유지또는보고절차를이행하지않거나관련기준과다르게하여계획공정"), 11)
      assert.equal(pageOf(r.blocks, "다. 그 밖의 건설엔지니어링사업자"), 12)
      assert.equal(pageOf(r.blocks, "라. 측정기관은 해당 업체"), 14)
      assert.equal(pageOf(r.blocks, "3) 1) 및 2)에 따른 경감사유"), 15)
      assert.equal(pageOf(r.blocks, "사. 벌점 부과 기한"), 15)
      assert.equal(pageOf(r.blocks, "6. 벌점 공개"), 16)
    })
  }
})
