/**
 * HWP5 쪽 경계 프리패스(page-boundary.ts)의 개체 컨트롤 ID 와 한컴 캐시일 수 없는 최상위 줄 판정(staleTopCache·overrunTopCache).
 */

import type { HwpRecord } from "./record.js"
import { TAG_PARA_HEADER, TAG_PARA_LINE_SEG, TAG_CTRL_HEADER } from "./record.js"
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

/** hwpx/page-boundary.ts staleTopCache 와 같은 판정(문단 나눔 종류 bit2 쪽·bit3 단 나누기, 글자처럼 취급하는 표·그리기 개체 높이 @20) */
export function staleTopCache(records: HwpRecord[], body: number): boolean {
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

/** hwpx/page-boundary.ts overrunTopCache 와 같은 판정: 되돌아가지 않고 본문 높이를 넘는 최상위 줄이 연달아 셋 이상, 본문 두 배 너머까지 */
export function overrunTopCache(records: HwpRecord[], body: number): boolean {
  if (body <= 0) return false
  let over = 0
  for (const r of records) if (r.tagId === TAG_PARA_LINE_SEG && r.level === 1) for (let off = 0; off + 36 <= r.data.length; off += 36) {
    const v = r.data.readInt32LE(off + 4)
    over = v > body ? over + 1 : 0
    if (over >= 3 && v > 2 * body) return true
  }
  return false
}
