/** 앞쪽은 거짓이고 뒤쪽은 참인 목록에서 처음 참인 번호(없으면 길이). 이분 탐색 */
export function firstIndex<T>(list: readonly T[], ok: (item: T) => boolean): number {
  let lo = 0, hi = list.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ok(list[mid])) hi = mid; else lo = mid + 1 }
  return lo
}
