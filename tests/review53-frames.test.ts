/**
 * 53차 리뷰 M3: 틀 표 풀기(src/table/layout-frames.ts)의 후행 빈 열 접기가 접는 열마다 칸 목록 전체를 걸러 열 수 × 칸 수였다
 * (2,500×400 표 5.6초). 큰 표는 자식 프로세스(RSS 감시)로
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { unframeLayoutTables, CELL_EDGES } from "../src/table/layout-frames.js"
import type { IRCell, IRTable } from "../src/types.js"
import { runWatched } from "./review53-watch.js"

const ALL = { t: true, b: true, l: true, r: true }
const cell = (text: string, colSpan = 1): IRCell => {
  const c: IRCell = { text, colSpan, rowSpan: 1 }
  CELL_EDGES.set(c, ALL)
  return c
}

describe("틀 표 후행 빈 열 접기는 칸 수에 선형 (53차 M3)", () => {
  it("2,500×400 표(첫 열만 글)의 빈 열 399개를 2초 안에 접는다 (종전 5.6초)", { timeout: 180_000 }, async () => {
    const r = await runWatched(["frames", "2500", "400"])
    assert.ok(!r.killed, `RSS ${r.maxRssMB}MB 에서 멈춤`)
    assert.deepEqual([r.out.rows, r.out.cols], [2500, 1])
    assert.ok((r.out.ms as number) < 2_000, `${r.out.ms}ms`)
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
