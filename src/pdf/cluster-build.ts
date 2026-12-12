/**
 * 클러스터 표 감지의 표 만들기(cluster-detector.ts 에서 나눔): 행 아이템을 열에 배정하고(`assignRowItems`) IRTable 을 세운다(`buildClusterTable`).
 *
 * Original work: Copyright 2025-2026 Hancom, Inc.
 * Licensed under the Apache License, Version 2.0
 * https://github.com/opendataloader-project/opendataloader-pdf
 */

import type { IRTable, IRCell } from "../types.js"
import { clusterCellLines, joinClusterCellLines, type ClusterCellLine } from "./cluster-cell-text.js"
import type { WrapLexicon } from "./line-wrap.js"
import { ocrTextGaps } from "../ocr/text-gaps.js"
import { OCR_GROUPED_NUMBER, isOcrNumericPair, isOcrNumericSplit, supportedOcrColumnCuts } from "./ocr-column-cuts.js"
import { maxOf, minOf, pushAll } from "./large-arrays.js"
import type { ClusterItem, ClusterTableResult } from "./cluster-detector.js"
import { MIN_ROWS, MIN_COLS, type RowGroup, type ColCluster } from "./cluster-rows.js"

/**
 * 행별 갭 분석으로 아이템을 열에 배정.
 *
 * 전역 경계선 대신 각 행을 개별 분석:
 * 1) 행 내 N-1개의 가장 큰 갭으로 N개 그룹 분할
 * 2) 각 그룹의 중심 X를 헤더 열 중심과 비교하여 최적 열 배정
 * 3) 갭이 불충분한 행(아이템 적음)은 헤더 중간점 기반 fallback
 *
 * 이 방식은 열 폭이 행마다 달라도 정확하게 분리.
 */
function assignRowItems(
  items: ClusterItem[], columns: ColCluster[], numCols: number, headerFace?: string,
): { col: number; items: ClusterItem[] }[] {
  if (items.length === 0) return []
  const sorted = [...items].sort((a, b) => a.x - b.x)

  // 머리행: 붙은 조각(한 낱말이 갈린 "Glucos|e Solution")을 묶은 무리의 왼끝이 모두 서로 다른 열 앵커와 맞으면 앵커대로 —
  // 머리 글이 좁은 틈(4pt)으로 붙어 있어도 열 시작점이 칸을 가른다
  const runs: ClusterItem[][] = []
  for (const it of sorted) {
    const last = runs[runs.length - 1]
    const prev = last?.[last.length - 1]
    if (prev && it.x - (prev.x + prev.w) <= Math.max(0.5, it.fontSize * 0.05) && !it.hasSpaceBefore) last.push(it)
    else runs.push([it])
  }
  const tight = runs.slice(1).some((run, k) => run[0].x - maxOf(runs[k].map(i => i.x + i.w)) < 12)
  const shortRuns = runs.every(run => run.reduce((n, i) => n + i.text.length, 0) <= 30)
  if (headerFace && sorted.every(i => i.fontName === headerFace) && runs.length >= 2 && tight && shortRuns) {
    const anchor = runs.map(run => columns.findIndex(c => Math.abs(c.x - run[0].x) <= 2))
    if (anchor.every(ci => ci >= 0) && new Set(anchor).size === runs.length) return runs.map((run, k) => ({ col: anchor[k], items: run }))
  }

  // 헤더 열 중심 좌표
  const colCenters = columns.map(c => c.x)

  // 행 내 갭 계산
  const gaps: { idx: number; size: number }[] = []
  for (let i = 1; i < sorted.length; i++) {
    gaps.push({ idx: i, size: sorted[i].x - (sorted[i - 1].x + sorted[i - 1].w) })
  }

  // N-1개의 가장 큰 갭 선택 — 적응형 임계값
  // 아이템이 적은 행(헤더, 라벨 행): 낮은 절대 임계값 (모든 갭이 유의미할 가능성 높음)
  // 아이템이 많은 행(본문 데이터): 상대적 임계값 (워드 갭 vs 컬럼 갭 구분)
  const gapSizes = gaps.map(g => g.size).sort((a, b) => a - b)
  const medianGap = gapSizes.length > 0 ? gapSizes[Math.floor(gapSizes.length / 2)] : 0
  const gapThreshold = sorted.length <= numCols + 1
    ? 12  // 희소 행: 낮은 절대 임계값
    : Math.max(medianGap * 2.5, 12) // 밀집 행: 상대적 임계값
  const significantGaps = gaps
    .filter(g => g.size >= gapThreshold)
    .sort((a, b) => b.size - a.size)
    .slice(0, numCols - 1)
    .sort((a, b) => a.idx - b.idx) // 위치 순 복원

  // 가용 갭으로 그룹 분할 (갭이 부족해도 있는 만큼 분할)
  const groups: ClusterItem[][] = []
  let start = 0
  for (const gap of significantGaps) {
    groups.push(sorted.slice(start, gap.idx))
    start = gap.idx
  }
  groups.push(sorted.slice(start))

  // 각 그룹 → 가장 가까운 헤더 열에 배정
  const result: { col: number; items: ClusterItem[] }[] = []
  const usedCols = new Set<number>()
  // 그룹별 중심 X 계산
  const groupCenters = groups.map(g => {
    let minX = Infinity, maxX = -Infinity
    for (const i of g) { if (i.x < minX) minX = i.x; const r = i.x + i.w; if (r > maxX) maxX = r }
    return (minX + maxX) / 2
  })

  // 탐욕적 배정: 각 그룹을 가장 가까운 미사용 열에 배정
  const assignments: { gi: number; ci: number; dist: number }[] = []
  for (let gi = 0; gi < groups.length; gi++) {
    for (let ci = 0; ci < numCols; ci++) {
      assignments.push({ gi, ci, dist: Math.abs(groupCenters[gi] - colCenters[ci]) })
    }
  }
  assignments.sort((a, b) => a.dist - b.dist)

  const assignedGroups = new Set<number>()
  for (const { gi, ci } of assignments) {
    if (assignedGroups.has(gi) || usedCols.has(ci)) continue
    result.push({ col: ci, items: groups[gi] })
    assignedGroups.add(gi)
    usedCols.add(ci)
  }
  // 탐욕 배정이 그룹의 좌우 순서를 뒤집으면(머리 열 사이에 든 글머리 ◎ 가 오른쪽 열을 먼저 차지해 부서명이 왼쪽 열로 밀림 — OCR 목차
  // "◎ 기획예산실 19" → "기획예산실 ◎ 19", hampyeong) 순서를 지키는 배정 중 거리 합이 가장 작은 것으로 바꾼다
  // groups 는 x 순이다
  const colOf = groups.map(g => result.find(a => a.items === g)?.col ?? -1)
  if (groups.length <= numCols && colOf.some((c, g) => g > 0 && c < colOf[g - 1])) {
    const G = groups.length, cost = (g: number, c: number) => Math.abs(groupCenters[g] - colCenters[c])
    // best[g][c] — 앞 g+1 그룹을 배정하고 g 번째를 c 열에 둔 최소 거리 합
    const best = groups.map(() => new Array<number>(numCols).fill(Infinity)), from = groups.map(() => new Array<number>(numCols).fill(-1))
    for (let c = 0; c < numCols; c++) best[0][c] = cost(0, c)
    for (let g = 1; g < G; g++) for (let c = g; c < numCols; c++) for (let p = g - 1; p < c; p++) {
      const v = best[g - 1][p] + cost(g, c)
      if (v < best[g][c]) { best[g][c] = v; from[g][c] = p }
    }
    let c = best[G - 1].indexOf(minOf(best[G - 1]))
    const cols: number[] = []
    for (let g = G - 1; g >= 0; g--) { cols[g] = c; c = from[g][c] }
    return groups.map((items, g) => ({ col: cols[g], items }))
  }
  // 남은 그룹 (numGroups > numCols인 경우 — 가장 가까운 열에 추가)
  for (let gi = 0; gi < groups.length; gi++) {
    if (assignedGroups.has(gi)) continue
    let bestCol = 0, bestDist = Infinity
    for (let ci = 0; ci < numCols; ci++) {
      const d = Math.abs(groupCenters[gi] - colCenters[ci])
      if (d < bestDist) { bestDist = d; bestCol = ci }
    }
    result.push({ col: bestCol, items: groups[gi] })
  }

  return result
}

/** 클러스터 테이블을 IRTable로 구성 */
export function buildClusterTable(
  rows: RowGroup[],
  columns: ColCluster[],
  pageNum: number,
  lex?: WrapLexicon,
): ClusterTableResult | null {
  const numRows = rows.length
  if (numRows < MIN_ROWS || columns.length < MIN_COLS) return null

  const headFaces = new Set(rows[0]?.items.map(i => i.fontName))
  const headerFace = headFaces.size === 1 && rows.slice(1).every(row => row.items.every(i => !headFaces.has(i.fontName)))
    ? [...headFaces][0] : undefined
  const assigned = rows.map((row, r) => assignRowItems(row.items, columns, columns.length, r === 0 ? headerFace : undefined))
  const cuts = supportedOcrColumnCuts(assigned)
  const starts = columns.map((_, c) => c + [...cuts.keys()].filter(k => k < c).length)
  const numCols = columns.length + cuts.size

  const cells: IRCell[][] = Array.from(
    { length: numRows },
    () => Array.from({ length: numCols }, () => ({ text: "", colSpan: 1, rowSpan: 1 })),
  )

  const usedItems = new Set<ClusterItem>()
  // 칸 글줄 — 칸 글은 다 모은 뒤 열 글줄들의 왼끝·오른끝을 칸 안쪽으로 보고 잇는다(joinClusterCellLines). 후처리 1 이 이어지는 행을 붙일 때도 같은 판정
  const lines: ClusterCellLine[][][] = cells.map(row => row.map(() => []))

  const origins = new Map<ClusterItem, ClusterItem>()
  for (let r = 0; r < numRows; r++) {
    const row = rows[r]
    // 단일 아이템 행 → 전체 행 병합 (colSpan)
    if (row.items.length === 1 && numCols > 1) {
      cells[r][0] = { text: row.items[0].text, colSpan: numCols, rowSpan: 1 }
      usedItems.add(row.items[0])
      continue
    }

    // 행별 갭 분석 기반 열 배정
    const assignments = assigned[r].flatMap(({ col, items }) => {
      const target = starts[col], cut = cuts.get(col)
      if (cut === undefined) return [{ col: target, items, span: 1 }]
      const gapAt = (it: ClusterItem) => ocrTextGaps(it).find(g => g.left < cut && g.right > cut && (r === 0 || isOcrNumericSplit(it.text, g.at)))
      // 경계를 가로지르는 원문에 빈 구간이 없으면 그 행의 병합 칸으로 보존한다.
      const groupedNumber = OCR_GROUPED_NUMBER.test([...items].sort((a, b) => a.x - b.x).map(it => it.text.trim()).join(" "))
      if (groupedNumber || !isOcrNumericPair(items) && items.some(it => it.x < cut && it.x + it.w > cut && !gapAt(it))) return [{ col: target, items, span: 2 }]
      const parts: ClusterItem[][] = [[], []]
      for (const it of items) {
        const g = gapAt(it)
        if (!g) { parts[it.x + it.w / 2 < cut ? 0 : 1].push(it); continue }
        const fragments = [
          { ...it, text: it.text.slice(0, g.at).trimEnd(), w: g.left - it.x },
          { ...it, text: it.text.slice(g.at).trimStart(), x: g.right, w: it.x + it.w - g.right },
        ]
        fragments.forEach((fragment, side) => { origins.set(fragment, it); parts[side].push(fragment) })
      }
      return parts.flatMap((part, side) => part.length ? [{ col: target + side, items: part, span: 1 }] : [])
    })
    for (const { col, items, span } of assignments) {
      cells[r][col].colSpan = span
      const cell = lines[r][col]
      if (cell.length) cell[cell.length - 1].spaceAfter = true // 한 행 같은 열에 무리가 여럿이면 종전대로 띄운다
      pushAll(cell, clusterCellLines(items))
      for (const item of items) usedItems.add(origins.get(item) ?? item)
    }
  }
  const boxes = Array.from({ length: numCols }, (_, c) => {
    const col = lines.flatMap(row => row[c])
    return { x1: minOf(col.map(l => l.left)), x2: maxOf(col.map(l => l.right)) }
  })
  const textOf = (r: number, c: number) => joinClusterCellLines(lines[r][c], boxes[c], lex)
  for (let r = 0; r < numRows; r++) for (let c = 0; c < numCols; c++) if (lines[r][c].length) cells[r][c].text = textOf(r, c)

  // 검증: 빈 행이 너무 많으면 테이블 아님
  let emptyRows = 0
  for (const row of cells) {
    if (row.every(c => c.text === "")) emptyRows++
  }
  if (emptyRows > numRows * 0.5) return null

  // 검증: 모든 열에 최소 1개 값이 있어야 함
  for (let c = 0; c < numCols; c++) {
    const hasValue = cells.some(row => row[c].text !== "")
    if (!hasValue) return null
  }

  // 후처리 1: 단일 열 연속 행 → 이전 행에 역방향 병합 (multi-line 셀)
  // 조건: 1개 열만 내용 + col0 비어있음 + 리스트 마커(○-·)로 시작하지 않음
  // 합친 칸 글은 끝에 한 번만 잇는다. 합칠 때마다 이으면 이어지는 행 수천 개가 글줄을 행마다 앞 행으로 옮기고 다시 이어 글줄 수의
  // 제곱만큼 글이 쌓였다(3줄 식 8천 묶음 1.07GB). 판정은 칸 글이 비었는지와 머리 글자만 보고, 이은 글은 앞 글줄의 글로 시작하므로
  // 받은 칸에는 제 글(비었으면 붙은 행 글)을 그대로 둔다
  const mergedInto: number[][][] = cells.map(row => row.map(() => []))
  for (let r = numRows - 1; r >= 1; r--) {
    const nonEmptyCols = cells[r].filter(c => c.text.trim()).length
    if (nonEmptyCols !== 1) continue
    if (cells[r][0].text.trim() !== "") continue
    const contentText = cells[r].find(c => c.text.trim())?.text.trim() || ""
    // 리스트 마커로 시작하면 새 항목 → 병합하지 않음
    if (/^[○●▶\-·]/.test(contentText)) continue
    for (let pr = r - 1; pr >= 0; pr--) {
      if (cells[pr].some(c => c.text.trim())) {
        // 병합 행의 가려진 칸에 쓰면 렌더에서 글이 사라진다 — 제 행으로 둔다
        // ("없음" 행 뒤 "3) 행정규제 : …"·"일부개정령안" 뒤 본문 첫 줄이 마크다운에서 빠지던 것, 제약산업 시행규칙 개정령안)
        if (cells[pr].some(c => c.colSpan > 1)) break
        for (let c = 0; c < numCols; c++) {
          if (!cells[r][c].text.trim()) continue
          mergedInto[pr][c].push(r)
          if (!cells[pr][c].text.trim()) cells[pr][c].text = cells[r][c].text
        }
        for (let c = 0; c < numCols; c++) cells[r][c].text = ""
        break
      }
    }
  }
  // 받은 칸 = 제 글줄 + 붙은 행마다 (그 행 글줄 + 그 행이 받은 글줄) 차례
  for (let r = 0; r < numRows; r++) for (let c = 0; c < numCols; c++) {
    if (!mergedInto[r][c].length || !cells[r][c].text) continue
    const all: ClusterCellLine[] = [], stack = [r]
    while (stack.length) {
      const s = stack.pop()!
      pushAll(all, lines[s][c])
      for (let k = mergedInto[s][c].length - 1; k >= 0; k--) stack.push(mergedInto[s][c][k])
    }
    cells[r][c].text = joinClusterCellLines(all, boxes[c], lex)
  }

  // 후처리 2: 번호만 있는 행(col0+마지막열만 값) → 다음 내용 행과 순방향 병합
  // 예: 목차 "|3|||3|" + "|청사 내 에너지...|행정지원과||" → "|3|청사...|행정지원과|3|"
  for (let r = 0; r < cells.length - 1; r++) {
    const row = cells[r]
    const hasCol0 = row[0].text.trim() !== ""
    const hasColLast = numCols > 1 && row[numCols - 1].text.trim() !== ""
    const midEmpty = row.slice(1, numCols - 1).every(c => c.text.trim() === "")
    if (hasCol0 && hasColLast && midEmpty) {
      // 다음 행에 col0이 비어있으면 병합
      const next = cells[r + 1]
      if (next[0].text.trim() === "" && next.some(c => c.text.trim())) {
        for (let c = 1; c < numCols; c++) {
          const curr = next[c].text.trim()
          if (curr) row[c].text = row[c].text.trim() ? row[c].text.trim() + " " + curr : curr
        }
        for (let c = 0; c < numCols; c++) next[c].text = ""
      }
    }
  }

  // 빈 행 제거
  const filteredCells = cells.filter(row => row.some(c => c.text.trim()))
  const finalRowCount = filteredCells.length

  // 검증
  if (finalRowCount < MIN_ROWS) return null

  const irTable: IRTable = {
    rows: finalRowCount,
    cols: numCols,
    cells: filteredCells,
    hasHeader: finalRowCount > 1,
  }

  // BBox 계산
  const allItems = rows.flatMap(r => r.items)
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const i of allItems) {
    if (i.x < minX) minX = i.x
    if (i.y < minY) minY = i.y
    if (i.x + i.w > maxX) maxX = i.x + i.w
    const h = i.h > 0 ? i.h : i.fontSize
    if (i.y + h > maxY) maxY = i.y + h
  }

  return {
    table: irTable,
    bbox: { page: pageNum, x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    usedItems,
  }
}
