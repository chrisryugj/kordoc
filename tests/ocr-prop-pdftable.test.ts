/** PDF·OCR 표 재구성의 성질 — 쌓인 줄 펼치기, 이어진 줄 붙이기, 붙은 열 가르기, 표·산문·차트 가리기, 절차 띠, 예산서 하위 행 */

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { it } from "node:test"
import { prop, type Gen } from "./helpers/prop.js"
import { ocrItemsToBlocks } from "../src/ocr/pdf-ocr.js"
import { rememberOcrTextGaps } from "../src/ocr/text-gaps.js"
import { splitBudgetSubRows } from "../src/pdf/budget-sub-rows.js"
import { detectClusterTables } from "../src/pdf/cluster-detector.js"
import { dropFlowArrowRows, flowArrowItems, groupFlowBoxUnits } from "../src/pdf/flow-boxes.js"
import { isChartTable, isProseFragmentTable } from "../src/pdf/table-roles.js"
import { normalizeUndersegmentedTable } from "../src/pdf/undersegmented.js"
import type { IRBlock, IRTable } from "../src/types.js"

/** OCR 상자 — (x, y) 는 왼쪽 아래 */
const box = (text: string, x: number, y: number, w = 40, h = 10) => ({ text, x, y, w, h, fontSize: 10, fontName: "ocr", isHidden: false })
type Box = ReturnType<typeof box>
const cell = (text: string, rowSpan?: number, colSpan?: number) => ({ text, rowSpan, colSpan })
const table = (rows: string[][]): IRTable => ({ rows: rows.length, cols: rows[0].length, hasHeader: true, cells: rows.map(row => row.map(text => ({ text, rowSpan: 1, colSpan: 1 }))) })
const segment = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, lineWidth: 0.5 })
/** 병합에 가려지지 않은 칸 글 */
const visible = (t: IRTable) => t.cells.map(row => row
  .filter((_, c) => !row.slice(0, c).some((left, k) => k + left.colSpan > c)).map(c => c.text.replace(/\s+/g, " ")))
/** 조사·어미로 끝나지 않는 이름 */
const noun = (g: Gen, size = 3) => g.word(size - 1) + "값"
const amount = (g: Gen) => g.pick([`${g.int(0, 99)}.${g.int(0, 9)}`, `${g.int(1, 99)},${g.int(100, 999)}`, `-${g.int(1, 999)}`, `${g.int(0, 9)}`, `(${g.int(1, 99)}.${g.int(0, 9)})`, `1.${g.int(0, 9)} -1.0`])

// ── 가로선 없이 쌓인 줄 (undersegmented)

/** 줄 k 개의 정답 행 — 첫 열은 줄마다 이름표, 나머지 열은 숫자. full 이 아니면 숫자 열은 일부 줄에만 값이 있다(첫 숫자 열은 두 줄 이상).
 *  두 줄 묶음의 "-" 는 아직 값으로 보지 않는다 */
const stack = (g: Gen, k: number, cols: number, full = false): string[][] => {
  const filled = g.times(cols, c => new Set(g.shuffle(Array(k).keys()).slice(0, full || c === 0 ? k : g.int(c === 1 ? 2 : 0, k))))
  return g.times(k, r => g.times(cols, c => !filled[c].has(r) ? "" : !c ? noun(g) : k > 2 && g.chance(0.1) ? "-" : amount(g)))
}
const place = (rows: string[][], top: number, pitch: number) => rows.flatMap((row, r) => row.flatMap((text, c) => text ? [box(text, c * 100 + 5, top - r * pitch)] : []))
const edges = (cols: number) => Array.from({ length: cols + 1 }, (_, c) => c * 100)
const blank = (cols: number, first = "") => [Array.from({ length: cols }, (_, c) => cell(c ? "" : first))]

prop("가로선 없이 쌓인 줄은 줄마다 한 행이 되고, 숫자 상자가 줄 간격 0.4배 안에서 비켜 앉아도 글은 제 행·제 열에 놓인다", 300, g => {
  const k = g.pick([2, g.int(3, 7), g.int(8, 12)]), cols = g.int(3, 6), pitch = g.num(12, 30), full = k === 2 || g.chance(0.5), rows = stack(g, k, cols, full), items = place(rows, 300, pitch)
  // 텍스트층은 모든 열의 줄 수가 같은 세 줄부터, 글자 높이 반 안에서만
  const printed = full && k > 2 && g.chance(0.5)
  if (printed) for (const it of items) it.fontName = "Batang"
  // 숫자 열 하나, 또는 그 열의 상자 하나가 비켜 앉는다. 여덟 줄부터는 글자 높이(10)보다 멀면 아직 제 행에 못 넣는다
  const c = g.int(1, 2), column = items.filter(it => it.x === c * 100 + 5), by = g.num(-0.38, 0.38) * (printed ? 10 : k < 8 ? pitch : Math.min(pitch, 26))
  for (const it of g.chance(0.5) ? column : column.slice(0, 1)) it.y += by
  assert.deepEqual(normalizeUndersegmentedTable(blank(cols), edges(cols), items), rows)
}) // c68ceba0 66dad845 792367c5 2be1ebd8 f330d547

prop("여덟 줄 이상 쌓이면 이름표 상자가 이웃 줄에 겹치도록 부풀어도 줄마다 한 행이고, 수 없이 꺾인 이름 윗줄은 제 값 줄에 붙는다", 100, g => {
  const cols = g.int(3, 6), h = g.num(20, 34), mean = (h + (cols - 1) * 10) / cols, rows = stack(g, g.int(8, 15), cols, true)
  // 값이 모두 "-" 인 줄은 부푼 이름표가 겹치면 아직 이웃 행과 합쳐진다
  for (const row of rows) if (row.slice(1).every(text => text === "-")) row[1] = amount(g)
  const items = place(rows, 300, mean * g.num(0.65, 0.95)).map(it => it.x < 100 ? { ...it, h } : it)
  const [name, ...values] = stack(g, 1, cols, true)[0], y = items.at(-1)!.y - 50
  items.push(box("꺾인이름", 5, y + g.num(9, 11), 40, 18), box(name, 5, y, 40, 18), ...values.map((text, c) => box(text, c * 100 + 105, y)))
  rows.push(["꺾인이름" + name, ...values])
  assert.deepEqual(normalizeUndersegmentedTable(blank(cols), edges(cols), items)?.map(row => row.map(text => text.replace("\n", ""))), rows)
}) // 4aa0b04c

prop("행이라는 증거가 모자란 줄은 펼치지 않는다", 200, g => {
  const k = g.int(3, 7), cols = g.int(3, 6), words = g.times(k, () => g.times(cols, () => noun(g))), by = g.pick([-1, 1]) * g.num(5.1, 6.2)
  const items = g.pick([
    () => place(words.map((row, r) => row.map((text, c) => c && r ? "" : text)), 300, 20), // 한 칸에서 꺾인 긴 글
    () => place(words.slice(0, 2), 300, 20), // 숫자 없는 두 줄
    () => place(words, 300, 20).map(it => it.x < 100 ? { ...it, y: it.y + by } : it), // 비켜 앉은 글 열
    () => place(stack(g, k, cols, g.chance(0.5)), 300, 24).map(it => it.x === 105 ? { ...it, y: it.y + by * 2 } : it), // 줄 간격 0.4배 넘게 비켜 앉은 숫자 열
    () => place([...stack(g, k, cols), ["끝"]], 300, 20).map(it => ({ ...it, fontName: "Batang" })), // 텍스트층의 듬성한 줄
  ])()
  assert.equal(normalizeUndersegmentedTable(blank(cols), edges(cols), items), null)
})

prop("줄에 맞지 않는 첫 열 이름표는 이어서 첫 행에만 놓이고, 위 칸이 이미 가진 글이면 비운다", 200, g => {
  const k = g.int(3, 7), pitch = g.num(16, 24), upright = g.chance(0.5), covered = g.chance(0.3), rows = stack(g, k, 3)
  // 세로쓰기는 한 글자씩, 가로 글은 줄과 줄 사이에
  const label = upright ? [...g.word(g.int(2, 4))] : g.times(g.int(1, 2), () => noun(g)), top = 300 - (g.int(0, k - 2) + g.num(0.42, 0.58)) * pitch
  const at = new Set(g.shuffle(Array(k).keys()).slice(0, g.int(2, k - 1)))
  const body = rows.map(([name], r) => ["", name, at.has(r) ? amount(g) : ""])
  const items = [...place(body, 300, pitch), ...label.map((text, i) => box(text, 5, top - i * 12))]
  body[0][0] = covered ? "" : label.join(upright ? "" : " ")
  assert.deepEqual(normalizeUndersegmentedTable(blank(3, covered ? "" : "글"), edges(3), items), body)
}) // f330d547 73963858

prop("행 합침 칸이 덮은 묶음만 줄마다 한 행으로 펼쳐지고, 걸친 칸 글과 나머지 행은 그대로 남는다", 200, g => {
  const cols = g.int(3, 6), printed = g.chance(0.3), want: string[][] = [], original: ReturnType<typeof cell>[][] = [], rowYs = [1000], items: Box[] = [], kept: number[][] = [], got = new Map<number, number>()
  // 격자 행이 셋뿐이면 첫 자료 행까지 머리로 보아 그대로 둔다
  const sizes = [1, ...g.pick([[1], [g.int(2, 9), 1], [1, g.int(1, 9)]]), g.int(2, 9)]
  for (const [i, k] of sizes.entries()) {
    const rows = stack(g, k, cols, true), top = rowYs.at(-1)!, span = k === 1 ? 1 : g.int(k === 2 ? 2 : 1, 4)
    if (k === 2 && g.chance(0.5)) rows.forEach(row => row[cols - 1] = noun(g)) // 걸친 칸이 덮으면 글 두 줄도 두 행이다
    const first = rows[0].map((_, c) => cell(rows.map(row => row[c]).join("\n"), span)), rest = g.times(span - 1, () => rows[0].map(() => cell("")))
    // 이름표가 위아래 행까지 걸쳐 글이 띠 밖에 있거나(여덟 줄부터는 아직 못 펼친다), 두 열에 걸친 글이 옆 열에 놓였거나, OCR 이 한 열만 가로선 조각에 갈랐다
    const kind = k === 1 || cols === 3 && (k === 2 || printed) ? "" : g.pick([k < 8 ? "걸친 행" : "", "걸친 열", span === 2 && k > 2 && !printed ? "갈린 열" : ""])
    if (kind === "걸친 행") rows.forEach((row, r) => row[0] = r ? "" : "2023년")
    if (kind === "걸친 행") first[0] = cell("2023년", span + (i === sizes.length - 1 ? g.int(0, 3) : 0)) // 표 아래로 이어지는 칸
    if (kind === "걸친 열") {
      rows.forEach(row => { row[1] = row[0]; row[0] = "" })
      first[0].colSpan = 2
      first[1] = cell("", span)
    }
    if (kind === "갈린 열") {
      const cut = g.int(1, k - 1), part = (from: number, to: number) => cell(rows.slice(from, to).map(row => row[2]).join("\n"))
      first[2] = part(0, cut)
      rest[0][2] = part(cut, k)
    }
    items.push(...place(rows, top - 15, 20).filter(it => it.text !== "2023년"))
    if (k === 1) kept.push([want.length, original.length])
    want.push(...rows)
    original.push(first, ...rest)
    rowYs.push(...g.times(span, n => top - (n + 1) * k * 20 / span))
  }
  if (printed) for (const it of items) it.fontName = "Batang"
  // 격자 행 상한은 따로 주지 않으면 다섯이다
  const rebuild = (maxRows?: number) => normalizeUndersegmentedTable(original, edges(cols), items, rowYs, got, maxRows), large = original.length > 5
  assert.deepEqual(rebuild(large ? original.length : undefined), want)
  assert.deepEqual([...got], kept)
  assert.equal(rebuild(large ? undefined : original.length - 1), null)
}) // 3ae743f0 f330d547

// ── 군집 표 (cluster-*)

prop("첫 열 아래 한 칸짜리 줄은 그 칸에 들면 윗행에 붙고, 넘치면 새 행이 되어 다음 줄을 받는다", 300, g => {
  const widths = g.times(g.int(4, 9), () => g.int(20, 120)), at = g.int(0, widths.length - 1), ocr = g.chance(0.8), values = g.chance(0.6)
  // OCR 표에서 옆 칸이 값뿐이면 그 열에서 가장 긴 글보다 두 글자까지, 아니면 다음 열 앞까지가 제 칸이다
  const right = ocr && values ? 20 + Math.max(...widths) + 20 : 215, fits = g.chance(0.5)
  const tail = g.times(fits ? 1 : g.int(1, 2), i => `이음${i}줄`)
  // 다음 열에 12pt 안으로 다가선 줄은 두 칸이 한 덩어리로 보여 아직 못 가른다
  const end = fits ? Math.min(right, 187) - g.num(0.5, 30) : right + g.num(0.5, 30)
  const items = [], want: string[][] = []
  let y = 700
  for (const [r, w] of widths.entries()) {
    const row = [noun(g), values ? `${g.int(1, 99)},${g.int(100, 999)}${g.pick(["", "원"])}` : noun(g)]
    items.push(box(row[0], 20, y, w), box(row[1], 200, y, 30))
    want.push(row)
    if (r === at) {
      for (const text of tail) items.push(box(text, 20, y -= 15, end - 20))
      if (fits) row[0] += " " + tail[0]
      else if (r < widths.length - 1) want.push(tail.length > 1 ? [tail.join(" "), ""] : tail)
    }
    y -= 15
  }
  const found = detectClusterTables(items.map(it => ({ ...it, fontName: ocr ? "ocr" : "Batang" })), 1).map(t => visible(t.table))
  if (tail.length < 2 || right < 200) return assert.deepEqual(found, [want])
  // 다음 열까지 뻗은 두 줄은 아직 새 행이 되지 못하고 윗행 금액 칸에 붙는다. 두 줄이 한 칸에 이어지는지만 본다
  assert.deepEqual(found.flat(2).flatMap(text => text.match(/이음.*/) ?? []), at < widths.length - 1 ? [tail.join(" ")] : [])
}) // 624007d0 c43066bf 2d47a70a 5375036d 64239548

prop("OCR 두 단 글줄은 그림 글·한 글자 잡음·문단 번호·한쪽 단에만 있는 긴 줄이 끼어도 표가 아니고, 알린 단 경계는 두 단 사이다", 200, g => {
  const line = (x: number, y: number, size = g.int(18, 20)) => box(g.times(size, () => g.pick("abcdefghij")).join(""), x, y, g.int(120, 200))
  const items = g.times(g.int(6, 14), r => [line(60, 700 - r * 36), line(300, 700 - r * 36)]).flat()
  if (g.chance(0.5)) items[g.int(0, 5) * 2 + 1].text = "파장"
  // 여섯 줄뿐이면 그림 글 하나와 빈 자리 하나로도 단 평균이 표로 보는 15자 아래로 내려간다
  const alone = g.int(1, 4) * 2
  if (items.length > 12 && g.chance(0.5)) items.splice(alone, 2, line(g.pick([60, 300]), items[alone].y, 44))
  if (g.chance(0.5)) items.push(...items.map(it => box(g.pick("06O"), it.x, it.y - 18)))
  if (g.chance(0.5)) items.push(box("[0221]", -60, 700, 30))
  const rejected: { prose: number; cutX?: number } = { prose: 0 }
  assert.deepEqual(detectClusterTables(items, 1, rejected), [])
  assert.equal(rejected.prose, 1)
  assert.ok(rejected.cutX! >= Math.max(...items.map(it => it.x < 300 ? it.x + it.w : 0)) && rejected.cutX! <= 300, `${rejected.cutX}`)
}) // dc793997 9dde255d

it("그림 글이 낀 두 단 쪽은 열 행 이상의 표로 묶이지 않는다", () => {
  const page = JSON.parse(readFileSync(new URL("./fixtures/ocr-two-column-notes.json", import.meta.url), "utf8"))
  const items = (page.items as [string, number, number, number, number][]).map(([text, x, y, w, h]) => ({ text, x, y, w, h, confidence: 0.95 }))
  const blocks = ocrItemsToBlocks(items, 1, page.pdfW, page.pdfH, page.scale, page.lines)
  assert.deepEqual(blocks.filter(b => b.type === "table" && b.table!.rows >= 10), [])
}) // dc793997

prop("머리와 본문 두 행이 함께 비운 자리에서 열이 갈리고, 가를 수 없는 글은 두 칸에 걸쳐 보이는 칸에 남는다", 200, g => {
  const pairs = g.int(1, 4), split = pairs > 1, items: Box[] = []
  const want: string[][] = [split ? ["상품코드", "단 가", "수량", "금액"] : ["상품코드", "단 가수량", "금액"]]
  const gapped = (text: string, x: number, w: number, gaps: number[][], y: number) => {
    const it = box(text, x, y, w)
    rememberOcrTextGaps(it, gaps.map(([at, left, right]) => ({ at, left, right })))
    return it
  }
  let y = 700
  items.push(box("상품코드", 10, y, 96), gapped("단 가수량", 180, 96, [[1, 195, 218], [3, 229, 248]], y), box("금액", 313, y, 51))
  // 두 상자로 따로 읽힌 쌍은 하나만 둔다. 둘이면 머리의 빈 구간 둘이 모두 지지를 얻어 가를 자리를 못 고른다
  const pairKinds = g.times(pairs, i => split && i === 0 && g.chance(0.5) ? "두 상자 쌍" : "쌍")
  const others = g.times(g.int(split ? 0 : 1, 3), () => g.pick(["묶음 수", split ? "두 상자 묶음 수" : "묶음 수", "붙은 수", "글"]))
  for (const [i, kind] of g.shuffle([...pairKinds, ...others]).entries()) {
    const pair = kind.endsWith("쌍"), code = String(g.int(1e9, 9e9)), sum = `${g.int(1, 99)},000`
    const left = pair ? `${g.int(1, 9)},${g.int(100, 999)}` : g.pick(["", "-"]) + g.int(1, 999)
    const last = pair ? String(g.int(1, 99)) : g.int(100, 999) + g.pick(["", ".56", ",56", "%"])
    const text = kind === "글" ? "금액없음" : left + (kind === "붙은 수" ? "" : " ") + last
    y -= 30
    items.push(box(code, 10, y, 123), box(sum, 315, y, 50))
    // 따로 읽힌 두 상자는 여백으로 부풀어 겹치기도 한다. 겹친 묶음 수는 아직 빈칸을 잃는다("308506")
    if (kind.startsWith("두 상자")) items.push(box(left, 187, y, pair ? g.int(42, 58) : 42), box(last, pair ? g.int(236, 250) : 250, y, 25))
    else items.push(gapped(text, 187, 89, kind === "글" ? [] : [[text.indexOf(" ") + 1 || left.length, 228 + g.num(0, 4), 250 - g.num(0, 4)]], y))
    want.push(pair && split ? [code, left, last, sum] : [code, text, sum])
    // 병합 행 바로 아래, 가려진 열 자리에만 글이 있는 행
    if (!pair && split && i < pairs + others.length - 1 && g.chance(0.5)) {
      y -= 30
      items.push(box("A", 241, y, 4), box("B", 245, y, 4))
      want.push(["", "", "AB", ""])
    }
  }
  assert.deepEqual(detectClusterTables(items, 1).map(t => visible(t.table)), [want])
}) // 87fe0bd4 d1fafde4

prop("한 행의 글은 왼쪽부터 놓인 차례대로 칸에 든다 — 열 사이에 선 글머리가 뒤 글의 열을 먼저 차지하지 않는다", 100, g => {
  const want = [["장", "이름값", "쪽"], ...g.times(g.int(3, 8), () => [g.pick("◎●■"), noun(g), String(g.int(1, 99))])], left = g.num(110, 190)
  const items = want.flatMap((row, r) => row.map((text, c) => box(text, c === 0 && r ? left : [20, 200, 400][c] + (c === 1 && r ? left - 170 : 0), 700 - r * 20, c ? 40 : 13)))
  assert.deepEqual(detectClusterTables(items, 1).map(t => visible(t.table)), [want])
}) // 1f565dfd

// ── 표인가 차트·산문인가 (table-roles)

prop("한글 이름표가 둘 이상인 행이 첫 세 행 안에 있는 OCR 표는 숫자 열이 고르게 내려가도 차트가 아니다", 200, g => {
  const cols = g.int(3, 8), year = g.int(2020, 2030), body = g.times(g.int(6, 20), r => g.times(cols, c => String(c ? g.int(100, 99999) : year - r)))
  const titles = g.times(g.int(0, 3), () => g.times(cols, c => c === 1 ? g.word(6) : "")), named = g.int(2, cols), names = g.shuffle(g.times(cols, c => c < named ? g.word(3) : ""))
  assert.equal(isChartTable(table([...titles, ...body]), true), true)
  assert.equal(isChartTable(table([...titles, names, ...body]), true), titles.length > 2)
}) // c2506960 6ddc85b7

prop("글 든 칸의 40% 이상이 긴 본문 줄 조각이거나 30% 이상이 조사·어미로 끝나면 산문이고, 35%·21% 아래면 표다", 300, g => {
  const n = 3 * g.pick([4, g.int(5, 20)]), long = g.chance(0.5), prose = g.chance(0.5)
  const m = prose ? Math.ceil(n * g.num(long ? 0.4 : 0.3, 0.6)) : Math.floor(n * g.num(0, long ? 0.35 : 0.21))
  const piece = () => long ? noun(g, g.pick([15, g.int(16, 30)])) : g.word(4) + g.pick("다요고서는을를에게지며면어아야니까던.,?!")
  const texts = g.shuffle(g.times(n, i => i < m ? piece() : noun(g, g.int(2, 8)))), rows = g.times(n / 3, r => texts.slice(r * 3, r * 3 + 3))
  assert.equal(isProseFragmentTable(table(rows)), prose)
  if (!long) assert.equal(detectClusterTables(place(rows, 900, 20), 1).length, prose ? 0 : 1)
}) // cfa77ab9 6156268e 7095c25e

// ── 처리 절차 띠 (flow-boxes)

const ARROWS = "→➔➜➝➞➡⇒⇨"

prop("같은 높이의 닫힌 상자 넷 이상을 화살표 글자가 빠짐없이 이으면 왼쪽부터 화살표를 사이에 둔 한 단위이고, 하나라도 어긋나면 그대로 둔다", 200, g => {
  const flaw = g.pick(["", "", "상자 셋뿐", "화살표 없음", "높이 어긋남", "변 없음"]), n = flaw === "상자 셋뿐" ? 3 : g.int(4, 7), bad = g.int(0, n - 2)
  const w = g.int(40, 60), gap = g.int(14, Math.floor(w * 0.6)), h = g.int(40, 100)
  const grids = g.times(n, i => {
    const x1 = 20 + i * (w + gap), x2 = x1 + w
    return { rowYs: [400 + h, 400], colXs: [x1, x2], bbox: { x1, x2, y1: 400, y2: 400 + h }, vertexRadius: 1 }
  })
  const hs = grids.flatMap(({ bbox: b }) => [b.y1, b.y2].map(y => segment(b.x1, y, b.x2, y)))
  const vs = grids.flatMap(({ bbox: b }) => [b.x1, b.x2].map(x => segment(x, b.y1, x, b.y2)))
  if (flaw === "변 없음") hs.splice(g.int(1, n - 2) * 2, 1) // 가운데 상자의 아래 변
  const arrows = grids.slice(1).map(({ bbox: b }, i) => {
    const size = g.int(4, 9), rise = flaw === "높이 어긋남" && i === bad ? h * 0.3 : 0
    return box(g.pick(ARROWS), b.x1 - (gap + size) / 2, 400 + (h - size) / 2 + rise, size, size)
  })
  if (flaw === "화살표 없음") arrows.splice(bad, 1)
  const found = flowArrowItems([box("접수", 25, 410, 20), ...arrows], g.shuffle(grids), hs, vs)
  assert.deepEqual(found, flaw ? [] : arrows)
  const block = (it: Box): IRBlock => ({ type: "paragraph", text: it.text, pageNumber: 1, bbox: { page: 1, x: it.x, y: it.y, width: it.w, height: it.h } })
  const columns = grids.map(({ bbox: b }, i) => g.times(g.int(1, 2), r => block(box(`${i}-${r}`, b.x1 + 5, 400 + h / 2 + 5 - r * 15 + g.int(-3, 3), 20))))
  const between = arrows.map(block), blocks = g.shuffle([...columns.flat(), ...between])
  const unit = columns.flatMap((column, i) => i ? [between[i - 1], ...column] : column)
  assert.deepEqual(groupFlowBoxUnits(blocks, g.shuffle(grids), hs, vs, [], between), flaw ? blocks.map(b => [b]) : [unit])
}) // 7d16440d

prop("화살표뿐인 행의 화살표 수가 띠가 가져간 수와 같을 때만 그 행들을 빼고, 아니면 표를 그대로 둔다", 200, g => {
  const rows = g.times(g.int(2, 5), () => [g.pick(["➔ ➔", "➔", "가 ➔ 나", "글"]), g.pick(["", "➔", "값"])]), t = table(rows)
  const rest = rows.filter(row => /[가-힣]/.test(row.join(""))), arrows = rows.filter(row => !rest.includes(row)).join().split("➔").length - 1
  const count = g.pick([arrows, g.int(1, 6)])
  assert.equal(dropFlowArrowRows(t, count), arrows === count)
  const left = arrows === count ? rest : rows
  assert.equal(t.rows, left.length)
  assert.deepEqual(t.cells.map(row => row.map(c => c.text)), left)
}) // 7d16440d

// ── 예산서 하위 행 (budget-sub-rows)

prop("예산서 칸은 둘째 목 코드 줄과 목마다 첫 산출 내역 줄 위에서만 갈리고, 그 아래에 금액이 없으면 가르지 않는다", 200, g => {
  const items: Box[] = [], cuts: number[] = [], columns = g.shuffle([210, 290, 350]).slice(0, g.int(1, 3)) // 통째로 빈 금액 열도 있다
  let y = 560
  const line = (text: string, paid: boolean, cut: boolean) => {
    if (cut) cuts.push(y + 11.5)
    items.push(box(text, 5, y, 150, 8), ...(paid ? columns.map(x => box(amount(g), x, y, 40, 8)) : []))
    y -= 15
  }
  for (const nth of g.times(g.int(1, 4), i => i)) {
    line(g.pick(["01 ", "201"]) + noun(g), true, nth > 0)
    const wrapped = g.chance(0.3), late = !wrapped && g.chance(0.4), paid = g.chance(0.8)
    if (wrapped) line("취득비", false, false)
    // 글머리를 놓친 첫 내역은 금액이 있어야 내역으로 본다. 금액 없는 긴 줄 뒤로는 가르지 않는다
    if (late) line("회의참석수당등안내", false, false)
    const first = !late && (wrapped || !paid || g.chance(0.6)) ? g.pick("○ㅇ") : ""
    line(first + noun(g, 8), paid && !late, !late)
    for (let n = g.int(0, 2); n > 0; n--) line("○" + noun(g, 6), g.chance(0.8), false)
  }
  const hs = [600, 580, 20].map(at => segment(0, at, 400, at)), vs = [0, 200, 280, 340, 400].map(x => segment(x, 20, x, 600))
  // 글머리가 하나도 없는 표는 산출 내역이 아니다
  if (g.chance(0.2)) for (const it of items) it.text = it.text.replace(/^[○ㅇ]/, "")
  const marked = items.some(it => /^[○ㅇ]/.test(it.text))
  const want = marked ? cuts.filter(cut => items.some(it => it.x > 200 && it.y < cut)) : []
  assert.deepEqual(splitBudgetSubRows(hs, vs, items).slice(3), want.map(cut => segment(0, cut, 400, cut)))
}) // 1b2bbc05
