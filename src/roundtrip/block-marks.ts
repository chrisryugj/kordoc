/**
 * 편집본의 블록 표지(제목 "#"·인용 ">"·코드 블록·구분선·그림 줄·항목 부호) 다루기. HWPX·HWP 패치가 같이 쓴다.
 *
 * 원본 마크다운은 블록마다 빈 줄로 띄우고 글자 "#"·">"·"`" 는 역슬래시로 적는다. 그래서 편집본에 새로 나온 맨 표지는 글자가 아니라 표지다.
 */

import { FENCE_RE, QUOTE_RE, RULE_RE } from "../shared/md-marks.js"
import { isDateLine } from "../shared/numbering.js"
import { normalizedSimilarity } from "../diff/text-diff.js"
import type { PatchSkip } from "../types.js"
import { styledInline } from "./inline-edit.js"
import { alignUnitsEx, isQuoted, looseRaw, summarize, type MdUnit } from "./markdown-units.js"
import { markerClass } from "./structure-edit.js"

const HEADING_RE = /^#{1,6}\s+(?=\S)/
const IMAGE_RE = /^!\[[^\]]*\]\([^)]*\)\s*$/
const unquote = (line: string): string => line.replace(QUOTE_RE, "")
const fences = (lines: string[]): number => lines.filter(l => FENCE_RE.test(l)).length

/** 편집본 전체를 감싼 코드 블록 표지를 벗긴다: 언어 모델이 고친 문서를 "```markdown" 으로 감싸 돌려준 것 */
export function unwrapFence(md: string): string {
  const m = /^\s*(`{3,}|~{3,})[ \t]*(markdown|md)?[ \t]*\r?\n([\s\S]*)\n[ \t]*\1\s*$/i.exec(md)
  return m && (m[2] || !fences(m[3].split("\n"))) ? m[3] : md
}

function unitOf(lines: string[], glued: boolean, code = false): MdUnit {
  const alone = lines.length === 1 && !code ? lines[0] : ""
  return {
    kind: RULE_RE.test(alone) ? "separator" : IMAGE_RE.test(alone) ? "image" : "text", raw: lines.join("\n"), lines,
    ...(glued ? { glued: true as const } : undefined), ...(code ? { code: true as const } : undefined),
  }
}

/**
 * 코드 블록의 줄을 제 단위로 떼어 표시한다. 닫는 줄이 없으면 그 단위의 끝까지만 코드 블록이다: 문서 끝까지로 보면 뒤의 편집이 모두 빠진다
 */
function cutFences(units: MdUnit[]): MdUnit[] {
  const total = units.reduce((n, u) => n + (u.kind === "text" ? fences(u.lines) : 0), 0)
  if (!total) return units
  const out: MdUnit[] = []
  let open = false, seen = 0
  for (const u of units) {
    if (u.kind !== "text" || !open && !fences(u.lines)) { out.push(open ? { ...u, code: true } : u); continue }
    const parts: { lines: string[]; code: boolean }[] = []
    let fresh = true
    for (const line of u.lines) {
      const fence = FENCE_RE.test(line)
      if (fresh || fence && !open) parts.push({ lines: [], code: open || fence })
      parts[parts.length - 1].lines.push(line)
      fresh = fence && open
      if (fence) { open = !open; seen++ }
    }
    parts.forEach((p, i) => out.push(unitOf(p.lines, i > 0 || !!u.glued, p.code)))
    if (seen === total) open = false
  }
  return out
}

/** 항목 부호로 시작하는 줄인가. 날짜("2027. 1. 2.")는 번호 꼴이어도 아니다 */
function isItem(line: string): boolean {
  const { plain } = styledInline(unquote(line))
  return !isDateLine(plain) && (/^\+\s/.test(plain) || markerClass(plain) !== "")
}

/** 앞줄(last, 묶음의 첫 줄은 first)과 한 문단일 수 없는 줄인가. 제목은 묶음의 첫 줄로 본다(글에 줄바꿈이 든 제목). inBox 면 인용 표지는 보지 않는다 */
function isApart(first: string, last: string, line: string, inBox = false): boolean {
  return HEADING_RE.test(unquote(first)) || HEADING_RE.test(unquote(line))
    || [last, line].some(l => RULE_RE.test(l) || IMAGE_RE.test(l)) || !inBox && QUOTE_RE.test(last) !== QUOTE_RE.test(line)
}

/** 이 줄을 이으면 원본 글에 그 줄 길이의 절반 넘게 가까워지는가: 원본 한 줄을 여러 줄로 나눠 적은 글이다 */
function continues(part: string, line: string, whole: string): boolean {
  const gap = (text: string): number => (1 - normalizedSimilarity(text, whole)) * Math.max(text.length, whole.length)
  return gap(part) - gap(`${part} ${line}`) >= line.length / 2
}

/**
 * 빈 줄 없이 이어 쓴 블록을 가른다: 제목·인용·구분선·그림·코드 블록의 앞뒤와 항목 부호로 시작하는 줄 앞. 한 단위로 두면 줄을 빈칸으로 이으므로
 * 제목 아래 빈 줄을 지운 편집이 제목과 본문을 한 문단으로 합쳤고, HWP 에서는 앞뒤 글이 문서에서 사라졌다. 표지 없는 줄은 마크다운대로
 * 앞줄에 이어지는 글이다.
 *
 * 한 칸 표·1열 표와 강제 줄바꿈 문단은 원본도 줄을 빈 줄 없이 내므로 그 줄 사이(와 바로 앞뒤에 더한 항목 줄)는 가르지 않는다. 어느 줄이 원본
 * 어느 블록의 것인지는 줄 정렬로 가린다. isBox 는 원본 단위가 그런 표(요약 상자 포함)인지 답한다
 */
export function splitGluedBlocks(units: MdUnit[], orig: MdUnit[], isBox: (k: number) => boolean): MdUnit[] {
  const edited = cutFences(units)
  const hasLines = (k: number): boolean => orig[k].lines.length > 1 || isBox(k)
  const kept = new Set(orig.map(o => looseRaw(o.raw)))
  // 원본 한 줄의 글을 여러 줄로 나눠 적기만 한 단위도 가르지 않는다
  const squash = (raw: string): string => looseRaw(raw).replace(/\s+/g, "")
  const singles = new Set(orig.filter(o => o.kind === "text" && o.lines.length === 1).map(o => squash(o.raw)))
  const boxes = orig.some((o, k) => o.kind === "text" && isBox(k))
  const glued = edited.map((u): boolean => u.kind === "text" && !u.code && u.lines.length > 1 && !kept.has(looseRaw(u.raw)) && !singles.has(squash(u.raw))
    && (boxes || u.lines.some((l, j) => j > 0 && (isApart(u.lines[0], u.lines[j - 1], l) || isItem(l)))))
  if (!glued.includes(true)) return edited

  const linesOf = (u: MdUnit): string[] => (u.kind === "text" || u.kind === "image" ? u.lines : [u.raw])
  const flat = (units: MdUnit[]) => units.flatMap((u, k) => linesOf(u).map(l => ({ line: looseRaw(l), k })))
  const a = flat(orig), b = flat(edited), { pairs, coarse } = alignUnitsEx(a.map(x => x.line), b.map(x => x.line))
  if (coarse) return edited
  const from = new Map<number, number>()
  for (const [i, j] of pairs) if (i !== null && j !== null) from.set(j, i)
  /** 줄마다 그 줄이나 앞(뒤)에서 가장 가까운, 원본과 짝인 줄의 원본 단위 */
  const before: number[] = [], after: number[] = []
  for (let j = 0, k = -1; j < b.length; j++) before[j] = k = from.has(j) ? a[from.get(j)!].k : k
  for (let j = b.length - 1, k = orig.length; j >= 0; j--) after[j] = k = from.has(j) ? a[from.get(j)!].k : k

  // 문단을 정한 폭으로 꺾어 쓴 편집본인가: 글은 원본 그대로인데 표지 없는 자리에서 줄이 바뀐 문단이 있다. 그런 편집본은 줄 첫머리의 부호가
  // 우연일 수 있어 원본 한 줄에서 나온 글인지 더 본다
  const wrapped = edited.some(u => u.kind === "text" && !u.code && u.lines.length > 1 && singles.has(squash(u.raw))
    && u.lines.some((l, j) => j > 0 && !isApart(u.lines[0], u.lines[j - 1], l) && !isItem(l)))
  let unitPairs: Map<number, number> | undefined
  /** 단위끼리 맞댄 짝. 글을 통째로 바꾼 단위도 앞뒤 단위가 그대로면 제자리의 원본과 짝이 된다 */
  const seatOf = (k: number): number | undefined => {
    unitPairs ??= new Map(alignUnitsEx(orig.map(o => looseRaw(o.raw)), edited.map(u => looseRaw(u.raw))).pairs.flatMap(([i, j]) => (i !== null && j !== null ? [[j, i] as [number, number]] : [])))
    return unitPairs.get(k)
  }
  const pairOf = (k: number): number | undefined => {
    const i = seatOf(k)
    return i !== undefined && normalizedSimilarity(orig[i].raw, edited[k].raw) >= 0.4 ? i : undefined
  }

  const out: MdUnit[] = []
  let start = 0
  edited.forEach((u, k) => {
    const at = start
    start += linesOf(u).length
    if (!glued[k]) { out.push(u); return }
    const owner = u.lines.map((_, j) => { const i = from.get(at + j); return i === undefined ? undefined : a[i].k })
    const same = (j: number): boolean => a[from.get(at + j)!].line === b[at + j].line
    const close = (j: number): boolean => owner[j] !== undefined && (same(j) || normalizedSimilarity(a[from.get(at + j)!].line, b[at + j].line) >= 0.4)
    /** 줄마다 그 줄이나 뒤에서 가장 가까운 줄의 원본 단위 */
    const ahead = [...owner]
    for (let j = ahead.length - 2; j >= 0; j--) ahead[j] ??= ahead[j + 1]
    /** 새로 쓴 줄이 놓인 자리: 앞뒤 줄의 원본 단위 사이에 남은 단위가 하나면 통째로 새로 쓴 그 단위, 아니면 뒤에 이어 쓴 단위 */
    const seatAt = (j: number): number | undefined => (after[at + j] - before[at + j] === 2 ? before[at + j] + 1 : ahead[j])

    let part = [u.lines[0]], cur = owner[0], seat = seatAt(0) ?? seatOf(k)
    const parts = [part]
    const splitAt = (j: number): boolean => {
      const line = u.lines[j], own = owner[j]
      if (cur !== undefined && cur === ahead[j]) return false
      // 줄 여럿을 담는 원본(상자·강제 줄바꿈 문단)의 자리에 쓴 줄은 통째로 새로 쓴 것도 그 원본의 줄이다
      const near = close(j), block = cur ?? seat, other = near && block !== undefined && own !== block
      const inside = block !== undefined && hasLines(block) && !other
      // 인용 상자(요약 상자)에서는 표지 없이 이어 쓴 줄도 상자의 줄이다
      if (isApart(part[0], part[part.length - 1], line, inside && isQuoted(orig[block]))) return true
      // 상자와 그 앞뒤 문단 사이의 빈 줄을 지운 편집
      if (other && (isBox(block) || isBox(own!))) return true
      if (inside || !isItem(line)) return false
      if (!wrapped || cur !== undefined && near) return true
      const whole = cur ?? ahead[j] ?? pairOf(k)
      return whole === undefined || !continues(part.join(" "), line, orig[whole].raw)
    }
    for (let j = 1; j < u.lines.length; j++) {
      if (splitAt(j)) { parts.push(part = [u.lines[j]]); cur = owner[j]; seat = seatAt(j) }
      else { part.push(u.lines[j]); cur = owner[j] ?? cur }
    }
    if (parts.length === 1) out.push(u)
    else parts.forEach((lines, i) => out.push(unitOf(lines, i > 0 || !!u.glued)))
  })
  return out
}

/** 제목·인용 표지를 바꿨으나 문단 모양은 바꾸지 못한 편집 */
export const MARK_NOTE = "제목·인용 표지를 바꾼 편집: 글만 적용, 문단 모양은 원본 그대로"
/** 글 문단을 코드 블록으로 바꾼 편집 */
export const CODE_NOTE = "글 문단을 코드 블록으로 바꾼 편집은 미지원, 원본 유지"

/**
 * 짝지은 글 단위 고치기. 제목 수준·인용·항목 부호가 바뀌었으면 restyle(같은 모양의 견본으로 갈아 끼우기, 못 하면 null)이 먼저고, 아니면 apply 를
 * 표지를 뗀 편집본으로 부른다: 원본에 없던 표지를 그대로 넘기면 "## "·"> " 가 글자로 들어간다. 글은 들어갔는데 표지가 원본과 다르면 모양은
 * 바꾸지 못했다고 부분 적용으로 알린다
 */
export function applyMarked(orig: MdUnit, edited: MdUnit, skipped: PatchSkip[], apply: (u: MdUnit) => number, restyle?: (u: MdUnit) => number | null): number {
  if (edited.code) {
    skipped.push({ reasonCode: "BLOCK_KIND_CHANGE", reason: CODE_NOTE, before: summarize(orig.raw), after: summarize(edited.raw) })
    return 0
  }
  // 원본 글이 글자 "#"·">" 로 시작하는데 편집본이 역슬래시를 빠뜨린 것은 표지가 아니라 글자다
  const literal = orig.lines.some(l => /^\\[#>]/.test(l)) && /^[#>]/.test(edited.raw)
  const restyled = literal ? null : restyle?.(edited) ?? null
  if (restyled !== null) return restyled
  if (orig.kind !== "text" || edited.kind !== "text" || literal) return apply(edited)
  const level = (u: MdUnit): number => /^(#{1,6})\s/.exec(unquote(u.raw))?.[1].length ?? 0
  const quoted = (u: MdUnit): boolean => u.lines.some(l => QUOTE_RE.test(l))
  const strip = (l: string): string => {
    const text = unquote(l)
    return (quoted(orig) ? l.slice(0, l.length - text.length) : "") + (level(orig) ? text : text.replace(HEADING_RE, ""))
  }
  const lines = edited.lines.map(strip).filter(Boolean), raw = lines.join("\n")
  if (!raw || raw === edited.raw && level(orig) === level(edited) && quoted(orig) === quoted(edited)) return apply(edited)
  const first = skipped.length, n = apply({ ...edited, raw, lines })
  for (const s of skipped.slice(first)) if (s.after === summarize(raw)) s.after = summarize(edited.raw)
  if (n) skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: MARK_NOTE, before: summarize(orig.raw), after: summarize(edited.raw), partial: true })
  return n
}
