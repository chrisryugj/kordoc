/** 표에 행을 더하고 뺄 때의 행 순서 규칙: 새 행이 본뜰 행, 칸 영역의 새 행 번호. HWPX(table-rows)·HWP(hwp5-table-rows) 공용 */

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
