/**
 * 빈 들여쓰기 열과 합쳐 읽힌 칸 가르기.
 *
 * 통계표는 하위 항목("논벼"·"밭벼")을 들여 쓰려고 맨 앞에 좁은 빈 열을 두고, 윗 항목 줄("벼")에서는 그 빈 칸과 이름 칸 사이 세로선을
 * 그리지 않는다. 선 격자로는 두 칸이 하나로 읽혀 "벼" 가 빈 열 자리에 들어갔다(재배면적조사 보도자료: 원본은 빈 칸 + "벼" 칸).
 * 글이 모두 경계 오른쪽에 있고(칸 안 여백 안에서 시작하거나 오른쪽 칸 가운데에 맞춤) 합친 칸 가운데에 놓인 글도 아니며, 그 왼쪽 열이 표 어디서도 글을 갖지 않으면
 * 원본 칸 둘로 가른다. 클립 격자 칸(원본 칸 그대로)은 대상이 아니다.
 */
import type { ExtractedCell, TextItem } from "./line-types.js"
import { maxOf, minOf } from "./large-arrays.js"

/** 들여쓰기 열 너비 상한 (pt): 재배면적 표 19.9pt */
const INDENT_MAX = 30
/** 칸 안 왼쪽 여백 상한 (pt): 한컴 기본 1.8mm = 5.1pt */
const PAD_MAX = 8
/** 합친 칸 가운데 맞춤으로 보는 어긋남 (pt) */
const CENTER_TOL = 3

export function splitIndentCells(cells: ExtractedCell[], colXs: number[], textOf: Map<ExtractedCell, TextItem[]>): void {
  const numCols = colXs.length - 1
  for (let c = 0; c < numCols - 1; c++) {
    const b = colXs[c + 1]
    if (b - colXs[c] > INDENT_MAX) continue
    const singles = cells.filter(k => k.col === c && k.colSpan === 1)
    // 가른 선이 한 곳도 없으면 들여쓰기 열인지 알 수 없다
    if (!singles.length || singles.some(k => textOf.get(k)?.length)) continue
    const wide = cells.filter(k => k.col === c && k.colSpan > 1 && textOf.get(k)?.length)
    if (!wide.length) continue
    const fits = (k: ExtractedCell): boolean => {
      const items = textOf.get(k)!
      const x1 = minOf(items.map(i => i.x)), x2 = maxOf(items.map(i => i.x + i.w))
      const gap = x1 - b, mid = (x1 + x2) / 2
      // 오른쪽 칸 왼쪽 맞춤(여백 안에서 시작) 또는 오른쪽 칸 가운데 맞춤("전 국" 벌려 쓰기). 합친 칸 가운데에 놓인 글은 원래 합친 칸이다
      return gap > 0 && (gap <= PAD_MAX || Math.abs(mid - (b + k.bbox.x2) / 2) <= CENTER_TOL) && Math.abs(mid - (k.bbox.x1 + k.bbox.x2) / 2) > CENTER_TOL
    }
    // 합친 칸 하나라도 글이 빈 열 자리에 걸치면 들여쓰기 열이 아니다
    if (!wide.every(fits)) continue
    for (const k of wide) {
      cells.push({ row: k.row, col: c, rowSpan: k.rowSpan, colSpan: 1, bbox: { ...k.bbox, x2: b } })
      k.col = c + 1
      k.colSpan--
      k.bbox = { ...k.bbox, x1: b }
    }
  }
}
