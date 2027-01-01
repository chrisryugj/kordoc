/**
 * 한 글자 크기의 분수(½·3/4) — 두 수를 위아래로 쌓거나 빗금 양쪽에 작게 적는다. 줄 인식기는 "2"·"x"·"늘"·"14" 로 읽거나 빠뜨린다("× ½ ×" → "× 2 ×", 계산이 네 배가 된다).
 * 가로줄이나 빗금을 사이에 두고 키가 비슷한 조각 둘이 있는 자리를 찾아, 두 조각을 따로 읽은 수로 "1/2" 를 만든다
 */
import { type Comp, type InkStats, components } from "./ink.js"
import type { Box } from "./crop.js"

/** 분수로 보이는 자리(박스 로컬) — 가로 구간과 분자·분모의 상자. slim: 한글 한 자보다 좁다. joined: 두 수가 가로줄에 맞닿아 한 덩이다 */
export interface FractionSpot { x0: number; x1: number; parts: [Box, Box]; charH: number; spaceLeft: boolean; spaceRight: boolean; slash: boolean; slim: boolean; joined: boolean }
/** 물어볼 자리 — strict: 인식기가 한글로 읽었거나 한 덩이로 맞닿은 자리라 두 수가 또렷할 때만 분수로 본다 */
export type FractionAsk = FractionSpot & { strict: boolean }
/** 다시 읽은 분수 — text 는 "1/2". 겹친 이웃 상자가 적은 분수는 빈 글 */
export type FractionRead = Pick<FractionSpot, "x0" | "x1" | "charH" | "spaceLeft" | "spaceRight"> & { text: string }
type PartRead = { text: string; confidence: number } | null

/** 인식기가 분수 자리에서 낸 글 — 숫자·곱셈표·작은 부호. 영문("e"·"H")·한자도 가운데 가로줄을 가져 그 글자로 읽었으면 분수가 아니다 */
const MISREAD = /^[\dxX\u00d7+=\u00f7*~\-\u2010-\u2015.,:;\u00b7'"|/\\%]$/
/** 빗금 분수를 읽은 글 — ¼ 은 "14", ½ 은 "V2"·"½2", ⅔ 은 "%" */
const SLASH_READ = /^[\dVvYy/|%.,'\u00bc-\u00be\u2150-\u215e]$/
const HANGUL = /^[\uac00-\ud7a3]$/
/** strict 인 자리를 분수로 바꿀 때 조각 수의 신뢰도 */
const SURE = 0.9

/** 다시 읽을 분수 자리 — 그 자리를 다른 글자로 읽지 않은 것만. 한글은 "½" 을 "늘" 로 읽은 좁은 자리만 본다. parts 는 쪽 좌표 */
export function fractionAsks(gray: Uint8Array, box: Box, ink: InkStats, text: string, steps: number[], stepPx: number): FractionAsk[] {
  const chars = [...text]
  if (chars.length !== steps.length) return []
  return fractionSpots(gray, box.w, box.h, ink).flatMap(f => {
    const own = ownChars(f, chars, i => (steps[i] + 0.5) * stepPx).map(i => chars[i]), strict = f.joined || own.some(c => HANGUL.test(c))
    if (!own.every(c => (f.slash ? SLASH_READ : MISREAD).test(c) || (!f.slash && f.slim && HANGUL.test(c)))) return []
    return [{ ...f, strict, parts: f.parts.map(p => ({ ...p, x: box.x + p.x, y: box.y + p.y })) as [Box, Box] }]
  })
}

/** 분수 옆에 흔히 서는 연산 기호와 x — 분수를 이렇게 잘못 읽기도 한다 */
const BESIDE = /^[xX\u00d7+=\u00f7*~\-\u2010-\u2015\u2212]$/

/** 분수 자리에 든 글자 번호 — 자리에서 글자 높이의 0.15배까지. 연산 기호는 자리 안에 있을 때만 — "= 2/3" 의 = 를 지웠다 */
export const ownChars = (f: Pick<FractionSpot, "x0" | "x1" | "charH">, chars: string[], cx: (i: number) => number): number[] =>
  chars.flatMap((c, i) => {
    const near = BESIDE.test(c) ? 0 : f.charH * 0.15
    return c.trim() && cx(i) >= f.x0 - near && cx(i) <= f.x1 + near ? [i] : []
  })

/** 두 상자에서 찾은 자리가 쪽의 같은 분수인가 — 분모의 상자가 겹친다 */
export const sameSpot = ({ parts: [, a] }: Pick<FractionAsk, "parts">, { parts: [, b] }: Pick<FractionAsk, "parts">): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** 분자·분모를 읽은 글 → "1/2". 둘 다 한두 자리 수이고 서로 다르며 분모는 1 이 아니다 */
export function fractionText({ parts, strict }: Pick<FractionAsk, "parts" | "strict">, reads: PartRead[], minScore: number): string | null {
  const score = strict ? SURE : minScore
  const [a, b] = parts.map((p, i) => {
    const r = reads[i], text = r?.text.trim() ?? ""
    if (r && r.confidence >= score && /^[1-9]\d?$/.test(text)) return +text
    // 가는 세로획 하나는 글자로 읽히지 않거나 "|"·"l" 로 읽힌다 — 분자 1
    return i === 0 && p.w <= p.h * 0.5 && /^[|Il!1]?$/.test(text) ? 1 : 0
  })
  return a && b > 1 && a !== b && (!strict || a < b) ? `${a}/${b}` : null
}

/** 쪽에서 분수로 보이는 자리 */
export function fractionSpots(gray: Uint8Array, w: number, h: number, ink: InkStats): FractionSpot[] {
  const { comps, label } = components(gray, w, h, ink, "tight"), charH = comps.reduce((m, c) => Math.max(m, c.y1 - c.y0), 0)
  if (charH < 16) return []
  // 가로로 겹친 성분끼리 한 덩이
  const cells: Cell[] = []
  for (const c of [...comps].sort((a, b) => a.x0 - b.x0)) {
    const last = cells[cells.length - 1]
    if (last && c.x0 < last.x1) {
      last.x1 = Math.max(last.x1, c.x1); last.y0 = Math.min(last.y0, c.y0); last.y1 = Math.max(last.y1, c.y1); last.own.push(c)
    } else cells.push({ x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1, own: [c] })
  }
  return cells.flatMap((c, k): FractionSpot[] => {
    const cw = c.x1 - c.x0, ch = c.y1 - c.y0
    if (ch < Math.max(16, charH * 0.5) || cw > ch * 1.3 || cw < ch * 0.25) return []
    const stacked = stackedParts(label, w, c), parts = stacked ?? slashedParts(label, w, c)
    // 한 획으로 이어진 글자(8·e·ㅣ)도 가운데에 가로줄이 있다 — 번진 스캔에서 맞닿은 분수는 가로줄이 두 수보다 넓다
    const joined = c.own.length < 2
    if (joined && parts?.some(p => p.w > cw * 0.8)) return []
    if (!parts || Math.max(parts[0].h, parts[1].h) > Math.min(parts[0].h, parts[1].h) * 1.5) return []
    const wide = (gap: number | undefined) => gap !== undefined && gap > charH * 0.2
    return [{
      x0: c.x0, x1: c.x1, parts, charH, slash: !stacked, slim: cw <= ch * 0.6, joined,
      spaceLeft: wide(cells[k - 1] && c.x0 - cells[k - 1].x1), spaceRight: wide(cells[k + 1] && cells[k + 1].x0 - c.x1),
    }]
  })
}

interface Cell { x0: number; x1: number; y0: number; y1: number; own: Comp[] }

/** 행마다 그 성분들의 잉크 수와 좌우 끝 */
function inkRows(label: Int32Array, w: number, c: Cell, ids: Set<number>) {
  return Array.from({ length: c.y1 - c.y0 }, (_, y) => {
    let n = 0, lo = Infinity, hi = -1
    for (let x = c.x0, p = (c.y0 + y) * w + c.x0; x < c.x1; x++, p++) if (ids.has(label[p])) { n++; lo = Math.min(lo, x); hi = x }
    return { n, lo, hi }
  })
}

/** 가운데 가로줄의 위와 아래 — 줄은 덩이 폭을 다 덮는 얇은 행 토막 하나 */
function stackedParts(label: Int32Array, w: number, c: Cell): [Box, Box] | null {
  const cw = c.x1 - c.x0, ch = c.y1 - c.y0, rows = inkRows(label, w, c, new Set(c.own.map(o => o.id)))
  const full = rows.flatMap((r, y) => (r.n >= cw * 0.85 ? [y] : [])), from = full[0], to = full[full.length - 1] + 1
  if (!full.length || to - from !== full.length || full.length > Math.max(2, ch * 0.16) || from < ch * 0.3 || to > ch * 0.7) return null
  const part = (a: number, b: number): Box | null => {
    while (a < b && !rows[a].n) a++
    while (b > a && !rows[b - 1].n) b--
    if (b - a < ch * 0.25) return null
    const own = rows.slice(a, b), lo = Math.min(...own.map(r => r.lo)), hi = Math.max(...own.map(r => r.hi)) + 1
    return { x: lo, y: c.y0 + a, w: hi - lo, h: b - a }
  }
  const top = part(0, from), bottom = part(to, ch)
  return top && bottom && [top, bottom]
}

/** 빗금의 왼쪽 위와 오른쪽 아래 — 빗금은 덩이 높이를 거의 다 쓰는 곧고 가는 획이고, 보통 크기로 적은 "1/4" 은 두 수가 줄 높이를 다 써서 걸리지 않는다 */
function slashedParts(label: Int32Array, w: number, c: Cell): [Box, Box] | null {
  const ch = c.y1 - c.y0
  for (const s of c.own) {
    const sw = s.x1 - s.x0, sh = s.y1 - s.y0
    if (c.own.length < 3 || sh < ch * 0.7 || sw < sh * 0.3 || sw > sh * 1.1) continue
    const rows = inkRows(label, w, { ...s, own: [s] }, new Set([s.id])), at = (y: number) => s.x1 - ((y - s.y0 + 0.5) / sh) * sw
    if (!rows.every((r, y) => r.n && r.hi - r.lo < Math.max(4, sw * 0.35) && Math.abs((r.lo + r.hi + 1) / 2 - at(s.y0 + y)) <= Math.max(2, sw * 0.15))) continue
    const rest = c.own.filter(o => o !== s), left = rest.filter(o => (o.x0 + o.x1) / 2 < at((o.y0 + o.y1) / 2)), right = rest.filter(o => !left.includes(o))
    if (!left.length || !right.length) continue
    const [a, b] = [left, right].map(os => {
      const x = Math.min(...os.map(o => o.x0)), y = Math.min(...os.map(o => o.y0))
      return { x, y, w: Math.max(...os.map(o => o.x1)) - x, h: Math.max(...os.map(o => o.y1)) - y }
    })
    if (Math.min(a.h, b.h) >= ch * 0.25 && a.y + a.h <= c.y0 + ch * 0.75 && b.y >= c.y0 + ch * 0.25) return [a, b]
  }
  return null
}
