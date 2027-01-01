/** DOCX 옛 가로 병합(w:tcPr > w:hMerge, ECMA-376 4부 §14.4.13): w:gridSpan 으로 적은 표와 같은 표로 읽는다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { budget } from "./time-budget.js"
import { P, R, docx } from "./review63k-ooxml-fixtures.js"

const cell = (text: string, props = "") => `<w:tc>${props ? `<w:tcPr>${props}</w:tcPr>` : ""}${P(text ? R(text) : "")}</w:tc>`
const row = (...cells: string[]) => `<w:tr>${cells.join("")}</w:tr>`
const table = (...rows: string[]) => `<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/><w:gridCol/></w:tblGrid>${rows.join("")}</w:tbl>`
const START = `<w:hMerge w:val="restart"/>`, NEXT = "<w:hMerge/>"
const span = (n: number) => `<w:gridSpan w:val="${n}"/>`

async function read(...rows: string[]) {
  const r = await parse(await docx(table(...rows)))
  assert.ok(r.success)
  return { markdown: r.markdown.trim(), table: r.blocks.find(b => b.type === "table")!.table! }
}

describe("DOCX 옛 가로 병합(w:hMerge)", () => {
  const body = row(cell("서울"), cell("10"), cell("20"))

  it("시작 칸이 이어지는 칸의 열까지 차지한다: w:gridSpan 표와 같다", async () => {
    const old = await read(row(cell("구분"), cell("실적", START), cell("", NEXT)), body)
    assert.equal(old.table.cells[0][1].colSpan, 2)
    assert.deepEqual(old, await read(row(cell("구분"), cell("실적", span(2))), body))
    const explicit = await read(row(cell("구분"), cell("실적", START), cell("", `<w:hMerge w:val="continue"/>`)), body)
    assert.deepEqual(explicit, old)
  })

  it("묶음이 잇달아 오거나 세로 병합과 겹쳐도 같다", async () => {
    assert.deepEqual(
      await read(row(cell("가", START), cell("", NEXT), cell("나", START)), body),
      await read(row(cell("가", span(2)), cell("나")), body))
    const down = `<w:vMerge w:val="restart"/>`
    assert.deepEqual(
      await read(row(cell("합", START + down), cell("", NEXT + down), cell("1")), row(cell("", START + "<w:vMerge/>"), cell("", NEXT + "<w:vMerge/>"), cell("2")), body),
      await read(row(cell("합", span(2) + down), cell("1")), row(cell("", span(2) + "<w:vMerge/>"), cell("2")), body))
  })

  it("이어지는 칸에 글이 있으면 시작 칸에 잇는다", async () => {
    assert.equal((await read(row(cell("앞", START), cell("뒤", NEXT), cell("끝")), body)).table.cells[0][0].text, "앞\n뒤")
  })

  it("시작 칸이 없거나 속성 없는 칸이 사이에 끼면 병합이 아니다", async () => {
    const plain = await read(row(cell("가"), cell("나"), cell("다")), body)
    assert.deepEqual(await read(row(cell("가", NEXT), cell("나", NEXT), cell("다")), body), plain)
    assert.deepEqual(await read(row(cell("가", START), cell("나"), cell("다", NEXT)), body), plain)
    assert.deepEqual(await read(row(cell("가", START), cell("나", span(1)), cell("다", NEXT)), body), plain)
  })

  it("이어지는 칸이 많아도 입력에 비례한다", async () => {
    const t0 = performance.now()
    const r = await parse(await docx(table(row(cell("가", START), ...Array.from({ length: 5_000 }, () => cell("나", NEXT))))))
    assert.ok(r.success)
    assert.equal(r.markdown.match(/나/g)?.length, 5_000)
    assert.ok(performance.now() - t0 < budget(5_000))
  })
})
