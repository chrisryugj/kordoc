/** 괘선 규칙: 그림에서 표 괘선 찾기, 칸 경계에서 글 상자 가르기, PDF 선 다듬기, 쪽 바로 세우기 */

import { it } from "node:test"
import assert from "node:assert/strict"
import { type Gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { lineCrop, splitBoxAtCellRules, splitBoxAtRowRules } from "../src/ocr/crop.js"
import {
  type SkewField, deskewPage, estimateSkew, estimateSkewField, estimateWideSkew, fieldAngle, linearSkewField,
  rotateQuarter, rotateRgba, rotateRgbaExpand, straightenPhoto, verticalsStraightened,
} from "../src/ocr/deskew.js"
import type { OcrItem } from "../src/ocr/engine.js"
import { cellEdgeHorizontals, cellEdgeVerticals, ocrItemsToBlocks, pageLines } from "../src/ocr/pdf-ocr.js"
import { PageArtwork } from "../src/ocr/page-artwork.js"
import { detectRulingLines, rulingToPdfLines } from "../src/ocr/ruling-lines.js"
import { WatermarkFilter } from "../src/ocr/watermark.js"
import { closeOpenTableEdges, extractLines, preprocessLines } from "../src/pdf/line-extract.js"
import type { LineSegment } from "../src/pdf/line-types.js"
import { extendStraddledVerticals } from "../src/pdf/ocr-straddle-verticals.js"
import { OPS } from "../src/pdf/ops.js"
import { bridgeSkippedRowVerticals, bridgeSplitColumnVerticals } from "../src/pdf/vertical-bridge.js"

// ─── 그림에서 표 괘선 찾기 ───

/** 선이 놓인 자리(가로선은 y, 세로선은 x)와 시작·끝 (pt) */
type Line = [at: number, from: number, to: number]

/** 한 점을 s 픽셀로 그리는 종이. 자리는 pt, 선 두께는 픽셀이고, 나와야 할 선을 따로 적어 둔다 */
class Sheet extends Paper {
  rows: Line[] = []
  cols: Line[] = []
  drawn: Array<{ line: Line; t: number; down: boolean }> = []
  opts = {}

  constructor(w: number, h: number, readonly s: number, bg = 255) { super(Math.round(w * s), Math.round(h * s), bg) }

  box(x: number, y: number, w: number, h: number, v = 0) {
    this.rect(x * this.s, y * this.s, w * this.s, h * this.s, v)
    return this
  }

  want(rows: Line[], cols: Line[] = []) { this.rows.push(...rows); this.cols.push(...cols); return this }

  /** 선을 긋고 두께를 적어 둔다. 따로 주지 않으면 나와야 할 선을 모두 긋는다 */
  ink(t = 1, v = 0, rows = this.rows, cols = this.cols) {
    for (const [y, a, b] of rows) this.rect(a * this.s, y * this.s, (b - a) * this.s, t, v)
    for (const [x, a, b] of cols) this.rect(x * this.s, a * this.s, t, (b - a) * this.s, v)
    this.drawn.push(...rows.map(line => ({ line, t, down: false })), ...cols.map(line => ({ line, t, down: true })))
    return this
  }

  /** 두 끝이 rise 픽셀 어긋나게 기운 선 하나를 긋는다 */
  slant(line: Line, t: number, rise: number, down: boolean) {
    const [at, from, to] = line.map(v => Math.round(v * this.s))
    for (let k = 0; k < to - from; k++) {
      const off = at + Math.round((k / (to - from - 1) - 0.5) * rise)
      if (down) this.rect(off, from + k, t, 1); else this.rect(from + k, off, 1, t)
    }
    this.drawn.push({ line, t, down })
    return this
  }

  /** 적어 둔 선과 찾은 선의 차이. 자리와 두 끝은 2pt, 두께는 1px 까지 봐주고, 4pt 안으로 이어지는 두 선은 이어서 나와도 된다 */
  diff(): string[] {
    const found = detectRulingLines(this.rgba, this.w, this.h, this.s, this.opts)
    const pt = (v: number) => Math.round(v / this.s * 10) / 10
    const beside = (a: Line) => (b: Line) => Math.abs(a[0] - b[0]) <= 2
    const compare = (down: boolean, got: Array<{ line: Line; t: number }>, want: Line[]) => {
      const covers = (a: Line) => (w: Line) => beside(a)(w) && a[1] <= w[1] + 2 && a[2] >= w[2] - 2
      const wanted = (a: Line) => {
        const chain = want.filter(beside(a)).sort((p, q) => p[1] - q[1])
        return chain.reduce((end, w) => w[1] <= end + 4 ? Math.max(end, w[2]) : end, a[1]) >= a[2] - 2
      }
      const offWidth = ({ line, t }: { line: Line; t: number }) => {
        const inked = this.drawn.filter(d => d.down === down && beside(line)(d.line) && d.line[1] < line[2] && d.line[2] > line[1])
        return inked.length > 0 && inked.every(d => Math.abs(d.t - t) > 1)
      }
      const name = down ? "세로선" : "가로선"
      return [
        ...want.filter(w => !got.some(a => covers(a.line)(w))).map(w => `${name} 없음 ${w}`),
        ...got.filter(a => !wanted(a.line)).map(a => `${name} 더 나옴 ${a.line}`),
        ...got.filter(offWidth).map(a => `${name} 두께가 다름 ${a.line}: ${a.t}px`),
      ]
    }
    return [
      ...compare(false, found.horizontals.map(l => ({ line: [pt(l.y1), pt(l.x1), pt(l.x2)], t: l.thicknessPx })), this.rows),
      ...compare(true, found.verticals.map(l => ({ line: [pt(l.x1), pt(l.y1), pt(l.y2)], t: l.thicknessPx })), this.cols),
    ]
  }
}

/** 그린 쪽에서 적어 둔 선이 빠짐없이, 다른 선 없이 나온다. 배율은 돌아가며 쓴다 */
function ruled(rule: string, n: number, draw: (g: Gen, s: number, i: number) => Sheet, scales = [3, 2]) {
  prop(rule, n, (g, i) => assert.deepEqual(draw(g, scales[i % scales.length], i >> 1).diff(), []))
}

const last = <T>(xs: T[]): T => xs[xs.length - 1]
/** from 에서 lo~hi 씩 n 번 나아간 자리 */
const steps = (g: Gen, from: number, n: number, lo: number, hi: number) => {
  const at = [from]
  for (let i = 0; i < n; i++) at.push(last(at) + g.int(lo, hi))
  return at
}
const lines = (at: number[], from: number, to: number) => at.map((v): Line => [v, from, to])

/** 열 nc 개·행 nr 개인 표 자리. 괘선은 모두 나와야 할 선으로 적혀 있고 아직 긋지 않았다 */
function grid(g: Gen, s: number, nc = g.int(2, 4), nr = g.int(2, 4)) {
  const xs = steps(g, g.int(6, 14), nc, 30, Math.floor(170 / nc))
  const ys = steps(g, g.int(6, 14), nr, Math.min(22, Math.floor(108 / nr)), Math.floor(108 / nr))
  const [x0, y0, x1, y1] = [xs[0], ys[0], last(xs), last(ys)]
  return { p: new Sheet(200, 130, s).want(lines(ys, x0, x1), lines(xs, y0, y1)), xs, ys, x0, y0, x1, y1 }
}

ruled("표 괘선은 두께 2pt 까지, 휘도 205 까지, 0.7pt 씩 끊겨도 저마다 한 선으로 나오고 다른 선은 나오지 않는다", 16, (g, s) => {
  const { p, x0, ys } = grid(g, s)
  p.ink(g.int(1, 2 * s), g.pick([0, g.int(1, 199), g.int(200, 205)]))
  if (g.chance(0.5)) for (const y of ys) p.rect((x0 + g.int(5, 25)) * s, y * s, Math.round(2 * s / 3), 2 * s, 255)
  return p
})

ruled("종이 바탕이 100~220 으로 어둡고 그늘져도 바탕보다 60 넘게 어두운 표 괘선은 모두 나온다", 10, (g, s) => {
  const { p } = grid(g, s)
  const paper = g.int(180, 220)
  const shade = g.int(20, 80)
  const depth = g.int(60, 90)
  p.ink(g.int(1, 2))
  for (let i = 0; i < p.w * p.h; i++) {
    const bg = Math.round(paper - shade * Math.floor(i / p.w) / p.h)
    p.rgba.fill(p.rgba[i * 4] ? bg : bg - depth, i * 4, i * 4 + 3)
  }
  return p
}, [1, 2]) // 0f32fda4

/** 점선 가로줄: 점 dot 픽셀, 틈 gap 픽셀 */
function dots(p: Sheet, [y, a, b]: Line, dot: number, gap: number) {
  for (let x = a * p.s; x < b * p.s; x += dot + gap) p.rect(x, y * p.s, Math.min(dot, b * p.s - x), 2)
}

ruled("세로 괘선 둘을 잇는 점선은 행마다 한 선으로 나오고, 세로 괘선 하나에만 닿는 점선은 60pt 를 넘을 때만 나온다", 20, (g, s) => {
  const xs = [10, 10 + g.int(100, 120), 185]
  const ys = steps(g, 10, g.int(2, 4), 24, 27)
  const p = new Sheet(200, 130, s).want(lines([10, last(ys)], 10, 185), lines(xs, 10, last(ys))).ink()
  const gap = Math.floor(1.3 * s)
  const across = lines(ys.slice(1, -1), 10, 185)
  for (const line of across) dots(p, line, g.int(Math.ceil(s / 2), s), gap)
  // 첫 행 안에서 가운데 세로 괘선에만 닿는 점선: 숫자 줄의 획은 짧고, 기운 스캔에서 조각난 괘선은 길다
  for (let k = 1; k <= g.int(1, 3); k++) {
    const len = g.pick([g.int(22, 58), g.int(62, 95)])
    const line: Line = [10 + k * 6, xs[1] - len, xs[1]]
    dots(p, line, s, gap)
    if (len > 60) p.want([line])
  }
  return p.want(across)
}) // bb48fc26

ruled("옅은 회색(195~205)으로 칠한 머리 행을 지나는 진한 세로 괘선은 띠 위끝부터 표 아래끝까지 한 선으로 나온다", 10, (g, s) => {
  const { p, ys, x0, y0, x1, y1 } = grid(g, s)
  return p.box(x0, y0, x1 - x0, ys[1] - y0, g.int(195, 205)).ink(1, g.int(0, 120)).ink(s, 0, [], lines([x0, x1], y0, y1))
}) // f4ce0570

ruled("머리 행에서만 진하고 아래에서 옅어지는(휘도 208~228) 열 괘선도 표 아랫변까지 한 선으로 나온다", 10, (g, s) => {
  const { p, ys } = grid(g, s, 2, g.int(2, 3)), [left, mid, right] = p.cols
  return p.ink(2, g.int(208, 228), [], [mid]).ink(2, 0, p.rows, [left, right, [mid[0], mid[1], ys[1]]])
}) // 922c542c

ruled("진한 틀 안에 되풀이된 옅은 행·열 괘선은 모두 나온다. 첫 열 칸에서만 옅고 세로 괘선이 틀 아래로 더 내려가도 같다", 16, (g, s) => {
  const { p, xs, ys, x0, y0, x1, y1 } = grid(g, s, g.int(2, 4), 4)
  const faint = g.int(206, 235)
  const frame = [p.rows[0], last(p.rows)]
  if (g.chance(0.5)) return p.ink(g.int(1, 2), faint).ink(1, 0, frame, [p.cols[0], last(p.cols)])
  p.cols = lines(xs, y0, y1 + g.int(7, 12))
  return p.ink(1, faint, lines(ys, x0, xs[1]), []).ink(1, 0, [...frame, ...lines(ys, xs[1], x1)])
}) // fdf5c02d

ruled("옆 테두리 없는 표에서 진한 세로 괘선 하나가 전체 높이를 지나면 같은 높이의 옅은(208~223) 세로 괘선도 그보다 12 넘게 밝은 머리 띠를 지나 나온다. 진한 것이 없으면 나오지 않는다", 20, (g, s) => {
  const { p, xs, ys, x0, y0, x1, y1 } = grid(g, s, 3, 5)
  const [dark, faint] = g.shuffle(lines([xs[1], xs[2]], y0, y1))
  const proven = g.chance(0.7)
  const tone = g.pick([g.int(208, 218), g.int(219, 223)])
  const band = g.pick([tone + 12, tone + 13, 238])
  p.cols = proven ? [dark, faint, ...lines([x0, x1], y0, ys[1])] : []
  p.box(x0, y0, x1 - x0, ys[1] - y0, band)
  return p.ink(2, tone, [], [faint]).ink(s < 3 ? 1 : 2, 0, p.rows, proven ? [dark] : [])
}) // 2aa30e72

ruled("옆 테두리 없는 표에서 진한 세로 괘선부터 표 끝까지 그은 옅은(210~232) 행 괘선은 모두 나온다", 10, (g, s) => {
  const ys = steps(g, 8, 8, 12, 14)
  const x0 = g.int(6, 14)
  const mid = x0 + g.int(30, 50)
  const full = [0, 1, 5, 8]
  const dark = lines(full.map(i => ys[i]), x0, 185)
  const faint = lines(ys.filter(y => !full.includes(ys.indexOf(y))), mid, 185)
  const p = new Sheet(200, 130, s).want([...dark, ...faint], lines([mid, mid + g.int(40, 60)], 8, last(ys)))
  return p.ink(2, g.int(210, 232), faint, []).ink(2, 0, dark)
}) // 2aa30e72

/** 밝은 구분선으로 칸을 가른 색 머리 띠와 그 아래 본문 괘선. 본문 세로 괘선은 띠에서 gap 만큼 떨어진 행 괘선 아래 from 번째 행부터 긋는다 */
function headBand(g: Gen, s: number, tone: number, split: (p: Sheet, x: number, top: number, h: number) => void, { gap = 0, from = 0, off = 0 } = {}) {
  const n = g.int(2, 4)
  const xs = steps(g, g.int(6, 14), n, 30, Math.floor(170 / n))
  const [x0, x1] = [xs[0], last(xs)]
  const top = 10
  const foot = top + g.int(15, 19)
  const ys = steps(g, foot + 1 + gap, 3, 22, 26)
  const body = lines(xs, ys[from], last(ys))
  const p = new Sheet(200, 130, s).box(x0, top, x1 - x0, foot - top, tone)
  for (const x of xs.slice(1, -1)) split(p, (x + off) * s, top * s, (foot - top) * s)
  // 구분선은 본문 세로 괘선이 이어 줄 때만 나온다. 띠의 양옆 변은 늘 나온다
  const heads = off || from > 1 ? [x0, x1] : xs
  return p.want(lines(ys, x0, x1), body).ink(2).want(lines([top, foot], x0, x1), lines(heads, top, foot))
}

ruled("본문 표와 폭이 같은 색 머리 띠는 흰 틈으로 몇 칸을 가르든 위아래 변이 표 폭 가로선으로, 칸 구분선이 띠 높이의 세로선으로 나온다", 12, (g, s) =>
  headBand(g, s, g.int(130, 225), (p, x, top, h) => { p.rect(x - 1, top, g.int(3, 4), h, 255) })) // 57a8e792

ruled("머리 띠보다 22 넘게 밝은 구분선은 어느 픽셀에 놓이든, 두 픽셀로 번지든 띠를 지나는 세로선으로 나온다", 12, (g, s) => {
  const tone = g.int(200, 212)
  return headBand(g, s, tone, (p, x, top, h) => {
    for (let at = x + g.int(-1, 1), k = g.int(1, 2); k > 0; k--) p.rect(at + k, top, 1, h, tone + g.int(22, 30))
  })
}) // 9e639c06 60411204

ruled("머리 띠 안 구분선은 본문 세로 괘선이 3pt 까지 떨어지거나 통칸 한 행 아래에서 시작해도 나오고, 두 행 아래에서 시작하거나 x 가 어긋나면 나오지 않는다", 24, (g, s) => {
  const tone = g.int(200, 215)
  const at = g.pick([{ gap: 1 }, { gap: 1 }, { gap: g.int(2, 3) }, { from: 1 }, { from: 2 }, { off: g.pick([-10, 10]) }])
  return headBand(g, s, tone, (p, x, top, h) => { p.rect(x, top, g.int(1, 2), h, tone + 28) }, at)
}, [3]) // 57a8e792 51b56ffd

ruled("진한 머리 띠 아래 첫 열이 칠해져 있어도 띠 아랫변은 표 폭 가로선으로, 칠한 열의 안쪽 변은 여러 행을 지나는 세로선으로 나온다", 10, (g, s) => {
  const x0 = g.int(6, 14)
  const inner = x0 + g.int(20, 45)
  const foot = 10 + g.int(12, 15)
  const ys = steps(g, foot, 4, 20, 22)
  const xs = [inner + g.int(30, 50), inner + g.int(80, 100)]
  const p = new Sheet(200, 130, s).box(x0, 10, 185 - x0, foot - 10, g.int(40, 120)).box(x0, foot, inner - x0, last(ys) - foot, g.int(208, 222))
  p.want(lines(ys.slice(1), x0, 185), lines(xs, foot, last(ys))).ink(2)
  p.cols = [...lines(xs, 10, last(ys)), ...lines([x0, 185], 10, foot), ...lines([x0, inner], foot, last(ys))]
  return p.want(lines([10, foot], x0, 185))
}) // 16cff847

ruled("짙게 칠한 머리 열의 칸 사이 흰 틈마다 칠한 열을 건너는 가로선이 나오고, 본문 행 괘선이 맞닿으면 표 폭 한 선이다", 12, (g, s) => {
  const n = g.int(2, 4)
  const x0 = g.int(6, 14)
  const inner = x0 + g.int(35, 65)
  const ys = steps(g, 10, n, 23, 28)
  const v = g.int(40, 100)
  const p = new Sheet(200, 130, s)
  for (let i = 0; i < n; i++) {
    const gap = i && g.int(2, 4)
    p.rect(x0 * s, ys[i] * s + gap, (inner - x0) * s, (ys[i + 1] - ys[i]) * s - gap, v)
  }
  const joined = ys.map((_, i) => i === 0 || i === n || g.chance(0.5))
  const at = (yes: boolean) => ys.filter((_, i) => joined[i] === yes)
  p.want([], lines([inner + 1, 185], 10, last(ys))).ink(2, 0, lines(at(true), inner + 1, 185))
  return p.want([...lines(at(true), x0, 185), ...lines(at(false), x0, inner)])
}) // c86f6c31 fdfcb1f5

ruled("여러 행에 걸쳐 칠한 열에 맞붙은 행 괘선은 저마다 칠한 열 앞까지 나오고 칠한 열을 가르지 않는다", 10, (g, s) => {
  const n = g.int(3, 4)
  const x0 = g.int(6, 14)
  const inner = x0 + g.int(35, 55)
  const ys = steps(g, 10, n, 20, 27)
  const mid = inner + g.int(35, 60)
  const p = new Sheet(200, 130, s)
  p.box(x0, 10, inner - x0, last(ys) - 10, g.int(40, 150)).want([], lines([mid, 185], 10, last(ys))).ink(2).ink(g.int(1, 2), 0, lines(ys, inner, 185), [])
  return p.want([...lines([10, last(ys)], x0, 185), ...lines(ys.slice(1, -1), inner, 185)], lines([x0, inner], 10, last(ys)))
}) // 922c542c

ruled("폭이 같은 두 닫힌 상자를 가운데에서 잇는 선은 20pt 보다 짧아도 나온다. 가장자리 쪽에서 잇는 선과, 옆 테두리가 20pt 보다 짧은 한 행 표를 위아래로 지나는 획은 나오지 않는다", 20, (g, s) => {
  const kind = g.pick(["가운데", "가운데", "가장자리", "한 행 표"])
  const w = g.int(80, 110)
  const right = 10 + w
  const x = Math.round(10 + w * (kind === "가장자리" ? 0.12 : g.num(0.35, 0.65)))
  if (kind === "한 행 표") {
    const foot = 10 + g.int(11, 17)
    return new Sheet(140, 130, s).want(lines([10, foot], 10, right)).ink(g.int(1, s)).ink(g.int(1, s), 0, [], lines([10, x, right], 10, foot))
  }
  const low = 10 + g.int(25, 40)
  const high = low + g.int(11, 15)
  const link = lines([x], low, high)
  const p = new Sheet(140, 130, s).want(lines([10, low, high, high + 50], 10, right), [...lines([10, right], 10, low), ...lines([10, right], high, high + 50)])
  p.ink(g.int(1, s)).ink(g.int(1, s), 0, [], link)
  return kind === "가운데" ? p.want([], link) : p
}) // 9dc5bb75

ruled("겹줄 틈에서 끊긴 머리 칸의 짧은 구분선은 바로 아래에서 같은 x 의 세로 괘선이 시작할 때만 나온다", 14, (g, s) => {
  const n = g.int(1, 3)
  const xs = steps(g, 10, n + 1, 30, Math.floor(170 / (n + 1)))
  const foot = 10 + g.int(11, 15)
  const body = foot + g.int(2, 4)
  const inner = xs.slice(1, -1)
  const p = new Sheet(200, 130, s).want(lines([10, foot, body, 118], 10, last(xs)), lines([10, last(xs)], 10, 118))
  const heads = lines(inner, 10, foot)
  return g.chance(0.7) ? p.want([], [...heads, ...lines(inner, body, 118)]).ink() : p.ink().ink(1, 0, [], heads)
}) // 44ef5aa4

ruled("위아래 괘선까지 20pt 가 안 되는 한 행(17~18pt)의 칸 구분선은 양쪽 칸에 글이 있을 때만 나온다. 가로 획이 붙었거나 행 괘선에 닿지 않는 것은 글자 획이라 나오지 않는다", 30, (g, s) => {
  const foot = 10 + g.int(17, 18)
  // 17pt 행을 2pt 괘선으로 두르면 지금 코드가 틀린다: 배율 2 에서는 구분선을 놓치고, 배율 3 에서는 괘선을 글로 세어 빈 칸도 가른다
  const rule = g.int(1, s === 1 ? 29 - foot : Math.floor((foot === 27 ? 1.7 : 1.4) * s))
  const x = g.int(60, 100)
  const kind = g.pick(["구분선", "구분선", "빈 칸", "가로 획", "뜬 획"])
  const short = kind === "뜬 획" ? 4 : 0
  const tick: Line = [x, 10 + short, foot - short]
  const p = new Sheet(160, 100, s).want(lines([10, foot, 70], 10, 150), lines([10, 150], 10, 70))
  p.ink(rule).ink(g.int(1, s), 0, [], [tick])
  for (const at of kind === "빈 칸" ? [g.pick([25, 115])] : [25, 115]) p.box(at, 14, 20, 8)
  if (kind === "가로 획") p.box(x + 1, 15, 7, 2)
  return kind === "구분선" ? p.want([], [tick]) : p
}, [3, 2, 1]) // 759d811b

ruled("칸 없는 이름 행 사이에 낀 값 행의 짧은 열 괘선은 같은 x 의 긴 세로 괘선이 위아래에 다 있고 행 괘선 안쪽에 설 때만 나온다", 16, (g, s) => {
  const kind = g.pick(["위아래", "위아래", "위만", "아래만", "행 괘선 끝"])
  const xs = steps(g, 10, g.int(2, 4), 35, 55)
  const right = last(xs)
  // 위 행 [10, 40], 이름 행과 값 행이 번갈아 놓인 가운데 [40, foot], 아래 행 [foot, foot + 30]
  const middle = steps(g, 40, 2 * g.int(1, 2) + 1, 12, 16)
  const foot = last(middle)
  const inner = kind === "행 괘선 끝" ? [xs[1]] : xs.slice(1, -1)
  const values = middle.slice(1, -1).flatMap((y, i, at) => i % 2 ? [] : lines(inner, y, at[i + 1]))
  const p = new Sheet(240, 180, s).want(lines([10, 40, foot, foot + 30], 10, right), lines([10, right], 10, foot + 30))
  p.want(lines(middle.slice(1, -1), kind === "행 괘선 끝" ? xs[1] : 10, right))
  if (kind !== "아래만") p.want([], lines(inner, 10, 40))
  if (kind !== "위만") p.want([], lines(inner, foot, foot + 30))
  p.ink().ink(1, 0, [], values)
  return kind === "위아래" ? p.want([], values) : p
}) // 7acbabd8

/** 88×55pt 칸 안에 놓이지만 괘선이 아닌 것 */
const CLUTTER: Array<(p: Sheet, g: Gen, x: number, y: number) => void> = [
  (p, g, x, y) => { p.box(x + 8, y + 10, g.int(25, 72), g.int(8, 35), g.int(40, 240)) }, // 로고
  (p, _, x, y) => { for (let k = 0; k < 24; k++) p.box(x + 6 + k * 2.7, y + 10, 1.7, 10) }, // 글자 줄
  (p, g, x, y) => { p.box(x + 8, y + 20, g.int(5, 18), 1).box(x + 40, y + 20, 1, g.int(5, 18)) }, // 짧은 선
  (p, g, x, y) => { p.box(x + 8, y + 10, g.int(25, 60), 3).box(x + 40, y + 15, 3, g.int(25, 35)) }, // 굵은 획
  (p, g, x, y) => {
    p.box(x + 6, y + 6, 76, 43, g.int(0, 90))
    for (let k = 0; k < 5; k++) p.box(x + 14 + k * 13, y + 9, 7, 37, 255)
  }, // 흰 글자가 든 색 상자
  (p, _, x, y) => { for (let k = 0; k < 27; k++) p.box(x + 1 + k * 3, y + 25, 1, 1) }, // 목차 리더 점
  (p, g, x, y) => { p.ink(1, g.int(206, 235), [[y + 20, x + 5, x + 83]], [[x + 30, y + 5, y + 50]]) }, // 옅은 선
  (p, g, x, y) => { p.box(x + 1, y + 1, 87, 54, g.int(195, 240)) }, // 칸 음영
]
ruled("표 칸 안의 글자·로고·짧은 선·굵은 획·흰 글자가 든 색 상자·리더 점·옅은 선·칸 음영은 괘선이 되지 않는다", 2 * CLUTTER.length, (g, s, i) => {
  const p = new Sheet(196, 130, s).want(lines([10, 65, 120], 10, 186), lines([10, 98, 186], 10, 120))
  for (const x of [10, 98]) for (const y of [10, 65]) if (g.chance(0.7)) CLUTTER[i % CLUTTER.length](p, g, x, y)
  return p.ink()
})

/** 표가 없는 쪽 */
const PLAIN: Array<(g: Gen, s: number) => Sheet> = [
  (g, s) => new Sheet(200, 130, s).box(10, 20, 170, g.int(4, 40), g.int(0, 230)), // 색 띠
  (g, s) => new Sheet(200, 130, s, g.int(226, 244)).box(20, 20, 150, 80, 255), // 색지 위 흰 상자
  (g, s) => { const { p } = grid(g, s, 4, 4); p.ink(1, g.int(206, 235)); p.rows = []; p.cols = []; return p }, // 틀 없는 옅은 격자
  (_, s) => { const p = new Sheet(200, 130, s); dots(p, [50, 20, 170], s, Math.floor(1.3 * s)); return p }, // 떠 있는 점선
  (g, s) => {
    const p = new Sheet(200, 130, s).box(20, 20, 150, 80, g.int(195, 205))
    p.frame(20 * s - 1, 20 * s - 1, 150 * s + 2, 80 * s + 2)
    return p
  }, // 회색으로 채운 외톨이 상자
]
ruled("표가 없는 쪽의 색 띠·색지 위 흰 상자·틀 없는 옅은 격자·떠 있는 점선·회색으로 채운 외톨이 상자는 괘선이 되지 않는다", 4 * PLAIN.length, (g, s, i) =>
  PLAIN[i % PLAIN.length](g, s))

ruled("160dpi 이하 쪽에서 행 괘선 위아래로 2px 떨어져 늘어선 글자 세로 획들은 이어 붙어 세로선이 되지 않는다", 12, g => {
  const s = g.int(100, 160) / 72
  const len = g.int(11, 18)
  const y = 26 + len
  const p = new Sheet(300, 100, s).want(lines([20, y, y + len + 6], 10, 290), lines([10, 290], 20, y + len + 6)).ink(2)
  const top = Math.round(y * s), stroke = Math.floor(len * s)
  for (const x of [60, 120, 180]) p.rect(x * s, top - 2 - stroke, 1, stroke).rect(x * s, top + 4, 1, stroke)
  return p
}) // fdb36a3c

ruled("원근을 편 쪽에서는 길이의 1% 안에서 기운 가는 선도 그은 두께 그대로 한 선으로 나오고, 옵션이 없거나 1% 넘게 기울거나 두께 상한을 넘긴 띠는 나오지 않는다", 16, (g, s, i) => {
  const max = Math.floor(2.5 * s) // 두께 상한 2.5pt
  const t = g.int(3, max - 2)
  const kind = i % 2 ? g.pick(["옵션 없음", "많이 기움", "띠"]) : "기움"
  // 두께를 더하면 상한을 넘고, 어느 화소 줄에서도 선 길이의 70% 를 채우지 못하는 기울기
  const rise = Math.max(max - t + 4, Math.ceil(t / 0.7))
  const len = rise * g.int(100, 115)
  const from = g.int(30, 120)
  const down = g.chance(0.5)
  const size = [(from + len + 30) / s, 100 / s]
  const p = down ? new Sheet(size[1], size[0], s) : new Sheet(size[0], size[1], s)
  const line: Line = [50 / s, from / s, (from + len) / s]
  p.slant(line, kind === "띠" ? max + 1 : t, kind === "띠" ? 0 : g.pick([1, -1]) * (kind === "많이 기움" ? 4 * rise : rise), down)
  if (kind !== "옵션 없음") p.opts = { slopeTolerant: true }
  return kind !== "기움" ? p : down ? p.want([], [line]) : p.want([line])
}) // d3dd222b

prop("픽셀 괘선은 아래가 0 인 PDF 좌표로 옮겨도 자리·길이·두께가 배율만큼 줄 뿐이고 늘 시작이 끝보다 작다", 40, g => {
  const s = g.num(1, 4)
  const h = g.int(200, 900)
  const at = g.int(0, 800)
  const a = g.int(0, 400)
  const b = g.int(420, 800)
  const thicknessPx = g.int(1, 6)
  const [from, to] = g.shuffle([a, b])
  const across = { x1: from, y1: at, x2: to, y2: at + 1, thicknessPx }
  const down = { x1: at, y1: from, x2: at + 1, y2: to, thicknessPx }
  const out = rulingToPdfLines({ horizontals: [across], verticals: [down] }, s, h)
  const mid = (at + 0.5) / s, lineWidth = thicknessPx / s
  assert.deepEqual(out.horizontals, [{ x1: a / s, y1: h - mid, x2: b / s, y2: h - mid, lineWidth }])
  assert.deepEqual(out.verticals, [{ x1: mid, y1: h - b / s, x2: mid, y2: h - a / s, lineWidth }])
})

// ─── 칸 경계에서 글 상자 가르기 ───

/** 선이 가져가는 자리: 두께 절반과 1px, 그리고 반올림 1px */
const room = (thicknessPx: number) => thicknessPx / 2 + 2

prop("칸 경계 세로선은 상자를 위아래로 지나고 선 자리를 빼고도 양 끝에 높이 0.7배가 남으면 상자를 가르고, 0.7배보다 끝에 가깝거나 다 지나지 않으면 가르지 않는다. 조각들은 언제나 원 상자를 겹침 없이 채운다", 150, g => {
  const h = g.int(10, 50)
  const b = { x: g.int(0, 50), y: g.int(0, 50), w: h * g.int(5, 20), h }
  // 양 끝 근처에 하나씩. "틈"은 0.7배는 넘지만 선 자리를 빼면 모자란 곳이라 갈려도 되고 안 갈려도 된다
  const rules = g.shuffle([-1, 1]).slice(g.int(0, 1)).map(side => {
    const kind = g.pick(["안쪽", "안쪽", "틈", "바깥쪽", "짧은 선"])
    const thicknessPx = g.int(1, 4)
    const spare = kind === "틈" ? g.num(0, room(thicknessPx)) : room(thicknessPx) + g.pick([0, g.num(0, h * 0.3)])
    const depth = kind === "바깥쪽" ? h * g.num(0.3, 0.7) : h * 0.7 + spare
    const y1 = kind === "짧은 선" ? b.y + h * g.num(0.3, 0.9) : b.y - g.int(0, 40)
    return { kind, x1: side < 0 ? b.x + depth : b.x + b.w - depth, y1, y2: b.y + h + g.int(0, 40), thicknessPx }
  })
  const parts = splitBoxAtCellRules(b, rules)
  const cuts = rules.filter(r => r.kind === "안쪽")
  const loose = rules.filter(r => r.kind === "틈").length
  assert.ok(parts.length > cuts.length && parts.length <= cuts.length + loose + 1, `조각 ${parts.length}`)
  assert.deepEqual([parts[0].x, last(parts).x + last(parts).w], [b.x, b.x + b.w])
  for (const [i, p] of parts.entries()) {
    assert.deepEqual([p.y, p.h], [b.y, b.h])
    assert.ok(cuts.every(r => p.x > r.x1 || p.x + p.w < r.x1), "선을 품은 조각")
    if (i) assert.ok(p.x > parts[i - 1].x + parts[i - 1].w && p.x - parts[i - 1].x - parts[i - 1].w <= 8, "조각 사이가 선보다 넓다")
  }
}) // 53e495ea

prop("행 경계 가로선은 상자를 좌우로 지나고 선 자리를 빼고도 위아래에 8px·높이 30% 가 남으면 상자를 겹침 없이 둘로 가르고, 8px·30% 보다 끝에 가깝거나 다 지나지 않으면 가르지 않는다", 150, g => {
  const tall = g.chance(0.7) // 낮은 상자는 8px 하한이 걸려 어디에 선이 놓여도 가르지 않는다
  const b = { x: g.int(0, 50), y: g.int(0, 50), w: g.int(60, 300), h: tall ? g.int(28, 120) : g.int(10, 16) }
  const min = Math.max(8, b.h * 0.3)
  const thicknessPx = g.int(1, 4)
  const kind = tall ? g.pick(["가운데", "가운데", "틈", "끝", "짧은 선"] as const) : "끝"
  // "틈"은 최소 높이는 넘지만 선 자리를 빼면 모자란 곳이다. 위쪽 틈에서는 갈려도 되고 안 갈려도 된다.
  // 아래쪽 틈은 만들지 않는다: 지금 코드가 아래 조각을 버린다(높이 100, 두께 2, y 69 → 위 67px 만 남는다)
  const near = min + room(thicknessPx)
  const at = {
    가운데: g.pick([near, b.h - near, g.num(near, b.h - near)]),
    틈: g.num(min, near),
    끝: g.pick([g.num(-10, min), g.num(b.h - min, b.h + 10)]),
  }[kind === "짧은 선" ? "가운데" : kind]
  const reach = kind === "짧은 선" ? g.num(0.2, 0.7) : 1
  const rule = { x1: b.x - g.int(0, 9), x2: b.x + b.w * reach, y1: b.y + at, thicknessPx }
  const parts = splitBoxAtRowRules(b, [rule])
  if (kind === "끝" || kind === "짧은 선") return assert.deepEqual(parts, [b])
  if (kind === "가운데") assert.equal(parts.length, 2)
  assert.deepEqual([parts[0].y, last(parts).y + last(parts).h], [b.y, b.y + b.h])
  for (const p of parts) assert.ok(p.x === b.x && p.w === b.w && p.h >= min)
  if (parts.length > 1) {
    assert.ok(parts[0].y + parts[0].h < rule.y1 && rule.y1 < parts[1].y && parts[1].y - parts[0].y - parts[0].h <= 8)
  }
}) // a23a6ec5

it("양 끝이 직각 방향 괘선에 닿는 선만 칸 경계로 본다", () => {
  const seg = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, thicknessPx: 2 })
  const across = [seg(0, 0, 200, 0), seg(0, 100, 200, 100)]
  const down = [seg(0, 0, 0, 100), seg(200, 0, 200, 100)]
  assert.deepEqual(cellEdgeVerticals({ horizontals: across, verticals: [...down, seg(150, 20, 150, 80), seg(300, 0, 300, 100)] }), down)
  assert.deepEqual(cellEdgeHorizontals({ horizontals: [...across, seg(20, 70, 180, 70)], verticals: down }), across)
})

prop("줄 그림 폭은 원본 비율로 높이 48 에 맞춘 폭의 배율 배를 16~3200 으로 자른 값이고, 눕힌 상자를 돌려 읽은 그림은 쪽을 먼저 돌려 바로 읽은 그림과 같다", 60, g => {
  const long = g.chance(0.1)
  const page = new Paper(long ? 1600 : g.int(30, 200), g.int(30, 60))
  const stretch = g.pick([1, 1.6, 2.2])
  for (let k = 0; k < 6; k++) page.rect(g.int(0, page.w), g.int(0, page.h), g.int(2, 30), g.int(2, 30), g.int(0, 200))
  const x = g.int(0, 8)
  const y = g.int(0, 8)
  const box = { x, y, w: long ? 1500 : g.int(10, page.w - x), h: g.int(8, page.h - y) }
  const rot = g.pick([0, 90, 180, 270] as const)
  const got = lineCrop(page.rgba, page.w, box, rot, undefined, stretch)
  const [w, h] = rot % 180 ? [box.h, box.w] : [box.w, box.h]
  assert.equal(got.w, Math.min(3200, Math.max(16, Math.round(w * 48 * stretch / h))))
  assert.equal(got.rgb.length, got.w * 48 * 3)
  if (!rot) return
  const right = page.w - x - box.w
  const bottom = page.h - y - box.h
  const turned = rotateQuarter(page.rgba, page.w, page.h, rot)
  const at = rot === 90 ? { x: y, y: right } : rot === 180 ? { x: right, y: bottom } : { x: bottom, y: x }
  assert.ok(Buffer.from(got.rgb).equals(lineCrop(turned.rgba, turned.width, { ...at, w, h }, 0, undefined, stretch).rgb), `${rot}° 로 돌린 그림이 다르다`)
}) // c4cbdffd

// ─── PDF 선 다듬기 ───

const H = (y: number, x1: number, x2: number, lineWidth = 0.5): LineSegment => ({ x1, y1: y, x2, y2: y, lineWidth })
const V = (x: number, y1: number, y2: number): LineSegment => ({ x1: x, y1, x2: x, y2, lineWidth: 0.5 })

prop("한 행에서 함께 끊긴 세로선 셋 이상은 끊긴 열 사이 칸마다 글이 있을 때만 위아래로 이어진다. 한 칸이라도 비거나 글이 열 경계를 넘으면 합친 칸이라 그대로다", 60, g => {
  const xs = steps(g, 50, g.int(2, 5), 60, 110)
  const [y0, y1, y2, y3] = steps(g, 300, 3, 14, 38)
  const broken = xs.flatMap(x => [V(x, y0, y1), V(x, y2, y3)])
  const cells = xs.slice(1).map((x, i) => ({ x: xs[i] + 8, y: (y1 + y2) / 2 - 5, w: x - xs[i] - 16, h: 10, fontSize: 10 }))
  const kind = g.pick(["찬 행", "찬 행", "빈 칸", "넘는 글"])
  const at = g.int(0, cells.length - 1)
  if (kind === "빈 칸") cells.splice(at, 1)
  if (kind === "넘는 글") cells[at].w += 20
  const out = bridgeSkippedRowVerticals([y0, y1, y2, y3].map(y => H(y, xs[0], last(xs))), broken, cells)
  assert.deepEqual(out.slice(0, broken.length), broken)
  assert.deepEqual(out.slice(broken.length), kind === "찬 행" ? xs.map(x => V(x, y0, y3)) : [])
}) // 75dc2b29

prop("여러 행을 비운 띠에서 함께 끊긴 세로선 셋 이상은 띠 안에 칸마다 끊어 그은 행 괘선이 있을 때만 위아래로 이어진다. 표 폭 괘선 하나뿐이거나 띠가 비었거나 120pt 를 넘으면 딴 표라 그대로다", 60, g => {
  const kind = g.pick(["이음", "이음", "통 괘선", "빈 띠", "먼 표", "두 열"])
  const xs = steps(g, 50, kind === "두 열" ? 1 : g.int(2, 5), 60, 110)
  const y0 = 100
  const y1 = y0 + g.int(20, 40)
  const y2 = y1 + (kind === "먼 표" ? g.int(122, 160) : g.int(15, 118))
  const y3 = y2 + g.int(20, 40)
  const broken = g.shuffle(xs.flatMap(x => [V(x, y0, y1), V(x + g.num(-0.5, 0.5), y2, y3)]))
  const mid = (y1 + y2) / 2
  const at = xs[Math.max(1, g.int(1, xs.length - 2))]
  const inside = kind === "빈 띠" ? [] : kind === "통 괘선" ? [H(mid, xs[0], last(xs))] : [H(mid, xs[0], at), H(mid, at, last(xs))]
  const added = bridgeSplitColumnVerticals([H(y0, xs[0], last(xs)), ...inside, H(y3, xs[0], last(xs))], broken).slice(broken.length).sort((a, b) => a.x1 - b.x1)
  assert.deepEqual(added.map(l => [Math.round(l.x1), l.y1, l.y2]), kind === "이음" ? xs.map(x => [x, y0, y3]) : [])
})

prop("머리 묶음 아래 가로선에서 멈춘 세로선은 왼쪽 칸 글이 그 가로선의 연장선에 걸칠 때만 위 가로선까지 늘어난다. 늘릴 자리를 가로지르는 글이 있거나 아래로 행 괘선 둘을 지나지 않으면 그대로고, 다른 세로선은 바뀌지 않는다", 100, g => {
  const top = 700
  const mid = top - g.int(12, 18)
  const rows = steps(g, mid - g.int(16, 24), g.int(0, 7), -35, -25)
  const foot = last(rows) - 5
  const x = steps(g, 60, 5, 40, 90)
  const at = g.int(1, 3)
  const h = g.int(8, 12)
  const verticals = x.map((v, i) => V(v, foot, i === at ? mid : top))
  const text = (x1: number, x2: number, y: number) => ({ x: x1, y, w: x2 - x1, h })
  const straddles = g.chance(0.6)
  const crossed = g.chance(0.3)
  const items = [text(x[at - 1] + 3, x[at] - 3, straddles ? mid - h * g.num(0.2, 0.8) : mid - h - g.num(0, 4))]
  if (crossed) items.push(text(x[at] - 20, x[at] + 20, mid + 3))
  if (at > 1) items.push(text(x[at - 2] + 3, x[at - 1] - 3, mid - h / 2)) // 바로 왼쪽 칸이 아닌 글
  const out = extendStraddledVerticals([H(top, x[0], last(x)), H(mid, x[at], last(x)), ...rows.map(y => H(y, x[0], last(x)))], verticals, items)
  assert.deepEqual(out, straddles && !crossed && rows.length > 1 ? verticals.map((v, i) => i === at ? V(v.x1, foot, top) : v) : verticals)
}) // c59fb42a

/** 표마다 열린 좌우 변에 새로 그은 세로선의 [가로 자리, 아래, 위] */
const closed = (rules: LineSegment[], inner: LineSegment[], ocr = false) => {
  const added = closeOpenTableEdges(rules, inner, ocr).slice(inner.length)
  return added.map(l => [l.x1, l.y1, l.y2]).sort((a, b) => a[1] - b[1] || a[0] - b[0])
}

prop("폭이 같은 두 표가 위아래로 놓이면 좌우 변은 표마다 따로 닫힌다. 사이를 지나는 세로선이 표 폭 안에 있거나 한쪽 괘선이 셋보다 적으면 한 표다", 80, g => {
  const low = steps(g, 100, g.int(2, 4), 15, 22)
  const kind = g.pick(["두 표", "두 표", "여백선", "병합 행", "외톨이 선"])
  const high = steps(g, last(low) + g.int(60, 90), kind === "외톨이 선" ? 0 : g.int(2, 4), 15, 22)
  const ys = [...low, ...high]
  const spans = [[low[0], last(low)], [high[0], last(high)]]
  const whole = [[low[0], last(high)]]
  const one = kind === "병합 행" || kind === "외톨이 선"
  const inner = (one ? whole : spans).map(([a, b]) => V(g.int(200, 400), a, b))
  if (kind === "여백선") inner.push(V(g.int(40, 85), low[0] - 20, last(high) + 20))
  assert.deepEqual(closed(ys.map(y => H(y, 100, 500)), inner), (one ? whole : spans).flatMap(([a, b]) => [[100, a, b], [500, a, b]]))
})

/** 위 표(윗변·안쪽·아랫변)와 아래 표 가로선 여섯의 굵기. 두 표가 저마다 굵은 테두리와 가는 안쪽 선 한 벌일 때만 따로 닫힌다 */
const RULE_SETS: Record<string, { apart: boolean; widths: (bold: number) => number[] }> = {
  "두 벌": { apart: true, widths: bold => [bold, 0.72, bold, bold, 0.72, bold] },
  "같은 굵기": { apart: false, widths: () => [1, 1, 1, 1, 1, 1] },
  "아랫변이 가는 벌": { apart: false, widths: bold => [bold, 0.72, 0.72, bold, 0.72, bold] },
  "안쪽이 굵은 벌": { apart: false, widths: bold => [bold, bold, bold, bold, 0.72, bold] },
}

prop("표 사이 간격이 본문 행보다 좁아도 위아래 표가 저마다 굵은 테두리와 가는 안쪽 선 한 벌이면 따로 닫히고, 굵기가 같거나 한쪽 벌이 깨지거나 안쪽 선도 굵으면 한 표로 닫힌다", 60, g => {
  const { apart, widths } = RULE_SETS[g.pick(["두 벌", ...Object.keys(RULE_SETS)])]
  const low = [80, 80 + g.int(200, 280)]
  low.push(low[1] + g.int(14, 20))
  const high = [low[2] + g.int(50, 80)]
  high.push(high[0] + g.int(200, 280))
  high.push(high[1] + g.int(14, 20))
  const thick = widths(g.num(1.2, 1.8))
  const rules = [...low, ...high].map((y, i) => H(y, 100, 500, thick[i]))
  const inner = [V(300, low[0], low[2]), V(300, high[0], high[2])]
  if (apart && g.chance(0.5)) { // 첫 열이 열린 안쪽 행 괘선 묶음도 표 사이를 넘지 않는다
    rules.push(...[low[0] + 40, low[0] + 60, high[0] + 20, high[0] + 40, high[0] + 60].map(y => H(y, 120, 500, 0.72)))
    const got = closed(rules, inner)
    return assert.ok(got.every(([, from, to]) => to <= low[2] || from >= high[0]), JSON.stringify(got))
  }
  const spans = apart ? [[low[0], low[2]], [high[0], high[2]]] : [[low[0], high[2]]]
  assert.deepEqual(closed(rules, inner), spans.flatMap(([from, to]) => [[100, from, to], [500, from, to]]))
})

prop("돌리지 않은 OCR 쪽에서는 같은 폭 이웃 상자의 세로변이 변 근처에 있어도 두 행 이상인 본문 띠의 양쪽 변이 본문 높이만큼 닫힌다", 80, g => {
  const x1 = g.int(40, 80)
  const x2 = g.int(480, 550)
  const ys = steps(g, g.int(100, 300), g.int(3, 5), 30, 60)
  const top = last(ys)
  const low = top + g.int(3, 7)
  const high = low + g.int(18, 26)
  const verticals = [V(x1 + g.int(50, 90), ys[0], top), V(g.int(250, 400), ys[0], top), V(x1 + 1, low, high), V(x2 - 1, low, high)]
  const rules = [...ys, low, high].map(y => H(y, x1, x2))
  assert.deepEqual(closed(rules, verticals, true), [[x1 + 1, ys[0], top], [x2 - 1, ys[0], top]])
  assert.deepEqual(closed(rules, verticals), []) // 글자층 쪽은 변이 닫힌 것으로 본다
}) // d516adec

prop("같은 자리에 촘촘히 쌓인 가는 선은 음영이라 사라지고, 그 위아래에 굵기·간격·긋는 방식이 다른 선은 테두리라 남는다", 60, g => {
  const n = g.int(8, 26)
  const pitch = g.num(0.4, 0.6)
  const at = 100
  const kind = g.pick(["없음", "굵기", "간격", "획"])
  const flat = g.chance(0.5)
  const width = kind === "획" ? 0.75 : 0.1
  const line = (p: number, lineWidth: number, fromFill?: boolean): LineSegment =>
    ({ ...(flat ? H(p, 100, 500) : V(p, 100, 500)), lineWidth, ...(fromFill === undefined ? {} : { fromFill }) })
  const stack = g.shuffle(Array.from({ length: n }, (_, i) => line(at + i * pitch, width, kind === "획" || undefined)))
  const off = kind === "간격" ? g.num(1.3, 1.9) : g.num(0.6, 1.9)
  const ends = kind === "없음" ? [] : [at - off, at + (n - 1) * pitch + off]
  const edges = ends.map(p => line(p, kind === "굵기" ? 0.75 : width, kind === "획" ? false : undefined))
  const out = preprocessLines(flat ? [...stack, ...edges] : [], flat ? [] : [...edges, ...stack])
  const kept = flat ? out.horizontals : out.verticals
  assert.deepEqual(kept.map(l => flat ? l.y1 : l.x1).sort((a, b) => a - b), edges.map(l => flat ? l.y1 : l.x1))
})

/** 채움 사각형 [x, y, w, h] 여럿을 한 경로로 칠한 PDF 연산을 모은다 */
function painter() {
  const ops: number[] = [], args: unknown[][] = []
  return {
    color(...rgb: number[]) { ops.push(OPS.setFillRGBColor); args.push(rgb) },
    fill(...boxes: number[][]) {
      ops.push(OPS.constructPath, OPS.fill)
      args.push([boxes.map(() => OPS.rectangle), boxes.flat()], [])
    },
    read: (onFill?: Parameters<typeof extractLines>[2]) => extractLines(ops, args, onFill),
  }
}

prop("같은 색으로 먼저 칠한 채움 안에 0.5pt 여유로 든 얇은 채움은 보이지 않아 괘선이 아니고, 색이 다르거나 여유를 벗어나거나 한 경로로 함께 칠한 것은 괘선이다. 먼저 칠한 것이 몇이든 같다", 24, g => {
  const pdf = painter()
  const many = g.pick([0, 0, 300])
  const wide = g.chance(0.3)
  const want: number[][] = []
  if (wide) pdf.fill([-2000, -2000, 9000, 9000]) // 쪽 바탕
  for (let i = 0; i < many; i++) pdf.fill([3000 + i % 20 * 9, Math.floor(i / 20) * 9, 5, 5])
  for (let k = 0; k < 8; k++) {
    const x = g.int(-900, 900)
    const y = 100 * k - 300 + g.int(0, 30)
    const w = g.pick([g.int(20, 60), g.int(700, 900)])
    const h = g.pick([8, 60])
    const kind = g.pick(["안", "안", "왼쪽 밖", "오른쪽 밖", "위쪽 밖", "다른 색", "한 경로"])
    const out = g.chance(0.5) ? 0.625 : 3
    const left = kind === "왼쪽 밖" ? out : 0.5
    const right = kind === "오른쪽 밖" ? out : g.pick([0.5, -3])
    // 안쪽은 아랫변이나 윗변이 딱 0.5pt 넘는 자리까지다
    const low = kind === "위쪽 밖" ? h - 0.5 + out : g.pick([-0.5, 3, h])
    const thin = [x - left, y + low, left + w + right, 0.5]
    if (kind === "한 경로") pdf.fill([x, y, w, h], thin); else pdf.fill([x, y, w, h])
    if (kind === "다른 색") pdf.color(0, 0, 180)
    if (kind !== "한 경로") pdf.fill(thin)
    if (kind === "다른 색") pdf.color(0, 0, 0)
    if (kind === "다른 색" || kind !== "안" && !wide) want.push([thin[0], thin[1] + 0.25, thin[0] + thin[2]])
  }
  // 두꺼운 채움의 윤곽은 정수 자리에 있다
  assert.deepEqual(pdf.read().horizontals.filter(l => l.y1 % 1).map(l => [l.x1, l.y1, l.x2]), want)
})

it("작은 채움이 많아도 채움마다 먼저 칠한 것을 모두 다시 읽지 않는다", () => {
  const pdf = painter(), count = 2048
  let reads = 0
  for (let i = 0; i < count; i++) pdf.fill([i % 64 * 9, Math.floor(i / 64) * 9, 5, 5])
  const { fillRects } = pdf.read(r => {
    assert.ok(!Array.isArray(r))
    const { x1 } = r
    Object.defineProperty(r, "x1", { get() { reads++; return x1 } })
  })
  assert.equal(fillRects.length, count)
  assert.ok(reads < count * 256, `왼쪽 좌표를 ${reads}번 읽음`)
})

// ─── 쪽 테두리와 단 구분선 ───

/** 595×842 쪽의 글 상자. y 는 아래에서 잰 글 밑 자리 */
const text = (t: string, x: number, y: number, w: number): OcrItem => ({ text: t, x, y: 842 - y - 12, w, h: 12, confidence: 0.95 })

prop("쪽 넓이의 절반을 넘는 테두리는 안에 표가 들어 있어도 표가 아니다. 본문은 표 밖에 남고 안쪽 표는 첫 열까지 온전하다", 12, g => {
  const x1 = g.int(30, 42)
  const x2 = g.int(552, 565)
  const rows = g.int(2, 3)
  const ys = steps(g, g.int(55, 65), rows, 60, 80)
  const table = [[x1 + 1, x1 + g.int(110, 130), x1 + g.int(290, 320), 549]]
  const tops = [ys]
  const horizontals = [H(43, x1, x2), H(794, x1, x2), ...ys.map(y => H(y, x1 + 1, 549))]
  const verticals = [V(x1, 43, 794), V(x2, 43, 794), ...table[0].slice(1).map(x => V(x, ys[0], last(ys)))]
  if (g.chance(0.5)) { // 테두리에 안 닿는 표가 위쪽에 하나 더 있다
    const upper = steps(g, 660, 3, 28, 38), cols = [x1 + 20, g.int(200, 380), x2 - 20]
    table.push(cols); tops.push(upper)
    horizontals.push(...upper.map(y => H(y, cols[0], cols[2]))); verticals.push(...cols.map(x => V(x, 660, last(upper))))
  }
  const items: OcrItem[] = []
  const want = table.map((cols, t) => tops[t].slice(1).map((_, r) => cols.slice(1).map((_, c) => `칸${t}${r}${c}`)))
  want.forEach((cells, t) => cells.forEach((row, r) => row.forEach((name, c) => items.push(text(name, table[t][c] + 14, tops[t][r] + 10, 60)))))
  for (let y = last(ys) + 40, i = 0; y < 640; y += 28, i++) items.push(text(`본문${i} 위탁 사업의 내용을 다음과 같이 공고합니다`, x1 + 14, y, 470))
  const blocks = ocrItemsToBlocks(items, 1, 595, 842, 1, { horizontals, verticals })
  const tables = blocks.flatMap(b => b.table ? [b.table.cells.map(r => r.map(c => c.text.trim()))] : [])
  assert.deepEqual(tables, want.map(cells => cells.reverse()).reverse())
  assert.ok(blocks.some(b => !b.table && b.text?.includes("본문0")))
})

prop("쪽 가운데를 길게 내리긋는 세로 괘선은 글이 적어도 두 단을 가른다. 왼쪽 단을 다 읽은 뒤 오른쪽 단을 읽는다", 12, g => {
  const x = g.int(270, 320)
  const top = g.int(690, 720)
  const n = g.int(4, 7)
  const names: string[] = []
  const items = [text("시험 문제지", 220, 790, 150), text("저작권 안내", 330, 20, 200)]
  for (const [side, from] of [["왼", 45], ["오", x + 14]] as const) for (let i = 0; i < n; i++) {
    names.push(`${side}${i}`)
    items.push(text(`${side}${i} ${g.word(4)}`, from + g.int(0, 8), top - 40 - i * g.int(38, 42), g.int(90, 200)))
  }
  const rules = { horizontals: [H(top, 60, 535)], verticals: [V(x, 60, top)] }
  const blocks = ocrItemsToBlocks(items.sort((a, b) => a.y - b.y), 1, 595, 842, 1, rules)
  assert.deepEqual(blocks.map(b => b.text).join("\n").match(/[왼오]\d/g), names)
})

// ─── 쪽 바로 세우기 ───

/** 글줄 쪽. 높이 y 의 줄은 시계 방향으로 tilt(y)° 기울고, 줄 폭은 여백 안쪽의 len 배다 */
function textPage(w: number, h: number, tilt: (y: number) => number, { count = 99, len = 1, pitch = 30 } = {}) {
  const p = new Paper(w, h)
  for (let i = 0, y = 50; i < count && y < h - 50; i++, y += pitch) {
    const slope = Math.tan(tilt(y) * Math.PI / 180)
    for (let x = 40; x < 40 + (w - 80) * len; x += 14) p.rect(x, y + (x - w / 2) * slope, 10, pitch * 0.4)
  }
  return p
}
const near = (got: number, want: number, by: number, what: string) => assert.ok(Math.abs(got - want) <= by, `${what}: ${got} (기대 ${want.toFixed(2)})`)

prop("쪽을 돌리면 화소마다 가운데를 축으로 되돌아간 자리의 색이 채널별로 나오고 넣은 그림 밖은 흰색이다. 캔버스를 넓히는 회전은 네 귀퉁이까지 담는다", 12, (g, i) => {
  const [w, h] = [g.int(30, 60), g.int(30, 60)]
  const page = new Paper(w, h)
  const deg = g.num(-60, 60)
  const t = deg * Math.PI / 180
  const wide = i % 2 > 0
  // 두 방향으로 고르게 변하는 색은 두 화소 사이 값도 식으로 정해진다
  const slopes = [[2, 1], [1, 2], [-1, 2]]
  const color = (c: number, x: number, y: number) => 65 + slopes[c][0] * x + slopes[c][1] * y
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) page.rgba[(y * w + x) * 4 + c] = color(c, x, y)
  const out = wide ? rotateRgbaExpand(page.rgba, w, h, deg) : { rgba: rotateRgba(page.rgba, w, h, deg), width: w, height: h }
  if (wide) {
    assert.deepEqual([out.width, out.height], [w * Math.cos(t) + h * Math.abs(Math.sin(t)), w * Math.abs(Math.sin(t)) + h * Math.cos(t)].map(Math.ceil))
  }
  for (let y = 0; y < out.height; y++) for (let x = 0; x < out.width; x++) {
    const dx = x - (out.width - 1) / 2
    const dy = y - (out.height - 1) / 2
    const sx = Math.cos(t) * dx - Math.sin(t) * dy + (w - 1) / 2
    const sy = Math.sin(t) * dx + Math.cos(t) * dy + (h - 1) / 2
    const inside = sx >= 0 && sy >= 0 && sx < w - 1 && sy < h - 1
    const got = out.rgba.subarray((y * out.width + x) * 4, (y * out.width + x) * 4 + 4)
    assert.ok(got[3] === 255 && [0, 1, 2].every(c => Math.abs(got[c] - (inside ? color(c, sx, sy) : 255)) <= 1), `(${x}, ${y}) ${got}`)
  }
})

prop("고르게 기운 글줄 쪽은 그 각만큼 되돌려 바로 서고, 바로 선 쪽은 넣은 그림 그대로 나온다", 6, (g, i) => {
  const angle = i % 3 ? g.pick([-1, 1]) * g.num(0.5, 4.5) : 0
  const [w, h] = [g.int(320, 440), g.int(400, 500)]
  const page = textPage(w, h, () => angle)
  const out = deskewPage(page.rgba, w, h)
  near(estimateSkew(page.rgba, w, h).angle, angle, 0.2, "잰 각")
  assert.equal(estimateSkewField(page.rgba, w, h), null)
  assert.equal(out.dewarp, undefined)
  if (!angle) return assert.ok(out.rgba === page.rgba && out.angle === 0)
  near(out.angle, angle, 0.2, "돌린 각")
  near(estimateSkew(out.rgba, w, h).angle, 0, 0.2, "남은 각")
})

prop("글줄이 셋 미만인 그림은 뾰족함이 1.05 에 못 미치면 넣은 그림 그대로고, 뚜렷이 기울었으면 바로 선다", 14, g => {
  const [w, h] = [600, g.int(300, 500)]
  const count = g.int(1, 2)
  const angle = g.pick([-1, 1]) * g.pick([g.num(0.3, 0.55), g.num(0.3, 0.55), g.num(2, 4)])
  const page = textPage(w, h, () => angle, { count, len: g.num(0.45, 0.6), pitch: 34 })
  const est = estimateSkew(page.rgba, w, h), out = deskewPage(page.rgba, w, h)
  assert.equal(est.lines, count)
  if (est.gain < 1.05) assert.ok(out.rgba === page.rgba && out.angle === 0, JSON.stringify(est))
  else near(estimateSkew(out.rgba, w, h).angle, 0, 0.25, "남은 각")
}) // ec6d1f63

// 아래쪽이 1.15° 보다 덜 기운 쪽(위 2.5°, 아래 -0.7°)은 지금 코드로 펴면 맨 아래 띠에 0.6~1.2° 가 남을 때가 있다
prop("위는 2.3~3.2°, 아래는 반대로 1.2~1.7° 기운 쪽은 펴고 나면 네 띠가 모두 0.3° 안으로 선다. 3° 넘게 더 돌아간 쪽은 회전각과 펴기를 함께 싣는다", 4, (g, i) => {
  const [w, h] = [1000, 1200]
  const top = g.num(2.3, 3.2)
  const foot = -g.num(1.2, 1.7)
  const turn = i % 2 ? g.num(3, 4) : 0
  const tilt = (y: number) => top + (foot - top) * y / h
  const page = textPage(w, h, tilt, { pitch: 34 }).rgba
  const out = deskewPage(turn ? rotateRgba(page, w, h, -turn) : page, w, h)
  const field = out.dewarp!
  for (let k = 0; k < 4; k++) near(estimateSkew(out.rgba.subarray(k * h * w, (k + 1) * h * w), w, h / 4).angle, 0, 0.3, `띠 ${k}`)
  if (turn) {
    assert.ok(field)
    return near(out.angle, turn + (top + foot) / 2, (top - foot) / 2, "돌린 각") // 맨 위 줄과 맨 아래 줄의 각 사이다
  }
  assert.equal(out.angle, 0)
  for (const [y, angle] of field.knots) near(angle, tilt(y), 0.5, `기준점 ${y}`)
  for (let k = 0; k < 200; k++) { // 편 화소 (x, y) 는 넣은 그림의 (x, y + (x − cx)·tanθ(y)) 두 화소 사이 값이다
    const x = g.int(0, w - 1)
    const y = g.int(80, h - 80)
    const from = Math.floor(y + (x - field.cx) * Math.tan(fieldAngle(field, y) * Math.PI / 180))
    const pair = [from, from + 1].map(v => page[(v * w + x) * 4])
    const got = out.rgba[(y * w + x) * 4]
    assert.ok(got >= Math.min(...pair) && got <= Math.max(...pair), `(${x}, ${y})`)
  }
}) // 2ba83f74

it("띠 각이 위아래로 오르내리는 쪽은 원근이 아니라 펴지 않는다", () => {
  assert.equal(estimateSkewField(textPage(800, 1000, y => y > 350 && y < 650 ? 2 : 0).rgba, 800, 1000), null)
})

prop("높이에 따라 고르게 변하는 기울기에 0.1° 씩 흔들린 기준점 셋 이상을 주면 한 직선 펴기의 각은 쪽 맨 위부터 맨 아래까지 실제 각과 0.3° 안이다. 부호가 갈리지 않거나 직선에서 벗어난 기준점이면 없다", 150, g => {
  const h = g.int(800, 4000)
  const [a, b] = [g.num(0.8, 4), -g.num(0.8, 4)]
  const sign = g.pick([1, -1])
  const at = [0.14, 0.3, 0.43, 0.57, 0.71, 0.86].filter((_, i) => i % 5 === 0 || g.chance(0.7))
  const angle = (y: number) => sign * (a + (b - a) * y / (h - 1))
  const kind = g.pick(["곧음", "곧음", "한쪽", "꺾임"])
  const shift = kind === "한쪽" ? sign * 5 : 0
  const knots = at.map((q): [number, number] => [q * h, angle(q * h) + shift + g.num(-0.1, 0.1)])
  if (kind === "꺾임") knots[1][1] += 4
  const field = linearSkewField({ cx: 500, knots }, h)
  if (kind !== "곧음" || knots.length < 3) return assert.equal(field, null)
  for (const y of [0, h / 2, h - 1]) near(fieldAngle(field!, y), angle(y), 0.3, `높이 ${y}`)
}) // cca2bbf8

it("펴기 평균각이 1° 안이어야 세로 괘선까지 선 쪽이고, 줄 묶음은 편 쪽에만 펴기를 싣는다", () => {
  const field = (top: number, foot: number): SkewField => ({ cx: 500, knots: [[0, top], [999, foot]] })
  assert.deepEqual([undefined, field(3.5, -3.3), field(4.3, 0.6)].map(f => verticalsStraightened(f, 1000)), [false, true, false])
  assert.deepEqual(pageLines(1, 600, 800, 3, 0, [], [], false, field(1.5, -0.5)).dewarp, field(1.5, -0.5))
  assert.ok(!("dewarp" in pageLines(1, 600, 800, 3, 0, [])))
})

/** 어두운 책상 한가운데 놓인 영수증을 시계 방향으로 angle° 돌려 찍은 그림. 품명·수량·금액이 좁은 열 셋에 서서 글줄보다 열이 뚜렷하다 */
function receipt(g: Gen, angle: number) {
  const table = new Paper(1000, 1200, 60).rect(300, 250, 400, 700, 255)
  const columns = [[340, g.int(60, 80)], [500, g.int(25, 35)], [610, 50]]
  for (let y = 300; y < 900; y += 30) for (const [x, w] of columns) table.rect(x, y, w, 12)
  for (let p = 3; p < table.rgba.length; p += 4) table.rgba[p] = 254 // 돌리며 넓힌 귀퉁이(255)와 가른다
  const shot = rotateRgbaExpand(table.rgba, 1000, 1200, -angle)
  for (let p = 0; p < shot.rgba.length; p += 4) if (shot.rgba[p + 3] === 255) shot.rgba.fill(60, p, p + 3) // 귀퉁이도 책상이다
  return shot
}
/** 흰 바탕 글줄 쪽을 시계 방향으로 angle° 돌린 그림 */
const tilted = (angle: number) => rotateRgbaExpand(textPage(300, 420, () => 0).rgba, 300, 420, -angle)

prop("흰 바탕 쪽은 5° 안에서 기울면 그대로 두고 10~70° 기울면 사진으로 보고 그 각만큼 돌려 세운다. 어두운 책상 위 영수증은 조금만 기울어도 세우고 글자 둘레만 잘라 낸다", 8, (g, i) => {
  const desk = i % 2 > 0
  const slight = i % 4 > 1
  // 흰 바탕 쪽이 72° 넘게 기울면 각은 맞게 재고도 세우지 않는다. 5° 안에서 재는 쪽 기울기가 직각에 가까운 각을 글줄로 봐서다
  const angle = g.pick([-1, 1]) * (slight ? g.pick([0, g.num(2, 4), g.num(2, 4)]) : g.pick([g.num(10, 15), g.num(10, desk ? 85 : 70)]))
  const page = desk ? receipt(g, angle) : tilted(angle)
  near(estimateWideSkew(page.rgba, page.width, page.height).angle, angle, 0.4, "잰 각")
  const out = straightenPhoto(page.rgba, page.width, page.height)
  if (slight && !desk) return assert.equal(out, null)
  assert.ok(out, `${angle.toFixed(2)}° 기운 그림을 세우지 않음`)
  near(out.angle, angle, 0.4, "돌린 각")
  near(estimateSkew(out.rgba, out.width, out.height).angle, 0, 0.4, "남은 각")
  if (desk) for (const [size, ink] of [[out.width, 320], [out.height, 582]]) assert.ok(size >= ink && size <= ink + 70, `${size} (글자 영역 ${ink})`)
})

it("거의 눕힌 쪽도 넓은 범위에서 그 각을 잰다", () => {
  for (const angle of [-86, 80, 86]) {
    const page = tilted(angle)
    near(estimateWideSkew(page.rgba, page.width, page.height).angle, angle, 0.3, "잰 각")
  }
})

/** 3×5 획으로 찍은 글자 아홉 */
const GLYPHS = [
  [6, 5, 5, 5, 6], [6, 5, 6, 5, 5], [2, 5, 7, 5, 5], [7, 4, 6, 4, 4], [7, 2, 2, 2, 2],
  [3, 4, 4, 4, 3], [2, 5, 5, 5, 2], [6, 5, 6, 4, 4], [5, 5, 2, 2, 2],
]

prop("등록한 삽화 안의 화소는 짙은 사선 문구를 밝힐 때도 하나도 바뀌지 않고, 삽화 밖은 삽화가 없을 때와 똑같이 밝아진다", 6, g => {
  const page = new Paper(600, 600)
  // 글자 차례를 마구 섞으면 스물에 하나쯤은 사선 문구로 알아보지 못해 아무것도 밝히지 않는다. 그래서 돌리거나 뒤집기만 한다
  const turn = g.int(0, 8)
  const glyphs = [...GLYPHS.slice(turn), ...GLYPHS.slice(0, turn)]
  if (g.chance(0.5)) glyphs.reverse()
  for (let y = 0; y < 600; y++) for (let x = 0; x < 600; x++) { // 글자를 사선으로 늘어놓는다
    const u = x + y - 150
    const v = x - y + 40
    const glyph = glyphs[Math.floor(u / 100)]
    if (glyph && v >= 0 && v < 80 && glyph[Math.floor(v / 16)] & (4 >> Math.floor(u % 100 / 25))) page.rect(x, y, 1, 1, 127)
  }
  for (let y = 112; y < 496; y += 24) for (let x = 24; x < 576; x += 26) page.rect(x, y, 8, 1, 24)
  const w = g.int(100, 150)
  const h = g.int(100, 150)
  const x = g.int(50, 250 - w)
  const y = g.int(Math.max(50, x - 60), Math.min(250 - h, x + 60))
  const art = new PageArtwork(300, 300)
  assert.ok(art.prepare([{ x1: x, y1: 300 - y - h, x2: x + w, y2: 300 - y }]))
  const plain = new WatermarkFilter().apply(page.rgba, 600, 600, "export")
  const out = new WatermarkFilter().apply(page.rgba, 600, 600, "export", undefined, art)
  const cleared = { inside: 0, outside: 0 } // 삽화가 없으면 밝아지는 화소
  for (let k = 0; k < out.length; k++) {
    const px = Math.floor(k / 4) % 600
    const py = Math.floor(k / 2400)
    const inside = px >= 2 * x && px < 2 * (x + w) && py >= 2 * y && py < 2 * (y + h)
    if (plain[k] > page.rgba[k]) cleared[inside ? "inside" : "outside"]++
    assert.equal(out[k], (inside ? page.rgba : plain)[k], `${inside ? "삽화 안" : "삽화 밖"} (${px}, ${py})`)
  }
  assert.ok(cleared.inside > 1500 && cleared.outside > 1500, JSON.stringify(cleared))
}) // 43f17131
