/**
 * 53차 리뷰 L2: 틀을 푼 글 행(src/table/layout-frames.ts textRow)이 칸 글을 공백 하나로 잇고, 마크다운 균등배분 접기
 * (src/table/builder.ts sanitizeText)가 그 공백까지 지워 칸 "상"·"중"·"하" 가 IR "상 중 하" 인데 마크다운 "상중하" 가 됐다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { unframeLayoutTables, CELL_EDGES } from "../src/table/layout-frames.js"
import { blocksToMarkdown } from "../src/table/builder.js"
import type { IRCell } from "../src/types.js"

const NONE = { t: false, b: false, l: false, r: false }
const cell = (text: string): IRCell => {
  const c: IRCell = { text, colSpan: 1, rowSpan: 1 }
  CELL_EDGES.set(c, NONE)
  return c
}
/** 테두리 없는 한 행 표 → 마크다운 */
const md = (...texts: string[]): string =>
  blocksToMarkdown(unframeLayoutTables([{ type: "table", table: { rows: 1, cols: texts.length, hasHeader: false, cells: [texts.map(cell)] } }]))

describe("틀을 푼 글 행은 칸 경계 공백을 지키고 균등배분은 칸 안에서만 접는다 (53차 L2)", () => {
  it("칸 \"상\"·\"중\"·\"하\" 는 \"상 중 하\" (종전 \"상중하\")", () => {
    assert.equal(md("상", "중", "하"), "상 중 하")
  })

  it("칸 안 균등배분은 접고 칸 사이는 띄운다: \"현 장 대 응\"·\"단 장\" → \"현장대응 단장\"", () => {
    assert.equal(md("현 장 대 응", "단 장"), "현장대응 단장")
  })

  it("괄호 토큰 옆에 남긴 공백이 있어도 칸 사이는 띄운다", () => {
    assert.equal(md("(가)", "상", "중", "하"), "(가) 상 중 하")
    assert.equal(md("(1) 주", "단 위"), "(1) 주 단위")
  })

  it("접기 조건이 안 되는 글 행은 종전 그대로", () => {
    assert.equal(md("성 명", "홍길동"), "성 명 홍길동")
    assert.equal(md("주소", "서울특별시 광진구"), "주소 서울특별시 광진구")
  })

  it("IR 글은 그대로 칸 글을 공백 하나로 이은 글", () => {
    const out = unframeLayoutTables([{ type: "table", table: { rows: 1, cols: 3, hasHeader: false, cells: [["상", "중", "하"].map(cell)] } }])
    assert.deepEqual(out.map(b => b.text), ["상 중 하"])
  })
})
