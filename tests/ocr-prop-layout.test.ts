/**
 * 배치 성질 시험 — OCR 표의 쌓인 행·붙은 열 가르기, 산문 행 꺼내기, 차트 판 글 빼기, 빈칸 열, 그림 영역 글 넣기가 언제나 지키는 규칙.
 * 표 규칙은 정답 표를 먼저 만들고 그것을 붙이거나 쌓아 넣은 뒤, 함수가 정답 표로 되돌리는지 본다.
 * "피한 입력" 이라고 적은 것은 지금 코드에서 규칙이 서지 않는 입력이다. 소스를 고치면 생성기에 넣는다
 */

import assert from "node:assert/strict"
import { it } from "node:test"
import { prop, type Gen } from "./helpers/prop.js"
import { chartPlotItems } from "../src/ocr/ocr-chart-axes.js"
import {
  splitOcrContactColumns, splitOcrJoinedHeaders, splitOcrNameValueColumns, splitOcrProseRows, splitStackedOcrRows, unframeOcrLayoutTables,
} from "../src/ocr/ocr-table-repair.js"
import { rememberOcrTextGaps } from "../src/ocr/text-gaps.js"
import {
  detectDocumentStyleHeadings, detectPageLeadHeadings, detectRepeatedPageLabels, detectSiblingStyleHeadings, refineDocumentStyleHeadings,
} from "../src/pdf/block-detect.js"
import { FRAME_READING_UNITS, recordFrameReadingUnit } from "../src/pdf/frame-cell-blocks.js"
import { supportedOcrColumnCuts } from "../src/pdf/ocr-column-cuts.js"
import { ocrGutterVerticals, splitItemsAcrossColumns, splitItemsAtGutters } from "../src/pdf/ocr-gutter-columns.js"
import { mergeOcrImageRegions, UNRULED_REGION_TABLES } from "../src/pdf/ocr-region-merge.js"
import { extractPageBlocksFallback } from "../src/pdf/page-blocks.js"
import { IMAGE_CELL_BOXES, IMAGE_CELLS } from "../src/pdf/table-meta.js"
import type { OcrItem } from "../src/ocr/engine.js"
import type { TableGrid } from "../src/pdf/line-types.js"
import type { NormItem } from "../src/pdf/text-line.js"
import type { IRBlock, IRCell } from "../src/types.js"

const cell = (text: string, colSpan = 1, rowSpan = 1): IRCell => ({ text, colSpan, rowSpan })
const cells = (texts: string[]): IRCell[] => texts.map(t => cell(t))
/** 표 폭 전체를 덮는 칸 하나짜리 행 */
const wideRow = (text: string, cols: number): IRCell[] => [cell(text, cols), ...cells(Array(cols - 1).fill(""))]
const tableOf = (rows: IRCell[][]): IRBlock =>
  ({ type: "table", pageNumber: 1, table: { rows: rows.length, cols: rows[0].length, cells: rows, hasHeader: true } })
const boxed = (block: IRBlock, x: number, y: number, width: number, height: number): IRBlock =>
  ({ ...block, bbox: { page: 1, x, y, width, height } })
const textsOf = (blocks: IRBlock[]) => blocks.map(b => b.text)

/** 자리마다 그 자리를 차지한 칸의 글 — 칸이 겹치거나 표 밖으로 나가거나 덮인 자리에 글이 있으면 깨진다 */
function spread({ table }: IRBlock): string[][] {
  const { rows, cols, cells } = table!, out: string[][] = cells.map(() => [])
  assert.equal(cells.length, rows)
  cells.forEach((row, r) => {
    assert.equal(row.length, cols)
    row.forEach((c, k) => {
      if (out[r][k] !== undefined) return assert.equal(c.text, "", "덮인 자리에 글이 있다")
      for (let y = r; y < r + c.rowSpan; y++) for (let x = k; x < k + c.colSpan; x++) {
        assert.ok(y < rows && x < cols && out[y][x] === undefined, "칸이 겹치거나 표 밖으로 나갔다")
        out[y][x] = c.text
      }
    })
  })
  return out
}

/** 규칙이 걸리지 않는 표는 글자 하나 바뀌지 않는다 */
function assertKept(run: (blocks: IRBlock[]) => IRBlock[], block: IRBlock): void {
  const before = structuredClone(block)
  assert.deepEqual(run([block]), [before])
}

/** 천 단위 쉼표가 든 정수 */
const comma = (g: Gen, max = 9_999_999) => g.int(1000, max).toLocaleString("en-US")
const decimal = (g: Gen) => `${g.int(0, 99)}.${g.int(0, 9)}`

// ── 쌓인 행

/** 이름 하나와 값 cols 개인 행 k 줄을 한 행으로 쌓는다 — stacked 는 쌓인 칸 글, lines 는 쌓기 전 행들 */
function stackRow(g: Gen, k: number, cols: number): { stacked: string[]; lines: string[][] } {
  const mark = g.pick([() => "", () => "-", () => "○", (i: number) => i ? "-" : "○"])
  const each = g.times(k, i => mark(i) + g.word(3)), upright = g.times(g.int(1, k - 1), () => g.pick([g.word(1), "z", "N"]))
  // 이름은 줄마다 있거나 행 전체에 하나다. 하나뿐인 이름은 값 줄보다 적은 글자로 세워 쓰기도 한다("저/위")
  const names = g.pick([each, [g.word(3)], [upright.join("\n")]])
  const figure = () => g.pick([decimal(g), `△${decimal(g)}`, `(${decimal(g)}%)`, comma(g), "-"])
  // 이웃 열과 한 상자로 붙어 읽힌 값 칸은 맨 아래 줄이 모자란다 — 온전한 칸이 더 많아야 한다
  const short = k < 5 ? 0 : g.int(0, Math.floor((cols - 1) / 2))
  const values = g.shuffle(g.times(cols, c => g.times(c < short ? k - 1 : k, figure)))
  return {
    stacked: [names.join("\n"), ...values.map(v => v.join("\n"))],
    lines: g.times(k, i => [names[i] ?? names[0], ...values.map(v => v[i] ?? "")]),
  }
}

prop("값이 줄로 쌓인 행을 가르면 쌓기 전 표로 돌아온다", 60, g => {
  const cols = g.pick([2, 2, 3, 4, 5]), last = g.int(2, 4)
  // 첫 열의 연도 칸은 from 행에서 표 끝까지 걸친다
  const from = g.int(0, 2), year = g.pick(["2023", "2024년\n(구성비)"])
  const header = [from ? "구분" : year, "지역", ...g.times(cols, () => g.word(3))], rows = [cells(header)], want = [header]
  for (let r = 1; r <= last; r++) {
    const { stacked, lines } = stackRow(g, r < last ? g.int(2, 8) : 1, cols), first = r < from ? g.word(2) : year
    rows.push(cells([from < r ? "" : first, ...stacked]))
    want.push(...lines.map(line => [first, ...line]))
  }
  rows[from][0].rowSpan = rows.length - from
  const table = tableOf(rows)
  splitStackedOcrRows([table])
  assert.deepEqual(spread(table), want)
}) // 6b84e0d1 3057ae32 c7a04c5d fb73ee57 a03e8dbd

prop("항목과 금액이 짝으로 쌓인 행은 짝마다 한 행이 되고 짧은 쪽은 아래가 빈다", 60, g => {
  const long = g.int(3, 9), short = long < 5 ? long : long - g.int(0, 1)
  // 첫 줄이 아니면 ○ 를 놓치기도 한다
  const item = (i: number) => (i && g.chance(0.4) ? "" : "○ ") + g.word(g.int(3, 8))
  const pairs = g.shuffle([long, short]).map(n => g.times(n, i => [item(i), g.chance(0.25) ? "-원" : `${comma(g)}원`]))
  const stacked = pairs.flatMap(pair => [0, 1].map(side => pair.map(line => line[side]).join("\n")))
  const table = tableOf([cells(stacked)])
  splitStackedOcrRows([table])
  assert.deepEqual(spread(table), g.times(long, i => pairs.flatMap(pair => pair[i] ?? ["", ""])))
}) // 4a9d8770

prop("값 아래 괄호 구성비가 쌓인 칸이 둘 이상이면 한 줄 칸이 더 많아도 두 행으로 갈린다", 40, g => {
  const single = [g.word(3), ...g.times(g.int(0, 4), () => comma(g))], unit = g.pick(["", "%"])
  const pairs = g.times(g.int(2, 4), () => [comma(g), `(${decimal(g)}${unit})`])
  const table = tableOf([cells([...single, ...pairs.map(p => p.join("\n"))])])
  splitStackedOcrRows([table])
  assert.deepEqual(spread(table), [0, 1].map(i => [...single, ...pairs.map(p => p[i])]))
}) // 6137b699

prop("꺾인 글과 산출·재원 내역이 든 행과 한 칸만 쌓인 행은 가르지 않는다", 70, g => {
  const n = g.int(2, 6), at = g.int(1, n - 1)
  const stack = (line: (i: number) => string, k = n) => cell(g.times(k, line).join("\n")), sums = () => stack(() => comma(g))
  assertKept(splitStackedOcrRows, tableOf([g.pick([
    [stack(() => g.word(3)), stack(() => g.word(4))],
    [stack(() => `○ ${g.word(3)}`), stack(() => g.word(5))],
    [cell(g.word(3)), sums()],
    [stack(i => i === at ? `-${g.word(3)} ${comma(g)}원` : `○${g.word(3)}`), sums(), sums()],
    [cell(g.word(3)), stack(i => (i === at ? g.pick(["국", "도 ", "균 "]) : "") + comma(g)), sums()],
    // 줄 수가 크게 다른 칸이 섞였다
    [sums(), sums(), stack(() => comma(g), n * 2)],
  ])]))
}) // a03e8dbd

prop("쪽 절반을 넘는 넷 이하 열의 문항 선택지 격자는 왼쪽 단부터 문단으로 풀리고 다른 표는 그대로다", 80, g => {
  const cols = g.int(1, 5), lines = g.int(2, 6), marked = g.int(0, 3), height = g.pick([400, 549, 550, 900])
  const asked = g.int(0, 3) > 0, question = asked ? g.pick(["7. 다음 글에 대한 설명으로 옳은 것은?", "12) 밑줄 친 왕에 대한 설명으로\n옳은 것은? [3점]", "문3) 다음 식을 풀어라"]) : g.pick(["다음 항목 가운데 고르시오", "3. 지원 대상과 범위를 적은 안내"])
  const texts = g.times(lines, r => g.times(cols, c => `${r}-${c} ${r * cols + c < marked ? "①" : ""}${g.word(9)} ${g.word(9)}`))
  const table = boxed(tableOf([wideRow(question, cols), ...texts.map(cells)]), 50, 50, 700, height)
  if (!asked || cols > 4 || height < 550 || marked < 2) return assertKept(blocks => unframeOcrLayoutTables(blocks, 1100), table)
  const columns = g.times(cols, c => texts.map(row => row[c]))
  assert.deepEqual(textsOf(unframeOcrLayoutTables([table], 1100)), [question, ...columns.flat()])
}) // c2506960

// ── 붙은 열

/** 붙은 칸 하나 — 넣는 글과 갈린 뒤의 글들. 꼴이 다른 칸은 갈린 열 모두에 걸친다 */
interface Glued { text: string; parts: string[] }

prop("직급·이름·연락처가 붙은 열은 세 열로 갈리고 메일 속 공백은 사라지며 꼴이 다른 칸은 세 열에 걸친다", 60, g => {
  const across = (text: string): Glued => ({ text, parts: [text, text, text] })
  const person = (): Glued => {
    const title = g.pick(["과장", "사무관", "과 장", "과  장"]), name = g.word(g.int(2, 4)), at = g.int(1, 9)
    const phone = `(044-${g.int(200, 999)}-${g.int(1000, 9999)})`, mail = `${g.pick(["kim", "6chan"])}${g.int(10, 99)}@korea.kr`
    const [contact, read] = g.pick([[phone, phone], [mail, mail.slice(0, at) + g.pick(["", " "]) + mail.slice(at)]])
    return { text: `${title} ${name}${g.pick(["", " "])}${read}`, parts: [title, name, contact] }
  }
  const hits = g.int(1, 8), odd = g.int(0, 2), split = hits > 1 && odd * 4 <= hits
  const rest = g.shuffle([...g.times(hits - 1, person), ...g.times(odd, () => across("붙임 참조"))])
  const column = [across("배포일시"), person(), ...rest]
  const table = tableOf([wideRow("보도자료", 3), ...column.map((c, i) => cells([i ? "" : "담당 부서", c.text, `비고 ${i}`]))])
  table.table!.cells[1][0].rowSpan = column.length
  splitOcrContactColumns([table])
  const body = column.map((c, i) => ["담당 부서", ...(split ? c.parts : [c.text]), `비고 ${i}`])
  assert.deepEqual(spread(table), [Array(split ? 5 : 3).fill("보도자료"), ...body])
}) // 9effd38c

prop("이름과 수가 붙은 칸이 다섯 이상인 열은 이름 열과 값 열로 갈리고 묶음 머리는 두 열에 걸친다", 60, g => {
  const lines = g.int(3, 9), split = lines >= 5, years = g.times(g.int(1, 3), i => String(2000 + i * 5))
  const entry = (large: boolean): Glued => {
    // 이름은 글자를 띄워 쓰기도 하고("중 국") 꺾여 값 뒤에 이어지기도 한다
    const name = g.pick([g.word(g.int(2, 5)), [...g.word(2)].join(" ")]), rest = g.pick(["", "", "", g.word(2), `(${g.word(2)})`])
    const value = large ? g.pick([comma(g), decimal(g)]) : String(g.int(1, 999))
    return { text: `${name}${g.pick(["", " "])}${value}${rest && "\n" + rest}`, parts: [rest ? `${name} ${rest}` : name, value] }
  }
  // 쉼표나 소수가 든 값이 열마다 둘은 있어야 번호가 아닌 값 열이다
  const columns = years.map(() => g.shuffle(g.times(lines, i => entry(i < 2 || g.chance(0.5)))))
  // 머리 하나만 두 낱말 사이가 벌어져 있고 나머지는 "국 적입국자" 처럼 엉뚱한 데가 벌어졌다
  const [name, value] = [g.word(2), g.word(3)], spaced = [...name].join(" "), clear = g.int(0, years.length - 1)
  const heads = years.map((_, i): Glued =>
    i === clear ? { text: `${name} ${value}`, parts: [name, value] } : { text: spaced + value, parts: [spaced, value] })
  const body = [heads, ...g.times(lines, r => columns.map(c => c[r]))]
  const table = tableOf([cells(["순위", ...years]), ...body.map((row, i) => cells([i ? `${i}` : "", ...row.map(c => c.text)]))])
  table.table!.cells[0][0].rowSpan = 2
  splitOcrNameValueColumns([table])
  const flat = (row: Glued[]) => row.flatMap(c => split ? c.parts : [c.text])
  const top = years.map((y): Glued => ({ text: y, parts: [y, y] }))
  assert.deepEqual(spread(table), [["순위", ...flat(top)], ...body.map((row, i) => [i ? `${i}` : "순위", ...flat(row)])])
}) // e13e1bee

// 피한 입력: 점이 든 번호("항목 1.2")는 소수 값으로 보여 갈린다
prop("번호가 붙은 이름과 이미 갈린 이름·값 열은 그대로다", 30, g => {
  const lines = g.int(5, 9), numbered = g.pick(["제", "항목", ""])
  assertKept(splitOcrNameValueColumns, tableOf(g.times(lines, i => cells([g.word(2), numbered ? `${numbered} ${i}` : comma(g)]))))
})

prop("숫자 열 k 개에 걸친 한 줄 머리의 낱말이 k 개면 열마다 하나씩 나뉘고 아니면 그대로다", 80, g => {
  const k = g.int(2, 4), before = g.int(0, 2), after = g.int(0, 2), width = before + k + after
  const names = (n: number) => g.times(n, () => g.word(3)), words = g.times(k, () => g.word(g.int(2, 6)))
  const front = ["구분", ...names(before)], back = names(after), joined = wideRow(words.join(" "), k)
  const head = [...cells(front), ...joined, ...cells(back)]
  const figure = () => g.pick([decimal(g), `-${decimal(g)}`, comma(g), "-"])
  const body = g.times(g.int(2, 6), () => cells([g.word(2), ...g.times(width, figure)]))
  const kind = g.pick(["낱말", "쌓인 줄", "하위 머리", "글 열", "남는 낱말"])
  if (kind === "낱말") {
    const table = tableOf([head, ...body])
    splitOcrJoinedHeaders([table])
    return assert.deepEqual(table.table!.cells[0], cells([...front, ...words, ...back]))
  }
  if (kind === "쌓인 줄") joined[0].text = words.join("\n")
  if (kind === "남는 낱말") joined[0].text += " 합계"
  if (kind === "글 열") body.forEach(row => { row[before + 1].text = g.word(2) })
  const under = kind === "하위 머리" ? [cells(["", ...names(width)])] : []
  assertKept(splitOcrJoinedHeaders, tableOf([head, ...under, ...body]))
}) // 14c09e40 214ae34e

// ── 산문 행

const sentence = (g: Gen) => `${g.times(g.int(5, 9), () => g.word(5)).join(" ")}다`
const plainRows = (g: Gen, cols: number) => g.times(g.int(2, 5), () => cells(g.times(cols, () => g.word(3))))

prop("세 행 이상인 표에서 표 폭을 덮는 행 묶음에 긴 문장이 있으면 문단이 되고 위아래 행은 차례 그대로 표로 남는다", 60, g => {
  const cols = g.int(2, 6), above = plainRows(g, cols), below = g.chance(0.8) ? plainRows(g, cols) : []
  const prose = g.shuffle([sentence(g), ...g.times(g.int(0, 2), () => g.pick([g.word(5), sentence(g)]))])
  const out = splitOcrProseRows([tableOf([...above, ...prose.map(t => wideRow(t, cols)), ...below])])
  assert.deepEqual(out.map(b => b.table?.cells ?? b.text), [above, ...prose, ...(below.length ? [below] : [])])
  for (const b of out) if (b.table) spread(b)
}) // 04163ddf

prop("긴 문장이 없거나 맨 끝 각주인 전폭 행과, 위에서 내려온 칸 때문에 표 폭을 다 덮지 못한 문장 행은 표에 남는다", 60, g => {
  const cols = g.int(2, 6), body = plainRows(g, cols)
  const titled = [body[0], wideRow(`【 ${g.word(5)} 】`, cols), ...body.slice(1)]
  const notes = g.times(g.int(1, 3), () => wideRow(`${g.pick(["※", "* ", "** ", "***"])}${sentence(g)}`, cols))
  const narrowed = [[cell("가", 1, 2), ...cells(Array(cols).fill("1"))], [cell(""), ...wideRow(sentence(g), cols)]]
  assertKept(splitOcrProseRows, tableOf(g.pick([titled, [...body, ...notes], [...narrowed, ...body.map(row => [cell("나"), ...row])]])))
}) // a4cd7e8a

// ── 차트 판 (ocr-chart-axes)

const box = (text: string, x: number, y: number, w: number, h: number): OcrItem => ({ text, x, y, w, h, confidence: 0.95 })

/** plot 상자만 모두 빠지고 around 상자는 하나도 빠지지 않는다 — 상자 차례와 무관하다 */
function assertDropped(g: Gen, plot: OcrItem[], around: OcrItem[]): void {
  const items = g.shuffle([...plot, ...around]), dropped = chartPlotItems(items)
  assert.deepEqual(items.filter((_, i) => dropped.has(i)).map(it => it.text).sort(), plot.map(it => it.text).sort())
}

/** 세로 눈금 옆 차트 — 가로축은 수 눈금(line)이거나 범주 이름(bars)이다. h 는 글자 높이, 세로 눈금 오른끝은 right */
function chart(g: Gen, bars: boolean) {
  const h = g.int(12, 20), right = 400, top = 400, gap = h * g.num(2.5, 5)
  // 세로 눈금은 넷부터 축이고 0 에서 끝나면 셋이어도 된다. 막대 차트는 시각 눈금("1:30")도 쓴다
  const clock = bars && g.chance(0.5), zero = bars || g.chance(0.5), n = g.int(zero ? 3 : 4, 8), step = g.pick([5, 10, 25])
  const tick = (v: number) => clock ? `${Math.floor(v / 60)}:${String(v % 60).padStart(2, "0")}` : `${v}`
  const values = g.times(n, i => {
    const text = tick((n - i - (zero ? 1 : 0)) * step), w = text.length * h * 0.5
    return box(text, right - w + g.num(-0.3, 0.3) * h, top + i * gap, w, h)
  })
  const foot = top + (n - 1) * gap + h, axis: OcrItem[] = []
  if (bars) axis.push(...g.times(g.int(2, 4), i => box(g.word(g.int(2, 3)), right + h * (1 + 5 * i), foot + h * 2, h * 3, h)))
  else {
    // 이웃 눈금 몇 개는 한 상자로 읽힌다 — 글자 폭이 같으면 눈금 자리는 그대로 고르다
    const times = g.times(g.int(4, 12), i => String(10 + i * 7)), pitch = h * g.num(2.3, 4)
    const left = right + h * g.num(0.5, 3.5), y = foot + h * g.num(0.3, 4.5)
    for (let i = 0, size = 1; i < times.length; i += size) {
      size = g.int(1, 3)
      const part = times.slice(i, i + size)
      axis.push(box(part.join("  "), left + i * pitch, y, pitch * (part.length - 0.5), h))
    }
  }
  const edge = Math.max(...axis.map(it => it.x + it.w))
  const marks = g.times(g.int(1, 6), () =>
    box(g.pick(["H", "+H #", "1:20 1:19"]), right + h * g.num(1, 6), top + g.num(0, (n - 1) * gap), h * 2, h))
  // 마지막 눈금을 조금 넘어선 표지도 판 안이다
  marks.push(box("S", edge - h * 0.4, top + gap, h * 2, h))
  return { h, n, gap, right, top, step, tick, values, axis, marks, bottom: axis[0].y + h, edge }
}

prop("세로 눈금과 가로축이 감싼 판 글은 모두 빠지고 판 밖 글은 하나도 빠지지 않는다", 100, g => {
  const bars = g.chance(0.5), c = chart(g, bars), { h, right, top, gap } = c, plot = [...c.values, ...c.axis, ...c.marks]
  // 큰 상자로 읽힌 맨 위 눈금은 오른끝이 어긋난다 — 그래서 판은 맨 위 눈금에서 한 칸 위까지다(피한 입력: 그 한 칸 안에 놓인 제목)
  const big = g.chance(0.5), title = big ? top - gap * 2 - h * 3 : top - gap - h * 1.2
  if (big) plot.push(box(c.tick((c.n + 1) * c.step), right - h * g.pick([1, 4.5]), top - gap + h * g.num(-0.8, -0.2), h * 3, h * 2))
  const around = [
    box("제목 " + g.word(9), right, title, c.edge - right, h), box("옆 단 " + g.word(3), right - h * 20, top + gap, h * 8, h),
    box("오른쪽 설명", c.edge + h * 5, top + gap, h * 9, h),
  ]
  if (!bars && g.chance(0.5)) plot.push(box("Time in Months", right + h * 2, c.bottom + h * 0.3, h * 7, h))
  let y = c.bottom
  if (!bars && g.chance(0.5)) {
    // 판 바로 밑 위험 인원 표는 판 왼쪽 밖에서 시작해도 그림이다 — 그림 설명 앞까지 이어진다
    const left = right - h * 14, next = () => { y += h * g.num(1.2, 2.4); return y }
    y += h * g.num(1.5, 4)
    plot.push(box(g.pick(["Number at Risk", "No. at risk", "위험 대상 수"]), left, y, h * 7, h))
    for (let i = g.int(1, 3); i > 0; i--) plot.push(box(g.word(8), left, next(), h * 10, h), box("784 769 728 702", right, y, h * 20, h))
    around.push(box(g.pick(["그림 47. ", "Figure 3 ", "표 2 "]) + g.word(6), left, next(), h * 30, h))
  }
  around.push(box("본문 " + g.word(20), right - h * 14, y + h * 7, h * 40, h))
  assertDropped(g, plot, around)
}) // 9406744b 3e6f6e6d abc7ca6f

/** 숲 그림 — 값에 비례해 놓인 가로 눈금(가끔 하나를 놓친다)과 그 위나 아래 비교 이름표, 위로 하위군 줄들 */
function forest(g: Gen) {
  const h = g.int(12, 16), scale = g.num(120, 240), start = g.int(-4, 4), ticks = g.times(g.int(4, 7), i => (start + i) * 0.25)
  if (g.chance(0.5)) ticks.splice(g.int(1, ticks.length - 2), 1)
  let y = 200
  const row = (...texts: Array<[text: string, x: number, w: number]>) => {
    const out = texts.map(([text, x, w]) => box(text, x, y, w, h))
    y += h * g.num(1.3, 2.4)
    return out
  }
  const groups = g.times(g.int(2, 8), () => row([g.word(4), 100, 200], [`0.${g.int(10, 99)} (0.1, 0.9)`, 900, 120])).flat()
  const label = () => row([g.pick(["Favours Drug", "← Placebo better", "대조군 우세"]), 300, 120])
  const above = g.chance(0.5) ? label() : []
  const axis = row(...ticks.map((v): [string, number, number] => [String(v), 400 + (v - ticks[0]) * scale, 24]))
  return { h, plot: [...groups, ...axis], labels: above.length ? above : label(), end: () => y, row }
}

prop("값에 비례한 가로 눈금에 비교 이름표가 붙으면 이어진 줄은 모두 빠지고 그림 설명과 떨어진 본문은 남는다", 60, g => {
  const { h, plot, labels, row, end } = forest(g), caption = row([g.pick(["그림 7: ", "Figure 2. ", "Fig. 3 ", "표 3 "]) + g.word(6), 100, 600])
  assertDropped(g, [...plot, ...labels], [box("앞 문단", 100, 200 - h * 4, 900, h), ...caption, box("뒤 문단", 100, end() + h * 4, 900, h)])
}) // a1e8e853

prop("두 축이 함께 서지 않거나 비교 이름표가 없으면 차트가 아니다", 60, g => {
  const line = chart(g, false), bars = chart(g, true)
  const uneven = [784, 769, 728, 702, 581, 665].map((v, i) => box(String(v), 415, 679 + i * 65, 33, 14))
  assertDropped(g, [], g.pick([
    [...line.values, ...line.marks], [...line.axis, ...line.marks], forest(g).plot,
    [...uneven, box("784 769 728 702 581", 444, 1100, 300, 14)],
    // 0 에서 끝나지 않는 세 칸 열과 그 아래 글줄
    [...bars.values.slice(-4, -1), ...bars.axis.map(it => ({ ...it, y: it.y - bars.gap }))],
  ]))
})

// ── 빈칸 열 (ocr-gutter-columns · ocr-column-cuts)

interface Gap { at: number; left: number; right: number }
const ocr = (text: string, x: number, y: number, w: number, gaps: Gap[] = []): NormItem => {
  const item = { text, x, y, w, h: 10, fontSize: 11, fontName: "ocr", isHidden: false }
  rememberOcrTextGaps(item, gaps)
  return item
}
const gridOf = (colXs: number[], rowYs: number[]): TableGrid =>
  ({ colXs, rowYs, vertexRadius: 1, bbox: { x1: colXs[0], x2: colXs.at(-1)!, y1: rowYs.at(-1)!, y2: rowYs[0] } })

/** 열 폭 80 에 값을 하나씩 놓은 글줄 — 한 상자로 읽히면 빈 구간만 남고, 따로 읽히면 상자가 값마다 있다 */
function valueLine(g: Gen, values: string[], y: number): NormItem[] {
  const gaps = values.slice(1).map((_, i) => ({ left: (i + 1) * 80 - g.num(5, 15), right: (i + 1) * 80 + g.num(5, 15) }))
  const end = values.length * 80 - 8
  let at = 0
  if (g.chance(0.6)) return [ocr(values.join(" "), 8, y, end - 8, gaps.map((gap, i) => ({ at: at += values[i].length + 1, ...gap })))]
  return values.map((v, i) => { const x = gaps[i - 1]?.right ?? 8; return ocr(v, x, y, (gaps[i]?.left ?? end) - x) })
}
/** 표 값 — 뒤 값과 묶여 천 단위 수로 보이는 세 자리 정수는 뺀다 */
const value = (g: Gen) => g.pick([decimal(g), `-${g.int(1, 999)}`, comma(g, 99999), `(${decimal(g)})`, "-"])

prop("값 줄들이 함께 비운 틈마다 가상 세로선이 하나씩 서고 그 선에서 가르면 줄마다 제 값들로 나뉜다", 80, g => {
  const cols = g.int(2, 5), values = g.times(g.int(2, 8), () => g.times(cols, () => value(g)))
  const lines = values.map((v, i) => valueLine(g, v, 10 + i * 20)), grid = gridOf([0, cols * 80], [values.length * 20 + 10, 0])
  const cuts = ocrGutterVerticals([grid], g.shuffle(lines.flat())).get(grid) ?? [], parts = lines.map(line => splitItemsAtGutters(line, cuts))
  assert.deepEqual(parts.map(line => line.map(p => p.text)), values)
  // 선은 모든 줄이 함께 비운 틈의 한가운데 선다
  const middles = g.times(cols - 1, k =>
    (Math.max(...parts.map(line => line[k].x + line[k].w)) + Math.min(...parts.map(line => line[k + 1].x))) / 2)
  assert.deepEqual(cuts.map(c => c.x1.toFixed(6)).sort(), middles.map(x => x.toFixed(6)).sort())
  for (const line of parts) line.forEach((p, k) => assert.ok(!k || line[k - 1].x + line[k - 1].w <= p.x, "조각이 겹친다"))
}) // 2e5e84be 53e495ea 0705d09c

prop("세로선은 틈을 지나는 묶음 제목이나 띄어 쓴 한 낱말 머리 앞에서 멈추고 열마다 따로 선 머리 줄은 지난다", 60, g => {
  const n = g.int(3, 7), top = n * 20 + 10, grid = gridOf([0, 160], [top + 20, top, 0])
  const body = g.times(n, i => valueLine(g, [comma(g), `(${decimal(g)})`], 10 + i * 20)).flat()
  const [{ x1: x }] = ocrGutterVerticals([grid], body).get(grid)!, kind = g.pick(["제목", "띄운 낱말", "두 머리"])
  // 띄운 낱말은 틈이 글자 높이 1.2배 안이고 선은 그 틈의 아무 데나(끝에도) 걸린다. 피한 입력: 선이 둘째 낱말 안으로 0.5 들어온 머리
  const spaced = kind === "띄운 낱말", wide = spaced ? g.num(4, 11.9) : g.num(13, 40), part = spaced ? g.pick([0, 0.5, 1]) : 0.5
  const title = g.pick([g.word(6), `${g.word(6)} ${g.word(1)}`, `${g.word(1)} ${g.word(6)}`])
  const head = kind === "제목" ? ocr(title, x - 70, top + 5, g.num(92, 145))
    : ocr(`${g.word(2)} ${g.word(1)}`, 20, top + 5, 120, [{ at: 3, left: x - wide * part, right: x + wide * (1 - part) }])
  const cuts = ocrGutterVerticals([grid], [head, ...body]).get(grid) ?? []
  assert.deepEqual(cuts.map(c => [c.x1, c.y1, c.y2]), [[x, 0, kind === "두 머리" ? top + 20 : top]])
}) // f4ce0570

prop("값 틈이 아니거나 한 줄만 비웠거나 다른 격자를 품은 틀이면 가상 세로선이 서지 않는다", 80, g => {
  const n = g.int(3, 7), grid = gridOf([0, 160], [n * 20 + 10, 0]), frame = gridOf([-20, 180], [n * 20 + 30, -20])
  const lines = (make: () => string[], count = n) => g.times(count, i => valueLine(g, make(), 10 + i * 20)).flat()
  const pair = () => [decimal(g), `-${decimal(g)}`], framed = ocrGutterVerticals([frame, grid], lines(pair))
  assert.deepEqual([framed.has(frame), framed.has(grid)], [false, true])
  const items = g.pick([
    lines(() => [g.word(2), g.word(3)]), lines(pair, 1), [...lines(pair, 1), ocr("12.5", 20, 30, 40)],
    lines(() => [g.pick([String(g.int(1, 999)), comma(g)]), `(${g.pick([decimal(g), String(g.int(0, 99))])}%)`]),
    lines(() => [`${comma(g)},1`, `${g.int(10, 99)},751`]),
  ])
  assert.equal(ocrGutterVerticals([grid], items).size, 0)
}) // 2e5e84be 09bdb905

// 피한 입력: 표 왼쪽이나 오른쪽 변을 벗어난 상자는 조각 자리가 NaN 이 된다
prop("표 안에서 열 여럿에 걸친 상자의 값이 그 열 수와 같으면 차례로 제 열 안에 하나씩 놓이고 다르면 상자는 그대로다", 90, g => {
  const n = g.int(3, 8), xs = [0]
  while (xs.length <= n) xs.push(xs.at(-1)! + g.int(40, 90))
  const first = g.int(0, n - 2), k = g.int(2, Math.min(6, n - first)), odd = g.chance(0.2), digits = g.int(0, 2)
  const fraction = () => `${g.pick(["", "-"])}${g.int(0, 99)}.${String(g.int(0, 10 ** digits - 1)).padStart(digits, "0")}`
  const values = g.times(odd ? k + 1 : k, () => digits ? fraction() : comma(g, 99_999_999))
  const edge = digits ? "" : g.pick(["", "|"]), text = edge + values.join(g.pick(["", " "])) + edge, from = xs[first] + g.num(3, 9)
  const out = splitItemsAcrossColumns([ocr(text, from, 50, xs[first + k] - g.num(3, 9) - from)], [gridOf(xs, [100, 0])])
  assert.deepEqual(out.map(it => it.text), odd ? [text] : values)
  if (!odd) out.forEach((it, i) => assert.ok(it.x >= xs[first + i] && it.x + it.w <= xs[first + i + 1], "제 열을 벗어났다"))
}) // 1a0d57d9 1b6777f7

prop("머리의 빈 구간은 두 수로 갈린 본문이 두 행 이상일 때만 열을 가르고 공백으로 묶인 수는 근거가 아니다", 80, g => {
  const row = (left: string, right: string) => {
    const edge = 450 + g.num(0, 15), next = 480 + g.num(0, 15)
    const joined = [ocr(`${left} ${right}`, 375, 0, 170, [{ at: left.length + 1, left: edge, right: next }])]
    return [{ col: 0, items: g.pick([joined, g.shuffle([ocr(left, 375, 0, edge - 375), ocr(right, next, 0, 50)])]) }]
  }
  const grouped = () => row(g.pick(["", "-", "+"]) + g.int(1, 999), g.int(100, 999) + g.pick(["", ".56", ",67", "%"]))
  const words = () => row(g.word(3), g.word(1)), pairs = g.int(0, 4)
  // 낱말 안 틈(390~410)은 본문 값의 가운데보다 왼쪽이다. 피한 입력: 그 틈이 값의 가운데를 넘어 넓으면 열을 가르지 못한다
  const head = ocr("단 가수량", 360, 0, 193, [{ at: 1, left: 390, right: 410 }, { at: 3, left: 458, right: 496 }])
  const body = [...g.times(pairs, () => row(comma(g, 99999), String(g.int(1, 99)))), ...g.times(g.int(0, 4), g.pick([grouped, words]))]
  const cuts = supportedOcrColumnCuts([[{ col: 0, items: [head] }], ...g.shuffle(body)])
  assert.equal(cuts.size, pairs < 2 ? 0 : 1)
  if (pairs > 1) assert.ok(cuts.get(0)! > 458 && cuts.get(0)! < 496)
}) // 87fe0bd4

// ── 그림 영역 글 넣기 (ocr-region-merge)

const region = { x1: 100, y1: 100, x2: 500, y2: 500 }
const para = (text: string, x: number, y: number, width: number, height: number, fontName = "ocr", fontSize = height): IRBlock =>
  boxed({ type: "paragraph", text, pageNumber: 1, style: { fontName, fontSize } }, x, y, width, height)

/** 그림 영역에 OCR 블록을 넣은 뒤의 쪽 — 넣은 개수를 바르게 세고 받은 블록은 고치지 않는다 */
function merged(found: IRBlock[], page: IRBlock[] = [], regions = [region]): IRBlock[] {
  const before = structuredClone(found), count = page.length
  assert.equal(mergeOcrImageRegions(page, 1, regions, found), page.length - count)
  assert.deepEqual(found, before)
  return page
}

prop("그림 영역 글은 어떤 차례로 읽혀도 겹친 줄까지 한 번씩 남아 위 본문 뒤, 옆 설명과 아래 본문 앞에 위에서 아래로, 왼쪽에서 오른쪽으로 놓인다", 60, g => {
  const h = g.num(6, 16), pitch = h * g.num(0.5, 2)
  const row = (r: number) =>
    g.times(g.int(1, 5), c => para(g.word(3) + r + c, 110 + c * 75, 470 - r * pitch + g.num(-0.1, 0.1) * h, 60, h))
  // 꺾인 글은 여러 줄이 한 문단이라 높다
  const inside = [...g.times(g.int(1, 6), row).flat(), para(g.word(9), 120, g.num(110, 200), 300, g.num(25, 60))]
  const elsewhere = [para("그림 밖 글", 460, 300, 60, h), { ...inside[0], bbox: { ...inside[0].bbox!, page: 2 } }]
  // 옆 설명은 그림 글보다 위에 있어도 그림 글 뒤에 읽는다
  const around = [para("위 본문", 100, 520, 400, 12), para("옆 설명", 505, g.num(100, 490), 80, 12), para("아래 본문", 100, 60, 400, 12)]
  const page = merged(g.shuffle([...inside, ...elsewhere]), around, [region, region])
  assert.deepEqual(textsOf(page), ["위 본문", ...textsOf(inside), "옆 설명", "아래 본문"])
  // 그림 글자 크기는 제목 근거가 아니다
  assert.ok(page.slice(1, -2).every(b => b.style === undefined))
}) // 9ef946bd b5e39853 730290bb

prop("중심이 낮은 상자 높이의 1/4 넘게 어긋난 두 글은 한 줄이 아니라 위에서 아래 차례다", 30, g => {
  const h = g.num(6, 14), [high, low] = g.shuffle([h, h * g.num(1, 1.5)]), [x, other] = g.shuffle([120, 360])
  const upper = para("위 글", x, 300 + h * g.num(0.26, 0.5) - high / 2, 60, high), lower = para("아래 글", other, 300 - low / 2, 60, low)
  assert.deepEqual(textsOf(merged(g.shuffle([upper, lower]))), ["위 글", "아래 글"])
}) // b5e39853

prop("이미 글이 있는 자리의 그림 글은 다시 들어가지 않아 두 번 합쳐도 한 번과 같다", 40, g => {
  const table = () => tableOf([cells([g.word(3), g.word(3)]), cells([comma(g), comma(g)])])
  const block = (x: number, y: number) => g.chance(0.3) ? boxed(table(), x, y, 100, 12) : para(g.word(4), x, y, 100, 12)
  const native = g.times(g.int(1, 5), i => block(120, 450 - i * 40)), fresh = g.times(g.int(0, 4), i => block(300, 440 - i * 40))
  const again = native.map(b => boxed(b, 120 + g.num(-4, 4), b.bbox!.y, 100, 12)), found = g.shuffle([...again, ...fresh])
  const page = merged(found, [...native])
  assert.equal(page.length, native.length + fresh.length)
  assert.deepEqual(merged(found, [...page]), page)
})

prop("한 틀로 읽힌 줄들 사이에는 틀 밖 눈금이 끼지 않고 한 줄이라도 빠지면 틀이 풀린다", 60, g => {
  const frames = g.times(g.int(1, 2), f => {
    const n = g.int(2, 6), top = 480 - f * 180, x = g.int(200, 400), lines = g.times(n, i => para(g.word(3) + f + i, x, top - i * 25, 80, 10))
    const ticks = g.times(g.int(1, 4), i => para(`${f}.${9 - i}`, 120, top - (i + g.num(0.2, 0.8)) * n * 6, 20, 10))
    return { lines, ticks, bbox: { page: 1, x: x - 5, y: top - n * 25, width: 90, height: n * 25 + 15 } }
  })
  const lines = frames.flatMap(f => f.lines), ticks = frames.flatMap(f => f.ticks), found = [...lines, ...ticks]
  // 두 틀을 품은 더 큰 틀로 다시 적으면 줄들은 그것을 따른다
  const units = g.chance(0.3) ? [{ lines, ticks, bbox: { page: 1, x: 190, y: 140, width: 300, height: 355 } }] : frames
  for (const unit of new Set([...frames, ...units])) recordFrameReadingUnit(unit.lines, unit.bbox)
  if (g.chance(0.5)) {
    // 틀마다 줄 하나가 원문에 이미 있거나 한 글자라 버려진다
    const lost = frames.map(f => g.pick(f.lines)), native = g.chance(0.5)
    if (!native) for (const line of lost) line.text = "가"
    const page = merged(found, native ? lost.map(line => ({ ...line })) : [])
    assert.deepEqual(textsOf(page).sort(), textsOf(found).filter(t => t !== "가").sort())
    return assert.ok(page.every(b => !FRAME_READING_UNITS.has(b)))
  }
  const page = merged(found)
  assert.deepEqual(textsOf(page), textsOf(units.flatMap(u => [...u.ticks, ...u.lines])))
  for (const { lines, bbox } of units) {
    const placed = page.filter(b => textsOf(lines).includes(b.text))
    for (const b of placed) assert.deepEqual(FRAME_READING_UNITS.get(b), { blocks: placed, bbox })
  }
}) // 1b8c8617

// 피한 입력: 한 글자 칸만 든 행은 문단이 되지 못하고 사라진다. 칸 하나짜리 표는 숫자 줄이 여섯 이상이면 머리 없이도 표로 남는다
prop("행과 열이 둘 이상인 그림 속 표는 머리가 있고 칸이 고루 차고 세로 괘선이 있을 때만 표로 남고 아니면 두 글자 이상 이어진 글이 든 행마다 문단이 된다", 80, g => {
  const cols = g.int(2, 5), rows = g.int(2, 8), kind = g.pick(["표", "괘선 없음", "전폭 행", "머리 없음", "한 칸 열"])
  // 전폭 행이 절반을 채우면 고루 찬 표가 아니다
  const half = Math.ceil(rows / 2), lone = kind === "전폭 행" ? g.int(half, rows - 1) : kind === "표" ? g.int(0, half - 1) : 0
  const head = g.times(cols, c => kind === "머리 없음" && c <= cols / 4 ? "1" : g.pick([g.word(3), "Temperature", "NTS"]))
  const body = g.shuffle(g.times(rows - 1, r => r < lone)).map(one =>
    one ? wideRow(g.word(5), cols) : cells(g.times(cols, c => kind === "한 칸 열" && c ? "" : comma(g))))
  // 기호 조각만 든 행은 글이 아니다
  const signs = kind === "머리 없음" ? [cells(["+-W\n-M", ...Array(cols - 1).fill("")])] : []
  const table = boxed(tableOf([cells(head), ...body, ...signs]), 120, 140, 360, rows * 40)
  if (kind === "괘선 없음") UNRULED_REGION_TABLES.add(table)
  const above = para("위 본문", 100, 520, 400, 12), below = para("아래 본문", 100, 60, 400, 12), page = merged([table], [above, below])
  if (kind === "표") return assert.deepEqual(page, [above, table, below])
  const rowTexts = [cells(head), ...body].map(row => row.map(c => c.text).filter(Boolean).join(" "))
  assert.deepEqual(textsOf(page), ["위 본문", ...rowTexts, "아래 본문"])
}) // 7f5bf855 e94553d8 b8c0c52c

prop("위아래 가까이에 이름표가 있는 한 글자는 낱말과 수가 둘 이상 있는 도해에서만 남는다", 80, g => {
  const s = g.num(0.7, 1.3), at = (text: string, x: number, y: number, w: number, h: number) => para(text, 100 + x * s, 100 + y * s, w * s, h * s)
  const kind = g.pick(["도해", "도해", "도해", "먼 위", "먼 아래", "먼 옆", "큰 상자", "그림 밖", "수 하나", "낱말 없음"])
  const x = kind === "먼 옆" ? 185 : kind === "그림 밖" ? -0.5 : g.num(0, 130)
  const up = kind === "먼 위" ? g.num(50, 90) : g.num(0, 46), down = kind === "먼 아래" ? g.num(34, 60) : g.num(0, 30)
  const label = at(g.pick(["p", "가", "A"]), x, 120, kind === "큰 상자" ? 14 : 5, 6)
  const around = [
    at(g.word(kind === "낱말 없음" ? 2 : 4), 0, 126 + up, 140, 12), at("1 1", 20, 112 - down, 120, 8),
    at(kind === "수 하나" ? "가나" : "2 0,1", 10, 30 - down / 2, 140, 10),
  ]
  const [word, ...numbers] = textsOf(around)
  assert.deepEqual(textsOf(merged(g.shuffle([label, ...around]))), [word, ...(kind === "도해" ? [label.text] : []), ...numbers])
}) // 1b8c8617

// 피한 입력: 부호나 % 가 붙은 한 자리 눈금("5%", "-1")은 셋 이상 모여도 사라진다
prop("한 자리 수는 같은 줄이나 오른끝을 맞춘 열에 수가 셋 이상 모일 때만 눈금으로 남는다", 60, g => {
  const n = g.int(1, 6), h = g.num(5, 12), across = g.chance(0.5), single = g.int(0, n - 1)
  const place = (text: string, i: number) => {
    const w = text.length * h * g.num(0.3, 0.7), off = h * g.num(-0.12, 0.12)
    return across ? para(text, 110 + i * h * 5, 200 + off, w, h) : para(text, 160 - w + off, 450 - i * h * 2.5, w, h)
  }
  // 이웃 눈금은 여러 자리이거나 소수이거나 두 수가 한 상자로 읽힌 것이기도 하다
  const ticks = g.times(n, i => place(i === single || g.chance(0.3) ? `${i}` : g.pick(["10", "0,25", "1.5", "3\t4"]), i))
  const kept = textsOf(ticks).filter(t => n > 2 || t!.length > 1)
  assert.deepEqual(textsOf(merged(g.shuffle([...ticks, place("가", n)]))), kept)
}) // b5e39853

prop("눈금 열 왼쪽에 촘촘히 쌓인 회전 축 이름 조각은 빠지고 떨어진 마디나 눈금 열 없는 이름표는 남는다", 100, g => {
  const h = g.num(6, 12), right = 250, n = g.int(2, 7)
  // 오른끝을 맞춘 수가 셋 이상이라야 축이고, 그 왼쪽 조각은 촘촘히 쌓여야 축 이름이다
  const numeric = g.chance(0.8), tight = g.chance(0.7), axis = numeric && tight && n > 2
  const written = numeric
    ? g.pick([(v: number) => `${v}`, (v: number) => `${v}%`, (v: number) => `0.${v}`, (v: number) => `${v},000`, (v: number) => `0 ${v}`])
    : (v: number) => `가 ${v}`
  // 눈금 하나는 폭이 달라 왼끝이 어긋난다
  const wide = h * g.pick([1.2, 4.3]), odd = axis ? g.int(0, n - 1) : -1
  const ticks = g.times(n, i => {
    const w = i === odd ? wide * 0.8 : wide
    return para(written((n - i) * 10), right - w, 450 - i * h * (n === 2 ? 5 : 3), w, h)
  })
  const farAxis = g.times(5, i => para(`${50 - i * 10}`, right + h * 11, 450 - i * h * 3, h, h))
  // 조각은 왼끝이나 오른끝 가운데 한쪽만 맞아도 한 줄로 쌓인 것이고, 몇 글자가 한 조각으로 읽히기도 한다
  const names = tight ? [...g.shuffle(["a", g.pick(["E", "O o"])]), g.pick(["S", "0"])] : ["A", "B"]
  const size = h * 0.7, gap = size * (tight ? g.num(-0.2, 0.6) : g.num(1.2, 1.5)), byEnd = g.chance(0.5)
  const end = right - wide - h * g.num(0.1, 0.7), start = end - size * 1.6
  const pieces = names.map((text, i) => {
    const w = size * (text.length > 1 ? 1.6 : g.num(0.3, 1.2))
    return para(text, byEnd ? end - w : start, 450 - h * 0.1 - (i + 1) * size - i * gap, w, size)
  })
  const labels = [para("눈금표 제목", 300, 480, 100, 10), ...ticks, ...farAxis]
  const kept = pieces.filter(p => !axis || p.text!.length > 1)
  assert.deepEqual(textsOf(merged(g.shuffle([...labels, ...pieces]))).sort(), textsOf([...labels, ...kept]).sort())
}) // 1b8c8617

prop("축 이름 조각이 어긋나게 쌓여 첫 조각과 끝 조각의 변이 서로 맞지 않아도 사이 조각이 둘을 이으면 모두 빠진다", 60, g => {
  const h = g.num(6, 12), right = 250, n = g.int(4, 7), size = h * 0.7, end = right - h * g.num(1.4, 2), wide = size * g.num(2.2, 2.8), gap = size * g.num(-0.2, 0.6)
  const ticks = g.times(n, i => para(`${(n - i) * 10}%`, right - h * 1.2, 450 - i * h * 3, h * 1.2, h)), title = para("눈금표 제목", 300, 480, 100, 10)
  // 오른끝만 맞는 조각, 양끝이 넓은 조각, 왼끝만 맞는 조각
  const spans = g.shuffle([[end - size, size], [end - wide, size]])
  const at = (i: number) => 450 - h * 0.1 - (i + 1) * size - i * gap
  const pieces = [para("O", spans[0][0], at(0), spans[0][1], size), para("O o", end - wide, at(1), wide, size), para("a", spans[1][0], at(2), spans[1][1], size)]
  assert.deepEqual(textsOf(merged(g.shuffle([title, ...ticks, ...pieces]))).sort(), textsOf([title, ...ticks, pieces[1]]).sort())
}) // 1b8c8617

// 피한 입력: 중첩 표 속 그림 칸에 들어간 글은 바깥 칸 글에 비치지 않는다
prop("그림 칸에 놓인 글은 그 칸에만 한 번 들어가고 원래 글과 함께 칸 글과 칸 블록에 똑같이 남는다", 60, g => {
  const rows = g.int(1, 4), cols = g.int(1, 4), found: IRBlock[] = [], want: string[][] = [], images: IRCell[] = []
  const table = tableOf(g.times(rows, () => cells(g.times(cols, () => g.pick(["", g.word(3)])))))
  table.table!.cells.forEach((row, r) => {
    want.push(row.map((c, k) => {
      const x = 100 + k * 100, y = 420 - r * 80, texts = g.times(g.int(1, 3), () => g.word(4))
      const blocks = texts.map((t, i) => para(t, x + g.num(2, 40), y + 60 - i * 20, 50, 10))
      if (r + k && g.chance(0.5)) {
        // 그림 칸이 아니면 표의 글과 겹치는 그림 글은 버린다
        found.push(blocks[0])
        return c.text
      }
      IMAGE_CELLS.add(c)
      IMAGE_CELL_BOXES.set(c, { x1: x, y1: y, x2: x + 100, y2: y + 80 })
      images.push(c)
      found.push(...blocks)
      return [c.text, ...texts].filter(Boolean).join("\n")
    }))
  })
  const page = [boxed(table, 100, 500 - rows * 80, cols * 100, rows * 80)], outside = para("표 밖 글", 120, 120, 80, 12)
  mergeOcrImageRegions(page, 1, [region], [...found, outside])
  assert.deepEqual(textsOf(page), [undefined, "표 밖 글"])
  assert.deepEqual(page[0].table!.cells.map(row => row.map(c => c.text)), want)
  for (const c of images) assert.equal(textsOf(c.blocks!).join("\n"), c.text)
}) // 93ae25f7

// ── 텍스트층 제목과 단 (block-detect · page-blocks) — OCR 은 아니지만 그림 영역 시험과 한 파일에 있던 약속

const headingsOf = (blocks: IRBlock[]) => textsOf(blocks.filter(b => b.type === "heading"))
const printed = (text: string, x: number, y: number, w: number, size = 11, fontName = "Body"): NormItem =>
  ({ text, x, y, w, h: size, fontSize: size, fontName, isHidden: false })
const range = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i))
/** 본문 두 단 — 왼쪽 첫 줄은 top, 오른쪽 첫 줄은 그보다 drop 아래 */
const twoColumns = (lines: number, top: number, step: number, drop: number) => range(lines, r => [
  printed(`Left paragraph ${r} with enough words to fill a prose column`, 70, top - r * step, 220),
  printed(`Right paragraph ${r} with enough words to fill a prose column`, 306, top - drop - r * step, 220),
]).flat()
/** 쪽을 읽은 블록 — 글마다 그것이 든 블록이 있다 */
function pageBlocks(items: NormItem[], ...texts: string[]): IRBlock[] {
  const blocks = extractPageBlocksFallback(items, 1, true, true)
  for (const text of texts) assert.ok(blocks.some(b => b.text?.includes(text)), text)
  return blocks
}

it("글꼴·자리·되풀이로 제목인 줄만 제목이 된다", () => {
  const body = "A longer body paragraph with enough words to establish the main face for this page and its surrounding prose."
  const label = (text: string, x: number, y: number) => para(text, x, y, 180, 12, "Bold")
  const titled = (text: string, x: number, y: number): IRBlock => ({ ...label(text, x, y), type: "heading", level: 2 })
  const line = (text: string, y: number) => para(text, 54, y, 340, 12, "Body"), figure: IRBlock = { type: "image", text: "figure.png", pageNumber: 1 }
  const steps = [1, 2, 3, 4].map(n => para(`0${n} - Instruction section ${n}`, 70, 700 - n * 40, 190, 11, "Label"))
  const overview = [
    para(body.repeat(4), 70, 500, 230, 90, "Body", 12), para("Section overview", 70, 465, 230, 12, "Display"),
    para(body.repeat(5), 70, 300, 230, 150, "Body", 12),
  ]
  const siblings = [
    titled("Acknowledgements", 71, 760), label("Limitations", 71, 539), para(body, 71, 500, 180, 12, "Body"),
    label("Ethics Statement", 306, 735), titled("References", 306, 296),
  ]
  const cases: Array<[(blocks: IRBlock[]) => void, IRBlock[], Array<string | undefined>]> = [
    [refineDocumentStyleHeadings, overview, ["Section overview"]],
    [detectPageLeadHeadings, [line("Print vs. Digital", 716), line(body, 666), figure], ["Print vs. Digital"]],
    // 쪽 번호가 붙은 머리말은 제목이 아니다
    [detectPageLeadHeadings, [line("12 Encinas Franco and Laguna", 716), line(`Table 1: ${body}`, 666), figure], []],
    [detectRepeatedPageLabels, [...steps, para(body, 70, 470, 300, 22, "Body", 11)], textsOf(steps)],
    [detectSiblingStyleHeadings, siblings, ["Acknowledgements", "Limitations", "Ethics Statement", "References"]],
  ]
  for (const [detect, blocks, want] of cases) {
    detect(blocks)
    assert.deepEqual(headingsOf(blocks), want)
  }
})

it("어긋난 카드 단은 단마다 따로 읽고 카드 이름표와 부제는 값·본문과 갈려 제목이 된다", () => {
  const bodyLine = (c: number, r: number) => `Card ${c} body line ${r} explains the benefit with enough words to be distinct.`
  const cards = [95, 370, 662].flatMap((x, c) => [
    printed(`Card ${c + 1} provides a distinct benefit`, x, 250 - c * 5, 225, 15, "CardTitle"),
    ...range(4, r => printed(bodyLine(c + 1, r), x, 185 - r * 16, 225)),
  ])
  const intro = [[450, 540], [390, 550], [320, 550]].map(([y, w]) =>
    printed("A longer introductory sentence about search technology and business data.", 70, y, w))
  const staggered = pageBlocks([printed("Semantic Search Pack", 70, 500, 300, 20, "Title"), ...intro, ...cards, printed("22", 928, 20, 10)],
    "Card 1 body line 0", "Card 2 body line 0", "Card 3 body line 0")
  assert.ok(staggered.every(b => !(b.text?.includes("Card 1 body line 0") && b.text.includes("Card 2 body line 0"))))
  const names = ["Our Purpose", "Our Mission", "What We Do"], xs = [69, 313, 545]
  const values = ["Making AI Beneficial", "Easy-to-apply AI", "Providing useful AI solutions"]
  const labelled = pageBlocks([
    printed("A large introductory title", 70, 470, 450, 22, "Title"),
    ...names.map((t, i) => printed(t, xs[i], 300, 66, 13, "Label")),
    ...values.map((t, i) => printed(t, xs[i], 260, [149, 123, 311][i], 18, "Value")),
    ...[192, 175, 159].map(y => printed("• A service bullet with a longer description of the solution", 545, y, 260, 11, "Bullet")),
    printed("3", 933, 21, 5, 10, "Footer"),
  ])
  detectDocumentStyleHeadings(labelled)
  for (const name of names) assert.ok(headingsOf(labelled).includes(name), name)
  assert.ok(textsOf(labelled).includes(values[0]))
  const title = "1. Shipping as a vector for marine IAS", subtitle = "List of Philippine Ports is in Appendix 3"
  const numbered = pageBlocks([
    printed(title, 90, 687, 194, 12, "Bold"), printed(subtitle, 72, 665, 191, 12, "Italic"),
    ...range(15, r => printed(`Ordinary body prose line ${r} with several words about marine movement.`, 72, 643 - r * 22, 201, 12)),
  ])
  detectDocumentStyleHeadings(numbered)
  assert.deepEqual([numbered[0].type, numbered[0].text], ["heading", `${title} ${subtitle}`])
  assert.match(numbered[1].text!, /^Ordinary body prose/)
})

it("두 단 본문 위의 표는 단과 섞이지 않고 설명 줄마다 따로 표가 된다", () => {
  const stacked = [[760, 4, 691], [646, 3, 579], [534, 3, 478]].flatMap(([top, rows, caption], t) => [
    ...range(rows * 6, i => {
      const r = Math.floor(i / 6), c = i % 6
      return printed(r ? `Value ${r}-${c}` : `Header ${c}`, 80 + c * 77, top - r * 12, 45, 8, "Table")
    }),
    printed(`Table ${t + 3}: Ablation study with explanatory caption`, 70, caption, 440, 9),
  ])
  const blocks = pageBlocks([...stacked, ...twoColumns(12, 428, 22, 0)], "Table 3:", "Left paragraph 0", "Right paragraph 0")
  assert.equal(blocks.filter(b => b.table).length, 3)
  // 묶음 머리 셋이 층층이 걸친 좁은 일곱 열 표
  const small = (text: string, x: number, y: number, w: number) => printed(text, x, y, w, 7, "Table")
  const heads: Array<[text: string, x: number, y: number, w: number]> = [
    ["Training Datasets", 315, 762, 51], ["Properties", 103, 753, 29], ["Instruction", 222, 753, 31], ["Alignment", 402, 753, 31],
    ["Alpaca-GPT4", 165, 741, 40], ["OpenOrca", 213, 741, 30], ["Synth. Math-Instruct", 250, 741, 60], ["Orca DPO Pairs", 319, 741, 46],
    ["Ultrafeedback Cleaned", 373, 741, 66], ["Synth. Math-Alignment", 447, 741, 69],
  ]
  const xs = [[79, 78], [179, 12], [218, 19], [273, 16], [333, 18], [397, 18], [474, 16]]
  const rows: Array<[y: number, texts: string[]]> = [
    [728, ["Total # Samples", "52K", "2.91M", "126K", "12.9K", "60.8K", "126K"]],
    [719, ["Maximum # Samples Used", "52K", "100K", "52K", "12.9K", "60.8K", "20.1K"]],
    [710, ["Open Source", "O", "O", "✗", "O", "O", "✗"]],
  ]
  const compact = pageBlocks([
    ...heads.map(head => small(...head)), ...rows.flatMap(([y, texts]) => texts.map((t, c) => small(t, xs[c][0], y, xs[c][1]))),
    printed("A full-width caption describing the table", 71, 687, 450), ...twoColumns(20, 580, 24, 6),
  ], "Left paragraph 0", "Right paragraph 0").flatMap(b => b.table ?? [])
  assert.deepEqual(compact.map(t => [t.rows, t.cols, t.cells[0][0].rowSpan, t.cells[0][1].colSpan]), [[6, 7, 3, 6]])
})
