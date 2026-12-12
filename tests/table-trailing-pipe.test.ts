import { it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parseHwpx, patchHwpx } from "../src/index.js"
import { parseGfmTable, splitMarkdownUnits } from "../src/roundtrip/markdown-units.js"
import { diffUnitLists } from "../src/roundtrip/patcher.js"

const header = "| 항목 | 금액 |\n| --- | --- |\n"

it("끝 파이프를 생략한 표도 마지막 열을 HWPX에 보존한다", async () => {
  for (const md of [header + "| 교재 | 35000", "| 항목 | 금액\n| --- | ---\n| 교재 | 35000"]) {
    const result = await parseHwpx(await markdownToHwpx(md), { layoutTables: "keep" })
    assert.ok(result.success)
    const table = result.blocks.find(b => b.type === "table")?.table
    assert.deepEqual(table?.cells.map(row => row.map(c => c.text)), [["항목", "금액"], ["교재", "35000"]])
  }
})

it("마지막 셀을 고치며 끝 파이프를 빼도 열 수 변경으로 건너뛰지 않는다", async () => {
  const original = await markdownToHwpx(header + "| 교재 | 24000 |")
  const edited = await patchHwpx(original, header + "| 교재 | 35000", { verify: true })
  assert.ok(edited.success, edited.error)
  assert.deepEqual(edited.skipped, [])
  assert.equal(edited.applied, 1)
  assert.equal(edited.verification?.stats.modified, 0)
  const result = await parseHwpx(new Uint8Array(edited.data!).buffer, { layoutTables: "keep" })
  assert.ok(result.success)
  assert.equal(result.blocks.find(b => b.type === "table")?.table?.cells[1][1].text, "35000")
})

it("원래 비어 있던 마지막 열도 끝 파이프 없이 채울 수 있다", async () => {
  const original = await markdownToHwpx("| 항목 | 종류 |  |\n| --- | --- | --- |\n| 교재 | 책 |  |")
  const source = await parseHwpx(original, { layoutTables: "keep", keepTrailingEmptyCols: true })
  assert.ok(source.success)
  const md = source.markdown.replace(/\|\s*\|\s*$/, "| 35000")
  const edited = await patchHwpx(original, md, { verify: true })
  assert.ok(edited.success, edited.error)
  assert.deepEqual(edited.skipped, [])
  assert.equal(edited.applied, 1)
  assert.equal(edited.verification?.stats.modified, 0)
})

it("표 검증은 끝 파이프만 무시하고 빈 열 추가와 셀 안의 파이프는 구별한다", () => {
  const original = splitMarkdownUnits(header + "| 교재 | 책 |")
  for (const row of ["| 교재 | 책 |  |", "| 교재 | 책\\|"]) {
    assert.equal(diffUnitLists(original, splitMarkdownUnits(header + row)).stats.modified, 1)
  }
})

it("한 열짜리 표, 빈 끝 칸, 이스케이프한 마지막 파이프를 구분한다", () => {
  assert.deepEqual(parseGfmTable(["| 금액", "| ---", "| 35000"]), [["금액"], ["35000"]])
  assert.deepEqual(parseGfmTable(["| 가 |  |  ", "| 나 | 다\\|"]), [["가", ""], ["나", "다\\|"]])
})
