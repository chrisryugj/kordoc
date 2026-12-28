/**
 * XY-Cut++ 읽기 순서 알고리즘 (arXiv:2504.10258)
 *
 * OpenDataLoader PDF의 XYCutPlusPlusSorter를 TypeScript로 포팅.
 * Original work: Copyright 2025-2026 Hancom Inc. (Apache-2.0)
 * https://github.com/opendataloader-project/opendataloader-pdf
 *
 * 기존 XY-Cut 대비 개선 3종:
 *  ① cross-layout 전폭 요소(제목 등) 마스크 후 Y 위치로 재삽입
 *  ② 좁은 요소(쪽번호류) 아웃라이어 필터 후 수직 컷 재시도
 *  ③ 양방향(수평/수직) 컷을 모두 계산해 더 큰 갭 선택 + 최소 갭 5pt
 */

import { ARROW_HEAD, COLON_HEAD, groupByY, mergeLineSimple, dominantStyle, lineSizes, computeBBox, type NormItem } from "./text-line.js"
import { bodyLineJoins, startsNewItem, type WrapLexicon } from "./line-wrap.js"
import { maxOf, minOf } from "./large-arrays.js"
import { detectColumnGutter, type ColRect } from "./two-column.js"

/** 재귀 깊이 제한 — 수천 아이템의 pathological 레이아웃에서 스택 오버플로 방지 */
const MAX_XYCUT_DEPTH = 50
/** 분할 최소 갭 (pt) — 미세 갭(1px급) 분할 방지 (ODL MIN_GAP_THRESHOLD) */
const XYCUT_MIN_GAP = 5
/** cross-layout 판정: 최대폭 대비 비율 (ODL beta) — ODL 기본값 2.0 (사실상 비활성) */
const CROSS_LAYOUT_BETA = 2.0
/** cross-layout 판정: 수평 겹침 비율 최소값 */
const CROSS_OVERLAP_RATIO = 0.1
/** cross-layout 판정: 최소 겹침 요소 수 */
const CROSS_MIN_OVERLAPS = 2
/** cross-layout 마스크 상한 — 전체의 20% 초과 마스크 시 비활성 (단일 컬럼 문서 보호) */
const CROSS_MAX_MASK_RATIO = 0.2
/** 좁은 요소 아웃라이어 필터: 영역 폭 대비 비율 (쪽번호·각주 마커) */
const NARROW_ELEMENT_WIDTH_RATIO = 0.1

/** 산문 두 단 사이 거터 최소 폭 (pt) — 양쪽 정렬 두 단은 줄 끝 공백 폭을 빼면 8pt 안팎까지 좁다(낱말 사이는 3pt 안팎) */
const PROSE_GUTTER_MIN_GAP = 6

interface CutInfo {
  position: number
  gap: number
}

interface WrapBand { top: number; bottom: number; sources: { item: NormItem; state: NormItem }[] }

/** Geometrically confirmed wrap boundaries in the parent reading region. Keys are
 * original items in a leaf; row grouping retains their identity. Metadata expires
 * with the items and never enters the public IR. */
export const XY_WRAP_BANDS = new WeakMap<NormItem, WrapBand[]>()
const XY_WRAP_ITEMS = new WeakMap<NormItem, NormItem[]>()
const leaf = (items: NormItem[], wrapped: WrapBand[]): NormItem[][] => {
  wrapped = validWrapBands(items, wrapped)
  const source = wrapped.length ? [...items] : []
  for (const item of items) {
    if (wrapped.length) { XY_WRAP_BANDS.set(item, wrapped); XY_WRAP_ITEMS.set(item, source) }
    else { XY_WRAP_BANDS.delete(item); XY_WRAP_ITEMS.delete(item) }
  }
  return [items]
}

/** 하위 무리를 다시 자를 때 물려줄 단(세로) 절단 최소 틈 — 벡터 차트 바로 밑의 짧은 띠(네 줄 이하: 축 이름·범례·출처)만 쪽 문턱을 받는다.
 *  띠 높이로 다시 잰 문턱(최소 15pt)은 범례 항목 사이 18pt 틈을 단 경계로 갈랐다(ODL 077). 차트 밑이 아닌 무리는 종전대로 제 높이로 잰다 —
 *  서명란·숫자 행·한 줄 제목은 15~22pt 틈에서 갈라야 글 벤치가 맞고, 줄 많은 무리는 그 문턱으로 좁은 단을 가른다. 가로 절단은 늘 무리 문턱
 *  (쌓인 짧은 줄이 한 줄로 붙었다, 중문 계약서) */
export function chartBandGap(group: NormItem[], gap: number, charts: { x1: number; x2: number; y1: number }[]): number {
  if (charts.length === 0 || groupByY([...group].sort((a, b) => b.y - a.y || a.x - b.x)).length > 4) return 0
  const x1 = minOf(group.map(i => i.x)), x2 = maxOf(group.map(i => i.x + i.w))
  const top = maxOf(group.map(i => i.y + i.fontSize)), em = maxOf(group.map(i => i.fontSize))
  return charts.some(c => x1 >= c.x1 - 2 && x2 <= c.x2 + 2 && top <= c.y1 + 2 && c.y1 - top <= 2 * em) ? gap : 0
}

/** lex — 쪽 줄 흐름 줄 간격 근거. 줄 둘뿐인 영역의 꺾인 줄 보호가 넓은 줄 간격 본문(255% 중문 계약서)을 문단 경계로 보지 않게 */
export function xyCutOrder(items: NormItem[], gapThreshold: number, depth = 0, wrapped?: WrapBand[], columnGap = 0, lex?: WrapLexicon): NormItem[][] {
  if (items.length === 0) return []
  const newRegion = wrapped === undefined
  wrapped ??= inheritedWrapBands(items)
  // 두 조각도 멀리(절단 문턱의 3배 넘게) 떨어졌으면 가른다 — 제목과 쪽 아래 한 줄만 남은 무리가 한 잎이 되어, 그 사이 표들보다 먼저
  // 읽혔다(처방전 서식, 틈 343pt). 문턱 언저리 틈은 표 칸 무리 안의 위아래 칸 글이라 그대로 둔다(허가신청서 서식 칸이 다시 묶였다).
  // 꺾인 두 줄 문단 보호(wrapped)는 그대로
  const farGap = Math.max(XYCUT_MIN_GAP, gapThreshold) * 3
  if (items.length === 2 && depth < MAX_XYCUT_DEPTH) {
    const sortedY = [...items].sort((a, b) => b.y - a.y)
    if (findHorizontalCut(sortedY, wrapped).gap >= farGap) {
      if (newRegion) wrapped = wrappedLineBands(items, wrapped, lex)
      const cut = findHorizontalCut(sortedY, wrapped)
      if (cut.gap >= farGap) return [...leaf([sortedY[0]], wrapped), ...leaf([sortedY[1]], wrapped)]
    }
  }
  if (items.length <= 2 || depth >= MAX_XYCUT_DEPTH) return leaf(items, wrapped)

  // Phase 1 (최상위에서만): cross-layout 전폭 요소 마스크
  if (depth === 0 && items.length >= 3) {
    const cross = identifyCrossLayoutItems(items)
    if (cross.size > 0 && cross.size <= items.length * CROSS_MAX_MASK_RATIO) {
      const rest = items.filter(i => !cross.has(i))
      if (rest.length > 0) {
        const groups = xyCutOrder(rest, gapThreshold, 1, undefined, columnGap, lex)
        return mergeCrossLayoutGroups(groups, [...cross])
      }
    }
  }

  // Phase 3: 양방향 컷 계산 → 더 큰 갭 선택 (기존: Y 무조건 우선 → 2단 인터리브)
  const minGap = Math.max(XYCUT_MIN_GAP, gapThreshold)
  const sortedY = [...items].sort((a, b) => b.y - a.y)
  let hCut = findHorizontalCut(sortedY, wrapped)
  // Text assembly cannot affect a horizontal cut below its minimum gap.
  // Reuse the sorted projection when a fresh region needs wrap protection.
  if (newRegion && hCut.gap >= minGap) {
    wrapped = wrappedLineBands(items, wrapped, lex)
    hCut = findHorizontalCut(sortedY, wrapped)
  }
  // 단(세로) 절단만 물려받은 최소 틈을 쓴다 — 가로 절단(쌓인 줄 사이)은 이 무리 문턱 그대로 (shortBandGap)
  const vMinGap = Math.max(minGap, columnGap)
  const vCut = findVerticalCutWithOutlierFilter(items, vMinGap)

  const hValid = hCut.gap >= minGap
  const vValid = (vCut.gap >= vMinGap || (vCut.gap >= PROSE_GUTTER_MIN_GAP && isProseGutter(items, vCut.position))) &&
    !splitsSpacedLabel(items, vCut.position) && !splitsLoneRowTail(items, vCut.position) && !splitsEmptyFieldRows(items, vCut.position) && !splitsMarkerColumn(items, vCut.position) &&
    !pairedRows(items.filter(i => i.x + i.w / 2 < vCut.position), items.filter(i => i.x + i.w / 2 >= vCut.position))

  // 축 선택: 기본 Y 우선 (한국 공문서는 단일 컬럼 위주 — 코퍼스 검증 결과 Y 우선이 안정적).
  // 단, 수직 갭이 수평 갭보다 명백히 크면(1.5×) 컬럼 분리로 보고 X 우선
  // → 2단 레이아웃에서 문단 간 수평 갭이 단 사이 수직 갭보다 먼저 잡혀 행 단위로
  //   인터리브되는 문제 방지 (XY-Cut++ 양방향 컷의 보수적 적용)
  let useHorizontal: boolean
  if (hValid && vValid) useHorizontal = (vCut.gap <= hCut.gap * 1.5 || staggeredSides(items, vCut.position)) &&
    !gapInsideLongerColumn(items, hCut.position, hCut.gap, vCut.position)
  else if (hValid) useHorizontal = true
  else if (vValid) useHorizontal = false
  else return splitEdgeSpannedColumns(items, gapThreshold, depth, lex) ?? leaf(items, wrapped) // 분할 불가 → 리프 노드
  // 양끝에 벌려 쓴 머리 줄은 그 줄 아래에서 먼저 가른다 (splitsHeadRow)
  if (!useHorizontal && hValid && splitsHeadRow(items, hCut.position, vCut.position)) useHorizontal = true

  if (useHorizontal) {
    const upper = items.filter(i => i.y > hCut.position)
    const lower = items.filter(i => i.y <= hCut.position)
    if (upper.length > 0 && lower.length > 0 && upper.length < items.length) {
      return [...xyCutOrder(upper, gapThreshold, depth + 1, wrapped, columnGap, lex), ...xyCutOrder(lower, gapThreshold, depth + 1, wrapped, columnGap, lex)]
    }
  } else {
    const beyond = (i: NormItem) => i.x + i.w / 2 >= vCut.position
    const rows = listRows(items.filter(i => !beyond(i)), items.filter(beyond))
    const left = items.filter(i => !beyond(i) || rows.has(i))
    const right = items.filter(i => beyond(i) && !rows.has(i))
    if (left.length > 0 && right.length > 0 && left.length < items.length) {
      // 값을 빼고 남은 오른쪽 글이 목록 위의 띠에만 있으면(업무계획 위쪽의 "2025년 · 2026년" 상자) 단이 아니다: 띠를 먼저 읽고 목록을 읽는다
      const floor = minOf(right.map(i => i.y))
      const band = left.filter(i => i.y + (i.h || i.fontSize) > floor)
      if (rows.size && band.length && !groupByY([...band].sort((a, b) => b.y - a.y)).some(l => startsNewItem("", mergeLineSimple(l)))) {
        return [[...band, ...right], left.filter(i => !band.includes(i))].flatMap(part => xyCutOrder(part, gapThreshold, depth + 1, undefined, columnGap, lex))
      }
      // 오른쪽 글이 모두 왼쪽 글보다 위에 있으면 나란한 두 단이 아니라 위아래로 쌓인 글이다. 왼쪽을 먼저 읽으면 가운데 제목이 그 왼끝에 닿지 않는
      // 짧은 본문 줄 뒤로 갔다("12월 25일 휴관 / 1월 1일 휴관 / 휴관 안내", 선박 코드 "17.1 일반 / 제17장 …"). 가르는 자리는 그대로 두고 순서만 바꾼다
      const sides = minOf(right.map(i => i.y)) >= maxOf(left.map(i => i.y + (i.h || i.fontSize))) - 1 ? [right, left] : [left, right]
      return sides.flatMap(side => xyCutOrder(side, gapThreshold, depth + 1, undefined, columnGap, lex))
    }
  }

  return leaf(items, wrapped)
}

/**
 * 균등배분 이름표("가. 일       시: …")의 글자 사이 빈틈 — 양쪽이 걸친 줄마다 컷 바로 옆이 홀로 선 한글 한 글자씩이면
 * 단 경계가 아니라 한 낱말 안이다(issue1948). 두 단 본문은 컷 옆이 낱말·문장 조각이다.
 */
function splitsSpacedLabel(items: NormItem[], cutX: number): boolean {
  const lone = (i: NormItem) => /^[가-힣]$/.test(i.text.trim())
  const sameRow = (a: NormItem, b: NormItem) => Math.min(a.y, b.y) > Math.max(a.y - a.h, b.y - b.h)
  const left = items.filter(i => i.x + i.w / 2 < cutX)
  const right = items.filter(i => i.x + i.w / 2 >= cutX)
  let spaced = 0
  for (const r of right) {
    if (right.some(o => o !== r && o.x < r.x && sameRow(o, r))) continue
    const row = left.filter(l => sameRow(l, r))
    if (row.length === 0) continue
    const l = row.reduce((a, b) => (b.x + b.w > a.x + a.w ? b : a))
    if (!lone(l) || !lone(r)) return false
    spaced++
  }
  return spaced > 0
}

/**
 * 세로 컷 양쪽이 같은 줄을 한 번도 나누지 않고 위아래로 번갈아(좌·우·좌·우) 놓이면 두 단이 아니라
 * 한 단 안의 들쭉날쭉한 줄이다 — 제목 줄마다 아래 오른쪽 끝에 붙인 "(단위 : …)" 줄(hwpx-02).
 * 두 단 본문은 양쪽 줄이 같은 높이에 나란히 놓인다.
 */
/**
 * 가로 틈이 긴 단 안에 있다 — 한 단이 일찍 끝나고 다른 단이 그 틈 아래로 이어지면(틈 아래 글이 모두 긴 단 쪽) 가로로 먼저 자르면
 * 긴 단 끝이 짧은 단 뒤로 밀린다. 짧은 단 끝이 긴 단 끝보다 틈 하나(그리고 줄 셋) 넘게 위일 때만 — 두 단이 비슷한 높이에서 끝나면
 * 그 아래 틈은 절 경계라 종전대로 가로 먼저
 */
function gapInsideLongerColumn(items: NormItem[], cutY: number, gap: number, cutX: number): boolean {
  const lower = items.filter(i => i.y <= cutY)
  const side = (i: NormItem) => i.x + i.w / 2 < cutX
  if (!lower.length || lower.some(i => i.x < cutX && i.x + i.w > cutX)) return false
  const longLeft = side(lower[0])
  if (lower.some(i => side(i) !== longLeft)) return false
  const upper = items.filter(i => i.y > cutY)
  const long = upper.filter(i => side(i) === longLeft), short = upper.filter(i => side(i) !== longLeft)
  if (!long.length || !short.length) return false
  // 두 쪽 다 글 단이어야 한다 — 글줄 셋 이상, 짧은 쪽 가장 넓은 줄이 긴 쪽의 절반 이상. 쪽 여백의 세로 띠 글자(낱글자 무리)·
  // 빈칸 밑줄로 갈린 한 줄("______部以上は…")·오른쪽에 놓인 제목 한 줄은 단이 아니다
  const lines = (xs: NormItem[]) => new Set(xs.map(i => Math.round(i.y / 2))).size
  if (lines(short) < 3 || lines(long) < 3) return false
  if (maxOf(short.map(i => i.w)) < maxOf(long.map(i => i.w)) * 0.5) return false
  const fs = long.reduce((a, i) => a + i.fontSize, 0) / long.length
  const bottom = (xs: NormItem[]) => minOf(xs.map(i => i.y))
  return bottom(short) - bottom(long) > Math.max(gap, 3 * fs)
}

/**
 * 번호 열 — 컷 왼쪽이 차례로 느는 번호("1)" "2)" "3)" …)뿐이고 번호마다 같은 줄 오른쪽에 글이 있으면 단이 아니라 줄머리 번호다.
 * 가르면 번호가 모두 먼저 나오고 설명이 뒤에 몰려 어느 번호의 설명인지 알 수 없었다(#359)
 */
function splitsMarkerColumn(items: NormItem[], cutX: number): boolean {
  let left = items.filter(i => i.x + i.w / 2 < cutX && i.text.trim()).sort((a, b) => b.y - a.y)
  const right = items.filter(i => i.x + i.w / 2 >= cutX && i.text.trim())
  // 번호 열 위의 두 열 머리글 한 줄("ID" · "Description")은 번호가 아니어도 번호 열에 든다(#407)
  if (left.length > 2 && !MARKER_ITEM.test(left[0]!.text.trim()) && markerColumnHead(left[0]!, left.slice(1), right)) left = left.slice(1)
  // 위쪽 줄부터 가로로 떼어 가며 되부르므로 남은 두 줄에서도 같은 판정이 나와야 한다
  if (left.length < 2) return false
  let prev = 0
  for (const l of left) {
    const m = MARKER_ITEM.exec(l.text.trim())
    if (!m || prev && Number(m[1] ?? m[2]) !== prev + 1 || !right.some(r => Math.abs(r.y - l.y) <= l.fontSize * 0.5)) return false
    prev = Number(m[1] ?? m[2])
  }
  return true
}

const MARKER_ITEM = /^(?:(\d{1,3})\)|\[(\d{4})\])$/

/**
 * 짝지은 줄. 양쪽에 글이 있는 줄마다 오른쪽 글이 화살표나 쌍점으로 시작하면 두 단이 아니라 "앞말 → 뒷말"·"이름 : 값" 한 줄씩이다. 나누면 앞말이
 * 모두 먼저 나오고 뒷말이 뒤에 몰렸다(선거 사례집 일러두기 "‘「공직선거법」’ ⇢ ‘선거법’ 또는 ‘법’으로 표기" 다섯 줄, 업무계획 "○ 노후장비 교체	: ’26. 5.∼12."
 * 의 날짜 수천 줄). 왼쪽이 빈 줄은 뒷말이 넘어간 줄이다
 */
export function pairedRows(left: NormItem[], right: NormItem[]): boolean {
  const shared = groupByY([...right].sort((a, b) => b.y - a.y))
    .filter(row => left.some(l => Math.abs(l.y - row[0].y) <= l.fontSize * 0.5))
    .map(row => mergeLineSimple(row))
  return shared.length > 0 && shared.every(text => ARROW_HEAD.test(text) || COLON_HEAD.test(text))
}

/**
 * 두 단으로 나누더라도 왼쪽에 한 줄로 둘 목록 줄의 조각들. 글머리로 시작하는 왼쪽 줄과 같은 높이에서 쌍점으로 시작하는 오른쪽 줄. 목록 옆에 그림 설명이나
 * 인포그래픽이 있는 쪽에서 날짜만 오른쪽 단으로 갔다(업무계획 "- 공사 추진	: ’26. 4.∼7." 옆의 사진). 글머리 없는 왼쪽 글은 값의 이름인지 알 수 없어 그대로
 * 둔다(막대그래프 축 이름 옆 범례 ": Recall@10", ODL 183)
 */
export function listRows(left: NormItem[], right: NormItem[]): Set<NormItem> {
  const names = groupByY([...left].sort((a, b) => b.y - a.y))
  const rows = groupByY([...right].sort((a, b) => b.y - a.y)).flatMap(row => {
    const name = names.find(l => Math.abs(l[0].y - row[0].y) <= l[0].fontSize * 0.5)
    return name && startsNewItem("", mergeLineSimple(name)) ? [{ row, name, x: minOf(row.map(i => i.x)) }] : []
  })
  // 쌍점으로 시작하는 값과 같은 자리에서 시작하면 쌍점 앞에 부호 값이 있어도("(0x01) : 버전 존재") 그 목록의 값이다. 폭이 두 글자를 넘는데 쌍점뿐인
  // 조각은 빼고 본다. OCR 이 오른쪽 단의 보기 두 줄을 쌍점 한 글자로 읽으면 왼쪽 단의 보기가 모두 오른쪽 단 줄과 합쳐졌다(수능 국어)
  const misread = (i: NormItem) => /^\s*[:：]\s*$/.test(i.text) && i.w > 2 * i.fontSize
  const xs = rows.filter(r => COLON_HEAD.test(mergeLineSimple(r.row)) && !r.row.some(misread)).map(r => r.x)
  return new Set(rows.filter(r => xs.some(x => Math.abs(x - r.x) <= 2)).flatMap(r => [...r.name, ...r.row]))
}

/**
 * 쪽의 두 단 사이. 목록 줄은 단의 줄로 치지 않는다. 값 열(": ’26. 1.∼ 3.")과 쪽 위의 상자 글, 표 위 단위 줄이 더해져 단으로 보이면
 * 그 사이를 지나는 줄("○ 사 업 비 : 783백만 원(국비 …, 도비 …)")이 셋으로 나뉘었다(업무계획). boxes 는 글이 아닌 상자·표의 자리
 */
export function columnGutter(items: NormItem[], boxes: ColRect[] = []): number | null {
  const rects: ColRect[] = items.map(i => ({ x: i.x, y: i.y, w: i.w, h: i.h > 0 ? i.h : i.fontSize }))
  const gutter = detectColumnGutter([...rects, ...boxes])
  if (gutter === null) return null
  const rows = listRows(items.filter(i => i.x < gutter), items.filter(i => i.x >= gutter))
  if (!rows.size) return gutter
  return detectColumnGutter([...rects.filter((_, k) => !rows.has(items[k])), ...boxes]) === null ? null : gutter
}

/**
 * 번호 열 머리글 — 번호 바로 위 줄(줄 간격 두 배 안)에 왼쪽·오른쪽 머리글이 나란히 놓이고, 왼쪽 머리글 왼끝이 번호 열 왼끝에,
 * 오른쪽 머리글 왼끝이 번호마다 같은 줄 설명의 왼끝에 맞는다(글자 크기 안). 왼끝이 어긋나면 나란한 두 단의 첫 줄일 수 있어 그대로 가른다
 */
function markerColumnHead(head: NormItem, rows: NormItem[], right: NormItem[]): boolean {
  const em = head.fontSize
  const rowStart = (l: NormItem) => {
    const row = right.filter(r => Math.abs(r.y - l.y) <= l.fontSize * 0.5)
    return row.length ? minOf(row.map(r => r.x)) : NaN
  }
  const headRight = rowStart(head)
  if (!Number.isFinite(headRight) || Math.abs(head.x - minOf(rows.map(l => l.x))) > em) return false
  if (head.y - rows[0]!.y > 2 * (rows[0]!.y - rows[1]!.y)) return false
  return rows.every(l => Math.abs(rowStart(l) - headRight) <= em)
}

/**
 * 양끝에 벌려 쓴 머리 줄 — 맨 윗줄이 세로 컷 양쪽에 걸쳐 있고 한쪽에는 그 줄 조각뿐이면 두 단이 아니라 왼쪽 끝·오른쪽 끝에 나눠 쓴 한 줄이다.
 * 세로로 먼저 자르면 오른쪽 끝 조각이 왼쪽 아래 글 뒤로 밀렸다(기관 이름 … 과목 번호 한 줄 아래 가운데 제목: "기관 / 제목 / 과목 번호").
 * 가장 큰 가로 틈이 바로 그 윗줄 아래일 때만 — 문단 첫 줄(틈이 줄 간격)이나 아래쪽 절 경계에서는 종전대로 세로 먼저
 */
function splitsHeadRow(items: NormItem[], cutY: number, cutX: number): boolean {
  const rows = groupByY([...items].sort((a, b) => b.y - a.y || a.x - b.x))
  if (rows.length < 2) return false
  const left = (i: NormItem) => i.x + i.w / 2 < cutX
  const head = rows[0], rest = rows.slice(1).flat()
  if (head.some(i => i.y <= cutY) || rest.some(i => i.y > cutY)) return false
  return head.some(left) && !head.every(left) && (rest.every(left) || !rest.some(left))
}

function staggeredSides(items: NormItem[], cutX: number): boolean {
  const left = items.filter(i => i.x + i.w / 2 < cutX)
  const right = items.filter(i => i.x + i.w / 2 >= cutX)
  if (left.length * right.length > 200_000) return false
  const shareRow = (a: NormItem, b: NormItem) => Math.min(a.y, b.y) > Math.max(a.y - a.h, b.y - b.h)
  if (left.some(a => right.some(b => shareRow(a, b)))) return false
  const sides = [...items].sort((a, b) => b.y - a.y).map(i => i.x + i.w / 2 < cutX)
  let switches = 0
  for (let k = 1; k < sides.length; k++) if (sides[k] !== sides[k - 1]) switches++
  return switches >= 3
}

/**
 * cross-layout 요소 식별: 폭 ≥ beta×최대폭 + 다른 요소 2개 이상과 수평 겹침.
 * 전폭 제목/헤더가 컬럼 분할을 가로막는 것을 방지.
 */
function identifyCrossLayoutItems(items: NormItem[]): Set<NormItem> {
  const cross = new Set<NormItem>()
  if (items.length < 3) return cross

  let maxWidth = 0
  for (const i of items) { if (i.w > maxWidth) maxWidth = i.w }
  const threshold = CROSS_LAYOUT_BETA * maxWidth

  for (const item of items) {
    if (item.w < threshold) continue
    let overlaps = 0
    for (const other of items) {
      if (other === item) continue
      const left = Math.max(item.x, other.x)
      const right = Math.min(item.x + item.w, other.x + other.w)
      const overlapW = right - left
      if (overlapW <= 0) continue
      const smaller = Math.min(item.w, other.w)
      if (smaller > 0 && overlapW / smaller >= CROSS_OVERLAP_RATIO) {
        overlaps++
        if (overlaps >= CROSS_MIN_OVERLAPS) break
      }
    }
    if (overlaps >= CROSS_MIN_OVERLAPS) cross.add(item)
  }
  return cross
}

/** cross-layout 요소를 Y 위치 기준으로 그룹 시퀀스에 재삽입 (각자 단독 그룹) */
function mergeCrossLayoutGroups(groups: NormItem[][], cross: NormItem[]): NormItem[][] {
  if (cross.length === 0) return groups
  const sortedCross = [...cross].sort((a, b) => (b.y + b.h) - (a.y + a.h) || a.x - b.x)
  const groupTop = (g: NormItem[]) => {
    let top = -Infinity
    for (const i of g) { const t = i.y + i.h; if (t > top) top = t }
    return top
  }

  const result: NormItem[][] = []
  let gi = 0, ci = 0
  while (gi < groups.length || ci < sortedCross.length) {
    if (ci >= sortedCross.length) { result.push(groups[gi++]); continue }
    if (gi >= groups.length) { result.push([sortedCross[ci++]]); continue }
    const crossTop = sortedCross[ci].y + sortedCross[ci].h
    if (crossTop >= groupTop(groups[gi])) result.push([sortedCross[ci++]])
    else result.push(groups[gi++])
  }
  return result
}

/** Keep parent proof only while both original rows survive unchanged in this leaf. */
function validWrapBands(items: NormItem[], bands: WrapBand[]): WrapBand[] {
  if (!bands.length) return []
  const present = new Set(items)
  return bands.filter(b => b.sources.every(({ item: a, state: s }) => present.has(a) &&
    a.text === s.text && a.x === s.x && a.y === s.y && a.w === s.w && a.h === s.h &&
    a.fontSize === s.fontSize && a.fontName === s.fontName && a.isHidden === s.isHidden &&
    a.hasSpaceBefore === s.hasSpaceBefore && a.syntheticSpace === s.syntheticSpace &&
    a.strike === s.strike && a.underline === s.underline && a.seq === s.seq && a.rotated === s.rotated))
}

/** A second extraction pass may reuse only the same unchanged reading leaf. */
function inheritedWrapBands(items: NormItem[]): WrapBand[] {
  const source = XY_WRAP_ITEMS.get(items[0])
  const present = source?.length === items.length ? new Set(items) : null
  const sameLeaf = present && source!.every(item => present.has(item))
  return sameLeaf ? validWrapBands(items, XY_WRAP_BANDS.get(items[0]) ?? []) : []
}

/** Two completed records with a shared page-number column are independent rows.
 * tab-leaders keeps the leader's geometry as a whitespace item. Require a separate
 * numeric run and a wide label-to-number gap; a bare number at a prose end is not proof. */
export function tocRecordBoundaries(rows: NormItem[][]): Set<number> {
  const out = new Set<number>()
  if (rows.length < 2) return out
  const records = rows.map((row, index) => {
    const visible = row.filter(i => i.text.trim()).sort((a, b) => a.x - b.x)
    let start = visible.length - 1
    if (start < 1 || !/^\d+$/.test(visible[start].text.trim())) return null
    for (; start > 0; start--) {
      const a = visible[start - 1], b = visible[start]
      if (!/^\d+$/.test(a.text.trim()) || b.x - (a.x + a.w) > 0.5 * b.fontSize) break
    }
    const nums = visible.slice(start), label = visible.slice(0, start).filter(i => !/^[·.⋯…]{4,}$/.test(i.text.trim()))
    const fs = nums[0].fontSize
    if (!/^\d{1,4}$/.test(nums.map(i => i.text.trim()).join("")) || fs <= 0 ||
        !label.some(i => /[\p{L}]/u.test(i.text)) ||
        nums[0].x - maxOf(label.map(i => i.x + i.w)) < Math.max(2 * fs, 30)) return null
    return { right: maxOf(nums.map(i => i.x + i.w)), fs, index }
  }).filter(record => record !== null).sort((a, b) => a.right - b.right)
  // A wrapped label can intervene between completed entries in the same page column.
  // Protect only boundaries after completed records, leaving its own wrap intact.
  for (let i = 0; i + 1 < records.length; i++) {
    const a = records[i], b = records[i + 1]
    if (Math.abs(a.right - b.right) <= 0.5 * Math.min(a.fs, b.fs) &&
        Math.abs(a.fs - b.fs) <= 0.15 * Math.min(a.fs, b.fs)) {
      if (a.index + 1 < rows.length) out.add(a.index)
      if (b.index + 1 < rows.length) out.add(b.index)
    }
  }
  return out
}

/**
 * 한쪽이 한 줄뿐이고 그 줄이 반대쪽 줄과 같은 기준선인 세로 컷 — 단이 아니라 한 줄 속 빈칸 틈을 가른 것이다(중문 계약서 쪽 끝
 * "…之日起 ____ 日内，未向…第二 ⏎ 条规定的预付款…" 이 "之日起条规定的…" + "日内，未向…" 로 갈렸다). 단 나눔은 양쪽에 줄이 여럿 선다
 */
function splitsLoneRowTail(items: NormItem[], x: number): boolean {
  const left = groupByY(items.filter(i => i.x + i.w / 2 < x)), right = groupByY(items.filter(i => i.x + i.w / 2 >= x))
  if (right.length !== 1 || left.length < 2) return false
  const tail = right[0], box = computeBBox(items, 0), tailBox = computeBBox(tail, 0)
  const head = left.find(r => Math.abs(r[0].y - tail[0].y) <= 2)
  if (!head) return false
  // 빈칸 틈은 좁고(3em 안) 꼬리가 줄 끝까지 차며 머리는 영역 폭 절반을 넘는다 — 가로 쪽 두 면·이름표 칸과 가른다
  const headBox = computeBBox(head, 0), fs = dominantStyle(tail)?.fontSize ?? 10
  const gap = tailBox.x - (headBox.x + headBox.width), fills = tailBox.x + tailBox.width >= box.x + box.width - fs
  if (gap <= fs * 3 && fills && headBox.width >= box.width / 2) return true
  // 보기 번호 줄("① 2  ② 2√2      ③ 4")은 탭 자리 사이가 3em 을 넘는다: 꼬리가 머리의 마지막 원 번호를 이어 받으면 8em 까지 한 줄
  // (수학 시험지: 아래 줄 "④ ⑤" 가 짧아 생긴 세로 빈틈으로 ③ 만 떼어 ④⑤ 뒤에 읽었다)
  if (gap <= fs * 8 && fills && continuesCircled(head, tail)) return true
  // 한글 없는 중·일문 기입란 줄은 빈칸이 여럿이라 머리가 짧다("②印税率：紙の本： ___ 部販売まで図書定価の ___ %、 ___ 部以上は…") —
  // 머리가 영역 왼쪽 끝에서 시작해 꼬리까지 한 줄을 채우면 4em 빈칸까지 같은 줄로 본다
  const text = [...head, ...tail].map(i => i.text).join("")
  return !/[가-힣]/.test(text) && /[\u3040-\u30ff\u3400-\u9fff]/.test(text) && gap <= fs * 4 && fills && headBox.x <= box.x + fs
}

const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩"
/** 꼬리 첫 글자가 머리 줄 마지막 원 번호의 다음 번호인가 (머리에 원 번호가 둘 이상) */
function continuesCircled(head: NormItem[], tail: NormItem[]): boolean {
  const text = (row: NormItem[]) => [...row].sort((a, b) => a.x - b.x).map(i => i.text).join("").trim()
  const marks = [...text(head)].filter(c => CIRCLED.includes(c))
  return marks.length >= 2 && text(tail)[0] === CIRCLED[CIRCLED.indexOf(marks[marks.length - 1]) + 1]
}

/**
 * 값이 빈 입력란 줄("▶참가업체 :    ▶전화번호 :")이 두 칸으로 늘어선 서식 — 왼쪽 줄이 모두 쌍점으로 끝나고, 쌍점으로 끝나는 오른쪽 줄
 * 둘 이상이 왼쪽 줄과 같은 기준선이면 단이 아니라 한 줄의 두 칸이다. 세로로 자르면 왼쪽 칸을 다 읽고 오른쪽 칸을 읽었다(위험물 반입 신청서)
 */
function splitsEmptyFieldRows(items: NormItem[], x: number): boolean {
  const left = groupByY(items.filter(i => i.x + i.w / 2 < x)), right = groupByY(items.filter(i => i.x + i.w / 2 >= x))
  const field = (row: NormItem[]) => /[:：]$/.test([...row].sort((a, b) => a.x - b.x).map(i => i.text).join("").trim())
  if (left.length < 2 || !left.every(field)) return false
  return right.filter(r => field(r) && left.some(l => Math.abs(l[0].y - r[0].y) <= 2)).length >= 2
}

/** Fresh wrap evidence is needed only for a region with a possible horizontal cut. */
function wrappedLineBands(items: NormItem[], inherited: WrapBand[], lex?: WrapLexicon): WrapBand[] {
  // Reuse the paragraph assembler's width, pitch, font and new-item guards before
  // cutting a wide line-spacing band (e.g. 30pt pitch in a 10pt body).
  const rows = groupByY(items)
  const records = tocRecordBoundaries(rows)
  const lines = rows.map(row => {
    const box = computeBBox(row, 0)
    return { text: mergeLineSimple(row).replace(/<\/?u>|~~/g, ""), left: box.x, right: box.x + box.width,
      y: row.reduce((n, i) => n + i.y, 0) / row.length, fontSize: dominantStyle(row)?.fontSize ?? 0, ...lineSizes(row),
      sources: row.map(item => ({ item, state: { ...item } })) }
  })
  const joins = bodyLineJoins(lines, lex)
  const fresh = lines.slice(0, -1).flatMap((line, i) => joins[i] === "\n" || records.has(i) || line.text.trim() === lines[i + 1].text.trim() ? [] :
    [{ top: line.y, bottom: lines[i + 1].y, sources: [...line.sources, ...lines[i + 1].sources] }])
  const freshKeys = new Set(fresh.map(b => `${b.top}:${b.bottom}`))
  return [...inherited.filter(b => !freshKeys.has(`${b.top}:${b.bottom}`)), ...fresh].sort((a, b) => b.top - a.top)
}

/** 수평 컷 — 기존 y-h 프로젝션 모델을 유지하고 확인된 줄 꺾임만 제외한다. */
function findHorizontalCut(sorted: NormItem[], wrapped: WrapBand[]): CutInfo {
  if (sorted.length < 2) return { position: 0, gap: 0 }
  let largestGap = 0
  let position = 0
  let wrapIndex = 0

  for (let i = 1; i < sorted.length; i++) {
    const prevBottom = sorted[i - 1].y - sorted[i - 1].h
    const currTop = sorted[i].y
    const gap = prevBottom - currTop
    if (gap <= 0) continue // Same-row/overlapping glyphs cannot advance the descending cut cursor.
    const at = (prevBottom + currTop) / 2
    while (wrapIndex < wrapped.length && at <= wrapped[wrapIndex].bottom) wrapIndex++
    const band = wrapped[wrapIndex]
    if (gap > largestGap && !(band && at < band.top && at > band.bottom)) {
      largestGap = gap
      position = at
    }
  }
  return { position, gap: largestGap }
}

/**
 * 수직 컷(X축 분할) — 갭이 안 나오면 좁은 요소(쪽번호류) 제외 후 재시도.
 * 쪽번호가 2단 컬럼 사이 갭을 가로막는 경우 복구 (ODL ②).
 */
function findVerticalCutWithOutlierFilter(items: NormItem[], minGap: number): CutInfo {
  const edgeCut = findVerticalCut(items)
  if (edgeCut.gap >= minGap) return edgeCut

  if (items.length >= 3) {
    let minX = Infinity, maxX = -Infinity
    for (const i of items) {
      if (i.x < minX) minX = i.x
      const r = i.x + i.w
      if (r > maxX) maxX = r
    }
    const narrowThreshold = (maxX - minX) * NARROW_ELEMENT_WIDTH_RATIO
    const filtered = items.filter(i => i.w >= narrowThreshold)
    // 아웃라이어는 소수여야 함 (쪽번호 1~2개) — 단어 단위 아이템이 대량 필터되면
    // 본문에서 가짜 컬럼 갭이 만들어지므로 70% 이상 유지될 때만 재시도
    if (filtered.length >= 2 && filtered.length < items.length && filtered.length >= items.length * 0.7) {
      const filteredCut = findVerticalCut(filtered)
      // 뺀 좁은 조각이 컷 자리에 걸쳐 같은 줄 양옆에 글을 두면 쪽번호가 아니라 줄 안 낱말이다 — 한 줄 제목
      // "1-2) 폭력 대비 및 대응의 적절성" 의 "및"(11pt)을 빼고 낸 23pt 틈으로 제목이 두 블록으로 갈렸다
      const sameRow = (a: NormItem, b: NormItem) => Math.abs(a.y - b.y) <= Math.max(a.fontSize, b.fontSize) * 0.5
      const inLine = items.some(r => r.w < narrowThreshold && r.x < filteredCut.position && r.x + r.w > filteredCut.position &&
        filtered.some(o => sameRow(o, r) && o.x + o.w <= r.x + 1) && filtered.some(o => sameRow(o, r) && o.x >= r.x + r.w - 1))
      if (filteredCut.gap > edgeCut.gap && filteredCut.gap >= minGap && !inLine) {
        return filteredCut
      }
    }
  }
  return edgeCut
}

/** 수직 컷 — X 프로젝션에서 가장 넓은 갭 */
function findVerticalCut(items: NormItem[]): CutInfo {
  if (items.length < 2) return { position: 0, gap: 0 }
  const sorted = [...items].sort((a, b) => a.x - b.x || (a.x + a.w) - (b.x + b.w))
  let largestGap = 0
  let position = 0
  let prevRight: number | null = null

  for (const it of sorted) {
    const left = it.x
    const right = it.x + it.w
    if (prevRight !== null && left > prevRight) {
      const gap = left - prevRight
      if (gap > largestGap) {
        largestGap = gap
        position = (prevRight + left) / 2
      }
    }
    prevRight = prevRight === null ? right : Math.max(prevRight, right)
  }
  return { position, gap: largestGap }
}

/** A narrow vertical gap is a column gutter when both sides hold several full
 * prose lines side by side (not a label column or stacked blocks). */
function isProseGutter(items: NormItem[], x: number): boolean {
  // 위에서 아래로 훑어 줄은 y 내림차순으로 생기고, 조각이 드는 줄(2pt 안 첫 줄)의 자리도 내려가기만 한다. 줄마다 찾으면
  // 조각 × 줄이라 3줄 식 1만 6천 묶음 쪽이 수 초였다. 좌표가 수가 아닌 조각·줄은 종전처럼 어느 줄과도 안 묶인다
  const sideLines = (side: NormItem[]) => {
    const lines: { y: number; chars: number; left: number; right: number }[] = []
    const finite: typeof lines = []
    let p = 0
    for (const item of [...side].sort((a, b) => b.y - a.y)) {
      const ok = Number.isFinite(item.y)
      if (ok) while (p < finite.length && finite[p].y > item.y + 2) p++
      const line = ok && p < finite.length ? finite[p] : undefined
      if (line) { line.chars += item.text.length; line.left = Math.min(line.left, item.x); line.right = Math.max(line.right, item.x + item.w) }
      else {
        const l = { y: item.y, chars: item.text.length, left: item.x, right: item.x + item.w }
        lines.push(l)
        if (ok) finite.push(l)
      }
    }
    return lines
  }
  const left = sideLines(items.filter(i => i.x + i.w / 2 < x))
  const right = sideLines(items.filter(i => i.x + i.w / 2 >= x))
  if (left.length < 4 || right.length < 4) return false
  const prose = (lines: typeof left) => {
    const width = maxOf(lines.map(l => l.right)) - minOf(lines.map(l => l.left))
    const full = lines.filter(l => l.chars >= 25 && l.right - l.left >= width * 0.6).length
    return full >= lines.length * 0.6
  }
  if (!prose(left) || !prose(right)) return false
  const span = (lines: typeof left) => [minOf(lines.map(l => l.y)), maxOf(lines.map(l => l.y))]
  const [l0, l1] = span(left), [r0, r1] = span(right)
  return Math.min(l1, r1) - Math.max(l0, r0) >= Math.min(l1 - l0, r1 - r0) * 0.5
}

/** Two prose columns whose band starts or ends with a line crossing the gutter
 * (a caption or title under/over both columns): set that line apart at its edge
 * and read the columns left then right. Lines crossing in the middle keep the leaf. */
function splitEdgeSpannedColumns(items: NormItem[], gapThreshold: number, depth: number, lex?: WrapLexicon): NormItem[][] | null {
  let minX = Infinity, maxX = -Infinity
  for (const i of items) { minX = Math.min(minX, i.x); maxX = Math.max(maxX, i.x + i.w) }
  const narrow = items.filter(i => i.w < (maxX - minX) * 0.5)
  if (narrow.length === items.length || narrow.length < 8) return null
  const cut = findVerticalCut(narrow)
  if (cut.gap < PROSE_GUTTER_MIN_GAP || !isProseGutter(narrow, cut.position)) return null
  const crossing = items.filter(i => i.x < cut.position && i.x + i.w > cut.position)
  const rest = items.filter(i => !crossing.includes(i))
  const restTop = maxOf(rest.map(i => i.y)), restBottom = minOf(rest.map(i => i.y))
  const above = crossing.filter(i => i.y > restTop), below = crossing.filter(i => i.y < restBottom)
  if (above.length + below.length !== crossing.length) return null
  const left = rest.filter(i => i.x + i.w / 2 < cut.position), right = rest.filter(i => i.x + i.w / 2 >= cut.position)
  return [
    ...(above.length ? [above] : []),
    ...xyCutOrder(left, gapThreshold, depth + 1, undefined, 0, lex),
    ...xyCutOrder(right, gapThreshold, depth + 1, undefined, 0, lex),
    ...(below.length ? [below] : []),
  ]
}
