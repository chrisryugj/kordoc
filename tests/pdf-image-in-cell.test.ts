/**
 * imagePlacement "flow": 그림 칸(표 칸 상자 안에 그림이 놓인 칸) 안의 그림은 HWPX 처럼 그 칸에 든다: 칸 글 "![image](이름)",
 * 칸 블록에 그림 블록. 칸 밖 그림은 종전대로 글 사이 자리
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { moveImagesInFlow } from "../src/pdf/image-extract.js"
import { IMAGE_CELL_BOXES } from "../src/pdf/table-meta.js"
import type { IRBlock, IRCell } from "../src/types.js"

describe("flow 그림 자리: 그림 칸", () => {
  it("칸 상자 안 그림은 칸에, 칸 밖 그림은 글 사이에", () => {
    const pic: IRCell = { text: "", rowSpan: 1, colSpan: 1 }
    const cap: IRCell = { text: "<모기>", rowSpan: 1, colSpan: 1 }
    IMAGE_CELL_BOXES.set(pic, { x1: 60, y1: 600, x2: 220, y2: 700 })
    const table: IRBlock = { type: "table", pageNumber: 1, bbox: { page: 1, x: 60, y: 580, width: 160, height: 120 },
      table: { rows: 2, cols: 1, cells: [[pic], [cap]], hasHeader: false } }
    const after: IRBlock = { type: "paragraph", text: "아래 글", pageNumber: 1, bbox: { page: 1, x: 60, y: 300, width: 400, height: 12 } }
    const inside: IRBlock = { type: "image", text: "image_001.png", pageNumber: 1, bbox: { page: 1, x: 70, y: 610, width: 140, height: 80 } }
    const outside: IRBlock = { type: "image", text: "image_002.png", pageNumber: 1, bbox: { page: 1, x: 60, y: 100, width: 140, height: 80 } }
    const blocks = [table, after, inside, outside]
    moveImagesInFlow(blocks)
    assert.deepEqual(blocks.map(b => b.text ?? b.type), ["table", "아래 글", "image_002.png"])
    assert.equal(pic.text, "![image](image_001.png)")
    assert.deepEqual(pic.blocks?.map(b => b.text), ["image_001.png"])
    assert.equal(cap.blocks, undefined)
  })
})
