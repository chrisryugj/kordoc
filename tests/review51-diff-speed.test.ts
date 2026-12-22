/**
 * 51차 리뷰: 문서 비교 시간. 종전엔 모든 m×n 쌍을 재고 쌍마다 Levenshtein(최대 5000×5000)을 돌려
 * 실문서(760블록) 22.7초, 2,400자 문단 40개끼리 43.9초였다. 시간 기준은 부하에서도 흔들리지 않게 넉넉히 둔다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { diffBlocks } from "../src/diff/compare.js"
import type { IRBlock } from "../src/types.js"
import { budget } from "./time-budget.js"

/** 결정적 난수 (시드 고정, 32비트 곱셈) */
function rng(seed: number): () => number {
  let x = seed
  return () => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 2 ** 32)
}
const POOL = "가나다라마바사아자차카타파하는의를이에서로와과도은다고며한국정부예산사업계획추진지원관리운영"
function sentences(seed: number) {
  const rand = rng(seed)
  return (len: number) => {
    let s = ""
    while (s.length < len) {
      for (let k = 0; k < 2 + Math.floor(rand() * 4); k++) s += POOL[Math.floor(rand() * POOL.length)]
      s += " "
    }
    return s.slice(0, len)
  }
}
const p = (text: string): IRBlock => ({ type: "paragraph", text })
const timed = <T>(fn: () => T): [T, number] => { const t0 = performance.now(); const r = fn(); return [r, performance.now() - t0] }

describe("기준점 사이만 유사도를 잰다", () => {
  it("2,400자 문단 40개 중 하나 끝을 고친 비교가 수 초 안에 modified 1 (종전 43초·unchanged 40)", { timeout: 120_000 }, () => {
    const sentence = sentences(11)
    const A = Array.from({ length: 40 }, () => p(sentence(2_400)))
    const B = A.slice()
    B[20] = p(A[20].text!.slice(0, 2_390) + "수정된 끝 문장")
    const [r, ms] = timed(() => diffBlocks(A, B))
    assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 1, unchanged: 39 })
    assert.ok(ms < budget(5_000), `${Math.round(ms)}ms`)
  })

  it("문단 660개·숫자 표 100개 문서에서 마지막 표 칸 하나를 고친 비교가 수 초 안", { timeout: 120_000 }, () => {
    const sentence = sentences(5)
    const rand = rng(9)
    const blocks: IRBlock[] = []
    for (let k = 0; k < 760; k++) {
      if (k % 8 === 7 && blocks.filter(b => b.type === "table").length < 100) {
        const rows = 24, cols = 7
        blocks.push({ type: "table", table: { rows, cols, hasHeader: true, cells: Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ text: String(Math.floor(rand() * 100_000) / 10), colSpan: 1, rowSpan: 1 }))) } })
      } else blocks.push(p(sentence(60 + Math.floor(rand() * 60))))
    }
    const B = structuredClone(blocks)
    const last = [...B].reverse().find(b => b.type === "table")!.table!
    last.cells[5][3].text += "1"
    const [r, ms] = timed(() => diffBlocks(blocks, B))
    assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 1, unchanged: 759 })
    assert.ok(ms < budget(5_000), `${Math.round(ms)}ms`)
  })

  it("기준점이 하나도 없어도(2,400자 문단 40개 모두 수정) 계산 예산 안에서 끝나고 짝은 맞는다", { timeout: 120_000 }, () => {
    const sentence = sentences(23)
    const A = Array.from({ length: 40 }, () => p(sentence(2_400)))
    const B = A.map(b => p(b.text!.slice(0, 2_390) + "수정된 끝 문장"))
    const [r, ms] = timed(() => diffBlocks(A, B))
    assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 40, unchanged: 0 })
    assert.ok(ms < budget(15_000), `${Math.round(ms)}ms`)
  })

  it("기준점이 드문 6만 문단(490개마다 하나 그대로, 나머지 끝 글자 수정)도 예산 안에서 모두 modified 로 짝짓는다", { timeout: 120_000 }, () => {
    // 구간마다 차례로 재면 앞 구간들이 예산을 다 써 뒤 구간이 삭제+추가가 됐다(구간 대각선을 함께 넓혀 고침)
    const sentence = sentences(41)
    const A = Array.from({ length: 60_000 }, (_, i) => p(`${i} ${sentence(60)}`))
    const B = A.map((b, i) => i % 490 === 0 ? b : p(b.text!.slice(0, -1) + "끝"))
    const [r, ms] = timed(() => diffBlocks(A, B))
    assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 59_877, unchanged: 123 })
    assert.ok(ms < budget(15_000), `${Math.round(ms)}ms`)
  })

  it("전혀 다른 1만 문단끼리도 계산 예산 안에서 끝난다 (모두 삭제+추가)", { timeout: 120_000 }, () => {
    const a = sentences(31), b = sentences(37)
    const A = Array.from({ length: 10_000 }, () => p(a(80)))
    const B = Array.from({ length: 10_000 }, () => p(b(80)))
    const [r, ms] = timed(() => diffBlocks(A, B))
    assert.equal(r.stats.unchanged, 0)
    assert.equal(r.stats.added + r.stats.modified, 10_000)
    assert.ok(ms < budget(15_000), `${Math.round(ms)}ms`)
  })
})
