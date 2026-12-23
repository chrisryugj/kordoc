/**
 * 수식의 큰 기호를 그리는 길: 늘어나는 괄호, 근호, 적분·합 계열, 글자 장식, 화살표.
 * 글꼴마다 모양과 크기가 달라 글자로는 상자에 맞출 수 없어 모양을 여기서 새로 그렸다. 잉크가 놓이는 자리와 크기만 한컴 PDF 에서 쟀다.
 */

import { nameTable } from "../shared/name-table.js"
import type { EqShape } from "./equation-box.js"

/** 길 하나: t 가 있으면 그 굵기(HWPUNIT)로 긋고 없으면 채운다 */
export interface EqInk { d: string; t?: number }

/** 가는 선 굵기(em): 한컴 PDF 의 분수 줄·윗줄·근호 줄 */
export const THIN = 0.04

const pt = (u: number): string => String(Math.round(u) / 100)
/** 0~1 로 적은 길을 (x, y) 에서 폭 w·높이 h 로 옮긴다. 음수 크기는 뒤집는다 */
const fit = (d: string, x: number, y: number, w: number, h: number): string =>
  d.replace(/(-?[\d.]+) (-?[\d.]+)/g, (_m, a: string, b: string) => `${pt(x + Number(a) * w)} ${pt(y + Number(b) * h)}`)

const RING = "M0.5 0C0.776 0 1 0.224 1 0.5C1 0.776 0.776 1 0.5 1C0.224 1 0 0.776 0 0.5C0 0.224 0.224 0 0.5 0Z"
const CUP = "M0 0L0 0.6C0 0.86 0.22 1 0.5 1C0.78 1 1 0.86 1 0.6L1 0", CAP = "M0 1L0 0.4C0 0.14 0.22 0 0.5 0C0.78 0 1 0.14 1 0.4L1 1"
const SQUARE_CUP = "M0 0L0 1L1 1L1 0", SQUARE_CAP = "M0 1L0 0L1 0L1 1"

/** 왼쪽 괄호를 긋는 길: r 은 휜 끝의 높이(전체를 1 로). 오른쪽 괄호는 좌우로 뒤집는다 */
function leftStroke(name: string, r: number): string {
  const n = (v: number): string => v.toFixed(4)
  switch (name) {
    case "(": return `M1 0C0.45 ${n(0.15 * r)} 0 ${n(0.5 * r)} 0 ${n(r)}L0 ${n(1 - r)}C0 ${n(1 - 0.5 * r)} 0.45 ${n(1 - 0.15 * r)} 1 1`
    case "{": return `M1 0C0.7 0 0.5 ${n(0.3 * r)} 0.5 ${n(r)}L0.5 ${n(0.5 - r)}C0.5 ${n(0.5 - 0.3 * r)} 0.3 0.5 0 0.5C0.3 0.5 0.5 ${n(0.5 + 0.3 * r)} 0.5 ${n(0.5 + r)}L0.5 ${n(1 - r)}C0.5 ${n(1 - 0.3 * r)} 0.7 1 1 1`
    case "⌈": return "M1 0L0 0L0 1"
    case "⌊": return "M0 0L0 1L1 1"
    case "⟨": return "M1 0L0 0.5L1 1"
    case "|": return "M0.5 0L0.5 1"
    case "‖": return "M0 0L0 1M1 0L1 1"
    default: return "M1 0L0 0L0 1L1 1"
  }
}
const MIRROR = nameTable<string>({ ")": "(", "]": "[", "}": "{", "⌉": "⌈", "⌋": "⌊", "⟩": "⟨" })
/**
 * 괄호 잉크의 [왼쪽 끝, 오른쪽 끝, 선 굵기](em, 칸 왼쪽에서). 차례로 낮은 것과 높은 것, 셋째 값은 높은 쪽으로 넘어가는 높이,
 * 넷째·다섯째는 높은 것이 식의 위와 아래 끝에서 비는 길이다(한글은 높은 괄호를 조각을 쌓아 그려 끝에 닿지 않는다. 세로줄은 조금 아래로 내려온다)
 */
type BracketInk = [[number, number, number], [number, number, number], number, number, number]
const SQUARE_L: BracketInk = [[0.247, 0.383, 0.04], [0.219, 0.439, 0.06], 1.5, 0.077, 0.041], SQUARE_R: BracketInk = [[0.143, 0.283, 0.04], [0.06, 0.28, 0.06], 1.5, 0.077, 0.041]
const BRACKET_INK = nameTable<BracketInk>({
  "(": [[0.1, 0.337, 0], [0.036, 0.42, 0.048], 3, 0.2, 0.19], ")": [[0.051, 0.288, 0], [-0.036, 0.356, 0.048], 3, 0.2, 0.19],
  "{": [[0.111, 0.439, 0.056], [0.013, 0.447, 0.046], 3, 0.22, 0.21], "}": [[0.112, 0.44, 0.056], [0.013, 0.44, 0.046], 3, 0.22, 0.21],
  "[": SQUARE_L, "⌈": SQUARE_L, "⌊": SQUARE_L, "]": SQUARE_R, "⌉": SQUARE_R, "⌋": SQUARE_R,
  "⟨": [[0.14, 0.38, THIN], [0.14, 0.38, THIN], 0, 0, 0], "⟩": [[0.12, 0.36, THIN], [0.12, 0.36, THIN], 0, 0, 0],
  "|": [[0.219, 0.279, 0.06], [0.219, 0.279, 0.06], 0, 0.025, -0.025], "‖": [[0.17, 0.33, THIN], [0.17, 0.33, THIN], 0, 0.025, -0.025],
})
/** 옛 판은 높은 괄호도 보통 글자를 세로로만 늘여 찍는다(한컴 PDF 의 분수 괄호): 소괄호의 잉크와, 식의 아래 끝에서 비는 비율 */
const OLD_PAREN = nameTable<[number, number, number]>({ "(": [0.067, 0.378, 0], ")": [0, 0.31, 0] }), OLD_SHORT = 0.13
/** 늘여 그릴 수 있는 괄호인가: 아니면 부르는 쪽이 글자로 둔다 */
export const isBracket = (c: string): boolean => c in BRACKET_INK

function bracket(name: string, { x, y: y0, h: full, u, old }: EqShape): EqInk {
  const [low, high, from, top, bottom] = BRACKET_INK[name], tall = full > from * u, [a, b, thick] = (old && OLD_PAREN[name]) || (tall ? high : low)
  const y = y0 + (tall && !old ? top * u : 0), h = full - (old ? OLD_SHORT * full : tall ? (top + bottom) * u : 0)
  const left = MIRROR[name] ?? name, x0 = x + (left === name ? a : b) * u, ink = (left === name ? b - a : a - b) * u
  // 낮은 소괄호는 가운데로 갈수록 굵은 초승달
  if (!thick) return { d: fit("M1 0C0.42 0.16 0 0.31 0 0.5C0 0.69 0.42 0.84 1 1L1 0.985C0.62 0.82 0.25 0.68 0.25 0.5C0.25 0.32 0.62 0.18 1 0.015Z", x0, y, ink, h) }
  const t = thick * u, side = left === "|" ? 0 : t / 2 * Math.sign(ink)
  return { d: fit(leftStroke(left, Math.min(left === "(" ? 0.5 : 0.12, (left === "(" ? 0.8 : 0.25) * u / Math.max(h, 1))), x0 + side, y + t / 2, ink - 2 * side, h - t), t }
}

/** 채우는 적분 기호: 위아래 갈고리 끝에 점이 있고 가운데로 갈수록 굵다 */
const INTEGRAL = "M0.8 0C0.6 0 0.53 0.17 0.45 0.5C0.38 0.81 0.33 0.978 0.2 0.978C0.17 0.978 0.15 0.973 0.14 0.965C0.17 0.95 0.16 0.91 0.09 0.908C0.02 0.908 0 0.935 0 0.95C0 0.98 0.08 1 0.2 1C0.4 1 0.47 0.83 0.55 0.5C0.62 0.19 0.67 0.022 0.8 0.022C0.83 0.022 0.85 0.027 0.86 0.035C0.83 0.05 0.84 0.09 0.91 0.092C0.98 0.092 1 0.065 1 0.05C1 0.02 0.92 0 0.8 0Z"
const PRODUCT = "M0 0L1 0L1 0.045L0 0.045ZM0.14 0L0.25 0L0.25 1L0.14 1ZM0.75 0L0.86 0L0.86 1L0.75 1ZM0.02 0.96L0.37 0.96L0.37 1L0.02 1ZM0.63 0.96L0.98 0.96L0.98 1L0.63 1Z"
/** 채우는 합 계열 */
const SUM_FILL = nameTable<string>({
  "∑": "M0 0L0.93 0L0.98 0.23L0.94 0.23C0.9 0.1 0.83 0.055 0.68 0.055L0.21 0.055L0.57 0.47L0.16 0.92L0.7 0.92C0.86 0.92 0.92 0.87 0.96 0.75L1 0.75L0.93 1L0 1L0 0.965L0.42 0.505L0 0.03Z",
  "∏": PRODUCT,
})
/** 긋는 합 계열 */
const SUM_STROKE = nameTable<string>({
  "⋃": CUP, "⋂": CAP, "⨆": SQUARE_CUP, "⨅": SQUARE_CAP, "⨄": `${CUP}M0.5 0.2L0.5 0.72M0.26 0.46L0.74 0.46`, "⋀": "M0 1L0.5 0L1 1", "⋁": "M0 0L0.5 1L1 0",
  "⨁": `${RING}M0.5 0L0.5 1M0 0.5L1 0.5`, "⊖": `${RING}M0 0.5L1 0.5`, "⨂": `${RING}M0.146 0.146L0.854 0.854M0.146 0.854L0.854 0.146`, "⨀": `${RING}M0.45 0.5L0.55 0.5`, "⊘": `${RING}M0.146 0.854L0.854 0.146`,
})

function operator(name: string, { x, y, w, h, u }: EqShape): EqInk[] {
  const count = name === "∬" || name === "∯" ? 2 : name === "∭" || name === "∰" ? 3 : name === "∫" || name === "∮" ? 1 : 0
  if (count) {
    const step = w / count, top = y - 0.1 * u, ink = { w: 1.027 * u, h: 2.267 * u }, out: EqInk[] = []
    for (let i = 0; i < count; i++) out.push({ d: fit(INTEGRAL, x + 0.1 * u + i * step, top, ink.w, ink.h) })
    // 닫힌 적분의 고리
    if (name === "∮" || name === "∯" || name === "∰") out.push({ d: fit(RING, x + 0.32 * u, top + ink.h / 2 - 0.3 * u, w - 0.66 * u, 0.6 * u), t: THIN * u })
    return out
  }
  // ⋃ 와 ⋂ 의 잉크는 0.81em × 0.97em 이다(명세의 드모르간 그림)
  if (name === "⋃" || name === "⋂") return [{ d: fit(SUM_STROKE[name], x + w / 2 - 0.37 * u, y + h / 2 - (name === "⋃" ? 0.43 : 0.4) * u, 0.74 * u, 0.935 * u), t: 0.07 * u }]
  const x0 = x + 0.093 * u, y0 = y + 0.069 * u, iw = 1.095 * u, ih = 1.235 * u
  if (name === "∐") return [{ d: fit(PRODUCT, x0, y0 + ih, iw, -ih) }]
  return SUM_FILL[name] ? [{ d: fit(SUM_FILL[name], x0, y0, iw, ih) }] : SUM_STROKE[name] ? [{ d: fit(SUM_STROKE[name], x0, y0, iw, ih), t: 0.07 * u }] : []
}

/** 화살표: 자리 (x, y)~(x+w, y) 의 줄과 열린 촉. 두 줄 화살표는 줄 사이를 띄운다 */
function arrow(name: string, x: number, y: number, w: number, u: number): EqInk {
  const twin = "⇐⇒⇔".includes(name), g = twin ? 0.05 * u : 0, a = (twin ? 0.17 : 0.13) * u, b = (twin ? 0.13 : 0.11) * u
  const right = !"←⇐".includes(name), left = "←⇐↔⇔".includes(name), p = (px: number, py: number): string => `${pt(px)} ${pt(py)}`
  const inset = twin ? 0.08 * u : 0, x1 = left ? x + inset : x, x2 = right ? x + w - inset : x + w
  let d = twin ? `M${p(x1, y - g)}L${p(x2, y - g)}M${p(x1, y + g)}L${p(x2, y + g)}` : `M${p(x, y)}L${p(x + w, y)}`
  if (right) d += `M${p(x + w - a, y - b)}L${p(x + w, y)}L${p(x + w - a, y + b)}`
  if (left) d += `M${p(x + a, y - b)}L${p(x, y)}L${p(x + a, y + b)}`
  return { d, t: THIN * u }
}
const ARROWS = "←→↔⇐⇒⇔"
/** 가로로 늘여 그릴 수 있는 화살표인가 */
export const isWideArrow = (c: string): boolean => c.length === 1 && ARROWS.includes(c)

/** 글자 위 장식: 가운데에 놓는다. hat·check·tilde·arch 의 잉크는 몸통 폭에 비례하고(hat 은 한컴 PDF, 나머지는 명세 그림), acute·grave·dot·ddot 은 제 크기다 */
function accent(name: string, { x, y, w, h, u }: EqShape): EqInk {
  const mid = x + w / 2, t = THIN * u, wide = Math.max(0.3 * u, (name === "hat" ? 0.53 : name === "check" ? 0.5 : 0.65) * w), left = mid - wide / 2
  switch (name) {
    case "hat": return { d: fit("M0 1L0.5 0L1 1", left + 0.05 * u, y + 0.04 * u, wide, 0.13 * u), t }
    case "check": return { d: fit("M0 0L0.5 1L1 0", left + 0.05 * u, y + 0.02 * u, wide, 0.15 * u), t }
    case "tilde": return { d: fit("M0 1C0.12 0.1 0.3 -0.1 0.5 0.5C0.7 1.1 0.88 0.9 1 0", left, y + 0.04 * u, wide, 0.12 * u), t }
    case "acute": return { d: fit("M0 1L1 0", mid - 0.06 * u, y, 0.17 * u, 0.17 * u), t: 0.06 * u }
    case "grave": return { d: fit("M0 0L1 1", mid - 0.11 * u, y, 0.17 * u, 0.17 * u), t: 0.06 * u }
    case "dot": case "ddot": {
      const r = 0.06 * u, at = name === "dot" ? [0] : [-0.13 * u, 0.13 * u]
      return { d: at.map(dx => fit(RING, mid + dx - r, y + 0.04 * u, 2 * r, 2 * r)).join("") }
    }
    case "arch": return { d: fit("M0 1C0.2 -0.25 0.8 -0.25 1 1", left, y + 0.03 * u, wide, 0.16 * u), t }
    // 촉의 꺾인 끝은 0.03em 더 나가 칠해진다
    case "vec": return arrow("→", x + 0.03 * u, y, w - 0.02 * u, u)
    case "dyad": return arrow("↔", x, y + 0.11 * u, w + 0.03 * u, u)
    default: return { d: fit("M0 0L1 0", x + 0.05 * u, y + 0.52 * h, w - 0.12 * u, 0), t }
  }
}

/** 모양 하나의 길들 */
export function shapeInk(s: EqShape): EqInk[] {
  const { name, x, y, w, h, u } = s, t = THIN * u
  if (isBracket(name)) return [bracket(name, s)]
  if (isWideArrow(name)) return [arrow(name, x, y + h / 2, w, u)]
  switch (name) {
    // 근호: 왼쪽 갈고리에서 굵게 내려와 가늘게 올라간다. 오른쪽 위 끝이 윗줄에 닿는다
    case "√": return [{ d: fit("M0.227 0.66L0.345 0.57L0.5 0.885L0.984 0L1.013 0L1.013 0.02L0.505 1L0.465 1L0.3 0.63L0.243 0.68Z", x, y, w, h) }]
    case "not": return [{ d: fit("M0.2 1L0.8 0", x, y + 0.12 * h, w, h * 0.76), t }]
    case "/": return [{ d: fit("M0.13 0.95L0.87 0.05", x, y, w, h), t }]
    case "box": return [{ d: fit("M0 0L1 0L1 1L0 1Z", x + t / 2, y + t / 2, w - t, h - t), t }]
    // 나눗셈 꺾쇠: 닫는 괄호처럼 휜 줄과 피제수 위의 가로줄
    case "longdiv": return [{ d: fit("M0 1C1 0.72 1 0.28 0 0", x + 0.1 * u, y, 0.17 * u, h) + fit("M0 0L1 0", x + 0.1 * u, y, w - 0.1 * u, 0), t }]
  }
  const op = operator(name, s)
  return op.length ? op : [accent(name, s)]
}
