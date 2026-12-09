/**
 * 재현: xlsx/sheet-blocks.ts 병합 처리(86~96행)가 병합마다 keepRows·keepCols 전체를 filter 로 훑는다(병합 수 × 행 수).
 * 행마다 병합 하나가 있는 명부(흔한 서식)는 행 수의 제곱으로 느려진다. XLS 도 같은 함수를 쓴다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { sheetToBlocks } from "../src/xlsx/sheet-blocks.js"

function timeSheet(n: number): number {
  const rows = new Map<number, string[]>()
  const merges = []
  for (let r = 0; r < n; r++) { rows.set(r, [`이름${r}`, "", `값${r}`]); merges.push({ r1: r, c1: 0, r2: r, c2: 1 }) }
  const t = performance.now()
  sheetToBlocks("S", rows, 2, merges, 0, [])
  return performance.now() - t
}

test("결함: 행마다 병합 하나: 행 4배에 시간 ~16배 (제곱)", () => {
  timeSheet(2_000) // 데우기
  const a = timeSheet(40_000), c = timeSheet(160_000)
  assert.ok(c / a < 8, `행 4배에 시간 ${(c / a).toFixed(1)}배, 16만 행 ${(c / 1000).toFixed(1)}초: 병합 처리가 제곱 시간`)
})
