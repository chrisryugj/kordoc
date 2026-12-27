/** 표에 행을 더하고 뺄 때의 행 순서 규칙: 새 행이 본뜰 행, 세로 합치기의 새 행 수, 칸 영역의 새 행 번호. HWPX(table-rows)·HWP(hwp5-table-rows) 공용 */

/**
 * 원래 행 p 앞에 넣을 새 행이 본뜰 행의 차례 (rows 는 오름차순). 바로 위 행이 먼저고, 머리 행(0)은 자료 행 서식이 아니라 그 아래 행이
 * 먼저다. 칸 구조가 다르면 가까운 행부터 보되, 머리 행은 다른 행이 없을 때만 본뜬다
 */
export function templateOrder(p: number, rows: number[]): number[] {
  const above = rows.filter(k => k < p).pop()
  const first = p > 0 && above ? above : (p > 0 ? rows.find(k => k >= Math.max(p, 1)) : undefined) ?? rows[0]
  const far = (k: number) => Math.abs(k - p + 0.5)
  return [first, ...rows.filter(k => k > 0 && k !== first).sort((a, b) => far(a) - far(b))]
}

/** 고친 표의 행: 원래 행 orig 이거나 원래 행 tpl 을 본뜬 새 행 */
export type NewRow = { orig: number } | { tpl: number }

/**
 * 칸 영역(여러 칸에 걸친 테두리·배경) from~to 행의 새 행 번호. 영역의 행을 본떠 영역 바로 위나 아래에 넣은 행까지 넓힌다. 영역의 원래 행이
 * 모두 지워졌으면 null
 */
export function shiftZone(from: number, to: number, rows: readonly NewRow[]): [number, number] | null {
  const inside = (row: NewRow | undefined): boolean => {
    const r = row && ("orig" in row ? row.orig : row.tpl)
    return r !== undefined && r >= from && r <= to
  }
  let start = rows.findIndex(row => "orig" in row && inside(row)), end = start
  if (start < 0) return null
  while (inside(rows[start - 1])) start--
  while (inside(rows[end + 1])) end++
  return [start, end]
}

/** 칸이 덮는 열·행 수 */
export interface Span { colSpan: number; rowSpan: number }

/** 행마다 칸이 시작하는 열. 칸을 왼쪽 빈자리부터 놓아 겹치거나, 자리가 남거나, 표 밖으로 나가면 null */
export function cellStarts(rows: Span[][], cols: number): number[][] | null {
  const left = new Array<number>(cols).fill(0)  // 열마다 위에서 내려온 칸이 덮을 남은 행 수
  const out: number[][] = []
  for (const row of rows) {
    const free = left.map(n => n === 0), starts: number[] = []
    for (const { colSpan, rowSpan } of row) {
      const at = free.indexOf(true)
      if (at < 0 || at + colSpan > cols || free.slice(at, at + colSpan).includes(false)) return null
      free.fill(false, at, at + colSpan)
      left.fill(rowSpan, at, at + colSpan)
      starts.push(at)
    }
    if (free.includes(true)) return null
    left.forEach((n, c) => { left[c] = n - 1 })
    out.push(starts)
  }
  return left.some(n => n > 0) ? null : out
}

/**
 * 행을 더하거나 뺀 편집본의 rowspan 이 맞으면 편집본의 행마다 칸이 시작하는 열, 아니면 null. kept 는 남은 행의 [원래 행, 편집본 행].
 * 남은 칸은 원래 열에 있어야 하고, 세로로 덮던 남은 행만 그대로 덮어야 한다(새 행은 덮어도 된다)
 */
export function movedStarts(orig: Span[][], edited: Span[][], cols: number, kept: Array<readonly [number, number]>): number[][] | null {
  const before = cellStarts(orig, cols), after = cellStarts(edited, cols)
  if (!before || !after) return null
  /** kept[i] 의 칸이 rows 행을 덮을 때 그 안의 마지막 남은 행 */
  const reach = (side: 0 | 1, i: number, rows: number) => {
    let k = i
    while (k + 1 < kept.length && kept[k + 1][side] < kept[i][side] + rows) k++
    return k
  }
  const same = kept.every(([o, e], i) => orig[o].length === edited[e].length && orig[o].every((cell, c) => {
    const to = edited[e][c]
    return before[o][c] === after[e][c] && cell.colSpan === to.colSpan && reach(0, i, cell.rowSpan) === reach(1, i, to.rowSpan)
  }))
  return same ? after : null
}

/**
 * 편집본에 없는 칸(파서가 뺀 오른쪽 끝 빈 열)이 from 행부터 span 행을 덮을 때 새로 덮을 행 수. 사이에 넣은 행과, 덮이던 행을 본떠 바로 뒤에
 * 넣은 행까지다
 */
export function hiddenSpan(from: number, span: number, rows: readonly NewRow[]): number {
  const under = (r: number) => r > from && r < from + span
  const start = rows.findIndex(row => "orig" in row && row.orig === from)
  let end = start
  rows.forEach((row, k) => { if ("orig" in row && under(row.orig)) end = k })
  for (let next = rows[end + 1]; next && "tpl" in next && under(next.tpl); next = rows[end + 1]) end++
  return end - start + 1
}

/** 새 행의 칸이 시작하는 열. 편집본의 합치기를 믿을 수 없으면(moved 가 null) 위에서 내려온 칸이 없다고 본다 */
export function rowStarts(moved: number[][] | null, e: number, row: Array<{ colSpan: number }>): number[] {
  let at = 0
  return moved?.[e] ?? row.map(cell => (at += cell.colSpan) - cell.colSpan)
}

export const ROWSPAN_SKIP = "세로 병합 칸의 rowspan 이 더하거나 뺀 행 수와 맞지 않음: 묶음 안에 행을 넣거나 빼면 그 칸의 rowspan 도 같은 수만큼 고쳐야 함"
