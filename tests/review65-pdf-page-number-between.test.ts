/** 65차 pdf-pageno-1: 쪽 번호가 "- 1 -" 이면 두 쪽 문서에서 이어지는 표가 둘로 갈라지던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { cells, grid, makePdf, text, type Cell } from "./review65-pdf-helpers.js"

const row = (i: number): Cell[] => [{ t: [String(i)], al: "c" }, { t: [`세부 사업 ${i}`] }, { t: [(1000 + i * 137).toLocaleString("en-US")], al: "r" }]
const doc = (no: (n: number) => string) => makePdf([
  { content: text(60, 800, "세부 사업 목록", 13) + grid(60, 785, [40, 200, 80], [cells(["연번", "사업명", "예산액"]), ...Array.from({ length: 32 }, (_, i) => row(i + 1))])[0] + text(285, 30, no(1)) },
  { content: grid(60, 800, [40, 200, 80], Array.from({ length: 10 }, (_, i) => row(i + 33)))[0] + text(285, 30, no(2)) },
])

describe("두 쪽에 걸친 표와 쪽 번호 꼴", () => {
  for (const [name, no] of [["1", (n: number) => `${n}`], ["- 1 -", (n: number) => `- ${n} -`], ["1 / 2", (n: number) => `${n} / 2`]] as const) {
    for (const opts of [{}, { removeHeaderFooter: false }]) it(`"${name}" ${JSON.stringify(opts)}`, async () => {
      const r = await parse(doc(no), { ocr: false, ...opts })
      assert.ok(r.success)
      assert.deepEqual(r.blocks.filter(b => b.table).map(b => b.table!.rows), [43])
    })
  }
  it("쪽 한가운데 숫자 목록은 이음을 막는다", async () => {
    const r = await parse(makePdf([
      { content: grid(60, 785, [40, 200, 80], [cells(["연번", "사업명", "예산액"]), ...Array.from({ length: 20 }, (_, i) => row(i + 1))])[0] + text(285, 200, "- 7") },
      { content: grid(60, 800, [40, 200, 80], Array.from({ length: 10 }, (_, i) => row(i + 33)))[0] },
    ]), { ocr: false })
    assert.ok(r.success)
    assert.equal(r.blocks.filter(b => b.table).length, 2)
  })
})
