/** 날짜가 붙은 글줄은 숫자 값 줄이 아니다: 여러 줄 칸을 통계표처럼 줄마다 행으로 펼치지 않는다 (src/pdf/page-grid-blocks.ts, #485) */

import { it } from "node:test"
import assert from "node:assert/strict"
import { ocrItemsToBlocks } from "../src/ocr/pdf-ocr.js"
import type { OcrItem } from "../src/ocr/engine.js"
import type { LineSegment } from "../src/pdf/line-types.js"

const H = 800, cols = [50, 120, 470, 550]
const seg = (x1: number, y1: number, x2: number, y2: number): LineSegment => ({ x1, y1: H - Math.max(y1, y2), x2, y2: H - Math.min(y1, y2), lineWidth: 1 })
const box = (text: string, x: number, y: number, w: number): OcrItem => ({ text, x, y, w, h: 14, confidence: 0.95 })

it("단체협약 경조휴가 표는 괘선 행 그대로다: 대상 칸에 여러 줄, 구분·일수는 제 행에", () => {
  const rows: [string, string[], string[]][] = [
    ["구 분", ["대 상"], ["일수"]],
    ["결 혼", ["본인(개정2015.4.29)", "자녀(개정2015.4.29.)", "(삭제2015.4.29.)"], ["5", "1"]],
    ["회 갑", ["(삭제2015.4.29.)"], []],
    ["출 산", ["배우자 (개정 2011.11.08.,2019.11.01.,2025.08.19.)"], ["20"]],
    ["사 망", ["배우자의 부모(개정2015.4.29.)", "(삭제2010.12.08)", "본인의 형제자매(개정 2015.4.29.)", "(삭제 2015.4.29.)"], ["5", "3", "3", "3"]],
    ["탈 상", ["(삭제 2015.4.29.)"], []],
    ["칠 순", ["(삭제 2015.4.29.)"], []],
    ["입 양", ["본인(신설 2012.12.7)"], ["20"]],
  ]
  const items: OcrItem[] = [], ys = [100]
  for (const [name, who, days] of rows) {
    const top = ys.at(-1)!, h = who.length * 20 + 6
    items.push(box(name, 65, top + h / 2 - 7, 40), ...who.map((t, i) => box(t, 125, top + 6 + i * 20, t.length * 8)), ...days.map((t, i) => box(t, 500, top + 6 + i * 20, t.length * 7)))
    ys.push(top + h)
  }
  const lines = { horizontals: ys.map(y => seg(50, y, 550, y)), verticals: cols.map(x => seg(x, 100, x, ys.at(-1)!)) }
  const tables = ocrItemsToBlocks(items, 1, 600, H, 1, lines).filter(b => b.type === "table")
  assert.equal(tables.length, 1)
  assert.deepEqual(tables[0].table!.cells.map(r => r.map(c => c.text.replace(/\s/g, m => m === "\n" ? "\n" : ""))),
    rows.map(r => [r[0], r[1].join("\n"), r[2].join("\n")].map(t => t.replace(/ /g, ""))))
})
