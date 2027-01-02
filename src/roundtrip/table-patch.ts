/**
 * 라운드트립 표 패치 — GFM/HTML/1x1/1열 표의 셀 단위 텍스트 치환
 * + GFM/HTML 표 행 추가/삭제 (v3.7, table-rows.ts).
 *
 * builder.ts 렌더링을 좌표 추적 버전으로 재현(markdown-units.ts)해 편집된 셀의
 * 격자 좌표를 역산하고, 소스맵의 cellAddr 앵커로 XML 셀을 찾아 문단 단위로
 * 치환한다. 재현 결과가 원본 마크다운과 불일치하면 graceful skip.
 * 중첩표 셀은 재귀 패치, 이미지는 변경 불가(텍스트만 적용).
 */

import type { BorderVariants } from "./border-variants.js"
import type { IRCell, IRTable, PatchSkip, PatchSkipCode } from "../types.js"
import type { SkipFn } from "./skip-why.js"
import {
  buildParagraphSplices, buildRangeSplices, findElementEnd, paraTText, shownText,
  type SectionScan, type ScanCell, type ScanParagraph, type ScanTable, type SpliceEdit,
} from "./source-map.js"
import {
  looseRaw, normForMatch, noScriptTags, rereadsDifferent, REREAD_SKIP, unescapeGfm, summarize,
  CELL_TABLE, replicateGfmTable, parseGfmTable, unescapeGfmCell, isInlineColumnTable, oneCellLines, boxLines, columnCellEdits,
  replicateHtmlTable, replicateTableToHtml, parseHtmlTable, htmlCellInnerToLines, literalMarks, extractTopLevelTables,
  splitCellNote, isNotedLine, notelessCellLines, NOTED_LINES_SKIP, DRAWN_ALIGN_SKIP, MATH_EDIT_SKIP, type MdUnit, type HtmlCellRow, type HtmlRowInfo, type MappedCell,
} from "./markdown-units.js"
import { patchTableRows, type InsertCell } from "./table-rows.js"
import { buildEmbeddedLineSplices } from "./embedded-line-patch.js"
import { minimalTextSplices, styledInline, trimStyled, flagsPerChar, restyledKept, type InsertStyle } from "./inline-edit.js"
import { recolorBlankCell, type CharPrBook } from "./char-pr.js"
import { isDatePlaceholder } from "../form/recognize.js"
import { hasInlineCellBlocks } from "../table/builder.js"
import { CELL_BR } from "../table/md-escape.js"
import { maskMath, sameMaths } from "../math-span.js"
import { clickHereEditSplices } from "../form/click-here.js"
import { noteEditSplices } from "./note-edit.js"
import { lineBreakTextSplices, paraLines } from "./line-break-edit.js"
import { restructureCellLines, styledFill } from "./structure-edit.js"
import { fallbackCellEdit, styledText, type RunResult } from "./text-fallback.js"
import { CELL_TOKEN_RE, PICTURE, noteObjectMove, planCellEdit, skipObjectMove, type CellPlan } from "./cell-plan.js"
import { besideBox, cellBox } from "./check-box.js"
import { headedCellEdit, noteHeads, type CellHeads } from "./cell-heads.js"
import { loneLines } from "./lone-lines.js"

/** 표 패치에 필요한 컨텍스트 (patcher.ts PatchCtx의 부분집합) */
export interface TablePatchCtx {
  scans: SectionScan[]
  sectionSplices: SpliceEdit[][]
  skipped: PatchSkip[]
  /** 칸 안 줄 수가 바뀌면 문단을 더하고 지운다 (patchHwpx structure — 세션 API 는 끔) */
  structure?: boolean
  /** 행 추가 때 복제 행 테두리를 안쪽 선으로 고칠 borderFill 변형기 (header 를 못 찾으면 없음 — 복제 그대로) */
  borders?: BorderVariants
  /** header 글자 모양 책 — 칸에 넣는 새 글을 마크다운 서식대로 (patcher PatchCtx.charBook) */
  charBook?: CharPrBook
}

// ── GFM 표 ──

export function patchGfmTable(
  table: IRTable, scanTable: ScanTable, orig: MdUnit, edited: MdUnit, ctx: TablePatchCtx,
  skip: SkipFn,
): number {
  const replica = replicateGfmTable(table)
  if (!replica) return skip("TABLE_MAP_MISS", "표 렌더 경로 식별 실패")
  const origRows = parseGfmTable(orig.lines)
  const editedRows = parseGfmTable(edited.lines)

  // 자기 검증 — 재현 결과가 원본 마크다운과 다르면 매핑 신뢰 불가
  if (replica.length !== origRows.length || replica.some((row, r) => row.length !== origRows[r].length || row.some((c, j) => c.text !== origRows[r][j]))) {
    return skip("TABLE_MAP_MISS", "표 좌표 재현 불일치 — 매핑 신뢰 불가")
  }
  if (editedRows.length !== origRows.length) {
    return patchGfmTableRows(table, scanTable, origRows, editedRows, replica, ctx, skip)
  }

  let applied = 0
  for (let r = 0; r < origRows.length; r++) {
    applied += patchGfmRowPair(table, scanTable, origRows, editedRows, replica, r, r, ctx, skip)
  }
  return applied
}

/** GFM 행 쌍 하나의 셀 단위 패치 (행 수 동일 경로와 행 연산의 매칭 행 공용) */
function patchGfmRowPair(
  table: IRTable, scanTable: ScanTable, origRows: string[][], editedRows: string[][],
  replica: MappedCell[][], r: number, er: number, ctx: TablePatchCtx,
  skip: SkipFn,
): number {
  if (editedRows[er].length !== origRows[r].length) {
    skip("TABLE_STRUCTURE", `표 ${r + 1}행 열 수 변경은 미지원`)
    return 0
  }
  let applied = 0
  for (let c = 0; c < origRows[r].length; c++) {
    if (looseRaw(origRows[r][c]) === looseRaw(editedRows[er][c])) continue
    const { gridR, gridC } = replica[r][c]
    // 이미지/플레이스홀더 토큰은 본문 텍스트가 아님 — 변경 불가, 적용 시 제외
    const origTokens = extractCellTokens(origRows[r][c])
    const editedTokens = extractCellTokens(editedRows[er][c])
    if (origTokens !== editedTokens) {
      skip("CELL_IMAGE", "셀 내 이미지 변경은 미지원")
      continue
    }
    const newLines = gfmCellLines(editedRows[er][c])
    const origLines = gfmCellLines(origRows[r][c])
    applied += applyCellEdit(table, scanTable, gridR, gridC, newLines, ctx, origRows[r][c], editedRows[er][c], origLines.length)
  }
  return applied
}

/** HTML 칸 구간 → GFM 칸과 같은 표기(그림은 ![image](이름), 줄은 <br>). 칸 편집기가 두 표를 같게 다룬다 */
export const cellMarkdown = (rows: HtmlCellRow[]): string => rows.map(r => r.markdown).join("<br>")

/** GFM 칸 → 평문 줄: 그림 토큰을 떼고 줄(<br>)마다 강조 표지를 걷어 역이스케이프한다 — 표지는 builder 가 칸 span 서식으로 단
 *  표기라 hp:t 에 쓰면 안 된다 */
function gfmCellLines(md: string): string[] {
  return stripCellTokens(md).split(CELL_BR).map(l => styledInline(l).plain.trim()).filter(Boolean)
}

/** 새 행 칸 줄: gfmCellLines 와 같은 평문 줄과 줄마다 서식 조각 (styledInline) */
function styledCellLines(lines: string[]): Pick<InsertCell, "lines" | "styles"> {
  const st = lines.map(l => trimStyled(styledInline(l))).filter(s => s.plain)
  return { lines: st.map(s => s.plain), styles: st.map(s => ({ segs: s.segs, flags: s.flags })) }
}

/** 칸 마크다운 → 줄(<br>·줄바꿈)마다 강조 표지·첨자 태그를 걷은 평문과 서식 비트 (빈 줄 제외) — 새 글 서식과 강조 변경 알림의 줄 단위 */
export function cellStyledLines(md: string): Array<{ plain: string; segs: string[]; flags: number[] }> {
  return md.replace(CELL_BR, "\n").split("\n").map(l => styledInline(stripCellTokens(l))).filter(l => l.plain.trim())
}

/** 각주가 달린 칸의 마크다운과 새 평문 줄에서 각주 표기를 뗀다 (notelessCellLines). 각주 달린 줄을 고치거나 지웠으면 null */
export function notelessCell(before: string, after: string, newLines: string[]): { before: string; after: string; newLines: string[] } | null {
  const rows = (md: string) => md.replace(CELL_BR, "\n").split("\n"), was = rows(before)
  const md = notelessCellLines(was, rows(after)), text = notelessCellLines(was.map(l => styledInline(stripCellTokens(l)).plain.trim()), newLines)
  return md && text && { before: md.before.join("<br>"), after: md.after.join("<br>"), newLines: text.after }
}

/** 칸 마크다운에 표지로 보이는 서식 비트 */
const shownBits = (md: string): number => cellStyledLines(md).reduce((a, l) => l.flags.reduce((x, y) => x | y, a), 0)

/** 칸 줄의 강조가 바뀌었는데 새 글 서식을 못 맞췄거나(좌표·글자 모양) 바뀐 자리 밖 글의 강조를 바꿨는가 — 부분 적용으로 알린다 */
export function cellEmphasisMissed(
  b: { plain: string; segs: string[]; flags: number[] } | undefined, a: { plain: string; segs: string[]; flags: number[] } | undefined,
  style: { missed?: number } | undefined, applied: boolean,
): boolean {
  if (!a) return false
  if (!b) return a.flags.some(Boolean) && (!applied || !style || !!style.missed)  // 빈 칸을 채운 줄
  if (b.segs.length === a.segs.length && b.flags.every((f, k) => f === a.flags[k])) return false
  return !applied || !style || !!style.missed || restyledKept(b, a, b.plain, a.plain)
}

/** 글은 그대로고 강조·첨자만 바뀐 칸 줄인가. 글자 모양은 안 고치므로 알린다 (본문 문단의 "텍스트 외 변경"과 같다) */
export function cellLineRestyled(b: { plain: string; segs: string[]; flags: number[] } | undefined, a: { plain: string; segs: string[]; flags: number[] } | undefined): boolean {
  return !!b && !!a && b.plain === a.plain && restyledKept(b, a, b.plain, a.plain)
}

/**
 * 줄 수가 바뀐 칸 편집(restructureCellLines·stageCellLines)에서 못 옮긴 강조·첨자가 있는가. 남은 줄(같은 글)은 글자 모양이 그대로라 표지가 바뀌었으면
 * 못 옮긴 것이다. 글을 고친 줄은 옛 줄의 글자 모양을 물려받는다: 없어진 옛 줄과 서식 꼴이 같으면 맞게 들어갔다. plainNew 는 새 줄을 평문으로 넣는
 * 경로(HWP)라 짝 없는 강조 줄도 못 옮긴 것으로 본다
 */
export function cellLinesRestyled(before: ReturnType<typeof cellStyledLines>, after: ReturnType<typeof cellStyledLines>, plainNew: boolean): boolean {
  const text = (l: { plain: string }): string => l.plain.trim()
  const kept = new Set(after.map(text)), gone = before.filter(l => !kept.has(text(l)))
  return after.some(a => {
    const same = before.filter(b => text(b) === text(a))
    if (same.length) return same.every(b => restyledKept(b, a, b.plain, a.plain))
    if (!plainNew || !a.flags.some(Boolean)) return false
    const k = gone.findIndex(b => b.flags.join() === a.flags.join() && !restyledKept(b, a, b.plain, a.plain))
    if (k >= 0) gone.splice(k, 1)
    return k < 0
  })
}

export const STYLE_ONLY_SKIP = "텍스트 외 변경(헤딩 레벨/서식)만 감지 — 스타일 변경은 미지원"
export const EMPHASIS_NOTE = "강조(굵게·밑줄 등) 추가·삭제는 미지원: 글만 적용, 원문 글자 모양 유지"

/** GFM 표 행 추가/삭제 — table-rows 엔진에 GFM 도메인을 연결 */
function patchGfmTableRows(
  table: IRTable, scanTable: ScanTable, origRows: string[][], editedRows: string[][],
  replica: MappedCell[][], ctx: TablePatchCtx,
  skip: SkipFn,
): number {
  // 행 연산은 마크다운 행 ↔ 격자 행 1:1일 때만 (빈 행 소실/라벨 전파/병합 없음)
  if (replica.length !== table.rows || replica.some((row, r) => row.some(c => c.gridR !== r))) {
    return skip("TABLE_ROW_CHANGE", "표 렌더 행과 격자 행 불일치 (빈 행/병합) — 행 추가/삭제 미지원")
  }
  if (table.cells.some(row => row.some(c => c && (c.colSpan > 1 || c.rowSpan > 1)))) {
    return skip("TABLE_ROW_CHANGE", "병합 셀 표 — GFM 행 추가/삭제 미지원")
  }
  // 편집 결과가 builder 렌더로 안정 재현되는지 (빈 행 드롭/첫 열 전파가 일어나면 무손실 불가)
  if (!gfmRenderStable(editedRows, table.cols)) {
    return skip("TABLE_ROW_CHANGE", "행 변경 결과가 표 렌더에서 변형됨 (빈 행/첫 열 전파/열 수 불일치) — 미지원")
  }
  const key = (row: string[]) => row.join("\u0000")
  return patchTableRows({
    table, scanTable, ctx, skip,
    origKeys: origRows.map(key),
    editedKeys: editedRows.map(key),
    editedCells: ei => {
      const cells: InsertCell[] = []
      for (const cellMd of editedRows[ei]) {
        if (extractCellTokens(cellMd)) return null
        cells.push({ ...styledCellLines(stripCellTokens(cellMd).split(CELL_BR)), colSpan: 1, rowSpan: 1 })
      }
      return cells
    },
    shownBits: (oi, c) => shownBits(origRows[oi][c]),
    patchMatched: (oi, ei) => patchGfmRowPair(table, scanTable, origRows, editedRows, replica, oi, ei, ctx, skip),
  })
}

/** 편집된 GFM 행렬이 builder 렌더에서 그대로 재현되는지 (행 연산 사전 검증) */
function gfmRenderStable(editedRows: string[][], cols: number): boolean {
  const sim: IRTable = {
    rows: editedRows.length,
    cols,
    hasHeader: editedRows.length > 1,
    cells: editedRows.map(row => {
      const padded = row.length < cols ? [...row, ...Array(cols - row.length).fill("")] : row
      return padded.map(md => ({ text: unescapeGfmCell(md), colSpan: 1, rowSpan: 1 }))
    }),
  }
  const replica = replicateGfmTable(sim)
  if (!replica || replica.length !== editedRows.length) return false
  // 이스케이프만 다른 글은 같다: LLM 은 "9~10월"·"단가*" 를 이스케이프 없이 쓰고 렌더는 강조 표지까지 이스케이프하는데, 그대로 견주면
  // 그런 칸이나 굵은 칸이 하나만 있어도 행을 더하거나 뺄 수 없었다
  // 빈칸만 다른 글도 같다("발 표 자" 는 다시 읽으면 "발표자")
  const tight = (md: string) => unescapeGfmCell(md).replace(/\s+/g, "")
  return replica.every((row, r) => row.length === editedRows[r].length && row.every((c, j) => tight(c.text) === tight(editedRows[r][j])))
}

// ── HTML 표 ──

export function patchHtmlTable(
  table: IRTable, scanTable: ScanTable, orig: MdUnit, edited: MdUnit, ctx: TablePatchCtx,
  skip: SkipFn,
): number {
  return patchHtmlTableRaw(table, scanTable, orig.raw, edited.raw, ctx, skip, 0)
}

/** HTML 표 패치 본체 — 중첩표 셀은 재귀 */
function patchHtmlTableRaw(
  table: IRTable, scanTable: ScanTable, origRaw: string, editedRaw: string, ctx: TablePatchCtx,
  skip: SkipFn, depth: number,
): number {
  if (depth > 8) return skip("NESTED_TABLE", "중첩표 깊이 초과")
  // 자기 검증 — builder 렌더와 동일해야 좌표 신뢰 가능
  if (replicateTableToHtml(table) !== origRaw) return skip("TABLE_MAP_MISS", "표 좌표 재현 불일치 — 매핑 신뢰 불가")
  const replica = replicateHtmlTable(table)
  // 되읽기 대칭 검증 — 셀 텍스트에 리터럴 '</td>' 등이 있으면 parseHtmlTable의 셀 경계가
  // 렌더와 어긋나 미편집 셀이 잘려 저장될 수 있음. 원본을 되읽어 replica와 대조한다.
  const origRows = parseHtmlTable(origRaw)
  if (!origRows || origRows.length !== replica.length
    || origRows.some((r, i) => r.cells.length !== replica[i].cells.length
      || r.cells.some((c, j) => c.inner !== replica[i].cells[j].inner))) {
    return skip("TABLE_MAP_MISS", "셀 경계 모호 (리터럴 태그 의심) — 매핑 신뢰 불가")
  }
  const editedRows = parseHtmlTable(editedRaw)
  if (!editedRows) return skip("EDIT_FORMAT", "편집된 HTML 표 파싱 실패")
  if (editedRows.length !== replica.length) {
    return patchHtmlTableRows(table, scanTable, replica, editedRows, ctx, skip, depth)
  }

  let applied = 0
  for (let r = 0; r < replica.length; r++) {
    applied += patchHtmlRowPair(table, scanTable, replica, editedRows, r, r, ctx, skip, depth)
  }
  return applied
}

/** HTML 행 쌍 하나의 셀 단위 패치 (행 수 동일 경로와 행 연산의 매칭 행 공용) */
function patchHtmlRowPair(
  table: IRTable, scanTable: ScanTable, replica: HtmlRowInfo[], editedRows: HtmlRowInfo[],
  r: number, er: number, ctx: TablePatchCtx,
  skip: SkipFn, depth: number,
): number {
  if (editedRows[er].cells.length !== replica[r].cells.length) {
    skip("TABLE_STRUCTURE", `표 ${r + 1}행 셀 수 변경은 미지원`)
    return 0
  }
  let applied = 0
  for (let c = 0; c < replica[r].cells.length; c++) {
    const oc = replica[r].cells[c]
    const ec = editedRows[er].cells[c]
    if (oc.colSpan !== ec.colSpan || oc.rowSpan !== ec.rowSpan) {
      skip("TABLE_STRUCTURE", `셀 병합(colspan/rowspan) 변경은 미지원`)
      continue
    }
    if (oc.inner === ec.inner) continue

    const literal = literalMarks(oc.inner)
    const origContent = htmlCellInnerToLines(oc.inner, literal)
    const editedContent = htmlCellInnerToLines(ec.inner, literal)
    if (origContent.hadNonText || editedContent.hadNonText) {
      // 이미지 변경 불가
      if (extractImgTags(oc.inner) !== extractImgTags(ec.inner)) {
        skip("CELL_IMAGE", "셀 내 이미지 변경은 미지원")
        continue
      }
      // 중첩표 변경 → 셀의 중첩 소스맵으로 재귀 패치
      const origTables = extractTopLevelTables(oc.inner)
      const editedTables = extractTopLevelTables(ec.inner)
      if (origTables.length !== editedTables.length) {
        skip("NESTED_TABLE", "셀 내 중첩표 추가/삭제는 미지원")
        continue
      }
      if (origTables.join("\n") !== editedTables.join("\n")) {
        applied += patchNestedTables(table, scanTable, oc, origTables, editedTables, ctx, skip, depth)
      }
    }
    // 텍스트 라인·그림 자리 변경 (중첩표 제외분): 강조 표지는 걷는다(글자로 박히지 않게, 서식은 applyCellEdit 가 줄마다 맞춘다)
    const before = cellMarkdown(origContent.rows), after = cellMarkdown(editedContent.rows)
    if (before !== after) {
      const newLines = editedContent.lines.map(l => styledInline(l).plain)
      applied += applyCellEdit(table, scanTable, oc.gridR!, oc.gridC!, newLines, ctx, before, after, origContent.lines.length)
    }
  }
  return applied
}

/** HTML 표 행 추가/삭제 — table-rows 엔진에 HTML 도메인을 연결 */
function patchHtmlTableRows(
  table: IRTable, scanTable: ScanTable, replica: HtmlRowInfo[], editedRows: HtmlRowInfo[],
  ctx: TablePatchCtx, skip: SkipFn, depth: number,
): number {
  // 행 연산은 렌더 행 ↔ 격자 행 1:1일 때만 (병합으로 소실된 행 없음)
  if (replica.length !== table.rows || replica.some((row, r) => row.cells.some(c => c.gridR !== r))) {
    return skip("TABLE_ROW_CHANGE", "표 렌더 행과 격자 행 불일치 (병합 소실 행) — 행 추가/삭제 미지원")
  }
  // 새 행 칸은 견줄 원본 칸이 없어 표 전체에 있던 표지를 글자로 본다
  const literal = literalMarks(replica.map(row => row.cells.map(c => c.inner).join("\n")).join("\n"))
  const key = (row: HtmlRowInfo) =>
    row.cells.map(c => `${c.colSpan}x${c.rowSpan}:${c.inner}`).join("\u0000")
  return patchTableRows({
    table, scanTable, ctx, skip,
    origKeys: replica.map(key),
    editedKeys: editedRows.map(key),
    editedCells: ei => {
      const cells: InsertCell[] = []
      for (const cell of editedRows[ei].cells) {
        const content = htmlCellInnerToLines(cell.inner, literal)
        if (content.hadNonText) return null
        // 강조·첨자 표지는 걷어 조각 서식으로 (글자로 쓰면 "<sup>" 가 칸 글에 남았다)
        cells.push({ ...styledCellLines(content.lines), colSpan: cell.colSpan, rowSpan: cell.rowSpan })
      }
      return cells
    },
    shownBits: (oi, c) => shownBits(htmlCellInnerToLines(replica[oi].cells[c].inner, literal).lines.join("\n")),
    spans: { orig: replica.map(row => row.cells), edited: editedRows.map(row => row.cells) },
    patchMatched: (oi, ei, moved) => moved
      ? patchHtmlRowPair(table, scanTable, replica, [likeRowSpans(replica[oi], editedRows[ei])], oi, 0, ctx, skip, depth)
      : patchHtmlRowPair(table, scanTable, replica, editedRows, oi, ei, ctx, skip, depth),
  })
}

/** 행을 더하고 빼며 이미 옮긴 rowspan 을 원래 값으로 둔 편집 행 */
export function likeRowSpans(orig: HtmlRowInfo, edited: HtmlRowInfo): HtmlRowInfo {
  return { ...edited, cells: edited.cells.map((cell, c) => ({ ...cell, rowSpan: orig.cells[c].rowSpan })) }
}

/** 셀 내 중첩표 k번째 IRTable/ScanTable 쌍을 찾아 재귀 패치 */
function patchNestedTables(
  table: IRTable, scanTable: ScanTable, oc: { gridR?: number; gridC?: number },
  origTables: string[], editedTables: string[], ctx: TablePatchCtx,
  skip: SkipFn, depth: number,
): number {
  const irCell = table.cells[oc.gridR!]?.[oc.gridC!]
  const scanCell = scanTable.cellByAnchor.get(`${oc.gridR},${oc.gridC}`)
  const nestedIRs = (irCell?.blocks ?? []).filter(b => b.type === "table" && b.table).map(b => b.table!)
  // 변경 추적으로 지운 중첩표는 IR 에 없다 (#287)
  const scanNested = scanCell?.tables.filter(t => !t.deleted) ?? []
  if (!scanCell || nestedIRs.length !== origTables.length || scanNested.length !== origTables.length) {
    return skip("TABLE_MAP_MISS", "중첩표 소스맵 매핑 실패")
  }
  let applied = 0
  for (let k = 0; k < origTables.length; k++) {
    if (origTables[k] === editedTables[k]) continue
    applied += patchHtmlTableRaw(nestedIRs[k], scanNested[k], origTables[k], editedTables[k], ctx, skip, depth + 1)
  }
  return applied
}

/** HTML 칸의 그림. 안쪽 표의 그림은 그 표의 칸에서 본다 (안쪽 표의 그림 든 행을 지워도 바깥 칸이 막지 않게) */
export function extractImgTags(inner: string): string {
  for (const t of extractTopLevelTables(inner)) inner = inner.replace(t, "")
  return sameImageNames((inner.match(/<img\s(?:"[^"]*"|'[^']*'|[^>"'])*?>/gi) || []).join(" "))
}

/** GFM 셀의 비텍스트 토큰 — 이미지 참조/추출실패 플레이스홀더 */
export function extractCellTokens(text: string): string {
  return sameImageNames((text.match(CELL_TOKEN_RE) || []).join(" "))
}

/** 이미지 참조의 확장자는 비교에서 뺀다 — parse 가 BMP·TIFF 등을 PNG 로 바꿔 넘긴 마크다운("image_001.png")과
 *  패치가 원본에서 다시 읽은 이름("image_001.bmp")은 같은 그림이다 */
function sameImageNames(tokens: string): string {
  return tokens.replace(/(\.[A-Za-z0-9]{2,5})(?=\)|["'\s>])/g, "")
}

export function stripCellTokens(text: string): string {
  return text.replace(CELL_TOKEN_RE, "")
}

/** 문단에 든 그림과 표. 중첩 표 안 그림·표는 그 표의 것이라 뺀다 */
function objectsOf(p: ScanParagraph, scans: SectionScan[]): string[] {
  const xml = scans[p.sectionIndex]?.xml ?? "", frag = xml.slice(p.start, Math.max(p.start, findElementEnd(xml, p.start))), re = /<(?:\w+:)?(pic|tbl)\b/g
  const out: string[] = []
  for (let m = re.exec(frag); m; m = re.exec(frag)) {
    out.push(m[1] === "pic" ? PICTURE : CELL_TABLE)
    if (m[1] === "tbl") re.lastIndex = Math.max(re.lastIndex, findElementEnd(frag, m.index))
  }
  return out
}

// ── 1x1 / 1열 표 (텍스트 청크 렌더) ──

/**
 * 1×1 표 번호 줄의 장식 굵게를 뗀다. builder 는 칸 글에서 "7. " 꼴로 시작하는 줄을 **…** 로 감싸 내는데 원문 글자 모양과 무관한
 * 표시라, 줄 머리의 그 짝(안이 번호 줄 꼴)은 뒤에 글을 붙였어도 강조가 아니다. 종전엔 짝 뒤에 글을 붙인 줄의 ** 가 글자로 들어가고
 * ("**7. 제출서류** (붙임 참조)"), 안 낱말만 고쳐도 새 낱말이 굵은 글자 모양으로 들어갔다 (48차 리뷰, HWPX·HWP 공용)
 */
function undecorateNumberLine(line: string): string {
  if (!line.startsWith("**")) return line
  for (let j = line.indexOf("**", 2); j >= 0; j = line.indexOf("**", j + 1)) {
    let bs = 0
    for (let q = j - 1; q >= 0 && line[q] === "\\"; q--) bs++
    if (bs % 2) continue // 이스케이프된 별표
    const inner = line.slice(2, j)
    return /^\d+\.\s/.test(unescapeGfm(inner)) ? inner + line.slice(j + 2) : line
  }
  return line
}

/** 1×1 평문 표 유닛의 원본·편집 줄 → 장식을 뗀 칸 마크다운(줄은 "\n")과 강조 표지를 걷은 새 줄 (applyCellEdit 입력) */
export function oneCellChunk(origLines: string[], editedLines: string[]): { before: string; after: string; newLines: string[] } {
  const after = editedLines.flatMap(boxLines).map(undecorateNumberLine)
  return {
    before: origLines.map(undecorateNumberLine).join("\n"),
    after: after.join("\n"),
    newLines: after.map(l => styledInline(stripCellTokens(l)).plain.trim()).filter(Boolean),
  }
}

export function patchTextChunkTable(
  table: IRTable, scanTable: ScanTable, orig: MdUnit, edited: MdUnit, ctx: TablePatchCtx,
  skip: SkipFn,
): number {
  if (table.rows === 1 && table.cols === 1 && !isInlineColumnTable(table)) {
    // builder 1x1 경로 재현 (라인별 장식 포함, 유닛 분할 시 트림됨)
    if (oneCellLines(table) !== orig.lines.join("\n")) return skip("TABLE_MAP_MISS", "표 좌표 재현 불일치 — 매핑 신뢰 불가")
    if (extractCellTokens(orig.raw) !== extractCellTokens(edited.raw)) return skip("CELL_IMAGE", "셀 내 이미지 변경은 미지원")
    const chunk = oneCellChunk(orig.lines, edited.lines)
    return applyCellEdit(table, scanTable, 0, 0, chunk.newLines, ctx, chunk.before, chunk.after, orig.lines.length)
  }

  if (table.cols === 1) {
    // builder 1열 경로 재현 — 칸 안 줄바꿈도 줄로 따로(v4.12.1), 칸에 강조 span·그림이 있으면 칸 블록 마크다운으로. 줄마다 격자 행을
    // 기록한다. 종전엔 칸 줄을 공백으로 이어 여러 줄 칸이 든 표(제목 상자 등)를 늘 "재현 불일치"로 건너뛰었다
    return patchColumnCells(table, orig, edited, ctx.skipped, skip,
      (r, newLines, before, after, count) => applyCellEdit(table, scanTable, r, 0, newLines, ctx, before, after, count))
  }

  return skip("TABLE_MAP_MISS", "표 렌더 경로 식별 실패")
}

/** 1열 표의 칸별 편집을 apply(격자 행, 새 줄, 앞·뒤 마크다운, 원래 글 줄 수)로 넣는다 (HWPX·HWP 패치 공용) */
export function patchColumnCells(
  table: IRTable, orig: MdUnit, edited: MdUnit, skipped: PatchSkip[], skip: SkipFn,
  apply: (gridR: number, newLines: string[], before: string, after: string, lineCount: number) => number,
): number {
  const cells = columnCellEdits(table, orig, edited)
  if (!cells) return skip("TABLE_MAP_MISS", "표 좌표 재현 불일치 — 매핑 신뢰 불가")
  const texts = (lines: string[]) => lines.map(l => styledInline(stripCellTokens(l)).plain.trim()).filter(Boolean)
  let applied = 0
  for (const { gridR, before, after } of cells) {
    if (extractCellTokens(before.join(" ")) !== extractCellTokens(after.join(" "))) {
      skip("CELL_IMAGE", "셀 내 이미지 변경은 미지원")
      continue
    }
    const n = apply(gridR, texts(after), before.join("<br>"), after.join("<br>"), texts(before).length)
    if (n && !after.length && table.rows > 1) skipped.push({ reasonCode: "TABLE_ROW_KEPT", reason: COLUMN_ROW_KEPT, before: summarize(before.join(" ")), partial: true })
    applied += n
  }
  return applied
}
export const COLUMN_ROW_KEPT = "1열 표의 행 삭제는 미지원: 칸 글만 비움(빈 행이 남음)"

// ── 셀 공통 적용 ──

/**
 * 평탄화한 칸 글이 스캔 문단 글과 달라도 고칠 수 있는 칸인가: 칸 블록에서 중첩 표를 뺀 문단 글이 스캔 글과 같을 때. 둘 다 빈 글이면 중첩
 * 표만 든 칸이어야 한다. 글이 개체 안에만 있는 칸(양식 선택 상자·수식·글상자)은 blocks 가 없어 빈 글끼리 같다고 나와, 옛 글을 남긴 채 새 글을
 * 덧붙이고 적용으로 셌다("☐ 안전대책☑ 안전대책", form-002.hwp 한 문서에서 180칸, 65차 리뷰)
 */
export function matchesOutsideNested(irCell: IRCell, scanJoined: string): boolean {
  const blocks = irCell.blocks ?? []
  const flat = normForMatch(noScriptTags(blocks.filter(b => b.type === "paragraph" || b.type === "heading").map(b => b.text ?? "").join("\n")))
  return normForMatch(scanJoined) === flat && (flat !== "" || blocks.some(b => b.type === "table"))
}

/** 칸에서 스캔 문단 글 합산(빈 문단 빼고) */
export function scanCellText(cell: ScanCell): string {
  return cell.paragraphs.map(shownText).filter(t => normForMatch(t)).join("\n")
}

/** 각주 표기·번호를 뗀 칸 글 */
export const notelessText = (text: string): string => text.split("\n").map(l => splitCellNote(l, l, []).before).join("\n")

/** 평탄화한 칸 글이 스캔 문단 글과 같은가. 첨자 태그·각주 표기·이미지 토큰은 원문 hp:t 에 없는 파서 표기라 떼고 맞댄다 */
export function cellTextMatchesScan(irCell: IRCell, scanJoined: string): boolean {
  return normForMatch(scanJoined) === normForMatch(notelessText(noScriptTags(stripCellTokens(maskMath(irCell.text).text))))
}

/** 수식이 든 칸의 줄 수를 바꾼 편집을 건너뛴 사유 */
export const DRAWN_LINES_SKIP = "수식·겹친 글자·양식 개체가 든 칸의 줄 추가·삭제는 미지원"
export const CELL_COMPLEX_SKIP = "셀 콘텐츠 구조 복잡 (중첩표/글상자) — 매핑 신뢰 불가"

/**
 * 격자 좌표 (gridR, gridC)의 셀에 새 텍스트 라인들을 적용.
 * 라인 ↔ 셀 내 비어있지 않은 문단 순서 매핑 (filler-hwpx 치환 전략).
 * (session.ts 블록 단위 셀 편집에서도 공용)
 */
export function applyCellEdit(
  table: IRTable, scanTable: ScanTable, gridR: number, gridC: number,
  newLines: string[], ctx: TablePatchCtx, before: string, after: string,
  origLineCount?: number,
): number {
  const notes = ctx.skipped.length, order: { plan?: CellPlan; heads?: CellHeads } = {}
  const irCell = table.cells[gridR]?.[gridC], box = cellBox(irCell, scanTable.cellByAnchor.get(`${gridR},${gridC}`))
  if (box) {
    const put = besideBox(box, after)
    if (put.note) ctx.skipped.push({ reasonCode: "HEAD_MARKER", reason: put.note, before: summarize(before), after: summarize(after), ...(put.text ? { partial: true } : {}) })
    const lines = besideBox(box, newLines.join("\n")).text.split("\n").filter(Boolean)
    return put.text ? editCell({ ...irCell, text: "", blocks: undefined }, scanTable, gridR, gridC, lines, ctx, "", put.text, 0, order) : 0
  }
  const n = editCell(irCell, scanTable, gridR, gridC, newLines, ctx, before, after, origLineCount, order)
  if (!order.plan) noteObjectMove(ctx.skipped, n, notes, before, after)
  else if (!order.plan.exact && (n || order.plan.noop)) skipObjectMove(ctx.skipped, n, before, after)
  noteHeads(ctx.skipped, order.heads, n, notes, before, after)
  return n
}

/** 칸 글 전체를 맞대 고친 결과를 알린다. 고친 칸 수를 돌려준다 */
export function noteCellRun(skipped: PatchSkip[], done: RunResult, before: string, after: string): number {
  noteHeads(skipped, done, done.applied, skipped.length, before, after)
  if (done.unstyled) skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(before), after: summarize(after), partial: true })
  return done.applied
}

/** 요약 상자(한 칸 표)에서 나온 인용문: 줄이 칸의 문단이라 칸 편집으로 넣는다. 더하고 뺀 줄은 상자 안 문단을 더하고 뺀다 (patcher·session 공용) */
export function applyBoxEdit(text: string, box: ScanTable, newLines: string[], ctx: TablePatchCtx, before: string, after: string): number {
  const table: IRTable = { rows: 1, cols: 1, hasHeader: false, cells: [[{ text, colSpan: 1, rowSpan: 1 }]] }
  return applyCellEdit(table, { ...box, cellByAnchor: new Map([["0,0", box.channelCell!]]) }, 0, 0, newLines, ctx, before, after, before.split("\n").length)
}

/** 칸 줄마다 그 글의 문단 (칸 안 그림·표의 캡션처럼 문단이 아닌 줄은 undefined). 앞에서 맞댄 짝과 뒤에서 맞댄 짝이 다르거나 남는 문단이 있으면 null */
function lineOwners(lines: string[], paras: ScanParagraph[]): Array<ScanParagraph | undefined> | null {
  const keys = lines.map(normForMatch), pk = paras.map(p => normForMatch(shownText(p)))
  const head = new Array<number>(keys.length).fill(-1), tail = [...head]
  let j = 0, k = pk.length - 1
  keys.forEach((x, i) => { if (x === pk[j]) head[i] = j++ })
  for (let i = keys.length - 1; i >= 0; i--) if (keys[i] === pk[k]) tail[i] = k--
  return j === pk.length && head.every((h, i) => h === tail[i]) ? head.map(h => paras[h]) : null
}

/** 수식이 든 칸: 수식 개체는 그대로 두고 앞뒤 글만 고친다. 줄마다 제 문단에, 강제 줄바꿈이 섞여 줄과 문단이 어긋나면 칸 글 전체를 맞댄다 */
function editDrawnCell(cell: ScanCell, ctx: TablePatchCtx, before: string, after: string, skip: SkipFn): number {
  const b = maskMath(before), a = maskMath(after)
  if (!sameMaths(b.maths, a.maths)) return skip("MATH_EDIT", MATH_EDIT_SKIP)
  const was = cellStyledLines(b.text).map(trimStyled), now = cellStyledLines(a.text).map(trimStyled)
  if (was.length !== now.length) return skip("INLINE_OBJECT", DRAWN_LINES_SKIP)
  const paras = cell.paragraphs.filter(p => !p.deleted && normForMatch(shownText(p)) !== "")
  const owners = lineOwners(was.map(l => l.plain), paras)
  if (!owners) {
    const md = (s: string) => styledText(stripCellTokens(s).replace(CELL_BR, "\n"))
    const whole = fallbackCellEdit(ctx, cell, md(b.text), md(a.text))
    return whole ? noteCellRun(ctx.skipped, whole, before, after) : skip("CELL_COMPLEX", CELL_COMPLEX_SKIP)
  }
  const book = ctx.charBook, staged: Array<[number, SpliceEdit[]]> = []
  let missed = false
  for (const [i, p] of owners.entries()) {
    if (was[i].plain === now[i].plain) { if (cellLineRestyled(was[i], now[i])) missed = true; continue }
    if (!p) return skip("CELL_COMPLEX", CELL_COMPLEX_SKIP)
    const xml = ctx.scans[p.sectionIndex]?.xml
    const style: InsertStyle | undefined = book && {
      flags: flagsPerChar(now[i].segs, now[i].flags), known: was[i].flags.reduce((x, y) => x | y, 0), flagsOf: id => book.flagsOf(id), variant: (id, f) => book.variant(id, f),
    }
    const sp = xml ? lineBreakTextSplices(p, xml, was[i].plain, now[i].plain, style) : null
    if (!sp) return skip("INLINE_OBJECT", DRAWN_ALIGN_SKIP)
    if (cellEmphasisMissed(was[i], now[i], style, true)) missed = true
    staged.push([p.sectionIndex, sp])
  }
  if (!staged.length) return missed ? skip("STYLE_ONLY", STYLE_ONLY_SKIP) : 0
  for (const [s, sp] of staged) ctx.sectionSplices[s].push(...sp)
  if (missed) ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(before), after: summarize(after), partial: true })
  return 1
}

/** applyCellEdit 본체. 그림·중첩 표가 든 칸을 계획대로 고쳤으면 order.plan 에 그 계획, 머리 기호가 든 칸이면 order.heads */
function editCell(
  irCell: IRCell | undefined, scanTable: ScanTable, gridR: number, gridC: number,
  newLines: string[], ctx: TablePatchCtx, before: string, after: string,
  origLineCount: number | undefined, order: { plan?: CellPlan; heads?: CellHeads },
): number {
  // 칸 본문을 못 고쳐도 각주 글을 이미 실었으면 이 칸은 적용으로 센다
  let noteApplied = false
  const skip = (reasonCode: PatchSkipCode, reason: string) => {
    ctx.skipped.push({ reasonCode, reason, before: summarize(before), after: summarize(after) })
    return noteApplied ? 1 : 0
  }
  const cell = scanTable.cellByAnchor.get(`${gridR},${gridC}`)
  if (!cell) return skip("MERGED_CELL", "셀 좌표 매핑 실패 (병합 영역의 빈 칸이거나 좌표 불일치)")

  // 각주가 달린 칸 줄 "이름2) (주: 2) 각주 글)". 각주 표기와 각주 자리 번호를 떼고 본문만 맞대고 고친다. 각주 개체는 run 안
  // 요소라 hp:t 만 고치는 아래 치환이 그대로 둔다 (본문 문단 noteMarks 와 같다)
  const origLines = gfmCellLines(before)
  if (origLines.some(l => /\(주: [\s\S]*\)$/.test(l)) && origLines.length === newLines.length) {
    // 각주 글을 고친 줄 — 각주 표기가 붙은 줄과 각주를 단 칸 문단을 순서대로 짝지어 그 각주 문단에 싣는다 (본문 문단과 같다)
    const hosts = cell.paragraphs.filter(p => p.notes?.length)
    const notedLines = origLines.map((l, i) => /\(주: [\s\S]*\)$/.test(l) ? i : -1).filter(i => i >= 0)
    const notes = newLines.map((l, i) => splitCellNote(origLines[i], l, ctx.skipped, (origNote, newNote) => {
      const host = hosts.length === notedLines.length ? hosts[notedLines.indexOf(i)] : undefined
      if (!host) return false
      const sp = noteEditSplices(host, ctx.scans[host.sectionIndex]?.xml, origNote, newNote)
      if (!Array.isArray(sp)) ctx.skipped.push({ ...sp, before: origNote, after: newNote })
      else if (sp.length) {
        ctx.sectionSplices[host.sectionIndex].push(...sp)
        noteApplied = true
      }
      return true
    }))
    newLines = notes.map(n => n.after)
    before = notes.map(n => n.before).join("<br>")
    // 각주 글만 고친 칸 — 본문은 그대로라 아래 칸 치환을 거치지 않는다
    if (notes.every(n => normForMatch(n.before) === normForMatch(n.after))) return noteApplied ? 1 : 0
  }

  if (origLines.length !== newLines.length && origLines.some(isNotedLine)) {
    // 줄을 더하거나 뺀 편집: 각주 표기를 떼지 않으면 각주 달린 줄이 문단 글과 달라 새 줄로 한 번 더 들어갔다
    const bare = notelessCell(before, after, newLines)
    if (!bare) return skip("CELL_LINE_CHANGE", NOTED_LINES_SKIP)
    ;({ before, after, newLines } = bare)
  }

  if (cell.paragraphs.some(p => p.drawn && !p.deleted)) return editDrawnCell(cell, ctx, before, newLines.join("\n") === gfmCellLines(after).join("\n") ? after : newLines.join("<br>"), skip)

  // 셀 콘텐츠 검증 — 스캔 문단 합산과 IR 셀 텍스트의 정규화 일치
  // (IR 셀 텍스트의 이미지 토큰은 스캔 문단에 없는 평탄화 산물이므로 제외)
  const scanJoined = scanCellText(cell)
  const linesOf = (p: ScanParagraph): string[] => paraLines(p, ctx.scans[p.sectionIndex].xml)
  if (irCell && !cellTextMatchesScan(irCell, scanJoined)) {
    // 중첩표/글상자 등 구조 셀 — 평탄화 텍스트가 섞여 1:1 치환 불가
    if (normForMatch(irCell.text) !== "" || normForMatch(scanJoined) !== "") {
      if (!matchesOutsideNested(irCell, scanJoined)) {
        const bare = headedCellEdit(irCell.text, cell.paragraphs.map(p => linesOf(p).join("\n")), before, after, newLines, !!ctx.structure)
        if (!bare) {
          const lone = loneLines(before, after, cell.paragraphs.map(p => (p.deleted ? "" : shownText(p))))
          if (!lone) {
            // 고친 줄에 링크가 든 칸: 칸 글 전체를 링크의 글로 맞댄다 (fallbackCellEdit 가 링크의 주소를 뗀다)
            const md = (s: string) => styledText(stripCellTokens(s).replace(CELL_BR, "\n")), whole = fallbackCellEdit(ctx, cell, md(before), md(after))
            return whole ? noteCellRun(ctx.skipped, whole, before, after) : skip("CELL_COMPLEX", CELL_COMPLEX_SKIP)
          }
          const only = new Map([[`${gridR},${gridC}`, { ...cell, paragraphs: lone.at.map(i => cell.paragraphs[i]) }]])
          return editCell(undefined, { ...scanTable, cellByAnchor: only }, gridR, gridC, lone.newLines, ctx, lone.before, lone.after, lone.newLines.length, order) || (noteApplied ? 1 : 0)
        }
        ;({ before, after, newLines, heads: order.heads } = bare)
      }
    }
  }

  // 미기입 누름틀이 든 칸 — 마크다운에는 안내문이 빠져 있다(스캔 문단 글에는 있다). 그 자리에 쓴 값은 누름틀에 채운다(본문 문단과
  // 같은 규칙). 누름틀만 든 칸은 마크다운에서 빈칸이라 아래 줄 수 맞대기가 어긋난다
  if (newLines.length === 1) {
    const origPlain = gfmCellLines(before).join(" ").replace(/\s+/g, " ")
    for (const p of cell.paragraphs) {
      const xml = ctx.scans[p.sectionIndex]?.xml
      const sp = xml === undefined ? null : clickHereEditSplices(p, xml, origPlain, newLines[0])
      if (sp?.length) {
        ctx.sectionSplices[p.sectionIndex].push(...sp)
        return 1
      }
    }
  }

  const nonEmpty = cell.paragraphs.filter(p => normForMatch(p.text) !== "")
  const paras = cell.paragraphs.filter(p => !p.inTextbox)
  const plan = ctx.structure ? planCellEdit(paras.map(p => ({ lines: linesOf(p), objects: objectsOf(p, ctx.scans) })), before, after) : undefined
  if (plan?.noop) { order.plan = plan; return 0 }
  /** 줄을 더하거나 뺀 편집은 줄 계획대로. 줄 수가 같은 강제 줄바꿈 칸은 아래 낱말 단위 치환이 한다 */
  const byPlan = !!plan?.changed && !plan.fill && (plan.before.length !== plan.after.length || plan.objects.some(Boolean))
  // 원본 마크다운 라인 수 ≠ 실제 문단 수면 셀 텍스트에 리터럴 '<br>'(또는 문단 내
  // 강제 줄바꿈)이 있다는 뜻 — 라인↔문단 매핑이 모호하므로 정직하게 skip
  if (!byPlan && origLineCount !== undefined && nonEmpty.length > 0 && origLineCount !== nonEmpty.length) {
    // 실제 줄바꿈만 있는 단일 문단은 원문 줄 경계를 유지한 정밀 치환으로 처리한다.
    const target = nonEmpty.length === 1 ? nonEmpty[0] : undefined
    const sourceLines = target?.text.split(/\r\n|\r|\n/).map(line => line.trim())
    const renderedLines = unescapeGfmCell(stripCellTokens(before)).split("\n").map(line => line.trim())
    if (target && sourceLines?.length === origLineCount && sourceLines.every((line, i) => line === renderedLines[i])
      && !extractCellTokens(before)) {
      const xml = ctx.scans[target.sectionIndex]?.xml
      const precise = xml === undefined ? null : buildEmbeddedLineSplices(target, xml, newLines)
      if (precise?.length) {
        ctx.sectionSplices[target.sectionIndex].push(...precise)
        return 1
      }
    }
    const md = (s: string) => styledText(stripCellTokens(s).replace(CELL_BR, "\n"))
    const whole = fallbackCellEdit(ctx, cell, md(before), md(after))
    if (whole) return noteCellRun(ctx.skipped, whole, before, after)
    return skip("FORCED_LINE_BREAK", "셀 줄 경계 매핑 모호 (리터럴 <br>/문단 내 줄바꿈) — 미지원")
  }
  const splices: SpliceEdit[] = []
  let sectionIndex = -1

  if (newLines.some(rereadsDifferent)) return skip("WHITESPACE_UNSTABLE", REREAD_SKIP)

  if (byPlan || ctx.structure && !plan?.objects.some(Boolean) && (newLines.length > Math.max(nonEmpty.length, 1) || nonEmpty.length > 1 && newLines.length < nonEmpty.length)) {
    // 새 줄의 첨자·강조는 그 줄 마크다운 조각대로 (평문이 같은 줄만)
    const st = (byPlan ? plan.after.map(styledInline) : cellStyledLines(after)).map(trimStyled)
    const was = byPlan ? plan.before.map(styledInline) : cellStyledLines(before)
    if (byPlan) newLines = st.map(l => l.plain)
    // 옛 줄에 보이던 서식 비트를 그 줄의 문단에
    const shown = new Map<ScanParagraph, number>(), owners = nonEmpty.flatMap(p => linesOf(p).filter(l => normForMatch(l)).map(() => p))
    if (byPlan || was.length === nonEmpty.length) was.forEach((l, i) => { const p = byPlan ? owners[i] : nonEmpty[i]; shown.set(p, l.flags.reduce((a, b) => a | b, shown.get(p) ?? 0)) })
    const styles: Parameters<typeof restructureCellLines>[5] = ctx.charBook && { book: ctx.charBook, lines: newLines.map((l, i) => (st[i]?.plain === l ? st[i] : undefined)), shown }
    const staged = ctx.sectionSplices.map(() => [] as SpliceEdit[])
    const done = restructureCellLines(cell.paragraphs, newLines, ctx.scans, staged, normForMatch, styles, byPlan ? plan : undefined, order.heads)
    if (done && byPlan) order.plan = plan
    if (done && nonEmpty.length === 0) recolorBlankCell(scanTable, cell, ctx, staged[scanTable.sectionIndex])
    staged.forEach((s, i) => ctx.sectionSplices[i].push(...s))
    if (done && (styles?.missed || cellLinesRestyled(was, st, false))) ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(before), after: summarize(after), partial: true })
    if (done !== null) return done
    if (order.heads) return skip("CELL_COMPLEX", CELL_COMPLEX_SKIP)
    if (nonEmpty.some(p => p.inTextbox)) return skip("CELL_LINE_CHANGE", "글상자가 든 문단의 글과 글상자 글 사이에 줄을 더하는 편집은 미지원")
  } else order.plan = plan

  let emphMissed = false
  if (nonEmpty.length === 0) {
    // 빈 셀에 텍스트 채우기: 첫 문단에 삽입
    if (newLines.length === 0) return 0
    const target = cell.paragraphs[0]
    if (!target) return skip("TEXT_SLOT_MISSING", "빈 셀에 문단이 없어 텍스트 삽입 불가")
    const value = newLines.join(" ")
    const xml = ctx.scans[target.sectionIndex]?.xml
    // 문단 raw t-도메인이 공백만일 때(IR상 빈 셀이나 XML엔 공백 문자 존재):
    // buildParagraphSplices는 그 공백 t를 통째 교체 대상으로 삼아 제거한다 —
    // 요청한 삽입 경계 밖의 원문 손실(#54). t 맨 앞에 zero-length 삽입해 보존한다.
    const rawT = xml ? paraTText(target, xml) : null
    let sp: SpliceEdit[] | null
    // rawT === null 은 t 안에 엔티티(`&#32;` 등)나 태그가 있다는 뜻 — 통째 교체하면
    // IR 에 안 잡힌 그 원문이 사라진다(#54와 같은 손실이 엔티티 표기에서 재현).
    // 삽입 경계를 t-좌표로 특정할 수 없으므로 조용한 성공 대신 정직하게 skip 한다.
    if (xml && rawT === null) {
      return skip("TEXT_SLOT_MISSING", "빈 셀 문단에 엔티티·태그가 있어 삽입 경계를 특정할 수 없음 — 원문 손실 방지로 미적용")
    }
    if (xml && rawT !== null && rawT.length > 0 && rawT.trim() === "") {
      sp = buildRangeSplices(target, xml, 0, 0, value)
      // 삽입 경계를 유일하게 정할 수 없으면(엔티티/내부 태그로 t-좌표 불일치) 조용한
      // 성공 대신 정직하게 skip — 원문 손실 방지(fail-closed)
      if (sp === null) return skip("TEXT_SLOT_MISSING", "빈 셀 공백 보존 삽입 경계 모호 — 원문 손실 방지로 미적용")
    } else {
      sp = buildParagraphSplices(target, value, xml)
      if (sp === null) return skip("TEXT_SLOT_MISSING", "셀 문단에 텍스트 노드를 만들 수 없음")
    }
    // 새 글 서식: 여러 줄을 한 문단으로 합칠 때는 줄 서식을 맞대지 못해 강조를 썼으면 알린다
    const lines = cellStyledLines(after).map(trimStyled)
    const filled = xml && lines.length === 1 && lines[0].plain === value ? styledFill(target, xml, sp, lines[0], ctx.charBook) : null
    emphMissed = filled ? filled.missed : lines.some(l => l.flags.some(Boolean))
    splices.push(...(filled?.splices ?? sp))
    recolorBlankCell(scanTable, cell, ctx, splices)
    sectionIndex = target.sectionIndex
    if (newLines.length > 1) {
      ctx.skipped.push({ reasonCode: "CELL_LINE_MERGED", reason: "셀 내 줄 추가는 문단 생성 미지원 — 한 문단으로 병합 적용", after: summarize(after), partial: true })
    }
  } else {
    // 새 글을 마크다운 서식대로 — 편집 칸 줄마다 서식 비트(강조·첨자). 줄이 문단 글과 같을 때만 (본문 문단과 같은 InsertStyle)
    const book = ctx.charBook
    const afterStyled = cellStyledLines(after)
    const beforeStyled = cellStyledLines(before)
    // 보이는 서식 비트는 그 줄(문단) 것만 — 칸 문단은 통째 굵으면 표지를 숨긴다(혼합 가드). 칸 전체로 모으면 옆 줄의 굵게 때문에
    // 표지 없는 굵은 줄에 붙인 글을 굵게 빼 버렸다
    const styleFor = (i: number, text: string): InsertStyle | undefined => {
      const st = afterStyled[i]
      if (!book || !st || st.plain.trim() !== text || !beforeStyled[i]) return undefined
      const lead = st.plain.length - st.plain.trimStart().length
      const known = beforeStyled[i].flags.reduce((a, b) => a | b, 0)
      return { flags: flagsPerChar(st.segs, st.flags).slice(lead), known, flagsOf: id => book.flagsOf(id), variant: (id, f) => book.variant(id, f) }
    }
    // 라인 → 문단 순서 매핑
    const assigned: string[] = []
    for (let i = 0; i < nonEmpty.length; i++) {
      if (i < newLines.length) {
        assigned.push(i === nonEmpty.length - 1 && newLines.length > nonEmpty.length
          ? newLines.slice(i).join(" ")  // 넘치는 줄은 마지막 문단에 병합
          : newLines[i])
      } else {
        assigned.push("") // 줄이 줄어든 경우 비움
      }
    }
    if (newLines.length > nonEmpty.length) {
      ctx.skipped.push({ reasonCode: "CELL_LINE_MERGED", reason: "셀 내 줄 추가는 문단 생성 미지원 — 마지막 문단에 병합 적용", after: summarize(after), partial: true })
    } else if (newLines.length < nonEmpty.length && nonEmpty.length > 1) {
      // 텍스트는 편집대로 반영되지만 문단 자체는 제거하지 못함 — 뷰어에서 빈 줄로 보일 수 있음
      ctx.skipped.push({ reasonCode: "CELL_LINE_LEFT_EMPTY", reason: "셀 내 줄 삭제는 문단 제거 미지원 — 빈 문단 잔존(뷰어에 빈 줄 표시 가능)", before: summarize(before), after: summarize(after), partial: true })
    }
    for (let i = 0; i < nonEmpty.length; i++) {
      // assigned는 sanitize된 마크다운 도메인, nonEmpty[i].text는 XML 원문 — 정규화
      // 동치면 미편집 문단이므로 재작성하지 않는다 (공백·run 서식 보존)
      if (assigned[i] === nonEmpty[i].text || normForMatch(assigned[i]) === normForMatch(nonEmpty[i].text)) {
        if (cellLineRestyled(beforeStyled[i], afterStyled[i])) emphMissed = true
        continue
      }
      // 바뀐 자리만 고친다: 여러 색 run 제목 칸이 첫 run 하나로 합쳐지지 않게 (맞대지 못하면 문단 통째 쓰기).
      // 날짜 자리표시 칸("     년   월 -     년   월")의 앞뒤·사이 공백은 값이 들어갈 빈칸이라 남기지 않고 글 전체를 바꾼다 (#151)
      const xml = ctx.scans[nonEmpty[i].sectionIndex]?.xml
      const placeholderRaw = xml && isDatePlaceholder(nonEmpty[i].text) ? paraTText(nonEmpty[i], xml) : null
      const style = styleFor(i, assigned[i])
      const minimal = placeholderRaw === null && xml ? minimalTextSplices(nonEmpty[i], xml, normForMatch(nonEmpty[i].text), assigned[i], undefined, undefined, style) : null
      const sp = (placeholderRaw !== null ? buildRangeSplices(nonEmpty[i], xml!, 0, placeholderRaw.length, assigned[i]) : null)
        ?? minimal ?? buildParagraphSplices(nonEmpty[i], assigned[i], xml)
      if (sp === null) return skip("TEXT_SLOT_MISSING", "셀 문단에 텍스트 노드를 만들 수 없음")
      if (cellEmphasisMissed(beforeStyled[i], afterStyled[i], style, !!minimal)) emphMissed = true
      splices.push(...sp)
      sectionIndex = nonEmpty[i].sectionIndex
    }
  }

  if (splices.length === 0) return emphMissed ? skip("STYLE_ONLY", STYLE_ONLY_SKIP) : noteApplied ? 1 : 0
  ctx.sectionSplices[sectionIndex].push(...splices)
  if (emphMissed) ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(before), after: summarize(after), partial: true })
  return 1
}
