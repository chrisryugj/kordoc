/** 선 정보 없는 쪽의 블록 만들기(page-blocks.ts 에서 나눔): XY-Cut 읽기 순서 fallback(`extractPageBlocksFallback`), 열 글 → 블록, 쪽마다 같은 단 사이 틈 */

import type { IRBlock, BoundingBox, InlineStyle } from "../types.js"
import { safeMin, safeMax } from "../utils.js"
import { detectClusterTables, findTwoColumnProseCutX, type ClusterItem, type ClusterTableResult } from "./cluster-detector.js"
import { detectHeaderlessGrids } from "./cluster-grid.js"
import { copyOcrTextGaps } from "../ocr/text-gaps.js"
import { type NormItem, computeBBox, dominantStyle, groupByY, mergeSuperscriptLines } from "./text-line.js"
import { columnGutter, xyCutOrder } from "./xy-cut.js"
import { splitImagePanels } from "./image-panels.js"
import { detectColumnGutter, detectPersistentColumnGutter, type ColRect } from "./two-column.js"
import { detectColumns, extractWithColumns } from "./columns.js"
import { detectSpecialKoreanTables } from "./block-detect.js"
import { WrapLexicon } from "./line-wrap.js"
import { splitSidebarTitleRegion, splitTrailingColumnRegion } from "./local-regions.js"
import { pushLineParagraphs } from "./paragraph-lines.js"
import { splitTwoColumnProse, figureColumnBands, topTableBand, tieredHeaderTable, stackedTableBands, threeColumnCards, threeColumnInfographic } from "./page-regions.js"
import { splitProseColumns } from "./prose-columns.js"
import { pushAll } from "./large-arrays.js"
import { clusterTableBlock } from "./page-table-blocks.js"

/** Keep aligned-column tables structural instead of escaping their generated Markdown as prose. */
export function columnTextToBlocks(text: string, pageNum: number, bbox: BoundingBox, style?: InlineStyle): IRBlock[] {
  const lines = text.split("\n")
  const blocks: IRBlock[] = []
  const prose: string[] = []
  const flushProse = () => {
    const content = prose.join("\n").trim()
    if (content) blocks.push({ type: "paragraph", text: content, pageNumber: pageNum, bbox, style })
    prose.length = 0
  }
  const cells = (line: string) => line.trim().slice(1, -1).split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, "|"))
  const tableLine = (line: string) => /^\|.*\|\s*$/.test(line.trim())

  for (let i = 0; i < lines.length;) {
    if (tableLine(lines[i]) && i + 2 < lines.length && tableLine(lines[i + 1]) &&
        cells(lines[i + 1]).every(c => /^:?-{3,}:?$/.test(c))) {
      let end = i + 2
      while (end < lines.length && tableLine(lines[end])) end++
      const rows = [cells(lines[i]), ...lines.slice(i + 2, end).map(cells)]
      const cols = rows[0].length
      const values = rows.slice(1).flat().filter(Boolean)
      const numeric = values.filter(value => value.length <= 24 && /\d/.test(value)).length
      if (cols >= 3 && rows.length >= 3 && rows.every(row => row.length === cols) &&
          rows[0].every(value => value.length <= 80) && numeric >= 3 && numeric / values.length >= 0.25) {
        flushProse()
        blocks.push({ type: "table", pageNumber: pageNum, bbox, table: {
          rows: rows.length, cols, hasHeader: true,
          cells: rows.map(row => row.map(value => ({ text: value, rowSpan: 1, colSpan: 1 }))),
        } })
        i = end
        continue
      }
    }
    // 표로 인정하지 않은 열 줄은 칸 글을 이어 원래 줄로 — "| a | b |" 모양을 그대로 두면 이스케이프된 파이프 문단이 된다
    if (tableLine(lines[i])) {
      const cellTexts = cells(lines[i])
      if (!cellTexts.every(c => /^:?-{3,}:?$/.test(c))) prose.push(cellTexts.filter(Boolean).join(" "))
    } else prose.push(lines[i])
    i++
  }
  flushProse()
  return blocks
}

/**
 * 윗부분 띠에서 찾은 거터가 쪽 전체 거터와 어긋나면 쪽 전체 쪽을 믿는다 — 윗띠 스캔은 가장 왼쪽 빈 자리를 고르므로, 한 단 안에서
 * 차트 옆이 넓게 빈 자리를 거터로 잡는다(ODL 199 슬라이드: 아래 띠의 캡션·각주를 뺀 윗띠 거터 285pt 는 왼 패널 차트 오른쪽이라
 * 왼 패널 캡션·각주가 단을 가르는 경계 줄이 됐고, 쪽 전체 거터 354pt 가 두 패널 사이다). 쪽 전체 거터는 좌우 균형·행 가드를 다 통과한 값이다
 */
function persistentGutter(textRects: ColRect[]): number | null {
  const cut = detectPersistentColumnGutter(textRects)
  if (cut === null) return null
  const whole = detectColumnGutter(textRects)
  return whole !== null && Math.abs(whole - cut) > 10 ? whole : cut
}

/** 세 열 넘게 줄을 맞춘 글이 표가 될 때만 그 블록을 낸다. 표가 되지 않은 열 글은 모든 줄이 한 문단이 되므로(업무계획에서 목록 한 쪽이 통째로) 줄 문단으로 읽는다 */
function columnTableBlocks(yLines: NormItem[][], items: NormItem[], pageNum: number): IRBlock[] | null {
  const columns = detectColumns(yLines)
  if (!columns) return null
  const blocks = columnTextToBlocks(extractWithColumns(yLines, columns), pageNum, computeBBox(items, pageNum), dominantStyle(items))
  return blocks.some(b => b.type === "table") ? blocks : null
}

/**
 * 기존 휴리스틱 기반 페이지 블록 추출 (선이 없는 PDF 대비 fallback).
 *
 * fullPage: 페이지 전체 아이템으로 호출됐을 때만 true — 2단 조판 본문 감지는
 * 전체 지면 기준 신호라, XY-Cut 그룹(부분 집합) 재호출에서는 오발화하므로 끈다.
 *
 * detectTables: false 면 표 감지(클러스터·다열 정렬·한국어 특수표)를 모두 끄고
 * 자연 읽기순 텍스트만 낸다 (#64 opt-out).
 */
export function extractPageBlocksFallback(items: NormItem[], pageNum: number, fullPage = false, detectTables = true, lex?: WrapLexicon, figures: ColRect[] = [], minGap = 0): IRBlock[] {
  if (items.length === 0) return []

  if (fullPage && detectTables) {
    const bands = stackedTableBands(items)
    if (bands) {
      const blocks: IRBlock[] = []
      for (let i = 0; i < bands.tables.length; i++) {
        pushAll(blocks, extractPageBlocksFallback(bands.tables[i], pageNum, false, true, lex))
        if (i < bands.between.length) pushAll(blocks, extractPageBlocksFallback(bands.between[i], pageNum, false, false, lex))
      }
      pushAll(blocks, extractPageBlocksFallback(bands.caption, pageNum, false, false, lex))
      pushAll(blocks, extractPageBlocksFallback(bands.body, pageNum, true, true, lex))
      return blocks
    }
  }
  if (fullPage) {
    const infographic = threeColumnInfographic(items)
    if (infographic) return infographic.flatMap(group => extractPageBlocksFallback(group, pageNum, false, detectTables, lex))
    const cards = threeColumnCards(items)
    if (cards) return cards.flatMap(group => extractPageBlocksFallback(group, pageNum, false, detectTables, lex))
    const columns = splitProseColumns(items)
    if (columns) return columns.groups.flatMap(group => extractPageBlocksFallback(group.items, pageNum, false, detectTables, lex))
  }

  const blocks: IRBlock[] = []

  // 1단계: 클러스터 기반 테이블 감지 우선 (헤더 감지 시 정확도 높음)
  const clusterItems: ClusterItem[] = items.map(i => {
    const item: ClusterItem = {
      text: i.text, x: i.x, y: i.y, w: i.w, h: i.h,
      fontSize: i.fontSize, fontName: i.fontName, hasSpaceBefore: i.hasSpaceBefore, syntheticSpace: i.syntheticSpace, spaceAfter: i.spaceAfter,
      fx: i.fx, fw: i.fw,
    }
    copyOcrTextGaps(i, item)
    return item
  })
  // A page with two justified prose columns must be partitioned before
  // cluster-table detection. Otherwise paired footnotes and body lines can
  // become a single false table, and their source coordinates are lost.
  const textRects: ColRect[] = items.map(i => ({ x: i.x, y: i.y, w: i.w, h: i.h > 0 ? i.h : i.fontSize, ...(i.fontName === "ocr" && [...i.text.trim()].length === 1 ? { ocrGlyph: true } : {}) }))
  const imagePanels = fullPage ? splitImagePanels(items, figures) : null
  if (imagePanels) return imagePanels.flatMap(group => extractPageBlocksFallback(group, pageNum, false, detectTables, lex))
  // 한 단 위쪽을 그림이 차지하면 글만으로는 거터가 끊겨 보인다 — 그림 사각형을 더해 쪽 전체 거터를 확정한다
  const earlyProseCut = fullPage && detectTables
    ? findTwoColumnProseCutX(clusterItems) ?? persistentGutter(textRects) ??
      (figures.length > 0 ? detectColumnGutter([...textRects, ...figures]) : null)
    : null
  if (earlyProseCut !== null) {
    const band = topTableBand(items)
    if (band) {
      const tiered = tieredHeaderTable(band.top, pageNum)
      return [
        ...(tiered ? [tiered] : extractPageBlocksFallback(band.top, pageNum, false, detectTables, lex)),
        ...extractPageBlocksFallback(band.rest, pageNum, true, detectTables, lex),
      ]
    }
    return splitTwoColumnProse(items, earlyProseCut)
      .flatMap(group => extractPageBlocksFallback(group, pageNum, false, detectTables, lex))
  }
  if (fullPage && detectTables && figures.length > 0) {
    const bands = figureColumnBands(items, figures)
    if (bands) return bands.flatMap(group => extractPageBlocksFallback(group, pageNum, false, detectTables, lex))
  }
  if (fullPage && detectTables) {
    const sidebar = splitSidebarTitleRegion(items)
    if (sidebar) return sidebar.flatMap((region, index) => extractPageBlocksFallback(region, pageNum, false, index === 2 ? false : detectTables, lex))
    const regions = splitTrailingColumnRegion(items)
    if (regions) return regions.flatMap(region => extractPageBlocksFallback(region, pageNum, false, detectTables, lex))
  }
  const rejected: { prose: number; cutX?: number } = { prose: 0 }
  const clusterResults = detectTables ? detectClusterTables(clusterItems, pageNum, rejected, lex) : []
  // 두 단 본문으로 걸러낸 OCR 군집의 단 경계 — 단마다 다시 읽는다(단 안 진짜 표는 다시 잡힌다). 경계 줄 글은 splitTwoColumnProse 가 띠로 둔다
  if (rejected.cutX !== undefined) {
    const groups = splitTwoColumnProse(items, rejected.cutX)
    if (groups.length > 1 && groups.every(g => g.length < items.length)) return groups.flatMap(g => extractPageBlocksFallback(g, pageNum, false, detectTables, lex))
  }

  const pushTables = (found: ClusterTableResult[]) => {
    const ciToIdx = new Map<ClusterItem, number>()
    for (let ci = 0; ci < clusterItems.length; ci++) ciToIdx.set(clusterItems[ci], ci)
    const usedIndices = new Set<number>()
    for (const cr of found) {
      for (const ci of cr.usedItems) {
        const idx = ciToIdx.get(ci)
        if (idx !== undefined) usedIndices.add(idx)
      }
      blocks.push(clusterTableBlock(cr, items.filter((_, idx) => cr.usedItems.has(clusterItems[idx])), pageNum))
    }

    // 테이블에 속하지 않은 나머지 텍스트 → 일반 블록
    const remaining = items.filter((_, idx) => !usedIndices.has(idx))
    if (remaining.length > 0) pushLineParagraphs(blocks, mergeSuperscriptLines(groupByY(remaining)), pageNum, lex)

    blocks.sort((a, b) => {
      const ay = a.bbox ? (a.bbox.y + a.bbox.height) : 0
      const by = b.bbox ? (b.bbox.y + b.bbox.height) : 0
      return by - ay
    })
  }
  if (clusterResults.length > 0) pushTables(clusterResults)
  else {
    // 2단계: 레거시 컬럼 감지 (3+ 열)
    // 2단 조판 본문(속기록류)은 들여쓰기 x-피크가 3+ 열로 오인돼 페이지 전체가
    // 행 인터리브 탭 텍스트로 뭉개진다 → 단 분리 경로에 위임
    let proseCutX = fullPage ? findTwoColumnProseCutX(items) : null
    // 프로즈 전용 검출이 불발하는 2단 지면(시험지 등 — 마커 다량·짧은 선지 줄)은
    // 기하 전용 거터 검출로 보강 (#64)
    if (proseCutX === null && fullPage) {
      proseCutX = columnGutter(items)
    }
    const allYLines = mergeSuperscriptLines(groupByY(items))
    // 정렬이 산문으로 판정된 쪽(rejected.prose)은 그 열이 표 열의 증거가 아니다 — 열 표로 묶지 않고 XY-Cut 으로 읽는다
    const columnBlocks = proseCutX !== null || !detectTables || rejected.prose > 0 ? null : columnTableBlocks(allYLines, items, pageNum)

    if (columnBlocks) pushAll(blocks, columnBlocks)
    else {
      // 3단계: XY-Cut으로 읽기 순서 결정.
      // 2단 조판 본문은 전폭 제목/목차 줄이 X 프로젝션을 막아 XY-Cut이 단을 못
      // 가르는 경우가 있어(속기록 1면) 검출된 컷으로 직접 분리한다.
      const allY = items.map(i => i.y)
      const pageHeight = safeMax(allY) - safeMin(allY)
      const gapThreshold = Math.max(15, pageHeight * 0.03)

      const orderedGroups = proseCutX !== null
        ? splitTwoColumnProse(items, proseCutX)
        : xyCutOrder(items, gapThreshold, 0, undefined, minGap, lex)

      const groups = orderedGroups.filter(group => group.length > 0).map(group => {
        const yLines = mergeSuperscriptLines(groupByY(group))
        return { yLines, table: detectTables ? columnTableBlocks(yLines, group, pageNum) : null }
      })
      // 다른 판정이 모두 표를 못 찾은 쪽에서만 머리 줄 없는 격자를 본다. 먼저 보면 더 잘게 나눈 표를 가로막는다(`ls -l` 출력 9열이 3열로)
      const grids = proseCutX !== null || !detectTables || rejected.prose > 0 || groups.some(g => g.table) ? [] : detectHeaderlessGrids(clusterItems, pageNum, lex)
      if (grids.length > 0) pushTables(grids)
      else for (const { yLines, table } of groups) {
        if (table) pushAll(blocks, table)
        else pushLineParagraphs(blocks, yLines, pageNum, lex)
      }
    }
  }

  // 한국어 특수 테이블 감지 (구분/항목/종류 패턴)
  return detectTables ? detectSpecialKoreanTables(blocks) : blocks
}
