/**
 * 한컴 선 종류(표 칸·쪽·문단 테두리, 도형 선, 밑줄·취소선) → SVG 선.
 *
 * 한컴 PDF 는 점선을 짧은 선분으로, 여러 줄 선을 가는 선 여럿으로 긋는다. 짝 문서 624건의 그 선분을 잰 값(W = 선 굵기, u = 1.417·W):
 *  - DASH 켬 1u·끔 1.5u(칸 테두리 0.12mm 8,144줄 켬 0.48·끔 0.72pt, 0.7mm 켬 2.88·끔 4.32pt), DOT 켬 5u·끔 3u(0.12mm 2.40·1.44pt),
 *    LONG_DASH 켬 10u·끔 3u, DASH_DOT·DASH_DOT_DOT 켬 10u 뒤 점(1u) 하나·둘, 사이는 모두 3u(rhwp issue10202 qr-patterns, 코리아 보도자료 156782334).
 *    이름과 달리 DASH 가 점처럼 짧고 DOT 이 길다. 종전엔 거꾸로 그렸다
 *  - CIRCLE 은 지름 W 의 점을 2W 마다(rhwp english 표 0.5mm, licbyl 18014629)
 *  - DOUBLE_SLIM 은 가는 선·틈·가는 선이 1:2:1(0.5mm 22,228줄 ±0.54pt 에 0.36pt 선 둘, 0.7mm ±0.72pt 에 0.48pt),
 *    SLIM_THICK 은 1:1:2, THICK_SLIM 은 2:1:1(1.0mm ∓0.90pt 에 0.72·1.44pt), SLIM_THICK_SLIM 은 2:2:5:2:2(rhwp 대각선샘플 5mm)
 */

const pt = (u: number): string => String(Math.round(u) / 100)
const n2 = (v: number): string => String(Math.round(v * 100) / 100)

/** 점선 한 벌(켬·끔을 u 로). 여기 없는 종류는 점선이 아니다 */
const DASH: Record<string, number[]> = { DASH: [1, 1.5], DOT: [5, 3], LONG_DASH: [10, 3], DASH_DOT: [10, 3, 1, 3], DASH_DOT_DOT: [10, 3, 1, 3, 1, 3] }

/** 점선 속성(선 굵기 w pt). 점선이 아니면 "" */
export function dashAttrs(type: string, w: number): string {
  if (type === "CIRCLE") return ` stroke-linecap="round" stroke-dasharray="0,${n2(Math.max(w, 0.05) * 2)}"`
  const d = DASH[type]
  return d ? ` stroke-dasharray="${d.map(v => n2(Math.max(v * 1.417 * w, 0.1))).join(",")}"` : ""
}

/** 여러 줄 선의 줄마다 [가운데에서 떨어진 거리, 굵기](W 에 대한 비율). 가로선은 위, 세로선은 왼쪽이 − */
const STRANDS: Record<string, Array<[number, number]>> = {
  DOUBLE_SLIM: [[-0.375, 0.25], [0.375, 0.25]],
  SLIM_THICK: [[-0.375, 0.25], [0.25, 0.5]],
  THICK_SLIM: [[-0.25, 0.5], [0.375, 0.25]],
  SLIM_THICK_SLIM: [[-0.423, 0.154], [0, 0.384], [0.423, 0.154]],
}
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

export interface LineStyle { type: string; widthPt: number; color: string }

/** 선 하나(HWPUNIT 좌표) → `<line>`·`<path>` 들. color 는 이미 이스케이프된 글 */
export function lineSvg(x1: number, y1: number, x2: number, y2: number, e: LineStyle): string {
  const w = e.widthPt, one = (dx: number, dy: number, sw: number, extra = ""): string =>
    `<line x1="${pt(x1 + dx * 100)}" y1="${pt(y1 + dy * 100)}" x2="${pt(x2 + dx * 100)}" y2="${pt(y2 + dy * 100)}" stroke="${e.color}" stroke-width="${sw.toFixed(2)}"${extra}/>`
  const strands = STRANDS[e.type]
  if (strands) {
    // 줄마다 선에 수직으로 떨어진다: 가로선은 아래, 세로선은 오른쪽이 +. 비스듬한 선은 진행 방향의 오른손 쪽(대각선샘플: "\\" 의 첫 줄이 위 오른쪽)
    const len = Math.hypot(x2 - x1, y2 - y1) || 1, nx = x1 === x2 ? 1 : (y1 - y2) / len, ny = x1 === x2 ? 0 : (x2 - x1) / len
    return strands.map(([off, s]) => one(nx * off * w, ny * off * w, Math.max(s * w, 0.12))).join("")
  }
  if (e.type === "WAVE" || e.type === "DOUBLE_WAVE" || e.type === "DOUBLEWAVE") {
    const X1 = x1 / 100, Y1 = y1 / 100, X2 = x2 / 100, Y2 = y2 / 100
    const one2 = (h: number, half: number, sw: number, off: number): string => `<path d="${wavePath(X1, Y1 + off, X2, Y2 + off, h, half)}" fill="none" stroke="${e.color}" stroke-width="${sw.toFixed(2)}"/>`
    return e.type === "WAVE" ? one2(w * 2.7, w * 3, w * 0.82, 0) : one2(w * 2.7, w * 3, w * 0.6, -w * 0.9) + one2(w * 2.7, w * 3, w * 0.6, w * 0.9)
  }
  return one(0, 0, w, dashAttrs(e.type, w))
}

/** 가로·세로 테두리 선들을 모아, 자리와 모양이 같은 이어진·겹친 선을 한 줄로 낸다 */
export class EdgeLines {
  private readonly runs = new Map<string, { horizontal: boolean; at: number; e: LineStyle; spans: Array<[number, number]> }>()

  add(x1: number, y1: number, x2: number, y2: number, e: LineStyle): void {
    const horizontal = y1 === y2, at = horizontal ? y1 : x1, a = horizontal ? Math.min(x1, x2) : Math.min(y1, y2), b = horizontal ? Math.max(x1, x2) : Math.max(y1, y2)
    const key = `${horizontal ? "h" : "v"}${Math.round(at)}|${e.type}|${e.widthPt.toFixed(2)}|${e.color}`
    const r = this.runs.get(key)
    if (r) r.spans.push([a, b])
    else this.runs.set(key, { horizontal, at, e, spans: [[a, b]] })
  }

  /** 처음 나온 차례대로 */
  *lines(): Generator<string> {
    for (const { horizontal, at, e, spans } of this.runs.values()) {
      spans.sort((p, q) => p[0] - q[0])
      let [a, b] = spans[0]
      const out = (): string => horizontal ? lineSvg(a, at, b, at, e) : lineSvg(at, a, at, b, e)
      // 칸 경계의 반올림 차(1 HWPUNIT)까지는 이어진 선으로 본다
      for (const [p, q] of spans.slice(1)) {
        if (p <= b + 1) { if (q > b) b = q; continue }
        yield out()
        a = p; b = q
      }
      yield out()
    }
  }
}
