/**
 * 한컴 선 종류(표 칸·쪽·문단 테두리, 도형 선, 밑줄·취소선) → SVG 선.
 *
 * 한컴 PDF 는 점선을 짧은 선분으로, 여러 줄 선을 가는 선 여럿으로 긋는다. 짝 문서 624건의 그 선분을 잰 값(W = 선 굵기, u = 1.417·W):
 *  - DASH 켬 1u·끔 1.5u(칸 테두리 0.12mm 8,144줄 켬 0.48·끔 0.72pt, 0.7mm 켬 2.88·끔 4.32pt), DOT 켬 5u·끔 3u(0.12mm 2.40·1.44pt),
 *    LONG_DASH 켬 10u·끔 3u, DASH_DOT·DASH_DOT_DOT 켬 10u 뒤 점(1u) 하나·둘, 사이는 모두 3u(rhwp issue10202 qr-patterns, 코리아 보도자료 156782334).
 *    이름과 달리 DASH 가 점처럼 짧고 DOT 이 길다. 종전엔 거꾸로 그렸다
 *  - CIRCLE 은 지름 W 의 점을 2W 마다(rhwp english 표 0.5mm, licbyl 18014629). 단 구분선은 지름 1.52W 를 3.64W 마다(rhwp shortcut 0.5mm: 2.16·5.16pt)
 *  - DOUBLE_SLIM 은 가는 선·틈·가는 선이 1:2:1(0.5mm 22,228줄 ±0.54pt 에 0.36pt 선 둘, 0.7mm ±0.72pt 에 0.48pt),
 *    SLIM_THICK 은 1:1:2, THICK_SLIM 은 2:1:1(1.0mm ∓0.90pt 에 0.72·1.44pt), SLIM_THICK_SLIM 은 2:2:5:2:2(rhwp 대각선샘플 5mm)
 */

import { nameTable } from "../shared/name-table.js"

const pt = (u: number): string => String(Math.round(u) / 100)
const n2 = (v: number): string => String(Math.round(v * 100) / 100)

/** 점선 한 벌(켬·끔을 u 로). 여기 없는 종류는 점선이 아니다 */
const DASH = nameTable<number[]>({ DASH: [1, 1.5], DOT: [5, 3], LONG_DASH: [10, 3], DASH_DOT: [10, 3, 1, 3], DASH_DOT_DOT: [10, 3, 1, 3, 1, 3] })

/** 점선 속성(선 굵기 w, 켬·끔의 단위 u, CIRCLE 점 간격 step. 모두 pt). 점선이 아니면 "". 기본값은 테두리의 것이고 도형은 shape-draw.ts 가 준다 */
export function dashAttrs(type: string, w: number, u = 1.417 * w, step = 2 * w): string {
  if (type === "CIRCLE") return ` stroke-linecap="round" stroke-dasharray="0,${n2(Math.max(step, 0.1))}"`
  const d = DASH[type]
  return d ? ` stroke-dasharray="${d.map(v => n2(Math.max(v * u, 0.1))).join(",")}"` : ""
}

/** 여러 줄 선의 줄마다 [가운데에서 떨어진 거리, 굵기](W 에 대한 비율). 가로선은 위, 세로선은 왼쪽이 − */
const STRANDS = nameTable<Array<[number, number]>>({
  DOUBLE_SLIM: [[-0.375, 0.25], [0.375, 0.25]],
  SLIM_THICK: [[-0.375, 0.25], [0.25, 0.5]],
  THICK_SLIM: [[-0.25, 0.5], [0.375, 0.25]],
  SLIM_THICK_SLIM: [[-0.423, 0.154], [0, 0.384], [0.423, 0.154]],
})
export const strandsOf = (type: string): Array<[number, number]> | undefined => STRANDS[type]

/** 물결선: 굵기 w 인 톱니(높이 h·반 주기 half pt, 꼭대기마다 짧은 평평한 자리) */
function wavePath(x1: number, y1: number, x2: number, y2: number, h: number, half: number): string {
  const len = Math.hypot(x2 - x1, y2 - y1)
  if (!(len > 0) || !(half > 0)) return ""
  const ux = (x2 - x1) / len, uy = (y2 - y1) / len, at = (s: number, d: number): string => `${n2(x1 + ux * s - uy * d)} ${n2(y1 + uy * s + ux * d)}`
  // 긴 선이 점 수만큼 커지지 않게 톱니 수를 막는다(넘으면 톱니를 넓힌다)
  const n = Math.min(4000, Math.ceil(len / half)), step = len / n
  let d = `M${at(0, -h / 2)}`
  for (let k = 0; k < n; k++) d += `L${at((k + 0.91) * step, k % 2 ? -h / 2 : h / 2)}L${at((k + 1) * step, k % 2 ? -h / 2 : h / 2)}`
  return d
}

/** dotStep: CIRCLE 점 간격(pt), 기본 2W */
export interface LineStyle { type: string; widthPt: number; color: string; dotStep?: number }

/**
 * 선 하나(HWPUNIT 좌표) → `<line>`·`<path>` 들. color 는 이미 이스케이프된 글.
 * ends 는 시작·끝을 선 방향 바깥으로 늘이는 길이(pt, 음수면 줄인다). 여러 줄 선은 줄마다
 */
export function lineSvg(x1: number, y1: number, x2: number, y2: number, e: LineStyle, ends?: [number[], number[]]): string {
  const w = e.widthPt, len = Math.hypot(x2 - x1, y2 - y1) || 1, ux = (x2 - x1) / len, uy = (y2 - y1) / len
  const one = (k: number, dx: number, dy: number, sw: number, extra = ""): string => {
    const s = (ends?.[0][k] ?? 0) * 100, t = (ends?.[1][k] ?? 0) * 100
    if (len + s + t <= 0) return ""
    return `<line x1="${pt(x1 - ux * s + dx * 100)}" y1="${pt(y1 - uy * s + dy * 100)}" x2="${pt(x2 + ux * t + dx * 100)}" y2="${pt(y2 + uy * t + dy * 100)}" stroke="${e.color}" stroke-width="${sw.toFixed(2)}"${extra}/>`
  }
  const strands = STRANDS[e.type]
  if (strands) {
    // 줄마다 선에 수직으로 떨어진다: 가로선은 아래, 세로선은 오른쪽이 +. 비스듬한 선은 진행 방향의 오른손 쪽(대각선샘플: "\\" 의 첫 줄이 위 오른쪽)
    const nx = x1 === x2 ? 1 : (y1 - y2) / len, ny = x1 === x2 ? 0 : (x2 - x1) / len
    return strands.map(([off, s], k) => one(k, nx * off * w, ny * off * w, Math.max(s * w, 0.12))).join("")
  }
  if (e.type === "WAVE" || e.type === "DOUBLE_WAVE" || e.type === "DOUBLEWAVE") {
    const X1 = x1 / 100, Y1 = y1 / 100, X2 = x2 / 100, Y2 = y2 / 100
    const one2 = (h: number, half: number, sw: number, off: number): string => `<path d="${wavePath(X1, Y1 + off, X2, Y2 + off, h, half)}" fill="none" stroke="${e.color}" stroke-width="${sw.toFixed(2)}"/>`
    return e.type === "WAVE" ? one2(w * 2.7, w * 3, w * 0.82, 0) : one2(w * 2.7, w * 3, w * 0.6, -w * 0.9) + one2(w * 2.7, w * 3, w * 0.6, w * 0.9)
  }
  return one(0, 0, 0, w, dashAttrs(e.type, w, undefined, e.dotStep))
}

/** 구간 [시작, 끝]과 그 선을 가진 칸의 옆 변(시작 쪽·끝 쪽) 굵기의 절반(pt) */
type Span = [from: number, to: number, reachFrom: number, reachTo: number]
interface Run { h: boolean; at: number; e: LineStyle; spans: Span[] }

/**
 * 겹치거나 맞닿은 구간을 합친다. 칸 경계의 반올림 차(1 HWPUNIT)까지는 맞닿은 것으로 본다.
 * 위아래 칸이 같은 선을 주는 경계의 왼 끝은 먼저 넣은 위 칸의 변을, 오른 끝은 두 칸 가운데 굵은 변을 따른다(짝 88·84자리 가운데 87·79)
 */
function mergeSpans(spans: Span[]): Span[] {
  const out: Span[] = []
  for (const [a, b, ra, rb] of [...spans].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1]
    if (!last || a > last[1] + 1) { out.push([a, b, ra, rb]); continue }
    if (b >= last[1] - 1) { last[3] = b > last[1] + 1 ? rb : Math.max(last[3], rb); last[1] = Math.max(last[1], b) }
  }
  return out
}
/** a 에서 b 가 덮은 곳을 뺀 나머지(둘 다 mergeSpans 를 거친 구간) */
function cutSpans(a: Span[], b: Span[]): Span[] {
  const out: Span[] = []
  let k = 0
  for (const [p, q, rp, rq] of a) {
    let x = p, rx = rp
    while (k < b.length && b[k][1] <= p) k++
    for (let j = k; j < b.length && b[j][0] < q; j++) {
      if (b[j][0] > x + 1) out.push([x, b[j][0], rx, 0])
      if (b[j][1] > x) { x = b[j][1]; rx = 0 }
    }
    if (q > x + 1) out.push([x, q, rx, rq])
  }
  return out
}

/**
 * 표·쪽의 가로·세로 테두리 선들. 자리와 모양이 같은 이어진 선은 한 줄로 합치고 만나는 자리를 한컴 PDF 처럼 맞춘다(짝 문서 실측):
 *  - 두 이웃 칸이 다른 선을 주면 둘 다 긋는다. 위·왼 칸의 선이 먼저, 아래·오른 칸의 선이 그 위(over)
 *  - 가로 실선은 제 칸 옆 변 굵기의 절반(reach)만큼 더 나가고, 세로 실선은 가로선 가운데에서 끝난다(짝 979자리). 옆 변에 선이
 *    없어도(NONE) 그 변에 적힌 굵기만큼이다(rhwp 113424 5쪽 1.5mm: 2.1pt. 굵은 NONE 변을 쓰는 40문서에서 같음)
 *  - 여러 줄 선에 닿는 실선은 그 가장자리에서 멈춘다(rhwp hwpx-h-03 3·4쪽 등 540자리)
 *  - 여러 줄 선은 지나가는 선의 가장자리에서 멈추고, 모서리에서는 상대 선의 바깥 가장자리까지 나간다. 여러 줄끼리 만나는 모서리는
 *    바깥 줄은 바깥 줄끼리, 안쪽 줄은 안쪽 줄끼리 닿는다(rhwp kaf_appendix 2쪽, licbyl 17597043)
 */
export class EdgeLines {
  /** 방향·자리 → 모양 → [먼저 긋는 구간, 위에 긋는 구간] */
  private readonly places = new Map<string, Map<string, { h: boolean; at: number; e: LineStyle; laps: [Span[], Span[]] }>>()

  /** 왼쪽·위에서 오른쪽·아래로 가는 선 하나. reach 는 시작·끝에서 더 나갈 길이(pt) */
  add(x1: number, y1: number, x2: number, y2: number, e: LineStyle, over = false, reach: [number, number] = [0, 0]): void {
    const h = y1 === y2, at = h ? y1 : x1, a = h ? x1 : y1, b = h ? x2 : y2
    if (!(b > a)) return
    const place = `${h ? "h" : "v"}${Math.round(at)}`, look = `${e.type}|${e.widthPt.toFixed(2)}|${e.color}`
    let looks = this.places.get(place)
    if (!looks) this.places.set(place, looks = new Map())
    let r = looks.get(look)
    if (!r) looks.set(look, r = { h, at, e, laps: [[], []] })
    r.laps[over ? 1 : 0].push([a, b, ...reach])
  }

  /** 여러 줄 선, 세로 실선, 가로 실선 차례(한컴 PDF 의 그리는 차례) */
  *lines(): Generator<string> {
    const runs: Run[] = [], places = new Map<string, Run[]>()
    for (const [place, looks] of this.places) {
      const under: Run[] = [], upper: Run[] = []
      for (const { h, at, e, laps } of looks.values()) {
        const lo = mergeSpans(looks.size === 1 ? [...laps[0], ...laps[1]] : laps[0]), hi = looks.size === 1 ? [] : cutSpans(mergeSpans(laps[1]), lo)
        if (lo.length) under.push({ h, at, e, spans: lo })
        if (hi.length) upper.push({ h, at, e, spans: hi })
      }
      places.set(place, [...under, ...upper])
      for (const r of under) runs.push(r)
      for (const r of upper) runs.push(r)
    }
    const rank = (r: Run): number => (STRANDS[r.e.type] ? 0 : 2) + (r.h ? 1 : 0)
    runs.sort((p, q) => rank(p) - rank(q) || Math.round(p.at) - Math.round(q.at))
    for (const r of runs) for (const [a, b, ra, rb] of r.spans) {
      const ends: [number[], number[]] = [endReach(r, a, -1, places, ra), endReach(r, b, 1, places, rb)]
      yield r.h ? lineSvg(a, r.at, b, r.at, r.e, ends) : lineSvg(r.at, a, r.at, b, r.e, ends)
    }
  }
}

/** (at, p) 에 닿는 h 방향 선 가운데 가장 굵은 것, 그리고 그 선들이 p 의 앞(lo)·뒤(hi)로 이어지는지 */
function meeting(places: Map<string, Run[]>, h: boolean, at: number, p: number): { e: LineStyle; lo: boolean; hi: boolean } | undefined {
  let e: LineStyle | undefined, lo = false, hi = false
  for (let d = -1; d <= 1; d++) for (const r of places.get(`${h ? "h" : "v"}${Math.round(at) + d}`) ?? []) {
    let i = 0, j = r.spans.length
    while (i < j) { const m = (i + j) >> 1; if (r.spans[m][1] < p - 1.5) i = m + 1; else j = m }
    const s = r.spans[i]
    if (!s || s[0] > p + 1.5) continue
    if (s[0] < p - 1.5) lo = true
    if (s[1] > p + 1.5) hi = true
    if (!e || r.e.widthPt > e.widthPt) e = r.e
  }
  return e && { e, lo, hi }
}

/** 선 r 의 끝 p 를 바깥으로(dir −1 = 시작 쪽, 1 = 끝 쪽) 늘이는 길이(pt), 줄마다 */
function endReach(r: Run, p: number, dir: -1 | 1, places: Map<string, Run[]>, reach: number): number[] {
  const mine = STRANDS[r.e.type], n = mine?.length ?? 1, all = (v: number): number[] => new Array(n).fill(v)
  const m = meeting(places, !r.h, p, r.at)
  if (!m) return all(reach)
  const w = m.e.widthPt, other = STRANDS[m.e.type]
  if (!mine) return all(other ? -w / 2 : reach)
  if (m.lo === m.hi) return all(-w / 2)
  if (!other) return all(w / 2)
  // 상대 선의 줄마다 바깥 가장자리, 바깥 줄부터. 이 선은 상자 안쪽(상대 선이 이어지는 쪽)에서 먼 줄이 바깥이다
  const far = other.map(([off, s]) => dir * off + s / 2).sort((a, b) => b - a)
  return mine.map((_, k) => w * far[Math.round((m.hi ? k : n - 1 - k) * (far.length - 1) / (n - 1))])
}
