/**
 * 53차 리뷰 M3: 틀 표 풀기(src/table/layout-frames.ts)의 후행 빈 열 접기가 접는 열마다 칸 목록 전체를 걸러 열 수 × 칸 수였다
 * (2,500×400 표 5.6초). 큰 표는 자식 프로세스(RSS 감시)로
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { unframeLayoutTables, CELL_EDGES } from "../src/table/layout-frames.js"
import type { IRCell, IRTable } from "../src/types.js"
import { runWatched } from "./review53-watch.js"
import { budget } from "./time-budget.js"

const ALL = { t: true, b: true, l: true, r: true }
const cell = (text: string, colSpan = 1): IRCell => {
  const c: IRCell = { text, colSpan, rowSpan: 1 }
  CELL_EDGES.set(c, ALL)
  return c
}

describe("틀 표 후행 빈 열 접기는 칸 수에 선형 (53차 M3)", () => {
  // 절대 시간 상한은 느린 CI(특히 gVisor)에서 넘쳐 시간이 늘어나는 비율로 본다: 열 4배(칸 4배)에 선형이면 약 4배,
  // 종전 열 수 × 칸 수 방식은 2,500×100 0.33초 → 2,500×400 5.6초로 약 17배였다
  it("2,500×400 표(첫 열만 글)의 빈 열 399개 접기: 열 4배에 시간 10배 미만 (종전 약 17배)", { timeout: 180_000 }, async () => {
    const small = await runWatched(["frames", "2500", "100"])
    const big = await runWatched(["frames", "2500", "400"])
    for (const r of [small, big]) assert.ok(!r.killed, `RSS ${r.maxRssMB}MB 에서 멈춤`)
    assert.deepEqual([big.out.rows, big.out.cols], [2500, 1])
    const a = Math.max(small.out.ms as number, 20), b = big.out.ms as number
    assert.ok(b / a < 10, `2,500×100 ${a}ms → 2,500×400 ${b}ms (${(b / a).toFixed(1)}배)`)
    assert.ok(b < budget(30_000), `${b}ms`)
  })

  it("빈 열까지 걸친 칸은 남은 폭으로 줄이고, 글 있는 칸이 시작하는 열에서 멈춘다", () => {
    // 행 0: 가 | 나(3열 병합) | 빈 칸, 행 1: 다 | 빈 칸 4개
    const t: IRTable = {
      rows: 2, cols: 5, hasHeader: false,
      cells: [
        [cell("가"), cell("나", 3), cell(""), cell(""), cell("")],
        [cell("다"), cell(""), cell(""), cell(""), cell("")],
      ],
    }
    const r = unframeLayoutTables([{ type: "table", table: t }])[0].table!
    assert.deepEqual([r.rows, r.cols], [2, 2])
    assert.deepEqual(r.cells.map(row => row.map(c => `${c.text}/${c.colSpan}`)), [["가/1", "나/1"], ["다/1", "/1"]])
  })

  it("시작하는 칸이 없는 열(왼쪽 칸이 걸침)에서 멈춘다", () => {
    const t: IRTable = {
      rows: 2, cols: 3, hasHeader: false,
      cells: [
        [cell("가"), cell("", 2), cell("")],
        [cell("다"), cell("라", 2), cell("")],
      ],
    }
    const r = unframeLayoutTables([{ type: "table", table: t }])[0].table!
    assert.deepEqual([r.rows, r.cols], [2, 2])
  })
})
