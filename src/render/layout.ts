/**
 * 레이아웃 보존 렌더 — 순수 계산 유틸 (XML 무접촉).
 * 좌표 산식은 .claude/plans/render-poc/findings.md에서 실측 검증된 모델.
 * 단위: HWPUNIT(1/7200in), pt 변환은 /100.
 */

/** HWPX 좌표 속성은 uint32로 저장된 음수가 섞여 있다 (예: vertOffset=4294967103 = -193) */
export function toInt32(v: string | undefined, fallback = 0): number {
  if (v == null || v === "") return fallback
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return n > 0x7fffffff ? n - 0x100000000 : n
}

/** 가장 큰 값(빈 목록이면 init). 칸·줄·개체가 수십만인 문서에서 펼침 인자(Math.max(...))는 호출 스택을 넘었다 */
export function maxOf(values: Iterable<number>, init = Number.NEGATIVE_INFINITY): number {
  let m = init
  for (const v of values) m = Math.max(m, v)
  return m
}

/** 가장 작은 값(빈 목록이면 init). maxOf 와 같은 까닭 */
export function minOf(values: Iterable<number>, init = Number.POSITIVE_INFINITY): number {
  let m = init
  for (const v of values) m = Math.min(m, v)
  return m
}

/** 셀 하나가 주는 경계 제약: boundary[a] + size = boundary[b]. min 은 표를 넓혀 풀 때 그 칸이 갖는 가장 좁은 폭 */
export interface SpanConstraint {
  a: number
  b: number
  size: number
  min?: number
}

/**
 * 표 열 경계 솔버 — 경계 전파.
 * 결재문서 트레일러처럼 41열 그리드에 span-1 셀이 거의 없어도,
 * x[ca+cs] = x[ca] + w 제약을 고정점까지 전파하면 전 경계가 풀린다 (실측 검증).
 * 미해결 경계는 인접 확정 경계 사이 균등 보간.
 */
export function solveBoundaries(constraints: SpanConstraint[], count: number, total?: number): number[] {
  const x = new Array<number | undefined>(count + 1).fill(undefined)
  x[0] = 0
  if (total != null && total > 0) x[count] = total
  propagateBoundaries(constraints, count, x)
  // 잔여 미해결 경계 — 좌우 확정 경계 사이 균등 보간
  let i = 0
  while (i <= count) {
    if (x[i] != null) { i++; continue }
    let lo = i - 1
    let hi = i
    while (hi <= count && x[hi] == null) hi++
    const loV = x[lo] as number
    const hiV = hi <= count ? (x[hi] as number) : loV + (hi - lo) * 1000
    const n = hi - lo
    for (let k = 1; k < n; k++) x[lo + k] = loV + ((hiV - loV) * k) / n
    if (hi > count) x[count] = hiV
    i = hi
  }
  // 단조 보정 (모순 제약 방어)
  const out = x as number[]
  for (let k = 1; k <= count; k++) if (out[k] < out[k - 1]) out[k] = out[k - 1]
  return out
}

/** 작은 수부터 꺼내는 이진 힙. 되풀이 훑기를 사건 차례(바퀴, 번호)로 바꾼 두 풀이가 쓴다 */
export function minHeap(): { push: (k: number) => void; pop: () => number; size: () => number } {
  const a: number[] = []
  return {
    size: () => a.length,
    push(k) {
      let i = a.push(k) - 1
      while (i > 0) { const p = (i - 1) >> 1; if (a[p] <= k) break; a[i] = a[p]; i = p }
      a[i] = k
    },
    pop() {
      const top = a[0], last = a.pop()!
      if (a.length) {
        let i = 0
        for (;;) {
          let c = 2 * i + 1
          if (c >= a.length) break
          if (c + 1 < a.length && a[c + 1] < a[c]) c++
          if (a[c] >= last) break
          a[i] = a[c]; i = c
        }
        a[i] = last
      }
      return top
    },
  }
}

/**
 * 경계 전파: 제약을 문서 차례로 되풀이해 훑으며(한 바퀴 = 한 번 훑기) 한쪽 끝만 정해진 제약이 다른 끝을 정하던 것과 같은 결과를
 * 사건 차례(바퀴, 제약 번호)로 낸다. 되풀이 훑기는 거꾸로 적힌 너비 없는 1행 64,000칸 표에서 바퀴마다 경계 하나만 풀려 10초였다.
 * 경계가 정해지면 거기 닿은 제약은 같은 바퀴의 뒤 번호면 그 바퀴, 아니면 다음 바퀴에 볼 차례가 된다(바퀴 상한도 종전과 같다)
 */
function propagateBoundaries(constraints: SpanConstraint[], count: number, x: Array<number | undefined>): void {
  const m = constraints.length
  const touch: number[][] = Array.from({ length: count + 1 }, () => [])
  constraints.forEach((c, i) => { if (c.a >= 0 && c.b <= count && c.a < c.b) { touch[c.a].push(i); touch[c.b].push(i) } })
  /** 사건 = 바퀴 × m + 제약 번호 */
  const events = minHeap()
  const settled = (v: number, pass: number, at: number): void => { for (const i of touch[v]) events.push((i > at ? pass : pass + 1) * m + i) }
  for (let v = 0; v <= count; v++) if (x[v] != null) settled(v, 1, -1)
  while (events.size()) {
    const key = events.pop(), pass = Math.floor(key / m), i = key - pass * m
    if (pass > count + 8) break
    const c = constraints[i], xa = x[c.a], xb = x[c.b]
    if (xa != null && xb == null) { x[c.b] = xa + c.size; settled(c.b, pass, i) }
    else if (xb != null && xa == null) { x[c.a] = xb - c.size; settled(c.a, pass, i) }
  }
}

/** 한컴이 넓혀 조판한 표에서 가장 좁은 열 */
const MIN_COL = 100

/**
 * 칸을 왼쪽부터 이은 가장 긴 길: 경계마다 거기서 끝나는 칸 중 가장 먼 끝(열 너비는 음수가 아니다). widen 이면 열은 100, 칸은 제 하한(min)까지
 * 넓힌다
 */
export function longestPathBoundaries(constraints: SpanConstraint[], count: number, widen = false): number[] {
  // 경계마다 거기서 끝나는 칸만 본다. 경계마다 모든 칸을 훑으면 1행 64,000칸 표가 8초였다
  const byEnd: SpanConstraint[][] = Array.from({ length: count + 1 }, () => [])
  for (const c of constraints) if (c.a >= 0 && c.b <= count && c.a < c.b) byEnd[c.b].push(c)
  const x = [0]
  for (let k = 1; k <= count; k++) {
    let end = x[k - 1] + (widen ? MIN_COL : 0)
    for (const c of byEnd[k]) end = Math.max(end, x[c.a] + (widen ? Math.max(c.size, c.min ?? 0) : c.size))
    x.push(end)
  }
  return x
}

/**
 * 표 열 경계. 행마다 칸 너비 합이 다르게 저장된 표가 있고, 한컴은 그런 표를 좁은 열과 칸을 넓혀 조판하기도 저장된 너비 그대로 조판하기도 한다.
 * 어느 쪽인지는 표 너비(total)가 알려 준다: 넓혀 푼 끝이 표 너비와 같으면 그 경계, 아니면 저장된 너비로 푼 끝이 같을 때 그 경계다.
 * 저장된 줄 폭에서 실제 칸 폭을 구한 표 226개에서 풀이에 따라 폭이 갈리는 칸 5,634개 중 5,591개가 이 경계다(종전 풀이 3,917개, 하한을 50 이나
 * 200 으로 하면 4,152개·4,004개). 어느 끝도 표 너비가 아니면 표 너비를 오른쪽 끝으로 두고 칸 너비를 전파한다
 */
export function tableColumnBoundaries(constraints: SpanConstraint[], count: number, total?: number): number[] {
  if (total) for (const widen of [true, false]) {
    const x = longestPathBoundaries(constraints, count, widen)
    if (Math.abs(x[count] - total) <= 2) return x
  }
  return solveBoundaries(constraints, count, total)
}

/**
 * 표 행 높이. 행의 끝은 그 행에서 끝나는 칸들의 (첫 행 위 + 칸 높이) 가운데 가장 큰 값이다. 칸 높이는 저장 높이와 내용(contentH) 중 큰 값.
 * 한컴 저장본과 PDF 의 병합 표가 이 규칙대로다:
 *  - 칸 내용으로 자란 행이 있으면 병합 칸의 끝 행은 그만큼 준다(4행 병합 칸 17749 안의 사진 행이 10419 → 10690, 끝 행은 384 가 아니라 100)
 *  - 병합 칸이 걸친 행들보다 높으면 모자란 만큼 끝 행이 자란다(rhwp table_scattered_header_rowbreak 한컴 PDF 23쪽: 5행 칸 26620 의 끝 행 6066 → 6548)
 *  - 한 행 칸이 없는 행은 거기서 끝나는 병합 칸이 정한다(1342000 한컴 2022 PDF 209쪽: 4행 칸 11352 가 끝 행을 886 키운 뒤라 10행 칸 26063 에는 끝 행 몫이 없다)
 *  - 몫이 없는 행도 minRow 만큼은 선다(para-model minRowHeight)
 * 쪽을 넘는 표에서 병합 칸이 쓰는 높이는 쪽 계획이 다시 구한다(row-shares).
 * 행 합이 표 높이(maxTotal, 저장 sz)를 넘으면 마지막 행이 줄어 표 높이에 맞는다(shrinkLast): 마지막 행에서 끝나는 칸의 내용이 줄인 칸에 다 들 때만.
 * 쪽을 넘는 표의 sz 는 첫 쪽 조각이라 줄이면 내용이 안 든다. 본문 표만이고 칸 안 표는 줄지 않고 넘친다(한컴 PDF: 칸 안 빈 서식 표 뒤 빈 쪽).
 * 한컴 PDF: 칸 16425 세 행 사진 표(sz 48016)의 마지막 행 15166, 17행 병합 칸이 끝나는 마지막 행 2149 − 488
 */
export function solveRowHeights(
  cells: { rowAddr: number; rowSpan: number; height: number; contentH?: number }[],
  rowCount: number,
  maxTotal = Number.POSITIVE_INFINITY,
  shrinkLast = false,
  minRow = 0,
): number[] {
  const endsAt: Array<typeof cells> = Array.from({ length: rowCount }, () => [])
  for (const c of cells) if (c.rowAddr >= 0 && c.rowAddr < rowCount) endsAt[Math.min(c.rowAddr + c.rowSpan, rowCount) - 1].push(c)
  const y = [0]
  endsAt.forEach((ends, r) => {
    let end = y[r] + minRow
    for (const c of ends) end = Math.max(end, y[c.rowAddr] + Math.max(c.height, c.contentH ?? 0))
    y.push(end)
  })
  const h = endsAt.map((_, r) => y[r + 1] - y[r]), over = y[rowCount] - maxTotal
  const lastCells = endsAt[rowCount - 1] ?? []
  if (shrinkLast && over > 0 && lastCells.length && lastCells.every(c => c.contentH != null && c.contentH <= y[rowCount] - y[c.rowAddr] - over)) h[rowCount - 1] -= over
  return h
}

// 자연폭 계산은 hwpx/text-metrics.ts의 함초롬바탕 실측 advance 테이블(measureTextWidth)을 재사용한다.
