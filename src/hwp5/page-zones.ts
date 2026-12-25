/**
 * HWP 5 구역 중간 단 영역(다단 설정 나누기)의 줄을 쪽 좌표로 옮긴다(규칙은 hwp-column-zones.ts)
 */

import { placeColumnZones, type ZoneParagraph } from "../hwp-column-zones.js"
import type { HwpRecord } from "./record.js"
import { TAG_PARA_HEADER, TAG_PARA_LINE_SEG, TAG_CTRL_HEADER } from "./record.js"
import { normalizeCtrlId } from "./body-ctrl.js"
import { CTRL_ID_COLD, CTRL_ID_SECD } from "./page-stale.js"

/** 줄을 옮긴 레코드 사본(레코드 자리는 그대로), 다음 단으로 넘어간 줄(LINE_SEG 레코드 자리 → 줄 바이트 자리들), 최상위 문단마다 단 수. 그런 영역이 없으면 null */
export function placeZones(records: HwpRecord[], body: number, bodyW: number): { records: HwpRecord[]; turns: Map<number, Set<number>>; cols: number[] } | null {
  const paras: Array<ZoneParagraph & { at: Array<[number, number]> }> = []
  for (let i = 0; i < records.length; i++) {
    const r = records[i]
    if (r.level === 0 && r.tagId === TAG_PARA_HEADER) {
      const divide = r.data.length >= 12 ? r.data.readUInt8(11) : 0
      paras.push({ pageBreak: (divide & 0x04) !== 0, columnBreak: (divide & 0x08) !== 0, lines: [], at: [] })
    }
    const p = paras[paras.length - 1]
    if (r.level !== 1 || !p) continue
    if (r.tagId === TAG_CTRL_HEADER && r.data.length >= 8 && !p.columns && normalizeCtrlId(r.data.readUInt32LE(0)) === CTRL_ID_COLD) {
      const attr = r.data.readUInt16LE(4), n = Math.max(1, (attr >>> 2) & 0xff), gap = ((attr >>> 12) & 1) === 1 ? r.data.readInt16LE(6) : 0
      const w = (bodyW - gap * (n - 1)) / n
      p.columns = { n, w, balanced: (attr & 3) === 1, left: c => c * (w + gap) }
    } else if (r.tagId === TAG_PARA_LINE_SEG) for (let off = 0; off + 36 <= r.data.length; off += 36) {
      p.lines.push({ v: r.data.readInt32LE(off + 4), h: r.data.readInt32LE(off + 24), vs: r.data.readInt32LE(off + 8), hs: r.data.readInt32LE(off + 28) })
      p.at.push([i, off])
    }
  }
  // 구역 정의(secd): 속성 u32@4, 단 사이 간격 i16@8
  const secd = records.find(r => r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 10 && normalizeCtrlId(r.data.readUInt32LE(0)) === CTRL_ID_SECD)
  const placed = body > 0 && paras[0]?.columns ? placeColumnZones(paras[0].columns, paras, body, secd?.data.readInt16LE(8) ?? 0) : null
  if (!placed) return null
  const out = records.slice(), turns = new Map<number, Set<number>>()
  paras.forEach((p, n) => p.at.forEach(([k, off], l) => {
    const { v, h, turn } = placed[n][l]
    if (out[k] === records[k]) out[k] = { ...records[k], data: Buffer.from(records[k].data) }
    out[k].data.writeInt32LE(v, off + 4)
    out[k].data.writeInt32LE(h, off + 24)
    if (!turn) return
    const set = turns.get(k)
    if (set) set.add(off)
    else turns.set(k, new Set([off]))
  }))
  let n = 1
  return { records: out, turns, cols: paras.map(p => (n = p.columns?.n ?? n)) }
}
