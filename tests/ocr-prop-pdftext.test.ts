/** PDF 쪽 글 규칙: 칸 글 짝짓기, 줄 묶기, 격자 표 펼치기, 읽는 차례, 그림 영역 OCR 과 쪽 품질 */

import { it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Gen, prop } from "./helpers/prop.js"
import { ocrItemsToBlocks } from "../src/ocr/pdf-ocr.js"
import { encodePng } from "../src/image/transcode.js"
import { detectKoreanListBlocks, removeHeaderFooterBlocks } from "../src/pdf/block-detect.js"
import { cellTextToString, mapTextToCells } from "../src/pdf/cell-text.js"
import { extractWithColumns } from "../src/pdf/columns.js"
import { openHayro } from "../src/pdf/hayro.js"
import { hayroOps } from "../src/pdf/hayro-ops.js"
import { createPdfImageState, extractPageImages, flushPdfImages } from "../src/pdf/image-extract.js"
import { maxOf, minOf, pushAll } from "../src/pdf/large-arrays.js"
import { buildTableGrids } from "../src/pdf/line-detector.js"
import type { ExtractedCell } from "../src/pdf/line-types.js"
import { ImageKind, OPS } from "../src/pdf/ops.js"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import { parsePdfDocument } from "../src/pdf/parser.js"
import { computePageQuality } from "../src/pdf/quality.js"
import { type NormItem, mergeSuperscriptLines } from "../src/pdf/text-line.js"
import { wrapUnderlineRuns } from "../src/pdf/underline.js"
import { ocrVectorOps, scanVectorGlyphs } from "../src/pdf/vector-glyphs.js"
import { byY } from "../src/pdf/y-window.js"
import type { IRBlock, ParseWarning } from "../src/types.js"
import { assertGrowth, elapsed } from "./time-budget.js"

const W = 595, H = 842
/** 왼쪽 아래 (x, y) 에 놓인 글 상자. 글꼴 이름이 "ocr" 이면 인식한 글이다 */
const item = (text: string, x: number, y: number, w: number, h = 10, fontName = "ocr"): NormItem => ({ text, x, y, w, h, fontSize: h, fontName, isHidden: false })
const line = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, lineWidth: 0.5 })
/** 열 자리 xs(왼→오른)와 행 자리 ys(위→아래)를 모두 그은 격자 */
const grid = (xs: number[], ys: number[]) => ({ horizontals: ys.map(y => line(xs[0], y, xs.at(-1)!, y)), verticals: xs.map(x => line(x, ys.at(-1)!, x, ys[0])) })
const both = (a: ReturnType<typeof grid>, b: ReturnType<typeof grid>) => ({ horizontals: [...a.horizontals, ...b.horizontals], verticals: [...a.verticals, ...b.verticals] })
/** from 에서 by 씩 n 번 옮긴 자리 n+1 개 */
const steps = (from: number, by: number, n: number) => Array.from({ length: n + 1 }, (_, i) => from + i * by)
const read = (g: Gen, items: NormItem[], lines: ReturnType<typeof grid>, unrotated?: true) =>
  extractPageBlocksWithLines(g.shuffle(items), 1, { fnArray: [], argsArray: [] }, W, H, { ...lines, unrotated })
const tables = (blocks: IRBlock[]) => blocks.flatMap(b => b.table ? [b.table.cells.map(row => row.map(c => c.text))] : [])
const prose = (blocks: IRBlock[]) => blocks.map(b => b.table ? "" : b.text ?? "").join("\n")
/** 읽는 차례대로 이은 글 (공백 뺌) */
const flow = (blocks: IRBlock[]) => blocks.map(b => b.table ? tables([b]).flat(2).join("") : b.text ?? "").join("").replace(/\s/g, "")
const texts = (items: { text: string }[]) => items.map(i => i.text)
const comma = (g: Gen) => `${g.int(1, 99)},${g.int(100, 999)}`

// ─── 칸 글과 줄 묶기 ───

const cell = (row: number, col: number, x1: number, y1: number, x2: number, y2: number): ExtractedCell => ({ row, col, rowSpan: 1, colSpan: 1, bbox: { x1, y1, x2, y2 } })

prop("칸마다 하나씩 따로 읽힌 OCR 상자는 이웃 상자와 닿거나 칸 변을 3pt 까지 넘어도 제 칸에 남고, 텍스트층에서 맞닿은 글자 조각은 한 칸에 모인다", 90, g => {
  const xs = [0], n = g.int(2, 6), font = g.pick(["ocr", "ocr", "ocr", "F"]), kind = font === "F" ? "글" : g.pick(["수", "시각", "글"])
  g.times(n, i => xs.push(xs[i] + g.int(20, 40)))
  const cells = g.times(n, i => cell(0, i, xs[i], 0, xs[i + 1], 20))
  const items = cells.map(({ bbox: b }, i) => {
    const left = g.num(0, 3), right = i ? g.num(0, 3) : g.num(1.5, 3)
    return item(kind === "글" ? g.word(2) : `${g.int(0, 99)}${kind === "수" ? "." : ":"}${g.int(10, 59)}`, b.x1 - left, 5, b.x2 - b.x1 + left + right, 10, font)
  })
  const got = [...mapTextToCells(items, cells).values()].map(texts)
  if (font === "ocr") assert.deepEqual(got, items.map(t => [t.text]))
  else assert.deepEqual(got.filter(c => c.length).map(c => c.sort()), [texts(items).sort()])
}) // 1a0d57d9 1d3dab10 a3cc3470

prop("세 열 이상 표에서 세로 가운데가 표 위아래 밖인 OCR 글은 칸에 30% 넘게 걸쳐도 칸 글이 아니고, 표 안 글은 제 칸에만 든다", 80, g => {
  const cols = g.int(2, 7), rows = g.int(1, 5), w = g.int(60, 140), h = g.int(22, 60), size = g.int(8, h - 1), c = g.int(0, cols - 1), r = g.int(0, rows - 1)
  const cells = g.times(rows * cols, k => { const col = k % cols, row = (k - col) / cols; return cell(row, col, col * w, row * h, (col + 1) * w, (row + 1) * h) })
  const out = size * g.num(0.51, 0.68)
  const inside = item("안", c * w + 4, r * h + g.num(0, h - size), w - 10, size), outside = item("밖", c * w + 4, g.pick([-out, rows * h - size + out]), w - 10, size)
  const at = [...mapTextToCells([inside, outside], cells)].flatMap(([k, list]) => list.map(t => [t.text, k.row, k.col])).sort()
  assert.deepEqual(at.filter(([t]) => t === "안"), [["안", r, c]])
  if (cols > 2) assert.equal(at.length, 1)
}) // 105dc4a1

prop("칸 안에서 가로로 절반 넘게 겹치는 OCR 두 상자는 아래 끝이 거의 같거나 윗줄이 작아도 한 줄이나 첨자로 붙지 않고 윗줄부터 읽는다", 60, g => {
  const small = g.chance(0.5), h = small ? g.int(14, 20) : g.int(9, 14), top = small ? Math.floor(h * g.num(0.5, 0.78)) : g.int(9, 14), w = g.int(40, 90)
  const near = Math.max(3, Math.min(h, top) * 0.6), drop = small ? Math.min(near + 0.5, h - top * 0.55) : g.num(1, near)
  const upper = item(g.word(4), 80 + w * 0.1, 425, w * 0.7, top), lower = item(g.word(6), 80, 425 - drop, w, h)
  assert.equal(cellTextToString(g.shuffle([upper, lower])).replace(/\s/g, ""), upper.text + lower.text)
}) // 4b10989a

prop("작은 윗줄이 아랫줄과 세로로 절반 넘게 겹칠 때, 폭이 세 배 안인 한글 OCR 낱말은 겹친 만큼과 상관없이 따로 남고 짧은 표지·숫자는 아랫줄에 붙는다", 80, g => {
  const h = g.int(12, 18), top = h * g.num(0.5, 0.8), over = top * g.num(0.5, 1), w = g.int(60, 120), word = g.chance(0.5)
  const upper = item(word ? g.word(g.int(2, 4)) : g.pick(["1)", "8", "*"]), 100 + g.num(0, w * 0.1), 100 + h - over, w * g.num(0.34, 0.9), top), lower = item(g.word(6), 100, 100, w, h)
  assert.deepEqual(mergeSuperscriptLines([[upper], [lower]]).map(texts), word ? [[upper.text], [lower.text]] : [[upper.text, lower.text]])
}) // 7be15c33 b157387f

prop("밑줄 표시는 텍스트층 글만 <u> 로 감싸고, 한 글자 폭 안으로 이어진 조각은 한 번에 감싸며, OCR 글은 그대로 둔다", 80, g => {
  let x = 10
  const items = g.times(g.int(1, 8), () => {
    const it = { ...item(g.word(3), x, 100, 30, 10, g.pick(["ocr", "F"])), underline: g.chance(0.8) }
    x += 30 + g.pick([2, 9, 11, 30])
    return it
  })
  const marked = items.filter(i => i.underline && i.fontName !== "ocr"), far = (a?: NormItem, b?: NormItem) => !a || !b || b.x - a.x - a.w > 10
  const want = items.map(i => {
    const k = marked.indexOf(i)
    return k < 0 ? i.text : (far(marked[k - 1], i) ? "<u>" : "") + i.text + (far(i, marked[k + 1]) ? "</u>" : "")
  })
  wrapUnderlineRuns(items)
  assert.deepEqual(texts(items), want)
}) // 55097cd3

prop("원소가 40만 개여도 뒤에 붙이기·최소·최대는 던지지 않고, 작은 배열에서는 펼친 호출과 같은 값을 낸다(NaN·-0·빈 배열·자기 자신)", 30, (g, i) => {
  const xs = i ? g.times(g.int(0, 6), () => g.pick([0, -0, 3, -7, g.num(-9, 9), g.chance(0.2) ? NaN : 1])) : Array.from({ length: 400_000 }, (_, k) => k)
  const target = g.times(g.int(0, 3), k => k), want = target.concat(xs, xs), self = xs.concat(xs)
  assert.equal(pushAll(target, xs, xs), want.length)
  assert.deepEqual(target, want)
  assert.deepEqual([minOf(xs), maxOf(xs)], i ? [Math.min(...xs), Math.max(...xs)] : [0, 399_999])
  pushAll(xs, xs)
  assert.deepEqual(xs, self)
}) // 84d85a4b (36be3d31 의 parser.ts 호출 자리는 블록 13만 개가 넘어야 드러나 여기서 보지 않는다)

prop("세로 창으로 꺼낸 조각은 다 훑어 거른 것과 같은 조각이 같은 차례로 나오고, 높이를 모르는 조각과 늘 꺼낼 조각은 어느 창에나 든다", 100, g => {
  const list = g.times(g.int(0, 40), k => ({ k, y: g.chance(0.05) ? NaN : g.int(0, 30) / 2, wild: g.chance(0.05) }))
  const [lo, hi] = [g.int(0, 30) / 2, g.int(0, 30) / 2].sort((a, b) => a - b), broken = g.chance(0.1)
  assert.deepEqual(byY(list, t => t.y, t => t.wild)(broken ? NaN : lo, hi), list.filter(t => broken || t.wild || Number.isNaN(t.y) || t.y >= lo && t.y <= hi))
}) // 84d85a4b

prop("가로선과 글 조각이 네 배로 늘어도 조각 높이를 읽는 횟수는 여섯 배를 넘지 않는다", 3, g => {
  const drop = g.num(0.5, 2)
  const reads = (n: number) => {
    let count = 0
    const y = (k: number) => 800 - k * 780 / n, x = (k: number) => 60 + k % 2 * 40
    const items = g.times(n, k => ({ ...item("밑줄글", x(k), 0, 30, 3, "F"), get y() { count++; return y(k) } }))
    read(g, items, { horizontals: items.map((_, k) => line(x(k), y(k) - drop, x(k) + 30, y(k) - drop)), verticals: [] })
    return count
  }
  const ratio = reads(400) / reads(100)
  assert.ok(ratio < 6, `${ratio}배`)
}) // 84d85a4b

// ─── 읽는 차례 ───

// 글이 쪽 높이 절반에 못 미치게 퍼지면 지금 코드는 왼쪽 단 틀 하나로 두 단 줄을 이어 읽는다
prop("글이 쪽 높이 절반 넘게 퍼진 두 단 쪽은 왼쪽 단에 작은 상자나 긴 틀이 있어도, 글이 적어 가운데 세로선만 두 단을 가를 때도 왼쪽 단을 다 읽은 뒤 오른쪽 단을 읽는다", 60, g => {
  const ruled = g.chance(0.4), n = ruled ? g.int(3, 5) : g.int(18, 30), pitch = Math.round(g.num(430, 620) / (n - 1)), y = (k: number) => 760 - k * pitch
  const cols = [60, 325].map(x => g.times(n, k => { const len = k % 5 === 3 ? g.int(5, 15) : 16; return item(g.word(len), x, y(k), len * 13, 12) }))
  const middle = W * g.num(0.49, 0.54)
  let lines = { horizontals: [] as ReturnType<typeof line>[], verticals: ruled ? [line(middle, y(n), middle, 775)] : [] }
  if (!ruled || g.chance(0.4)) {
    const a = g.int(1, n - 2), b = Math.min(n - 1, a + (ruled ? 0 : g.pick([0, 0, 3, 5, 8])))
    lines = both(lines, grid([52, Math.max(...cols[0].slice(a, b + 1).map(t => t.x + t.w)) + 8], [y(a) + 15, y(b) - 4]))
  }
  assert.equal(flow(read(g, cols.flat(), lines)), texts(cols.flat()).join(""))
}) // 733c1794 d4c170f9 d0bea745

// 줄 높이 차가 3pt 안이면 같은 줄로 보아 두 단이 표가 된다
prop("표 아래 두 단 글은 줄 높이가 4pt 이상 엇갈리면 표, 왼쪽 단, 오른쪽 단 차례로 읽는다", 40, g => {
  const font = g.pick(["F", "ocr"]), pitch = g.int(16, 24), n = g.int(3, 8), off = g.int(4, pitch - 4)
  const cells = g.times(6, k => item(g.word(4), 110 + k % 2 * 200, 670 - (k >> 1) * 50, 40, 10, font))
  const cols = [[50, 0], [350, off]].flatMap(([x, d]) => g.times(n, k => item(g.word(10), x, 500 - k * pitch - d, 150, 10, font)))
  assert.equal(flow(read(g, [...cells, ...cols], grid([100, 300, 500], [700, 650, 600, 550]))), texts([...cells, ...cols]).join(""))
})

// 돌린 쪽에서 열 수까지 같으면 지금 코드는 위아래 글을 한 표로 묶는다
prop("표를 사이에 두고 줄 맞춘 위아래 글은 열 수가 표와 다르면, 돌리지 않은 쪽에서는 같아도 표를 건너 한 표가 되지 않고, 위 글·표·아래 글 차례로 읽는다", 60, g => {
  const c = g.int(3, 9), k = g.pick([c, g.int(3, 4)]), r = g.int(3, 6), xs = steps(60, 480 / c, c), ys = steps(560, -24, r)
  const row = (tag: string, y: number) => g.times(k, i => item(tag + g.word(3), 64 + i * 480 / k, y, 44))
  const above = g.times(g.int(2, 5), i => row("위", 570 + i * 20)).flat(), below = g.times(g.int(1, 4), i => row("밑", ys[r] - 22 - i * 20)).flat()
  const cells = g.times(r, i => g.times(c, j => item(g.word(2), xs[j] + 8, ys[i] - 17, 22)))
  const out = read(g, [...above, ...cells.flat(), ...below], grid(xs, ys), k === c || g.chance(0.5) ? true : undefined)
  const [head, tail] = flow(out).split(texts(cells.flat()).join(""))
  assert.deepEqual([head.length, head.includes("밑"), tail?.length, tail?.includes("위")], [above.length * 4, false, below.length * 4, false])
  assert.ok(tables(out).some(t => t.join() === cells.map(texts).join()))
}) // 4a70c349 e8145176

// ─── 격자 표 ───

prop("쪽 테두리 안에 표가 있으면 표는 안쪽 표뿐이고, 표 왼쪽 변이 테두리에 합쳐졌어도 첫 열이 남으며, 본문은 표 밖에 남는다", 50, g => {
  const c = g.int(3, 4), r = g.int(3, 6), h = g.int(30, 60), own = g.chance(0.4), ys = steps(60 + r * h, -h, r)
  const xs = [own ? 60 : 39, ...steps(140, g.int(100, 130), c - 2), 549], inner = grid(xs, ys)
  if (!own) inner.verticals.shift()
  const cells = g.times(r, i => g.times(c, k => item(g.word(g.int(2, 5)), xs[k] + 12, ys[i] - h / 2 - 6, 60, 12))), body = g.times(g.int(6, 10), i => item(g.word(20), 50, 770 - i * 30, 450, 12))
  const out = read(g, [...body, ...cells.flat()], both(grid([38, 561], [794, 42]), inner))
  assert.deepEqual(tables(out), [cells.map(texts)])
  assert.equal(prose(out).replace(/\s/g, ""), texts(body).join(""))
}) // d4050eac

prop("숫자 표의 맨 위와 맨 아래 가로선이 둘 다 같은 쪽 세로선 밖으로 뻗고 그 사이에 글이 있으면 그 글이 바깥 열이 되고, 한쪽만 뻗으면 표 밖 글이다", 60, g => {
  const c = g.int(3, 5), r = g.int(2, 5), xs = steps(g.int(130, 180), 70, c), ys = steps(600, -30, r), left = g.chance(0.5), lone = g.pick([-1, -1, 0, r])
  const lines = grid(xs, ys)
  lines.horizontals.forEach((l, i) => {
    const reach = lone >= 0 && i !== lone ? 0 : i % r ? 100 : g.int(45, 100)
    if (left) l.x1 -= reach
    else l.x2 += reach
  })
  const names = ys.slice(1).map(y => item(g.word(2), left ? xs[0] - 36 : xs[c] + 12, y + 10, 22)), values = ys.slice(1).map(y => g.times(c, k => item(`${g.int(1, 99)}.${g.int(0, 9)}`, xs[k] + 20, y + 10, 30)))
  const out = read(g, [...names, ...values.flat()], lines)
  assert.deepEqual(tables(out)[0], values.map((row, i) => lone >= 0 ? texts(row) : left ? [names[i].text, ...texts(row)] : [...texts(row), names[i].text]))
  for (const t of texts(names)) assert.ok(flow(out).includes(t))
}) // e65f46b0

/** 머리 한 행(wide 면 묶음 제목 행까지 둘) 아래 격자 행 bands 개에 글줄이 행 괘선 없이 쌓인 OCR 표. kind 는 열마다 어떤 글인지를 공백으로 이은 것이고, body[격자 행][글줄][열] 이 본문 글이다 */
function stacked(g: Gen, kind: string, bands: number, wide = false) {
  const make: Record<string, (l: number) => string> = {
    수: () => comma(g), 빈수: l => l % 4 === 1 ? "" : comma(g), 이름: () => g.word(4), 짧은대시: () => `- ${g.word(g.int(2, 6))}`, 긴대시: () => `- ${g.word(g.int(7, 9))}`,
    글머리: () => `○${g.word(3)}`, 이름과수: () => g.word(2) + comma(g), 빈열: () => "",
  }
  const cols = kind.split(" "), xs = steps(50, 120, cols.length), ys = wide ? [790, 768, 746] : [790, 768], items: NormItem[] = []
  const put = (t: string, col: number, y: number) => { if (t) items.push(item(t, xs[col] + 20, y, t.length * 6)) }
  cols.forEach((_, k) => { if (k || !wide) put(g.word(wide ? 2 : 3), k, ys.at(-1)! + 6) })
  if (wide) { put("구분", 0, 774); put("묶음 제목", 2, 774) }
  const body = g.times(bands, () => {
    const top = ys.at(-1)!, rows = g.times(bands > 5 ? 3 : g.int(3, 7), l => cols.map(c => make[c](l)))
    rows.forEach((row, l) => row.forEach((t, k) => put(t, k, top - 14 - l * 15)))
    ys.push(top - rows.length * 15 - 4)
    return rows
  })
  const lines = grid(xs, ys)
  if (wide) { lines.horizontals[1].x1 = xs[1]; for (const v of lines.verticals.slice(2, -1)) v.y2 = 768 }
  return { items, lines, body }
}
const NUMERIC = ["수 수 빈수 빈수", "이름 빈수 빈열", "짧은대시 수 빈수", "수 이름과수 이름과수"]
/** 표 본문의 마지막 행들이 rows 와 같은지 본다. 깨지면 표 꼴과 나온 표를 찍는다 */
const sameRows = (out: IRBlock[], rows: string[][], kind: string) => assert.deepEqual(tables(out)[0].slice(-rows.length), rows, `${kind}: ${JSON.stringify(tables(out)[0])}`)

// 머리 글까지 센 숫자 줄이 35% 에 못 미치거나 본문 격자 행이 둘뿐이면 지금 코드는 일부 행을 펼치지 않는다
prop("행 괘선 없이 줄이 쌓인 숫자 표는 숫자 줄이 35% 이상이고 본문 격자 행이 셋 이상이면 빈 값, 대시까지 7자 이하인 이름표, 이름과 수가 한 상자인 줄이 있어도 줄마다 한 행이 된다", 40, g => {
  const kind = g.pick(NUMERIC), { items, lines, body } = stacked(g, kind, g.int(3, 5))
  sameRows(read(g, items, lines), body.flat(), kind)
}) // 3057ae32 66dad845 f330d547

prop("○ 글머리나 대시까지 8자 이상인 줄이 한 칸에 둘 이상이면 숫자 표라도 펼치지 않고 칸마다 줄 목록으로 남는다", 20, g => {
  const kind = `${g.pick(["글머리", "긴대시"])} 수 빈수`, { items, lines, body } = stacked(g, kind, g.int(3, 5))
  sameRows(read(g, items, lines), body.map(rows => rows[0].map((_, k) => rows.map(row => row[k]).filter(Boolean).join("\n"))), kind)
}) // f330d547

prop("줄이 쌓인 숫자 표는 격자 행이 열둘을 넘어도 줄마다 한 행이 된다", 12, g => {
  const kind = g.pick(NUMERIC), { items, lines, body } = stacked(g, kind, g.int(12, 15))
  sameRows(read(g, items, lines), body.flat(), kind)
}) // 3ae743f0

prop("쌓인 줄을 펼친 표에도 머리 칸 합침이 남고, 표 위 단위 줄은 사라지지 않는다", 30, g => {
  const kind = g.pick(NUMERIC), { items, lines, body } = stacked(g, kind, g.int(3, 5), true), unit = g.chance(0.7) ? "(단위:천원)" : ""
  const out = read(g, [...items, ...unit ? [item(unit, lines.horizontals[0].x2 - 90, 790 + g.int(-4, 6), 80)] : []], lines)
  sameRows(out, body.flat(), kind)
  assert.equal(out.find(b => b.table)!.table!.cells.flat().find(c => c.text === "묶음 제목")?.colSpan, kind.split(" ").length - 1, `${kind}: 머리 칸 합침`)
  assert.ok(flow(out).includes(unit), `${kind}: 단위 줄`)
}) // 2e5e84be 3ae743f0

prop("머리와 본문 한 행뿐인 표는 긴 글 칸이 둘 이상이면 본문이 한 행으로 남아 칸마다 줄 차례를 지키고, 하나뿐이면 줄마다 한 행이 된다", 40, g => {
  const c = g.int(3, 5), n = g.int(8, 12), xs = steps(50, 495 / c, c), y = (l: number) => 660 - l * 14, long = new Set(g.shuffle(steps(0, 1, c - 1)).slice(0, g.int(1, 2))), lone = long.size === 1
  const cols = g.times(c, k => g.times(long.has(k) || lone ? n : 1, l => item(long.has(k) ? g.word(g.int(8, 11)) : lone ? comma(g) : g.word(2), xs[k] + 5, y(l), 80)))
  const out = read(g, [...xs.slice(1).map((_, k) => item(g.word(2), xs[k] + 20, 682, 20)), ...cols.flat()], grid(xs, [700, 676, y(n)]))
  const body = tables(out)[0].slice(1).map(row => row.map(t => t.replace(/\s/g, "")))
  assert.deepEqual(body, lone ? g.times(n, l => cols.map(col => col[l].text)) : [cols.map(col => texts(col).join(""))])
}) // 135614e2

prop("OCR 쪽의 가로 막대도 텍스트층처럼 위아래 글을 분수로 접고, 양 끝이 세로 괘선 3pt 안에 있는 표 칸 괘선은 접지 않는다", 40, g => {
  const x = g.int(150, 300), y = g.int(300, 700), top = g.word(g.int(2, 4)), bottom = g.word(g.int(2, 5)), w = Math.max(top.length, bottom.length) * 11 + g.int(4, 14)
  const lines = grid([x, x + w], [y]), side = g.chance(0.5)
  lines.verticals = side ? [x - g.num(1.5, 3), x + w + g.num(1.5, 3)].map(v => line(v, y - g.int(15, 40), v, y + g.int(15, 40))) : []
  const folds = (font: string) => {
    const at = (t: string, left: number, base: number) => item(t, left, base, t.length * 11, 11, font)
    const items = [at("배출량", x - 60, y - 3), at("=", x - 16, y - 3), ...[top, bottom].map((t, i) => at(t, Math.round(x + (w - t.length * 11) / 2), i ? y - 10 : y + 2))]
    return flow(read(g, items, structuredClone(lines))).includes("\\frac")
  }
  assert.equal(folds("ocr"), !side)
  if (!side) assert.ok(folds("F"))
}) // 8f2ce24b 9d76508f

prop("머리 칸마다 안쪽에 떠 있는 상자의 글은 제 머리 칸에 들고 표 밖에 남는 글이 없다", 30, g => {
  const c = g.int(3, 5), xs = steps(57, g.int(62, 100), c), ys = [560, 560 - g.int(24, 28)], dx = g.num(4.2, 6), dy = g.num(3.3, 4)
  g.times(3, () => ys.push(ys.at(-1)! - g.int(40, 60)))
  const cells = ys.slice(1).map(y => g.times(c, k => item(g.word(3), xs[k] + 10, y + 8, 24, 8)))
  const boxes = g.times(c, k => grid([xs[k] + dx, xs[k + 1] - dx], [ys[0] - dy, ys[1] + dy]))
  const out = read(g, cells.flat(), boxes.reduce(both, grid(xs, ys)))
  assert.deepEqual(tables(out), [cells.map(texts)])
  assert.equal(prose(out).trim(), "")
}) // 0f32fda4

prop("한 글자 네모 칸이 이어진 서식에서 칸 글자는 차트 값으로 뽑히지 않고 왼쪽 이름과 같은 줄에 이름, 글자 차례로 남는다", 30, g => {
  const n = g.int(4, 6), xs = steps(240, 24, 5), ys = steps(580, -20, n), blank = g.int(1, n - 2)
  const rows = g.times(n, r => [item(g.word(3), 150, ys[r] - 15, 32, 8), ...g.times(2, k => item(String(g.int(0, 9)), xs[k] + 8, ys[r] - 15, 8, 8))]).filter((_, r) => r !== blank)
  const lines = read(g, rows.flat(), grid(xs, ys)).flatMap(b => b.table ? tables([b])[0].map(r => r.join("")) : (b.text ?? "").split("\n")).map(t => t.replace(/\s/g, ""))
  for (const row of rows) assert.ok(lines.includes(texts(row).join("")), JSON.stringify([texts(row), lines]))
}) // 0f32fda4

prop("칸 끝까지 쓴 OCR 줄은 가운데가 격자 안이면 글자 높이 절반까지 바깥 세로선을 넘어도 그 칸 글이다", 30, g => {
  const x = g.int(160, 200), h = g.int(10, 14), end = 300 + g.num(3.2, h * 0.5 - 0.1), cells = [item(g.word(2), 110, 582, 16, 8), item(g.word(8), x + 8, 582, end - x - 8, h), item(g.word(2), 110, 560, 16, 8), item(g.word(2), x + 10, 560, 16, 8)]
  assert.deepEqual(tables(read(g, cells, grid([100, x, 300], [600, 578, 556]))), [[texts(cells.slice(0, 2)), texts(cells.slice(2))]])
}) // 0f32fda4

prop("좁은 상자 안에 다 드는 OCR 줄은 오른쪽 변에 얼마나 붙든 상자 글로 위에서 아래로 읽고, 상자 아래 글은 그 뒤에 온다", 40, g => {
  const w = g.int(18, 60), n = g.int(3, 6), right = 100 + w, pitch = g.int(13, 16)
  const words = g.times(n, k => { const left = g.num(2.2, 4), gap = g.num(0, 4); return item(g.word(2), 100 + left, 600 - k * pitch, w - left - gap, 10) })
  const after = item(g.word(12), 80, 600 - n * pitch - 40, 200)
  assert.equal(flow(read(g, [...words, after], grid([100, right], [614, 594 - (n - 1) * pitch]))), texts([...words, after]).join(""))
}) // b157387f

prop("칸 네 개가 만나는 자리에 걸쳐 어느 칸에도 못 든 글은 표 밖 글로 남고, 칸 글은 그대로다", 30, g => {
  const xs = [100, 300, 500], ys = steps(700, -50, 3), size = g.int(56, 64), k = g.int(1, 2)
  const cells = g.times(3, i => [item(g.word(3), 110, ys[i] - 30, 30, 10, "F"), item(comma(g), 440, ys[i] - 30, 30, 10, "F")])
  const out = read(g, [...cells.flat(), item("세로쓰기헤더", 300 - size / 2 + g.int(-1, 1), ys[k] - size / 2, size, size, "F")], grid(xs, ys))
  assert.deepEqual(tables(out), [cells.map(texts)])
  assert.ok(prose(out).includes("세로쓰기헤더"))
})

// ─── 쪽 파서 ───

const show = (text: string, x: number, y: number, size = 12) => `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET\n`
const image = (x: number, y: number, w: number, h: number) => `q ${w} 0 0 ${h} ${x} ${y} cm /Im0 Do Q\n`
const rules = (lines: ReturnType<typeof grid>) => [...lines.horizontals, ...lines.verticals].map(l => `${l.x1} ${l.y1} m ${l.x2} ${l.y2} l S\n`).join("")
const latin = (g: Gen, n: number) => g.times(n, () => g.pick("abcdefghijkmnoprstuvwxyz")).join("")
/** 쪽마다 내용 스트림 하나인 PDF. 글꼴 F1 은 Helvetica, 그림 Im0 은 회색 네모다 */
function pdf(pages: string[], w = W, h = H): ArrayBuffer {
  const stream = (dict: string, body: string) => `<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", stream("/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8", "0000"),
    ...pages.flatMap((body, i) => [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /Font << /F1 3 0 R >> /XObject << /Im0 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`, stream("", body)]),
  ]
  return Uint8Array.from(Buffer.from(`%PDF-1.4\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join("")}trailer\n<< /Root 1 0 R >>`)).buffer
}
const codes = (warnings: ParseWarning[] | undefined, code: string) => (warnings ?? []).filter(w => w.code === code)

prop("읽을 쪽이 하나도 없는 요청은 이미지 문서도 OCR 이 필요한 문서도 아니다", 6, async g => {
  const n = g.int(1, 3), r = await parsePdfDocument(pdf(g.times(n, () => g.pick(["", show(latin(g, 30), 60, 700)]))), { pages: g.pick([`${n + g.int(1, 9999)}`, `${n + 1}-${n + 5}`, [n + 3]]), ocr: false })
  assert.deepEqual([!!r.isImageBased, codes(r.warnings, "NEEDS_OCR")], [false, []])
}) // 36be3d31

prop("글이 있는 쪽의 글 없는 그림은 쪽 넓이 2% 를 넘거나, 0.5% 를 넘는 가는 띠나 쪽 머리(위 20%) 로고면 받은 OCR 함수가 그 그림만 한 번 읽어 그림 자리에 넣고, 더 작으면 부르지 않는다", 20, async g => {
  // 300×400 쪽의 2% 는 2,400pt², 0.5% 는 600pt², 띠 높이 한계는 16pt, 쪽 머리는 y 320 위다
  const kind = g.pick(["큰 그림", "가는 띠", "머리 로고", "작은 그림", "머리 점"]), head = kind.startsWith("머리")
  const h = kind === "큰 그림" ? g.int(20, 130) : kind === "가는 띠" ? g.int(6, 15) : g.int(20, 40)
  const [least, most] = kind === "큰 그림" ? [2_450, 240 * h] : kind === "머리 점" ? [200, 580] : [kind === "가는 띠" ? Math.max(620, h * h * 6) : 620, 2_350]
  const w = g.int(Math.ceil(least / h), Math.floor(Math.min(240, most / h))), y = head ? g.int(322, 395 - h) : g.int(80, 245 - h)
  const found = `MARK ${latin(g, 8)}`, lines = g.times(5, () => latin(g, 35)), calls: number[] = []
  const r = await parsePdfDocument(pdf([lines.map((t, i) => show(t, 30, i < 4 ? 300 - i * 14 : 60)).join("") + image(g.int(20, 280 - w), y, w, h)], 300, 400), {
    ocr: async png => { calls.push(Buffer.from(png).readUInt32BE(16) / Buffer.from(png).readUInt32BE(20)); return found },
  })
  const small = kind === "작은 그림" || kind === "머리 점"
  assert.deepEqual(calls.map(ratio => Math.abs(ratio * h / w - 1) < 0.15), small ? [] : [true], kind)
  assert.deepEqual(r.markdown.match(/\w{30,}|MARK \w+/g), small ? lines : head ? [found, ...lines] : [...lines.slice(0, 4), found, lines[4]], kind)
}) // b32030fe dff66127

// 내장 OCR 은 빈 폴더에서 모델을 못 찾고 받으러 나가지도 못해 실패한다
process.env.KORDOC_OFFLINE = "1"
process.env.KORDOC_MODEL_CACHE = join(tmpdir(), "kordoc-prop-no-models")
/** 스캔·글·글과 그림 쪽이 섞인 문서를 읽은 결과. missed 는 읽은 글이 없는 그 갈래 쪽 번호, warned 는 그 알림이 가리킨 쪽 번호다 */
async function mixedOcr(g: Gen) {
  const kinds = g.times(g.int(1, 4), () => g.pick(["스캔", "스캔", "글", "글과 그림"])), mode = g.pick(["함수", "함수", "내장", "끔"])
  const layer = kinds.map(k => k === "스캔" ? "" : latin(g, 50)), found = kinds.map(k => mode === "함수" && k !== "글" && g.chance(0.5) ? g.word(12) : "")
  const pages = kinds.map((k, i) => (layer[i] ? show(layer[i], 10, 170, 6) : image(0, 0, 200, 200)) + (k === "글과 그림" ? image(20, 20, 100, 80) : ""))
  const ocr = async (_: Uint8Array, page: number) => { if (!found[page - 1] && g.chance(0.5)) throw new Error("공급자 오류"); return found[page - 1] }
  const { blocks, warnings } = await parsePdfDocument(pdf(pages, 200, 200), { ocr: mode === "함수" ? ocr : mode === "내장" })
  return {
    kinds, mode, layer, found, blocks, warnings: warnings ?? [],
    missed: (...of: string[]) => kinds.flatMap((k, i) => of.includes(k) && !found[i] ? [i + 1] : []), warned: (code: string) => codes(warnings, code).map(w => w.page),
  }
}

// 글 쪽끼리 문단이 이어지면 지금 코드는 앞쪽 그림에서 읽은 글을 뒤쪽 글 다음에 두므로 차례는 보지 않는다
prop("OCR 함수가 못 읽은 쪽은 쪽마다, 모델이 없는 내장 OCR 은 문서에 한 번 OCR_FAILED 로 알리고, 읽은 글은 제 쪽 번호를 달며 텍스트층 글은 그대로다", 16, async g => {
  const { mode, layer, found, blocks, missed, warned } = await mixedOcr(g), targets = missed("스캔", "글과 그림"), isRead = (b: IRBlock) => !!b.text && found.includes(b.text)
  assert.deepEqual(blocks.filter(isRead).map(b => [b.pageNumber, b.text]), found.flatMap((t, i) => t ? [[i + 1, t]] : []), mode)
  assert.equal(flow(blocks.filter(b => !isRead(b))), layer.join(""), mode)
  assert.deepEqual(warned("OCR_FAILED"), mode === "함수" ? targets : mode === "내장" && targets.length ? [undefined] : [], mode)
})

// 스캔뿐인 문서는 한 쪽도 못 읽었을 때만 쪽 번호 없는 NEEDS_OCR 하나로 알린다
prop("못 읽은 스캔 쪽은 NEEDS_OCR, 못 읽은 큰 그림은 SKIPPED_IMAGE 가 쪽 번호로 가리키고, OCR 을 켠 호출에는 다시 켜라는 말 대신 까닭을 적는다", 20, async g => {
  const { kinds, mode, found, missed, warned, warnings } = await mixedOcr(g), scanOnly = kinds.every(k => k === "스캔")
  assert.deepEqual([warned("NEEDS_OCR"), warned("SKIPPED_IMAGE")], scanOnly ? [found.some(Boolean) ? [] : [undefined], []] : [missed("스캔"), missed("스캔", "글과 그림")], mode)
  for (const { code, message } of warnings) {
    assert.equal(message.includes("ocr: true"), mode === "끔", message)
    if (code === "NEEDS_OCR" && mode !== "끔") assert.match(message, mode === "내장" ? /사유: .*모델/ : /OCR_FAILED/)
  }
}) // bc562466

/** 한글 음절처럼 떨어진 두 윤곽(ㄱ자와 세로획)을 한 번에 채운 글자. k 가 모양을 바꾼다 */
const glyph = (x: number, top: number, k: number, w = 4 + k % 5 * 0.6, h = 4 + k % 2) =>
  `q 1 0 0 1 ${x} ${top} cm 0 0 m ${w} 0 l ${w} -${h} l ${w - 1} -${h} l ${w - 1} -1 l 0 -1 l h ${w + 1} 0 m ${w + 2} 0 l ${w + 2} -${7 + k % 3} l ${w + 1} -${7 + k % 3} l h f Q\n`

prop("글자를 곡선으로 그린 글줄이 쪽 글의 대부분이면 OCR 이 필요한 까닭이 곡선 글자다. 같은 무늬·들쭉날쭉한 아이콘·홑윤곽 도형이거나 텍스트층이 덮거나 훨씬 많으면 아니다", 18, async (g, i) => {
  const kind = ["글줄", "무늬", "아이콘", "도형", "덮은 글", "본문"][i % 6], rows = g.int(5, 7), cols = g.int(11, 14)
  const shapes = g.times(rows * cols, k => {
    const x = 60 + k % cols * 10, top = 700 - Math.floor(k / cols) * 20
    return kind === "도형" ? `${x} ${top - 8} 8 8 re f\n` : glyph(x, top - (kind === "아이콘" ? k % cols % 4 : 0), kind === "무늬" ? 0 : k)
  })
  const over = kind === "덮은 글" ? g.times(rows, r => `3 Tr ${show("W".repeat(cols + 1), 60, 691 - r * 20, 10)}`) : kind === "본문" ? g.times(12, r => show(latin(g, 70), 60, 540 - r * 14, 10)) : []
  const r = await parsePdfDocument(pdf([["0 g", ...shapes, show("Page 1 - 2026", 60, 750, 10), ...over].join("\n")]), { ocr: false })
  const { ocrReason, needsOcr } = r.pageQuality![0]
  assert.equal(ocrReason === "vector_text", kind === "글줄", kind)
  assert.equal(codes(r.warnings, "NEEDS_OCR").some(w => w.page === 1 && w.message.includes("곡선")), kind === "글줄")
  if (kind === "본문") assert.equal(needsOcr, false)
})

prop("곡선 글자가 40개 이상이고 쪽 글자의 4분의 1 이상이면 텍스트층이 비어도 vector_text 이고, 아니면 글자 20자 미만만 low_text 다", 60, g => {
  const curves = g.pick([0, 39, 40, 41, g.int(0, 200)]), chars = g.pick([0, 19, 20, curves * 3, curves * 3 + 1]), q = computePageQuality(1, "가 ".repeat(chars), curves)
  const want = curves >= 40 && curves * 3 >= chars ? "vector_text" : chars < 20 ? "low_text" : undefined
  assert.deepEqual([q.ocrReason, q.needsOcr, q.textChars], [want, !!want, chars])
  if (!curves) assert.deepEqual(computePageQuality(1, "가 ".repeat(chars)), q)
})

prop("표뿐인 쪽은 칸 글이 쪽 글자 수에 그대로 세어져 OCR 이 필요하지 않고, OCR 함수를 줘도 부르지 않는다", 6, async g => {
  const c = g.int(2, 4), r = g.int(3, 5), xs = steps(80, 110, c), ys = steps(700, -40, r), cells = g.times(r, () => g.times(c, () => latin(g, g.int(4, 9))))
  let calls = 0
  const out = await parsePdfDocument(pdf([rules(grid(xs, ys)) + cells.flatMap((row, i) => row.map((t, k) => show(t, xs[k] + 8, ys[i] - 25, 10))).join("")]), { ocr: async () => { calls++; return "" } })
  assert.deepEqual(tables(out.blocks), [cells])
  assert.deepEqual([calls, out.pageQuality![0].textChars, out.qualitySummary!.needsOcr, !!out.isImageBased, out.warnings ?? []], [0, cells.flat().join("").length, false, false, []])
})

prop("곡선 글자 쪽의 연산자에서는 글자 획과 클립만 빠지고, 그 괘선을 받은 OCR 은 머리 칸에 음영이 깔려도 글을 칸에 넣은 한 표를 낸다. 괘선이 없으면 표가 아니다", 8, async g => {
  const w = g.int(80, 160), xs = steps(100, w, 2), ys = steps(700, -g.int(36, 60), 2), cells = g.times(2, () => g.times(2, () => g.word(3)))
  const operators = async (clip: string, curves: string) => {
    const shade = [0, 1].map(k => `q ${xs[k]} ${ys[1]} ${w} ${ys[0] - ys[1]} re ${clip}0.8 g ${xs[k]} ${ys[1]} ${w} ${ys[0] - ys[1]} re f Q\n`)
    const doc = await openHayro(new Uint8Array(pdf([shade.join("") + curves + rules(grid(xs, ys))]))), { events, strings } = doc.events(0)
    doc.close()
    return hayroOps(events, strings)
  }
  const drawn = await operators("W n ", g.times(5, k => glyph(110 + k * 10, 690, k)).join("")), ops = ocrVectorOps(drawn, scanVectorGlyphs(drawn.fnArray, drawn.argsArray, []).paths)
  const painted = (o: { fnArray: ArrayLike<number> }) => Array.from(o.fnArray).filter(f => f === OPS.fill || f === OPS.stroke || f === OPS.clip).length
  assert.equal(painted(ops), painted(await operators("n ", "")))
  const found = cells.flatMap((row, i) => row.map((text, k) => ({ text, x: xs[k] + 20, y: H - ys[i] + 12, w: 40, h: 10, confidence: 0.99 })))
  assert.deepEqual([ops, undefined].map(o => tables(ocrItemsToBlocks(found, 1, W, H, 1, undefined, true, o))), [[cells], []])
})

const CAIRO = new URL("../bench/corpus/rhwp/task2243/36382819_gyeoljae_pm_traffic.pdf", import.meta.url)
it("코퍼스의 곡선 글자 결재문서는 세 쪽 모두 vector_text 이고 텍스트층에 한글이 없다", { skip: !existsSync(CAIRO) }, async () => {
  const r = await parsePdfDocument(Uint8Array.from(readFileSync(CAIRO)).buffer, { ocr: false })
  assert.deepEqual(r.pageQuality!.map(q => q.ocrReason), ["vector_text", "vector_text", "vector_text"])
  assert.doesNotMatch(r.markdown, /[가-힣]/)
})

// ─── 표·목록·머리글·그림 ───

prop("열로 세운 표는 칸 글의 | 를 가리고 탭을 공백으로 바꿔 모든 줄의 칸 수가 같고 글은 제 열에 남는다", 30, g => {
  const c = g.int(3, 5), xs = steps(0, 100, c - 1), rows = g.times(g.int(3, 6), i => g.times(c, () => g.word(2) + (i ? g.pick(["", "|", "\t"]) + g.int(1, 99) : "")))
  const out = extractWithColumns(rows.map((row, i) => row.map((t, k) => item(t, xs[k], 500 - i * 20, 30, 10, "F"))), xs)
  const got = out.split("\n").filter(l => l.startsWith("| ") && !l.startsWith("| -")).map(l => l.replaceAll("\\|", "\0").split("|").slice(1, -1).map(t => t.trim().replace("\0", "|")))
  assert.deepEqual(got, rows.map(row => row.map(t => t.replace("\t", " "))))
})

prop("세 쪽 이상 되풀이된 위아래 띠 글과 쪽 번호만 머리글·바닥글로 빠지고(글은 첫 쪽에 한 번 남는다), 두 쪽뿐이거나 띠 밖에서 되풀이된 글은 남는다", 30, g => {
  const n = g.int(2, 6), head = g.word(9), repeated = g.word(6), blocks: IRBlock[] = [], want: number[] = []
  g.times(n, p => [[head, 800, 1], [repeated, 600, 0], [g.word(12), 400, 0], [`- ${p + 1} -`, 20, 1]].forEach(([text, y, band]) => {
    if (band && n > 2 && (p || text !== head)) want.push(blocks.length)
    blocks.push({ type: "paragraph", text: String(text), pageNumber: p + 1, bbox: { page: p + 1, x: 57, y: Number(y), width: 400, height: 12 } })
  }))
  assert.deepEqual(removeHeaderFooterBlocks(blocks, new Map(g.times(n, p => [p + 1, H])), []), want)
})

prop("번호 목록의 하위 항목은 바로 이어질 때만 앞 번호 안에 들고 사이에 본문이 끼면 밖에 남으며, 옆 단에서 이어지는 번호는 앞 단 선지 안에 들지 않아 읽는 차례가 그대로다", 60, g => {
  const beside = g.chance(0.4), marks = (beside ? ["가. ", "나. ", "다. "] : ["① ", "② ", "③ "]).map(m => m + g.word(4))
  const left: [string, string[]][] = beside ? [["① 앞 단", []], ["② 앞 단", []]] : []
  const want = left.concat(...g.times(g.int(2, 4), i => {
    // 기호는 둘 이상 이어져야 목록이다: 하나만 안에 들면 본문 뒤에 다음 기호를 꼭 두고, 둘이면 가끔 둔다
    const inside = g.int(0, 3), number: [string, string[]] = [`${i + 1}. ${g.word(4)}`, marks.slice(0, inside)]
    return inside === 1 || inside === 2 && g.chance(0.5) ? [number, [g.word(9), []] as [string, string[]], [marks[inside], []] as [string, string[]]] : [number]
  }))
  const blocks = want.flat(2).map((text, k): IRBlock => ({ type: "paragraph", text: text as string, pageNumber: 1, bbox: { page: 1, x: k < left.length ? 60 : 309, y: k < left.length ? 190 - k * 24 : 780 - k * 24, width: 217, height: 21 } }))
  detectKoreanListBlocks(blocks)
  assert.deepEqual(blocks.map(b => [b.text, (b.children ?? []).map(c => c.text)]), want)
  // 본문에는 공백이 없다
  assert.ok(blocks.every(b => (b.type === "list") === b.text!.includes(" ")), "기호 붙은 글만 목록이다")
})

// 교차점마다 다른 교차점을 다 훑으면 열 배가 넘는다. CPU 시계가 15.6ms 씩 늘어나는 Windows CI 에서 작은 쪽이 16ms 로 나와 6.9배가 된 적이 있어 assertGrowth 로 견준다
it("괘선 교차점 수가 같으면 큰 격자 하나를 찾는 시간은 작은 격자 열여섯 개를 찾는 시간의 네 배를 넘지 않는다", () => {
  const find = (size: number, count: number) => elapsed(() => {
    for (let i = 0; i < count; i++) {
      const lines = grid(steps(0, 20, size - 1), steps(size * 20, -20, size - 1)), [found] = buildTableGrids(lines.horizontals, lines.verticals)
      assert.deepEqual([found.rowYs.length, found.colXs.length], [size, size])
    }
  })
  return assertGrowth(find(50, 16), find(200, 1), a => a * 4)
})

const paint = (data: Uint8Array | Uint8ClampedArray, size: number, kind: number) => ({ width: size, height: size, kind, data })

prop("그림이 개수 상한(기본 200개)이나 바이트 상한(기본 128MB)에 닿으면 남은 그림은 풀지 않고 SKIPPED_IMAGE 로 한 번 알린다", 20, async (g, i) => {
  const n = g.int(1, 6), left = g.int(1, 3), kind = ["개수 옵션", "기본 개수", "바이트 옵션", "기본 바이트"][i % 4], warnings: ParseWarning[] = []
  const state = createPdfImageState(undefined, false, false, kind === "개수 옵션" ? { maxImages: left } : kind === "바이트 옵션" ? { maxImageBytes: 1 } : undefined)
  if (kind === "기본 개수") state.imageIndex = 200 - left
  if (kind === "기본 바이트") state.totalBytes = 128 * 1024 * 1024 - 1
  let reads = 0
  const size = g.pick([64, 256]), objs = { get: (id: string, done?: (data: unknown) => void) => { reads++; done?.(paint(new Uint8Array(size * size * 3).fill(id.length), size, ImageKind.RGB_24BPP)) } }
  const got: number[] = []
  for (let p = 1; p <= n; p++) got.push((await extractPageImages({ objs, commonObjs: objs }, [OPS.paintImageXObject], [["i".repeat(p)]], p, state, warnings)).blocks.length)
  const kept = Math.min(n, kind.includes("바이트") ? 1 : left)
  assert.deepEqual([got, reads], [g.times(n, p => p < kept ? 1 : 0), kept], kind)
  assert.deepEqual(warnings.map(w => [w.page, w.code]), kept < n ? [[kept + 1, "SKIPPED_IMAGE"]] : [])
})

it("그림은 알파까지 그대로 PNG 가 되고, 읽다 실패한 그림만 빠진다", async () => {
  const rgba = Uint8Array.from({ length: 128 * 128 * 4 }, (_, i) => i + (i >> 9)), shifted = new Uint8ClampedArray(rgba.length + 2).subarray(1), broken = new Uint8ClampedArray(rgba.length)
  shifted.set(rgba)
  broken.subarray = () => { throw new RangeError("줄 읽기 실패") }
  const args = [paint(new Uint8Array(8 * 8 * 4), 8, ImageKind.RGBA_32BPP), paint(broken, 128, ImageKind.RGBA_32BPP), paint(shifted, 128, ImageKind.RGBA_32BPP)].map(p => [p])
  const objs = { get: () => undefined }, state = createPdfImageState(), warnings: ParseWarning[] = []
  const { blocks, images } = await extractPageImages({ objs, commonObjs: objs }, args.map(() => OPS.paintInlineImageXObject), args, 1, state, warnings)
  const kept = new Map([[1, blocks]])
  await flushPdfImages(state, warnings, kept, images)
  assert.deepEqual([images.map(i => i.filename), kept.get(1)!.map(b => b.text), warnings.map(w => w.code)], [["image_001.png", "image_003.png"], ["image_001.png", "image_003.png"], ["SKIPPED_IMAGE"]])
  assert.deepEqual(images[1].data, encodePng(128, 128, rgba))
})
