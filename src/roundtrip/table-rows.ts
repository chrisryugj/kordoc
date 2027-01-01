/**
 * 라운드트립 표 행 추가/삭제 (HWPX 전용, v3.7).
 *
 * 편집된 마크다운의 표 행 수가 원본과 다를 때, alignUnits로 행을 정렬해
 * 삽입/삭제/수정을 구분하고 <hp:tr> 단위 splice로 반영한다.
 * 행 추가 = 인접 행 <hp:tr> 복제 → 셀 텍스트 교체 → rowAddr 재계산,
 * 행 삭제 = <hp:tr> 제거. 양쪽 모두 rowCnt·이후 행 rowAddr·표 sz height를 갱신한다.
 * 세로로 합친 묶음 안의 행이면 편집본의 rowspan 대로 합친 칸의 rowSpan·height 도 고친다.
 *
 * 보수적 게이트(전부 통과해야 행 연산 수행, 실패 시 표 전체 skip):
 * 고친 뒤의 격자에 겹치거나 빈 자리가 있으면(rowspan 을 안 고친 편집) 미지원, 새 행에 그림·중첩표를 넣는 것과
 * 머리말·쪽 번호 정의가 든 행 삭제 미지원, 셀 주소 표기 혼재 미지원.
 */

import type { IRTable } from "../types.js"
import type { SkipFn } from "./skip-why.js"
import {
  scanSectionXml, buildParagraphSplices, applySplices, allLinesegRemovalSplices, findElementEnd, shownText,
  type ScanTable, type ScanCell, type ScanParagraph, type SpliceEdit,
} from "./source-map.js"
import { unpairedMarks, withoutTracked } from "./track-marks.js"
import { alignUnits, normForMatch, rereadsDifferent, REREAD_SKIP, summarize } from "./markdown-units.js"
import type { TablePatchCtx } from "./table-patch.js"
import type { BorderVariants } from "./border-variants.js"
import { styleParagraphRuns, textCharPrs, EMPH_SCRIPT } from "./inline-edit.js"
import { besideBox, cellBox } from "./check-box.js"
import { newRowHeads, noteHeads, type NewRowCell } from "./cell-heads.js"
import { cellStarts, hiddenSpan, movedStarts, rowStarts, ROWSPAN_SKIP, shiftZone, templateOrder, type NewRow, type Span } from "./row-order.js"

/** 삽입될 행의 셀 하나 — 마크다운에서 추출한 평문 라인들과 병합 시그니처. 서식 조각을 주면 첨자·강조 조각을 그 비트의 글자 모양 run 으로 쓴다 */
export interface InsertCell extends NewRowCell, Span {}

export interface RowOpsInput {
  table: IRTable
  scanTable: ScanTable
  ctx: TablePatchCtx
  skip: SkipFn
  /** 원본 마크다운 행 직렬화 키 (격자 행과 1:1 — 호출자가 보장) */
  origKeys: string[]
  /** 편집 마크다운 행 직렬화 키 */
  editedKeys: string[]
  /** 편집 행 ei의 셀 콘텐츠 (셀 순서). null = 삽입 불가 콘텐츠(이미지/중첩표 포함) */
  editedCells: (ei: number) => InsertCell[] | null
  /** 원본 행 oi 의 c 번째 칸에서 마크다운에 보이던 서식 비트. 그 행을 본뜬 새 칸 글은 표지를 쓴 만큼만 그 서식을 받는다 */
  shownBits: (oi: number, c: number) => number
  /** 원본·편집 행의 칸 합치기 (HTML 표). 세로로 합친 묶음 안에 행을 넣고 뺄 때 쓴다 */
  spans?: { orig: Span[][]; edited: Span[][] }
  /** 정렬된 행 쌍의 셀 단위 패치 (기존 경로 재사용) — 적용 건수 반환. moved: 편집본의 rowspan 은 이미 옮겼다 */
  patchMatched: (oi: number, ei: number, moved: boolean) => number
}

/** 행이 아니라 쪽·구역에 걸리는 정의(머리말·꼬리말·쪽 번호). 칸 안의 단 정의는 그 칸에만 걸린다. 행과 함께 지우면 문서의 다른 쪽이 바뀐다 */
export const PAGE_CTRL_RE = /<(?:\w+:)?(?:header|footer|pageNum|newNum|pageHiding|secPr)\b/

/** 행에 글이 아닌 것(중첩표·그림·필드·양식 개체)이 있는지 */
const ROW_OBJECT_RE = /<(?:\w+:)?(?:tbl|pic|equation|ole|container|rect|ellipse|line|arc|polygon|curve|connectLine|textart|video|chart|ctrl|checkBtn|radioBtn|btn|comboBox|listBox|scrollBar|edit|compose|dutmal)\b/

/** 행에서 글(hp:t)만 남긴다: 개체를 복제하면 옛 그림·표·글이 새 행에 함께 간다. 태그가 안 맞으면 null */
const withoutObjects = (xml: string): string | null => keepInRuns(xml, el => /^<(?:\w+:)?t[\s/>]/.test(el))

/** run 바로 아래 요소 가운데 keep 이 받는 것만 남긴다 (개체 안의 run 은 개체와 함께). 태그가 안 맞으면 null */
export function keepInRuns(xml: string, keep: (element: string) => boolean): string | null {
  let out = "", from = 0
  const run = /<(?:\w+:)?run\b(?:"[^"]*"|'[^']*'|[^>"'])*>/g
  for (let m = run.exec(xml); m; m = run.exec(xml)) {
    if (m[0].endsWith("/>")) continue
    let at = run.lastIndex
    for (;;) {
      at = xml.indexOf("<", at)
      if (at < 0) return null
      if (xml[at + 1] === "/") break
      const end = findElementEnd(xml, at)
      if (end < 0) return null
      if (!keep(xml.slice(at, end))) { out += xml.slice(from, at); from = end }
      at = end
    }
    run.lastIndex = at
  }
  return out + xml.slice(from)
}

/** 태그 하나를 quote-aware로 읽는 sticky 정규식 (속성 값 내 '>' 안전) */
const TAG_AT_RE = /<[A-Za-z0-9_:]+(?:"[^"]*"|'[^']*'|[^>"'])*>/y

interface SeqEntry {
  kind: "keep" | "del" | "ins"
  oi?: number
  ei?: number
  /** ins 전용: 원본 격자 기준 삽입 위치 (이 인덱스의 행 앞) */
  insertAt?: number
}

/**
 * 표 행 추가/삭제 수행 — 게이트 전체 통과 시에만 splice를 기록한다.
 * 반환: 적용 건수 (행 연산 + 매칭 행 셀 패치 합).
 */
export function patchTableRows(input: RowOpsInput): number {
  const { table, scanTable, ctx, skip, origKeys, editedKeys } = input
  const xml = ctx.scans[scanTable.sectionIndex]?.xml
  if (!xml) return skip("SOURCE_MAP_MISS", "섹션 XML 매핑 실패")

  // ── 구조 게이트: 격자 행 ↔ 마크다운 행 ↔ <hp:tr> 1:1 정렬 ──
  const numRows = table.rows
  if (origKeys.length !== numRows) return skip("TABLE_ROW_CHANGE", "표 행 좌표 불일치 — 행 추가/삭제 미지원")
  if (scanTable.rows.length !== numRows || scanTable.rowRanges.length !== numRows) {
    return skip("TABLE_ROW_CHANGE", "표 행 구조 좌표 불일치 (빈 행/병합 소실) — 행 추가/삭제 미지원")
  }
  for (let r = 0; r < numRows; r++) {
    if (scanTable.rows[r].some(c => c.rowAddr !== r)) {
      return skip("TABLE_ROW_CHANGE", "행 주소 비연속 — 행 추가/삭제 미지원")
    }
  }

  // 셀 주소 표기 all-or-none — 혼재하면 한컴 해석이 불명확
  const allCells = scanTable.rows.flat()
  const explicitAddr = (c: ScanCell) =>
    !!c.addrTagRange && /\browAddr\s*=\s*"/.test(xml.slice(c.addrTagRange.start, c.addrTagRange.end))
  const explicitCount = allCells.filter(explicitAddr).length
  if (explicitCount !== 0 && explicitCount !== allCells.length) {
    return skip("TABLE_ROW_CHANGE", "셀 주소(cellAddr) 표기 혼재 — 행 추가/삭제 미지원")
  }
  const hasExplicitAddr = explicitCount > 0

  // ── 행 정렬 → 연산 시퀀스 ──
  const pairs = pairChangedRuns(alignUnits(origKeys, editedKeys))
  const seq: SeqEntry[] = []
  let lastOrig = -1
  for (const [oi, ei] of pairs) {
    if (oi !== null && ei !== null) { seq.push({ kind: "keep", oi, ei }); lastOrig = oi }
    else if (oi !== null) { seq.push({ kind: "del", oi }); lastOrig = oi }
    else if (ei !== null) seq.push({ kind: "ins", ei, insertAt: lastOrig + 1 })
  }
  const dels = seq.filter(e => e.kind === "del")
  const inss = seq.filter(e => e.kind === "ins")
  const keeps = seq.filter(e => e.kind === "keep")
  if (dels.length === 0 && inss.length === 0) {
    // 행 수가 달랐는데 정렬 결과 연산이 없을 수는 없음 — 방어
    return skip("TABLE_ROW_CHANGE", "표 행 정렬 실패 — 행 추가/삭제 미지원")
  }
  if (keeps.length + inss.length === 0) return skip("TABLE_ROW_CHANGE", "모든 행 삭제는 미지원")
  if (keeps.length === 0) return skip("TABLE_ROW_CHANGE", "행 전면 교체 — 서식 기준 행이 없어 미지원")

  // ── 세로 병합: 편집본의 rowspan 이 새 행 수와 맞으면 그대로 옮긴다 ──
  const { spans } = input
  const moved = spans ? movedStarts(spans.orig, spans.edited, table.cols, keeps.map(k => [k.oi!, k.ei!] as const)) : null
  const newSpan = new Map<ScanCell, number>()
  if (spans && moved) for (const k of keeps) {
    spans.orig[k.oi!].forEach((cell, c) => {
      const by = spans.edited[k.ei!][c].rowSpan - cell.rowSpan, sc = by ? scanTable.cellByAnchor.get(`${k.oi},${moved[k.ei!][c]}`) : undefined
      if (sc) newSpan.set(sc, sc.rowSpan + by)
    })
  }

  // ── 삭제 행 게이트: 쪽·구역 정의와 다른 행에 걸친 필드는 함께 지우지 않는다 ──
  const rowXml = (r: number) => xml.slice(scanTable.rowRanges[r].start, scanTable.rowRanges[r].end)
  for (const d of dels) {
    const row = rowXml(d.oi!)
    if (PAGE_CTRL_RE.test(row) || row.split("fieldBegin ").length !== row.split("fieldEnd ").length) {
      return skip("TABLE_ROW_CHANGE", `표 ${d.oi! + 1}행에 머리말·쪽 번호 정의나 다른 행에 걸친 필드 포함 — 행 삭제 미지원`)
    }
  }

  // ── 삽입 계획: 템플릿 선정 + 콘텐츠/구조 게이트 ──
  const kept = keeps.map(k => k.oi!).sort((a, b) => a - b)
  const gridCols = Math.max(...allCells.map(c => c.colAddr! + c.colSpan))
  /** 새 칸들(starts 열에서 시작)을 template 행에 맞춘다. 그 행을 본뜰 수 없으면 까닭 */
  const fitRow = (template: number, made: InsertCell[], starts: number[]): InsertCell[] | string => {
    const tmplCells = scanTable.rows[template]
    // 파서는 오른쪽 끝의 빈 열을 뺀다: 그 열의 칸은 빈칸으로 두고, 합친 폭은 남은 열까지만 맞댄다
    const shown = tmplCells.filter(c => c.colAddr! < table.cols)
    if (made.length !== shown.length) return `삽입 행 셀 수(${made.length}) ≠ 기준 행 셀 수(${shown.length}) — 미지원`
    if (made.some((cell, i) => starts[i] !== shown[i].colAddr || cell.colSpan !== Math.min(shown[i].colSpan, table.cols - shown[i].colAddr!))) {
      return "삽입 행 병합 구조가 기준 행과 다름 — 미지원"
    }
    return tmplCells.map(tmpl => {
      const cell = made[shown.indexOf(tmpl)]
      if (!cell) return { lines: [], colSpan: tmpl.colSpan, rowSpan: 1 }
      // 체크 상자·머리 기호가 든 칸을 본뜬 칸: 기호는 문단 모양이 찍으므로 글에서 뺀다
      const irCell = table.cells[tmpl.rowAddr!]?.[tmpl.colAddr!], box = cellBox(irCell, tmpl)
      return { ...cell, colSpan: tmpl.colSpan, ...(box ? { lines: besideBox(box, cell.lines.join("\n")).text.split("\n").filter(Boolean), styles: undefined }
        : irCell && newRowHeads(irCell.text, tmpl.paragraphs.map(shownText), cell)) }
    })
  }
  const plainRow: boolean[] = []
  const plain = (r: number) => plainRow[r] ??= !ROW_OBJECT_RE.test(rowXml(r))
  interface InsertPlan { entry: SeqEntry; template: number; cells: InsertCell[] }
  const insertPlans: InsertPlan[] = []
  for (const ins of inss) {
    const made = input.editedCells(ins.ei!)
    if (!made) return skip("TABLE_ROW_CHANGE", "삽입 행에 이미지/중첩표 포함 — 행 추가 미지원")
    const order = templateOrder(ins.insertAt!, kept), starts = rowStarts(moved, ins.ei!, made)
    const fits = (k: number) => typeof fitRow(k, made, starts) !== "string"
    // 세로 합치기까지 같은 행이 먼저다: 묶음의 첫 행은 첫 행을, 안쪽 행은 안쪽 행을 본뜬다
    // 새 행은 글만 본뜨므로, 그림이나 안쪽 표가 든 행은 다른 행이 없을 때만 본뜬다
    const alike = (k: number) => scanTable.rows[k].every((c, i) => c.rowSpan === (made[i]?.rowSpan ?? 1))
    const template = order.find(k => alike(k) && fits(k) && plain(k)) ?? order.find(k => fits(k) && plain(k)) ?? order.find(k => alike(k) && fits(k)) ?? order.find(fits) ?? order[0]
    const cells = fitRow(template, made, starts)
    if (typeof cells === "string") return skip("TABLE_ROW_CHANGE", spans && !moved && allCells.some(c => c.rowSpan > 1) ? ROWSPAN_SKIP : cells)
    if (cells.some(c => c.lines.some(rereadsDifferent))) return skip("WHITESPACE_UNSTABLE", REREAD_SKIP)
    insertPlans.push({ entry: ins, template, cells })
  }
  const planOf = new Map(insertPlans.map(p => [p.entry, p]))

  // ── 고친 뒤의 격자: 모든 칸이 제 열에 있고 빈 자리가 없어야 한다 ──
  const finalRows = seq.filter(e => e.kind !== "del")
  const newRows = finalRows.map((e): NewRow => e.kind === "keep" ? { orig: e.oi! } : { tpl: planOf.get(e)!.template })
  for (const k of keeps) for (const c of scanTable.rows[k.oi!]) {
    const span = c.colAddr! >= table.cols && c.rowSpan > 1 ? hiddenSpan(k.oi!, c.rowSpan, newRows) : c.rowSpan
    if (span !== c.rowSpan) newSpan.set(c, span)
  }
  const grid = cellStarts(finalRows.map(e => e.kind === "keep" ? scanTable.rows[e.oi!].map(c => ({ colSpan: c.colSpan, rowSpan: newSpan.get(c) ?? c.rowSpan })) : planOf.get(e)!.cells), gridCols)
  if (!grid || finalRows.some((e, k) => e.kind === "keep" && scanTable.rows[e.oi!].some((c, i) => c.colAddr !== grid[k][i]))) return skip("TABLE_ROW_CHANGE", ROWSPAN_SKIP)

  // ── rowCnt 재작성 준비 (필수 — 없으면 구조 불신) ──
  const net = inss.length - dels.length
  TAG_AT_RE.lastIndex = scanTable.start
  const tblOpen = TAG_AT_RE.exec(xml)
  if (!tblOpen || tblOpen.index !== scanTable.start) return skip("TABLE_MAP_MISS", "표 여는 태그 해석 실패")
  const rowCntM = tblOpen[0].match(/\browCnt\s*=\s*"(\d+)"/)
  if (!rowCntM || rowCntM.index === undefined) return skip("TABLE_ROW_CHANGE", "표 rowCnt 속성 없음 — 행 추가/삭제 미지원")
  if (parseInt(rowCntM[1], 10) !== numRows) return skip("TABLE_ROW_CHANGE", "rowCnt와 실제 행 수 불일치 — 행 추가/삭제 미지원")

  // ── 최종 행 인덱스 계산 ──
  const finalIndex = new Map(finalRows.map((e, k) => [e, k]))
  const heights = rowHeights(xml, scanTable)
  const newHeights = finalRows.map(e => heights[e.kind === "keep" ? e.oi! : planOf.get(e)!.template])
  const total = (list: number[], from: number, rows: number) => list.slice(from, from + rows).reduce((a, b) => a + b, 0)

  // 변경 추적 구간이 행 밖까지 이어지면 행을 지우거나 넣을 때 표지 짝이 깨지거나 새 행이 지운 구간에 든다
  if (dels.some(d => unpairedMarks(rowXml(d.oi!)))) return skip("TABLE_ROW_CHANGE", "변경 추적 구간이 행 밖까지 이어져 행 삭제 미지원")
  // ── 여기서부터 splice 기록 (게이트 전체 통과) ──
  const splices: SpliceEdit[] = []
  let applied = 0

  // 삭제
  for (const d of dels) {
    const rr = scanTable.rowRanges[d.oi!]
    splices.push({ start: rr.start, end: rr.end, replacement: "" })
    applied++
  }

  // 삽입 — 같은 앵커의 연속 삽입은 시퀀스 순서로 이어붙여 한 splice로
  const fragmentsByAnchor = new Map<number, string[]>()
  let heightDelta = 0
  const lastFinal = numRows + net - 1
  const borders = ctx.borders ? rowBorders(xml, scanTable, ctx.borders) : null
  for (const plan of insertPlans) {
    const finalRow = finalIndex.get(plan.entry)!
    let fragment = buildRowFragment(xml, scanTable, plan.template, plan.cells, finalRow, hasExplicitAddr, ctx, c => input.shownBits(plan.template, c), rows => total(newHeights, finalRow, rows))
    if (fragment === null) return skip("TABLE_ROW_CHANGE", "행 복제 실패 (셀 문단 구조 미지원)")
    if (borders) fragment = borders.inserted(fragment, plan.template, finalRow === lastFinal)
    const p = plan.entry.insertAt!
    const anchor = p === 0 ? scanTable.rowRanges[0].start : scanTable.rowRanges[p - 1].end
    if (ctx.scans[scanTable.sectionIndex]?.inDeleted?.(anchor)) return skip("TABLE_ROW_CHANGE", "변경 추적으로 지운 구간 안이라 행 추가 미지원")
    let list = fragmentsByAnchor.get(anchor)
    if (!list) fragmentsByAnchor.set(anchor, (list = []))
    list.push(fragment)
    heightDelta += heights[plan.template]
    applied++
  }
  for (const [anchor, fragments] of fragmentsByAnchor) {
    splices.push({ start: anchor, end: anchor, replacement: fragments.join("") })
  }
  for (const d of dels) heightDelta -= heights[d.oi!]

  // 원래 마지막 행 뒤에 행이 붙으면 그 행 아랫변(표 바깥선)은 안쪽 선이 된다 — 바깥선은 새 마지막 행이 가져갔다
  const origLast = keeps.find(k => k.oi === numRows - 1)
  if (borders && origLast && finalIndex.get(origLast) !== lastFinal) splices.push(...borders.unlast(numRows - 1))

  // 유지 행 rowAddr 재작성 (명시 주소일 때만 — 미표기 표는 tr 순서가 곧 격자)
  if (hasExplicitAddr) {
    for (const k of keeps) {
      const fi = finalIndex.get(k)!
      if (fi === k.oi) continue
      for (const cell of scanTable.rows[k.oi!]) {
        const sp = rowAddrRewrite(xml, cell, fi)
        if (sp) splices.push(sp)
      }
    }
  }

  // 합친 칸의 rowSpan·height: 더하고 뺀 행만큼
  for (const k of keeps) for (const cell of scanTable.rows[k.oi!]) {
    const span = newSpan.get(cell)
    if (span === undefined) continue
    const sps = rowSpanRewrite(xml, cell, span, (cellHeight(xml, cell)?.value ?? 0) + total(newHeights, finalIndex.get(k)!, span) - total(heights, k.oi!, cell.rowSpan))
    if (!sps) return skip("TABLE_ROW_CHANGE", "셀 병합(cellSpan) 표기 없음 — 행 추가/삭제 미지원")
    splices.push(...sps)
  }

  // rowCnt 갱신
  {
    const valStart = scanTable.start + rowCntM.index + rowCntM[0].indexOf('"') + 1
    splices.push({ start: valStart, end: valStart + rowCntM[1].length, replacement: String(numRows + net) })
  }

  const zones = zoneSplice(xml, scanTable, newRows)
  if (zones) splices.push(zones)

  // 표 sz height 갱신 (선택적 — 못 찾으면 뷰어 재계산에 맡김)
  if (heightDelta !== 0) {
    const sp = tableSzHeightSplice(xml, scanTable, tblOpen[0].length, heightDelta)
    if (sp) splices.push(sp)
  }

  ctx.sectionSplices[scanTable.sectionIndex].push(...splices)

  // 매칭 행 셀 패치 (기존 경로 — 셀 단위 best-effort)
  for (const k of keeps) {
    if (origKeys[k.oi!] !== editedKeys[k.ei!]) applied += input.patchMatched(k.oi!, k.ei!, moved !== null)
  }
  return applied
}

/**
 * 유지 행 사이의 바뀐 구간(삭제·삽입 묶음)을 순서대로 짝지어 행 수정으로 본다 — 남는 삽입은 짝지은 행 뒤에, 남는 삭제는 그대로.
 * 서식의 빈 행에 실적을 넣으면 글이 전부 달라 정렬이 "빈 행 삭제 + 새 행 삽입"을 냈다: 같은 자리에 삭제·삽입 splice 가 겹쳐
 * 패치가 내부 오류로 멈췄고, 겹치지 않아도 새 행 서식을 머리 행에서 복제했다 (#146)
 */
function pairChangedRuns(pairs: Array<[number | null, number | null]>): Array<[number | null, number | null]> {
  const out: Array<[number | null, number | null]> = []
  let dels: number[] = [], inss: number[] = []
  const flush = () => {
    const n = Math.min(dels.length, inss.length)
    for (let i = 0; i < n; i++) out.push([dels[i], inss[i]])
    for (const oi of dels.slice(n)) out.push([oi, null])
    for (const ei of inss.slice(n)) out.push([null, ei])
    dels = []; inss = []
  }
  for (const [oi, ei] of pairs) {
    if (oi !== null && ei !== null) { flush(); out.push([oi, ei]) }
    else if (oi !== null) dels.push(oi)
    else if (ei !== null) inss.push(ei)
  }
  flush()
  return out
}

// ─── 조각 빌더 ───────────────────────────────────────

const FRAG_OPEN = "<hp:tbl>"
const FRAG_CLOSE = "</hp:tbl>"

/** 새 칸의 줄마다 본뜰 견본 문단의 번호. 견본 문단을 그대로 쓰면(줄이 문단보다 많지 않으면) null */
function lineParagraphs(paras: ScanParagraph[], cell: InsertCell): number[] | null {
  const texts = paras.flatMap((p, k) => (normForMatch(shownText(p)) ? [k] : []))
  if (cell.like) return cell.like.map(k => texts[k])
  if (cell.lines.length <= paras.length) return null
  const last = texts.pop() ?? paras.length - 1
  return cell.lines.map((_, k) => (k < paras.length ? k : last))
}

/**
 * 템플릿 행 <hp:tr>을 복제해 셀 텍스트를 교체한 XML 조각을 만든다.
 * linesegarray는 제거(레이아웃 캐시 — 새 텍스트와 불일치), rowAddr는 최종 인덱스로.
 */
function buildRowFragment(
  xml: string, scanTable: ScanTable, template: number, cells: InsertCell[],
  finalRow: number, hasExplicitAddr: boolean, ctx: TablePatchCtx, shown: (c: number) => number, heightOf: (rows: number) => number,
): string | null {
  const rr = scanTable.rowRanges[template]
  if (unpairedMarks(xml.slice(rr.start, rr.end))) return null
  const tmpl = withoutObjects(withoutTracked(xml.slice(rr.start, rr.end)))
  if (tmpl === null) return null
  let wrapped = FRAG_OPEN + tmpl + FRAG_CLOSE
  const rowOf = (x: string) => scanSectionXml(x, 0).tables[0]?.rows[0]
  let row = rowOf(wrapped)
  if (!row || row.length !== cells.length) return null
  // 줄마다 문단이 하나씩 있게 견본 문단을 맞춘다. 뒤 칸부터 고쳐 앞 칸 좌표를 지킨다
  for (let i = cells.length - 1; i >= 0; i--) {
    const paras = row[i].paragraphs
    if (cells[i].lines.length > 0 && paras.length === 0) return null
    const order = lineParagraphs(paras, cells[i])
    if (!order) continue
    const ranges = paras.map(p => [p.start, findElementEnd(wrapped, p.start)] as const)
    if (ranges.some(([, end]) => end < 0)) return null
    wrapped = wrapped.slice(0, ranges[0][0]) + order.map(k => wrapped.slice(...ranges[k])).join("") + wrapped.slice(ranges[ranges.length - 1][1])
    noteHeads(ctx.skipped, cells[i], 1, 0, "", cells[i].lines.join(" "))
  }
  row = rowOf(wrapped)

  const splices: SpliceEdit[] = allLinesegRemovalSplices(wrapped)
  for (let i = 0; i < cells.length; i++) {
    const paras = row[i].paragraphs, { lines } = cells[i]
    for (let p = 0; p < paras.length; p++) {
      const sp = buildParagraphSplices(paras[p], lines[p] ?? "", wrapped)
      if (sp === null) return null
      splices.push(...sp)
    }
    if (hasExplicitAddr) {
      const sp = rowAddrRewrite(wrapped, row[i], finalRow)
      if (sp) splices.push(sp)
    }
    if (cells[i].rowSpan !== row[i].rowSpan) {
      const sps = rowSpanRewrite(wrapped, row[i], cells[i].rowSpan, heightOf(cells[i].rowSpan))
      if (!sps) return null
      splices.push(...sps)
    }
  }
  let patched = applySplices(wrapped, splices)
  // 칸 글의 첨자·강조 조각은 그 비트의 글자 모양 run 으로. 견본 행 run 에 평문으로 쓰면 "30m<sup>2</sup>" 가 "30m2" 가 됐다.
  // 뒤 칸부터 고쳐 앞 칸 좌표를 지킨다
  const book = ctx.charBook
  if (book && cells.some(c => c.styles)) {
    const prow = rowOf(patched)
    for (let i = cells.length - 1; prow && i >= 0; i--) {
      const { styles: st, lines } = cells[i]
      const paras = prow[i]?.paragraphs ?? []
      if (!st || lines.length > paras.length) continue
      for (let p = Math.min(paras.length, st.length) - 1; p >= 0; p--) {
        const s = st[p]
        if (!s) continue
        const r = styleParagraphRuns(patched, paras[p], lines[p], s.segs, s.flags, EMPH_SCRIPT | shown(i), book, textCharPrs(row[i].paragraphs[p], wrapped))
        if (r) patched = r.xml
        if (r ? r.missed : s.flags.some(Boolean)) ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_ROW_NOTE, after: summarize(lines[p]), partial: true })
      }
    }
  }
  return patched.slice(FRAG_OPEN.length, patched.length - FRAG_CLOSE.length)
}

const EMPHASIS_ROW_NOTE = "삽입 행 칸의 첨자·강조 서식을 글자 모양으로 만들지 못함: 글만 적용, 기준 행 글자 모양 유지"

/** 셀의 <hp:cellAddr> 태그에서 rowAddr 값만 교체하는 splice */
export function rowAddrRewrite(xml: string, cell: ScanCell, newRow: number): SpliceEdit | null {
  if (!cell.addrTagRange) return null
  const tag = xml.slice(cell.addrTagRange.start, cell.addrTagRange.end)
  const m = tag.match(/\browAddr\s*=\s*"(\d+)"/)
  if (!m || m.index === undefined) return null
  if (parseInt(m[1], 10) === newRow) return null
  const valStart = cell.addrTagRange.start + m.index + m[0].indexOf('"') + 1
  return { start: valStart, end: valStart + m[1].length, replacement: String(newRow) }
}

/** 칸의 <hp:cellSz> height 값과 그 자리 (cellAddr·cellSpan 바로 뒤) */
export function cellHeight(xml: string, cell: ScanCell): { value: number; at: number; len: number } | null {
  const from = (cell.spanTagRange ?? cell.addrTagRange)?.end
  const m = from === undefined ? null : /^(?:\s|<\/?(?:\w+:)?cell(?:Addr|Span)\b[^>]*>)*<(?:\w+:)?cellSz\b[^>]*?\bheight\s*=\s*"(\d+)"/.exec(xml.slice(from, from! + 400))
  return m && { value: +m[1], at: from! + m[0].length - 1 - m[1].length, len: m[1].length }
}

/** 칸의 rowSpan 과 높이를 고치는 splice. 합치기 표기(cellSpan)가 없으면 null */
export function rowSpanRewrite(xml: string, cell: ScanCell, rowSpan: number, height: number): SpliceEdit[] | null {
  const range = cell.spanTagRange, m = range && /\browSpan\s*=\s*"(\d+)"/.exec(xml.slice(range.start, range.end))
  if (!range || !m) return null
  const start = range.start + m.index + m[0].length - 1 - m[1].length, h = cellHeight(xml, cell)
  return [{ start, end: start + m[1].length, replacement: String(rowSpan) }, ...(h ? [{ start: h.at, end: h.at + h.len, replacement: String(Math.max(0, height)) }] : [])]
}

/** 행마다의 높이. 세로로 합친 칸은 여러 행의 높이라 뺀다 */
export const rowHeights = (xml: string, scanTable: ScanTable): number[] => scanTable.rowRanges.map((rr, r) => {
  const cells = scanTable.rows[r]
  return cells.every(c => c.rowSpan === 1) ? rowHeightOf(xml.slice(rr.start, rr.end)) : Math.max(0, ...cells.map(c => (c.rowSpan === 1 && cellHeight(xml, c)?.value) || 0))
})

/** tr 조각의 행 높이 — 셀 cellSz height의 최댓값 (없으면 0) */
function rowHeightOf(fragment: string): number {
  let max = 0
  for (const m of fragment.matchAll(/<(?:[A-Za-z0-9_]+:)?cellSz\b(?:"[^"]*"|'[^']*'|[^>"'])*>/g)) {
    const h = m[0].match(/\bheight\s*=\s*"(\d+)"/)
    if (h) max = Math.max(max, parseInt(h[1], 10))
  }
  return max
}

/**
 * 표 자체 <hp:sz>의 height를 delta만큼 조정하는 splice.
 * 첫 tr 앞 구간에서 첫 sz 태그를 찾는다 (스키마상 tbl 첫 자식). 못 찾으면 null.
 */
export function tableSzHeightSplice(
  xml: string, scanTable: ScanTable, tblOpenLen: number, delta: number,
): SpliceEdit | null {
  const from = scanTable.start + tblOpenLen
  const to = scanTable.rowRanges[0]?.start ?? from
  const slice = xml.slice(from, to)
  const szM = slice.match(/<(?:[A-Za-z0-9_]+:)?sz\b(?:"[^"]*"|'[^']*'|[^>"'])*>/)
  if (!szM || szM.index === undefined) return null
  const hM = szM[0].match(/\bheight\s*=\s*"(\d+)"/)
  if (!hM || hM.index === undefined) return null
  const oldH = parseInt(hM[1], 10)
  const newH = Math.max(0, oldH + delta)
  const valStart = from + szM.index + hM.index + hM[0].indexOf('"') + 1
  return { start: valStart, end: valStart + hM[1].length, replacement: String(newH) }
}

/** 칸 영역 목록(cellzoneList, 첫 행 바로 앞)의 행 번호를 새 행 순서에 맞춘다. 종전엔 그대로 두어 영역 테두리가 다른 행에 그려졌다 */
export function zoneSplice(xml: string, scanTable: ScanTable, rows: NewRow[]): SpliceEdit | null {
  const to = scanTable.rowRanges[0].start, head = xml.slice(scanTable.start, to)
  const at = head.lastIndexOf("<hp:cellzoneList")
  if (at < 0) return null
  const list = head.slice(at)
  const replacement = list.replace(/<hp:cellzone\b[^>]*?(?:\/>|>\s*<\/hp:cellzone>)/g, zone => {
    const row = (name: string) => Number(new RegExp(`\\b${name}="(\\d+)"`).exec(zone)?.[1])
    const moved = shiftZone(row("startRowAddr"), row("endRowAddr"), rows)
    return moved ? zone.replace(/\bstartRowAddr="\d+"/, `startRowAddr="${moved[0]}"`).replace(/\bendRowAddr="\d+"/, `endRowAddr="${moved[1]}"`) : ""
  }).replace(/<hp:cellzoneList>\s*<\/hp:cellzoneList>/, "")
  return replacement === list ? null : { start: scanTable.start + at, end: to, replacement }
}

// ─── 복제 행 테두리 ───────────────────────────────────

const TC_BF_RE = /<(\/?)hp:tbl\b|<hp:tc\b[^>]*?\bborderFillIDRef="(\d+)"/g

/** 행 XML 안 셀 여는 태그의 borderFillIDRef 값 위치 (행 시작 기준, 중첩표의 칸은 뺀다) */
export function cellBorderRefs(rowXml: string): Array<{ id: number; at: number; len: number }> {
  const out: Array<{ id: number; at: number; len: number }> = []
  let depth = 0
  for (const m of rowXml.matchAll(TC_BF_RE)) {
    if (m[2] === undefined) depth += m[1] ? -1 : 1
    else if (!depth) out.push({ id: +m[2], at: m.index! + m[0].length - m[2].length - 1, len: m[2].length })
  }
  return out
}

/**
 * 행 추가 복제 행 테두리 — 새 행은 안쪽 행이라 위·아래 변을 표 안쪽 가로선으로, 표 끝이 되면 아랫변만 원래 마지막 행 아랫변(바깥선)으로.
 * 머리 행 바로 아래 행을 복제하면 윗변 이중선(머리 구분선)이, 마지막 행을 복제하면 아랫변 굵은 바깥선이 행마다 그어졌다.
 * 안쪽 가로선은 셋째 행부터의 윗변 → 견본 행이 마지막 행이 아니면 그 아랫변 → 같은 칸 안쪽 세로선 순으로 찾는다
 */
export function rowBorders(xml: string, scanTable: ScanTable, borders: BorderVariants) {
  const rows = scanTable.rowRanges.map(rr => xml.slice(rr.start, rr.end))
  const refs = rows.map(cellBorderRefs)
  const last = rows.length - 1
  const inner = (template: number, ci: number): string | undefined => {
    const n = refs[template].length
    for (let r = 2; r < rows.length; r++) {
      const id = refs[r].length === n ? refs[r][ci].id : undefined
      const top = id !== undefined ? borders.sides(id)?.top : undefined
      if (top) return top
    }
    const own = borders.sides(refs[template][ci].id)
    if (!own) return undefined
    if (template < last) return own.bottom
    return n < 2 ? undefined : ci < n - 1 ? own.right : own.left
  }
  return {
    inserted(fragment: string, template: number, isLast: boolean): string {
      const tmpl = refs[template]
      const cells = cellBorderRefs(fragment)
      if (cells.length !== tmpl.length) return fragment
      let out = fragment
      for (let ci = cells.length - 1; ci >= 0; ci--) {
        const h = inner(template, ci)
        if (!h) continue
        const outer = isLast ? (refs[last].length === cells.length ? borders.sides(refs[last][ci].id)?.bottom : undefined) ?? h : h
        const id = borders.variant(cells[ci].id, { top: h, bottom: outer })
        out = out.slice(0, cells[ci].at) + id + out.slice(cells[ci].at + cells[ci].len)
      }
      return out
    },
    /** row 행 ci 칸(지금 정의 id)의 윗변·아랫변을 표 끝에 닿으면(true) 바깥선, 안쪽이 되면(false) 안쪽 선으로 바꾼 정의 */
    edged(id: number, row: number, ci: number, top?: boolean, bottom?: boolean): number {
      const line = (side: "top" | "bottom", edge: number, atEdge?: boolean): string | undefined => {
        if (!atEdge) return atEdge === undefined ? undefined : inner(row, ci)
        const from = refs[edge][refs[edge].length === refs[row].length ? ci : 0]
        return from && borders.sides(from.id)?.[side]
      }
      const t = line("top", 0, top), b = line("bottom", last, bottom)
      return borders.variant(id, { ...(t && { top: t }), ...(b && { bottom: b }) })
    },
    unlast(row: number): SpliceEdit[] {
      const base = scanTable.rowRanges[row].start
      return refs[row].flatMap((c, ci) => {
        const h = inner(row, ci)
        const id = h ? borders.variant(c.id, { bottom: h }) : c.id
        return id === c.id ? [] : [{ start: base + c.at, end: base + c.at + c.len, replacement: String(id) }]
      })
    },
  }
}
