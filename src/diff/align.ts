/**
 * 열 정렬: 블록·표 행 비교 공용. 같은 글(같은 id)끼리 최장 공통 부분열로 기준점을 먼저 잡고,
 * 기준점 사이 구간에서만 비슷한 짝을 찾는다. 모든 m×n 쌍을 재지 않는다
 */

/** Myers 차이에서 따라갈 편집 거리 상한. 넘으면 양쪽에 한 번씩만 나오는 글로 기준점을 잡고 그 사이를 다시 나눈다 */
const MAX_EDIT_DISTANCE = 2_000
/** 기준점 사이 한 구간에서 잴 쌍 수 상한. 넘으면 구간 대각선(비례) 둘레 창 안의 쌍만 잰다 */
const MAX_GAP_PAIRS = 250_000
/** 창 반폭 하한. 아주 긴 구간에서도 앞뒤 몇 칸 밀린 짝은 찾는다 */
const MIN_WINDOW = 4

/**
 * 짝 목록 [i, j, 유사도] (i·j 모두 오름차순). ids 가 같은 짝은 기준점(유사도 1), 나머지는 similar 가 값을 준 쌍 가운데
 * 짝 수가 가장 많고 같으면 유사도 합이 큰 짝들. similar 는 짝이 될 수 없으면 undefined.
 * 기준점 사이 구간들은 대각선을 한 겹씩 함께 넓혀 가며 잰다. canMeasure 가 false 가 되면(계산 예산 소진) 더 넓히지 않아,
 * 앞 구간이 예산을 다 써도 뒤 구간의 가까운 짝이 남는다
 */
export function alignSequences(
  a: Int32Array,
  b: Int32Array,
  similar: (i: number, j: number) => number | undefined,
  canMeasure: () => boolean = () => true,
): Array<[number, number, number]> {
  const anchors = exactAnchors(a, b)
  const gaps: Gap[] = []
  let pi = 0, pj = 0
  for (let k = 0; k <= anchors.length; k += 2) {
    const i = k < anchors.length ? anchors[k] : a.length
    const j = k < anchors.length ? anchors[k + 1] : b.length
    if (i > pi && j > pj) gaps.push(newGap(pi, i, pj, j))
    pi = i + 1
    pj = j + 1
  }
  let open = gaps
  for (let dist = 0; open.length && canMeasure(); dist++) {
    open = open.filter(gap => dist <= gap.window && measureRing(gap, dist, similar))
  }
  const pairs: Array<[number, number, number]> = []
  let g = 0
  for (let k = 0; k <= anchors.length; k += 2) {
    const i = k < anchors.length ? anchors[k] : a.length
    while (g < gaps.length && gaps[g].a0 < i) bestChain(gaps[g++], pairs)
    if (k < anchors.length) pairs.push([i, anchors[k + 1], 1])
  }
  return pairs
}

// ─── 같은 글 기준점 ─────────────────────────────────

/** 같은 id 짝 [i0, j0, i1, j1, …] (i 오름차순). 앞뒤 같은 글을 떼고, 가운데는 Myers, 거리가 크면 유일한 글 LIS 로 나눈다 */
function exactAnchors(a: Int32Array, b: Int32Array): number[] {
  const found: number[] = []
  const ranges: number[] = [0, a.length, 0, b.length]
  while (ranges.length) {
    let b1 = ranges.pop()!, b0 = ranges.pop()!, a1 = ranges.pop()!, a0 = ranges.pop()!
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) found.push(a0++, b0++)
    while (a1 > a0 && b1 > b0 && a[a1 - 1] === b[b1 - 1]) found.push(--a1, --b1)
    if (a0 === a1 || b0 === b1) continue
    if (myers(a, a0, a1, b, b0, b1, found)) continue
    const unique = uniqueLis(a, a0, a1, b, b0, b1)
    let pa = a0, pb = b0
    for (let k = 0; k < unique.length; k += 2) {
      found.push(unique[k], unique[k + 1])
      ranges.push(pa, unique[k], pb, unique[k + 1])
      pa = unique[k] + 1
      pb = unique[k + 1] + 1
    }
    if (unique.length) ranges.push(pa, a1, pb, b1)
  }
  const order = Array.from({ length: found.length / 2 }, (_, k) => k).sort((x, y) => found[2 * x] - found[2 * y])
  const sorted: number[] = []
  for (const k of order) sorted.push(found[2 * k], found[2 * k + 1])
  return sorted
}

/**
 * Myers O((n+m)·D) 차이: 같은 id 의 최장 공통 부분열 짝을 out 에 넣는다. 편집 거리가 MAX_EDIT_DISTANCE 를 넘으면
 * 아무것도 넣지 않고 false. 단계마다 V(대각선별 가장 멀리 간 x)를 남겨 거꾸로 짚는다(메모리 D²)
 */
function myers(a: Int32Array, a0: number, a1: number, b: Int32Array, b0: number, b1: number, out: number[]): boolean {
  const n = a1 - a0, m = b1 - b0
  const max = Math.min(n + m, MAX_EDIT_DISTANCE)
  const v = new Int32Array(2 * max + 3)
  const off = max + 1
  const trace: Int32Array[] = []
  let end = -1
  for (let d = 0; d <= max && end < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) { x++; y++ }
      v[off + k] = x
      if (x >= n && y >= m) { end = d; break }
    }
    trace.push(v.slice(off - d, off + d + 1))
  }
  if (end < 0) return false
  let x = n, y = m
  for (let d = end; d > 0; d--) {
    const prev = trace[d - 1] // 대각선 k 는 prev[k + d - 1]
    const k = x - y
    const down = k === -d || (k !== d && prev[k - 1 + d - 1] < prev[k + 1 + d - 1])
    const pk = down ? k + 1 : k - 1
    const px = prev[pk + d - 1]
    const sx = down ? px : px + 1 // 편집 한 번 뒤 대각선 시작점
    while (x > sx) { x--; y--; out.push(a0 + x, b0 + y) }
    x = px
    y = px - pk
  }
  while (x > 0) { x--; y--; out.push(a0 + x, b0 + y) }
  return true
}

/** 양쪽 구간에 한 번씩만 나오는 id 짝 가운데 순서가 맞는 가장 긴 열 [i0, j0, …] (i 오름차순) */
function uniqueLis(a: Int32Array, a0: number, a1: number, b: Int32Array, b0: number, b1: number): number[] {
  const posA = new Map<number, number>() // id → 자리, 두 번 이상이면 -1
  for (let i = a0; i < a1; i++) posA.set(a[i], posA.has(a[i]) ? -1 : i)
  const posB = new Map<number, number>()
  for (let j = b0; j < b1; j++) if (posA.has(b[j])) posB.set(b[j], posB.has(b[j]) ? -1 : j)
  const is: number[] = [], js: number[] = []
  for (let i = a0; i < a1; i++) {
    const j = posB.get(a[i])
    if (posA.get(a[i]) === i && j !== undefined && j >= 0) { is.push(i); js.push(j) }
  }
  // js 의 가장 긴 증가 부분열 (인내 정렬)
  const tails: number[] = [], prev = new Int32Array(js.length).fill(-1)
  for (let k = 0; k < js.length; k++) {
    let lo = 0, hi = tails.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (js[tails[mid]] < js[k]) lo = mid + 1; else hi = mid }
    if (lo > 0) prev[k] = tails[lo - 1]
    tails[lo] = k
  }
  const chain: number[] = []
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) chain.push(k)
  const out: number[] = []
  for (let c = chain.length - 1; c >= 0; c--) out.push(is[chain[c]], js[chain[c]])
  return out
}

// ─── 기준점 사이 비슷한 짝 ──────────────────────────

/** 기준점 사이 구간 [a0,a1)×[b0,b1) 과 거기서 짝이 될 수 있다고 잰 쌍(구간 안 자리 ni·nj, 유사도 ns) */
interface Gap { a0: number; b0: number; ga: number; gb: number; window: number; ni: number[]; nj: number[]; ns: number[] }

/** 쌍이 MAX_GAP_PAIRS 를 넘으면 구간 대각선(비례) 둘레 창 안만 본다 */
function newGap(a0: number, a1: number, b0: number, b1: number): Gap {
  const ga = a1 - a0, gb = b1 - b0
  const window = ga * gb <= MAX_GAP_PAIRS ? Math.max(ga, gb) : Math.max(MIN_WINDOW, Math.floor(MAX_GAP_PAIRS / (2 * Math.max(ga, gb))))
  return { a0, b0, ga, gb, window, ni: [], nj: [], ns: [] }
}

/** 구간 대각선(비례)에서 dist 떨어진 쌍을 잰다. 구간 안에 그런 쌍이 하나도 없으면 false */
function measureRing(gap: Gap, dist: number, similar: (i: number, j: number) => number | undefined): boolean {
  let any = false
  for (let i = 0; i < gap.ga; i++) {
    const c = Math.floor((i * gap.gb) / gap.ga)
    for (let side = dist === 0 ? 1 : -1; side <= 1; side += 2) {
      const j = c + side * dist
      if (j < 0 || j >= gap.gb) continue
      any = true
      const s = similar(gap.a0 + i, gap.b0 + j)
      if (s !== undefined) { gap.ni.push(i); gap.nj.push(j); gap.ns.push(s) }
    }
  }
  return any
}

/**
 * 구간에서 잰 쌍 가운데 짝 수가 가장 많고, 같으면 유사도 합이 큰 증가 짝 열을 out 에 넣는다.
 * 펜윅 트리 접두 최댓값으로 O(K log n)
 */
function bestChain(gap: Gap, out: Array<[number, number, number]>): void {
  const { a0, b0, ga, gb, ni, nj, ns } = gap
  if (!ni.length) return
  const order = Array.from(ni.keys()).sort((x, y) => ni[x] - ni[y])
  const unit = Math.min(ga, gb) + 1 // 짝 하나 값. 유사도 합(< 짝 수)이 짝 수를 넘지 못한다
  const treeVal = new Float64Array(gb + 1), treeNode = new Int32Array(gb + 1).fill(-1)
  const value = new Float64Array(ni.length), prev = new Int32Array(ni.length).fill(-1)
  let best = -1
  for (let s = 0; s < order.length;) {
    let e = s
    while (e < order.length && ni[order[e]] === ni[order[s]]) e++
    for (let k = s; k < e; k++) { // 같은 i 끼리는 서로 잇지 않게 질의를 먼저
      const node = order[k]
      let v = 0, p = -1
      for (let x = nj[node]; x > 0; x -= x & -x) if (treeVal[x] > v) { v = treeVal[x]; p = treeNode[x] }
      value[node] = v + unit + ns[node]
      prev[node] = p
      if (best < 0 || value[node] > value[best]) best = node
    }
    for (let k = s; k < e; k++) {
      const node = order[k]
      for (let x = nj[node] + 1; x <= gb; x += x & -x) if (value[node] > treeVal[x]) { treeVal[x] = value[node]; treeNode[x] = node }
    }
    s = e
  }
  const chain: Array<[number, number, number]> = []
  for (let node = best; node >= 0; node = prev[node]) chain.push([a0 + ni[node], b0 + nj[node], ns[node]])
  for (let c = chain.length - 1; c >= 0; c--) out.push(chain[c])
}
