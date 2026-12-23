/**
 * PDF 표 조립 회귀: 다음 쪽 표가 앞 표와 같은 글의 머리 행으로 시작할 때 자동 반복 머리(한 표)와 다시 쳐 넣은 머리(새 표) 가르기.
 * 한 표의 반복 머리 행은 쪽마다 같은 칸이라 열 경계가 같다 (table-parts retypedHeader).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { mergeCrossPageTables } from "../src/pdf/table-parts.js"
import type { IRTable } from "../src/types.js"
import { grid, clipBlock, PAGE_H } from "./helpers/pdf-table-parts.js"

describe("머리 행을 다시 쳐 넣은 다음 쪽 표", () => {
  const part = (first: string, n: number): IRTable => grid(n + 1, 4, [[0, 0, "구 분", 3], [0, 3, "내용"], ...Array.from({ length: n }, (_, k): [number, number, string] => [k + 1, 3, `${first} ${k + 1}`])])

  it("되풀이된 머리 행의 열 경계가 어긋나면 잇지 않는다", () => {
    const blocks = [clipBlock(part("쇼핑", 3), [58.05, 108.06, 151.48, 183.5, 539.11], 1, 73, 343), clipBlock(part("관광지", 4), [58.05, 108.54, 150.52, 184.46, 539.11], 2, 94, 675)]
    mergeCrossPageTables(blocks, PAGE_H)
    assert.deepEqual(blocks.map(b => b.table!.rows), [4, 5])
  })

  it("머리 행 좌표가 같으면(짝·홀 쪽 여백으로 통째로 옮겨진 것 포함) 한 표로 잇고 머리 행은 한 번만 둔다", () => {
    for (const dx of [0, 11.4]) {
      const blocks = [clipBlock(part("쇼핑", 3), [58.05, 108.06, 151.48, 183.5, 539.11], 1, 73, 343), clipBlock(part("관광지", 4), [58.05, 108.06, 151.48, 183.5, 539.11].map(x => x + dx), 2, 94, 675)]
      mergeCrossPageTables(blocks, PAGE_H)
      assert.deepEqual(blocks.map(b => b.table!.rows), [8], `dx ${dx}`)
    }
  })
})
