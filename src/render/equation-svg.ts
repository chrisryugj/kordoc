/**
 * 조판한 수식 상자(equation-box)를 SVG 로 그린다. 글자는 정한 자리마다 하나씩 놓은 글, 가로줄과 큰 기호는 길이다.
 *
 * 래스터(librsvg)는 글 폭 맞춤(textLength)과 x 목록을 무시하고 tspan 마다의 x 만 지키므로 글자마다 tspan 을 두고 자리 가운데에 맞춘다.
 * 대체 글꼴의 글자 폭이 달라도 이웃 글자와 겹치거나 밀리지 않는다.
 */

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { nameTable } from "../shared/name-table.js"
import { axisOf, layout, OLD_LEAD, type EqBox, type EqSize } from "./equation-box.js"
import { parseEquation } from "./equation-parse.js"
import { shapeInk } from "./equation-paths.js"
import { isForeign } from "./equation-symbols.js"
import { isGreek } from "./equation-tokens.js"
import { elements, ln, num } from "./para-model.js"
import { escapeXml } from "./svg-content.js"

/** 저장된 수식 개체: 자리·상자(HWPUNIT), 기준선(높이의 %), 글자 크기, 글색(#RRGGBB). old 는 옛 판(version 이 빈 수식), eqn 은 글꼴이 HancomEQN 인 식, room 은 뒤가 비어 있을 때 x 에서 오른쪽으로 쓸 수 있는 폭(lineRoom), max 는 그림에 쓸 수 있는 글자 수 */
export interface EquationFrame { x: number; y: number; w: number; h: number; baseLine: number; size: number; color: string; old?: boolean; eqn?: boolean; room?: () => number; max?: number }

// 글꼴 차례는 한컴 PDF 의 글자 모양과 가장 가까운 순서다(시험지 네 건의 글자마다 잉크를 겹쳐 봄). 수식 글꼴의 로마자는 곧은 글자뿐이라 이탤릭은 기울임체가 있는 글꼴을 앞에 둔다.
// 수식 글꼴에 없는 한글·원문자·프라임은 본문 글꼴과 상관없이 한컴바탕이다(한글은 PDF 31건 가운데 28건). 함초롬바탕은 받침이 0.05em 더 내려와 분자가 가로줄에 닿는다
const BATANG = "'Haansoft Batang','HCR Batang','Noto Serif KR',serif", LAST = `'Times New Roman',${BATANG}`
const UPRIGHT = `'HYhwpEQ','HancomEQN',${LAST}`, FIGURE = `'HancomEQN','HYhwpEQ',${LAST}`, SLANT = "'Times New Roman','HYhwpEQ',serif"
/** 기울여 쓰는 글자: it 인 로마자, 그리스 소문자는 rm 에서도. 옛 판의 그리스 글자는 본문 글꼴의 곧은 글자다 */
const slanted = (c: string, it: boolean, old: boolean): boolean => (!old && /^[α-ωϑϕϖϱϵ]$/.test(c)) || (it && /^[A-Za-zıȷ]$/.test(c))
const familyOf = (c: string, it: boolean, old: boolean): string => (it || (old ? ",.:;*×" : ",.:;*").includes(c) ? SLANT : isForeign(c) || "′″‴․‧".includes(c) || (old && isGreek(c)) ? BATANG : (old ? "0123456789+−()[]{}|=" : "0123456789+−()[]{}|").includes(c) ? FIGURE : UPRIGHT)
/**
 * 곧은 ASCII 글자를 올려 그리는 양(em). 수식 글꼴은 이 글자들의 바닥이 기준선보다 0.05~0.067 낮고 한컴은 그만큼 올려 그린다.
 * 옛 판의 글꼴은 그만큼 높게 생겼다(마침표와 쉼표만 낮다). 글꼴이 없는 PC 의 대체 글꼴이 떠 보이지 않게 반만 올린다
 */
const RAISE = 0.035
const raised = (c: string, old: boolean): boolean => /^[!-~−]$/.test(c) && !(old && ".,".includes(c))
/** 칸 가운데에서 벗어나 놓이는 괄호의 가로 자리(em) */
const SHIFT = nameTable<number>({ ")": -0.04, "[": 0.06, "]": -0.035 })
/** 모양이 같은 다른 글자로 그리는 것: U+2024 와 U+2027 은 한글이 가운뎃점으로 그린다 */
const SHOWN = nameTable<string>({ "˚": "°", "․": "·", "‧": "·" })
/** 옛 판의 수식 글꼴: 글자와 연산 기호가 1.1배 크고(× 는 아니다), 이탤릭은 칸 가운데보다 0.08em 오른쪽, 소괄호는 안쪽이다 */
const OLD = { big: /^[A-Za-z0-9()[\]=+−/]$/, scale: 1.1, lean: 0.08, shift: nameTable<number>({ "(": 0.045, ")": -0.04 }) }

const pt = (u: number): string => String(Math.round(u) / 100)

/** 상자 안 조각을 쪽 좌표의 글 묶음과 길 묶음으로 모은다 */
class Ink {
  /** 글 속성 → 글자마다의 tspan */
  readonly texts = new Map<string, string>()
  /** 선 굵기(채우는 길은 "")와 색 → 길 */
  readonly paths = new Map<string, string>()

  /** spread 는 옛 판에서 글자 모양은 두고 자리만 가로로 펼치는 배율, left 는 남은 글자 수(다 쓰면 그만 그린다) */
  constructor(private readonly old = false, private readonly spread = 1, public left = Infinity) {}

  add(box: EqBox, x: number, y: number, color: string): void {
    const c = box.color ?? color, at = (dx: number): number => x + dx * this.spread
    for (const p of box.parts) {
      if (this.left < 0) return
      if (p.k === "box") this.add(p.box, at(p.x), y + p.y, c)
      else if (p.k === "glyph") {
        const it = slanted(p.s, p.face === "it", this.old), base = y + p.y - (!it && raised(p.s, this.old) ? RAISE * p.size : 0)
        const attrs = `y="${pt(base)}" font-size="${pt(this.old && OLD.big.test(p.s) ? p.size * OLD.scale : p.size)}" font-family="${familyOf(p.s, it, this.old)}"${it ? ` font-style="italic"` : ""}${p.bold ? ` font-weight="bold"` : ""}${c === "#000000" ? "" : ` fill="${c}"`}`
        const mid = at(p.x) + p.w / 2 + (this.old && it ? OLD.lean : (this.old ? OLD.shift : SHIFT)[p.s] ?? 0) * p.size, span = `<tspan x="${pt(mid)}">${escapeXml(SHOWN[p.s] ?? p.s)}</tspan>`
        this.texts.set(attrs, (this.texts.get(attrs) ?? "") + span)
        this.left -= span.length
      } else if (p.k === "rule") this.path(`M${pt(at(p.x1))} ${pt(y + p.y1)}L${pt(at(p.x2))} ${pt(y + p.y2)}`, p.t, c)
      else for (const ink of shapeInk({ ...p, x: at(p.x), y: y + p.y, w: p.w * this.spread })) this.path(ink.d, ink.t, c)
    }
  }

  private path(d: string, t: number | undefined, color: string): void {
    const key = t === undefined ? `fill="${color}"` : `fill="none" stroke="${color}" stroke-width="${pt(t)}"`
    this.paths.set(key, (this.paths.get(key) ?? "") + d)
    this.left -= d.length
  }

  svg(): string {
    return [...this.texts].map(([a, s]) => `<text ${a} text-anchor="middle">${s}</text>`).join("") + [...this.paths].map(([a, d]) => `<path d="${d}" ${a}/>`).join("")
  }
}

/** 문단 안에서 이 수식의 한쪽으로 줄이 바뀔 때까지 글도 개체도 없는가 */
function clearTo(eq: Element, side: "nextSibling" | "previousSibling"): boolean {
  // 줄바꿈이면 true, 글(CDATA 포함)·개체면 false, 빈 것이면 undefined. 앞쪽은 빈칸도 수식을 민다
  const scan = (n: Node): boolean | undefined => {
    if (n.nodeType !== 1) return (n.nodeType === 3 || n.nodeType === 4) && (side === "nextSibling" ? n.nodeValue!.trim() : n.nodeValue) ? false : undefined
    const tag = ln(n as Element)
    if (tag === "lineBreak") return true
    if (tag === "linesegarray") return undefined
    if (tag !== "t" && tag !== "run") return false
    for (let c = side === "nextSibling" ? n.firstChild : n.lastChild; c; c = c[side]) { const r = scan(c); if (r !== undefined) return r }
    return undefined
  }
  for (let n: Node | null = eq; n && ln(n as Element) !== "p"; n = n.parentNode) {
    for (let s = n[side]; s; s = s[side]) { const r = scan(s); if (r !== undefined) return r }
  }
  return true
}

/** 줄 끝 수식이 상자 왼쪽에서 오른쪽으로 쓸 수 있는 폭. column 은 단 오른쪽 끝까지의 폭이고, 모르면(칸·글상자 안) 줄 처음에 놓인 수식만 줄 폭을 쓴다 */
export function lineRoom(eq: Element, column: number | undefined): number {
  if (!clearTo(eq, "nextSibling")) return 0
  if (column !== undefined) return column
  let p: Node | null = eq
  while (p && ln(p as Element) !== "p") p = p.parentNode
  const segs = p && clearTo(eq, "previousSibling") ? findChildByLocalName(p as Element, "linesegarray") : null
  return segs ? num(elements(segs)[0] ?? null, "horzsize") : 0
}

/** 1px(96dpi) 의 HWPUNIT: 저장된 상자와 이만큼까지 다른 폭은 그대로 둔다 */
const PX = 75
/** 대체 글꼴 글자의 칸을 줄이는 하한: 9pt 의 12px 칸이 7px 까지 */
const LEAST = 0.58

/** 수식 하나. 한글이 아무것도 그리지 않는 식(앞 항이 없는 OVER)은 빈 글, 조판할 수 없거나 그림이 max 를 넘으면 null(부르는 쪽이 한 줄 글로 그린다) */
export function equationSvg(script: string, f: EquationFrame): string | null {
  const node = parseEquation(script, f.old)
  if (!node) return null
  const z: EqSize = { u: f.size, p: f.size, old: f.old ? f.size / 1000 : undefined, eqn: f.eqn }, lead = f.old ? OLD_LEAD * f.size : 0
  const fit = (cell?: number): EqBox => layout(node, { ...z, cell }), wide = (b: EqBox): number => lead + b.w
  let box = fit(), most = f.w > 0 ? f.w + PX : Infinity
  // 한컴은 인쇄할 때 저장된 폭과 상관없이 식을 제 폭으로 다시 놓는다(옛 판은 상자에 맞춰 줄인다). 상자가 더 좁은 식은 대개 만든 컴퓨터의 대체 글꼴 폭이 든 것이다.
  // 뒤가 비었으면 우리도 제 폭으로 두고, 글이 이어지면 대체 글꼴 글자의 칸부터 모자란 만큼 줄인다. 그래도 넘치면 식 전체를 가로로 누른다
  if (wide(box) > most) {
    const least = !f.old && box.w <= (f.room?.() ?? 0) ? undefined : fit(LEAST)
    if (!least) most = Infinity
    // 상자에 드는 가장 넓은 칸을 반씩 좁혀 찾는다. 줄지 않는 쪽(로마자 분모)이 폭을 정하는 식은 한글을 그 폭까지만 줄인다(1 은 셈 오차 몫). 줄일 글자가 없는 식은 다시 놓지 않는다
    else if (least.w < box.w) {
      const goal = Math.max(most, wide(least) + 1)
      box = least
      for (let lo = LEAST, hi = 1, i = 0; i < 10; i++) {
        const cell = (lo + hi) / 2, b = fit(cell)
        if (wide(b) <= goal) { lo = cell; box = b } else hi = cell
      }
    }
  }
  // 옛 판은 글자 모양을 그대로 두고 자리를 저장된 폭에 맞춘다(한컴은 상자가 몇 배로 넓어도 펼친다). 글자가 겹칠 만큼 좁으면 나머지는 누른다
  const spread = f.old && f.w > 0 ? Math.max(0.9, f.w / wide(box)) : 1, w = wide(box) * spread
  const ink = new Ink(f.old, spread, f.max), h = box.up + box.dn
  // 상자 높이가 저장값과 같으면 상자 위에서 잰다(저장된 기준선은 정수 %). 다르면 기준선을 본문 글에 맞춘다(옛 판은 늘 상자 위에서 잰다). 첨자만 있는 식은 기준선이 상자 아래다(저장값 101)
  const stored = !f.old && f.baseLine > 0 && f.baseLine < 200 && Math.abs(h - f.h) > PX
  ink.add(box, f.x + lead * spread, f.y + (stored ? f.h * f.baseLine / 100 - axisOf(z) : box.up), f.color)
  if (ink.left < 0) return null
  const k = w > most && (ink.texts.size || ink.paths.size) ? f.w / w : 1
  return k === 1 ? ink.svg() : `<g transform="matrix(${Math.round(k * 10000) / 10000} 0 0 1 ${pt(f.x * (1 - k))} 0)">${ink.svg()}</g>`
}

/** 따로 놓는 수식 그림: 크기(w·h)와 글 기준선 아래로 내려오는 깊이(dn)는 글자 크기의 배수다. 조판할 수 없거나 그릴 것이 없거나 그림이 max 글자를 넘으면 null */
export function equationFigure(script: string, max: number): { svg: string; w: number; h: number; dn: number } | null {
  const node = parseEquation(script)
  if (!node) return null
  const u = 1000, z: EqSize = { u, p: u }, box = layout(node, z), ink = new Ink(false, 1, max), h = box.up + box.dn
  ink.add(box, 0, box.up, "#000000")
  const svg = ink.svg()
  if (ink.left < 0 || !svg || !(box.w > 0 && h > 0)) return null
  return { svg: `<svg viewBox="0 0 ${pt(box.w)} ${pt(h)}">${svg}</svg>`, w: box.w / u, h: h / u, dn: (box.dn - axisOf(z)) / u }
}
