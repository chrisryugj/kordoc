/** 이웃한 HWP 문단 묶음의 글을 바뀐 낱말 자리만 고친다 (HWPX text-fallback 의 editRun 과 같은 일) */

import type { PatchCtx5 } from "./hwp5-edit-apply.js"
import type { HwpInsertStyle } from "./hwp5-char-shape.js"
import type { RawRecord, ScanPara5, SectionScan5 } from "./hwp5-patch.js"
import type { RawEdit } from "./inline-edit.js"
import { stageParaPatch } from "./hwp5-para-stage.js"
import { LINK_MARK } from "./link-fields.js"
import { keptRestyled, knownFlags, planRunEdits, prepareFallback, sameCellText, withoutDrawnHeads, type RunResult, type StyledText } from "./text-fallback.js"

export type ScanMark = Array<{ repl: SectionScan5["repl"]; inserts: SectionScan5["inserts"] }>
/** 지금까지 실은 편집. 뒤 편집이 실패하면 되돌린다 */
export const markScans = (scans: SectionScan5[]): ScanMark =>
  scans.map(s => ({ repl: new Map(s.repl), inserts: new Map([...s.inserts].map(([k, v]): [number, RawRecord[]] => [k, [...v]])) }))
export const restoreScans = (scans: SectionScan5[], mark: ScanMark): void => scans.forEach((s, i) => { s.repl = mark[i].repl; s.inserts = mark[i].inserts })

/** 묶음 run 의 글 o 를 e 로. 못 맞대거나 못 실으면 null(실은 것 없음) */
export function stageRun5(ctx: PatchCtx5, run: ScanPara5[], o: StyledText, e: StyledText): RunResult | null {
  const known = knownFlags(o), bare = withoutDrawnHeads(run.map(p => p.rawText), o, e), note = bare?.note
  if (bare) ({ o, e } = bare)
  if (note && sameCellText(o.plain, e.plain)) return { applied: 0, unstyled: false, note }
  const { origPlain, newPlain, opt } = prepareFallback(o.plain, e.plain)
  const plan = planRunEdits(run.map(p => p.rawText), origPlain, newPlain, opt)
  if (!plan) return null
  const mark = markScans(ctx.scans), linked = origPlain.includes(LINK_MARK)
  let unstyled = keptRestyled(origPlain, newPlain, o.flags, e.flags)
  for (let k = 0; k < run.length; k++) {
    if (!plan[k].length) continue
    const raw = run[k].rawText
    let next = "", at = 0
    /** next 의 글자마다 서식 비트 (새 글 자리만 쓰인다) */
    const flags: number[] = []
    const push = (s: string, from?: number): void => {
      next += s
      for (let i = 0; i < s.length; i++) flags.push(from === undefined ? 0 : e.flags[from + i] ?? 0)
    }
    const put: RawEdit[] = []
    for (const h of [...plan[k]].sort((a, b) => a.start - b.start)) {
      push(raw.slice(at, h.start))
      put.push({ start: h.start, end: h.end, text: h.text, at: next.length })
      push(h.text, h.at)
      at = h.end
    }
    push(raw.slice(at))
    // 줄바꿈 든 새 글은 통째 쓰기 경로라 앞뒤 공백을 그쪽이 붙인다
    const lead = next.includes("\n") ? next.length - next.trimStart().length : 0
    if (next.includes("\n")) next = next.trim()
    const style: HwpInsertStyle | undefined = ctx.charBook && { flags: flags.slice(lead), known, book: ctx.charBook }
    // 링크가 든 글은 맞댄 자리 그대로 싣는다: 다시 맞대면 링크 앞뒤에 넣는 글이 어느 쪽인지 잃는다
    const given = linked ? put.map(h => ({ ...h, at: h.at! - lead })) : undefined
    if (!stageParaPatch(ctx.scans[run[k].sectionIndex], run[k], next, () => 0, ctx.keepLineseg, raw, style, given)) {
      restoreScans(ctx.scans, mark)
      return null
    }
    if (style ? style.missed : flags.some(Boolean)) unstyled = true
  }
  return { applied: 1, unstyled, note }
}
