/**
 * 글리프 모양 판정(line-split.ts 에서 나눔): 줄 머리 △▲·화살표, 괄호 「」【】 특징, 기운 쌍·로마 숫자 세로 획,
 * 원문자 고리, 따옴표 머리, 두 글자 사이 빠진 기호, 글머리 ◎●▪□·별표·점선 비율·세리프 1
 */

import { type InkStats, components } from "./ink.js"

export interface Span { x0: number; x1: number }
interface Rect extends Span { y0: number; y1: number }
/** 가로 가운데 */
export const midX = (c: Span) => (c.x0 + c.x1) / 2
const off = (c: Span, cx: number) => Math.abs(midX(c) - cx)
/** 가운데가 cx 에 가장 가까운 것 — 같으면 앞엣것 */
export const nearest = <T extends Span>(items: T[], cx: number) => items.reduce<T | undefined>((best, c) => (best && off(best, cx) <= off(c, cx) ? best : c), undefined)
export const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]
const between = (v: number, least: number, most: number) => v >= least && v <= most
const byLeft = (a: Rect, b: Rect) => a.x0 - b.x0
/** b 가 a 안에 테두리를 두고 들었나 */
const within = (b: Rect, a: Rect) => b.x0 > a.x0 && b.x1 < a.x1 && b.y0 > a.y0 && b.y1 < a.y1

/** 가로줄(또는 세로줄) 하나로 벤 잉크 단면 — 픽셀 수, 자리 합, 양끝 자리(잉크가 없으면 lo > hi), 토막마다 길이 */
interface Slice { n: number; sum: number; lo: number; hi: number; runs: number[] }
const total = (slices: Slice[], of: "n" | "sum" = "n") => slices.reduce((a, s) => a + s[of], 0)
/** 잉크 자리의 평균 */
const mean = (slices: Slice[]) => total(slices, "sum") / total(slices)
const peak = (slices: Slice[]) => Math.max(...slices.map(s => s.n))
/** 잉크가 걸친 구간 [x0, x1) */
const extent = (slices: Slice[]) => ({ x0: Math.min(...slices.map(s => s.lo)), x1: Math.max(...slices.map(s => s.hi)) + 1 })

/** 잉크 조각 — 성분 하나나 묶음의 외곽 상자(폭 cw·높이 ch)와 그 성분 픽셀만 본 단면 */
class Piece implements Rect {
  private lines?: Slice[]
  constructor(readonly x0: number, readonly x1: number, readonly y0: number, readonly y1: number, readonly ids: number[], private label: Int32Array, private stride: number) {}
  get cw() { return this.x1 - this.x0 }
  get ch() { return this.y1 - this.y0 }
  /** 픽셀 간격이 step 인 줄을 across 씩 옮겨 가며 벤다 — 자리는 at 부터 센다 */
  private cut(step: number, length: number, across: number, count: number, at: number) {
    const { ids, label } = this
    return Array.from({ length: count }, (_, k) => {
      const s: Slice = { n: 0, sum: 0, lo: Infinity, hi: -Infinity, runs: [] }
      for (let t = 0, p = this.y0 * this.stride + this.x0 + k * across; t < length; t++, p += step) {
        if (!ids.includes(label[p])) continue
        const from = t
        while (++t < length && ids.includes(label[p += step]));
        const len = t - from
        s.n += len
        s.sum += len * (at + (from + t - 1) / 2)
        s.lo = Math.min(s.lo, at + from)
        s.hi = at + t - 1
        s.runs.push(len)
      }
      return s
    })
  }
  /** 왼쪽 width 칸만 떼어 낸 조각 */
  left(width: number) { return new Piece(this.x0, Math.min(this.x1, this.x0 + width), this.y0, this.y1, this.ids, this.label, this.stride) }
  /** 가로줄마다의 단면 */
  get rows() { return this.lines ??= this.cut(1, this.cw, this.stride, this.ch, this.x0) }
  /** 세로줄마다의 단면 */
  get cols() { return this.cut(this.stride, this.ch, 1, this.cw, this.y0) }
  /** 외곽 상자를 채운 비율 */
  get fill() { return total(this.rows) / (this.cw * this.ch) }
  /** 위·아래 띠(높이 15%)의 줄 수와 거기서 가장 긴 가로 획(폭 대비) */
  get rims() {
    const band = Math.max(1, Math.round(this.ch * 0.15))
    return { band, top: peak(this.rows.slice(0, band)) / this.cw, bottom: peak(this.rows.slice(-band)) / this.cw }
  }
}

/** 줄 상자의 잉크 — 성분마다 한 조각, 글자 높이(가장 큰 성분), 여러 조각을 하나로 묶는 join, 글줄 띠 band(키 큰 조각들의 외곽) */
interface InkLine { w: number; h: number; label: Int32Array; charH: number; pieces: Piece[]; join: (group: Piece[]) => Piece; readonly band: Piece }

/** 글줄 한 상자의 조각 상한 — 녹화한 실제 줄 5,844개에서 중앙값 21, 최대 1,450. 넘으면 글이 아니라 무늬(줄무늬·망점 그림)이고, 조각끼리 견주다 멎거나 스택이 넘쳤다 */
const CROWD = 10_000

/** 줄 상자를 받는 판정 — 글자 높이가 least 에 못 미치거나 조각이 CROWD 를 넘으면 조각이 없는 줄로 본다 */
const onLine = <A extends unknown[], R>(judge: (line: InkLine, ...rest: A) => R, least = 10, ...crop: ["tight"?]) => (gray: Uint8Array, w: number, h: number, ink: InkStats, ...rest: A): R => {
  const { comps, label } = components(gray, w, h, ink, ...crop), charH = comps.reduce((m, c) => Math.max(m, c.y1 - c.y0), 0)
  const pieces = charH < least || comps.length > CROWD ? [] : comps.map(c => new Piece(c.x0, c.x1, c.y0, c.y1, [c.id], label, w))
  const join = (group: Piece[]) => new Piece(Math.min(...group.map(c => c.x0)), Math.max(...group.map(c => c.x1)), Math.min(...group.map(c => c.y0)), Math.max(...group.map(c => c.y1)), group.flatMap(c => c.ids), label, w)
  return judge({ w, h, label, charH, pieces, join, get band() { return join(pieces.filter(c => c.ch >= charH * 0.6)) } }, ...rest)
}

/**
 * 박스 맨 앞 글자가 삼각형(△ 감액·▲ 증가 표시)인지. 인식 사전에 △·▲ 가 없어 모델은 숫자 앞 삼각형을
 * 빈칸으로 버린다 — 예산서 "△400,352" → "400,352" (코퍼스 GT △ 81개 중 OCR 30개, 나머지 부호 소실).
 * 가장 왼쪽 성분(글자 높이 40%+)이 밑변(아래 두 줄이 폭 70%+)·좁은 꼭짓점(위 20% 줄이 폭 40% 이하·가운데)·
 * 양옆 빗변(높이 60% 줄의 잉크가 폭 30% 안쪽과 70% 바깥 양쪽)을 가지면 삼각형, 그 줄 가운데가 비면 △ 차면 ▲.
 * 숫자(4·1·2·7 등)는 밑변이나 꼭짓점·빗변 조건 중 하나에서 걸린다.
 */
export const leadingTriangle = onLine(({ pieces, charH }) => {
  const first = pieces.filter(c => c.ch >= charH * 0.4).sort(byLeft)[0]
  if (!first || !between(first.cw / first.ch, 0.8, 1.8)) return null
  const { cw, ch, rows, x0 } = first, { lo, hi, runs } = rows[Math.round(ch * 0.6)]
  if (peak(rows.slice(-2)) < cw * 0.7 || lo - x0 > cw * 0.3 || hi - x0 < cw * 0.7) return null
  if (rows.slice(0, Math.max(1, Math.round(ch * 0.2))).some(s => s.hi - s.lo + 1 > cw * 0.4 || Math.abs((s.lo + s.hi) / 2 - x0 - cw / 2) > cw * 0.25)) return null
  return runs.length >= 2 ? "△" : "▲"
}, 8)

/**
 * 홀로 선 화살표 박스의 모양 — 사전에 → 만 있어 모델은 화살표류를 모두 → 로 읽는다(서식 흐름도 ➔·▶, 업무계획 ⇨).
 * 가장 큰 잉크 성분의 왼쪽(대) 부분 세로 단면으로 가른다: 단면이 위아래 둘(테두리만)이면 속 빈 ⇨, 왼끝 단면이 성분
 * 높이를 거의 채우고 오른쪽으로 갈수록 줄면 삼각 ▶(대가 따로 떨어진 "----▶"), 대 굵기가 성분 높이의 22% 넘으면 굵은 ➔.
 * 그 밖(가는 대)은 → 그대로(null)
 */
export const arrowGlyph = onLine(({ pieces }) => {
  const main = [...pieces].sort((a, b) => b.cw * b.ch - a.cw * a.ch)[0]
  if (!main || main.ch < 8 || main.cw < main.ch * 0.6) return null
  const { cw, ch, cols } = main, tail = cols[Math.round(cw * 0.8)], shaft = cols.slice(1, Math.max(2, Math.round(cw * 0.35)))
  // 대 끝 쪽 단면에 머리 날개 끝이 걸릴 수 있다 — 한 덩어리 단면이 대부분이면 그것만 본다
  const [solid, split] = [1, 2].map(n => shaft.filter(s => s.runs.length === n).map(s => s.n)), most = shaft.length * 0.7, thick = median(solid) / ch
  if (shaft.length < 2) return null
  if (split.length >= most) return "⇨"
  if (solid.length < most) return null
  if (thick >= 0.8 && tail.runs.length === 1 && tail.n <= ch * 0.5) return "▶"
  return thick >= 0.22 && thick < 0.5 && cw >= ch * 0.9 ? "➔" : null
}, 8)

/**
 * 괄호 조각 모양 — 윗·아랫 띠(높이 15%)의 가로 획 길이(폭 대비)와 기울기 줄 비율(taper: 획 폭과 전체 폭 사이 폭인 줄 / 높이).
 * [ ] 는 윗·아랫변 뒤 한 번에 획 폭으로 떨어지고(taper ≈ 0), 【】 는 위아래에서 가운데로 폭이 줄어든다(창원 계획 【 0.19~0.52 · 강원 정보화 계획 [ 0.03~0.06)
 */
export interface BracketFeatures { top: number; bottom: number; taper: number; fill: number; cw: number; ch: number; charH: number }

/** 박스 로컬 x 중심(cx) 자리의 괄호 조각 — 글자 높이 30% 이상 성분 가운데 cx 에 가장 가까운 것 (「」 는 글자 높이의 절반쯤이다) */
export const bracketFeatures = onLine(({ pieces, charH }, cx: number): BracketFeatures | null => {
  const tol = Math.max(2, charH * 0.3), c = nearest(pieces.filter(c => c.ch >= charH * 0.3 && c.x1 >= cx - tol && c.x0 <= cx + tol), cx)
  if (!c || c.cw < 3 || c.ch < 8) return null
  const { cw, ch, rows, fill, rims: { top, bottom } } = c, stroke = median(rows.slice(Math.floor(ch * 0.3), Math.ceil(ch * 0.7)).map(s => s.n))
  return { top, bottom, taper: rows.filter(({ n }) => n > stroke && n < cw).length / ch, fill, cw, ch, charH }
}, 8)

/**
 * 평행 기호 ∥ — 앞뒤 글자 CTC 자리(글자 높이 0.35배 안쪽) 사이에 중심이 든 키 큰 성분(글자 높이 35% 이상) 가운데 가늘고(폭이 높이의
 * 절반 이하) 기운(위·아래 25% 줄 잉크 중심 차가 높이의 12% 이상) 것이 꼭 둘이고 같은 쪽으로 나란하면 참. 로마 숫자 Ⅱ 는 곧고 세리프가 있다
 */
export const slantedPair = onLine(({ pieces, charH }, prevX: number, nextX: number) => {
  const m = charH * 0.35, slant = ({ rows, ch }: Piece) => {
    const q = Math.max(1, Math.round(ch / 4))
    return (mean(rows.slice(0, q)) - mean(rows.slice(-q))) / ch
  }
  // 이웃 글자 조각(곧은 획)도 범위에 들 수 있어 기운 가는 성분만 센다
  const bars = pieces.filter(c => c.ch >= m && midX(c) > prevX + m && midX(c) < nextX - m && c.cw <= c.ch * 0.5 && Math.abs(slant(c)) >= 0.12), [a, b] = bars
  // 가는 획 끝은 문턱에 따라 몇 px 잘린다(17·13px) — 높이 차 35% 까지
  return bars.length === 2 && slant(a) * slant(b) > 0 && Math.abs(a.ch - b.ch) <= Math.max(a.ch, b.ch) * 0.35 && off(a, midX(b)) <= Math.max(a.ch, b.ch)
})

/**
 * 로마 숫자 세로 획 수 — 사전에 Ⅰ~Ⅲ 가 있어도 모델은 한 글리프 Ⅲ 을 "II"·"I" 로, Ⅱ 를 "I" 로 줄여 읽는다(코퍼스 장 제목·목차).
 * 앞뒤 글자의 CTC 자리(prevX·nextX, 박스 로컬) 사이에 중심이 든 키 큰 성분(글자 높이 60% 이상)의 가운데 절반 줄에서 잉크 토막을 센다 —
 * CTC 자리는 글리프 한쪽에 치우치기도 해 가운데 금이 아니라 이웃 글자 자리에서 글자 높이 0.35배 떨어진 곳까지 본다.
 * 세리프 Ⅲ 은 위아래 가로대로 이어진 한 성분이어도 가운데 줄은 세 토막이다. 줄의 70% 이상이 같은 수이고 토막이 가늘 때(세로 획)만 낸다
 */
export const romanStems = onLine(({ pieces, charH, join }, prevX: number, nextX: number, prevHangul: boolean = false) => {
  // 앞 글자가 한글이면 그 중심에서 글자 높이 0.75배 안에서 시작하는 성분은 그 글자 것 — ㅏ 세로획을 획으로 더 셌다("통장Ⅰ" → "통장Ⅱ",
  // 괴산 예산서). 로마 숫자 획은 1.2배 넘게 떨어진다
  const m = charH * 0.35, { rows, ch } = join(pieces.filter(c => c.ch >= charH * 0.6 && midX(c) >= prevX + m && midX(c) < nextX - m && !(prevHangul && c.x0 < prevX + charH * 0.75)))
  const edge = Math.floor(ch * 0.25), core = rows.slice(edge, ch - edge), thin = core.filter(s => s.runs.every(len => len <= ch * 0.35))
  return [1, 2, 3].find(n => core.length && thin.filter(s => s.runs.length === n).length >= core.length * 0.7) ?? null
})

/**
 * 원문자 숫자 — 사전에 ①~⑨ 가 있어도 모델은 고리를 버리고 숫자만 읽는다(항 번호 "① 문서는 …" → "1문서는").
 * xs(박스 로컬 — 숫자 글자의 CTC 자리)마다 그 자리를 품는 둥근 고리 성분(글자 높이 55% 이상, 가로세로 0.8~1.25배)이 키 35% 이상
 * 성분(숫자)을 안에 두면 원문자다. 네모 친 숫자도 걸린다 — 글자층의 네모 숫자를 ① 로 옮기는 것(shared/pua)과 같다. 괄호 숫자 "(1)" 은
 * 고리가 아니다. 고리마다 가운데에 가장 가까운 글자 하나뿐이다. 작은 글자는 숫자 획이 고리에 닿아 한 성분이 되므로("②" 의 윗획) touching 도 본다
 */
export function circledAt(gray: Uint8Array, w: number, h: number, ink: InkStats, xs: number[]): boolean[] {
  const owners = ringBoxes(gray, w, h, ink).map(r => xs.indexOf(xs.filter(x => between(x, r.x0, r.x1)).sort((a, b) => off(r, a) - off(r, b))[0]))
  const joined = owners.length < xs.length || owners.includes(-1) ? touching(gray, w, h, ink, xs) : []
  return xs.map((_, k) => owners.includes(k) || !!joined[k])
}

/** x 를 품은 고리 바로 옆(side: 왼쪽 -1, 오른쪽 1)에 괄호만큼 길고 좁은 조각이 있나. 없으면 고리의 옆 획을 괄호로 읽은 것이다. 괄호의 휜 끝은
 *  고리 상자와 조금 겹치고(33px 글자에서 3px), 고리나 옆 글자에 닿으면 한 성분이 된다. 폭이 높이보다 넓은 고리와 줄 높이만 한 옆 조각은 괄호가
 *  들었을 수 있어 있다고 본다. 가짜 괄호 뒤의 조각은 첫소리("사" 의 ㅅ)라 줄 높이의 0.65배를 넘지 않았다 */
export const bracketBeside = onLine(({ pieces, charH }, x: number, side: -1 | 1) => {
  const [ring] = pieces.filter(c => c.x0 <= x && x <= c.x1 && c.ch >= charH * 0.55).sort((a, b) => b.cw - a.cw)
  if (!ring || ring.cw > ring.ch * 1.1) return true
  const gap = (c: Piece) => side > 0 ? c.x0 - ring.x1 : ring.x0 - c.x1
  const [next] = pieces.filter(c => c !== ring && !within(c, ring) && gap(c) >= -charH * 0.15).sort((a, b) => gap(a) - gap(b))
  return !!next && gap(next) <= charH * 0.6 && next.ch >= charH * 0.6 && (next.cw <= next.ch * 0.45 || next.ch >= charH * 0.85)
})

/** 숫자가 고리에 닿아 한 성분이 된 원문자: 둥근 성분(글자 높이 70% 이상, 가로세로 0.85~1.18배, 맨 윗줄과
 *  맨 아랫줄은 폭의 80% 안이고 가운데)의 가운데에 숫자가 있고, 가운데 40% 줄 대부분이 왼쪽 고리·숫자·오른쪽 고리 세 토막이다. 맞닿은 두 글자("0p")는
 *  윗줄이 한쪽으로 쏠린다. bars: 가운데 줄의 토막 수. 두 자리 수가 든 고리(⑩)는 넷 이상이다. 맞닿은 "10" 은 고리가 없어 셋이다.
 *  뒤 글자까지 맞닿아 옆으로 긴 성분("⑩3")은 왼쪽 정사각 구간만 본다 */
export const touching = onLine(({ pieces, charH }, xs: number[], bars: number = 3) => xs.map(x => pieces.some(whole => {
  const c = bars > 3 && whole.cw > whole.ch * 1.18 ? whole.left(whole.ch) : whole
  if (off(c, x) > c.cw * 0.2 || c.ch < charH * 0.7 || !between(c.cw / c.ch, 0.85, 1.18)) return false
  if ([c.rows[0], c.rows[c.ch - 1]].some(s => s.hi - s.lo + 1 > c.cw * 0.8 || Math.abs((s.lo + s.hi) / 2 - midX(c)) > c.cw * 0.15)) return false
  // 고리의 위·아래 끝은 호 하나나 그 두 가닥이다. 맞닿은 수("620,139")는 숫자마다 획이 따로 있다
  const rim = (part: number, most: number) => { const n = Math.max(1, Math.round(c.ch * part)); return [...c.rows.slice(0, n), ...c.rows.slice(-n)].some(s => s.runs.length > most) }
  if (bars > 3 && (rim(0.08, 2) || rim(0.12, 3))) return false
  const core = c.rows.slice(Math.floor(c.ch * 0.3), Math.ceil(c.ch * 0.7)), edge = c.cw * 0.15
  return core.filter(s => s.runs.length >= bars && s.lo <= c.x0 + edge && s.hi >= c.x1 - 1 - edge).length >= core.length * 0.7
})))

/** 원문자 고리 상자(박스 로컬)와 고리 속 글자 성분을 감싼 상자, 그 글자의 획 꼴(ringJamo). round: 맨 윗줄·맨 아랫줄이 폭의 80% 안 — 네모 칸(표 괘선)이 아니다 */
export interface Ring extends Rect { inner: Rect; jamo: string | null; round: boolean }

/** 원문자 고리 상자 — 둥근 고리 성분이 안에 글자 성분을 둔 것(circledAt 의 판정) */
export function ringBoxes(gray: Uint8Array, w: number, h: number, ink: InkStats): Ring[] {
  const strict = ringsAt(gray, w, h, ink)
  // 잉크 문턱을 배경 쪽으로 절반 늦춰 한 번 더 — 원문자 고리는 1px 옅은 선이라 Otsu 문턱에서 군데군데 끊겨 한 성분이 안 됐다(수능
  // "㉡그러나"). 늦춘 문턱은 고리와 이웃 괄호를 한 성분으로 붙이기도 해("(Ⅰ-3-②)" → "-3-2)") 제 문턱이 못 찾은 자리만 보탠다
  const loose = ringsAt(gray, w, h, { ...ink, threshold: ink.darkInk ? ink.threshold + (255 - ink.threshold) / 2 : ink.threshold / 2 })
  return [...strict, ...loose.filter(r => !strict.some(s => r.x0 < s.x1 && s.x0 < r.x1))]
}

const ringsAt = onLine(({ pieces, charH, join }) => single(pieces.flatMap((r): Ring[] => {
  /** 상자 안에 든 조각들 — 키 35% 이상인 것이 없으면 빈 목록 */
  const held = (box: Rect) => { const inside = pieces.filter(d => within(d, box)); return inside.some(d => d.ch >= r.ch * 0.35) ? inside : [] }
  if (r.ch < charH * 0.55 || !held(r).length) return []
  // 고리 폭은 위·아래 30% 띠의 잉크 폭 — 앞 붙임표가 고리 옆구리에 붙으면 한 성분이 돼 외곽이 옆으로 늘었다("-3-①)" → "-3-1)", 농진청 목차)
  const band = Math.max(1, Math.round(r.ch * 0.3)), arcs = [...r.rows.slice(0, band), ...r.rows.slice(-band)]
  const ring = { ...extent(arcs), y0: r.y0, y1: r.y1 }, inside = held(ring), text = join(inside)
  if (!inside.length || !between((ring.x1 - ring.x0) / r.ch, 0.8, 1.25)) return []
  return [{ ...ring, inner: { x0: text.x0, x1: text.x1, y0: text.y0, y1: text.y1 }, jamo: ringJamo(text),
    round: [r.rows[0], r.rows[r.ch - 1]].every(s => s.hi - s.lo + 1 <= (ring.x1 - ring.x0) * 0.8) }]
})))

/** 겹고리(이중 원 숫자)는 원문자 하나다 — 맨 안쪽 고리의 속 글자를, 그 고리 하나만 품은 가장 바깥 고리 자리에 둔다 */
function single(rings: Ring[]): Ring[] {
  const cores = rings.filter(r => !rings.some(o => within(o, r)))
  return cores.map(c => ({ ...rings.find(r => within(c, r) && cores.every(o => o === c || !within(o, r))) ?? c, inner: c.inner, jamo: c.jamo }))
}

/** 홀자모마다 위·가운데·아래 가로 띠와 왼쪽·오른쪽 세로 띠의 획 — # 있음(덮음 0.75 이상), . 없음(0.45 미만), - 그 사이 */
const JAMO_STROKES: Array<[string, RegExp]> = [["ㅁ", /#\.###/], ["ㄹ", /###[^#]{2}/], ["ㄷ", /#.##\./], ["ㄱ", /#.\.\.#/], ["ㄴ", /\..##\./]]

/**
 * 고리 속 홀자모 ㄱ~ㅁ 을 획 자리로 — 모델은 고리 속 홀자모를 음절("그")·네모("□")로 읽는다. 속 글자 상자의 위·가운데·아래 가로 띠와
 * 왼쪽·오른쪽 세로 띠마다 잉크가 덮는 비율(띠 안 줄·열 중 가장 많이 덮은 것)로 가른다: ㄱ 위·오른쪽, ㄴ 왼쪽·아래, ㄷ 위·왼쪽·아래,
 * ㄹ 위·가운데·아래(세로 변은 반만), ㅁ 네 변. 어느 꼴에도 안 맞으면 null
 */
function ringJamo({ rows, cols, cw, ch, y0 }: Piece): string | null {
  if (cw < 4 || ch < 4) return null
  const strokes = ([[rows, 0, 0.25, cw], [rows, 0.35, 0.65, cw], [rows, 0.75, 1, cw], [cols, 0, 0.25, ch], [cols, 0.75, 1, ch]] as const).map(([lines, a, z, length]) => {
    // 띠 첫 줄은 박스 좌표에서 자른다 — 0.35 배는 딱 떨어지지 않아 자리에 따라 한 줄이 달라진다
    const cover = peak(lines.slice(Math.floor(y0 + lines.length * a) - y0, Math.ceil(lines.length * z))) / length
    return cover >= 0.75 ? "#" : cover < 0.45 ? "." : "-"
  }).join("")
  return JAMO_STROKES.find(([, shape]) => shape.test(strokes))?.[0] ?? null
}

/**
 * 따옴표 머리 위치 — 모델은 ‘ ’ 를 곧은 ' 로 읽어 방향은 문맥(smartQuotes)이 정하는데, 연도 앞 "‘24년"·"’24년" 은 문서마다
 * 섞여 문맥으로 못 가른다. cx(박스 로컬 — 따옴표 글자의 CTC 자리)에 가장 가까운 작은 성분(글자 높이 12~50%, 글줄 위쪽 절반)의
 * 잉크 무게중심 높이를 성분 높이 비로 낸다 — 둥근 머리가 아래인 ‘(6 꼴)는 크고 위인 ’(9 꼴)는 작다
 */
export const quoteHead = onLine(({ pieces, charH, band }, cx: number) => {
  // 같은 거리면 뒤엣것
  const c = nearest(pieces.filter(c => c.ch >= charH * 0.12 && c.ch <= charH * 0.5 && c.y0 + c.y1 <= band.y0 + band.y1 && off(c, cx) <= charH * 0.4).reverse(), cx)
  return c ? (mean(c.cols) - c.y0) / c.ch : null
})

/** 조각 가운데 높이 — 글줄 띠 위 0, 아래 1 */
const depth = (c: Rect, band: { y0: number; ch: number }) => ((c.y0 + c.y1) / 2 - band.y0) / band.ch

/**
 * 두 글자 사이에서 통째로 빠진 기호 — 인식기가 사전에 없거나(「」) 드물게 배운 기호(▲ □ · . 。)를 글자 자리 없이 건너뛴다. 글줄 띠(키 큰
 * 성분 위아래)와 x 가 겹치는 다른 성분이 없는(빈 열로 떨어진) 조각만 모양으로 가른다:
 *   · 가운데 높이(띠 30~70%)의 작은 둥근 점(띠 높이 8%·3px 이상 25% 이하, 채움 60% 이상 — 1px 잡티는 빼고), 아래쪽(75% 아래)이면 .
 *     2px 까지 작은 점은 "·\u0001" — 모델이 공백으로 읽은 자리에서만 쓴다
 *   。 아래쪽(60% 아래) 작은 고리(띠 높이 40% 이하, 가운데 줄 두 토막)
 *   ▲ 띠 높이 50% 이상·가로세로 0.9~1.4배, 위로 갈수록 좁아지고 줄마다 한 토막인 속 찬 삼각형
 *   「 」 띠 높이 30~65%, 위(「)·아래(」)에 붙어 그 변이 폭 70% 넘게 차고 반대쪽 변은 절반 이하, 줄기가 왼쪽(「)·오른쪽(」)
 *   / 띠 높이 60% 이상의 가는 사선(분수 칸 "7/5" — 모델이 숫자 사이 빗금을 빠뜨림)
 *   - 가운데 높이의 짧은 가로 막대(쪽번호 꼬리말 "- 1 -" 의 앞 막대 — 줄 머리에서만 쓴다)
 *   □ 띠 높이 60~92%·가로세로 0.8~1.25배, 위아래 변이 폭 80% 넘게 차고 가운데 줄은 양끝 두 획. 줄에서 가장 큰 조각이면(글 없이 정사각만
 *     늘어선 칸 "□□-□□□") "□\0" — 새로 넣지는 않고 0·O 로 읽힌 자리만 바꾼다(제목 앞 도형 네모와 섞이지 않게)
 * 칸 경계 세로선(띠 높이 90% 이상·가는 열)은 뺀다. 반환은 박스 로컬 x 구간과 기호, 글줄 띠 높이.
 * 왼쪽 글자에서 떨어진 획 끝(stray)은 기호가 아니다: 거친 스캔에서 "장" 의 ㅏ 곁줄기나 "은" 의 ㅡ 끝이 1~2px 끊겨 "직장- 내"·"조합은·필요한" 이
 * 됐다. 왼쪽 조각과는 띠 높이의 8% 안이고 오른쪽은 낱말 사이만큼(25% 이상) 비었다
 */
export const gapGlyphs = onLine(({ pieces, charH, band: line }) => {
  const bh = line.ch, inLine = pieces.filter(c => c.y1 > line.y0 && c.y0 < line.y1)
  const markOf = (c: Piece): string | null => {
    const { cw, ch } = c, tall = ch / bh
    if (tall >= 0.9 && cw <= bh * 0.15) return null
    // 이웃과 x 가 겹친 폭 — 음수면 빈 열로 떨어졌다. 안에 든 성분(□ 속 잡티)은 이웃이 아니다. 3px 부터는 더 재지 않는다
    let lap = -Infinity
    for (const o of inLine) if (lap <= 2 && o !== c && !(o.x0 >= c.x0 && o.x1 <= c.x1 && o.y0 >= c.y0 && o.y1 <= c.y1)) lap = Math.max(lap, Math.min(o.x1, c.x1) - Math.max(o.x0, c.x0))
    const tiny = Math.max(cw, ch) <= bh * 0.25 && between(cw / ch, 0.6, 1.6), apart = lap < 0, square = cw >= ch * 0.8
    if (lap > 2 && !tiny) return null
    const { rows, fill, rims: { band, top, bottom } } = c, cy = depth(c, line), round = tiny && fill >= 0.6, speck = Math.max(3, bh * 0.08), dot = round && Math.min(cw, ch) >= speck
    const single = rows.every(s => s.runs.length === 1), hollow = rows[ch >> 1].runs.length === 2
    // 이웃 글자와 x 가 겹치거나(촘촘한 글꼴 "개발·보급") 2px 까지 작은 둥근 점은 공백 자리 대체용으로만 — 한글 자모엔 떨어진 둥근 점이 없다
    if (round && Math.min(cw, ch) >= 2 && between(cy, 0.3, 0.7)) return apart && dot ? "·" : "·\u0001"
    // 꼬리 달린 쉼표(세로로 긴 점)는 빼고 — 픽셀 반올림으로 1px 길어진 작은 마침표(3×4, 국회 회의록 "…하겠읍니다.")는 위·아래 행 잉크 중심
    // 차가 반 칸 안이고 위·아래 반쪽 잉크 양도 비슷할 때만(3×4 작은 쉼표는 꼬리 쪽 아래가 왼쪽으로 치우치고 가늘다 — 교사추천서, → .).
    // 이웃과 x 가 겹치지만 않으면(빈 열 없이 맞닿음) 본다 — 날짜 끝 마침표 뒤에 쉼표가 붙은 "2013.3.23.,2014.11.19." 의 "." (교육청 공문서 지침)
    const halves = [rows.slice(0, ch >> 1), rows.slice(-(ch >> 1))].map(half => total(half))
    const upright = ch - cw <= 1 && Math.abs(mean(rows.slice(0, 1)) - mean(rows.slice(-1))) <= 0.5 && Math.max(...halves) <= Math.min(...halves) * 1.25
    if (lap <= 0 && dot && cy >= 0.75 && (square || upright)) return "."
    if (apart && tall <= 0.4 && ch >= speck && between(cw / ch, 0.75, 1.3) && fill < 0.6 && hollow && cy >= 0.6) return "。"
    if (apart && tall <= 0.15 && cw >= ch * 2 && cw <= bh * 0.8 && fill >= 0.7 && between(cy, 0.35, 0.75)) return "-"
    if (apart && tall >= 0.5 && cw >= ch * 0.9 && cw <= ch * 1.4 && fill >= 0.4 && single && top <= 0.4 && bottom >= 0.8) return "▲"
    // 홑낫표는 다음 글자와 빈 열 없이 맞닿기도 한다(촘촘한 글꼴 "현행「공직선거법」,「정치자금법」" 의 둘째 「 — 「 끝 열 = 정 첫 열).
    // 줄기 쪽은 가로 변을 뺀 줄의 잉크 x 평균(폭 비) — 「 는 왼쪽, 」 는 오른쪽 (한글 ㄱ·ㄴ 은 반대쪽이라 걸리지 않는다).
    // 띠 위·아래 끝에서 20% 안 — 반각 홑낫표(｢ ｣, 교육청 공문서 지침)는 전각보다 0.5px 남짓 안쪽에 앉는다(15% 에서 놓쳤다)
    if (lap <= 0 && between(tall, 0.3, 0.65) && fill < 0.5) {
      const stem = (part: Slice[]) => (total(part, "sum") - total(part) * c.x0) / total(part) / cw
      if (c.y0 <= line.y0 + bh * 0.2 && top >= 0.7 && bottom <= 0.5 && stem(rows.slice(band)) <= 0.35) return "「"
      if (c.y1 >= line.y1 - bh * 0.2 && bottom >= 0.7 && top <= 0.5 && stem(rows.slice(0, -band)) >= 0.65) return "」"
    } else if (apart && ch >= charH * 0.6 && square && cw <= ch * 1.25 && fill < 0.5 && top >= 0.8 && bottom >= 0.8 && hollow) return ch <= charH * 0.92 ? "□" : "□\u0000"
    // 빗금 / — 띠 높이 60% 이상의 가는 사선(폭이 높이의 0.25~0.7배, 줄마다 한 토막, 위쪽이 오른쪽으로 폭의 절반 넘게 치우침). 이웃 숫자와
    // x 가 2px 까지 겹쳐도 된다(사선이라 촘촘히 짠 "7/5" 에서 양옆 숫자 밑·위로 들어간다)
    const lean = () => mean([rows[band]]) - mean([rows[ch - 1 - band]])
    return lap <= 2 && tall >= 0.6 && cw >= ch * 0.25 && cw <= ch * 0.7 && fill <= 0.4 && single && lean() >= cw * 0.5 ? "/" : null
  }
  const stray = (c: Piece) => {
    const left = Math.min(...inLine.filter(o => o !== c && o.x0 < c.x0).map(o => Math.max(0, c.x0 - o.x1))), right = Math.min(...inLine.filter(o => o !== c && o.x1 > c.x1).map(o => Math.max(0, o.x0 - c.x1)))
    return left <= bh * 0.08 && right >= bh * 0.25 && right < Infinity
  }
  return { glyphs: inLine.flatMap(c => { const mark = markOf(c); return mark ? [{ x0: c.x0, x1: c.x1, mark, ...(/^[-·]/.test(mark) && stray(c) && { stray: true }) }] : [] }), bandH: Math.max(0, bh) }
})

/**
 * 줄 머리 고리 글머리 ○ / ㅇ — 모델은 같은 글리프를 "O"·"ㅇ" 로 오락가락 읽는다(장흥 계획 ○ 27개 중 9개가 ㅇ). cx(첫 글자의 CTC 자리)에
 * 가장 가까운 키 30% 이상 성분이 고리(가로세로 0.85~1.2배, 가운데 가로·세로줄 모두 두 토막)면 크기·채움으로 가른다 — 도형 ○ 는 글줄 띠
 * 높이의 0.65~1.0배에 획이 가늘고(폭의 10% 이하, 채움 0.23 이하 — 그림자 진 고리는 가는 쪽 획 8% 이하·채움 0.33 이하), 자모 ㅇ 은
 * 0.47~0.56배에 채움 0.24 이상(코퍼스 9문서 실측), 라틴 o 는 0.6~0.8배로 줄 아래쪽에 앉는다
 */
export const ringBullet = onLine(ringAt)

function ringAt({ pieces, band }: InkLine, cx: number) {
  const c = nearest(pieces.filter(c => c.ch >= band.ch * 0.3 && off(c, cx) < band.ch * 0.6), cx)
  return c ? classifyRing(c, band) : null
}

/** 숫자 0을 ○로 바꾸지 않도록 줄 머리의 서로 다른 두 성분이 비슷한 폭의 가는 고리인지 확인한다. */
export const leadingRingPair = onLine(({ pieces, h }) => {
  const [a, b] = pieces.filter(c => c.ch >= h * 0.6).sort(byLeft)
  return h >= 10 && !!b && a.x0 <= h * 0.2 && b.x0 >= a.x1 && b.x0 <= h * 1.2 && Math.abs(a.cw - b.cw) <= h * 0.1 && [a, b].every(c => classifyRing(c, { y0: 0, ch: h }) === "○")
}, 0, "tight")

function classifyRing(c: Piece, band: { y0: number; ch: number }) {
  const { cw, ch, fill } = c, { runs } = c.rows[ch >> 1]
  if (!between(cw / ch, 0.85, 1.2) || runs.length !== 2 || c.cols[cw >> 1].runs.length !== 2) return null
  const rel = ch / band.ch, thin = Math.min(...runs), thick = Math.max(...runs)
  // 그림자 진 고리(한쪽 획만 두꺼움 — ❍, 글꼴에 따라 ○ 도 이렇게 그려진다)도 가는 쪽 획이 가늘면 도형 ○. 기울기 보정·흐림으로 가는 쪽이
  // 1px 번지면(2 → 3px, 폭 8% 초과) 두꺼운 쪽과의 차(1.5배 이상)로 본다 — 글자 O·o 는 좌우 획이 고르다(농진청 계획 1° 판 ❍ → o)
  if (rel >= 0.62 && (fill <= 0.23 ? thick <= cw * 0.1 : fill <= 0.33 && (thin <= cw * 0.08 || thin * 1.5 <= thick))) return "○"
  if (rel <= 0.58 && fill >= 0.24) return "ㅇ"
  // 라틴 소문자 o — x 높이(띠 0.6~0.8배)로 줄 아래쪽에 앉은 굵은 고리(속초 예산서 "o 기본급", 모델은 숫자 0 으로 읽음). 숫자 0 은 세로로 길고
  // (폭/높이 0.58) 자모 ㅇ 은 띠 가운데(0.41~0.51)에 뜬다
  return between(rel, 0.6, 0.8) && fill >= 0.3 && depth(c, band) >= 0.55 ? "o" : null
}

/**
 * cx 자리 대시 획 길이 / 글줄 띠 높이 — 모델은 같은 붙임표를 "-"·"–"·"—" 로 오락가락 읽는다(KAIST 영재 공고 "-(조건 1)" 이
 * "—(조건 1)", 전화 "042-350" 이 "042–350"). 붙임표는 띠의 0.30~0.55배, 긴 줄표 ― 는 0.85배(부천 예산서). cx 에 가장 가까운 납작한
 * 성분(높이가 띠의 25% 이하, 폭이 높이의 2배 이상)으로 잰다. 글줄 띠를 잴 글자가 없으면 null
 */
export const dashRatio = onLine(({ pieces, band: { ch: bh } }, cx: number) => {
  const dash = nearest(pieces.filter(c => c.ch <= bh * 0.25 && c.cw >= c.ch * 2 && off(c, cx) <= bh * 0.6), cx)
  return dash ? dash.cw / bh : null
})

/**
 * 인식에서 통째로 빠진 줄 머리 도형 ○ — 첫 글자 CTC 자리(firstX)가 상자 높이 0.8배 넘게 뒤에 있고(맨 앞 조각을 아무 글자도 덮지
 * 않음) 맨 왼쪽 잉크 조각이 도형 ○(ringBullet)면 참(금천 예산서 차례 "○ 감사담당관 … 155"). 자모 ㅇ·라틴 o 로 보이는 조각은 첫
 * 글자의 일부일 수 있어 거짓
 */
export const leadingRing = (gray: Uint8Array, w: number, h: number, ink: InkStats, firstX: number): boolean => firstX >= h * 0.8 && ringFirst(gray, w, h, ink)
const ringFirst = onLine(line => {
  const { w, h, label } = line
  const inked = (x0: number, x1: number, y0 = 0, y1 = h) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (label[y * w + x]) return true; return false }
  let x0 = 0
  while (x0 < w && !inked(x0, x0 + 1)) x0++
  if (x0 === w || ringAt(line, x0 + h * 0.25) !== "○") return false
  // 속 빈 네모(□·▣)도 가운데 줄이 두 토막이라 고리로 잡힌다 — 맨 앞 조각의 네 귀퉁이에 잉크가 있으면 네모다(함평 계획 "□ 국내외 여건",
  // 선거 사례집 "▣ 선거별 법정 일자")
  let x1 = x0, y0 = 0, y1 = h
  while (x1 < w && inked(x1, x1 + 1)) x1++
  while (!inked(x0, x1, y0, y0 + 1)) y0++
  while (!inked(x0, x1, y1 - 1, y1)) y1--
  const kx = Math.max(1, Math.round((x1 - x0) * 0.1)), ky = Math.max(1, Math.round((y1 - y0) * 0.1))
  return ![x0, x1 - kx].some(x => [y0, y1 - ky].some(y => inked(x, x + kx, y, y + ky)))
})

/** cx 자리 성분이 큰 속 찬 원(●)인가 — 글줄 띠 높이의 45~105%, 가로세로 0.8~1.25배, 채움 0.65~0.9. 가운뎃점은 크게 그려도 띠의 32% 안팎 */
export const discAt = onLine(({ pieces, band: { ch: bh } }, cx: number) => {
  const c = nearest(pieces.filter(c => off(c, cx) <= bh * 0.4), cx)
  return !!c && between(c.ch / bh, 0.45, 1.05) && between(c.cw / c.ch, 0.8, 1.25) && between(c.fill, 0.65, 0.9)
})

/**
 * 숫자 1 로 읽은 로마 숫자 Ⅰ — 세리프 Ⅰ 은 윗머리·아랫머리가 줄기 양쪽으로 고르게 뻗고, 숫자 1 은 윗머리가 왼쪽(깃)으로만 뻗는다
 * (코퍼스 실측: Ⅰ 좌우 0.8·0.8·1.3·1.3 줄기 폭, 숫자 1 오른쪽 0). cx 자리를 품는 가장 키 큰 성분의 위·아래 20% 줄 잉크 범위를
 * 가운데 줄(40~60%) 줄기와 견준다. 세리프 없는 막대는 가를 수 없어 false
 */
export const serifOne = onLine(({ pieces, charH }, cx: number) => {
  const c = pieces.filter(c => c.x0 - 3 <= cx && c.x1 + 3 >= cx && c.ch >= charH * 0.6).sort((a, b) => b.ch - a.ch)[0]
  if (!c) return false
  const [stem, head, foot] = [[0.4, 0.6], [0, 0.2], [0.8, 1]].map(([a, b]) => extent(c.rows.slice(Math.floor(c.ch * a), Math.ceil(c.ch * b)))), sw = stem.x1 - stem.x0
  return between(sw, 2, c.ch * 0.3) && [head, foot].every(serif => {
    const l = stem.x0 - serif.x0, r = serif.x1 - stem.x1
    return Math.min(l, r) >= sw * 0.4 && Math.abs(l - r) <= Math.max(l, r) * 0.35
  })
})

/**
 * 이어진 별표 수 — CTC 는 같은 글자가 붙어 나오면 하나로 합친다("등록증**" → "등록증*"). cx(별표 글자의 CTC 자리)에 가장 가까운 별표
 * 꼴 조각(글줄 띠 높이 20~50%, 가로세로 0.7~1.4배, 채움 0.25~0.65, 띠 위쪽 절반)에서 좌우로 틈이 조각 폭 이하인 같은 꼴 조각을 센다
 */
export const starRun = onLine(({ pieces, band }, cx: number) => {
  const stars = pieces.filter(c => between(c.ch / band.ch, 0.2, 0.5) && c.cw >= c.ch * 0.7 && c.cw <= c.ch * 1.4 && depth(c, band) <= 0.55 && between(c.fill, 0.25, 0.65)).sort(byLeft)
  let lo = stars.findIndex(c => cx >= c.x0 - c.cw && cx <= c.x1 + c.cw), hi = lo
  if (lo < 0) return 0
  while (lo > 0 && stars[lo].x0 - stars[lo - 1].x1 <= stars[lo].cw) lo--
  while (hi + 1 < stars.length && stars[hi + 1].x0 - stars[hi].x1 <= stars[hi].cw) hi++
  return hi - lo + 1
})

/** 【】 로 볼 기울기 줄 비율 — 코퍼스 실측 [ ] 최대 0.13, 【】 최소 0.19 */
const BRACKET_TAPER = 0.16

/** 【】 로 볼 채움·폭 하한 — 【】 는 속이 찬 렌즈 꼴로 폭이 글자 높이의 0.28~0.44배·기울기 줄 0.24~0.65(코퍼스 실측), 모서리가 둥근
 *  소괄호 ( ) 는 기울기 줄이 있어도 좁고 적다(굵은 압축 글꼴 0.22~0.25배·0.17~0.25 — 방송통신위원회 보도자료·산림청 공고에서 모델이 [ ] 로 읽음) */
const BRACKET_SOLID = 0.4
const BRACKET_WIDE = 0.265
const BRACKET_LENS = 0.35

/** 괄호 모양 판별 — 모를 때 null (인식 결과 [ ] 를 둔다). 곧은 ㄱ·ㄴ 꼴은 「」, 휜 조각(기울기 줄)은 ( ), 넓고 속 빈 꺾인 조각은 〔〕 */
export function bracketShape(f: BracketFeatures, close: boolean): string | null {
  const [near, far] = close ? [f.bottom, f.top] : [f.top, f.bottom], bent = f.taper >= BRACKET_TAPER
  if (near < 0.7 || far > 0.5 && (far < 0.7 || !bent)) return null
  // 거북등 괄호 〔〕 — 끝이 꺾인 가는 줄기라 속이 비고(채움 0.37~0.43) 폭이 높이의 0.35배 안팎으로 넓다. 소괄호는 0.22~0.25배,
  // 【】 는 속이 차 채움 0.65 이상(기록관리 지침 목차 "〔기록물생산자〕" 가 "(…】")
  const pair = far <= 0.5 ? (bent ? "()" : "「」")
    : f.fill < 0.45 && f.cw >= f.ch * 0.3 && f.taper < BRACKET_LENS ? "〔〕"
    : f.fill >= BRACKET_SOLID && (f.cw >= f.ch * BRACKET_WIDE || f.taper >= BRACKET_LENS) ? "【】" : "()"
  return pair[+close]
}

/**
 * 박스 맨 앞 글머리 기호 — 인식 사전에 없거나(◎ ▪) 모델이 작은 점으로 읽거나(● → •·) 통째로 빠뜨리는(□) 공문서 글머리를 잉크 조각 모양으로 가른다.
 * 맨 앞 덩어리(x 가 겹치는 성분 묶음)가 글자 높이 대비 크기·채움·겹침으로:
 *   ◎ 이중 원 — 성분 둘 이상이 안팎으로 겹치고 속이 빈 둥근 조각 (함평 계획 21개가 "O")
 *   ● 큰 속 찬 원 — 채움 0.65~0.88(원 π/4≈0.79), 글자 높이 0.45배 이상 (교육청 안내문 17개가 "•"·누락)
 *   ▪ 작은 속 찬 네모 — 채움 0.9 이상, 글자 높이 0.28~0.6배 (가운뎃점 "·" 은 0.21배 안팎), 그보다 크면(1.0배까지) ■
 *     (서식 머리 "■ 국토의 계획 및 이용에 관한 법률 시행규칙 [별지 …]" — 모델은 빠뜨림)
 *   □ 속 빈 정사각 — 위·아래 띠가 폭 80% 넘게 차고 가운데 줄이 양끝 두 획뿐, 글자 높이 0.6~0.92배 (제목 앞 도형 네모는 글자 높이만큼 커 0.98배,
 *     한글 첫소리 ㅁ 은 인식된 글자라 covers 로 걸러진다)
 *   ❐·❏ 그림자 진 네모 — 오른쪽과 위(❐)·아래(❏) 변이 맞은편보다 1.8배 넘게 두꺼운 네모 (농진청 계획 "❐ 글로벌 경쟁 …", 모델은 자모 ㅁ 으로 읽는다)
 *   ‣ 오른쪽 삼각 — 줄마다 한 토막이 왼끝에서 시작하고 가운데 줄이 가장 긴 글자 높이 0.3~0.7배 조각 (서울기록원 지침 "‣ 기록관리기준표 …",
 *     모델은 → 로 읽는다. 화살표 → 는 머리 쪽 줄이 왼끝에서 시작하지 않는다)
 *   ▣ 속 찬 네모를 품은 네모 — 바깥 네모 테두리 + 가운데 속 찬 정사각, 글자 높이 0.6~0.92배 (선거 사례집 "▣ 선거별 법정 일자")
 *   ◆·◇·◈ 마름모 — 줄마다 잉크 외곽 폭이 가운데에서 위아래로 고르게 준다, 글자 높이 0.5~1.0배. 속이 차면 ◆, 비면 ◇, 안에 마름모를 품으면 ◈
 *     (전략목표 머리 "◈ 전략목표 Ⅰ", 모델은 √ 로 읽거나 빠뜨림)
 * 속 빈 원(○·ㅇ·❍)은 픽셀로 못 가르니 건드리지 않는다. squareMax 는 □ 크기 상한(글자 높이 배) — 박스 안 맨 앞은 0.92(글자 높이만큼 큰
 * 네모는 그림으로 그린 도형이기 쉽다, eval-perf-2024), 박스 바깥으로 떨어진 줄 머리는 따로 정한다. firstX 는 첫 인식 글자의 CTC 자리(박스 로컬) —
 * 덩어리가 그 앞에서 끝나면 인식에서 빠진 것, 그 글자 자리에 걸치면 그 글자가 이 기호를 잘못 읽은 것이다
 */
export const leadingBullet = onLine(({ pieces, charH, join }, firstX: number, squareMax: number = 0.92) => {
  const cand = pieces.filter(c => c.ch >= charH * 0.15).sort(byLeft), first = cand[0]
  if (!first) return null
  const cl = cand.filter(c => c.x0 < first.x1 && c.x1 > first.x0), box = join(cl), { cw, ch } = box, rel = ch / charH, one = cl.length === 1
  // 덩어리 뒤에 틈이 있어야 글머리다 (글자 획이 아님). 기호 하나만 든 상자(목차 열의 ◎)는 뒤가 비어 있다
  const next = cand.find(c => c.x0 >= box.x1), squarish = between(cw / ch, 0.8, 1.25), pointer = one && cw >= ch * 0.55 && cw <= ch * 1.1 && ch >= charH * 0.3 && ch <= charH * 0.7
  if (next && next.x0 - box.x1 < ch * 0.3 || !squarish && !pointer) return null
  const { rows, fill, rims: { top, bottom } } = box, covers = firstX <= box.x1 + ch * 0.3, most = peak(rows), mid = rows[ch >> 1]
  if (pointer && rows.every(s => s.runs.length === 1 && s.lo - box.x0 <= Math.max(1, cw * 0.15)) && Math.abs(rows.findIndex(s => s.n === most) - ch / 2) <= ch * 0.2
    && Math.max(rows[0].n, rows[ch - 1].n) <= cw * 0.45 && most >= cw * 0.85) return { mark: "‣", covers }
  if (!squarish) return null
  const framed = Math.min(top, bottom) >= 0.8, hollow = one && mid.runs.length === 2 && framed
  // 안쪽 조각 — 가운데 놓인 둥근(또는 정사각) 것이어야 한다 (원문자 ①② 는 안쪽이 숫자라 좁다)
  const centered = (b: Piece, a: Piece) => between(b.cw / b.ch, 0.75, 1.33) && Math.abs(b.x0 + b.x1 - a.x0 - a.x1) <= a.cw * 0.2 && Math.abs(b.y0 + b.y1 - a.y0 - a.y1) <= a.ch * 0.2
  const nested = cl.some(a => cl.some(b => within(b, a) && centered(b, a))), core = cl.length === 2 && cl.find(b => cl.some(a => within(b, a)))
  // 그림자 진 네모의 획 두께 — 가운데 가로줄·세로줄에서 바깥 끝부터 이어진 잉크 길이. 자모 ㅁ·□ 는 네 변 두께가 고르다
  // 바깥 끝 2px 안 빈 칸은 건너뛴다 — 기울기 보정 뒤 남은 0.1° 안팎 기울기로 가운데 줄의 외곽 끝 픽셀이 비어 두께가 0 으로 재졌다(농진청 계획 1° 판 ❐ → □)
  const ends = (s: Slice, from: number, to: number) => [s.lo - from <= 2 ? s.runs[0] : 0, to - 1 - s.hi <= 2 ? s.runs[s.runs.length - 1] : 0]
  // 비율만 보면 가는 획(1px·2px)에서 갈린다 — 그림자 쪽이 실제로 몇 px 더 두꺼워야 한다(web044 "□ (경과)" 아랫변 2px·윗변 1px)
  const thin = ([a, b]: number[]) => a > 0 && b >= a * 1.8 && b - a >= Math.max(3, ch * 0.08)
  const shaded = hollow && thin(ends(mid, box.x0, box.x1)) ? ends(box.cols[cw >> 1], box.y0, box.y1) : [0, 0]
  const shadow = thin([shaded[1], shaded[0]]) ? "❐" : thin(shaded) ? "❏" : null
  const diamond = between(rel, 0.5, 1) && rows.filter((s, i) => Math.abs(s.hi - s.lo + 1 - cw * (1 - Math.abs(i + 0.5 - ch / 2) / (ch / 2))) <= Math.max(2, cw * 0.15)).length >= ch * 0.85
  const boxy = between(rel, 0.6, 0.92)
  const mark = diamond && core ? "◈" : diamond && one ? (fill >= 0.4 ? "◆" : "◇")
    : shadow && boxy ? shadow
    : hollow && fill < 0.5 && between(rel, 0.6, squareMax) ? "□"
    : core && boxy && framed && centered(core, box) && core.fill >= 0.85 ? "▣"
    : nested && fill < 0.45 && rel >= 0.6 ? "◎"
    : one && fill >= 0.9 && between(rel, 0.28, 1) ? (rel <= 0.6 ? "▪" : "■")
    : one && between(fill, 0.65, 0.88) && between(rel, 0.5, 0.8) ? "●" : null
  return mark && { mark, covers }
})
