/**
 * 문단 글 편집의 최소 범위 계산: 패치가 문단을 통째로 다시 쓰지 않고 바뀐 자리만 고치게 한다.
 *
 * 1. parseEmphasis: 편집 마크다운의 강조 표지(** · * · ~~ · <u> · `)를 걷어 평문과 서식 조각으로 나눈다.
 *    파서가 굵게·밑줄 run 을 표지로 옮기므로(builder spansToMarkdown) 걷지 않으면 표지가 글자로 찍힌다.
 * 2. alignedTextEdits: 원문 글(hp:t 이음·PARA_TEXT 코어)과 IR 평문을 맞대어, 평문 diff 를 원문 좌표의 편집으로 옮긴다.
 *    IR 은 공백을 접어 보이므로("기   간" → "기 간") 원문 쪽 여분 공백은 건너뛰며 맞댄다: 고치지 않은 자리의
 *    균등 띄어쓰기·run 경계·글자 모양은 그대로 남는다.
 */

import { unescapeItemHead } from "./markdown-units.js"
import { GFM_ESCAPED } from "../table/md-escape.js"
import { isMaskStars, opensEmphasis } from "../hwpx/md-emphasis.js"
import { paraTText, plainSegments, segmentSplices, tRangeAt, paraTCharMap, buildMappedRangeSplices, hasPua, puaShownMap, escapeXmlText, applySplices, findElementEnd, tOpenTag, type ScanParagraph, type SpliceEdit } from "./source-map.js"
import { firstIndex } from "../shared/first-index.js"

interface Tok {
  kind: "text" | "u-open" | "u-close" | "strike" | "star"
  text: string
  /** star 표지 길이 (1 이탤릭·2 굵게·3 굵은 이탤릭) */
  n?: number
  /** 표지가 시작하는 자리 */
  at?: number
  /** 여는 세 별을 안팎 표지 둘로 나눴을 때 바깥 몫(이 표지 바로 앞에 선다) */
  outside?: Tok
  /** 짝을 찾은 표지 */
  paired?: boolean
  /** 짝의 여는 쪽 */
  opener?: boolean
  code?: boolean
}

const ESCAPABLE = new Set(GFM_ESCAPED)
const isWs = (c: string | undefined): boolean => c !== undefined && /\s/.test(c)

/** 서식 비트 — 강조 표지(parseEmphasis kinds)와 첨자 태그(styledInline) */
export const EMPH_BOLD = 1, EMPH_ITALIC = 2, EMPH_STRIKE = 4, EMPH_UNDERLINE = 8, EMPH_SUP = 16, EMPH_SUB = 32

/**
 * 마크다운 인라인 글 → { plain, segs, marks, kinds }: plain 은 표지를 걷고 역이스케이프한 글, segs 는 서식이 같은 조각의 글(이으면
 * plain), marks 는 조각마다 강조 표지(** · * · ~~ · <u>) 안인지, kinds 는 그 강조 비트(EMPH_*). 표지는 짝이 맞고 글자에 붙은 것만
 * 인정한다(여는 쪽 뒤·닫는 쪽 앞이 공백이 아님). 짝 없는 표지는 글자로 둔다("3 * 4").
 */
export function parseEmphasis(text: string): { plain: string; segs: string[]; marks: boolean[]; kinds: number[] } {
  text = unescapeItemHead(text)
  const toks: Tok[] = []
  const pushText = (s: string, code = false): void => {
    const last = toks[toks.length - 1]
    if (last && last.kind === "text" && !!last.code === code) last.text += s
    else toks.push({ kind: "text", text: s, code })
  }
  for (let i = 0; i < text.length;) {
    const c = text[i]
    if (c === "\\" && ESCAPABLE.has(text[i + 1])) { pushText(text[i + 1]); i += 2; continue }
    if (c === "`") {
      const close = text.indexOf("`", i + 1)
      if (close > i + 1) { pushText(text.slice(i + 1, close), true); i = close + 1; continue }
    }
    if (text.startsWith("<u>", i)) { toks.push({ kind: "u-open", text: "<u>", at: i }); i += 3; continue }
    if (text.startsWith("</u>", i)) { toks.push({ kind: "u-close", text: "</u>", at: i }); i += 4; continue }
    if (c === "~") {
      let j = i
      while (text[j] === "~") j++
      if (j - i === 2) toks.push({ kind: "strike", text: "~~", at: i })
      else pushText(text.slice(i, j))
      i = j
      continue
    }
    if (c === "*") {
      let j = i
      while (text[j] === "*") j++
      if (j - i > 3 || isMaskStars(text, i, j)) pushText(text.slice(i, j))
      else toks.push({ kind: "star", text: text.slice(i, j), n: j - i, at: i })
      i = j
      continue
    }
    pushText(c)
    i++
  }

  // 짝 맞추기: 표지는 <u>~~**…**~~</u> 처럼 대칭으로 중첩하므로 가장 안쪽에 열린 것과만 짝짓는다. 홑별은 글자로 쓴 별("**600*900 크기**")이
  // 섞여 있어 따로 쌓는다: 바깥 표지의 짝을 막지 않고, 못 닫힌 채 그 안에 남은 홑별은 글자다
  const outer: Tok[] = [], stars: Tok[] = [], out: Tok[] = []
  const last = (l: Tok[]): Tok | undefined => l[l.length - 1]
  const listOf = (t: Tok): Tok[] => t.kind === "star" && t.n === 1 ? stars : outer
  const close = (t: Tok): boolean => {
    const list = listOf(t), top = last(list)
    if (!top || (list === stars && (last(outer)?.at ?? -1) > top.at!)) return false
    if (t.kind === "u-close" ? top.kind !== "u-open" : top.kind !== t.kind || top.n !== t.n) return false
    list.pop()
    while ((last(stars)?.at ?? -1) > top.at!) stars.pop()
    top.paired = top.opener = t.paired = true
    return true
  }
  for (const t of toks) {
    out.push(t)
    if (t.kind === "text") continue
    const end = t.at! + t.text.length, before = text[t.at! - 1]
    const canClose = t.kind === "u-close" || (t.kind !== "u-open" && before !== undefined && !isWs(before))
    const canOpen = t.kind === "u-open" || (t.kind === "star" ? opensEmphasis(text, t.at!, end) : t.kind === "strike" && end < text.length && !isWs(text[end]))
    if (canClose && close(t)) continue
    const inner = (last(stars)?.at ?? -1) > (last(outer)?.at ?? -1) ? last(stars)! : last(outer)
    if (canClose && t.n === 3 && inner?.kind === "star") {
      // 세 별이 둘로 나뉘는 꼴: "**가***나***다**"(굵게·기울임·굵게, 파서가 낸다)·"**가 *나***"
      const rest: Tok = { kind: "star", text: "*".repeat(3 - inner.n!), n: 3 - inner.n!, at: t.at! + inner.n! }
      t.text = "*".repeat(t.n = inner.n!)
      out.push(rest)
      close(t)
      if (!close(rest) && end < text.length && !isWs(text[end])) listOf(rest).push(rest)
      continue
    }
    if (canClose && t.kind === "star" && t.n! < 3 && inner?.kind === "star" && inner.n === 3) {
      // 여는 세 별이 둘로 나뉘는 꼴: "***중요한* 내용**". 안쪽 표지만 닫고 나머지 별은 바깥 표지로 열린 채 둔다
      listOf(inner).pop()
      inner.outside = { kind: "star", text: "*".repeat(3 - t.n!), n: 3 - t.n!, at: inner.at }
      inner.text = "*".repeat(inner.n = t.n!)
      listOf(inner.outside).push(inner.outside)
      inner.paired = inner.opener = t.paired = true
      continue
    }
    if (canOpen) listOf(t).push(t)
  }

  // 조각: 짝 맞은 표지가 서식 경계, 짝 없는 표지는 글자
  const segs: string[] = [], marks: boolean[] = [], kinds: number[] = []
  let cur = ""
  const open: number[] = [] // 열린 표지마다 강조 비트
  const kindOf = (t: Tok): number => t.kind === "u-open" || t.kind === "u-close" ? EMPH_UNDERLINE : t.kind === "strike" ? EMPH_STRIKE
    : ((t.n ?? 0) & 2 ? EMPH_BOLD : 0) | ((t.n ?? 0) & 1 ? EMPH_ITALIC : 0)
  const push = (s: string): void => { segs.push(s); marks.push(open.length > 0); kinds.push(open.reduce((a, b) => a | b, 0)) }
  const cut = (): void => { if (cur) push(cur); cur = "" }
  for (const t of out.flatMap(t => t.outside ? [t.outside, t] : [t])) {
    if (t.kind !== "text" && t.paired) { cut(); if (t.opener) open.push(kindOf(t)); else open.pop(); continue }
    if (t.code) { cut(); push(t.text); continue }
    cur += t.text
  }
  cut()
  return { plain: segs.join(""), segs, marks, kinds }
}

const SUP_OPEN = "\uFDD0", SUP_CLOSE = "\uFDD1", SUB_OPEN = "\uFDD2", SUB_CLOSE = "\uFDD3"

/**
 * parseEmphasis 에 첨자 태그(<sup>·<sub>, 이스케이프 안 된 것)까지 걷은 평문 — 조각은 강조·첨자 비트(flags)가 같은 글. 첨자는 글자
 * 모양이라 원문 글에 태그가 없다(파서가 IR 글에 넣는 표기)
 */
export function styledInline(text: string): { plain: string; segs: string[]; flags: number[] } {
  // 짝이 맞는 표지만 첨자로: 닫는 표지는 가장 가까운 같은 이름의 여는 표지와 짝짓고, 짝 없는 표지는 글자로 둔다.
  // 종전엔 닫히지 않은 <sup> 이 문단 끝까지 위첨자였다
  const tags = [...text.matchAll(/(?<!\\)(\\*)<(\/?)(sup|sub)>/g)].filter(m => m[1].length % 2 === 0)
  const paired = new Set<number>(), open: number[] = []
  tags.forEach((m, k) => {
    if (!m[2]) { open.push(k); return }
    let at = open.length - 1
    while (at >= 0 && tags[open[at]][3] !== m[3]) at--
    if (at < 0) return
    paired.add(open[at]).add(k)
    open.splice(at, 1)
  })
  const pairedAt = new Set([...paired].map(k => tags[k].index! + tags[k][1].length))
  const marked = text.replace(/(?<!\\)(\\*)<(\/?)(sup|sub)>/g, (m, bs: string, close: string, tag: string, at: number) =>
    bs.length % 2 || !pairedAt.has(at + bs.length) ? m : bs + (tag === "sup" ? (close ? SUP_CLOSE : SUP_OPEN) : (close ? SUB_CLOSE : SUB_OPEN)))
  const em = parseEmphasis(marked)
  const segs: string[] = [], flags: number[] = []
  let script = 0
  em.segs.forEach((seg, k) => {
    let cur = ""
    const cut = (): void => {
      if (!cur) return
      const f = em.kinds[k] | script
      if (segs.length && flags[flags.length - 1] === f) segs[segs.length - 1] += cur
      else { segs.push(cur); flags.push(f) }
      cur = ""
    }
    for (const c of seg) {
      if (c === SUP_OPEN || c === SUB_OPEN) { cut(); script = c === SUP_OPEN ? EMPH_SUP : EMPH_SUB }
      else if (c === SUP_CLOSE || c === SUB_CLOSE) { cut(); script = 0 }
      else cur += c
    }
    cut()
  })
  return { plain: segs.join(""), segs, flags }
}

/** 서식 조각의 앞뒤 빈칸을 깎는다 (평문 trim 과 같은 글, 빈 조각은 뺀다) */
export function trimStyled(st: { plain: string; segs: string[]; flags: number[] }): { plain: string; segs: string[]; flags: number[] } {
  const segs = [...st.segs]
  let k = 0
  while (k < segs.length && !segs[k].trim()) segs[k++] = ""
  if (k < segs.length) segs[k] = segs[k].trimStart()
  k = segs.length - 1
  while (k >= 0 && !segs[k].trim()) segs[k--] = ""
  if (k >= 0) segs[k] = segs[k].trimEnd()
  const keep = segs.map(s => s !== "")
  return { plain: st.plain.trim(), segs: segs.filter((_, i) => keep[i]), flags: st.flags.filter((_, i) => keep[i]) }
}

/** 원문 글 raw 와 IR 평문 norm 맞대기: norm[i] 의 raw 위치. raw 의 여분 공백은 건너뛴다. 못 맞추면 null */
export function alignToRaw(raw: string, norm: string): number[] | null {
  const pos: number[] = new Array(norm.length)
  let j = 0
  for (let i = 0; i < norm.length; i++) {
    for (;;) {
      if (j >= raw.length) return null
      const a = norm[i], b = raw[j]
      // 소프트 하이픈은 파서가 "-" 로 낸다 (sanitizePua)
      if (a === b || (isWs(a) && isWs(b)) || (a === "-" && b === "\u00ad")) break
      if (isWs(b)) { j++; continue }
      return null
    }
    pos[i] = j++
  }
  if (raw.slice(j).trim() !== "") return null
  return pos
}

/** 두 글의 공통 앞·뒤 길이 */
export function commonEnds(a: string, b: string): { p: number; s: number } {
  let p = 0
  while (p < a.length && p < b.length && a[p] === b[p]) p++
  let s = 0
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++
  return { p, s }
}

/** 바뀐 자리 밖(공통 앞·뒤) 글의 강조가 달라졌는가 — 그 강조 추가·삭제는 글자 모양을 못 바꿔 부분 적용으로 알린다 */
export function restyledKept(o: { segs: string[]; flags: number[] }, n: { segs: string[]; flags: number[] }, oPlain: string, nPlain: string): boolean {
  const of = flagsPerChar(o.segs, o.flags), nf = flagsPerChar(n.segs, n.flags)
  const { p, s } = commonEnds(oPlain, nPlain)
  for (let i = 0; i < p; i++) if (of[i] !== nf[i]) return true
  for (let i = 1; i <= s; i++) if (of[of.length - i] !== nf[nf.length - i]) return true
  return false
}

/**
 * 낱말 LCS 로 나눈 diff 덩어리(줄바꿈도 낱말 하나로 본다. 빼면 두 줄을 합친 편집이 "바뀐 낱말 없음" 이 된다): a 좌표 범위 [s, e) 와 b 의 글(b 의 t 자리부터). 덩어리마다 글자 단위로 앞뒤 공통을 깎는다: tailFirst 면
 * 꼬리부터(낱말을 덧붙인 덩어리 " " → " 고침 " 이 앞 낱말 끝에 붙게 — 문단 묶음 글 찾기), 아니면 앞부터(commonEnds 와 같은 자리)
 */
export function wordHunks(a: string, b: string, tailFirst = true): Array<{ s: number; e: number; text: string; t: number }> {
  const words = (s: string) => [...s.matchAll(/\n|\S+/g)].map(m => ({ w: m[0], s: m.index!, e: m.index! + m[0].length }))
  const A = words(a), B = words(b)
  const n = A.length, m = B.length
  const raw: Array<{ s: number; e: number; text: string; t: number }> = []
  if (n * m > 4_000_000) raw.push({ s: 0, e: a.length, text: b, t: 0 })
  else {
    const dp = new Uint32Array((n + 1) * (m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      dp[i * (m + 1) + j] = A[i].w === B[j].w ? dp[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1])
    }
    const matches: Array<[number, number]> = []
    for (let i = 0, j = 0; i < n && j < m;) {
      if (A[i].w === B[j].w) { matches.push([i, j]); i++; j++ }
      else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1]) i++
      else j++
    }
    matches.push([n, m])
    let pi = -1, pj = -1
    for (const [ni, nj] of matches) {
      if (ni > pi + 1 || nj > pj + 1) {
        const s = pi >= 0 ? A[pi].e : 0
        const e = ni < n ? A[ni].s : a.length
        const bs = pj >= 0 ? B[pj].e : 0
        const be = nj < m ? B[nj].s : b.length
        raw.push({ s, e, text: b.slice(bs, be), t: bs })
      }
      pi = ni; pj = nj
    }
  }
  const out: Array<{ s: number; e: number; text: string; t: number }> = []
  for (const h of raw) {
    const o = a.slice(h.s, h.e)
    let p = 0, q = 0
    const tail = (): void => { while (q < o.length - p && q < h.text.length - p && o[o.length - 1 - q] === h.text[h.text.length - 1 - q]) q++ }
    const head = (): void => { while (p < o.length - q && p < h.text.length - q && o[p] === h.text[p]) p++ }
    if (tailFirst) { tail(); head() } else { head(); tail() }
    if (o.length - p - q === 0 && h.text.length - p - q === 0) continue
    out.push({ s: h.s + p, e: h.e - q, text: h.text.slice(p, h.text.length - q), t: h.t + p })
  }
  return out
}

/** 원문 좌표 편집 — at 은 새 글(newNorm)에서 text 가 시작하는 자리 (alignedTextEdits 만 단다) */
export interface RawEdit { start: number; end: number; text: string; at?: number }

/**
 * IR 평문 편집(origNorm → newNorm)을 원문 글 raw 의 최소 편집들로 옮긴다. 조각(서식 run 경계)이 양쪽에 같은 수로 있으면
 * 조각마다 따로 diff 해 각 run 이 제 글을 받는다. diff 는 낱말 덩어리마다 — 고친 자리 둘 사이 글(그 run 의 글자 모양)은 건드리지
 * 않는다. raw 와 origNorm 을 못 맞추면 null (호출자가 문단 통째 쓰기로).
 */
export function alignedTextEdits(raw: string, origNorm: string, newNorm: string, origSegs?: string[], newSegs?: string[]): RawEdit[] | null {
  return onShownText(raw, text => alignedShownEdits(text, origNorm, newNorm, origSegs, newSegs))
}

/**
 * 한컴 PUA 기호가 든 원문(HWP PARA_TEXT)은 IR 처럼 표시값으로 펴서 맞대고(plan) 좌표만 원문으로 되돌린다. 번호 조각 둘을 합친 표시 글자
 * 가운데서 끊기는 편집은 못 옮긴다(null). plan 의 rawAt 은 표시 글자 하나의 원문 글
 */
export function onShownText(raw: string, plan: (shown: string, rawAt: (i: number) => string) => RawEdit[] | null): RawEdit[] | null {
  const shown = hasPua(raw) ? puaShownMap(raw) : null
  if (!shown || shown.text === raw) return plan(raw, i => raw[i])
  const edits = plan(shown.text, i => raw.slice(shown.from[i], shown.to[i]))
  if (!edits) return null
  const n = shown.text.length
  const inside = (s: number): boolean => s > 0 && s < n && shown.from[s] === shown.from[s - 1]
  if (edits.some(e => inside(e.start) || inside(e.end))) return null
  const at = (s: number): number => (s < n ? shown.from[s] : n ? shown.to[n - 1] : raw.length)
  return edits.map(e => ({ ...e, start: at(e.start), end: e.end > e.start ? shown.to[e.end - 1] : at(e.start) }))
}

function alignedShownEdits(raw: string, origNorm: string, newNorm: string, origSegs?: string[], newSegs?: string[]): RawEdit[] | null {
  if (!origNorm) return null
  const pos = alignToRaw(raw, origNorm)
  if (!pos) return null
  const ranges: Array<{ a: number; b: number; text: string; at: number }> = []
  const diffInto = (o: string, n: string, base: number, nbase: number): void => {
    if (o === n) return
    for (const h of wordHunks(o, n, false)) ranges.push({ a: base + h.s, b: base + h.e, text: h.text, at: nbase + h.t })
  }
  if (origSegs && newSegs && origSegs.length === newSegs.length && origSegs.length > 1
    && origSegs.join("") === origNorm && newSegs.join("") === newNorm) {
    let base = 0, nbase = 0
    for (let k = 0; k < origSegs.length; k++) {
      diffInto(origSegs[k], newSegs[k], base, nbase)
      base += origSegs[k].length
      nbase += newSegs[k].length
    }
  } else {
    diffInto(origNorm, newNorm, 0, 0)
  }
  const at = (a: number): number => (a < pos.length ? pos[a] : pos[pos.length - 1] + 1)
  // 편집이 IR 공백 하나로 끝나면 그 공백이 접어 보인 원문 공백 줄 전체를 바꾼다. 종전엔 첫 칸만 바꿔
  // "년   월" → "2월" 이 "2  월" 로 남았다 (#151)
  const endOf = (r: { a: number; b: number }): number => {
    if (r.b <= r.a) return at(r.a)
    let e = pos[r.b - 1] + 1
    if (isWs(origNorm[r.b - 1])) while (e < raw.length && isWs(raw[e]) && (r.b >= pos.length || e < pos[r.b])) e++
    return e
  }
  // 괄호 자리표시("(              )")의 공백은 값이 들어갈 빈칸이다. IR 에는 "( )" 로 접혀 보여 그 사이에 넣은 값이 원문 공백 줄
  // 끝(닫는 괄호 앞)에 붙어 칸 오른쪽으로 밀렸다. 날짜 자리표시(#151)처럼 공백 줄을 한 칸만 남기고 값으로 바꾼다 (#247)
  const blankBox = (k: number): boolean => k >= 1 && k + 1 < origNorm.length && isWs(origNorm[k])
    && OPEN_BOX.includes(origNorm[k - 1]) && CLOSE_BOX.includes(origNorm[k + 1]) && pos[k + 1] - pos[k] > 1
  return ranges.map(r => {
    if (r.a === r.b && blankBox(r.a - 1)) return { start: pos[r.a - 1] + 1, end: pos[r.a], text: r.text, at: r.at }
    if (r.a === r.b && blankBox(r.a)) return { start: pos[r.a], end: pos[r.a + 1] - 1, text: r.text, at: r.at }
    return { start: at(r.a), end: endOf(r), text: r.text, at: r.at }
  })
}

const OPEN_BOX = "(（[［", CLOSE_BOX = ")）]］"

/**
 * 새 글을 마크다운 서식대로 넣기 (minimalTextSplices) — 바뀐 자리의 새 글 조각이 들어갈 run 과 서식 비트가 다르면 서식만 다른
 * 글자 모양 run 으로 가른다. 굵은 글·위첨자 끝에 붙인 글이 그 run 서식을 물려받던 것("**제목** 수정" → 굵게 "수정")
 */
export interface InsertStyle {
  /** 새 평문 글자마다 서식 비트 (styledInline flags 를 글자마다 편 것) */
  flags: number[]
  /** 원본 마크다운에 보이던 서식 비트 — 이 비트는 마크다운대로 끄고 켠다. 그 밖 비트는 새 글에 표시됐을 때 더하기만 한다(마크다운에 안 보이는 구조 서식은 run 그대로) */
  known: number
  /** 글자 모양 id → 서식 비트 / 서식 비트만 다른 글자 모양 id (header charPr — char-pr.ts) */
  flagsOf(charPr: string): number | undefined
  variant(charPr: string, flags: number): string | undefined
  /** 맞는 글자 모양을 못 구해 run 서식 그대로 둔 조각 수 (호출자가 부분 적용으로 알린다) */
  missed?: number
}

/** 조각(segs)·서식 비트(flags)를 글자마다 편다 — InsertStyle.flags */
export function flagsPerChar(segs: string[], flags: number[]): number[] {
  const out: number[] = []
  segs.forEach((seg, k) => { for (let i = 0; i < seg.length; i++) out.push(flags[k]) })
  return out
}

/** run 여는 태그 */
interface RunOpen { start: number; tag: string; prefix: string }

/** 문단마다 run 여닫음을 세어 둔 것 (runOpenAt) */
const runFinders = new WeakMap<ScanParagraph, { xml: string; find: (pos: number) => RunOpen | undefined }>()

/** 원문 위치 pos 를 감싸는 run 여는 태그 — 문단 시작부터 run 여닫음을 세어 가장 안쪽 (못 찾으면 undefined). 센 것은 문단마다 기억한다:
 *  자리마다 문단 시작부터 다시 세면 한 문단에 run 이 많을 때 run 수의 제곱이다(이름표마다 run 인 16KB HWPX 의 채우기가 5분을 넘었다) */
export function runOpenAt(xml: string, para: ScanParagraph, pos: number): RunOpen | undefined {
  let f = runFinders.get(para)
  if (!f || f.xml !== xml) runFinders.set(para, (f = { xml, find: runFinder(xml, para.start) }))
  return f.find(pos)
}

/** 물어본 자리까지만 세고, 다음에 더 뒤를 물으면 이어서 센다 */
function runFinder(xml: string, from: number): (pos: number) => RunOpen | undefined {
  const re = /<(\/?)(?:(\w+):)?run\b[^>]*?(\/?)>/g, stack: RunOpen[] = []
  // at[k] 다음 자리부터 at[k + 1] 자리까지는 open[k] 안이다
  const at = [-1], open: Array<RunOpen | undefined> = [undefined]
  re.lastIndex = from
  let next = re.exec(xml)
  return pos => {
    for (; next && next.index < pos; next = re.exec(xml)) {
      if (next[3]) continue
      if (next[1]) stack.pop()
      else stack.push({ start: next.index, tag: next[0], prefix: next[2] ?? "" })
      at.push(next.index)
      open.push(stack[stack.length - 1])
    }
    return open[firstIndex(at, a => a >= pos) - 1]
  }
}

/**
 * 글을 싣는 splice 하나를 서식대로 가른다 — 새 글 조각마다 바라는 비트((run 비트 − 보이는 비트) + 조각 비트)가 run 과 다르면
 * 그 비트의 글자 모양 run 으로. 새 글의 "\n" 은 br(줄바꿈 요소)로 쓴다. 다를 게 없으면 null (원래 splice 그대로)
 */
export function styleSplice(sp: SpliceEdit, text: string, at: number, para: ScanParagraph, xml: string, style: InsertStyle, br = "\n"): SpliceEdit[] | null {
  const run = runOpenAt(xml, para, sp.start)
  const charPr: string | undefined = run ? /\bcharPrIDRef="(\d{1,10})"/.exec(run.tag)?.[1] : undefined
  const runFlags: number | undefined = charPr !== undefined ? style.flagsOf(charPr) : undefined
  if (!run || charPr === undefined || runFlags === undefined) return null
  // 조각: 같은 바라는 글자 모양끼리
  const pieces: Array<{ text: string; charPr: string }> = []
  for (let k = 0; k < text.length; k++) {
    const f = style.flags[at + k] ?? 0
    const want: number = (runFlags & ~style.known) | f
    let id = charPr
    if (want !== runFlags) {
      const v = style.variant(charPr, want)
      if (v === undefined) style.missed = (style.missed ?? 0) + 1
      else id = v
    }
    const last = pieces[pieces.length - 1]
    if (last && last.charPr === id) last.text += text[k]
    else pieces.push({ text: text[k], charPr: id })
  }
  if (pieces.every(p => p.charPr === charPr)) return null
  const P = run.prefix ? `${run.prefix}:` : ""
  const written = (body: string): string => escapeXmlText(body).replace(/\n/g, br)
  const runWith = (id: string, body: string): string =>
    `${run.tag.replace(/\bcharPrIDRef="\d{1,10}"/, `charPrIDRef="${id}"`)}<${P}t>${written(body)}</${P}t></${P}run>`
  if (/^<(?:\w+:)?t>/.test(sp.replacement)) return outsideText()
  const t = tRangeAt(para, sp.start, sp.start)
  if (!t) return null
  const tOpen = tOpenTag(xml, t)
  // 새 글 끝이 run 끝(hp:t 끝 바로 뒤 run 닫힘)이면 다른 서식 꼬리 조각은 run 뒤에 새 run 으로 — 빈 run 을 남기지 않게
  const tail = `</${P}t></${P}run>`
  let k = pieces.length
  while (k > 0 && pieces[k - 1].charPr !== charPr) k--
  if (k < pieces.length && sp.end === t.contentEnd && xml.startsWith(tail, sp.end)) {
    const head = pieces.slice(0, k)
    const out: SpliceEdit[] = [{ start: sp.start, end: sp.end, replacement: inline(head) }]
    out.push({ start: sp.end + tail.length, end: sp.end + tail.length, replacement: pieces.slice(k).map(p => runWith(p.charPr, p.text)).join("") })
    return out
  }
  return [{ start: sp.start, end: sp.end, replacement: inline(pieces) }]
  /** 수식 앞뒤에 새 hp:t 로 넣는 글(line-break-edit insertPlace). 통째 다른 서식이고 run 의 처음·끝이면 run 밖에 새 run 만 둔다 */
  function outsideText(): SpliceEdit[] {
    const close = `</${P}run>`, only = pieces.length === 1 ? runWith(pieces[0].charPr, pieces[0].text) : ""
    if (only && xml.startsWith(close, sp.end)) return [{ start: sp.end + close.length, end: sp.end + close.length, replacement: only }]
    if (only && run!.start + run!.tag.length === sp.start) return [{ start: run!.start, end: run!.start, replacement: only }]
    return [{ ...sp, replacement: pieces.map(p => p.charPr === charPr ? `<${P}t>${written(p.text)}</${P}t>` : `${close}${runWith(p.charPr, p.text)}${run!.tag}`).join("") }]
  }
  /** run 안 자리의 글 — 다른 서식 조각은 run 을 닫고 새 run 으로 넣은 뒤 원래 run·hp:t 를 다시 연다 */
  function inline(list: typeof pieces): string {
    return list.map(p => p.charPr === charPr ? written(p.text) : `</${P}t></${P}run>${runWith(p.charPr, p.text)}${run!.tag}${tOpen}`).join("")
  }
}

/** 문단에서 글이 있는 run 의 글자 모양 id (차례대로, 되풀이 없이) */
export function textCharPrs(para: ScanParagraph, xml: string): string[] {
  const ids = para.tRanges.filter(t => !t.selfClosing && t.contentEnd > t.contentStart)
    .flatMap(t => /\bcharPrIDRef="(\d{1,10})"/.exec(runOpenAt(xml, para, t.contentStart)?.tag ?? "")?.[1] ?? [])
  return [...new Set(ids)]
}

/** 마크다운에 늘 보이는 서식 비트: 파서가 첨자는 칸·제목 안에서도 태그로 낸다(굵게는 통째 굵은 칸·제목에서 숨는다) */
export const EMPH_SCRIPT = EMPH_SUP | EMPH_SUB

/**
 * 새로 쓴 문단(견본 복제·복제 행 칸)의 글을 서식 조각대로 글자 모양 run 으로 가른다. 조각마다 바라는 비트((run 비트 − known) | 조각
 * 비트)가 run 과 다르면 그 비트의 글자 모양(variant)으로. 조각 앞뒤 빈칸은 둘레 run 에 남긴다. 견본 run 서식을 물려받아 첨자 표지가
 * 걷힌 채 평문으로 들어가거나("10<sup>4</sup>" → "104"), 첨자 run 에 쓴 새 글이 통째로 위첨자가 되던 것.
 * own 은 견본 문단에 있던 글자 모양(textCharPrs): 그 비트의 모양이 있으면 새로 만들지 않고 그것을 쓴다(색 든 굵은 머리 뒤 평문은 견본 평문 색으로).
 * 글 좌표를 못 맞추면 null, 맞는 글자 모양을 못 구한 조각은 그대로 두고 missed 로 센다
 */
export function styleParagraphRuns(
  xml: string, para: ScanParagraph, plain: string, segs: string[], flags: number[], known: number,
  book: Pick<InsertStyle, "flagsOf" | "variant">, own: string[] = [],
): { xml: string; missed: number } | null {
  const map = paraTCharMap(para, xml)
  const pos = alignToRaw(map.text, plain)
  if (!pos) return null
  const splices: SpliceEdit[] = []
  let missed = 0
  for (let k = 0, a = 0; k < segs.length; a += segs[k].length, k++) {
    const lead = /^\s*/.exec(segs[k])![0].length, len = segs[k].trim().length
    if (!len) continue
    // 조각이 hp:t 여럿에 걸치면 hp:t 마다 (run 마다 서식이 다르다)
    for (let i = a + lead, end = a + lead + len; i < end;) {
      let j = i
      while (j + 1 < end && map.seg[pos[j + 1]] === map.seg[pos[i]]) j++
      const start = map.from[pos[i]], stop = map.to[pos[j]]
      i = j + 1
      const run = runOpenAt(xml, para, start)
      const charPr = run ? /\bcharPrIDRef="(\d{1,10})"/.exec(run.tag)?.[1] : undefined
      const runFlags = charPr !== undefined ? book.flagsOf(charPr) : undefined
      if (!run || charPr === undefined || runFlags === undefined) { if (flags[k]) missed++; continue }
      const want = (runFlags & ~known) | flags[k]
      if (want === runFlags) continue
      const id = own.find(o => book.flagsOf(o) === want) ?? book.variant(charPr, want)
      if (id === undefined) { missed++; continue }
      const t = tRangeAt(para, start, stop)
      if (!t) { missed++; continue }
      const P = run.prefix ? `${run.prefix}:` : ""
      const tOpen = tOpenTag(xml, t)
      splices.push({ start, end: start, replacement: `</${P}t></${P}run>${run.tag.replace(/\bcharPrIDRef="\d{1,10}"/, `charPrIDRef="${id}"`)}${tOpen}` })
      splices.push({ start: stop, end: stop, replacement: `</${P}t></${P}run>${run.tag}${tOpen}` })
    }
  }
  if (!splices.length) return { xml, missed }
  const out = applySplices(xml, splices)
  // 가른 자리가 hp:t 처음·끝이면 빈 run 이 남는다. 이 문단 안에서만 지운다
  const end = findElementEnd(out, para.start)
  if (end < 0) return { xml: out, missed }
  const body = out.slice(para.start, end).replace(/<(\w+:)?run\b[^>]{0,512}><\1t><\/\1t><\/\1run>/g, "")
  return { xml: out.slice(0, para.start) + body + out.slice(end), missed }
}

/**
 * HWPX 문단의 바뀐 자리만 고치는 splice: hp:t 이음 글과 IR 평문을 맞대어 diff 범위를 원문 좌표로 옮긴다. 고치지 않은
 * run(굵게·색)·균등 띄어쓰기는 그대로, 서식 조각이 같은 수면 조각마다 제 run 에 쓴다. hp:t 안에 엔티티·탭 요소나 PUA 기호가 있으면
 * 글자별 원문 범위 좌표계(paraTCharMap)로. 맞대지 못하면 null (호출자가 문단 통째 쓰기 buildParagraphSplices 로)
 */
export function minimalTextSplices(
  para: ScanParagraph, xml: string, origPlain: string, newPlain: string, origSegs?: string[], newSegs?: string[], style?: InsertStyle,
): SpliceEdit[] | null {
  const raw = paraTText(para, xml)
  const map = raw === null || hasPua(raw) ? paraTCharMap(para, xml) : null
  const edits = alignedTextEdits(map ? map.text : raw!, origPlain, newPlain, origSegs, newSegs)
  if (!edits || edits.length === 0) return null
  const out: SpliceEdit[] = [], plain = map ? null : plainSegments(para, xml)
  for (const e of edits) {
    const sp = map ? buildMappedRangeSplices(map, e.start, e.end, e.text) : plain && segmentSplices(plain, e.start, e.end, e.text)
    if (!sp) return null
    // 글을 싣는 첫 splice 만 서식대로 가른다 (나머지는 지우기)
    const styled = style && e.text && e.at !== undefined ? styleSplice(sp[0], e.text, e.at, para, xml, style) : null
    out.push(...(styled ?? [sp[0]]), ...sp.slice(1))
  }
  return out
}
