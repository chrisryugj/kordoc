import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { splitOcrContactColumns } from "../src/ocr/ocr-table-repair.js"
import type { IRBlock, IRCell } from "../src/types.js"

const c = (text: string, rowSpan = 1, colSpan = 1): IRCell => ({ text, rowSpan, colSpan })
const table = (cells: IRCell[][]): IRBlock => ({ type: "table", table: { rows: cells.length, cols: cells[0].length, cells } })

describe("OCR 연락처 열 가르기 (splitOcrContactColumns)", () => {
  it("직급·이름·전화(메일) 칸 열을 세 열로 — 걸친 칸은 두 열 더 걸친다", () => {
    const b = table([
      [c("담당 부서", 4), c("재정경제부\n민생경제총괄과", 2), c("책임자"), c("과장 홍가온 (044-000-0001)")],
      [c(""), c(""), c("담당자"), c("주무관 김나래 6narae@example.go.kr")],
      [c(""), c("재정경제부\n물가정책과", 2), c("책임자"), c("과  장 이다온(044-000-0002)")],
      [c(""), c(""), c("담당자"), c("사무관 박라온 raonp k0916@example.go.kr")],
    ])
    splitOcrContactColumns([b])
    const t = b.table!
    assert.equal(t.cols, 6)
    assert.deepEqual(t.cells[0].slice(3).map(x => x.text), ["과장", "홍가온", "(044-000-0001)"])
    assert.deepEqual(t.cells[2].slice(3).map(x => x.text), ["과  장", "이다온", "(044-000-0002)"])
    assert.deepEqual(t.cells[3].slice(3).map(x => x.text), ["사무관", "박라온", "raonpk0916@example.go.kr"])
    assert.ok(t.cells.every(row => row.length === 6))
  })

  it("이름 안에 빈칸이 든 칸도 나누고 이름은 붙인다", () => {
    const b = table([[c("책임자"), c("팀장 홍길동 (044-000-1234)")], [c("담당자"), c("주무관 성춘 향 (044-000-1235)")]])
    splitOcrContactColumns([b])
    assert.deepEqual(b.table!.cells.map(row => row.map(x => x.text)), [["책임자", "팀장", "홍길동", "(044-000-1234)"], ["담당자", "주무관", "성춘향", "(044-000-1235)"]])
  })

  it("꼴이 아닌 칸이 많으면 그대로", () => {
    const b = table([
      [c("구분"), c("내용")],
      [c("1"), c("과장 홍가온 (044-000-0001)")],
      [c("2"), c("주무관 김나래 6narae@example.go.kr")],
      [c("3"), c("세부 내용은 붙임 참조")],
    ])
    splitOcrContactColumns([b])
    assert.equal(b.table!.cols, 2)
  })
})
