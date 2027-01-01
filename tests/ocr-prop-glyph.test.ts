/** OCR 글자 되살리기 규칙: 모델이 빠뜨리거나 바꿔 읽은 기호를 그 자리 잉크 모양으로, 남은 표기는 글의 앞뒤로 고친다 */

import { it } from "node:test"
import assert from "node:assert/strict"
import { type Gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { OcrEngine } from "../src/ocr/engine.js"
import { restoreGlyphs, ringGlyph, trimInklessEnds } from "../src/ocr/glyph-restore.js"
import { inkStats, leadingBullet } from "../src/ocr/line-split.js"
import { dropNestedFragments, isDotFragment, joinLeaderItems, restoreBulletItems, restoreSymbols } from "../src/ocr/postprocess.js"

// ─── 글줄 그리기 ───

/** 글자 칸 하나에 그리는 펜. 자리와 길이는 모두 글자 높이의 배고 왼쪽 위가 (0, 0), mid 가 칸 가운데다 */
class Pen {
  constructor(readonly p: Paper, readonly x: number, readonly y: number, readonly w: number, readonly h: number, readonly mid = w / 2) {}
  rect(x: number, y: number, w: number, h: number, v = 0) { this.p.rect(this.x + x * this.h, this.y + y * this.h, w * this.h, h * this.h, v); return this }
  /** 가운데가 (x, y) 인 네모. 획 t 를 주면 속이 빈다 */
  square(size: number, t = 0, x = this.mid, y = 0.5, v = 0): this { this.rect(x - size / 2, y - size / 2, size, size, v); return t ? this.square(size - 2 * t, 0, x, y, 255) : this }
  /** 가운데가 (x, y) 인 원. 획 t 를 주면 속이 빈다 */
  ring(size: number, t = 0, x = this.mid, y = 0.5, v = 0): this { this.p.ring(this.x + x * this.h, this.y + y * this.h, size / 2 * this.h, undefined, v); return t ? this.ring(size - 2 * t, 0, x, y, 255) : this }
  line(x1: number, y1: number, x2: number, y2: number, t = 2) { this.p.stroke(this.x + x1 * this.h, this.y + y1 * this.h, this.x + x2 * this.h, this.y + y2 * this.h, t); return this }
  /** 높이 size 를 줄마다 [왼끝, 폭]으로 채운다. t 는 위가 0, 아래가 1 이고 y 가 없으면 세로 가운데에 놓는다 */
  rows(size: number, span: (t: number) => [left: number, width: number], v = 0, y = (1 - size) / 2) {
    const n = Math.round(size * this.h), top = Math.round(this.y + y * this.h)
    for (let k = 0; k < n; k++) { const [left, width] = span((k + 0.5) / n); this.p.rect(this.x + left * this.h, top + k, width * this.h, 1, v) }
    return this
  }
}
type Draw = (c: Pen) => unknown
/** 글자 칸: 모델이 읽은 글, 바른 글, 그림, 폭과 뒤 틈 */
type Cell = [read: string, want: string, draw: Draw, w?: number, gap?: number]
/** 줄: 칸 사이에 바르게 읽힌 글을 그대로 섞어 쓴다 */
type Line = Array<Cell | string>

const blank: Draw = () => {}
const block: Draw = c => c.rect(0, 0, c.w, 1)
/** ㅏ 꼴 한글: 자음 덩어리와 떨어진 세로획 */
const syllable: Draw = c => c.rect(0, 0, 0.55, 1).rect(0.82, 0, 0.07, 1)
const text = (s: string): Cell[] => [...s].map(c => c === " " ? [c, c, blank, 0.3] : /[가-힣]/.test(c) ? [c, c, syllable] : [c, c, block, 0.35])

/** 줄을 그리고 글자 자리를 칸을 읽은 글자 수로 나눈 가운데로 둔다 */
function draw(g: Gen, parts: Line, h = g.int(26, 40)) {
  const cells = parts.flatMap(p => typeof p === "string" ? text(p) : [p]), at: number[] = [], steps: number[] = []
  let end = Math.round(h * 0.3)
  for (const [read, , , w = 0.9, gap = 0.3] of cells) {
    for (let k = 0; k < read.length; k++) steps.push(end + (k + g.num(0.48, 0.52)) / read.length * w * h - 0.5)
    at.push(end)
    end += Math.round(w * h) + Math.round(gap * h)
  }
  const p = new Paper(end, Math.round(h * 1.4))
  cells.forEach(([, , paint, w = 0.9], i) => paint(new Pen(p, at[i], Math.round(h * 0.2), Math.round(w * h) / h, h)))
  return { p, at, h, steps, read: cells.map(c => c[0]).join(""), want: cells.map(c => c[1]).join("") }
}
const restore = ({ p, read, steps }: ReturnType<typeof draw>, rings?: Parameters<typeof restoreGlyphs>[7]) => restoreGlyphs(p.rgba, p.w, { x: 0, y: 0, w: p.w, h: p.h }, read, steps, 1, {}, rings)
function check(g: Gen, parts: Line, h?: number) {
  const line = draw(g, parts, h)
  assert.equal(restore(line), line.want, `${line.read} 높이 ${line.h}`)
}

/** 인식기만 바꿔 끼운 엔진으로 줄 하나짜리 쪽을 읽는다. inner 는 줄의 한 조각만 다시 읽을 때의 답 */
async function checkPage(g: Gen, parts: Line, h?: number, inner: (x: number, at: number[]) => string = () => "") {
  const { p, at, steps, read, want } = draw(g, parts, h), engine = Object.create(OcrEngine.prototype), whole = { x: 0, y: 0, w: p.w, h: p.h }
  engine.detect = async () => [whole]
  engine.recognizeJobs = async (_rgba: Uint8Array, _width: number, jobs: Array<{ box: typeof whole }>) => jobs.map(({ box }) => box.w === p.w
    ? { text: read, steps, stepPx: 1, confidence: 0.95 } : { text: inner(box.x, at), steps: [0], stepPx: box.w, confidence: 0.95 })
  const items: Array<{ text: string }> = await engine.recognizePage(p.rgba, p.w, p.h)
  assert.equal(items.map(i => i.text).join("|"), want, `${read} 높이 ${p.h / 1.4}`)
}
/** 입력 번호 차례대로 고른다. 갈래가 많은 규칙이 모든 갈래를 고루 지난다 */
const nth = <T>(list: ArrayLike<T>, i: number): T => list[i % list.length]
const gap = (g: Gen) => g.pick(["", " "])

// ─── 로마 숫자·대시·평행 기호 ───

const stems = (n: number, serif: boolean): Draw => c => {
  const left = c.mid - n * 0.125
  for (let k = 0; k < n; k++) c.rect(left + k * 0.25, 0, 0.1, 1)
  if (serif) for (const top of [0, 0.9]) c.rect(left - 0.15, top, n * 0.25 + 0.15, 0.1)
}
prop("세로 획 n개를 | · I · 파 로 읽거나 갈라 읽어도 로마 숫자 n 한 글자가 되고, 앞 한글의 ㅏ 획은 세지 않는다", 80, (g, i) => {
  const n = g.int(1, 3), [before, read, after] = nth([
    [g.word(2), g.pick(["|", "Ⅰ|", "Ⅱ|", "Ⅰ", "Ⅱ", "Ⅲ", "Ⅰ1", n === 1 ? "II" : "I"]), g.pick(["", " 가나", ". 가"])],
    ["(", g.pick("파피"), "-1-가"], // 줄에 1·I·| 가 없는 "(파-2-" 는 지금 고쳐지지 않는다
    ["", g.pick(["", "|"]), ".가나"], ["63-", "|", "-가"],
  ], i)
  check(g, [before, [read, "ⅠⅡⅢ"[n - 1], stems(n, g.chance(0.5)), 1.1], after])
}) // 3899098e b82228de e5352ec1

prop("숫자 1 은 세리프가 좌우로 고를 때만 Ⅰ 이 되고, 빈칸 뒤 홑 막대·겹막대·굵은 획은 그대로다", 50, (g, i) => {
  const cells: Cell[] = [["1", "Ⅰ", stems(1, true), 1.1], ["1", "1", c => c.rect(0.4, 0, 0.1, 1).rect(0.25, 0, 0.15, 0.1)], [" |", " |", stems(1, false), 1.1], ["||", "||", stems(2, false)], ["|", "|", block, 0.5]]
  check(g, [g.word(2), nth(cells, i), ["다", "다", c => c.rect(0, -0.1, c.w, 1.2)]])
}) // 3899098e

prop("줄 머리 대시는 -·–·— 가운데 무엇으로 읽었든 획 길이로 정하고, 줄 가운데나 숫자뿐인 줄에서는 늘리지 않는다", 80, (g, i) => {
  const size = nth([g.num(0.3, 0.6), 0.7, g.num(0.8, 1)], i), read = g.pick("-–—"), [before, after] = g.pick([["", "가나"], ["", "123"], ["가", "나"], ["5", "350"]])
  const want = size < 0.65 ? "-" : size > 0.75 && !before && after === "가나" ? "—" : read
  check(g, [before, [read, want, c => c.rect(0, 0.45, c.w, 0.1), size], after])
}) // dca224a1

prop("같은 쪽으로 기운 가는 두 획은 I·| 한두 자로 읽었어도 ∥ 하나가 되고, 곧거나 서로 다른 쪽으로 기운 두 획은 되지 않는다", 60, (g, i) => {
  const left = nth([-1, 0, 1], i), right = g.pick([left, left, -left, 0]), lean = g.num(0.08, 0.13), top = g.num(0.08, 0.2), read = g.pick(["II", "I", "|", "||"])
  const line = draw(g, ["가", [read, "∥", c => { for (const [x, side] of [[0.25, left], [0.65, right]]) c.line(x + side * lean, top, x - side * lean, 1 - top) }], "나"])
  assert.equal(restore(line) === line.want, left !== 0 && left === right, `${read} ${left} ${right} ${restore(line)}`)
}) // 871747c8

// ─── 괄호 ───

/** 괄호 꼴마다 [여닫는 글자, 끝 폭, 가운데 폭, 넓어지기 시작하는 곳]. 대괄호는 줄기와 위아래 변이다 */
const BRACKETS = [["[]", 0.28, 0.08, 0.88], ["()", 0.23, 0.08, 0.66], ["【】", 0.4, 0.24, 0.45], ["〔〕", 0.36, 0.08, 0.66]] as const
const bracket = ([pair, wide, narrow, bend]: typeof BRACKETS[number], close: boolean): Draw => c => c.rows(1, t => {
  const out = Math.max(0, (Math.abs(2 * t - 1) - bend) / (1 - bend)), size = narrow + (wide - narrow) * (pair === "[]" ? Math.ceil(out) : out)
  return [close ? c.w - size : 0, size]
})
prop("[ ] 로 읽은 짝은 양쪽이 다 다른 괄호 꼴일 때만 저마다의 꼴로 바뀌고, 한쪽이라도 대괄호거나 제자리에 조각이 없으면 둘 다 그대로다", 80, (g, i) => {
  const open = nth(BRACKETS, i), close = g.pick(BRACKETS), away = g.chance(0.25), [a, b] = away || open[0] === "[]" || close[0] === "[]" ? "[]" : [open[0][0], close[0][1]]
  check(g, [...away ? [["[", "[", blank, 0.6] as Cell] : [], [away ? "" : "[", away ? "" : a, bracket(open, false), open[1]], g.word(g.int(1, 3)), ["]", b, bracket(close, true), close[1]]])
}) // 9459fcc9 11779365 f3b2fbc1

/** 홑낫표의 변과 줄기. drop 은 글줄 끝에서 안쪽으로 들어온 만큼 */
const corner = (close: boolean, drop = 0): Draw => c => {
  const top = close ? 0.5 - drop : drop
  c.rect(0, close ? top + 0.43 : top, c.w, 0.07).rect(close ? c.w - 0.07 : 0, top, 0.07, 0.5)
}
/** 낫표를 닮았지만 작은 따옴표, 낫표만큼 크지만 끝으로 갈수록 가는 따옴표, 꼬리 길이가 여러 가지인 쉼표 */
const quote: Draw = c => c.rect(0, 0, 0.13, 0.13).rect(0.03, 0, 0.06, 0.26)
const wedge: Draw = c => c.rows(0.55, t => [0.1 * t, 0.3 - 0.24 * t], 0, 0)
const comma = (size: number): Draw => c => c.rect(0, 0.8, 0.14, 0.14).rect(0, 0.8, 0.06, size)
prop("따옴표·쉼표로 읽은 홑낫표는 둘 다 낫표 꼴로 짝이 맞을 때만 「 」 가 되고, 크기만 비슷한 따옴표·쉼표나 사이에 따옴표가 있는 짝은 그대로다", 80, (g, i) => {
  const read = nth("「'", i), shaped = read === "「" || g.chance(0.6), closed = g.chance(0.6), between: Line = read === "'" && g.chance(0.3) ? [["'", "'", quote, 0.2], "다"] : []
  const open = read === "「" || shaped && closed && !between.length ? "「" : "'"
  const line = draw(g, [[read, open, shaped ? corner(false) : g.pick([quote, wedge]), 0.3], g.word(g.int(1, 2)), ...between, [",", open === "「" && closed ? "」" : ",", closed ? corner(true) : comma(g.num(0.2, 0.38)), 0.35], "라"])
  assert.equal(restore(line).replace(/‘/g, "'"), line.want, line.read)
}) // 3d6a4673 c2067cfb

// ─── 글자 사이에서 빠진 기호 ───

const bar: Draw = c => c.rect(0, 0.45, c.w, 0.08)
const dot = (y: number): Draw => c => c.square(c.w, 0, c.mid, y)
/** 위나 아래를 비운 글자: 낫표의 변과 옆 열에서 만나도 획이 닿지 않는다 */
const low: Draw = c => c.rect(0, 0.25, c.w, 0.75)
const high: Draw = c => c.rect(0, 0, c.w, 0.7)

// 나머지 기호(· 。 □ ▲)는 옆 글자에 맞닿으면 지금 넣지 않는다. 글자 획과 가르지 못해서다. 0·O 로 읽은 0.6배 남짓한 □ 도 지금은 그대로 남는다
prop("두 글자 사이에서 빠지거나 공백·닮은 글자로 읽힌 기호는 제자리에 한 번만 들어가고, 마침표와 낫표는 옆 글자와 빈 열 없이 맞닿아도 같다", 200, (g, i) => {
  const h = g.int(26, 37), flush = g.chance(0.5), gap = flush ? 0 : 0.3, drop = flush ? 0 : g.pick([0, 0.16, 0.18]), spaces = " ".repeat(g.int(0, 2)), [wide, tall] = g.pick([[3, 4], [4, 4], [5, 5]])
  check(g, nth<Line>([
    ["가나", [g.pick(["", " "]), "·", dot(g.num(0.4, 0.6)), g.num(0.12, 0.2)], "다라"],
    ["가나", ["", ".", c => c.rect(0, 1 - 7 / h, c.w, tall / h), wide / h, gap], ...flush ? [[",", ",", c => c.rect(0, 1 - 1 / h, 0.1, 0.2), 1.2] as Cell] : [], "다라"],
    ["가나", [g.pick(["", "·", "•"]), "。", c => c.ring(c.w, 0.05, c.mid, 1 - c.mid), g.num(0.28, 0.36)], "다라"],
    ["가나", ["", "「", corner(false, drop), 0.3, gap], ["다", "다", low], "라"],
    ["가나", [spaces + " ", spaces + "「", corner(false, drop), 0.3 + 0.3 * spaces.length], "다라"],
    ["가", ["나", "나", high, 0.9, gap], ["", "」", corner(true, drop), 0.3], "다라"],
    ["가나", [g.pick(["", "0", "O"]), "□", c => c.square(c.w, 0.07), g.num(0.7, 0.88)], "다라"],
    ["가나", ["", "▲", c => c.rows(c.w * 0.85, t => [c.mid * (1 - t), c.w * t]), g.num(0.65, 0.9)], "다라"],
    ["12", ["", "/", c => c.line(c.w, 0.03, 0, 0.97), 0.45, 0.1], "5"],
    [["", "-", bar, 0.4], `${g.int(1, 99)} `, ["-", "-", bar, 0.4]],
  ], i), h)
}) // a2fe2828 b8a7c5de 18ca192b 20810f1d 1ce6f268

prop("빠진 기호가 아닌 조각은 글을 바꾸지 않는다: 꼬리 가는 쉼표, 줄기가 오른쪽인 ㄱ, 칸 세로선, 넷 넘는 점줄, 옆 글자와 x 가 겹친 낫표 꼴, 라틴 글자 옆 점", 60, (g, i) => {
  const h = g.int(26, 40), px = 1 / h
  check(g, nth<Line>([
    ["가나", ["", "", c => c.rect(0, 0.8, 3 * px, 2 * px).rect(px, 0.8 + 2 * px, 2 * px, px).rect(2 * px, 0.8 + 3 * px, px, px), 0.15], "다라"],
    ["가나", ["", "", c => c.rect(0, 0, c.w, 0.07).rect(c.w - 0.07, 0, 0.07, 0.5), 0.35], "다라"],
    ["가나", ["", "", c => c.rect(0, 0, 0.07, 1), 0.1], "다라"],
    ["가나", ...g.times(g.int(4, 6), (): Cell => ["", "", dot(0.5), 0.13]), "다라"],
    ["가나", ["", "", corner(false), 0.3, -g.num(0.03, 0.05)], ["다", "다", low], "라"],
    ["ab", [" ", " ", dot(0.4), 2 * px], "cd"],
  ], i), h)
}) // 18ca192b

prop("제목과 줄 끝 쪽 번호 사이에 안 읽힌 점이 두세 개면 그 수만큼 리더로 들어가고, 넷부터는 그대로 둔다", 60, g => {
  const n = g.int(2, 5), low = g.chance(0.5), dots = g.times(n, (): Cell => ["", "", dot(low ? 0.9 : 0.5), 0.13])
  check(g, [g.word(g.int(2, 4)), ...dots, ["", n < 4 ? ` ${(low ? "." : "·").repeat(n)} ` : "", blank, 0.2], `${g.int(1, 999)}`])
}) // 077dff6e

// ─── 줄 머리 고리와 글머리 ───

/** 고리마다 모양이 정하는 글자. 빈 글은 고리 글머리가 아니라서 읽은 글자를 둔다 */
const RINGS: Array<[mark: string, draw: Draw]> = [
  ["○", c => c.ring(0.92, 0.05)],
  ["○", c => c.ring(1).ring(0.8, 0, c.mid - 0.03, 0.5, 255)], // 오른쪽 획이 두꺼운 그림자 고리
  ["ㅇ", c => c.ring(0.52, 0.1)],
  ["o", c => c.ring(0.68, 0.12, c.mid, 0.66)],
  ["", c => c.ring(0.96, 0.17)], // 굵은 라틴 O
  ["", c => c.rect(0.2, 0, 0.6, 1).rect(0.3, 0.1, 0.4, 0.8, 255)], // 세로로 긴 0
  ["", c => c.ring(0.92, 0.05).rect(0.7, 0.3, 0.3, 0.4, 255)], // 트인 C
]
prop("줄 머리 고리는 O·0·ㅇ·C 가운데 무엇으로 읽었든 그려진 모양대로 ○·ㅇ·o 가 되고, C 로 읽었거나 뒤가 라틴 약어면 도형 ○ 만 바꾼다", 160, (g, i) => {
  const [mark, ring] = nth(RINGS, i), rest = g.pick(["가나", " 가나", "4대가", "(가나", "ICT 가"]), latin = rest[0] === "I", read = g.pick(latin ? "Oo0" : "Oo0ㅇ○Cc")
  check(g, [[read, latin || /c/i.test(read) ? mark === "○" ? mark + (latin ? " " : "") : read : mark || read, ring, 1], rest], g.int(34, 44))
}) // 83c88952 21ae3aee b5a7ca4e d29363d9

prop("가는 고리만 하나에서 셋 든 칸의 O 는 모두 ○ 고, 이중 고리와 굵은 고리는 ○ 가 아니다", 40, (g, i) => {
  const thin = i % 2 > 0, ring: Draw = thin ? c => c.ring(0.92, 0.05) : g.pick<Draw>([c => c.ring(0.92, 0.04).ring(0.46, 0.04), c => c.ring(0.96, 0.17)])
  check(g, g.times(g.int(1, 3), (): Cell => ["O", thin ? "○" : "O", ring, 1]), g.int(32, 44))
}) // d70ad298

/** 왼 변이 곧은 오른쪽 삼각형 */
const pointer = (c: Pen, x: number, size: number, deep: number) => c.rows(size, t => [x, deep * (1 - Math.abs(2 * t - 1))])
const rhomb = (c: Pen, size: number, v = 0) => c.rows(size, t => [c.mid - size * (0.5 - Math.abs(t - 0.5)), size * (1 - Math.abs(2 * t - 1))], v)
const hollowRhomb = (c: Pen, size: number) => rhomb(rhomb(c, size), size - 0.2, 255)
/** 오른쪽 변과 위나 아래 변이 두꺼운 네모. 왼 변은 기울기 보정으로 가운데에서 1px 밀리기도 한다 */
const shadow = (up: boolean) => (c: Pen, size: number, g: Gen) => {
  const left = c.mid - size / 2, top = 0.5 - size / 2, bend = size * g.num(0.3, 0.5), slip = g.int(0, 1) / c.h, [above, below] = up ? [0.22, 0.07] : [0.07, 0.22]
  c.rect(left, top, size, above).rect(left + slip, top + size - below, size - slip, below).rect(left + size - 0.22, top, 0.22, size)
  c.rect(left, top, 0.07, bend).rect(left + slip, top + bend, 0.07, size - bend)
}
const stroke: Draw = c => c.rect(c.mid - 0.1, 0.28, 0.2, 0.44)
/** 글머리마다 크기, 모델이 잘못 읽는 글자(빈 글은 빠뜨림), 그림. ◎ 를 O 로 읽은 줄은 지금 ○ 가 되어 뺐다 */
const MARKS: Array<[mark: string, from: number, to: number, misread: string[], draw: (c: Pen, size: number, g: Gen) => unknown]> = [
  ["○", 0.85, 1, ["", "O", "o"], (c, size) => c.ring(size, 0.05)],
  ["·", 0.15, 0.22, ["·"], (c, size) => c.square(size)],
  ["→", 0.5, 0.6, ["→"], (c, size) => pointer(c.rect(0, 0.46, 0.7, 0.08), 0.6, size, 0.35)],
  ["◎", 0.85, 1, ["0", "©"], (c, size) => c.ring(size, Math.round(c.h / 10) / c.h).ring(size * 0.4, 0.05)],
  ["●", 0.55, 0.75, ["", "•", "·"], (c, size) => c.ring(size)],
  ["▪", 0.34, 0.54, ["", "•", "·"], (c, size) => c.square(size)],
  ["■", 0.66, 0.95, ["", "•"], (c, size) => c.square(size)],
  ["□", 0.65, 0.88, [""], (c, size) => c.square(size, 0.05)],
  ["▣", 0.65, 0.88, [""], (c, size) => c.square(size, 0.06).square(size - 0.25)],
  ["❐", 0.65, 0.88, ["", "ㅁ"], shadow(true)],
  ["❏", 0.65, 0.88, ["", "ㅁ"], shadow(false)],
  ["‣", 0.36, 0.64, ["", "→"], (c, size) => pointer(c, c.mid - size / 2, size, size * 0.85)],
  ["◆", 0.6, 0.95, ["", "√", "☆", "→"], (c, size) => rhomb(c, size)],
  ["◇", 0.6, 0.95, ["", "√", "☆"], hollowRhomb],
  ["◈", 0.8, 0.94, ["", "√", "☆"], (c, size) => rhomb(hollowRhomb(c, size), size * 0.45)],
  // 글머리가 아닌 것: 글자만 한 빈 네모, 굵은 ㅇ, 한글로 읽은 고리, 속에 숫자가 든 고리
  ["", 0.94, 1, [""], (c, size) => c.square(size, 0.05)],
  ["", 0.45, 0.55, [""], (c, size) => c.ring(size, 0.1)],
  ["", 0.85, 1, ["이"], (c, size) => c.ring(size, 0.05)],
  ["", 0.85, 1, ["©"], (c, size) => stroke(c.ring(size, 0.05))],
]
prop("글줄 맨 앞 도형은 빠뜨렸든 닮은 글자로 읽었든 그려진 모양의 글머리로 나오고, 글머리가 아닌 조각과 줄기 달린 화살표와 뒤 글은 그대로다", 190, (g, i) => {
  const [mark, from, to, misread, paint] = nth(MARKS, i), read = nth(misread, Math.floor(i / MARKS.length)), size = g.num(from, to)
  // 빠진 글머리 뒤에는 빈칸을 넣는다
  return checkPage(g, [[read, mark && !read ? mark + " " : mark || read, c => paint(c, size, g), 1], (read && " ") + g.word(5)], g.int(28, 40))
}) // 2bd6343e 39586be5 8e871bff 959ababb c6cc87ac e5c46ad6 d29363d9

prop("글줄 맨 앞 빈 정사각은 글자 높이의 0.6배부터 0.92배까지만 □ 고, 상한을 풀면 글자만 한 네모도 □ 다", 60, (g, i) => {
  const size = nth([0.55, 0.64, 0.88, 0.96, 1.08], i), max = g.pick([undefined, 1.05]), covers = g.chance(0.3)
  const { p, at, h } = draw(g, [["", "", c => c.square(size, 0.06), 1.3], "가나"]), gray = p.gray()
  const got = leadingBullet(gray, p.w, p.h, inkStats(gray), at[covers ? 0 : 1] + h / 2, max)
  assert.deepEqual(got, size >= 0.6 && (max || size <= 0.92) ? { mark: "□", covers } : null, `${size} ${h} ${max}`)
}) // 847cd728

// 폭이 높이의 0.82배를 넘는 삼각형은 지금 ◆ 가 되어 뺐다
prop("→ 하나로 읽은 화살표는 대가 굵으면 ➔, 테두리만 있으면 ⇨, 대 없는 속 찬 삼각이면 ▶ 이고 가는 대는 그대로다", 30, (g, i) => {
  const [mark, shaft, hollow] = nth<[string, number, number?]>([["→", 0.06], ["→", 0.16], ["➔", 0.28], ["➔", 0.4], ["⇨", 0.4, 0.26], ["▶", 0]], i)
  return checkPage(g, [["→", mark, c => {
    if (shaft) c.rect(0, 0.5 - shaft / 2, 1, shaft)
    if (hollow) c.rect(0.07, 0.5 - hollow / 2, 1, hollow, 255)
    pointer(c, shaft && 0.75, 1, shaft ? g.num(0.45, 0.6) : g.num(0.66, 0.76))
  }, 1.4]], g.pick([30, 34, 40, 42, 44]))
}) // dc50c035

prop("숫자 앞에서 빠진 삼각형은 속이 비면 △, 차면 ▲ 로 붙고, 삼각형이 아닌 조각은 붙지 않는다", 30, (g, i) => {
  const mark = nth(["△", "▲", ""], i), size = g.num(0.75, 0.9), peak = (c: Pen, size: number, v = 0) => c.rows(size, t => [c.mid - size * t / 2, size * t], v)
  return checkPage(g, [["", "", c => { if (g.chance(0.3)) c.rect(0, -0.2, 0.05, 1.5) }, 0.05], ["", mark, c => mark ? peak(c, size) && mark === "△" && peak(c, size * 0.6, 255) : block(c), 1], g.int(100, 99999).toLocaleString("en-US")])
})

// ─── 원문자 ───

/** 고리 속 글자와 그 원문자 */
const CIRCLED = new Map([["123456789", 0x2460], ["ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ", 0x3260], ["가나다라마바사아자차카타파하", 0x326e], ["abcdefghijklmnopqrstuvwxyz", 0x24d0]]
  .flatMap(([order, from]) => [...String(order)].map((c, i): [string, string] => [c, String.fromCharCode(Number(from) + i)])))
/** 모델이 음절로 읽는 홀자모. 획마다 칸 가운데에서 잰 [왼끝, 위, 폭, 높이] */
const TOP = [-0.2, 0.28, 0.4, 0.05], BOTTOM = [-0.2, 0.67, 0.4, 0.05], LEFT = [-0.2, 0.28, 0.05, 0.44], RIGHT = [0.15, 0.28, 0.05, 0.44]
const JAMO: Record<string, number[][]> = { ㄱ: [TOP, RIGHT], ㄴ: [LEFT, BOTTOM], ㄷ: [TOP, LEFT, BOTTOM], ㅁ: [TOP, LEFT, BOTTOM, RIGHT], ㄹ: [TOP, [0.15, 0.28, 0.05, 0.2], [-0.2, 0.475, 0.4, 0.05], [-0.2, 0.48, 0.05, 0.2], BOTTOM] }
/** 속에 글자를 둔 고리. 화소마다 옅기가 faint 까지 다르고 up 만큼 위에 앉는다 */
const ringed = (g: Gen, faint: number, up = 0, inside = ""): Draw => c => {
  for (let a = 0; a < 2 * Math.PI; a += 0.04) c.rect(c.mid + Math.cos(a) * c.mid * 0.95, 0.5 - up + Math.sin(a) * c.mid * 0.95, 0.04, 0.04, g.int(0, faint))
  if (JAMO[inside]) for (const [x, y, w, h] of JAMO[inside]) c.rect(c.mid + x, y, w, h)
  else stroke(c)
}
prop("고리 안에 홀로 든 숫자·자모·영문 한 글자는 고리가 옅거나 앞 붙임표가 붙어도 원문자가 되고, 고리 밖이나 둥근 괄호 안이거나 낱말 속이면 그대로다(숫자는 옆이 숫자여도 원문자, #530)", 100, (g, i) => {
  const c = g.pick("19ㄱㅂㅎabekzCSX"), faint = g.pick([0, 110, 170]), alone = CIRCLED.get(c.toLowerCase())!, mate = /\d/.test(c) ? "7" : /[a-z]/i.test(c) ? "m" : "ㅍ"
  check(g, ["가", ...nth<Line>([
    [[mate, mate, stroke, 0.4], "나", [c, alone, ringed(g, faint), 0.95], "나", [mate, mate, stroke, 0.4]], [["-", "-", c => c.rect(0, 0.5, 0.5, 0.07), 0.35, 0], [c, alone, ringed(g, faint), 0.95]],
    [mate, [c, /\d/.test(c) ? alone : c, ringed(g, faint), 0.95]], [["(", "(", bracket(BRACKETS[1], false), 0.23], [c, c, stroke, 0.4], [")", ")", bracket(BRACKETS[1], true), 0.23]],
  ], i), "나다"])
}) // 4c7fe0fe 238a0ede

// 지금 틀려서 뺀 줄: 맨 앞 원문자가 빠지고 둘째를 번호로 읽음, 이웃한 둘이 다 빠지고 뒤가 더 위에 앉음(둘 다 차례가 뒤집힌다),
// 빈칸 뒤 원문자가 빠짐(빈칸 앞에 붙는다), 빠진 ㉤ 바로 뒤에 숫자나 고리가 옴(□ 가 더 들어가기도 한다)
prop("빠지거나 다른 번호로 읽힌 원문자는 고리 속만 다시 읽어 왼쪽부터 제 차례에 한 번씩 들어가고, 음절로 읽힌 홀자모는 획으로 가르며, 한글로 읽은 고리는 그대로다", 80, (g, i) => {
  const inside = [nth([...CIRCLED.keys()], i * 7), ...g.shuffle(Object.keys(JAMO)).slice(0, g.int(0, 2))].filter(c => !/[ㅇo]/.test(c)), first = g.int(0, 1), before = first || g.chance(0.5) ? "가" : ""
  const marks = inside.map((c, k): Cell => { const kept = inside[k - 1] !== "ㅁ" && g.chance(0.15) && "이"; return [kept || ((k + first) % 2 ? "" : g.pick("①⑤⑨")), kept || CIRCLED.get(c)!, ringed(g, g.pick([0, 110]), g.pick([0, 0.04]), c), 0.95, 0.06] })
  return checkPage(g, [before, ...marks, " 나다"], g.int(32, 44), (x, at) => { const c = inside[at.findLastIndex(left => left <= x) - before.length]; return JAMO[c] ? g.pick("그口") : c })
}) // 238a0ede

prop("x 가 겹친 두 고리 사이에 걸친 글자 하나는 한 고리만 가져서 두 원문자가 모두 한 번씩 나온다", 30, g => {
  const line = draw(g, ["가", ["①", "㉠㉡", blank, 1.9], "나다"]), left = line.at[1], seam = left + line.h * 0.95, lap = g.int(0, 3)
  const got = restore(line, g.shuffle([{ x0: left, x1: seam + lap, glyph: "㉠" }, { x0: seam - lap, x1: seam + line.h, glyph: "㉡" }]))
  // 겹친 자리의 글자가 왼 고리에 더 가까우면 지금은 ㉡ 이 먼저 나와서 차례는 보지 않는다
  assert.deepEqual([...got].sort(), [...line.want].sort(), got)
}) // 238a0ede

it("고리 속 홀자모는 획 자리로 가르고, 이중 원의 o·0·ㅇ 과 못 믿을 글자는 원문자로 만들지 않는다", () => {
  const got = ([["그", "ㄱ", 0.3], ["□", "ㅁ", 0.4], ["B"], ["S"], ["그"], ["o"], ["0"], ["ㅇ"], ["x", null, 0.3]] as Array<Parameters<typeof ringGlyph>>).map(a => ringGlyph(...a))
  assert.deepEqual(got, ["㉠", "㉤", "Ⓑ", "ⓢ", null, null, null, null, null])
})

// ─── 서식 체크 칸 ───

const box: Draw = c => c.square(c.w, 0.07)
/** 네 귀퉁이만 꺾인 꺾쇠 칸 */
const hooks: Draw = c => box(c) && c.rect(c.w / 4, 0, c.w / 2, 0.6 - c.mid, 255).rect(c.w / 4, 0.4 + c.mid, c.w / 2, 0.3, 255)
/** 체크 표시를 더한다. reach 가 1 을 넘으면 테두리를 지나 삐져나간다 */
const ticked = (frame: Draw, reach = 1.1): Draw => c => { frame(c); c.line(c.w * 0.25, 0.5 + c.w * 0.25, c.w * reach, 0.5 - c.w * (reach - 0.5), 3) }

// 줄 가운데에서 빠진 0.7배 남짓한 빈칸은 지금 띄어쓰기 앞에 붙어서 작은 칸만 그린다
prop("체크 칸은 표시가 있으면 ☑ · [√], 비었으면 □ 다. 영문으로 읽힌 칸은 같은 줄에 확실한 칸이 있을 때 바꾸고, 빠뜨린 빈칸은 뒤 글 앞에 넣는다", 60, (g, i) => {
  const size = g.num(0.7, 0.8), tick = g.pick("√✓✔∨"), space: Cell = ["", " ", blank, 0.1]
  check(g, nth<Line>([
    [[tick, "☑", ticked(box), size], "가나"],
    [[tick, "[√]", ticked(hooks, 0.75), size], "가나"],
    [[g.pick("VvMNX"), "☑", ticked(box), size], "가나" + gap(g), ["□", "□", box, size], "다라"],
    [["", "□", box, size], space, "가나"],
    ["가나 ", ["", "□", box, 0.56], space, "다라"],
  ], i), g.int(28, 40))
})

// 표시가 칸 안에만 든 외톨이 V 는 지금 ⓥ 가 되어, 칸 밖으로 삐져나온 표시만 그린다
prop("칸 꼴이 있어도 글로 읽힌 자리는 그대로다: 빈 네모의 √, 외톨이 영문, 괄호와 1, 한글, 상자 끝의 괘선 조각, 둥근 고리와 괄호, 뒤 글자나 붙은 낱말의 획", 180, (g, i) => {
  const same = (read: string, paint: Draw, w = g.num(0.7, 0.8), gap = 0.35): Cell => [read, read, paint, w, gap], edge = g.pick([0.05, 1.15])
  check(g, nth<Line>([
    [same(g.pick("√✓✔∨"), g.pick([box, hooks, c => c.square(c.w, 0.07).rect(c.mid, 0.35, 0.05, 0.3)])), "가나"],
    [same(g.pick("VvMNX"), ticked(box)), "가나"],
    [same(nth("1()", Math.floor(i / 9)), box), " 가나 ", same("□", box), "다라"],
    [same("다", ticked(box)), "가나"],
    [same("", c => c.square(0.48, 0.07, c.mid, edge), 0.5, 0.8), "가나"],
    [same("", box, 0.8, 0), same("마", blank, 0.8), "가나"],
    ["가나", same("", box, 0.56, 0.4), "다라"],
    [same("", g.pick<Draw>([c => c.ring(c.w, 0.07), c => c.ring(c.w, 0.07).rect(c.w * 0.3, 0, c.w * 0.4, 1, 255)])), "가나"],
    ["A", same("M", ticked(box)), "가나 ", same("□", box), "다라"],
  ], i), g.int(28, 40))
}) // 138576e8

// ─── 별표·큰 점·따옴표 머리·배경 무늬 ───

prop("한 자로 합쳐 읽은 별표는 그려진 수만큼 늘고, 가운뎃점으로 읽은 큰 원은 ●, 연도 앞 따옴표는 머리가 아래면 ‘ 가 된다", 60, (g, i) => {
  const n = g.int(1, 4), big = g.chance(0.6), below = g.chance(0.5), read = g.pick("·•")
  check(g, nth<Line>([
    ["가나", ["*", "*".repeat(n), c => { for (let k = 0; k < n; k++) c.rect(k * 0.36, 0.2, 0.3, 0.07).rect(k * 0.36 + 0.12, 0.08, 0.07, 0.3) }, 0.36 * n]],
    ["가나", [read, big ? "●" : read, c => c.ring(big ? g.num(0.52, 0.96) : 0.2), 1], "다라"],
    [["'", below ? "‘" : "'", c => c.rect(0, below ? 0.15 : 0, 0.13, 0.15).rect(0.04, 0, 0.04, 0.3), 0.15], "24년"],
  ], i), g.int(28, 40))
})

prop("줄 양 끝에서 배경과 32 넘게 다른 획이 없는 글자는 문장부호를 만날 때까지 떨어지고 안쪽 글자와 자리는 그대로다. 상자를 꿰는 괘선은 획이 아니고, 남는 글자가 없거나 자리가 상자 밖이면 손대지 않는다", 100, g => {
  const n = g.int(4, 10), from = g.int(0, 3), to = g.int(from, n), bg = g.int(190, 225), p = new Paper(n * 20 + 6, 30, bg), away = g.chance(0.1), inked = (i: number) => i >= from && i < to
  const read = g.times(n, i => g.pick(inked(i) ? "정치관계법" : g.chance(0.15) ? "“·-)" : "D①O ")).join(""), steps = g.times(n, i => 2 * i + 0.5 + (away ? 2 * n : 0))
  for (let i = 0; i < n; i++) p.rect(i * 20 + 5, 6, 10, 18, bg + (inked(i) ? g.pick([-1, 1]) * g.int(34, 90) : g.int(-32, 30)))
  if (from) p.rect(from * 20 - 2, 0, 2, 30, 60)
  const kept = [...read].map((c, i) => inked(i) || "“·-)".includes(c)), first = kept.indexOf(true), last = kept.lastIndexOf(true) + 1
  const [a, b] = away || !last || !(read.slice(0, first) + read.slice(last)).trim() ? [0, n] : [first, last]
  assert.deepEqual(trimInklessEnds(p.rgba, p.w, { x: 0, y: 0, w: p.w, h: 30 }, read, steps, 10), { text: read.slice(a, b), steps: steps.slice(a, b) })
}) // 0da9b2f1

// ─── 글로만 고치는 표기 ───

const digits = (g: Gen, n: number) => g.times(n, () => g.int(1, 9)).join("")
const day = (g: Gen) => [g.int(1900, 2099), g.int(1, 12), g.int(1, 31)]
/** 기간의 한쪽: ’26.4 나 2025. 3.1 */
const period = (g: Gen) => { const [y, m, d] = day(g); return `${g.pick([`’${digits(g, 2)}`, y])}.${gap(g)}${m}${g.pick(["", `.${gap(g)}${d}`])}` }
/** 글 조각: 읽은 글과 바른 글(없으면 그대로) */
const PIECES: Array<(g: Gen) => [read: string, want?: string]> = [
  g => { const [c, han] = g.pick(["전前", "현現"]); return [`${c}(${gap(g)})총재`, `${c}(${han})총재`] },
  g => { const rest = g.pick(["", " 구입", "*12월"]); return ["200l" + rest, "200ℓ" + rest] },
  g => { const tel = `${g.pick(["", "02-", "061-"])}${digits(g, g.int(3, 4))}-2730)`; return ["(" + g.pick("aTB@&") + gap(g) + tel, "(☎" + tel] },
  g => { const s = g.pick(["천분율", "천분율12"]); return [s + "%。)", s + "‰)"] },
  g => { const s = "가나" + g.pick(["", "3", "(가)"]); return [s + "。", s + "."] },
  g => { const s = g.shuffle(["****", "6784", "306", "12**"]); return [s.reduce((a, b) => a + g.pick("_-") + b), s.join("-")] },
  g => { const n = g.int(2, 4), [before, after] = g.pick([["(", "시)"], ["1. ", " 과장"], ["김", ""], ["김 ", ""]]); return [before + "O".repeat(n) + after, before + "○".repeat(n) + after] },
  g => { const n = g.int(1000, 9999999).toLocaleString("en-US"); return [g.pick("∆Δ") + n.replace(/,/g, () => "," + gap(g)), "△" + n] },
  g => g.pick([["지침'가나'", "지침‘가나’"], ['"가나"', "“가나”"], ["가('24년 나)", "가(’24년 나)"], ["가(cid:)", "가"], ["가(cid:12)", "가"]]),
  g => { const [y, m, d] = day(g), a = g.pick([". ", ".", " "]), rest = `${m}.${gap(g)}${d}`, end = `(${g.pick("월화수목금토일")})`; return [y + a + rest + g.pick(["", "."]) + end, y + (a === " " ? ". " : a) + rest + "." + end] },
  g => { const from = period(g), end = g.pick(["", "."]), to = g.pick("~∼～") + period(g) + end; return [from + to, from + end + to] },
  g => { const [y, m, d] = day(g), [a, b] = g.pick([",,", ".,", ",."]), s = gap(g); return [y + a + s + m + b + s + d, `${y}.${s}${m}.${s}${d}`] },
  g => { const [y, m, d] = day(g); return [g.pick([`${y}. ${m}. ${d}(안)`, `${y}.${m}.${d} - ${y}.${m}.${d}.`, `${g.pick(["1,", "12."])}${y} ${m}.${d}(목)`, `총 ${y}, ${m}, 1234명`, `${y}, ${y + 1}년`])] },
  g => [g.pick(["발전()", "10lb", "5lx", "(G20)", "GOOD", "1234_5678_9012", "1, 2, 3", "10, 20명", "1,234, 5678"])],
]
/** 줄 머리에서만 바뀌는 꼴과 닮은 꼴 */
const LEADS = [["O사업", "○사업"], ["o 계획", "○ 계획"], ["[②사업", "②사업"], ...["[②번] 사업", "。사무실", "OECD 국가", "0원", "ㅇ 세목", "가"].map(s => [s, s])]
prop("사전 밖 기호·날짜 점·숫자 표기는 한 줄에 몇 개가 어떤 차례로 섞여도 조각마다 따로 고쳐지고, 닮은 글과 이미 고친 글은 그대로다", 500, (g, i) => {
  const parts = [nth(LEADS, i), ...g.times(g.int(1, 4), k => { const [read, want = read] = (k ? g.pick(PIECES) : nth(PIECES, i))(g); return [read, want] })]
  const want = parts.map(p => p[1]).join(" 다라 ")
  assert.equal(restoreSymbols(parts.map(p => p[0]).join(" 다라 ")), want)
  assert.equal(restoreSymbols(want), want)
}) // f19c2c51 87260af7 5b9e1478 fcd1e255 2d47a70a b82228de 498ac752 7e53b499

it("한글 없는 줄의 l 과 。, 모양으로 이미 정한 줄 머리 O 는 그대로다", () => {
  for (const s of ["200l bottle", "こんにちは。", "O사업"]) assert.equal(restoreSymbols(s, true), s)
})

prop("인용 가운데서 줄이 바뀌어 앞이나 뒤가 잘려도 남은 따옴표의 여닫음은 자르기 전과 같다", 100, g => {
  const [q, open, close] = g.pick(["'‘’", '"“”']), whole = `가 ${open}나다${close}`.repeat(g.int(1, 3)), cut = g.int(0, whole.length - 1)
  const want = g.chance(0.5) ? whole.slice(cut) : whole.slice(g.pick([0, 2]), cut)
  // 닫는 따옴표로 시작하는 줄은 여는 것과 가를 수 없다
  if (want[0] !== close) assert.equal(restoreSymbols(want.replace(/[‘’“”]/g, q)), want)
})

// ─── 상자끼리 잇고 버리기 ───

const item = (text: string, x: number, y: number, w: number, h: number, confidence = 0.9) => ({ text, x, y, w, h, confidence })
type Item = ReturnType<typeof item>

prop("목차 줄은 제목과 쪽 번호 사이 점이 글 끝·글 머리·딴 상자 어디로 읽혔든 '제목 … 번호' 한 아이템이 둘만 덮는다. 리더 표시가 없으면 쪽 번호 열에 맞는 숫자만 잇는다", 100, g => {
  const ends = new Map<Item, { lead: boolean; trail: boolean }>(), want: Item[] = [], dots = () => g.pick(["", " …", "·", " : "])
  const items = g.times(4, i => {
    const y = 60 * i, name = `${i + 1}. ${g.word(4)}`, no = String(g.int(1, 999)), how = g.pick(i < 2 ? ["앞", "뒤"] : ["앞", "뒤", "열", "열 밖", "글"]), lead = how === "앞", trail = how === "뒤", out = !lead && !trail && how !== "열", w = g.int(30, 60)
    const page = item((lead ? "…" : how === "글" ? "제" : out ? "" : dots()) + no, (how === "열 밖" ? 850 : 940 + g.int(-8, 8)) - w, y + g.int(-4, 4), w, 20, 0.8)
    const title = item(name + (trail ? " …" : dots()), 100, y, g.pick([g.int(150, 500), page.x - 100 + g.int(0, 2)]), 24), beside = [item("Ⅰ", 40, y, 30, 24), item("옆 단", 1000, y, 90, 24)]
    ends.set(lead ? page : title, { lead, trail })
    const top = Math.min(y, page.y), dirt = out || title.w > 500 ? 0 : g.int(0, 2)
    want.push(...beside, ...out ? [{ ...title }, { ...page }] : [item(`${name} … ${no}`, 100, top, page.x + w - 100, Math.max(y + 24, page.y + 20) - top, 0.8)])
    return [title, page, ...beside, ...g.times(dirt, () => item(g.pick(":·…•"), g.pick([80 + title.w, 620, page.x + 14]), y + 8, 6, 6))]
  }).flat()
  const sorted = (list: Item[]) => list.sort((a, b) => a.y - b.y || a.x - b.x)
  assert.deepEqual(sorted(joinLeaderItems(g.shuffle(items), ends)), sorted(want))
}) // 1f79a602

prop("다른 상자에 2px 여유 안으로 들고 높이가 0.6배 이하이며 덜 확실한 조각만 버리고, 셋 가운데 하나라도 어긋나면 차례대로 남긴다", 200, g => {
  const inside = g.chance(0.7), sure = g.chance(0.3), h = g.pick([g.int(5, 24), 24, 25, 40]), w = g.int(4, 20)
  const part = item("D", inside ? g.int(98, 162 - w) : g.pick([97, 163 - w]), g.int(98, 142 - h), w, h, sure ? 0.8 : 0.79)
  const items = g.shuffle([item("업", 100, 100, 60, 40, 0.8), part, item("기", 300, 100, 40, 40)])
  assert.deepEqual(dropNestedFragments(items), items.filter(i => i !== part || !inside || h > 24 || sure))
}) // cca92a25

prop("제 상자로 떨어진 O 는 같은 줄 바로 오른쪽 상자가 한글로 시작할 때만 ○ 가 된다", 100, g => {
  const gap = g.pick([0, 89, 92]), next = g.pick(["사업", " 사업", "KAIST"]), rise = g.pick([0, 14, 17]), read = g.pick("Oo0")
  const items = [item(read, 100, 100, 28, 30), item("뒤", 600, 100, 60, 30), item(next, 128 + gap, 100 + rise, 90, 30)]
  restoreBulletItems(items)
  assert.equal(items[0].text, gap < 90 && rise < 15 && next !== "KAIST" && read !== "0" ? "○" : read)
})

prop("점과 빈칸만으로 된 글만 점 조각이다", 40, g => {
  const dots = g.times(g.int(1, 5), () => g.pick(".·…ㆍ‥∙ "))
  assert.equal(isDotFragment(dots.join("")), true)
  assert.equal(isDotFragment(g.shuffle([...dots, g.pick("1-:•가※")]).join("")), false)
})
