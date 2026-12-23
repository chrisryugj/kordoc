/**
 * 쪽 흐름(hwp-table-page.ts flowTableRows)이 쓰는 표 행 높이. 한 행 칸의 가장 큰 높이가 기본이고, 한 행 칸이 없는 행과 병합 칸의 모자란 몫을 그 뒤에 나눈다.
 * 렌더러(render/layout.ts solveRowHeights)는 병합 칸도 저장 높이 그대로 위에서부터 쌓고 쪽마다 남은 몫을 따로 구한다(row-shares.ts). 쪽 흐름에는 그
 * 몫 계산이 없어, 쪽을 걸친 병합 칸은 표 높이(maxTotal, 저장 sz)로 막는 이 방식이 한컴 PDF 와 더 맞는다(PDF 짝 4,690건: 렌더러 방식으로 바꾸면 좋아지는
 * 문서 3건, 1342000 교육과정 지도는 415쪽이 416쪽이 되고 제 쪽 낱말이 94,040 → 40,714)
 */

import { minHeap } from "./render/layout.js"

export function solveFlowRowHeights(
  cells: { rowAddr: number; rowSpan: number; height: number; contentH?: number }[],
  rowCount: number,
  maxTotal = Number.POSITIVE_INFINITY,
): number[] {
  const h = new Array<number>(rowCount).fill(0)
  for (const c of cells) {
    if (c.rowSpan === 1 && c.rowAddr >= 0 && c.rowAddr < rowCount) {
      h[c.rowAddr] = Math.max(h[c.rowAddr], c.height)
    }
  }
  // 한 행 칸의 내용이 저장 높이보다 크면 행이 자란다. 여러 행 칸의 잔여 분배보다 먼저다. 자란 행만큼 잔여가 준다
  // (한컴 PDF: 4행 병합 칸 17749 안의 사진 행이 10419 → 10690 으로 자라 병합 칸 마지막 행이 100, 먼저 나누면 384)
  for (const c of cells) {
    if (c.rowSpan === 1 && c.contentH != null && c.rowAddr >= 0 && c.rowAddr < rowCount) {
      if (c.contentH > h[c.rowAddr]) h[c.rowAddr] = c.contentH
    }
  }
  // 여러 행 칸은 포함 행 중 미확정(0) 행에 잔여를 준다. 미확정 행이 하나뿐인 칸부터 되풀이해 풀고(엇갈려 병합한 표는 그것만으로
  // 행 높이가 다 정해진다), 더 못 풀 때만 남은 칸을 문서 순서로 균등 분배한다
  const spans = cells.filter(c => c.rowSpan > 1).map(c => {
    const rows: number[] = []
    for (let r = c.rowAddr; r < Math.min(c.rowAddr + c.rowSpan, rowCount); r++) rows.push(r)
    return { c, rows }
  })
  const done = new Set<number>()
  const solve = (k: number, evenOnly: boolean): boolean => {
    const { c, rows } = spans[k]
    const known = rows.reduce((s, r) => s + h[r], 0)
    const missing = rows.filter(r => h[r] === 0)
    if (missing.length === 0) { done.add(k); return false }
    if (evenOnly && missing.length !== 1) return false
    // 저장 높이가 표 높이(sz, 첫 쪽 조각)보다 큰 칸은 쪽을 걸친 칸이라 행을 정하지 않는다. 같은 행에서 끝나는 다른 칸이 정한다
    // (같은 판 한컴 PDF: 3·4쪽에 걸친 3행 칸 71182 가 셋째 행을 284pt 로 정했는데, 한컴은 그 행과 다음 행을 2행 병합 칸 내용 28646 에 맞춤)
    if (evenOnly && c.height > maxTotal) return false
    done.add(k)
    if (c.height <= known) return false
    const each = (c.height - known) / missing.length
    for (const r of missing) h[r] = each
    return true
  }
  // 미확정 행은 위에서부터 그 행에서 끝나는 여러 행 칸의 (저장 높이 − 앞 행 합) 중 큰 값(앞 행이 다 정해진 칸만). 문서 순서로 풀면
  // 위에서 시작한 큰 병합 칸이 아래 행을 먼저 정했다(같은 판 PDF: 13행 칸 22322 가 정한 28행 1953 대신 2행 칸 1666 − 27행 1382 = 284,
  // 29행은 3행 칸 3866 에 맞춰 2200. 칸 틀 16.5pt·22.1pt)
  // 행마다 그 행에서 끝나는 칸만 본다. 행마다 모든 여러 행 칸을 훑으면 행 수 × 칸 수였다
  const endsAt: Array<typeof spans> = Array.from({ length: rowCount }, () => [])
  for (const s of spans) if (s.rows.length && s.rows[s.rows.length - 1] >= 0) endsAt[s.rows[s.rows.length - 1]].push(s)
  for (let r = 0; r < rowCount; r++) {
    if (h[r] !== 0) continue
    let need = 0
    for (const { c, rows } of endsAt[r]) if (rows.slice(0, -1).every(q => h[q] > 0) && c.height <= maxTotal) need = Math.max(need, c.height - rows.slice(0, -1).reduce((t, q) => t + h[q], 0))
    if (need > 0) h[r] = need
  }
  // 미확정 행이 하나뿐인 칸을 문서 차례로 되풀이해 훑으며 푸는 것과 같은 결과를 사건 차례(바퀴, 칸 번호)로 낸다. 행이 정해지면 그 행이 든 칸만
  // 같은 바퀴의 뒤 번호면 그 바퀴, 아니면 다음 바퀴에 다시 본다. 되풀이 훑기는 아래에서 위로만 풀리는 병합 칸 사슬(2만 행)이 바퀴마다 한 칸이라 7초였다
  const missingN = spans.map(({ rows }) => rows.reduce((n, r) => n + (h[r] === 0 ? 1 : 0), 0))
  const spansOf: number[][] = Array.from({ length: rowCount }, () => [])
  spans.forEach(({ rows }, k) => { for (const r of rows) if (r >= 0) spansOf[r].push(k) })
  const S = spans.length, events = minHeap()
  for (let k = 0; k < S; k++) events.push(S + k)
  while (events.size()) {
    const key = events.pop(), pass = Math.floor(key / S), k = key - pass * S
    // 미확정 행이 둘 이상인 칸은 solve 가 그대로 돌아온다
    if (done.has(k) || missingN[k] > 1) continue
    const row = spans[k].rows.find(r => h[r] === 0)
    if (!solve(k, true) || row === undefined || row < 0) continue
    for (const j of spansOf[row]) { missingN[j]--; events.push((j > k ? pass : pass + 1) * S + j) }
  }
  for (let k = 0; k < spans.length; k++) if (!done.has(k)) solve(k, false)
  // 여러 행 칸의 저장 높이가 (한 행 칸으로 이미 정해진) 그 행들 합보다 크면 모자란 만큼 마지막 행이 자란다. 끝 행이 위인 칸부터
  // 채워 겹친 칸이 같은 모자람을 두 번 키우지 않게 하고, 표 높이(maxTotal, 저장 sz)를 넘겨 키우지 않는다(쪽을 넘는 표의 sz 는 첫 쪽 조각).
  // 한컴 저장 표 sz: 이런 칸이 있는 표 105개 중 78개가 키운 합과 같고, 키우지 않은 합과 같은 표는 없다
  // (같은 판 PDF: 2행 병합 칸 882 의 두 행이 2 + 782 → 8.75pt)
  let total = h.reduce((s, x) => s + x, 0)
  const overSz = total > maxTotal
  for (const { c, rows } of [...spans].sort((a, b) => a.rows[a.rows.length - 1] - b.rows[b.rows.length - 1] || b.rows[0] - a.rows[0])) {
    const known = rows.reduce((s, r) => s + h[r], 0)
    // 행 합이 이미 표 높이를 넘은(쪽을 넘는) 표라도 칸 내용이 넘쳐 키우는 칸은 키운다. 내용은 쪽 조각과 무관하다
    // (한컴 PDF: 84행 3쪽 표의 3행 병합 칸 내용 6942 > 저장 5786, 마지막 행 2254 → 3700). 저장 높이가 표 높이(첫 쪽 조각)의 절반 이하인
    // 칸도 저장 높이로 키운다. 쪽 조각일 수 없는 칸이다(같은 표의 4행 칸 9448 > 행 합 8547 → 마지막 행 +901, PDF 27.6pt).
    // 쪽 경계를 걸친 35행 칸 61900(쪽 조각)은 한컴도 남은 모자람을 키우지 않았다
    const add = Math.min(c.height - known, overSz && ((c.contentH != null && c.contentH >= c.height) || c.height <= maxTotal / 2) ? Number.POSITIVE_INFINITY : maxTotal - total)
    if (rows.length && add > 0) { h[rows[rows.length - 1]] += add; total += add }
  }
  return h
}
