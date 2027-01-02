/**
 * 기본 출력(틀 표를 글로 푼 것)에서 고친 편집을 격자 출력(keep)으로 옮긴다. patch 는 원본 표 서수로 자리를 찾아 keep 출력을 기준으로 하는데,
 * 종전엔 기본 출력을 고친 편집본을 모두 거절하고 다시 뽑으라고 안내했다
 */

import { alignUnits, splitMarkdownUnits, type MdUnit } from "./markdown-units.js"
import { splitGluedBlocks } from "./block-marks.js"
import { unescapeHtml } from "../utils.js"

/** 표지와 띄어쓰기를 뺀 글과 글자마다의 원문 구간 */
interface Plain { text: string; at: number[]; to: number[] }

const TAG = /^<\/?[a-zA-Z][^<>]*>/
const PICTURE = /^!\[[^\]]*\]\([^)]*\)/
/** 글로 치지 않는 마크다운 표지: 태그, 그림, 강조, 칸 구분선 */
const MARK = /^(?:<\/?[a-zA-Z][^<>]*>|!\[[^\]]*\]\([^)]*\)|\*+|~~|\|)/

/** HTML 표 칸은 강조 표지와 역슬래시가 없고 <>& 를 문자 참조로 쓴다 */
function plainOf(raw: string, html: boolean): Plain {
  const at: number[] = [], to: number[] = []
  let text = "", i = html ? 0 : /^\s*(?:#{1,6} |> )?/.exec(raw)![0].length
  while (i < raw.length) {
    const rest = raw.slice(i, i + 300), mark = (html ? TAG : MARK).exec(rest)
    if (mark) { i += mark[0].length; continue }
    if (/\s/.test(raw[i])) { i++; continue }
    const n = html ? /^&(?:lt|gt|quot|#39|amp);/.exec(rest)?.[0].length ?? 1 : raw[i] === "\\" && i + 1 < raw.length ? 2 : 1
    text += html ? unescapeHtml(raw.slice(i, i + n)) : raw[i + n - 1]
    at.push(i); to.push(i + n)
    i += n
  }
  return { text, at, to }
}

/** 옮기는 자리에 표지·줄·칸 경계가 있는가 */
const crosses = (s: string, html: boolean): boolean =>
  html ? /[<\n]/.test(s) : s.includes("\n") || s.includes("![") || /(?<!\\)(?:\*|\||~~)|<\/?[a-zA-Z]/.test(s)

/** 고친 조각(b → e)의 바뀐 자리만 격자 칸의 같은 글(t)에 옮긴다. 자리가 표지나 칸 경계를 넘으면 null */
function moveText(b: string, e: string, t: string, html: boolean): string | null {
  const pb = plainOf(b, false), pe = plainOf(e, false), pt = plainOf(t, html), n = pb.text.length, m = pe.text.length
  if (!n || !m || pb.text !== pt.text || pb.text === pe.text) return null
  let p = 0, s = 0
  while (p < n && p < m && pb.text[p] === pe.text[p]) p++
  while (s < n - p && s < m - p && pb.text[n - 1 - s] === pe.text[m - 1 - s]) s++
  const spaced = (q: Plain, raw: string, k: number): boolean => k > 0 && k < q.text.length && /\s/.test(raw.slice(q.to[k - 1], q.at[k]))
  // 격자 칸에 한 글자씩 띄어 쓴 낱말("자 양 제 3 동 장")의 일부를 고쳤으면 낱말을 통째로 바꾼다
  const inWord = (k: number): boolean => k > 0 && k < n && !spaced(pb, b, k)
  let a = p, z = n - s
  while (inWord(a)) a--
  while (inWord(z)) z++
  if (Array.from({ length: z - a }, (_, k) => a + k).some(k => k > a && spaced(pt, t, k) && !spaced(pb, b, k))) { p = a; s = n - z }
  // 앞뒤 띄어쓰기가 그대로면 바뀐 글자만, 아니면 앞뒤 글자 사이를 통째로
  const tight = n - s > p && m - s > p && spaced(pb, b, p) === spaced(pe, e, p) && spaced(pb, b, n - s) === spaced(pe, e, m - s)
  const span = (q: Plain, len: number): [number, number] => tight ? [q.at[p], q.to[len - s - 1]]
    : [p > 0 ? q.to[p - 1] : q.at[0], s > 0 ? q.at[len - s] : q.to[len - 1]]
  const [ts, te] = span(pt, n), [es, ee] = span(pe, m), put = e.slice(es, ee)
  if (crosses(t.slice(ts, te), html) || crosses(put, false) || html && /[\\<>&]/.test(put)) return null
  return t.slice(0, ts) + put + t.slice(te)
}

/** 표는 칸, 글은 줄 조각으로 */
function pieces(u: MdUnit): Array<{ at: number; raw: string }> {
  if (u.kind === "image") return []
  const cut = u.kind === "text" ? /\n/g
    : u.kind === "gfm-table" ? /\n(?:\|\s*:?-{3,}:?\s*)+\|(?=\n|$)|\n|(?<!\\)\|/g : /\n|<\/?(?:table|tr|td|th)\b[^>]*>/g
  const out: Array<{ at: number; raw: string }> = []
  let at = 0
  for (const m of [...u.raw.matchAll(cut), { 0: "", index: u.raw.length }]) {
    const raw = u.raw.slice(at, m.index)
    if (raw.trim()) out.push({ at, raw })
    at = m.index! + m[0].length
  }
  return out
}

/** 바로 뒤 칸이 비었는가. 글 끝에 덧붙인 말을 그 칸에 넣을지 이 칸에 넣을지 알 수 없다 */
const BLANK_NEXT = /^\s*(?:\|[^\S\n]*\||<\/t[dh]>\s*<t[dh]\b[^>]*>\s*<\/t[dh]>)/

/** 기본 출력 조각이 격자 출력에서 놓인 자리 (단위 번호와 그 원문 구간) */
interface Spot { k: number; from: number; to: number }

/**
 * 두 출력에 같이 있는 단위의 고침·추가·삭제는 그대로 옮긴다. 틀 표에서 풀려 나온 글은 같은 글이 놓인 칸을 찾아 바뀐 자리만 바꾼다.
 * 어느 칸인지 분명하지 않으면(칸 경계를 넘는 고침, 틀 안 문단의 추가·삭제) null
 */
export function rebaseVisual(visual: string, edited: string, keep: string): string | null {
  const V = splitMarkdownUnits(visual), E = splitGluedBlocks(splitMarkdownUnits(edited), V, () => false), K = splitMarkdownUnits(keep)
  const raws = (us: MdUnit[]): string[] => us.map(u => u.raw)
  const same = new Map<number, number>()
  for (const [i, k] of alignUnits(raws(V), raws(K))) if (i !== null && k !== null && V[i].raw === K[k].raw) same.set(i, k)

  // 같이 있는 단위가 나눈 구간마다 글이 같으면 조각의 자리를 글자 순서로 찾는다. 글이 다른 구간은 자리를 모른다
  const home = new Map<number, Array<Spot | null>>(), lastOf = new Map<number, number>()
  let i0 = 0, k0 = 0
  for (const [i1, k1] of [...same, [V.length, K.length]]) {
    const chars: Spot[] = []
    let text = "", n = 0
    for (let k = k0; k < k1; k++) for (const p of pieces(K[k])) {
      const q = plainOf(p.raw, K[k].kind === "html-table")
      text += q.text
      q.at.forEach((a, c) => chars.push({ k, from: p.at + a, to: p.at + q.to[c] }))
    }
    const found: Array<[number, Array<Spot | null>]> = []
    for (let i = i0; i < i1 && n >= 0; i++) found.push([i, pieces(V[i]).map(p => {
      const t = plainOf(p.raw, false).text
      if (!t || n < 0) return null
      if (!text.startsWith(t, n)) { n = -1; return null }
      const a = chars[n], b = chars[n + t.length - 1]
      n += t.length
      return a.k === b.k ? { k: a.k, from: a.from, to: b.to } : null
    })])
    if (n === text.length) {
      for (const [i, spots] of found) home.set(i, spots)
      if (i1 > i0 && k1 > k0) lastOf.set(i1 - 1, k1 - 1)
    }
    i0 = i1 + 1; k0 = k1 + 1
  }

  const put = new Map<number, string | null>(), after = new Map<number, MdUnit[]>(), splices = new Map<number, Array<[Spot, string]>>()
  let prev = -1
  for (const [i, j] of alignUnits(raws(V), raws(E))) {
    if (i === null) {
      const k = prev < 0 ? -1 : same.get(prev) ?? lastOf.get(prev)
      if (k === undefined) return null
      after.set(k, [...(after.get(k) ?? []), E[j!]])
      continue
    }
    prev = i
    if (j !== null && E[j].raw === V[i].raw) continue
    const k = same.get(i)
    if (k !== undefined) { put.set(k, j === null ? null : E[j].raw); continue }
    const spots = home.get(i), before = pieces(V[i]), now = j === null ? [] : pieces(E[j])
    if (j === null || !spots || E[j].kind !== V[i].kind || before.length !== now.length) return null
    for (let n = 0; n < before.length; n++) {
      if (before[n].raw.trim() === now[n].raw.trim()) continue
      const spot = spots[n]
      if (!spot) return null
      const raw = K[spot.k].raw, old = raw.slice(spot.from, spot.to)
      const moved = moveText(before[n].raw, now[n].raw, old, K[spot.k].kind === "html-table")
      if (moved === null || moved.startsWith(old) && BLANK_NEXT.test(raw.slice(spot.to))) return null
      splices.set(spot.k, [...(splices.get(spot.k) ?? []), [spot, moved]])
    }
  }

  let out = "", last: MdUnit | undefined
  const add = (raw: string, glued?: boolean): void => { out += (out && (glued ? "\n" : "\n\n")) + raw }
  // 빈 줄 없이 이어 쓴 줄은 이어 쓴 채로 옮긴다. 한 칸 표의 글 아래에 적은 줄인지는 patch 가 원본 블록을 보고 정한다
  const addNew = (k: number): void => (after.get(k) ?? []).forEach(u => { add(u.raw, u.glued && last?.kind === "text"); last = u })
  addNew(-1)
  K.forEach((u, k) => {
    let raw = put.has(k) ? put.get(k)! : u.raw
    for (const [spot, moved] of (splices.get(k) ?? []).sort((a, b) => b[0].from - a[0].from)) raw = raw.slice(0, spot.from) + moved + raw.slice(spot.to)
    if (raw !== null) { add(raw, u.glued); last = u }
    addNew(k)
  })
  return out
}
