/**
 * HWP 5.x 실제 페이지 경계 복원 (#66) — PARA_LINE_SEG(0x45) 조판 캐시로
 * 섹션 내 top-level 문단별 실제 페이지 배정을 계산한다.
 *
 * 알고리즘은 hwpx/page-boundary.ts와 동일한 신호 5종 (그쪽 헤더 주석 참조).
 * HWP5 매핑 (bench/corpus/pairs hwp↔hwpx 10쌍 전수 일치로 검증):
 *  - lineseg      → PARA_LINE_SEG 36바이트 엔트리 (v=+4 i32, h=+24 i32; 태그 +32의
 *                   bit0 "페이지 첫 줄"은 저장본에서 항상 0 — 못 씀)
 *  - pageBreak    → PARA_HEADER 데이터 offset 11(문단 나눔 종류)의 bit2(쪽 나누기)
 *  - top 문단     → PARA_HEADER level 0, 그 lineseg는 level 1
 *  - 표 셀        → CTRL_HEADER('tbl ') level 1 → LIST_HEADER level 2(셀 주소
 *                   col u16@8·row u16@10) → 셀 직접 문단은 같은 level 2, lineseg level 3
 *                   (중첩 표는 level 4/5라 자연 배제)
 */

import type { HwpRecord } from "./record.js"
import { TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_PARA_LINE_SEG, TAG_CTRL_HEADER, TAG_LIST_HEADER } from "./record.js"
import { normalizeCtrlId } from "./body-ctrl.js"
import { anchorLineSpills, applyLineMarks, bandBreaks, cacheMissesTable, endsPageAt, flowTableRows, grownTailSpills, deferTable, exceedsPaper, flowTop, followerNextPage, fullFloor, inGapAbove, mayCrossPage, paraFirstZero, markZeroShift, floatPastBody, movedWithLine, overlapFloor, pastBody, placeTable, stackFits, unsizedRowsMatter, zeroTextBreaks, resetRowPages, bodyHeight, type CellParaPage, type FlowTable, type TableSpot, type GapAbove } from "../hwp-table-page.js"
import { tooManyRows } from "../hwp-table-lines.js"
import { PageReflow, type ReflowSeg, type ReflowTable } from "../hwp-page-reflow.js"
import { objectHeight, overrunTop, staleTop } from "../hwp-stale-cache.js"
import { BlankTail, maxPage } from "../page-blank-tail.js"
import { CTRL_ID_COLD, CTRL_ID_GSO, CTRL_ID_SECD, CTRL_ID_TBL, OBJECT_CTRLS, storedTops } from "./page-stale.js"
import { coldColumns, placeZones } from "./page-zones.js"
import { endNotesPage, footNoteHeights, noteGaps } from "./page-end-notes.js"
import { ctrlCharPos, findCellEnd, findDirectTable, hwp5FlowTable, pageBottomReserve, plainAnchorTable, plainPara, recordText, tablePushesText } from "./page-flow-table.js"

/** 이 값 이상에서 시작하는 역행은 페이지 상단 리셋이 아니다 (신호 4 판별, HWPUNIT) */
const MIDPAGE_V = 2000

/** 섹션 페이지 감지 결과 */
export interface Hwp5SectionPageDetect {
  /** top-level 문단 순번(등장 순서) → 섹션 내 0-based 페이지 (문단 시작 위치 기준) */
  pageAtPara: number[]
  /** 쪽을 넘는 문단만: 레코드 범위와 새 쪽 첫 줄의 문단 WCHAR 위치 */
  splitParagraphs: Map<number, { start: number; end: number; breaks: Array<{ position: number; page: number }> }>
  /** 섹션이 차지하는 페이지 수 (≥1) */
  pages: number
  /** 조판 캐시 신뢰 가능 여부 — top-level 문단 전부가 LINE_SEG를 가질 때만 true */
  usable: boolean
  /** 내부 경계가 감지되지 않은 용지 초과 표의 첫 시작 쪽 (구역 내 0-based). 행 높이 근거가 없는 표만 */
  uncertainFrom?: number
  /** 조판 캐시가 본문 표 높이를 담지 않은 첫 쪽 (구역 내 0-based, #373, hwpx/page-boundary.ts 와 같은 판정) */
  cacheGapFrom?: number
  /** 칸 줄 정보 없는 글 칸의 저장 높이로만 행 쪽을 세어 쪽이 흔들릴 수 있는 표의 첫 쪽 (구역 내 0-based, #380, hwpx/page-boundary.ts 와 같은 판정) */
  unsizedFrom?: number
  /** 행 사이에서 쪽을 넘는 표(CTRL_HEADER 레코드 자리) → 행마다 구역 내 0-based 쪽 (#369) */
  rowPages: Map<number, number[]>
  /** 칸 나눔으로 칸 글이 다음 쪽까지 이어진 행이 있는 표 → 행마다 글이 끝나는 구역 내 0-based 쪽 (행별 쪽 범위, #373) */
  rowEnds: Map<number, number[]>
  /** 칸 문단이 여러 쪽에 놓인 칸(LIST_HEADER 레코드 자리) → 직접 문단마다 글·구역 내 0-based 쪽 (#373) */
  cellPages: Map<number, CellParaPage[]>
  /** 글자처럼 놓은 표(CTRL_HEADER 자리) 중 든 줄이 문단 시작 쪽보다 뒤 쪽인 표 → 구역 내 0-based 쪽 */
  ctrlPages: Map<number, number>
  /** reflowPages: 조판 캐시로 못 세어 줄 캐시를 다시 짠 사본에서 센 구역(page-reflow-fallback.ts) */
  reflowed?: true
}

/**
 * 지역 좌표 다단 구역의 단 수(아니면 0): 최상위 단 정의(CTRL_HEADER "cold")가 하나뿐인 다단 구역에서
 * 최상위 줄 horzpos 가 모두 첫 단 폭보다 작으면 되돌림마다 다음 단이다(hwpx/page-boundary.ts localColumns 와 같다)
 */
function localColumns(records: HwpRecord[], bodyW: number): number {
  const defs = records.filter(r => r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 8 && normalizeCtrlId(r.data.readUInt32LE(0)) === CTRL_ID_COLD)
  if (defs.length !== 1 || bodyW <= 0) return 0
  const { n, w } = coldColumns(defs[0].data, bodyW)
  if (n < 2) return 0
  for (const r of records) if (r.tagId === TAG_PARA_LINE_SEG && r.level === 1) for (let off = 0; off + 36 <= r.data.length; off += 36) if (r.data.readInt32LE(off + 24) >= w) return 0
  return n
}

/** 최상위 문단(PARA_HEADER 자리 i)의 첫 줄 vertpos */
function firstLineV(records: HwpRecord[], i: number): number | undefined {
  let k = i + 1
  while (k < records.length && records[k].level > 0 && !(records[k].tagId === TAG_PARA_LINE_SEG && records[k].level === 1)) k++
  return k < records.length && records[k].level === 1 && records[k].data.length >= 8 ? records[k].data.readInt32LE(4) : undefined
}

/** 칸 문단([pi+1, pe))의 PARA_TEXT 를 하나로 합쳐 돌려준다 */
function concatParaText(records: HwpRecord[], from: number, to: number, level: number): Buffer | undefined {
  const parts: Buffer[] = []
  for (let y = from; y < to; y++) if (records[y].level === level && records[y].tagId === TAG_PARA_TEXT) parts.push(records[y].data)
  return parts.length === 0 ? undefined : parts.length === 1 ? parts[0] : Buffer.concat(parts)
}

/** 표 컨트롤 범위의 내부 페이지 나눔 수: 칸마다 직접 문단 흐름 리셋을 세어 행 묶음별로 합산(bandBreaks) */
function tableIntraBreaks(records: HwpRecord[], start: number, end: number) {
  const ti = findDirectTable(records, start, end, 2)
  const tblData = ti >= 0 ? records[ti].data : undefined
  /** 쪽 경계에서 나누는 표인가. 표 레코드가 없으면 모른다 */
  const splittable = tblData !== undefined && tblData.length >= 4 ? (tblData.readUInt32LE(0) & 3) !== 0 : undefined
  const cells: Array<{ row: number; rowSpan: number; col: number; resets: number; zero: number }> = []
  /** 칸 안에서 쪽을 넘는 칸의 끝 쪽 칸 바닥(칸 위아래 여백 + 마지막 줄 바닥)이 본문에 들 때, 쪽마다 넘긴 줄 간격 합을 더한 값 중 큰 값과 그 칸의 원래 바닥 */
  let tail = 0, tailBase = 0
  const scanFrom = ti >= 0 ? ti + 1 : start
  for (let i = scanFrom; i < end; i++) {
    const lh = records[i]
    if (lh.tagId !== TAG_LIST_HEADER || lh.level !== 2 || lh.data.length < 12) continue
    const cellEnd = findCellEnd(records, i, end, 2)
    const cell = { row: lh.data.readUInt16LE(10), col: lh.data.readUInt16LE(8), rowSpan: lh.data.length >= 16 ? lh.data.readUInt16LE(14) : 1, resets: 0, zero: 0 }
    cells.push(cell)
    let prevV = Number.NEGATIVE_INFINITY, prevH = 0, prevSp = 0, carried = 0, bottom = 0
    const own = lh.data.length >= 8 && ((lh.data.readUInt32LE(4) >>> 16) & 1) === 1
    const mv = (o: number, t: number): number => {
      const v = lh.data.length >= o + 2 ? lh.data.readUInt16LE(o) : 0xffff
      return own && v < 0x8000 ? v : tblData && tblData.length >= t + 2 && tblData.readUInt16LE(t) < 0x8000 ? tblData.readUInt16LE(t) : 141
    }
    const margins = lh.data.length >= 32 ? mv(28, 14) + mv(30, 16) : 282
    for (let pi = i + 1; pi < cellEnd;) {
      if (records[pi].tagId !== TAG_PARA_HEADER || records[pi].level !== 2) { pi++; continue }
      let pe = pi + 1
      while (pe < cellEnd && records[pe].level > 2) pe++
      // 같은 vertpos 는 글이나 글자처럼 놓은 개체가 있는 문단의 첫 줄만 쪽 나눔으로 본다. 칸 첫 문단이 아닌 단 정의 문단(뒤따르는
      // CTRL_HEADER "cold")은 줄을 0 부터 다시 센다(hwpx/page-boundary.ts paraBacks)
      const pt = concatParaText(records, pi + 1, pe, 3)
      let same = pt ? recordText(pt).trim() !== "" : false, hasCold = false, obj = false
      const segRecs: Buffer[] = []
      for (let y = pi + 1; y < pe; y++) {
        const q = records[y]
        if (q.level !== 3) continue
        if (q.tagId === TAG_PARA_LINE_SEG) segRecs.push(q.data)
        else if (q.tagId === TAG_CTRL_HEADER && q.data.length >= 4) {
          const cid = normalizeCtrlId(q.data.readUInt32LE(0))
          if (cid === CTRL_ID_COLD && prevV > Number.NEGATIVE_INFINITY) hasCold = true
          else if (q.data.length >= 8 && OBJECT_CTRLS.has(cid) && (q.data.readUInt32LE(4) & 1) === 1) same = obj = true
        }
      }
      if (hasCold) same = false
      let segIdx = 0, firstBack = false
      for (const data of segRecs) {
        for (let off = 0; off + 36 <= data.length; off += 36) {
          const v = data.readInt32LE(off + 4), h = data.readInt32LE(off + 24), vs = data.readInt32LE(off + 8)
          // 자리를 차지한 앞 줄과 같은 vertpos 가 같거나 왼쪽에서 다시 와도 쪽 나눔(첫 줄만 앞 쪽에 남긴 칸, 또는 글자처럼 놓은 개체가 있는 문단의
          // 둘째 줄부터 vertpos=0 으로 넘어간 줄. 개체 없는 글 문단의 0, 0 줄은 zero 로 따로 센다: hwp-table-page.ts zeroTextBreaks.
          // 첫 줄이 이미 되돌아간 0 이면 둘째 0 은 같은 쪽 나눔이다)
          if (v < prevV || (same && (segIdx === 0 || (obj && v === 0)) && v === prevV && h <= prevH && bottom + prevSp > v && vs > 0)) {
            cell.resets++
            // 쪽 맨 위(0)로 되돌아간 줄만 넘긴 줄 간격을 더한다. 0 보다 아래로 되돌아간 줄은 캐시가 새 쪽 위 자리를 이미 담았다(rhwp issue9673
            // 법무부 보도자료 한컴 2020 PDF 3쪽: 300·500 으로 되돌아간 1×1 표가 3쪽에서 끝나고 빈 꼬리 조각이 없다)
            if (v <= 0) carried += prevSp
            if (segIdx === 0) firstBack = true
          }
          else if (same && segIdx > 0 && !firstBack && v === 0 && v === prevV && h <= prevH && bottom + prevSp > v && vs > 0) cell.zero++
          prevV = v
          prevH = h
          prevSp = data.readInt32LE(off + 20)
          bottom = v + vs
          segIdx++
        }
      }
      pi = pe
    }
    if (cell.resets && bottom + carried + margins > tail) { tail = bottom + carried + margins; tailBase = bottom + margins }
    i = cellEnd - 1
  }
  const withZero = cells.map(c => ({ ...c, resets: c.resets + c.zero }))
  return { breaks: bandBreaks(cells), zeroBreaks: bandBreaks(withZero), zeroRows: resetRowPages(withZero), splittable, tail, tailBase }
}

/**
 * 칸 안에서 쪽을 넘는(줄 vertpos 되돌림) 칸의 직접 문단마다 쪽과, 칸 문단 안 글자처럼 놓은 개체(표·그림·도형)의 쪽 (hwpx/page-boundary.ts cellParaPages 와 대칭).
 * 칸 글을 문단으로 풀 때(틀 표 풀기) 문단·글자처럼 놓은 개체가 놓인 쪽을 복원한다.
 */
function hwp5CellParaPages(
  records: HwpRecord[],
  start: number,
  end: number,
  base: number,
  out: Map<number, CellParaPage[]>,
  rowPages: Map<number, number[]>,
  ctrlPages: Map<number, number>,
  rowStart?: number[],
  textZero = false,
  pageEndRows?: number[],
): void {
  type InlineMark = { ctrlIdx: number; rows: number; reset: number }
  // 흘린 쪽 끝 행 칸만 볼 때(pageEndRows)는 되돌림을 행 흐름 없는 규칙으로 센다(hwpx/page-cells.ts cellParaPages 와 같다)
  const strictSame = !!rowStart && !pageEndRows, zeroToo = textZero && (!rowStart || !!pageEndRows)
  const cells: Array<{ lhIdx: number; row: number; span: number; paras: Array<{ text: string; resets: number; inlines: InlineMark[] }>; resets: number }> = []
  const ti = findDirectTable(records, start, end, 2)
  const scanFrom = ti >= 0 ? ti + 1 : start
  for (let i = scanFrom; i < end; i++) {
    const lh = records[i]
    if (lh.tagId !== TAG_LIST_HEADER || lh.level !== 2 || lh.data.length < 12) continue
    const row = lh.data.readUInt16LE(10)
    const span = lh.data.length >= 16 ? Math.max(1, lh.data.readUInt16LE(14)) : 1
    const cellEnd = findCellEnd(records, i, end, 2)
    let prevV = Number.NEGATIVE_INFINITY, prevH = 0, prevSp = 0, bottom = 0, resets = 0
    const paras: Array<{ text: string; resets: number; inlines: InlineMark[] }> = []
    for (let pi = i + 1; pi < cellEnd;) {
      if (records[pi].tagId !== TAG_PARA_HEADER || records[pi].level !== 2) { pi++; continue }
      let pe = pi + 1
      while (pe < cellEnd && records[pe].level > 2) pe++
      const paraTextBuf = concatParaText(records, pi + 1, pe, 3)
      const text = paraTextBuf ? recordText(paraTextBuf) : ""
      let hasInlineObj = false, hasCold = false, ctrlCount = 0
      const segRecs: Buffer[] = []
      const inlineObjs: Array<{ ctrlIdx: number; ord: number; rows: number }> = []
      for (let y = pi + 1; y < pe; y++) {
        const q = records[y]
        if (q.level !== 3) continue
        if (q.tagId === TAG_PARA_LINE_SEG) segRecs.push(q.data)
        else if (q.tagId === TAG_CTRL_HEADER && q.data.length >= 4) {
          const ord = ctrlCount++
          const cid = normalizeCtrlId(q.data.readUInt32LE(0))
          if (cid === CTRL_ID_COLD && prevV > Number.NEGATIVE_INFINITY) hasCold = true
          else if (q.data.length >= 8 && OBJECT_CTRLS.has(cid) && (q.data.readUInt32LE(4) & 1) === 1) {
            hasInlineObj = true
            let rows = 0, cells = 0
            if (cid === CTRL_ID_TBL) {
              let te = y + 1
              while (te < pe && records[te].level > 3) te++
              const nti = findDirectTable(records, y + 1, te, 4)
              if (nti >= 0 && records[nti].data.length >= 8) rows = Math.max(rows, records[nti].data.readUInt16LE(4))
              for (let z = nti >= 0 ? nti + 1 : y + 1; z < te; z++) {
                const tr = records[z]
                if (tr.level === 4 && tr.tagId === TAG_LIST_HEADER && tr.data.length >= 16) {
                  cells++
                  rows = Math.max(rows, tr.data.readUInt16LE(10) + Math.max(1, tr.data.readUInt16LE(14)))
                }
              }
            }
            if (cid === CTRL_ID_TBL || cid === CTRL_ID_GSO) inlineObjs.push({ ctrlIdx: y, ord, rows: tooManyRows(rows, cells) ? 0 : rows })
          }
        }
      }
      // 행 높이 흐름(rowStart)이 있으면 같은 vertpos 는 글자처럼 놓은 개체 문단만 본다(hwpx/page-boundary.ts paraBacks strict)
      const same = !hasCold && (strictSame ? hasInlineObj : text.trim() !== "" || hasInlineObj)
      let paraReset = resets, segIdx = 0
      const lineResets: Array<[number, number]> = []
      for (const data of segRecs) {
        for (let off = 0; off + 36 <= data.length; off += 36) {
          const tp = data.readUInt32LE(off)
          const v = data.readInt32LE(off + 4), h = data.readInt32LE(off + 24), vs = data.readInt32LE(off + 8)
          const back = v < prevV || (same && (segIdx === 0 || ((hasInlineObj || zeroToo) && v === 0)) && v === prevV && h <= prevH && bottom + prevSp > v && vs > 0)
          if (back) resets++
          if (segIdx === 0) paraReset = resets
          lineResets.push([tp, resets])
          prevV = v
          prevH = h
          prevSp = data.readInt32LE(off + 20)
          bottom = v + vs
          segIdx++
        }
      }
      const inlines: InlineMark[] = inlineObjs.map(({ ctrlIdx, ord, rows }) => {
        let r = paraReset
        if (paraTextBuf && lineResets.length) {
          const pos = ctrlCharPos(paraTextBuf, ord)
          if (pos >= 0) for (const [tp, lr] of lineResets) if (tp <= pos) r = lr
        }
        return { ctrlIdx, rows, reset: r }
      })
      paras.push({ text, resets: paraReset, inlines })
      pi = pe
    }
    cells.push({ lhIdx: i, row, span, paras, resets })
    i = cellEnd - 1
  }
  const rowMax = new Map<number, number>()
  for (const c of cells) if (c.span <= 1) rowMax.set(c.row, Math.max(rowMax.get(c.row) ?? 0, c.resets))
  for (const c of cells) {
    if (!c.resets || (rowStart && (c.span > 1 || c.resets < (rowMax.get(c.row) ?? 0)))) continue
    if (pageEndRows && !endsPageAt(rowStart, pageEndRows, c.row, c.resets)) continue
    // 위 행들의 칸 되돌림만큼은 내려간다(hwpx/page-boundary.ts cellParaPages 와 같다)
    let above = 0
    for (const [r, m] of rowMax) if (r < c.row) above += m
    const startPage = base + (pageEndRows ? rowStart![c.row] : Math.max(rowStart?.[c.row] ?? 0, above))
    out.set(c.lhIdx, c.paras.map(p => ({ text: p.text, page: startPage + p.resets })))
    for (const p of c.paras) for (const t of p.inlines) {
      const pg = startPage + t.reset
      if (t.rows > 0 && (!!rowStart || !rowPages.has(t.ctrlIdx))) rowPages.set(t.ctrlIdx, new Array<number>(t.rows).fill(pg))
      if (pg > base) ctrlPages.set(t.ctrlIdx, pg)
    }
  }
}

/**
 * 렌더러가 찍지 않는 빈 구역인가(hwpx/page-dom.ts blankSection 과 같은 판정): 문단 글이 공백뿐이고 컨트롤은 구역·단 정의뿐, 목록(바탕쪽·머리말 등) 없음.
 * 렌더러의 판정(글·개체 없는 문단만, 바탕쪽 없음)보다 좁게 본다
 */
export function blankHwp5Section(records: HwpRecord[]): boolean {
  return records.every(r => r.tagId === TAG_PARA_TEXT ? recordText(r.data).trim() === ""
    : r.tagId === TAG_CTRL_HEADER ? r.data.length >= 4 && [CTRL_ID_SECD, CTRL_ID_COLD].includes(normalizeCtrlId(r.data.readUInt32LE(0)))
      : r.tagId !== TAG_LIST_HEADER)
}

/**
 * 섹션 레코드에서 top-level 문단별 페이지 배정을 계산한다.
 * 반환 pageAtPara의 인덱스는 parseParagraphList가 만나는 top-level 문단 순서와 같다.
 */
export function detectHwp5SectionPages(records: HwpRecord[], charSize?: (id: number) => number | undefined, numberPara?: (shapeId: number) => boolean, spanCap = false, spaceBefore?: (shapeId: number) => number): Hwp5SectionPageDetect {
  // 조판 캐시가 표 높이를 담지 않은 구간이 보이면 그 표의 문단부터 다음 쪽 나누기까지 다시 흘려 다시 센다(구간마다 한 번)
  const from = new Set<number>()
  let d = detectPass(records, from, charSize, numberPara, spanCap, spaceBefore)
  while (d.gapHost !== undefined && !from.has(d.gapHost) && from.size < 16) {
    from.add(d.gapHost)
    d = detectPass(records, from, charSize, numberPara, spanCap, spaceBefore)
  }
  return d
}

/** 구역 용지(PAGE_DEF)와 본문 높이·아래 여백(꼬리말 포함)·본문 폭 */
function pageGeom(records: HwpRecord[]): { paper: Buffer | undefined; body: number; slack: number; bodyW: number; sheet: { paper: number; body: number } } {
  const paper = records.find(r => r.tagId === 0x49 && r.level === 2 && r.data.length >= 40)?.data // PAGE_DEF
  // PAGE_DEF: width u32@0 height@4 left@8 right@12 top@16 bottom@20 header@24 footer@28 gutter@32 attr@36(bit0 가로, bit1-2 제책 2=위로 넘기기)
  const pd = (o: number): number => paper ? paper.readUInt32LE(o) : 0
  const landscape = paper ? (pd(36) & 1) === 1 : false, gutterTB = paper ? ((pd(36) >>> 1) & 3) === 2 : false
  const body = paper ? bodyHeight({ width: pd(0), height: pd(4), landscape, top: pd(16), bottom: pd(20), header: pd(24), footer: pd(28), gutterTop: gutterTB ? pd(32) : 0 }) : 0
  return { paper, body, sheet: { paper: landscape ? pd(0) : pd(4), body }, slack: pd(20) + pd(28), bodyW: (landscape ? pd(4) : pd(0)) - pd(8) - pd(12) - (gutterTB ? 0 : pd(32)) }
}

/** 흐름 표와 그 칸 안 중첩 표에 FlowTable.spanCap 을 단다(옛 HWP 형식 저장본) */
function capSpans(ft: FlowTable): void {
  ft.spanCap = true
  for (const c of ft.cells) for (const p of c.paras) for (const n of p.nest ?? []) capSpans(n)
}

function detectPass(source: HwpRecord[], reflowFrom: Set<number>, charSize?: (id: number) => number | undefined, numberPara?: (shapeId: number) => boolean, spanCap = false, spaceBefore?: (shapeId: number) => number): Hwp5SectionPageDetect & { gapHost?: number } {
  const { paper, body, slack, bodyW, sheet } = pageGeom(source)
  const zones = placeZones(source, body, bodyW), records = zones?.records ?? source
  /** 본문 흐름 표(spanCap 이면 capSpans) */
  const flowTable = (k: number, ce: number): ReturnType<typeof hwp5FlowTable> => {
    const ft = hwp5FlowTable(records, k, ce, 0, charSize, numberPara)
    if (ft && spanCap) capSpans(ft)
    return ft
  }
  const pageAtPara: number[] = []
  /** 최상위 문단마다 끝난 쪽 */
  const endPages: number[] = []
  const splitParagraphs: Hwp5SectionPageDetect["splitParagraphs"] = new Map()
  // 단 정의(CTRL_HEADER "cold", 속성 u16@4 bit 2~9 단 수)가 둘 이상이면 다단 구역 (render/hwp5-scene.ts 와 같은 해석)
  let multiCol = records.some(r => r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 6
    && normalizeCtrlId(r.data.readUInt32LE(0)) === CTRL_ID_COLD && ((r.data.readUInt16LE(4) >>> 2) & 0xff) > 1)
  const rowPages = new Map<number, number[]>(), rowEnds = new Map<number, number[]>(), cellPages = new Map<number, CellParaPage[]>()
  const ctrlPages = new Map<number, number>()
  /** 지역 좌표 다단 구역은 단을 쪽처럼 센다(hwpx/page-boundary.ts 와 같다) */
  const localCols = localColumns(records, bodyW)
  /** 행으로 흘린 표가 끝나는 쪽·그 쪽 표 바닥. 다음 문단의 쪽을 정한다 */
  let pending: { end: number; y: number; synthetic: boolean; carry: number; movedFrom?: number; deferred?: boolean; onlyAbove?: boolean } | undefined
  /** 글 미는 표의 쪽·위·바닥과 앵커 문단 (캐시가 표 높이를 담지 않았나 판정, hwpx/page-boundary.ts 와 같다) */
  let fitBottom: TableSpot | undefined
  /** 마지막 글 미는 표가 끝나는 쪽·바닥 (뒤 문단 표의 자리 판정, flowTop floor) */
  let tableFloor: { page: number; y: number } | undefined
  /** 줄이 되감기지 않고 본문 높이를 넘은 자리(쪽 위). 한컴 캐시는 쪽마다 세로 위치를 되감는다(pastBody) */
  let pageTopV = 0
  let gapHost: number | undefined, cacheGapFrom: number | undefined
  /** 쪽을 넘긴 앞 표 위 빈자리(hwpx/page-boundary.ts 와 같다) */
  let gapAbove: GapAbove | undefined
  /** 다시 흘리는 구간 (reflowFrom 문단부터 다음 쪽 나누기 앞까지) */
  let rf: PageReflow | undefined
  /** 뒤 글을 밀지 않는 표가 끝나는 쪽. 쪽 수만 늘린다 */
  let floatEnd = 0
  /** 통째 다음 쪽으로 미룬 표가 차지한 쪽 수(hwpx/page-boundary.ts 와 같다) */
  let deferPages = 0
  const blankTail = new BlankTail(body)
  /** 앞 문단 마지막 줄 끝(vertpos + 줄 높이 + 간격)과 그 쪽 */
  let lastEnd = 0, lastPage = -1
  /** 마지막 글 있는 문단의 마지막 줄 바닥과 그 쪽 */
  let textLine: { page: number; y: number } | undefined
  let uncertainFrom: number | undefined, unsizedFrom: number | undefined
  let cur = 0
  let prevV = Number.NEGATIVE_INFINITY
  let prevH = Number.NEGATIVE_INFINITY
  let prevSegEnd = 0
  /** 앞 줄이 글자처럼 놓은 개체가 든 문단의 줄인가 */
  let prevObjLine = false
  /** 앞 쪽 글 없는 문단의 위아래 배치 개체가 앵커 줄 아래 본문에 들지 않았다: 그 개체 CTRL_HEADER 자리·앵커 쪽·개체 높이(floatSpill) */
  let floatSpill: { k: number; page: number; need: number } | undefined
  /** 구역 첫 쪽에 아직 빈 문단(글·개체 없음)만 있다. leadWide: 그 빈 문단 줄이 본문 폭보다 넓게 저장됐다 (hwpx/page-boundary.ts 와 같다) */
  let leadBlank = true, leadWide = false
  let first = true
  let suppressMidReset = false
  let parasWithSegs = 0
  /** 구역에 줄 캐시가 하나라도 있나(없으면 캐시 없는 문서: 빈 문단 줄을 채우지 않는다) */
  const anySegs = records.some(r => r.tagId === TAG_PARA_LINE_SEG && r.level === 1)
  /**
   * 줄 캐시 없는 빈 문단(PARA_HEADER 자리): 앞 문단 끝에 채운 줄 하나로 읽는다(hwpx/page-dom.ts fillMissingSegs 와 같다). 글자처럼 놓은 개체가
   * 있으면 줄 높이는 가장 큰 개체 높이(바깥 위아래 여백 포함), 없으면 0. 캐시 없는 문단에 글이 하나라도 있으면 채우지 않는다
   * (rhwp issue10289 할부 공시 한컴 PDF 17쪽: 둘째 구역 282 문단 중 그림 문단 하나만, issue9574 보도자료 한컴 PDF 4쪽: 첫 표 문단과 공백 표 문단만
   * 캐시가 없어 섹션 근사였다)
   */
  const fillAt = new Set<number>()
  if (anySegs) {
    for (let i = 0; i < records.length; i++) {
      if (records[i].tagId !== TAG_PARA_HEADER || records[i].level !== 0) continue
      let j = i + 1, segs = false
      for (; j < records.length && records[j].level > 0; j++) if (records[j].tagId === TAG_PARA_LINE_SEG && records[j].level === 1) segs = true
      if (segs) continue
      const t = concatParaText(records, i + 1, j, 1)
      // 개체가 있는데 글자처럼 놓은 개체 높이를 모르면(떠 있는 개체만) 줄 자리를 모른다: 채우지 않는다(hwpx/page-dom.ts 와 같다)
      let anyObj = false, tacH = 0
      for (let k = i + 1; k < j; k++) {
        const c = records[k].data
        if (records[k].tagId !== TAG_CTRL_HEADER || records[k].level !== 1 || c.length < 24 || !OBJECT_CTRLS.has(normalizeCtrlId(c.readUInt32LE(0)))) continue
        anyObj = true
        if ((c.readUInt32LE(4) & 1) === 1) tacH = Math.max(tacH, c.readUInt32LE(20))
      }
      if ((t && recordText(t).trim() !== "") || (anyObj && tacH <= 0)) { fillAt.clear(); break }
      fillAt.add(i)
    }
  }
  /** 바로 앞 문단이 표 하나뿐인 빈 한 줄 문단이면 그 표 바닥과 쪽(hwpx/page-boundary.ts 와 같다) */
  let lastStay: { page: number; y: number } | undefined, prevStay: typeof lastStay

  let i = 0
  while (i < records.length) {
    const rec = records[i]
    if (rec.tagId !== TAG_PARA_HEADER || rec.level !== 0) {
      i++
      continue
    }
    let j = i + 1
    while (j < records.length && records[j].level > 0) j++
    prevStay = lastStay; lastStay = undefined

    // 문단 나눔 종류(offset 11): bit0 구역, bit1 다단, bit2 쪽, bit3 단
    const divideSort = rec.data.length >= 12 ? rec.data.readUInt8(11) : 0
    const explicit = (divideSort & 0x04) !== 0
    const ord = pageAtPara.length
    if (zones) multiCol = zones.cols[ord] > 1
    if (rf && explicit && !first) {
      // 다시 흘린 구간은 다음 쪽 나누기에서 끝난다: 새 쪽부터 캐시 좌표로 센다
      cur = rf.page
      floatEnd = Math.max(floatEnd, rf.floatEnd)
      if (rf.unmeasuredFrom !== undefined) cacheGapFrom ??= rf.unmeasuredFrom
      rf = undefined
      pending = fitBottom = undefined
    }
    let brokeByExplicit = false
    if (explicit && !first) {
      cur = localCols ? (Math.floor(cur / localCols) + 1) * localCols : cur + 1
      cur += deferPages
      deferPages = 0
      brokeByExplicit = true
      suppressMidReset = false
    }

    let paraFirst = true
    let startPage = cur
    let hadSegs = false
    let intraAdd = 0, lineShift = 0
    let breaks: Array<{ position: number; page: number }> | undefined
    let unresolved = false
    let firstV = 0, segEnd = Number.NaN
    /** 문단의 top-level 표: CTRL_HEADER 자리·끝·칸 안 되돌림·나눔 여부 */
    const tables: Array<[number, number, number, boolean, number, number, number, { start: number[]; end: number[] }]> = []
    /** 문단의 글자처럼 놓은 개체(표·그림·도형) CTRL_HEADER 자리 */
    const inlineCtrls: number[] = []
    const segList: ReflowSeg[] = []
    /** 줄마다 [글자 자리(textpos), 쪽], 컨트롤 레코드 자리 → 문단 안 몇째 컨트롤, 문단 글 (글자처럼 놓은 개체의 줄 쪽) */
    const linePos: Array<[number, number]> = [], ctrlOrd = new Map<number, number>()
    const paraText = concatParaText(records, i + 1, j, 1)
    const hasText = paraText ? recordText(paraText).trim() !== "" : false
    // 글자처럼 놓은 개체(표·그리기 개체·수식·OLE)가 있는 문단만 둘째 줄부터의 vertpos=0 되돌림을 쪽 나눔으로 본다(hwpx/page-boundary.ts 와 같다)
    let inlineObj = false, anyObj = false
    for (let k = i + 1; k < j && !inlineObj; k++) {
      const r = records[k]
      if (r.tagId !== TAG_CTRL_HEADER || r.level !== 1 || r.data.length < 8 || !OBJECT_CTRLS.has(normalizeCtrlId(r.data.readUInt32LE(0)))) continue
      anyObj = true
      inlineObj = (r.data.readUInt32LE(4) & 1) === 1
    }
    // 떠 있는 개체(글자처럼 놓지 않은 표·그림 등)가 있는 문단
    let floatObj = false
    for (let k = i + 1; k < j && !floatObj; k++) {
      const r = records[k]
      floatObj = r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 8 && OBJECT_CTRLS.has(normalizeCtrlId(r.data.readUInt32LE(0))) && (r.data.readUInt32LE(4) & 1) === 0
    }
    // 문단 기준·위 정렬·쪽 영역 안·위아래 배치 그림·도형(floatPastBody)과 뒤 문단 첫 줄 자리
    const overObjs: Array<{ vertOffset: number; height: number; outTop: number; outBottom: number }> = []
    /** 같은 배치의 개체(캡션 있는 개체도)와 CTRL_HEADER 자리 (floatSpill) */
    const spillObjs: Array<{ k: number; vertOffset: number; height: number; outTop: number; outBottom: number }> = []
    let nextFirstV: number | undefined
    if (!hasText && body > 0) {
      for (let k = i + 1; k < j; k++) {
        const r = records[k]
        if (r.tagId !== TAG_CTRL_HEADER || r.level !== 1 || r.data.length < 36 || normalizeCtrlId(r.data.readUInt32LE(0)) !== CTRL_ID_GSO) continue
        const a = r.data.readUInt32LE(4)
        if ((a & 1) !== 0 || ((a >>> 3) & 3) !== 2 || ((a >>> 5) & 7) !== 0 || (a & 0x2000) === 0 || ((a >>> 21) & 7) !== 1) continue
        const o = { vertOffset: r.data.readInt32LE(8), height: r.data.readUInt32LE(20), outTop: r.data.readInt16LE(32), outBottom: r.data.readInt16LE(34) }
        spillObjs.push({ k, ...o })
        // 캡션 있는 개체(바로 아래 수준 LIST_HEADER)는 뺀다(page-flow-table.ts 칸 개체와 같다)
        if (records[k + 1]?.tagId !== TAG_LIST_HEADER) overObjs.push(o)
      }
      if (overObjs.length) {
        nextFirstV = firstLineV(records, j)
      }
    }
    /** 글도 개체도 없는 빈 문단: 쪽 아래 절반에서 줄 하나 폭도 안 되게 되돌아가면 새 쪽이 아니다(hwpx/page-boundary.ts 와 같다) */
    const blankPara = !hasText && !anyObj
    // 쪽을 넘긴 앞 표 위 빈자리에 드는 글 문단은 앵커 쪽(hwpx/page-boundary.ts 와 같다)
    if (gapAbove) {
      const lines = records.slice(i + 1, j).filter(r => r.tagId === TAG_PARA_LINE_SEG && r.level === 1 && r.data.length >= 36).map(r => r.data)
      const z = lines[lines.length - 1], at = z ? z.length - z.length % 36 - 36 : 0
      if (z && !rf && !explicit && !multiCol && !anyObj
        && inGapAbove(gapAbove, lines[0].readInt32LE(4), z.readInt32LE(at + 4) + z.readInt32LE(at + 8), prevSegEnd, rec.data.length >= 10 ? spaceBefore?.(rec.data.readUInt16LE(8)) : undefined)) {
        parasWithSegs++
        pageAtPara.push(gapAbove.page)
        endPages.push(gapAbove.page)
        prevV = z.readInt32LE(at + 4)
        prevH = z.readInt32LE(at + 24)
        prevSegEnd = prevV + z.readInt32LE(at + 8) + z.readInt32LE(at + 20)
        prevObjLine = false
        i = j
        continue
      }
      gapAbove = undefined
    }
    // 구역 첫 쪽에 본문 폭보다 넓게 저장된 빈 문단만 있고 이 문단 첫 줄이 앞 줄과 같은 자리에 저장됐는데 앞 줄 끝에 이어 그 아래 들면 쪽 나눔이
    // 아니다(hwpx/page-boundary.ts 와 같다). 빈 문단은 글도 구역·단 정의 밖의 컨트롤도 없는 문단이다
    const lead = leadBlank && leadWide && cur === 0 && !explicit && !multiCol
    /** 글도 구역·단 정의 밖의 컨트롤도 없다. bigPic: 본문보다 큰 글자처럼 놓은 그림이 있다 (blankTail) */
    const bare = !hasText && !records.slice(i + 1, j).some(r => r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 4 && ![CTRL_ID_COLD, CTRL_ID_SECD].includes(normalizeCtrlId(r.data.readUInt32LE(0))))
    const bigPic = inlineObj && records.slice(i + 1, j).some(r => r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 24 && normalizeCtrlId(r.data.readUInt32LE(0)) === CTRL_ID_GSO
      && (r.data.readUInt32LE(4) & 1) === 1 && objectHeight(r.data.readUInt32LE(20), (r.data.readUInt32LE(4) >>> 18) & 3, sheet) > body)
    if (!bare) leadBlank = false
    else for (const r of records.slice(i + 1, j)) if (r.tagId === TAG_PARA_LINE_SEG && r.level === 1) for (let off = 0; off + 36 <= r.data.length; off += 36) if (r.data.readInt32LE(off + 24) + r.data.readInt32LE(off + 28) > bodyW + 500) leadWide = true
    // 글자처럼 놓은 개체만 든 한 줄 문단이 아래 여백까지도 넘치나, 뒤 문단이 되돌아가 저장됐나(hwpx/page-boundary.ts overflow·overflowAhead 와 같다)
    let overflow = false, overflowAhead = false
    if (inlineObj && !floatObj && body > 0) {
      const seg = records.slice(i + 1, j).filter(r => r.tagId === TAG_PARA_LINE_SEG && r.level === 1)
      const v0 = seg.length === 1 && seg[0].data.length === 36 ? seg[0].data.readInt32LE(4) : 0, vs0 = seg.length === 1 ? seg[0].data.readInt32LE(8) : 0
      overflow = v0 > 0 && v0 + vs0 > body + slack && vs0 <= body + slack
      if (overflow && j < records.length) {
        const next = records[j]
        const nextExplicit = next.data.length >= 12 && (next.data.readUInt8(11) & 0x04) !== 0
        const nv = firstLineV(records, j) ?? -1
        overflowAhead = nv >= vs0 && nv < v0 && !nextExplicit
      }
    }
    // 줄 캐시 없는 빈 문단은 앞 줄 끝(본문에 안 들면 다음 쪽 맨 위)에 채운 줄로 읽는다(fillAt). 자리 i 의 문단 머리 대신 읽는다
    let fill: HwpRecord | undefined
    if (fillAt.has(i)) {
      let h = 0
      for (let k = i + 1; k < j; k++) {
        const c = records[k].data
        if (records[k].tagId === TAG_CTRL_HEADER && records[k].level === 1 && c.length >= 36 && OBJECT_CTRLS.has(normalizeCtrlId(c.readUInt32LE(0))) && (c.readUInt32LE(4) & 1) === 1)
          h = Math.max(h, c.readUInt32LE(20) + c.readInt16LE(32) + c.readInt16LE(34))
      }
      const explicit = records[i].data.length >= 12 && (records[i].data.readUInt8(11) & 0x04) !== 0
      const data = Buffer.alloc(36)
      data.writeInt32LE(explicit || (prevSegEnd > 0 && prevSegEnd + h > body) ? 0 : prevSegEnd, 4)
      data.writeInt32LE(h, 8)
      data.writeInt32LE(h, 12)
      fill = { tagId: TAG_PARA_LINE_SEG, level: 1, size: 36, data }
    }
    // 구역 끝 문단이 쪽 아래에 붙인 위아래 배치 개체를 품으면 앞 줄 끝에 이은 줄이 개체 위에 드는지 본다(hwpx/page-boundary.ts kept 와 같다)
    const reserve = j >= records.length && prevSegEnd > 0 && body > 0 && !explicit && !multiCol && !pending ? pageBottomReserve(records, i, j) : 0
    const lone = reserve > 0 ? records.slice(i + 1, j).filter(r => r.tagId === TAG_PARA_LINE_SEG && r.level === 1) : []
    const kept = lone.length === 1 && lone[0].data.length === 36
      && prevSegEnd + ((rec.data.length >= 10 ? spaceBefore?.(rec.data.readUInt16LE(8)) : undefined) ?? 0) + lone[0].data.readInt32LE(8) + lone[0].data.readInt32LE(20) <= body - reserve
    for (let k = fill ? i : i + 1; k < j; k++) {
      const r = k === i ? fill! : records[k]
      if (r.tagId === TAG_CTRL_HEADER && r.level === 1) {
        ctrlOrd.set(k, ctrlOrd.size)
        if (r.data.length >= 8) {
          const cid = normalizeCtrlId(r.data.readUInt32LE(0))
          if ((cid === CTRL_ID_TBL || cid === CTRL_ID_GSO) && (r.data.readUInt32LE(4) & 1) === 1) inlineCtrls.push(k)
        }
      }
      if (r.tagId === TAG_PARA_LINE_SEG && r.level === 1) {
        hadSegs = true
        for (let off = 0; off + 36 <= r.data.length; off += 36) {
          const v = r.data.readInt32LE(off + 4)
          const h = r.data.readInt32LE(off + 24)
          const vs = r.data.readInt32LE(off + 8)
          const sp = r.data.readInt32LE(off + 20)
          segEnd = v + vs + sp
          segList.push({ v, vs, sp })
          if (rf) {
            if (paraFirst) firstV = v
            paraFirst = false
            prevV = v
            prevH = h
            prevSegEnd = segEnd
            prevObjLine = inlineObj
            continue
          }
          // 다단에서 되돌아간 줄이 앞 줄보다 오른쪽이면 옆 단이다(hwpx/page-boundary.ts 와 같다). 단마다 가로 0 부터 저장된 구역(localCols)은 가로 자리로 단을
          // 가릴 수 없고, cur 가 단 번호라 들여 쓴 첫 줄이어도 다음 단으로 넘긴다
          // 쪽 아래 절반의 같은 vertpos 는 새 쪽이 아니다(hwpx/page-boundary.ts 와 같은 규칙). 문단 첫 줄은 앞 줄이 자리를 차지했을 때만 본다(같은 규칙)
          // 단 영역에서 다음 단으로 넘어간 줄(placeZones)은 쪽 나눔이 아니다
          const brk = !kept && !zones?.turns.get(k)?.has(off) && !(multiCol && !localCols && v < prevV && h > prevH) && !(paraFirst && lead && v === prevV && body > 0 && prevSegEnd + vs <= body) && ((v < prevV && !(paraFirst && blankPara && body > 0 && v >= body / 2 && prevV - v < MIDPAGE_V)) || (v === prevV && h <= prevH && (paraFirst ? !(body > 0 && v >= body / 2) && prevSegEnd > v : inlineObj && v === 0 && prevSegEnd > 0 && vs > 0))
            // 글자처럼 놓은 개체만 든 한 줄 문단이 아래 여백까지도 넘치면 다음 쪽 맨 위(hwpx/page-boundary.ts 와 같다)
            || (paraFirst && overflow && !overflowAhead && v >= prevV)
            // 앞 개체 줄과 절반 넘게 겹쳐 저장된 개체 줄은 다음 쪽(hwpx/page-boundary.ts 와 같다)
            || (paraFirst && inlineObj && prevObjLine && prevSegEnd - v > Math.max(1000, vs / 2)
              && !(body > 0 && prevSegEnd + vs <= body && ((off + 40 < r.data.length ? r.data.readInt32LE(off + 40) : firstLineV(records, j)) ?? 0) < v + vs))
            // 글도 개체도 없는 문단 첫 줄이 앞 개체 줄 위 절반에 저장됐으면 다음 쪽(hwpx/page-boundary.ts 와 같다. rhwp issue10455 천안 폐기물 계획
            // 한컴 2020 PDF 149쪽: 0 의 높이 63637 간지 표 줄 뒤 400 빈 문단부터 빈 쪽)
            || (paraFirst && blankPara && prevObjLine && v > prevV && prevSegEnd - v > Math.max(1000, (prevSegEnd - prevV) / 2))
            // 글 문단도 쪽 위쪽에서 앞 개체 줄 끝보다 위에 저장됐고 앞 줄 끝에 이으면 본문을 넘으면 다음 쪽(hwpx/page-boundary.ts, 렌더 svg-section 과
            // 같다. rhwp issue8483 research-536 한컴 2024 PDF 34·35쪽: 0 의 높이 64872 표 줄 뒤 1430 의 "(3) 연매출액" 이 35쪽. issue9833 농업 직업교육
            // 보고서 한컴 PDF 56·57쪽: 0 의 높이 55741 표 줄 뒤 500 의 글 문단이 57쪽)
            || (paraFirst && !blankPara && !multiCol && prevObjLine && v > prevV && v < prevSegEnd - 100 && prevSegEnd + vs > body && body > 0 && v < body / 2))
          // 되감김 없이 쪽 위에서 본문 높이를 넘는 줄은 다음 쪽(pastBody, hwpx/page-boundary.ts 와 같다)
          // 글 없는 문단의 위아래 배치 개체가 본문 아래 끝을 넘으면 개체는 다음 쪽(floatPastBody)
          const past = !brk && ((!blankPara && (r.data.readUInt32LE(off + 32) & 0x80000000) !== 0 && pastBody(v, vs, prevV, pageTopV, body)) || (paraFirst && !hasText && overObjs.length > 0 && floatPastBody(v, overObjs, body, nextFirstV, prevSegEnd)))
          if (brk) pageTopV = 0
          else if (past) pageTopV = v
          if (past) { cur += 1; if (!paraFirst) (breaks ??= []).push({ position: r.data.readUInt32LE(off), page: cur }) }
          if (paraFirst) firstV = v
          if (paraFirst && pending && pending.movedFrom !== undefined && v > pending.movedFrom && !brokeByExplicit && !hasText) {
            // 통째 다음 쪽으로 간 표 뒤 앵커 쪽 바닥의 빈 문단(hwpx/page-boundary.ts 와 같다)
            pending.deferred = true
          } else if (paraFirst && pending && !(pending.onlyAbove && (brk || brokeByExplicit))) {
            // 신호 5 뒤 첫 문단: hwpx/page-boundary.ts 와 같은 규칙
            const lowFar = floatObj && v < pending.y - 2000 - pending.carry
            const after = pending.onlyAbove ? lowFar
              : pending.synthetic ? brokeByExplicit : (v < pending.y - 100 - pending.carry && (v < body / 2 || lowFar)
                && !(v >= 2000 && pending.carry === 0 && pending.y - v <= 3000 && !inlineObj && !floatObj)) || brokeByExplicit
            // onlyAbove 는 다음 쪽일 때만 쪽을 옮긴다(칸 되돌림으로 센 표의 끝 쪽은 cur 가 이미 셌다)
            if (pending.onlyAbove) { if (after) cur = Math.max(cur, pending.end + 1) }
            else if (pending.deferred && !brokeByExplicit && Math.abs(v - pending.y) > 300) cur = Math.max(cur, pending.end) + (brk ? 1 : 0)
            else cur = Math.max(cur, pending.end + (after ? 1 : 0))
            pending = undefined
          } else if (brk && !(paraFirst && brokeByExplicit)) {
            // 칸 되돌림으로 센 표(onlyAbove)의 끝 쪽 꼬리 바로 아래(100 안)에서 다시 시작한 줄도 같은 쪽(hwpx/page-boundary.ts 와 같다)
            if (paraFirst && suppressMidReset && (v >= MIDPAGE_V || (pending?.onlyAbove && pending.end === cur && v >= pending.y - 100))) {
              // 신호 4: 분할 표 꼬리 아래 재개 — 같은 경계
            } else {
              cur += 1 + deferPages
              deferPages = 0
              if (!paraFirst) (breaks ??= []).push({ position: r.data.readUInt32LE(off), page: cur })
            }
          }
          if (paraFirst) {
            if (pending?.onlyAbove) pending = undefined
            suppressMidReset = false
            startPage = cur
            if (!brk && !brokeByExplicit && cacheMissesTable(fitBottom, cur, v)) gapHost ??= fitBottom!.host
            fitBottom = undefined
          }
          // 앞 쪽에서 본문에 들지 않은 위아래 배치 개체는 새 쪽 첫 줄이 그 개체 높이 아래에 저장됐으면 그 쪽 맨 위에 그려졌다: 개체 블록을 그 쪽에.
          // 앞 쪽 뒤 문단은 개체 자리를 비우지 않고 앵커 줄 바로 아래에 이어 적혔다(rhwp issue9698 top_caption_picture_next_page 한컴 2020 PDF 4쪽:
          // 3쪽 43560 줄의 높이 25380 캡션 그림은 4쪽 맨 위, 4쪽 첫 줄 27330. rhwp 143E433F 한컴 PDF 1쪽: 본문을 넘는 그림이 뒤 문단과 같은 쪽이면
          // 다음 쪽 첫 줄은 밀리지 않는다). 새 쪽 첫 줄 문단이 제 개체를 가졌으면 그 줄은 제 개체에 밀린 것일 수 있어 보지 않는다(rhwp issue10447
          // 동해 표기 보고서 한컴 2020 PDF 75·76쪽: 쪽마다 문단 하나에 큰 고지도 그림 하나)
          if (floatSpill && cur > floatSpill.page) {
            if (cur === floatSpill.page + 1 && v >= floatSpill.need && !anyObj) ctrlPages.set(floatSpill.k, cur)
            floatSpill = undefined
          }
          if (paraFirst && !brk && !past && !multiCol) {
            const o = spillObjs.find(o => o.vertOffset >= 0 && v + o.vertOffset + o.outTop + o.height + o.outBottom > body)
            if (o) floatSpill = { k: o.k, page: cur, need: o.height }
          }
          blankTail.line(cur, v - pageTopV, r.data.readInt32LE(off + 12), sp, bare, (divideSort & 0x0c) !== 0, bigPic)
          linePos.push([r.data.readUInt32LE(off), cur])
          paraFirst = false
          prevV = v
          prevH = h
          prevSegEnd = segEnd
          prevObjLine = inlineObj
        }
      }
      // 신호 3: top-level 표(CTRL_HEADER 'tbl ', level 1)의 내부 분할
      if (r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 4
        && normalizeCtrlId(r.data.readUInt32LE(0)) === CTRL_ID_TBL) {
        let ce = k + 1
        while (ce < j && records[ce].level > 1) ce++
        const { breaks, zeroBreaks, zeroRows, splittable, tail, tailBase } = tableIntraBreaks(records, k + 1, ce)
        // 글자처럼 놓은 표와 나누지 않는 표의 칸 안 되돌림은 쪽 나눔이 아니다(hwpx/page-cells.ts keptWhole)
        const whole = splittable === false || (r.data.length >= 8 && (r.data.readUInt32LE(4) & 1) !== 0)
        tables.push(whole ? [k, ce, 0, !!splittable, 0, 0, 0, { start: [], end: [] }] : [k, ce, breaks, !!splittable, tail, tailBase, zeroBreaks, zeroRows])
        k = ce - 1
      }
    }
    // 캐시가 표 높이를 담지 않은 구간: 이 문단부터 줄·표 높이로 다시 쌓는다(hwp-page-reflow.ts)
    if (!rf && reflowFrom.has(ord) && body > 0 && !multiCol) rf = new PageReflow(startPage, firstV, body, slack)
    if (rf) {
      const ks: number[] = [], list: ReflowTable[] = []
      for (const [k, ce, strictBreaks, , , , zeroBreaks] of tables) {
        const c = records[k].data
        if (c.length < 36 || (c.readUInt32LE(4) & 1) !== 0 || ((c.readUInt32LE(4) >>> 3) & 3) < 2) continue
        ks.push(k)
        const ft = flowTable(k, ce)
        markZeroShift(ft, strictBreaks, zeroBreaks, body, slack)
        list.push({ ft, pushes: tablePushesText(c, bodyW), declared: c.readUInt32LE(20), outTop: c.readInt16LE(32), outBottom: c.readInt16LE(34), vertOffset: Math.max(0, c.readInt32LE(8)) })
      }
      const placed = rf.place({ segs: segList, hasText, tables: list }, plainPara(records, j))
      unsizedFrom ??= rf.unsizedFrom
      placed.rows.forEach((rows, n) => { if (rows) rowPages.set(ks[n], rows) })
      placed.flows.forEach((f, n) => { if (f) applyLineMarks(list[n].ft!, f.flow, f.base, rowPages, cellPages) })
      if (hadSegs) parasWithSegs++
      pageAtPara.push(placed.page)
      endPages.push(rf.page)
      blankTail.closed(rf.page)
      first = false
      i = j
      continue
    }
    // 문단 위 = 같은 쪽 앞 문단 끝(새 쪽이면 0). 새 쪽 첫 문단이면 앞 쪽 끝도 둔다(hwpx/page-boundary.ts 와 같다)
    const paraTop = startPage === lastPage ? lastEnd : 0
    const prevEnd = lastPage >= 0 && startPage === lastPage + 1 && hadSegs ? lastEnd : undefined
    // 같은 쪽 앞 문단 끝(글 없는 앵커 문단의 하나뿐인 표, hwpx/page-boundary.ts 와 같다)
    const sameTop = startPage === lastPage && hadSegs && !hasText && tables.length === 1 ? lastEnd : undefined
    // 같은 쪽 앞 글 줄 바닥(hwpx/page-boundary.ts 와 같다)
    const textFloor = textLine && textLine.page === startPage ? textLine.y : 0
    if (hadSegs && !Number.isNaN(segEnd)) { lastEnd = segEnd; lastPage = cur }
    if (hasText && segList.length) textLine = { page: cur, y: segList[segList.length - 1].v + segList[segList.length - 1].vs }
    // 신호 3·5: 표의 쪽 나눔(hwpx/page-boundary.ts 와 같은 규칙)
    let chain: { page: number; y?: number } | undefined
    /** 이 문단에서 쪽을 넘지 않은 바로 앞 글 미는 표의 쪽과 바닥(hwpx/page-boundary.ts 와 같다) */
    let samePage: number | undefined, sameBottom: number | undefined, sameSum = 0, sameWide = false
    /** 앞 표 아래에 쌓여 다음 쪽으로 넘어간 표가 있다(hwpx/page-boundary.ts 와 같다) */
    let movedBelow = false
    // 앞 문단 글 미는 표의 바닥(같은 쪽일 때). 표는 그 위에 놓일 수 없다(hwpx/page-boundary.ts 와 같다)
    const floor = fullFloor(tableFloor, startPage, body)
    let paraPg = startPage
    // 글 없는 앵커 문단의 글 미는 표 여럿을 문단 위(새 쪽 첫 문단이면 먼저 앞 쪽 끝)부터 쌓았나(hwpx/page-boundary.ts 와 같다)
    // 앵커 줄에 글자처럼 놓은 표(공통 개체 속성 bit 0)는 줄과 함께 간다
    const floats = tables.filter(([k]) => records[k].data.length >= 8 && (records[k].data.readUInt32LE(4) & 1) === 0)
    const stayBottom = prevStay && prevStay.page === startPage ? prevStay.y : undefined
    if (tables.length === 1 && floats.length === 1 && segList.length === 1 && !hasText && body > 0 && tablePushesText(records[floats[0][0]].data, bodyW)) {
      const f = flowTable(floats[0][0], floats[0][1])
      if (f) lastStay = { page: startPage, y: firstV + Math.max(0, f.vertOffset) + f.outTop + f.declared + f.outBottom }
    }
    const stackFt = body > 0 && !multiCol && floats.length > 1 && !hasText && floats.every(([k]) => tablePushesText(records[k].data, bodyW)) ? floats.map(([k, ce]) => flowTable(k, ce)) : []
    // 세로 오프셋을 준 표가 든 쌓기는 쌓은 바닥이 앵커 줄과 맞을 때만(hwpx/page-boundary.ts 와 같다)
    const offsetStack = stackFt.length > 0 && stackFt.every(f => f) && stackFt.some(f => f!.vertOffset)
    const stacked = stackFt.length > 0 && segList.length && (stackFt.every(f => f && !f.vertOffset) || offsetStack)
      ? stackFits(stackFt as FlowTable[], [...(prevEnd !== undefined && !(offsetStack && brokeByExplicit) ? [{ top: prevEnd, page: -1 }] : []), { top: paraTop, page: 0 }], firstV, segList[0].vs, body, slack, offsetStack) : null
    const stack = !!stacked
    for (const [k, ce, strictBreaks, splittable, tail, tailBase, zeroBreaks, zeroRows] of tables) {
      const r = records[k]
      // 다단 구역은 표가 다음 단으로 흐른다
      const ft = body > 0 && (!multiCol || localCols) ? flowTable(k, ce) : null
      // 같은 문단에서 쪽을 넘지 않은 글 미는 표 뒤의 글 미는 표가 제 자리에서 들지 않고 한 쪽에는 들면 다음 쪽 맨 위(hwpx/page-boundary.ts 와 같다)
      // 앵커 줄이 앞 표에 밀려 저장됐으면 앞 표 아래에 쌓는다(followerNextPage, #399)
      // 위로 올린 오프셋(음수) 표는 앞 표 아래로 쌓이지 않는다(hwpx/page-boundary.ts 와 같다)
      const upward = r.data.length >= 12 && r.data.readInt32LE(8) < 0
      const wide = r.data.length >= 20 && r.data.readUInt32LE(16) * 2 > bodyW
      const follow = samePage !== undefined && !chain && ft && tablePushesText(r.data, bodyW) ? followerNextPage(ft, { segV: firstV, paraTop, hasText, body, floor, prevBottom: upward ? undefined : sameBottom, prevSum: sameSum, prevTableBottom: stayBottom, wide: !upward && sameWide && wide }) : null
      if (follow) {
        chain = { page: samePage! + 1, y: 0 }
        ctrlPages.set(k, chain.page)
        if (follow === "below") movedBelow = true
      }
      samePage = undefined
      // 앞 글 줄 바닥은 글 없는 앵커 문단에서 앵커 줄 아래에 저장 높이째로도 들지 않는 표만 막는다(hwpx/page-boundary.ts 와 같다)
      // 앵커 줄이 문단 위에서 표 높이만큼 내려가지 않았으면 표에 밀린 줄이 아니니 앞 글 줄 바닥도 막는다(hwpx/page-boundary.ts 와 같다)
      const pushed = ft ? firstV - paraTop >= ft.outTop + ft.declared + ft.outBottom - 100 : true
      const tf = Math.max(!hasText && ft && (firstV + ft.vertOffset + ft.outTop + ft.declared + ft.outBottom > body || !pushed) ? Math.max(floor, textFloor) : floor,
        ft && !hasText ? overlapFloor(tableFloor, startPage, firstV) : 0)
      const top0 = stack && k === floats[0][0] ? stacked!.top : undefined
      const place = () => ft ? placeTable(ft, { segV: firstV, paraTop, hasText, body, slack, chainTop: chain?.y ?? top0, prevEnd: chain || stack ? undefined : prevEnd, floor: tf, sameTop, spaceBefore: rec.data.length >= 10 ? spaceBefore?.(rec.data.readUInt16LE(8)) : undefined }) : null
      let placed = place()
      // 글 문단의 문단 안 vertpos=0 줄도 칸 되돌림으로 셀까(zeroTextBreaks)
      const textZero = zeroTextBreaks(strictBreaks, zeroBreaks, placed?.flow?.pages)
      // 세지 않은 [0, 0] 줄도 칸 글 줄 자리로는 앞 줄 끝에 이어 다시 흘린다(hwpx/page-boundary.ts 와 같다)
      if (ft && placed?.flow && !textZero && zeroBreaks > strictBreaks) { ft.zeroShift = true; placed = place() }
      // 센 [0, 0] 줄은 캐시가 쪽에서 가른 칸 줄이다: 앞 줄 끝에 잇고 되돌린 줄로 흘린다(FlowTable.zeroBreak, hwpx/page-boundary.ts 와 같다).
      // 글 문단 첫 줄을 앞 줄과 같은 자리에 적은 표는 칸 되돌림 셈 길 그대로(paraFirstZero)
      // 옛 HWP 형식(5.1 미만) 저장본은 빼고: 흐름 행 자리가 한컴과 어긋나는 일이 많아(pagedSpanHeights 와 같은 까닭) 같은 쪽에 든 [0, 0] 줄도
      // 쪽에서 가른 줄로 읽었다(rhwp issue5679 위임전결규정 5.0 한컴 2020 PDF 29쪽: 두 줄 칸 "부서별 정원관리" 가 한 쪽에 든다. 가르면 104쪽)
      else if (ft && placed?.flow && textZero && zeroBreaks > strictBreaks && !ft.spanCap && !paraFirstZero(ft)) { ft.zeroBreak = true; placed = place() }
      const base = chain ? chain.page : top0 !== undefined ? startPage + stacked!.page : startPage - (placed?.shift ?? 0)
      const flow = placed?.flow
      // 쌓은 표가 앵커 문단 쪽이 아닌 쪽에서 시작하면(앵커 줄이 표 뒤 쪽으로 넘어갔으면 모든 표) 표 블록과 안 블록도 표가 시작하는 쪽
      // 같은 문단 앞 표 아래로 이어 앵커 쪽 뒤 쪽에서 시작하는 표도 그 쪽(hwpx/page-boundary.ts 와 같다)
      if ((stack || chain) && flow && (base + flow.rowPage[0] !== startPage || (stack && stacked!.moved))) ctrlPages.set(k, base + flow.rowPage[0])
      const breaks = textZero ? zeroBreaks : strictBreaks
      // 앞 쪽 끝에서 시작해 넘어온 표: 표 블록과 그 안 블록은 표가 시작하는 쪽(앵커 줄 쪽보다 앞, ctrlPages)
      if (placed?.shift) ctrlPages.set(k, base)
      // 한 쪽에 든 표의 바닥은 저장 높이로(행 높이로 잰 바닥은 한컴이 그린 표보다 클 수 있다)
      // 통째 다음 쪽 맨 위로 미룬 표(deferTable, hwpx/page-boundary.ts 와 같다)
      let nextV: number | undefined
      if (ft && flow && !breaks && !chain && !stack && !placed?.shift && segList.length && j < records.length && tablePushesText(r.data, bodyW)) {
        nextV = firstLineV(records, j)
      }
      const lastSeg = segList[segList.length - 1]
      const deferred = nextV !== undefined ? deferTable(ft!, flow!, body, slack, nextV, lastSeg.v + lastSeg.vs, segEnd) : null
      if (deferred) {
        rowPages.set(k, deferred.rowPage.map(d => base + 1 + d))
        ctrlPages.set(k, base + 1)
        deferPages += 1
        tableFloor = undefined
        continue
      }
      if (flow && tablePushesText(r.data, bodyW)) tableFloor = { page: base + flow.pages, y: flow.pages ? flow.end : flow.top + ft!.declared }
      // 칸 줄 정보 없는 글 칸의 저장 높이로만 센 행 쪽이 칸 글 높이에 따라 흔들리는 표 (#380, hwpx/page-boundary.ts 와 같다)
      if (ft && flow && unsizedRowsMatter(ft, flow, body, slack)) unsizedFrom ??= base + flow.rowPage[0]
      if (breaks) hwp5CellParaPages(records, k + 1, ce, base, cellPages, rowPages, ctrlPages, undefined, textZero)
      // 글 없는 앵커 문단의 하나뿐인 표가 통째 다음 쪽에서 시작하면 문단(표 블록) 쪽도 그 쪽
      if (flow && !chain && !placed?.shift && flow.rowPage[0] > 0 && tables.length === 1 && !hasText) paraPg = startPage + flow.rowPage[0]
      if (breaks || (ft && flow)) {
        // 빈 앵커 줄만 다음 쪽에 남은 표는 앞 쪽(hwpx/page-boundary.ts 와 같다)
        if (ft && flow && !flow.pages && !flow.synthetic && !breaks && !chain && !explicit && prevEnd !== undefined && segList.length === 1 && firstV === 0
          && !hasText && tables.length === 1 && ctrlOrd.size === 1 && (divideSort & 0x08) === 0 && plainAnchorTable(records, k, ce)
          && anchorLineSpills(ft, body - prevEnd, segList[0].vs)) {
          paraPg = startPage - 1
          tableFloor = { page: startPage - 1, y: prevEnd + ft.outTop + ft.declared }
          continue
        }
        // 앵커 문단 바로 아래(표 높이 0 처럼)에 다음 문단이 저장됐나 볼 표: 한 쪽에 든 표는 위·바닥, 행 사이에서 넘는 표는 위
        // 첫 행이 앵커 쪽에 놓이는 표만(통째 다음 쪽으로 간 표 뒤 줄은 앵커 줄 바로 아래 쪽 바닥에 남는다)
        if (flow && !breaks && placed?.shift === 0 && !chain && flow.rowPage[0] === 0 && tablePushesText(r.data, bodyW)) fitBottom = { page: base, top: flow.top, bottom: flow.pages === 0 ? flow.end : undefined, hostBottom: segList.length ? segList[segList.length - 1].v + segList[segList.length - 1].vs : segEnd, hostEnd: segEnd, host: ord }
        // 칸 줄 되돌림으로만 센 표(행 높이 흐름 없음): 끝 쪽 칸 바닥 아래 남는 자리가 1000 넘는데 쪽마다 넘긴 줄 간격을 더하면 본문 바닥을 1000 넘게
        // 넘으면 빈 꼬리 조각 한 쪽 더(한컴 2020 PDF: 4쪽에 걸친 설명문·동의서 표가 5쪽 맨 위에 빈 조각, 뒤 빈 문단도 그 쪽. 넘는 몫 1682. 남는 자리가
        // 327·395 인 별표·행 나눔 표는 그 쪽에서 끝난다. rhwp issue9833 농업 직업교육 보고서 한컴 PDF 194쪽: 넘는 몫이 484 인 네 쪽 1×1 표도 그 쪽에서
        // 끝나고 뒤 "2) 전남생명과학고" 는 195쪽)
        const outs = r.data.length >= 36 ? r.data.readInt16LE(32) + r.data.readInt16LE(34) : 0
        // 끝 쪽 칸 뒤 문단의 중첩 표가 저장 높이보다 자라 본문 바닥을 넘어도 한 쪽 더(grownTailSpills, hwpx/page-boundary.ts 와 같다)
        const spill = breaks > 0 && (!flow || (flow.rolled && flow.pages <= breaks)) && body - (tailBase + outs) >= 1000 && tail + outs > body + 1000 ? 1
          : breaks > 0 && ft && flow && flow.pages <= breaks && grownTailSpills(ft, body) ? 1 : 0
        // 쪽 수는 표가 시작하는 쪽(base)부터: 앞 쪽에서 넘어온 표(shift)는 적어도 한 쪽, 칸 되돌림은 그 넘김도 센다
        // 흐름이 같은 쪽에 둔 칸 줄 되돌림(옛 캐시, TableFlow.stale)은 빼고 센다(hwpx/page-boundary.ts 와 같다)
        const counted = flow && flow.pages > 0 && flow.stale && !flow.rolled && 2 * flow.stale <= breaks && flow.pages < breaks ? Math.max(flow.pages, breaks - flow.stale) : breaks
        const span = Math.max(counted, placed?.shift ?? 0, flow?.pages ?? 0) + spill
        if (flow && flow.pages > 0 && flow.pages >= counted) {
          rowPages.set(k, flow.rowPage.map(d => base + d))
          if (flow.rowEnd.some((d, r) => d > flow.rowPage[r])) rowEnds.set(k, flow.rowEnd.map(d => base + d))
          applyLineMarks(ft!, flow, base, rowPages, cellPages)
          if (breaks === flow.pages) hwp5CellParaPages(records, k + 1, ce, base, cellPages, rowPages, ctrlPages, flow.rowPage)
          // 아니면 흘린 쪽 끝 행 칸의 되돌림만 그 자리로 둔다(hwpx/page-boundary.ts 와 같다)
          else hwp5CellParaPages(records, k + 1, ce, base, cellPages, rowPages, ctrlPages, flow.rowPage, textZero, flow.rowEnd)
        }
        // [0, 0] 줄까지 세어 흐름보다 쪽이 많은 표: 행 쪽은 칸 되돌림으로(resetRowPages)
        else if (textZero && span > 0) {
          rowPages.set(k, zeroRows.start.map(d => base + d))
          if (zeroRows.end.some((d, r) => d > zeroRows.start[r])) rowEnds.set(k, zeroRows.end.map(d => base + d))
        }
        // 여러 쪽에 걸치는데 행 쪽을 모르는 표: 빈 목록 → 칸에 짐작 표시만(행별 쪽 범위, #373)
        else if (span > 0) rowPages.set(k, [])
        // 이 문단에서 이미 더한 쪽(앞 표) 뒤로 늘어난 만큼만
        const pages = base + span - startPage - intraAdd - (ft && flow && !breaks && movedWithLine(flow, ft.outBottom, segList) ? 1 : 0)
        if (pages > 0) {
          if (body <= 0 || tablePushesText(r.data, bodyW)) {
            intraAdd += pages
            if (ft && ft.vertOffset > 0 && tables.length === 1 && base === startPage && !flow?.rowPage[0] && !multiCol) gapAbove = { page: base, top: firstV + ft.vertOffset }
            // 첫 줄이 표 아래(표에 밀린 앵커 줄)면 문단 줄은 모두 표가 끝난 쪽부터다(hwpx/page-boundary.ts 와 같다)
            if (ft && pushed) lineShift += pages
            // 같은 문단의 다음 표는 이 표가 끝난 쪽에서(바닥을 알면 그 아래에서) 시작한다
            chain = { page: base + span, y: flow && flow.pages === span ? flow.end + (movedBelow ? ft!.outBottom : 0) : undefined }
            if (!breaks && flow) pending = { end: base + flow.pages, y: flow.end, synthetic: flow.synthetic, carry: flow.carry ?? 0, ...(flow.rowPage[0] > 0 || movedBelow ? { movedFrom: firstV } : {}) }
            // 칸 줄 되돌림으로 센 표도 흘린 쪽 수가 같으면 끝 쪽 바닥 위 한참에 저장된 뒤 문단은 다음 쪽(hwpx/page-boundary.ts 와 같다)
            // 끝 쪽 바닥은 흘린 끝과 캐시 마지막 부분 바닥(tailBase) 가운데 작은 값(hwpx/page-boundary.ts 와 같다)
            else if (breaks && flow && !flow.synthetic && flow.pages === span) pending = { end: base + span, y: Math.min(flow.end, tailBase + (ft?.outTop ?? 0)), synthetic: false, carry: 0, onlyAbove: true }
          } else floatEnd = Math.max(floatEnd, base + span)
        }
        // 앞 표 아래에 쌓여 넘어간 표 뒤 표는 그 쪽에서 그 아래로 이어 쌓인다(hwpx/page-boundary.ts 와 같다)
        else if (movedBelow && chain && flow && !flow.pages) {
          chain = { page: base, y: flow.end + ft!.outBottom }
          if (pending && pending.end === base) pending.y = Math.max(pending.y, flow.end)
        }
        // 쌓은 표는 쪽을 넘지 않아도 다음 표가 그 아래에서 시작한다
        else if (stack && flow) chain = { page: base + flow.pages, y: flow.pages ? flow.end : flow.end + ft!.outBottom }
        else if (flow && !flow.pages && tablePushesText(r.data, bodyW)) { samePage = base; sameBottom = flow.end + ft!.outBottom; sameSum += ft!.outTop + ft!.declared + ft!.outBottom; sameWide = wide }
        continue
      }
      // 행 높이로 흘리지 못한 나눔 표가 쪽을 넘었을 수 있으면 행 쪽을 모른다: 빈 목록 → 칸에 짐작 표시만(행별 쪽 범위, #373)
      if (ft && splittable && (r.data.length < 8 || (r.data.readUInt32LE(4) & 1) === 0)
        && mayCrossPage(ft, chain?.y !== undefined ? chain.y + ft.outTop : flowTop(firstV, paraTop, hasText, ft, floor), body)) rowPages.set(k, [])
      // 행 높이 근거가 없는 표만: 용지보다 높으면 경고. 공통 개체 속성 bit 0 글자처럼 취급(쪽에서 안 가름)·bit 18~19 = 2 (절대 높이), 높이 offset 20
      if (splittable && paper && r.data.length >= 24
        && (r.data.readUInt32LE(4) & 1) === 0
        && ((r.data.readUInt32LE(4) >>> 18) & 3) === 2
        && exceedsPaper(r.data.readInt32LE(20), paper.readInt32LE(0), paper.readInt32LE(4))) {
        unresolved = true
      }
    }
    if (hadSegs) parasWithSegs++
    if (breaks) splitParagraphs.set(pageAtPara.length, { start: i, end: j, breaks })
    if (unresolved) uncertainFrom ??= startPage
    // 글자처럼 놓은 개체(표·그림·도형)가 든 줄이 캐시에서 문단 시작 쪽보다 뒤 쪽이면 그 개체 블록을 그 쪽에 (청양 서식: 두 서식 표 중 둘째 표의 줄이 2쪽)
    if (linePos.length > 1 && linePos[linePos.length - 1][1] > startPage && paraText) for (const k of inlineCtrls) {
      const pos = ctrlCharPos(paraText, ctrlOrd.get(k) ?? -1)
      let page = startPage
      for (const [tp, pg] of linePos) if (tp <= pos) page = pg
      // 쪽을 넘는 표에 밀린 첫 줄 뒤에서 되돌아간 줄은 표가 끝난 쪽 뒤다(hwpx/page-boundary.ts 와 같다)
      if (pos >= 0 && page > startPage) ctrlPages.set(k, page + lineShift)
    }
    // 쌓은 표 아래에 들지 않은 앵커 줄: 문단(줄의 글자처럼 놓은 개체)은 마지막 표가 끝난 다음 쪽 맨 위(hwpx/page-boundary.ts 와 같다)
    if (stacked) fitBottom = undefined
    if (stacked?.moved && chain) {
      paraPg = chain.page + 1
      lastPage = paraPg
      pending = undefined
    }
    // 쌓은 표가 쪽을 넘겨 앵커 줄이 표 끝 쪽에 있으면 다음 문단의 문단 위는 그 쪽 줄 끝이다(hwpx/page-boundary.ts 와 같다)
    else if (stacked && chain && hadSegs) lastPage = Math.max(lastPage, chain.page)
    // 넘친 한 줄 문단(뒤 문단이 쪽을 넘긴다)은 다음 쪽(hwpx/page-boundary.ts 와 같다)
    if (overflowAhead && !brokeByExplicit && paraPg === startPage) paraPg = startPage + 1
    pageAtPara.push(paraPg)
    first = false
    if (stacked?.moved && chain) cur = paraPg
    else if (intraAdd > 0) {
      cur += intraAdd
      suppressMidReset = true
    }
    endPages.push(cur)
    if (!bare) blankTail.closed(cur, startPage === cur ? footNoteHeights(records, i + 1, j) : [])
    i = j
  }
  if (!rf && !deferPages && body > 0) {
    const g = noteGaps(records, 0)
    cur = blankTail.last(cur, maxPage([rowPages, rowEnds, ctrlPages], cellPages), { line: g ? g.above + g.below : 1417, between: g?.between ?? 283 })
    pageAtPara.forEach((d, n) => { pageAtPara[n] = Math.min(d, cur) })
  }
  // 구역 끝까지 쪽을 넘기지 않았어도 미룬 표는 다음 쪽을 차지한다
  if (deferPages) floatEnd = Math.max(floatEnd, cur + deferPages)

  if (rf) {
    cur = rf.page
    floatEnd = Math.max(floatEnd, rf.floatEnd)
    if (rf.unmeasuredFrom !== undefined) cacheGapFrom ??= rf.unmeasuredFrom
  }
  const endCol = localCols ? cur % localCols : undefined
  if (localCols) {
    const pg = (d: number): number => Math.floor(d / localCols)
    for (const pages of [pageAtPara, endPages]) pages.forEach((d, n) => { pages[n] = pg(d) })
    for (const s of splitParagraphs.values()) for (const b of s.breaks) b.page = pg(b.page)
    for (const [k, d] of ctrlPages) ctrlPages.set(k, pg(d))
    for (const m of [rowPages, rowEnds]) for (const [k, ds] of m) m.set(k, ds.map(pg))
    for (const [k, list] of cellPages) cellPages.set(k, list.map(c => ({ ...c, page: pg(c.page) })))
    if (uncertainFrom !== undefined) uncertainFrom = pg(uncertainFrom)
    if (cacheGapFrom !== undefined) cacheGapFrom = pg(cacheGapFrom)
    if (unsizedFrom !== undefined) unsizedFrom = pg(unsizedFrom)
    cur = pg(cur)
    floatEnd = pg(floatEnd)
  }
  floatEnd = Math.max(floatEnd, endNotesPage(records, endPages, { page: cur, col: endCol, y: rf?.y }, body, bodyW, (k, top) => {
    let ce = k + 1
    while (ce < records.length && records[ce].level > records[k].level) ce++
    const ft = flowTable(k, ce)
    return (ft && flowTableRows(ft, top, body, slack)?.pages) ?? 0
  }))
  const stored = storedTops(records, sheet)
  return {
    pageAtPara,
    splitParagraphs,
    pages: Math.max(cur, floatEnd) + 1,
    uncertainFrom,
    cacheGapFrom,
    unsizedFrom,
    gapHost,
    rowPages,
    rowEnds,
    cellPages,
    ctrlPages,
    usable: pageAtPara.length > 0 && parasWithSegs === pageAtPara.length && !staleTop(stored, body) && (reflowFrom.size > 0 || !overrunTop(stored, body)),
  }
}
