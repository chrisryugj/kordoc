/** 칸 안에 뜬 한 칸 상자(머리 칸 단락 음영·한 글자 네모 칸)의 글이 표 뒤 문단으로 빠지지 않고 부모 칸에 든다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import type { LineSegment } from "../src/pdf/line-types.js"
import type { NormItem } from "../src/pdf/text-line.js"
import type { IRBlock } from "../src/types.js"

const h = (y: number, x1: number, x2: number): LineSegment => ({ x1, y1: y, x2, y2: y, lineWidth: 0.5 })
const v = (x: number, y1: number, y2: number): LineSegment => ({ x1: x, y1, x2: x, y2, lineWidth: 0.5 })
const word = (text: string, x: number, y: number, fontName = "F", w = 8 * [...text].length): NormItem =>
  ({ text, x, y, w, h: 8, fontSize: 8, fontName, isHidden: false })
const noOps = { fnArray: [], argsArray: [] }
const tableOf = (blocks: IRBlock[]) => blocks.find(b => b.type === "table")?.table
const proseText = (blocks: IRBlock[]) => blocks.filter(b => b.type !== "table").map(b => b.text ?? "").join("|")

/** 4열 표 — 행 경계 rows(위→아래), 열 경계 cols. 머리 칸마다 칸 안쪽으로 떠 있는 상자(insetX·insetY) */
function shadedHeaderTable(insetX: number, insetY: number) {
  const cols = [57.2, 124.4, 192.2, 259.9, 481.4]
  const rows = [535.9, 511, 450, 390, 329]
  const hs = rows.map(y => h(y, cols[0], cols[4]))
  const vs = cols.map(x => v(x, rows[4], rows[0]))
  const heads = ["구분", "숙박비", "출장수당", "비고"]
  const items: NormItem[] = []
  for (let c = 0; c < 4; c++) {
    const x1 = cols[c] + insetX, x2 = cols[c + 1] - insetX, y1 = rows[1] + insetY, y2 = rows[0] - insetY
    hs.push(h(y1, x1, x2), h(y2, x1, x2))
    vs.push(v(x1, y1, y2), v(x2, y1, y2))
    items.push(word(heads[c], cols[c] + 10, 519))
  }
  for (let r = 1; r < 4; r++) for (let c = 0; c < 4; c++) items.push(word(`R${r}C${c}`, cols[c] + 10, rows[r + 1] + 20))
  return { items, lines: { horizontals: hs, verticals: vs } }
}

describe("칸 안에 뜬 한 칸 상자", () => {
  it("머리 칸 단락 음영 상자의 글은 부모 표 머리 칸에 든다 — 표 뒤 문단으로 빠지지 않는다", () => {
    // 위아래 3.5pt·좌우 4.7pt 안쪽 상자 — 평행선 병합(3pt)을 넘어 칸 안 1×1 격자가 된다 (Word 에서 PDF 로 인쇄한 규정 문서 표)
    const { items, lines } = shadedHeaderTable(4.7, 3.5)
    const blocks = extractPageBlocksWithLines(items, 1, noOps, 595, 842, lines)
    const table = tableOf(blocks)
    assert.ok(table, "표가 나와야 한다")
    assert.deepEqual(table!.cells[0].map(c => c.text), ["구분", "숙박비", "출장수당", "비고"])
    assert.ok(!table!.cells[0].some(c => c.blocks?.some(b => b.type === "table")), "칸 안에 1×1 표를 끼우지 않는다")
    assert.equal(proseText(blocks), "")
  })

  it("OCR 서식의 한 글자 네모 칸 글자는 제 칸에 든다", () => {
    // 성명 칸 셋 — 칸마다 4pt 안쪽 네모 상자 안에 손글씨 한 글자
    const cols = [60, 120, 144, 168, 192, 300]
    const rows = [600, 576, 552]
    const hs = rows.map(y => h(y, cols[0], cols[5]))
    const vs = cols.map(x => v(x, rows[2], rows[0]))
    const items: NormItem[] = [word("성명", 70, 584, "ocr"), word("주소", 70, 560, "ocr"), word("서울특별시", 130, 560, "ocr")]
    const chars = ["김", "영", "희"]
    for (let c = 1; c <= 3; c++) {
      const x1 = cols[c] + 4, x2 = cols[c + 1] - 4
      hs.push(h(580, x1, x2), h(596, x1, x2))
      vs.push(v(x1, 580, 596), v(x2, 580, 596))
      items.push(word(chars[c - 1], x1 + 4, 584, "ocr", 8))
    }
    const blocks = extractPageBlocksWithLines(items, 1, noOps, 595, 842, { horizontals: hs, verticals: vs })
    const table = tableOf(blocks)
    assert.ok(table)
    assert.deepEqual(table!.cells[0].slice(1, 4).map(c => c.text), chars)
    assert.equal(proseText(blocks), "")
  })
})

describe("OCR 글줄이 격자 변을 조금 넘을 때", () => {
  it("가운데가 격자 안인 글줄은 글자 높이 절반까지 바깥 세로선을 넘어도 그 칸에 든다", () => {
    // 2행 2열 격자(100~300) — 오른쪽 칸 안내 문구 줄이 오른쪽 변을 5pt 넘는다(사진 서식 펴기 뒤)
    const hs = [h(600, 100, 300), h(580, 100, 300), h(560, 100, 300)]
    const vs = [v(100, 560, 600), v(180, 560, 600), v(300, 560, 600)]
    const line = { ...word("기재하시고,뒤쪽아래의", 190, 584, "ocr", 115), h: 12 }
    const items = [word("이름", 110, 584, "ocr"), line, word("주소", 110, 564, "ocr"), word("서울", 190, 564, "ocr")]
    const blocks = extractPageBlocksWithLines(items, 1, noOps, 595, 842, { horizontals: hs, verticals: vs })
    assert.deepEqual(tableOf(blocks)?.cells.map(row => row.map(c => c.text)), [["이름", "기재하시고,뒤쪽아래의"], ["주소", "서울"]])
    assert.equal(proseText(blocks), "")
  })
})
