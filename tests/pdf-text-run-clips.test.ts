/**
 * 글 조각마다 깐 클립 — ezPDF Builder·MS Print To PDF 는 글 조각을 그 시작에서 다음 조각 시작까지 한 글줄 높이로 클립한다.
 * 맞댄 클립이 한 행 클립 격자가 되어 라벨 "배경 및 필요성" 이 "| 배경 | 및 |" 표와 "필요성" 문단으로 찢겼다(고흥 2026 계획서).
 * 한컴 칸 클립은 안 여백만큼 글이 칸 왼변에서 떨어지고 칸이 글줄보다 높다 — 그런 한 행 표는 그대로.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { OPS } from "../src/pdf/ops.js"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import type { NormItem } from "../src/pdf/text-line.js"

type Rect = { x1: number; y1: number; x2: number; y2: number }
const clipOps = (rects: Rect[]) => ({
  fnArray: rects.flatMap(() => [OPS.constructPath, OPS.eoClip, OPS.endPath]),
  argsArray: rects.flatMap(r => [[[OPS.rectangle], [r.x1, r.y1, r.x2 - r.x1, r.y2 - r.y1]], [], []] as unknown[][]),
})
const item = (text: string, x: number, y: number, w: number, fontSize = 13.9): NormItem =>
  ({ text, x, y, w, h: fontSize, fontSize, fontName: "F", isHidden: false })

describe("글 조각 클립은 표가 아니다", () => {
  it("글 조각마다 맞댄 한 줄 높이 클립 셋은 한 줄 글 (고흥 2026 계획서 \"배경 및 필요성\")", () => {
    const blocks = extractPageBlocksWithLines(
      [item("배경", 110.1, 717.2, 27.8), item("및", 144.9, 717.2, 13.9), item("필요성", 166, 717.2, 42),
        item("지적재조사 사업완료 후 변경된 자료제공", 88.7, 688.9, 300)], 1,
      clipOps([{ x1: 110.1, y1: 713.4, x2: 144.9, y2: 730.9 }, { x1: 144.9, y1: 713.4, x2: 166, y2: 730.9 }, { x1: 166, y1: 713.4, x2: 208, y2: 730.9 }]),
      612, 859)
    assert.ok(!blocks.some(b => b.type === "table"), JSON.stringify(blocks.map(b => b.type)))
    assert.ok(blocks.some(b => b.text === "배경 및 필요성"), JSON.stringify(blocks.map(b => b.text)))
  })

  it("글꼴이 다른 글머리표의 클립이 0.5pt 짧아 얇은 빈 행이 생겨도 한 줄 글 (고흥 2026 계획서 \"￭ 군민과의 …\")", () => {
    const line = [["￭", 75, 9], ["군민과의", 88, 56], ["약속인", 151, 42], ["공약사업", 200, 56]] as const
    const blocks = extractPageBlocksWithLines([...line.map(([t, x, w]) => item(t, x, 701, w)), item("마무리할 수 있도록 살펴본다", 88, 681, 180)], 1,
      clipOps(line.map(([t, x], k) => ({ x1: x, y1: 697.2, x2: line[k + 1]?.[1] ?? 256, y2: t === "￭" ? 714.2 : 714.7 }))), 612, 859)
    assert.ok(!blocks.some(b => b.type === "table"), JSON.stringify(blocks.map(b => b.table?.cells.map(r => r.map(c => c.text)) ?? b.text)))
  })

  it("칸 안 여백을 둔 한 행 클립 표는 그대로 표 (한컴 칸 클립)", () => {
    const blocks = extractPageBlocksWithLines(
      [item("구분", 115, 717, 20, 10), item("내용", 175, 717, 20, 10), item("비고", 235, 717, 20, 10)], 1,
      clipOps([{ x1: 110, y1: 710, x2: 170, y2: 732 }, { x1: 170, y1: 710, x2: 230, y2: 732 }, { x1: 230, y1: 710, x2: 290, y2: 732 }]),
      612, 859)
    const table = blocks.find(b => b.type === "table")?.table
    assert.ok(table, JSON.stringify(blocks.map(b => b.type)))
    assert.deepEqual(table.cells[0].map(c => c.text), ["구분", "내용", "비고"])
  })

  it("두 행 클립 표는 얇은 행이 있어도 표다", () => {
    const xs = [110, 170, 230, 290], ys = [740, 718, 717.2, 695]
    const rects = [0, 2].flatMap(r => [0, 1, 2].map(c => ({ x1: xs[c], y1: ys[r + 1], x2: xs[c + 1], y2: ys[r] })))
    const cells = [["구분", "내용", "비고"], ["하나", "둘", "셋"]].flatMap((row, r) => row.map((t, c) => item(t, xs[c] + 5, r ? 702 : 725, 20, 10)))
    const table = extractPageBlocksWithLines(cells, 1, clipOps(rects), 612, 859).find(b => b.type === "table")?.table
    assert.deepEqual(table?.cells.map(r => r.map(c => c.text)).filter(r => r.some(t => t)), [["구분", "내용", "비고"], ["하나", "둘", "셋"]])
  })

  it("한 줄 높이 칸이 위아래로 이어진 클립은 표다 (시험지 답지)", () => {
    const xs = [70, 90, 300], ys = [759, 743, 727]
    const rects = [0, 1].flatMap(r => [0, 1].map(c => ({ x1: xs[c], y1: ys[r + 1], x2: xs[c + 1], y2: ys[r] })))
    const cells = [["①", "앞의 설명은 맞다"], ["②", "뒤의 설명은 맞다"]].flatMap((row, r) => row.map((t, c) => item(t, xs[c] + 0.5, ys[r + 1] + 3, c ? 90 : 11, 11)))
    const table = extractPageBlocksWithLines(cells, 1, clipOps(rects), 612, 859).find(b => b.type === "table")?.table
    assert.deepEqual(table?.cells.map(r => r.map(c => c.text)), [["①", "앞의 설명은 맞다"], ["②", "뒤의 설명은 맞다"]])
  })
})
