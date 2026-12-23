/** HWP 5.x 개체 보조: 수식 글, 중첩 상한 아래 글, 표 칸 타입·행 상한·영역 테두리·순차 배치, 그림 블록 (body.ts 에서 나눔) */

import { extractEquationText, createParaTextState, appendParaText, TAG_PARA_TEXT, TAG_EQEDIT, type HwpRecord } from "./record.js"
import { hwpEquationToLatex } from "./equation.js"
import { mathSpan } from "../math-span.js"
import { composeText } from "../shared/pua.js"
import { markNonLayoutTable } from "../table/builder.js"
import type { CellContext, IRBlock, IRTable } from "../types.js"
import type { Edges } from "../table/layout-frames.js"
import type { CellZone } from "../table/cell-zones.js"
import type { Hwp5Ctx } from "./body-state.js"
import { pushCapped } from "../shared/warning-cap.js"

// ─── 수식 ────────────────────────────────────────────

function formatEquationForMarkdown(equation: string): string {
  return mathSpan(hwpEquationToLatex(equation))
}

/** 컨트롤 자식 레코드 범위에서 EQEDIT 수식 추출 */
export function extractEquationFromSlice(records: HwpRecord[], start: number, end: number): string | null {
  for (let i = start; i < end; i++) {
    if (records[i].tagId !== TAG_EQEDIT) continue
    const equation = extractEquationText(records[i].data)
    return equation ? formatEquationForMarkdown(equation) : null
  }
  return null
}

/** 글자 겹침 컨트롤(tcps)이 그리는 글: ctrl id 뒤 글자 수(WORD)·겹친 글자(WCHAR[n])·테두리 종류(BYTE, 0 = 없음) */
export function overlapText(d: Buffer): string {
  const n = d.length >= 6 ? d.readUInt16LE(4) : 0
  return n > 0 && d.length >= 6 + 2 * n ? composeText(d.toString("utf16le", 6, 6 + 2 * n), (d[6 + 2 * n] ?? 0) !== 0) : ""
}

/** 덧말 컨트롤(tdut)이 그리는 글 "본말 덧말": ctrl id 뒤 본말(WORD 글자 수 + WCHAR)·덧말(같은 꼴) */
export function rubyText(d: Buffer): string {
  const n = d.length >= 6 ? d.readUInt16LE(4) : 0, at = 6 + 2 * n
  if (n === 0 || d.length < at) return ""
  const m = d.length >= at + 2 ? d.readUInt16LE(at) : 0
  const sub = m > 0 && d.length >= at + 2 + 2 * m ? d.toString("utf16le", at + 2, at + 2 + 2 * m).trim() : ""
  const main = d.toString("utf16le", 6, at)
  return sub ? `${main} ${sub}` : main
}

/**
 * 중첩 상한(MAX_NEST_DEPTH) 아래 개체의 글: 더 재귀하지 않고 레코드 범위의 문단 글을 줄로 잇는다(리터럴 $·< 는 문단 글과 같은 표지).
 * 종전엔 9단 중첩표 가장 안쪽 글이 경고 없이 빠졌다(같은 문서 HWPX 는 남는다)
 */
export function nestedText(records: HwpRecord[], start: number, end: number): string {
  const lines: string[] = []
  for (let i = start; i < end; i++) {
    if (records[i].tagId !== TAG_PARA_TEXT) continue
    const st = createParaTextState()
    st.dollarMark = true
    appendParaText(st, records[i].data)
    const t = st.text.replace(/[ \t]+/g, " ").trim()
    if (t) lines.push(t)
  }
  return lines.join("\n")
}

/** HWP5 셀 — CellContext + 중첩 구조 */
export interface Hwp5Cell extends CellContext {
  blocks?: IRBlock[]
  isHeader?: boolean
  /** 칸의 보이는 변 (LIST_HEADER borderFillId u16@32 → DocInfo BORDER_FILL) */
  edges?: Edges
  /** 칸 높이가 A4 용지보다 크다 — 여러 쪽에 걸친 칸 */
  pageSpanning?: boolean
  /** 칸 안 블록 전부. 표를 세우지 않을 때(칸 예산) 문단으로 낸다 */
  paras?: IRBlock[]
}

/** A4 용지 높이 (HWPUNIT, 297mm) — 이보다 높은 칸은 한 쪽에 들어갈 수 없다 */
export const A4_HEIGHT = 84188

/** 레이아웃 표 해체(flattenLayoutTables)는 여러 쪽에 걸친 칸이 있는 본문 상자만 — 나머지 표는 같은 문서의 HWPX 처럼 표로 둔다.
 *  보도자료 본문 전체를 9쪽짜리 3×1 상자에 담은 문서(rhwp issue3637)는 표로 두면 문서가 거대한 HTML 칸 하나가 된다 */
export function keepUnlessPageSpanning(table: IRTable, cells: Hwp5Cell[]): void {
  if (!cells.some(c => c.pageSpanning)) markNonLayoutTable(table)
}

/**
 * 표 격자 행 상한. TABLE 레코드의 행 수(u16)는 그대로 믿지 않는다(칸 하나에 65535행을 적은 표 3개, 3KB 가 표마다 1만×200 격자를
 * 그려 7.7초·마크다운 1,806만 자였다). 정상 표는 모든 행이 어느 칸에 덮이므로 행 수 ≤ 칸 rowSpan 합이고, 레코드가 실제로 담은 행
 * (속성·행·열·간격·안 여백 18바이트 뒤 행마다 칸 수 u16, HWPX tr 자리)에 칸 수 + 1 을 더한 값을 넘지 않는다(builder rowCap 과
 * 같은 규칙). 코퍼스 HWP5 표 11,019개 모두 선언 행 수가 두 값 안이다
 */
export function tableRowCap(data: Buffer, cells: Hwp5Cell[]): number {
  const listed = Math.min(data.readUInt16LE(4), Math.max(0, (data.length - 18) >> 1))
  let spanRows = 0
  for (const c of cells) spanRows += c.rowSpan
  return Math.min(spanRows, listed + cells.length + 1)
}

/** TABLE 레코드 영역 목록: 속성 u32·행 u16·열 u16·간격 i16·안 여백 i16×4·행 크기 u16×행 수·테두리 u16 뒤 영역 수 u16, 영역마다
 *  시작 행·열·끝 행·열·테두리(1-based) u16 */
export function tableZones(data: Buffer, defs: Edges[] | undefined): CellZone[] {
  if (!defs?.length || data.length < 22) return []
  const rows = data.readUInt16LE(4)
  let o = 18 + rows * 2 + 2
  if (o + 2 > data.length) return []
  const n = data.readUInt16LE(o)
  o += 2
  const out: CellZone[] = []
  for (let k = 0; k < n && o + 10 <= data.length; k++, o += 10) {
    const [sr, sc, er, ec, bf] = [0, 2, 4, 6, 8].map(d => data.readUInt16LE(o + d))
    const edges = bf > 0 ? defs[bf - 1] : undefined
    if (edges && (edges.t || edges.b || edges.l || edges.r) && er >= sr && ec >= sc) out.push({ sr, sc, er, ec, edges })
  }
  return out
}

/** colAddr 없는 셀(짧은 LIST_HEADER)의 순차 배치 폴백: 좌표가 있으면 parseTableControl 이 builder 직접 배치.
 *  격자에 다 못 들어간 칸은 마지막으로 놓은 칸 글에 잇는다(종전엔 경고 없이 버렸다) */
export function arrangeCells(rows: number, cols: number, cells: Hwp5Cell[], onFold: (n: number) => void): Hwp5Cell[][] {
  const grid: (Hwp5Cell | null)[][] = Array.from({ length: rows }, () => Array(cols).fill(null))
  let cellIdx = 0
  let last: Hwp5Cell | undefined
  for (let r = 0; r < rows && cellIdx < cells.length; r++) {
    for (let c = 0; c < cols && cellIdx < cells.length; c++) {
      if (grid[r][c] !== null) continue
      const cell = cells[cellIdx++]
      grid[r][c] = cell
      last = cell

      for (let dr = 0; dr < cell.rowSpan; dr++) {
        for (let dc = 0; dc < cell.colSpan; dc++) {
          if (dr === 0 && dc === 0) continue
          if (r + dr < rows && c + dc < cols)
            grid[r + dr][c + dc] = { text: "", colSpan: 1, rowSpan: 1 }
        }
      }
    }
  }
  if (last && cellIdx < cells.length) {
    onFold(cells.length - cellIdx)
    for (; cellIdx < cells.length; cellIdx++) {
      const t = cells[cellIdx].text
      if (t.trim()) last.text = last.text.trim() ? `${last.text}\n${t}` : t
    }
  }
  return grid.map(row => row.map(c => c || { text: "", colSpan: 1, rowSpan: 1 }))
}

/**
 * 개체 설명문: 개체 공통 속성(CTRL_HEADER, ctrl id 4바이트 포함) 44바이트 뒤 길이(WORD) + 글(WCHAR) — HWP 5.0 공개 문서 "개체 공통 속성".
 * 없거나 잘렸으면 ""
 */
export function objectDescription(data: Buffer): string {
  if (data.length < 46) return ""
  const len = data.readUInt16LE(44)
  const end = 46 + len * 2
  if (len === 0 || end > data.length) return ""
  return data.subarray(46, end).toString("utf16le").replace(/\0+$/, "")
}

/**
 * SHAPE_COMPONENT_PICTURE → 이미지 블록.
 * rhwp parse_picture(shape.rs)의 고정 레이아웃:
 *   borderColor(4) + borderWidth(4) + borderAttr(4) + 꼭짓점 x4/y4(32) + crop(16)
 *   + padding(8) + 밝기(1)/대비(1)/효과(1) = 71 → binDataId(u16 @71)
 * binDataId는 DocInfo BIN_DATA 1-based 인덱스 → storage_id로 변환 (스트림명 BIN%04X 16진).
 */
export function pictureToImageBlock(data: Buffer, ctx: Hwp5Ctx): IRBlock | null {
  if (data.length < 73) return null
  const binDataId = data.readUInt16LE(71)
  if (binDataId === 0) return null

  const item = ctx.docInfo?.binData[binDataId - 1]
  if (item?.kind === "link") {
    pushCapped(ctx.warnings, "HWP 그림", "외부 연결 이미지", { page: ctx.page, message: `외부 연결 이미지 (binDataId ${binDataId})`, code: "SKIPPED_IMAGE" })
    return null
  }
  // DocInfo BIN_DATA가 없으면 binDataId == storageId 관례에 폴백
  const storageId = item && item.storageId > 0 ? item.storageId : binDataId
  return { type: "image", text: String(storageId), pageNumber: ctx.page }
}
