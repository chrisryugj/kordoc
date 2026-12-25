/** HWP 5 구역 끝 미주가 놓이는 마지막 쪽(흐름 규칙은 hwp-end-notes.ts)과 문단에 단 각주 높이 */

import { endNoteStart, flowEndNotes, type EndNoteFloat, type EndNoteLine } from "../hwp-end-notes.js"
import { columnAt } from "../render/para-model.js"
import type { HwpRecord } from "./record.js"
import { TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_PARA_LINE_SEG, TAG_CTRL_HEADER, TAG_TABLE } from "./record.js"
import { CTRL_EN, CTRL_FN, normalizeCtrlId } from "./body-ctrl.js"
import { recordText } from "./page-flow-table.js"
import { CTRL_ID_COLD, CTRL_ID_TBL, OBJECT_CTRLS } from "./page-stale.js"
import { coldColumns } from "./page-zones.js"

const TAG_FOOTNOTE_SHAPE = 0x4a

/** 주석 모양(첫째 각주, 둘째 미주)의 구분선 위·아래 간격 i16@16·18 과 주석 사이 간격 i16@20 */
export function noteGaps(records: HwpRecord[], nth: 0 | 1): { above: number; below: number; between: number } | undefined {
  const d = records.filter(r => r.tagId === TAG_FOOTNOTE_SHAPE && r.data.length >= 22)[nth]?.data
  return d && { above: d.readInt16LE(16), below: d.readInt16LE(18), between: d.readInt16LE(20) }
}

/** 최상위 문단([from, to))에 단 각주마다 높이. 쪽에서 갈리는 떠 있는 표 칸의 각주는 어느 쪽 것인지 몰라 뺀다(hwpx/page-end-notes.ts 와 같다) */
export function footNoteHeights(records: HwpRecord[], from: number, to: number): number[] {
  const out: number[] = []
  let note: number | undefined, cut: number | undefined
  for (let k = from; k < to; k++) {
    const { level, tagId, data: d } = records[k]
    if (note !== undefined && level <= note) note = undefined
    if (cut !== undefined && level <= cut) cut = undefined
    const id = tagId === TAG_CTRL_HEADER && d.length >= 4 ? normalizeCtrlId(d.readUInt32LE(0)) : 0
    if (cut === undefined && id === CTRL_ID_TBL && d.length >= 8 && (d.readUInt32LE(4) & 1) === 0 && splits(records, k, to)) cut = level
    else if (cut === undefined && note === undefined && id === CTRL_FN) { note = level; out.push(0) }
    else if (note !== undefined && level === note + 2 && tagId === TAG_PARA_LINE_SEG) for (let o = 0; o + 36 <= d.length; o += 36) out[out.length - 1] = Math.max(out[out.length - 1], d.readInt32LE(o + 4) + d.readInt32LE(o + 12))
  }
  return out
}

/** 쪽 경계에서 나누는 표(속성 bit 0~1)인가 */
function splits(records: HwpRecord[], k: number, to: number): boolean {
  for (let i = k + 1; i < to && records[i].level > records[k].level; i++) if (records[i].level === records[k].level + 1 && records[i].tagId === TAG_TABLE) return records[i].data.length >= 4 && (records[i].data.readUInt32LE(0) & 3) !== 0
  return false
}

/**
 * endPages: 최상위 문단마다 끝난 쪽. end: 본문이 끝난 쪽, 단마다 0 부터 저장된 구역이면 단, 다시 흘린 구역이면 바닥. 미주가 없으면 end.page.
 * tablePages: 위가 top 인 표(records 의 k 째 컨트롤)가 넘기는 쪽 수
 */
export function endNotesPage(records: HwpRecord[], endPages: number[], end: { page: number; col?: number; y?: number }, body: number, bodyW: number, tablePages: (k: number, top: number) => number): number {
  const notes: EndNoteLine[][] = []
  let ord = -1, cold: Buffer | undefined, footed = false, last: Buffer | undefined
  /** 지금 읽는 미주의 레벨과 그 안 문단: 첫 줄, 글이나 글자처럼 놓은 개체가 있는가, 떠 있는 위아래 배치 개체 */
  let note: number | undefined, para: { first?: EndNoteLine; filled: boolean; floats: EndNoteFloat[] } | undefined
  const closePara = (): void => { if (para?.first && !para.filled && para.floats.length) para.first.floats = para.floats; para = undefined }
  for (const [k, r] of records.entries()) {
    if (note !== undefined && r.level <= note) { closePara(); note = undefined }
    const d = r.data, id = r.tagId === TAG_CTRL_HEADER && d.length >= 4 ? normalizeCtrlId(d.readUInt32LE(0)) : 0
    if (note !== undefined) {
      if (r.tagId === TAG_PARA_HEADER && r.level === note + 1) { closePara(); para = { filled: false, floats: [] } }
      else if (r.level !== note + 2 || !para) continue
      else if (r.tagId === TAG_PARA_TEXT) para.filled ||= recordText(d).trim() !== ""
      else if (r.tagId === TAG_PARA_LINE_SEG) for (let o = 0; o + 36 <= d.length; o += 36) {
        const l: EndNoteLine = { v: d.readInt32LE(o + 4), vs: d.readInt32LE(o + 12) || d.readInt32LE(o + 8), sp: d.readInt32LE(o + 20), h: d.readInt32LE(o + 24) }
        para.first ??= l
        notes[notes.length - 1].push(l)
      } else if (OBJECT_CTRLS.has(id) && d.length >= 36) {
        // 공통 속성 attr u32@4: bit 0 글자처럼 취급, bit 3~4 vertRelTo(2 문단), bit 13 본문 안(flowWithText), bit 21~23 배치(1 위아래). 세로 오프셋 i32@8, 높이 @20, 바깥 여백 위·아래 i16@32·34
        const a = d.readUInt32LE(4), omT = d.readInt16LE(32), at = d.readInt32LE(8)
        if (a & 1) para.filled = true
        else if (((a >>> 3) & 3) === 2 && ((a >>> 21) & 7) === 1) para.floats.push({
          at: (a >>> 13) & 1 ? Math.max(0, at) : at, h: omT + d.readInt32LE(20) + d.readInt16LE(34), ...(id === CTRL_ID_TBL ? { split: (top: number) => tablePages(k, top + omT) } : {}),
        })
      }
      continue
    }
    if (r.level === 0 && r.tagId === TAG_PARA_HEADER) ord++
    else if (r.level === 1 && r.tagId === TAG_PARA_LINE_SEG && d.length >= 36) last = d.subarray(d.length - d.length % 36 - 36)
    else if (id === CTRL_EN) { note = r.level; notes.push([]) }
    else if (id === CTRL_FN) footed ||= endPages[ord] === end.page
    else if (id === CTRL_ID_COLD && r.level === 1 && d.length >= 8) cold = d
  }
  closePara()
  if (!notes.length || !last || body <= 0) return end.page
  const gaps = noteGaps(records, 1), g = coldColumns(cold, bodyW)
  const start = endNoteStart({
    page: end.page, col: end.col ?? Math.min(g.n - 1, columnAt(g, last.readInt32LE(24))), y: end.y ?? last.readInt32LE(4) + last.readInt32LE(8),
  }, gaps ? gaps.above + gaps.below : 567, footed)
  return flowEndNotes(notes, start, g.n, body, gaps?.between ?? 283)
}
