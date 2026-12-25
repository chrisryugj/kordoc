import { claimMemo, memoBudget, noteDropped, type MemoBudget } from "../memo-notes.js"
import { hasRequestedPagesAfter, parsePageRange } from "../page-range.js"
import { escapeLiteralTags } from "../script-tags.js"
import { budgetedChartBlocks } from "../shared/chart-budget.js"
import { lowerBound } from "../shared/lower-bound.js"
import { blocksToMarkdown, escapeLiteralDollar, literalLabel, MAX_COLS, MAX_ROWS, MAX_TABLE_CELLS, newTableCellBudget, type TableCellBudget } from "../table/builder.js"
import type { DocumentMetadata, InternalParseResult, IRBlock, MemoNote, ParseOptions, ParseWarning } from "../types.js"
import { KordocError } from "../utils.js"
import { sheetLinkHref } from "../xlsx/sheet-links.js"
import { a1ToZeroBasedCell, MAX_SHEET_TEXT, sheetToBlocks, type SheetMerge } from "../xlsx/sheet-blocks.js"
import { MAX_SHEETS, type Cell8Sheet, type Cell8Workbook } from "./projection.js"
import { readCell8 } from "./runtime.js"

const literalText = (text: string) => escapeLiteralTags(escapeLiteralDollar(text))

export const renderCellMemo = (text: string) => literalLabel(literalText(text), false)

function metadataOf(workbook: Cell8Workbook): DocumentMetadata {
  const properties = workbook.core_properties
  return {
    pageCount: workbook.sourceSheetCount,
    title: properties?.title?.trim(),
    author: properties?.creator?.trim(),
    description: properties?.description?.trim(),
    createdAt: properties?.created?.trim(),
    modifiedAt: properties?.modified?.trim(),
  }
}

export async function extractCellMetadataOnly(buffer: ArrayBuffer) {
  const workbook = await readCell8(buffer, { metadataOnly: true, sheetIndices: [] })
  const limit = workbook.diagnostics.find(diagnostic => diagnostic.code === "sheet_limit_reached")
  const warnings: ParseWarning[] = limit ? [{ code: "PARTIAL_PARSE", message: limit.message }] : []
  return { metadata: metadataOf(workbook), warnings }
}

type Position = { row: number; col: number }
type MemoTarget = Position & { paragraph: string; blockIndex?: number; merge?: SheetMerge; sparseParagraph?: string }
const key = (row: number, col: number) => row + "," + col

function sparseRange<T>(rows: Map<number, T[]>, budget: { visits: number }) {
  const columns = new Map<number, number[]>()
  let rowNumbers: number[] | undefined
  return function visit({ r1, c1, r2, c2 }: SheetMerge, apply: (row: number, col: number) => void) {
    rowNumbers ??= [...rows.keys()].sort((a, b) => a - b)
    for (let i = lowerBound(rowNumbers, r1); i < rowNumbers.length && rowNumbers[i] <= r2; i++) {
      if (--budget.visits < 0) throw oversizedResult()
      const row = rowNumbers[i]
      let cols = columns.get(row)
      if (!cols) {
        cols = Object.keys(rows.get(row)!).map(Number)
        columns.set(row, cols)
      }
      for (let j = lowerBound(cols, c1); j < cols.length && cols[j] <= c2; j++) {
        if (--budget.visits < 0) throw oversizedResult()
        apply(row, cols[j])
      }
    }
  }
}

function sheetValues(sheet: Cell8Sheet, merges: SheetMerge[], budget: { visits: number; text: number }) {
  const rows = new Map<number, string[]>()
  let maxCol = -1
  function put(row: number, col: number, display: string) {
    let cells = rows.get(row)
    if (!cells) rows.set(row, cells = [])
    cells[col] = display
    maxCol = Math.max(maxCol, col)
  }
  for (const [row, col, display] of sheet.cells) {
    if (display) put(row - 1, col - 1, display)
  }
  const labels = new Set<string>()
  const annotations = new Map<number, boolean[]>()
  function mark(row: number, col: number) {
    if (!merges.length) return
    let cells = annotations.get(row)
    if (!cells) annotations.set(row, cells = [])
    cells[col] = true
  }
  const targets = new Map<string, MemoTarget>()
  for (const comment of sheet.comments) {
    const [row, col] = a1ToZeroBasedCell(comment.address)
    targets.set(key(row, col), { row, col, paragraph: "" })
    mark(row, col)
  }
  // 범위 전체가 병합 한 칸일 때만 머리 칸에 표시 글을 둔다. 저장된 값이 있으면 아래 병합 처리에서 그 값을 우선한다.
  let mergedRanges: Set<string> | undefined
  for (const link of sheet.hyperlinks) {
    const [from, to] = link.range.split(":")
    if (to) {
      mergedRanges ??= new Set(sheet.merges)
      if (!mergedRanges.has(link.range)) continue
    }
    const [row, col] = a1ToZeroBasedCell(from)
    mark(row, col)
    if (!link.display || rows.get(row)?.[col]) continue
    put(row, col, link.display)
    labels.add(key(row, col))
  }

  const visit = sparseRange(rows, budget)
  const links = new Map<number, Map<number, string>>()
  function setLink(row: number, col: number, href: string) {
    let perRow = links.get(row)
    if (!perRow) links.set(row, perRow = new Map())
    perRow.set(col, href)
  }
  for (const { target, location, range } of sheet.hyperlinks) {
    const href = sheetLinkHref(target ?? "", location)
    if (!href) continue
    const [from, to] = range.split(":")
    const [r1, c1] = a1ToZeroBasedCell(from)
    const add = (row: number, col: number) => {
      if (links.get(row)?.has(col)) return
      budget.text -= href.length
      if (budget.text < 0) throw oversizedResult()
      setLink(row, col, href)
    }
    if (to) {
      const [r2, c2] = a1ToZeroBasedCell(to)
      visit({ r1, c1, r2, c2 }, add)
    } else if (merges.length || rows.get(r1)?.[c1]) add(r1, c1)
  }

  const origins = new Map<string, Position>()
  const visitAnnotations = sparseRange(annotations, budget)
  if (annotations.size) for (const merge of merges) {
    const notes: string[] = []
    let linked = false
    visitAnnotations(merge, (row, col) => {
      const id = key(row, col)
      if (targets.has(id)) notes.push(id)
      if (labels.has(id) || links.get(row)?.has(col)) linked = true
    })
    if (!linked && !notes.length) continue
    let destination: Position | undefined
    let savedSource: Position | undefined
    let fallbackLabel = ""
    visit(merge, (row, col) => {
      const cells = rows.get(row)!
      if (!cells[col]) return
      destination ??= { row, col }
      if (labels.has(key(row, col))) {
        fallbackLabel ||= cells[col]
        delete cells[col]
      } else savedSource ??= { row, col }
    })
    if (!destination) continue
    const source = savedSource ?? destination
    const { row, col } = destination
    const display = rows.get(source.row)![source.col] || fallbackLabel
    if (source.row !== row || source.col !== col) {
      origins.set(key(row, col), source)
      delete rows.get(source.row)![source.col]
    }
    put(row, col, display)
    const href = links.get(merge.r1)?.get(merge.c1) ?? links.get(source.row)?.get(source.col)
    if (href) setLink(row, col, href)
    if (notes.length) {
      const target = { row, col, merge, paragraph: display.trim() }
      for (const id of notes) {
        const note = targets.get(id)!
        const own = rows.get(note.row)?.[note.col]
        targets.set(id, own && (note.row !== row || note.col !== col)
          ? { ...target, sparseParagraph: own.trim() }
          : target)
      }
      targets.set(key(source.row, source.col), target)
    }
  }
  for (const target of targets.values()) {
    if (!target.merge) target.paragraph = rows.get(target.row)?.[target.col]?.trim() ?? ""
  }
  for (const cells of rows.values()) {
    for (const column of Object.keys(cells)) cells[+column] = literalText(cells[+column])
  }
  return { rows, links, targets, origins, maxCol }
}

function cellMemos(
  sheet: Cell8Sheet, targets: Map<string, MemoTarget>, blocks: IRBlock[], firstBlock: number, budget: MemoBudget,
): MemoNote[] {
  if (!sheet.comments.length) return []
  const tableIndex = blocks.findIndex(block => block.type === "table")
  const table = blocks[tableIndex]?.table
  if (table) {
    const rows = table.sourceRows!, cols = table.sourceCols!
    for (const target of targets.values()) {
      const { row, col, merge } = target
      if (rows[lowerBound(rows, merge?.r1 ?? row)] <= (merge?.r2 ?? row)
        && cols[lowerBound(cols, merge?.c1 ?? col)] <= (merge?.c2 ?? col)) target.blockIndex = firstBlock + tableIndex
    }
  } else blocks.forEach((block, index) => {
    if (!block.sourceCell) return
    const target = targets.get(key(block.sourceCell.row, block.sourceCell.col))
    if (!target) return
    target.blockIndex = firstBlock + index
    target.paragraph = target.sparseParagraph ?? target.paragraph
  })
  const memos: MemoNote[] = []
  for (const comment of sheet.comments) {
    const note = comment.text.replace(/\r\n?/g, "\n").trim()
    const author = comment.author?.trim()
    const text = author && note.startsWith(author + ":") ? note.slice(author.length + 1).trim() : note
    if (!text) continue
    const { paragraph, blockIndex } = targets.get(key(...a1ToZeroBasedCell(comment.address)))!
    const clipped = claimMemo({ text, author, anchor: paragraph || comment.address, paragraph, offset: 0 }, budget)
    if (clipped) memos.push({
      text, ...clipped,
      sourceCell: { sheetNumber: sheet.order + 1, address: comment.address },
      ...(author ? { author } : {}),
      ...(blockIndex !== undefined ? { blockIndex } : {}),
    })
  }
  return memos
}

export function appendCharts(
  sheet: Pick<Cell8Sheet, "order" | "charts">, blocks: IRBlock[], budget: TableCellBudget, warnings: ParseWarning[],
): void {
  const pageNumber = sheet.order + 1
  for (const chart of sheet.charts) {
    const title = chart.title ? literalText(chart.title) : undefined
    if (!chart.series.length) {
      if (title) blocks.push({ type: "paragraph", text: title, pageNumber, preserveWhitespace: true, literalText: true })
      continue
    }

    const categories = new Map<number, string>()
    const positions = new Set<number>()
    const series = chart.series.map(entry => {
      for (const { index, value } of entry.categories) {
        if (!categories.has(index)) categories.set(index, value)
        positions.add(index)
      }
      for (const point of entry.values) positions.add(point.index)
      return new Map(entry.values.map(point => [point.index, point.value]))
    })
    const columns = series.length + 1
    const rows = positions.size + 1
    if (columns > MAX_COLS || rows > MAX_ROWS) throw oversizedResult()
    const refused = budget.refused

    const order = [...positions].sort((a, b) => a - b)
    const rendered = budgetedChartBlocks({
      title,
      kinds: [...new Set(chart.series.map(entry => literalText(entry.kind)))],
      categories: order.map(index => literalText(categories.get(index) || String(index + 1))),
      series: chart.series.map((entry, i) => ({
        name: entry.name ? literalText(entry.name) : `계열 ${i + 1}`,
        values: order.map(index => literalText(series[i].get(index) ?? "")),
      })),
    }, budget, pageNumber, true)
    for (const block of rendered) {
      if (block.table) block.table.literalText = true
      else block.literalText = true
      blocks.push(block)
    }
    if (budget.refused > refused) {
      warnings.push({ code: "TRUNCATED_TABLE", page: pageNumber, message: "차트가 표 칸 예산을 넘어 항목과 값을 문단으로 냈습니다" })
    }
  }
}

const oversizedResult = () => new KordocError("한셀 표가 결과 크기 상한을 초과했습니다. 페이지 범위를 줄여 다시 시도하세요", "OUTPUT_TOO_LARGE")

export async function parseCellDocument(buffer: ArrayBuffer, options?: ParseOptions): Promise<InternalParseResult> {
  const charts = options?.charts === true && options.layoutTables !== "keep"
  const pages = options?.pages !== undefined ? parsePageRange(options.pages, MAX_SHEETS) : undefined
  const workbook = await readCell8(buffer, { charts, sheetIndices: pages && Array.from(pages, page => page - 1) })
  const blocks: IRBlock[] = []
  const warnings: ParseWarning[] = []
  const memos: MemoNote[] = []

  if (options?.pages && hasRequestedPagesAfter(options.pages, workbook.sheet_count, workbook.sourceSheetCount)) {
    warnings.push({
      code: "PARTIAL_PARSE",
      message: `요청한 쪽 범위(${options.pages})에 시트 수 상한(${workbook.sheet_count})으로 읽지 못한 시트가 포함되어 있습니다`,
    })
  }

  // Charts and worksheet tables share the workbook's total cell budget.
  const budget = { left: MAX_SHEET_TEXT, cells: newTableCellBudget(), rowOverflow: "paragraphs" as const }
  const notes = memoBudget()
  const linkBudget = { visits: MAX_TABLE_CELLS, text: MAX_SHEET_TEXT }

  const pagesById = new Map(workbook.sheets.map(sheet => [sheet.id, sheet.order + 1]))
  for (const diagnostic of workbook.diagnostics) {
    const page = diagnostic.sheet_id === undefined ? undefined : pagesById.get(diagnostic.sheet_id)
    if (diagnostic.severity === "info" || (page !== undefined && pages && !pages.has(page))) continue
    warnings.push({ code: "PARTIAL_PARSE", message: diagnostic.message, ...(page !== undefined ? { page } : {}) })
  }

  for (const sheet of workbook.sheets) {
    const page = sheet.order + 1
    if (pages && !pages.has(page)) continue
    options?.onProgress?.(page, workbook.sourceSheetCount)
    for (const diagnostic of sheet.diagnostics) {
      if (diagnostic.severity !== "info") warnings.push({ code: "PARTIAL_PARSE", message: diagnostic.message, page })
    }

    const merges = sheet.merges.map(ref => {
      const [from, to = from] = ref.split(":")
      const [r1, c1] = a1ToZeroBasedCell(from)
      const [r2, c2] = a1ToZeroBasedCell(to)
      return { r1, c1, r2, c2 }
    })
    const values = sheetValues(sheet, merges, linkBudget)
    let maxCol = values.maxCol
    const keepEmptyCols = options?.keepTrailingEmptyCols
    if (keepEmptyCols && sheet.observed_bounds) {
      const [from, to = from] = sheet.observed_bounds.split(":")
      maxCol = Math.max(maxCol, a1ToZeroBasedCell(to)[1])
    }
    if (keepEmptyCols) for (const merge of merges) maxCol = Math.max(maxCol, merge.c2)
    const sheetBlocks = sheetToBlocks(literalText(sheet.name), values.rows, maxCol, merges, sheet.order, warnings, keepEmptyCols, budget, {
      preserveWhitespace: true, links: values.links, origins: values.origins,
    })
    // A sparse sheet can produce one paragraph per populated cell, above the argument limit.
    for (const memo of cellMemos(sheet, values.targets, sheetBlocks, blocks.length, notes)) memos.push(memo)
    for (const block of sheetBlocks) blocks.push(block)
    if (charts) appendCharts(sheet, blocks, budget.cells, warnings)
    for (const drawing of sheet.drawing_text) {
      const text = drawing.paragraphs.join("\n")
      if (text.trim()) blocks.push({ type: "paragraph", text: literalText(text), pageNumber: page, preserveWhitespace: true, literalText: true })
    }
  }

  noteDropped(notes, warnings)
  if (workbook.extraction_status === "partial" && !warnings.some(warning => warning.code === "PARTIAL_PARSE")) {
    warnings.push({ code: "PARTIAL_PARSE", message: "한셀 문서의 일부 기능을 읽을 수 없습니다" })
  }

  return {
    blocks,
    markdown: blocksToMarkdown(blocks, options),
    metadata: metadataOf(workbook),
    warnings: warnings.length ? warnings : undefined,
    ...(memos.length ? { memos } : {}),
  }
}
