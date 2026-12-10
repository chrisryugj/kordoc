/**
 * 57차 리뷰: 문서 비교가 차원이 크게 다른 표 짝마다 (행 수 합) × (큰 열 수) 칸 diff 를 만들어 입력 칸보다 수백 배 커졌다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { diffBlocks } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

const cell = (text: string) => ({ text, colSpan: 1, rowSpan: 1 })
const table = (rows: string[][]): IRBlock => ({ type: "table", table: { rows: rows.length, cols: rows[0]!.length, cells: rows.map(r => r.map(cell)), hasHeader: false } } as IRBlock)

test("diffBlocks: 1×200 표와 2,000×1 표가 짝지어져도 칸 diff 는 두 표 칸 수에 비례한다", () => {
  const T = 5, R = 2000, C = 200
  const aCell = Array(R / C).fill("x").join(" ")
  const A: IRBlock[] = [], B: IRBlock[] = []
  for (let k = 0; k < T; k++) {
    A.push({ type: "paragraph", text: `표 ${k}` }, table([Array.from({ length: C }, () => aCell)]))
    B.push({ type: "paragraph", text: `표 ${k}` }, table(Array.from({ length: R }, () => ["x"])))
  }
  const r = diffBlocks(A, B)
  let cells = 0
  for (const d of r.diffs) for (const row of d.cellDiffs ?? []) cells += row.length
  const input = T * (R + C)
  // 고치기 전: 칸 1.1만 개 입력에 칸 diff 200만 개(표 100쌍이면 4,002만 개·RSS 2.6GB)
  assert.ok(cells <= input * 4, `입력 칸 ${input}, 칸 diff ${cells}`)
  // 짝은 그대로 modified 로 남는다(칸 diff 만 없다)
  assert.equal(r.stats.modified, T)
  assert.ok(r.diffs.filter(d => d.type === "modified").every(d => d.before?.type === "table" && d.after?.type === "table" && d.cellDiffs === undefined))
})

test("diffBlocks: 같은 차원 표·행이나 열을 넣고 뺀 표·작은 표는 종전처럼 칸 diff 를 낸다", () => {
  const rows = (n: number, cols: number, tag = "") => Array.from({ length: n }, (_, r) => Array.from({ length: cols }, (_, c) => `값${r}-${c}${r === 3 && c === 1 ? tag : ""}`))
  // 같은 차원, 칸 하나 바뀜
  let r = diffBlocks([table(rows(50, 8))], [table(rows(50, 8, "고침"))])
  let d = r.diffs.find(x => x.type === "modified")
  assert.ok(d?.cellDiffs, JSON.stringify(r.stats))
  assert.equal(d!.cellDiffs!.flat().filter(c => c.type === "modified").length, 1)
  // 열 하나 넣음
  r = diffBlocks([table(rows(50, 8))], [table(rows(50, 9))])
  d = r.diffs.find(x => x.type === "modified")
  assert.ok(d?.cellDiffs)
  // 행 절반을 뺌
  r = diffBlocks([table(rows(50, 8))], [table(rows(25, 8))])
  d = r.diffs.find(x => x.type === "modified")
  assert.ok(d?.cellDiffs)
  // 차원이 달라도 작은 표(3×1 과 1×4)
  r = diffBlocks([table([["가"], ["나"], ["다"]])], [table([["가", "나", "다", "라"]])])
  d = r.diffs.find(x => x.type === "modified")
  assert.ok(d?.cellDiffs, JSON.stringify(r.diffs))
})
