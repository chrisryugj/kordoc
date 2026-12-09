/** 51차 리뷰: 비교 정렬 부품 검산. 비트 병렬 Levenshtein·Myers 기준점·구간 짝을 칸 하나씩 채우는 DP 와 맞춰 본다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { similarity } from "../src/diff/text-diff.js"
import { alignSequences } from "../src/diff/align.js"

function rng(seed: number): () => number {
  let x = seed
  return () => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 2 ** 32)
}

function levenshteinDp(a: string, b: string): number {
  let prev = Array.from({ length: a.length + 1 }, (_, i) => i)
  for (let j = 1; j <= b.length; j++) {
    const curr = [j]
    for (let i = 1; i <= a.length; i++) curr[i] = a[i - 1] === b[j - 1] ? prev[i - 1] : 1 + Math.min(prev[i - 1], prev[i], curr[i - 1])
    prev = curr
  }
  return prev[a.length]
}

function lcsLength(a: Int32Array, b: Int32Array): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1))
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1])
  }
  return dp[a.length][b.length]
}

function assertIncreasing(pairs: Array<[number, number]>) {
  for (let k = 1; k < pairs.length; k++) assert.ok(pairs[k][0] > pairs[k - 1][0] && pairs[k][1] > pairs[k - 1][1], JSON.stringify(pairs))
}

describe("비트 병렬 Levenshtein", () => {
  it("32·64글자 경계를 넘는 무작위 쌍 4,000개에서 DP 와 같은 유사도", () => {
    const rand = rng(12345)
    const alphabet = ["가", "나", "다", "a", "b", " ", "1", "𠀀"]
    const pick = (k: number) => alphabet[Math.floor(rand() * k)]
    for (let t = 0; t < 4_000; t++) {
      const a = Array.from({ length: Math.floor(rand() * (t % 3 === 0 ? 200 : 70)) }, () => pick(2 + (t % 7))).join("")
      let b = a
      for (let e = Math.floor(rand() * 30); e > 0; e--) {
        const at = Math.floor(rand() * (b.length + 1)), op = rand()
        b = op < 0.33 ? b.slice(0, at) + pick(8) + b.slice(at) : op < 0.66 ? b.slice(0, at) + b.slice(at + 1) : b.slice(0, at) + pick(8) + b.slice(at + 1)
      }
      const want = a === b ? 1 : !a || !b ? 0 : 1 - levenshteinDp(a, b) / Math.max(a.length, b.length)
      assert.equal(similarity(a, b), want, `a=${JSON.stringify(a)} b=${JSON.stringify(b)}`)
    }
  })
})

describe("alignSequences", () => {
  it("같은 id 짝 수가 최장 공통 부분열 길이와 같다 (무작위 3,000쌍)", () => {
    const rand = rng(99)
    for (let t = 0; t < 3_000; t++) {
      const k = 1 + Math.floor(rand() * 6)
      const a = Int32Array.from({ length: Math.floor(rand() * 40) }, () => Math.floor(rand() * k))
      const b = Int32Array.from({ length: Math.floor(rand() * 40) }, () => Math.floor(rand() * k))
      const pairs = alignSequences(a, b, () => undefined)
      assertIncreasing(pairs)
      for (const [i, j] of pairs) assert.equal(a[i], b[j])
      assert.equal(pairs.length, lcsLength(a, b))
    }
  })

  it("편집 거리가 상한(2,000)을 넘어 유일한 id 로 나눠도 최장 공통 부분열", () => {
    const rand = rng(7)
    const a = Int32Array.from({ length: 6_000 }, (_, i) => i)
    const b = Int32Array.from(a)
    for (let k = 0; k < 2_500; k++) b[Math.floor(rand() * a.length)] = 100_000 + k
    const pairs = alignSequences(a, b, () => undefined)
    assertIncreasing(pairs)
    assert.equal(pairs.length, lcsLength(a, b))
  })

  it("기준점 사이 구간은 짝 수가 가장 많고, 같으면 유사도 합이 가장 큰 짝 (DP 대조 2,000쌍)", () => {
    const rand = rng(4242)
    for (let t = 0; t < 2_000; t++) {
      const m = Math.floor(rand() * 15), n = Math.floor(rand() * 15)
      const a = Int32Array.from({ length: m }, (_, i) => i), b = Int32Array.from({ length: n }, (_, j) => 1_000 + j)
      const sims = Array.from({ length: m }, () => Array.from({ length: n }, () => rand() < 0.3 ? 0.4 + rand() * 0.6 : undefined))
      const pairs = alignSequences(a, b, (i, j) => sims[i][j])
      assertIncreasing(pairs)
      const best = Array.from({ length: m + 1 }, () => Array.from({ length: n + 1 }, () => [0, 0]))
      const better = (x: number[], y: number[]) => x[0] > y[0] || (x[0] === y[0] && x[1] > y[1] + 1e-12)
      for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
          let v = better(best[i - 1][j], best[i][j - 1]) ? best[i - 1][j] : best[i][j - 1]
          const s = sims[i - 1][j - 1]
          if (s !== undefined && better([best[i - 1][j - 1][0] + 1, best[i - 1][j - 1][1] + s], v)) v = [best[i - 1][j - 1][0] + 1, best[i - 1][j - 1][1] + s]
          best[i][j] = v
        }
      }
      assert.equal(pairs.length, best[m][n][0])
      const total = pairs.reduce((sum, [i, j]) => sum + sims[i][j]!, 0)
      assert.ok(Math.abs(total - best[m][n][1]) < 1e-9, `${total} vs ${best[m][n][1]}`)
    }
  })
})
