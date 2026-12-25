/**
 * HWP5 쪽 경계 프리패스(page-boundary.ts)의 개체 컨트롤 ID 와 최상위 문단 줄 읽기(storedTops).
 */

import type { HwpRecord } from "./record.js"
import { objectHeight, type TopPara } from "../hwp-stale-cache.js"
import { TAG_PARA_HEADER, TAG_PARA_LINE_SEG, TAG_PARA_TEXT, TAG_CTRL_HEADER, extractText } from "./record.js"
import { normalizeCtrlId } from "./body-ctrl.js"

/** "tbl " 컨트롤 ID — LE 저장(" lbt")을 readUInt32LE로 읽은 BE 상수 (parser.ts CTRL_TBL과 동일) */
export const CTRL_ID_TBL = 0x74626c20
/** "gso " 그리기 개체 컨트롤 ID (body-ctrl.ts 와 같은 값) */
export const CTRL_ID_GSO = 0x67736f20
/** "cold" 단 정의 컨트롤 ID (body-ctrl.ts 와 같은 값) */
export const CTRL_ID_COLD = 0x636f6c64
/** "secd" 구역 정의 컨트롤 ID (body-ctrl.ts 와 같은 값) */
export const CTRL_ID_SECD = 0x73656364
/** 개체 공통 속성을 가진 컨트롤(표·그리기 개체·수식·OLE). 글자처럼 취급하면 높이가 줄 높이다 */
export const OBJECT_CTRLS = new Set([CTRL_ID_TBL, CTRL_ID_GSO, 0x65716564 /* "eqed" */, 0x6f6c6520 /* "ole " */])

/** 줄이 저장된 최상위 문단들 (hwp-stale-cache.ts). 문단 나눔 종류 bit2 쪽·bit3 단 나누기, 개체 속성 u32@4(bit 0 글자처럼, bit 3~4 세로 기준 2 = 문단)·
 *  세로 오프셋 i32@8·높이 u32@20 */
export function storedTops(records: HwpRecord[], sheet: { paper: number; body: number }): TopPara[] {
  const out: TopPara[] = []
  let head = true
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]
    if (rec.tagId !== TAG_PARA_HEADER || rec.level !== 0) continue
    const lines: number[] = []
    let j = i + 1, end = 0, inline = 0, floating = 0, zone = false, blank = true
    for (; j < records.length && records[j].level > 0; j++) {
      const r = records[j], d = r.data
      if (r.level !== 1) continue
      if (r.tagId === TAG_PARA_TEXT && blank) blank = extractText(d).trim() === ""
      else if (r.tagId === TAG_PARA_LINE_SEG) for (let o = 0; o + 36 <= d.length; o += 36) {
        lines.push(d.readInt32LE(o + 4))
        end = d.readInt32LE(o + 4) + d.readInt32LE(o + 8) + d.readInt32LE(o + 20)
      } else if (r.tagId === TAG_CTRL_HEADER && d.length >= 4) {
        const id = normalizeCtrlId(d.readUInt32LE(0))
        if (id === CTRL_ID_COLD) zone = !head
        if (!OBJECT_CTRLS.has(id) || d.length < 24) continue
        const a = d.readUInt32LE(4), h = objectHeight(d.readUInt32LE(20), (a >>> 18) & 3, sheet)
        if (a & 1) inline = Math.max(inline, h)
        else if (((a >>> 3) & 3) >= 2) floating = Math.max(floating, Math.max(0, d.readInt32LE(8)) + h)
      }
    }
    i = j - 1
    head = false
    if (lines.length) out.push({ lines, end, fresh: zone || (rec.data.length >= 12 && (rec.data.readUInt8(11) & 0x0c) !== 0), tallest: blank ? Math.max(inline, floating) : inline })
  }
  return out
}
