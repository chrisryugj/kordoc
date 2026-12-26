import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { dropRuledFragmentClipGrids } from "../src/pdf/table-grid.js"
import { OPS } from "../src/pdf/ops.js"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import type { LineSegment, TableGrid } from "../src/pdf/line-types.js"
import type { NormItem } from "../src/pdf/text-line.js"

const PAGE_W = 595, PAGE_H = 842

/** 6열 4행 선 표 안, 한 행의 넷째~여섯째 칸에만 클립이 걸린 꼴(여수 정원표 "합계" 행) */
function fixture() {
  const host: TableGrid = {
    colXs: [50, 100, 150, 200, 250, 300, 350], rowYs: [400, 370, 340, 310, 280],
    bbox: { x1: 50, y1: 280, x2: 350, y2: 400 }, vertexRadius: 1,
  }
  const xs = [200, 250, 300, 350], ys = [340, 310]
  const clip: TableGrid = {
    colXs: xs, rowYs: ys, bbox: { x1: 200, y1: 310, x2: 350, y2: 340 }, vertexRadius: 1,
    cells: xs.slice(1).map((x, col) => ({ row: 0, col, rowSpan: 1, colSpan: 1, bbox: { x1: xs[col], x2: x, y1: 310, y2: 340 } })),
  }
  const verticals: LineSegment[] = host.colXs.map(x => ({ x1: x, x2: x, y1: 280, y2: 400, lineWidth: 1 }))
  return { host, clip, verticals }
}

describe("dropRuledFragmentClipGrids — 선 표 몇 칸에만 걸린 클립", () => {
  it("행·열 경계가 선 표 괘선 자리이고 칸 경계가 그어졌으면 선 표에 맡긴다", () => {
    const { host, clip, verticals } = fixture()
    assert.deepEqual(dropRuledFragmentClipGrids([clip], [host], verticals, PAGE_W, PAGE_H), [])
  })

  it("칸 경계 세로 괘선이 없으면(클립이 선에 없는 경계를 줌) 둔다", () => {
    const { host, clip, verticals } = fixture()
    const v = verticals.filter(l => l.x1 !== 250)
    assert.deepEqual(dropRuledFragmentClipGrids([clip], [host], v, PAGE_W, PAGE_H), [clip])
  })

  it("클립 열 경계가 선 표에 없으면 둔다", () => {
    const { host, clip, verticals } = fixture()
    host.colXs = [50, 100, 150, 200, 275, 350]
    assert.deepEqual(dropRuledFragmentClipGrids([clip], [host], [...verticals, { x1: 275, x2: 275, y1: 280, y2: 400, lineWidth: 1 }], PAGE_W, PAGE_H), [clip])
  })

  it("품는 선 격자가 쪽 테두리 틀(쪽을 거의 다 덮음)이면 클립 표를 둔다", () => {
    const { host, clip, verticals } = fixture()
    host.bbox = { x1: 28, y1: 42, x2: 566, y2: 798 }
    host.colXs = [28, ...host.colXs, 566]
    host.rowYs = [798, ...host.rowYs, 42]
    assert.deepEqual(dropRuledFragmentClipGrids([clip], [host], verticals, PAGE_W, PAGE_H), [clip])
  })

  it("선 표 절반 넘게 클립이 덮으면(한컴처럼 칸마다 클립) 둔다", () => {
    const { host, clip, verticals } = fixture()
    const big: TableGrid = { ...clip, bbox: { x1: 50, y1: 280, x2: 350, y2: 400 }, cells: clip.cells }
    assert.deepEqual(dropRuledFragmentClipGrids([clip, big], [host], verticals, PAGE_W, PAGE_H).includes(clip), true)
  })
})

/** 열 경계·행 경계로 클립 격자를 만든다. 칸은 [행, 열, 열 병합]이고 나머지 자리는 클립이 없는 빈 자리(filler)다 */
function clips(colXs: number[], rowYs: number[], cells: Array<[number, number, number?]>): TableGrid {
  const cell = (row: number, col: number, colSpan: number) => ({ row, col, rowSpan: 1, colSpan, bbox: { x1: colXs[col], x2: colXs[col + colSpan], y1: rowYs[row + 1], y2: rowYs[row] } })
  const own = cells.map(([row, col, colSpan = 1]) => cell(row, col, colSpan))
  const rest = rowYs.slice(1).flatMap((_, row) => colXs.slice(1).map((_, col) => ({ ...cell(row, col, 1), filler: true })))
    .filter(f => !own.some(o => o.row === f.row && f.col >= o.col && f.col < o.col + o.colSpan))
  return { colXs, rowYs, bbox: { x1: colXs[0], x2: colXs[colXs.length - 1], y1: rowYs[rowYs.length - 1], y2: rowYs[0] }, vertexRadius: 1, cells: [...own, ...rest] }
}
const all = (rows: number, cols: number): Array<[number, number]> => Array.from({ length: rows * cols }, (_, i) => [Math.floor(i / cols), i % cols])
/** 선 표의 모든 칸 가운데에 글이 하나씩 있는 꼴 */
const everyCell = (g: TableGrid) => g.rowYs.slice(1).flatMap((y, r) => g.colXs.slice(1).map((x, c) => ({ x: (x + g.colXs[c]) / 2, y: (y + g.rowYs[r]) / 2 })))

describe("dropRuledFragmentClipGrids: 클립이 없는 칸에도 글이 있는 선 표", () => {
  const drop = (grids: TableGrid[], host: TableGrid, verticals: LineSegment[], points: Array<{ x: number; y: number }>) =>
    dropRuledFragmentClipGrids(grids, [host], verticals, PAGE_W, PAGE_H, points)

  it("클립이 빠진 칸이 섞인 클립 격자도 선 표에 맡긴다", () => {
    const { host, verticals } = fixture()
    const part = clips(host.colXs.slice(1), host.rowYs.slice(1), [[0, 0], [0, 2], [1, 4], [2, 1], [2, 3]])
    assert.deepEqual(drop([part], host, verticals, everyCell(host)), [])
  })

  it("클립이 절반 넘게 덮어도 클립 없는 머리 줄과 첫 열에 글이 있으면 선 표에 맡긴다", () => {
    const { host, verticals } = fixture()
    const body = clips(host.colXs.slice(1), host.rowYs.slice(1), all(3, 5))
    assert.deepEqual(drop([body], host, verticals, everyCell(host)), [])
  })

  it("표 바로 위 단위 줄이 머리 칸과 한 클립 격자로 와도 선 표에 맡긴다", () => {
    const { host, verticals } = fixture()
    const head = clips([50, 100, 350], [415, 400, 370], [[0, 0, 2], [1, 1]])
    const body = clips(host.colXs.slice(1), host.rowYs.slice(1), all(3, 5))
    const heads = verticals.map(v => v.x1 > 100 && v.x1 < 350 ? { ...v, y2: 370 } : v)
    const points = [{ x: 300, y: 407 }, { x: 75, y: 385 }, { x: 225, y: 385 }, ...everyCell(host).filter(p => p.y < 370)]
    assert.deepEqual(drop([head, body], host, heads, points), [])
  })

  it("클립 밖 글이 없으면 칸마다 클립이 있는 표라 클립 표를 둔다", () => {
    const { host, verticals } = fixture()
    const body = clips(host.colXs.slice(1), host.rowYs.slice(1), all(3, 5))
    assert.deepEqual(drop([body], host, verticals, everyCell(body)), [body])
  })

  it("위아래 표 사이에 안쪽 세로 괘선이 없는 줄의 글이 있으면(표 제목) 클립 표를 둔다", () => {
    const { host, verticals } = fixture()
    const upper = clips(host.colXs, [400, 370], all(1, 6)), lower = clips(host.colXs, [340, 310, 280], all(2, 6))
    const broken = verticals.flatMap(v => v.x1 === 50 || v.x1 === 350 ? [v] : [{ ...v, y1: 370 }, { ...v, y2: 340 }])
    assert.deepEqual(drop([upper, lower], host, broken, everyCell(host)), [upper, lower])
  })

  it("선 표 안에 열 경계가 어긋난 클립 격자가 하나라도 있으면 모두 둔다", () => {
    const { host, verticals } = fixture()
    const body = clips(host.colXs.slice(1), host.rowYs.slice(1), all(3, 5))
    const other = clips([50, 75, 100], [370, 340], all(1, 2))
    assert.deepEqual(drop([body, other], host, verticals, everyCell(host)), [body, other])
  })

  it("클립 격자가 선 표의 행·열 경계를 다 가지면 클립 없는 칸의 글도 제 칸에 들므로 둔다", () => {
    const { host, verticals } = fixture()
    const same = clips(host.colXs, host.rowYs, all(3, 6))
    assert.deepEqual(drop([same], host, verticals, everyCell(host)), [same])
  })

  it("표 제목 배경의 옆변은 안쪽 세로 괘선이 아니라서 제목 줄이 있는 선 표에 맡기지 않는다", () => {
    const { host, verticals } = fixture()
    const body = clips(host.colXs, host.rowYs.slice(1), all(3, 6))
    const title = verticals.flatMap(v => v.x1 === 50 || v.x1 === 350 ? [v] : [{ ...v, y2: 370 }])
    const sides = [54, 346].map(x => ({ x1: x, y1: 370, x2: x, y2: 400, lineWidth: 0.5 }))
    const points = [{ x: 200, y: 385 }, ...everyCell(body)]
    assert.deepEqual(drop([body], host, [...title, ...sides], points), [body])
  })

  it("선 표에 맡길 때는 한 칸짜리 클립 격자도 함께 버린다", () => {
    const { host, verticals } = fixture()
    const body = clips(host.colXs.slice(1), host.rowYs.slice(1), all(3, 5)), one = clips([50, 100], [370, 340], all(1, 1))
    assert.deepEqual(drop([body, one], host, verticals, everyCell(host)), [])
  })

  it("표 위에 칸이 둘 이상인 줄이 더 있으면 선 표가 다 담지 못하므로 둔다", () => {
    const { host, verticals } = fixture()
    const head = clips([50, 100, 350], [415, 400, 370], [[0, 0], [0, 1], [1, 1]])
    assert.deepEqual(drop([head], host, verticals, everyCell(host)), [head])
  })
})

describe("몸통 칸에만 클립이 깔린 선 표를 쪽에서 읽기", () => {
  const xs = [100, 200, 300, 400], ys = [600, 570, 540, 510]
  const word = (text: string, x: number, y: number): NormItem => ({ text, x, y, w: 40, h: 10, fontSize: 10, fontName: "F", isHidden: false })
  const stroke = (x1: number, y1: number, x2: number, y2: number) => [
    { fn: OPS.constructPath, args: [[OPS.moveTo, OPS.lineTo], [x1, y1, x2, y2]] }, { fn: OPS.stroke, args: [] }]
  const clip = (x: number, y: number, w: number, h: number) => [
    { fn: OPS.save, args: [] }, { fn: OPS.constructPath, args: [[OPS.rectangle], [x, y, w, h]] },
    { fn: OPS.clip, args: [] }, { fn: OPS.endPath, args: [] }, { fn: OPS.restore, args: [] }]

  it("클립 없는 머리 행의 글도 같은 표의 칸으로 읽는다", () => {
    const names = [["구분", "정원", "현원"], ["가온과", "12", "11"], ["나래과", "9", "9"]]
    const items = names.flatMap((row, r) => row.map((t, c) => word(t, xs[c] + 10, ys[r + 1] + 10)))
    // 머리 행에는 클립이 없고 몸통 두 행의 칸에만 클립이 있어 클립이 표의 3분의 2 를 덮는다. 전에는 머리 행의 글이 표 밖 문단이 됐다
    const ops = [...ys.flatMap(y => stroke(100, y, 400, y)), ...xs.flatMap(x => stroke(x, 510, x, 600)),
      ...[1, 2].flatMap(r => [0, 1, 2].flatMap(c => clip(xs[c], ys[r + 1], 100, 30)))]
    const blocks = extractPageBlocksWithLines(items, 1, { fnArray: ops.map(o => o.fn), argsArray: ops.map(o => o.args) }, 595, 842)
    assert.deepEqual(blocks.map(b => b.table ? b.table.cells.map(row => row.map(c => c.text).join("|")).join(" / ") : b.text),
      ["구분|정원|현원 / 가온과|12|11 / 나래과|9|9"])
  })
})
