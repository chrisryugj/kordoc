/** 짧은 한글 줄이 소제목인가 옆 칸 이름인가 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { detectMarkerHeadings } from "../src/pdf/block-detect.js"
import type { IRBlock } from "../src/types.js"

const block = (type: IRBlock["type"], text: string, x: number, y: number, width: number, height: number, page = 1): IRBlock =>
  ({ type, text, pageNumber: page, bbox: { page, x, y, width, height }, style: { fontSize: 11, fontName: "F" }, ...(type === "heading" ? { level: 3 } : {}) })
const table = (x: number, y: number, width: number, height: number): IRBlock =>
  ({ type: "table", pageNumber: 1, bbox: { page: 1, x, y, width, height }, table: { rows: 1, cols: 1, cells: [[{ text: "값", colSpan: 1, rowSpan: 1 }]], hasHeader: false } })
const kinds = (...blocks: IRBlock[]) => {
  detectMarkerHeadings(blocks)
  return blocks.map(b => b.type)
}

describe("짧은 한글 줄의 소제목 판정", () => {
  it("표 위나 제목 밑의 짧은 줄은 소제목이다", () => {
    assert.deepEqual(kinds(block("paragraph", "추진 근거를 적은 글", 72, 700, 300, 12), block("paragraph", "사업효과", 72, 640, 60, 12), table(72, 500, 400, 120)), ["paragraph", "heading", "table"])
    assert.deepEqual(kinds(block("heading", "1 숲길 정비", 72, 740, 200, 20), block("paragraph", "추진경위", 72, 700, 60, 12), block("paragraph", "숲길을 고친다", 72, 680, 300, 12)), ["heading", "heading", "paragraph"])
  })

  it("제목 오른쪽 상자의 꼬리표와 팀 이름은 소제목이 아니다", () => {
    assert.deepEqual(kinds(block("heading", "6 숲길 정비", 99, 747, 200, 21), block("paragraph", "숲길관리팀", 473, 742, 60, 11), block("paragraph", "숲길을 고친다", 67, 675, 300, 36)), ["heading", "paragraph", "paragraph"])
  })

  it("꼬리표 다음의 소제목은 꼬리표 앞의 제목을 보고 정한다", () => {
    assert.deepEqual(kinds(block("heading", "축제 활성화 지원", 106, 757, 297, 18), block("paragraph", "일반", 506, 758, 27, 14), block("paragraph", "성과목표", 120, 727, 78, 14), block("paragraph", "민간이 기획한다", 75, 707, 300, 14)), ["heading", "paragraph", "heading", "paragraph"])
    // 표 왼쪽에 잇달아 놓인 칸 이름은 모두 그 표의 것이다
    assert.deepEqual(kinds(table(140, 316, 300, 237), block("paragraph", "기록관", 104, 490, 30, 8), block("paragraph", "영구기록물", 97, 381, 40, 8), block("paragraph", "이관 목록을 정한다", 91, 279, 300, 11)), ["table", "paragraph", "paragraph", "paragraph"])
  })

  it("표 왼쪽에 나란한 칸 이름은 소제목이 아니다", () => {
    assert.deepEqual(kinds(block("paragraph", "표 앞의 글이다", 72, 700, 300, 12), block("paragraph", "관련규정", 72, 620, 50, 12), table(140, 600, 300, 60)), ["paragraph", "paragraph", "table"])
    // 다음 쪽의 표와는 높이를 견주지 않는다
    assert.deepEqual(kinds(block("paragraph", "앞 쪽의 글이다", 72, 660, 300, 12, 0), block("paragraph", "추진일정", 72, 620, 50, 12, 0), table(72, 600, 400, 60)), ["paragraph", "heading", "table"])
  })
})
