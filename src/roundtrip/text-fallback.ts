/**
 * 좌표 매핑으로 못 고친 편집의 대체 경로 — 원문 글을 문단에서 글로 찾아 그 문단들의 바뀐 낱말 자리만 고친다.
 *
 * 패치는 IR 블록·표 좌표를 소스맵에 맞대 고치는데, 틀 표·위첨자 섞인 문단·셀 안 글상자처럼 좌표 재현이 어긋나면 편집을
 * 통째로 건너뛰었다(사용자는 "수정 불가"만 받음). 여기는 좌표 없이 글로 찾는다:
 * - 글 편집: 문서 문단을 차례로 이어 원문 글(공백 무시)과 같은 문단 묶음을 찾고, 낱말 diff 덩어리마다 그 자리만 쓴다.
 *   문단·글자 모양·칸·줄바꿈은 그대로고, 새 글만 마크다운 서식대로 넣는다. 같은 글이 여러 곳이면 IR 에서 몇 번째 등장인지로 고른다.
 * - 표 칸 편집: 표의 행을 칸 글로 맞대(행 순서·칸 수가 같아야) 칸을 짚는다 — 빈 칸 채우기도 된다. 행을 못 맞대면 칸 글로 찾는다.
 */

import { buildParagraphSplices, hasPua, puaShownMap, shownText, type SectionScan, type ScanCell, type ScanParagraph, type ScanTable, type SpliceEdit } from "./source-map.js"
import { paraTokens, putBreaks, tokenSplices, type TextTok } from "./line-break-edit.js"
import { BR_MARK } from "../table/break-marks.js"
import { MATH_MARK, maskMath, sameMaths } from "../math-span.js"
import { LINK_MARK, sameLinkPair } from "./link-fields.js"
import { styledFill } from "./structure-edit.js"
import { onShownText, wordHunks, styleSplice, styledInline, trimStyled, flagsPerChar, EMPH_SCRIPT, type InsertStyle, type RawEdit } from "./inline-edit.js"
import { recolorBlankCell, type CharPrBook } from "./char-pr.js"
import { AUTONUM_PREFIX_RE, MATH_EDIT_SKIP, stripHeadMarker } from "./markdown-units.js"
import type { PatchSkipCode } from "../types.js"

const isWs = (c: string | undefined): boolean => c !== undefined && /\s/.test(c)
const SKIPPED = new RegExp(`[\\s${LINK_MARK}]+`, "g")
const key = (s: string): string => s.replace(SKIPPED, "")
/** 원문 글의 열쇠: 기호 글꼴 글자(PUA)와 소프트 하이픈은 파서가 낸 글자로 (sanitizePua) */
const rawKey = (raw: string): string => key((hasPua(raw) ? puaShownMap(raw).text : raw).replaceAll("\u00ad", "-"))

/** 글로 찾아 고칠 글: 평문(줄은 "\n", 수식은 MATH_MARK)과 글자마다 서식 비트 (EMPH_*), 수식 스팬 목록 */
export interface StyledText { plain: string; flags: number[]; maths?: string[] }

/** 마크다운 인라인 글 → 강조 표지·첨자 태그를 걷은 평문과 글자마다 서식 비트 (앞뒤 빈칸은 깎는다) */
export function styledText(md: string): StyledText {
  const { text, maths } = maskMath(md), st = trimStyled(styledInline(text))
  return { plain: st.plain, flags: flagsPerChar(st.segs, st.flags), maths }
}

/** 편집 하나의 서식: 새 글은 마크다운대로(InsertStyle), orig 는 고치지 않은 글의 강조가 바뀌었는지 보는 원문 비트 */
export interface FallbackStyle extends InsertStyle { orig: number[] }

/** 원문 마크다운에 보이던 서식 비트. 파서가 첨자는 늘 태그로 내므로 첨자는 늘 보이는 것으로 친다 */
export const knownFlags = (orig: StyledText): number => orig.flags.reduce((a, b) => a | b, EMPH_SCRIPT)

export function fallbackStyle(orig: StyledText, next: StyledText, book: CharPrBook | undefined): FallbackStyle {
  return { orig: orig.flags, flags: next.flags, known: knownFlags(orig), flagsOf: id => book?.flagsOf(id), variant: (id, f) => book?.variant(id, f) }
}

const CUTS = new RegExp(`[\\n${MATH_MARK}${LINK_MARK}]`), NOT_CUTS = new RegExp(`[^\\n${MATH_MARK}${LINK_MARK}]+`, "g")

/** 낱말 diff (wordHunks). 줄·수식·링크의 차례가 같으면 그 사이 글끼리 맞댄다: 여러 줄을 다 고친 칸의 새 글이 첫 줄 자리에 몰리고 뒤 문단이 비지 않게 */
function editHunks(orig: string, next: string): ReturnType<typeof wordHunks> {
  const a = orig.split(CUTS), b = next.split(CUTS)
  if (orig.replace(NOT_CUTS, "") !== next.replace(NOT_CUTS, "")) return wordHunks(orig, next)
  let s = 0, t = 0
  return a.flatMap((line, i) => {
    const out = wordHunks(line, b[i]).map(h => ({ ...h, s: h.s + s, e: h.e + s, t: h.t + t }))
    s += line.length + 1
    t += b[i].length + 1
    return out
  })
}

/** 고치지 않은 글의 강조가 바뀌었는가. 그 글자 모양은 안 고치므로 부분 적용으로 알린다 */
export function keptRestyled(origPlain: string, newPlain: string, orig: number[], next: number[]): boolean {
  let a = 0, b = 0
  const differs = (to: number): boolean => {
    for (; a < to; a++, b++) if (!isWs(origPlain[a]) && orig[a] !== next[b]) return true
    return false
  }
  for (const h of editHunks(origPlain, newPlain)) {
    if (differs(h.s)) return true
    a = h.e
    b = h.t + h.text.length
  }
  return differs(origPlain.length)
}

/** 띄어쓰기 수만 다른 칸 글인가 (줄 수는 같아야) */
export function sameCellText(a: string, b: string): boolean {
  const lines = (s: string) => s.split("\n").map(l => l.replace(/\s+/g, " ").trim()).join("\n")
  return lines(a) === lines(b)
}

export interface FallbackCtx {
  scans: SectionScan[]
  sectionSplices: SpliceEdit[][]
  /** header 글자 모양 책 — 빈 칸에 숨은 안내 색을 새 글에서 뺀다 */
  charBook?: CharPrBook
}

function tableParagraphs(table: ScanTable, out: ScanParagraph[]): void {
  for (const row of table.rows) for (const cell of row) {
    out.push(...cell.paragraphs.filter(p => !p.deleted))
    for (const t of cell.tables) tableParagraphs(t, out)
  }
}

/** 섹션의 모든 문단 (본문·표 칸·글상자·캡션 등, 문서 순서). 변경 추적으로 지운 문단은 뺀다(파서가 내지 않는 글) */
export function sectionParagraphs(scan: SectionScan): ScanParagraph[] {
  const out: ScanParagraph[] = [...scan.bodyParagraphs, ...scan.excludedParagraphs].filter(p => !p.deleted)
  for (const t of scan.tables) tableParagraphs(t, out)
  for (const t of scan.orphanTables) tableParagraphs(t, out)
  return [...new Set(out)].sort((a, b) => a.start - b.start)
}

export function scanTableParagraphs(table: ScanTable): ScanParagraph[] {
  const out: ScanParagraph[] = []
  tableParagraphs(table, out)
  return out.sort((a, b) => a.start - b.start)
}

/** 줄 머리 부호(문단 번호·글머리가 그린 "- " "1." 등). 원문 hp:t 에 없을 수 있다. 글머리표는 어떤 기호든 된다(● ⚪ ❏ ☞ ◆ ✔ …) */
const LEAD_RE = /^(?:[\p{P}\p{S}\p{M}ㅇㆍ]|[➊-➓①-⑳])$/u

/** 줄 첫머리의 머리 부호 낱말. 없으면 "" */
const leadOf = (line: string): string => {
  const w = line.match(/^(\S+)\s/)?.[1] ?? ""
  return LEAD_RE.test(w) || AUTONUM_PREFIX_RE.test(w) ? w : ""
}

/** 줄("\n")별 머리 부호 글자 표시 + 줄을 공백으로 이은 글 */
function withOptionalLeads(plain: string): { text: string; opt: boolean[] } {
  const opt: boolean[] = new Array(plain.length).fill(false)
  let at = 0
  for (const line of plain.split("\n")) {
    opt.fill(true, at, at + leadOf(line).length)
    at += line.length + 1
  }
  return { text: plain.replace(/\n/g, " "), opt }
}

/** 이어 붙인 글(공백 무시)이 target 과 같은 문단 묶음들 — target 의 머리 부호 글자는 원문에 없어도 된다. 빈 문단으로 시작하지 않는다 */
function findRuns(texts: string[], target: string, opt: boolean[]): Array<[number, number]> {
  const tch: string[] = [], topt: boolean[] = []
  for (let k = 0; k < target.length; k++) if (!isWs(target[k])) { tch.push(target[k]); topt.push(opt[k] || target[k] === LINK_MARK) }
  const keys = texts.map(rawKey)
  const pastLead = (t: number): number => { while (t < tch.length && topt[t]) t++; return t }
  const match = (k: string, t: number): number => {
    for (const c of k) {
      while (t < tch.length && tch[t] !== c && topt[t]) t++
      if (tch[t] !== c) return -1
      t++
    }
    return t
  }
  /** 문단 글 k 를 target 위치 t 부터 맞대 다음 위치 (못 맞추면 -1). 머리 부호를 건너뛴 자리부터 본다: "1." 을 찍는 문단의 글이 "10월" 로 시작하면 부호의 1 이 글의 첫 글자와 맞는다 */
  const eat = (k: string, t: number): number => {
    const bare = pastLead(t), at = bare > t ? match(k, bare) : -1
    return at >= 0 ? at : match(k, t)
  }
  const done = (t: number): boolean => pastLead(t) === tch.length
  const out: Array<[number, number]> = []
  for (let i = 0; i < texts.length; i++) {
    if (!keys[i]) continue
    let t = eat(keys[i], 0)
    let j = i
    while (t >= 0 && !done(t) && j + 1 < texts.length && j - i < 60) t = eat(keys[++j], t)
    if (t >= 0 && done(t)) out.push([i, j])
  }
  return out
}

/** norm[i] 의 원문 위치. 원문 여분 공백은 건너뛰고, 원문에 없는 IR 공백·머리 부호는 폭 0 으로 둔다. 못 맞추면 null */
function align(raw: string, norm: string, opt?: boolean[]): { pos: number[]; zw: boolean[] } | null {
  const pos: number[] = new Array(norm.length)
  const zw: boolean[] = new Array(norm.length).fill(false)
  let j = 0
  for (let i = 0; i < norm.length; i++) {
    const a = norm[i]
    if (a === LINK_MARK) { pos[i] = j; zw[i] = true; continue }
    for (;;) {
      const b = raw[j]
      if (b !== undefined && (a === b || (isWs(a) && isWs(b)) || (a === "-" && b === "\u00ad"))) { pos[i] = j++; break }
      if (isWs(b)) { j++; continue }
      if (isWs(a) || opt?.[i]) { pos[i] = j; zw[i] = true; break }
      return null
    }
  }
  if (raw.slice(j).trim() !== "") return null
  return { pos, zw }
}

/** 원문 글 T 와 IR 평문을 맞대 낱말 diff 덩어리를 T 좌표 편집으로 (못 맞대면 null) */
const mapHunks = (T: string, origPlain: string, newPlain: string, opt?: boolean[]): RawEdit[] | null =>
  onShownText(T, (text, rawAt) => shownHunks(text, rawAt, origPlain, newPlain, opt))

function shownHunks(T: string, rawAt: (i: number) => string, origPlain: string, newPlain: string, opt?: boolean[]): RawEdit[] | null {
  const al = align(T, origPlain, opt)
  if (!al) return null
  const { pos, zw } = al
  const n = origPlain.length
  const endOf = (k: number): number => pos[k] + (zw[k] ? 0 : 1)
  const tail = n > 0 ? endOf(n - 1) : 0
  const out: RawEdit[] = []
  for (const h of editHunks(origPlain, newPlain)) {
    if (h.text.includes(LINK_MARK)) return null
    // 링크 바로 앞뒤에 넣는 글: 넣는 자리만으로는 링크 안인지 밖인지 모른다. 같은 쪽 옆 글자까지 바꾸는 편집으로 넓힌다
    const after = origPlain[h.s] === LINK_MARK, before = origPlain[h.s - 1] === LINK_MARK
    if (h.s === h.e && (after || before)) {
      const k = before ? h.s : h.s - 1
      if (k < 0 || k >= n || zw[k] || after && before) return null
      const c = rawAt(pos[k])
      out.push({ start: pos[k], end: pos[k] + 1, text: before ? h.text + c : c + h.text, at: before ? h.t : h.t - 1 })
      continue
    }
    const start = h.s < n ? pos[h.s] : tail
    out.push({ start, end: h.e > h.s ? Math.max(start, endOf(h.e - 1)) : start, text: h.text, at: h.t })
  }
  return out
}

/** 줄 머리 부호 표시를 붙인 평문 — fallbackTextEdit 와 같은 꼴(줄은 "\n") 입력 */
export function prepareFallback(origLines: string, newLines: string): { origPlain: string; newPlain: string; opt: boolean[] } {
  const { text, opt } = withOptionalLeads(origLines)
  return { origPlain: text, newPlain: newLines.replace(/\n/g, " "), opt }
}

/**
 * 문단 묶음(texts, 문서 순서)의 편집을 문단별 글 좌표 편집으로 나눈다 — 문단 경계에 걸친 덩어리는 첫 문단에 새 글, 나머지 문단의
 * 겹친 글은 지운다. 못 맞대면 null
 */
export function planRunEdits(texts: string[], origPlain: string, newPlain: string, opt?: boolean[]): RawEdit[][] | null {
  const edits = mapHunks(texts.join("\n"), origPlain, newPlain, opt)
  if (!edits || edits.length === 0) return null
  const offs: number[] = []
  let o = 0
  for (const t of texts) { offs.push(o); o += t.length + 1 }
  const out: RawEdit[][] = texts.map(() => [])
  for (const e of edits) {
    let placed = false
    for (let k = 0; k < texts.length && e.end > e.start; k++) {
      const a = Math.max(e.start, offs[k]), b = Math.min(e.end, offs[k] + texts[k].length)
      if (a >= b) continue
      out[k].push({ start: a - offs[k], end: b - offs[k], text: placed ? "" : e.text, at: e.at })
      placed = true
    }
    if (placed || !e.text) continue
    // 넣기(또는 문단 경계만 덮은 덩어리) — 시작 자리를 담은 문단에
    const k = offs.findIndex((off, i) => e.start >= off && e.start <= off + texts[i].length)
    if (k < 0) return null
    out[k].push({ start: e.start - offs[k], end: e.start - offs[k], text: e.text, at: e.at })
  }
  // 문서에 없는 줄머리 기호만 지운 편집은 바꿀 글이 없다
  return out.some(l => l.length) ? out : null
}

function overlaps(a: SpliceEdit, b: SpliceEdit): boolean {
  if (a.start < b.end && b.start < a.end) return true
  return (a.start === a.end && a.start > b.start && a.start < b.end) || (b.start === b.end && b.start > a.start && b.start < a.end)
}

function pushSplices(ctx: FallbackCtx, section: number, splices: SpliceEdit[]): boolean {
  const cur = ctx.sectionSplices[section]
  if (splices.some(s => cur.some(c => overlaps(s, c)))) return false
  cur.push(...splices)
  return true
}

/** 한 구역의 문단 묶음 글(origPlain)을 newPlain 으로 고치는 splice: 바뀐 낱말 자리만. style 을 주면 새 글을 그 서식대로 넣고, 못 옮긴 서식은 style.missed 에 적는다 */
export function runSplices(paras: ScanParagraph[], xml: string, origPlain: string, newPlain: string, opt?: boolean[], style?: FallbackStyle): SpliceEdit[] | null {
  let T = ""
  let br = ""
  const toks: TextTok[] = []
  for (const p of paras) {
    if (T) T += "\n" // 문단 경계 — 낱자가 아니라 고치는 범위에 들어도 남는다
    const pt = paraTokens(p, xml, T.length)
    if (!pt) return null
    T += pt.text
    toks.push(...pt.toks)
    br ||= pt.br
  }
  const edits = mapHunks(T, origPlain, newPlain, opt)
  if (!edits || edits.length === 0) return null
  br ||= "<hp:lineBreak/>"
  const splices: SpliceEdit[] = []
  for (const e of edits) {
    const sp = tokenSplices(toks, [e], br)
    if (!sp) return null
    // 새 글을 싣는 첫 splice 만 서식대로 가른다 (나머지는 지우기)
    const para = style && e.text && paras.find(p => p.tRanges.some(t => !t.selfClosing && t.contentStart <= sp[0].start && sp[0].start <= t.contentEnd)
      || p.drawn?.some(q => q.start === sp[0].start || q.end === sp[0].start))
    splices.push(...((para && styleSplice(sp[0], e.text, e.at!, para, xml, style, br)) || [sp[0]]), ...sp.slice(1))
  }
  return splices
}

/** runSplices 를 ctx 에 싣는다. 이미 실은 splice 와 겹치면 싣지 않는다 */
function editRun(ctx: FallbackCtx, paras: ScanParagraph[], origPlain: string, newPlain: string, opt?: boolean[], style?: FallbackStyle): boolean {
  const section = paras[0].sectionIndex, xml = ctx.scans[section]?.xml
  const splices = xml ? runSplices(paras, xml, origPlain, newPlain, opt, style) : null
  if (!splices || !pushSplices(ctx, section, splices)) return false
  if (style && keptRestyled(origPlain, newPlain, style.orig, style.flags)) style.missed = (style.missed ?? 0) + 1
  return true
}

/** 구역마다의 문단(sections) 가운데 글(prepareFallback 을 거친 평문)이 든 묶음. 같은 글이 여러 곳이면 occ 번째 (total = IR 등장 수) */
export function pickRun<P>(sections: P[][], textOf: (p: P) => string, origPlain: string, opt: boolean[], occ: number, total: number): P[] | undefined {
  const pick = (lead: boolean[]): P[] | undefined => {
    const runs = sections.flatMap(ps => findRuns(ps.map(textOf), origPlain, lead).map(([i, j]) => ps.slice(i, j + 1)))
    // 짧은 글("1" "계")은 순번이 어긋나기 쉬워 하나뿐일 때만
    return runs.length === 1 ? runs[0] : runs.length === total && key(origPlain).length >= 4 ? runs[occ] : undefined
  }
  // 머리 부호가 없는 같은 글의 문단까지 걸려 못 고르면 그 부호를 글로 적은 문단만 본다
  return pick(opt) ?? (opt.some(Boolean) ? pick([]) : undefined)
}

/** 글이 든 원문 문단 묶음. occ·total·scope 는 fallbackTextEdit 와 같다 */
export function findTextRun(scans: SectionScan[], origPlain: string, opt: boolean[], occ = 0, total = 1, scope?: ScanParagraph[]): ScanParagraph[] | undefined {
  return pickRun(scans.map((scan, s) => scope ? scope.filter(p => p.sectionIndex === s) : sectionParagraphs(scan)), shownText, origPlain, opt, occ, total)
}

/** 마크다운과 다르게 남은 머리 기호: note 는 알릴 말, mark 는 문단 모양이 찍는 기호 */
export interface HeadNote { note?: string; mark?: string }

/** 줄마다 문단 모양이 찍는 머리 기호("" 는 없거나 글로 적은 것). texts 는 그 줄들이 든 원문 문단의 글. 맞대지 못하면 null */
function drawnHeads(texts: string[], lines: string[]): string[] | null {
  const heads = lines.map(() => "")
  let i = 0
  for (const text of texts.map(rawKey)) {
    if (!text) continue
    while (i < lines.length && !key(lines[i])) i++
    if (i === lines.length) return null
    /** 첫 줄을 first 로 볼 때 문단 글이 끝나는 줄의 다음 번호. 글이 다르면 -1 */
    const end = (first: string): number => {
      let got = key(first), j = i + 1
      while (got.length < text.length && j < lines.length) got += key(lines[j++])
      return got === text ? j : -1
    }
    const mark = leadOf(lines[i]), drawn = mark ? end(lines[i].slice(mark.length)) : -1
    if (drawn >= 0) heads[i] = mark
    i = drawn >= 0 ? drawn : end(lines[i])
    if (i < 0) return null
  }
  return lines.slice(i).some(key) ? null : heads
}

/**
 * 문단 모양이 찍는 머리 기호를 원본·편집본 글에서 뗀다. 기호는 원문 글에 없어, 그대로 맞대면 바꾼 기호가 본문 글로 들어간다. texts 는 그 글이
 * 든 원문 문단의 글. 뗄 기호가 없거나 맞대지 못하면 null
 */
export function withoutDrawnHeads(texts: string[], orig: StyledText, next: StyledText): ({ o: StyledText; e: StyledText } & HeadNote) | null {
  const was = orig.plain.split("\n"), now = next.plain.split("\n"), heads = drawnHeads(texts, was)
  // 줄 수를 바꾼 편집은 첫 줄의 기호만 짝을 안다
  if (!heads?.some(Boolean) || was.length !== now.length && heads.some((h, i) => h && i > 0)) return null
  const cut = (s: StyledText, lines: string[], bare: (line: string, i: number) => string): StyledText => {
    const out: string[] = [], flags: number[] = []
    let at = 0
    lines.forEach((line, i) => {
      const text = heads[i] ? bare(line, i) : line
      // 뺀 글은 이어진 한 구간이다 (줄 첫머리의 기호, 또는 앞에 글을 넣은 기호)
      let same = 0
      while (same < text.length && text.at(-1 - same) === line.at(-1 - same)) same++
      const to = line.length - same
      flags.push(...s.flags.slice(at, at + to - (line.length - text.length)), ...s.flags.slice(at + to, at + line.length + 1))
      out.push(text)
      at += line.length + 1
    })
    return { ...s, plain: out.join("\n"), flags }
  }
  let note: string | undefined
  const o = cut(orig, was, (line, i) => line.slice(heads[i].length).trimStart())
  const e = cut(next, now, (line, i) => {
    if (!key(line)) return line
    const r = stripHeadMarker(was[i], line.trimStart())
    note ??= r.note
    return r.text.trimStart()
  })
  return { o, e, note, mark: heads.find(Boolean) }
}

/**
 * 글 편집 하나를 원문에서 글로 찾아 고친다. occ = 같은 글의 IR 등장 순번(0부터), total = IR 등장 수.
 * scope 를 주면 그 문단들(문서 순서, 섹션마다 따로 잇는다)에서만 찾는다. 순번도 그 범위 안의 것. 고쳤으면 true.
 * 마크다운과 다르게 남은 머리 기호는 head 에 적는다. 기호만 바꾸거나 지운 편집은 고칠 글이 없어 적기만 하고 false
 */
export function fallbackTextEdit(
  ctx: FallbackCtx, origLines: string, newLines: string, occ = 0, total = 1, scope?: ScanParagraph[], style?: FallbackStyle, head?: HeadNote,
): boolean {
  const { origPlain, newPlain, opt } = prepareFallback(origLines, newLines)
  if (!key(origPlain) || origPlain === newPlain) return false
  const run = findTextRun(ctx.scans, origPlain, opt, occ, total, scope)
  const done = run && editHeaded(ctx, run, { plain: origLines, flags: style?.orig ?? [] }, { plain: newLines, flags: style?.flags ?? [] }, style, true)
  if (done && head) Object.assign(head, { note: done.note, mark: done.mark })
  return !!done?.applied
}

/** 문단들의 글 o 를 e 로 고친다. joined 면 줄을 공백으로 이어 맞댄다. 머리 기호만 바꾼 편집은 applied 0, 못 고치면 null */
function editHeaded(ctx: FallbackCtx, paras: ScanParagraph[], o: StyledText, e: StyledText, style: FallbackStyle | undefined, joined: boolean): { applied: 0 | 1 } & HeadNote | null {
  const bare = withoutDrawnHeads(paras.map(shownText), o, e), head = { note: bare?.note, mark: bare?.mark }
  if (bare) ({ o, e } = bare)
  if (head.note && sameCellText(o.plain, e.plain)) return { applied: 0, ...head }
  const { origPlain, newPlain, opt } = joined ? prepareFallback(o.plain, e.plain) : { origPlain: o.plain, newPlain: e.plain }
  const own = style && { ...style, orig: o.flags, flags: e.flags, missed: 0 }
  if (!editRun(ctx, paras, origPlain, newPlain, opt, own)) return null
  if (own?.missed) style!.missed = (style!.missed ?? 0) + own.missed
  return { applied: 1, ...head }
}

/**
 * 칸 하나의 문단 글 전체를 원문 칸 글과 맞대 바뀐 낱말 자리만 고친다. 강제 줄바꿈과 문단이 섞여 줄과 문단이 1:1 이 아닌 칸용이고, 줄을
 * 늘리거나 줄인 편집은 문단을 더하고 빼는 일이라 받지 않는다. 못 맞대면 null
 */
export function fallbackCellEdit(ctx: FallbackCtx, cell: ScanCell, before: StyledText, after: StyledText): RunResult | null {
  [before, after] = sameLinkPair(before, after)
  if (before.plain.split("\n").length !== after.plain.split("\n").length) return null
  const style = fallbackStyle(before, after, ctx.charBook)
  const done = editHeaded(ctx, cell.paragraphs, before, after, style, false)
  return done && { applied: done.applied, unstyled: !!style.missed, note: done.note }
}

/** 문단 묶음 하나를 고친 결과: 못 옮긴 서식이 있으면 unstyled, 마크다운과 다르게 남은 머리 기호가 있으면 note. 그 기호만 바꾼 편집은 applied 0 */
export interface RunResult { applied: 0 | 1; unstyled: boolean; note?: string }

const cellKey = (c: ScanCell): string => rawKey(c.paragraphs.map(shownText).join(""))
/** 열쇠마다 나온 자리들 (행마다 온 표를 다시 훑으면 1만 행에 1분이 넘는다) */
function indexBy(keys: string[]): Map<string, number[]> {
  const at = new Map<string, number[]>()
  keys.forEach((k, i) => { const l = at.get(k); if (l) l.push(i); else at.set(k, [i]) })
  return at
}

/** 빈 칸에 글 넣기: 첫 문단에 마크다운 서식대로 쓴다. 줄은 줄바꿈 요소로 */
function fillEmptyCell(ctx: FallbackCtx, table: ScanTable, cell: ScanCell, text: string, style: FallbackStyle): boolean {
  const para = cell.paragraphs[0]
  const xml = para && ctx.scans[para.sectionIndex]?.xml
  if (!xml) return false
  const plain = text.replaceAll("\n", BR_MARK), sp = buildParagraphSplices(para, plain, xml)
  if (!sp) return false
  // 서식이 같은 글자끼리 한 조각
  const cuts = [0, ...style.flags.flatMap((f, i) => (i && f !== style.flags[i - 1] ? [i] : [])), plain.length]
  const filled = styledFill(para, xml, sp, { plain, segs: cuts.slice(1).map((to, i) => plain.slice(cuts[i], to)), flags: cuts.slice(0, -1).map(at => style.flags[at] ?? 0) }, ctx.charBook)
  if (filled.missed) style.missed = 1
  const splices = filled.splices.map(s => ({ ...s, replacement: putBreaks(s.replacement, para) }))
  recolorBlankCell(table, cell, ctx, splices)
  return pushSplices(ctx, para.sectionIndex, splices)
}

/**
 * 표 칸 편집들 — grid 는 IR 표 유닛의 행별 칸 글(원본·편집, 모양 같음). 행을 칸 글로 맞대 칸을 짚고, 못 맞대면 칸 글로 찾는다.
 * 표를 모르면 around(앞뒤 원문 블록 사이 문단)에서만 칸 글을 찾는다. 고친 칸 수와 못 고친 칸, 글은 고쳤지만 서식을 못 옮긴 칸(unstyled),
 * 서식만 바꿔 안 고친 칸(styleOnly), 머리 기호가 마크다운과 다르게 남은 칸(heads) 목록을 돌려준다
 */
export function fallbackTableEdits(
  ctx: FallbackCtx, table: ScanTable | undefined, origCells: StyledText[][], newCells: StyledText[][], around?: ScanParagraph[],
): { applied: number; failed: CellEdit[]; unstyled: CellEdit[]; styleOnly: CellEdit[]; heads: HeadEdit[] } {
  let applied = 0
  const failed: CellEdit[] = [], unstyled: CellEdit[] = [], styleOnly: CellEdit[] = [], heads: HeadEdit[] = []
  const pairs = origCells.map((r, i) => r.map((c, j) => sameLinkPair(c, newCells[i][j])))
  origCells = pairs.map(r => r.map(p => p[0]))
  newCells = pairs.map(r => r.map(p => p[1]))
  const origRows = origCells.map(r => r.map(c => c.plain)), newRows = newCells.map(r => r.map(c => c.plain))
  const scope = table ? scanTableParagraphs(table) : around
  // 칸 글 등장 순번 (표 안에서)
  const allOrig = origRows.flat().map(key)
  const seen = new Map<string, number>()
  const occOf = allOrig.map(k => { const c = seen.get(k) ?? 0; seen.set(k, c + 1); return c })
  // 행 맞대기: 칸 글을 이은 열쇠가 같은 행, 같은 열쇠 행이 여럿이면 순번으로
  const rowKeys = origRows.map(r => r.map(key).join("|"))
  const scanAt = indexBy(table?.rows.map(r => r.map(cellKey).join("|")) ?? []), irAt = indexBy(rowKeys)
  const rowSeen = new Map<string, number>()
  let flat = 0
  for (let r = 0; r < origRows.length; r++) {
    const o = origRows[r], e = newRows[r], rk = rowKeys[r]
    const ro = rowSeen.get(rk) ?? 0
    rowSeen.set(rk, ro + 1)
    const hits = scanAt.get(rk) ?? []
    const scanRow = table && (hits.length === 1 ? table.rows[hits[0]] : hits.length === irAt.get(rk)!.length ? table.rows[hits[ro]] : undefined)
    for (let c = 0; c < o.length; c++, flat++) {
      const edit: CellEdit = { before: o[c], after: e[c] }
      const style = fallbackStyle(origCells[r][c], newCells[r][c], ctx.charBook)
      if (!sameMaths(origCells[r][c].maths ?? [], newCells[r][c].maths ?? [])) { failed.push({ ...edit, reasonCode: "MATH_EDIT", reason: MATH_EDIT_SKIP }); continue }
      if (sameCellText(o[c], e[c])) {
        if (keptRestyled(o[c], e[c], style.orig, style.flags)) styleOnly.push(edit)
        continue
      }
      const cell = scanRow && scanRow.length === o.length ? scanRow[c] : undefined, head: HeadNote = {}
      let ok = false
      if (table && cell) {
        ok = key(o[c]) ? editRun(ctx, cell.paragraphs, o[c], e[c], undefined, style) : fillEmptyCell(ctx, table, cell, e[c], style)
      }
      // 글 찾기는 줄을 공백으로 이어 맞댄다: 줄 수를 바꾼 편집을 넣으면 새 줄이 앞 줄 끝에 이어진다
      if (!ok && key(o[c]) && o[c].split("\n").length === e[c].split("\n").length) {
        const k = allOrig[flat]
        ok = fallbackTextEdit(ctx, o[c], e[c], occOf[flat], allOrig.filter(x => x === k).length, scope, style, head)
      }
      if (head.note) heads.push({ ...edit, note: head.note, applied: +ok })
      if (ok) applied++
      else if (!head.note) failed.push(edit)
      if (ok && style.missed) unstyled.push(edit)
    }
  }
  return { applied, failed, unstyled, styleOnly, heads }
}

export interface CellEdit { before: string; after: string; reasonCode?: PatchSkipCode; reason?: string }
/** 머리 기호가 마크다운과 다르게 남은 편집. applied 는 글을 고친 수 */
export interface HeadEdit { before: string; after: string; note: string; applied: number }
