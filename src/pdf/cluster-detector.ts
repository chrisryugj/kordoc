/**
 * 클러스터 기반 테이블 감지 — 선이 없는 PDF에서 텍스트 정렬 패턴으로 테이블 구조 추론.
 *
 * Original work: Copyright 2025-2026 Hancom, Inc.
 * Licensed under the Apache License, Version 2.0
 * https://github.com/opendataloader-project/opendataloader-pdf
 *
 * ODL의 ClusterTableConsumer를 kordoc 컨텍스트에 맞게 단순화한 구현.
 * Modifications: TypeScript 재구현, 최소 2열 감지, 한국어 PDF 특화 최적화.
 *
 * 핵심 아이디어:
 * 1. 균등배분(개별 글자) 아이템을 사전 병합하여 노이즈 제거
 * 2. 헤더 행(짧은 라벨 + 넓은 갭) 감지 → 열 앵커로 사용
 * 3. 헤더 없으면 기존 X좌표 클러스터링으로 열 감지
 * 4. 다중행 셀(같은 논리 행이 여러 Y에 걸침) 병합
 *
 * 나눈 모듈: 행·열 판정과 상수는 cluster-rows.ts, 열 배정·IRTable 세우기는 cluster-build.ts
 */

import type { IRTable, IRCell, BoundingBox } from "../types.js"
import { isProseFragmentTable, isProseTable } from "./table-roles.js"
import { startsNewItem, type WrapLexicon } from "./line-wrap.js"
import { maxOf, minOf, pushAll } from "./large-arrays.js"
import { Y_TOL, MIN_ROWS, MIN_COLS, type RowGroup, detectHeaderRow, mergeOverlappingRows, mergeMultiLineRows, groupByBaseline, hasSuspiciousGaps, extractColumnClusters, findTableRegionsByHeader, findTableRegions } from "./cluster-rows.js"
import { buildClusterTable } from "./cluster-build.js"
import { ARROW_HEAD, COLON_HEAD } from "./text-line.js"

/** parser.ts의 NormItem과 동일한 인터페이스 */
export interface ClusterItem {
  text: string
  x: number
  y: number
  w: number
  h: number
  fontSize: number
  fontName: string
  /** pdfjs 공백 아이템이 직전에 있었음 — 단어 경계 힌트 */
  hasSpaceBefore?: boolean
  /** 반올림 전 x·폭 — 공백 글리프 자리의 실제 틈을 잰다(text-line exactGap) */
  fx?: number
  fw?: number
  /** 직전 공백이 pdfjs 가 글자 틈으로 만든 것뿐(글리프 흐름에 공백 글리프 없음, tracked-text markSyntheticSpaces) — 균등배분 run 을 끊지 않는다 */
  syntheticSpace?: boolean
  /** 줄 끝 공백 글리프 (tracked-text markTrailingSpaceGlyphs) — 칸 줄 꺾임이 어절 경계 */
  spaceAfter?: boolean
}

export interface ClusterTableResult {
  table: IRTable
  bbox: BoundingBox
  usedItems: Set<ClusterItem>
}

/**
 * 클러스터 기반 테이블 감지. 선이 없는 PDF의 fallback 경로에서 호출.
 */
export function detectClusterTables(items: ClusterItem[], pageNum: number, rejected?: { prose: number; cutX?: number }, lex?: WrapLexicon): ClusterTableResult[] {
  // 쪽 옆 세로 색인 탭 글자는 표 열 후보가 아니다 — 빠진 글자는 usedItems 밖이라 호출 측이 본문 글로 낸다
  const tab = sideTabGlyphs(items)
  if (tab.size) items = items.filter(i => !tab.has(i))
  if (items.length < MIN_ROWS * MIN_COLS) return []

  // 0. 균등배분 아이템 사전 병합 (개별 글자 → 단어)
  const { merged, originMap } = mergeEvenSpacedClusters(items)

  // 1. Y좌표로 행 그룹핑 + 첨자 행 복원
  // 본문 줄에서 살짝 올라간 각주 마커(*)·덧말은 baseline 그룹핑(Y_TOL)에서 별도 행으로
  // 떨어진다. 이런 조각 행이 표 헤더/열 앵커로 오인되면 본문 문단이 통째로 표에 흡수되므로
  // 수직으로 겹치는 행은 같은 시각적 줄로 병합한다.
  const rows = mergeOverlappingRows(groupByBaseline(merged))
  if (rows.length < MIN_ROWS) {
    const compact = detectCompactStatisticalTables(rows, pageNum)
    for (const table of compact) expandUsedItems(table.usedItems, originMap)
    return compact
  }

  const results: ClusterTableResult[] = []

  // 2. 헤더 행 기반 열 감지 시도
  const headerResult = detectHeaderRow(rows)

  if (headerResult) {
    // 헤더 기반: 헤더 이후 행에서 boundary 기반 열 구조 매칭
    const { columns, headerIdx } = headerResult
    const headerRow = rows[headerIdx]
    const headerItems = [...headerRow.items].sort((a, b) => a.x - b.x)
    const headerAndBelow = rows.slice(headerIdx)
    // 다중행 셀 병합
    const mergedRows = mergeMultiLineRows(headerAndBelow, columns)
    // boundary 기반 region 탐색 (proximity 대신 headerItems 범위 사용)
    const tableRegions = findTableRegionsByHeader(mergedRows, columns, headerItems)
    for (const region of tableRegions) {
      const table = buildClusterTable(region.rows, columns, pageNum, lex)
      if (table) {
        expandUsedItems(table.usedItems, originMap)
        results.push(table)
      }
    }
  }

  if (results.length === 0) {
    // 3. 기존 방식: suspicious gaps + column clustering
    const suspiciousRows = rows.filter(row => hasSuspiciousGaps(row))
    if (suspiciousRows.length >= MIN_ROWS) {
      const columns = extractColumnClusters(suspiciousRows)
      if (columns.length >= MIN_COLS) {
        const tableRegions = findTableRegions(rows, columns)
        for (const found of tableRegions) {
          const region = { ...found, rows: trimCjkProseEdges(found.rows) }
          if (region.rows.length < MIN_ROWS) continue
          // 열은 영역 안 행으로 다시 세운다 — 같은 쪽 다른 표의 열 x 가 섞이면 가짜 사이 열이 생긴다.
          // 영역 열이 더 적을 때만(섞인 열을 걷어낼 때만), 그 표의 몸통 칸 글이 모두 짧고 글꼴 사용자 영역(수식 기호) 문자가 없을 때만 쓴다 — 행이 적은 영역은 기준 수가
          // 낮아 기호 줄·문장 줄에서 가짜 표가 살아난다(수학 시험지·보도자료 본문)
          const own = extractColumnClusters(region.rows.filter(row => hasSuspiciousGaps(row)))
          const ownTable = own.length >= MIN_COLS && own.length < columns.length
            ? buildClusterTable(mergeMultiLineRows(region.rows, own), own, pageNum, lex) : null
          const table = ownTable && ownTable.table.cells.every((row, r) => row.every(cell => (r === 0 || cell.colSpan >= ownTable.table.cols || cell.text.trim().length <= 30) &&
            !/\p{Co}/u.test(cell.text)))
            ? ownTable : buildClusterTable(mergeMultiLineRows(region.rows, columns), columns, pageNum, lex)
          if (table) {
            expandUsedItems(table.usedItems, originMap)
            results.push(table)
          }
        }
      }
    }
  }

  if (results.length === 0) pushAll(results, detectAlignedTwoColumnTables(rows, pageNum))
  if (results.length === 0) pushAll(results, detectSparseTwoColumnTables(rows, pageNum))
  {
    // 다른 표가 찾아진 쪽도 남은 행에서 2행 표를 찾는다 (표 사이 문장 뒤 작은 표)
    const taken = new Set(results.flatMap(r => [...r.usedItems]))
    const rest = results.length === 0 ? rows : rows.filter(row => !row.items.some(i => taken.has(i)))
    for (const table of detectCompactStatisticalTables(rest, pageNum)) {
      expandUsedItems(table.usedItems, originMap)
      results.push(table)
    }
  }

  // 4. 2단 조판 본문 오인 강등 — 걸러진 아이템은 usedItems에서 빠져
  //    XY-Cut(단 분리) 경로로 흘러가 올바른 읽기 순서로 복원된다.
  // 산문 역할의 후보도 표가 아니다 (table-roles.ts). 목차·차트는 호출 측이 그 영역의 글로 바꾼다
  return results.filter(r => {
    const twoColumns = isTwoColumnProse(r)
    const prose = twoColumns || isProseTable(r.table) || gaplessCjkLines(r) || isFootnoteList(r, items) || isNumberedList(r) || isPairedList(r) || isLoneRow(r) ||
      [...r.usedItems].every(it => it.fontName === "ocr") && isProseFragmentTable(r.table)
    if (prose && rejected) rejected.prose++
    // OCR 두 단 본문은 단 경계(군집 상자들 사이 빈 x 띠 가운데 양쪽 글이 고른 가장 넓은 것)를 알린다 — 호출 측이 글 판정으로 못 찾은
    // 단을 가른다. 한쪽 글이 25% 미만인 틈은 문단 번호 열("[0221]" | 본문, 특허 명세서)이라 단이 아니다
    if (twoColumns && rejected && [...r.usedItems].every(it => it.fontName === "ocr")) {
      const used = [...r.usedItems].sort((a, b) => a.x - b.x)
      const total = used.reduce((n, it) => n + it.text.length, 0)
      let reach = used[0].x + used[0].w, chars = used[0].text.length, best = 0
      for (const it of used.slice(1)) {
        const gap = it.x - reach, share = chars / total
        if (gap >= 8 && gap > best && share >= 0.25 && share <= 0.75) { best = gap; rejected.cutX = (it.x + reach) / 2 }
        reach = Math.max(reach, it.x + it.w)
        chars += it.text.length
      }
    }
    return !prose
  })
}

/**
 * 각주 목록 — 쪽 아래 "78) 제19장 … 참조" 줄들은 번호와 글 사이가 벌어져 2열 후보가 된다. 채워진 행이 (하나 빼고) 모두 첫 칸에 각주 번호
 * "N)" 만 들고 번호가 하나씩 차례로 늘고, 그 번호의 절반 이상을 같은 쪽 본문의 작은 글씨 참조("가능성"78))가 가리키면 표가 아니다.
 * 본문 글로 돌려 각주 잇기(본문 "78)" 참조 ↔ 각주 줄)가 받는다(task1725 209쪽: 참조 6pt, 각주 줄 12pt). 참조가 없으면 번호 열 표다
 * ("1) | 사업 방식", #214). 각주 번호와 본문 글자 크기가 같은 문서가 있어 글자 크기로는 구분하지 않는다
 */
function isFootnoteList(r: ClusterTableResult, items: ClusterItem[]): boolean {
  const filled = r.table.cells.map(row => row.filter(cell => cell.text.trim())).filter(row => row.length)
  const marks = filled.map(row => /^(\d{1,3})\)$/.exec(row[0].text.trim())).filter(m => m !== null).map(m => Number(m![1]))
  if (marks.length < 3 || marks.length < filled.length - 1 || !marks.every((v, i) => i === 0 || v === marks[i - 1] + 1)) return false
  const sizes = [...r.usedItems].map(i => i.fontSize).sort((a, b) => a - b)
  const small = sizes[sizes.length >> 1] * 0.85
  const refs = new Set(items.filter(i => !r.usedItems.has(i) && i.fontSize <= small)
    .map(i => /^\(?(\d{1,3})\)?$/.exec(i.text.trim())).filter(m => m !== null).map(m => Number(m![1])))
  return marks.filter(m => refs.has(m)).length * 2 >= marks.length
}

/**
 * 번호 목록 — 머리 행 없이 첫 행부터 "1)" "2)" "3)" … 차례 번호와 글 한 칸뿐이고 그 틈이 목록 들여쓰기(글자 크기 3배 안)면 표가 아니다.
 * 들여쓰기 0.5pt 차이로 목록이 2열 표가 되고 첫 항목이 머리글 자리에 놓였다(#359). 번호 열과 값 열이 멀리 떨어진 것은 표다(#214, 약 10배)
 */
function isNumberedList(r: ClusterTableResult): boolean {
  if (r.table.cols !== 2) return false
  const filled = r.table.cells.filter(row => row.some(cell => cell.text.trim()))
  if (filled.length < 3 || !filled.every((row, i) => row[0].text.trim() === `${i + 1})` && row[1].text.trim())) return false
  const marks = [...r.usedItems].filter(i => /^\d{1,3}\)$/.test(i.text.trim()))
  if (marks.length !== filled.length) return false
  const text = minOf([...r.usedItems].filter(i => !marks.includes(i)).map(i => i.x))
  return text - maxOf(marks.map(i => i.x + i.w)) <= 3 * maxOf(marks.map(i => i.fontSize))
}

/**
 * "이름 : 값"·"앞말 → 뒷말" 목록. 값이 쌍점으로 시작하는 행이 하나라도 있으면 한 줄씩 적은 목록이다(업무계획 "❍ 위탁사업비 집행 : ’26. 2."). 목록 줄
 * 하나가 밑의 담당자 줄이나 위의 상자 띠("2025년 | 2026년")와 묶여 쪽 전체가 21행 표가 되기도 했다. 이름이 길어 값과 가까운 줄은 첫 칸에 통째로
 * 들어 있는데, 표 위아래의 "(단위 : 억원)"·"※ 자료 : …" 도 그런 꼴이라 글머리로 시작하는 줄만 본다.
 * 화살표는 모든 행이 그럴 때만이다(선거 사례집 "● ‘선거관리위원회’ ⇢ ‘선관위’로 표기"). 단축키 표에는 "한 글자 왼쪽으로 | ←" 행이 섞인다
 */
function isPairedList(r: ClusterTableResult): boolean {
  const rows = r.table.cells.map(row => row.map(cell => cell.text.trim()).filter(t => t)).filter(row => row.length)
  return rows.every(([, value]) => value && ARROW_HEAD.test(value)) ||
    rows.some(([name, value]) => value ? COLON_HEAD.test(value) : /\s[:：]\s/.test(name) && startsNewItem("", name) && !/^[※*]/.test(name))
}

/**
 * 두 칸 이상 찬 행이 하나뿐인 후보: 긴 줄 몇 개와 쪽 끝 담당자 줄("기획실 | 기획팀장 | 담당자")이 묶인 것이다.
 * 그 행이 첫 행이면 머리 행이다: 둘째 열이 그림뿐인 표는 아래 행마다 첫 칸만 찬다(ODL 165 "Added cation | Relative Size …")
 */
function isLoneRow(r: ClusterTableResult): boolean {
  const filled = r.table.cells.map(row => row.filter(cell => cell.text.trim()).length).filter(n => n)
  return filled[0] < 2 && filled.filter(n => n > 1).length < 2
}

/**
 * 틈 없는 중·일문 줄로 된 후보 — 중·일문은 낱말 사이 공백이 없고 글자 폭이 고른 격자라 양쪽 맞춤 줄의 아이템 경계가 줄마다 같은 x 에
 * 놓여 열처럼 보였다(LibreOffice 중문 계약서 ①②③ 본문이 4열 표로). 줄 안 아이템 사이 가장 큰 틈(줄머리 부호 뒤 제외)이 글자 크기 절반도
 * 안 되는(칸 틈이 없는) 중·일문 줄이 셋 이상이고 아이템 둘 이상인 줄의 60% 이상이면 산문
 */
function gaplessCjkLines(r: ClusterTableResult): boolean {
  let lines = 0, gapless = 0
  for (const row of groupByBaseline([...r.usedItems].filter(i => i.text.trim()))) {
    if (row.items.length < 2) continue
    lines++
    if (gaplessCjkRow(row.items)) gapless++
  }
  return gapless >= 3 && gapless >= lines * 0.6
}

/** 칸 틈 없는 중·일문 줄 — 아이템 둘 이상, 한자·가나가 절반 이상, 줄머리 부호 뒤를 뺀 가장 큰 틈이 글자 크기 절반 미만 */
function gaplessCjkRow(items: ClusterItem[]): boolean {
  const sorted = [...items].filter(i => i.text.trim()).sort((a, b) => a.x - b.x)
  if (sorted.length < 2) return false
  const text = sorted.map(i => i.text).join("").replace(/\s+/g, "")
  if ([...text].filter(c => CJK_CHAR.test(c)).length < text.length * 0.5) return false
  // 줄머리 항목 부호("①"·"1.") 뒤 들여쓰기 틈은 칸 틈이 아니다. 양쪽이 모두 여섯 자 넘는 글인 틈은 본문 속 기입 빈칸이다
  // ("但出版社在 ____ 日内未履行合同义务" — 기입란 칸 글은 "银 行 名："처럼 짧다)
  const fs = sorted[0].fontSize
  const start = [...sorted[0].text.trim()].length <= 2 ? 2 : 1
  const chars = (from: number, to: number) => sorted.slice(from, to).reduce((n, i) => n + i.text.trim().length, 0)
  for (let k = start; k < sorted.length; k++) {
    if (sorted[k].x - (sorted[k - 1].x + sorted[k - 1].w) < fs * 0.5) continue
    // 틈 앞뒤 글 — 앞쪽 틈·뒤쪽 틈까지
    let p = k - 1, q = k
    while (p > 0 && sorted[p].x - (sorted[p - 1].x + sorted[p - 1].w) < fs * 0.5) p--
    while (q + 1 < sorted.length && sorted[q + 1].x - (sorted[q].x + sorted[q].w) < fs * 0.5) q++
    if (chars(p, k) <= 6 || chars(k, q + 1) <= 6) return false
  }
  return true
}

/** 영역 위아래 끝의 틈 없는 중·일문 본문 줄을 떼어 낸다 — 기입란 2열 표 위 본문 세 줄이 첫 행으로 붙었다(LibreOffice 일문 계약서 은행 기입란) */
function trimCjkProseEdges(rows: RowGroup[]): RowGroup[] {
  // 영역 전체가 틈 없는 본문 줄 위주면 떼지 않는다 — 통째로 산문 판정(gaplessCjkLines)을 받아야 한다. 끝만 떼면 빈칸 밑줄 틈이 있는
  // 남은 본문 몇 줄이 작은 표로 살아났다(중문 계약서 1쪽 "出版社(Publisher) ____ 对本著作物")
  const multi = rows.filter(r => r.items.filter(i => i.text.trim()).length >= 2)
  const gapless = multi.filter(r => gaplessCjkRow(r.items)).length
  if (gapless >= 3 && gapless >= multi.length * 0.6) return rows
  let a = 0, b = rows.length
  while (a < b && gaplessCjkRow(rows[a].items)) a++
  while (b > a && gaplessCjkRow(rows[b - 1].items)) b--
  // 본문 두 줄 이상이 붙었을 때만 — 제목 한 줄만 떼면 빈칸 밑줄 틈이 있는 남은 계약서 문장들이 작은 표로 살아났다(중문 계약서 1쪽)
  return a + rows.length - b >= 2 ? rows.slice(a, b) : rows
}

/** 한자·가나·전각 문장부호 한 글자 (띄어쓰기 없는 중·일문 글) */
const CJK_CHAR = /[\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/

/** 세로 색인 탭 기둥으로 볼 최소 글자 수 */
const SIDE_TAB_MIN = 6
/** 쪽 바깥 띠(쪽 폭 12%) 안에 통째로 든 기둥은 이만큼만 있어도 탭이다 — 절 탭 "정⏎책⏎연⏎구"(편람)는 넉 자 */
const SIDE_TAB_BAND_MIN = 4
const SIDE_TAB_BAND = 0.12

/** 머리 표지 때문에만 기존 바깥 판정을 못 받은 탭 — 원본 표지 뒤 읽기 위치를 보존한다. */
export const SIDE_TAB_CAP_GROUPS = new WeakMap<object, Map<object, Pick<ClusterItem, "x" | "y" | "w" | "fontSize">>>()

/**
 * 쪽 옆 세로 색인 탭 — 책자형 문서는 장·책 이름("응⏎급⏎의⏎료⏎기⏎관…")을 쪽 바깥 좌우 띠에 한 자씩 세로로 찍는다.
 * 여러 쪽 되풀이로 걷는 removeSideTabs(side-tabs.ts)는 표 감지 뒤에 돌고, 한 쪽만 변환(pages)하면 되풀이도 없다. 그 전에
 * 이 글자 기둥이 표의 첫(끝) 열 앵커가 되면 옆 본문 줄("○ (평가체계)"·"- 1차 년도 : 서면평가")이 모두 2열 이상 맞는 행이 되어
 * 본문이 표로 묶이고, 탭 글자가 첫 열 칸("료 기"·"관 평")으로 들어간다.
 * 기둥: 같은 x 의 한 글자 아이템이 SIDE_TAB_MIN 개 이상, 글자 높이 3배 안 간격으로 쌓였고, 쪽의 다른 글이 모두
 * 한쪽(오른쪽 또는 왼쪽)으로 글자 하나 이상 떨어져 있으며, 기둥 글자의 40% 이상이 제 baseline 줄에 혼자 선다(본문 줄 간격과
 * 탭 글자 간격이 어긋난다). 표의 번호 열(1⏎2⏎3…)은 글자마다 같은 줄에 다른 칸이 있어 걸리지 않는다.
 */
export function sideTabGlyphs<T extends Pick<ClusterItem, "text" | "x" | "y" | "w" | "fontSize">>(items: T[], pageWidth?: number): Set<T> {
  const found = new Set<T>()
  const singles = items.filter(i => i.fontSize > 0 && [...i.text.trim()].length === 1)
  const minLen = pageWidth ? SIDE_TAB_BAND_MIN : SIDE_TAB_MIN
  if (singles.length < minLen) return found
  const inBand = (col: T[]) => !!pageWidth && (minOf(col.map(i => i.x)) >= pageWidth * (1 - SIDE_TAB_BAND) ||
    maxOf(col.map(i => i.x + i.w)) <= pageWidth * SIDE_TAB_BAND)
  const long = (col: T[]) => col.length >= SIDE_TAB_MIN || col.length >= SIDE_TAB_BAND_MIN && inBand(col)
  const cols: T[][] = []
  for (const it of [...singles].sort((a, b) => a.x - b.x)) {
    const c = cols.find(col => Math.abs(col[0].x - it.x) <= Math.max(1.5, it.fontSize * 0.25))
    if (c) c.push(it)
    else cols.push([it])
  }
  // 기둥 후보 — 글자 수·글자/숫자 비율·세로 간격만 본다
  const cands: { col: T[]; fs: number }[] = []
  for (const col of cols) {
    if (col.length < 2) continue
    // 책·장 이름은 글자·숫자다 — 글머리 기호 기둥(▷·◦·□, 쪽 맨 왼쪽 목록)은 탭이 아니다
    if (col.filter(g => /[\p{L}\p{N}]/u.test(g.text)).length < col.length * 0.8) continue
    col.sort((a, b) => b.y - a.y)
    const fs = [...col.map(i => i.fontSize)].sort((a, b) => a - b)[col.length >> 1]
    if (col.slice(1).some((it, k) => col[k].y - it.y > fs * 3)) continue
    cands.push({ col, fs })
  }
  // 두 줄로 세운 탭("구급차의 의료장비·" | "구급의약품 및 통신장비") — 바로 붙은 기둥 둘 이상이 높이가 겹치면 한 띠로 본다.
  // 따로 보면 서로가 "쪽의 다른 글"이 되어 바깥 판정(outside)을 둘 다 놓치고, 탭 글자가 클러스터 표의 끝 열("운 태· 행")이 됐다
  const bands: { col: T[]; fs: number; anchored: boolean }[] = []
  for (const c of cands.sort((a, b) => a.col[0].x - b.col[0].x)) {
    const last = bands[bands.length - 1]
    if (last) {
      const lastRight = maxOf(last.col.map(i => i.x + i.w))
      const gap = minOf(c.col.map(i => i.x)) - lastRight
      const lTop = maxOf(last.col.map(i => i.y)), lBot = minOf(last.col.map(i => i.y))
      const cTop = c.col[0].y, cBot = c.col[c.col.length - 1].y
      if (gap <= Math.max(last.fs, c.fs) * 1.5 && Math.min(lTop, cTop) >= Math.max(lBot, cBot)) {
        pushAll(last.col, c.col)
        last.fs = Math.max(last.fs, c.fs)
        last.anchored ||= long(c.col)
        continue
      }
    }
    bands.push({ col: [...c.col], fs: c.fs, anchored: long(c.col) })
  }
  for (const { col, fs, anchored } of bands) {
    // 짧은 형제 기둥만 합쳐 최소 글자 수를 채우지는 않는다 — 긴 탭 기둥이 하나는 있어야 한다
    if (!anchored) continue
    col.sort((a, b) => b.y - a.y)
    const members = new Set(col)
    const top = col[0].y + fs, bottom = col[col.length - 1].y - fs
    const others = items.filter(i => !members.has(i) && i.text.trim() && i.y <= top && i.y >= bottom)
    // 기둥 밖의 본문 글이 높이 안에 있어야 한다 — 표만 있거나 제목이 위에 있는 쪽은 every/alone 이 자명하게 참이 된다
    if (!others.length) continue
    const left = minOf(col.map(i => i.x)), right = maxOf(col.map(i => i.x + i.w))
    // 쪽의 다른 글이 모두 한쪽 바깥에 있어야 한다(높이가 겹치는 글만이 아니라) — 서식 표의 행 번호 열(1⏎2⏎…⏎9, 빈 행)·세로로 쓴
    // 칸 이름·"-" 자리표시 열도 한 글자 기둥이라, 높이 겹침만 보면 표에서 빠져 쪽 앞에 한 글자씩 나왔다(4.18.2 회귀)
    const rest = items.filter(i => !members.has(i) && i.text.trim())
    // 기둥 바로 위 같은 띠의 짧은 머리 표지는 탭의 일부다. 글 흐름에는 그대로 남기되
    // 탭 바깥 본문 판정의 경쟁 열로 세지 않는다 — 큰 제목·멀리 떨어진 라벨은 제외.
    const cap = (i: T) => i.y > top && i.y - top <= fs * 3 && i.w <= fs * 3 &&
      i.fontSize <= fs * 3 && [...i.text.trim()].length <= 3 &&
      Math.abs(i.x + i.w / 2 - (left + right) / 2) <= fs * 0.5
    // 맨 위 글자와 한 기준선에 선 짧은 표지 조각은 탭 머리다 — "제2절" 의 "2" 가 기둥 x 에 들어 "제"·"절" 이 기둥 양옆에 남는다(편람).
    // 머리 줄은 글 흐름에 통째로 둔다 — 쪽마다 "제2절" 한 블록이어야 되풀이 제거(removeSideTabs)가 같은 글로 센다
    const label = (i: T) => Math.abs(i.y - col[0].y) <= Y_TOL && [...i.text.trim()].length <= 3 &&
      i.x + i.w > left - fs && i.x < right + fs
    const heads = rest.filter(label)
    const bodyRest = rest.filter(i => !cap(i) && !label(i))
    const outside = bodyRest.every(i => i.x >= right + fs) || bodyRest.every(i => i.x + i.w <= left - fs)
    if (!outside) continue
    const alone = col.filter(g => !others.some(i => !heads.includes(i) && Math.abs(i.y - g.y) <= Y_TOL)).length
    if (alone < col.length * 0.4) continue
    const legacyRest = rest.filter(i => !label(i))
    const legacyOutside = legacyRest.every(i => i.x >= right + fs) || legacyRest.every(i => i.x + i.w <= left - fs)
    const head = !legacyOutside ? rest.find(cap) : undefined
    for (const g of heads.length ? col.filter(g => Math.abs(g.y - col[0].y) > Y_TOL) : col) {
      found.add(g)
      if (head) {
        const caps = SIDE_TAB_CAP_GROUPS.get(found) ?? new Map()
        caps.set(g, head)
        SIDE_TAB_CAP_GROUPS.set(found, caps)
      }
    }
  }
  return found
}

/** Two-row numeric tables have too few rows for the generic column clusters.
 * Repeated starts across four or more short cells provide the cell graph. */
function detectCompactStatisticalTables(rows: RowGroup[], pageNum: number): ClusterTableResult[] {
  const found: ClusterTableResult[] = []
  // 붙어 있는 조각(한 낱말이 두 아이템으로 갈린 "Glucos|e Solution")은 한 칸 — 원본은 parts 에
  const parts = new Map<ClusterItem, ClusterItem[]>()
  const cellsOf = (row: RowGroup): ClusterItem[] => {
    const out: ClusterItem[] = []
    for (const it of [...row.items].sort((a, b) => a.x - b.x)) {
      const last = out[out.length - 1]
      if (last && it.x - (last.x + last.w) <= Math.max(0.5, it.fontSize * 0.05) && !it.hasSpaceBefore) {
        const joined = { ...last, text: last.text + it.text, w: it.x + it.w - last.x }
        parts.set(joined, [...(parts.get(last) ?? [last]), it])
        out[out.length - 1] = joined
      } else out.push(it)
    }
    return out
  }
  for (let r = 0; r < rows.length - 1; r++) {
    const header = cellsOf(rows[r])
    const values = cellsOf(rows[r + 1])
    if (header.length < 4 || header.length > 12 || values.length !== header.length ||
        (/^\d+[.)]$/.test(header[0].text.trim()) && /^\d+[.)]$/.test(values[0].text.trim())) ||
        header.some(c => !c.text.trim() || c.text.length > 32) ||
        values.some(c => !c.text.trim() || c.text.length > 16) ||
        rows[r].y - rows[r + 1].y > Math.max(25, header[0].fontSize * 3)) continue
    // 값 절반 이상이 수치이거나, 머리행이 값과 다른 한 글꼴이고 칸 왼끝이 모두 맞는 표 (머리 굵게 · 값 보통)
    const numeric = values.filter(c => /\d/.test(c.text) && !/\p{L}/u.test(c.text)).length >= Math.ceil(values.length / 2)
    const styledHeader = header.every(c => c.fontName === header[0].fontName) &&
      values.every(c => c.fontName === values[0].fontName) && header[0].fontName !== values[0].fontName &&
      values.every((c, i) => Math.abs(c.x - header[i].x) <= 2)
    if (!numeric && !styledHeader) continue
    let aligned = true
    for (let c = 0; c < header.length; c++) {
      const gap = c + 1 < header.length ? header[c + 1].x - header[c].x : Infinity
      if (gap < Math.max(4, header[c].fontSize * 0.4) ||
          Math.abs(values[c].x - header[c].x) > Math.max(14, gap * 0.3)) { aligned = false; break }
    }
    if (!aligned) continue
    const all = [...header, ...values]
    const minX = minOf(all.map(c => c.x)), minY = minOf(all.map(c => c.y))
    const maxX = maxOf(all.map(c => c.x + c.w))
    const maxY = maxOf(all.map(c => c.y + (c.h || c.fontSize)))
    found.push({
      table: { rows: 2, cols: header.length, hasHeader: true, cells: [header, values].map(row =>
        row.map(c => ({ text: c.text, colSpan: 1, rowSpan: 1 }))) },
      bbox: { page: pageNum, x: minX, y: minY, width: maxX - minX, height: maxY - minY },
      usedItems: new Set(all.flatMap(c => parts.get(c) ?? [c])),
    })
    r++
  }
  return found
}

/**
 * 줄을 칸 조각으로 — 아이템 둘이면 그대로 두 칸, 셋 이상이면 1.2em 넘는 틈에서만 가른다("1) 사업 방식 | 학부생들의 유대감과 결 MT 를 진행함" 이
 * 아이템 다섯). 조각 글은 아이템 사이 틈이 0.2em 넘거나 공백 힌트가 있으면 띄운다. 가른 줄은 왼쪽 칸이 이름표처럼 짧아야(20자 안) 두 칸이다 —
 * 두 단 본문 줄("ing merged model ‘SFT v3+v4’ retains the high | for GSM8K is 58.83, …")도 단 사이 틈으로 두 조각이 된다(ODL 189)
 */
function twoColumnCells(row: RowGroup): Array<{ x: number; y: number; fontSize: number; text: string }> {
  const items = [...row.items].sort((a, b) => a.x - b.x)
  if (items.length <= 2) return items.map(c => ({ x: c.x, y: c.y, fontSize: c.fontSize, text: c.text }))
  const out: Array<{ x: number; y: number; fontSize: number; text: string; end: number }> = []
  for (const c of items) {
    const last = out.at(-1), gap = last ? c.x - last.end : Infinity
    if (last && gap <= c.fontSize * 1.2) { last.text += (gap > c.fontSize * 0.2 || c.hasSpaceBefore ? " " : "") + c.text; last.end = Math.max(last.end, c.x + c.w) }
    else out.push({ x: c.x, y: c.y, fontSize: c.fontSize, text: c.text, end: c.x + c.w })
  }
  // "❍ 기 간 : 연중"·"- 생계급여\t: 1,716가구" 처럼 띄운 쌍점으로 잇는 줄은 이름표·값 칸이 아니라 한 줄 글이다(균등배분 이름표 틈에서 갈리기도 한다)
  if (out.length === 2 && (out[0].text.length > 20 || out.some(c => /^\s*[:：]|[:：]\s*$|\s[:：]\s/.test(c.text)))) return []
  return out.map(({ end: _end, ...cell }) => cell)
}

/** Recover compact, borderless tables from repeated cell starts, even when
 * the inter-column whitespace is narrower than the generic gap threshold. */
function detectAlignedTwoColumnTables(rows: RowGroup[], pageNum: number): ClusterTableResult[] {
  const found: ClusterTableResult[] = []
  let i = 0
  while (i < rows.length - 2) {
    const first = twoColumnCells(rows[i])
    if (first.length !== 2 || first.some(c => !c.text.trim() || c.text.length > 48) ||
        first[1].x - first[0].x < 45 || first[1].x - first[0].x > 260 ||
        /[.!?]$/.test(first[0].text)) { i++; continue }
    const body: Array<{ rows: RowGroup[]; left: string; right: string[] }> = []
    let j = i
    for (; j < rows.length; j++) {
      const cells = twoColumnCells(rows[j])
      const previous = body.at(-1)
      if (previous && previous.rows.at(-1)!.y - rows[j].y > Math.max(24, first[0].fontSize * 2.8)) break
      // 값 칸이 꺾인 줄 — 오른쪽 열에 맞춰 선 한 조각은 앞 행 값에 잇는다(LibreOffice 테두리 없는 표 "…함께하며 ⏎ 이야기를 나누는 자리를 마련")
      if (previous && cells.length === 1 && Math.abs(cells[0].x - first[1].x) <= 5 && cells[0].text.trim()) {
        previous.rows.push(rows[j]); previous.right.push(cells[0].text); continue
      }
      if (cells.length !== 2 || cells.some(c => !c.text.trim() || c.text.length > 48) ||
          Math.abs(cells[0].x - first[0].x) > 5 || Math.abs(cells[1].x - first[1].x) > 5) break
      body.push({ rows: [rows[j]], left: cells[0].text, right: [cells[1].text] })
    }
    // 값 열 절반 넘게 글자·숫자가 없으면(신구조문 대비표 "------ 제4항----" 줄표) 값 칸이 아니다
    if (body.length < 3 || body.filter(b => !/[\p{L}\p{N}]/u.test(b.right.join(""))).length * 2 >= body.length) { i++; continue }
    const top = rows[i - 1]
    const title = top?.items.length === 1 && Math.abs(top.items[0].x - first[0].x) <= 5 &&
      top.items[0].text.length <= 65 && top.y - first[0].y <= Math.max(24, first[0].fontSize * 2.8)
      ? top : undefined
    const tableRows = [...(title ? [title] : []), ...body.flatMap(b => b.rows)]
    const cells: IRCell[][] = [
      ...(title ? [[{ text: title.items[0].text, colSpan: 2, rowSpan: 1 }, { text: "", colSpan: 1, rowSpan: 1 }]] : []),
      ...body.map(b => [{ text: b.left, colSpan: 1, rowSpan: 1 }, { text: b.right.join(" "), colSpan: 1, rowSpan: 1 }]),
    ]
    const usedItems = new Set(tableRows.flatMap(row => row.items))
    const all = [...usedItems]
    const minX = minOf(all.map(c => c.x)), minY = minOf(all.map(c => c.y))
    const maxX = maxOf(all.map(c => c.x + c.w))
    const maxY = maxOf(all.map(c => c.y + (c.h || c.fontSize)))
    found.push({ table: { rows: cells.length, cols: 2, cells, hasHeader: Boolean(title) },
      bbox: { page: pageNum, x: minX, y: minY, width: maxX - minX, height: maxY - minY }, usedItems })
    i = j
  }
  return found
}

/** A ruled-looking form may omit all vertical strokes and leave its second
 * data column blank. Its two-cell header and repeated short first-column
 * values still establish a real grid. */
function detectSparseTwoColumnTables(rows: RowGroup[], pageNum: number): ClusterTableResult[] {
  const found: ClusterTableResult[] = []
  for (let i = 0; i < rows.length - 3; i++) {
    const header = [...rows[i].items].sort((a, b) => a.x - b.x)
    if (header.length !== 2 || header.some(c => !/[A-Za-z가-힣]/.test(c.text) || c.text.length > 80) ||
        header[1].x - (header[0].x + header[0].w) < 5 ||
        /[.!?]$/.test(header[0].text)) continue
    const data: RowGroup[] = []
    for (let j = i + 1; j < rows.length; j++) {
      const row = rows[j]
      const cell = row.items[0]
      if (row.items.length !== 1 || cell.text.length > 20 || !cell.text.trim() ||
          Math.abs(cell.x - header[0].x) > 4 ||
          rows[j - 1].y - row.y > Math.max(24, cell.fontSize * 2.8)) break
      data.push(row)
    }
    if (data.length < 3) continue
    const tableRows = [rows[i], ...data]
    const cells: IRCell[][] = [header.map(c => ({ text: c.text, colSpan: 1, rowSpan: 1 }))]
    for (const row of data) cells.push([{ text: row.items[0].text, colSpan: 1, rowSpan: 1 }, { text: "", colSpan: 1, rowSpan: 1 }])
    const usedItems = new Set(tableRows.flatMap(row => row.items))
    const all = [...usedItems]
    const minX = minOf(all.map(c => c.x)), minY = minOf(all.map(c => c.y))
    const maxX = maxOf(all.map(c => c.x + c.w))
    const maxY = maxOf(all.map(c => c.y + (c.h || c.fontSize)))
    found.push({ table: { rows: cells.length, cols: 2, cells, hasHeader: true },
      bbox: { page: pageNum, x: minX, y: minY, width: maxX - minX, height: maxY - minY }, usedItems })
    i += data.length
  }
  return found
}

// ─── 2단 조판 본문 판별 ─────────────────────────────────

/**
 * 감지된 "표"가 실은 2단 조판 본문(국회 속기록·고전 관보류)인지 판별.
 *
 * 2단 본문에서는 문단 끝의 짧은 줄 쌍("한 것이올시다." | "다.")이 헤더 조건을
 * 우연히 만족해 페이지 본문 전체가 2열 표로 흡수된다. 진짜 표와 가르는 신호:
 * 양쪽 "열" 모두 긴 문장 조각(라벨 열 부재) + 숫자 희박 + 마커 희박 +
 * 좌우 단 폭 대칭 + 각 단의 오른쪽 끝이 justify로 정렬.
 * (코퍼스 42건 전수 시뮬레이션에서 속기록 4페이지만 발화, 오발화 0 검증)
 */
function isTwoColumnProse(r: ClusterTableResult): boolean {
  const t = r.table
  // OCR 군집은 단 틈 글 판정(findTwoColumnProseCutX) 없이 받는다 — 오른쪽 단에 그림 글("진행방향"·"파장")이 끼면 그 판정이
  // 무너져 두 단 강의 자료가 "왼쪽 글 | 빈칸 | 빈칸 | 오른쪽 글" 표가 됐다. 대신 두 실질 열 평균 15자 이상·6행 이상
  const ocr = [...r.usedItems].every(it => it.fontName === "ocr")
  if (t.rows < (ocr ? 6 : 8)) return false

  // 실질 열: 채움률 30%+ 인 열이 정확히 2개 (유령 열은 무시)
  const dense: number[] = []
  for (let c = 0; c < t.cols; c++) {
    const filled = t.cells.filter(row => row[c]?.text.trim()).length
    if (filled / t.rows >= 0.3) dense.push(c)
  }
  if (dense.length !== 2) return false

  // 두 실질 열 모두 평균 셀 길이가 길어야 함 (진짜 표엔 짧은 라벨/숫자 열 존재)
  for (const c of dense) {
    // OCR 한 글자 셀은 길이 평균에서 뺀다 — 포스터 장식 원을 "0" 으로 읽은 noise 가 단마다 끼어 평균을 깎았다(ODL 141, two-column.ts ocrGlyph 와 같은 noise)
    const lens = t.cells.map(row => row[c]?.text.replace(/\s+/g, "").length ?? 0).filter(n => n > (ocr ? 1 : 0))
    const avg = lens.reduce((s, v) => s + v, 0) / (lens.length || 1)
    if (avg < (ocr ? 15 : 12)) return false
  }

  return ocr || findTwoColumnProseCutX([...r.usedItems]) !== null
}

/**
 * 아이템 집합이 좌우 2단 조판 본문인지 — 줄-투표로 중앙 빈 띠를 찾고
 * 양쪽이 모두 prose(긴 줄 + 숫자·마커 희박 + justify 정렬 + 폭 대칭)인지 검사.
 * 2단 본문이면 단 사이 컷 x좌표를, 아니면 null을 반환.
 * page-blocks에서 레거시 컬럼 감지 가드 + 강제 단 분리에 쓰인다.
 */
export function findTwoColumnProseCutX(items: ClusterItem[]): number | null {
  const lines = groupByBaseline(items)
  if (lines.length < 8) return null

  let minX = Infinity
  let maxX = -Infinity
  for (const i of items) {
    if (i.x < minX) minX = i.x
    if (i.x + i.w > maxX) maxX = i.x + i.w
  }
  // 비유한/과대 span 가드 — 손상 PDF의 오염된 좌표(±Infinity, 1e9 등)가 스캔 루프를
  // 폭주시키는 것 차단 (fuzz: bflip에서 페이지당 수십억 회 반복 실측)
  if (!Number.isFinite(maxX - minX)) return null
  if (maxX - minX < 100) return null

  // 중앙부(30~70%)를 2pt 격자로 스캔: 각 x를 덮는 줄 수가 최소인 지점 = 단 사이 빈 띠.
  // 프로젝션 최대 갭 방식과 달리 전폭 제목 몇 줄이 있어도 빈 띠를 찾는다.
  // 후보 수 상한 400 — 정상 판형(span<2000pt)은 2pt 그대로, 오염 좌표만 성긴 샘플링
  const lo = minX + (maxX - minX) * 0.3
  const hi = minX + (maxX - minX) * 0.7
  const step = Math.max(2, (hi - lo) / 400)
  let cutX = 0
  let bestCover = Infinity
  for (let x = lo; x <= hi; x += step) {
    let cover = 0
    for (const line of lines) {
      if (line.items.some(i => i.x < x && i.x + i.w > x)) cover++
    }
    if (cover < bestCover) { bestCover = cover; cutX = x }
  }
  // 빈 띠를 15% 넘는 줄이 가로지르면 2단 아님
  if (bestCover / lines.length > 0.15) return null

  // 줄 다수(55%+)가 컷 양쪽에 모두 텍스트를 가져야 함 (한쪽 들여쓰기 문서 배제).
  // 55%: 상단 1/3이 전폭 목차인 속기록 1면(57%)까지 포함하는 값 — 코퍼스 전수에서
  // 타 문서 오발화 0 확인
  // 단별 통계는 양쪽에 글이 있는 줄로만 — 한쪽에만 글이 있는 줄(2단 위 목차·제목 띠)이 섞이면 왼 단 양쪽 정렬 비율이
  // 기준 아래로 떨어져 줄 단위로 섞여 읽힌다 (국회 회의록 OCR 실측)
  const left: ClusterItem[] = []
  const right: ClusterItem[] = []
  let twoSide = 0
  for (const line of lines) {
    const L: ClusterItem[] = [], R: ClusterItem[] = []
    for (const i of line.items) {
      if (i.x + i.w <= cutX) L.push(i)
      else if (i.x >= cutX) R.push(i)
    }
    if (L.length && R.length) { twoSide++; pushAll(left, L); pushAll(right, R) }
  }
  if (twoSide / lines.length < 0.55) return null
  if (left.length < 5 || right.length < 5) return null

  // 숫자·기호 위주(예산/통계표) 제외
  const allText = items.map(i => i.text).join("").replace(/\s+/g, "")
  const digits = (allText.match(/[\d,.%△—-]/g) || []).length
  if (allText.length === 0 || digits / allText.length > 0.15) return null

  // 각 단: 줄 텍스트 길이 + 마커 밀도 + 폭 + 오른쪽 끝 justify 비율
  const stats = [left, right].map(side => {
    let sMinX = Infinity
    let sMaxR = -Infinity
    let fsSum = 0
    const rowEnds = new Map<number, number>()
    const rowLens = new Map<number, number>()
    const rowFirst = new Map<number, ClusterItem>()
    for (const i of side) {
      if (i.x < sMinX) sMinX = i.x
      const rgt = i.x + i.w
      if (rgt > sMaxR) sMaxR = rgt
      fsSum += i.fontSize
      const key = Math.round(i.y / 4)
      rowEnds.set(key, Math.max(rowEnds.get(key) ?? -Infinity, rgt))
      rowLens.set(key, (rowLens.get(key) ?? 0) + i.text.replace(/\s+/g, "").length)
      const f = rowFirst.get(key)
      if (!f || i.x < f.x) rowFirst.set(key, i)
    }
    const ends = [...rowEnds.values()].sort((a, b) => a - b)
    const p85 = ends[Math.floor(ends.length * 0.85)] ?? sMaxR
    const fs = fsSum / side.length
    const justified = ends.filter(e => Math.abs(e - p85) <= fs).length / ends.length
    const lens = [...rowLens.values()]
    const avgLen = lens.reduce((s, v) => s + v, 0) / (lens.length || 1)
    const markers = [...rowFirst.values()].filter(i => /^[•▪◦‣∙·\-–—□■◇◆▶※*]/.test(i.text)).length
    return { width: sMaxR - sMinX, justified, avgLen, markerRatio: markers / (rowFirst.size || 1) }
  })

  // 양쪽 모두 긴 문장 줄 (진짜 표엔 짧은 라벨/숫자 열 존재)
  if (stats.some(s => s.avgLen < 12)) return null
  // 불릿/마커 구조(SWOT 4분면·불릿 리스트) 제외
  if (stats.some(s => s.markerRatio > 0.1)) return null
  const widthSym = Math.min(stats[0].width, stats[1].width) / Math.max(stats[0].width, stats[1].width)
  if (widthSym < 0.6) return null
  // 본문 단은 마지막 문단 줄을 제외한 대부분 행이 오른쪽 끝까지 채워진다
  if (Math.min(stats[0].justified, stats[1].justified) < 0.55) return null
  return cutX
}

// ─── 균등배분 사전 병합 ──────────────────────────────────

/** 균등배분(1글자+균일간격) 아이템을 단어 단위로 병합. 원본→병합 매핑도 반환. */
function mergeEvenSpacedClusters(
  items: ClusterItem[],
): { merged: ClusterItem[]; originMap: Map<ClusterItem, ClusterItem[]> } {
  const originMap = new Map<ClusterItem, ClusterItem[]>()
  const rows = groupByBaseline(items)
  const merged: ClusterItem[] = []

  for (const row of rows) {
    const sorted = [...row.items].sort((a, b) => a.x - b.x)
    let i = 0
    while (i < sorted.length) {
      if (/^[가-힣\d]$/.test(sorted[i].text)) {
        let runEnd = i + 1
        while (runEnd < sorted.length && /^[가-힣\d]$/.test(sorted[runEnd].text)) {
          // 명시적 공백 글리프 = 단어 경계 → run 분리 (Type3 글자 분리 배치 오판 방지)
          if (sorted[runEnd].hasSpaceBefore) break
          const gap = sorted[runEnd].x - (sorted[runEnd - 1].x + sorted[runEnd - 1].w)
          const fs = sorted[runEnd].fontSize
          if (gap < fs * 0.1 || gap > fs * 3) break
          runEnd++
        }
        if (runEnd - i >= 3) {
          const gaps: number[] = []
          for (let g = i + 1; g < runEnd; g++) {
            gaps.push(sorted[g].x - (sorted[g - 1].x + sorted[g - 1].w))
          }
          let minG = Infinity, maxG = -Infinity
          for (const g of gaps) { if (g < minG) minG = g; if (g > maxG) maxG = g }
          if (minG > 0 && maxG / minG <= 3) {
            const run = sorted.slice(i, runEnd)
            const text = run.map(r => r.text).join("")
            const first = run[0], last = run[runEnd - i - 1]
            const item: ClusterItem = {
              text, x: first.x, y: first.y,
              w: (last.x + last.w) - first.x, h: first.h,
              fontSize: first.fontSize, fontName: first.fontName,
            }
            originMap.set(item, run)
            merged.push(item)
            i = runEnd
            continue
          }
        }
      }
      merged.push(sorted[i])
      i++
    }
  }
  // 넓게 벌린 균등배분 — 같은 칸 폭에 글자가 적으면 틈이 글자 3배를 넘는다(목차 "총   무   과" 는 위아래 "기획예산실" 과 같은 폭, hampyeong
  // OCR). 다른 행에서 합친 균등배분 낱말과 양끝이 맞고 틈이 고르면(최대/최소 1.3 이하) 합친다
  const spans = [...originMap.keys()].map(m => [m.x, m.x + m.w])
  if (!spans.length) return { merged, originMap }
  const out: ClusterItem[] = []
  for (const row of groupByBaseline(merged)) {
    const sorted = [...row.items].sort((a, b) => a.x - b.x)
    let i = 0
    while (i < sorted.length) {
      let e = i
      while (e < sorted.length && /^[가-힣]$/.test(sorted[e].text) && (e === i || !sorted[e].hasSpaceBefore)) e++
      if (e === i) { out.push(sorted[i++]); continue }
      const run = sorted.slice(i, e), first = run[0], last = run[run.length - 1]
      const gaps = run.slice(1).map((r, k) => r.x - (run[k].x + run[k].w))
      const tol = first.fontSize * 0.5
      if (run.length >= 3 && minOf(gaps) > 0 && maxOf(gaps) <= minOf(gaps) * 1.3 &&
          spans.some(([a, b]) => Math.abs(a - first.x) <= tol && Math.abs(b - (last.x + last.w)) <= tol)) {
        const item: ClusterItem = {
          text: run.map(r => r.text).join(""), x: first.x, y: first.y,
          w: (last.x + last.w) - first.x, h: first.h,
          fontSize: first.fontSize, fontName: first.fontName,
        }
        originMap.set(item, run)
        out.push(item)
      } else pushAll(out, run)
      i = e
    }
  }
  return { merged: out, originMap }
}

/** 병합된 ClusterItem의 usedItems를 원본 아이템으로 확장 */
function expandUsedItems(usedItems: Set<ClusterItem>, originMap: Map<ClusterItem, ClusterItem[]>): void {
  const toAdd: ClusterItem[] = []
  for (const item of usedItems) {
    const origins = originMap.get(item)
    if (origins) for (const o of origins) toAdd.push(o)
  }
  for (const a of toAdd) usedItems.add(a)
}

// ─── 헤더 행 기반 열 감지 ───────────────────────────────
