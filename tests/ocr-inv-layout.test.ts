/**
 * OCR 표 배치의 불변조건 — 증명(bench/ocr-proofs/layout.smt2)으로 닫지 못하는 규칙을 진짜 함수에 돌려 본다. 뒤의 번호는 증명과 같은 번호다.
 * 작은 격자·짧은 글은 전부 세고, 나머지는 무작위 입력으로 본다
 */

import assert from "node:assert/strict"
import { it } from "node:test"
import { prop, type Gen } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { chartPlotItems } from "../src/ocr/ocr-chart-axes.js"
import type { OcrItem } from "../src/ocr/engine.js"
import { splitOcrContactColumns, splitOcrJoinedHeaders, splitOcrNameValueColumns, splitOcrProseRows, splitStackedOcrRows, unframeOcrLayoutTables } from "../src/ocr/ocr-table-repair.js"
import { findOcrTextGaps, rememberOcrTextGaps, type OcrTextGap } from "../src/ocr/text-gaps.js"
import { commonGap } from "../src/pdf/ocr-column-cuts.js"
import { splitItemsAcrossColumns, splitItemsAtGutters } from "../src/pdf/ocr-gutter-columns.js"
import { mergeOcrImageRegions } from "../src/pdf/ocr-region-merge.js"
import { extendStraddledVerticals } from "../src/pdf/ocr-straddle-verticals.js"
import { anchorsOf } from "../src/pdf/part-join.js"
import { IMAGE_CELL_BOXES, IMAGE_CELLS } from "../src/pdf/table-meta.js"
import type { NormItem } from "../src/pdf/text-line.js"
import type { IRBlock, IRCell, IRTable } from "../src/types.js"

/** 규칙의 전제가 실제로 선 입력 수 — 마지막 시험이 빈 확인이 아니었는지 본다 */
const seen: Record<string, number> = {}
const saw = (what: string, yes: unknown = true) => { seen[what] = (seen[what] ?? 0) + (yes ? 1 : 0) }
const letters = (texts: Array<string | undefined>) => [...texts.join("").replace(/\s/g, "")].sort().join("")
/** 입력을 얼린다 — 고치면 던진다 */
const frozen = <T>(v: T): T => { if (v && typeof v === "object" && !Object.isFrozen(v)) { Object.freeze(v); Object.values(v).forEach(frozen) } return v }

// ── 표 고치기 (ocr-table-repair)

type Tile = [r: number, c: number, rs: number, cs: number]
/** rows×cols 격자를 직사각형 칸으로 나누는 모든 방법 */
function* tilings(rows: number, cols: number, used = 0): Generator<Tile[]> {
  let p = 0
  while (used >> p & 1) p++
  if (p === rows * cols) return yield []
  const r = Math.floor(p / cols), c = p % cols
  for (let rs = 1; r + rs <= rows; rs++) for (let cs = 1; c + cs <= cols; cs++) {
    let mask = 0
    for (let y = r; y < r + rs; y++) for (let x = c; x < c + cs; x++) mask |= 1 << y * cols + x
    if (used & mask) break
    for (const rest of tilings(rows, cols, used | mask)) yield [[r, c, rs, cs], ...rest]
  }
}
const cell = (text: string, colSpan = 1, rowSpan = 1): IRCell => ({ text, colSpan, rowSpan })
function tableOf(rows: number, cols: number, tiles: Tile[], fill: (tile: Tile, i: number) => Partial<IRCell>): IRBlock & { table: IRTable } {
  const cells = Array.from({ length: rows }, () => Array.from({ length: cols }, () => cell("")))
  tiles.forEach((tile, i) => { const [r, c, rs, cs] = tile; cells[r][c] = { ...cell("", cs, rs), ...fill(tile, i) } })
  return { type: "table", pageNumber: 1, bbox: { page: 1, x: 0, y: 0, width: 500, height: 700 }, table: { rows, cols, cells, hasHeader: true } }
}
/** 칸들이 격자를 겹침도 빈틈도 없이 덮고 덮인 자리는 빈 칸인지 본다 */
function assertTiled({ rows, cols, cells }: IRTable): void {
  const owned = cells.map(row => row.map(() => 0))
  assert.ok(cells.length === rows && cells.every(row => row.length === cols))
  cells.forEach((row, r) => row.forEach((c, k) => {
    if (owned[r][k]) return assert.ok(!c.text && !c.blocks && c.rowSpan === 1 && c.colSpan === 1)
    for (let y = r; y < r + c.rowSpan; y++) for (let x = k; x < k + c.colSpan; x++) { assert.ok(y < rows && x < cols && !owned[y][x]); owned[y][x] = 1 }
  }))
}
/** 표의 칸과 표 밖 문단 */
const contentOf = (blocks: IRBlock[]) => blocks.flatMap((b): Array<Partial<IRCell>> => b.table?.cells.flat() ?? [{ text: b.text }])

it("3×3 까지의 모든 칸 나눔에서 앵커는 자리마다 하나이고, 어느 칸에 연락처가 들어도 열을 가른 표는 바른 나눔이며 글자를 잃지 않는다", () => {
  // 열 가르기는 칸마다 가를 열의 왼쪽·위·오른쪽 가운데 어디인지만 보므로 세 열이면 모든 자리 관계가 나온다
  for (let rows = 1; rows <= 3; rows++) for (let cols = 1; cols <= 3; cols++) for (const tiles of tilings(rows, cols)) {
    assert.deepEqual(anchorsOf(tableOf(rows, cols, tiles, () => ({})).table).map(a => [a.r, a.c, a.rs, a.cs]), tiles)
    for (let mask = 0; mask < 1 << tiles.length; mask++) {
      const block = tableOf(rows, cols, tiles, (_, i) => ({ text: mask >> i & 1 ? `과장 가나다 (044-215-100${i})` : `글${i}` })), before = letters(contentOf([block]).map(c => c.text))
      splitOcrContactColumns([block])
      assertTiled(block.table)
      // 글 없는 앵커가 생기면 늘어난 열을 덮지 못한 칸이 있다
      assert.ok(anchorsOf(block.table).every(a => a.cell.text))
      assert.equal(letters(contentOf([block]).map(c => c.text)), before)
      saw("연락처 열을 가른 나눔", block.table.cols > cols)
    }
  }
}) // layout-13 layout-14 layout-15 layout-17

const comma = (g: Gen) => g.int(1000, 9_999_999).toLocaleString("en-US")
const sentence = (g: Gen) => `${g.times(6, () => g.word(4)).join(" ")}다`
const TEXT: Record<string, (g: Gen, lines: number) => string> = {
  글: g => g.word(3), 빈칸: () => "", 수: comma, 문장: g => g.pick(["", "※ "]) + sentence(g),
  연락처: g => `과장 ${g.word(3)} ${g.pick(["(044-215-2810)", "ab c@korea.kr"])}`,
  순위: g => `${g.word(3)}${g.pick(["", " "])}${comma(g)}${g.chance(0.2) ? "\n" + g.word(2) : ""}`,
  쌓임: (g, n) => g.times(n - (n > 4 && g.chance(0.2) ? 1 : 0), () => comma(g)).join("\n"),
  머리: (g, n) => g.times(n, () => g.word(2)).join(" "),
}
/** 병합이 섞인 표. 열마다 주로 드는 글이 있고, 가끔 표 폭을 덮는 문장 행과 안쪽 표가 든 칸이 있다 */
function messy(g: Gen) {
  const rows = g.int(3, 9), cols = g.int(1, 5), used = Array.from({ length: rows }, () => Array(cols).fill(false)), tiles: Tile[] = [], main = g.times(cols, () => g.pick([...Object.keys(TEXT), "수", "수", "수", "수"])), lines = g.int(2, 6)
  used.forEach((row, r) => {
    const wide = row.every(u => !u) && g.chance(0.15)
    for (let c = 0; c < cols; c++) if (!row[c]) {
      let cs = wide ? cols : r === 0 || g.chance(0.1) ? g.int(1, cols - c) : 1
      while (used[r].slice(c, c + cs).some(Boolean)) cs--
      const rs = wide || g.chance(0.9) ? 1 : g.int(1, rows - r)
      for (let y = r; y < r + rs; y++) used[y].fill(true, c, c + cs)
      tiles.push([r, c, rs, cs])
    }
  })
  const inner = (): Partial<IRCell> => { const b = tableOf(2, 1, [[0, 0, 1, 1], [1, 0, 1, 1]], () => ({ text: comma(g) })); return { blocks: [b], text: b.table.cells.map(row => row[0].text).join("\n") } }
  return tableOf(rows, cols, tiles, ([r, c, , cs]) => g.chance(0.05) ? inner() : { text: TEXT[cs === cols && r ? "문장" : r === 0 && cs > 1 ? "머리" : g.chance(0.9) ? main[c] : g.pick(Object.keys(TEXT))](g, r ? lines : cs) })
}

prop("표 고치기는 어떤 표에서도 바른 나눔을 지키고 글자와 안쪽 표를 잃거나 되풀이하지 않는다. 한 번 고친 표는 다시 고쳐도 그대로다", 1000, g => {
  let blocks: IRBlock[] = [messy(g)]
  for (const [name, repair] of Object.entries({ 쌓인행: splitStackedOcrRows, 이름값: splitOcrNameValueColumns, 연락처: splitOcrContactColumns, 붙은머리: splitOcrJoinedHeaders, 산문행: splitOcrProseRows })) {
    const was = structuredClone(blocks), nested = contentOf(blocks).flatMap(c => c.blocks ?? []), rows = blocks.flatMap(b => b.table!.cells)
    blocks = repair(blocks)
    saw(name, JSON.stringify(blocks) !== JSON.stringify(was))
    for (const b of blocks) if (b.table) assertTiled(b.table)
    assert.equal(letters(contentOf(blocks).map(c => c.text)), letters(contentOf(was).map(c => c.text)), name)
    assert.deepEqual(contentOf(blocks).flatMap(c => c.blocks ?? []), nested, name)
    // 산문 행은 행을 차례대로 한 번씩만 낸다
    if (name === "산문행") assert.deepEqual(blocks.flatMap((b): unknown[] => b.table?.cells ?? [b.text]), rows.map(row => blocks.some(b => b.table?.cells.includes(row)) ? row : row[0].text.trim()))
    if (name !== "쌓인행") { const once = structuredClone(blocks); assert.deepEqual(repair(blocks), once, name) }
  }
}) // layout-17 layout-18 layout-22 layout-23 layout-27 layout-28 layout-31 layout-34 layout-35 layout-37

prop("배치 틀을 풀면 칸마다 한 번씩, 왼쪽 열부터 위에서 아래로 나온다", 150, g => {
  const rows = g.int(2, 4), cols = g.int(1, 3), tiles = g.pick([...tilings(rows, cols)]), texts = tiles.map((_, i) => `${i + 1}. ${g.word(5)} 것은? ① ${sentence(g)}`), blocks: IRBlock[] = [{ type: "paragraph", text: texts[1] }]
  const table = tableOf(rows, cols, tiles, (_, i) => ({ text: texts[i], ...(i === 1 && { blocks }) })), out = unframeOcrLayoutTables([table], 900)
  assert.deepEqual(out.map(b => b.text), tiles.length > 1 ? tiles.map(([r, c], i) => ({ at: c * 9 + r, text: texts[i] })).sort((a, b) => a.at - b.at).map(t => t.text) : [undefined])
}) // layout-40

// ── 차트 눈금 (ocr-chart-axes)

const box = (text: string, x: number, y: number, w: number): OcrItem => ({ text, x, y, w, h: 14, confidence: 0.95 })

prop("차트 판 글로 고른 번호는 넣은 상자의 번호이고 상자는 바뀌지 않는다. 값이 모두 같은 표 행은 비교 이름표가 있어도 눈금이 아니다", 200, g => {
  const n = g.int(3, 7), step = g.int(1, 20), axis = g.times(n, i => box(String((n - i - 1) * step), 100 + g.num(-4, 4), 100 + i * 40, 20)), foot = g.times(g.int(3, 7), i => box(String(i * step), 140 + i * 50, 60 + n * 40 + g.num(0, 20), 20))
  const items = frozen(g.shuffle([...axis, ...foot, ...g.times(g.int(0, 9), () => box(g.pick(["H", "1:30", "Favours", "Number at Risk", "그림 1 가", "평일"]), g.num(0, 600), g.num(0, 500), g.num(5, 90)))])), drop = [...chartPlotItems(items)]
  saw("차트", drop.length)
  assert.ok(drop.every(i => Number.isInteger(i) && i >= 0 && i < items.length))
  const row = (values: number[]) => [box("우세 항목", 20, 100, 120), ...values.map((v, i) => box(String(v), 200 + (values[1] === values[0] ? i : v) * 90, 100, 20))]
  assert.deepEqual([row(Array(g.int(3, 7)).fill(n)), row([1, 2, 4])].map(items => chartPlotItems(items).size), [0, 4])
}) // layout-06 layout-10

// ── 빈칸 열 (ocr-column-cuts · ocr-gutter-columns)

it("틈 셋까지의 모든 놓임에서 공통 틈은 가장 많이(둘 이상) 겹친 자리의 가운데이고 틈을 준 차례와 무관하다", () => {
  const all: Array<{ left: number; right: number }> = []
  for (let left = 0; left < 5; left++) for (let right = left + 1; right <= 5; right++) all.push({ left, right })
  for (let code = 0; code < 16 ** 3; code++) {
    // 끝점이 여섯 자리면 세 틈의 앞뒤 차례가 모두 나온다. 번호 15 는 틈이 없는 자리다
    const gaps = [code & 15, code >> 4 & 15, code >> 8].flatMap(i => all[i] ?? []), ends = [...new Set(gaps.flatMap(g => [g.left, g.right]))].sort((a, b) => a - b)
    const spots = ends.slice(1).map((right, i) => ({ mid: (ends[i] + right) / 2, wide: right - ends[i], n: gaps.filter(g => g.left <= ends[i] && g.right >= right).length })).filter(s => s.n > 1)
    const best = spots.filter(s => s.n === Math.max(...spots.map(t => t.n)))
    assert.equal(commonGap(gaps), best[0]?.mid)
    assert.equal(commonGap(gaps, true), best.find(s => s.wide === Math.max(...best.map(t => t.wide)))?.mid)
  }
}) // layout-42 layout-49

prop("찾은 글 틈은 상자 안에서 왼→오로 겹치지 않고 글자 하나를 가르지 않는 자리에 있다", 150, g => {
  const parts = g.times(g.int(2, 6), () => g.pick([g.word(2), "12", "𝟏𝟐", "😀", "𠀀가"])), text = parts.join(g.pick([" ", ""])), paper = new Paper(900, 60), steps: number[] = []
  let x = 20
  for (const [i, ch] of [...text].entries()) { steps.push(x - 5); if (/\S/.test(ch)) paper.rect(x, 20 + i % 3, 10, 16); x += 12 + (g.chance(0.3) ? g.int(6, 30) : 0) }
  const area = { x: 10, y: 15, w: x, h: 30 }, gaps = findOcrTextGaps(paper.rgba, paper.w, area, text, text, steps, 1)
  saw("찾은 글 틈", gaps.length)
  gaps.forEach((gap, i) => {
    assert.ok(gap.left >= (gaps[i - 1]?.right ?? area.x) && gap.left < gap.right && gap.right <= area.x + area.w)
    assert.ok(gap.at > (gaps[i - 1]?.at ?? 0) && gap.at < text.length && !/[\uDC00-\uDFFF]/.test(text[gap.at]))
  })
}) // layout-44 layout-46

const ocr = (text: string, x: number, w: number, fontName = "ocr"): NormItem => ({ text, x, y: 100, w, h: 10, fontSize: 11, fontName, isHidden: false })
prop("세로선에서 가른 조각은 원문을 차례대로 나눈 것이다. 수 하나는 안쪽 틈에서 벌어지지 않고, 틈이 있는 이웃 값은 원문에 공백이 없어도 붙지 않는다. 지나지 않거나 OCR 이 아닌 상자는 같은 객체로 남는다", 1000, g => {
  const values = g.times(g.int(2, 6), () => g.pick(["1,234", "12,345", "9,012,345", "5.6", "0.71", "84", g.word(2), "-"])), gaps: OcrTextGap[] = [], cuts: number[] = []
  // 글자 한 자는 10px 이고 틈은 두 글자 사이 6px 이다
  let text = "", want = [""]
  const open = (at: number) => { gaps.push({ at, left: 47 + at * 10, right: 53 + at * 10 }); return 50 + at * 10 }
  values.forEach((v, i) => {
    const space = i > 0 && g.chance(0.5), gap = i > 0 && g.chance(0.8)
    if (space) text += " "
    const cut = gap && g.chance(0.4)
    if (gap) { const x = open(text.length); if (cut) cuts.push(x) }
    if (cut) want.push(v)
    else want[want.length - 1] += (space || gap ? " " : "") + v
    // 쉼표나 마지막 묶음 안에서 벌어진 수. 소수점은 뒤에서만
    const inner = [...v.matchAll(/[,.](?=\d)/g)].map(m => m.index + 1 + (m[0] === "," ? g.int(0, 2) : 0))
    for (const k of inner) if (g.chance(0.5)) open(text.length + k)
    text += v
  })
  const item = ocr(text, 50, text.length * 10, g.pick(["ocr", "ocr", "ocr", "Body"]))
  rememberOcrTextGaps(item, gaps)
  const out = splitItemsAtGutters([item], cuts.map(x1 => ({ x1, x2: x1, y1: 0, y2: 200, lineWidth: 1 })))
  if (item.fontName !== "ocr" || !cuts.length) return assert.ok(out.length === 1 && out[0] === item)
  saw("가른 상자")
  assert.deepEqual(out.map(p => p.text), want)
}) // layout-53 layout-54 layout-58

prop("여러 열에 걸친 상자는 넘은 열 경계 수+1 개로 갈리거나 그대로이고, 격자 바깥 변을 넘어도 좌표가 깨지지 않는다", 1000, g => {
  const colXs = [100]
  while (colXs.length < g.int(2, 6)) colXs.push(colXs.at(-1)! + g.int(30, 90))
  const x = g.num(40, 300), w = g.num(20, 300), k = colXs.filter(v => v > x + 2 && v < x + w - 2).length + 1, values = g.times(g.chance(0.8) ? k : g.int(1, 5), () => g.pick(["1.5", "20.3", "-0.7"])), item = ocr(values.join(g.pick([" ", ""])), x, w, g.pick(["ocr", "ocr", "ocr", "Body"]))
  const right = colXs.at(-1)!, out = splitItemsAcrossColumns([item], [{ colXs, rowYs: [200, 50], vertexRadius: 1, bbox: { x1: 100, x2: right, y1: 50, y2: 200 } }])
  if (out.length === 1) return assert.equal(out[0], item)
  saw("열에 놓은 상자")
  assert.ok(item.fontName === "ocr" && out.length === k && out.every(p => p.x >= 100 && p.x + p.w <= right))
  assert.equal(out.map(p => p.text).join(""), values.join(""))
}) // layout-55 layout-56 layout-58

it("이어 붙은 값 k 개는 한 가지로만 갈리고, 여덟 자까지의 다른 글은 그대로 남는다", () => {
  // 숫자끼리는 갈림에서 구별되지 않아 1 하나로 줄였다. 값은 소수 한 자리·두 자리·쉼표 정수 꼴이다
  const whole = ["1", "11", "111"].flatMap(head => ["", ",111", ",111,111"].map(tail => head + tail)), forms = [whole.map(v => v + ".1"), whole.map(v => v + ".11"), whole.filter(v => v.includes(","))]
  const texts = [""]
  for (const t of texts) if (t.length < 8) texts.push(...["1", ",", "."].map(c => t + c))
  for (const k of [2, 3]) {
    const want = new Map<string, string[]>(), grid = { colXs: [0, 100, 200, 300].slice(0, k + 1), rowYs: [200, 50], vertexRadius: 1, bbox: { x1: 0, x2: k * 100, y1: 50, y2: 200 } }
    for (const form of forms) for (const values of Array(k).fill(form).reduce((rows: string[][], one: string[]) => rows.flatMap(row => one.map(v => [...row, v])), [[]])) {
      assert.ok(!want.has(values.join("")))
      want.set(values.join(""), values)
    }
    for (const text of new Set([...want.keys(), ...texts])) assert.deepEqual(splitItemsAcrossColumns([ocr(text, 20, k * 100 - 40)], [grid]).map(p => p.text), want.get(text) ?? [text])
  }
}) // layout-56 layout-57

// ── 그림 영역 글 넣기 (ocr-region-merge)

prop("그림 영역 글은 영역이 겹치거나 폭이 0 이거나 표의 그림 칸에 들어도 한 번씩만 제 쪽에 들어가고, 영역 밖 글은 들어가지 않는다", 400, g => {
  const page = g.int(1, 3), para = (text: string, p: number, x: number, y: number, width: number): IRBlock => ({ type: "paragraph", text, pageNumber: p, bbox: { page: p, x, y, width, height: 10 } })
  const had = g.pick(["", "칸 글"]), table = { ...tableOf(1, 1, [[0, 0, 1, 1]], () => ({ text: had })), pageNumber: page, bbox: { page, x: 100, y: 100, width: 200, height: 300 } }, image = table.table.cells[0][0]
  IMAGE_CELLS.add(image)
  IMAGE_CELL_BOXES.set(image, { x1: 100, y1: 100, x2: 300, y2: 400 })
  const native = [1, 2, 3].flatMap(p => [...g.times(g.int(0, 3), i => para(`본문 ${p}-${i}`, p, 0, 700 - i * 150, 80)), ...(p === page && g.chance(0.4) ? [table] : [])])
  const region = { x1: 100, y1: 100, x2: 500, y2: 400 }, second = g.pick([region, { ...region, x1: 95, y2: 390 }, { ...region, y1: 450, y2: 600 }]), regions = g.pick([[region], [region, second]])
  const lines = g.times(g.int(1, 8), i => para(`그림 ${g.word(3)}${i}`, page, g.pick([110, 320, 600]), 120 + i * 30, g.pick([0, 60, 60])))
  // 영역마다 따로 읽으므로 겹친 영역에 든 글은 영역 수만큼 온다
  const found = frozen(regions.flatMap(r => structuredClone(lines.filter(b => b.bbox!.x < r.x2)))).concat(lines.filter(b => b.bbox!.x === 600)), blocks = [...native]
  const added = mergeOcrImageRegions(blocks, page, regions, found), inCell = image.text.split("\n").filter(t => t && t !== had), texts = blocks.map(b => b.text).filter(t => t?.startsWith("그림")).concat(inCell)
  saw("겹친 두 영역", regions.length > 1 && second.y1 < 400 && texts.length)
  saw("그림 칸에 든 글", inCell.length)
  assert.deepEqual(texts.sort(), lines.filter(b => b.bbox!.x < 500).map(b => b.text).sort())
  assert.deepEqual([added, blocks.length - native.length + inCell.length], [texts.length, texts.length])
  assert.deepEqual(blocks.filter(b => native.includes(b)), native)
  assert.ok(blocks.every((b, i) => !i || blocks[i - 1].pageNumber! <= b.pageNumber!))
}) // layout-59 layout-60 layout-61 layout-62 layout-63 layout-66 layout-67 layout-75

// ── 머리 칸 세로선 (ocr-straddle-verticals)

prop("늘린 세로선은 제자리에서 옛 구간을 품고, 세로선을 준 차례와 무관하며 두 번 걸어도 한 번과 같다", 600, g => {
  const line = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, lineWidth: 1 }), ys = g.times(6, i => i * 30 + g.int(0, 15)), top = g.int(2, 3), x = g.pick([60, 60, 60, 0]), off = () => g.num(-1.5, 1.5)
  const horizontals = frozen(ys.map((y, i) => line(i === top ? x + off() : g.pick([0, 0, 0, 60]), y, 180, y))), verticals = frozen([0, 60, 120, 180].map(v => { const end = v === x ? ys[top] + off() : ys[g.int(4, 5)]; return g.chance(0.5) ? line(v, 0, v, end) : line(v, end, v, 0) }))
  const items = frozen([{ x: 8, y: ys[top] - g.num(-2, 8), w: 40, h: 12 }, ...g.times(g.int(0, 2), () => ({ x: g.num(0, 150), y: g.num(0, 160), w: g.num(5, 60), h: 10 }))])
  const run = (lines: typeof verticals) => extendStraddledVerticals(horizontals, lines, items), out = run(verticals), order = g.shuffle(verticals.keys())
  saw("늘린 세로선", out.some((l, i) => l !== verticals[i]))
  out.forEach((l, i) => { const v = verticals[i]; assert.ok(l.x1 === v.x1 && l.x2 === v.x2 && Math.min(l.y1, l.y2) === Math.min(v.y1, v.y2) && Math.max(l.y1, l.y2) >= Math.max(v.y1, v.y2)) })
  assert.deepEqual([run(order.map(i => verticals[i])), run(out)], [order.map(i => out[i]), out])
}) // layout-68 layout-69 layout-71

it("위 규칙들의 전제가 선 입력이 스물을 넘는다", { skip: "PROP_CASE" in process.env }, () => {
  for (const [what, n] of Object.entries(seen)) assert.ok(n > 20, `${what} ${n}`)
})
