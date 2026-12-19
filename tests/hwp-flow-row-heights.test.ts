/**
 * 흐름(parse 쪽 세기) 행 높이를 렌더 행 높이와 같은 판정으로 잰다.
 *
 * - 옛 HWP 형식(5.1 미만) 저장본은 표 높이(sz)를 넘는 여러 행 칸이 쪽을 걸친 칸이라 행을 정하지 않는다(FlowTable.spanCap, 렌더
 *   measureTableRowHeights 의 maxTotal). rhwp task2287 교육과정 지도(5.0.5.0, 한컴 2022 PDF 415쪽): 10행 병합 칸 47708 > sz 46348 이 끝 행을
 *   4082 → 5270 으로 키워 쪽 나눔이 한 행씩 앞당겨졌다(PDF 148쪽 첫 행 40.5pt). 5.1 저장본·HWPX 는 키운다(tests/r88-span-cap-version).
 * - 칸 저장 높이를 넘는 번호 문단 칸 캐시에서 넘친 줄 수만큼 끝 줄이 한 글자뿐인 번호 문단이 있으면 칸은 저장 높이다(staleNumberCell).
 *
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 그 시험만 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import { cellLines, rowHeights, staleNumberCell, type FlowCellInput, type FlowTable } from "../src/hwp-table-lines.js"

const seg = (v: number, tp = 0) => ({ v, vs: 1000, th: 1000, sp: 500, hs: 10000, tp })
const cell = (o: Partial<FlowCellInput>): FlowCellInput => ({ row: 0, rowSpan: 1, height: 0, textWidth: 10000, marginT: 141, marginB: 141, header: false, paras: [], ...o })
const heights = (t: FlowTable) => rowHeights(t, t.cells.map(c => cellLines(c, false).lines))

describe("흐름 행 높이", () => {
  it("옛 형식 저장본(spanCap)은 표 높이(sz)를 넘는 여러 행 칸이 끝 행을 키우지 않는다", () => {
    const cells = [
      cell({ row: 0, rowSpan: 3, height: 10000, paras: [{ text: "가", segs: [seg(0)] }] }),
      ...[0, 1, 2].map(row => cell({ row, height: 2000, paras: [{ text: "나", segs: [seg(0)] }] })),
    ]
    assert.deepEqual(heights({ rows: 3, cells, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 6000, spanCap: true }), [2000, 2000, 2000])
    // 5.1 저장본·HWPX(spanCap 없음)와 sz 안의 여러 행 칸은 끝 행을 키운다
    assert.deepEqual(heights({ rows: 3, cells, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 6000 }), [2000, 2000, 6000])
    assert.deepEqual(heights({ rows: 3, cells, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0, spanCap: true }), [2000, 2000, 6000])
  })
  it("넘친 줄만큼 끝 줄이 한 글자인 번호 문단 칸은 저장 높이", () => {
    // 칸 높이 2982(두 줄 몫)에 캐시 세 줄: 둘째 번호 문단 끝 줄 "기"(textpos 32, 글 33자)
    const text = "가".repeat(32) + "기"
    const c = cell({ height: 2982, paras: [{ text: "첫 문단", segs: [seg(200)], number: true }, { text, segs: [seg(1700), seg(3000, 32)], number: true }] })
    assert.equal(staleNumberCell(c), true)
    assert.deepEqual(heights({ rows: 1, cells: [c], cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0 }), [2982])
    // 끝 줄이 두 글자면(PDF 는 캐시대로 칸을 키웠다) 캐시 높이
    const c2 = cell({ height: 2982, paras: [{ text: "첫 문단", segs: [seg(200)], number: true }, { text: text + "다", segs: [seg(1700), seg(3000, 32)], number: true }] })
    assert.equal(staleNumberCell(c2), false)
    // 번호 문단이 아니면 그대로
    assert.equal(staleNumberCell(cell({ ...c, paras: c.paras.map(p => ({ ...p, number: undefined })) })), false)
  })
})

describe("rhwp task2287 교육과정 지도 (한컴 2022 PDF 415쪽)", () => {
  const doc = fileURLToPath(new URL("../bench/corpus/rhwp/task2287/1342000_edu_curriculum_map.hwp", import.meta.url))
  it("중학교 표(PDF 146~155쪽): 첫 행부터 \"재해･재난의 원인\" 행은 3쪽 뒤, 끝 행 \"생명기술의 활용\" 은 9쪽 뒤에서 끝난다", { skip: !existsSync(doc) }, async () => {
    const r = await parse(readFileSync(doc), { rowPages: true, layoutTables: "keep" })
    assert.ok(r.success)
    if (!r.success) return
    // 내용 요소 칸과 성취기준 코드 칸이 함께 든 행
    const row = (item: string, code: string): { start: number; end: number } | undefined => {
      for (const b of r.blocks) for (const [i, cells] of (b.table?.cells ?? []).entries()) {
        const t = (cells ?? []).map(c => (c?.text ?? "").replace(/\s+/g, ""))
        if (t.includes(item) && t.includes(code)) return b.table!.rowPages?.[i]
      }
      return undefined
    }
    // 표 첫 쪽은 앞 표들 쪽 수에 따라 흔들려(이 문서 parse 는 아직 한 쪽 적다) 첫 행에서 센 쪽으로 견준다
    const first = row("저항,전류,전압사이의관계와저항의연결방법", "[9과09-03]")
    const a = row("재해･재난의원인", "[9과16-01]"), z = row("생명기술의활용", "[9기가04-09]")
    assert.ok(first && a && z)
    assert.deepEqual([a!.start - first!.start, z!.end - first!.start], [3, 9])
  })
  it("안전·건강교육 표(PDF 25~35쪽): 두 행 병합 법령 칸을 캐시 되돌림대로 갈라 끝 행이 10쪽 뒤", { skip: !existsSync(doc) }, async () => {
    const r = await parse(readFileSync(doc), { rowPages: true, layoutTables: "keep" })
    assert.ok(r.success)
    if (!r.success) return
    const t = r.blocks.find(b => b.table?.cells.some(row => (row ?? []).some(c => (c?.text ?? "").replace(/\s+/g, "").startsWith("■학교안전사고예방및보상에관한법률"))))?.table
    const rp = t?.rowPages ?? []
    assert.equal(rp.length, t?.rows)
    assert.equal(rp[rp.length - 1].end - rp[2].start, 10)
  })
})
