/**
 * 수식 나무를 상자로 조판한다. 단위는 HWPUNIT.
 *
 * 상자는 가운데 선(축, 글자 기준선보다 0.36em 위)을 기준으로 위(up)·아래(dn) 높이를 갖는다. 이항 연산자와 큰 괄호는 이 선에 놓이고 분수의 가로줄은 0.05em 아래다(옛 판은 이 선).
 * 치수는 저장된 수식 상자(hp:sz 폭·높이, baseLine)에서, 안쪽 글자 자리는 한컴 PDF 에서 쟀다. 화면과 인쇄가 같은 전진폭을 쓴다.
 */

import { advance, advanceOf, glyphClass, isForeign, lineHeight, sideBearing, type EqClass, type EqFace } from "./equation-symbols.js"
import { gridBox, longDivision } from "./equation-grid.js"
import { isBracket, isWideArrow, THIN } from "./equation-paths.js"
import { isGreek } from "./equation-tokens.js"
import type { EqNode, EqScript } from "./equation-parse.js"

/** 글자 크기 p 와 그 줄의 높이·간격을 재는 크기 u(첨자는 화소로 맞춘 값). cell 은 대체 글꼴 글자의 칸을 줄이는 비율(저장된 상자가 좁을 때만), old 는 옛 판(version 이 빈 수식)일 때만 있고 식 크기 ÷ 10pt 다. eqn 은 글꼴이 HancomEQN 인 식, packed 는 CASES 칸 안 */
export interface EqSize { u: number; p: number; cell?: number; old?: number; eqn?: boolean; packed?: boolean }

/** 직접 그리는 모양: 괄호·근호·큰 연산자·장식. old 는 옛 판의 괄호 */
export interface EqShape { k: "shape"; name: string; x: number; y: number; w: number; h: number; u: number; old?: boolean }
export type EqPart =
  | { k: "box"; x: number; y: number; box: EqBox }
  /** x 는 글자 자리의 왼쪽, y 는 기준선 */
  | { k: "glyph"; x: number; y: number; w: number; s: string; size: number; face: EqFace; bold?: boolean }
  | { k: "rule"; x1: number; y1: number; x2: number; y2: number; t: number }
  | EqShape
export interface EqBox { w: number; up: number; dn: number; parts: EqPart[]; color?: string }

/** 축에서 글자 기준선까지(em) */
export const AXIS = 0.36
export const axisOf = (z: EqSize): number => (z.old ? 0.408 : AXIS) * z.p
/** 글 한 줄의 높이: 옛 판은 1.2em */
export const lineOf = (z: EqSize): number => (z.old ? 1.2 * z.p : lineHeight(z.u))
export const height = (b: EqBox): number => b.up + b.dn
export const place = (box: EqBox, x: number, y: number): EqPart => ({ k: "box", x, y, box })
export const blank = (w: number, h: number): EqBox => ({ w, up: h / 2, dn: h / 2, parts: [] })

/** 줄 안의 하나. first·last 는 양 끝 글자의 갈래, tight 는 뒤 연산자의 왼쪽 간격이 없는 것(분수·근호·윗줄·닫힌 큰 괄호·격자), script 는 첨자로 끝나는 것, op 는 큰 연산자 */
interface Item { box: EqBox; first: EqClass | "style"; last: EqClass | "style"; tight?: boolean; script?: boolean; op?: boolean; kern?: number }

const GAP: Partial<Record<EqClass | "style", number>> = { bin: 0.14, rel: 0.21 }
const GAP_AFTER_SCRIPT: Partial<Record<EqClass | "style", number>> = { bin: 0.2, rel: 0.3 }
/** 옛 판의 간격: 그 갈래의 앞과 뒤. 1/9em 이 한 단위다 */
const OLD_BEFORE: Partial<Record<EqClass | "style", number>> = { bin: 1 / 9, rel: 1.25 / 9, close: 0.5 / 9 }, OLD_AFTER: Partial<Record<EqClass | "style", number>> = { bin: 1 / 9, rel: 1.5 / 9, open: 1 / 9 }

/** 옛 판에서 식과 {…} 묶음의 왼쪽 여백(em, 식의 글자 크기로) */
export const OLD_LEAD = 2 / 9
const groupLead = (z: EqSize): number => OLD_LEAD * 1000 * (z.old ?? 0)

/** {…} 묶음을 풀어 한 줄로. 옛 판의 묶음은 제 여백이 있어 풀지 않는다 */
function flat(n: EqNode, out: EqNode[] = []): EqNode[] {
  if (n.k === "row" && !(n.own && n.c.length)) for (const c of n.c) flat(c, out)
  else if (n.k !== "br") out.push(n)
  return out
}

/** 이 가지가 대문자(그리스 포함)로 끝나는가: 윗첨자를 조금 띄운다 */
function endsUpper(n: EqNode): boolean {
  if (n.k === "row") return n.c.length > 0 && endsUpper(n.c[n.c.length - 1])
  return n.k === "ch" && /^[A-ZΑ-Ω]$/.test(n.s)
}

function item(n: EqNode, z: EqSize): Item {
  switch (n.k) {
    case "ch": { const c = z.old && n.s === "×" ? "ord" : glyphClass(n.s); return { box: glyph(n.s, n.face ?? "it", z, n.bold), first: c, last: c } }
    case "row": {
      const b = layout({ k: "row", c: n.c }, z), lead = groupLead(z)
      return { box: { ...b, w: lead + b.w, parts: [place(b, lead, 0)] }, first: "ord", last: "ord" }
    }
    case "sp": return { box: blank(Math.floor(n.em * z.p), z.old ? lineOf(z) : z.p), first: "ord", last: "ord" }
    case "style": return { box: blank(0, z.p), first: "style", last: "style" }
    case "script": {
      const inner = flat(n.base), head = inner[0], first = head?.k === "ch" ? glyphClass(head.s) : "ord"
      const box = script(n, z, inner.length === 1 && isOp(first) ? GAP[first]! * z.u : 0)
      return { box, first, last: "ord", script: true, kern: box.kern }
    }
    case "frac": return { box: fraction(n.how, layout(n.a, z), layout(n.b, z), z), first: "ord", last: "ord", tight: true }
    case "root": return { box: root(n.body, n.index, z), first: "ord", last: "ord", tight: true }
    case "fence": return { box: fence(n.l, n.r, layout(n.body, z), z), first: "ord", last: "ord", tight: true }
    case "deco": return { box: decorate(n.how, n.body, z), first: "ord", last: "ord", tight: true }
    case "big": return { box: withBody(big(n, z), n.body, z), first: "ord", last: "ord", tight: !!n.body, op: true }
    case "lim": return { box: withBody(limit(n.s, n.sub, z), n.body, z), first: "ord", last: "ord", tight: !!n.body, op: true }
    case "grid": return { box: gridBox(n.how, n.rows, z, layout), first: "ord", last: "ord", tight: true }
    case "rel": return { box: relation(n.s, n.over, n.under, z), first: "ord", last: "ord" }
    case "longdiv": return { box: longDivision(n, z, layout), first: "ord", last: "ord" }
    case "color": return { box: { ...layout(n.body, z), color: n.color }, first: "ord", last: "ord" }
    case "scale": return { box: layout(n.body, { ...z, u: z.u * n.pct / 100, p: z.p * n.pct / 100 }), first: "ord", last: "ord" }
    case "phantom": return { box: { ...layout(n.body, z), parts: [] }, first: "ord", last: "ord" }
    default: return { box: blank(0, 0), first: "ord", last: "ord" }
  }
}

function glyph(s: string, face: EqFace, z: EqSize, bold?: boolean): EqBox {
  const cell = (isForeign(s) && z.cell) || 1, slot = advance(s, face, z.p, z) * cell, size = cell < 1 ? Math.min(z.p, slot + sideBearing(s) * z.p) : z.p
  const w = slot + (bold ? 75 : 0), h = lineOf(z) / 2
  // 옛 판의 수식 글꼴은 한글과 그리스 글자(본문 글꼴)보다 0.06em 위에 놓인다. △ 같은 도형 기호도 수식 글꼴과 같은 줄이다
  return { w, up: h, dn: h, parts: [{ k: "glyph", x: 0, y: axisOf(z) - (z.old && !/[ㄱ-ㆎ가-힣一-鿿]/.test(s) && !isGreek(s) ? 0.06 * z.p : 0), w, s, size, face, bold }] }
}

const isOp = (c: EqClass | "style"): boolean => c === "bin" || c === "rel"

/** 줄 하나: 연산자 앞뒤와 괄호 곁에 간격을 두고 늘어놓는다 */
export function layout(n: EqNode, z: EqSize): EqBox {
  const list = flat(n)
  // 빈 묶음도 한 줄 높이를 갖는다
  if (!list.length) return blank(0, lineOf(z))
  const out: EqBox = { w: 0, up: 0, dn: 0, parts: [] }, items = list.map(c => item(c, z))
  let x = 0
  items.forEach((it, i) => {
    const prev = items[i - 1], next = z.old ? undefined : items[i + 1]
    let gap = 0
    if (z.old) {
      const group = (j: number): boolean => list[j]?.k === "row"
      // 뒤에 오는 {…} 는 제 여백(2/9em) 대신 1.5/9em 을 띈다. 두 묶음 사이에 연산자만 있으면 제 여백 그대로다
      if (group(i)) gap = !prev || prev.last === "style" || (isOp(prev.last) && group(i - 2)) ? 0 : 1.5 / 9 * z.p - groupLead(z)
      else if (group(i - 1)) gap = z.p / 9
      else if (prev) gap = ((OLD_AFTER[prev.last] ?? 0) + (isOp(prev.last) ? 0 : OLD_BEFORE[it.first] ?? 0)) * z.p
    } else if (isOp(it.first)) {
      if (prev && !isOp(prev.last) && prev.last !== "open" && prev.last !== "style" && !prev.tight) gap = (prev.script ? GAP_AFTER_SCRIPT : GAP)[it.first]! * z.u
    } else if (prev && prev.last === "ord" && !prev.tight && !prev.op && (it.first === "open" || it.first === "close") || prev?.last === "punct") gap = (prev.script ? 0.1 : 0.07) * z.u
    // 대문자 뒤 윗첨자가 오른쪽으로 나간 몫은 이 간격이 품는다
    x += gap && prev?.kern ? gap - prev.kern : gap
    out.parts.push(place(it.box, x, 0))
    x += it.box.w
    if (isOp(it.last) && next && !isOp(next.first) && next.first !== "punct") x += GAP[it.last]! * z.u
    out.up = Math.max(out.up, it.box.up)
    out.dn = Math.max(out.dn, it.box.dn)
  })
  out.w = x
  // BIGG 를 단 괄호와 빗금은 폭은 그대로 두고 그 줄의 높이까지 늘인다
  list.forEach((c, i) => {
    const b = items[i].box
    if (c.k === "ch" && c.tall && (isBracket(c.s) || c.s === "/") && height(out) > height(b)) b.parts = [{ k: "shape", name: c.s, x: 0, y: -out.up, w: b.w, h: height(out), u: z.p, old: !!z.old }]
  })
  return out
}

/** 첨자 인자. 빈 {} 는 없는 것과 같다 */
const operand = (n: EqNode | undefined, z: EqSize): EqBox | undefined => (n && flat(n).length ? layout(n, z) : undefined)

export const scriptOf = (z: EqSize): EqSize => (z.old ? { ...z, u: z.p * 0.64, p: z.p * 0.64 } : { ...z, u: lineHeight(z.p * 0.68), p: z.p * 0.68 })

/** 첨자: after 는 밑이 연산자일 때 첨자 앞에 두는 오른쪽 간격. 돌려주는 kern 은 대문자 뒤 윗첨자가 오른쪽으로 나가 폭이 늘어난 몫 */
function script(n: EqScript, z: EqSize, after: number): EqBox & { kern: number } {
  // 빈 {} 에 붙은 첨자의 밑은 첨자 크기의 빈 줄이다
  const s = scriptOf(z), base = flat(n.base).length ? layout(n.base, z) : blank(0, s.p)
  const [sub, sup, lsub, lsup] = [n.sub, n.sup, n.lsub, n.lsup].map(c => operand(c, s))
  const lead = Math.max(lsub?.w ?? 0, lsup?.w ?? 0), x = lead + base.w + (z.old ? z.p / 9 : after), shift = !z.old && sup && endsUpper(n.base) ? 0.15 * z.u : 0
  const plain = Math.max(sub?.w ?? 0, sup?.w ?? 0), wide = Math.max(sub?.w ?? 0, shift + (sup?.w ?? 0))
  const out = { w: x + wide, kern: wide - plain, up: base.up, dn: base.dn, parts: [place(base, lead, 0)] }
  // 윗첨자의 축은 밑의 위 끝에서 0.17em 아래, 아래첨자의 축은 아래 끝에서 0.136em 위. 첨자가 커도 밑의 축을 넘지 않는다
  const under = (b: EqBox | undefined, at: number): void => {
    if (!b) return
    const y = Math.max(base.dn - (z.old ? 0.184 : 0.136) * z.u, b.up)
    out.parts.push(place(b, at, y))
    out.dn = Math.max(out.dn, y + b.dn)
  }
  const over = (b: EqBox | undefined, at: number): void => {
    if (!b) return
    const y = z.old ? base.up - 0.244 * z.u : Math.max(base.up - 0.17 * z.u, b.dn)
    out.parts.push(place(b, at, -y))
    out.up = Math.max(out.up, y + b.up)
  }
  under(sub, x)
  over(sup, x + shift)
  under(lsub, lead - (lsub?.w ?? 0))
  over(lsup, lead - (lsup?.w ?? 0))
  return out
}

/** 빈 자리는 반 글자 폭을 차지한다 */
const orHalf = (b: EqBox, u: number): EqBox => (b.w > 0 ? b : { ...b, w: 0.5 * u })

function fraction(how: "over" | "atop" | "choose", top: EqBox, bottom: EqBox, z: EqSize): EqBox {
  const u = z.p, a = top, b = bottom
  const inner = Math.max(a.w, b.w, (how === "over" ? 0.5 : 0.6) * u), side = how === "choose" ? advance("(", "rm", u) : (z.old ? 0.3 : 0.25) * u, w = inner + side * 2
  const gap = (z.old ? -0.03 : how === "over" ? 0.15 : how === "atop" ? 0.05 : 0.075) * u
  const out: EqBox = { w, up: height(a) + gap, dn: height(b) + gap, parts: [place(b, (w - b.w) / 2, gap + b.up), place(a, (w - a.w) / 2, -gap - a.dn)] }
  // 가로줄은 축보다 0.05em 아래에 있다(한컴 PDF 29건의 537줄). 옛 판은 축에 있다
  const y = z.old ? 0 : 0.05 * u
  if (how === "over") out.parts.push({ k: "rule", x1: 0.104 * u, y1: y, x2: w - 0.104 * u, y2: y, t: THIN * u })
  if (how === "choose") out.parts.push(...brackets("(", ")", out, side, z))
  return out
}

/** 큰 괄호 자리의 폭: 소괄호는 글자 폭, 나머지는 반 글자 */
export const bracketWidth = (c: string, size: number): number => (!c ? 0 : c === "(" || c === ")" ? advance(c, "rm", size) : advanceOf(512, size))
export function brackets(l: string, r: string, b: EqBox, side: number, z: EqSize): EqPart[] {
  // 늘여 그리는 괄호가 아니면(LEFT / 같은 것) 글자 그대로 둔다
  const one = (c: string, x: number): EqPart => isBracket(c)
    ? { k: "shape", name: c, x, y: -b.up, w: side, h: height(b), u: z.p, old: !!z.old }
    : { k: "glyph", x, y: axisOf(z), w: side, s: c, size: z.p, face: "rm" }
  return [...(l ? [one(l, 0)] : []), ...(r ? [one(r, b.w - side)] : [])]
}

function fence(l: string, r: string, body: EqBox, z: EqSize): EqBox {
  const lw = bracketWidth(l, z.p), rw = bracketWidth(r, z.p)
  const out: EqBox = { w: lw + body.w + rw, up: body.up, dn: body.dn, parts: [place(body, lw, 0)] }
  if (l) out.parts.push(...brackets(l, "", out, lw, z))
  if (r) out.parts.push(...brackets("", r, out, rw, z))
  return out
}

/** 근호: 기호 자리 1em, 윗줄 위 띠 0.15em. 지수는 반 크기로 기호 왼쪽 위에 둔다 */
function root(bodyNode: EqNode, indexNode: EqNode | undefined, z: EqSize): EqBox {
  const u = z.p, body = orHalf(layout(bodyNode, z), u), em = z.old ? 0.63 * u : advanceOf(1024, z.p), band = (z.old ? 0.1 : 0.15) * u
  const index = indexNode && layout(indexNode, { ...z, u: u / 2, p: u / 2 }), lead = index ? Math.max(0, index.w - em / 2) : 0
  const out: EqBox = { w: lead + em + body.w + (z.old ? 0 : 0.17 * u), up: body.up + band, dn: body.dn, parts: [place(body, lead + em, 0)] }
  out.parts.push({ k: "shape", name: "√", x: lead, y: -out.up + 0.05 * u, w: em, h: height(out) - 0.05 * u, u: z.p })
  out.parts.push({ k: "rule", x1: lead + 0.984 * em, y1: -out.up + 0.075 * u, x2: out.w - (z.old ? 0 : 0.03 * u), y2: -out.up + 0.075 * u, t: THIN * u })
  if (index) {
    const y = out.dn - height(out) / 2 - index.dn
    out.parts.push(place(index, lead + em / 2 - index.w, y))
    out.up = Math.max(out.up, index.up - y)
  }
  return out
}

/** 큰 연산자 뒤 {…} 를 이어 놓는다 */
function withBody(sign: EqBox, body: EqNode | undefined, z: EqSize): EqBox {
  if (!body) return sign
  const b = layout(body, z)
  return { w: sign.w + b.w, up: Math.max(sign.up, b.up), dn: Math.max(sign.dn, b.dn), parts: [place(sign, 0, 0), place(b, sign.w, 0)] }
}

/** 큰 연산자: 적분은 첨자를 오른쪽에, 합 계열은 위아래 가운데에 */
function big(n: EqNode & { k: "big" }, z: EqSize): EqBox {
  const { u } = z, s = scriptOf(z), sub = operand(n.sub, s), sup = operand(n.sup, s)
  if (n.side) {
    const count = n.s === "∬" || n.s === "∯" ? 2 : n.s === "∭" || n.s === "∰" ? 3 : 1
    const sign = advanceOf(630, 2 * z.p), h = 0.9433 * lineHeight(2 * u), center = z.old ? 0 : 0.05 * u
    // 옛 판의 기호는 칸 가운데에 0.83배로 놓인다
    const ink = z.old ? { x: 0.15 * u, y: -0.86 * u, u: 0.83 * u } : { x: 0, y: center - h / 2, u: z.p }
    const out: EqBox = { w: sign * count + 0.06 * u, up: h / 2 - center, dn: h / 2 + center, parts: [{ k: "shape", name: n.s, w: sign * count, h, ...ink }] }
    const right = out.w, left = right - (z.old ? 0.35 : 0.55) * u
    if (sub) { out.parts.push(place(sub, left, out.dn)); out.dn += height(sub) / 2; out.w = Math.max(right, left + sub.w) }
    if (sup) { out.parts.push(place(sup, right, -out.up)); out.up += height(sup) / 2; out.w = Math.max(out.w, right + sup.w) }
    return out
  }
  // 옛 판은 기호가 한 줄 높이 안에 들고 위아래 글이 그 줄에 0.128em 들어온다
  const sign = z.old ? 1.28 * u : advanceOf(739, 1.8 * z.p), h = z.old ? lineOf(z) : 0.75 * lineHeight(1.8 * u), tuck = z.old ? 0.128 * u : 0, w = Math.max(sign, sub?.w ?? 0, sup?.w ?? 0)
  const out: EqBox = { w, up: h / 2, dn: h / 2, parts: [{ k: "shape", name: n.s, x: (w - sign) / 2, y: -h / 2, w: sign, h, u: z.old ? 0.9 * u : z.p }] }
  if (sub) { out.parts.push(place(sub, (w - sub.w) / 2, out.dn - tuck + sub.up)); out.dn += height(sub) - tuck }
  if (sup) { out.parts.push(place(sup, (w - sup.w) / 2, tuck - out.up - sup.dn)); out.up += height(sup) - tuck }
  return out
}

/** lim: 이름은 1.2배 로만체, 아래 글은 가운데 */
function limit(name: string, subNode: EqNode | undefined, z: EqSize): EqBox {
  const big = { ...z, u: 1.2 * z.u, p: 1.2 * z.p }, head = layout({ k: "row", c: [...name].map(s => ({ k: "ch", s, face: "rm" })) }, big)
  const sub = operand(subNode, scriptOf(z)), w = Math.max(head.w, sub?.w ?? 0)
  const out: EqBox = { w, up: head.up, dn: head.dn, parts: [place(head, (w - head.w) / 2, 0)] }
  if (sub) { out.parts.push(place(sub, (w - sub.w) / 2, out.dn + sub.up)); out.dn += height(sub) }
  return out
}

function decorate(how: string, bodyNode: EqNode, z: EqSize): EqBox {
  const { u } = z, body = layout(bodyNode, z), extra = 0.2 * lineHeight(u)
  if (how === "not") {
    // {…} 로 묶어 주면 빗금 글자의 폭만큼 넓다
    const w = body.w + (bodyNode.k === "row" ? advanceOf(585, z.p) : 0)
    return { ...body, w, parts: [place(body, 0, 0), { k: "shape", name: "not", x: 0, y: -body.up, w, h: height(body), u: z.p }] }
  }
  if (how === "box") {
    const m = 0.1 * u, out: EqBox = { w: body.w + m, up: body.up + m, dn: body.dn + m, parts: [place(body, m / 2, 0)] }
    out.parts.push({ k: "shape", name: "box", x: 0, y: -out.up, w: out.w, h: height(out), u: z.p })
    return out
  }
  const side = how === "hat" ? 0 : advanceOf(1024, z.p) * 0.05, w = body.w + 2 * side, out: EqBox = { w, up: body.up, dn: body.dn, parts: [place(body, side, 0)] }
  if (how === "under") {
    out.dn += extra
    out.parts.push({ k: "rule", x1: 0.05 * u, y1: body.dn + extra / 2, x2: w - 0.05 * u, y2: body.dn + extra / 2, t: THIN * z.p })
  } else {
    out.up += extra
    out.parts.push({ k: "shape", name: how, x: 0, y: -out.up, w, h: extra, u: z.p })
  }
  return out
}

/** REL·BUILDREL: 화살표를 폭에 맞춰 늘이고 위아래에 글을 둔다 */
function relation(arrow: string, overNode: EqNode, underNode: EqNode | undefined, z: EqSize): EqBox {
  const { u } = z, over = layout(overNode, z), under = underNode ? layout(underNode, z) : blank(0, lineHeight(u)), w = Math.max(over.w, under.w) + 0.5 * u, band = 0.35 * u
  const sign: EqPart = isWideArrow(arrow) ? { k: "shape", name: arrow, x: 0, y: -band / 2, w, h: band, u: z.p } : { k: "glyph", x: 0, y: axisOf(z), w, s: arrow, size: z.p, face: "rm" }
  return { w, up: height(over) + band / 2, dn: height(under) + band / 2, parts: [place(over, (w - over.w) / 2, -band / 2 - over.dn), sign, place(under, (w - under.w) / 2, band / 2 + under.up)] }
}