/**
 * 선·클립 격자가 있는 쪽의 블록 만들기(page-blocks.ts 에서 나눔): 격자마다 표·틀 칸 블록을 세우고
 * 격자 밖 글은 클러스터 표·XY-Cut 으로 블록화한 뒤 읽기 순서로 합친다(`extractBlocksWithGrids`)
 */

import { GRID_GUTTERS } from "./ocr-gutter-columns.js"
import type { IRBlock, IRTable, BoundingBox } from "../types.js"
import { safeMin, safeMax } from "../utils.js"
import { isProseBoxGrid, isSparseProseGrid } from "./grid-classify.js"
import { extractCells, mapTextToCells, cellTextToString, normalizeUndersegmentedTable, type TextItem, type TableGrid, type LineSegment, type ExtractedCell } from "./line-detector.js"
import { detectClusterTables, findTwoColumnProseCutX, type ClusterItem } from "./cluster-detector.js"
import { copyOcrTextGaps } from "../ocr/text-gaps.js"
import { type NormItem, dominantStyle } from "./text-line.js"
import { drawnColumnDivider, findRuledColumnDivider, splitAtDivider } from "./ruled-columns.js"
import { chartBandGap, columnGutter, xyCutOrder } from "./xy-cut.js"
import { detectPersistentColumnGutter, orderByGutter, detectPanelGutters, orderByPanels, type ColRect } from "./two-column.js"
import { splitProseColumns, type ProseColumns } from "./prose-columns.js"
import { shouldDemoteTable, demoteTableToText, detectListBlocks } from "./block-detect.js"
import type { ImageRegion } from "./image-regions.js"
import { markImageCell } from "./table-trim.js"
import { mergeSliverColumns } from "./table-trim.js"
import { headerLineAbove } from "./grid-header-line.js"
import { CLIP_TABLES, CONT_PARTS, EMPTY_PARTS, FILLER_CELLS, IMAGE_CELL_BOXES, TABLE_COLXS, TABLE_ROWYS, recordCellLines, recordRowRules } from "./table-meta.js"
import { hasCrossingFrames } from "./crossing-frames.js"
import { joinSpreadRowLabels } from "./spread-labels.js"
import { takeClipCellEdges } from "./cell-edges.js"
import { cleanCellText, splitAcrossCells, REGION_LABELS } from "./cell-text.js"
import { splitIndentCells } from "./indent-columns.js"
import { rebuildUnitLine, prependUnitRow, attachUnitRow } from "./table-unit-row.js"
import { WrapLexicon } from "./line-wrap.js"
import { isPageFrameGrid, pageFrameCandidate } from "./page-frame.js"
import type { RuledTable } from "./ruled-band-tables.js"
import { panelBlocks } from "./local-regions.js"
import { buildFrameCellBlocks, takePendingNested, recordFrameTitle, groupFrameParagraphUnits, recordFrameReadingUnit, frameLayoutBoxes, takeFrameSpanningText, frameColumnTextBands, FRAME_RECT_TOL } from "./frame-cell-blocks.js"
import { CELL_SOFT_WRAPS } from "../table/layout-frames.js"
import { groupFlowBoxUnits, flowArrowItems, dropFlowArrowRows } from "./flow-boxes.js"
import { isChartTable, isGlyphBoxGrid, valueAxisBeside } from "./table-roles.js"
import { isSideTabTable, SIDE_TAB_TABLES } from "./side-tabs.js"
import { maxOf, minOf, pushAll } from "./large-arrays.js"
import { rotatedGridBlocks } from "./page-blocks.js"
import { isProseBesidePanel, SIDEBAR_ITEMS, attachParagraphNumbers, clusterTableBlock, chartBlock, mergeAdjacentTableBlocks } from "./page-table-blocks.js"
import { extractPageBlocksFallback } from "./page-fallback.js"
import { leftFirst, splitUnderBoxes } from "./box-order.js"

/**
 * 쪽 틀 판정용 선 — 틀 안에 따로 잡힌 작은 격자(문항 안 <보기>·조건 상자)의 선은 뺀다. 상자 선이 틀 격자를 잘게 쪼개 큰 본문 칸이
 * 사라지면 틀이 표로 서서 두 단 본문이 칸마다 섞였다(3-09월 교육 통합 시험지 2쪽 "문10）…문13）" 9×5 표). 테두리 안을 거의 채운 표의
 * 선도 뺀다. 넣고 보면 쪽 테두리가 제목 행과 빈 열이 붙은 표가 됐다. 90% 를 넘으면 두 줄로 그은 쪽 테두리다
 */
function outsideInnerBoxes(grid: TableGrid, grids: TableGrid[], horizontals: LineSegment[], verticals: LineSegment[]): [LineSegment[], LineSegment[]] {
  const g = grid.bbox, area = (b: TableGrid["bbox"]) => (b.x2 - b.x1) * (b.y2 - b.y1)
  const boxes = grids.map(o => o.bbox).filter(b => b !== g && b.x1 >= g.x1 - 2 && b.x2 <= g.x2 + 2 && b.y1 >= g.y1 - 2 && b.y2 <= g.y2 + 2 && area(b) < area(g) * 0.9)
  if (!boxes.length) return [horizontals, verticals]
  const outside = (l: LineSegment) => !boxes.some(b => Math.min(l.x1, l.x2) >= b.x1 - 2 && Math.max(l.x1, l.x2) <= b.x2 + 2 &&
    Math.min(l.y1, l.y2) >= b.y1 - 2 && Math.max(l.y1, l.y2) <= b.y2 + 2)
  return [horizontals.filter(outside), verticals.filter(outside)]
}

/** OCR 숫자 표 행 펼치기의 격자 행 수 상한 — 점선 행마다 격자 행이 있는 관보 계속비 표는 26행. 전폭 긴 글 칸이 있는 격자는 12 */
const OCR_NUMERIC_MAX_ROWS = 40
const OCR_NUMERIC_MAX_ROWS_FRAMED = 12

/** 상자 변과 세로선의 가로 오차 상한 (pt). 격자 변은 가까운 선들의 평균이라 그림자가 있는 상자는 제 테두리와 3~4pt 어긋난다 */
const FRAME_SIDE_TOL = 5

/**
 * 한 칸 상자의 양옆 변을 세로선이 높이의 절반 넘게 덮는가. 둥근 상자의 왼쪽 변과 제목 꼬리표의 짧은 오른쪽 변(상자 높이의 4%)이 한 칸이 되면 그 폭에
 * 드는 짧은 줄만 상자 글로 먼저 나온다(기록관리 안내서 FAQ 쪽: "☞"·"②" 가 질문보다 앞에)
 */
function sidesRuled(box: TableGrid["bbox"], verticals: LineSegment[]): boolean {
  return [box.x1, box.x2].every(x => verticals.reduce((sum, v) => Math.abs(v.x1 - x) <= FRAME_SIDE_TOL
    ? sum + Math.max(0, Math.min(v.y2, box.y2) - Math.max(v.y1, box.y1)) : sum, 0) >= (box.y2 - box.y1) / 2)
}

export function extractBlocksWithGrids(
  items: NormItem[],
  pageNum: number,
  pageWidth: number,
  pageHeight: number,
  grids: TableGrid[],
  horizontals: LineSegment[],
  verticals: LineSegment[],
  imageRegions: ImageRegion[] = [],
  lex?: WrapLexicon,
  ruled: RuledTable[] = [],
  rawRules: LineSegment[] = horizontals,
  verifiedRightArrows: ImageRegion[] = [],
  /** OCR 래스터를 돌리지 않은 쪽 — 열린 변 추정과 짝인 클러스터 후보 거르기를 더 한다 */
  unrotated = false,
): IRBlock[] {
  // OCR 로 읽은 쪽(글이 모두 인식 결과) — 성긴 산문 격자 판정(isSparseProseGrid)은 이 쪽에서만
  const ocrPage = items.length > 0 && items.every(i => i.fontName === "ocr")
  const blocks: IRBlock[] = []
  const frameParagraphUnits: IRBlock[][] = []
  const usedItems = new Set<NormItem>()
  /** 벡터 막대 차트 영역(값 축 포함) — 그 밑 짧은 띠의 단 절단 문턱(chartBandGap) */
  const charts: { x1: number; x2: number; y1: number }[] = []
  for (const r of ruled) {
    for (const it of r.items) usedItems.add(it)
    blocks.push(r.block)
  }
  const proseSidebars = new Set<IRBlock>()
  // 중첩 클립 그리드(clipParent)에서 만든 표 — 틀 셀을 처리할 때 그 셀의 blocks 로 들어간다.
  // 면적 오름차순 처리라 안쪽 표가 항상 틀보다 먼저 여기 쌓인다
  const pendingNested: Array<{ parent: { x1: number; y1: number; x2: number; y2: number }; block: IRBlock; contained?: true }> = []

  // 그리드를 Y좌표 내림차순 정렬 (위→아래). 셀이 확정된 클립 그리드가 먼저 글을 가져간다 —
  // 틀 표(3×3 테두리 등)가 위에서 먼저 삼키면 안쪽 "발신명의 | 직인" 표가 빈 채로 죽는다.
  // 클립 그리드끼리는 작은 것(중첩표)이 틀(1×1)보다 먼저다.
  // 블록 순서는 마지막에 Y 로 다시 정렬되므로 처리 순서가 출력 순서를 바꾸지 않는다
  const gridArea = (g: TableGrid): number => (g.bbox.x2 - g.bbox.x1) * (g.bbox.y2 - g.bbox.y1)
  const sortedGrids = [...grids].sort((a, b) =>
    (b.cells ? 1 : 0) - (a.cells ? 1 : 0)
    || (a.cells && b.cells ? gridArea(a) - gridArea(b) : 0) // 클립 그리드끼리는 면적 오름차순 — 중첩표가 틀보다 먼저
    // 선 격자 중첩표도 품는 칸보다 먼저, 안쪽 단부터(면적 오름차순)
    || (b.lineNested ? 1 : 0) - (a.lineNested ? 1 : 0)
    || (a.lineNested && b.lineNested ? gridArea(a) - gridArea(b) : 0)
    || b.bbox.y2 - a.bbox.y2)

  for (const grid of sortedGrids) {
    // 1행 다열 그리드는 테이블 헤더일 가능성 높음 → 스킵하여 클러스터 감지에 위임.
    // 클립 그리드(grid.cells)는 셀 기하가 확정된 실제 표라 1행·1열이어도 그대로 낸다
    // (지정서의 "발신명의 | 직인" 1×2 표 실측)
    const numGridRows = grid.rowYs.length - 1
    const numGridCols = grid.colXs.length - 1
    const gridW = grid.bbox.x2 - grid.bbox.x1
    // 선 격자 중첩표를 품은 틀은 머리행·쪽 레이아웃 틀로 거르지 않는다 — 걸러지면 안쪽 표가 칸을 잃고 따로 나간다
    const holdsNested = !grid.cells && pendingNested.some(p => p.contained &&
      p.parent.x1 >= grid.bbox.x1 - FRAME_RECT_TOL && p.parent.x2 <= grid.bbox.x2 + FRAME_RECT_TOL &&
      p.parent.y1 >= grid.bbox.y1 - FRAME_RECT_TOL && p.parent.y2 <= grid.bbox.y2 + FRAME_RECT_TOL)
    if (!grid.cells && !holdsNested && numGridRows === 1 && numGridCols >= 2) continue
    if (!grid.cells && !holdsNested && numGridRows === 1 && numGridCols === 1 && !sidesRuled(grid.bbox, verticals)) continue
    // Full-width one-column frames are usually page layout. The compact
    // repeated-row candidate is checked again after text is mapped to cells.
    if (!grid.cells && !holdsNested && numGridCols === 1 && numGridRows >= 2 &&
        (numGridRows < 5 || gridW > pageWidth * 0.7)) continue
    // 쪽 틀 판정은 틀 후보(쪽 대부분을 덮는 선 격자)만 칸을 뽑아 본다. 같은 선으로 뽑은 칸은 아래 칸 추출에 다시 쓴다
    let frameCells: ExtractedCell[] | undefined
    let frameLinesSame = false
    if (!holdsNested && pageFrameCandidate(grid, pageWidth, pageHeight)) {
      // 상자 선 빼기는 텍스트층 쪽만 — OCR 쪽은 틀을 빼면 표 위 단위 줄("(천원)")이 안쪽 표 머리 칸 글에 붙는다(관보 표 p344, 단위 줄 처리 없음)
      const frameLines = ocrPage ? [horizontals, verticals] as const : outsideInnerBoxes(grid, sortedGrids, horizontals, verticals)
      frameLinesSame = frameLines[0] === horizontals && frameLines[1] === verticals
      frameCells = extractCells(grid, ...frameLines)
      if (isPageFrameGrid(grid, frameCells, pageWidth, pageHeight, items)) continue
    }
    // 그리드 영역 내 텍스트 아이템 수집
    const tableItems: NormItem[] = []
    const pad = 3
    for (const item of items) {
      if (usedItems.has(item)) continue
      // Y 범위 체크
      if (item.y < grid.bbox.y1 - pad || item.y > grid.bbox.y2 + pad) continue
      // X 범위 체크 — 아이템의 시작과 끝이 모두 그리드 안에 있어야 함. OCR 글줄은 가운데가 격자 안이면 글자 높이 절반까지 변을 넘어도 받는다 —
      // 사진 서식에서 칸 끝까지 쓴 안내 문구 줄이 펴기 뒤 바깥 세로선을 2~3pt 넘어 표에서 빠지고 표 뒤 문단으로 나왔다
      const overhang = ocrPage && item.x + item.w / 2 > grid.bbox.x1 && item.x + item.w / 2 < grid.bbox.x2 ? Math.max(pad, item.h * 0.5) : pad
      if (item.x < grid.bbox.x1 - overhang || item.x + item.w > grid.bbox.x2 + overhang) continue
      // 좁은 그리드(120px 미만)에서 큰 아이템이 경계에 걸치면 제외
      // 제목 텍스트가 인접 그리드에 잡히는 것을 방지
      // OCR 글줄은 잉크 외곽이라 칸 안에 다 들어 있어도 오른쪽 변 2pt 안에서 끝나곤 한다: 변을 넘지 않고 상자보다 2pt 넘게 좁은 줄은 상자
      // 글이다. 조직도 상자(폭 20pt)에 쌓인 일곱 줄 가운데 폭이 반 pt 넓은 "보상"·"사위" 두 줄만 상자에서 빠져 쪽 끝 문단으로 갔다.
      // 상자만큼 넓은 줄(시험지 쪽 번호 "3 4" 는 테두리째 한 줄로 검출됨)은 종전대로 뺀다
      const edge = item.x + item.w - grid.bbox.x2
      if (gridW < 120 && edge > -2 && !(ocrPage && edge <= 0 && item.w < gridW - 2)) continue
      tableItems.push(item)
      usedItems.add(item)
    }

    // 가로 표를 90° 돌려 찍은 쪽 — 칸 글이 거의 다 위로 진행하는 격자는 읽는 방향으로 돌려 그 자리에 다시 세운다 (rotatedGridBlocks)
    if (!grid.cells && tableItems.length >= 4) {
      const turned = rotatedGridBlocks(grid, tableItems, horizontals, verticals, pageNum, pageWidth, pageHeight, lex)
      if (turned) {
        for (const it of tableItems) if (it.rotated === undefined) usedItems.delete(it)
        pushAll(blocks, turned)
        continue
      }
    }

    // 셀 추출 — 클립 그리드는 셀이 확정돼 있다
    // 쪽 틀 판정에서 같은 선으로 뽑은 칸이 있으면 그대로 쓴다
    const gutters = GRID_GUTTERS.get(grid)
    const cells = grid.cells ?? (frameCells && !gutters && frameLinesSame
      ? frameCells
      : extractCells(grid, horizontals, gutters ? verticals.concat(gutters) : verticals))
    if (cells.length === 0) continue

    // 텍스트→셀 매핑 (hasSpaceBefore 전파 — 셀 텍스트 단어 공백 복원)
    // 칸 여럿에 걸친 한 조각은 칸마다 한 낱말로 가른다 (splitAcrossCells) — 조각마다 원래 아이템(owners)을 기억해 미배정 환원에 쓴다
    const owners: NormItem[] = []
    const textItems: TextItem[] = tableItems.flatMap(i => splitAcrossCells({
      text: i.text, x: i.x, y: i.y, w: i.w, h: i.h,
      fontSize: i.fontSize, fontName: i.fontName, hasSpaceBefore: i.hasSpaceBefore, syntheticSpace: i.syntheticSpace, spaceAfter: i.spaceAfter, seq: i.seq, fx: i.fx, fw: i.fw, gaps: i.gaps, spaced: i.spaced,
    }, cells).map(t => { owners.push(i); return t }))
    const cellTextMap = mapTextToCells(textItems, cells)
    // 선 격자 칸만: 빈 들여쓰기 열과 사이 선이 없어 합쳐 읽힌 이름 칸을 원본 칸 둘로 (indent-columns)
    if (!grid.cells) splitIndentCells(cells, grid.colXs, cellTextMap)

    // 셀 미배정 아이템 수집 — mapTextToCells는 교차비율 > 0.3만 배정하므로,
    // 그리드 bbox 안에 있지만 어느 셀에도 못 붙은 아이템(세로쓰기 헤더 등)을
    // usedItems에 남겨두면 표에도 프로즈에도 없이 무음 소멸한다.
    const assignedItems = new Set<TextItem>()
    for (const arr of cellTextMap.values()) for (const it of arr) assignedItems.add(it)

    // IRTable 구성
    const numRows = grid.rowYs.length - 1
    const numCols = grid.colXs.length - 1
    const irGrid: import("../types.js").IRCell[][] = Array.from(
      { length: numRows },
      () => Array.from({ length: numCols }, () => ({ text: "", colSpan: 1, rowSpan: 1 })),
    )

    let nestedAttached = false
    const cellBox = (c: ExtractedCell): BoundingBox => ({ page: pageNum, x: c.bbox.x1, y: c.bbox.y1, width: c.bbox.x2 - c.bbox.x1, height: c.bbox.y2 - c.bbox.y1 })
    for (const cell of cells) {
      const cellItems = cellTextMap.get(cell) || []
      // 틀 셀 — 안쪽 클립 그리드가 낸 표를 이 셀의 blocks 에 원문 순서(위→아래)로 넣는다.
      // 지정서·영치증의 "발신명의 | 직인" 표가 틀 뒤 별도 블록으로 빠지던 것을 HWP 파서 IR 과
      // 같은 모양(셀 안 문단 + 중첩표)으로 (v4.12.2)
      const nested = pendingNested.length ? takePendingNested(pendingNested, cell.bbox, !!grid.cells) : []
      // 칸 글 전부를 품고 칸 폭을 거의 다 덮는 한 줄 짧은 글(30자 이하) 1×1 클립은 칸을 한 겹 더 깐 것이지 중첩 표가 아니다 — 통계표
      // 숫자 칸마다 클립이 한 겹 더 깔려 "63,185" 칸이 1×1 표를 품은 칸이 됐다(주택통계 거래량 표, HWPX 는 평칸). 여러 줄 칸("비고 1. …")은
      // 쪽 넘김 칸 잇기가 칸 글줄을 보므로 종전대로 둔다
      const lone = nested.length === 1 && !cellItems.length ? nested[0] : null
      const cw = cell.bbox.x2 - cell.bbox.x1
      if (lone?.table && lone.bbox && lone.table.rows === 1 && lone.table.cols === 1 && CLIP_TABLES.has(lone.table) &&
          !lone.table.cells[0][0].blocks?.some(b => b.type === "table") && lone.bbox.width >= cw * 0.9 &&
          /^[^\n]{1,30}$/.test(lone.table.cells[0][0].text.trim())) {
        irGrid[cell.row][cell.col] = { text: lone.table.cells[0][0].text, colSpan: cell.colSpan, rowSpan: cell.rowSpan, bbox: cellBox(cell) }
        takeClipCellEdges(cell, irGrid[cell.row][cell.col])
        continue
      }
      if (nested.length > 0) {
        nestedAttached = true
        const built = buildFrameCellBlocks(cellItems, nested, pageNum, lex)
        irGrid[cell.row][cell.col] = { text: built.text, colSpan: cell.colSpan, rowSpan: cell.rowSpan, blocks: built.blocks, bbox: cellBox(cell) }
        // 틀 칸 자기 글의 글줄 — 쪽을 넘은 틀 칸의 글 이어짐 판정(table-parts)이 본다 (과제 명세서 "□ 개념" 칸이 다음 쪽 상자 칸으로 이어짐)
        if (cellItems.length) recordCellLines(irGrid[cell.row][cell.col], cellItems)
        takeClipCellEdges(cell, irGrid[cell.row][cell.col])
        continue
      }
      const soft: number[] = []
      const rawText = cellTextToString(cellItems, { box: cell.bbox, lex, soft })
      irGrid[cell.row][cell.col] = {
        text: cleanCellText(rawText, lex),
        colSpan: cell.colSpan,
        rowSpan: cell.rowSpan,
        bbox: cellBox(cell),
      }
      // 어절 경계 꺾임 — 다듬은 뒤에도 줄 수가 같을 때만(줄 번호가 맞아야 한다)
      const cleanLines = irGrid[cell.row][cell.col].text.split("\n")
      if (soft.length && cleanLines.length === rawText.split("\n").length) {
        CELL_SOFT_WRAPS.set(irGrid[cell.row][cell.col], new Set(soft.map(k => cleanLines[k].trim() + "\n" + cleanLines[k + 1].trim())))
      }
      // 1×1 상자는 시각적 글줄 대신 원문 기하로 만든 문단을 함께 둔다. 칸 text 는 keep 모드의 기존 글을 보존한다.
      if (numRows === 1 && numCols === 1 && cellItems.length) {
        irGrid[cell.row][cell.col].blocks = buildFrameCellBlocks(cellItems, [], pageNum, lex).blocks
      }
      const b = cell.bbox
      // 칸을 통째로 덮는 그림은 칸 배경이다(행정업무운영 편람 예시 상자: 칸마다 배경 그림) — 내용 그림으로 보지 않는다
      const isBackdrop = (r: ImageRegion) => r.x1 <= b.x1 + 1 && r.x2 >= b.x2 - 1 && r.y1 <= b.y1 + 1 && r.y2 >= b.y2 - 1
      if (imageRegions.some(r => { const cx = (r.x1 + r.x2) / 2, cy = (r.y1 + r.y2) / 2; return cx > b.x1 && cx < b.x2 && cy > b.y1 && cy < b.y2 && !isBackdrop(r) })) {
        markImageCell(irGrid[cell.row][cell.col])
        IMAGE_CELL_BOXES.set(irGrid[cell.row][cell.col], { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 })
      }
      if (cell.filler && !cellItems.length) FILLER_CELLS.add(irGrid[cell.row][cell.col])
      if (cellItems.length) recordCellLines(irGrid[cell.row][cell.col], cellItems)
      takeClipCellEdges(cell, irGrid[cell.row][cell.col])
    }

    // 숫자 값 행의 벌어진 두 음절 머리 칸("건  축")을 붙인다 (spread-labels)
    if (lex) {
      const boxes = new Map(cells.map(c => [irGrid[c.row][c.col], c.bbox] as const))
      // 두 번째 음절 앞에 진짜 공백 글리프(pdfjs 가 틈에 만든 합성 공백 말고)가 있는 칸 — 원문이 띄웠다
      const spaced = new Set(cells.filter(c => {
        const its = [...(cellTextMap.get(c) ?? [])].sort((a, b) => a.x - b.x)
        return its.length === 2 && !!its[1].hasSpaceBefore && !its[1].syntheticSpace
      }).map(c => irGrid[c.row][c.col]))
      joinSpreadRowLabels(irGrid, lex, REGION_LABELS, cell => boxes.get(cell), cell => spaced.has(cell))
    }
    // 과소분할 표 재구성 (ODL TableStructureNormalizer):
    // 행≤5 + 열≥3 + 셀 안에 텍스트 줄이 뭉친 표는 줄 centerY 기반 row band로 행 복원
    // (중첩표를 품은 틀·셀 클립 그리드는 셀 구조가 확정된 것이라 재구성하지 않는다 — 클립 표에 돌리면 상자 안
    // 문단이 줄마다 행·열로 찢긴다: 보도자료 "[참고] SDG 14" 2×2 상자 → 10×3)
    let finalGrid = irGrid
    let finalRows = numRows
    let rebuiltUsed = false
    let keptRows: Set<number> | null = null
    const unitLine = !grid.cells && numRows >= 3 && numRows <= 5 && numCols >= 3 ? rebuildUnitLine(items, grid) : []
    // OCR 숫자 표는 단위 줄이 없어도 본문을 글줄로 펼친다 — 행 사이 괘선 없는 통계표 본문이 한 행에 27줄씩 쌓였다(국가·권역별 무역액).
    // 칸 글줄 절반 이상이 숫자일 때만: 긴 글 칸 표(관보 당초·변경)는 펼치면 두 칸 글이 줄마다 섞인다
    const numericBody = ocrPage && numRows >= 3 && (() => {
      const ls = irGrid.slice(1).flat().flatMap(c => c.text.split("\n")).map(t => t.trim()).filter(Boolean)
      // 숫자 글줄 = 공백 뺀 글자의 85% 이상이 숫자·소수점·부호 — 이웃 열 수가 붙어 읽힌 줄("-5.4−0.9−0.5")도 숫자 줄이다
      // 날짜가 붙은 글("(삭제2015.4.29.)")은 숫자가 많아도 글이다
      const dated = (t: string) => /[가-힣].*\d{4}\.\s*\d{1,2}\.\s*\d/.test(t)
      const numericLine = (t: string) => { const cs = t.replace(/\s+/g, ""); return !dated(t) && cs.length > 0 && (cs.match(/[\d.,%()+\-−–—△▲▽▼]/g)?.length ?? 0) >= cs.length * 0.85 }
      // 이름·값이 한 상자로 읽힌 줄("중국64,822"·"인도네 7,827시아" — 국적별 순위표처럼 이름 열과 값 열 사이 세로선이 없다)도 숫자 줄이다.
      // 이름이 짧고(한글 6자까지) 값이 천 단위 쉼표 수일 때만 — 긴 글 줄은 숫자가 섞여도 글이고, 지번("광암리528-2답일원")은 값이 아니다
      const labelValueLine = (t: string) => { const hangul = t.match(/[가-힣]/g)?.length ?? 0; return hangul > 0 && hangul <= 6 && !dated(t) && /\d,\d{3}/.test(t) && numericLine(t.replace(/[가-힣()]/g, "")) }
      // 글머리(○·□·"- 글", 음수 "-5.4"·빈 값 "-" 아님) 줄이 둘 넘는 칸은 칸 하나에 담긴 목록이다(세입예산 사업명세서 "○자활근로사업…" 칸) — 행으로 펼치지 않는다
      // 짧은 대시 이름표("- 산 란 계"·"- 육 용 계", 가구당 마릿수 아래 하위 행)는 목록이 아니라 행 이름이다
      const bulletLine = (t: string) => /^\s*[○◦•□■▪]/.test(t) || (/^\s*-\s*[^\d\s.,−-]/.test(t) && t.replace(/\s+/g, "").length > 7)
      const bulletList = irGrid.slice(1).flat().some(c => c.text.split("\n").filter(bulletLine).length >= 2)
      if (bulletList || !ls.length) return false
      // 이름·값 줄은 한 칸짜리 칸에서만 — 여러 칸에 걸친 틀 칸(대차대조표 두 단 "1.화폐발행 27,163,663")은 펼치면 두 단 글이 줄마다 섞인다
      const lvLines = new Set(irGrid.slice(1).flat().filter(c => c.colSpan === 1).flatMap(c => c.text.split("\n")).map(t => t.trim()).filter(labelValueLine))
      const share = ls.filter(t => numericLine(t) || lvLines.has(t)).length / ls.length
      if (share >= 0.5) return true
      // 이름표·값 표(대차대조표 "Ⅱ.비유동자산 / 1.투자자산 / …" | 금액) — 이름표 줄이 많아 숫자 줄이 반에 못 미쳐도, 열마다 숫자 열(80%+)이거나
      // 이름표 열(20%-)로 깔끔히 갈리면 숫자 표다. 긴 글 칸 표는 글이 여러 열에 걸쳐 숫자 줄이 적다
      const colShares = Array.from({ length: numCols }, (_, c) => {
        const cl = irGrid.slice(1).flatMap(row => (row[c]?.text ?? "").split("\n")).map(t => t.trim()).filter(Boolean)
        return cl.length ? cl.filter(numericLine).length / cl.length : null
      }).filter((v): v is number => v !== null)
      return share >= 0.35 && colShares.some(v => v >= 0.8) && colShares.every(v => v >= 0.8 || v <= 0.2)
    })()
    // OCR 숫자 표는 연도 묶음마다 격자 행이 있어(시도별 이동자 수 2024·2025·2026 묶음) 행 상한을 늘린다.
    // 12행 넘는 격자는 전폭 긴 글 칸(쪽 레이아웃 틀 — 설명 글 아래 표들)이 없을 때만 — 틀까지 글줄로 펼치면 쪽 전체가 한 표가 된다
    const layoutProse = irGrid.some(row => row.some(c => c.colSpan >= numCols - 1 && c.text.length > 60))
    const maxRows = numericBody ? (layoutProse ? OCR_NUMERIC_MAX_ROWS_FRAMED : OCR_NUMERIC_MAX_ROWS) : 5
    // OCR 두 행 표(머리 + 본문 한 행)에서 본문 칸 둘 이상이 여러 줄 글(줄 셋 이상, 60% 이상이 한글 6자 넘는 숫자 아닌 줄)이면 펼치지 않는다 —
    // 관보 민원사무 "당초 | 변경" 구비서류는 두 칸 글이 줄마다 행으로 갈려 섞였다. 글 칸 하나 + 금액 열(예산서 산출근거)은 종전대로 펼친다
    const proseLine = (t: string) => (t.match(/[가-힣]/g)?.length ?? 0) > 6 && !/^[-−]?[\d,.]+$/.test(t.replace(/\s+/g, ""))
    const proseCols = numRows === 2 ? (irGrid[1] ?? []).filter(c => {
      const ls = c.text.split("\n").map(t => t.trim()).filter(Boolean)
      return ls.length >= 3 && ls.filter(proseLine).length >= ls.length * 0.6
    }).length : 0
    const twoRowOk = !ocrPage || proseCols < 2
    if (!grid.cells && numRows <= maxRows && numCols >= 3 && !nestedAttached && (numRows <= 2 ? twoRowOk : unitLine.length > 0 || numericBody)) {
      const kept = new Map<number, number>()
      const rebuilt = normalizeUndersegmentedTable(irGrid, grid.colXs, textItems, grid.rowYs, kept, maxRows)
      if (rebuilt) {
        rebuiltUsed = true
        if (ocrPage && numRows >= 3) keptRows = new Set(kept.values())
        // OCR 쪽은 그대로 둔 행(머리 행)의 칸 합침을 잇는다 — 다 1 로 풀면 묶음 제목("중위 추계" 3칸)이 첫 칸에만 남았다.
        // 행 합침은 덮는 행이 모두 그대로 둔 이웃 행일 때만. 글 PDF 는 종전대로(벼·고추 재배면적 표 머리가 HWPX 원본과 더 어긋났다)
        if (!ocrPage) kept.clear()
        const newRow = new Map([...kept].map(([n, o]) => [o, n]))
        const spanRows = (r: number, span: number) => {
          for (let k = 1; k < span; k++) if (newRow.get(r + k) !== (newRow.get(r) ?? -9) + k) return 1
          return span
        }
        finalGrid = rebuilt.map((row, i) => {
          const o = kept.get(i)
          return row.map((rawText, c) => {
            const src = o === undefined ? undefined : irGrid[o]?.[c]
            return { text: cleanCellText(rawText, lex), colSpan: src?.colSpan ?? 1, rowSpan: src ? spanRows(o!, src.rowSpan) : 1, ...(src?.bbox ? { bbox: src.bbox } : {}) }
          })
        })
        finalRows = finalGrid.length
      }
    }
    // 미배정 아이템을 프로즈 경로로 환원 — 과소분할 재구축(rebuiltUsed)은
    // textItems 전체(미배정 포함)를 셀에 재배치하므로 그때는 환원하지 않는다(중복 방지)
    if (!rebuiltUsed) {
      for (let ti = 0; ti < textItems.length; ti++) {
        if (!assignedItems.has(textItems[ti])) usedItems.delete(owners[ti])
      }
    } else if (keptRows) {
      // OCR 3행 이상 재구축은 펼친 행의 띠 안 글만 다시 담는다 — 칸에 못 든 글이 그대로 둔 행·격자 밖(표 위 "항:216 이자수입"·
      // "(단위:천원)")에 있으면 버려졌다(무증상 유실). 그 글은 본문으로 돌려보낸다
      const inExpanded = (it: (typeof textItems)[number]) => {
        const cy = it.y + (it.h > 0 ? it.h : it.fontSize) / 2
        for (let r = 1; r < numRows; r++) if (!keptRows!.has(r) && cy <= grid.rowYs[r] + 1 && cy >= grid.rowYs[r + 1] - 1) return true
        return false
      }
      for (let ti = 0; ti < textItems.length; ti++) {
        if (!assignedItems.has(textItems[ti]) && !inExpanded(textItems[ti])) usedItems.delete(owners[ti])
      }
    }
    if (unitLine.length > 0 && rebuiltUsed && !/^\s*\(\s*단위\s*[:：]/.test(finalGrid[0]?.[0]?.text ?? "")) {
      prependUnitRow(finalGrid, numCols, unitLine, usedItems)
      finalRows++
    }
    if (!rebuiltUsed && attachUnitRow(items, grid, finalGrid, numCols, usedItems)) finalRows++

    // Alternating empty bands are visual row spacing, not empty data records.
    // Only a repeated, populated sequence is a semantic one-column table.
    let semanticOneColumn = false
    if (!grid.cells && !nestedAttached && numCols === 1 && numGridRows >= 2) {
      const populatedRows = finalGrid.filter(row => row[0]?.text.trim())
      if (populatedRows.length >= 4) {
        const fontSizes = tableItems.map(item => item.fontSize).filter(size => size > 0).sort((a, b) => a - b)
        const medianFont = fontSizes[Math.floor(fontSizes.length / 2)] ?? 0
        const meanRowHeight = (grid.bbox.y2 - grid.bbox.y1) / populatedRows.length
        semanticOneColumn = meanRowHeight <= Math.max(30, medianFont * 2.5)
      }
      if (!semanticOneColumn) {
        for (const it of tableItems) usedItems.delete(it)
        continue
      }
      finalGrid = populatedRows
      finalRows = finalGrid.length
    }

    // 격자 바로 위 무괘선 머리행 (텍스트층 글만) — 몸통만 괘선으로 가른 표
    if (!grid.cells && !rebuiltUsed && numCols >= 2) {
      const head = headerLineAbove(items.filter(it => !usedItems.has(it)), grid.colXs, grid.bbox.y2)
      if (head) {
        finalGrid.unshift(head.map(col => ({ text: cleanCellText(cellTextToString(col.map(i => ({
          text: i.text, x: i.x, y: i.y, w: i.w, h: i.h, fontSize: i.fontSize, fontName: i.fontName, hasSpaceBefore: i.hasSpaceBefore, syntheticSpace: i.syntheticSpace, spaceAfter: i.spaceAfter, seq: i.seq, fx: i.fx, fw: i.fw,
        })))), colSpan: 1, rowSpan: 1 })))
        finalRows++
        for (const col of head) for (const it of col) usedItems.add(it)
      }
    }
    // 음영·획 사각형이 어긋나 생긴 빈 실오라기 열 (클립 표 제외 — 한컴 표는 좁은 틈 열이 정답에도 있다)
    let outCols = numCols
    if (!grid.cells && !rebuiltUsed && numCols >= 3) {
      const colXs = [...grid.colXs]
      const fs = tableItems.map(item => item.fontSize).filter(size => size > 0).sort((a, b) => a - b)
      outCols -= mergeSliverColumns(finalGrid, colXs, (fs[fs.length >> 1] ?? 10) * 0.5)
      if (outCols !== numCols) grid.colXs = colXs
    }
    const irTable: IRTable = {
      rows: finalRows,
      cols: outCols,
      cells: finalGrid,
      hasHeader: finalRows > 1,
      ...(semanticOneColumn ? { renderAsTable: true } : {}),
    }
    // 중첩표도 같은 쪽 넘김 규칙을 쓴다 — pendingNested 분기 전에 기하 출처를 기록한다.
    if (grid.cells) { CLIP_TABLES.add(irTable); recordRowRules(irTable, grid.cells, grid.bbox, rawRules) }
    TABLE_COLXS.set(irTable, grid.colXs)
    if (grid.cells) recordFrameTitle(irTable, tableItems, pageNum)
    if (finalRows === numRows) TABLE_ROWYS.set(irTable, grid.rowYs)
    if (grid.continues) CONT_PARTS.set(irTable, grid.continues)

    // 빈 테이블(모든 셀이 빈 문자열) 스킵
    const hasContent = finalGrid.some(row => row.some(cell => cell.text.trim() !== ""))
    // 글 없는 클립 표는 쪽 넘김 조각일 수 있어 잇기 단계까지 둔다 (못 이으면 mergeCrossPageTables 가 버린다)
    const emptyPart = !hasContent && !!grid.cells && !grid.clipParent && !nestedAttached
    if (!hasContent && !emptyPart) continue
    if (emptyPart) EMPTY_PARTS.add(irTable)

    // 쪽 옆 띠의 단원 탭 표 — 틀 칸에 중첩시키지 않는다(틀 칸 글이 이 표 위쪽 끝에서 갈려 읽기 순서가 깨진다).
    // 쪽 블록으로 두면 여러 쪽 변환에서 removeSideTabs 가 자리 되풀이로 뺀다 (#112)
    const ownItems = numCols === 1 ? new Set(tableItems) : null
    if (ownItems && isSideTabTable(grid.bbox, irTable, items.filter(it => !ownItems.has(it)), pageWidth, pageHeight)) {
      SIDE_TAB_TABLES.add(irTable)
      blocks.push({ type: "table", table: irTable, pageNumber: pageNum, bbox: { page: pageNum, x: grid.bbox.x1, y: grid.bbox.y1, width: gridW, height: grid.bbox.y2 - grid.bbox.y1 } })
      continue
    }
    // 중첩 클립 그리드 — 틀 셀이 처리될 때 그 셀의 blocks 로 들어간다 (틀은 면적이 커서 뒤에 온다)
    if (grid.clipParent) {
      const nb: BoundingBox = { page: pageNum, x: grid.bbox.x1, y: grid.bbox.y1, width: grid.bbox.x2 - grid.bbox.x1, height: grid.bbox.y2 - grid.bbox.y1 }
      pendingNested.push({ parent: grid.clipParent, block: { type: "table", table: irTable, pageNumber: pageNum, bbox: nb } })
      continue
    }

    // 프로즈 박스: 가짜 열 위로 전폭 프로즈가 흐르는 표 → 표를 버리고 아이템을
    // 프로즈 폴백으로 재추출 (셀 조인 demote는 찢긴 조각을 스크램블하므로 부적합)
    // 클립 그리드는 셀 기하가 확정된 실제 표 — 프로즈 박스·의사 표 강등을 적용하지 않는다
    // 중첩표를 품은 표는 강등하지 않는다 — 강등 경로는 자기 글 아이템만 되살려 붙은 중첩 블록이 통째로 사라진다
    if (!grid.cells && !nestedAttached && (isProseBoxGrid(grid, verticals, irTable, tableItems) || ocrPage && isSparseProseGrid(irTable))) {
      for (const it of tableItems) usedItems.delete(it)
      continue
    }
    // 벡터로 그린 막대 차트의 눈금선·막대 격자는 표가 아니다 — 값 글자는 차트 영역 안에서
    // 위→아래 줄 순서의 글로 둔다(쪽 본문과 섞으면 열 감지가 본문을 찢는다, table-roles.ts). 칸에 못 붙어 글 흐름으로 돌려보낸
    // 막대 끝 값(격자 위 끝에 걸친 "374")과 격자 옆 값 축 눈금도 차트 글이다(ODL 077 — 값이 두 번 나오고 차트가 범례·출처 뒤로 갔다)
    if (!grid.cells && !nestedAttached && isChartTable(irTable, ocrPage)) {
      // OCR 서식의 한 글자 네모 칸(주민번호·전화번호) 조각은 숫자가 많아도 차트가 아니다 — 글을 돌려보내 둘레 표·글과 함께 제자리에서 읽는다
      if (ocrPage && isGlyphBoxGrid(irTable)) {
        for (const it of tableItems) usedItems.delete(it)
        continue
      }
      for (const it of tableItems) usedItems.add(it)
      const axis = valueAxisBeside(items.filter(it => !usedItems.has(it)), grid.bbox)
      for (const it of axis) usedItems.add(it)
      const x1 = Math.min(grid.bbox.x1, minOf(axis.map(it => it.x))), x2 = Math.max(grid.bbox.x2, maxOf(axis.map(it => it.x + it.w)))
      charts.push({ x1, x2, y1: grid.bbox.y1 })
      blocks.push(chartBlock([...tableItems, ...axis].sort((a, b) => b.y - a.y || a.x - b.x), pageNum, { page: pageNum, x: x1, y: grid.bbox.y1, width: x2 - x1, height: grid.bbox.y2 - grid.bbox.y1 }))
      continue
    }
    // 걸쳐 겹친 글상자 테두리가 한 격자로 묶인 것도 표가 아니다 (crossing-frames) — 차트 판정 뒤에: 막대 사각형도 그림 영역과 엇갈려 겹친다(ODL 078)
    if (!grid.cells && !nestedAttached && hasCrossingFrames(grid, horizontals, verticals)) {
      for (const it of tableItems) usedItems.delete(it)
      continue
    }

    const tableBbox: BoundingBox = {
      page: pageNum,
      x: grid.bbox.x1, y: grid.bbox.y1,
      width: grid.bbox.x2 - grid.bbox.x1, height: grid.bbox.y2 - grid.bbox.y1,
    }

    // A tall, narrow one-cell clip beside an independent prose column is a
    // layout panel. Keep its original lines as one region, not as a data table.
    if (numRows === 1 && numCols === 1 && gridW < pageWidth * 0.35) {
      const prose = finalGrid[0]?.[0]?.text ?? ""
      const besideLines = (side: NormItem[]) => new Set(side.map(it => Math.round(it.y / 3))).size
      const rightLines = items.filter(it => it.x >= grid.bbox.x2 + 3 &&
        it.y >= grid.bbox.y1 && it.y <= grid.bbox.y2)
      const leftLines = items.filter(it => it.x + it.w <= grid.bbox.x1 - 3 &&
        it.y >= grid.bbox.y1 && it.y <= grid.bbox.y2)
      // 짧은 글의 오른쪽 좁은 패널(사이드바)도 왼쪽에 본문 단이 나란하면 패널이다 — 본문 뒤에 읽는다
      if ((prose.length >= 200 && prose.split("\n").length >= 8 &&
          (besideLines(rightLines) >= 8 || besideLines(leftLines) >= 8)) ||
          (gridW < pageWidth * 0.25 && besideLines(leftLines) >= 8 && besideLines(rightLines) === 0)) {
        const sidebar: IRBlock = { type: "paragraph", text: prose, pageNumber: pageNum,
          bbox: tableBbox, style: dominantStyle(tableItems) }
        blocks.push(sidebar)
        proseSidebars.add(sidebar)
        SIDEBAR_ITEMS.set(sidebar, tableItems)
        continue
      }
    }

    // 의사 테이블 필터: 텍스트성 내용 → paragraph로 복원 (구조 보존)
    if (!grid.cells && !nestedAttached && shouldDemoteTable(irTable)) {
      // 칸 안에 뜬 한 칸 상자(머리 칸의 단락 음영, 서식의 한 글자 네모 칸)는 부모 칸의 글이다 — 문단으로 내리면 표 뒤로 빠진다.
      // 글을 돌려보내 나중에 처리되는 부모 격자가 제 칸에 넣게 한다
      if (grid.lineNested && numRows === 1 && numCols === 1) {
        for (const it of tableItems) usedItems.delete(it)
        continue
      }
      const paragraphs = numRows === 1 && numCols === 1 ? irTable.cells[0]?.[0]?.blocks : undefined
      if (paragraphs?.length) { pushAll(blocks, paragraphs); frameParagraphUnits.push(paragraphs); recordFrameReadingUnit(paragraphs, tableBbox); continue }
      const demoted = demoteTableToText(irTable)
      if (demoted) {
        // 텍스트 박스(1x1 또는 1행 그리드) demote 시 앞뒤 줄바꿈으로 본문과 분리
        const text = numGridRows === 1 ? "\n" + demoted + "\n" : demoted
        blocks.push({ type: "paragraph", text, pageNumber: pageNum, bbox: tableBbox, style: dominantStyle(tableItems) })
      }
      continue
    }

    // 선 격자 중첩표 — 자기 상자를 품는 칸(나중에 처리되는 바깥 표)의 blocks 로
    if (grid.lineNested) {
      pendingNested.push({ parent: grid.bbox, block: { type: "table", table: irTable, pageNumber: pageNum, bbox: tableBbox }, contained: true })
      continue
    }
    blocks.push({ type: "table", table: irTable, pageNumber: pageNum, bbox: tableBbox })
  }
  // 틀 셀에 못 붙은 중첩표(틀이 빈 표로 걸러졌거나 셀 좌표가 어긋난 경우) — 종전대로 독립 블록
  for (const p of pendingNested) blocks.push(p.block)

  // 테이블에 속하지 않은 나머지 텍스트 → 일반 블록
  let remaining = attachParagraphNumbers(items.filter(i => !usedItems.has(i)))
  const groupSizes: number[] = []
  let finalTextBlocks: IRBlock[] = []
  let gutterX: number | null = null
  let panels: number[] | null = null
  // 격자(제목 상자·아래 연락처 표)가 있는 쪽의 세 단 본문: 단을 걸친 제목 무리(wideUnits)는 띠 경계로 제자리에 둔다
  const wideUnits = new Set<IRBlock[]>(), wideGroups: boolean[] = []
  let prose: ProseColumns | null = null
  // 글 없는 클립 조각은 빼고, 문단으로 푼 닫힌 상자는 원본 영역 하나로 지면을 판정한다.
  const frameRects = (): ColRect[] => frameLayoutBoxes(blocks.filter(b => !(b.table && EMPTY_PARTS.has(b.table)))).map(b => ({ x: b.x, y: b.y, w: b.width, h: b.height }))
  const divider = drawnColumnDivider(horizontals, verticals, pageWidth, pageHeight, [...remaining, ...frameRects()])
  // OCR 쪽의 처리 절차 띠: 화살표가 그림이 아니라 읽힌 글자(➔)라 띠 묶기(groupFlowBoxUnits)의 그림 증거가 없었다. 두 줄 상자가 한 줄 상자보다
  // 위에서 시작해 먼저 읽히고 화살표 다섯은 클러스터 표의 한 행으로 묶였다(별지 서식 "신청서 작성 ➔ 접수 ➔ 검토 …" 가 "신청서작성 / 검토 / … /
  // 접수" 로). 닫힌 같은 높이 상자 넷 이상을 빠짐없이 잇는 화살표 글자만 상자 사이 문단으로 두고 띠를 한 단위로 읽는다
  const flowArrows: IRBlock[] = []
  if (remaining.length > 0) {
    remaining.sort((a, b) => b.y - a.y || a.x - b.x)
    const arrowItems = new Set(ocrPage ? flowArrowItems(remaining, grids, horizontals, verticals) : [])

    // 클러스터 기반 테이블 감지 (XY-Cut 전에 실행 — 테이블이 쪼개지지 않도록)
    const clusterItems: ClusterItem[] = remaining.map(i => {
      // 반올림 전 x·폭(fx·fw)도 옮긴다 — 표가 안 된 아이템은 이 사본 그대로 본문 줄이 된다. 빠지면 공백 글리프 자리의 실제 틈(0.1pt)을
      // 반올림 좌표(1pt)로 재 "지원(1 인당"·"(5 천원" 같은 거짓 공백이 났다(전통시장 보도자료, mergeLineSimple exactGap)
      const item: ClusterItem = {
        text: i.text, x: i.x, y: i.y, w: i.w, h: i.h,
        fontSize: i.fontSize, fontName: i.fontName, hasSpaceBefore: i.hasSpaceBefore, syntheticSpace: i.syntheticSpace, spaceAfter: i.spaceAfter,
        fx: i.fx, fw: i.fw,
      }
      copyOcrTextGaps(i, item)
      return item
    })
    // 두 단 본문은 쪽 전체 클러스터 표 감지 전에 가른다 — 아래 거터 경로가 단마다 표를 따로 찾는다
    // (fallback 경로의 earlyProseCut 과 같은 순서. 먼저 표로 묶이면 두 단 줄이 한 표 행으로 섞인다)
    prose = divider ? null : splitProseColumns(remaining)
    const proseColumns = divider !== null || prose !== null || findTwoColumnProseCutX(clusterItems) !== null ||
      detectPersistentColumnGutter(remaining.map(i => ({ x: i.x, y: i.y, w: i.w, h: i.h > 0 ? i.h : i.fontSize }))) !== null
    // 표 폭을 거의 다 덮는 글 문단 블록(선 상자 칸, 차트 숫자 라벨 말고)을 행 사이에 품은 후보는 한 표가 아니다 — 상자 위아래 본문 줄의 빈칸 간격이 열로
    // 묶였다(계약서 "著作权人 …" 상자를 사이에 두고 위 제목·아래 "翻译成 ____ （语言）" 본문이 6열 표로, 상자보다 앞에 나왔다)
    // 같은 열 수의 선 격자 표를 세로로 통째 품은 후보도 한 표가 아니다 — 격자가 본문 줄을 가져간 자리를 건너 위 머리띠와 아래 날짜 줄이 4열 표로
    // 묶이고, 같은 열 수라 격자 표와 이어 붙으며 날짜가 본문 앞에 섰다(사이버브릿지 선발 절차 흐름도). 열 수가 다르면 이어 붙지 않는다.
    // OCR 래스터 괘선은 일부 행만 격자가 되고 클러스터 표가 나머지 행을 메운다 — 텍스트층 쪽에만(기록관리 지침 OCR 기울임 3° 의 3열 표)
    const clusterResults = (proseColumns ? [] : detectClusterTables(clusterItems, pageNum, undefined, lex)).filter(cr => {
      const b = cr.bbox
      const overlapX = (x: BoundingBox) => Math.min(x.x + x.width, b.x + b.width) - Math.max(x.x, b.x)
      const straddles = (c: typeof cr, g: BoundingBox) => [...c.usedItems].some(i => i.y > g.y + g.height + 2) && [...c.usedItems].some(i => i.y + i.h < g.y - 2)
      return !blocks.some(x => x.bbox && x.bbox.y >= b.y - 2 && x.bbox.y + x.bbox.height <= b.y + b.height + 2 &&
        (x.type === "paragraph" ? (x.text?.match(/\p{L}/gu)?.length ?? 0) >= 10 && overlapX(x.bbox) >= 0.8 * b.width
          : x.type === "table" && (ocrPage
            // OCR 쪽: 열 수가 다른 선 격자 표가 후보 폭을 거의 다 덮으며 행 사이에 들어 있으면 한 표가 아니다 — 격자 표 위 제목·조직도 줄과
            // 아래 쪽 번호가 격자를 건너 한 표로 묶였다(OCR 벤치 changwon 조직도 쪽: 5×7 후보가 22×9 격자를 품음). 열 수가 같아도 후보 글이
            // 격자 위와 아래에 다 있으면 마찬가지다 — 같은 열 수라 격자 표와 이어 붙으며 격자 아래 줄이 격자 앞에 섰다(돌리지 않은 쪽만 — 열린 변 추정과 짝)
            ? (x.table?.cols !== cr.table.cols || (unrotated && straddles(cr, x.bbox))) && overlapX(x.bbox) >= 0.8 * b.width
            : x.table?.cols === cr.table.cols && overlapX(x.bbox) >= 0.5 * Math.min(x.bbox.width, b.width))))
    })
    if (clusterResults.length > 0) {
      const ciToIdx = new Map<ClusterItem, number>()
      for (let ci = 0; ci < clusterItems.length; ci++) ciToIdx.set(clusterItems[ci], ci)
      const usedClusterIndices = new Set<number>()
      for (const cr of clusterResults) {
        for (const ci of cr.usedItems) {
          const idx = ciToIdx.get(ci)
          if (idx !== undefined) usedClusterIndices.add(idx)
        }
        // 띠 화살표만 든 행은 표 행이 아니다: 표 후보 판정은 종전대로 화살표까지 넣어 하고(둘레 글의 표 묶음이 달라지지 않게) 그 행만 뺀다.
        // 화살표가 다른 글과 한 행에 섞였으면 표 글로 두고 띠 화살표에서 뺀다(두 번 나가지 않게)
        const taken = remaining.filter((it, idx) => arrowItems.has(it) && cr.usedItems.has(clusterItems[idx]))
        if (taken.length && !dropFlowArrowRows(cr.table, taken.length)) for (const it of taken) arrowItems.delete(it)
        if (!cr.table.rows) continue
        blocks.push(clusterTableBlock(cr, remaining.filter((_, idx) => cr.usedItems.has(clusterItems[idx]) && !arrowItems.has(remaining[idx])), pageNum, horizontals))
      }
      remaining = remaining.filter((_, idx) => !usedClusterIndices.has(idx))
    }
    for (const it of arrowItems) {
      flowArrows.push({ type: "paragraph", text: it.text.trim(), pageNumber: pageNum, bbox: { page: pageNum, x: it.x, y: it.y, width: it.w, height: it.h }, style: dominantStyle([it]) })
    }
    pushAll(blocks, flowArrows)
    if (arrowItems.size) remaining = remaining.filter(i => !arrowItems.has(i))
  }

  // 2단 지면 감지 (#64) — 남은 텍스트 아이템과 표 블록 bbox를 합친 기하 신호.
  // 시험지처럼 텍스트가 대부분 표에 흡수된 페이지도 표 bbox만으로 판단된다.
  {
    const rects: ColRect[] = remaining.map(i => ({ x: i.x, y: i.y, w: i.w, h: i.h > 0 ? i.h : i.fontSize }))
    const frames = frameRects()
    for (const b of frames) rects.push(b)
    gutterX = divider?.x ?? columnGutter(remaining, frames) ?? findRuledColumnDivider(
      blocks.filter(b => b.type === "table" && b.bbox && b.table && !EMPTY_PARTS.has(b.table))
        .map(b => ({ x: b.bbox!.x, y: b.bbox!.y, w: b.bbox!.width, h: b.bbox!.height })),
      horizontals, verticals, pageWidth, pageHeight,
    )
    if (prose) gutterX = null
    if (gutterX === null) panels = prose?.gutters ?? detectPanelGutters(rects)
  }

  if (remaining.length > 0) {
    if (gutterX !== null) {
      // 2단 지면: 거터 기준 좌/우/걸침으로 가른 뒤, 각 단 안에서는 기존과 동일하게
      // XY-Cut 그룹 단위로 처리한다 — 단 전체를 한 덩어리로 넘기면 클러스터 표
      // 감지가 문항 사이를 건너뛰며 선지 행들을 거대 표로 흡수한다(granularity 보존).
      const gx = gutterX
      const spanning = divider ? [] : detectListBlocks(takeFrameSpanningText(remaining, gx, pageNum, lex))
      for (const block of spanning) {
        finalTextBlocks.push(block); groupSizes.push(1)
      }
      const allY = remaining.map(i => i.y)
      const pageH = safeMax(allY) - safeMin(allY)
      const gapThreshold = Math.max(15, pageH * 0.03)
      const sides = divider ? splitAtDivider(remaining, divider) : frameColumnTextBands(remaining, spanning, gx)
      const textBlocks: IRBlock[] = []
      for (const side of sides) {
        if (side.length === 0) continue
        for (const group of xyCutOrder(side, gapThreshold, 0, undefined, 0, lex)) {
          if (group.length === 0) continue
          const groupBlocks = extractPageBlocksFallback(group, pageNum, false, true, lex, [], chartBandGap(group, gapThreshold, charts))
          for (const b of groupBlocks) textBlocks.push(b)
          groupSizes.push(groupBlocks.length)
        }
      }
      pushAll(finalTextBlocks, detectListBlocks(textBlocks))
    } else {
      // XY-Cut으로 왼쪽 본문과 오른쪽 부서명 등을 분리 후 개별 처리
      const allY = remaining.map(i => i.y)
      const pageH = safeMax(allY) - safeMin(allY)
      const gapThreshold = Math.max(15, pageH * 0.03)
      const groups = prose ? prose.groups.map(g => g.items) : xyCutOrder(remaining, gapThreshold, 0, undefined, 0, lex)
      if (prose) for (const g of prose.groups) wideGroups.push(g.wide)
      const textBlocks: IRBlock[] = []
      for (const group of groups) {
        if (group.length === 0) continue
        const besideProsePanel = [...proseSidebars].some(sidebar => sidebar.bbox &&
          group.every(item => item.x >= sidebar.bbox!.x + sidebar.bbox!.width + 3) &&
          new Set(group.filter(item => item.y >= sidebar.bbox!.y &&
            item.y <= sidebar.bbox!.y + sidebar.bbox!.height).map(item => Math.round(item.y / 3))).size >= 8)
        const groupBlocks = extractPageBlocksFallback(group, pageNum, false, !besideProsePanel, lex, [], chartBandGap(group, gapThreshold, charts))
        for (const b of groupBlocks) textBlocks.push(b)
        groupSizes.push(groupBlocks.length)
      }
      finalTextBlocks = detectListBlocks(textBlocks) // 1:1 변환 — 그룹 경계(groupSizes) 유지
    }
  }

  // 그룹 단위 Y-정렬 — 블록 단위 Y-정렬은 XY-Cut이 정한 컬럼 읽기 순서(좌단
  // 전체 → 우단 전체)를 행 단위로 재인터리브하므로, XY-Cut 그룹을 한 단위로
  // 묶어 그룹 대표 Y(최상단)로만 정렬하고 그룹 내부 순서는 보존한다.
  // 같은 1×1 상자의 문단은 함께 읽고, 확인된 처리절차 띠는 그보다 큰 단위로 둔다.
  const units: IRBlock[][] = groupFrameParagraphUnits(groupFlowBoxUnits(blocks, grids, horizontals, verticals, verifiedRightArrows, flowArrows), frameParagraphUnits)
  const boxes = [...units]
  let off = 0
  for (const size of groupSizes) {
    const unit = finalTextBlocks.slice(off, off + size)
    off += size
    const parts = unit.length > 0 ? splitUnderBoxes(unit, boxes) : []
    pushAll(units, parts)
    if (wideGroups.shift()) for (const part of parts) wideUnits.add(part)
  }
  const unitTopY = (u: IRBlock[]) => {
    let top = 0
    for (const b of u) {
      if (b.bbox && b.bbox.y + b.bbox.height > top) top = b.bbox.y + b.bbox.height
    }
    return top
  }
  if (panels && units.length > 1) {
    const unitBox = (u: IRBlock[]): ColRect => {
      const bs = u.filter(b => b.bbox).map(b => b.bbox!)
      if (!bs.length) return { x: -1e6, y: 0, w: 2e6, h: 0 }
      const y = minOf(bs.map(b => b.y))
      if (wideUnits.has(u)) return { x: -1e6, y, w: 2e6, h: maxOf(bs.map(b => b.y + b.height)) - y }
      const x = minOf(bs.map(b => b.x))
      return { x, y, w: maxOf(bs.map(b => b.x + b.width)) - x, h: maxOf(bs.map(b => b.y + b.height)) - y }
    }
    const ordered: IRBlock[] = []
    for (const u of orderByPanels(units, unitBox, panels)) for (const b of u) ordered.push(b)
    return mergeAdjacentTableBlocks(ordered)
  }
  if (gutterX !== null && units.length > 1) {
    // 밴드 정렬 (#64): 거터를 가로지르는 유닛(전폭 표·머리글·쪽번호)을 위→아래
    // 밴드 경계로 삼고, 밴드 안에서 좌단 전체(위→아래) → 우단 전체 순으로 배열.
    const gx = gutterX
    const unitRect = (u: IRBlock[]): ColRect => {
      let minX = Infinity, minY = Infinity, maxR = -Infinity, maxT = -Infinity
      for (const b of u) {
        if (!b.bbox) continue
        if (b.bbox.x < minX) minX = b.bbox.x
        if (b.bbox.y < minY) minY = b.bbox.y
        if (b.bbox.x + b.bbox.width > maxR) maxR = b.bbox.x + b.bbox.width
        if (b.bbox.y + b.bbox.height > maxT) maxT = b.bbox.y + b.bbox.height
      }
      // bbox 없는 유닛(방어) — 거터 걸침으로 취급해 맨 뒤 경계로 밀림
      if (!Number.isFinite(minX)) return { x: gx - 1, y: 0, w: 2, h: 0 }
      // 그은 단 구분선 위의 머리글과 아래의 꼬리글은 어느 단에도 들지 않는다
      if (divider && (minY + maxT > 2 * divider.top || minY + maxT < 2 * divider.bottom)) return { x: gx - 1, y: minY, w: 2, h: maxT - minY }
      // 구분선을 2pt 안으로 넘은 글도 제 단의 글이다(단 구분선 판정과 같은 허용 폭). 선에 걸친 묶음으로 보면 다른 단의 윗부분이 먼저 나온다
      if (divider) { if (maxR <= gx + 2) maxR = Math.min(maxR, gx); else if (minX >= gx - 2) minX = Math.max(minX, gx) }
      return { x: minX, y: minY, w: maxR - minX, h: maxT - minY }
    }
    const ordered: IRBlock[] = []
    for (const u of orderByGutter(units, unitRect, gx)) for (const b of u) ordered.push(b)
    return mergeAdjacentTableBlocks(ordered)
  }
  // A landscape sheet can contain two independent portrait pages. In that
  // layout, a slightly higher table on the right must not precede the left
  // page's tables and prose. Require all units to stay within one half.
  if (pageWidth > pageHeight * 1.2 && units.length > 1) {
    const mid = pageWidth / 2
    const sideOf = (unit: IRBlock[]) => {
      let left = false, right = false
      for (const block of unit) {
        if (!block.bbox) return 0
        if (block.bbox.x + block.bbox.width <= mid) left = true
        else if (block.bbox.x >= mid) right = true
        else return 0
      }
      return left && !right ? -1 : right && !left ? 1 : 0
    }
    const left = units.filter(u => sideOf(u) === -1)
    const right = units.filter(u => sideOf(u) === 1)
    if (left.length >= 2 && right.length >= 2 && left.length + right.length === units.length &&
        left.some(u => u.some(b => b.type === "table")) && right.some(u => u.some(b => b.type === "table"))) {
      const flatten = (side: IRBlock[][]) => side.sort((a, b) => unitTopY(b) - unitTopY(a)).flat()
      return [...mergeAdjacentTableBlocks(flatten(left)), ...mergeAdjacentTableBlocks(flatten(right))]
    }
  }
  units.sort((a, b) => unitTopY(b) - unitTopY(a)) // PDF는 y가 위가 큼 → 내림차순
  leftFirst(units, unitTopY)
  // A panel can start below the first line of its neighboring prose column.
  // When their vertical spans coincide, read the left column before the right one.
  for (const sidebar of proseSidebars) {
    const box = sidebar.bbox!
    const sidebarIndex = units.findIndex(unit => unit.includes(sidebar))
    const peerIndex = units.findIndex(unit => unit.some(b => b.type === "paragraph" && b.text && b.text.length >= 200 && b.bbox &&
      b.bbox.x >= box.x + box.width + 3 &&
      Math.max(0, Math.min(box.y + box.height, b.bbox.y + b.bbox.height) - Math.max(box.y, b.bbox.y)) >=
        Math.min(box.height, b.bbox.height) * 0.6))
    if (sidebarIndex > peerIndex && peerIndex >= 0) {
      const [unit] = units.splice(sidebarIndex, 1)
      units.splice(peerIndex, 0, unit)
      continue
    }
    // A panel on the right is read after the prose column beside it.
    let lastLeft = -1
    units.forEach((unit, index) => { if (isProseBesidePanel(unit, box)) lastLeft = index })
    const current = units.findIndex(unit => unit.includes(sidebar))
    if (lastLeft > current) {
      const [unit] = units.splice(current, 1)
      units.splice(lastLeft, 0, unit)
    }
  }
  const ordered: IRBlock[] = []
  for (const u of units) for (const b of u) {
    const panel = SIDEBAR_ITEMS.get(b)
    if (panel) pushAll(ordered, panelBlocks(panel, b, pageNum))
    else ordered.push(b)
  }
  return mergeAdjacentTableBlocks(ordered)
}
