/**
 * 체크형 글머리표 상자만 있는 칸("☐"·"☑")의 patch 규칙. HWPX·HWP 공용.
 *
 * 파서는 글이 없는 문단의 상자를 글로 내지만 문서에는 글이 없고 문단 모양이 상자를 찍는다. 그래서 이 칸은 빈칸과 같게 고친다: 쓴 글은 상자 뒤에
 * 들어가고, 상자를 켜거나 끄거나 지운 편집은 쓰지 않고 알린다. 상자를 글로 쓰면 문단 모양이 찍은 상자 옆에 하나 더 찍힌다
 */

import type { IRCell, PatchSkip } from "../types.js"
import { normForMatch, sanitizeText, stripHeadMarker, summarize } from "./markdown-units.js"
import { shownText, type ScanCell } from "./source-map.js"
import type { ScanCell5 } from "./hwp5-patch.js"

/** 글자·숫자가 아닌 기호 하나뿐인 칸 글이면 그 기호 */
const lone = (cell: IRCell | undefined): string => /^[^\p{L}\p{N}\s]$/u.exec(cell?.text.trim() ?? "")?.[0] ?? ""

/** 문단 하나뿐이고 글이 없는 칸에 파서가 낸 상자. 아니면 "" */
export function cellBox(irCell: IRCell | undefined, cell: ScanCell | undefined): string {
  return cell?.paragraphs.length === 1 && !cell.tables.length && !normForMatch(shownText(cell.paragraphs[0])) ? lone(irCell) : ""
}

export function cellBox5(irCell: IRCell | undefined, cell: ScanCell5 | undefined): string {
  return cell?.paras.length === 1 && !cell.tables.length && !cell.paras[0].ctrlMask && !normForMatch(cell.paras[0].rawText) ? lone(irCell) : ""
}

/** 상자만 있던 칸의 편집 글(평문이나 마크다운)에서 상자를 뗀 글. note 는 상자를 바꾸거나 지워 반영하지 않은 것 */
export function besideBox(box: string, edited: string): { text: string; note?: string } {
  const t = edited.trim(), head = [sanitizeText(box), box].find(b => b && t.startsWith(b)) ?? /^[□☐☑☒■✓✔√]/u.exec(t)?.[0]
  const rest = head ? t.slice(head.length).replace(/^(?:\s|<br\s*\/?>)+/i, "") : ""
  const r = stripHeadMarker(box, head ? `${head} ${rest}` : t)
  return r.note && !r.text ? { text: "", note: BOX_KEPT } : r
}
const BOX_KEPT = "문단 머리 기호(체크 상자)는 문단 모양이라 켜거나 끄거나 지우지 않음: 한/글에서 고르세요"

/** 칸 밖의 상자만 있는 문단을 고친 편집. 글로 찾으면 같은 글자를 쓴 다른 문단을 고친다 */
export function skipBoxPara(orig: { raw: string }, edited: { raw: string }, skipped: PatchSkip[]): 0 {
  skipped.push({ reasonCode: "HEAD_MARKER", reason: "글 없이 문단 머리 기호(체크 상자)만 있는 문단은 고치지 못함: 한/글에서 고치세요", before: summarize(orig.raw), after: summarize(edited.raw) })
  return 0
}
