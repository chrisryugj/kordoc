/** OCR 한 쪽이 글이 되는 흐름의 성질 — 쪽 고르기·그리기·영역 자르기, 줄 묶기와 읽는 순서, 칸과 표, 제목, 다시 읽기 */

import assert from "node:assert/strict"
import { PDFiumDocument } from "@hyzyla/pdfium"
import sharp from "sharp"
import { type Gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { rotateRgba } from "../src/ocr/deskew.js"
import { OcrEngine, type OcrItem } from "../src/ocr/engine.js"
import { PageImageSink } from "../src/ocr/page-images.js"
import {
  MAX_OCR_PIXELS, builtinOcrConfig, groupOcrLines, markOcrHeadings, ocrItemsToBlocks,
  ocrOnePage, pageLines, recognizeOcrPage, renderPdfPageImages, runPdfOcr, stretchFaintCrop,
} from "../src/ocr/pdf-ocr.js"
import { maskedNumberDashes } from "../src/ocr/postprocess.js"
import type { NormItem } from "../src/pdf/text-line.js"
import { detectColumnGutter } from "../src/pdf/two-column.js"
import { xyCutOrder } from "../src/pdf/xy-cut.js"
import { blocksToMarkdown } from "../src/table/builder.js"
import type { IRBlock, ParseWarning } from "../src/types.js"

/** OCR 상자 — (x, y) 는 래스터의 왼쪽 위 */
const box = (text: string, x: number, y: number, w: number, h: number, confidence = 0.95): OcrItem => ({ text, x, y, w, h, confidence })
/** 가운데 높이가 cy 인 상자 */
const mid = (text: string, x: number, cy: number, w: number, h: number, confidence?: number) => box(text, x, cy - h / 2, w, h, confidence)
const SIDE = 1600
type Lines = Parameters<typeof ocrItemsToBlocks>[5]
/** 정사각 쪽의 상자들을 블록으로 (배율 1). lines 가 없으면 표를 찾지 않는다 */
const read = (items: OcrItem[], lines?: Lines) => ocrItemsToBlocks(items, 1, SIDE, SIDE, 1, lines, !!lines)
const words = (blocks: IRBlock[]) => blocks.map(b => b.text ?? "").join(" ").split(/\s+/)
const cells = (blocks: IRBlock[]) => blocks.flatMap(b => b.table?.cells.flat() ?? [])
/** 줄이 칸 폭을 채우면 띄지 않고 이으므로 칸 글은 공백을 걷고 견준다 */
const bare = (text = "") => text.replace(/\s/g, "")

// ── 줄 묶기

prop("한 줄의 조각은 높이와 아래 끝이 들쭉날쭉하고 섞여 들어와도 왼쪽부터 차례로 읽힌다", 100, g => {
  const h = g.num(60, 100)
  let x = 40
  const row = g.times(g.int(2, 5), () => {
    const w = h * g.num(1.5, 4), it = mid(g.word(3), x, 300 + g.num(-0.12, 0.12) * h, w, h * g.num(0.7, 1.5))
    x += w + h * g.num(0.3, 3)
    return it
  })
  assert.deepEqual(words(ocrItemsToBlocks(g.shuffle(row), 1, 2600, 900, 1, undefined, false)), row.map(it => it.text))
}) // 624007d0

prop("이웃 상자가 조금 겹쳐도 글은 공백으로 나뉘고, 겹친 자리에서 두 번 읽은 글자는 한 번만 남는다", 200, g => {
  // 한 글자 폭 c. 겹친 폭이 두 번 읽은 글자 폭의 절반을 넘어야 같은 글자를 두 번 읽은 것이다.
  // 좁은 상자의 절반 넘게 겹치면 지금 코드도 다른 줄로 갈라 두 번 남기므로 만들지 않는다
  const c = g.int(14, 30), again = g.int(0, 3), all = g.word(25), left = all.slice(0, g.int(again ? 7 : 3, 9)), fresh = all.slice(9, 9 + g.int(4, 9))
  const twice = again > 0 && g.chance(0.6), right = (again ? left.slice(-again) : "") + fresh
  const overlap = again ? g.pick(twice ? [g.num(0.6, 1)] : [-1, g.num(0.1, 0.4)]) * again * c : g.num(0.1, 1) * c
  const pair = [box(left, 50, 90, left.length * c, c), box(right, 50 + left.length * c - overlap, 90, right.length * c, c)]
  assert.deepEqual(words(read(g.shuffle(pair))), [left, twice ? fresh : right])
}) // 624007d0 f6d58edf

prop("또렷한 상자는 높이가 크게 달라도 한 줄이고, 흐린 상자가 끼면 줄 높이 중앙값의 두 배까지만 한 줄이다", 200, g => {
  const h = g.num(20, 60), k = g.int(1, 5), ratio = g.pick([g.num(1.6, 1.95), g.num(2.05, 3)]), sure = g.chance(0.5)
  const cy = () => 400 + g.num(-0.05, 0.05) * h
  // 셋 이상인 줄에는 중앙값보다 작은 상자가 하나 있다
  const row = g.times(k, i => mid("7/2", 50 + i * h * 2, cy(), h * 1.4, i === 0 && k > 2 ? h * g.num(0.62, 0.75) : h, g.num(0.8, 1)))
  const tall = mid("3/8", 50 + k * h * 2, cy(), h * 1.4, h * ratio, sure ? g.num(0.8, 1) : g.num(0.3, 0.79))
  assert.equal(groupOcrLines(g.shuffle([...row, tall])).length, sure || ratio < 2 ? 1 : 2, `${k}개 ${ratio}배 ${sure}`)
}) // 1c6e60c6 c43066bf ff041a02

prop("짧은 칸은 멀어도 가운데 높이가 맞으면 한 줄이다. 그림 영역에서 높이의 8배 넘게 떨어지면 0.35배 안으로 맞아야 한다", 200, g => {
  const h = g.num(16, 26), gap = g.pick([g.num(1, 7.5), g.num(8.5, 40)]), off = g.pick([0, 0.3, 0.34, 0.37, 0.48, 0.55]), figure = g.chance(0.5)
  const pair = [mid("300", 50, 300, h * 2, h), mid("범례", 50 + h * (2 + gap), 300 + off * h * g.pick([-1, 1]), h * 3, h * g.num(1, 1.4))]
  assert.equal(groupOcrLines(g.shuffle(pair), figure).length, off > 0.5 || (figure && gap > 8 && off > 0.35) ? 2 : 1, `${gap} ${off} ${figure}`)
}) // 1c6e60c6 9ef946bd

prop("긴 글줄 둘은 높이의 5배 넘게 떨어지면 사이에 짧은 상자가 끼어도 다른 줄이고, 금액 칸과 짧은 이름표는 멀어도 한 줄이다", 200, g => {
  const h = g.num(16, 46), gap = h * g.pick([g.num(1, 4.8), g.num(5.2, 40)]), kind = g.pick(["글줄", "금액", "이름표"])
  const text = (digits: number) => g.shuffle(g.word(10 - digits) + "4".repeat(digits)).join("")
  const a = mid(text(0), 50, 300, h * g.num(7.1, 25), h), bh = h * g.num(0.95, 1), name = text(kind === "금액" ? g.int(3, 9) : g.int(0, 2))
  const b = mid(name, 50 + a.w + gap, 300 + g.num(-0.3, 0.3) * h, bh * (kind === "이름표" ? g.num(3, 6.9) : g.num(7.1, 25)), bh)
  const between = gap > h * 3 && g.chance(0.5) ? [mid("6", b.x - gap / 2, 300, h * 0.8, h * g.num(1, 1.3))] : []
  const lines = groupOcrLines([a, b, ...between]), apart = kind === "글줄" && gap > 5 * h
  assert.deepEqual([lines.length, lines.some(l => l.includes(0) && l.includes(1))], apart ? [2, false] : [1, true], `${kind} ${gap / h} ${between.length}`)
}) // 1c6e60c6 c43066bf

// 넷부터는 지금 코드도 둘씩 갈린다(뒤에 다시 넣어 보는 것은 홀로 남은 상자뿐이다)
prop("나란한 긴 이름표 셋은 어느 것을 먼저 만나도 한 줄이다", 100, g => {
  const h = g.num(16, 24)
  let x = 50
  const legend = g.times(3, () => {
    const w = h * g.num(8, 20), it = mid(g.word(8), x, 300 + g.num(-0.05, 0.05) * h, w, h)
    x += w + h * g.num(0.5, 4)
    return it
  })
  assert.equal(groupOcrLines(g.shuffle(legend)).length, 1)
}) // c43066bf

// ── 괘선 칸과 표

/** 래스터 좌표(위가 0)의 괘선을 정사각 쪽의 PDF 선으로 */
const hline = (y: number, x1: number, x2: number) => ({ x1, y1: SIDE - y, x2, y2: SIDE - y, lineWidth: 0.7 })
const vline = (x: number, top: number, bottom: number) => ({ x1: x, y1: SIDE - bottom, x2: x, y2: SIDE - top, lineWidth: 0.7 })
/** start 부터 차례로 벌어지는 자리들 */
const steps = (start: number, sizes: number[]) => sizes.reduce((at, size) => [...at, at.at(-1)! + size], [start])

prop("괘선 칸의 글은 제 칸에 들고, 칸 상자는 괘선 자리이며 아래로 합친 칸은 덮은 행을 다 싼다", 60, g => {
  const rows = g.int(2, 5), cols = g.int(3, 5), xs = steps(50, g.times(cols, () => g.int(150, 200))), ys = steps(100, g.times(rows, () => g.int(24, 50)))
  // 첫 열에서 joined 행이 아래 행까지 덮는다 (NaN 이면 없다)
  const joined = rows > 2 && g.chance(0.6) ? g.int(1, rows - 2) : NaN, hidden = (r: number, c: number) => !c && r === joined + 1
  const want = g.times(rows, r => g.times(cols, c => hidden(r, c) ? "" : g.word(g.int(2, 5))))
  const items = want.flatMap((row, r) => row.flatMap((text, c) => text ? [box(text, xs[c] + 8, ys[r] + 5, text.length * 14, 14)] : []))
  const horizontals = ys.map((y, i) => hline(y, xs[+(i === joined + 1)], xs[cols])), verticals = xs.map(x => vline(x, ys[0], ys[rows]))
  const tables = read(g.shuffle(items), { horizontals, verticals }).filter(b => b.type === "table").map(b => b.table!)
  assert.deepEqual(tables.map(t => t.cells.map(row => row.map(cell => cell.text))), [want])
  tables[0].cells.forEach((row, r) => row.forEach((cell, c) => {
    if (hidden(r, c)) return
    const span = !c && r === joined ? 2 : 1, bottom = ys[r + span]
    assert.deepEqual([cell.rowSpan, cell.bbox], [span, { page: 1, x: xs[c], y: SIDE - bottom, width: xs[c + 1] - xs[c], height: bottom - ys[r] }])
  }))
})

prop("글자 획이 이은 짧은 세로선은 글 안쪽에 있으면 표의 열을 늘리지 않는다", 20, g => {
  const h = g.int(12, 14), rowH = 2 * h + g.int(4, 7), xs = steps(30, [100, 100, 100]), ys = steps(60, g.times(g.int(3, 6), () => rowH))
  const horizontals = ys.map(y => hline(y, xs[0], xs[3])), verticals = xs.map(x => vline(x, ys[0], ys.at(-1)!))
  // 칸마다 글 두 줄이 붙어 앉고, 획은 글 안쪽에서 두 줄에 걸친다
  const upper = ys.slice(0, -1).flatMap(y => xs.slice(0, 3).map(x => box(g.word(8), x + 7, y + 1, 80, h)))
  const lower = upper.map(it => box(g.word(8), it.x, it.y + h + 0.4, 80, h))
  const strokes = g.times(g.int(1, 4), () => {
    const { x, y } = g.pick(upper)
    return vline(x + g.num(7, 66), y + 0.4, y + 0.4 + g.num(20, h * 1.85))
  })
  const blocks = read([...upper, ...lower], { horizontals, verticals: [...verticals, ...strokes] })
  assert.deepEqual(blocks.map(b => b.table?.cols), [3])
}) // 1f19c3f0

prop("쪽 테두리 가까이에 표가 붙어 있어도 표 밖 본문은 어느 칸에도 들지 않고 표 글은 칸에 남는다", 15, g => {
  const edge = [g.int(40, 60), SIDE - g.int(40, 60)], near = g.num(6, 14), items: OcrItem[] = []
  const horizontals = edge.map(y => hline(y, edge[0], edge[1])), verticals = edge.map(x => vline(x, edge[0], edge[1])), want: string[] = []
  const table = (top: number, left: number, right: number, rows: number, cols: number) => {
    const xs = steps(left, g.times(cols, () => (right - left) / cols)), ys = steps(top, g.times(rows, () => g.int(26, 40)))
    horizontals.push(...ys.map(y => hline(y, left, right)))
    verticals.push(...xs.map(x => vline(x, top, ys[rows])))
    for (const y of ys.slice(0, rows)) for (const x of xs.slice(0, cols)) {
      want.push(g.word(4))
      items.push(box(want.at(-1)!, x + 8, y + 8, 50, 10))
    }
    return ys[rows]
  }
  // 위 표는 윗변이, 아래 표는 오른변이 테두리에 붙는다
  const from = table(edge[0] + near, edge[0] + 20, edge[1] - 20, g.int(3, 8), 2), to = SIDE - 500
  table(to, edge[0] + 20, edge[1] - near, g.int(2, 3), 3)
  for (let y = from + 40; y < to - 40; y += 24) items.push(box(`본문 ${g.word(6)} 의견을 제출하여 주시기 바랍니다`, edge[0] + 30, y, 300, 10))
  assert.deepEqual(cells(read(items, { horizontals, verticals })).map(cell => cell.text).filter(Boolean).sort(), want.sort())
}) // dfd5f2ac

prop("영수증 품목은 이름 줄과 바코드·단가·금액 줄이 서로 섞이지 않고, 기울어 어긋난 세 칸은 한 행에 놓인다", 40, g => {
  const n = g.int(2, 6), y = (i: number) => 60 + i * 44 + g.num(-4, 4), tall = () => g.num(33, 40)
  const rows = g.times(n, i => ({
    name: `00${i + 1} ${g.word(g.int(6, 10))}`, code: `*8809${g.int(1e8, 9e8)}`,
    price: `${g.int(1, 9)},${g.int(100, 999)}  ${g.int(1, 99)}`, sum: `${g.int(10, 99)},${g.int(100, 999)}`,
  }))
  const items = [box("상품코드", 20, y(-1), 193, tall()), box("단 가수량", 360, y(-1), 193, tall()), box("금액", 626, y(-1), 102, tall())]
  rows.forEach((row, i) => {
    items.push(box(row.name, 16, y(i * 2), row.name.length * 40, g.num(38, 50)))
    items.push(box(row.code, 17, y(i * 2 + 1), 247, tall()))
    items.push(box(row.price, 372, y(i * 2 + 1), 157, tall()))
    items.push(box(row.sum, 620, y(i * 2 + 1), 107, tall()))
  })
  const got = ocrItemsToBlocks(g.shuffle(items), 1, 398, 619, 2).flatMap(b => b.table?.cells ?? []).map(row => bare(row.map(cell => cell.text).join("")))
  for (const row of rows) assert.deepEqual(got.filter(text => text.includes(row.code)), [bare(row.code + row.price + row.sum)], JSON.stringify(got))
}) // 624007d0

// ── 단과 읽는 순서

prop("두 단 글은 줄 높이가 맞든 엇갈리든 왼쪽 단을 다 읽은 뒤 오른쪽 단을 읽고, 표가 되지 않는다", 30, g => {
  const h = g.int(12, 18), pitch = h * g.num(1.6, 2.2), shift = g.pick([0, 0.5]) * pitch, w = h * g.int(18, 25), gap = h * g.num(5.6, 12)
  const column = (x: number, top: number) => {
    const n = g.int(14, 24), y = (i: number) => top + i * pitch + g.num(-0.1, 0.1) * h
    const lines = g.times(n, i => box(g.word(g.int(20, 24)), x, y(i), w * (g.chance(0.2) ? g.num(0.5, 1) : 1), h))
    // 단 끝에 이름과 쪽 번호를 벌려 쓴 줄이 올 때도 있다
    return g.chance(0.5) ? lines : [...lines, box(g.word(6), x, y(n), h * 6, h), box(String(g.int(10, 99)), x + w - h, y(n), h, h)]
  }
  const left = column(60, 100), right = column(60 + w + gap, 100 + shift)
  const blocks = read(g.shuffle([...left, ...right]), { horizontals: [], verticals: [] })
  assert.equal(bare(blocks.map(b => b.text ?? "표").join("")), [...left, ...right].map(it => it.text).join(""))
})

prop("한 단이 일찍 끝나고 틈 아래로 다른 단만 이어져도 왼쪽 단 전체를 오른쪽 단보다 먼저 읽는다", 100, g => {
  const long = g.int(10, 16), short = g.int(3, long - 5), below = g.int(4, 8), longLeft = g.chance(0.5), gap = g.num(30, 60), far = g.int(330, 380)
  const style = { h: 10, fontSize: 10, fontName: "ocr", isHidden: false }
  const column = (x: number, count: number): NormItem[] =>
    g.times(count, i => ({ text: g.word(24), x, y: 760 - i * 14 - (i < long ? 0 : gap), w: g.num(210, 240), ...style }))
  const want = [...column(60, longLeft ? long + below : short), ...column(far, longLeft ? short : long + below)]
  assert.deepEqual(xyCutOrder(g.shuffle(want), 20).flat().map(it => it.x), want.map(it => it.x), `긴 단 ${long}+${below} 짧은 단 ${short}`)
}) // 3e6f6e6d

prop("줄이 엇갈린 두 단에 같은 높이의 한 글자 잡음 짝이 아무리 많아도 단 사이를 찾아 단마다 읽고, 짝이 글이면 두 단이 아니다", 60, g => {
  // 줄 간격이 더 좁으면 잡음이 옆 단 글줄과 한 줄로 묶인다
  const count = g.int(12, 20), pitch = g.int(26, 44), w = g.int(220, 260), noise = g.chance(0.7), far = 60 + w + g.int(30, 120)
  const lines = [60, far].flatMap((x, side) => g.times(count, i => box(g.word(g.int(8, 12)), x, 100 + (i + side / 2) * pitch, w, 12)))
  const pairs = g.times(count * 2, i => [g.int(90, 110), far + g.int(60, 100)].map(x => box("0", x, 100 + (i + 0.5) * pitch / 2, g.int(8, 12), 10))).flat()
  const items = g.shuffle([...lines, ...pairs])
  const gutter = detectColumnGutter(items.map(({ text, x, y, w, h }) => ({ x, y: SIDE - y - h, w, h, ocrGlyph: noise && text === "0" })))
  if (!noise) return assert.equal(gutter, null)
  assert.ok(gutter !== null && gutter >= 60 + w && gutter <= far, `${gutter}`)
  const text = read(items, { horizontals: [], verticals: [] }).map(b => b.text ?? "표").join("")
  assert.equal(text.replace(/[\s0]/g, ""), lines.map(it => it.text).join(""))
}) // 12ea04fa

// ── 제목

const para = (text: string, fontSize: number, y: number, height = fontSize, x = 70, width = 300): IRBlock =>
  ({ type: "paragraph", text, pageNumber: 1, style: { fontSize }, bbox: { page: 1, x, y, width, height } })
/** 크기 size 인 본문 두 문단 위에 놓은 문단 가운데 제목이 된 것 — "수준 글" */
const headings = (size: number, ...blocks: IRBlock[]) => {
  const page = [...blocks, ...[100, 300].map(y => para("본문은 여러 줄에 걸쳐 길게 이어지는 글이다 ".repeat(3), size, y, size * 8))]
  markOcrHeadings(page)
  return page.filter(b => b.type === "heading").map(b => `${b.level} ${b.text}`)
}
/** 문장 끝 "다" 로 끝나지 않는 이름 */
const noun = (g: Gen, size: number) => g.word(size - 1) + "값"

prop("본문의 1.3배부터 한 줄 40자, 1.5배부터 두 줄 60자까지의 명사구가 제목이고 문장·숫자·수식·글 조각은 커도 문단이다", 300, g => {
  const [ratio, length, lines, level] = g.pick([[g.num(0.7, 1.28), 0, 0, 0], [g.num(1.32, 1.48), 40, 1, 2], [g.num(1.52, 2.5), 60, 2, 1]])
  const size = g.num(9, 30), high = g.pick([1, 1, 2, 4])
  const name = noun(g, g.int(2, 35)) + (g.chance(0.2) ? " " + noun(g, 25) : ""), number = `${g.int(1, 99)},${g.int(100, 999)}`
  const flawed = [name + "이다", name + "다.", name + "?", number, number + "%", "1f(x)=" + name, g.pick([...",.;:)]}"]) + " " + name, "can be " + name]
  const text = g.chance(0.6) ? name : g.pick(flawed)
  const fits = text === name && text.length <= length && high <= lines
  assert.deepEqual(headings(size, para(text, size * ratio, 700, size * ratio * high * 1.3)), fits ? [`${level} ${text}`] : [], `${ratio}배 ${high}줄`)
}) // 733c1794 82cc4e7d 3cc42345

prop("번호 붙은 장·절 한 줄은 본문만 한 크기여도 제목이다. 번호에 조사가 바로 붙었거나 문장·긴 글·여러 줄이면 문단이다", 300, g => {
  const size = g.num(9, 30), unit = g.pick([..."장절편부"]), space = g.pick(["", " ", "  "]), particle = g.chance(0.4)
  const flaw = g.pick(["", "", "", "문장", "긴 글", "여러 줄", "작은 글"])
  const first = g.pick([...(particle ? "에의은는을를이가와과로도만" : "미총분실")]), end = flaw === "문장" ? g.pick(["이다", "다.", "음.", "가?"]) : ""
  const text = `제${g.pick(["", " "])}${g.int(1, 30)}${unit}${space}${first}${noun(g, flaw === "긴 글" ? 28 : g.int(1, 12))}${end}`
  const ratio = flaw === "작은 글" ? g.num(0.7, 0.95) : g.num(1, 1.29), want = flaw || particle && !space ? [] : [`${unit === "절" ? 2 : 1} ${text}`]
  assert.deepEqual(headings(size, para(text, size * ratio, 700, size * (flaw === "여러 줄" ? 2.4 : 1))), want)
}) // 5344d83f 489b26e9 7e512200

prop("두 낱말·12자 이상인 영문 대문자 두 줄까지는 글자가 작게 재여도 제목이고, 소문자가 섞이거나 쉼표·마침표로 끝나면 문단이다", 200, g => {
  const size = g.num(12, 40), flaw = g.pick(["", "", "", "짧은 글", "한 낱말", "소문자", "부호", "여러 줄", "긴 글"]), high = size * g.num(0.5, 1.25)
  const upper = (n: number) => g.times(n, () => g.pick("ABCDEFGHIJKLMNOPQRSTUVWXYZ")).join("")
  const sizes = flaw === "짧은 글" ? [5, 6] : flaw === "한 낱말" ? [15] : g.times(flaw === "긴 글" ? 9 : g.int(2, 4), () => g.int(6, 9))
  const list = sizes.map(upper), end = flaw === "소문자" ? "s" : flaw === "부호" ? g.pick([",", "."]) : g.pick(["", "!"])
  // 글자 말고도 따옴표·숫자·부호가 든 낱말이 앞이나 뒤에 낀다
  const extra = g.pick(["DOESN’T", "DON'T", "R&D", "2024", "E-MAIL"])
  if (flaw !== "짧은 글" && flaw !== "한 낱말") list.splice(g.pick([0, list.length]), 0, extra)
  const text = list.join(g.pick([" ", ", ", ": "])) + end
  assert.deepEqual(headings(size, para(text, high, 700, high * (flaw === "여러 줄" ? 4 : g.pick([1, 2.4])))), flaw ? [] : [`2 ${text}`])
}) // 58194a17

prop("위아래로 붙어 겹치는 비슷한 크기의 제목과 장 번호 아래 제목은 합집합 상자를 단 하나가 되고, 나란하거나 크기가 다르면 따로다", 300, g => {
  const marker = g.chance(0.4), ratio = g.pick([1, 1.25, 1.4, 2]), high = 20 * ratio, gap = high * g.pick([0, 0.6, 1.15, 1.3, 2.8, 3.2])
  const place = g.pick(["아래", "아래", "비켜 아래", "옆"])
  const a = para(marker ? g.pick(["제4장", "제 2 편", "CHAPTER 3", "Part 2"]) : noun(g, 6), 20, 600, 20, 100, 200)
  // 같은 높이에 나란한 상자는 가로로 겹칠 때도 있다
  const x = place === "아래" || place === "옆" && g.chance(0.5) ? g.num(10, 290) : 320
  const b = para(noun(g, 8), high, place === "옆" ? 600 : 600 - gap - high, high, x, g.num(100, 300))
  const joined = place === "아래" && gap <= high * (marker ? 3 : 1.2) && (marker || ratio <= 1.3), left = Math.min(100, b.bbox!.x)
  const right = Math.max(300, b.bbox!.x + b.bbox!.width)
  const want = joined ? [`1 ${a.text} ${b.text}`] : [`1 ${a.text}`, `1 ${b.text}`]
  const union = joined ? { page: 1, x: left, y: b.bbox!.y, width: right - left, height: 620 - b.bbox!.y } : a.bbox
  assert.deepEqual([headings(12, a, b), a.bbox], [want, union], `${ratio}배 ${gap / high} ${place}`)
}) // 82cc4e7d

// ── 글과 그림

const PIECES: Record<string, string> = {
  "$7": "\\$7", "$120": "\\$120", "<sub>": "\\<sub>", "</sup>": "\\</sup>", "<u>": "\\<u>", "Price": "Price", "금액": "금액",
}
prop("OCR 글의 $ 와 태그 글자는 마크다운에서 글자로 남고, 수식 상자의 $…$ 는 그대로 나온다", 50, g => {
  const text = g.times(g.int(1, 5), () => g.pick(Object.keys(PIECES))), want = [text.map(piece => PIECES[piece]).join(" ")]
  const formula = g.chance(0.5) ? [{ ...box("$x^{2}$", 100, 300, 200, 40), math: true as const }] : []
  want.push(...formula.map(f => f.text))
  assert.equal(blocksToMarkdown(read([box(text.join(" "), 100, 100, 600, 40), ...formula])).trim(), want.join("\n\n"))
}) // 05352ee5

prop("숫자·별표 무리 셋 이상을 이은 밑줄은 별표가 하나라도 있으면 붙임표가 되고, 별표가 없거나 낱말 속이면 그대로다", 60, g => {
  const groups = g.times(g.int(2, 4), () => String(g.int(1000, 9999))), masked = g.chance(0.6), inWord = g.chance(0.3)
  if (masked) for (const i of g.shuffle(groups.keys()).slice(0, g.int(1, 2))) groups[i] = g.pick(["****", "13**"])
  const text = (inWord ? "a" : g.pick(["", "카드번호:"])) + groups.reduce((left, right) => left + (inWord ? "_" : g.pick("_-")) + right)
  assert.equal(maskedNumberDashes(text), masked && !inWord && groups.length > 2 ? text.replace(/_/g, "-") : text)
})

prop("밝기 폭이 16 이상 120 미만인 옅은 그림은 순서와 알파를 지킨 채 0~255 로 펴지고, 다른 그림은 한 바이트도 바뀌지 않는다", 60, g => {
  const light = g.int(200, 255), range = g.pick([g.int(0, 15), 16, g.int(17, 118), 119, 120, g.int(121, 200)]), share = g.num(0.05, 0.5)
  const gray = [light - range, light, ...g.times(g.int(300, 1500), () => light - (g.chance(share) ? range : g.int(0, 1) * g.int(0, range)))]
  const alpha = g.int(100, 255), rgba = Uint8Array.from(gray.flatMap(v => [v, v, v, alpha])), before = rgba.slice()
  stretchFaintCrop(rgba)
  if (range < 16 || range >= 120) return assert.deepEqual(rgba, before)
  const worst = Math.max(...gray.flatMap((v, i) => [0, 1, 2].map(k => Math.abs(rgba[i * 4 + k] - (v - light + range) * 255 / range))))
  assert.ok(worst < 0.501 && rgba.every((v, i) => i % 4 < 3 || v === alpha), `${light} ${range} ${worst}`)
}) // b32030fe

// ── 쪽 그리기와 고르기

type Page = Parameters<typeof ocrOnePage>[0]
type Recognizer = Parameters<typeof recognizeOcrPage>[0]
/** pt 크기만 있고 청한 배율대로 raster 가 그려 주는 쪽 */
const fakePage = (w: number, h: number, raster: (scale: number) => Paper) => ({
  getOriginalSize: () => ({ originalWidth: w, originalHeight: h }),
  render: async ({ scale = 1 } = {}) => { const p = raster(scale); return { data: p.rgba, width: p.w, height: p.h } },
}) as unknown as Page
/** 받은 래스터마다 read 가 정한 상자를 내는 인식기 */
const reader = (read: (rgba: Uint8Array) => OcrItem[] = () => []) => ({ recognizePage: async (rgba: Uint8Array) => read(rgba) }) as unknown as Recognizer
/** 손글씨 모델로 다시 읽지 않는 설정 — 모델 캐시가 있든 없든 같은 답이 나오게 */
const PRINTED = builtinOcrConfig({ ocrRec: "printed" })
const swatch = (g: Gen) => g.pick([[255, 0, 0], [0, 0, 255], [0, 255, 0], [255, 255, 0], [0, 255, 255]])
/** 쪽마다 왼쪽 절반과 오른쪽 절반을 다른 색으로 칠한 PDF */
const colorPdf = (pages: Array<{ w: number; h: number; colors: number[][] }>): ArrayBuffer => new TextEncoder().encode(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${3 + i * 2} 0 R`).join(" ")}]>>endobj
${pages.map(({ w, h, colors }, i) => {
  const draw = colors.map((c, k) => `${c.map(v => v / 255).join(" ")} rg ${k * w / 2} 0 ${w / 2} ${h} re f`).join(" ")
  return `${3 + i * 2} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]/Contents ${4 + i * 2} 0 R>>endobj
${4 + i * 2} 0 obj<</Length ${draw.length}>>stream\n${draw}\nendstream endobj`
}).join("\n")}
trailer<</Root 1 0 R>>`).buffer as ArrayBuffer
/** 부호화한 쪽 그림의 크기와 왼쪽·오른쪽 가운데 색 */
const look = async (image: Uint8Array) => {
  const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const color = (x: number) => { const at = ((info.height >> 1) * info.width + Math.floor(info.width * x)) * 3; return [...data.subarray(at, at + 3)] }
  return { w: info.width, h: info.height, colors: [color(0.25), color(0.75)] }
}

prop("문서 안의 대상 쪽만 한 번씩 열고, 못 읽은 쪽은 그 번호의 OCR_FAILED 로 남으며 다른 쪽 글은 그대로다", 12, async g => {
  const fate = g.times(g.int(2, 5), () => g.pick(["글", "글", "빈 글", "오류"])), targets = new Set(g.times(g.int(1, 5), () => g.int(1, 8)))
  const inside = [...targets].filter(p => p <= fate.length).sort()
  const opened: number[] = [], warnings: ParseWarning[] = [], getPage = PDFiumDocument.prototype.getPage, progress: number[] = []
  PDFiumDocument.prototype.getPage = function (index) { opened.push(index + 1); return getPage.call(this, index) }
  try {
    const got = await runPdfOcr(colorPdf(fate.map(() => ({ w: 40, h: 40, colors: [] }))), targets, async (_, p) => {
      if (fate[p - 1] === "오류") throw new Error("읽지 못함")
      return fate[p - 1] === "글" ? ` ${p}쪽 $5 ` : " "
    }, warnings, done => progress.push(done))
    assert.deepEqual(opened, inside)
    assert.deepEqual(progress, inside.map((_, i) => i + 1))
    assert.deepEqual(warnings.map(w => [w.page, w.code]), inside.filter(p => fate[p - 1] !== "글").map(p => [p, "OCR_FAILED"]))
    const text = [...got].flatMap(([p, blocks]) => blocks.map(b => [p, b.pageNumber, b.text]))
    assert.deepEqual(text, inside.filter(p => fate[p - 1] === "글").map(p => [p, p, `${p}쪽 \\$5`]))
  } finally { PDFiumDocument.prototype.getPage = getPage }
}) // 11b443ad 36be3d31 05352ee5

prop("쪽 그림은 프로바이더가 읽은 쪽이든 그리기만 한 쪽이든 세 배 크기와 원래 색으로 상한까지 실리고, 프로바이더도 같은 그림을 받는다", 10, async g => {
  const pages = g.times(g.int(1, 4), () => ({ w: g.int(20, 60) * 2, h: g.int(40, 120), colors: [swatch(g), swatch(g)] }))
  const looks = pages.map(({ w, h, colors }) => ({ w: w * 3, h: h * 3, colors }))
  const numbers = pages.map((_, i) => i + 1), read = numbers.filter(() => g.chance(0.5)), room = g.int(1, 5)
  const sink = new PageImageSink(g.pick(["png", "webp"] as const), undefined, room * 1e6), warnings: ParseWarning[] = [], pdf = colorPdf(pages)
  const provider = async (png: Uint8Array, p: number) => { assert.deepEqual(await look(png), looks[p - 1]); return "글" }
  await runPdfOcr(pdf, new Set(read), provider, warnings, undefined, true, undefined, undefined, undefined, undefined, sink)
  assert.deepEqual(numbers.filter(p => sink.has(p)), read)
  await renderPdfPageImages(pdf, [0, ...numbers, 99].filter(p => !sink.has(p)), sink, warnings)
  // 상한은 OCR 이 읽은 쪽부터 채우고, 넘친 쪽은 한 번씩만 센다
  const images = sink.finish(warnings), kept = [...read, ...numbers.filter(p => !read.includes(p))].slice(0, room).sort()
  const over = numbers.length - kept.length
  assert.deepEqual([images.map(i => i.pageNumber), await Promise.all(images.map(i => look(i.data)))], [kept, kept.map(p => looks[p - 1])])
  assert.deepEqual(warnings.map(w => w.message.slice(0, 15)), over ? [`pageImages ${over}페이지`] : [])
}) // 5c888f4e

prop("내장 OCR 은 쪽을 다 읽든 그림 영역만 읽든 읽은 그림을 원래 색으로 돌려준다", 10, async g => {
  const colors = [swatch(g), swatch(g)], regions = g.pick([undefined, [{ x1: 5, y1: 5, x2: 30, y2: 30 }]]), sink = new PageImageSink("png")
  const page = fakePage(60, 40, scale => {
    const paper = new Paper(60 * scale, 40 * scale)
    for (let i = 0; i < paper.w * paper.h; i++) paper.rgba.set(colors[+(i % paper.w >= paper.w / 2)], i * 4)
    return paper
  })
  const { raster } = await ocrOnePage(page, 1, "builtin", reader(), [], false, undefined, regions, PRINTED, true)
  await sink.add(1, raster!)
  assert.deepEqual(await look(sink.finish([])[0].data), { w: 180, h: 120, colors })
}) // 5c888f4e

prop("쪽을 그리는 화소는 늘 상한 안이고, 그 때문에 세 배보다 줄인 쪽만 PARTIAL_PARSE 로 알린다", 40, async g => {
  const w = g.num(300, 9000), h = g.num(300, 9000), regions = g.chance(0.5) ? [{ x1: 0, y1: 0, x2: 100, y2: 100 }] : undefined
  const warnings: ParseWarning[] = []
  let asked = 0
  const page = fakePage(w, h, scale => { asked = scale; return new Paper(32, 32) }), most = Math.sqrt(MAX_OCR_PIXELS / (w * h))
  await ocrOnePage(page, 1, "builtin", reader(), warnings, false, regions ? undefined : { fnArray: [], argsArray: [] }, regions, PRINTED)
  // 그림 영역만 읽는 쪽은 상한이 허락하면 두 배로 더 크게 그린다
  const plain = Math.min(3, most)
  assert.ok(Math.abs(asked - (regions && plain * 2 <= most ? plain * 2 : plain)) < 1e-9, `${asked} ${most}`)
  assert.deepEqual(warnings.map(x => x.code), most < 3 ? ["PARTIAL_PARSE"] : [])
}) // 36be3d31

prop("프로바이더에는 그림 영역 자리만 잘라 넘기고, 읽은 글은 그 영역 상자를 단 문단이 된다", 20, async g => {
  const regions = g.times(g.int(1, 3), i => {
    const x1 = g.int(10, 90), y1 = 20 + i * 90
    return { x1, y1, x2: x1 + g.pick([4, g.int(20, 100)]), y2: y1 + g.int(20, 70) }
  })
  const page = fakePage(200, 300, scale => {
    const paper = new Paper(200 * scale, 300 * scale)
    regions.forEach((r, i) => paper.rect(r.x1 * scale, (300 - r.y2) * scale, (r.x2 - r.x1) * scale, (r.y2 - r.y1) * scale, 50 + i * 60))
    return paper
  })
  const warnings: ParseWarning[] = [], seen: unknown[] = []
  const wide = regions.flatMap((r, i) => r.x2 - r.x1 > 4 ? [{ r, i, text: g.pick(["그림 글", "그림 글", " "]) }] : [])
  const { blocks } = await ocrOnePage(page, 7, async png => {
    const { w, h, colors } = await look(png)
    seen.push([w, h, colors[0][0], colors[1][0]])
    return wide[seen.length - 1].text
  }, null, warnings, true, undefined, regions)
  assert.deepEqual(seen, wide.map(({ r, i }) => [(r.x2 - r.x1) * 3, (r.y2 - r.y1) * 3, 50 + i * 60, 50 + i * 60]))
  const want = wide.filter(({ text }) => text.trim()).map(({ r, text }) => {
    const bbox = { page: 7, x: r.x1, y: r.y1, width: r.x2 - r.x1, height: r.y2 - r.y1 }
    return { type: "paragraph", text, pageNumber: 7, bbox }
  })
  assert.deepEqual(blocks, want)
  assert.deepEqual(warnings.map(x => [x.page, x.code]), want.length ? [] : [[7, "OCR_FAILED"]])
}) // dff66127

/** 글줄이 가득한 420×600 래스터를 deg 만큼 기울인 쪽. 여섯 배로 청하면 화소를 두 배로 늘려 준다 */
const tiltedPage = (deg: number) => {
  const paper = new Paper(420, 600), twice = new Paper(840, 1200)
  for (let y = 50; y < 550; y += 30) for (let x = 50; x < 370; x += 14) paper.rect(x, y, 11, 14)
  paper.rgba.set(rotateRgba(paper.rgba, 420, 600, deg))
  const from = new Uint32Array(paper.rgba.buffer), to = new Uint32Array(twice.rgba.buffer)
  for (let i = 0; i < to.length; i++) to[i] = from[(Math.floor(i / 840) >> 1) * 420 + (i % 840 >> 1)]
  return { rgba: paper.rgba, page: fakePage(140, 200, scale => scale > 3 ? twice : paper) }
}

prop("그림 영역만 읽는 쪽은 기울었어도 원본 래스터를 그대로 읽어 영역마다 더 또렷한 쪽 글을 원본 자리에 싣고, 쪽을 다 읽으면 기울기를 편다", 3, async g => {
  const { rgba, page } = tiltedPage(g.pick([-1, 1]) * g.num(1.5, 3)), tops = g.pick([[90], [300, 90], [60, 240, 420]])
  const whole = tops.map(() => g.num(0.5, 0.8)), close = tops.map(() => g.chance(0.5) ? g.num(0.81, 1) : g.num(0.3, 0.49))
  // 먼저 쪽 전체를, 그다음 영역마다 두 배 그림을 읽는다
  const seen: Uint8Array[] = [], engine = reader(rgba => {
    const k = seen.push(rgba.slice()) - 2
    return k < 0 ? tops.map((y, i) => box(`쪽${i}`, 90, y + 30, 60, 12, whole[i])) : [box(`영역${k}`, 60, 60, 60, 12, close[k])]
  })
  const regions = tops.map(y => ({ x1: 20, x2: 80, y1: 160 - y / 3, y2: 200 - y / 3 })), config = { ...PRINTED, lines: "kept" as const }
  const part = await ocrOnePage(page, 1, "builtin", engine, [], false, undefined, regions, config, true)
  assert.deepEqual([part.raster?.transformed, part.lines?.regionsOnly, part.lines?.deskewAngle, seen.length], [false, true, 0, tops.length + 1])
  assert.ok(Buffer.from(seen[0]).equals(rgba))
  // 두 배로 다시 읽은 상자(60, 60)는 영역 왼쪽 위에서 절반 자리다
  const want = tops.map((y, i) => {
    const near = close[i] > whole[i]
    return { text: `${near ? "영역" : "쪽"}${i}`, box: { x: 90, y: y + 30, w: near ? 30 : 60, h: near ? 6 : 12 } }
  })
  assert.deepEqual(part.lines!.lines.map(l => ({ text: l.text, box: l.box })), [...want].sort((a, b) => a.box.y - b.box.y))
  assert.deepEqual(part.blocks.map(b => b.text), want.map(l => l.text))
  const full = await ocrOnePage(page, 1, "builtin", reader(), [], false, undefined, undefined, config, true)
  assert.deepEqual([full.raster?.transformed, Math.abs(full.lines!.deskewAngle) > 1], [true, true])
}) // 38b4d424

prop("그림 영역을 다시 읽을 때 가로가 높이의 6배 이상인 옅은 띠만 0~255 로 펴고, 그보다 높은 그림은 원래 밝기로 읽는다", 6, async g => {
  const light = g.int(200, 255), dark = light - g.int(20, 110), seen: number[][] = []
  const regions = g.times(3, i => {
    const h = g.int(4, 12), y1 = 10 + i * 30
    return { x1: 5, y1, x2: 5 + h * 6 + g.pick([-1, 0, 20]), y2: y1 + h }
  })
  // 영역마다 왼쪽 절반이 짙다
  const page = fakePage(110, 100, scale => {
    const paper = new Paper(110 * scale, 100 * scale, light)
    for (const r of regions) paper.rect(r.x1 * scale, (100 - r.y2) * scale, (r.x2 - r.x1) * scale / 2, (r.y2 - r.y1) * scale, dark)
    return paper
  })
  const engine = reader(rgba => {
    seen.push([...new Set(rgba.filter((_, i) => i % 4 < 3))].sort((a, b) => a - b))
    return []
  })
  await ocrOnePage(page, 1, "builtin", engine, [], false, undefined, regions, PRINTED)
  assert.deepEqual(seen.slice(1), regions.map(r => r.x2 - r.x1 >= (r.y2 - r.y1) * 6 ? [0, 255] : [dark, light]))
}) // b32030fe

prop("그림 영역만 읽는 쪽은 멀고 반쯤 어긋난 칸을 따로 읽고, 줄 기준선을 맞춰도 어느 상자도 원래 위 끝보다 올리지 않는다", 10, async g => {
  // 이 크기부터는 두 배 그림이 화소 상한을 넘어 영역을 다시 읽지 않는다
  const side = 900, h = g.num(20, 34), off = g.pick([-1, 1]) * h * g.num(0.37, 0.48)
  const pair = [mid("범례", 50, 300, h * 3, h), mid("300", 50 + h * (3 + g.num(8.5, 14)), 300 + off, h * 2, h)]
  const row = g.times(g.int(3, 5), i => box(g.word(2), 50 + i * 170, 600, 50, h)), tall = g.pick(row)
  tall.y -= 2
  tall.h = h * g.num(1.4, 1.9)
  const items = g.shuffle([...pair, ...row]), page = fakePage(side, side, () => new Paper(side, side)), region = { x1: 0, y1: 0, x2: side, y2: side }
  const { blocks } = await ocrOnePage(page, 1, "builtin", reader(() => items), [], false, undefined, [region], PRINTED)
  assert.deepEqual(blocks.slice(0, 2).map(b => b.text).sort(), ["300", "범례"])
  for (const { text, bbox } of blocks.slice(2)) assert.ok(bbox!.y + bbox!.height <= side - tall.y + 1, `${text} ${bbox!.y + bbox!.height}`)
}) // 9ef946bd

prop("검출 상자가 이웃 칸을 함께 덮어도 진한 칸 경계에서 갈려 칸마다 제 글이 된다", 4, async g => {
  const xs = steps(60, g.times(g.int(2, 3), () => g.int(120, 180))), ys = steps(60, g.times(g.int(2, 4), () => g.int(50, 80))), right = xs.at(-1)!
  const paper = new Paper(660, 600)
  for (const y of ys) paper.rect(xs[0], y - 1, right - xs[0] + 1, 3)
  for (const x of xs) paper.rect(x - 1, ys[0], 3, ys.at(-1)! - ys[0])
  for (const y of ys.slice(1)) for (let x = xs[0] + 14; x < right - 14; x += 10) {
    if (xs.every(at => Math.abs(x + 2 - at) > 14)) paper.rect(x, y - 34, 5, 16)
  }
  const engine = Object.create(OcrEngine.prototype), want = ys.slice(1).map(() => xs.slice(1).map(() => g.word(4)))
  engine.detect = async () => ys.slice(1).map(y => ({ x: xs[0] + 12, y: y - 36, w: right - xs[0] - 24, h: 20 }))
  engine.recognizeJobs = async (_: unknown, __: unknown, jobs: Array<{ box: { x: number; y: number; w: number } }>) => jobs.map(({ box: b }) => {
    const text = want[ys.filter(y => y <= b.y).length - 1].filter((_, c) => Math.min(xs[c + 1], b.x + b.w) - Math.max(xs[c], b.x) > 20).join("")
    return { text, confidence: 0.95, steps: [...text].map((_, i) => i), stepPx: b.w / text.length }
  })
  const { blocks } = await ocrOnePage(fakePage(220, 200, () => paper), 1, "builtin", engine, [], true, undefined, undefined, PRINTED)
  assert.deepEqual(blocks.filter(b => b.table).map(b => b.table!.cells.map(row => row.map(cell => cell.text))), [want])
}) // b0c11775

// ── 다시 읽기와 줄 내보내기

/** 부를 때마다 다음 결과를 내는 인식기 — 확신도 conf 인 줄 lines 개, 버린 줄 dropped 개 */
const scripted = (reads: Array<{ lines: number; conf: number; dropped?: number }>, sides: number[] = []) => ({
  recognizePage: async (_: unknown, __: unknown, ___: unknown, stats: { droppedLowConf: number; detected?: number }, tuning: { detLongSide: number }) => {
    const { lines, conf, dropped = 0 } = reads[sides.push(tuning.detLongSide) - 1]
    Object.assign(stats, { droppedLowConf: dropped, detected: lines + dropped })
    return Array.from({ length: lines }, (_, i) => box(`줄${sides.length}`, 0, i * 20, 50, 10, conf))
  },
}) as unknown as Recognizer
const recognize = (engine: Recognizer, config: ReturnType<typeof builtinOcrConfig>, stats = { droppedLowConf: 0 }) =>
  recognizeOcrPage(engine, config, config.tuning, new Uint8Array(64), 4, 4, stats)

prop("버린 줄이 15개·15% 이상인 쪽만 4096 안에서 더 크게 한 번 다시 읽고, 버린 줄이 줄고 확신도가 오를 때만 그 결과를 쓴다", 200, async g => {
  const side = g.pick([g.int(32, 4095), 4096, g.int(2458, 4095)]), lines = g.int(1, 150), dropped = g.pick([g.int(0, 14), 15, g.int(16, 40)])
  const sides: number[] = [], stats = { droppedLowConf: 0 }
  const second = { lines: g.int(1, 150), conf: g.pick([0.5, 0.75, 0.875]), dropped: g.pick([0, dropped - 1, dropped, dropped + 5]) }
  const reads = [{ lines, conf: 0.75, dropped }, second]
  const items = await recognize(scripted(reads, sides), builtinOcrConfig({ ocrRec: "printed", ocrDetLongSide: side }), stats)
  const again = side < 4096 && dropped >= 15 && dropped / (lines + dropped) >= 0.15, better = again && second.dropped < dropped && second.conf > 0.75
  const want = reads[+better]
  assert.deepEqual([sides.length, items[0].text, items.length, stats.droppedLowConf], [again ? 2 : 1, better ? "줄2" : "줄1", want.lines, want.dropped])
  assert.equal(sides[0], side)
  if (again) assert.ok(sides[1] > side && sides[1] === Math.min(4096, Math.round(side * 5 / 3)), `${sides}`)
}) // 13c31707

prop("손글씨 모델은 글이 있는데 확신도가 낮은 쪽에서만 찾고, 받지 못하면 기본 결과를 그대로 쓴다", 40, async g => {
  const lines = g.pick([0, 0, 1, 20]), conf = g.pick([0.5, 0.89, 0.91]), config = builtinOcrConfig({ ocr: true })
  let asked = 0
  const fetchGate = { ensure: async () => { asked++; return false } } as unknown as typeof config.fetchGate
  assert.equal((await recognize(scripted([{ lines, conf }]), { ...config, fetchGate })).length, lines)
  assert.equal(asked, lines && conf < 0.9 ? 1 : 0)
}) // 39f6541d

prop("쪽 줄은 읽은 줄과 버린 줄을 위에서 아래로, 같은 높이면 왼쪽부터 싣고 버린 줄에만 표시를 단다", 30, g => {
  const items = g.times(g.int(0, 8), i => box(`글${i}`, i * 30, g.int(0, 2) * 20, 20, 10, g.num(0.3, 1))), dropped = items.filter(() => g.chance(0.3))
  const regionsOnly = g.chance(0.5)
  const lines = [...items].sort((a, b) => a.y - b.y).map(({ text, confidence, ...it }) =>
    ({ text, box: { x: it.x, y: it.y, w: it.w, h: it.h }, confidence, ...(dropped.some(d => d.text === text) && { dropped: true }) }))
  const got = pageLines(2, 300, 400, 3, 0.5, g.shuffle(items.filter(it => !dropped.includes(it))), g.shuffle(dropped), regionsOnly)
  assert.deepEqual(got, { pageNumber: 2, width: 300, height: 400, scale: 3, deskewAngle: 0.5, ...(regionsOnly && { regionsOnly }), lines })
})

prop("기울기를 편 래스터의 점은 deskewAngle 만큼 되돌리면 원래 자리다", 10, g => {
  const deg = g.pick([-1, 1]) * g.num(1, 4), w = 201, h = 121, x0 = g.int(20, 180), y0 = g.int(20, 100)
  const out = rotateRgba(new Paper(w, h).rect(x0 - 1, y0 - 1, 3, 3).rgba, w, h, deg)
  const ink = Array.from({ length: w * h }, (_, i) => ({ x: i % w - (w - 1) / 2, y: Math.floor(i / w) - (h - 1) / 2, v: 255 - out[i * 4] }))
  const sum = (of: (p: typeof ink[number]) => number) => ink.reduce((n, p) => n + of(p) * p.v, 0) / ink.reduce((n, p) => n + p.v, 0)
  const x = sum(p => p.x), y = sum(p => p.y), t = deg * Math.PI / 180
  const back = [x * Math.cos(t) - y * Math.sin(t) + (w - 1) / 2, x * Math.sin(t) + y * Math.cos(t) + (h - 1) / 2]
  assert.ok(Math.hypot(back[0] - x0, back[1] - y0) < 0.5, `${deg} ${x0},${y0}`)
})
