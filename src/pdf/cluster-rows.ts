/**
 * 클러스터 표 감지의 행·열 판정(cluster-detector.ts 에서 나눔): baseline 행 묶기, 헤더 행 감지, 겹친 행·여러 줄 행 합치기,
 * 열 클러스터 추출, 표 영역(헤더 기준·열 일치 기준) 찾기와 그 상수.
 *
 * Original work: Copyright 2025-2026 Hancom, Inc.
 * Licensed under the Apache License, Version 2.0
 * https://github.com/opendataloader-project/opendataloader-pdf
 */

import { PREFIX_SCRIPT, scriptRunFits } from "./text-line.js"
import { maxOf, minOf } from "./large-arrays.js"
import type { ClusterItem } from "./cluster-detector.js"

// ─── 상수 ──────────────────────────────────────────────
/** baseline 그룹핑 허용 오차 (pt) */
export const Y_TOL = 3
/** 열 클러스터링 허용 오차 (pt) */
const COL_CLUSTER_TOL = 15
/** 테이블로 인정하기 위한 최소 행 수 */
export const MIN_ROWS = 3
/** 테이블로 인정하기 위한 최소 열 수 */
export const MIN_COLS = 2
/** 같은 행 내 아이템 간 최소 갭 (테이블 컬럼 구분) — fontSize 배수 */
const MIN_GAP_FACTOR = 2.0
/** 같은 행 내 아이템 간 최소 갭 절대값 (pt) */
const MIN_GAP_ABSOLUTE = 20
/** 열에 값이 있는 행의 비율 최소 기준 */
const MIN_COL_FILL_RATIO = 0.4

export interface RowGroup {
  y: number       // 대표 Y좌표 (평균 baseline)
  items: ClusterItem[]
}

export interface ColCluster {
  x: number       // 열 X좌표 (왼쪽 경계)
  count: number   // 이 열에 속한 아이템 수
}

/** 헤더 감지 결과: 열 앵커 + 헤더 행 인덱스 */
interface HeaderResult {
  columns: ColCluster[]
  headerIdx: number
}

/**
 * 상위 행에서 테이블 헤더 후보를 탐색.
 * 조건: 2~6개 짧은 아이템, 최소 1개 큰 갭(>2.5x fontSize), 넓은 X 범위,
 * 한글 포함, 후속 행에서 최소 MIN_ROWS개가 헤더 열에 매칭
 */
export function detectHeaderRow(rows: RowGroup[]): HeaderResult | null {
  const allItems = rows.flatMap(r => r.items)
  if (allItems.length === 0) return null
  let allMinX = Infinity, allMaxX = -Infinity
  for (const i of allItems) { if (i.x < allMinX) allMinX = i.x; const r = i.x + i.w; if (r > allMaxX) allMaxX = r }
  const pageSpan = allMaxX - allMinX
  if (pageSpan <= 0) return null

  // 전체 행에서 헤더 후보 탐색 — 가드가 충분히 엄격하므로 범위 제한 불필요
  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri]
    // 2~6 아이템
    if (row.items.length < MIN_COLS || row.items.length > 6) continue
    // 모든 아이템 짧아야 함 (각 8자 이내)
    if (row.items.some(i => i.text.length > 8)) continue
    // 한글 포함 아이템이 최소 1개
    if (!row.items.some(i => /[가-힣]/.test(i.text))) continue
    // 마커(□○●·※▶-) 시작 아이템 제외
    if (row.items.some(i => /^[□■○●·※▶▷◆◇\-]/.test(i.text))) continue

    const sorted = [...row.items].sort((a, b) => a.x - b.x)
    const xSpan = (sorted[sorted.length - 1].x + sorted[sorted.length - 1].w) - sorted[0].x

    // X 범위가 전체의 40%+ 차지
    if (xSpan / pageSpan < 0.4) continue

    // 최소 1개 갭이 avgFontSize의 2.5배 이상
    const avgFs = sorted.reduce((s, i) => s + i.fontSize, 0) / sorted.length
    let hasLargeGap = false
    for (let i = 1; i < sorted.length; i++) {
      const gap = sorted[i].x - (sorted[i - 1].x + sorted[i - 1].w)
      if (gap >= avgFs * 2.5) { hasLargeGap = true; break }
    }
    if (!hasLargeGap) continue

    // 열 앵커 생성
    const columns: ColCluster[] = sorted.map(item => ({ x: item.x, count: 0 }))

    // 후속 행 검증: 헤더 이후 MIN_ROWS+ 행이 2+ 열에 매칭
    // 맞은 행이 모두 열 틈(1.5em) 없는 줄이면 낱말 아이템이 폭을 덮은 본문이다 — 고시안 머리 "○○고시 제 호" 아래 본문이 3열 표가 됐다
    let matchCount = 0, gapped = 0
    for (let j = ri + 1; j < rows.length && (matchCount < MIN_ROWS + 2 || !gapped); j++) {
      const matched = countMatchedColumnsRange(rows[j], columns, sorted)
      if (matched < MIN_COLS) continue
      matchCount++
      const line = [...rows[j].items].sort((a, b) => a.x - b.x)
      if (line.some((it, k) => k > 0 && it.x - (line[k - 1].x + line[k - 1].w) >= Math.max(it.fontSize, line[k - 1].fontSize) * 1.5)) gapped++
    }
    if (matchCount < MIN_ROWS || !gapped) continue

    return { columns, headerIdx: ri }
  }
  return null
}

/**
 * 수직으로 겹치는 인접 행 병합 — 첨자(각주 마커/덧말)가 별도 행으로 분리된 것 복원.
 * 첨자 조각 행: 아이템이 적고(≤3) 짧으며(≤8자), 겹치는 행보다 글자 박스가 확실히
 * 작은 행(높이 ≤0.8배). 이런 행만 본문 줄에 흡수한다.
 * (rowspan 라벨처럼 키가 큰 셀이 이웃 행을 덮는 경우는 병합하지 않음 — 정상 표 구조)
 */
export function mergeOverlappingRows(rows: RowGroup[]): RowGroup[] {
  if (rows.length <= 1) return rows
  const result: RowGroup[] = [rows[0]]
  for (let i = 1; i < rows.length; i++) {
    const prev = result[result.length - 1]
    const curr = rows[i]
    const a = rowBand(prev)
    const b = rowBand(curr)
    const overlap = Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom)
    const prevIsFrag = isFragmentRow(prev, curr) && a.height <= b.height * 0.8 && overlap >= a.height * 0.5
    const currIsFrag = isFragmentRow(curr, prev) && b.height <= a.height * 0.8 && overlap >= b.height * 0.5
    if (prevIsFrag || currIsFrag) {
      // 본문 줄(흡수하는 쪽)의 y를 대표값으로 유지
      const baseY = prevIsFrag ? curr.y : prev.y
      result[result.length - 1] = { y: baseY, items: [...prev.items, ...curr.items] }
    } else {
      result.push(curr)
    }
  }
  return result
}

/** 첨자 후보 행: 모두 짧은 텍스트(≤8자)이고 아이템 ≤3개 — 넘으면 라틴 글자·수식 기호 없는 첨자가 아이템마다 옆 행 글자 앞뒤에 붙어야
 *  한다(연도 위첨자 "(’10)10.2만건 → (’25)17.1만건" 이 한 줄에 넷 — 넓은 간격의 넷 칸 행이 되어 본문 쪽이 통째로 4열 표가 됐다) */
function isFragmentRow(row: RowGroup, host: RowGroup): boolean {
  if (!row.items.every(i => i.text.length <= 8)) return false
  if (row.items.length <= 3) return true
  if (row.items.length > 16 || !row.items.every(i => PREFIX_SCRIPT.test(i.text.trim()))) return false
  // 아이템 여럿으로 찍힌 위첨자 덩어리("2023.7|월|~|12|월", 사이 0.7em 안)는 덩어리 끝만 다음 글자 앞에 붙는다 — 끝이 붙으면 덩어리째 (text-line isAttachedScripts 와 같은 뜻)
  const sorted = [...row.items].sort((a, b) => a.x - b.x)
  for (let k = 0, start = 0; k < sorted.length; k++) {
    const next = sorted[k + 1]
    if (next && next.x - (sorted[k].x + sorted[k].w) <= sorted[k].fontSize * 0.7) continue
    const run = sorted.slice(start, k + 1)
    const end = run[run.length - 1]
    // 덩어리는 붙는 글자보다 작고 고른 크기여야 한다(text-line scriptRunFits)
    const runOk = run.length > 1 && host.items.some(h => {
      const before = h.x - (end.x + end.w)
      return before <= h.fontSize * 0.6 && before >= -h.fontSize * 0.1 && scriptRunFits(run, h)
    })
    if (!runOk && !run.every(i => host.items.some(h => scriptAttached(i, h)))) return false
    start = k + 1
  }
  return true
}

/** 첨자 조각이 본문 글자 뒤에 맞붙었거나(틈 −0.1em ~ 0.35em) 앞에 빈칸 하나 안(0.6em)으로 붙었나 */
function scriptAttached(i: { x: number; w: number }, h: { x: number; w: number; fontSize: number }): boolean {
  const after = i.x - (h.x + h.w), before = h.x - (i.x + i.w)
  return (after <= h.fontSize * 0.35 && after >= -h.fontSize * 0.1) || (before <= h.fontSize * 0.6 && before >= -h.fontSize * 0.1)
}

/** 행 아이템들의 수직 범위 (bottom=min y, top=max y+h) */
function rowBand(row: RowGroup): { bottom: number; top: number; height: number } {
  let bottom = Infinity, top = -Infinity
  for (const i of row.items) {
    const h = i.h > 0 ? i.h : i.fontSize
    if (i.y < bottom) bottom = i.y
    if (i.y + h > top) top = i.y + h
  }
  return { bottom, top, height: top - bottom }
}

// ─── 다중행 셀 병합 ────────────────────────────────────

/** 연속 행에서 MIN_COLS 미만 열만 사용하고 Y갭이 작으면 이전 행에 병합 */
export function mergeMultiLineRows(rows: RowGroup[], columns: ColCluster[]): RowGroup[] {
  if (rows.length <= 1) return rows
  const result: RowGroup[] = [rows[0]]
  const allFontSizes = rows.flatMap(r => r.items).map(i => i.fontSize)
  const avgFontSize = allFontSizes.length > 0
    ? allFontSizes.reduce((s, v) => s + v, 0) / allFontSizes.length : 12

  for (let i = 1; i < rows.length; i++) {
    const prev = result[result.length - 1]
    const curr = rows[i]
    const yGap = Math.abs(prev.y - curr.y)
    const matchedCols = countMatchedColumns(curr, columns)

    // 병합 조건: Y갭이 작고 + 아이템 수가 적음 (연속 행 = 1~2개 아이템)
    // 아이템이 많은 행(3+)은 독립적인 데이터 행 → 병합하지 않음
    if (yGap < avgFontSize * 1.8 && curr.items.length <= 2 && (matchedCols < MIN_COLS || curr.items.length === 1) &&
      !startsNewRecord(prev, curr, columns, rows)) {
      result[result.length - 1] = {
        y: prev.y,
        items: [...prev.items, ...curr.items],
      }
    } else {
      result.push(curr)
    }
  }
  return result
}

/**
 * 칸 안에서 꺾인 연속 줄이 아니라 새 레코드의 첫 줄인지 — 아이템이 자기 열을 넘어 다음 열까지 뻗고, 위 행의 같은 열 칸이 이미
 * 차 있으면 연속 줄일 수 없다(꺾인 줄은 자기 칸 안에 머문다). 영수증의 품목 두 줄 묶음(품명 줄 + 바코드·단가·금액 줄)에서
 * 다음 품명 줄이 앞 품목 바코드 행에 붙던 것(#141). 위 행이 두 열 이상 찬 데이터 행일 때만 — 위 행이 한 칸뿐인 글줄이면 산문이 꺾여 이어진
 * 것이다(ODL 039 두 단 본문·141 카드 글이 줄마다 행으로 남아 산문 표 판정을 비껴갔다)
 */
function startsNewRecord(prev: RowGroup, curr: RowGroup, columns: ColCluster[], rows: RowGroup[]): boolean {
  const colOf = (x: number) => {
    let ci = -1
    for (let c = 0; c < columns.length; c++) if (columns[c].x <= x + COL_CLUSTER_TOL) ci = c
    return ci
  }
  if (new Set(prev.items.map(p => colOf(p.x))).size < 2) return false
  if (longerThanWrappedLine(rows, prev, curr, colOf)) return true
  return curr.items.some(it => {
    const ci = colOf(it.x)
    if (ci < 0 || ci + 1 >= columns.length || it.x + it.w <= columns[ci + 1].x + COL_CLUSTER_TOL) return false
    return prev.items.some(p => colOf(p.x) === ci)
  })
}

/**
 * OCR 글줄 하나가 표의 같은 열 다른 모든 글보다 글자 두 자 넘게 오른쪽으로 길면 그 열의 칸 안 줄이 아니다(열 폭을 넘쳤다).
 * 영수증 "신용카드 | 22,050" 아래 "카드번호: 6784-…" 줄이 신용카드 칸 둘째 줄로 붙어 읽는 순서가 "신용카드 카드번호… 22,050" 이
 * 됐다(합성 영수증 12장 모두). 텍스트층 표는 건드리지 않는다. 위 행의 나머지 칸이 값(수)뿐인 행만 본다: 글 칸이 나란한 표는 한 칸
 * 안 글머리 줄("ㅇ(개요) …")이 앞 줄보다 길 수 있다(KoOCR tables 156768806_p003). 위 행 글하고만 견주면 예산서 칸의 항목 줄
 * ("01사무관리비" 아래 "○사회적경제육성위원회 …")까지 새 행이 돼 표 구조가 무너졌다(robust 부천 예산서 원근 판 표 F1 하락).
 * 그 열에 더 긴 글이 있으면 칸 안 줄로 둔다
 */
function longerThanWrappedLine(rows: RowGroup[], prev: RowGroup, curr: RowGroup, colOf: (x: number) => number): boolean {
  if (curr.items.length !== 1 || curr.items[0].fontName !== "ocr" || prev.items.some(p => p.fontName !== "ocr")) return false
  const it = curr.items[0], ci = colOf(it.x)
  const value = (p: ClusterItem) => colOf(p.x) !== ci && /^[-+−△▲]?[\d.,]+[%원]?$/.test(p.text.trim())
  if (!prev.items.some(p => colOf(p.x) === ci) || !prev.items.every(p => colOf(p.x) === ci || value(p))) return false
  // 견줄 글은 값이 있는 행(데이터 행)의 같은 열 글만: 표 위 머리 줄("사업자번호: …")은 데이터 칸이 아니다
  let right = -Infinity
  for (const r of rows) if (r !== curr && r.items.some(value)) for (const p of r.items) if (colOf(p.x) === ci) right = Math.max(right, p.x + p.w)
  return it.x + it.w > right + 2 * it.fontSize
}

// ─── 기본 유틸 ──────────────────────────────────────────

/** 아이템을 baseline(Y좌표)으로 그룹핑 */
export function groupByBaseline(items: ClusterItem[]): RowGroup[] {
  if (items.length === 0) return []

  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x)
  const rows: RowGroup[] = []
  let curItems: ClusterItem[] = [sorted[0]]
  let curY = sorted[0].y

  for (let i = 1; i < sorted.length; i++) {
    if (Math.abs(sorted[i].y - curY) <= Y_TOL) {
      curItems.push(sorted[i])
    } else {
      rows.push({ y: curY, items: curItems })
      curItems = [sorted[i]]
      curY = sorted[i].y
    }
  }
  if (curItems.length > 0) rows.push({ y: curY, items: curItems })

  return rows
}

/** 행 내 아이템 간 "의심스러운" 갭 존재 여부 (테이블 열 구분 후보) */
export function hasSuspiciousGaps(row: RowGroup): boolean {
  if (row.items.length < 2) return false

  const sorted = [...row.items].sort((a, b) => a.x - b.x)
  // 가드: 2아이템 행에서 두 번째 아이템이 긴 텍스트면 들여쓰기 단락
  if (sorted.length === 2 && sorted[1].text.length > 20) return false

  const avgFontSize = sorted.reduce((s, i) => s + i.fontSize, 0) / sorted.length
  const minGap = Math.max(avgFontSize * MIN_GAP_FACTOR, MIN_GAP_ABSOLUTE)

  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i].x - (sorted[i - 1].x + sorted[i - 1].w)
    if (gap >= minGap) return true
  }
  return false
}

/** 의심스러운 행들의 X좌표에서 열 클러스터 추출 */
export function extractColumnClusters(rows: RowGroup[]): ColCluster[] {
  const allX: number[] = []
  for (const row of rows) {
    for (const item of row.items) allX.push(item.x)
  }
  if (allX.length === 0) return []

  allX.sort((a, b) => a - b)

  const clusters: ColCluster[] = []
  let clusterStart = 0

  for (let i = 1; i <= allX.length; i++) {
    if (i === allX.length || allX[i] - allX[i - 1] > COL_CLUSTER_TOL) {
      const slice = allX.slice(clusterStart, i)
      const avg = Math.round(slice.reduce((s, v) => s + v, 0) / slice.length)
      clusters.push({ x: avg, count: slice.length })
      clusterStart = i
    }
  }

  const minCount = Math.max(2, Math.floor(rows.length * MIN_COL_FILL_RATIO))
  return clusters
    .filter(c => c.count >= minCount)
    .sort((a, b) => a.x - b.x)
}

/** 헤더 기반 테이블 영역 찾기 — boundary 기반 열 매칭, 관대한 종료 조건 */
export function findTableRegionsByHeader(
  allRows: RowGroup[], columns: ColCluster[], headerItems: ClusterItem[],
): { rows: RowGroup[] }[] {
  const regions: { rows: RowGroup[] }[] = []
  let currentRegion: RowGroup[] = []
  let missStreak = 0 // 연속 비매칭 행 수

  for (const row of allRows) {
    const matchedCols = countMatchedColumnsRange(row, columns, headerItems)
    if (matchedCols >= MIN_COLS && !isWordLine(row)) {
      currentRegion.push(row)
      missStreak = 0
    } else if (currentRegion.length > 0 && (row.items.length <= 2 || missStreak === 0) && !isProseLine(row, columns)) {
      // 단일 비매칭은 허용 (multi-line 셀 or 단일 아이템)
      currentRegion.push(row)
      missStreak++
    } else {
      // 연속 2+ 비매칭 → 테이블 종료
      // 끝에 붙은 비매칭 행 제거
      while (currentRegion.length > 0) {
        const last = currentRegion[currentRegion.length - 1]
        if (countMatchedColumnsRange(last, columns, headerItems) >= MIN_COLS) break
        currentRegion.pop()
      }
      if (currentRegion.length >= MIN_ROWS) {
        regions.push({ rows: [...currentRegion] })
      }
      currentRegion = []
      missStreak = 0
    }
  }

  // 끝에 붙은 비매칭 행 정리
  while (currentRegion.length > 0) {
    const last = currentRegion[currentRegion.length - 1]
    if (countMatchedColumnsRange(last, columns, headerItems) >= MIN_COLS) break
    currentRegion.pop()
  }
  if (currentRegion.length >= MIN_ROWS) {
    regions.push({ rows: currentRegion })
  }

  return regions
}

/** 표 사이 문단 줄 — 한 줄 글이 열 시작점을 둘 이상 가로지른다(여러 줄 칸의 이어진 줄은 제 열 안에 머문다) */
function isProseLine(row: RowGroup, columns: ColCluster[]): boolean {
  const text = row.items.map(item => item.text).join(" ").trim()
  if (text.length < 40) return false
  // 문장 증거 — 머리행 이름 나열(H6 ARC HellaSwag …)은 한 아이템이라도 문단이 아니다
  const words = text.split(/\s+/)
  const sentence = /[.!?:]$|다\.?$/.test(text) || words.filter(word => /^[a-z]/.test(word)).length >= words.length * 0.5
  if (!sentence) return false
  const left = minOf(row.items.map(item => item.x))
  const right = maxOf(row.items.map(item => item.x + item.w))
  return columns.filter(col => col.x > left + COL_CLUSTER_TOL && col.x < right - COL_CLUSTER_TOL).length >= 2
}

/** 낱말 줄 판정 — 아이템 수 하한 · 틈 상한(글자 크기 배수, 고정폭 빈칸 하나 0.5em) · 틈끼리 차 상한 · 붙은 조각으로 볼 틈 */
const WORD_LINE_MIN_ITEMS = 4
const WORD_GAP_MAX_EM = 0.75
const WORD_GAP_SPREAD_EM = 0.05
const WORD_GAP_JOINED_EM = 0.05

/**
 * 낱말마다 아이템으로 찍힌 고정폭 글줄 — HWP 3.x 한컴 PDF 는 고정폭 글꼴 낱말을 하나하나 따로 찍어, 산문 줄의 낱말 시작이 열 x 에
 * 우연히 걸린다(열 허용 30pt). 아이템 넷 이상 사이 틈이 모두 같은 빈칸 하나 폭(붙은 조각 "q"·"ueries." 의 0 틈은 뺌)인 줄은 칸 사이
 * 틈이 없는 글줄이다. 비례 글꼴 표 머리("Saccharometer DI Water Glucose Solution")는 낱말 틈과 열 틈이 달라 걸리지 않는다
 */
function isWordLine(row: RowGroup): boolean {
  if (row.items.length < WORD_LINE_MIN_ITEMS) return false
  const sorted = [...row.items].sort((a, b) => a.x - b.x)
  const fs = sorted[0].fontSize
  const gaps = sorted.slice(1).map((it, i) => it.x - (sorted[i].x + sorted[i].w)).filter(g => g > fs * WORD_GAP_JOINED_EM)
  if (gaps.length < WORD_LINE_MIN_ITEMS - 1) return false
  const lo = minOf(gaps), hi = maxOf(gaps)
  return hi < fs * WORD_GAP_MAX_EM && hi - lo <= fs * WORD_GAP_SPREAD_EM
}

/** 연속된 테이블 행 영역 찾기 */
export function findTableRegions(allRows: RowGroup[], columns: ColCluster[]): { rows: RowGroup[] }[] {
  const regions: { rows: RowGroup[] }[] = []
  let currentRegion: RowGroup[] = []

  for (const row of allRows) {
    const matchedCols = countMatchedColumns(row, columns)
    if (matchedCols >= MIN_COLS && !isWordLine(row)) {
      currentRegion.push(row)
    } else if (row.items.length === 1 && !isProseLine(row, columns)) {
      if (currentRegion.length > 0) {
        currentRegion.push(row)
      }
    } else {
      if (currentRegion.length >= MIN_ROWS) {
        regions.push({ rows: [...currentRegion] })
      }
      currentRegion = []
    }
  }

  if (currentRegion.length >= MIN_ROWS) {
    regions.push({ rows: currentRegion })
  }

  return regions
}

/** 행의 아이템이 몇 개의 열에 매칭되는지 (X좌표 근접) */
function countMatchedColumns(row: RowGroup, columns: ColCluster[]): number {
  const matched = new Set<number>()
  for (const item of row.items) {
    for (let ci = 0; ci < columns.length; ci++) {
      if (Math.abs(item.x - columns[ci].x) <= COL_CLUSTER_TOL * 2) {
        matched.add(ci)
        break
      }
    }
  }
  return matched.size
}

/**
 * 범위 기반 열 매칭 — 헤더 아이템의 x~x+w 범위 내에 있는지 확인.
 * 헤더 열 간 중간점을 경계로 사용하여 넓은 범위 매칭.
 */
function countMatchedColumnsRange(
  row: RowGroup, columns: ColCluster[], headerItems: ClusterItem[],
): number {
  // 열 경계 계산: 헤더 아이템 사이 중간점
  const boundaries: { left: number; right: number }[] = []
  for (let ci = 0; ci < headerItems.length; ci++) {
    const left = ci === 0 ? 0 : (headerItems[ci - 1].x + headerItems[ci - 1].w + headerItems[ci].x) / 2
    const right = ci === headerItems.length - 1
      ? Infinity
      : (headerItems[ci].x + headerItems[ci].w + headerItems[ci + 1].x) / 2
    boundaries.push({ left, right })
  }

  const matched = new Set<number>()
  for (const item of row.items) {
    for (let ci = 0; ci < boundaries.length; ci++) {
      if (item.x >= boundaries[ci].left && item.x < boundaries[ci].right) {
        matched.add(ci)
        break
      }
    }
  }
  return matched.size
}
