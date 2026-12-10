/**
 * 생성 표 칸 예산(gen-table.ts·gen-from-template.ts 가 쓴다).
 *
 * 표는 모든 행을 가장 넓은 행의 열 수로 채우고(GFM 빈 칸·HTML 구멍), 칸 하나가 빈 칸이어도 XML 약 560자다. 상한이 없어
 * 첫 행만 1천 열인 6KB 원고가 "Invalid string length" 로 죽고, 100만 자 표 원고가 섹션 XML 2.57억 자, 계단꼴 700행 원고는
 * 생성물을 다시 열면 ZIP_BOMB 였다. 열은 파서와 같은 MAX_COLS(200), 칸은 문서 전체에서 GEN_TABLE_CELLS 까지 깔고, 넘는 칸 글은
 * 마지막 칸에 합친다(파서 TRUNCATED_TABLE 과 같은 처리). 예산을 다 쓴 뒤의 표는 칸 글을 문단으로 낸다(파서가 예산 밖 표를 다루는 방식).
 *
 * 값: kordoc 파서는 섹션 글을 UTF-16 바이트(글자 수 × 2)로 세어 해제 상한 MAX_DECOMPRESS_SIZE(256MB), 곧 약 1.34억 자까지 연다.
 * 파서 칸 상한(MAX_TABLE_CELLS 200만)을 그대로 쓰면 섹션이 11억 자라 문자열 상한도 넘는다. 30만 칸은 1.69억 자로 다시 열지 못했고
 * (실측), 15만 칸이면 빈 칸만으로 약 8,400만 자다. 표 하나는 칸 2개 몫(표 머리 XML)을 더 쓴다
 */

import { MAX_COLS } from "../table/builder.js"

/** 문서 하나에 까는 표 칸(격자 행 × 열, 중첩 표 포함) 상한 */
export const GEN_TABLE_CELLS = 150_000
/** 표 하나의 머리 XML(hp:tbl·크기·여백) 몫 — 칸 2개 */
const TABLE_OVERHEAD = 2
let cellsLeft = GEN_TABLE_CELLS
let foldedCells = 0
let flattenedTables = 0

/** 표 칸 예산을 새로 연다(문서 생성 시작) */
export function resetTableBudget(): void { cellsLeft = GEN_TABLE_CELLS; foldedCells = 0; flattenedTables = 0 }

/** 열 cols 표가 깔 수 있는 행 수를 받고 그만큼 예산에서 뺀다. 한 행도 못 깔면 0(빼지 않는다) */
export function claimTableRows(cols: number, rows: number): number {
  const keep = Math.min(rows, Math.floor((cellsLeft - TABLE_OVERHEAD) / Math.max(1, cols)))
  if (keep <= 0) return 0
  cellsLeft -= keep * cols + TABLE_OVERHEAD
  return keep
}

/** 상한 밖이라 마지막 칸에 글을 합친 칸 수를 더한다 */
export function noteFoldedCells(n: number): void { foldedCells += n }

/** 예산을 다 써 칸 글을 문단으로 낸 표 하나를 센다 */
export function noteFlattenedTable(): void { flattenedTables++ }

/** 이번 문서에서 줄인 표가 있으면 경고 한 줄(읽으면 비운다) */
export function takeTableFoldWarning(): string | null {
  if (!foldedCells && !flattenedTables) return null
  const parts = [
    foldedCells ? `칸 ${foldedCells}개는 마지막 칸에 글을 합쳤습니다` : "",
    flattenedTables ? `표 ${flattenedTables}개는 칸 글을 문단으로 냈습니다` : "",
  ].filter(Boolean)
  foldedCells = 0
  flattenedTables = 0
  return `생성 표 상한(열 ${MAX_COLS}·문서 표 칸 ${GEN_TABLE_CELLS})을 넘어 ${parts.join(", ")}`
}

/** 행 길이 최댓값(1 이상). 행이 수십만 개면 Math.max(...배열) 이 호출 스택을 넘는다 */
export function maxRowLength(rows: string[][]): number {
  let m = 1
  for (const r of rows) if (r.length > m) m = r.length
  return m
}

/**
 * GFM 표 행을 열 상한·문서 칸 예산에 맞춘다. 200열 밖 칸 글은 200번째 칸에, 예산 밖 행의 글은 남은 마지막 행의 마지막 칸에
 * 줄을 바꿔 합친다. 상한 안이면 받은 배열을 그대로 돌려준다(출력 불변). 예산이 한 행도 안 남았으면 null(호출부가 문단으로)
 */
export function fitGfmRows(rows: string[][]): string[][] | null {
  let out = rows
  if (rows.some((r) => r.length > MAX_COLS)) {
    out = rows.map((r) => {
      if (r.length <= MAX_COLS) return r
      noteFoldedCells(r.length - MAX_COLS)
      return [...r.slice(0, MAX_COLS - 1), r.slice(MAX_COLS - 1).map((c) => c.trim()).filter(Boolean).join(" ")]
    })
  }
  const cols = maxRowLength(out)
  const keep = claimTableRows(cols, out.length)
  if (keep === 0) {
    noteFlattenedTable()
    return null
  }
  if (keep >= out.length) return out
  let n = 0
  const lines: string[] = []
  for (const r of out.slice(keep)) {
    n += r.length
    const line = r.map((c) => c.trim()).filter(Boolean).join(" ")
    if (line) lines.push(line)
  }
  noteFoldedCells(n)
  const last = [...out[keep - 1], ...Array<string>(Math.max(0, cols - out[keep - 1].length)).fill("")]
  last[cols - 1] = [last[cols - 1], ...lines].filter((s) => s.trim()).join("<br>")
  return [...out.slice(0, keep - 1), last]
}
