/** 2-pass colSpan/rowSpan 테이블 빌더 및 Markdown 변환 */

import type { CellContext, IRBlock, IRCell, IRSpan, IRTable, ParseWarning } from "../types.js"
import { sanitizeHref, escapeHtml, escapeLinkLabel } from "../utils.js"
import { maskProtected } from "./gfm-protect.js"
import { mapPuaText } from "../shared/pua.js"
import { softWrappedText } from "./soft-wraps.js"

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
        text: options?.keepEmptyParagraphs ? cell.text : cell.text.trim(),
        colSpan: cell.colSpan,
        rowSpan: cell.rowSpan,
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
      const text = options?.keepEmptyParagraphs ? cell.text : cell.text.trim()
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
      const ir: IRCell = { text, colSpan, rowSpan }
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
    const colEmpty = grid.every(row => !row[effectiveCols - 1]?.text?.trim())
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

const WORD_CHAR = /[\p{L}\p{N}]/u

/**
 * 목록 항목 글 첫머리의 블록 표지 — 항목 표지 뒤에 다시 목록 표지("1. "·"- "·"+ ")나 인용(">")이 오면 마크다운이 항목 안에
 * 중첩 목록·인용을 연다("- 1. 번호로 시작" 이 번호 목록 안 항목). 글자 그대로 읽히게 그 표지만 이스케이프한다. "# " 는 escapeGfm 몫
 */
function escapeItemHead(text: string): string {
  return text.replace(/^([-+*])(?=\s|$)/, "\\$1").replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2").replace(/^>/, "\\>")
}

/** GFM 표 셀 안의 URL·링크 주소 — | 를 %7C 로 쓸 범위 */
const CELL_URL = new RegExp(String.raw`(?:(?<![A-Za-z])https?:\/\/|(?<![^\s(])www\.)[^\s<>\\[\]()]+`, "gi")

/**
 * GFM 표 셀 마크다운 — 줄바꿈은 <br>, 파이프는 \| (코드 span 등 escapeGfm 밖의 파이프만, 이중 이스케이프 방지).
 * URL 속 | 는 %7C — 링크 안의 \| 를 remark(micromark)는 풀지 않아 주소에 \ 가 남는다. 라운드트립 GFM 표 재현과 공용
 */
export function gfmCellMarkdown(text: string): string {
  return text.replace(/\r\n|\r|\n/g, "<br>").replace(CELL_URL, u => u.replace(/\|/g, "%7C")).replace(/(?<!\\)\|/g, "\\|")
}

/**
 * 마크다운 GFM 특수문자 이스케이프 — remark-gfm 오해석 방지. 라운드트립(markdown-units)이 표 재현
 * 드리프트 검사에 같은 함수를 쓰는 SSOT — 규칙을 바꾸면 그쪽 역변환(unescapeGfm·unescapeGfmCell)도
 * 같이 바꾼다.
 */
export function escapeGfm(text: string, inCell = false): string {
  // ~ → \~ (GFM strikethrough 방지), * → \* (emphasis/HR·마스킹 별표 "******" 방지),
  // _ → \_ (emphasis 방지, 단어 안 _ 는 그대로), ` → \` (inline code 방지).
  // | → \| — 문단 글의 리터럴 파이프는 GFM 표 구분자와 구별이 안 된다(줄 안 "| 이형식 |").
  //   이미 이스케이프된 \| (평탄화 표 텍스트 convertTableToText) 는 건드리지 않는다.
  // 줄 첫 ATX "# " → \# — 본문 "# arch -k"(유닉스 프롬프트)가 헤딩이 되던 것 (hwp3-sample11).
  // < → \< — 원시 HTML 로 읽히는 모양(< 뒤 영문자·/·!·?)만. 캡션 "<Table 18-4: …>" 가 모든
  //   렌더러에서 <table> 여는 태그가 되고 "<br>" 글이 줄바꿈이 되던 것. kordoc 자신의 밑줄 마커
  //   <u>·</u>(HWP5·PDF 가 block.text 에 넣음)와 첨자 <sup>·<sub>(script-tags)는 제외, "<개정 2012.2.14>"·"<신설>"·"< 요약 >"
  //   같은 한글·숫자·공백 뒤따름은 HTML 이 아니라 그대로 둔다.
  // 단 $...$ / $$...$$ 수식 스팬은 KaTeX 문법이라 이스케이프하면 파스 에러가 나므로 보호한다
  // (스팬을 임시 필러로 가린 뒤 escape → 복원). NUL 필러는 마크다운 본문에 등장하지 않는다.
  // 리터럴 달러는 파서가 \$ 로 담으므로(escapeLiteralDollar) 이스케이프된 $ 에서는 스팬을 열지 않는다.
  // ![image](image_001.png) 이미지 참조 스팬과 링크 URL부 `](스킴...)`(sanitizeHref 허용
  // 스킴 한정 — 우연한 "[라벨](식별자)" 평문은 제외)도 동일 보호 — _ 이스케이프 시 문법 파괴.
  // 보호는 공백·<>"'` 없는 목적지만 (sanitizeHref 가 인코딩해 내는 모양) — 종전 [^)\n]* 는 문서 글
  // "](https://a <img src=x onerror=…>)" 의 날 태그까지 통째 보호해 이스케이프를 비켜 갔다 (v4.14.4 리뷰 재현)
  // 글 속 맨 http(s) 주소도 GFM 이 링크로 잡는 만큼 보호 — 자동 링크 안 \ 는 글자라 "https://a.kr/\~u" 가 주소에 \ 를 넣었다
  const NUL = String.fromCharCode(0) // 마크다운 본문에 없는 안전한 필러 (소스에 raw NUL 미기입)
  const spans: string[] = []
  const masked = maskProtected(text, spans, NUL) // 보호 스팬 찾기는 table/gfm-protect.ts (한 번 훑기)
  let ruleLineEnd = -1, ruleLine = false // 아래 _ 묶음이 든 줄의 끝과 그 줄이 밑줄뿐인가
  const escaped = masked
    // 원문의 리터럴 역슬래시 + ASCII 구두점은 CommonMark 가 이스케이프로 읽어 역슬래시를 지운다("C:\.Pls"·
    // "cd \!*"·"{} \;") → \\ 로. IR 규약 이스케이프 \$(escapeLiteralDollar)·\|(convertTableToText)·태그 모양 원문 글자 \<sub>
    // (script-tags escapeLiteralTags)는 그대로 (v4.14.3, #122)
    .replace(/\\(?=[!-#%-\/:-@\[-\x60{}~])(?!<\/?(?:u|sup|sub)>)/g, "\\\\")
    .replace(/([~*`])/g, "\\$1")
    // _ 묶음은 양옆이 글자·숫자(단어 안)거나 양옆이 공백·줄 끝(빈칸 선 "성명: ______")이면 CommonMark 에서 강조를 열지도 닫지도
    // 못해 그대로 둔다("snake_case"·"MY_VAR") — 단어 끝에 붙은 "_강조_"·"__init__" 와 밑줄뿐인 줄(가로줄이 된다)은 이스케이프한다
    .replace(/_+/g, (m: string, i: number, s: string) => {
      const before = s[i - 1] ?? "", after = s[i + m.length] ?? ""
      if (WORD_CHAR.test(before) && WORD_CHAR.test(after)) return m
      if (/^\s?$/.test(before) && /^\s?$/.test(after)) {
        // 밑줄뿐인 줄인가는 줄마다 한 번만 잰다. 묶음마다 줄 머리·끝을 다시 찾으면 긴 줄에서 제곱이었다("가_ " 8만 번 5.9초)
        if (i >= ruleLineEnd) {
          const nl = s.indexOf("\n", i)
          ruleLineEnd = nl < 0 ? s.length : nl
          ruleLine = /^[ \t]*(?:_[ \t]*){3,}$/.test(s.slice(s.lastIndexOf("\n", i - 1) + 1, ruleLineEnd))
        }
        if (!ruleLine) return m
      }
      return m.replace(/_/g, "\\_")
    })
    .replace(/(?<!\\)\|/g, "\\|")
    // 줄머리 # 는 ATX 제목이 된다. 표 칸 안(GFM·HTML)에는 제목이 없어 그대로 둔다("# 염색체 수" 머리 칸)
    .replace(inCell ? /(?!)/ : /^([ \t]*)(?=#{1,6}(?:[ \t]|$))/gm, "$1\\")
    .replace(/<(?!\/?(?:u|sup|sub)>)(?=[A-Za-z/!?])/g, "\\<")
    // 링크 문법 — 보호 스팬(안전 스킴 링크·그림 참조)은 가려졌으니 남은 "](" 는 문서 글이다: "[클릭](javascript:…)" 가
    // 살아 있는 링크가 되지 않게 \] 로. 줄머리 "[이름]: 주소" 참조 정의도 같은 이유로 \[
    // (앞 역슬래시가 짝수 개면 그 역슬래시들은 글자라 ] 는 살아 있다 — 원문 "\](" 는 위에서 "\\](" 가 된다)
    .replace(/(\\*)\](?=\()/g, (m, bs: string) => bs.length % 2 ? m : bs + "\\]")
    .replace(/^([ \t]{0,3})\[(?=[^\]\n]*\]:)/gm, "$1\\[")
  return escaped.replace(new RegExp(NUL + "(\\d+)" + NUL, "g"), (_, n) => spans[Number(n)])
}

/**
 * 문단 줄 첫 블록 표지: 줄 첫 ">"(인용문)·하이픈 3개 이상만 든 줄(가로줄 "---")·윗줄 아래 "="·"-" 만 든 줄(setext 밑줄)의
 * 첫 글자를 \ 로. 일반 문단 "> 50% 이상"·"---" 가 렌더·markdownToHwpx 왕복에서 인용문·가로줄이 되어 글자가 사라지던 것 (#212).
 * 홀로 선 "====" 문단은 마크다운에서도 글자라 두고, 표 칸(GFM·HTML)에는 블록 문법이 없어 escapeGfm 에 두지 않고 문단 자리에서만 건다 (escapeGfm 뒤에)
 */
export function escapeBlockStart(md: string): string {
  return md.replace(/^([ \t]*)(?=>|(?:-[ \t]*){3,}$)|(?<=\S[ \t]*\n)([ \t]*)(?=(?:=+|-+)[ \t]*$)/gm,
    (_m, a: string | undefined, b: string | undefined) => (a ?? b ?? "") + "\\")
}

/**
 * IR 글 규약: 원문의 리터럴 `$` 는 `\$` 로 담는다. `$…$`·`$$…$$` 는 파서가 넣은 수식 스팬에만 쓴다
 * (HWPX·HWP5·HWP3). 둘이 같은 글자면 셸 변수 "echo $HOME $PATH" 가 마크다운 렌더러·채점에서
 * 수식으로 읽혔다 (v4.14.3). `\$` 는 CommonMark 백슬래시 이스케이프라 렌더 결과는 `$` 그대로다.
 */
export function escapeLiteralDollar(text: string): string {
  return text.includes("$") ? text.replace(/\$/g, "\\$") : text
}

/** HWP 자동생성 도형/개체 대체텍스트 정규식 — 한컴오피스가 삽입하는 모든 알려진 패턴.
 *  행 전체 일치(^…$m)로 한정 — 무앵커면 "붙임 문서는 표 입니다." 같은 본문 중간을 오삭제한다 */
const HWP_SHAPE_ALT_TEXT_RE = /^(?:모서리가 둥근 |둥근 )?(?:사각형|직사각형|정사각형|원|타원|삼각형|이등변 삼각형|직각 삼각형|선|직선|곡선|화살표|굵은 화살표|이중 화살표|오각형|육각형|팔각형|별|[4-8]점별|십자|십자형|구름|구름형|마름모|도넛|평행사변형|사다리꼴|부채꼴|호|반원|물결|번개|하트|빗금|블록 화살표|수식|표|그림|개체|그리기\s?개체|묶음\s?개체|글상자|수식\s?개체|OLE\s?개체)\s?입니다\.?$/gm

/** 한컴 PUA 축만 정리 — 표시값 치환 후 매핑 안 된 Supplementary PUA 제거.
 *  span 처럼 문단 일부만 다루는 곳은 sanitizeText 의 trim·공백 접합을 쓰면 접합이
 *  깨지므로 이 축만 공유한다 (PPTX 발표자 노트도 — 목록 들여쓰기를 지켜야 해서). */
export function sanitizePua(text: string): string {
  // 한컴 PUA → 표준 유니코드 매핑 (rhwp 검증 테이블) — 제거 regex보다 먼저 적용
  return mapPuaText(text)
    // Supplementary Private Use Area (U+F0000-U+FFFFD) — HWP 전용 기호 (매핑 안 된 잔여분)
    .replace(/[\u{F0000}-\u{FFFFD}]/gu, "")
    // 소프트 하이픈 U+00AD — 한컴은 보이는 붙임표로 그린다(글머리 "­ 3D 프린터로…", 증감 칸 "­7,445" = −7,445; 한컴 PDF 도 폭 있는
    // 붙임표 글리프). 글자 사이(낱말 안 꺾임 표시 "infor­mation")만 두고 "-" 로
    .replace(/(?<!\p{L})\u00ad|\u00ad(?!\p{L})/gu, "-")
}

/** HWP PUA 특수문자 및 도형 대체텍스트 제거 — 모든 포맷 공통 (roundtrip 재현도 이 함수를 쓴다) */
export function sanitizeText(text: string): string {
  // NUL 은 글이 아니다 — 일부 PDF 글꼴이 글리프를 U+0000 에 매겨 마크다운·JSON 소비자가 끊기고 escapeGfm 의 NUL 필러와 겹친다
  let result = sanitizePua(text.replace(/\u0000/g, ""))
    // HWP 도형/개체 자동생성 대체텍스트 제거
    .replace(HWP_SHAPE_ALT_TEXT_RE, "")
    .replace(/  +/g, " ")
    .trim()
  // 균등배분 스페이스 정리 ("현 장 대 응 단 장" → "현장대응단장")
  // 짧은 텍스트(30자 이하)에서 70%+ 토큰이 한글 1글자면 균등배분으로 판단
  if (result.length <= 30 && result.includes(" ")) {
    const tokens = result.split(" ")
    // 한글 1글자 토큰만 카운트 — ASCII 특수문자(< > & 등)는 균등배분이 아님
    const koreanSingleCharCount = tokens.filter(t => t.length === 1 && /[\uAC00-\uD7AF\u3131-\u318E]/.test(t)).length
    // 법령 별지서식의 기입 빈칸("년   월   일", "시   분")은 균등배분이 아니라 날짜·시각
    // 단위 사이를 비워 둔 것 — 한 글자 토큰이 전부 단위 글자면 붙이지 않는다 (v4.12.1)
    const allDateUnits = tokens.every(t => t.length !== 1 || !/[\uAC00-\uD7AF\u3131-\u318E]/.test(t) || /[년월일시분초]/.test(t))
    if (tokens.length >= 3 && koreanSingleCharCount / tokens.length >= 0.7 && !allDateUnits) {
      result = tokens.join("")
    }
  }
  return result
}

/** 칸 글을 공백 하나로 이은 문단(틀을 푼 글 행, layout-frames textRow) → 이은 칸 글. 공개 IR 에 안 나가는 곁정보 */
export const JOINED_CELL_TEXTS = new WeakMap<IRBlock, string[]>()

/**
 * 블록 글 정리(sanitizeText). 칸 글을 이은 문단은 균등배분 접기를 문단 통째로 판정하되 칸 사이 공백은 남긴다: 접기가 칸 경계까지
 * 지워 칸 "상"·"중"·"하" 가 "상중하" 가 됐다(53차 리뷰). 칸마다 정리한 글을 이은 것이 통째로 접은 글과 같을 때만 칸 경계를 되살린다
 */
function sanitizeBlockText(b: IRBlock, text: string): string {
  const out = sanitizeText(text)
  const parts = JOINED_CELL_TEXTS.get(b)
  if (!parts || out.includes(" ") || parts.join(" ") !== text) return out
  const cells = parts.map(p => sanitizeText(p).replace(/ /g, ""))
  return cells.join("") === out ? cells.filter(Boolean).join(" ") : out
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
            // 셀에 구조화 블록(중첩표·이미지·다중문단)이 있으면 재귀 해체로 구조 보존.
            // 중첩 spec 표(numRows>3)는 해체되지 않고 실제 table 블록으로 살아남는다
            // (text의 " / " 평탄화 폴백으로만 남아 유실되던 버그 수정). 셀 blocks는
            // 이미 같은 pageNumber로 생성되므로 그대로 보존된다.
            if (cell.blocks?.length) {
              for (const b of flattenLayoutTables(cell.blocks)) result.push(b) // 펼침 인자는 블록 약 12만 개부터 스택 넘침
              continue
            }
            const cellText = cell.text?.trim()
            if (!cellText) continue
            // 셀 내 줄바꿈을 별도 paragraph로 분리
            for (const line of cellText.split("\n")) {
              const trimmed = line.trim()
              if (!trimmed) continue
              result.push({ type: "paragraph", text: trimmed, pageNumber: block.pageNumber })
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

/**
 * 왕복 채널 run-span → 강조 마커 재방출. 마커는 텍스트에 밀착해야 유효하므로
 * span 가장자리 공백은 마커 밖으로 옮긴다. 코드 span 내부는 이스케이프 없이 원문.
 */
function spansToMarkdown(spans: IRSpan[], inCell = false): string {
  let out = ""
  for (const s of spans) {
    if (s.placeholder) continue // 미기입 누름틀 안내문 — 인쇄되지 않는 글 (IR 글에는 남는다)
    // 서식 run 도 문단 텍스트와 같은 PUA 계약을 탄다 — 종전엔 이 경로만 sanitize 를
    // 건너뛰어, 글머리표·괘선 조각이 span 을 타면 원시 PUA 가 마크다운에 그대로 실렸다
    // (hwp3-sample10-hwpx: U+F080F·U+F0827 116자)
    const text = sanitizePua(s.text ?? "")
    if (!text) continue
    let marker = s.code ? "`" : s.bold && s.italic ? "***" : s.bold ? "**" : s.italic ? "*" : ""
    if (s.strike && !s.code) marker = `~~${marker}` // 닫힘은 아래 close 에서 역순 조합 (~~**…**~~)
    const uWrap = !!s.underline && !s.code // 밑줄은 태그 쌍이라 역순 조합 불가 — 별도 최외곽 래핑
    if (!marker && !uWrap) {
      out += escapeGfm(text, inCell)
      continue
    }
    // 앞뒤 빈칸은 trim 이 걷는 글자(정규식 \s 와 같다). 종전 /^(\s*)([\s\S]*?)(\s*)$/ 는 가운데 긴 빈칸에서 제곱으로 되짚었다
    const core = text.trim()
    if (!core) {
      out += text
      continue
    }
    const lead = text.slice(0, text.length - text.trimStart().length), tail = text.slice(text.trimEnd().length)
    let open = marker
    let close = [...marker].reverse().join("")
    if (s.code) {
      // 코드 스팬 펜스는 내용 안 가장 긴 백틱 연속보다 길게(CommonMark) — 내용의 백틱이 스팬을 닫고 뒤 글이 원시 Markdown·HTML 이 되지 않게
      const run = Math.max(0, ...(core.match(/`+/g) ?? []).map(r => r.length))
      const pad = /^`|`$/.test(core) ? " " : ""
      open = "`".repeat(run + 1) + pad
      close = pad + "`".repeat(run + 1)
    }
    if (uWrap) { open = "<u>" + open; close = close + "</u>" } // <u>~~**…**~~</u>
    out += lead + open + (s.code ? core : escapeGfm(core, inCell)) + close + tail
  }
  return out
}

function listToMarkdown(block: IRBlock, options: MarkdownOptions | undefined, indent = ""): string[] {
  const text = block.text ?? ""
  const marker = block.listMarker ?? (block.listType === "ordered" ? "1." : "-")
  const noteTable = noteTableMarkdown(block, options?.tableFormat === "gfm")
  const note = block.footnoteText && !noteTable ? ` (주: ${block.footnoteText})` : ""
  const rendered = escapeItemHead(escapeGfm(text + note)) + noteTable
  const childIndent = indent + " ".repeat(marker.length + 1)
  const [head, ...rest] = rendered.split("\n")
  const indentLine = (line: string) => line ? childIndent + line : ""
  const lines = [`${indent}${marker}${head ? " " + head : ""}`, ...rest.map(indentLine)]
  const appendChild = (childLines: string[], startAfterBlank: boolean) => {
    if (!head && lines.length === 1) {
      lines[0] += " " + childLines[0].slice(childIndent.length)
      for (let i = 1; i < childLines.length; i++) lines.push(childLines[i]) // 줄 수십만 개 항목도 스택을 넘지 않게
      return
    }
    if (startAfterBlank) lines.push("")
    for (const l of childLines) lines.push(l)
  }
  let previousListType: IRBlock["listType"]
  for (const child of block.children ?? []) {
    if (child.type === "list") {
      // CommonMark §5.2: 1 이 아닌 번호로 시작하는 목록은 문단과 빈 줄로 구분한다.
      const startAfterBlank = child.listType === "ordered" && previousListType !== "ordered"
        && child.listMarker !== undefined && child.listMarker !== "1."
      appendChild(listToMarkdown(child, options, childIndent), startAfterBlank)
      previousListType = child.listType
    } else {
      const childText = blocksToMarkdown([child], options)
      if (childText) {
        appendChild(childText.split("\n").map(indentLine), true)
        previousListType = undefined
      }
    }
  }
  return lines
}

/** blocksToMarkdown 렌더 옵션 */
export interface MarkdownOptions {
  /** 표 출력 형식 (`ParseOptions.tableFormat`). "gfm": 모든 표를 HTML 없이 GFM 파이프 표로 — 셀 안 표는 부모 뒤 독립 표로 꺼내고
   *  부모·자식 관계를 HTML 주석 표지로 남긴다. 기본(미지정)은 병합·중첩 표를 HTML 로 */
  tableFormat?: "gfm"
}

interface ListBlock<T> {
  type: string
  listMarker?: string
  children?: T[]
}

function hasStructuredListChildren<T extends ListBlock<T>>(block: T): block is T & { children: T[] } {
  return block.type === "list" && block.listMarker !== undefined && !!block.children?.length
}

export function flattenStructuredListItems<T extends ListBlock<T>>(blocks: T[]): T[] {
  if (!blocks.some(hasStructuredListChildren)) return blocks
  return blocks.flatMap(block => hasStructuredListChildren(block)
    ? [block, ...flattenStructuredListItems(block.children)]
    : [block])
}

function cellFlow(cell: IRCell): IRBlock[] | undefined {
  return cell.blocks && flattenStructuredListItems(cell.blocks)
}

function listMarkerPrefix(block: IRBlock): string {
  return block.type === "list" && block.listMarker ? block.listMarker + " " : ""
}

/**
 * tableFormat "gfm" 관계 표지용 표 id(`t1`…, `IRTable.markdownId`) — 블록 트리 전위 순회 순번(캡션 안 표 → 표 → 셀 안 표).
 * id 가 없는 표에만 이미 붙은 최댓값 다음 번호를 붙인다 — 쪽·청크 재렌더가 문서 전체 렌더에서 붙인 번호를 그대로 쓴다
 */
export function assignTableIds(blocks: IRBlock[]): void {
  const tables: IRTable[] = []
  const walk = (bs: IRBlock[] | undefined): void => {
    for (const b of bs ? flattenStructuredListItems(bs) : []) {
      if (b.type !== "table" || !b.table) continue
      walk(b.table.captionBlocks)
      tables.push(b.table)
      for (const row of b.table.cells) for (const cell of row) walk(cell.blocks)
    }
  }
  walk(blocks)
  let next = 1
  for (const t of tables) {
    const n = t.markdownId ? Number(t.markdownId.slice(1)) : 0
    if (n >= next) next = n + 1
  }
  for (const t of tables) if (!t.markdownId) t.markdownId = `t${next++}`
}

export function blocksToMarkdown(blocks: IRBlock[], options?: MarkdownOptions): string {
  const gfm = options?.tableFormat === "gfm"
  if (gfm) assignTableIds(blocks)
  const lines: string[] = []

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]

    // 헤딩 블록 — escapeGfm 필수: 마스킹 별표("홍**")가 볼드로 소비·삭제되는 것 방지
    if (block.type === "heading" && block.text) {
      const prefix = "#".repeat(Math.min(block.level || 2, 6))
      const headingText = block.preserveWhitespace ? block.text : sanitizeText(block.text)
      // 헤딩 문단의 각주도 문단과 같은 " (주: …)" — 종전엔 헤딩 경로가 footnoteText 를 버려 개요 문단·
      // 헤딩 감지 문단의 주석이 마크다운에서 사라졌다 (정책연구 "2. 미국76)" 주석 76)
      const noteTable = noteTableMarkdown(block, gfm)
      const note = block.footnoteText && !noteTable ? ` (주: ${block.footnoteText})` : ""
      if (headingText) lines.push("", `${prefix} ${escapeGfm(headingText + note)}${noteTable}`, "")
      continue
    }

    // 이미지 블록 — ![image](filename) 참조, 그림 설명(imageAlt)은 다음 줄 "*그림: 설명*", 읽은 QR 값은 그 뒤 줄마다(#187).
    // 대괄호 글 "image" 는 그대로 둔다 — 그림 링크 접두사·빈 그림 빼기·형식 변환·roundtrip 이 이 꼴을 정규식으로 찾는다
    if (block.type === "image" && block.text) {
      lines.push("", `![image](${block.text})`, ...(block.alt ? [altLine(block.alt)] : []), ...(block.qr ?? []).flatMap(qrLines), "")
      continue
    }

    // 구분선 블록
    if (block.type === "separator") {
      lines.push("", "---", "")
      continue
    }

    if (block.type === "list" && block.listMarker !== undefined) {
      for (const line of listToMarkdown(block, options)) lines.push(line)
      continue
    }

    // 리스트 블록
    if (block.type === "list" && block.text) {
      let listText = sanitizeText(block.text)
      if (!listText) continue
      // 균등배분 접기가 번호 뒤 공백까지 지웠으면 되살린다 — "13. 농 업 기 술 센 터" 가 "13.농업기술센터" 가 돼 번호 목록이 아닌 줄로 보고
      // "1. " 를 또 붙였다(여수 업무계획 목차). 표 칸·문단 글은 접기 그대로 둔다
      const num = /^(\d{1,3}[.)])\s/.exec(block.text.trim())?.[1]
      if (num && listText.startsWith(num) && !/^\s/.test(listText.slice(num.length))) listText = `${num} ${listText.slice(num.length)}`
      // 텍스트가 이미 번호로 시작하면 그대로 출력 (원래 번호 보존)
      const alreadyNumbered = block.listType === "ordered" && /^\d+\.\s/.test(listText)
      // 글이 이미 "- " 부호로 시작하는 비번호 항목(PDF 목록 감지는 부호째 둔다)에 "- " 를 또 붙이지 않는다
      const alreadyBulleted = block.listType !== "ordered" && /^-\s/.test(listText)
      const prefix = alreadyNumbered || alreadyBulleted ? "" : block.listType === "ordered" ? "1. " : "- "
      // 각주는 문단과 같은 " (주: …)" — 목록 경로가 footnoteText 를 버려 각주 글이 사라졌다
      const noteTable = noteTableMarkdown(block, gfm)
      const own = prefix ? "" : /^(?:\d+\.|-)\s+/.exec(listText)?.[0] ?? ""
      lines.push(`${prefix}${own}${escapeItemHead(escapeGfm(listText.slice(own.length) + (block.footnoteText && !noteTable ? ` (주: ${block.footnoteText})` : "")))}${noteTable}`)
      if (block.children) {
        for (const child of block.children) {
          // 제 번호 표지가 있으면(PPTX 자동 번호 "(1)"·"a)") 표지 목록과 같은 경로로 — listType 만 보면 모두 "1." 이 됐다
          if (child.type === "list" && child.listMarker !== undefined) {
            for (const line of listToMarkdown(child, options, "  ")) lines.push(line)
            continue
          }
          const childPrefix = child.listType === "ordered" ? "1." : "-"
          // 글이 이미 제 번호·부호로 시작하면 그것을 표지로 쓴다(부모 항목과 같은 규칙) — "1. 1\\. 出版社无法…" 처럼 번호가 두 번 찍혔다(중문 계약서)
          const ct = child.text || "", own = /^(\d{1,3}\.|-)\s+/.exec(ct)
          const mine = own && (child.listType === "ordered") === (own[1] !== "-")
          lines.push(mine ? `  ${own![0]}${escapeItemHead(escapeGfm(ct.slice(own![0].length)))}` : `  ${childPrefix} ${escapeItemHead(escapeGfm(ct))}`)
        }
      }
      continue
    }

    if (block.type === "paragraph" && (block.text || block.footnoteText)) {
      let text = block.preserveWhitespace ? block.text ?? "" : sanitizeBlockText(block, block.text ?? "")
      if (!text && !block.footnoteText) continue
      // 목록 바로 뒤 문단은 빈 줄로 띄운다 — 붙어 있으면 CommonMark 가 마지막 항목의 이어진 글(lazy continuation)로 읽는다
      if (lines.length && lines[lines.length - 1] !== "") lines.push("")

      // 별표 패턴 (기존 호환)
      if (/^\[별표\s*\d+/.test(text)) {
        const nextBlock = blocks[i + 1]
        if (nextBlock?.type === "paragraph" && nextBlock.text && /관련\)?$/.test(nextBlock.text)) {
          lines.push("", `## ${escapeGfm(text)} ${escapeGfm(nextBlock.text)}`, "")
          i++
        } else {
          lines.push("", `## ${escapeGfm(text)}`, "")
        }
        continue
      }

      if (/^\([^)]*조[^)]*관련\)$/.test(text)) {
        lines.push(`*${escapeGfm(text)}*`, "")
        continue
      }

      // gongmun 리스트 부호 문단('- '·'1) ', listDepth) — 들여쓰기 대신 부호를 이스케이프해 글자 부호로 낸다. 2칸/단계 들여쓰기는
      // 위 "○" 가 마크다운 목록이 아니라 4칸부터 코드 블록이 됐다(뷰어에서 항목이 목록으로 안 보임). □·○ 처럼 글자 부호로 두면
      // 재생성 때 리터럴 부호 재분류(gen-gongmun-fit literalMarkerDepth)가 단계를 다시 매긴다
      const listHead = (md: string) => block.listDepth ? escapeItemHead(md) : md
      const noteTable = noteTableMarkdown(block, gfm)

      // 인라인 강조 run-span (왕복 채널 — 자사 생성 파일 + 외래 실속성 복원) → 마커 재방출.
      // 마커 자체는 이스케이프 대상이 아니므로 span 내부 텍스트만 escapeGfm 후 감싼다
      if (block.spans?.length) {
        // 링크 라벨이 될 글의 [·] 는 문자 참조로 (escapeLinkLabel): 코드 span 안 괄호는 링크를 닫지 못해 그대로
        const href = block.href ? sanitizeHref(block.href) : null
        let rendered = spansToMarkdown(href ? block.spans.map(s => s.code ? s : { ...s, text: escapeLinkLabel(s.text ?? "") }) : block.spans)
        if (href) rendered = `[${rendered}](${href})`
        if (block.footnoteText) rendered += noteTable || escapeGfm(` (주: ${block.footnoteText})`)
        lines.push(block.quote ? "> " + escapeBlockStart(rendered) : listHead(escapeBlockStart(rendered)), "")
        continue
      }

      // 하이퍼링크가 있으면 텍스트에 링크 삽입 (javascript: 등 위험 스킴 제거)
      if (block.href) {
        const href = sanitizeHref(block.href)
        if (href) text = `[${escapeLinkLabel(text)}](${href})` // 라벨 [·] 는 문자 참조로 ("[a]b](주소)" 방지)
      }

      // 각주가 있으면 괄호로 인라인 삽입
      if (block.footnoteText && !noteTable) {
        text += ` (주: ${block.footnoteText})`
      }

      // 여러 줄 인용문(요약 상자 문단 여럿)은 줄마다 "> " — 접두 없는 줄은 md 파서가 인용문에서 떼어 낸다
      lines.push((block.quote ? escapeBlockStart(escapeGfm(text)).split("\n").map(l => "> " + l).join("\n") : listHead(escapeBlockStart(escapeGfm(text)))) + noteTable, "")
    } else if (block.type === "table" && block.table) {
      // 테이블 앞에 빈 줄 보장 (마크다운 렌더링 필수)
      if (lines.length > 0 && lines[lines.length - 1] !== "") {
        lines.push("")
      }
      // 표 캡션 — 표 위에 강조 문단으로 출력 (v3.0). 원문에서 표 아래에 있던 캡션(captionBelow)은 표 뒤에
      const caption = captionToMarkdown(block.table, gfm)
      if (!block.table.captionBelow) for (const l of caption) lines.push(l)
      const tableMd = tableToMarkdown(block.table, gfm)
      if (tableMd) {
        lines.push(tableMd)
        lines.push("")
      }
      if (block.table.captionBelow) for (const l of caption) lines.push(l)
    }
  }

  return lines.join("\n").trim()
}

/** 표 캡션 → 마크다운 줄. 캡션 안 표(#55 captionBlocks)는 " / " 평탄화 글 대신 표로 낸다 — 종전엔 IR 에만 있고
 *  마크다운에서 표 구조가 사라졌다(issue1891 공사비 6×5). 글 문단은 종전처럼 강조 문단 */
function captionToMarkdown(table: IRTable, gfm = false): string[] {
  if (table.captionBlocks?.length) {
    return table.captionBlocks.flatMap(b => {
      if (b.type === "table" && b.table) {
        const md = tableToMarkdown(b.table, gfm)
        return [...captionToMarkdown(b.table, gfm), ...(md ? [md, ""] : [])]
      }
      if (b.type === "image" && b.text) return [blocksToMarkdown([b]), ""]
      const t = (sanitizeBlockText(b, visibleText(b)) + noteSuffix(b)).trim()
      return t ? [`**${escapeGfm(t)}**`, ""] : []
    })
  }
  const caption = table.caption ? sanitizeText(table.caption) : ""
  return caption ? [`**${escapeGfm(caption)}**`, ""] : []
}

/** 표 캡션 → HTML 칸 글 (중첩표 캡션). 캡션 안 표는 표로 */
function captionToHtml(table: IRTable): string {
  if (table.captionBlocks?.length) return cellInnerHtml({ text: "", colSpan: 1, rowSpan: 1, blocks: table.captionBlocks })
  const cap = table.caption ? sanitizeText(table.caption) : ""
  return cap ? escapeHtmlCellText(cap).replace(/\n/g, "<br>") : ""
}

/** 병합 셀 존재 여부 확인 */
function hasMergedCells(table: IRTable): boolean {
  for (const row of table.cells) {
    for (const cell of row) {
      if (cell.colSpan > 1 || cell.rowSpan > 1) return true
    }
  }
  return false
}

/** 셀 내부에 중첩 표 블록 존재 여부 — v3.0 */
function hasNestedTables(table: IRTable): boolean {
  for (const row of table.cells) {
    for (const cell of row) {
      if (cellFlow(cell)?.some(b => b.type === "table" && b.table)) return true
    }
  }
  return false
}

/**
 * 셀에 GFM 표 문법으로 담을 수 없는 구조 콘텐츠(중첩표·구분선)가 있는가 (#76 Task 4) — hasNestedTables 의 일반화.
 * 이미지는 GFM 셀에 `![image](src)` 로 인라인할 수 있어 여기 세지 않는다 — 대신 GFM 경로가 blocks 를 직접 직렬화해
 * (아래 tableToMarkdown) 병합 없는 단순 표의 셀 이미지가 사라지지 않게 한다. span 문단(왕복 채널)도 GFM 그대로.
 */
export function hasStructuredCellContent(table: IRTable): boolean {
  for (const row of table.cells) {
    for (const cell of row) {
      if (cellFlow(cell)?.some(b => (b.type === "table" && b.table) || b.type === "separator" || hasNoteTable(b))) return true
    }
  }
  return false
}

/** 셀 문단 블록의 각주 표기 — 본문 문단과 같은 " (주: …)" (셀 평탄화 text 와 같은 모양).
 *  라운드트립 HTML 표 재현(markdown-units replicateCellInnerHtml)과 공용 */
export function noteSuffix(b: IRBlock): string {
  return b.footnoteText ? ` (주: ${b.footnoteText})` : ""
}

const hasNoteTable = (b: IRBlock): boolean =>
  !!b.footnoteText && !!b.footnoteBlocks && flattenStructuredListItems(b.footnoteBlocks).some(x => x.type === "table" && x.table)

/** HTML 칸의 주석 표 — 글과 표를 따로 이스케이프해 원래 격자와 순서를 남긴다. 왕복 표 재현과 공용. */
export function noteTableHtml(b: IRBlock): string {
  if (!hasNoteTable(b)) return ""
  const inner = cellInnerHtml({ text: "", colSpan: 1, rowSpan: 1, blocks: b.footnoteBlocks })
  return ` (주: ${inner.replace(/\n/g, "")})`
}

/**
 * 주석 안 표(footnoteBlocks, #149)가 있는 문단·제목·목록의 각주 표기 " (주: …)" — 표 자리는 footnoteText 의 " / " 평탄화 글
 * 대신 한 줄 HTML 표(되돌릴 수 있는 격자), 글은 escapeGfm. 같은 줄이라 문단·라운드트립 유닛 경계가 그대로다.
 * 표가 없거나 tableFormat "gfm"(HTML 없이)이면 "" — 호출자가 종전 footnoteText 표기를 낸다
 */
function noteTableMarkdown(b: IRBlock, gfm: boolean): string {
  if (gfm || !hasNoteTable(b)) return ""
  const parts = flattenStructuredListItems(b.footnoteBlocks!).map(x => {
    if (x.type !== "table" || !x.table) return escapeGfm(listMarkerPrefix(x) + visibleBlockText(x))
    const cap = captionToHtml(x.table)
    return (cap ? cap + "<br>" : "") + tableToHtml(x.table).replace(/\n/g, "")
  })
  return ` (주: ${parts.filter(Boolean).join(" ")})`
}

/** 블록의 보이는 글 — 미기입 누름틀 안내문(placeholder span)은 뺀다 (렌더·보이는 표 판정용, IR text 는 그대로) */
export function visibleText(b: IRBlock): string {
  return b.spans?.some(s => s.placeholder) ? b.spans.filter(s => !s.placeholder).map(s => s.text).join("") : (b.text ?? "")
}

function visibleBlockText(block: IRBlock): string {
  const text = visibleText(block)
  return block.preserveWhitespace ? text : sanitizeBlockText(block, text)
}

function visibleCellText(cell: IRCell, softWrap = false): string {
  if (cell.preserveWhitespace) return cell.text
  return sanitizeText(softWrap ? softWrappedText(cell) : cell.text)
}

/**
 * HTML 표 셀 글 → HTML 글. 병합·중첩 표는 HTML 로 나가는데 v4.14.4 까지 셀 글을 그대로 실어, 원문
 * `<script>`·`<img onerror>` 가 살아있는 태그가 되고 "x<y"·"A & B" 가 태그·엔티티로 먹혔다 (GFM 경로는
 * escapeGfm 이 막는다). kordoc 자신의 밑줄 마커 <u>·</u>(HWP5·PDF 가 글에 넣음)와 첨자 <sup>·<sub> 는 escapeGfm 처럼 태그로 둔다.
 * 셀 줄바꿈 <br> 은 이 뒤에 넣으므로 원문 글자 "<br>"(&lt;br&gt;)와 갈린다. 읽는 쪽은 utils unescapeHtml
 */
export function escapeHtmlCellText(text: string): string {
  // 태그 모양 원문 글자(IR \<sub>, escapeLiteralTags)는 HTML 에 역슬래시 이스케이프가 없어 &lt;sub&gt; 로 (#122)
  return escapeHtml(text).replace(/(\\)?&lt;(\/?)(u|sup|sub)&gt;/g, (_, esc, sl, tag) => esc ? `&lt;${sl}${tag}&gt;` : `<${sl}${tag}>`)
}

/** 셀 내부 콘텐츠 → HTML — blocks(중첩표/다중문단) 있으면 구조 보존 재귀 렌더링 */
function cellInnerHtml(cell: IRCell): string {
  const blocks = cellFlow(cell)
  if (blocks?.length) {
    return blocks
      .map(b => {
        if (b.type === "table" && b.table) {
          // 중첩표 캡션도 보존 — 표 위에 텍스트로
          const cap = captionToHtml(b.table)
          return (cap ? cap + "<br>" : "") + tableToHtml(b.table)
        }
        if (b.type === "image" && b.text) return `<img src="${escapeHtml(b.text, true)}" alt="image">`
          + (b.alt ? `<br><em>그림: ${escapeHtmlCellText(b.alt)}</em>` : "") + (b.qr ?? []).map(v => "<br>" + escapeHtmlCellText(v).replace(/\r?\n/g, "<br>")).join("")
        const note = noteTableHtml(b)
        const t = (listMarkerPrefix(b) + visibleBlockText(b) + (note ? "" : noteSuffix(b))).trim()
        return ((t ? escapeHtmlCellText(t).replace(/\n/g, "<br>") : "") + note).trim()
      })
      .filter(Boolean)
      .join("<br>")
  }
  return escapeHtmlCellText(visibleCellText(cell, true)).replace(/\n/g, "<br>")
}

/** 병합 테이블 → HTML <table> 출력 (rowspan/colspan 보존) */
function tableToHtml(table: IRTable): string {
  const { cells, rows: numRows, cols: numCols } = table
  const skip = new Set<string>()
  const lines: string[] = ["<table>"]

  for (let r = 0; r < numRows; r++) {
    const tag = r === 0 ? "th" : "td"
    const rowHtml: string[] = []
    for (let c = 0; c < numCols; c++) {
      if (skip.has(`${r},${c}`)) continue
      const cell = cells[r]?.[c]
      if (!cell) continue

      // 병합 영역 skip 마킹
      for (let dr = 0; dr < cell.rowSpan; dr++) {
        for (let dc = 0; dc < cell.colSpan; dc++) {
          if (dr === 0 && dc === 0) continue
          if (r + dr < numRows && c + dc < numCols) skip.add(`${r + dr},${c + dc}`)
        }
      }

      const text = cellInnerHtml(cell)
      const attrs: string[] = []
      if (cell.colSpan > 1) attrs.push(`colspan="${cell.colSpan}"`)
      if (cell.rowSpan > 1) attrs.push(`rowspan="${cell.rowSpan}"`)
      const attrStr = attrs.length ? " " + attrs.join(" ") : ""
      rowHtml.push(`<${tag}${attrStr}>${text}</${tag}>`)
    }
    // 위 행 rowspan 에 통째로 덮인 행도 빈 <tr></tr> 로 남긴다 — 빼면 브라우저가 rowspan 을 다음
    // 행에 먹여 아래 셀이 오른쪽으로 밀리고, md→hwpx 재생성도 행 수가 줄어 병합이 표 밖으로 나간다
    lines.push(`<tr>${rowHtml.join("")}</tr>`)
  }

  lines.push("</table>")
  return lines.join("\n")
}

/** 셀 문단·이미지의 공통 직렬화 — 1칸·1열로 접혀도 GFM과 같은 내용을 남긴다. */
function hasInlineContent(b: IRBlock): boolean {
  return !!(b.spans?.length || b.footnoteText || (b.type === "image" && b.text))
}

export function hasInlineCellBlocks(cell: IRCell): boolean {
  return !!cellFlow(cell)?.some(hasInlineContent)
}

/**
 * 값 전체가 http(s) 주소 하나인 QR 값의 주소 — 마크다운 자동 링크 `<주소>` 로 낸다. 맨 주소면 GFM 이 링크 밖으로
 * 떼는 끝 글자(. * _ ~ 등)까지 링크에 넣는다. 다른 스킴(javascript: 등)은 null — 글로 둔다
 */
function qrUrl(value: string): string | null {
  const v = value.trim()
  return /^https?:\/\/[^\s<>\x00-\x1f\x7f]+$/i.test(v) ? v : null
}

/**
 * 표 밖 QR 값의 줄들(#187) — 그림 자리 문단의 이어지는 줄로 남긴다. 값의 줄 경계(Python splitlines 와 같은 문자)마다
 * 한 줄, 앞뒤 공백을 걷고 빈 줄은 뺀다(빈 줄은 문단을 끝낸다). 문단을 끊는 줄머리 표지는 \ 로 지운다:
 * 목록 "- "·"+ "·"1. "·"1) ", 인용 ">", setext 밑줄 "==="·"---" (#·*·_·`·~·<·| 는 escapeGfm 이 맡는다)
 */
function qrLines(value: string): string[] {
  const url = qrUrl(value)
  if (url) return [`<${url}>`]
  return value.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/).map(l => l.trim()).filter(Boolean).map(l => escapeGfm(l)
    .replace(/^(?:[-+](?=[ \t]|$)|>|(?=(?:=+|-+)[ \t]*$))/, m => "\\" + m)
    .replace(/^(0{0,8}1)([.)])(?=[ \t]|$)/, "$1\\$2"))
}

/** 그림 설명 한 줄 — 기울임 "*그림: 설명*". 설명 안 * _ 등은 escapeGfm 이 글자로 둔다 */
function altLine(alt: string, inCell = false): string {
  return `*그림: ${escapeGfm(alt, inCell)}*`
}

function cellBlockToMarkdown(b: IRBlock, inCell: boolean): string {
  if (b.type === "image" && b.text) return `![image](${b.text})` + (b.alt ? "<br>" + altLine(b.alt, inCell) : "") + (b.qr ?? []).map(v => {
    const url = qrUrl(v)
    return "<br>" + (url ? `<${url}>` : escapeGfm(v, inCell).replace(/\r?\n/g, "<br>"))
  }).join("")
  const marker = escapeGfm(listMarkerPrefix(b), inCell)
  return marker + (b.spans?.length
    ? spansToMarkdown(b.spans, inCell) + escapeGfm(noteSuffix(b), inCell)
    : escapeGfm(visibleBlockText(b) + noteSuffix(b), inCell))
}

/** 칸 마크다운. 구분자 "<br>" 은 표 칸 안이고, "\n" 은 1열 표를 글 줄로 풀 때다(줄머리 표지 이스케이프가 필요한 문단 자리) */
export function cellToMarkdown(cell: IRCell, separator: string): string {
  const inCell = separator === "<br>"
  const blocks = cellFlow(cell)
  if (!blocks?.some(hasInlineContent)) return escapeGfm(visibleCellText(cell, inCell), inCell)
  return blocks
    .map(b => cellBlockToMarkdown(b, inCell))
    .filter(Boolean)
    .join(separator)
}

/**
 * tableFormat "gfm" 표 — 파이프 표 뒤에 셀 안 표를 전위 깊이 우선으로 꺼내 둔다. 셀에는 자식 표 자리에
 * `<!-- <table parent_id child_id /> -->`, 자식 표 바로 윗줄에 `<!-- <table id parent_id /> -->`.
 * 맨 줄의 HTML 태그는 CommonMark HTML 블록을 열어 뒤 표를 원문으로 남기고, 셀 안 태그는 HTML 파서가 진짜 표로 열어 — 주석으로 감싼다
 */
function tableToGfm(table: IRTable): string {
  if (table.rows === 0 || table.cols === 0) return ""
  const nested: { table: IRTable; md: string }[] = []
  const markerless = new Map<IRCell, string>()
  // 세로 병합 칸은 덮인 행마다 같은 값을 채운다 — 행 단위로 잘린 청크도 각 행이 자기 값을 갖게. 표지는 시작 칸에만
  const md = pipeTable(table, cell => gfmCellText(cell, table.markdownId!, nested, markerless), (cell, text) => markerless.get(cell) ?? text)
  if (!md) return ""
  const out = [md]
  for (const child of nested) {
    out.push("", ...captionToMarkdown(child.table, true), `<!-- <table id="${child.table.markdownId}" parent_id="${table.markdownId}" /> -->`, child.md)
  }
  return out.join("\n")
}

/** gfm 셀 글 — 셀 안 표는 표지로 바꾸고 nested 에 모은다(셀 안 순서). 구분선은 뺀다. 표지와 글 사이는 공백, 문단 사이는 <br>.
 *  표지를 넣은 칸은 표지를 뺀 글을 markerless 에 남긴다(세로 병합 덮인 행 채움용) */
function gfmCellText(cell: IRCell, parentId: string, nested: { table: IRTable; md: string }[], markerless: Map<IRCell, string>): string {
  const blocks = cellFlow(cell)
  if (!blocks?.some(b => (b.type === "table" && b.table) || b.type === "separator")) return cellToMarkdown(cell, "<br>")
  let out = ""
  let text = ""
  let hasMarker = false
  let prevMarker = false
  for (const b of blocks) {
    if (b.type === "separator") continue
    let part: string
    const marker = b.type === "table" && !!b.table
    if (marker) {
      const md = tableToGfm(b.table!)
      if (!md) continue
      nested.push({ table: b.table!, md })
      part = `<!-- <table parent_id="${parentId}" child_id="${b.table!.markdownId}" /> -->`
    } else {
      part = cellBlockToMarkdown(b, true)
      if (!part) continue
      text += text ? "<br>" + part : part
    }
    out += out ? (marker || prevMarker ? " " : "<br>") + part : part
    prevMarker = marker
    hasMarker ||= marker
  }
  if (hasMarker) markerless.set(cell, text)
  return out
}

function tableToMarkdown(table: IRTable, gfm = false): string {
  if (table.rows === 0 || table.cols === 0) return ""

  const { cells, rows: numRows, cols: numCols } = table

  // tableFormat "gfm": 아래에서 HTML 로 가는 표(구조 콘텐츠·renderAsTable·병합)도 파이프 표로.
  // 자식 표가 있는 루트 표는 바로 윗줄에 부모 없는 id 표지 — 셀 표지의 parent_id 가 가리키는 표가 어느 것인지 드러낸다
  if (gfm && (hasStructuredCellContent(table) || table.renderAsTable || hasMergedCells(table))) {
    const md = tableToGfm(table)
    return md && hasNestedTables(table) ? `<!-- <table id="${table.markdownId}" /> -->\n${md}` : md
  }

  // 구조 콘텐츠(중첩표·구분선)는 항상 HTML (#76 — hasNestedTables 일반화). GFM 은 셀 안 표를 담을 수
  // 없어 1×1·1열 경로가 중첩표를 " / " 평탄화 줄로 뭉갠다 — 수식이 섞였다고 GFM 으로 보내면 표 구조가
  // 통째로 사라졌다 (issue1949 3×1 틀 안 중첩표 13개 → 표 0개). 병합 칸이 있는 표도 수식과 무관하게 HTML — GFM 은 병합을
  // 빈 칸으로 펴 열이 밀린다(대기환경보전법 별표 17열 부과계수 표·결재 대장). HTML 칸 안의 $...$ 를 수식으로 그리지 않는
  // 렌더러가 있어도 LaTeX 원문은 남는다
  if (hasStructuredCellContent(table)) return tableToHtml(table)
  if (table.renderAsTable) return tableToHtml(table)
  if (hasMergedCells(table)) return tableToHtml(table)

  // 칸 문단·그림은 폭을 접어 1열이 되어도 원래 블록 순서와 표시 글을 유지한다.
  if (numCols === 1 && cells.some(row => row[0] && hasInlineCellBlocks(row[0]))) {
    return cells.map(row => cellToMarkdown(row[0], "\n")).filter(Boolean).join("\n")
  }

  // 1행 1열 → 구조화된 텍스트 (빈 셀이면 스킵)
  if (numRows === 1 && numCols === 1) {
    const content = visibleCellText(cells[0][0])
    if (!content) return ""
    return content
      .split(/\n/)
      .map(line => {
        const trimmed = line.trim()
        if (!trimmed) return ""
        if (/^\d+\.\s/.test(trimmed)) return `**${escapeGfm(trimmed)}**`
        if (/^[가-힣]\.\s/.test(trimmed)) return `  ${escapeGfm(trimmed)}`
        return escapeGfm(trimmed)
      })
      .filter(Boolean)
      .join("\n")
  }

  // 1열 다행 테이블 → 각 행을 별도 라인으로 출력 (목록성 데이터). 셀 안 줄바꿈은 줄로 남긴다 —
  // 별지서식(청구서류)의 1열 틀 표는 셀 하나에 기입 항목이 줄마다 들어 있어, 공백으로 이으면
  // "1. 소속 2. 성명 3. …" 한 줄로 뭉개진다 (v4.12.1)
  if (numCols === 1 && numRows >= 2) {
    return cells
      .map(row => escapeGfm(visibleCellText(row[0])).split("\n").map(l => l.trim()).filter(Boolean).join("\n"))
      .filter(Boolean)
      .join("\n")
  }

  return pipeTable(table, cell => cellToMarkdown(cell, "<br>"))
}

/** 파이프 표 — 병합 칸은 시작 칸에만 값, 덮인 칸은 빈 칸. rowSpanFill 을 주면 세로 병합의 덮인 행(시작 열)에
 *  그 값을 넣는다(시작 칸 글을 받아 채울 글을 낸다). 가로로 덮인 칸은 그대로 빈 칸 */
function pipeTable(table: IRTable, cellText: (cell: IRCell) => string, rowSpanFill?: (cell: IRCell, text: string) => string): string {
  const { cells, rows: numRows, cols: numCols } = table

  // 병합 셀: 행/열 병합된 셀은 빈 칸으로
  const display: string[][] = Array.from({ length: numRows }, () => Array(numCols).fill(""))
  const skip = new Set<string>()

  for (let r = 0; r < numRows; r++) {
    for (let c = 0; c < numCols; c++) {
      if (skip.has(`${r},${c}`)) continue
      const cell = cells[r]?.[c]
      if (!cell) continue
      // 왕복 채널 셀 spans (v4.0.4) — 강조 마커 재방출 (문단별, 개행은 <br> 규약).
      // 이미지 블록이 있는 셀도 blocks 순서대로 직렬화 — text 평탄화에 참조가 없어도 `![image](src)` 가 남는다 (#76)
      // 문단 안 줄바꿈(span 글의 \n)도 <br> — 종전엔 blocks 경로만 빠져 GFM 행이 칸 중간에서 끊겼다(issue6143 5×2 → 3×2)
      const text = cellText(cell)
      display[r][c] = gfmCellMarkdown(text)
      const fill = rowSpanFill ? gfmCellMarkdown(rowSpanFill(cell, text)) : ""

      // colSpan/rowSpan: 병합된 열은 빈 칸으로 유지 (텍스트 중복 방지)
      for (let dr = 0; dr < cell.rowSpan; dr++) {
        for (let dc = 0; dc < cell.colSpan; dc++) {
          if (dr === 0 && dc === 0) continue
          if (r + dr < numRows && c + dc < numCols) {
            skip.add(`${r + dr},${c + dc}`)
            if (dc === 0) display[r + dr][c] = fill
          }
        }
      }
      // colSpan > 1이면 display 열 인덱스를 건너뜀
      c += cell.colSpan - 1
    }
  }

  // rowSpan 잔류 처리: 병합에 덮인 칸만 있는 빈 행(병합+수식 GFM 경로)만 뺀다.
  // "첫 열만 값인 행을 다음 행 첫 칸에 합치기"(v0.1)는 뺐다 — 서로 다른 행을 한 행으로 섞었다(희소 시트 "보고서" 행과
  // "금액 | 비고" 행이 한 행이 됨 #91, 개조식 과제 표 "① 규제영역" 행). 병합은 IR 이 rowSpan 으로 이미 나타낸다
  const uniqueRows: string[][] = []
  for (let r = 0; r < display.length; r++) {
    const row = display[r]
    // 앵커 셀이 전부 빈 텍스트인 진짜 빈 행은 문서 구조 — 보존해야 왕복이 성립한다
    if (row.every(cell => cell === "") && row.some((_, c) => skip.has(`${r},${c}`))) continue
    uniqueRows.push(row)
  }

  if (uniqueRows.length === 0) return ""

  const md: string[] = []
  md.push("| " + uniqueRows[0].join(" | ") + " |")
  md.push("| " + uniqueRows[0].map(() => "---").join(" | ") + " |")
  for (let i = 1; i < uniqueRows.length; i++) {
    md.push("| " + uniqueRows[i].join(" | ") + " |")
  }
  return md.join("\n")
}
