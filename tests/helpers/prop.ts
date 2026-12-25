/** 성질 시험 도우미 — 씨앗을 고정한 난수로 입력을 만들어 규칙이 늘 서는지 본다. 깨지면 몇 번째 입력인지 알린다 */

import { it } from "node:test"

const SYLLABLES = "가나다라마바사아자차카타파하고노도로모보소오조초코토포호구누두루무부수우주추쿠투푸후"

export type Gen = ReturnType<typeof gen>

/** 난수로 값을 고른다 (mulberry32) */
export function gen(seed: number) {
  let s = Math.imul(seed + 1, 0x9e3779b1)
  const next = (): number => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const g = {
    /** a 이상 b 미만 실수 */
    num: (a: number, b: number): number => a + next() * (b - a),
    /** a 이상 b 이하 정수 */
    int: (a: number, b: number): number => a + Math.floor(next() * (b - a + 1)),
    chance: (p: number): boolean => next() < p,
    pick: <T>(xs: ArrayLike<T>): T => xs[Math.floor(next() * xs.length)],
    times: <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i)),
    shuffle: <T>(xs: Iterable<T>): T[] => {
      const a = [...xs]
      for (let i = a.length - 1; i > 0; i--) { const j = g.int(0, i); [a[i], a[j]] = [a[j], a[i]] }
      return a
    },
    /** 서로 다른 한글 음절 n 자 */
    word: (n: number): string => g.shuffle(SYLLABLES).slice(0, n).join(""),
  }
  return g
}

/** 입력 n 개에서 규칙을 확인한다. PROP_CASE=번호 는 그 입력만, PROP_SCALE=배수 는 입력을 그만큼 더 만들어 돈다 */
export function prop(rule: string, n: number, check: (g: Gen, i: number) => void | Promise<void>): void {
  it(rule, async () => {
    const only = process.env.PROP_CASE, total = n * Number(process.env.PROP_SCALE ?? 1)
    for (let i = only ? Number(only) : 0; i < (only ? Number(only) + 1 : total); i++) {
      try { await check(gen(i), i) } catch (e) {
        if (e instanceof Error) e.message = `[입력 ${i}] ${e.message}`
        throw e
      }
    }
  })
}
