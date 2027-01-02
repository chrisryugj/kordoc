/**
 * 문단 모양이 찍는 머리 기호(글머리표·자동 번호)가 든 표 칸의 patch 규칙. HWPX·HWP 공용.
 *
 * 파서는 기호를 칸 글로 내지만 문서 글에는 없다. 그래서 칸 글과 문단 글이 다르다고 보고 이런 칸의 편집을 모두 건너뛰었다(보도자료 제목
 * 상자의 "- 부제" 줄). 줄마다 기호를 떼어 문단 글과 맞대고, 새 줄에 쓴 기호는 같은 기호를 찍는 문단을 본떠 넣는다
 */

import { noScriptTags, normForMatch, stripHeadMarker, summarize, unescapeItemHead, type AlignedPair } from "./markdown-units.js"
import type { PatchSkip } from "../types.js"
import { styledInline } from "./inline-edit.js"
import { alignLines } from "./cell-plan.js"
import { stripCellTokens } from "./table-patch.js"
import { markerClass } from "./structure-edit.js"
import { CELL_BR } from "../table/md-escape.js"

export interface CellHeads {
  /** 글 있는 칸 문단마다, 새 줄마다 문단 모양이 찍는 기호 ("" 는 없음) */
  olds: string[]
  news: string[]
  /** 옛 줄과 새 줄의 짝 (alignLines) */
  pairs: AlignedPair[]
  /** 마크다운과 다르게 남는 기호가 있으면 알릴 말 */
  note?: string
}

const PRINTED = "칸의 문단이 모두 머리 기호(글머리표·자동 번호)를 찍는 모양이라 기호 없이 더한 줄에도 기호가 찍힘"
const textRows = (s: string): string[] => s.split("\n").filter(l => normForMatch(l) !== "")

/** 기호의 부류. 자동 번호는 수가 달라도 같다("1."·"2.") */
export const headClass = (mark: string): string => mark && `^${markerClass(`${mark} 글`) || mark}`

/** 글 있는 칸 문단마다 파서가 앞에 붙인 기호. paras 는 칸 문단의 글(빈 문단은 뺀다). 기호를 떼도 문단 글과 다르거나 기호가 하나도 없으면 null */
export function cellHeads(irText: string, paras: string[]): string[] | null {
  const lines = textRows(noScriptTags(stripCellTokens(irText)))
  const marks: string[] = []
  let at = 0
  for (const para of paras) {
    for (const [k, text] of textRows(para).entries()) {
      const line = lines[at++]?.trim() ?? "", cut = line.indexOf(" ")
      const same = normForMatch(line) === normForMatch(text)
      if (!same && (k > 0 || cut < 1 || normForMatch(line.slice(cut)) !== normForMatch(text))) return null
      if (k === 0) marks.push(same ? "" : line.slice(0, cut))
    }
  }
  return at === lines.length && marks.some(Boolean) ? marks : null
}

/** 마크다운 줄에서 기호를 뗀다 (줄머리 강조 표지는 남긴다) */
function dropMark(mark: string, line: string): { text: string; note?: string } {
  const [open] = /^(?:\*{1,3}(?=\S)|~~|<u>)*/.exec(line)!
  const r = stripHeadMarker(`${mark} 글`, unescapeItemHead(line.slice(open.length)))
  return { ...r, text: open + r.text }
}

/**
 * 기호가 든 칸의 편집을 기호 없는 편집으로 바꾼다. paras 는 칸 문단의 글, newLines 는 after 의 평문 줄. grow 가 아니면 줄 수를
 * 바꾼 편집은 받지 않는다. 다룰 수 없으면 null. heads 가 없으면 줄 수가 그대로라 줄 짝이 필요 없는 편집이다
 */
export function headedCellEdit(irText: string, paras: string[], before: string, after: string, newLines: string[], grow: boolean): { before: string; after: string; newLines: string[]; heads?: CellHeads } | null {
  const marks = cellHeads(irText, paras)
  if (!marks) return null
  const olds = paras.map(textRows).filter(rows => rows.length).flatMap((rows, i) => rows.map((_, k) => (k ? "" : marks[i])))
  const broken = olds.length !== marks.length
  const split = (md: string) => md.replace(CELL_BR, "\n").split("\n").map(l => l.trim())
  const plain = (line: string) => styledInline(stripCellTokens(line)).plain.trim()
  const isText = (line: string) => normForMatch(plain(line)) !== ""
  const was = split(before), now = split(after), oldRows = was.filter(isText), newRows = now.filter(isText)
  if (oldRows.length !== olds.length || newRows.length !== newLines.length || newRows.some((l, i) => plain(l) !== newLines[i])) return null
  // 강제 줄바꿈이 든 칸은 문단의 첫 줄에만 기호가 있어 줄을 더하고 뺀 자리를 가리지 않는다
  if ((broken || !grow) && newRows.length !== oldRows.length) return null

  const bare: string[] = []
  for (const [i, line] of oldRows.entries()) {
    const r = olds[i] ? dropMark(olds[i], line) : { text: line }
    if (r.note || !isText(r.text)) return null
    bare.push(r.text)
  }
  /** 줄머리 기호와 그 부류 (문단이 찍는 기호든 글자든) */
  const first = (line: string) => plain(line).split(" ", 1)[0]
  const known = new Set(olds.filter(Boolean).map(headClass))
  const key = (line: string) => { const t = first(line); return normForMatch(known.has(headClass(t)) ? plain(line).slice(t.length) : plain(line)) }
  const pairs = newRows.length === oldRows.length ? newRows.map((_, i): AlignedPair => [i, i]) : alignLines(oldRows.map(key), newRows.map(key))

  const heads: CellHeads = { olds, news: [], pairs }, rows: string[] = []
  let near = -0.5
  for (const [oi, ei] of pairs) {
    if (oi !== null) near = oi + 0.5
    if (ei === null) continue
    const line = newRows[ei]
    let mark = oi === null ? "" : olds[oi]
    if (oi === null) {
      // 더한 줄: 같은 기호로 시작하는 가장 가까운 옛 줄이 기호를 찍는 문단이면 그 문단처럼, 글자로 쓴 줄이면 글자로
      const like = oldRows.map((l, i) => ({ i, t: first(l) })).filter(x => headClass(x.t) === headClass(first(line)))
      const best = like.sort((a, b) => Math.abs(a.i - near) - Math.abs(b.i - near))[0]
      mark = best ? olds[best.i] : ""
    }
    const r = mark ? dropMark(mark, line) : { text: line }
    if (!isText(r.text)) return null
    // 줄을 더하거나 빼면 뒤 번호는 저절로 바뀐다
    if (r.note && !(newRows.length !== oldRows.length && headClass(first(line)) === headClass(mark))) heads.note = r.note
    heads.news.push(mark)
    rows.push(r.text)
  }
  const put = (lines: string[], texts: string[]) => { let k = 0; return lines.map(l => (isText(l) ? texts[k++] : l)).join("<br>") }
  if (broken && heads.note) return null
  return { before: put(was, bare), after: put(now, rows), newLines: rows.map(plain), ...(broken ? {} : { heads }) }
}

/** 새 줄(기호 mark)이 본뜰 문단: 같은 부류의 기호를 찍는 가장 가까운 문단 번호. 없으면 -1 */
export function likeHead(olds: readonly string[], mark: string, near: number): number {
  let best = -1
  olds.forEach((o, i) => { if (headClass(o) === headClass(mark) && (best < 0 || Math.abs(i - near) < Math.abs(best - near))) best = i })
  return best
}

/** 새 행에 넣을 칸의 줄. styles 는 줄마다 서식 조각(이으면 줄 글), like 는 줄마다 본뜰 문단의 번호(본뜬 칸의 글 있는 문단 가운데) */
export interface NewRowCell {
  lines: string[]
  styles?: Array<{ segs: string[]; flags: number[] } | undefined>
  like?: number[]
  note?: string
}

/**
 * 새 행 칸의 줄에서 본뜬 칸의 문단이 찍는 기호를 뗀다. 그대로 쓰면 "- 새 글" 이 "- - 새 글" 로 찍혔다. irText·paras 는 본뜬 칸의
 * 칸 글과 문단 글. 기호가 없는 칸이면 null
 */
export function newRowHeads(irText: string, paras: string[], cell: NewRowCell): NewRowCell | null {
  const texts = paras.filter(p => normForMatch(p) !== ""), olds = cellHeads(irText, texts)
  if (!olds) return null
  const first = (line: string) => line.trim().split(/\s/, 1)[0]
  const firsts = texts.map((t, i) => olds[i] || first(t))
  const out: NewRowCell = { lines: [], styles: cell.styles && [], like: [] }
  for (const [i, raw] of (cell.lines.length ? cell.lines : [""]).entries()) {
    const line = raw.trim()
    let at = line ? likeHead(firsts, first(line), i) : -1
    // 본뜬 칸에 없는 머리로 시작하는 줄은 기호를 찍지 않는 문단을 본뜬다
    if (at < 0) at = likeHead(olds, "", i)
    if (at < 0) {
      at = Math.min(i, olds.length - 1)
      if (line) out.note = PRINTED
    }
    const text = olds[at] && headClass(first(line)) === headClass(olds[at]) ? line.slice(first(line).length).trim() : line
    const st = cell.styles?.[i]
    out.lines.push(text)
    out.like!.push(at)
    out.styles?.push(st && cutStyled(st, st.segs.join("").length - text.length))
  }
  return out
}

/** 서식 조각의 앞 n 글자를 뺀다 */
function cutStyled(st: { segs: string[]; flags: number[] }, n: number): { segs: string[]; flags: number[] } {
  const segs: string[] = [], flags: number[] = []
  st.segs.forEach((s, k) => {
    if (s.length > n) { segs.push(s.slice(n)); flags.push(st.flags[k]) }
    n = Math.max(0, n - s.length)
  })
  return { segs, flags }
}

/** 기호 없는 새 줄을 기호 찍는 문단처럼 넣었다 */
export const markPrinted = (heads: CellHeads): void => { heads.note ??= PRINTED }

/** 마크다운과 다르게 남은 기호를 알린다: 글을 고쳤으면(applied) 부분 적용, 아니면 건너뜀. 이미 건너뛴 까닭을 적은 칸이면 두 번 알리지 않는다 */
export function noteHeads(skipped: PatchSkip[], heads: { note?: string } | undefined, applied: number, notes: number, before: string, after: string): void {
  if (!heads?.note || applied === 0 && skipped.length > notes) return
  skipped.push({ reasonCode: "HEAD_MARKER", reason: heads.note, before: summarize(before), after: summarize(after), ...(applied ? { partial: true } : {}) })
}
