/**
 * HWP5 쪽 경계 프리패스(page-boundary.ts)가 쓰는 표 레코드 읽기: 쪽 흐름에 넣을 표(hwp5FlowTable), 표가 뒤 글을 미는지, 빈 앵커 줄 넘김(#381),
 * 문단 글·확장 컨트롤 자리.
 */

import type { HwpRecord } from "./record.js"
import { TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE, TAG_PARA_LINE_SEG, TAG_CTRL_HEADER, TAG_LIST_HEADER, TAG_TABLE, unfoldHancomPua } from "./record.js"
import { normalizeCtrlId } from "./body-ctrl.js"
import { sideGap, SIDE_GAP_MIN, type FlowTable, type FlowCellInput } from "../hwp-table-page.js"
import { tooManyRows } from "../hwp-table-lines.js"
import { CTRL_ID_GSO, CTRL_ID_TBL, OBJECT_CTRLS } from "./page-stale.js"

/** 표 컨트롤 범위에서 직계 TABLE 레코드 자리(없으면 -1) */
export function findDirectTable(records: HwpRecord[], start: number, end: number, level: number): number {
  for (let i = start; i < end; i++) {
    if (records[i].tagId === TAG_TABLE && records[i].level === level) return i
  }
  return -1
}

/** 칸 LIST_HEADER(level) 뒤의 칸 끝 자리: body.ts parseTableControl 과 같은 경계(다음 LIST_HEADER·TABLE 또는 상위 레벨) */
export function findCellEnd(records: HwpRecord[], lhIdx: number, end: number, level: number): number {
  let j = lhIdx + 1
  while (j < end) {
    const r = records[j]
    if (r.level < level) break
    if (r.level === level && (r.tagId === TAG_LIST_HEADER || r.tagId === TAG_TABLE)) break
    j++
  }
  return j
}

/** records[i] 에서 시작하는 최상위 문단이 개체 없는 글 문단인가 (앞 앵커 문단의 줄 자리, hwp-page-reflow.ts) */
export function plainPara(records: HwpRecord[], i: number): boolean {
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
export function ctrlCharPos(data: Buffer, n: number): number {
  let seen = 0
  for (let o = 0; o + 1 < data.length;) {
    const c = data.readUInt16LE(o)
    if (c < 32 && EXTENDED_CTRL.has(c)) { if (seen++ === n) return o / 2 }
    o += c >= 32 || c === 0 || c === 10 || c === 13 || (c >= 24 && c <= 31) ? 2 : 16
  }
  return -1
}

/** PARA_TEXT 글. 제어 문자는 뺀다(확장·인라인 컨트롤은 8 WCHAR). 한컴 접힘 PUA 는 body.ts 처럼 본디 코드로 편다 */
export function recordText(data: Buffer): string {
  let s = ""
  for (let o = 0; o + 1 < data.length;) {
    const c = data.readUInt16LE(o)
    if (c >= 32) { s += unfoldHancomPua(c); o += 2; continue }
    o += c === 0 || c === 10 || c === 13 || (c >= 24 && c <= 31) ? 2 : 16
  }
  return s
}

/** 문단 records[i, j) 에 앵커한, 쪽 아래에 붙인 위아래 배치 개체가 본문 바닥에서 차지하는 높이. 없으면 0 (hwpx/page-flow-table.ts 와 같다). 공통 속성
 *  bit 0 글자처럼 취급, bit 3~4 vertRelTo(1 쪽), bit 5~7 세로 정렬(2 아래), bit 21~23 배치(1 위아래) */
export function pageBottomReserve(records: HwpRecord[], i: number, j: number): number {
  let h = 0
  for (let k = i + 1; k < j; k++) {
    const { tagId, level, data: c } = records[k]
    if (tagId !== TAG_CTRL_HEADER || level !== 1 || c.length < 36 || !OBJECT_CTRLS.has(normalizeCtrlId(c.readUInt32LE(0)))) continue
    const a = c.readUInt32LE(4)
    if ((a & 1) !== 0 || ((a >>> 3) & 3) !== 1 || ((a >>> 5) & 7) !== 2 || ((a >>> 21) & 7) !== 1) continue
    h = Math.max(h, c.readInt32LE(8) + c.readUInt32LE(20) + c.readInt16LE(32) + c.readInt16LE(34))
  }
  return h
}

/** 표가 뒤 글을 표 아래로 미는지(hwpx/page-boundary.ts tablePushesText 와 같다). 공통 속성 bit 0 글자처럼 취급, bit 3~4 vertRelTo(2·3 문단),
 *  bit 21~23 배치(0 어울림·1 위아래·2 글 뒤·3 글 앞), bit 10~12 가로 정렬 */
export function tablePushesText(c: Buffer, bodyW: number): boolean {
  if (c.length < 36) return true
  const attr = c.readUInt32LE(4)
  if ((attr & 1) !== 0) return true
  if (((attr >>> 3) & 3) < 2) return false
  const wrap = (attr >>> 21) & 7, align = (attr >>> 10) & 7
  if (wrap === 1) return true
  if (wrap !== 0) return false
  const w = c.readUInt32LE(16), ho = c.readInt32LE(12)
  const x0 = align === 2 || align === 4 ? bodyW - ho - w : align === 1 ? (bodyW - w) / 2 + ho : ho
  return sideGap(x0 - c.readInt16LE(28), x0 + w + c.readInt16LE(30), bodyW) < SIDE_GAP_MIN
}

/**
 * 빈 앵커 줄만 다음 쪽으로 넘어갔나 볼 표(#381, hwpx/page-boundary.ts anchorAloneOnNextPage 와 같은 조건): 공통 속성 bit3-4 문단 기준·bit5-7 위 정렬·
 * bit13 본문 안(flowWithText)·bit18-19 절대 높이·bit21-23 위아래 배치, 세로 오프셋 0, 칸 간격(TABLE u16@8) 0
 */
export function plainAnchorTable(records: HwpRecord[], k: number, ce: number): boolean {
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
export function hwp5FlowTable(records: HwpRecord[], k: number, ce: number, depth = 0, charSize?: (id: number) => number | undefined, numberPara?: (shapeId: number) => boolean, cellW?: number): (FlowTable & { vertOffset: number; pageRel?: boolean }) | null {
  const c = records[k].data
  if (c.length < 36) return null
  const attr = c.readUInt32LE(4)
  // 쪽 기준(bit 3~4 = 1) 위 정렬(bit 5~7 = 0) 위아래 배치 표도 흘린다(hwpx/page-flow-table.ts 와 같다)
  const pageRel = depth === 0 && ((attr >>> 3) & 3) === 1 && ((attr >>> 5) & 7) === 0 && ((attr >>> 21) & 7) === 1
  if ((attr & 1) !== 0 || (((attr >>> 3) & 3) < 2 && !pageRel)) return null
  // 칸 안 중첩 표(depth > 0)는 높이만 잰다: 위아래 배치와 옆에 글 들 자리가 없는 어울림(cellW = 칸 글 폭)만, 나눔 설정은 보지 않는다
  // (hwpx/page-boundary.ts 와 같다. rhwp issue6764 1613000 항공교통관제사 보고서 한컴 2020 PDF 59쪽: 칸 폭을 다 쓰는 어울림 11×4 표의 행 높이
  // 합 17862 가 저장 높이 6006 보다 커 바깥 1×1 표가 다음 쪽으로 넘어간다)
  if (depth > 0 && ((attr >>> 21) & 7) !== 1 && !(((attr >>> 21) & 7) === 0 && cellW !== undefined && tablePushesText(c, cellW))) return null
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
    // 칸 여백은 속성 bit 16(칸 여백 지정, 짝 HWPX tc hasMargin: pairs 10쌍·별표 1쌍 칸 3,766개에서 어긋남 없음)이 설 때만, 아니면 표 안 여백(TABLE u16×4@10).
    // 0xFFFF(-1) 도 표 안 여백
    const tm = records[ti].data, own = ((d.readUInt32LE(4) >>> 16) & 1) === 1
    const mv = (o: number, t: number): number => {
      const v = d.readUInt16LE(o)
      return own && v < 0x8000 ? v : tm.length >= t + 2 && tm.readUInt16LE(t) < 0x8000 ? tm.readUInt16LE(t) : 141
    }
    const textWidth = d.readUInt32LE(16) - mv(24, 10) - mv(26, 12)
    const paras: FlowCellInput["paras"] = []
    for (let y = x + 1; y < cellEnd; y++) {
      const q = records[y]
      // 문단 모양(PARA_HEADER u16@8)이 번호 문단인가(staleNumberCell)
      if (q.tagId === TAG_PARA_HEADER && q.level === level) paras.push({ text: "", segs: [], ...(q.data.length >= 10 && numberPara?.(q.data.readUInt16LE(8)) ? { number: true as const } : {}) })
      else if (q.level === level + 1 && paras.length) {
        const para = paras[paras.length - 1]
        if (q.tagId === TAG_CTRL_HEADER && depth < 3 && q.data.length >= 4 && normalizeCtrlId(q.data.readUInt32LE(0)) === CTRL_ID_TBL) {
          let e = y + 1
          while (e < cellEnd && records[e].level > q.level) e++
          const nested = hwp5FlowTable(records, y, e, depth + 1, undefined, undefined, textWidth)
          if (nested) (para.nest ??= []).push(nested)
          // 문단 기준 글자처럼 아닌 어울림·위아래 배치 표의 저장 아래 끝(FlowPara.ext)
          const qa = q.data.length >= 36 ? q.data.readUInt32LE(4) : 1
          if ((qa & 1) === 0 && ((qa >>> 3) & 3) === 2 && ((qa >>> 21) & 7) <= 1 && q.data.readUInt32LE(20) < 2 ** 31)
            para.ext = Math.max(para.ext ?? 0, Math.max(0, q.data.readInt32LE(8)) + q.data.readInt16LE(32) + q.data.readUInt32LE(20) + q.data.readInt16LE(34))
          // 글자처럼 놓은 표: 칸 문단 쪽을 그 표 행에도 단다(TABLE 레코드 행 수 u16@4)
          const nti = q.data.length >= 8 && (q.data.readUInt32LE(4) & 1) === 1 ? findDirectTable(records, y + 1, e, q.level + 1) : -1
          if (nti >= 0 && records[nti].data.length >= 8) {
            const rows = records[nti].data.readUInt16LE(4), cells = records.slice(nti, e).filter(r => r.tagId === TAG_LIST_HEADER && r.level === q.level + 1).length
            if (!tooManyRows(rows, cells)) (para.inline ??= []).push({ key: y, rows })
          }
        }
        // 문단 기준(bit 3~4 = 2) 위아래 배치(bit 21~23 = 1) 그림·도형(글자처럼 아님): 세로 오프셋 i32@8·높이 u32@20·바깥 위아래 여백 u16@32·34.
        // 캡션 있는 개체(바로 아래 수준 LIST_HEADER)는 뺀다(rhwp issue1949 한컴 PDF 115쪽: 캡션 단 그림 둘 뒤 줄이 그림 높이를 담지 않아도 그대로)
        if (q.tagId === TAG_CTRL_HEADER && q.data.length >= 36 && normalizeCtrlId(q.data.readUInt32LE(0)) === CTRL_ID_GSO && records[y + 1]?.tagId !== TAG_LIST_HEADER) {
          const a = q.data.readUInt32LE(4)
          if ((a & 1) === 0 && ((a >>> 3) & 3) === 2 && ((a >>> 21) & 7) === 1 && q.data.readUInt32LE(20) < 2 ** 31) {
            (para.objs ??= []).push({ vertOffset: Math.max(0, q.data.readInt32LE(8)), height: q.data.readUInt32LE(20), outTop: q.data.readInt16LE(32), outBottom: q.data.readInt16LE(34) })
          }
        }
        if (q.tagId === TAG_PARA_TEXT) para.text += recordText(q.data)
        else if (q.tagId === TAG_PARA_LINE_SEG) for (let off = 0; off + 36 <= q.data.length; off += 36) {
          para.segs.push({ v: q.data.readInt32LE(off + 4), vs: q.data.readInt32LE(off + 8), th: q.data.readInt32LE(off + 12), sp: q.data.readInt32LE(off + 20), hs: q.data.readInt32LE(off + 28), tp: q.data.readUInt32LE(off) })
        }
        // 글자 모양(자리 u32·모양 id u32 쌍)의 가장 큰 글자 크기: 줄 정보 없는 칸의 높이 근거를 따질 때 쓴다(unsizedRowsMatter)
        else if (q.tagId === TAG_CHAR_SHAPE && charSize) for (let off = 0; off + 8 <= q.data.length; off += 8) {
          const size = charSize(q.data.readUInt32LE(off + 4)) ?? 0
          if (size > (para.size ?? 0)) para.size = size
        }
      }
    }
    cells.push({
      row, rowSpan, height: d.readUInt32LE(20), textWidth,
      marginT: mv(28, 14), marginB: mv(30, 16), header: ((d.readUInt32LE(4) >>> 18) & 1) === 1, paras, key: x,
    })
    x = cellEnd - 1
  }
  if (tooManyRows(rows, cells.length)) return null
  return {
    key: k, rows, cells, cellSplit: (tattr & 3) >= 2, repeatHeader: ((tattr >>> 2) & 1) === 1,
    // 바깥 여백은 부호 있는 16비트다. −1(0xFFFF)을 65535 로 읽으면 행마다 본문을 넘어 표가 행 수만큼 쪽을 차지했다(rhwp issue9817 근로복지지표 보고서 한컴 2020 PDF 332쪽을 942쪽으로)
    outTop: c.readInt16LE(32), outBottom: c.readInt16LE(34), declared: c.readUInt32LE(20),
    vertOffset: Math.max(0, c.readInt32LE(8)),
    ...(pageRel ? { pageRel } : {}),
  }
}
