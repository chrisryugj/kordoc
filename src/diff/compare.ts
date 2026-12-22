/** 문서 비교 엔진 — IR 레벨 블록 비교로 신구대조표 생성 */

import { parse } from "../index.js"
import { blocksToMarkdown, flattenStructuredListItems } from "../table/builder.js"
import { normalize, normalizedSimilarity, similarity, similarityCost, textProfile, similarityUpperBound, type TextProfile } from "./text-diff.js"
import { alignSequences } from "./align.js"
import { KordocError } from "../utils.js"
import type { IRBlock, IRTable, IRCell, DiffResult, BlockDiff, CellDiff, DiffChangeType, ParseOptions } from "../types.js"

/** 유사도 임계값 — 이 이상이면 modified, 미만이면 removed+added */
const SIMILARITY_THRESHOLD = 0.4
/**
 * 비교 한 번(블록과 바뀐 표의 행 짝짓기 모두)이 쌍 거르기·유사도에 쓸 계산 예산(similarityCost 단위, 1초 안팎).
 * 다 쓰면 남은 쌍(구간 대각선에서 먼 쌍)은 짝으로 보지 않는다. 바뀐 블록은 삭제+추가로 나오고 숨지 않는다
 */
const SIMILARITY_BUDGET = 200_000_000

/**
 * 두 문서를 비교하여 블록 단위 diff 생성.
 * 크로스 포맷 지원 — HWP vs HWPX 비교 가능 (IR 레벨).
 */
export async function compare(
  bufferA: ArrayBuffer,
  bufferB: ArrayBuffer,
  options?: ParseOptions
): Promise<DiffResult> {
  const [resultA, resultB] = await Promise.all([
    // 비교는 쪽 정보를 쓰지 않는다: 줄 캐시 없는 문서를 다시 짜 그리지 않는다(reflowPages 를 주면 따른다)
    parse(bufferA, { reflowPages: false, ...options }),
    parse(bufferB, { reflowPages: false, ...options }),
  ])

  // KordocError 라야 MCP·CLI 가 까닭(암호 문서 안내 등)을 그대로 보인다(일반 Error 는 "문서 처리 중 오류" 로 뭉개졌다)
  if (!resultA.success) throw new KordocError(`문서A 파싱 실패: ${resultA.error}`)
  if (!resultB.success) throw new KordocError(`문서B 파싱 실패: ${resultB.error}`)
  // 비교 결과에는 읽지 못한 곳을 표시할 수 없다. 빠진 부분만 다른 문서를 같다고 판정하지 않는다.
  for (const [side, result] of [["A", resultA], ["B", resultB]] as const) {
    const partial = result.warnings?.find(w => w.code === "PARTIAL_PARSE" || w.code === "TRUNCATED_TABLE" || w.code === "UNSUPPORTED_ELEMENT" || w.code === "NEEDS_OCR" || w.code === "OCR_FAILED")
    if (partial) throw new KordocError(`문서${side}의 일부를 읽지 못해 전체 비교를 중단했습니다. ${partial.message}`)
  }

  // 강조·인용·그림 설명은 형식마다 읽는 정도가 달라(PDF 는 굵게를 다르게 읽고 인용·그림 설명이 없다) 형식이 같을 때만 견준다
  return diffBlocks(resultA.blocks, resultB.blocks, { markup: resultA.fileType === resultB.fileType })
}

/** diffBlocks 옵션 */
export interface DiffBlocksOptions {
  /**
   * 마크다운에 보이는 꾸밈(인라인 강조 span·인용·그림 설명)만 바뀐 블록도 바뀜으로 본다 (기본 켬).
   * 형식이 다른 두 문서(HWP ↔ PDF 등)는 형식마다 이 값을 읽는 정도가 달라 가짜 바뀜이 나므로 끈다(compare 는 형식이 다르면 끈다)
   */
  markup?: boolean
}

/**
 * IRBlock[] 간 diff: 정규화한 글(표는 차원과 모든 칸 글)이 같은 블록을 기준점으로 맞추고(Myers),
 * 기준점 사이 블록만 유사도로 짝짓는다. unchanged 는 글이 같은 짝뿐이고, 나머지 짝은 modified 와 실제 유사도
 */
export function diffBlocks(blocksA: IRBlock[], blocksB: IRBlock[], options?: DiffBlocksOptions): DiffResult {
  const markup = options?.markup ?? true
  const prep = (b: IRBlock) => prepareBlock(b, markup)
  const left = blocksA.map(prep), right = blocksB.map(prep)
  const ids = new Map<string, number>()
  const idOf = ({ key }: ComparisonBlock): number => {
    let id = ids.get(key)
    if (id === undefined) ids.set(key, (id = ids.size))
    return id
  }
  const idsA = Int32Array.from(left, idOf), idsB = Int32Array.from(right, idOf)
  const budget = { left: SIMILARITY_BUDGET }
  const scorer = pairScorer(left, right, budget)
  const similar = (i: number, j: number): number | undefined => {
    const x = left[i], y = right[j]
    if (x.block.type !== y.block.type) return undefined
    // 글 없는 같은 종류 블록(separator·글 없는 그림)은 완전 일치로 본다
    return x.textless || y.textless ? 1 : scorer(i, j)
  }

  const stats = { added: 0, removed: 0, modified: 0, unchanged: 0 }
  const diffs: BlockDiff[] = []
  let ai = 0, bi = 0
  const flush = (i: number, j: number) => {
    for (; ai < i; ai++) { diffs.push({ type: "removed", before: left[ai].block }); stats.removed++ }
    for (; bi < j; bi++) { diffs.push({ type: "added", after: right[bi].block }); stats.added++ }
  }
  for (const [i, j, pairSim] of alignSequences(idsA, idsB, similar, () => budget.left > 0)) {
    flush(i, j)
    const a = left[i].block, b = right[j].block
    if (idsA[i] === idsB[j]) {
      diffs.push({ type: "unchanged", before: a, after: b, similarity: 1 })
      stats.unchanged++
    } else {
      let sim = pairSim
      if (a.type === "list" && b.type === "list" && (left[i].listMarkdown !== undefined || right[j].listMarkdown !== undefined)) {
        const before = left[i].listMarkdown ?? blocksToMarkdown([a])
        const after = right[j].listMarkdown ?? blocksToMarkdown([b])
        if (before !== after) sim = Math.min(sim, normalizedSimilarity(before, after))
      }
      // 글이 다른데 값이 1 인 짝(표 칸 경계만 옮김·목록 들여쓰기만 바뀜)은 1 로 적지 않는다
      const diff: BlockDiff = { type: "modified", before: a, after: b, similarity: sim < 1 ? sim : 0.99 }
      if (a.type === "table" && b.type === "table" && a.table && b.table && cellDiffsFit(a.table, b.table)) {
        diff.cellDiffs = diffTableCells(a.table, b.table, budget)
      }
      diffs.push(diff)
      stats.modified++
    }
    ai = i + 1
    bi = j + 1
  }
  flush(left.length, right.length)

  return { stats, diffs }
}

/**
 * 비교용 블록. key 는 정렬 기준점용 같은 글 판정(종류 + 정규화 글, 구조 목록은 마크다운, 표는 차원과 칸마다 정규화 글·병합 크기·칸 안 표,
 * 그리고 마크다운에 보이는 각주 글·헤딩 단계·링크 주소·목록 종류·하위 항목과 각주 속 블록, markup 이면 강조 span·인용·그림 설명),
 * norm 은 유사도를 잴 정규화 글(표는 칸 글 이음, 각주 글과 하위 항목·각주 속 블록 글을 뒤에 이음), dims 는 표 칸 수
 */
function prepareBlock(block: IRBlock, markup: boolean): ComparisonBlock {
  const structuredList = block.type === "list" && block.listMarker !== undefined
  const text = structuredList && !block.text?.trim() ? listBodyText(block) : block.text
  const listMarkdown = structuredList ? blocksToMarkdown([block]) : undefined
  const table = block.type === "table" ? block.table : undefined
  const own = normalize(text ?? (table ? tableText(table) : ""))
  // 표 칸은 글과 병합 크기(1×1 이 아닐 때만): 종전엔 병합만 바뀐 표(<td colspan="2"> ↔ 빈 칸 둘)를 unchanged 로 냈다.
  // 칸 안 표(cell.blocks)도 그 key 로 본다: 칸 글은 안쪽 표 글만 담아 안쪽 병합만 바뀐 표가 unchanged 였다. markup 이면 칸 문단 강조도
  const span = (cell: IRCell | undefined): string => cell && ((cell.colSpan ?? 1) !== 1 || (cell.rowSpan ?? 1) !== 1) ? `\u0004${cell.colSpan ?? 1},${cell.rowSpan ?? 1}` : ""
  const inner = (cell: IRCell | undefined): string => {
    let s = ""
    for (const b of cell?.blocks ?? []) s += b.type === "table" ? `\u0005${prepareBlock(b, markup).key}` : markup ? markupKey(b) : ""
    return s
  }
  const content = listMarkdown !== undefined ? `L${listMarkdown}`
    : table && text === undefined ? `T${table.rows}x${table.cols}\u0000${table.cells.map(row => row.map(cell => normalize(cell?.text ?? "") + span(cell) + inner(cell)).join("\u0000")).join("\u0001")}`
    : `P${own}`
  // 구조 목록 마크다운은 각주·하위 항목을 이미 담는다. 그 밖엔 글 key 에 없던 것을 따로 더한다
  // (종전엔 각주·헤딩 단계·링크·목록 종류·부호 없는 목록 하위 항목만 바뀐 블록을 unchanged 로 냈다)
  const nested = listMarkdown === undefined ? [...block.children ?? [], ...block.footnoteBlocks ?? []].map(b => prepareBlock(b, markup)) : []
  const note = listMarkdown === undefined ? normalize(block.footnoteText ?? "") : ""
  const attrs = listMarkdown === undefined
    ? `\u0002${block.type === "heading" ? block.level ?? "" : ""}\u0002${block.href ?? ""}\u0002${block.type === "list" ? block.listType ?? "" : ""}\u0002${note}\u0002${nested.map(n => n.key).join("\u0003")}${markup ? markupKey(block) : ""}`
    : ""
  const norm = [own, note, ...nested.map(n => n.norm)].filter(Boolean).join(" ")
  return {
    block,
    text,
    listMarkdown,
    key: `${block.type}\u0000${content}${attrs}`,
    norm,
    dims: table && text === undefined ? table.rows * table.cols : undefined,
    textless: text === undefined && !table,
  }
}

/**
 * 마크다운에 보이는 꾸밈: 강조가 걸린 span 마다 (앞 글의 공백 아닌 글자 수, 강조 종류, 정규화 글), 그리고 인용·그림 설명.
 * 자리를 공백 아닌 글자 수로 재서 공백만 다른 두 블록(글 key 는 같다)이 강조 자리 때문에 갈리지 않는다. 강조 없는 span 은 보지 않고,
 * 이웃한 같은 강조 span 은 하나로 본다(run 을 어디서 갈랐는지는 보이지 않는다)
 */
function markupKey(block: IRBlock): string {
  let s = "", at = 0, runAt = 0, runKind = "", runText = ""
  const flush = () => { if (runKind && normalize(runText)) s += `\u0006${runAt}:${runKind}:${normalize(runText)}` }
  for (const sp of block.spans ?? []) {
    const kind = `${sp.bold ? "b" : ""}${sp.italic ? "i" : ""}${sp.strike ? "s" : ""}${sp.underline ? "u" : ""}${sp.code ? "c" : ""}${sp.placeholder ? "p" : ""}`
    if (kind !== runKind) { flush(); runKind = kind; runAt = at; runText = "" }
    runText += sp.text
    at += sp.text.replace(/\s+/g, "").length
  }
  flush()
  if (block.quote) s += "\u0007q"
  if (block.alt) s += `\u0007a${normalize(block.alt)}`
  return s
}

function listBodyText(block: IRBlock): string {
  const parts = [block.footnoteText ?? ""]
  for (const child of flattenStructuredListItems(block.children ?? [])) {
    parts.push(child.text ?? (child.table ? tableText(child.table) : ""), child.footnoteText ?? "")
  }
  return parts.join(" ")
}

interface ComparisonBlock {
  block: IRBlock
  text: string | undefined
  listMarkdown: string | undefined
  key: string
  norm: string
  dims: number | undefined
  textless: boolean
}

// ─── 쌍 유사도 ──────────────────────────────────────

/**
 * 쌍 유사도(글은 정규화 글 유사도, 표는 차원 0.3 + 칸 글 0.7): 임계 미달이거나 계산 예산을 넘으면 undefined.
 * 길이 차(편집 거리 ≥ 길이 차)와 글자 구성 상한(similarityUpperBound, 1글자 q-gram 하한)으로 먼저 거른다.
 * 2글자 이상 q-gram 하한은 임계 0.4 에서 아무 쌍도 거르지 못해(편집 하나가 q-gram q 개를 바꾼다) 쓰지 않는다.
 * 표는 상한에도 같은 가중을 건다
 */
function pairScorer(
  a: Array<{ norm: string; dims?: number }>,
  b: Array<{ norm: string; dims?: number }>,
  budget: { left: number },
): (i: number, j: number) => number | undefined {
  const profileA: Array<TextProfile | undefined> = [], profileB: Array<TextProfile | undefined> = []
  return (i, j) => {
    if (budget.left <= 0) return undefined
    budget.left -= 16 // 거르기도 예산에서 뺀다 (기준점이 드문 큰 문서에서 거르기만 수천만 번 하지 않게)
    const x = a[i], y = b[j]
    const dim = x.dims !== undefined && y.dims !== undefined ? 1 - Math.abs(x.dims - y.dims) / Math.max(x.dims, y.dims, 1) : undefined
    const weigh = (content: number): number => dim === undefined ? content : dim * 0.3 + content * 0.7
    const la = x.norm.length, lb = y.norm.length, mx = Math.max(la, lb)
    if (mx > 0 && weigh(1 - (mx - Math.min(la, lb)) / mx) < SIMILARITY_THRESHOLD) return undefined
    const pa = profileA[i] ??= textProfile(x.norm), pb = profileB[j] ??= textProfile(y.norm)
    budget.left -= (pa.codes.length + pb.codes.length) >> 2
    if (weigh(similarityUpperBound(pa, pb)) < SIMILARITY_THRESHOLD) return undefined
    const cost = similarityCost(la, lb)
    if (cost > budget.left) return undefined
    budget.left -= cost
    const sim = weigh(similarity(x.norm, y.norm))
    return sim >= SIMILARITY_THRESHOLD ? sim : undefined
  }
}

function tableText(table: IRTable): string {
  return table.cells.flat().map(cell => cell?.text ?? "").join(" ")
}

// ─── 테이블 셀 diff ─────────────────────────────────

/**
 * 칸 diff 를 낼 짝인가. 칸 diff 는 많아야 (두 표 행 수 합) × (큰 열 수) 칸이라, 차원이 크게 다른 짝은 입력 칸보다 훨씬 많아진다
 * (1×200 표와 2,000×1 표: 칸 2,200개에 칸 diff 40만 개, 표 100쌍이면 4,002만 개·RSS 2.6GB). 이 크기가 두 표의 실제 칸 수 합의
 * 2배(작은 표는 256칸)를 넘으면 칸 diff 를 내지 않는다(BlockDiff.cellDiffs 없음). 같은 차원·행이나 열 몇 개를 넣고 뺀 표는 늘 낸다
 */
function cellDiffsFit(a: IRTable, b: IRTable): boolean {
  const cells = (t: IRTable) => t.cells.reduce((n, row) => n + (row?.length ?? 0), 0)
  return (a.rows + b.rows) * Math.max(a.cols, b.cols) <= Math.max(256, 2 * (cells(a) + cells(b)))
}

/**
 * 표 칸 diff: 행 글이 같은 행을 기준점으로 행부터 맞추고(넣은·뺀 행은 added·removed 행), 짝지은 행끼리 열 자리대로 칸을 견준다.
 * 기준점 사이 행은 행 글 유사도로 짝짓는다. 종전엔 같은 자리 행끼리 견줘 가운데 행 하나를 넣으면 뒤 행이 모두 modified 였다
 */
function diffTableCells(a: IRTable, b: IRTable, budget: { left: number }): CellDiff[][] {
  const maxCols = Math.max(a.cols, b.cols)
  // 선언 rows/cols보다 실제 cells가 짧은 비정합(ragged) 입력 방어
  const rowsOf = (t: IRTable) => Array.from({ length: t.rows }, (_, r) => Array.from({ length: t.cols }, (_, c) => t.cells[r]?.[c]?.text))
  const rowsA = rowsOf(a), rowsB = rowsOf(b)
  const ids = new Map<string, number>()
  const idOf = (row: Array<string | undefined>): number => {
    const key = row.map(text => text === undefined ? "\u0001" : normalize(text)).join("\u0000")
    let id = ids.get(key)
    if (id === undefined) ids.set(key, (id = ids.size))
    return id
  }
  const item = (row: Array<string | undefined>) => ({ norm: normalize(row.map(text => text ?? "").join(" ")) })
  const scorer = pairScorer(rowsA.map(item), rowsB.map(item), budget)

  const result: CellDiff[][] = []
  const emit = (rowA?: Array<string | undefined>, rowB?: Array<string | undefined>) => {
    const row: CellDiff[] = []
    for (let c = 0; c < maxCols; c++) {
      const cellA = rowA?.[c], cellB = rowB?.[c]
      let type: DiffChangeType
      if (cellA === undefined) type = "added"
      else if (cellB === undefined) type = "removed"
      else if (cellA === cellB) type = "unchanged"
      else type = "modified"
      row.push({ type, before: cellA, after: cellB })
    }
    result.push(row)
  }
  let ra = 0, rb = 0
  for (const [i, j] of alignSequences(Int32Array.from(rowsA, idOf), Int32Array.from(rowsB, idOf), scorer, () => budget.left > 0)) {
    while (ra < i) emit(rowsA[ra++], undefined)
    while (rb < j) emit(undefined, rowsB[rb++])
    emit(rowsA[ra++], rowsB[rb++])
  }
  while (ra < rowsA.length) emit(rowsA[ra++], undefined)
  while (rb < rowsB.length) emit(undefined, rowsB[rb++])
  return result
}
