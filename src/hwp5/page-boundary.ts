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
import { TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE, TAG_PARA_LINE_SEG, TAG_CTRL_HEADER, TAG_LIST_HEADER, TAG_TABLE, unfoldHancomPua } from "./record.js"
import { normalizeCtrlId } from "./body-ctrl.js"
import { anchorLineSpills, applyLineMarks, bandBreaks, cacheMissesTable, deferTable, exceedsPaper, flowTop, fullFloor, mayCrossPage, markZeroShift, placeTable, stackFits, unsizedRowsMatter, zeroTextBreaks, resetRowPages, bodyHeight, sideGap, SIDE_GAP_MIN, type CellParaPage, type FlowTable, type FlowCellInput, type TableSpot } from "../hwp-table-page.js"
import { PageReflow, type ReflowSeg, type ReflowTable } from "../hwp-page-reflow.js"

/** 이 값 이상에서 시작하는 역행은 페이지 상단 리셋이 아니다 (신호 4 판별, HWPUNIT) */
const MIDPAGE_V = 2000

/** "tbl " 컨트롤 ID — LE 저장(" lbt")을 readUInt32LE로 읽은 BE 상수 (parser.ts CTRL_TBL과 동일) */
const CTRL_ID_TBL = 0x74626c20
/** "cold" 단 정의·"gso " 그리기 개체 컨트롤 ID (body-ctrl.ts 와 같은 값) */
const CTRL_ID_COLD = 0x636f6c64
const CTRL_ID_GSO = 0x67736f20
/** 개체 공통 속성을 가진 컨트롤(표·그리기 개체·수식·OLE). 글자처럼 취급하면 높이가 줄 높이다 */
const OBJECT_CTRLS = new Set([CTRL_ID_TBL, CTRL_ID_GSO, 0x65716564 /* "eqed" */, 0x6f6c6520 /* "ole " */])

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
}

/**
 * 지역 좌표 다단 구역의 단 수(아니면 0): 최상위 단 정의(CTRL_HEADER "cold", 속성 u16@4 bit 2~9 단 수, 간격 u16@6)가 하나뿐인 다단 구역에서
 * 최상위 줄 horzpos 가 모두 단 폭보다 작으면 되돌림마다 다음 단이다(hwpx/page-boundary.ts localColumns 와 같다)
 */
function localColumns(records: HwpRecord[], bodyW: number): number {
  const defs = records.filter(r => r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 8 && normalizeCtrlId(r.data.readUInt32LE(0)) === CTRL_ID_COLD)
  if (defs.length !== 1 || bodyW <= 0) return 0
  const n = (defs[0].data.readUInt16LE(4) >>> 2) & 0xff
  if (n < 2) return 0
  const colW = (bodyW - defs[0].data.readUInt16LE(6) * (n - 1)) / n
  for (const r of records) if (r.tagId === TAG_PARA_LINE_SEG && r.level === 1) for (let off = 0; off + 36 <= r.data.length; off += 36) if (r.data.readInt32LE(off + 24) >= colW) return 0
  return n
}

/** 표 컨트롤 범위에서 직계 TABLE 레코드 자리(없으면 -1) */
function findDirectTable(records: HwpRecord[], start: number, end: number, level: number): number {
  for (let i = start; i < end; i++) {
    if (records[i].tagId === TAG_TABLE && records[i].level === level) return i
  }
  return -1
}

/** 칸 LIST_HEADER(level) 뒤의 칸 끝 자리: body.ts parseTableControl 과 같은 경계(다음 LIST_HEADER·TABLE 또는 상위 레벨) */
function findCellEnd(records: HwpRecord[], lhIdx: number, end: number, level: number): number {
  let j = lhIdx + 1
  while (j < end) {
    const r = records[j]
    if (r.level < level) break
    if (r.level === level && (r.tagId === TAG_LIST_HEADER || r.tagId === TAG_TABLE)) break
    j++
  }
  return j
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
  const splittable = tblData !== undefined && tblData.length >= 4 && (tblData.readUInt32LE(0) & 3) !== 0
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
            carried += prevSp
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
): void {
  type InlineMark = { ctrlIdx: number; rows: number; reset: number }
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
            let rows = 0
            if (cid === CTRL_ID_TBL) {
              let te = y + 1
              while (te < pe && records[te].level > 3) te++
              const nti = findDirectTable(records, y + 1, te, 4)
              if (nti >= 0 && records[nti].data.length >= 8) rows = Math.max(rows, records[nti].data.readUInt16LE(4))
              for (let z = nti >= 0 ? nti + 1 : y + 1; z < te; z++) {
                const tr = records[z]
                if (tr.level === 4 && tr.tagId === TAG_LIST_HEADER && tr.data.length >= 16) {
                  rows = Math.max(rows, tr.data.readUInt16LE(10) + Math.max(1, tr.data.readUInt16LE(14)))
                }
              }
            }
            if (cid === CTRL_ID_TBL || cid === CTRL_ID_GSO) inlineObjs.push({ ctrlIdx: y, ord, rows })
          }
        }
      }
      // 행 높이 흐름(rowStart)이 있으면 같은 vertpos 는 글자처럼 놓은 개체 문단만 본다(hwpx/page-boundary.ts paraBacks strict)
      const same = !hasCold && (rowStart ? hasInlineObj : text.trim() !== "" || hasInlineObj)
      let paraReset = resets, segIdx = 0
      const lineResets: Array<[number, number]> = []
      for (const data of segRecs) {
        for (let off = 0; off + 36 <= data.length; off += 36) {
          const tp = data.readUInt32LE(off)
          const v = data.readInt32LE(off + 4), h = data.readInt32LE(off + 24), vs = data.readInt32LE(off + 8)
          const back = v < prevV || (same && (segIdx === 0 || ((hasInlineObj || (textZero && !rowStart)) && v === 0)) && v === prevV && h <= prevH && bottom + prevSp > v && vs > 0)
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
    // 위 행들의 칸 되돌림만큼은 내려간다(hwpx/page-boundary.ts cellParaPages 와 같다)
    let above = 0
    for (const [r, m] of rowMax) if (r < c.row) above += m
    const startPage = base + Math.max(rowStart?.[c.row] ?? 0, above)
    out.set(c.lhIdx, c.paras.map(p => ({ text: p.text, page: startPage + p.resets })))
    for (const p of c.paras) for (const t of p.inlines) {
      const pg = startPage + t.reset
      if (t.rows > 0 && (!!rowStart || !rowPages.has(t.ctrlIdx))) rowPages.set(t.ctrlIdx, new Array<number>(t.rows).fill(pg))
      if (pg > base) ctrlPages.set(t.ctrlIdx, pg)
    }
  }
}

/**
 * 섹션 레코드에서 top-level 문단별 페이지 배정을 계산한다.
 * 반환 pageAtPara의 인덱스는 parseParagraphList가 만나는 top-level 문단 순서와 같다.
 */
export function detectHwp5SectionPages(records: HwpRecord[], charSize?: (id: number) => number | undefined): Hwp5SectionPageDetect {
  // 조판 캐시가 표 높이를 담지 않은 구간이 보이면 그 표의 문단부터 다음 쪽 나누기까지 다시 흘려 다시 센다(구간마다 한 번)
  const from = new Set<number>()
  let d = detectPass(records, from, charSize)
  while (d.gapHost !== undefined && !from.has(d.gapHost) && from.size < 16) {
    from.add(d.gapHost)
    d = detectPass(records, from, charSize)
  }
  return d
}

function detectPass(records: HwpRecord[], reflowFrom: Set<number>, charSize?: (id: number) => number | undefined): Hwp5SectionPageDetect & { gapHost?: number } {
  const pageAtPara: number[] = []
  const splitParagraphs: Hwp5SectionPageDetect["splitParagraphs"] = new Map()
  const paper = records.find(r => r.tagId === 0x49 && r.level === 2 && r.data.length >= 40)?.data // PAGE_DEF
  // 단 정의(CTRL_HEADER "cold", 속성 u16@4 bit 2~9 단 수)가 둘 이상이면 다단 구역 (render/hwp5-scene.ts 와 같은 해석)
  const multiCol = records.some(r => r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 6
    && normalizeCtrlId(r.data.readUInt32LE(0)) === CTRL_ID_COLD && ((r.data.readUInt16LE(4) >>> 2) & 0xff) > 1)
  // PAGE_DEF: width u32@0 height@4 left@8 right@12 top@16 bottom@20 header@24 footer@28 gutter@32 attr@36(bit0 가로, bit1-2 제책 2=위로 넘기기)
  const pd = (o: number): number => paper ? paper.readUInt32LE(o) : 0
  const landscape = paper ? (pd(36) & 1) === 1 : false, gutterTB = paper ? ((pd(36) >>> 1) & 3) === 2 : false
  const body = paper ? bodyHeight({ width: pd(0), height: pd(4), landscape, top: pd(16), bottom: pd(20), header: pd(24), footer: pd(28), gutterTop: gutterTB ? pd(32) : 0 }) : 0
  const slack = pd(20) + pd(28)
  const bodyW = (landscape ? Math.max(pd(0), pd(4)) : pd(0)) - pd(8) - pd(12) - (gutterTB ? 0 : pd(32))
  const rowPages = new Map<number, number[]>(), rowEnds = new Map<number, number[]>(), cellPages = new Map<number, CellParaPage[]>()
  const ctrlPages = new Map<number, number>()
  /** 지역 좌표 다단 구역은 단을 쪽처럼 센다(hwpx/page-boundary.ts 와 같다) */
  const localCols = localColumns(records, bodyW)
  /** 행으로 흘린 표가 끝나는 쪽·그 쪽 표 바닥. 다음 문단의 쪽을 정한다 */
  let pending: { end: number; y: number; synthetic: boolean; carry: number; movedFrom?: number; deferred?: boolean } | undefined
  /** 글 미는 표의 쪽·위·바닥과 앵커 문단 (캐시가 표 높이를 담지 않았나 판정, hwpx/page-boundary.ts 와 같다) */
  let fitBottom: TableSpot | undefined
  /** 마지막 글 미는 표가 끝나는 쪽·바닥 (뒤 문단 표의 자리 판정, flowTop floor) */
  let tableFloor: { page: number; y: number } | undefined
  let gapHost: number | undefined, cacheGapFrom: number | undefined
  /** 다시 흘리는 구간 (reflowFrom 문단부터 다음 쪽 나누기 앞까지) */
  let rf: PageReflow | undefined
  /** 뒤 글을 밀지 않는 표가 끝나는 쪽. 쪽 수만 늘린다 */
  let floatEnd = 0
  /** 통째 다음 쪽으로 미룬 표가 차지한 쪽 수(hwpx/page-boundary.ts 와 같다) */
  let deferPages = 0
  /** 앞 문단 마지막 줄 끝(vertpos + 줄 높이 + 간격)과 그 쪽 */
  let lastEnd = 0, lastPage = -1
  /** 마지막 글 있는 문단의 마지막 줄 바닥과 그 쪽 */
  let textLine: { page: number; y: number } | undefined
  let uncertainFrom: number | undefined, unsizedFrom: number | undefined
  let cur = 0
  let prevV = Number.NEGATIVE_INFINITY
  let prevH = Number.NEGATIVE_INFINITY
  let prevSegEnd = 0
  let first = true
  let suppressMidReset = false
  let parasWithSegs = 0

  let i = 0
  while (i < records.length) {
    const rec = records[i]
    if (rec.tagId !== TAG_PARA_HEADER || rec.level !== 0) {
      i++
      continue
    }
    let j = i + 1
    while (j < records.length && records[j].level > 0) j++

    // 문단 나눔 종류(offset 11): bit0 구역, bit1 다단, bit2 쪽, bit3 단
    const divideSort = rec.data.length >= 12 ? rec.data.readUInt8(11) : 0
    const explicit = (divideSort & 0x04) !== 0
    const ord = pageAtPara.length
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
    /** 글도 개체도 없는 빈 문단: 쪽 아래 절반에서 줄 하나 폭도 안 되게 되돌아가면 새 쪽이 아니다(hwpx/page-boundary.ts 와 같다) */
    const blankPara = !hasText && !anyObj
    // 글자처럼 놓은 개체만 든 한 줄 문단이 아래 여백까지도 넘치나, 뒤 문단이 되돌아가 저장됐나(hwpx/page-boundary.ts overflow·overflowAhead 와 같다)
    let overflow = false, overflowAhead = false
    if (inlineObj && !floatObj && body > 0) {
      const seg = records.slice(i + 1, j).filter(r => r.tagId === TAG_PARA_LINE_SEG && r.level === 1)
      const v0 = seg.length === 1 && seg[0].data.length === 36 ? seg[0].data.readInt32LE(4) : 0, vs0 = seg.length === 1 ? seg[0].data.readInt32LE(8) : 0
      overflow = v0 > 0 && v0 + vs0 > body + slack && vs0 <= body
      if (overflow && j < records.length) {
        let k = j + 1
        while (k < records.length && records[k].level > 0 && !(records[k].tagId === TAG_PARA_LINE_SEG && records[k].level === 1)) k++
        const next = records[j]
        const nextExplicit = next.data.length >= 12 && (next.data.readUInt8(11) & 0x04) !== 0
        const nv = k < records.length && records[k].level === 1 && records[k].data.length >= 8 ? records[k].data.readInt32LE(4) : -1
        overflowAhead = nv >= vs0 && nv < v0 && !nextExplicit
      }
    }
    for (let k = i + 1; k < j; k++) {
      const r = records[k]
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
            continue
          }
          // HWPX 쪽 다단 예외(colCount>1일 때 h 우측 점프 배제)는 여기선 미적용 —
          // pairs 10쌍에서 HWPX와 결과 동일 검증. 다단 HWP5에서 어긋나면 그쪽 규칙 이식
          // 쪽 아래 절반의 같은 vertpos 는 새 쪽이 아니다(hwpx/page-boundary.ts 와 같은 규칙). 문단 첫 줄은 앞 줄이 자리를 차지했을 때만 본다(같은 규칙)
          const brk = (v < prevV && !(paraFirst && blankPara && body > 0 && v >= body / 2 && prevV - v < MIDPAGE_V)) || (v === prevV && h <= prevH && (paraFirst ? !(body > 0 && v >= body / 2) && prevSegEnd > v : inlineObj && v === 0 && prevSegEnd > 0 && vs > 0))
            // 글자처럼 놓은 개체만 든 한 줄 문단이 아래 여백까지도 넘치면 다음 쪽 맨 위(hwpx/page-boundary.ts 와 같다)
            || (paraFirst && overflow && !overflowAhead && v >= prevV)
          if (paraFirst) firstV = v
          if (paraFirst && pending && pending.movedFrom !== undefined && v > pending.movedFrom && !brokeByExplicit && !hasText) {
            // 통째 다음 쪽으로 간 표 뒤 앵커 쪽 바닥의 빈 문단(hwpx/page-boundary.ts 와 같다)
            pending.deferred = true
          } else if (paraFirst && pending) {
            // 신호 5 뒤 첫 문단: hwpx/page-boundary.ts 와 같은 규칙
            const after = pending.synthetic ? brokeByExplicit : (v < pending.y - 100 - pending.carry && v < body / 2) || brokeByExplicit
            if (pending.deferred && !brokeByExplicit && Math.abs(v - pending.y) > 300) cur = Math.max(cur, pending.end) + (brk ? 1 : 0)
            else cur = Math.max(cur, pending.end + (after ? 1 : 0))
            pending = undefined
          } else if (brk && !(paraFirst && brokeByExplicit)) {
            if (paraFirst && suppressMidReset && v >= MIDPAGE_V) {
              // 신호 4: 분할 표 꼬리 아래 재개 — 같은 경계
            } else {
              cur += 1 + deferPages
              deferPages = 0
              if (!paraFirst) (breaks ??= []).push({ position: r.data.readUInt32LE(off), page: cur })
            }
          }
          if (paraFirst) {
            suppressMidReset = false
            startPage = cur
            if (!brk && !brokeByExplicit && cacheMissesTable(fitBottom, cur, v)) gapHost ??= fitBottom!.host
            fitBottom = undefined
          }
          linePos.push([r.data.readUInt32LE(off), cur])
          paraFirst = false
          prevV = v
          prevH = h
          prevSegEnd = segEnd
        }
      }
      // 신호 3: top-level 표(CTRL_HEADER 'tbl ', level 1)의 내부 분할
      if (r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 4
        && normalizeCtrlId(r.data.readUInt32LE(0)) === CTRL_ID_TBL) {
        let ce = k + 1
        while (ce < j && records[ce].level > 1) ce++
        const { breaks, zeroBreaks, zeroRows, splittable, tail, tailBase } = tableIntraBreaks(records, k + 1, ce)
        tables.push([k, ce, breaks, splittable, tail, tailBase, zeroBreaks, zeroRows])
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
        const ft = hwp5FlowTable(records, k, ce, 0, charSize)
        markZeroShift(ft, strictBreaks, zeroBreaks, body, slack)
        list.push({ ft, pushes: tablePushesText(c, bodyW), declared: c.readUInt32LE(20), outTop: c.readUInt16LE(32), outBottom: c.readUInt16LE(34), vertOffset: Math.max(0, c.readInt32LE(8)) })
      }
      const placed = rf.place({ segs: segList, hasText, tables: list }, plainPara(records, j))
      unsizedFrom ??= rf.unsizedFrom
      placed.rows.forEach((rows, n) => { if (rows) rowPages.set(ks[n], rows) })
      placed.flows.forEach((f, n) => { if (f) applyLineMarks(list[n].ft!, f.flow, f.base, rowPages, cellPages) })
      if (hadSegs) parasWithSegs++
      pageAtPara.push(placed.page)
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
    // 앞 문단 글 미는 표의 바닥(같은 쪽일 때). 표는 그 위에 놓일 수 없다(hwpx/page-boundary.ts 와 같다)
    const floor = fullFloor(tableFloor, startPage, body)
    let paraPg = startPage
    // 글 없는 앵커 문단의 글 미는 표 여럿을 문단 위(새 쪽 첫 문단이면 먼저 앞 쪽 끝)부터 쌓았나(hwpx/page-boundary.ts 와 같다)
    // 앵커 줄에 글자처럼 놓은 표(공통 개체 속성 bit 0)는 줄과 함께 간다
    const floats = tables.filter(([k]) => records[k].data.length >= 8 && (records[k].data.readUInt32LE(4) & 1) === 0)
    const stackFt = body > 0 && !multiCol && floats.length > 1 && !hasText && floats.every(([k]) => tablePushesText(records[k].data, bodyW)) ? floats.map(([k, ce]) => hwp5FlowTable(records, k, ce, 0, charSize)) : []
    const stacked = stackFt.length > 0 && segList.length && stackFt.every(f => f && !f.vertOffset)
      ? stackFits(stackFt as FlowTable[], [...(prevEnd !== undefined ? [{ top: prevEnd, page: -1 }] : []), { top: paraTop, page: 0 }], firstV, segList[0].vs, body, slack) : null
    const stack = !!stacked
    for (const [k, ce, strictBreaks, splittable, tail, tailBase, zeroBreaks, zeroRows] of tables) {
      const r = records[k]
      // 다단 구역은 표가 다음 단으로 흐른다
      const ft = body > 0 && (!multiCol || localCols) ? hwp5FlowTable(records, k, ce, 0, charSize) : null
      // 앞 글 줄 바닥은 글 없는 앵커 문단에서 앵커 줄 아래에 저장 높이째로도 들지 않는 표만 막는다(hwpx/page-boundary.ts 와 같다)
      // 앵커 줄이 문단 위에서 표 높이만큼 내려가지 않았으면 표에 밀린 줄이 아니니 앞 글 줄 바닥도 막는다(hwpx/page-boundary.ts 와 같다)
      const pushed = ft ? firstV - paraTop >= ft.outTop + ft.declared + ft.outBottom - 100 : true
      const tf = !hasText && ft && (firstV + ft.vertOffset + ft.outTop + ft.declared + ft.outBottom > body || !pushed) ? Math.max(floor, textFloor) : floor
      const top0 = stack && k === floats[0][0] ? stacked!.top : undefined
      const place = () => ft ? placeTable(ft, { segV: firstV, paraTop, hasText, body, slack, chainTop: chain?.y ?? top0, prevEnd: chain || stack ? undefined : prevEnd, floor: tf, sameTop }) : null
      let placed = place()
      // 글 문단의 문단 안 vertpos=0 줄도 칸 되돌림으로 셀까(zeroTextBreaks)
      const textZero = zeroTextBreaks(strictBreaks, zeroBreaks, placed?.flow?.pages)
      // 세지 않은 [0, 0] 줄도 칸 글 줄 자리로는 앞 줄 끝에 이어 다시 흘린다(hwpx/page-boundary.ts 와 같다)
      if (ft && placed?.flow && !textZero && zeroBreaks > strictBreaks) { ft.zeroShift = true; placed = place() }      const base = chain ? chain.page : top0 !== undefined ? startPage + stacked!.page : startPage - (placed?.shift ?? 0)
      const flow = placed?.flow
      // 쌓은 표가 앵커 문단 쪽이 아닌 쪽에서 시작하면(앵커 줄이 표 뒤 쪽으로 넘어갔으면 모든 표) 표 블록과 안 블록도 표가 시작하는 쪽
      if (stack && flow && (base + flow.rowPage[0] !== startPage || stacked!.moved)) ctrlPages.set(k, base + flow.rowPage[0])
      const breaks = textZero ? zeroBreaks : strictBreaks
      // 앞 쪽 끝에서 시작해 넘어온 표: 표 블록과 그 안 블록은 표가 시작하는 쪽(앵커 줄 쪽보다 앞, ctrlPages)
      if (placed?.shift) ctrlPages.set(k, base)
      // 한 쪽에 든 표의 바닥은 저장 높이로(행 높이로 잰 바닥은 한컴이 그린 표보다 클 수 있다)
      // 통째 다음 쪽 맨 위로 미룬 표(deferTable, hwpx/page-boundary.ts 와 같다)
      let nextV: number | undefined
      if (ft && flow && !breaks && !chain && !stack && !placed?.shift && segList.length && j < records.length && tablePushesText(r.data, bodyW)) {
        let q = j + 1
        while (q < records.length && records[q].level > 0 && !(records[q].tagId === TAG_PARA_LINE_SEG && records[q].level === 1)) q++
        if (q < records.length && records[q].level === 1 && records[q].data.length >= 8) nextV = records[q].data.readInt32LE(4)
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
        // 칸 줄 되돌림으로만 센 표(행 높이 흐름 없음): 끝 쪽 칸 바닥 아래 남는 자리가 1000 넘는데 쪽마다 넘긴 줄 간격을 더하면 본문 바닥을 넘으면
        // 빈 꼬리 조각 한 쪽 더(한컴 2020 PDF: 4쪽에 걸친 설명문·동의서 표가 5쪽 맨 위에 빈 조각, 뒤 빈 문단도 그 쪽. 남는 자리가 327·395 인
        // 별표·행 나눔 표는 그 쪽에서 끝난다)
        const outs = r.data.length >= 36 ? r.data.readUInt16LE(32) + r.data.readUInt16LE(34) : 0
        const spill = breaks > 0 && (!flow || (flow.rolled && flow.pages <= breaks)) && body - (tailBase + outs) >= 1000 && tail + outs > body ? 1 : 0
        // 쪽 수는 표가 시작하는 쪽(base)부터: 앞 쪽에서 넘어온 표(shift)는 적어도 한 쪽, 칸 되돌림은 그 넘김도 센다
        // 흐름이 같은 쪽에 둔 칸 줄 되돌림(옛 캐시, TableFlow.stale)은 빼고 센다(hwpx/page-boundary.ts 와 같다)
        const counted = flow && flow.pages > 0 && flow.stale && !flow.rolled && 2 * flow.stale <= breaks && flow.pages < breaks ? Math.max(flow.pages, breaks - flow.stale) : breaks
        const span = Math.max(counted, placed?.shift ?? 0, flow?.pages ?? 0) + spill
        if (flow && flow.pages > 0 && flow.pages >= counted) {
          rowPages.set(k, flow.rowPage.map(d => base + d))
          if (flow.rowEnd.some((d, r) => d > flow.rowPage[r])) rowEnds.set(k, flow.rowEnd.map(d => base + d))
          applyLineMarks(ft!, flow, base, rowPages, cellPages)
          if (breaks === flow.pages) hwp5CellParaPages(records, k + 1, ce, base, cellPages, rowPages, ctrlPages, flow.rowPage)
        }
        // [0, 0] 줄까지 세어 흐름보다 쪽이 많은 표: 행 쪽은 칸 되돌림으로(resetRowPages)
        else if (textZero && span > 0) {
          rowPages.set(k, zeroRows.start.map(d => base + d))
          if (zeroRows.end.some((d, r) => d > zeroRows.start[r])) rowEnds.set(k, zeroRows.end.map(d => base + d))
        }
        // 여러 쪽에 걸치는데 행 쪽을 모르는 표: 빈 목록 → 칸에 짐작 표시만(행별 쪽 범위, #373)
        else if (span > 0) rowPages.set(k, [])
        // 이 문단에서 이미 더한 쪽(앞 표) 뒤로 늘어난 만큼만
        const pages = base + span - startPage - intraAdd
        if (pages > 0) {
          if (body <= 0 || tablePushesText(r.data, bodyW)) {
            intraAdd += pages
            // 첫 줄이 표 아래(표에 밀린 앵커 줄)면 문단 줄은 모두 표가 끝난 쪽부터다(hwpx/page-boundary.ts 와 같다)
            if (ft && pushed) lineShift += pages
            // 같은 문단의 다음 표는 이 표가 끝난 쪽에서(바닥을 알면 그 아래에서) 시작한다
            chain = { page: base + span, y: flow && flow.pages === span ? flow.end : undefined }
            if (!breaks && flow) pending = { end: base + flow.pages, y: flow.end, synthetic: flow.synthetic, carry: flow.carry ?? 0, ...(flow.rowPage[0] > 0 ? { movedFrom: firstV } : {}) }
          } else floatEnd = Math.max(floatEnd, base + span)
        }
        // 쌓은 표는 쪽을 넘지 않아도 다음 표가 그 아래에서 시작한다
        else if (stack && flow) chain = { page: base + flow.pages, y: flow.pages ? flow.end : flow.end + ft!.outBottom }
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
    // 넘친 한 줄 문단(뒤 문단이 쪽을 넘긴다)은 다음 쪽(hwpx/page-boundary.ts 와 같다)
    if (overflowAhead && !brokeByExplicit && paraPg === startPage) paraPg = startPage + 1
    pageAtPara.push(paraPg)
    first = false
    if (stacked?.moved && chain) cur = paraPg
    else if (intraAdd > 0) {
      cur += intraAdd
      suppressMidReset = true
    }
    i = j
  }
  // 구역 끝까지 쪽을 넘기지 않았어도 미룬 표는 다음 쪽을 차지한다
  if (deferPages) floatEnd = Math.max(floatEnd, cur + deferPages)

  if (rf) {
    cur = rf.page
    floatEnd = Math.max(floatEnd, rf.floatEnd)
    if (rf.unmeasuredFrom !== undefined) cacheGapFrom ??= rf.unmeasuredFrom
  }
  if (localCols) {
    const pg = (d: number): number => Math.floor(d / localCols)
    pageAtPara.forEach((d, n) => { pageAtPara[n] = pg(d) })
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
    usable: pageAtPara.length > 0 && parasWithSegs === pageAtPara.length && !staleTopCache(records, body),
  }
}

/** hwpx/page-boundary.ts staleTopCache 와 같은 판정(문단 나눔 종류 bit2 쪽·bit3 단 나누기, 글자처럼 취급하는 표·그리기 개체 높이 @20) */
function staleTopCache(records: HwpRecord[], body: number): boolean {
  if (body <= 0) return false
  let run = 0, sum = 0
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]
    if (rec.tagId !== TAG_PARA_HEADER || rec.level !== 0) continue
    let j = i + 1
    while (j < records.length && records[j].level > 0) j++
    let firstV = Number.NaN, end = 0, tallest = 0
    for (let k = i + 1; k < j; k++) {
      const r = records[k]
      if (r.tagId === TAG_PARA_LINE_SEG && r.level === 1 && r.data.length >= 36) {
        if (Number.isNaN(firstV)) firstV = r.data.readInt32LE(4)
        const o = r.data.length - 36
        end = r.data.readInt32LE(o + 4) + r.data.readInt32LE(o + 8) + r.data.readInt32LE(o + 20)
      } else if (r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 24
        && OBJECT_CTRLS.has(normalizeCtrlId(r.data.readUInt32LE(0))) && (r.data.readUInt32LE(4) & 1) === 1) {
        tallest = Math.max(tallest, r.data.readUInt32LE(20))
      }
    }
    i = j - 1
    if (Number.isNaN(firstV)) continue
    const divideSort = rec.data.length >= 12 ? rec.data.readUInt8(11) : 0
    if (firstV !== 0 || (divideSort & 0x0c) !== 0) { run = 0; sum = 0; continue }
    if (run >= 4 && sum <= body / 2) return true
    sum += Math.max(end, tallest)
    run++
  }
  return false
}

/** records[i] 에서 시작하는 최상위 문단이 개체 없는 글 문단인가 (앞 앵커 문단의 줄 자리, hwp-page-reflow.ts) */
function plainPara(records: HwpRecord[], i: number): boolean {
  if (i >= records.length || records[i].tagId !== TAG_PARA_HEADER || records[i].level !== 0) return false
  let text = false
  for (let k = i + 1; k < records.length && records[k].level > 0; k++) {
    const r = records[k]
    if (r.level !== 1) continue
    if (r.tagId === TAG_PARA_TEXT) text ||= recordText(r.data).trim() !== ""
    else if (r.tagId === TAG_CTRL_HEADER && r.data.length >= 4 && OBJECT_CTRLS.has(normalizeCtrlId(r.data.readUInt32LE(0)))) return false
  }
  return text
}

/** 확장 컨트롤 문자(CTRL_HEADER 와 차례로 짝, 8 WCHAR): 구역·단 정의, 필드 시작, 표·그리기 개체, 머리말·각주 등 */
const EXTENDED_CTRL = new Set([1, 2, 3, 11, 12, 14, 15, 16, 17, 18, 21, 22, 23])

/** PARA_TEXT 에서 n 번째(0부터) 확장 컨트롤 문자의 글자 자리(WCHAR). 줄 textpos 와 같은 단위. 없으면 -1 */
function ctrlCharPos(data: Buffer, n: number): number {
  let seen = 0
  for (let o = 0; o + 1 < data.length;) {
    const c = data.readUInt16LE(o)
    if (c < 32 && EXTENDED_CTRL.has(c)) { if (seen++ === n) return o / 2 }
    o += c >= 32 || c === 0 || c === 10 || c === 13 || (c >= 24 && c <= 31) ? 2 : 16
  }
  return -1
}

/** PARA_TEXT 글. 제어 문자는 뺀다(확장·인라인 컨트롤은 8 WCHAR). 한컴 접힘 PUA 는 body.ts 처럼 본디 코드로 편다 */
function recordText(data: Buffer): string {
  let s = ""
  for (let o = 0; o + 1 < data.length;) {
    const c = data.readUInt16LE(o)
    if (c >= 32) { s += unfoldHancomPua(c); o += 2; continue }
    o += c === 0 || c === 10 || c === 13 || (c >= 24 && c <= 31) ? 2 : 16
  }
  return s
}

/** 표가 뒤 글을 표 아래로 미는지(hwpx/page-boundary.ts tablePushesText 와 같다). 공통 속성 bit 0 글자처럼 취급, bit 3~4 vertRelTo(2·3 문단),
 *  bit 21~23 배치(0 어울림·1 위아래·2 글 뒤·3 글 앞), bit 10~12 가로 정렬 */
function tablePushesText(c: Buffer, bodyW: number): boolean {
  if (c.length < 36) return true
  const attr = c.readUInt32LE(4)
  if ((attr & 1) !== 0) return true
  if (((attr >>> 3) & 3) < 2) return false
  const wrap = (attr >>> 21) & 7, align = (attr >>> 10) & 7
  if (wrap === 1) return true
  if (wrap !== 0) return false
  const w = c.readUInt32LE(16), ho = c.readInt32LE(12)
  const x0 = align === 2 || align === 4 ? bodyW - ho - w : align === 1 ? (bodyW - w) / 2 + ho : ho
  return sideGap(x0 - c.readUInt16LE(28), x0 + w + c.readUInt16LE(30), bodyW) < SIDE_GAP_MIN
}

/**
 * 빈 앵커 줄만 다음 쪽으로 넘어갔나 볼 표(#381, hwpx/page-boundary.ts anchorAloneOnNextPage 와 같은 조건): 공통 속성 bit3-4 문단 기준·bit5-7 위 정렬·
 * bit13 본문 안(flowWithText)·bit18-19 절대 높이·bit21-23 위아래 배치, 세로 오프셋 0, 칸 간격(TABLE u16@8) 0
 */
function plainAnchorTable(records: HwpRecord[], k: number, ce: number): boolean {
  const c = records[k].data
  if (c.length < 36) return false
  const a = c.readUInt32LE(4)
  if (((a >>> 3) & 3) !== 2 || ((a >>> 5) & 7) !== 0 || ((a >>> 13) & 1) !== 1 || ((a >>> 18) & 3) !== 2 || ((a >>> 21) & 7) !== 1 || c.readInt32LE(8) !== 0) return false
  const tbl = records.slice(k + 1, ce).find(r => r.tagId === TAG_TABLE && r.level === records[k].level + 1 && r.data.length >= 10)
  return !!tbl && tbl.data.readUInt16LE(8) === 0
}

/**
 * 쪽 흐름에 넣을 본문 표: hwpx/page-boundary.ts hwpxFlowTable 과 같은 조건. 레코드 배치는 render/hwp5-scene.ts 머리 주석:
 * CTRL_HEADER 공통 속성 attr u32@4(bit0 글자처럼 취급·bit3-4 vertRelTo·bit10-12 horzAlign·bit21-23 textWrap)·vertOffset i32@8·horzOffset@12·
 * width u32@16·height@20·바깥 여백 u16×4@28, TABLE rows u16@4·cols@6, 칸 LIST_HEADER attr u32@4(bit18 머리 칸)·col@8·row@10·cs@12·rs@14·
 * w u32@16·h@20·여백 u16×4@24. 칸 직접 문단은 LIST_HEADER 와 같은 레벨, 그 글·줄은 한 레벨 아래
 */
function hwp5FlowTable(records: HwpRecord[], k: number, ce: number, depth = 0, charSize?: (id: number) => number | undefined): (FlowTable & { vertOffset: number }) | null {
  const c = records[k].data
  if (c.length < 36) return null
  const attr = c.readUInt32LE(4)
  if ((attr & 1) !== 0 || ((attr >>> 3) & 3) < 2) return null
  // 칸 안 중첩 표(depth > 0)는 높이만 잰다: 위아래 배치만, 나눔 설정은 보지 않는다(hwpx/page-boundary.ts 와 같다)
  if (depth > 0 && ((attr >>> 21) & 7) !== 1) return null
  const level = records[k].level + 1
  const ti = findDirectTable(records, k + 1, ce, level)
  if (ti < 0 || records[ti].data.length < 8) return null
  const tattr = records[ti].data.readUInt32LE(0)
  if ((tattr & 3) === 0 && depth === 0) return null
  const cells: FlowCellInput[] = []
  let rows = records[ti].data.readUInt16LE(4)
  for (let x = ti + 1; x < ce; x++) {
    const lh = records[x]
    if (lh.tagId !== TAG_LIST_HEADER || lh.level !== level || lh.data.length < 32) continue
    const d = lh.data
    const row = d.readUInt16LE(10), rowSpan = Math.max(1, d.readUInt16LE(14))
    rows = Math.max(rows, row + rowSpan)
    const cellEnd = findCellEnd(records, x, ce, level)
    const paras: FlowCellInput["paras"] = []
    for (let y = x + 1; y < cellEnd; y++) {
      const q = records[y]
      if (q.tagId === TAG_PARA_HEADER && q.level === level) paras.push({ text: "", segs: [] })
      else if (q.level === level + 1 && paras.length) {
        const para = paras[paras.length - 1]
        if (q.tagId === TAG_CTRL_HEADER && depth < 3 && q.data.length >= 4 && normalizeCtrlId(q.data.readUInt32LE(0)) === CTRL_ID_TBL) {
          let e = y + 1
          while (e < cellEnd && records[e].level > q.level) e++
          const nested = hwp5FlowTable(records, y, e, depth + 1)
          if (nested) (para.nest ??= []).push(nested)
          // 글자처럼 놓은 표: 칸 문단 쪽을 그 표 행에도 단다(TABLE 레코드 행 수 u16@4)
          const nti = q.data.length >= 8 && (q.data.readUInt32LE(4) & 1) === 1 ? findDirectTable(records, y + 1, e, q.level + 1) : -1
          if (nti >= 0 && records[nti].data.length >= 8) (para.inline ??= []).push({ key: y, rows: records[nti].data.readUInt16LE(4) })
        }
        if (q.tagId === TAG_PARA_TEXT) para.text += recordText(q.data)
        else if (q.tagId === TAG_PARA_LINE_SEG) for (let off = 0; off + 36 <= q.data.length; off += 36) {
          para.segs.push({ v: q.data.readInt32LE(off + 4), vs: q.data.readInt32LE(off + 8), th: q.data.readInt32LE(off + 12), sp: q.data.readInt32LE(off + 20), hs: q.data.readInt32LE(off + 28) })
        }
        // 글자 모양(자리 u32·모양 id u32 쌍)의 가장 큰 글자 크기: 줄 정보 없는 칸의 높이 근거를 따질 때 쓴다(unsizedRowsMatter)
        else if (q.tagId === TAG_CHAR_SHAPE && charSize) for (let off = 0; off + 8 <= q.data.length; off += 8) {
          const size = charSize(q.data.readUInt32LE(off + 4)) ?? 0
          if (size > (para.size ?? 0)) para.size = size
        }
      }
    }
    // 칸 여백은 속성 bit 16(칸 여백 지정, 짝 HWPX tc hasMargin: pairs 10쌍·별표 1쌍 칸 3,766개에서 어긋남 없음)이 설 때만, 아니면 표 안 여백(TABLE u16×4@10).
    // 0xFFFF(-1) 도 표 안 여백
    const tm = records[ti].data, own = ((d.readUInt32LE(4) >>> 16) & 1) === 1
    const mv = (o: number, t: number): number => {
      const v = d.readUInt16LE(o)
      return own && v < 0x8000 ? v : tm.length >= t + 2 && tm.readUInt16LE(t) < 0x8000 ? tm.readUInt16LE(t) : 141
    }
    cells.push({
      row, rowSpan, height: d.readUInt32LE(20), textWidth: d.readUInt32LE(16) - mv(24, 10) - mv(26, 12),
      marginT: mv(28, 14), marginB: mv(30, 16), header: ((d.readUInt32LE(4) >>> 18) & 1) === 1, paras, key: x,
    })
    x = cellEnd - 1
  }
  return {
    key: k, rows, cells, cellSplit: (tattr & 3) >= 2, repeatHeader: ((tattr >>> 2) & 1) === 1,
    outTop: c.readUInt16LE(32), outBottom: c.readUInt16LE(34), declared: c.readUInt32LE(20),
    vertOffset: Math.max(0, c.readInt32LE(8)),
  }
}
