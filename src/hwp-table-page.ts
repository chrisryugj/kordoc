/**
 * 쪽을 넘는 본문 표의 쪽 흐름 (#369). HWP5·HWPX 쪽 경계 프리패스(page-boundary.ts)가 함께 쓴다.
 *
 * 한컴은 행 사이에서 쪽을 넘긴 표의 흔적을 조판 캐시에 남기지 않는다(칸 안 줄은 칸 로컬 좌표라 되돌아가지 않는다).
 * 그래서 행 높이를 재고 본문 높이에 행을 흘려 쪽을 센다. 행 높이는 칸 저장 높이(cellSz)와 칸 내용(줄 바닥 + 칸 위아래 여백) 중 큰 값,
 * 여러 행 칸은 렌더러와 같은 솔버(solveRowHeights)로 푼다. 흘리는 규칙은 렌더러 표 쪽 계획(render/table-pages.ts)을 줄인 것이다:
 *  - 나눔(TABLE)은 행 바닥 + 바깥 아래 여백이 본문 바닥을 넘으면 그 행부터 다음 쪽, 칸 나눔(CELL)은 칸 줄 경계에서 행을 가른다
 *  - 이어진 쪽은 표 바깥 위 여백 + 되풀이 머리 행 아래에서 시작
 *  - 첫 쪽에서 표가 아래 여백 안에서 끝나면 가르지 않는다. 저장 표 높이(sz)가 안쪽 행 경계와 맞으면 한컴이 거기서 가른 첫 쪽 몫이다
 * 칸 줄 폭이 칸보다 훨씬 넓은 캐시(한컴 저장본에는 없는 합성 캐시)는 줄 수를 글자 폭으로 다시 잰다.
 */

import type { IRBlock, IRCell, IRTable, ParseWarning } from "./types.js"
import { CELL_END_PAGES, CELL_PAGES, CELL_PARA_PAGES, HEADER_COPIES, PAGE_GUESSES } from "./table/layout-frames.js"
import { splitPageTables } from "./pdf/table-pages.js"
import { simulateWrap } from "./hwpx/text-metrics.js"
import { byRowSaved, cellLines, pagedResets, pagedSpanHeights, rowHeights, syntheticCache, type FlowCellInput, type FlowTable, type TableFlow } from "./hwp-table-lines.js"

export { applyLineMarks, grownTailSpills, linePageMarks, paraFirstZero } from "./hwp-table-lines.js"
export type { CellParaPage, FlowCellInput, FlowPara, FlowSeg, FlowTable, LineSrc, TableFlow } from "./hwp-table-lines.js"

/** #369: 방향·여백을 추정하지 않고 용지 긴 변보다 큰 절대 높이만 고려한다. */
export function exceedsPaper(height: number, width: number, length: number): boolean {
  return width > 0 && length > 0 && height > Math.max(width, length)
}

export function tablePageWarning(page: number): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    page,
    message: `${page}쪽에서 시작하는 표가 용지보다 높지만 표 내부의 쪽 경계를 확인하지 못했습니다. 이 표부터의 쪽 번호와 전체 쪽수, pages 필터 결과가 실제와 다를 수 있습니다.`,
  }
}

/** 조판 캐시가 본문 표 높이를 담지 않아 다시 흘린 구간에서 행 높이를 잴 수 없는 표를 만난 쪽: 그 쪽부터 쪽 번호를 믿을 수 없다 (#373) */
export function tableCacheWarning(page: number): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    page,
    message: `${page}쪽의 본문 표 높이가 문서에 저장된 조판 정보에 반영되지 않았습니다. 이 쪽부터의 쪽 번호와 전체 쪽수, pages 필터 결과가 실제와 다를 수 있습니다.`,
  }
}

/** 칸 줄 정보 없는 글 칸의 저장 높이로만 행 쪽을 센 표가 칸 글 높이에 따라 다른 쪽에 놓일 수 있는 쪽 (#380) */
export function tableUnsizedWarning(page: number): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    page,
    message: `${page}쪽에서 시작하는 표의 칸에 줄 배치 정보가 없어 저장된 칸 높이로 쪽을 셌습니다. 칸 글이 그보다 높게 배치되면 이 쪽부터의 쪽 번호와 전체 쪽수, pages 필터 결과가 실제와 다를 수 있습니다.`,
  }
}

/** reflowPageWarning·reflowBudgetWarning 이 만든 안내. reflowPages 를 주지 않은(기본) parse 는 이 안내를 빼고 pageMode 로만 알린다(parse.ts) */
export const REFLOW_NOTICES = new WeakSet<ParseWarning>()

/** reflowPages: 조판 캐시로 쪽을 세지 못해 줄을 다시 짜서 센 첫 구역의 첫 쪽. 그 쪽부터는 한컴이 아닌 kordoc 조판으로 센 쪽이다 */
export function reflowPageWarning(page: number): ParseWarning {
  const w: ParseWarning = {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    page,
    message: `${page}쪽부터는 문서에 조판 정보가 없어 줄을 다시 짜서 쪽을 셌습니다. 이 쪽부터의 쪽 번호와 전체 쪽수, pages 필터 결과가 한글에서 연 쪽과 다를 수 있습니다.`,
  }
  REFLOW_NOTICES.add(w)
  return w
}

/** reflowPages: 다시 짜 그린 쪽이 상한(pages)을 넘어 그만두고 섹션 근사로 둔 문서 */
export function reflowLimitWarning(pages: number): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    message: `줄을 다시 짜 그린 쪽이 ${pages}쪽을 넘어 reflowPages 를 그만두고 조판 정보가 없는 구역의 쪽을 섹션 단위로 근사했습니다.`,
  }
}

/**
 * reflowPages 를 주지 않은(기본) parse 가 다시 짜는 문서의 섹션 근사 마크다운 길이 상한. 다시 짜면 렌더러가 문서 전체를 조판해 메모리가 글 1천 자에
 * 약 1MB 늘어난다(실측 최대 RSS: 글 9만~11만 자 HWP 세 건 +89~128MB, 표 많은 33만 자 보도자료 +281MB, rhwp issue8481 mode4 61만 자 +651MB).
 * 1GB 머신의 MCP 서버가 기본 parse 한 번에 400MB 넘게 늘지 않게 한다. reflowPages: true 는 이 상한을 보지 않는다
 */
export const MAX_AUTO_REFLOW_CHARS = 400_000

/** reflowPages 기본 경로: 섹션 근사 마크다운이 MAX_AUTO_REFLOW_CHARS 를 넘어 다시 짜지 않고 섹션 근사로 둔 문서 */
export function reflowSizeWarning(): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    message: `글이 ${MAX_AUTO_REFLOW_CHARS / 10_000}만 자를 넘는 문서라 기본 경로에서는 줄을 다시 짜지 않고 조판 정보가 없는 구역의 쪽을 섹션 단위로 근사했습니다. reflowPages: true 를 주면 다시 짭니다.`,
  }
}

/** reflowPages: 다시 짜 그리기가 시간 상한(ms)을 넘어 그만두고 섹션 근사로 둔 문서 */
export function reflowTimeWarning(ms: number): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    message: `줄을 다시 짜 그리기가 ${Math.round(ms / 1000)}초를 넘어 reflowPages 를 그만두고 조판 정보가 없는 구역의 쪽을 섹션 단위로 근사했습니다.`,
  }
}

/** reflowPages: 표 칸 예산을 넘은 문서(렌더러로 다시 짜도 그만큼 무겁다)라 다시 짜지 않고 섹션 근사로 둔 문서 */
export function reflowBudgetWarning(): ParseWarning {
  const w: ParseWarning = {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    message: "표 칸 예산을 넘은 문서라 reflowPages 로 줄을 다시 짜지 않고 조판 정보가 없는 구역의 쪽을 섹션 단위로 근사했습니다.",
  }
  REFLOW_NOTICES.add(w)
  return w
}

/** reflowPages: 줄을 다시 짜 그리지 못했거나 그린 쪽을 문단 자리에 되돌리지 못해 섹션 근사로 둔 문서 */
export function reflowFailWarning(): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    message: "줄을 다시 짜 그린 쪽을 문단에 맞추지 못해 reflowPages 를 그만두고 조판 정보가 없는 구역의 쪽을 섹션 단위로 근사했습니다.",
  }
}

/**
 * 줄 정보 없는 글 칸 한 줄 높이의 위 끝: 글자 크기의 3배. 한컴은 글꼴에 따라 줄 높이를 글자 크기의 1.7배까지 잡고(#381 한컴 2020 재저장본: 글자 1000 에
 * 줄 1692) 기본 줄 간격 160% 를 더한다. 쪽 계산에 쓰지 않고 쪽이 흔들릴 수 있나만 본다
 */
const UNSIZED_LINE = 3

/**
 * 칸 줄 정보(조판 캐시)가 없는 글 칸은 저장 칸 높이만 행 높이 근거다(한컴 조판 결과라는 근거가 없다. #380 한컴 2020 인쇄본: 같은 파일을 네 번 인쇄해
 * 18/8 행 세 번, 26 행 한 번). 그런 칸을 글 줄 수 × 글자 크기 × UNSIZED_LINE + 위아래 여백까지 키워 다시 흘린 행 쪽이 저장 높이로 흘린 쪽과 다르면 true.
 * 저장 높이가 이미 그만큼 큰 칸(#369 8행 표: 칸 12000 에 한 줄)이나 키워도 쪽이 그대로인 표는 false. 칸 하나라도 줄 정보가 있는 표는 한컴이 조판해
 * 칸 높이를 적은 표라 보지 않는다(licbyl 별표 허용물질 한컴 PDF 17쪽: 827칸 중 한 칸만 줄 정보가 빠졌고 저장 높이가 맞다)
 */
export function unsizedRowsMatter(t: FlowTable, flow: TableFlow, body: number, slack: number): boolean {
  if (t.cells.some(c => c.paras.some(p => p.segs.length))) return false
  let grown = false
  const cells = t.cells.map(c => {
    if (!c.paras.some(p => p.text.trim())) return c
    const need = c.marginT + c.marginB + c.paras.reduce((sum, p) => {
      const size = p.size && p.size > 0 ? p.size : 1000
      const lines = p.text ? Math.max(1, simulateWrap(p.text, c.textWidth, c.textWidth, size, 100, "charAll").lines) : 1
      return sum + lines * size * UNSIZED_LINE
    }, 0)
    if (need <= c.height) return c
    grown = true
    return { ...c, height: need }
  })
  if (!grown) return false
  // 키운 행은 저장 높이를 넘어 자란 행이다: 본문 바닥에 걸리면 아래 여백에 두지 않고 가른다(flowTableRows splitGrown). 사본의 저장 높이로 보면
  // 아래 여백 안에서 끝나는 표를 가르지 않아 경고가 빠졌다(#392 한컴 2020 인쇄본: 7pt 26행, 키운 표 바닥이 본문을 152 넘는 표가 세 번 중 두 번 25/1행)
  const g = flowTableRows({ ...t, cells }, flow.top, body, slack, t)
  return !g || g.pages !== flow.pages || g.rowPage.some((d, r) => d !== flow.rowPage[r])
}

/** 글 미는 표의 첫 쪽·위·바닥(한 쪽에 든 표만)과 앵커 문단(순번)·앵커 문단 마지막 줄 바닥(vertpos + 줄 높이)·끝(+ 줄 간격) (cacheMissesTable) */
export interface TableSpot { page: number; top: number; bottom?: number; hostBottom: number; hostEnd: number; host: number }

/**
 * 조판 캐시가 글 미는 표(위아래 배치)의 높이를 담지 않았나 (#373). 다음 문단 첫 줄(캐시가 쪽을 넘기지 않은 줄) v 로 본다.
 * - 한 쪽에 든 표: 표 위쪽 절반에 저장됐다. 글은 그 표와 같은 높이에 놓일 수 없다(앵커 줄 바로 아래에 다음 문단). 표가 앵커 아래로 내려가
 *   생긴 표 위 틈의 줄은 정상이고, 아래쪽 절반은 보지 않는다: 행 높이로 잰 표 바닥은 한컴이 줄인 행 높이보다 클 수 있다
 * - 행 사이에서 쪽을 넘는 표: 같은 쪽 표 위 아래, 앵커 줄 끝 바로 아래(1000 안)에 저장됐다. 한컴 캐시는 다음 문단을 표가 끝나는 쪽에 둔다
 */
export function cacheMissesTable(spot: TableSpot | undefined, page: number, v: number): boolean {
  if (!spot || v < spot.top + 100) return false
  // 앵커 줄 바로 아래: 줄 바닥부터 줄 간격 끝까지 (표 높이를 0 으로 접은 캐시. 한컴 저장본은 표 높이만큼 내려 적는다)
  if (v < spot.hostBottom - 1 || v > spot.hostEnd + 1) return false
  return spot.bottom !== undefined ? spot.page === page && v < (spot.top + spot.bottom) / 2 : true
}

/**
 * 글 문단의 문단 안 vertpos=0 줄(첫 줄만 쪽 바닥에 남긴 행의 다음 줄)까지 칸 되돌림으로 셀 표인가. strict 는 그 줄을 빼고 센 표 내부 쪽 나눔,
 * withZero 는 넣고 센 수, flowPages 는 행 높이로 흘린 쪽 수(흐름이 없으면 undefined).
 * 그 쪽 나눔은 참이다(한컴 PDF: 행정업무운영 편람 조문 대비표 "제39조" 첫 줄이 쪽 바닥). 다만 행 높이 흐름도 같은 쪽을 행 사이 쪽 나눔으로 세므로,
 * 흐름이 있는 표에서 칸 되돌림이 이미 있거나(칸 되돌림 길) 그 줄까지 세야 흐름보다 쪽이 많을 때만 센다: 외국환거래법 시행령 별표(흐름 1쪽,
 * 세면 2 → 한컴 PDF 3쪽), 지방교부세법 시행규칙 별표(칸 되돌림 2 → 3 = 흐름 3쪽, 칸 문단 쪽). 칸 되돌림이 없고 흐름 이하면 세지 않는다: rhwp
 * issue1937 부담금 표(흐름 1쪽)를 칸 되돌림 길로 바꾸면 표 뒤 문단의 쪽 판정(pending)이 빠져 22쪽 문단이 21쪽으로 당겨졌다(한컴 2020 PDF).
 * 흐름이 없는 표도 세지 않는다: 칸 되돌림만으로는 행 사이 쪽 나눔을 못 세 표 쪽 수가 이미 모자라고(편람 조문 대비표 44, 한컴 PDF 56), 행 안
 * 쪽 나눔만 더하면 표 뒤 쪽 번호가 4쪽 밀려 그 뒤 PDF 와 맞던 블록이 틀어졌다
 */
export function zeroTextBreaks(strict: number, withZero: number, flowPages: number | undefined): boolean {
  return flowPages !== undefined && withZero > strict && (strict > 0 || withZero > flowPages)
}

/**
 * 남은 자리에서 흘리면 쪽을 넘는 글 미는 표가 한 쪽에는 통째로 들고, 다음 문단이 앵커 줄 바로 아래(줄 바닥부터 줄 간격 끝까지)에 저장됐으면 표는
 * 통째 다음 쪽 맨 위로 갔고 글은 이 쪽에 이어진다(rhwp issue5679 위임전결규정 한컴 2020 PDF 76·77쪽: "24. 제도개선총괄과" 앵커 줄 20347 의 31행
 * 표(67056)는 77쪽, 뒤 문단 22747 의 글자처럼 놓은 제8호 표는 76쪽). 저장 높이가 남은 자리에 드는 표는 그 자리에 놓고 내용이 자라 넘친 행만
 * 가른다(rhwp task2097 rowbreak_midpage_declared_fits 한컴 2020 PDF). 쪽 아래 절반에서 시작하는 표 뒤 앵커 줄 바로 아래 문단은 쪽 바닥에 남은
 * 빈 문단이다(표 뒤 글은 표 끝 쪽: rhwp issue5941, task2287 교육과정 연결맵 한컴 PDF). 돌려주는 값은 다음 쪽 맨 위에서 흘린 표(쪽을 넘지 않는다), 아니면 null
 */
export function deferTable(ft: FlowTable, flow: TableFlow, body: number, slack: number, nextV: number | undefined, hostBottom: number, hostEnd: number): TableFlow | null {
  if (flow.pages <= 0 || flow.rowPage[0] !== 0 || nextV === undefined || nextV < hostBottom - 1 || nextV > hostEnd + 1) return null
  if (flow.top + ft.declared + ft.outBottom <= body || flow.top >= body / 2) return null
  const alone = flowTableRows(ft, ft.outTop, body, slack)
  return alone && alone.pages === 0 ? alone : null
}

/**
 * 다시 흘리는 구간(PageReflow)의 표: 칸 되돌림으로 세지 않을 [0, 0] 줄이 있으면 칸 글 줄 자리로는 앞 줄 끝에 잇는다(FlowTable.zeroShift).
 * 표 자리를 아직 모르니 쪽 맨 위에서 흘린 쪽 수로 zeroTextBreaks 를 판정한다(본문 흐름 경로는 놓은 자리에서 판정한다)
 */
export function markZeroShift(ft: FlowTable | null, strict: number, withZero: number, body: number, slack: number): void {
  if (!ft || withZero <= strict) return
  const f = flowTableRows(ft, ft.outTop, body, slack)
  if (f && !zeroTextBreaks(strict, withZero, f.pages)) ft.zeroShift = true
}

/**
 * 행 높이 흐름에서 행 r 이 가르지 않은 쪽 끝 행이고(흐름이 한 쪽에 두었고 다음 행이 뒤 쪽에서 시작) 그 쪽 차이가 칸 되돌림 수 이상인가. 그러면 그 행 칸의
 * 되돌림(같은 vertpos 줄 포함)은 캐시가 쪽 바닥에서 가른 자리다(칸 문단 쪽 pageEndRows. licbyl 허용물질 별표 한컴 PDF 5쪽: 빈 첫 문단만 4쪽 바닥에 남기고
 * 같은 0 에 다시 적은 "2) 병해충" 문단, 흘린 다음 행 "번호" 가 5쪽). 흐름이 쪽마다 가른 행은 흐름의 줄 쪽이 맞다(licbyl 도로교통법 기능시험 별표: 세 쪽에
 * 걸친 틀 칸 문단이 줄 쪽대로 4쪽)
 */
export function endsPageAt(rowStart: number[] | undefined, rowEnd: number[] | undefined, r: number, resets: number): boolean {
  const next = rowStart?.[r + 1]
  return rowStart !== undefined && next !== undefined && resets > 0 && (rowEnd?.[r] ?? rowStart[r]) === rowStart[r] && next - rowStart[r] >= resets
}

/**
 * 칸 되돌림으로만 센 행 쪽: 행마다 위 행들의 한 행 칸 되돌림 최댓값 합(시작)과 그 행 최댓값을 더한 끝(표 시작 쪽 기준). 행 높이 흐름보다 칸
 * 되돌림이 쪽을 더 센 표(zeroTextBreaks 로 [0, 0] 줄까지 센 표)는 흐름 행 쪽이 맞지 않는다: 외국환거래법 시행령 별표(한컴 PDF 3쪽)는 흐름이
 * 행 사이 한 번만 넘겼지만 두 행이 첫 줄만 쪽 바닥에 남기고 넘어갔다
 */
export function resetRowPages(cells: Array<{ row: number; rowSpan: number; resets: number }>): { start: number[]; end: number[] } {
  const rows = cells.reduce((m, c) => Math.max(m, c.row + Math.max(1, c.rowSpan)), 0)
  const rowMax = new Array<number>(rows).fill(0)
  for (const c of cells) if (c.rowSpan <= 1) rowMax[c.row] = Math.max(rowMax[c.row], c.resets)
  const start: number[] = [], end: number[] = []
  let at = 0
  for (let r = 0; r < rows; r++) { start.push(at); end.push(at + rowMax[r]); at += rowMax[r] }
  return { start, end }
}

/**
 * 칸 안 쪽 나눔(줄 vertpos 되돌림)으로 센 표 내부 쪽 나눔 수. 병합 없는 행은 행마다 칸 중 최댓값을 더한다(같은 행 칸들은 같은 쪽에서 갈린다).
 * 여러 행 칸으로 묶인 행들(묶음)은 같은 쪽들을 나란히 지나므로 묶음 안 한 행 칸의 행별 최댓값 합과 여러 행 칸의 되돌림 중 큰 값을 센다.
 * 행마다 더하면 병합 칸과 옆 열 칸의 같은 쪽 나눔을 두 번 셌다(rhwp 규제영향분석서 국가별 표: 행별 합 9, 인쇄본 5쪽 나눔)
 */
export function bandBreaks(cells: Array<{ row: number; rowSpan: number; col: number; resets: number }>): number {
  const byRow = new Map<number, typeof cells>()
  for (const c of cells) {
    const list = byRow.get(c.row)
    if (list) list.push(c)
    else byRow.set(c.row, [c])
  }
  const rows = [...byRow.keys()].sort((a, b) => a - b)
  let sum = 0
  for (let i = 0; i < rows.length;) {
    let end = rows[i] + 1
    // 한 행 칸은 행마다 최댓값을 더하고(행은 차례로 놓인다), 여러 행 칸은 제 되돌림 그대로. 묶음은 둘 중 큰 값
    let rowSum = 0, span = 0
    let j = i
    while (j < rows.length && rows[j] < end) {
      let rowMax = 0
      for (const c of byRow.get(rows[j])!) {
        end = Math.max(end, c.row + Math.max(1, c.rowSpan))
        if (c.rowSpan > 1) span = Math.max(span, c.resets)
        else rowMax = Math.max(rowMax, c.resets)
      }
      rowSum += rowMax
      j++
    }
    sum += Math.max(rowSum, span)
    i = j
  }
  return sum
}

/**
 * 표를 본문에 흘린다. top = 첫 쪽 표 위(바깥 위 여백 아래, 본문 로컬), body = 본문 높이, slack = 본문 아래 여백(꼬리말 포함).
 * saved = 칸 저장 높이를 읽을 표(칸 높이를 키운 사본을 흘릴 때 원본을 주면 키운 행을 저장 높이를 넘어 자란 행으로 본다, unsizedRowsMatter).
 * 흘린 값을 믿을 근거가 없으면 null(호출부가 쪽을 더하지 않고, 용지보다 높은 표면 경고로 남긴다).
 * paged: 쪽을 걸친 여러 행 칸의 저장 높이에서 쪽 바닥 빈자리를 뺀 높이(pagedSpanHeights). 첫 흐름이 그런 칸을 찾으면 한 번 더 흘린다
 */
export function flowTableRows(t: FlowTable, top: number, body: number, slack: number, saved: FlowTable = t, paged?: Map<FlowCellInput, number>): TableFlow | null {
  const n = t.rows
  if (n <= 0 || body <= 0 || t.cells.length === 0) return null
  // 표 위가 본문 바닥 아래면(앵커 줄 아래 세로 오프셋이 본문을 넘긴 표) 표는 통째 다음 쪽 맨 위에서 세로 오프셋 없이 시작한다(rhwp issue9698
  // moved_table_tail_line 한컴 2020 PDF 4쪽: 3쪽 62440 줄 아래 오프셋 4210 의 19행 표가 4쪽 맨 위, 앵커 문단 둘째 줄은 표 바로 아래 30624)
  // 바깥 여백이 0xFFFF 같은 깨진 값인 표는 보지 않는다(rhwp issue8692 고용서비스 보고서: 바깥 여백 65535 로 표 위가 본문 아래로 밀려 보인다)
  if (top > body && t.outTop < 0x8000 && t.outBottom < 0x8000 && t.outTop < body) {
    const f = flowTableRows(t, t.outTop, body, slack, saved, paged)
    return f && { ...f, rowPage: f.rowPage.map(p => p + 1), rowEnd: f.rowEnd.map(p => p + 1), pages: f.pages + 1, share: 0, ...(f.linePages ? { linePages: f.linePages.map(ps => ps.map(p => p + 1)) } : {}) }
  }
  const synthetic = syntheticCache(t)
  const cls = t.cells.map(c => cellLines(c, synthetic, t.zeroShift, t.zeroBreak))
  const lines = cls.map(l => l.lines)
  const rowH = rowHeights(t, lines, paged)
  // 행 높이 근거가 없거나(높이 0 인 행), 한 쪽보다 높은 행인데 칸 안 줄이 되돌아가지 않았으면 흘리지 않는다. 한컴이 쪽에 짠 캐시라면
  // 그런 행은 칸 안에서 갈라 줄이 되돌아간다(rhwp 규제영향분석서: 칸 저장 높이 282 에 줄 6만여, 인쇄본은 그 줄대로가 아니다).
  // 캐시가 담지 않은 중첩 표로 키운 칸 나눔 표의 행은 중첩 표 행에서 가른다
  const grown = t.cellSplit && cls.some(l => l.grown)
  // 칸 줄이 되돌아간(캐시가 칸 안에서 쪽을 가른) 칸 나눔 행은 쪽보다 높아도 줄 사이에서 가르며 흘린다(편람 조문 대비표 103행: 칸 되돌림 44번,
  // 행 사이 쪽 나눔까지 한컴 PDF 56번)
  const rolled = (r: number): boolean => t.cellSplit && t.cells.some((c, k) => c.row === r && c.rowSpan === 1 && lines[k].some(l => l[2].brk))
  // 이 행에서 끝나는 여러 행 칸의 칸 줄이 되돌아간 행(캐시가 그 칸을 쪽마다 갈랐다)도 흘린다: 그 칸 되돌림대로 가른다(아래 tailSpan)
  const tailSpan = (r: number): number => t.cellSplit ? t.cells.findIndex((c, k) => c.rowSpan > 1 && c.row + c.rowSpan - 1 === r && lines[k].some(l => l[2].brk && !l[2].nest)) : -1
  if (rowH.some((h, r) => !(h > 0) || (h > body && !grown && !rolled(r) && tailSpan(r) < 0))) return null
  const tall = rowH.some(h => h > body) && !grown
  const rowY = [0]
  for (const h of rowH) rowY.push(rowY[rowY.length - 1] + h)
  const total = rowY[n]
  const byRow: number[][] = Array.from({ length: n }, () => [])
  t.cells.forEach((c, k) => { if (c.row >= 0 && c.row < n) byRow[c.row].push(k) })

  const plain = (): TableFlow => ({ rowPage: new Array<number>(n).fill(0), rowEnd: new Array<number>(n).fill(0), pages: 0, top, end: top + total, synthetic })
  if (top + total <= body) return plain()
  // 아래 여백 안에서 끝나는 표는 가르지 않는다. 저장 표 높이가 안쪽 행 경계(한컴이 가른 첫 쪽 몫)면 넘침 여유가 없다.
  // 칸 내용이 저장 행 높이를 넘어 키운 행(본문 바닥에 걸리는 행부터)이 있으면 가른다: 저장 표 높이가 본문에 드는 표(한컴 2020 인쇄본: 저장 500 행이
  // 내용 1623 으로 자라 2쪽), 저장 높이로도 넘치는 표는 걸린 행이 여러 줄 글이라 줄 사이에서 가를 수 있을 때(한컴 2024: 15행 표 마지막 행 칸 글이
  // 2쪽으로). 글자처럼 놓은 그림 한 줄로 자란 행·저장 높이째 행은 아래 여백까지 둔다(한컴 2022: 그림 행 표 2쪽에 걸치지 않음)
  const declaredCut = (k: number): boolean => k > 0 && k < n && Math.abs(rowY[k] - t.declared) <= 2
  const crossRow = Math.max(0, rowY.findIndex(v => top + v > body) - 1)
  const rowGrew = (c: FlowCellInput): boolean => c.rowSpan === 1 && c.row >= crossRow && c.row < n && rowH[c.row] > Math.max(...byRowSaved(saved, c.row)) + 100
  const splitGrown = top + t.declared <= body
    ? t.cells.some(rowGrew)
    : t.cells.some((c, k) => c.row === crossRow && rowGrew(c) && lines[k].length > 1)
  // 저장 표 높이가 잰 높이보다 1000 넘게 작고 표 위에서 그만큼 내려간 자리가 본문 바닥 근처(1000 안)면 한컴이 첫 쪽에서 행 안을 가른 첫 쪽 몫이다
  // (rhwp issue5699 규제영향분석서 한컴 2020 PDF 13·14쪽: 쪽 바닥 53851 의 1행 표 저장 18755, 칸 높이 20219. 남은 1464 를 14쪽 맨 위 빈 조각으로
  // 그려 14쪽이 빈 쪽이다)
  // 쪽 맨 위(2000 안)에서 시작하는 표는 보지 않는다: 저장 높이가 본문 높이만 한 쪽 하나 크기 표다(rhwp issue6269 공공부문 일자리통계 한컴 2020 PDF
  // 2쪽: 맨 위 141 의 3행 표 저장 72467, 칸 높이 합 73637. 한컴은 저장 높이로 그리고 뒤 문단이 표 바로 아래 72749 에 저장됐다). 첫 쪽 몫이 첫 행
  // 안에서 끝나는 표만 본다: 뒤 행 안에서 끝나는 표는 아래 여백 안에 행째 둔다(rhwp issue5941 native-neartop-reset 한컴 2020 PDF 46쪽: 65040 의
  // 3행 표 저장 5726 은 둘째 행 안, 셋째 행까지 46쪽)
  const shareCut = top >= 2000 && t.declared > 0 && t.declared < rowY[1] - 1000 && top + t.declared + t.outBottom >= body - 1000 && top + t.declared <= body + 100
  if (top + total <= body + slack && !splitGrown && !shareCut && !rowY.some((_, k) => declaredCut(k))) return plain()

  const hdr = t.repeatHeader ? headerRowCount(n, t.cells) : 0
  const contTop = t.outTop + rowY[hdr]
  const outB = t.outBottom
  // 한컴이 sz 에 적은 첫 쪽 몫이 첫 쪽 안쪽 행 경계와 맞으면 그 행부터 다음 쪽
  const cutRow = t.declared > 0 && t.declared < total - 1000
    ? rowY.findIndex((v, k) => k > hdr && k < n && Math.abs(v - t.declared) <= 20 && top + v <= body) : -1
  // 나눔(TABLE) 표는 여러 행 칸이 묶은 행을 함께 넘긴다. 행 r 에서 시작하고 위에서 내려오는 병합이 없을 때의 묶음 끝
  const groupEnd = (r: number): number => {
    for (let q = 0; q < r; q++) for (const k of byRow[q]) if (q + t.cells[k].rowSpan > r) return -1
    let end = r + 1
    for (let q = r; q < end && q < n; q++) for (const k of byRow[q]) end = Math.max(end, q + t.cells[k].rowSpan)
    return Math.min(end, n)
  }

  const rowPage: number[] = [], rowEnd: number[] = []
  /** 칸 나눔으로 가른 칸마다 [그 줄 위부터, 쪽] (linePages) */
  const cutAt = new Map<number, Array<[number, number]>>()
  let page = 0, y = top, first = top < 2000
  /** share: 첫 쪽에 놓인 표 몫(표 위부터 첫 쪽을 떠나는 자리까지), carry: 칸 나눔으로 갈라 다음 쪽 맨 위로 넘긴 행 조각 [쪽, 높이] */
  let share: number | undefined, carry: [number, number] | undefined
  const next = (): void => { if (page === 0) share = y - top; page++; y = contTop; first = true }
  /** 행째 다음 쪽으로 넘긴 행 → 앞 쪽 바닥(표가 갈리는 자리)에 남긴 빈자리 (pagedSpanHeights) */
  const gaps = new Map<number, number>()
  const move = (r: number): void => { gaps.set(r, Math.max(0, body - outB - y)); next() }
  for (let r = 0; r < n; r++) {
    let h = rowH[r]
    if (r === cutRow && page === 0 && !first) move(r)
    const rowCells = byRow[r].filter(k => t.cells[k].rowSpan === 1)
    // 쪽보다 높은 행이 여러 행 칸의 끝 행이고 그 칸을 캐시가 쪽마다 갈랐으면 그 행을 저장 부분대로 가른다: 칸 첫 행 쪽에서 첫 부분, 되돌림마다
    // 다음 쪽, 끝 쪽은 마지막 부분 내용까지(렌더 table-pages tailSplitSpan 과 같은 판정. rhwp task2287 교육과정 지도 한컴 2022 PDF 25~35쪽: 두 행 병합
    // 법령 칸이 둘째 행 안에서 네 번 갈렸다. 흐름이 그 행을 못 갈라 표를 흘리지 않으면 행 사이 쪽 나눔을 세지 못해 세 쪽이 모자랐다)
    const tk = h > body && r >= hdr ? tailSpan(r) : -1
    if (tk >= 0) {
      const c = t.cells[tk], ls = lines[tk]
      const brks = ls.filter(l => l[2].brk && !l[2].nest), last = brks[brks.length - 1]
      const from = rowPage[c.row] ?? page
      cutAt.set(tk, brks.map((l, i) => [l[0], from + i + 1] as [number, number]))
      rowPage.push(page)
      if (page === 0) share = body - top
      page = Math.max(page, from + brks.length)
      rowEnd.push(page)
      y = contTop + c.marginT + (last[2].raw ?? 0) + Math.max(...ls.map(l => l[1])) - last[0] + c.marginB
      carry = [page, y - contTop]
      first = false
      continue
    }
    // 캐시가 칸 줄을 되돌려(쪽에서 갈라) 저장한 행이 흐름으로는 이 쪽에 다 들어도, 남는 자리가 되돌린 줄 한 줄 몫(줄 높이 + 앞 줄 간격 + 칸 위아래
    // 여백)보다 작으면 캐시 갈림을 따른다: 그만큼은 행 높이 어림(여러 행 칸 몫·자란 칸 등)이 한컴과 다를 수 있는 폭이다(licbyl 총포ㆍ도검ㆍ화약류 행정처분
    // 기준 별표 한컴 PDF 15쪽: 남는 자리 297·384 인 갈린 행을 한 쪽에 두면 "비고 1." 이 한 쪽 앞. rhwp task2287 교육과정 지도 한컴 2022 PDF 415쪽:
    // 남는 자리 6~1324 인 갈린 행 열여섯을 따르면 parse 414 → 415쪽, 블록 쪽 어긋남 168 → 21). 쪽 맨 위 행은 보지 않는다
    if (t.cellSplit && r >= hdr && !first && rowCells.length > 0 && y + h + outB <= body) {
      const ks = rowCells.filter(k => lines[k].some(l => l[2].brk && !l[2].nest))
      const oneLine = (k: number): number => {
        const ls = lines[k], b = ls.findIndex(l => l[2].brk && !l[2].nest)
        return b > 0 ? ls[b][1] - ls[b - 1][1] + t.cells[k].marginT + t.cells[k].marginB : 0
      }
      if (ks.length && body - (y + h + outB) < Math.max(...ks.map(oneLine))) {
        let rem = 0
        for (const k of ks) {
          const ls = lines[k], c = t.cells[k], b = ls.findIndex(l => l[2].brk && !l[2].nest)
          cutAt.set(k, [[ls[b][0], page + 1]])
          rem = Math.max(rem, Math.max(...ls.map(l => l[1])) - ls[b][0] + c.marginT + c.marginB + (ls[b][2].rep ?? 0))
        }
        const startPage = page
        next()
        rowPage.push(startPage)
        rowEnd.push(page)
        carry = [page, rem]
        y += rem
        first = false
        continue
      }
    }
    if (t.cellSplit && r >= hdr && rowCells.length > 0 && y + h + outB > body) {
      let startPage = -1, textEnd = -1
      const from = new Map<number, number>()
      /** 칸마다 이어진 쪽 맨 위에 더 둔 높이(중첩 표 머리 행과 칸 위 여백, LineSrc.rep) */
      const lift = new Map<number, number>()
      while (y + h + outB > body && body > rowY[hdr]) {
        const avail = body - y - outB
        let rem = 0, placed = false, allFit = true, blocked = false
        const cuts: Array<[number, number, number]> = []
        for (const k of rowCells) {
          const c = t.cells[k], off = (from.get(k) ?? 0) - (lift.get(k) ?? 0), cut0 = from.get(k) ?? 0
          const ls = lines[k].filter(l => l[0] >= cut0)
          if (!ls.length) continue
          const end = Math.max(...ls.map(l => l[1]))
          // 중첩 표 칸 줄은 줄 간격(pad)까지 이 쪽에 들어야 한다
          let at = ls.findIndex(l => c.marginT + l[1] + (l[2].pad ?? 0) - off > avail - c.marginB)
          if (at < 0) continue
          // 줄 간격만 들지 않는 줄 뒤에 캐시가 가른 칸 줄(brk)이 있으면 줄 바닥이 드는 데까지는 이 쪽이다(캐시가 그 줄들을 이 쪽에 담았다)
          const bare = ls.findIndex(l => c.marginT + l[1] - off > avail - c.marginB)
          const late = ls.findIndex((l, j) => j > at && (bare < 0 || j <= bare) && l[2].brk && l[2].nest?.cell !== undefined)
          if (late > at) at = late
          // 캐시가 가른 칸 안 표 여러 칸 행의 되돌아간 줄(brk)이 넘치는 자리보다 앞이면 거기서 가른다(한컴 2020 PDF: 양잠 별표 칸 안 표의
          // "나) 홍잠" 넷째 줄부터 다음 쪽, 행 높이로 흘리면 세 문단 아래에서 갈랐다)
          // 그렇게 갈라도 남은 칸 글이 이어지는 쪽 수가 같을 때만(흐름이 앞 쪽에서 한컴보다 늦게 시작한 표는 쪽을 하나 더 만든다)
          // 한 쪽에 드는 행에서 칸 글 줄의 되돌림이 넘치는 줄 두 줄 앞까지면 거기서 가른다: 흐름이 줄 높이를 한컴보다 덜 잰 쪽 바닥 줄(licbyl 고압가스
          // 재검사기간 별표 한컴 PDF: "차. 자동차용 압축천연가스" 줄부터 3쪽, 행 높이로 흘리면 다음 문단에서 갈랐다. licbyl 대기환경보전법 시행규칙
          // 자동차 등의 종류 별표 한컴 PDF 5쪽: 비고 "6의2." 둘째 줄부터 5쪽, 흐름은 두 줄 아래에서 넘쳤다). 쪽보다 높은 행의 되돌림은 옛
          // 캐시일 수 있어 흐름대로 둔다(rhwp issue1891·issue5966 한컴 2020 PDF). 다만 넘친 줄 바로 앞 줄이 되돌린 글자처럼 놓은 표 줄이고 본문 바닥에
          // 제 줄 간격보다 적게 남기고 들면 거기서 가른다(rhwp issue5782 방호장치 시험방법 별표 한컴 PDF 12쪽: 7행 "<표 1>" 줄이 54 남기고 들어 앞 쪽에
          // 두면 8~12행이 한 쪽에 모여 11쪽). 글 줄은 흐름대로다(issue5966 옛 캐시: 넘친 줄 바로 앞 되돌린 글 줄이 33·403·456 남김, 줄 간격 660.
          // issue1891: 1680·575 남김, 줄 간격 960·320)
          const tight = (j: number): boolean => j === at - 1 && !!c.paras[ls[j][2].para]?.inline?.length
            && avail - c.marginB - (c.marginT + ls[j][1] - off) < ls[at][0] - ls[j][1]
          // 쪽 높이 캐시의 되돌림이라도 이 쪽 조각 들머리에서 그 줄까지가 저장 vertpos(+1000)보다 짧으면 이미 이 쪽 줄이다: 앞 부분의 중첩 표가 쪽을
          // 넘겨 흐름이 그 쪽에 와 있다(table_giant_cell_overfill 표 7: 세 쪽에 걸친 중첩 표 끝 쪽 8000 아래 10132 에 저장된 빈 문단들, 한컴 PDF 40쪽)
          const brk = ls.findIndex((l, j) => j < at && l[0] > ls[0][0] && l[2].brk && (l[2].nest?.cell !== undefined || (!l[2].nest && ((j >= at - 2 && rowH[r] <= body) || tight(j) ||
            (pagedResets(c, body) && !(l[2].raw !== undefined && l[0] - cut0 <= l[2].raw + 1000))))))
          const span = (v: number): number => Math.ceil((end - v + c.marginT + c.marginB) / Math.max(1, body - contTop - outB))
          if (brk > 0 && span(ls[brk][0]) === span(ls[at][0])) at = brk
          allFit = false
          // 가를 줄이 지금 자리와 같은 데서 시작하면 이 쪽에 놓은 것이 없다(깨진 캐시의 같은 vertpos 줄: 쪽만 늘며 멈추지 않았다)
          if (at > 0 && ls[at][0] > cut0) placed = true
          else if (cut0 === 0) blocked = true
          const rep = ls[at][2].rep ?? 0
          cuts.push([k, ls[at][0], rep])
          rem = Math.max(rem, end - ls[at][0] + c.marginT + c.marginB + rep)
        }
        if (allFit) {
          // 칸 글은 다 들고 행 높이만 넘친다. 남는 높이가 크면(1000 넘게) 다음 쪽 맨 위 빈 조각으로 잇고, 아니면 이 쪽 바닥까지(렌더러와 같다).
          // 줄 캐시가 없는 글 칸은 놓일 자리를 모르니 다음 쪽에 드는 행이면 행째 다음 쪽(#369 8행 표 인쇄본: 칸 높이 12000 행이 다음 쪽 맨 위)
          const noCache = rowCells.some(k => !lines[k].length && t.cells[k].paras.some(p => p.text.trim()))
          if (noCache && !first && h <= body - contTop) { move(r); break }
          // 저장 표 높이(첫 쪽 몫)가 이 행 안에서 끝나면 한컴이 첫 쪽에서 가른 자리다(#381 한컴 2020 재저장본: 8행 표 저장 높이 57581 은 다섯째 행의
          // 9581 까지, 다음 쪽 조각 2419 아래 행 넷과 바깥 여백 뒤 앵커 줄 52019)
          const share = top + t.declared - y
          const shared = page === 0 && t.declared < total - 1000 && share > 0 && share <= avail
          // 그 몫에 글 든 칸마다 첫 줄(칸 위아래 여백 포함)이 들지 않으면 첫 쪽 조각에 놓인 글이 없어 행은 통째 다음 쪽이다. 칸 글은 세로 정렬과
          // 상관없이 든 조각 안에서 정렬한다(rhwp issue6764 1613000 항공교통관제사 보고서 한컴 2020 PDF 194·195쪽: 몫 1280 에 첫 줄 1282 인 "2.5" 행은
          // 195쪽 맨 위에 저장 1732 그대로. rhwp issue8149 rowfit 한컴 2020 PDF 29쪽: 몫 1295 에 첫 줄 1282 인 가운데 정렬 행 글은 29쪽 조각 가운데.
          // rhwp issue10242 울산 교육청 헌장 한컴 2020 PDF 15쪽: 몫 2353 의 가운데 정렬 행 글은 15쪽. rhwp aift 한컴 PDF 24쪽: 몫 6194 의 저장 칸 11753
          // 가운데 정렬 1×1 표 글은 24쪽)
          const texted = rowCells.filter(k => lines[k].length && t.cells[k].paras.some(p => p.text.trim()))
          if (shared && !first && texted.length && h <= body - contTop
            && texted.every(k => t.cells[k].marginT + Math.min(...lines[k].map(l => l[1])) + t.cells[k].marginB > share)) { move(r); break }
          if (h - avail > 1000 && h <= body - contTop && avail > 0) {
            if (startPage < 0) startPage = page
            if (textEnd < 0) textEnd = page
            const cut = shared ? share : avail
            next()
            h -= cut
            carry = [page, h]
            continue
          }
          h = avail
          break
        }
        if ((blocked || !placed) && !first) { move(r); continue }
        if (!placed) break
        if (startPage < 0) startPage = page
        for (const [k, v, rep] of cuts) {
          from.set(k, v)
          lift.set(k, rep)
          let list = cutAt.get(k)
          if (!list) cutAt.set(k, list = [])
          list.push([v, page + 1])
        }
        next()
        // 행 높이를 제 칸이 아니라 여러 행 칸이 정한 행(행 높이가 제 칸 저장 높이보다 100 넘게 크다)의 다음 쪽 조각은 남은 칸 줄과, 행 높이에서 이
        // 쪽에 둔 몫을 뺀 높이 가운데 큰 값이다(rhwp issue10286 민원 기준표 한컴 2020 PDF 24쪽: 2행 병합 칸 55875 가 정한 둘째 행 32167(제 칸 31647)
        // 중 22쪽 몫을 뺀 조각 뒤 셋째 행 54056 이 23쪽을 넘어 마지막 줄이 24쪽). 제 칸이 행 높이를 정한 행은 남은 칸 줄만(rhwp task2097 21217935
        // 심사 지표 한컴 2020 PDF 8쪽: 제 칸 18191 = 행 높이)
        const spanned = rowCells.length > 0 && t.cells.some(c => c.rowSpan > 1 && c.row <= r && r < c.row + c.rowSpan)
          && rowH[r] > Math.max(...rowCells.map(k => t.cells[k].height)) + 100
        h = spanned ? Math.max(rem, h - Math.max(0, avail)) : rem
        carry = [page, h]
      }
      rowPage.push(startPage < 0 ? page : startPage)
      rowEnd.push(textEnd < 0 ? page : textEnd)
    } else {
      if (!first && r >= hdr && y + h + (t.cellSplit ? 0 : outB + (page > 0 ? 100 : 20)) > body) move(r)
      else if (!first && !t.cellSplit && r >= hdr) {
        const end = groupEnd(r)
        if (end > r + 1 && y + rowY[end] - rowY[r] + outB > body && rowY[end] - rowY[r] <= body - contTop) move(r)
      }
      rowPage.push(page)
      rowEnd.push(page)
    }
    y += h
    first = false
  }
  // 쪽을 걸친 여러 행 칸의 저장 높이가 쪽 바닥 빈자리까지 담았으면 그 몫을 빼고 다시 흘린다(pagedSpanHeights)
  if (!paged && t.cellSplit && gaps.size) {
    const adj = pagedSpanHeights(t, gaps)
    if (adj.size && rowHeights(t, lines, adj).some((h, r) => h !== rowH[r])) return flowTableRows(t, top, body, slack, saved, adj)
  }
  // 줄마다 쪽: 행이 놓인 쪽, 칸 나눔으로 가른 줄은 가른 자리부터 다음 쪽
  const linePages = lines.map((ls, k) => ls.map(l => {
    let p = rowPage[t.cells[k].row] ?? 0
    for (const [v, pg] of cutAt.get(k) ?? []) if (l[0] >= v) p = pg
    return p
  }))
  // 흐름이 쪽을 넘기지 않은 칸 줄 되돌림: 한컴이 표를 다른 자리에 두고 짠 옛 캐시다(편람 큰글자 서식 표 다섯째 행: 칸 둘째 문단 뒤 되돌림, 한컴 PDF
  // 154쪽에 행째 놓임)
  const stale = bandBreaks(t.cells.map((c, k) => {
    const ps = linePages[k]
    const resets = lines[k].filter(l => l[2].brk && !l[2].nest).length
    return { row: c.row, rowSpan: c.rowSpan, col: 0, resets: ps.length ? Math.max(0, resets - (Math.max(...ps) - Math.min(...ps))) : 0 }
  }))
  // 캐시가 담지 않은 중첩 표로 키운 표도 표 뒤 문단의 저장 좌표를 믿지 않는다(캐시는 더 짧은 표를 보고 짰다)
  return {
    ...(stale ? { stale } : {}), ...(tall ? { rolled: true as const } : {}),
    rowPage, rowEnd, pages: page, top, end: y + outB, synthetic: synthetic || grown, lines, linePages,
    ...(share !== undefined ? { share } : {}), ...(carry && carry[0] === page ? { carry: carry[1] } : {}),
  }
}

/**
 * 첫 쪽 표 위(바깥 위 여백 아래, 본문 로컬). 한컴은 표에 밀린 앵커 줄을 저장 표 높이(sz, 쪽을 넘으면 첫 쪽 몫) 아래에 둔다:
 * 줄이 그 자리면 표 위 = 줄 − sz − 바깥 아래 여백. 아니면 문단 위(글 있는 문단은 앞 문단 끝, 글 없는 문단은 줄 자리) + 세로 오프셋
 * (렌더러 쪽 프리패스와 같은 규칙). floor = 같은 쪽 앞 문단 글 미는 표의 바닥이나 앞 글 줄 바닥: 그 위로 올라가는 자리는 앵커 줄이 표 아래라는
 * 근거가 아니다(한컴 PDF: 27행 표 바로 뒤 쪽 바닥 앵커 줄 72749 의 23096 표는 다음 쪽 맨 위. rhwp issue1891 한컴 2020 PDF: 쪽 바닥 앵커 줄
 * 71505 의 15316 표를 앵커 줄 위에 두면 앞 제목 줄들과 겹친다, 표는 다음 쪽 맨 위. 글 없는 표 앵커 문단만 앞에 있으면 막지 않는다: hwpspec)
 * 세로 오프셋을 준 표가 앵커 줄을 문단 위(앞 문단 끝) + 오프셋 + 표 높이만큼 밀지 않았으면 줄 위에 둘 수 없다(표는 문단 위 + 오프셋보다 위로
 * 가지 않는다): 쪽을 넘는 표의 저장 높이는 첫 쪽 몫이라 줄 − 저장 높이 자리가 앞 표와 겹쳐도 맞아 보인다(rhwp issue5679 위임전결규정 한컴 2020
 * PDF 50쪽: 14 표 아래 47887 줄 "15-1. 심사기획과" 의 오프셋 2163 인 표, 첫 쪽 몫 19682). 오프셋 없는 표는 앞 문단 끝을 믿지 않는다(문단 위가
 * 앞 표 앵커 줄 끝이라 표보다 위일 수 있다: rhwp issue1937·issue5966, 편람)
 */
export function flowTop(segV: number, paraTop: number, hasText: boolean, t: { declared: number; outTop: number; outBottom: number; vertOffset: number }, floor = 0, spaceBefore?: number): number {
  const pushed = t.vertOffset <= 0 || segV - paraTop >= t.vertOffset + t.outTop + t.declared + t.outBottom - 100
  if (pushed && segV - (t.outTop + t.declared + t.outBottom) >= -100 && segV - t.declared - t.outBottom - t.outTop >= floor - 100) return segV - t.declared - t.outBottom
  // 밀리지 않은 줄의 오프셋 표는 문단 위에서 오프셋만큼(글 없는 문단의 줄이 앞 표에 밀려 내려가 있어도: licbyl 후천성면역결핍증검사확인서 한컴
  // PDF 1쪽, 오프셋 36247 의 뒤쪽 서식 표는 앞쪽 표에 밀린 줄 33863 이 아니라 문단 위에서)
  // 문단 위 간격을 알면 문단 위는 첫 줄 − 위 간격이다(앞 문단 끝 paraTop 은 앞 문단 아래 간격을 담지 않는다. rhwp issue6764 1613000 항공교통관제사
  // 보고서 한컴 2020 PDF 152쪽: 앞 문단 끝 5252, 아래 간격 1800, 위 간격 3000 인 앵커 줄 10052 의 288행 표는 7052 에서 시작한다. 195쪽: 글 있는
  // 앵커 문단 첫 줄 10800 − 3000 에 오프셋 6485 인 105행 표). 앞 문단 아래 간격이 있는 자리(첫 줄 − 위 간격이 앞 문단 끝보다 아래)만 본다: 쪽 첫
  // 문단(paraTop 0)과 앞 문단 끝 바로 위 간격 아래에 저장된 줄은 줄 자리 그대로다(rhwp task2287 교육과정 지도 한컴 2022 PDF 415쪽: 쪽 나누기 문단
  // 줄 15000 의 표. 2025 행정업무운영 편람 한컴 PDF 49·50쪽: 앞 문단 끝 36436 + 위 간격 700 인 줄 37136 의 한글 맞춤법 표, 셋째 행 50쪽)
  const lead = spaceBefore !== undefined && spaceBefore > 0 && paraTop > 0 && segV - spaceBefore > paraTop + 100 ? segV - spaceBefore
    : hasText || !pushed ? Math.min(paraTop, segV) : segV
  return Math.max(lead + t.outTop + t.vertOffset, floor > 0 ? floor + t.outTop : 0)
}

/**
 * flowTop 의 floor 하나 더: 앵커 줄이 같은 쪽 앞 글 미는 표의 잰 바닥 바로 위(1000 안)에 저장됐으면 앞 표 바닥. 캐시는 앞 표를 저장 높이로 보고
 * 그 바닥에 앵커 줄을 적었는데 앞 표가 칸 안 그림으로 자랐다: 표는 서로 겹쳐 놓이지 않으니 뒤 표는 자란 앞 표 아래에서 시작한다(rhwp issue8627
 * 한컴 2020 PDF: 연이은 글 없는 문단의 1×2 표 둘, 뒤 표 앵커 줄 54959 는 자란 앞 표 바닥 55318 바로 위. 뒤 표를 줄 − 표 높이 39921 에 두면 앞
 * 표와 거의 포개진다). 줄이 앞 표 바닥 아래면 보지 않는다(쌓인 서식 표: rhwp issue3587 앞 표 바닥 76167 아래 줄 76450)
 */
export function overlapFloor(f: { page: number; y: number } | undefined, page: number, segV: number): number {
  return f && f.page === page && segV < f.y && f.y - segV <= 1000 ? f.y : 0
}

/**
 * 줄 위가 되감기지 않고 쪽 위(pageTop)에서 본문 높이를 넘었나. 쪽을 나누지 않고 이어 적은 합성 캐시(줄 표지 bit 31, 다른 도구가 만든 줄)는
 * 본문 높이에서 가른다(rhwp issue9807 narrow-portrait 한컴 2020 PDF 6쪽: 본문 57528 에 1600 간격 줄을 되감김 없이 0~80000 까지 적은 한 문단).
 * 부르는 쪽은 합성 캐시 줄과 글 있는 문단만 본다: 한컴 캐시는 본문 바닥 아래 줄도 같은 쪽에 적는다(rhwp task2430 1382000 조사 계획 한컴 2020
 * PDF 12쪽: 본문 67182 아래 68059 빈 문단 둘. 온새미로 본교재 한컴 2020 PDF: 본문 67185 아래 67412·71012 의 보기 문단이 같은 쪽). 쪽 첫 줄
 * (v = pageTop)은 가르지 않는다
 */
export function pastBody(v: number, vs: number, prevV: number, pageTop: number, body: number): boolean {
  return body > 0 && vs > 0 && v > prevV && v > pageTop && v - pageTop >= body
}

/**
 * 글 없는 문단의 문단 기준·위 정렬·쪽 영역 안·위아래 배치 개체(그림·도형)가 첫 줄 자리에서 본문 아래 끝을 넘나. 한컴은 개체만 다음 쪽 본문 맨 위에
 * 그린다(본문보다 높아도 같다. rhwp issue9528 oversized_para_picture 한컴 2020 PDF 3쪽: 본문 71431 의 2쪽 67000 줄에 높이 73133 포스터, 3쪽은
 * 포스터만). 이미 본문 맨 위에서 시작하거나 위로 당긴 개체는 옮기지 않는다. 구역 끝 문단만 본다(next = 뒤 문단 첫 줄, 없으면 undefined): 뒤 문단이
 * 있으면 캐시가 답을 담았다. 개체를 옮겼으면 뒤 문단이 되감겨 그 되감김이 쪽을 세고, 되감기지 않았으면 한컴은 개체를 그 쪽에 두었다(rhwp
 * 143E433F 한컴 PDF 1쪽: 48603 의 그림 26361 이 본문 67181 을 넘어도 뒤 문단 59311 과 같은 쪽). prevEnd = 앞 줄 끝: 줄이 앞 줄 끝에서 개체 높이만큼 내려가 있으면 개체에 밀린 줄이라 개체는 그 위에 들었다(rhwp issue8688 심결 보고서 한컴
 * 2024 PDF 15쪽: 앞 줄 끝 3580 아래 높이 35296 그림, 줄 39036)
 */
export function floatPastBody(v0: number, objs: Array<{ vertOffset: number; height: number; outTop: number; outBottom: number }>, body: number, next: number | undefined, prevEnd: number): boolean {
  if (body <= 0 || next !== undefined) return false
  return objs.some(o => {
    const d = o.vertOffset + o.outTop + o.height + o.outBottom
    return o.vertOffset >= 0 && v0 + o.vertOffset > 0 && v0 + d > body && !(v0 > prevEnd && v0 - prevEnd >= d - 100)
  })
}

/**
 * 통째 다음 쪽으로 옮긴 표(rowPage[0] = 1)와 같은 쪽 넘김을 앵커 문단 줄 되감김이 이미 셌나: 되감긴 줄이 표 바로 아래(표 끝 + 바깥 아래 여백,
 * 100 안)에 저장됐다(rhwp issue9698 moved_table_tail_line 한컴 2020 PDF 4쪽: 19행 표 30058 + 여백 566 아래 둘째 줄 30624). 그 표는 쪽을 더하지 않는다
 */
export function movedWithLine(flow: TableFlow, outBottom: number, segs: Array<{ v: number }>): boolean {
  return flow.rowPage[0] === 1 && flow.pages === 1 && segs.some((s, n) => n > 0 && s.v < segs[n - 1].v && Math.abs(s.v - (flow.end + outBottom)) <= 100)
}

/**
 * flowTop 의 floor: 같은 쪽 앞 문단의 글 미는 표가 본문 바닥까지 찼으면(바닥이 본문 바닥 1000 안) 그 바닥, 아니면 0.
 * 쪽 중간에서 끝난 앞 표는 보지 않는다: 한컴 저장본은 앵커 줄을 표 아래에 두는 자리가 행 높이로 잰 앞 표와 겹치기도 한다(한컴 문서 형식 설명서)
 */
export function fullFloor(f: { page: number; y: number } | undefined, page: number, body: number): number {
  return f && f.page === page && f.y >= body - 1000 && f.y <= body + 100 ? f.y : 0
}

/**
 * 행 높이로 흘리지 못한 표(행 높이 근거가 없거나 한 쪽보다 높은 행)가 쪽을 넘었을 수 있나 (#373). top = 표 위(본문 로컬).
 * 한컴은 쪽을 넘은 표의 저장 높이(sz)에 첫 쪽 몫을 적으니, 저장 높이를 모르거나 표 위에서 그만큼 내려간 자리가 본문 바닥 근처(1000 안)면
 * 행 쪽을 모른다. 본문 중간에서 끝나는 표는 한 쪽 안이다
 */
export function mayCrossPage(t: FlowTable, top: number, body: number): boolean {
  return !(t.declared > 0) || top + t.declared + t.outBottom >= body - 1000
}

/**
 * 본문 표를 놓고 흘린다. 반환 shift 는 표가 시작하는 쪽이 앵커 문단 쪽에서 몇 쪽 앞인지(0 또는 1).
 * - 같은 문단의 앞 표가 쪽을 넘었으면 그 표 바닥(chainTop)부터
 * - 새 쪽 첫 문단에 앵커한 표를 앞 쪽 끝(앞 문단 끝 prevEnd)에서 흘렸을 때 앵커 줄 바로 위에서 끝나면 한컴이 앞 쪽 끝에서 시작해 넘긴 표다.
 *   한컴은 앵커 줄을 표 끝 아래에 저장한다(렌더러 쪽 프리패스와 같은 규칙. rhwp 서식: 앞 쪽 끝에서 시작한 4행 표 뒤 앵커 줄 12924).
 *   행 높이로 흘린 끝이 줄과 어긋나도(칸 글 높이를 덜 잰 표) 저장 높이(첫 쪽 몫)가 앞 쪽 끝에서 본문 바닥까지 차면(firstShareFills) 같은 표다:
 *   줄이 흘린 끝 아래면 흘린 대로, 행 높이로 못 흘린 표는 줄이 첫 쪽 몫보다 위일 때(이 쪽 맨 위에서 시작한 표 아래 줄일 수 없다) 흐름 없이
 *   shift 1 만 낸다(rhwp issue6718 한컴 2020 PDF: 6쪽 끝 54060 에서 시작한 틀, 앵커 줄 37430 은 흘린 끝 34830 아래. rhwp pr-1674 한컴 2020 PDF:
 *   5쪽 27633 에서 시작해 7쪽까지 간 3행 틀, 앵커 줄 23949)
 * - 같은 쪽 앞 문단 뒤 글 없는 앵커 문단(sameTop = 앞 문단 끝)의 줄이 그 자리 아래 표를 품을 수 없는 높이(저장 표 높이보다 위)에 저장됐고, 앞 문단 끝에서
 *   흘린 표가 쪽을 넘어 그 줄 자리 바로 위에서 끝나면 줄은 표가 넘어간 뒤 쪽에 있다(줄 vertpos 가 앞 줄보다 커 쪽 되돌림으로 보이지 않는다. #381 한컴 2020
 *   재저장본 PDF: 8행 표 앵커 줄 52019 는 행 4/4 로 넘어간 2쪽, 줄 자리에서 흘리면 0/6/2 였다). 끝이 줄과 맞지 않으면 줄 아래에 매단 표다(rhwp issue_1133
 *   한컴 PDF: 앞 문단 표 아래 줄 27262 에서 시작한 8행 표)
 * - 아니면 flowTop 자리부터
 */
/**
 * 글 없는 앵커 문단에 글 미는 표가 여럿이면 한컴은 표를 문단 위부터 차례로 쌓고 앵커 줄을 마지막 표 아래(그 표가 끝나는 쪽)에 저장한다.
 * 문단 위(paraTop)에서 차례로 흘린 표가 쪽을 넘고 마지막 표 끝이 앵커 줄 자리와 300 안으로 맞으면 참: 첫 표는 문단 위에서, 뒤 표는 앞 표
 * 아래에서 시작한다(rhwp issue6946 한컴 2020 PDF: 별지 제5호서식 앞쪽 표 5쪽, 뒤쪽 표 6쪽, 앵커 줄 65959 는 뒤쪽 표 아래. 첫 표를 앵커 줄
 * 자리에 두면 첫 행만 5쪽이고 나머지가 6쪽이었다). 마지막 표 아래에 앵커 줄(높이 lineH)이 들지 않으면 줄은 다음 쪽 맨 위(vertpos 0)다(같은
 * 문서 별지 제8호서식 앞·뒤 두 표 7·8쪽, 글자처럼 놓은 제19호서식 표를 담은 앵커 줄 9쪽).
 * starts = 쌓기 시작 자리 후보(차례로 본다): 새 쪽 첫 문단이면 앞 쪽 끝(page −1, placeTable 의 prevEnd 와 같다), 그다음 문단 위(page 0).
 * 돌려주는 값: 첫 표 위·쪽(문단 쪽에서 센 차이), moved = 앵커 줄이 마지막 표 뒤 쪽으로 넘어갔다. 쌓은 표가 아니면 null.
 * 세로 오프셋을 준 표가 있으면 호출부가 exact 로 부른다: 오프셋 없이 쌓은 마지막 표 끝이 앵커 줄과 맞을 때만 쌓은 표다(오프셋은 앞 표 아래로 묻힌다.
 * rhwp issue3587 연구 노트 cp-02 한컴 2020 PDF 4쪽: 머리 표·오프셋 −6937 본문 표·오프셋 1275 바닥 표를 쌓은 높이 76450 = 세 문단의 앵커 줄, 서식마다 한 쪽)
 */
export function stackFits(fts: FlowTable[], starts: Array<{ top: number; page: number }>, segV: number, lineH: number, body: number, slack: number, exact = false): { top: number; page: number; moved: boolean } | null {
  for (const s of starts) {
    let y = s.top, pages = 0, ok = true
    for (const t of fts) {
      const f = flowTableRows(t, y + t.outTop, body, slack)
      if (!f) { ok = false; break }
      pages += f.pages
      y = f.pages ? f.end : f.end + t.outBottom
    }
    if (!ok) return null
    if (pages > 0 && Math.abs(y - segV) <= 300) return { ...s, moved: false }
    if (!exact && segV === 0 && y + lineH > body) return { ...s, moved: true }
  }
  return null
}

/**
 * 같은 문단에서 쪽을 넘지 않은 앞 글 미는 표 뒤의 글 미는 표가 제 자리에서 본문에 들지 않고 한 쪽에는 들어 다음 쪽 맨 위로 가나.
 * 앵커 줄이 앞 표에 밀려 저장됐으면(줄 = 앞 표 바닥 prevBottom) 이 표는 줄을 밀지 않았다. 앞 표 아래(줄 자리)에 쌓이니 거기서 남은 자리를 본다
 * (#399 제안요청서 한컴 저장본: 표 셋 문단의 줄 72305 = 첫 표 바닥, 둘째 표 29873 은 남은 3380 에 안 들어 다음 쪽 맨 위, 셋째 표는 그 아래.
 * 줄을 둘째 표가 민 자리로 보면 다 앵커 쪽이었다). 아니면 줄이 문단 위에서 이 표 높이만큼 내려가지 않은 표만 제 자리(flowTop)에서 본다.
 * 돌려주는 값: "below" = 앞 표 아래에 쌓여 넘어간 표(앵커 쪽 뒤 빈 문단은 앵커 줄 아래 앵커 쪽 바닥에 남는다), "own" = 제 자리에서 넘어간 표, null = 넘어가지 않는다
 */
export function followerNextPage(t: FlowTable & { vertOffset: number }, o: {
  segV: number; paraTop: number; hasText: boolean; body: number; floor: number; prevBottom?: number; prevSum?: number; prevTableBottom?: number
}): "below" | "own" | null {
  const whole = t.outTop + t.declared + t.outBottom
  if (whole > o.body) return null
  // 줄 − 앞 표들(prevSum) = 쌓기 시작 자리가 문단 위(앞 줄 끝, 앞 문단 표 바닥이 더 아래면 그 바닥)와 맞아야 줄이 앞 표들에 밀린 것이다
  // (한컴 PDF: 외교부 인사 보도자료 끝 문단의 표 둘은 앞 줄 끝부터 쌓여 줄 67819 = 둘 바닥, 둘 다 1쪽. 맞는지 보지 않으면 둘째 표를 2쪽으로 넘겼다)
  const start = o.segV - (o.prevSum ?? 0), target = Math.max(o.paraTop, o.prevTableBottom ?? 0)
  if (o.prevBottom !== undefined && Math.abs(o.prevBottom - o.segV) <= 100 && Math.abs(start - target) <= 300) return o.segV + whole > o.body ? "below" : null
  return o.segV - o.paraTop < whole - 100 && flowTop(o.segV, o.paraTop, o.hasText, t, o.floor) + t.declared + t.outBottom > o.body ? "own" : null
}

/** 앞 쪽 끝(prevEnd)에서 시작한 표의 저장 높이(첫 쪽 몫)가 본문 바닥 근처(1000 안, mayCrossPage 와 같은 폭)까지 찬다 */
function firstShareFills(t: FlowTable & { vertOffset: number }, prevEnd: number, body: number): boolean {
  const bottom = prevEnd + t.outTop + t.vertOffset + t.declared
  return t.declared > 0 && bottom >= body - 1000 && bottom <= body + 100
}

export function placeTable(t: FlowTable & { vertOffset: number; pageRel?: boolean }, o: {
  segV: number; paraTop: number; hasText: boolean; body: number; slack: number; chainTop?: number; prevEnd?: number; floor?: number; sameTop?: number; spaceBefore?: number
}): { flow?: TableFlow; shift: number } | null {
  // 쪽 기준 위 정렬 표는 앵커 문단 쪽의 본문 위에서 세로 오프셋만큼 아래다(문단 자리와 상관없다)
  if (t.pageRel) {
    const flow = flowTableRows(t, t.vertOffset + t.outTop, o.body, o.slack)
    return flow && { flow, shift: 0 }
  }
  if (o.chainTop !== undefined) {
    const flow = flowTableRows(t, o.chainTop + t.outTop, o.body, o.slack)
    return flow && { flow, shift: 0 }
  }
  if (o.prevEnd !== undefined) {
    const back = flowTableRows(t, o.prevEnd + t.outTop, o.body, o.slack)
    if (back && back.pages >= 1 && Math.abs(back.end - o.segV) <= 300) return { flow: back, shift: 1 }
    if (firstShareFills(t, o.prevEnd, o.body)) {
      if (back && back.pages >= 1 && o.segV > back.end - 300) return { flow: back, shift: 1 }
      if (!back && o.segV < t.outTop + t.vertOffset + t.declared) return { shift: 1 }
    }
  }
  if (o.sameTop !== undefined && o.segV > o.sameTop + 100 && o.segV - (t.outTop + t.declared + t.outBottom) < -100) {
    const back = flowTableRows(t, Math.max(o.sameTop + t.outTop + t.vertOffset, (o.floor ?? 0) > 0 ? o.floor! + t.outTop : 0), o.body, o.slack)
    if (back && back.pages >= 1 && Math.abs(back.end - o.segV) <= 300) return { flow: back, shift: 0 }
  }
  const atLine = flowTableRows(t, flowTop(o.segV, o.paraTop, o.hasText, t, o.floor), o.body, o.slack)
  // 위 간격을 아는 문단의 표가 쪽을 넘으면 문단 위(첫 줄 − 위 간격)에서 흘린다(flowTop spaceBefore). 한 쪽에 드는 표는 줄 자리 그대로 둔다: 뒤 문단 줄과
  // 표 바닥을 견주는 판정(overlapFloor)이 줄 자리에 놓은 표로 맞춰져 있다(rhwp issue8627 한컴 2020 PDF 2쪽: 위 간격 500 문단의 1×2 표 둘)
  const spaced = o.spaceBefore ? flowTableRows(t, flowTop(o.segV, o.paraTop, o.hasText, t, o.floor, o.spaceBefore), o.body, o.slack) : null
  const flow = spaced && (spaced.pages >= 1 || (atLine?.pages ?? 0) >= 1) ? spaced : atLine
  // 줄 아래에 매단 표인데 저장 표 높이(첫 쪽 몫)가 줄 자리에서 흘린 첫 쪽 몫과 다르고, 앞 문단 끝에서 흘리면 첫 쪽 몫이 저장 높이와 맞으면 표는 앞 문단
  // 끝(줄 앞 문단 위 간격보다 위)에서 시작한다(korea-kr 국제스포츠대회 보도자료 한컴 2024 PDF: 위 간격 1000 문단의 14행 표, 첫 쪽 몫 40494 = 넷째 행까지,
  // 줄 자리에서 흘리면 넷째 행이 420 넘쳐 다음 쪽으로 밀려 7쪽이었다)
  if (flow && flow.pages >= 1 && o.sameTop !== undefined && o.segV > o.sameTop && Math.abs((flow.share ?? -1) - t.declared) > 20) {
    const up = flowTableRows(t, Math.max(o.sameTop + t.outTop + t.vertOffset, (o.floor ?? 0) > 0 ? o.floor! + t.outTop : 0), o.body, o.slack)
    if (up && up.pages >= 1 && up.share !== undefined && Math.abs(up.share - t.declared) <= 20) return { flow: up, shift: 0 }
  }
  return flow && { flow, shift: 0 }
}

/**
 * #381: 한컴이 표 아래 빈 앵커 줄을 다음 쪽 맨 위에 저장했다. 앞 쪽(space = 앞 문단 끝 아래 남은 본문)에 표와 바깥 여백까지 들어가지만
 * 앵커 줄(lineHeight) 한 개가 모자라며, 한 줄 칸의 줄 간격까지 더한 전체 행 높이가 저장 높이와 정확히 맞을 때만 인정한다.
 * 여러 쪽 표의 저장 높이는 첫 쪽 몫일 수 있으므로 저장 높이만으로 판정하지 않는다. 표 배치와 문단 내용은 형식별 호출부가 본다
 */
export function anchorLineSpills(ft: FlowTable, space: number, lineHeight: number): boolean {
  const left = space - ft.outTop - ft.declared - ft.outBottom
  if (left < 0 || left >= lineHeight || ft.declared <= 0) return false
  const heights = new Map<number, number>()
  for (const c of ft.cells) {
    if (c.rowSpan !== 1 || c.paras.length !== 1 || c.paras[0].segs.length !== 1) return false
    const s = c.paras[0].segs[0]
    if (s.v !== 0 || s.vs <= 0 || s.sp < 0 || s.hs <= 0 || s.hs > c.textWidth) return false
    const height = Math.max(c.height, c.marginT + s.vs + s.sp + c.marginB)
    heights.set(c.row, Math.max(heights.get(c.row) ?? 0, height))
  }
  return heights.size === ft.rows && [...heights.values()].reduce((sum, h) => sum + h, 0) === ft.declared
}

/**
 * IR 표 칸에 행 쪽 표시(CELL_PAGES)를 단다. 쪽별 사영(splitPageTables)이 쪽이 바뀌는 행에서 표를 가른다. 여러 행 칸은 시작 행 쪽.
 * 행 수가 원본 행 수와 다르면(격자가 줄거나 늘면) 자리를 모르니 달지 않고 칸에 짐작 표시만 둔다(행별 쪽 범위의 근거, #373).
 * 프리패스가 여러 쪽에 걸친다고 셌지만 행 쪽을 모르는 표는 빈 목록으로 온다. rowEnds: 칸 나눔으로 칸 글이 다음 쪽까지 이어진 행의 끝 쪽
 */
export function markRowPages(table: IRTable, rowPages: number[], rowEnds?: number[]): void {
  if (table.rows !== rowPages.length) {
    for (const row of table.cells) for (const cell of row ?? []) if (cell) PAGE_GUESSES.add(cell)
    return
  }
  for (let r = 0; r < table.rows; r++) for (const cell of table.cells[r] ?? []) {
    if (cell && !CELL_PAGES.has(cell)) CELL_PAGES.set(cell, rowPages[r])
    if (cell && rowEnds && rowEnds[r] > rowPages[r]) CELL_END_PAGES.set(cell, rowEnds[r])
  }
}

/** 섹션 근사로 되돌린 문서: 프리패스가 단 조판 쪽 표시를 걷는다(블록 쪽은 섹션 번호라 섞이면 틀 풀기·쪽별 사영이 어긋난다) */
export function clearRowPages(blocks: IRBlock[]): void {
  for (const b of blocks) if (b.type === "table" && b.table) for (const row of b.table.cells) for (const cell of row ?? []) if (cell) {
    CELL_PAGES.delete(cell)
    CELL_PARA_PAGES.delete(cell)
    if (cell.blocks?.length) clearRowPages(cell.blocks)
  }
}

/** 머리 행 반복(HWPX tbl repeatHeader, HWP5 TABLE 속성 bit 2)이 켜진 표의 머리 칸. 한컴은 이 표가 쪽을 넘을 때만 쪽마다 머리 행을 다시 찍는다 */
const REPEAT_HEADER_CELLS = new WeakSet<IRCell>()

/**
 * 머리 행 반복 표가 이어진 쪽마다 다시 찍는 머리 행 수. 머리 행 = 맨 위부터 이어진, 머리 칸(HWPX tc header, HWP5 칸 속성)이
 * 하나라도 걸친 행. 그 행들에서 시작한 칸이 아래로 걸치면 그 행까지 넣는다(걸친 칸을 잘라 되풀이할 수 없다). 모든 행이면 0.
 * 한컴 인쇄본: 머리 칸 1개 + 보통 칸 여럿인 첫 행도 행째 되풀이, 첫 행에 머리 칸이 없으면 되풀이하지 않는다. 글로 머리 행을 짐작하지 않는다
 * @param starts 칸마다 시작 행·행 병합·머리 칸 여부(병합에 덮인 자리는 넣지 않는다)
 */
export function headerRowCount(rows: number, starts: { row: number; rowSpan: number; header: boolean }[]): number {
  const headerRow = new Array<boolean>(rows).fill(false)
  for (const c of starts) if (c.header) for (let k = c.row; k < Math.min(rows, c.row + c.rowSpan); k++) headerRow[k] = true
  let hdr = 0
  while (hdr < rows && headerRow[hdr]) hdr++
  for (let reach = hdr; hdr > 0; hdr = reach) {
    for (const c of starts) if (c.row < hdr) reach = Math.max(reach, Math.min(rows, c.row + c.rowSpan))
    if (reach === hdr) break
  }
  return hdr < rows ? hdr : 0
}

/** 머리 행 반복 표의 머리 행 칸(병합에 덮인 자리의 빈 칸 객체까지)을 기억한다. 행 수는 headerRowCount */
export function markRepeatHeader(table: IRTable): void {
  // 빌더는 병합에 덮인 자리에 빈 칸 객체를 둔다: 걸친 칸의 일부라 시작 칸에서 뺀다
  const covered = table.cells.map(row => (row ?? []).map(() => false))
  const starts: { row: number; rowSpan: number; header: boolean }[] = []
  for (let r = 0; r < table.rows; r++) (table.cells[r] ?? []).forEach((cell, c) => {
    if (!cell || covered[r][c]) return
    starts.push({ row: r, rowSpan: cell.rowSpan, header: !!cell.isHeader })
    for (let dr = 0; dr < cell.rowSpan; dr++) for (let dc = 0; dc < cell.colSpan; dc++) if (covered[r + dr]?.[c + dc] === false) covered[r + dr][c + dc] = true
  })
  const hdr = headerRowCount(table.rows, starts)
  for (let r = 0; r < hdr; r++) for (const cell of table.cells[r] ?? []) if (cell) REPEAT_HEADER_CELLS.add(cell)
}

/** 표 맨 위의 반복 머리 행 수 (markRepeatHeader 가 기억한 칸으로 된 행) */
function repeatHeaderRows(t: IRTable): number {
  let hdr = 0
  while (hdr < t.rows && (t.cells[hdr] ?? []).length > 0 && (t.cells[hdr] ?? []).every(c => !c || REPEAT_HEADER_CELLS.has(c))) hdr++
  return hdr < t.rows ? hdr : 0
}

/**
 * HWP·HWPX 쪽별 사영: 쪽을 넘는 표를 행이 놓인 쪽마다 가르고(splitPageTables), 머리 행 반복 표는 이어진 쪽 조각 앞에 머리 행을 다시 붙인다.
 * 인쇄본처럼 쪽마다 머리 행이 있다. 문서 blocks 는 건드리지 않고 새 배열만 낸다
 */
export function splitRowPagedTables(blocks: IRBlock[]): IRBlock[] {
  return blocks.flatMap(b => {
    const parts = splitPageTables([b])
    if (parts.length < 2 || b.type !== "table" || !b.table) return parts
    const hdr = repeatHeaderRows(b.table)
    if (!hdr) return parts
    const head = b.table.cells.slice(0, hdr)
    return parts.map((p, k) => {
      if (!k || !p.table || repeatHeaderRows(p.table)) return p
      const table: IRTable = { ...p.table, rows: p.table.rows + hdr, cells: head.concat(p.table.cells) }
      HEADER_COPIES.set(table, hdr)
      return { ...p, table }
    })
  })
}

/** 글이 표 옆에 드는 최소 틈(렌더러 SIDE_GAP_MIN 과 같은 값) */
export const SIDE_GAP_MIN = 1440

/** 표(바깥 여백 포함 [왼쪽, 오른쪽]) 옆 틈: 왼쪽·오른쪽 중 넓은 쪽 */
export function sideGap(left: number, right: number, bodyW: number): number {
  return Math.max(left, bodyW - right)
}

/** 본문 높이: 용지 높이에서 위·머리말·아래·꼬리말 여백(위아래 제본 여백 포함)을 뺀다. 가로 용지(세로 치수로 저장)는 너비가 높이다. 저장 너비가 높이보다
 *  커도 같다(render/section-prep.ts readSectionGeom: rhwp issues/2809 주보 한컴 2020 PDF) */
export function bodyHeight(g: { width: number; height: number; landscape: boolean; top: number; bottom: number; header: number; footer: number; gutterTop: number }): number {
  const ph = g.landscape ? g.width : g.height
  return ph - g.top - g.header - g.bottom - g.footer - g.gutterTop
}
