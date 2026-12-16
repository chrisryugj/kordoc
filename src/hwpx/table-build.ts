/**
 * HWPX 표 구성 (parser.ts에서 분리).
 * TableState → IRTable 변환(셀 메타 재부착)과 </tbl> 완료 공통 처리.
 */

import { buildTable, captionedText, convertTableToText, type TableCellBudget } from "../table/builder.js"
import type { IRBlock, IRCell, IRTable } from "../types.js"
import type { CellCtxEx, TableState, WalkCtx } from "./parser-shared.js"
import { CELL_EDGES, CELL_PARA_PAGES } from "../table/layout-frames.js"
import { applyZoneEdges } from "../table/cell-zones.js"
import { markRepeatHeader, markRowPages } from "../hwp-table-page.js"

/**
 * TableState → IRTable 변환 — 캡션·셀 blocks(중첩표/이미지)·제목셀을 함께 attach (v3.0).
 * buildTable이 CellContext의 확장 필드를 복사하지 않으므로 cellAddr 좌표
 * (없으면 텍스트+스팬 매칭)로 결과 IRCell을 찾아 재부착한다.
 */
/**
 * <hp:tr> 이 하나뿐인데 칸 주소가 모두 같은 뒤쪽 행(rowCnt−1 등)을 가리키는 표 — 앞 행은 저장되지 않았다. 칸이 그 한 행의 열을
 * 빈틈없이 채우면(병합 없이 이어진 열) 0행으로 본다. 종전엔 없는 앞 행이 빈 행으로 생겼다(행 주소 2 → 빈 행 둘 + 글 행)
 */
function normalizeShiftedSingleRow(rows: TableState["rows"]): void {
  if (rows.length !== 1 || !rows[0].length) return
  const cells = rows[0]
  const r = cells[0].rowAddr
  if (!r || cells.some(c => c.rowAddr !== r || c.rowSpan !== 1 || c.colAddr === undefined)) return
  let next = 0
  for (const c of [...cells].sort((a, b) => a.colAddr! - b.colAddr!)) {
    if (c.colAddr !== next) return
    next += Math.max(1, c.colSpan)
  }
  for (const c of cells) c.rowAddr = 0
}

function buildTableWithCellMeta(state: TableState, keepAnchoredEmptyCols?: boolean, keepEmptyParagraphs?: boolean,
  budget?: TableCellBudget): IRTable | null {
  normalizeShiftedSingleRow(state.rows)
  const refused = budget?.refused ?? 0
  const table = buildTable(state.rows, { keepAnchoredEmptyCols, keepEmptyParagraphs, budget })
  // 칸 예산에 걸려 격자를 깔지 않은 표: 호출측이 칸 글을 문단으로 낸다
  if (budget && budget.refused > refused) return null
  if (state.caption) table.caption = state.caption
  if (state.caption && state.captionBelow) table.captionBelow = true
  if (state.sourceId) table.sourceId = state.sourceId
  // 캡션 안 중첩표는 구조도 병행 제공 — caption 문자열은 하위 호환 평탄화로 유지 (#55)
  if (state.captionBlocks?.length) table.captionBlocks = state.captionBlocks

  // 서수 폴백용 앵커 목록 (row-major, 병합 커버 칸 제외) — 소스 tc 수와 1:1일 때만 신뢰
  const anchors: IRCell[] = []
  {
    const covered = new Set<string>()
    for (let r = 0; r < table.rows; r++) {
      for (let c = 0; c < table.cols; c++) {
        if (covered.has(`${r},${c}`)) continue
        const cell = table.cells[r]?.[c]
        if (!cell) continue
        for (let dr = 0; dr < cell.rowSpan; dr++) {
          for (let dc = 0; dc < cell.colSpan; dc++) {
            if (dr === 0 && dc === 0) continue
            if (r + dr < table.rows && c + dc < table.cols) covered.add(`${r + dr},${c + dc}`)
          }
        }
        anchors.push(cell)
        c += cell.colSpan - 1
      }
    }
  }
  const srcCount = state.rows.reduce((s, r) => s + r.length, 0)
  const ordinalReliable = anchors.length === srcCount

  // 보이는 변 — cellAddr 자리의 앵커 칸에 곁정보로 (보이지 않는 틀 표 풀기, v4.17.0)
  const srcCells = state.rows.flat() as CellCtxEx[]
  applyZoneEdges(srcCells, state.zones)
  const anchorSet = new Set(anchors) // 칸마다 앵커 목록을 훑으면 칸 수 제곱 시간(16만 칸 표 2.5초)
  for (const src of srcCells) {
    if (!src.edges || src.rowAddr === undefined || src.colAddr === undefined) continue
    const cand = table.cells[src.rowAddr]?.[src.colAddr]
    if (cand && anchorSet.has(cand)) CELL_EDGES.set(cand, src.edges)
  }
  for (const src of srcCells) {
    const cand = src.paraPages && src.rowAddr !== undefined && src.colAddr !== undefined ? table.cells[src.rowAddr]?.[src.colAddr] : undefined
    if (cand && anchorSet.has(cand)) CELL_PARA_PAGES.set(cand, src.paraPages!)
  }

  const claimed = new Set<IRCell>()
  let flatIdx = -1
  for (const row of state.rows) {
    for (const src of row as CellCtxEx[]) {
      flatIdx++
      // 구조(중첩표·이미지)·왕복 채널 span 문단(v4.0.4)·각주 문단이 있어야 blocks를 나른다 —
      // 평문 셀은 text 평탄화로 충분 (blocks 무게 억제). 각주 셀은 blocks 가 셀 글과 주석을
      // 나눠 가진다 (text 평탄화는 "(주: …)" 인라인 — 하위 호환)
      const needsBlocks = !!src.blocks && src.blocks.length > 0
        && (src.hasStructure || src.blocks.some(b => b.spans || b.footnoteText))
      if (!needsBlocks && !src.isHeader) continue

      // 1순위: cellAddr 절대좌표 (HWPX 표준은 항상 cellAddr 제공)
      let target: IRCell | undefined
      // keepEmptyParagraphs면 buildTable이 trim하지 않으므로 원문 그대로 비교 (#57)
      const trimmed = keepEmptyParagraphs ? src.text : src.text.trim()
      if (src.rowAddr !== undefined && src.colAddr !== undefined) {
        const cand = table.cells[src.rowAddr]?.[src.colAddr]
        if (cand && cand.text === trimmed && !claimed.has(cand)) target = cand
      }
      // 2순위: 텍스트+스팬 매칭 (cellAddr 없는 비표준 파일)
      if (!target) {
        outer: for (const irRow of table.cells) {
          for (const cand of irRow) {
            if (!claimed.has(cand) && cand.text === trimmed && cand.colSpan === src.colSpan && cand.rowSpan === src.rowSpan) {
              target = cand
              break outer
            }
          }
        }
      }
      // 3순위: 서수 폴백 — 동일 텍스트 중복/스팬 불일치로 못 찾은 셀의 blocks 유실 방지
      // (소스 tc 순서 ↔ 앵커 순서가 1:1일 때만 — 그 외엔 오부착이 유실보다 나쁨)
      if (!target && ordinalReliable) {
        const cand = anchors[flatIdx]
        if (cand && !claimed.has(cand)) target = cand
      }
      if (!target) continue
      claimed.add(target)
      if (needsBlocks) {
        target.blocks = src.blocks
        // 같은 칸 주소를 주장한 뒤 칸 글은 builder 가 주인 칸 글 끝에 "\n" 으로 이어 붙였다. 칸 출력은 blocks 만 그리므로 그 글을 문단으로 덧붙인다
        const extra = trimmed && target.text.startsWith(trimmed + "\n") ? target.text.slice(trimmed.length + 1) : ""
        const page = src.blocks![0]?.pageNumber
        if (extra.trim()) target.blocks = [...src.blocks!, ...extra.split("\n").filter(l => l.trim()).map(text => ({ type: "paragraph" as const, text, pageNumber: page }))]
      }
      if (src.isHeader) target.isHeader = true
    }
  }
  return table
}

/**
 * </tbl> 완료 처리 공통 로직 — walkSection/walkParagraphChildren 중복 제거.
 * 중첩표는 부모 IRCell.blocks에 IRBlock(type:'table')로 보존하고(v3.0 — 호이스팅/평탄화 제거),
 * 셀 텍스트에는 하위 호환용 평탄화 텍스트를 남긴다. 최상위 표는 블록으로 추가.
 */
export function completeTable(
  newTable: TableState,
  tableStack: TableState[],
  blocks: IRBlock[],
  ctx: WalkCtx
): TableState | null {
  const parentTable = tableStack.length > 0 ? tableStack.pop()! : null
  if (newTable.rows.every(r => r.length === 0)) { // 셀 없는 표(빈 tr 만) — 캡션만 문단으로
    if (newTable.caption) blocks.push({ type: "paragraph", text: newTable.caption, pageNumber: ctx.page })
    return parentTable
  }
  const ir = buildTableWithCellMeta(newTable, ctx.shared.keepTrailingEmptyCols, ctx.shared.keepEmptyParagraphs, ctx.shared.tableBudget)
  if (ir && newTable.rowPages) markRowPages(ir, newTable.rowPages, newTable.rowEnds)
  if (ir && newTable.repeatHeader) markRepeatHeader(ir)
  // 칸 예산에 걸린 표(격자가 셀 수의 SPARSE_GRID_RATIO 배를 넘거나 문서 누계가 MAX_TABLE_CELLS 를 넘는다)는 표 자리에 캡션과 칸 글
  // 문단을 낸다(글 손실 금지). 종전엔 칸마다 행·열 주소를 엇갈리게 둔 계단꼴 칸 1만 개 표 하나가 1만×196 격자였고 표 수만큼 곱해졌다
  // (표 4개 126KB 가 최대 RSS 2.2GB·27.1초)
  const out: IRBlock[] = ir ? [{ type: "table", table: ir, pageNumber: ctx.page }] : refusedTableBlocks(newTable, ctx.page)
  if (parentTable?.cell) {
    const cell = parentTable.cell
    for (const b of out) (cell.blocks ??= []).push(b)
    if (ir || out.some(b => b.type === "table" || b.type === "image")) cell.hasStructure = true
    // 하위 호환: IRCell.text는 blocks의 평탄화 텍스트를 포함한다
    let flat = convertTableToText(newTable.rows)
    if (newTable.caption) flat = captionedText(flat, newTable.caption, newTable.captionBelow)
    if (flat) {
      // 글자취급(treatAsChar="1") 표는 앞뒤 텍스트와 같은 줄에 놓인다 — 인라인 줄이
      // 열려 있으면 공백으로 잇는다 (#52 후속). 블록/float 표(inline=false)나 문단
      // 첫 항목(lineOpen=false)은 종전대로 `\n`으로 분리한다.
      const inlineJoin = newTable.inline === true && cell.lineOpen === true
      cell.text += (cell.text ? (inlineJoin ? " " : "\n") : "") + flat
      cell.lineOpen = newTable.inline === true
    }
  } else {
    // 부모 표의 셀 밖(비정상 경로) 또는 최상위 — 블록으로 추가
    for (const b of out) blocks.push(b)
  }
  return parentTable
}

/** 세우지 않은 표의 캡션과 칸 블록(칸 문단·중첩표·그림)을 문단 흐름으로. 칸 순서는 tr·tc 순서 그대로 */
function refusedTableBlocks(state: TableState, page: number | undefined): IRBlock[] {
  const cap: IRBlock[] = state.caption ? [{ type: "paragraph", text: state.caption, pageNumber: page }] : []
  const body = (state.rows.flat() as CellCtxEx[]).flatMap(c => c.blocks ?? (c.text.trim() ? [{ type: "paragraph" as const, text: c.text, pageNumber: page }] : []))
  return state.captionBelow ? [...body, ...cap] : [...cap, ...body]
}
