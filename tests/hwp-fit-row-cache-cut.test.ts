/**
 * 캐시가 칸 줄을 되돌려(쪽에서 갈라) 저장한 행이 흐름으로는 한 쪽에 다 들어도, 남는 자리가 되돌린 줄 한 줄 몫(줄 높이 + 앞 줄 간격 + 칸 위아래 여백)
 * 보다 작으면 캐시 갈림을 따른다. 그만큼은 흐름의 행 높이 어림이 한컴과 다를 수 있는 폭이다.
 *
 * - licbyl 총포ㆍ도검ㆍ화약류 등의 안전관리에 관한 법률 시행규칙 행정처분기준 별표(한컴 PDF 15쪽): 남는 자리 297·384 인 갈린 행을 한 쪽에 두면
 *   끝 행 "비고" 의 "1. 위반행위가 둘 이상인 경우…" 가 14쪽(PDF 15쪽)
 * - rhwp task2287 교육과정 지도(한컴 2022 PDF 415쪽): parse·reflowPages 414 → 415쪽
 *
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 그 시험만 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import { flowTableRows, type FlowCellInput, type FlowTable } from "../src/hwp-table-page.js"

describe("흐름: 한 쪽에 드는 갈린 행의 캐시 되돌림", () => {
  const seg = (v: number) => ({ v, vs: 1000, th: 1000, sp: 500, hs: 10000 })
  const cell = (row: number, o: Partial<FlowCellInput>): FlowCellInput => ({ row, rowSpan: 1, height: 0, textWidth: 10000, marginT: 0, marginB: 0, header: false, paras: [], ...o })
  // 0행 아래 1행 칸: 줄 500, 캐시가 되돌린 줄 0(앞 줄 끝에 이으면 2000~3000). 한 줄 몫 1500
  // 2행(4000)은 표가 쪽을 넘게(흐름이 표를 흘리게) 둔다
  const table = (h0: number): FlowTable => ({
    rows: 3, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0,
    cells: [cell(0, { height: h0 }), cell(1, { paras: [{ text: "가", segs: [seg(500)] }, { text: "나", segs: [seg(0)] }] }), cell(2, { height: 4000 })],
  })
  it("남는 자리가 한 줄 몫보다 작으면 되돌린 줄부터 다음 쪽", () => {
    // 6600 + 3000 = 9600: 남는 자리 400
    assert.deepEqual(flowTableRows(table(6600), 0, 10000, 0)?.linePages?.[1], [0, 1])
  })
  it("한 줄 몫 넘게 남으면 흐름대로 한 쪽", () => {
    // 4000 + 3000 = 7000: 남는 자리 3000
    assert.deepEqual(flowTableRows(table(4000), 0, 10000, 0)?.linePages?.[1], [0, 0])
  })
})

const corpus = (p: string) => fileURLToPath(new URL(`../bench/corpus/${p}`, import.meta.url))
const pageOfText = (blocks: Array<{ text?: string; pageNumber?: number; table?: { cells: Array<Array<{ blocks?: unknown[] } | null> | null> } }>, head: string): number | undefined => {
  for (const b of blocks) {
    if ((b.text ?? "").startsWith(head)) return b.pageNumber
    for (const row of b.table?.cells ?? []) for (const c of row ?? []) {
      const p = c?.blocks ? pageOfText(c.blocks as typeof blocks, head) : undefined
      if (p !== undefined) return p
    }
  }
  return undefined
}

describe("licbyl 총포ㆍ도검ㆍ화약류 행정처분기준 별표 (한컴 PDF 15쪽)", () => {
  const base = "licbyl-byl/18295985_총포ㆍ도검ㆍ화약류 등의 안전관리에 관한 법률 시행규칙_행정처분기준(제52조 관련)"
  for (const ext of ["hwp", "hwpx"]) {
    const doc = corpus(`${base}.${ext}`)
    it(`${ext}: "1. 위반행위가 둘 이상인 경우" 는 15쪽`, { skip: !existsSync(doc) }, async () => {
      const r = await parse(readFileSync(doc))
      assert.ok(r.success)
      if (r.success) assert.equal(pageOfText(r.blocks, "1. 위반행위가 둘 이상인 경우"), 15)
    })
  }
})

describe("rhwp task2287 교육과정 지도 (한컴 2022 PDF 415쪽)", () => {
  const doc = corpus("rhwp/task2287/1342000_edu_curriculum_map.hwp")
  it("parse 415쪽", { skip: !existsSync(doc) }, async () => {
    const r = await parse(readFileSync(doc))
    assert.ok(r.success)
    if (r.success) assert.equal(r.metadata?.pageCount, 415)
  })
})
