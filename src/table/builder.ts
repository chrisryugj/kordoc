/**
 * 2-pass colSpan/rowSpan 테이블 빌더 및 Markdown 변환.
 * 나눈 모듈: IRBlock[] → Markdown·표 GFM/HTML 은 markdown.ts, 출력 글 이스케이프·정리는 md-escape.ts(여기서 다시 내보낸다)
 */

import type { CellContext, IRBlock, IRCell, IRTable, ParseWarning } from "../types.js"
import { CELL_PAGES, applyCellParaPages, paraPager } from "./layout-frames.js"
export { gfmCellMarkdown, escapeGfm, escapeBlockStart, escapeLiteralDollar, sanitizePua, sanitizeText, JOINED_CELL_TEXTS } from "./md-escape.js"
export { flattenStructuredListItems, assignTableIds, blocksToMarkdown, forPlainMarkdown, isEmptyColumnTable, showEmptyColumnTables, hasStructuredCellContent, noteSuffix, noteTableHtml, visibleText, escapeHtmlCellText, hasInlineCellBlocks, cellToMarkdown, literalLabel } from "./markdown.js"
export type { MarkdownOptions } from "./markdown.js"

/** 테이블 열 수 상한 — 한국 공공문서 기준 충분한 값 */
export const MAX_COLS = 200
/** 테이블 행 수 상한 — 메모리 폭주 방지 */
export const MAX_ROWS = 10000
/** 표 칸 수 상한 (행 상한 × 열 상한) — 열이 적은 긴 시트는 이 예산 안에서 행 상한을 늘린다 (`maxRows`) */
export const MAX_TABLE_CELLS = MAX_ROWS * MAX_COLS

/**
 * 격자 칸 수(행 × 열)가 셀 수의 이 배를 넘는 표는 세우지 않는다(파서가 칸 글을 문단으로 낸다, HWP3·HWP5·HWPX). 셀마다 행·열 자리를
 * 하나씩 엇갈리게 둔 계단꼴 표(손상·악성 파일)는 셀 n 개로 n × n 격자(상한 1만 × 200)를 세웠다(셀 1만 개 표 하나가 칸 200만).
 * 코퍼스 표는 많아야 HWP3 8.3배(656개)·HWP5 14.1배(10,976개)·HWPX 15.4배(14,200개), 문서 하나의 격자 누계는 많아야 52,770칸이다
 */
export const SPARSE_GRID_RATIO = 64

/** 문서 하나의 표 격자 칸 예산. 파서가 문서마다 하나 만든다(newTableCellBudget) */
export interface TableCellBudget {
  /** 지금까지 세운 표 격자 칸 수 누계 */
  used: number
  /** 세우지 않은 표 수 (격자가 셀 수에 비해 지나치게 크거나 누계가 MAX_TABLE_CELLS 를 넘었다) */
  refused: number
}

export const newTableCellBudget = (): TableCellBudget => ({ used: 0, refused: 0 })

/**
 * 셀 cells 개로 격자 area 칸 표를 세워도 되나. 격자가 셀 수의 SPARSE_GRID_RATIO 배 안이고 문서 누계가 MAX_TABLE_CELLS 안이면
 * 누계에 더하고 true, 아니면 refused 를 세고 false. 종전엔 문서 단위 예산이 없어 표마다 200만 칸이 표 수만큼 곱해졌다
 */
export function claimTableCells(budget: TableCellBudget, area: number, cells: number): boolean {
  if (area > SPARSE_GRID_RATIO * Math.max(1, cells) || budget.used + area > MAX_TABLE_CELLS) {
    budget.refused++
    return false
  }
  budget.used += area
  return true
}

/** 칸 예산에 걸려 세우지 않은 표의 칸 글 → 문단(칸 차례대로, 빈 칸은 뺀다). 표 자리에 글을 남긴다(글 손실 금지) */
export function refusedTableParagraphs(rows: CellContext[][], pageNumber?: number): IRBlock[] {
  const out: IRBlock[] = []
  for (const row of rows) {
    for (const cell of row) {
      const text = cell.text.trim()
      if (text) out.push(pageNumber === undefined ? { type: "paragraph", text } : { type: "paragraph", text, pageNumber })
    }
  }
  return out
}

/** 세우지 않은 표가 있으면 문서 경고 하나 */
export function tableBudgetWarning(budget: TableCellBudget): ParseWarning | undefined {
  if (!budget.refused) return undefined
  return {
    code: "TRUNCATED_TABLE",
    message: `표 ${budget.refused}개는 격자 칸 수가 셀 수의 ${SPARSE_GRID_RATIO}배를 넘거나 문서 표 칸 예산(${MAX_TABLE_CELLS})을 넘어 표 대신 칸 글을 문단으로 냈습니다`,
  }
}

export interface BuildTableOptions {
  /** 행 수 상한 (기본 MAX_ROWS). 시트 파서가 열 수에 맞춰 칸 예산(MAX_TABLE_CELLS) 안에서 늘린다 (xlsx/sheet-blocks.ts) */
  maxRows?: number
  /** 실제 셀 앵커가 있는 빈 후행 열(서식 문서의 입력란)을 보존한다 (#47).
   *  앵커 없는 유령 열(span 인플레이션)은 이 옵션과 무관하게 트림.
   *  기본 false: 종전대로 텍스트 기준 전부 트림 (마크다운 가독성·벤치 계약). */
  keepAnchoredEmptyCols?: boolean
  keepSpannedCols?: boolean
  /** 셀 텍스트를 trim하지 않고 선/후행 개행(빈 문단 줄)을 보존한다 (#57).
   *  ParseOptions.keepEmptyParagraphs 연동 — 파서가 문단별로 이미 정돈한 텍스트를
   *  `\n` 결합해 넘기는 경로 전용. 기본 false: 종전대로 trim. */
  keepEmptyParagraphs?: boolean
  preserveWhitespace?: boolean
  /** 열 수 상한 (기본 MAX_COLS) — 시트는 칸 예산 안에서 늘린다 (xlsx/sheet-blocks) */
  maxCols?: number
  /** 문서 표 칸 예산. 주면 격자를 깔기 전에 claimTableCells 로 묻고, 안 되면 빈 표(rows 0)를 돌려준다(호출측이 칸 글을 문단으로) */
  budget?: TableCellBudget
}

export function buildTable(rows: CellContext[][], options?: BuildTableOptions): IRTable {
  const colCap = options?.maxCols ?? MAX_COLS
  // 줄 수 상한은 칸 예산(MAX_TABLE_CELLS)으로 잰다: 열이 적은 명부(1만 줄 + 머리 줄)의 마지막 줄이 알림 없이 빠졌다(가린 사본에 그 줄의
  // 개인정보가 남았다). 열이 많은 표는 종전처럼 MAX_ROWS 까지
  let width = 1
  if (rows.length > MAX_ROWS) for (const r of rows) width = Math.min(colCap, Math.max(width, r.reduce((n, c) => n + c.colSpan, 0)))
  const maxRows = options?.maxRows ?? Math.max(MAX_ROWS, Math.floor(MAX_TABLE_CELLS / width))
  if (rows.length > maxRows) rows = rows.slice(0, maxRows)
  const numRows = rows.length

  // colAddr/rowAddr가 있으면 직접 배치 (HWPX cellAddr, HWP5 colAddr/rowAddr)
  const hasAddr = rows.some(row => row.some(c => c.colAddr !== undefined && c.rowAddr !== undefined))
  if (hasAddr) return buildTableDirect(rows, numRows, options)

  // Pass 1: maxCols 계산 — 2D 배열 사용 (동적 확장)
  let maxCols = 0
  const tempOccupied: boolean[][] = Array.from({ length: numRows }, () => [])

  for (let rowIdx = 0; rowIdx < numRows; rowIdx++) {
    let colIdx = 0
    for (const cell of rows[rowIdx]) {
      while (colIdx < colCap && tempOccupied[rowIdx][colIdx]) colIdx++
      if (colIdx >= colCap) break

      for (let r = rowIdx; r < Math.min(rowIdx + cell.rowSpan, numRows); r++) {
        for (let c = colIdx; c < Math.min(colIdx + cell.colSpan, colCap); c++) {
          tempOccupied[r][c] = true
        }
      }
      colIdx += cell.colSpan
      if (colIdx > maxCols) maxCols = colIdx
    }
  }

  if (maxCols === 0) return { rows: 0, cols: 0, cells: [], hasHeader: false }
  if (options?.budget && !claimTableCells(options.budget, numRows * maxCols, rows.reduce((n, r) => n + r.length, 0))) {
    return { rows: 0, cols: 0, cells: [], hasHeader: false }
  }

  // Pass 2: 실제 배치
  const grid: IRCell[][] = Array.from({ length: numRows }, () =>
    Array.from({ length: maxCols }, () => ({ text: "", colSpan: 1, rowSpan: 1 }))
  )
  const occupied: boolean[][] = Array.from({ length: numRows }, () => Array(maxCols).fill(false))
  const anchorCols = new Set<number>()
  const tableCols = new Set<number>()

  for (let rowIdx = 0; rowIdx < numRows; rowIdx++) {
    let colIdx = 0
    let cellIdx = 0

    while (colIdx < maxCols && cellIdx < rows[rowIdx].length) {
      while (colIdx < maxCols && occupied[rowIdx][colIdx]) colIdx++
      if (colIdx >= maxCols) break

      const cell = rows[rowIdx][cellIdx]
      anchorCols.add(colIdx)
      if (holdsTable(cell)) tableCols.add(colIdx)
      grid[rowIdx][colIdx] = {
        text: options?.keepEmptyParagraphs || options?.preserveWhitespace ? cell.text : cell.text.trim(),
        colSpan: cell.colSpan,
        rowSpan: cell.rowSpan,
        ...(cell.href ? { href: cell.href } : {}),
        ...(options?.preserveWhitespace ? { preserveWhitespace: true } : {}),
      }

      for (let r = rowIdx; r < Math.min(rowIdx + cell.rowSpan, numRows); r++) {
        for (let c = colIdx; c < Math.min(colIdx + cell.colSpan, maxCols); c++) {
          occupied[r][c] = true
        }
      }

      colIdx += cell.colSpan
      cellIdx++
    }
  }

  return trimAndReturn(grid, numRows, maxCols, anchorCols, tableCols, options)
}

/**
 * colAddr/rowAddr 절대 좌표 기반 직접 배치.
 * 셀 글은 어떤 경우에도 버리지 않는다 — ① 앵커 행이 행 수(tr 수) 밖이면 격자를 늘리고(빈 <hp:tr/>
 * 이 빠진 입력), ② 같은 칸을 두 셀이 주장하면 먼저 온 셀이 자리를 갖고 뒤 셀 글은 그 칸 주인 셀에
 * 이어 붙이며(종전: 뒤 셀이 덮어써 앞 셀 글 소실 + 병합 덮개 안 앵커), ③ 주소 없는 셀은 자기 tr
 * 행의 첫 빈 칸에(종전: (0,0) 덮어쓰기), ④ 병합은 격자·다른 앵커를 넘지 않게 자른다 (IR 불변식:
 * 모든 span 이 표 안, 병합 덮개 아래 앵커 없음). 셀 주소(colAddr/rowAddr)를 넘기는 모든 포맷의 공용 경로.
 */
function buildTableDirect(rows: CellContext[][], numRows: number, options?: BuildTableOptions): IRTable {
  // 전체 셀에서 maxCols 계산 (MAX_COLS 상한 적용). 행은 앵커 행까지 늘리되 셀 수만큼만 — 손상 파일의
  // 거대 rowAddr 하나가 MAX_ROWS×열 격자를 만들지 않게 (넘는 앵커 글은 아래에서 마지막 행 주인에 이어 붙임)
  let maxCols = 0, lastRow = -1
  for (const row of rows) {
    for (const cell of row) {
      const end = (cell.colAddr ?? 0) + cell.colSpan
      if (end > maxCols) maxCols = end
      if (cell.rowAddr !== undefined && cell.rowAddr > lastRow) lastRow = cell.rowAddr
    }
  }
  if (maxCols > MAX_COLS) maxCols = MAX_COLS
  // 행 상한도 칸 예산으로(buildTable 과 같은 셈). 종전 MAX_ROWS 고정은 1만 행 넘는 표의 뒤 행을 마지막 행 한 칸에 몰았다
  const rowCap = Math.min(Math.max(MAX_ROWS, Math.floor(MAX_TABLE_CELLS / Math.max(1, maxCols))), numRows + rows.reduce((n, r) => n + r.length, 0) + 1)
  if (lastRow >= numRows) numRows = Math.max(numRows, Math.min(lastRow + 1, rowCap))
  // 격자도 칸 예산 안으로: 칸 하나의 큰 colAddr 가 폭을 늘리면 행 대신 열을 줄인다(넘는 칸 글은 마지막 열에 이어 붙임. 5만 행 1열 표 + colAddr 199 가 1,000만 칸이었다)
  if (numRows * maxCols > MAX_TABLE_CELLS) maxCols = Math.max(1, Math.floor(MAX_TABLE_CELLS / numRows))
  if (maxCols === 0 || numRows === 0) return { rows: 0, cols: 0, cells: [], hasHeader: false }
  if (options?.budget && !claimTableCells(options.budget, numRows * maxCols, rows.reduce((n, r) => n + r.length, 0))) {
    return { rows: 0, cols: 0, cells: [], hasHeader: false }
  }

  const grid: IRCell[][] = Array.from({ length: numRows }, () =>
    Array.from({ length: maxCols }, () => ({ text: "", colSpan: 1, rowSpan: 1 }))
  )
  // 칸 주인(앵커 또는 병합 덮개의 앵커) — 충돌 판정·글 이어붙이기용
  const owner: (IRCell | undefined)[][] = Array.from({ length: numRows }, () => new Array(maxCols))

  const anchorCols = new Set<number>()
  const tableCols = new Set<number>()
  for (let ri = 0; ri < rows.length; ri++) {
    for (const cell of rows[ri]) {
      const text = options?.keepEmptyParagraphs || options?.preserveWhitespace ? cell.text : cell.text.trim()
      // 음수 주소(손상 파일)는 주소 없는 칸처럼 자기 tr 행·첫 빈 칸에. 종전엔 칸 글을 버렸다
      const colAddr = cell.colAddr !== undefined && cell.colAddr >= 0 ? cell.colAddr : undefined
      const r = Math.min(cell.rowAddr !== undefined && cell.rowAddr >= 0 ? cell.rowAddr : ri, numRows - 1)
      let c = colAddr ?? 0
      if (colAddr === undefined) while (c < maxCols - 1 && owner[r][c]) c++
      if (c >= maxCols) c = maxCols - 1
      const own = owner[r][c]
      if (own) {
        if (text.trim()) own.text = own.text ? `${own.text}\n${text}` : text
        continue
      }
      // 병합 — 격자 끝·이미 주인 있는 칸 앞에서 자른다
      let colSpan = Math.max(1, Math.min(cell.colSpan, maxCols - c))
      for (let dc = 1; dc < colSpan; dc++) if (owner[r][c + dc]) { colSpan = dc; break }
      let rowSpan = Math.max(1, Math.min(cell.rowSpan, numRows - r))
      for (let dr = 1; dr < rowSpan; dr++) {
        if (owner[r + dr].slice(c, c + colSpan).some(Boolean)) { rowSpan = dr; break }
      }
      const ir: IRCell = { text, colSpan, rowSpan,
        ...(cell.href ? { href: cell.href } : {}),
        ...(options?.preserveWhitespace ? { preserveWhitespace: true } : {}),
      }
      anchorCols.add(c)
      if (holdsTable(cell)) tableCols.add(c)
      for (let dr = 0; dr < rowSpan; dr++) {
        for (let dc = 0; dc < colSpan; dc++) {
          owner[r + dr][c + dc] = ir
          grid[r + dr][c + dc] = dr === 0 && dc === 0 ? ir : { text: "", colSpan: 1, rowSpan: 1 }
        }
      }
    }
  }

  return trimAndReturn(grid, numRows, maxCols, anchorCols, tableCols, options)
}

/** 칸이 중첩표를 품었나 — 파서가 칸에 실어 보낸 blocks(HWPX CellCtxEx·HWP AddressedCell). 빈 서명·체크 칸 표는 글이 없다 */
function holdsTable(cell: CellContext): boolean {
  return (cell as { blocks?: IRBlock[] }).blocks?.some(b => b.type === "table") === true
}

/** 빈 후행 열 제거 후 IRTable 반환 — 기본 텍스트 기준 전부, keepAnchoredEmptyCols면 앵커 없는 유령 열만 (#47).
 *  중첩표 앵커가 있는 열은 글이 없어도 남긴다 — 결재표 마지막 열이 빈 서명·체크 칸 표뿐이면 열째 잘려 중첩표가
 *  사라지거나(HWP) 칸 주소가 잘린 열을 가리켜 서수 폴백으로 엉뚱한 칸에 붙었다(HWPX) */
function trimAndReturn(grid: IRCell[][], numRows: number, maxCols: number, anchorCols: Set<number>, tableCols: Set<number>, options?: BuildTableOptions): IRTable {
  let minCols = 0
  if (options?.keepSpannedCols) {
    for (const row of grid) {
      for (let c = 0; c < row.length; c++) {
        if (row[c].colSpan > 1) minCols = Math.max(minCols, c + row[c].colSpan)
      }
    }
  }
  let effectiveCols = maxCols
  while (effectiveCols > minCols) {
    const colEmpty = grid.every(row => {
      const text = row[effectiveCols - 1]?.text
      return !(options?.preserveWhitespace ? text : text?.trim())
    })
    if (!colEmpty || tableCols.has(effectiveCols - 1)) break
    // 실제 셀 앵커가 있는 빈 열은 서식 문서의 입력란 — 옵션 시 트림하지 않는다 (#47)
    if (options?.keepAnchoredEmptyCols && anchorCols.has(effectiveCols - 1)) break
    effectiveCols--
  }
  if (effectiveCols < maxCols && effectiveCols > 0) {
    const trimmed = grid.map(row => row.slice(0, effectiveCols))
    // 잘린 열을 덮던 병합 셀은 표 폭 안으로 줄인다 — 빈 열 판정은 칸 단위라 글이 있는 병합 셀이
    // 걸친 열도 잘리는데, span 을 그대로 두면 "3열 표에 colSpan 3 셀" 처럼 표 밖으로 뻗은 IR 이 된다
    // (보도자료 머리표 1.|　|제목(colSpan 2)|빈 열 실측 — PDF 는 같은 표를 폭 안의 셀로 낸다)
    for (const row of trimmed) {
      for (let c = 0; c < row.length; c++) {
        if (c + row[c].colSpan > effectiveCols) row[c].colSpan = effectiveCols - c
      }
    }
    return { rows: numRows, cols: effectiveCols, cells: trimmed, hasHeader: numRows > 1 }
  }
  return { rows: numRows, cols: maxCols, cells: grid, hasHeader: numRows > 1 }
}

/** 표 평탄화 글에 캡션을 붙인다 — 표 아래 캡션(captionBelow)은 뒤에 */
export function captionedText(flat: string, caption: string, below?: boolean): string {
  return below ? (flat ? flat + "\n" : "") + caption : caption + (flat ? "\n" + flat : "")
}

export function convertTableToText(rows: CellContext[][]): string {
  return rows
    .map(row =>
      row
        .map(c => c.text.trim().replace(/\n/g, " ").replace(/\|/g, "\\|"))
        .filter(Boolean)
        .join(" / ")
    )
    .filter(Boolean)
    .join("\n")
}

/**
 * 레이아웃 테이블 감지 및 해체 — IRBlock 레벨에서 수행
 * 적은 행(≤3) + 셀 내 줄바꿈 다량 → table 블록을 paragraph 블록들로 분해
 * heading 감지 전에 호출해야 해체된 텍스트에 heading 감지 적용 가능
 *
 * 호출 정책(의도): HWP5·HWP3 파서만 호출한다. HWP5 는 여러 쪽에 걸친 본문 상자만 넘기고 나머지 표는 markNonLayoutTable 로
 * 표시해 건너뛴다(v4.15.7) — 같은 문서의 HWPX 는 표로 두는데 HWP5 만 풀어 표 130개가 사라지고 틀 안 중첩표가 바깥 단부터 풀렸다.
 * 구형 문서는 제목/본문을 표로
 * 감싼 레이아웃 표가 흔하지만, HWPX는 그 관행이 드물고 무엇보다 patchHwpx/
 * fillHwpx 무손실 라운드트립이 "파서 렌더 = 소스맵 표 서수" 대응에 의존하므로
 * HWPX에서 표를 문단으로 해체하면 표 매핑이 깨진다. HWPX 적용은 코퍼스
 * 전/후 정량 비교 + 라운드트립 e2e 검증이 선행되어야 한다.
 */
/** 서식 틀로 보는 표의 총 글자 수 상한 — 별지서식 틀은 수백 자(영치증 ~400), 페이지 레이아웃 표는 그 이상 */
const FORM_FRAME_MAX_TEXT = 600

/** 레이아웃 표로 풀지 않을 표 (HWP5 파서가 여러 쪽 본문 상자가 아닌 표에 표시, flattenLayoutTables 가 건너뜀) */
const NON_LAYOUT_TABLES = new WeakSet<IRTable>()
export function markNonLayoutTable(table: IRTable): void {
  NON_LAYOUT_TABLES.add(table)
}

export function flattenLayoutTables(blocks: IRBlock[]): IRBlock[] {
  const result: IRBlock[] = []

  for (const block of blocks) {
    if (block.type !== "table" || !block.table || NON_LAYOUT_TABLES.has(block.table)) {
      result.push(block)
      continue
    }

    const { rows: numRows, cols: numCols, cells } = block.table

    // 1x1 테이블은 기존 로직(tableToMarkdown)에서 처리
    if (numRows === 1 && numCols === 1) {
      result.push(block)
      continue
    }

    // 레이아웃 테이블 휴리스틱
    if (numRows <= 3) {
      let totalNewlines = 0
      let totalTextLen = 0
      for (let r = 0; r < numRows; r++) {
        for (let c = 0; c < numCols; c++) {
          const t = cells[r]?.[c]?.text || ""
          totalNewlines += (t.match(/\n/g) || []).length
          totalTextLen += t.length
        }
      }

      // 레이아웃 테이블 판정: 많은 줄바꿈(>5), 또는 적은 행에 비해 총 텍스트 과다(>300)
      // 단, 열이 4개 이상이면 헤더-값 구조의 데이터 표일 가능성이 높아 해체하지 않는다
      // (실증: 2×10 모집프로그램 표가 문단으로 해체되어 헤더↔값 연결 파괴)
      // 법령 별지서식의 1칸 틀(제목행+틀+꼬리행 3×1, 틀 안에 발신명의|직인 중첩표)은 레이아웃 표가
      // 아니라 서식 그 자체다 — 중첩표를 품고 글이 적으면(FORM_FRAME_MAX_TEXT) HWPX·PDF 파서와 같은
      // 모양(표 셀 blocks 안 중첩표)으로 남긴다. 페이지 사슬 레이아웃 표는 글이 많아 종전대로 해체 (v4.12.2)
      const hasNested = cells.some(row => row.some(c => c.blocks?.some(b => b.type === "table" && b.table)))
      const isFormFrame = hasNested && totalTextLen <= FORM_FRAME_MAX_TEXT
      if (!isFormFrame && numCols < 4 && (totalNewlines > 5 || (numRows <= 2 && totalTextLen > 300))) {
        // 레이아웃 테이블 → 각 셀을 paragraph 블록으로 분해. 표 캡션은 문단으로 남긴다(아래 캡션은 셀 글 뒤에) — 종전엔 버려
        // 정책연구용역 중간진도보고서 "표 31. 일본 생존 간이식 실시 체제…" 같은 캡션 글이 사라졌다
        const caption: IRBlock[] = block.table.captionBlocks?.length ? block.table.captionBlocks
          : (block.table.caption ?? "").split("\n").map(l => l.trim()).filter(Boolean).map(text => ({ type: "paragraph" as const, text, pageNumber: block.pageNumber }))
        if (!block.table.captionBelow) for (const b of caption) result.push(b)
        for (let r = 0; r < numRows; r++) {
          for (let c = 0; c < numCols; c++) {
            const cell = cells[r]?.[c]
            if (!cell) continue
            const cellPage = CELL_PAGES.get(cell) ?? block.pageNumber
            // 셀에 구조화 블록(중첩표·이미지·다중문단)이 있으면 재귀 해체로 구조 보존.
            // 중첩 spec 표(numRows>3)는 해체되지 않고 실제 table 블록으로 살아남는다
            // (text의 " / " 평탄화 폴백으로만 남아 유실되던 버그 수정). 칸 문단 쪽(CELL_PARA_PAGES)이 있으면
            // 원문 문단·중첩 표 쪽을 복원한다.
            if (cell.blocks?.length) {
              applyCellParaPages(cell, flattenLayoutTables(cell.blocks), cellPage, result)
              continue
            }
            const cellText = cell.text?.trim()
            if (!cellText) continue
            const at = paraPager(cell, cellPage)
            // 셀 내 줄바꿈을 별도 paragraph로 분리
            for (const line of cellText.split("\n")) {
              const trimmed = line.trim()
              if (!trimmed) continue
              result.push({ type: "paragraph", text: trimmed, pageNumber: at(trimmed) })
            }
          }
        }
        if (block.table.captionBelow) for (const b of caption) result.push(b)
        continue
      }
    }

    result.push(block)
  }

  return result
}

/** 러닝 헤더 후보 판정 최대 길이 — 긴 본문 문단을 헤더로 오인하지 않도록 */
const RUNNING_HEADER_MAX_LEN = 40
/** 러닝 헤더로 판정할 최소 반복 횟수 — 페이지마다 재삽입되는 노이즈만 제거 */
const RUNNING_HEADER_MIN_FREQ = 3

/** 러닝 헤더 후보 여부 — 짧은 번호매김 섹션 제목("2. 과제 구축 내용")만 */
function isRunningHeaderCandidate(block: IRBlock): boolean {
  if (block.type !== "paragraph" && block.type !== "heading") return false
  const text = block.text?.trim()
  if (!text || text.length > RUNNING_HEADER_MAX_LEN) return false
  return /^\d+\.\s/.test(text)
}

/**
 * 페이지 레이아웃 표에서 유래한 반복 러닝 헤더 문단 중복 제거 — IRBlock 레벨.
 *
 * 배경: 구형 HWP5 문서(군 제안서 등)는 본문 전체를 "페이지 = N×1 표" 사슬로
 * 구성하고 각 표의 cell(0,0)에 동일한 섹션 헤더("2. 과제 구축 내용")를 반복
 * 배치한다. flattenLayoutTables가 이 표들을 문단으로 해체하면 같은 헤더가
 * 페이지마다 1회씩 독립 문단으로 남아 본문 사이에 노이즈로 흩어진다. HWP
 * 머리말/꼬리말(CTRL_HEAD/CTRL_FOOT)은 applyHeaderFooterEffect에서 이미
 * dedupe되지만, 본문 레이아웃 표의 러닝 헤더는 그 대상이 아니다.
 *
 * 정책(보수적): "짧은 번호매김 섹션 제목"이 정확히 동일 텍스트로 3회 이상
 * 반복될 때만 최초 1회를 남기고 이후 중복을 제거한다. 비후보 블록과 3회 미만
 * 후보는 원형 그대로 통과시킨다(본문 삭제 위험 최소화). 위치 무관 — 평탄화된
 * 블록 스트림 전체를 대상으로 하며, 입력 블록을 변형하지 않고 새 배열을 반환한다.
 */
export function dedupeRunningHeaders(blocks: IRBlock[]): IRBlock[] {
  // Pass 1: 후보 텍스트 빈도 집계
  const freq = new Map<string, number>()
  for (const block of blocks) {
    if (!isRunningHeaderCandidate(block)) continue
    const text = block.text!.trim()
    freq.set(text, (freq.get(text) ?? 0) + 1)
  }

  // Pass 2: 빈도 ≥ 임계값인 후보는 최초 1회만 유지, 이후 중복 제거
  const seen = new Set<string>()
  const result: IRBlock[] = []
  for (const block of blocks) {
    if (isRunningHeaderCandidate(block)) {
      const text = block.text!.trim()
      if ((freq.get(text) ?? 0) >= RUNNING_HEADER_MIN_FREQ) {
        if (seen.has(text)) continue // 이후 중복 — 제거
        seen.add(text)
      }
    }
    result.push(block)
  }

  return result
}
