/**
 * 큰 배열을 호출 인자로 펼치지 않는다: Math.min(...xs)·arr.push(...xs) 는 원소 12만여 개에서 호출 스택을 넘어 그 쪽 글을 통째로 잃는다
 * (글 조각을 흩뿌린 16만 개 쪽이 "Maximum call stack size exceeded" 로 빈 쪽이 됐다). 값은 펼칠 때와 같다(NaN·−0 포함).
 */

/** Math.min(...xs) 와 같은 값 */
export function minOf(xs: Iterable<number>): number {
  let m = Infinity
  for (const x of xs) {
    const v = +x
    if (v !== v) return NaN
    if (v < m || (v === 0 && m === 0 && Object.is(v, -0))) m = v
  }
  return m
}

/** Math.max(...xs) 와 같은 값 */
export function maxOf(xs: Iterable<number>): number {
  let m = -Infinity
  for (const x of xs) {
    const v = +x
    if (v !== v) return NaN
    if (v > m || (v === 0 && m === 0 && Object.is(m, -0))) m = v
  }
  return m
}

/** target.push(...a, ...b) 와 같다(새 길이를 돌려준다) */
export function pushAll<T>(target: T[], ...sources: Iterable<T>[]): number {
  // 펼치기는 넣기 전에 다 읽는다: 자기 자신을 넣을 때도 그때 길이만큼만
  const all = sources.map(s => s === target ? target.slice() : s)
  for (const s of all) for (const x of s) target.push(x)
  return target.length
}
