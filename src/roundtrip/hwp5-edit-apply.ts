/**
 * HWP5 패치의 수정 단위 적용(hwp5-patch.ts 에서 나눔): 바뀐 문단·헤딩 글 고치기, 각주 편집 준비,
 * GFM·HTML 표 칸 글과 칸 덩이 편집을 PARA_TEXT 패치로 바꾸기(`modifyUnit5`)
 * slop-gate: off (옮긴 줄의 원래 표기를 그대로 둔다)
 */

import type { IRBlock, IRCell, IRTable, PatchSkip, PatchSkipCode } from "../types.js"
import type { SkipFn } from "./skip-why.js"
import { textUnitStyled, fallbackText, tableUnitCells, hiddenCellEdits, HIDDEN_CELL_SKIP, fallbackScope } from "./patcher.js"
import { boxLinesChanged, type OrigUnit } from "./block-map.js"
import { cellParas5, stageCellLines, type CellLineStyles } from "./hwp5-cell-lines.js"
import { noteObjectMove, planCellEdit, skipObjectMove, type CellPlan } from "./cell-plan.js"
import { besideBox, cellBox5, skipBoxPara } from "./check-box.js"
import { cellHeads, headedCellEdit, newRowHeads, noteHeads, type CellHeads } from "./cell-heads.js"
import { stageTableRows, stageRowOps, rowOpsFromPairs, type RowTemplate } from "./hwp5-table-rows.js"
import { movedStarts, ROWSPAN_SKIP } from "./row-order.js"
import { findRuns, keptRestyled, knownFlags, planRunEdits, prepareFallback, sameCellText, styledText, type CellEdit, type StyledText } from "./text-fallback.js"
import { alignUnits, looseRaw, normForMatch, rereadsDifferent, REREAD_SKIP, parseGfmTable, summarize, isInlineColumnTable, oneCellLines, replicateTableToHtml, replicateHtmlTable, parseHtmlTable, htmlCellInnerToLines, literalMarks, extractTopLevelTables, stripHeadMarker, stripShownHeadMarker, isNotedLine, notelessCellLines, NOTED_LINES_SKIP, noScriptTags, scriptSpans, removeNoteMarks, splitCellNote, planNoteEdits, noteParaEdit, NOTE_TEXT_UNSUPPORTED, type MdUnit } from "./markdown-units.js"
import { markBreaks, breaksToLines } from "../table/break-marks.js"
import { CELL_BR, hasNonTextMarkup, MD_LINK } from "../table/md-escape.js"
import { cellMarkdown, patchColumnCells, stripCellTokens, extractCellTokens, extractImgTags, likeRowSpans, cellStyledLines, cellEmphasisMissed, cellLineRestyled, cellLinesRestyled, matchesOutsideNested, notelessCell, notelessText, oneCellChunk, CELL_COMPLEX_SKIP, EMPHASIS_NOTE, STYLE_ONLY_SKIP } from "./table-patch.js"
import { cellLineStyles, type HwpCharBook, type HwpInsertStyle } from "./hwp5-char-shape.js"
import { styledInline, flagsPerChar, restyledKept } from "./inline-edit.js"
import { stageParaPatch } from "./hwp5-para-stage.js"
import type { RawRecord, ScanPara5, ScanTable5, SectionScan5 } from "./hwp5-patch.js"
import type { ParaMapping5 } from "./hwp5-edit-map.js"

export interface PatchCtx5 {
  origBlocks: IRBlock[]
  paraMap: Map<number, ParaMapping5>
  scans: SectionScan5[]
  tableMap: Map<number, ScanTable5>
  skipped: PatchSkip[]
  keepLineseg: boolean
  /** DocInfo 글자 모양 책 — 새 글을 마크다운 서식대로 (hwp5-char-shape) */
  charBook?: HwpCharBook
}

function handleModified(orig: OrigUnit, edited: MdUnit, ctx: PatchCtx5): number {
  const block = ctx.origBlocks[orig.blockIdx]
  const skip = (reasonCode: PatchSkipCode, reason: string) => {
    ctx.skipped.push({ reasonCode, reason, before: summarize(orig.raw), after: summarize(edited.raw) })
    return 0
  }

  if (orig.role === "caption") return skip("CAPTION_EDIT", "표 캡션 수정은 미지원 (v1)")
  if (!block) return skip("SOURCE_MAP_MISS", "블록 매핑 실패")
  // 그림만 든 1×1·1열 표는 그림 유닛이다: 그 앞뒤에 글 줄을 더한 편집은 칸 편집으로 받는다
  const box = block.type === "table" && edited.kind === "text"
  if (orig.kind === "separator" || orig.kind === "image" && !box) return skip("UNSUPPORTED_BLOCK", "이미지/구분선 변경은 미지원")
  if (orig.fragment) return skip("PARA_SPLIT", "문단 분절(강제 줄바꿈/병합 유닛) — 부분 수정은 미지원 (v1)")

  if (block.type === "table" && block.table) {
    if (orig.kind !== edited.kind && !(box && orig.kind === "image")) return skip("BLOCK_KIND_CHANGE", "표 ↔ 비표 변경은 미지원 (표 구조 변경)")
    const scanTable = ctx.tableMap.get(orig.blockIdx)
    if (!scanTable) return skip("TABLE_MAP_MISS", "표 소스맵 매핑 실패 — 표 개수/구조 불일치로 신뢰 불가")
    if (orig.kind === "gfm-table") return patchGfmCells(block.table, scanTable, orig, edited, ctx, skip)
    if (orig.kind === "html-table") return patchHtmlCells5(block.table, scanTable, orig, edited, ctx, skip)
    return patchTextChunk5(block.table, scanTable, orig, edited, ctx, skip)
  }

  if ((block.type === "paragraph" || block.type === "heading") && orig.kind === "text") {
    if (edited.kind === "text") return patchParagraph(block, orig, edited, ctx, skip)
    // 문단→표 인플레이스 변환은 HWPX만 지원. HWP5 바이너리는 표 레코드 트리(+DocInfo
    // borderFill) 삽입이 무손실 게이트와 충돌하므로 미지원 — 대안을 안내하고 skip.
    if (edited.kind === "gfm-table" || edited.kind === "html-table") {
      return skip("BLOCK_KIND_CHANGE", "HWP5(.hwp) 바이너리는 문단→표 인플레이스 변환 미지원 — generate로 새 문서를 만들거나, HWPX(.hwpx)로 저장 후 patch하세요")
    }
  }

  return skip("BLOCK_KIND_CHANGE", "지원하지 않는 블록 유형 변경")
}

/**
 * 변경 유닛 — 좌표 경로(handleModified)가 한 건도 못 고쳤으면 그 경로의 스테이징·건너뜀을 되돌리고 원문 글을 문단에서 찾아
 * 바뀐 자리만 고친다(text-fallback). 문단·글자 모양은 원문 그대로고 새 글만 마크다운 서식대로 넣는다. 빈 칸 채우기는 좌표 경로만 한다
 */
export function modifyUnit5(oi: number, orig: OrigUnit, edited: MdUnit, ctx: PatchCtx5, unitKeys: string[], units: OrigUnit[]): number {
  if (ctx.origBlocks[orig.blockIdx]?.headOnly) return skipBoxPara(orig, edited, ctx.skipped)
  const snapshot = () => ctx.scans.map(s => ({ repl: new Map(s.repl), inserts: new Map([...s.inserts].map(([k, v]): [number, RawRecord[]] => [k, [...v]])) }))
  const restore = (snap: ReturnType<typeof snapshot>) => ctx.scans.forEach((s, i) => { s.repl = snap[i].repl; s.inserts = snap[i].inserts })
  const before = snapshot()
  const skipSnap = ctx.skipped.length
  const n = handleModified(orig, edited, ctx)
  const fresh = ctx.skipped.slice(skipSnap)
  if (n > 0 || fresh.length === 0 || fresh.every(s => s.partial)) return n
  // 머리 기호만 바꾼 칸은 문서에 없는 글을 바꾼 것이라 글 찾기가 그 자리의 본문을 고친다("2. 공동" → "7. 공동" 이 "2. 7공동")
  if (fresh.some(s => s.reasonCode === "HEAD_MARKER")) return n
  if (orig.kind !== edited.kind || orig.kind === "separator" || orig.kind === "image") return n
  if (boxLinesChanged(orig, edited, ctx.origBlocks[orig.blockIdx])) return n
  // 첨자를 바꾼 편집은 글 찾기가 태그를 걷고 평문으로 써 "10<sup>4</sup>" 가 "104" 가 된다: 좌표 경로의 건너뜀을 그대로 둔다
  if (scriptSpans(orig.raw) !== scriptSpans(edited.raw)) return n
  const after = snapshot()
  restore(before)

  // 글로 찾을 범위: 앞뒤로 원문 자리(문단 머리·표 레코드)를 아는 블록 사이 (HWPX patcher 와 같다). 문서 전체에서 찾으면
  // 같은 글이 든 다른 표 칸·머리말을 고쳤다 (48차 리뷰)
  const range = fallbackScope(oi, units, unitKeys, ctx.scans.flatMap(s => s.paras), p => p.headerIdx, u => {
    const t = ctx.origBlocks[u.blockIdx]?.type === "table" ? ctx.tableMap.get(u.blockIdx) : undefined
    if (t) {
      // 앞 경계로 쓸 때는 표 레코드 묶음의 끝 뒤부터 (그 표의 칸 문단은 표 블록 몫)
      const recs = ctx.scans[t.sectionIndex].records
      let end = t.tableIdx
      while (end + 1 < recs.length && recs[end + 1].level >= recs[t.tableIdx].level) end++
      return [t.sectionIndex, t.tableIdx, end]
    }
    const p = ctx.paraMap.get(u.blockIdx)?.para
    return p && [p.sectionIndex, p.headerIdx]
  }, u => ctx.paraMap.get(u.blockIdx)?.pageText)

  const failed: CellEdit[] = [], unstyled: CellEdit[] = [], styleOnly: CellEdit[] = []
  const edit = (o: StyledText, e: StyledText, occ: number, total: number, scope: ScanPara5[], report: CellEdit): boolean => {
    const { origPlain, newPlain, opt } = prepareFallback(o.plain, e.plain)
    if (!origPlain.trim() || origPlain === newPlain) return false
    const groups = ctx.scans.map((_, s) => scope.filter(p => p.sectionIndex === s))
    const runs = groups.flatMap(ps => findRuns(ps.map(p => p.rawText), origPlain, opt).map(([i, j]) => ps.slice(i, j + 1)))
    const run = runs.length === 1 ? runs[0] : runs.length === total && origPlain.replace(/\s+/g, "").length >= 4 ? runs[occ] : undefined
    const plan = run && planRunEdits(run.map(p => p.rawText), origPlain, newPlain, opt)
    if (!run || !plan) return false
    const mark = snapshot()
    let missed = keptRestyled(origPlain, newPlain, o.flags, e.flags)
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
      for (const h of [...plan[k]].sort((a, b) => a.start - b.start)) {
        push(raw.slice(at, h.start))
        push(h.text, h.at)
        at = h.end
      }
      push(raw.slice(at))
      // 줄바꿈 든 새 글은 통째 쓰기 경로라 앞뒤 공백을 그쪽이 붙인다
      const lead = next.includes("\n") ? next.length - next.trimStart().length : 0
      if (next.includes("\n")) next = next.trim()
      const style: HwpInsertStyle | undefined = ctx.charBook && { flags: flags.slice(lead), known: knownFlags(o), book: ctx.charBook }
      if (!stageParaPatch(ctx.scans[run[k].sectionIndex], run[k], next, () => 0, ctx.keepLineseg, raw, style)) {
        restore(mark)
        return false
      }
      if (style ? style.missed : flags.some(Boolean)) missed = true
    }
    if (missed) unstyled.push(report)
    return true
  }

  let applied = 0
  const block = ctx.origBlocks[orig.blockIdx]
  if (orig.kind === "text") {
    if (edit(fallbackText(orig.raw, block), fallbackText(edited.raw, block), range.occ, Math.max(range.total, 1), range.scope, { before: orig.raw, after: edited.raw })) applied = 1
  } else {
    const literal = literalMarks(orig.raw)
    const o = tableUnitCells(orig, literal), e = tableUnitCells(edited, literal)
    if (o && e && o.length === e.length && o.every((r, i) => r.length === e[i].length)) {
      const table = ctx.tableMap.get(orig.blockIdx)
      const scope = table ? [...table.cells.values()].flatMap(c => c.paras).sort((a, b) => a.headerIdx - b.headerIdx) : range.scope
      const next = e.flat()
      const keys = o.flat().map(c => c.plain.replace(/\s+/g, ""))
      o.flat().forEach((ocell, f) => {
        const ecell = next[f], oc = ocell.plain, ec = ecell.plain
        const report: CellEdit = { before: oc.replace("\u0000", ""), after: ec.replace("\u0000", "") }
        if (sameCellText(oc, ec)) {
          if (keptRestyled(oc, ec, ocell.flags, ecell.flags)) styleOnly.push(report)
          return
        }
        const occ = keys.slice(0, f).filter(x => x === keys[f]).length
        // 칸 줄 수가 바뀐 편집은 문단 추가·삭제다 — 글 찾기로 남은 문단에 나눠 넣으면 새 줄이 앞 줄 끝에 공백으로 붙고
        // 손대지 않은 줄이 다른 문단으로 밀린다. 좌표 경로의 건너뜀(문단 수 변경)을 그대로 남겨 대체본(.rewrite.hwpx)이 맡게 한다 (#249)
        const lines = (x: string) => x.replace(/^\u0000/, "").split("\n").length  // tableUnitCells 가 <br> 을 "\n" 으로 편다
        if (lines(oc) !== lines(ec)) { failed.push(report); return }
        if (!oc.startsWith("\u0000") && keys[f] && edit(ocell, ecell, occ, keys.filter(x => x === keys[f]).length, scope, report)) applied++
        else failed.push(report)
      })
    }
  }
  if (applied === 0) {
    restore(after)
    return n
  }
  ctx.skipped.length = skipSnap
  for (const f of failed) ctx.skipped.push({ reasonCode: "CELL_MAP_MISS", reason: "표 칸 위치를 찾지 못함: 이 칸만 미적용", before: summarize(f.before), after: summarize(f.after) })
  for (const f of styleOnly) ctx.skipped.push({ reasonCode: "STYLE_ONLY", reason: STYLE_ONLY_SKIP, before: summarize(f.before), after: summarize(f.after) })
  for (const f of unstyled) ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(f.before), after: summarize(f.after), partial: true })
  for (const f of hiddenCellEdits(orig, edited)) ctx.skipped.push({ reasonCode: "CELL_COMPLEX", reason: HIDDEN_CELL_SKIP, before: summarize(f.before), after: summarize(f.after) })
  return applied
}

// ── 문단 ──

function patchParagraph(
  block: IRBlock, orig: OrigUnit, edited: MdUnit, ctx: PatchCtx5,
  skip: SkipFn,
): number {
  const mapping = ctx.paraMap.get(orig.blockIdx)
  if (!mapping?.para) return skip("SOURCE_MAP_MISS", "문단 소스맵 매핑 실패 (머리말/글상자/캡션 영역이거나 텍스트 불일치)")

  // <br> 명시 줄바꿈 → \n 복원 (셀 규약과 동일). md의 bare 개행은 soft-wrap이라
  // textUnitToPlain이 공백으로 접으므로, 본문 문단의 강제 줄바꿈은 <br>로만 표현·수정한다.
  const styledOf = (raw: string) => {
    const st = textUnitStyled(markBreaks(raw), block, sep)
    return { plain: breaksToLines(st.plain), segs: st.segs.map(breaksToLines), flags: st.flags }
  }
  // 강조 표지·첨자 태그는 걷는다(원문 PARA_TEXT 엔 없다) — 서식 비트는 새 글을 마크다운 서식대로 넣는 데 쓴다.
  // 강제 줄바꿈 문단은 마크다운이 줄바꿈을 맨 줄바꿈으로 내므로 줄을 "\n" 으로 잇는다 (HWPX patchLineBreakParagraph 와 같다)
  const sep = block.text?.includes("\n") ? "\n" : " "
  const editedStyled = styledOf(edited.raw)
  const origStyled = styledOf(orig.raw)
  let newPlain = editedStyled.plain
  // 원본이 다중줄인데 새 값에 줄바꿈 표기가 없으면 — soft-wrap 접힘과 줄바꿈 제거 의도를
  // 구분할 수 없어 줄바꿈 위치 보존 불가 (기존 v1 전면 가드의 정밀화)
  if (block.text && block.text.includes("\n") && !newPlain.includes("\n")) {
    return skip("FORCED_LINE_BREAK", "다중줄 문단 수정에 <br> 없음 — 줄바꿈 위치 보존 불가로 미지원 (줄바꿈은 <br>로 표기)")
  }

  // 각주 표기 — 본문이 아닌 각주 컨트롤에 있으므로 분리
  let noteEdited = false
  let noteApplied = false
  if (block.footnoteText) {
    const noteMatch = newPlain.match(/\s*\(주: ([\s\S]*)\)$/)
    if (noteMatch) {
      newPlain = newPlain.slice(0, noteMatch.index).trimEnd()
      if (normForMatch(noteMatch[1]) !== normForMatch(block.footnoteText)) {
        // 각주 글을 고친 편집 — 각주 본문 문단에 싣는다(주석 안 표는 격자 표기라 미지원). 못 실으면 알리고 본문만
        noteApplied = !block.footnoteBlocks && stageNoteEdit(mapping.para, block.footnoteText, noteMatch[1], ctx)
        if (block.footnoteBlocks) ctx.skipped.push({ reasonCode: "FOOTNOTE_TEXT", reason: NOTE_TEXT_UNSUPPORTED, before: summarize(block.footnoteText), after: summarize(noteMatch[1]) })
        noteEdited = true
      }
    } else {
      ctx.skipped.push({ reasonCode: "FOOTNOTE_MARK", reason: "각주 표기 삭제는 미지원 — 각주 유지, 본문만 적용", before: summarize(`(주: ${block.footnoteText})`) })
    }
  }

  // 각주·미주 번호 표기: 레코드 글에는 각주 제어 문자만 있어(번호는 파서가 끼움) 떼고 맞댄다. 제어 문자는 바이트째 둔다
  if (mapping.noteMarks?.length) {
    const r = removeNoteMarks(newPlain, mapping.noteMarks)
    newPlain = r.text
    if (r.missing.length) ctx.skipped.push({ reasonCode: "FOOTNOTE_MARK", reason: "각주 참조 부호 삭제는 미지원 — 각주 유지, 본문만 적용", before: summarize(r.missing.join(" ")) })
  }

  // 자동번호·글머리표 접두 — 레코드에 없는 텍스트이므로 떼고 기록
  if (mapping.prefixStripped) {
    const head = stripHeadMarker(block.text!, newPlain)
    newPlain = head.text
    if (head.note) ctx.skipped.push({ reasonCode: "HEAD_MARKER", reason: head.note, after: summarize(newPlain), partial: true })
  }

  // 원본 비교는 block.text(강제 줄바꿈 \n 보존) 기준 — textUnitToPlain 은 \n 을 공백으로
  // 접어 <br>→\n 복원본과 절대 같아질 수 없어, 표기만 바꾼(\n↔<br>) no-op 편집을 수정으로
  // 오판하고 문단을 재기록해 중간 서식(CHAR_SHAPE 다중 런)을 파괴했다 (hwp5-1)
  let origPlain = block.text != null ? noScriptTags(block.text) : origStyled.plain
  if (mapping.noteMarks?.length) origPlain = removeNoteMarks(origPlain, mapping.noteMarks).text
  // 각주 글만 고친 편집 — 각주 문단에 실었으면 적용, 못 실었으면 위에서 알렸다
  if (newPlain === origPlain) return noteEdited ? (noteApplied ? 1 : 0) : skip("STYLE_ONLY", "텍스트 외 변경(헤딩 레벨/서식)만 감지 — 스타일 변경은 미지원")
  // 재파싱 정리에서 바뀌는 글(이중 공백 등)은 미지원 — 단 원문 문단이 이미 그 꼴(마크다운에 이중 공백이 그대로 보이는 문단)이면
  // 같은 렌더 경로라 허용한다: 바뀐 자리만 고쳐 원문 띄어쓰기는 그대로 남는다 (HWPX patcher 와 같다)
  if (rereadsDifferent(newPlain) && !rereadsDifferent(origPlain)) {
    return Math.max(skip("WHITESPACE_UNSTABLE", REREAD_SKIP), noteApplied ? 1 : 0)
  }

  // 바뀐 자리 계산용 원문 평문: 편집본과 같은 마크다운 경로(공백 접힘·표지 걷기)를 거쳐야 diff 가 고친 자리만 잡는다
  let origMd = origStyled.plain
  if (block.footnoteText) origMd = origMd.replace(/\s*\(주: [\s\S]*\)$/, "")
  if (mapping.noteMarks?.length) origMd = removeNoteMarks(origMd, mapping.noteMarks).text
  if (mapping.prefixStripped) origMd = stripShownHeadMarker(block.text!, origMd)
  // 서식 비트는 평문 좌표를 맞댈 수 있을 때만 — 앞의 머리 기호만 뗀 글은 그만큼 민다(줄바꿈·각주를 걷은 문단은 끈다)
  const off = editedStyled.plain.length - newPlain.length
  const style: HwpInsertStyle | undefined = ctx.charBook && off >= 0 && editedStyled.plain.endsWith(newPlain) && origStyled.plain.endsWith(origMd)
    ? { flags: flagsPerChar(editedStyled.segs, editedStyled.flags).slice(off), known: origStyled.flags.reduce((a, b) => a | b, 0), book: ctx.charBook }
    : undefined
  const n = stageParaPatch(ctx.scans[mapping.para.sectionIndex], mapping.para, newPlain, skip, ctx.keepLineseg, origMd, style)
  // 맞는 글자 모양을 못 구했거나, 바뀐 자리 밖 글의 강조를 바꾼 편집(그 글자 모양은 안 고친다) — HWPX 와 같다
  if (n && (style?.missed || (style && restyledKept(origStyled, editedStyled, origStyled.plain, editedStyled.plain)))) {
    ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(orig.raw), after: summarize(edited.raw), partial: true })
  }
  return Math.max(n, noteApplied ? 1 : 0)
}

/**
 * 각주 글 편집을 각주 본문 문단에 싣는다 (HWPX note-edit.ts 와 같은 규칙). 고친 각주의 문단만 본문 문단과 같은 치환(stageParaPatch,
 * 바뀐 자리만)으로 고치고 각주 컨트롤·번호는 그대로 둔다. 하나라도 실었으면 true. 못 실은 것은 이유를 알린다
 */
function stageNoteEdit(host: ScanPara5, origNote: string, newNote: string, ctx: PatchCtx5): boolean {
  const note = (reasonCode: PatchSkipCode, reason: string): number => {
    ctx.skipped.push({ reasonCode, reason, before: summarize(origNote), after: summarize(newNote) })
    return 0
  }
  if (!host.notes?.length) return note("FOOTNOTE_TEXT", NOTE_TEXT_UNSUPPORTED) > 0
  const plan = planNoteEdits(origNote, newNote, host.notes.map(paras => paras.map(p => p.rawText).join(" ")))
  if (typeof plan === "string") return note("FOOTNOTE_TEXT", plan) > 0
  let staged = 0
  for (const edit of plan) {
    const paras = host.notes[edit.index].filter(p => normForMatch(p.rawText) !== "")
    const one = noteParaEdit(paras.map(p => normForMatch(p.rawText)), edit.before, edit.after)
    if (!one) { note("FOOTNOTE_TEXT", "각주의 여러 문단에 걸친 수정은 미지원 — 각주 글 수정 미적용"); continue }
    const para = paras[one.index]
    staged += stageParaPatch(ctx.scans[para.sectionIndex], para, one.after, note, ctx.keepLineseg, one.before)
  }
  return staged > 0
}

// ── GFM 표 셀 ──

const rowTemplate = (table: IRTable, scanTable: ScanTable5, skipped: PatchSkip[]): RowTemplate => ({
  cols: table.cols,
  box: (r, c) => cellBox5(table.cells[r]?.[c], scanTable.cells.get(`${r},${c}`)),
  heads: (r, c, cell) => {
    const out = newRowHeads(table.cells[r]?.[c]?.text ?? "", (scanTable.cells.get(`${r},${c}`)?.paras ?? []).map(p => p.rawText), cell)
    noteHeads(skipped, out ?? undefined, 1, 0, "", cell.lines.join(" "))
    return out
  },
})

function patchGfmCells(
  table: IRTable, scanTable: ScanTable5, orig: OrigUnit, edited: MdUnit, ctx: PatchCtx5,
  skip: SkipFn,
): number {
  let origRows = parseGfmTable(orig.lines)
  let editedRows = parseGfmTable(edited.lines)
  // 행 번호(소스맵 행) — 행 더하기·빼기 뒤에는 짝지어진 행만 칸 글을 고친다
  let rowOf = origRows.map((_, r) => r)
  let applied = 0
  if (origRows.length !== editedRows.length || origRows.some((r, i) => r.length !== editedRows[i].length)) {
    const rows = origRows.length !== editedRows.length ? stageTableRows(ctx.scans[scanTable.sectionIndex], scanTable, origRows, editedRows, gfmCellToPlain, ctx.charBook, rowTemplate(table, scanTable, ctx.skipped)) : null
    if (!rows) return skip("TABLE_STRUCTURE", "표 구조 변경(행/열 수)은 미지원 (v1)")
    applied += rows.applied
    rowOf = rows.pairs.map(([o]) => o)
    editedRows = rows.pairs.map(([, e]) => editedRows[e])
    origRows = rows.pairs.map(([o]) => origRows[o])
  }

  for (let r = 0; r < origRows.length; r++) {
    for (let c = 0; c < origRows[r].length; c++) {
      if (looseRaw(origRows[r][c]) === looseRaw(editedRows[r][c])) continue
      const cellSkip = (reasonCode: PatchSkipCode, reason: string) => {
        ctx.skipped.push({ reasonCode, reason, before: summarize(origRows[r][c]), after: summarize(editedRows[r][c]) })
        return 0
      }
      const cell = scanTable.cells.get(`${rowOf[r]},${c}`)
      if (!cell) { cellSkip("MERGED_CELL", "병합 영역 셀 — 앵커 셀이 아니므로 미지원"); continue }

      // 셀 내 여러 문단은 GFM에서 <br>로 이어진다 — 분할해 각 문단과 1:1 매핑한다.
      // (단일 문단 셀도 분할 1개로 동일 경로. 문단 수가 다르면 추가/삭제이므로 미지원.)
      // 그림 토큰은 빼고 글만 맞댄다: 그림만 든 문단은 빈 줄로 남아 자리를 지킨다
      const pictures = extractCellTokens(origRows[r][c])
      if (pictures !== extractCellTokens(editedRows[r][c])) { cellSkip("CELL_IMAGE", "셀 내 이미지 변경은 미지원"); continue }
      let beforeParts = stripCellTokens(origRows[r][c]).split(CELL_BR)
      let afterParts = stripCellTokens(editedRows[r][c]).split(CELL_BR)
      const irCell = table.cells[rowOf[r]]?.[c]
      if (pictures || cellBox5(irCell, cell) || cellHeads(irCell?.text ?? "", cell.paras.map(p => p.rawText))) {
        const lines = (parts: string[]) => parts.map(l => styledInline(l).plain.trim()).filter(Boolean)
        applied += applyCellEdit5(table, scanTable, rowOf[r], c, lines(afterParts), ctx, origRows[r][c], editedRows[r][c], lines(beforeParts).length)
        continue
      }
      const noted = beforeParts.length !== afterParts.length && beforeParts.some(isNotedLine)
      if (noted) {
        const bare = notelessCellLines(beforeParts, afterParts)
        if (!bare) { cellSkip("CELL_LINE_CHANGE", NOTED_LINES_SKIP); continue }
        ;({ before: beforeParts, after: afterParts } = bare)
      }
      // 글자 모양을 못 맞춘 강조·첨자는 알린다 (applyCellEdit5 와 같다): 글도 고쳤으면 부분 적용, 강조만 바꿨으면 건너뜀
      const beforeStyled = cellStyledLines(beforeParts.join("<br>")), afterStyled = cellStyledLines(afterParts.join("<br>"))
      const noteEmphasis = () => ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(origRows[r][c]), after: summarize(editedRows[r][c]), partial: true })
      /** 줄(문단) 더하기·빼기 (#249). 이 경로로 못 다루는 칸이면 false */
      const editLines = (): boolean => {
        const b = beforeParts.map(gfmCellToPlain), a = afterParts.map(gfmCellToPlain)
        if (!b.every(l => l !== null) || !a.every(l => l !== null && !l.includes("\n") && !rereadsDifferent(l))) return false
        if (b.join("\n") === a.join("\n")) {
          const restyled = beforeStyled.some((l, i) => cellLineRestyled(l, afterStyled[i]))
          if (restyled) cellSkip("STYLE_ONLY", STYLE_ONLY_SKIP)
          return restyled
        }
        const styles = cellStyles(beforeParts, afterParts, b, a as string[], ctx.charBook)
        const n = stageCellLines(ctx.scans[cell.paras[0].sectionIndex], cell, b, a as string[], cellSkip, ctx.keepLineseg, styles)
        if (n === null) return false
        if (n && (styles ? styles.missed : cellLinesRestyled(beforeStyled, afterStyled, true))) noteEmphasis()
        applied += n
        return true
      }
      // 강조가 든 한 문단 칸의 줄 수를 바꾸면 새 문단으로: 강제 줄바꿈이 든 문단은 파서가 강조를 내지 않아 있던 표지까지 마크다운에서 사라진다
      if (cell.paras.length === 1 && beforeParts.length !== afterParts.length
        && (noted || [...beforeStyled, ...afterStyled].some(l => l.flags.some(Boolean))) && editLines()) continue
      // 단일 문단 셀: <br>로 나뉜 여러 줄을 문단 추가 없이 한 문단 안 강제 줄바꿈(\n)으로 채운다.
      // (다중 문단 셀은 아래 1:1 매핑 유지 — 문단 구조를 보존해야 하므로.)
      if (cell.paras.length === 1) {
        const beforeEach = beforeParts.map(gfmCellToPlain)
        const afterEach = afterParts.map(gfmCellToPlain)
        if (beforeEach.some(p => p === null) || afterEach.some(p => p === null)) { cellSkip("CELL_COMPLEX", "서식/링크/이미지 포함 셀 수정은 미지원 (v1)"); continue }
        if (beforeEach.join("\n") === afterEach.join("\n")) {
          if (beforeStyled.some((b, i) => cellLineRestyled(b, afterStyled[i]))) cellSkip("STYLE_ONLY", STYLE_ONLY_SKIP)
          continue
        }
        const para = cell.paras[0]
        // 각주 글을 고친 칸 — 각주 문단에 싣는다. 본문도 함께 고친 칸은 한 건으로 센다
        let noteDone = 0
        const { before, after, noted } = splitCellNote(beforeEach.join("\n"), afterEach.join("\n"), ctx.skipped, (o, n) => {
          if (stageNoteEdit(para, o, n, ctx)) noteDone = 1
          return true
        })
        if (before === after) { applied += noteDone; continue }
        if (normForMatch(para.rawText) !== normForMatch(before)) { cellSkip("CELL_MAP_MISS", "셀 텍스트 불일치 — 소스맵 신뢰 불가"); applied += noteDone; continue }
        if (afterEach.some(l => rereadsDifferent(l!))) { cellSkip("WHITESPACE_UNSTABLE", REREAD_SKIP); applied += noteDone; continue }
        const style = noted ? undefined : cellLineStyles(origRows[r][c], editedRows[r][c], ctx.charBook)(0, after)
        const n = stageParaPatch(ctx.scans[para.sectionIndex], para, after, cellSkip, ctx.keepLineseg, before, style) // 바뀐 자리만 — 굵은 조각 등 run 유지
        if (n && !noted && afterStyled.some((a, i) => cellEmphasisMissed(beforeStyled[i], a, style, true))) noteEmphasis()
        applied += Math.max(noteDone, n)
        continue
      }
      // 줄 더하기·빼기, 강제 줄바꿈 든 칸 문단: 칸 문단을 줄로 편 것이 옛 줄과 맞을 때 (stageCellLines 가 확인)
      if ((afterParts.length !== cell.paras.length || beforeParts.length !== cell.paras.length) && editLines()) continue
      if (beforeParts.length !== cell.paras.length || afterParts.length !== cell.paras.length) {
        cellSkip("CELL_LINE_CHANGE", "셀 문단 수 변경 — 미지원 (문단 추가/삭제)"); continue
      }
      let emphMissed = false
      const doneBefore = applied, skipBefore = ctx.skipped.length
      for (let k = 0; k < cell.paras.length; k++) {
        const rawBefore = gfmCellToPlain(beforeParts[k])
        const rawAfter = gfmCellToPlain(afterParts[k])
        if (rawBefore === null || rawAfter === null) { cellSkip("CELL_COMPLEX", "서식/링크/이미지 포함 셀 수정은 미지원 (v1)"); break }
        const styledBefore = cellStyledLines(beforeParts[k])[0], styledAfter = cellStyledLines(afterParts[k])[0]
        if (rawBefore === rawAfter) {
          if (cellLineRestyled(styledBefore, styledAfter)) emphMissed = true
          continue
        }
        const para = cell.paras[k]
        let noteDone = 0
        const { before, after, noted } = splitCellNote(rawBefore, rawAfter, ctx.skipped, (o, n) => {
          if (stageNoteEdit(para, o, n, ctx)) noteDone = 1
          return true
        })
        if (before === after) { applied += noteDone; continue }
        if (after.includes("\n")) { cellSkip("CELL_LINE_CHANGE", "셀 내 줄바꿈 추가는 미지원 (v1)"); applied += noteDone; break }
        if (normForMatch(para.rawText) !== normForMatch(before)) { cellSkip("CELL_MAP_MISS", "셀 텍스트 불일치 — 소스맵 신뢰 불가"); applied += noteDone; break }
        if (rereadsDifferent(after)) { cellSkip("WHITESPACE_UNSTABLE", REREAD_SKIP); applied += noteDone; break }
        const style = noted ? undefined : cellLineStyles(origRows[r][c], editedRows[r][c], ctx.charBook)(k, after)
        const n = stageParaPatch(ctx.scans[para.sectionIndex], para, after, cellSkip, ctx.keepLineseg, before, style) // 바뀐 자리만 — 굵은 조각 등 run 유지
        if (n && !noted && cellEmphasisMissed(styledBefore, styledAfter, style, true)) emphMissed = true
        applied += Math.max(noteDone, n)
      }
      if (emphMissed && applied > doneBefore) noteEmphasis()
      else if (emphMissed && ctx.skipped.length === skipBefore) cellSkip("STYLE_ONLY", STYLE_ONLY_SKIP)
    }
  }
  return applied
}

/** 칸 줄마다 서식 (stageCellLines). 마크다운 줄의 평문이 문서 줄과 하나씩 맞지 않으면 없음 */
function cellStyles(beforeMd: string[], afterMd: string[], before: string[], after: string[], book: HwpCharBook | undefined): CellLineStyles | undefined {
  const b = beforeMd.map(l => styledText(stripCellTokens(l))), a = afterMd.map(l => styledText(stripCellTokens(l)))
  const same = (x: StyledText[], y: string[]) => x.length === y.length && x.every((l, i) => normForMatch(l.plain) === normForMatch(y[i]))
  return book && same(b, before) && same(a, after) && a.every((l, i) => l.plain === after[i]) ? { before: b, after: a, book } : undefined
}

// ── HTML 표 (병합셀/줄바꿈 셀) — HWPX patchHtmlTableRaw 미러 ──

/**
 * 병합셀/줄바꿈 셀 표 패치. builder의 tableToHtml 렌더를 좌표 추적 버전으로 재현해
 * 편집된 셀의 격자 좌표(=앵커 좌표)를 역산, scanTable.cells 앵커로 셀 문단을 치환한다.
 * 자기검증(replicateTableToHtml===원문) + 셀 경계 되읽기 대칭 검증으로 오매핑을 차단.
 * 중첩표 셀은 HWP5 스캔이 중첩표를 수집하지 않으므로 미지원(skip).
 */
function patchHtmlCells5(
  table: IRTable, scanTable: ScanTable5, orig: OrigUnit, edited: MdUnit, ctx: PatchCtx5,
  skip: SkipFn,
): number {
  return patchHtmlCells5Raw(table, scanTable, orig.raw, edited.raw, ctx, skip, 0)
}

/** HTML 표 칸 패치 본체 — 칸 안 중첩 표는 소스맵 칸의 표와 짝지어 재귀 (HWPX patchHtmlTableRaw 와 같다) */
function patchHtmlCells5Raw(
  table: IRTable, scanTable: ScanTable5, origRaw: string, editedRaw: string, ctx: PatchCtx5,
  skip: SkipFn, depth: number,
): number {
  if (depth > 8) return skip("NESTED_TABLE", "중첩표 깊이 초과")
  // 자기검증 — builder 렌더와 동일해야 좌표 신뢰 가능
  if (replicateTableToHtml(table) !== origRaw) return skip("TABLE_MAP_MISS", "표 좌표 재현 불일치 — 매핑 신뢰 불가")
  let replica = replicateHtmlTable(table)
  // 되읽기 대칭 검증 — 셀 텍스트에 리터럴 '</td>' 등이 있으면 셀 경계가 어긋나 미편집 셀이
  // 잘려 저장될 수 있음. 원문을 되읽어 replica와 대조한다.
  const origRows = parseHtmlTable(origRaw)
  if (!origRows || origRows.length !== replica.length
    || origRows.some((r, i) => r.cells.length !== replica[i].cells.length
      || r.cells.some((c, j) => c.inner !== replica[i].cells[j].inner))) {
    return skip("TABLE_MAP_MISS", "셀 경계 모호 (리터럴 태그 의심) — 매핑 신뢰 불가")
  }
  let editedRows = parseHtmlTable(editedRaw)
  if (!editedRows) return skip("EDIT_FORMAT", "편집된 HTML 표 파싱 실패")
  let applied = 0
  if (editedRows.length !== replica.length) {
    // 행 더하기·빼기 — 사본 행 번호가 소스맵 행 번호와 같은 표만. 새 행은 글 칸
    const eds = editedRows
    const sameRows = replica.length === scanTable.rows && replica.every((row, r) => row.cells.every(c => c.gridR === r))
    const key = (cells: Array<{ inner: string }>) => cells.map(c => c.inner).join("\u0001")
    const literal = literalMarks(origRaw)
    const plan = sameRows ? rowOpsFromPairs(alignUnits(replica.map(r => key(r.cells)), eds.map(r => key(r.cells))), e => {
      const lines = eds[e].cells.map(c => htmlCellInnerToLines(c.inner, literal))
      if (lines.some(l => l.hadNonText || l.lines.some(t => MD_LINK.test(t)))) return null
      // 강조 표지는 걷는다 (새 행 PARA_TEXT 에 "**합계**" 가 글자로 들어갔다). 링크는 GFM 새 행과 같이 건너뛴다
      return lines.map(l => l.lines.map(t => styledInline(t).plain))
    }, ctx.charBook && (e => eds[e].cells.map(c => htmlCellInnerToLines(c.inner, literal).lines))) : null
    const orig = replica.map(r => r.cells), edited = eds.map(r => r.cells), moved = plan && movedStarts(orig, edited, table.cols, plan.matched)
    // 첨자·강조 조각은 그 비트의 글자 모양 구간으로 (평문으로 쓰면 "10<sup>4</sup>" 가 "104" 가 됐다)
    const n = plan ? stageRowOps(ctx.scans[scanTable.sectionIndex], scanTable, plan.ops, ctx.charBook, rowTemplate(table, scanTable, ctx.skipped), { orig, edited, moved }) : null
    if (n === null || !plan) return skip("TABLE_ROW_CHANGE", plan && !moved && orig.some(r => r.some(c => c.rowSpan > 1)) ? ROWSPAN_SKIP : "표 행 추가/삭제는 미지원 (표 구조 변경)")
    applied += n
    editedRows = plan.matched.map(([o, e]) => moved ? likeRowSpans(replica[o], eds[e]) : eds[e])
    replica = plan.matched.map(([o]) => replica[o])
  }

  for (let r = 0; r < replica.length; r++) {
    if (editedRows[r].cells.length !== replica[r].cells.length) {
      skip("TABLE_STRUCTURE", `표 ${r + 1}행 셀 수 변경은 미지원`)
      continue
    }
    for (let c = 0; c < replica[r].cells.length; c++) {
      const oc = replica[r].cells[c]
      const ec = editedRows[r].cells[c]
      if (oc.colSpan !== ec.colSpan || oc.rowSpan !== ec.rowSpan) {
        skip("TABLE_STRUCTURE", "셀 병합(colspan/rowspan) 변경은 미지원")
        continue
      }
      if (oc.inner === ec.inner) continue

      const literal = literalMarks(oc.inner)
      const origContent = htmlCellInnerToLines(oc.inner, literal)
      const editedContent = htmlCellInnerToLines(ec.inner, literal)
      if (origContent.hadNonText || editedContent.hadNonText) {
        if (extractImgTags(oc.inner) !== extractImgTags(ec.inner)) {
          skip("CELL_IMAGE", "셀 내 이미지 변경은 미지원")
          continue
        }
        // 중첩 표 변경 → IR 칸의 표 블록·소스맵 칸의 표와 짝지어 재귀
        const origTables = extractTopLevelTables(oc.inner)
        const editedTables = extractTopLevelTables(ec.inner)
        if (origTables.length !== editedTables.length) {
          skip("NESTED_TABLE", "셀 내 중첩표 추가/삭제는 미지원")
          continue
        }
        if (origTables.join("\n") !== editedTables.join("\n")) {
          const nestedIRs = (table.cells[oc.gridR!]?.[oc.gridC!]?.blocks ?? []).filter(b => b.type === "table" && b.table).map(b => b.table!)
          const scanCell = scanTable.cells.get(`${oc.gridR},${oc.gridC}`)
          if (!scanCell || nestedIRs.length !== origTables.length || scanCell.tables.length !== origTables.length) {
            skip("TABLE_MAP_MISS", "중첩표 소스맵 매핑 실패")
          } else {
            for (let k = 0; k < origTables.length; k++) {
              if (origTables[k] === editedTables[k]) continue
              applied += patchHtmlCells5Raw(nestedIRs[k], scanCell.tables[k], origTables[k], editedTables[k], ctx, skip, depth + 1)
            }
          }
        }
      }
      // 텍스트 라인·그림 자리 변경 (중첩표 제외분): 강조 표지는 걷는다(글자로 박히지 않게, 서식은 applyCellEdit5 가 줄마다 맞춘다)
      const before = cellMarkdown(origContent.rows), after = cellMarkdown(editedContent.rows)
      if (before !== after) {
        const newLines = editedContent.lines.map(l => styledInline(l).plain)
        applied += applyCellEdit5(table, scanTable, oc.gridR!, oc.gridC!, newLines, ctx, before, after, origContent.lines.length)
      }
    }
  }
  return applied
}

// ── 1x1 / 1열 표 (텍스트 청크 렌더) — HWPX patchTextChunkTable 미러 ──

function patchTextChunk5(
  table: IRTable, scanTable: ScanTable5, orig: OrigUnit, edited: MdUnit, ctx: PatchCtx5,
  skip: SkipFn,
): number {
  if (table.rows === 1 && table.cols === 1 && !isInlineColumnTable(table)) {
    // builder 1x1 경로 재현 (라인별 장식 포함, 유닛 분할 시 트림됨)
    if (oneCellLines(table) !== orig.lines.join("\n")) return skip("TABLE_MAP_MISS", "표 좌표 재현 불일치 — 매핑 신뢰 불가")
    if (extractCellTokens(orig.raw) !== extractCellTokens(edited.raw)) return skip("CELL_IMAGE", "셀 내 이미지 변경은 미지원")
    // 번호 줄의 장식 굵게(builder 표시)는 떼고 나머지 강조 표지만 서식으로 (HWPX patchTextChunkTable 과 같다)
    const chunk = oneCellChunk(orig.lines, edited.lines)
    return applyCellEdit5(table, scanTable, 0, 0, chunk.newLines, ctx, chunk.before, chunk.after, orig.lines.length)
  }

  if (table.cols === 1) {
    // builder 1열 경로 재현 — HWPX patchTextChunkTable 과 같다 (칸 줄마다 격자 행, 강조 span 칸은 칸 블록 마크다운)
    return patchColumnCells(table, orig, edited, ctx.skipped, skip,
      (r, newLines, before, after, count) => applyCellEdit5(table, scanTable, r, 0, newLines, ctx, before, after, count))
  }

  return skip("TABLE_MAP_MISS", "표 렌더 경로 식별 실패")
}

/**
 * 격자 좌표 (gridR, gridC) 셀에 새 텍스트 라인 적용 — 라인 ↔ 셀 내 비어있지 않은
 * 문단 순서 매핑 (HWPX applyCellEdit과 동일 정책, 바이너리 스테이징판).
 */
function applyCellEdit5(
  table: IRTable, scanTable: ScanTable5, gridR: number, gridC: number,
  newLines: string[], ctx: PatchCtx5, before: string, after: string,
  origLineCount?: number,
): number {
  const notes = ctx.skipped.length, order: { plan?: CellPlan; heads?: CellHeads } = {}
  const irCell = table.cells[gridR]?.[gridC], box = cellBox5(irCell, scanTable.cells.get(`${gridR},${gridC}`))
  if (box) {
    const put = besideBox(box, after)
    if (put.note) ctx.skipped.push({ reasonCode: "HEAD_MARKER", reason: put.note, before: summarize(before), after: summarize(after), ...(put.text ? { partial: true } : {}) })
    const lines = besideBox(box, newLines.join("\n")).text.split("\n").filter(Boolean)
    return put.text ? editCell5({ ...irCell, text: "", blocks: undefined }, scanTable, gridR, gridC, lines, ctx, "", put.text, 0, order) : 0
  }
  const n = editCell5(irCell, scanTable, gridR, gridC, newLines, ctx, before, after, origLineCount, order)
  if (!order.plan) noteObjectMove(ctx.skipped, n, notes, before, after)
  else if (!order.plan.exact && (n || order.plan.noop)) skipObjectMove(ctx.skipped, n, before, after)
  noteHeads(ctx.skipped, order.heads, n, notes, before, after)
  return n
}

/** applyCellEdit5 본체. 그림·중첩 표가 든 칸을 계획대로 고쳤으면 order.plan 에 그 계획 (HWPX editCell 과 같다) */
function editCell5(
  irCell: IRCell | undefined, scanTable: ScanTable5, gridR: number, gridC: number,
  newLines: string[], ctx: PatchCtx5, before: string, after: string,
  origLineCount: number | undefined, order: { plan?: CellPlan; heads?: CellHeads },
): number {
  const skip = (reasonCode: PatchSkipCode, reason: string) => {
    ctx.skipped.push({ reasonCode, reason, before: summarize(before), after: summarize(after) })
    return 0
  }
  const cell = scanTable.cells.get(`${gridR},${gridC}`)
  if (!cell) return skip("MERGED_CELL", "셀 좌표 매핑 실패 (병합 영역의 빈 칸이거나 좌표 불일치)")

  // 각주가 달린 줄은 그대로인 편집: 각주 표기를 떼고 본문만 맞댄다 (HWPX editCell 과 같다)
  const noteless = irCell && irCell.text.split("\n").some(isNotedLine) ? notelessCell(before, after, newLines) : null
  if (noteless) ({ before, after, newLines } = noteless)
  const irText = noScriptTags(stripCellTokens(irCell?.text ?? ""))

  // 셀 콘텐츠 검증 — 스캔 문단 합산과 IR 셀 텍스트의 정규화 일치
  const scanJoined = cell.paras.map(p => p.rawText).filter(t => normForMatch(t)).join("\n")
  if (irCell && normForMatch(scanJoined) !== normForMatch(noteless ? notelessText(irText) : irText)) {
    if (normForMatch(irCell.text) !== "" || normForMatch(scanJoined) !== "") {
      if (!matchesOutsideNested(irCell, scanJoined)) {
        const bare = headedCellEdit(irCell.text, cell.paras.map(p => p.rawText), before, after, newLines, true)
        if (!bare) return skip("CELL_COMPLEX", CELL_COMPLEX_SKIP)
        ;({ before, after, newLines, heads: order.heads } = bare)
      }
    }
  }

  const nonEmpty = cell.paras.filter(p => normForMatch(p.rawText) !== "")
  // 그림·중첩 표가 든 칸은 k 번째 개체끼리 고정하고 그 사이 글 줄을 맞댄다(cell-plan). 문서 차례가 마크다운과 다른 칸은 글 있는 문단만
  const plan = cell.paras.length && extractCellTokens(before) ? planCellEdit(cellParas5(ctx.scans[cell.paras[0].sectionIndex], cell), before, after) : undefined
  if (plan?.noop) { order.plan = plan; return 0 }
  const byPlan = plan && !plan.fill ? plan : undefined
  const plain = (lines: string[]) => lines.map(l => styledInline(l).plain.trim())
  const lines = byPlan ? plain(byPlan.after) : newLines
  // 줄(문단) 더하기·빼기, 강제 줄바꿈 든 칸 문단 (#249): 강조 표지가 있으면 줄마다 서식을 맞댈 수 있을 때. 글 없는 문단은
  // 제자리에 둔다. 그 밖은 아래 종전 처리
  if ((byPlan?.changed || nonEmpty.length > 0 && newLines.length > 0 && (newLines.length !== nonEmpty.length || (origLineCount !== undefined && origLineCount !== nonEmpty.length)))
    && lines.every(l => !l.includes("\n") && !rereadsDifferent(l))) {
    const rawLines = byPlan ? plain(byPlan.before) : nonEmpty.flatMap(p => p.rawText.split("\n")).filter(l => normForMatch(l) !== "")
    const split = (md: string) => md.replace(CELL_BR, "\n").split("\n").filter(l => stripCellTokens(l).trim())
    const styles = cellStyles(byPlan?.before ?? split(before), byPlan?.after ?? split(after), rawLines, lines, ctx.charBook)
    if (styles || !/\*\*|<\/?(?:u|sup|sub)>/.test(before + after)) {
      const n = stageCellLines(ctx.scans[cell.paras[0].sectionIndex], cell, rawLines, lines, skip, ctx.keepLineseg, styles, byPlan, order.heads)
      if (n && styles?.missed) ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(before), after: summarize(after), partial: true })
      if (n && byPlan) order.plan = byPlan
      if (n !== null) return n
    }
  }
  if (order.heads && newLines.length !== nonEmpty.length) return skip("CELL_COMPLEX", CELL_COMPLEX_SKIP)
  if (!byPlan?.changed) order.plan = plan
  if (origLineCount !== undefined && nonEmpty.length > 0 && origLineCount !== nonEmpty.length) {
    return skip("FORCED_LINE_BREAK", "셀 줄 경계 매핑 모호 (문단 내 줄바꿈) — 미지원")
  }
  const unstable = newLines.find(rereadsDifferent)
  if (unstable !== undefined) return skip("WHITESPACE_UNSTABLE", REREAD_SKIP)

  // 빈 셀(모든 문단이 빈)은 빈 문단들 자체가 채움 대상 — stageParaPatch가 빈 문단 채우기를 지원
  const targets = nonEmpty.length > 0 ? nonEmpty : cell.paras
  if (targets.length === 0) return skip("TEXT_SLOT_MISSING", "셀에 문단이 없음 — 미지원")

  // 라인 → 문단 순서 매핑 (넘치는 줄은 마지막 문단에 강제 줄바꿈으로 병합, 줄어든 줄은 비움)
  const assigned: string[] = []
  for (let i = 0; i < targets.length; i++) {
    if (i < newLines.length) {
      assigned.push(i === targets.length - 1 && newLines.length > targets.length
        ? newLines.slice(i).join("\n")
        : newLines[i])
    } else {
      assigned.push("")
    }
  }
  if (newLines.length > targets.length) {
    ctx.skipped.push({ reasonCode: "CELL_LINE_MERGED", reason: "셀 내 추가 줄을 마지막 문단에 강제 줄바꿈으로 병합(문단 생성 대신)", after: summarize(after), partial: true })
  } else if (newLines.length < nonEmpty.length && nonEmpty.length > 1) {
    ctx.skipped.push({ reasonCode: "CELL_LINE_LEFT_EMPTY", reason: "셀 내 줄 삭제는 문단 제거 미지원 — 빈 문단 잔존(뷰어에 빈 줄 표시 가능)", before: summarize(before), after: summarize(after), partial: true })
  }
  // 바뀐 자리만 고친다(칸 안 굵은 조각 등 글자 모양 run 유지) — 새 글은 그 줄 마크다운 서식대로
  const styleFor = cellLineStyles(before, after, ctx.charBook)
  const beforeStyled = cellStyledLines(before), afterStyled = cellStyledLines(after)
  let staged = 0, emphMissed = false
  for (let i = 0; i < targets.length; i++) {
    if (assigned[i] === targets[i].rawText || normForMatch(assigned[i]) === normForMatch(targets[i].rawText)) {
      if (cellLineRestyled(beforeStyled[i], afterStyled[i])) emphMissed = true
      continue
    }
    const style = styleFor(i, assigned[i])
    const n = stageParaPatch(ctx.scans[targets[i].sectionIndex], targets[i], assigned[i], skip, ctx.keepLineseg,
      normForMatch(targets[i].rawText), style)
    staged += n
    if (n && cellEmphasisMissed(beforeStyled[i], afterStyled[i], style, true)) emphMissed = true
  }
  if (staged && emphMissed) ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(before), after: summarize(after), partial: true })
  if (!staged && emphMissed) return skip("STYLE_ONLY", STYLE_ONLY_SKIP)
  return staged > 0 ? 1 : 0
}

/** GFM 셀 마크다운 → 평문. 굵게 래핑(**…**)은 벗기되 내부 서식은 미지원(null) */
function gfmCellToPlain(md: string): string | null {
  const t = md.trim()
  // 종전엔 "<" 뒤 로마자와 "](" 를 다 서식으로 보아 "\<A형>"·"x<y" 가 든 새 행을 통째로 거부했다
  if (hasNonTextMarkup(t)) return null
  // 강조 표지(파서가 칸 글자 모양으로 단 ** · * · ~~ · <u>)는 걷고 역이스케이프한다 — PARA_TEXT 에 없는 표기
  return t.split(CELL_BR).map(l => styledInline(l).plain).join("\n")
}

// ─── 한컴 압축 스트림 꼬리 ───────────────────────────
