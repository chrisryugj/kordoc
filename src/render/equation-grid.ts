/** 수식 격자: 행렬(MATRIX 계열), 세로 쌓기(PILE 계열), 경우 나누기(CASES), 줄 맞춤(EQALIGN), 사다리 나눗셈(LADDER) */

import { AXIS, blank, brackets, bracketWidth, height, place, type EqBox, type EqSize } from "./equation-box.js"
import { THIN } from "./equation-paths.js"
import { advance, lineHeight } from "./equation-symbols.js"
import type { EqNode, GridKind } from "./equation-parse.js"

type Layout = (n: EqNode, z: EqSize) => EqBox
const FENCES: Partial<Record<GridKind, [string, string]>> = { PMATRIX: ["(", ")"], BMATRIX: ["[", "]"], DMATRIX: ["|", "|"], CASES: ["{", ""] }

export function gridBox(how: GridKind, nodes: EqNode[][], z: EqSize, layout: Layout): EqBox {
  if (how === "LADDER" || how === "SLADDER") return ladder(how === "SLADDER", nodes, z, layout)
  const { u } = z, single = how === "EQALIGN" || how === "lines"
  // 빈 칸은 반 글자 폭
  const cell = how === "CASES" ? { ...z, packed: true } : z
  const rows = nodes.map(r => r.map(c => { const b = layout(c, cell); return b.w > 0 ? b : blank(0.5 * u, lineHeight(u)) }))
  const cols: number[] = []
  for (const r of rows) r.forEach((b, i) => { cols[i] = Math.max(cols[i] ?? 0, b.w) })
  if (!cols.length) cols.push(0.5 * u)
  // CASES 칸 안의 EQALIGN 은 줄 사이를 띄우지 않고 글자 크기만큼 내려간다(저장된 상자와 한컴 PDF 가 같다)
  const colGap = 0.2 * u, rowGap = how === "EQALIGN" && z.packed ? z.p - lineHeight(u) : (single ? 0.1 : 0.15) * u
  const [l, r] = FENCES[how] ?? ["", ""], lw = bracketWidth(l, z.p), rw = bracketWidth(r, z.p)
  const inner = cols.reduce((a, b) => a + b, 0) + colGap * (cols.length - 1)
  const align = how === "LPILE" || how === "CASES" || single ? 0 : how === "RPILE" ? 1 : 0.5
  const out: EqBox = { w: lw + inner + rw, up: 0, dn: 0, parts: [] }
  let y = 0, first = 0
  rows.forEach((row, i) => {
    const h = Math.max(lineHeight(u), ...row.map(height))
    if (i) y += rowGap
    let x = lw
    row.forEach((b, c) => {
      out.parts.push(place(b, x + (cols[c] - b.w) * align, y + (h - height(b)) / 2 + b.up))
      x += cols[c] + colGap
    })
    if (!i) first = Math.max(...row.map(b => (h - height(b)) / 2 + b.up), h / 2)
    y += h
  })
  // 축은 가운데, EQALIGN 과 # 줄은 첫 줄에 맞춘다
  const axis = single ? first : y / 2
  for (const p of out.parts) if (p.k === "box") p.y -= axis
  out.up = axis
  out.dn = y - axis
  if (l) out.parts.push(...brackets(l, "", out, lw, z))
  if (r) out.parts.push(...brackets("", r, out, rw, z))
  return out
}

/**
 * 사다리 나눗셈: 제수 | 나눌 수들. 제수 칸은 반 글자 넓고, 마지막 줄은 제수 없이 한 칸 오른쪽에서 시작한다.
 * SLADDER 는 셋째 칸이 나머지라 그 앞에 점을 두고 밑줄을 둘째 칸까지만 긋는다.
 */
function ladder(short: boolean, nodes: EqNode[][], z: EqSize, layout: Layout): EqBox {
  const { u } = z, gap = 0.2 * u, t = 0.056 * u, last = nodes.length > 1 ? nodes.length - 1 : -1
  const count = Math.max(1, ...nodes.filter((_, i) => i !== last).map(r => r.length))
  const rows = nodes.map((r, i) => {
    const cells: (EqBox | undefined)[] = r.map(c => layout(c, z))
    return (i === last ? [undefined, ...cells] : cells).slice(0, short && !i ? 2 : count)
  })
  const cols = new Array<number>(count).fill(0)
  for (const r of rows) r.forEach((b, c) => { cols[c] = Math.max(cols[c], b?.w ?? 0) })
  cols[0] += 0.5 * u
  const main = short ? Math.min(2, count) : count, slot = Math.max(...cols.slice(0, main)) + gap, at: number[] = []
  let x = 0, y = 0
  cols.forEach((w, c) => {
    if (c >= main) x += slot
    at.push(x)
    x += w + gap
  })
  const out: EqBox = { w: x, up: 0, dn: 0, parts: [] }, dots = advance("⋯", "rm", z.p)
  rows.forEach((row, i) => {
    const axis = y + Math.max(lineHeight(u) / 2, ...row.map(b => b?.up ?? 0)), end = axis + Math.max(lineHeight(u) / 2, ...row.map(b => b?.dn ?? 0))
    row.forEach((b, c) => {
      if (!b) return
      out.parts.push(place(b, at[c] + (cols[c] - b.w) / 2, axis))
      if (c >= main) out.parts.push({ k: "glyph", x: at[c] - slot + (slot - gap - dots) / 2, y: axis + AXIS * z.p, w: dots, s: "⋯", size: z.p, face: "rm" })
    })
    if (i !== last && count > 1) {
      const line = end + 0.066 * u
      out.parts.push({ k: "rule", x1: cols[0], y1: y, x2: cols[0], y2: line, t }, { k: "rule", x1: cols[0] - t / 2, y1: line, x2: at[main - 1] + cols[main - 1], y2: line, t })
    }
    y = end + 0.15 * u
  })
  return centered(out, y)
}

/** 위에서부터 잰 조각들을 축이 가운데인 상자로 */
function centered(out: EqBox, h: number): EqBox {
  out.up = out.dn = h / 2
  for (const p of out.parts) {
    if (p.k === "rule") { p.y1 -= h / 2; p.y2 -= h / 2 } else p.y -= h / 2
  }
  return out
}

/** 줄 앞 빈칸(~)의 폭 */
const indent = (n: EqNode, z: EqSize, layout: Layout): number => {
  const c = n.k === "row" ? n.c : [n], at = c.findIndex(x => x.k !== "sp")
  return layout({ k: "row", c: c.slice(0, at < 0 ? c.length : at) }, z).w
}

/**
 * 긴 나눗셈: 제수, 꺾쇠, 오른쪽을 맞춘 몫, 피제수와 풀이 줄. 풀이 줄은 곱(밑줄)과 나머지가 번갈아 온다.
 * 풀이 줄의 오른쪽 끝은 몫의 자리를 하나씩 옮겨 간다. 줄 앞에 ~ 를 넣은 식은 적힌 자리 그대로 둔다
 */
export function longDivision(n: EqNode & { k: "longdiv" }, z: EqSize, layout: Layout): EqBox {
  const { u } = z, by = layout(n.by, z), quot = layout(n.quot, z), rows = n.rows.map(r => layout(r, z)), body = rows[0]
  const x = by.w + 0.4 * u, right = x + Math.max(quot.w, body.w), digit = advance("0", "rm", z.p), leads = n.rows.map(r => indent(r, z, layout)), placed = leads.some(w => w > 0)
  const top = height(quot) + 0.2 * u, axis = top + Math.max(by.up, body.up)
  let y = axis + Math.max(by.dn, body.dn)
  const out: EqBox = { w: right + 0.2 * u, up: 0, dn: 0, parts: [place(quot, right - quot.w, quot.up), place(by, 0, axis), place(body, x, axis)] }
  out.parts.push({ k: "shape", name: "longdiv", x: by.w, y: top - 0.1 * u, w: out.w - by.w, h: y - top + 0.1 * u, u: z.p })
  rows.slice(1).forEach((b, i) => {
    const rest = quot.w - digit * (1 + ((i + 1) >> 1)), at = placed ? x : Math.max(x, right - Math.max(0, rest) - b.w)
    y += 0.15 * u
    out.parts.push(place(b, at, y + b.up))
    y += height(b)
    if (i % 2 === 0) out.parts.push({ k: "rule", x1: at + leads[i + 1], y1: y + 0.21 * u, x2: at + b.w, y2: y + 0.21 * u, t: THIN * z.p })
  })
  return centered(out, y)
}
