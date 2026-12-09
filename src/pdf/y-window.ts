/**
 * y 창 찾기: 가로선마다 쪽의 글 조각(또는 선)을 다 훑는 판정(밑줄·취소선·빈칸 채우기·분수 막대)은 선 수 × 조각 수로 불어난다
 * (칸 클립 400×20 표 쪽 7초, 짧은 가로 획 4만 개 쪽 26초). 조각을 y 로 줄 세워 두고 선 가까운 것만 꺼낸다.
 *
 * 꺼낸 조각은 원래 차례 그대로다(앞 것을 고르거나 폭을 더하는 판정이 다 훑을 때와 같다). 창은 판정 조건보다 넓게 잡고,
 * 판정 조건은 부르는 쪽이 그대로 다시 본다. y 가 수가 아니거나 wild 가 참인 조각(조건이 y 와 상관없이 맞을 수 있는 것)은 늘 꺼낸다.
 * 창 끝이 수가 아니면 전부 꺼낸다
 */
export function byY<T>(list: readonly T[], yOf: (t: T) => number, wild: (t: T) => boolean = () => false): (lo: number, hi: number) => T[] {
  const always: number[] = [], order: number[] = []
  list.forEach((t, k) => (Number.isNaN(yOf(t)) || wild(t) ? always : order).push(k))
  const ys = order.map(k => yOf(list[k]))
  const rank = order.map((_, i) => i).sort((a, b) => ys[a] - ys[b] || a - b)
  const sortedY = rank.map(i => ys[i]), sortedK = rank.map(i => order[i])
  return (lo, hi) => {
    if (Number.isNaN(lo) || Number.isNaN(hi)) return list.slice()
    let a = 0, b = sortedY.length
    while (a < b) { const m = (a + b) >> 1; if (sortedY[m] < lo) a = m + 1; else b = m }
    const picked = always.slice()
    for (let k = a; k < sortedY.length && sortedY[k] <= hi; k++) picked.push(sortedK[k])
    return picked.sort((p, q) => p - q).map(k => list[k])
  }
}
