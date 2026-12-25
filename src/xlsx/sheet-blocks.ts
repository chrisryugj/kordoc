/**
 * 시트 → heading(시트명) + IRTable 블록 — XLSX·XLS·Cell8 공용.
 *
 * 칸 글은 희소하게 받는다(행 번호 → 그 행의 열별 글). 셀 레코드 하나가 먼 좌표를 주장해도 그 사이 빈 칸을 미리
 * 깔지 않는다 — 종전 XLS 는 (maxRow+1)×(maxCol+1) 밀집 격자를 선할당해 셀 하나(65535행·999열)로 6,553만 칸·
 * 약 500MB 를 잡았다.
 *
 * 표로 펼치는 것은 글 있는 행 × 글 있는 열뿐이다(빈 행·열은 뺀다, #91 — keepAnchoredEmptyCols 면 열은 0 ~ maxCol). 행 상한은 열 수에 맞춘 칸 예산(`sheetRowCap`) —
 * 종전엔 열 수와 무관하게 1만 행에서 경고 없이 잘렸다(4열 사업체 명단 15,212행·59열 개표 결과 22,692행이 1만 행으로,
 * 칸 수로는 예산의 3%·29%).
 */

import type { CellContext, IRBlock, ParseWarning, SheetMerge } from "../types.js"
import { buildTable, claimTableCells, MAX_TABLE_CELLS, newTableCellBudget, SPARSE_GRID_RATIO, type TableCellBudget } from "../table/builder.js"

export type { SheetMerge } from "../types.js"

interface SheetFormatting {
  preserveWhitespace: true
  links: ReadonlyMap<number, ReadonlyMap<number, string>>
  origins: ReadonlyMap<string, { row: number; col: number }>
}

/** XLSX 열 끝(XFD) — 시트 칸은 표 열 상한(MAX_COLS 200)이 아니라 칸 예산(sheetRowCap)으로 막는다. 종전엔 200열 밖 칸을 경고 없이
 *  버려 KOSIS 통계표(426열·365열)에서 칸 12,488개와 그 칸만 있던 행이 빠졌다 */
export const MAX_SHEET_COLS = 16_384
export const MAX_SHEET_ROWS = 1_048_576

const FIRST_COLUMN = "A".charCodeAt(0)
const COLUMN_RADIX = "Z".charCodeAt(0) - FIRST_COLUMN + 1

export function a1ToZeroBasedCell(ref: string): [row: number, column: number] {
  let column = 0
  let index = 0
  while (ref.charCodeAt(index) >= FIRST_COLUMN) {
    column = column * COLUMN_RADIX + (ref.charCodeAt(index++) - FIRST_COLUMN + 1)
  }
  return [Number(ref.slice(index)) - 1, column - 1]
}

/** 통합 문서에서 읽는 시트 수 상한 (XLSX·XLS·Cell8 공용) */
export const MAX_SHEETS = 100

/** 시트 수가 상한을 넘으면 뒤 시트가 빠졌다는 경고 (XLSX·XLS 같은 문구). 종전 XLS 는 101번째 시트부터 경고 없이 뺐다 */
export function sheetCapWarning(total: number): ParseWarning | undefined {
  if (total <= MAX_SHEETS) return undefined
  return { message: `시트 ${total}개 가운데 앞 ${MAX_SHEETS}개만 읽었습니다. 뒤 시트 ${total - MAX_SHEETS}개는 빠졌으니 파일을 나눠 다시 넣으세요.`, code: "PARTIAL_PARSE" }
}

/** 통합 문서 하나의 시트 표 글자 예산(ODT 본문 글자 상한과 같은 1,600만 자). 공유 문자열 하나를 칸 여럿이 가리키면 입력은 작아도
 *  표 글이 칸 수만큼 곱으로 커진다(4KB XLSX 칸 1,000개가 1억 자). 예산을 넘는 시트는 그 행에서 표를 자르고 PARTIAL_PARSE 경고 */
export const MAX_SHEET_TEXT = 16 * 1024 * 1024

/** 시트 표 글자 예산의 남은 양: 통합 문서마다 하나를 만들어 시트마다 넘긴다 */
export interface SheetTextBudget {
  left: number
  /** 예산을 넘어 뺀 도형 글 수(sheetShapeTexts) */
  shapeCut?: number
  /** 문서의 BIFF8 시트 표에 보존한 원본 병합 범위의 누계. */
  sourceMergeCount?: number
  /** 통합 문서 표 격자 칸 예산(HWP·HWPX 와 같은 claimTableCells). 처음 쓰는 시트가 만든다 */
  cells?: TableCellBudget
  rowOverflow?: "truncate" | "paragraphs"
}

/** 시트 글자 예산에 걸린 시트 경고에 드는 글. OLE 엑셀 개체가 이 경고를 바깥 문서로 옮길 때 찾는다 */
export const SHEET_TEXT_CUT = "통합 문서 표 글자 예산"

/** 표 칸 예산에 걸린 시트 경고의 끝 글. 그 시트의 칸 글 문단을 골라 쓰는 곳(OLE 엑셀 개체)이 이 글로 찾는다 */
export const SHEET_TABLE_REFUSED = "표 대신 칸 글을 문단으로 냈습니다"

/** 열 수 cols 인 표가 칸 예산(MAX_TABLE_CELLS) 안에서 가질 수 있는 행 수 — 열이 200개면 종전 1만 행 그대로, 더 넓으면 그만큼 줄어든다 */
export function sheetRowCap(cols: number): number {
  return Math.floor(MAX_TABLE_CELLS / Math.max(1, cols))
}

export function sheetToBlocks(
  sheetName: string,
  rows: Map<number, string[]>,
  maxCol: number,
  merges: SheetMerge[],
  sheetIndex: number,
  warnings: ParseWarning[],
  keepAnchoredEmptyCols?: boolean,
  textBudget?: SheetTextBudget,
  formatting?: SheetFormatting,
): IRBlock[] {
  const blocks: IRBlock[] = []
  if (sheetName) {
    blocks.push({
      type: "heading", text: sheetName, level: 2, pageNumber: sheetIndex + 1,
      ...(formatting ? { preserveWhitespace: true, literalText: true } : {}),
    })
  }
  if (rows.size === 0 || maxCol < 0) return blocks

  // 희소 배열의 some·forEach 도 마지막 열까지 빈 자리를 검사한다. XFD 한 칸짜리 행은 실재하는 열만 센다.
  const keepRows: number[] = []
  const used = new Set<number>()
  for (const [r, cells] of rows) {
    let hasValue = false
    for (const key of Object.keys(cells)) {
      if (cells[+key] === "") continue
      hasValue = true
      if (!keepAnchoredEmptyCols) used.add(+key)
    }
    if (hasValue) keepRows.push(r)
  }
  if (!keepRows.length) return blocks
  keepRows.sort((a, b) => a - b)

  // 글 있는 행·열만 표로 편다 — 범위 안의 빈 행·열까지 펼치면 셀 6개짜리 희소 시트(A1~BZ5000)가 5,000행×78열 빈 칸
  // 118만 자가 됐다(#91). keepAnchoredEmptyCols(빈 열 유지 계약)면 열은 종전대로 0 ~ maxCol
  const keepCols = keepAnchoredEmptyCols ? Array.from({ length: maxCol + 1 }, (_, c) => c) : [...used].sort((a, b) => a - b)

  const rowCap = sheetRowCap(keepCols.length)
  // 표 칸 예산(통합 문서 하나): 펼 격자가 글 있는 칸의 SPARSE_GRID_RATIO 배를 넘거나 누계가 MAX_TABLE_CELLS 를
  // 넘으면 표를 세우지 않고 칸 글을 문단으로 낸다(HWP·HWPX 표와 같은 규칙). 종전엔 행마다 칸 하나를 열 r % 256 에 둔 시트(칸 7,812개)가
  // 7,812행 × 256열 빈 칸 격자가 됐고 시트마다 곱해졌다(XLSX 163KB 시트 4개 20.5초·RSS 1.7GB). 칸 행을 만들기 전에 묻고, 문단으로 낼 때는
  // 격자 행 상한으로 자르지 않는다(글자 예산 안에서 모든 행)
  let refused: { area: string; filled: number } | undefined
  if (textBudget) {
    const tableRows = textBudget.rowOverflow === "paragraphs" ? keepRows.length : Math.min(keepRows.length, rowCap)
    let filled = 0
    for (let i = 0; i < tableRows; i++) {
      const row = rows.get(keepRows[i])!
      for (const key of Object.keys(row)) if (keepAnchoredEmptyCols || row[+key] !== "") filled++
    }
    if (!claimTableCells(textBudget.cells ??= newTableCellBudget(), tableRows * keepCols.length, filled)) refused = { area: `${tableRows}행 × ${keepCols.length}열`, filled }
  }
  if (!refused && keepRows.length > rowCap) {
    warnings.push({
      page: sheetIndex + 1,
      message: `시트 "${sheetName}": ${keepRows.length}행 × ${keepCols.length}열 중 앞 ${rowCap}행만 표로 냈습니다 (표 칸 상한 ${MAX_TABLE_CELLS})`,
      code: "TRUNCATED_TABLE",
    })
    keepRows.length = rowCap
  }
  // 글자 예산: 남은 행·열 칸 글 길이를 행마다 더해 예산을 넘는 행부터 뺀다. 칸 글은 공유 문자열을 가리킬 뿐이라 여기까지는 작다
  if (textBudget) {
    let kept = 0
    for (; kept < keepRows.length; kept++) {
      // 행의 칸 글 길이 합(남은 열 밖 칸은 빈 글이라 행 전체로 잰다: 문단으로 낼 때는 행 상한으로 자르지 않아 행 × 열로 돌면 커진다)
      let len = 0
      const row = rows.get(keepRows[kept])!
      for (const key of Object.keys(row)) len += row[+key].length
      if (len > textBudget.left) break
      textBudget.left -= len
    }
    if (kept < keepRows.length) {
      warnings.push({
        page: sheetIndex + 1,
        message: `시트 "${sheetName}": ${SHEET_TEXT_CUT}(${MAX_SHEET_TEXT.toLocaleString("en-US")}자)을 넘어 ${keepRows.length}행 가운데 앞 ${kept}행만 표로 냈습니다`,
        code: "PARTIAL_PARSE",
      })
      textBudget.left = 0
      keepRows.length = kept
      if (kept === 0) return blocks
    }
  }
  if (refused) {
    warnings.push({
      page: sheetIndex + 1,
      message: `시트 "${sheetName}": 표 격자(${refused.area})가 글 있는 칸 ${refused.filled}개의 ${SPARSE_GRID_RATIO}배를 넘거나 통합 문서 표 칸 예산(${MAX_TABLE_CELLS})을 넘어 ${SHEET_TABLE_REFUSED}`,
      code: "TRUNCATED_TABLE",
    })
    for (const r of keepRows) {
      const row = rows.get(r)!
      const links = formatting?.links.get(r)
      for (const key of Object.keys(row)) {
        if (row[+key] === "") continue
        const href = links?.get(+key)
        blocks.push({
          type: "paragraph", text: row[+key], pageNumber: sheetIndex + 1,
          ...(formatting ? { preserveWhitespace: true, sourceCell: formatting.origins.get(r + "," + key) ?? { row: r, col: +key } } : {}),
          ...(href ? { href } : {}),
        })
      }
    }
    return blocks
  }
  // 병합 — 남은 행·열로 줄인다. 머리가 빈 행·열(빠진 줄)에 있으면 병합 안 첫 남은 칸이 머리가 되고, 남은 칸이 없으면 병합을 버린다
  // (시트 전체를 덮는 병합 하나가 칸 수만큼 키를 만들지 않게 남은 행·열만 돈다).
  // 병합끼리 겹치면(손상 파일) 먼저 나온 병합이 칸을 갖는다: 머리 칸이 이미 덮인 병합은 버리고, 앞 병합 칸에 걸치는 병합은 그 앞까지
  // 줄인다. 칸마다 한 번만 표시하니 병합 수와 무관하게 일이 칸 수에 묶인다(종전엔 시트 전체를 덮는 병합 1,000개가 병합마다
  // 칸 20만 개 키를 만들어 22초였다)
  const width = keepCols.length
  const covered = new Uint8Array(keepRows.length * width) // 칸 번호 = 표 행 × width + 표 열
  const mergeMap = new Map<number, CellContext>()
  // 남은 행·열 목록은 오름차순이다: 병합마다 목록 전체를 거르면 행마다 병합이 있는 시트가 제곱 시간이었다(16만 행 30초) → 이분 탐색으로 범위만
  const lower = (a: number[], v: number) => { let lo = 0, hi = a.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] < v) lo = mid + 1; else hi = mid } return lo }
  for (const m of merges) {
    if (m.r2 < m.r1 || m.c2 < m.c1) continue // 거꾸로 적힌 병합(손상 파일) — span 0 이하 칸은 builder 에서 글이 사라진다
    // 병합이 덮는 표 행 [i0, i1)·표 열 [j0, j1)
    const i0 = lower(keepRows, m.r1), i1 = lower(keepRows, m.r2 + 1)
    const j0 = lower(keepCols, m.c1), j1 = lower(keepCols, m.c2 + 1)
    if (i0 >= i1 || j0 >= j1 || covered[i0 * width + j0]) continue
    let j2 = j0 + 1
    while (j2 < j1 && !covered[i0 * width + j2]) j2++
    let i2 = i0 + 1
    grow: for (; i2 < i1; i2++) for (let j = j0; j < j2; j++) if (covered[i2 * width + j]) break grow
    let text = ""
    let href: string | undefined
    findText: for (let i = i0; i < i2; i++) {
      const cells = rows.get(keepRows[i])!
      for (let j = j0; j < j2; j++) {
        if (!cells[keepCols[j]]) continue
        text = cells[keepCols[j]]
        href = formatting?.links.get(keepRows[i])?.get(keepCols[j])
        break findText
      }
    }
    mergeMap.set(i0 * width + j0, { colSpan: j2 - j0, rowSpan: i2 - i0, text, ...(href ? { href } : {}) })
    for (let i = i0; i < i2; i++) covered.fill(1, i * width + j0, i * width + j2)
  }

  // CellContext[][] → buildTable (2-pass)
  const cellRows: CellContext[][] = []
  for (let ri = 0; ri < keepRows.length; ri++) {
    const cells = rows.get(keepRows[ri])
    const links = formatting?.links.get(keepRows[ri])
    const row: CellContext[] = []
    for (let ci = 0; ci < keepCols.length; ci++) {
      const key = ri * width + ci
      const merge = covered[key] ? mergeMap.get(key) : undefined
      if (covered[key] && !merge) continue // 병합 머리가 아닌 덮인 칸
      const column = keepCols[ci]
      const href = cells?.[column] ? links?.get(column) : undefined
      row.push(merge ?? { text: cells?.[column] ?? "", colSpan: 1, rowSpan: 1, ...(href ? { href } : {}) })
    }
    cellRows.push(row)
  }

  const table = buildTable(cellRows, {
    keepAnchoredEmptyCols, maxRows: rowCap, maxCols: keepCols.length, preserveWhitespace: formatting?.preserveWhitespace,
    keepSpannedCols: !!formatting && keepAnchoredEmptyCols,
  })
  if (table.rows > 0) {
    // 표 행·열 → 원본 시트 행·열. buildTable 은 행을 빼지 않고 열은 뒤쪽 빈 열만 자르므로 앞에서부터 표 크기만큼이다
    table.sourceRows = keepRows.slice(0, table.rows)
    table.sourceCols = keepCols.slice(0, table.cols)
    blocks.push({ type: "table", table, pageNumber: sheetIndex + 1 })
  }
  return blocks
}
