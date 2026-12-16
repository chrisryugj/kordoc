/**
 * XLS 워크시트 안에 띄운 차트는 시트 흐름 가운데에 차트 하위 흐름(BOF dt=0x20 … EOF)으로 들어 있다([MS-XLS] 2.1.7.20.5·2.1.7.20.6:
 * OBJ = Obj *Continue *CHART, CHART = BOF CHARTSHEETCONTENT, 그 뒤에 *MergeCells). 칸 읽기가 그 BOF 를 시트 끝으로 보고 멈춰,
 * 차트가 든 시트는 병합을 하나도 읽지 못했다. 차트 하위 흐름은 제 EOF 까지 건너뛰고, 다른 BOF(EOF 없이 다음 시트)에서는 종전처럼 멈춘다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { label, makeXls, mergeCells, number, rec } from "./review51-xls.js"

function bof(dt: number): Buffer {
  const d = Buffer.alloc(16)
  d.writeUInt16LE(0x0600, 0)
  d.writeUInt16LE(dt, 2)
  return rec(0x0809, d)
}
const EOF = rec(0x000a)
/** OBJ(0x005D) 의 ftCmo 만: ot 5 = 차트 */
function chartObj(id: number): Buffer {
  const d = Buffer.alloc(26)
  d.writeUInt16LE(0x15, 0)
  d.writeUInt16LE(0x12, 2)
  d.writeUInt16LE(5, 4)
  d.writeUInt16LE(id, 6)
  return rec(0x005d, d)
}
/** 띄운 차트 하나: OBJ + 차트 하위 흐름(BOF dt=0x20 … 차트 레코드 … EOF) */
const embeddedChart = (id: number) => [chartObj(id), bof(0x0020), rec(0x1002, Buffer.alloc(16)), rec(0x1033), rec(0x1034), EOF]

async function spans(records: Buffer[]): Promise<Array<[string, number, number]>> {
  const r = await parse(makeXls([{ name: "S", records }]))
  assert.ok(r.success)
  const table = r.blocks.find(b => b.type === "table")?.table
  assert.ok(table)
  return table.cells.flat().map(c => [c.text, c.colSpan, c.rowSpan])
}

const CELLS = [label(0, 0, "구분"), label(0, 1, "값"), label(1, 0, "가"), label(1, 1, "1"), label(2, 1, "2")]

describe("XLS 띄운 차트가 든 시트", () => {
  it("차트 하위 흐름 뒤 병합도 읽는다", async () => {
    const got = await spans([...CELLS, ...embeddedChart(1), ...embeddedChart(2), ...mergeCells([[1, 2, 0, 0]])])
    assert.deepEqual(got, await spans([...CELLS, ...mergeCells([[1, 2, 0, 0]])]))
    assert.deepEqual(got.find(c => c[0] === "가"), ["가", 1, 2])
  })

  it("차트 뒤 칸은 읽고, 차트 안 계열 값(NUMBER·LABEL)과 차트 안 하위 흐름은 칸으로 읽지 않는다", async () => {
    const chart = [chartObj(1), bof(0x0020), number(0, 5, 99), label(7, 0, "계열"), bof(0x0020), label(8, 0, "속 흐름"), EOF, label(9, 0, "속 뒤"), EOF]
    const got = await spans([...CELLS, ...chart, label(3, 0, "뒤 칸"), ...mergeCells([[1, 2, 0, 0]])])
    const texts = got.map(c => c[0])
    assert.ok(texts.includes("뒤 칸"))
    for (const t of ["99", "계열", "속 흐름", "속 뒤"]) assert.ok(!texts.includes(t), t)
    assert.deepEqual(got.find(c => c[0] === "가"), ["가", 1, 2])
  })

  it("EOF 가 빠진 차트는 시트 EOF 에서 끝나고 다음 시트를 삼키지 않는다", async () => {
    const r = await parse(makeXls([
      { name: "S", records: [...CELLS, chartObj(1), bof(0x0020), rec(0x1002, Buffer.alloc(16))] },
      { name: "T", records: [label(0, 0, "다음 시트"), label(0, 1, "값")] },
    ]))
    assert.ok(r.success)
    const tables = r.blocks.filter(b => b.type === "table").map(b => b.table!.cells.flat().map(c => c.text))
    assert.equal(tables.length, 2)
    assert.ok(tables[0].includes("구분") && !tables[0].includes("다음 시트"))
    assert.ok(tables[1].includes("다음 시트"))
  })

  it("차트가 아닌 BOF 에서는 종전처럼 멈춘다 (EOF 없는 시트가 뒤 흐름을 삼키지 않게)", async () => {
    const got = await spans([...CELLS, bof(0x0010), label(5, 0, "다음 흐름"), EOF, ...mergeCells([[1, 2, 0, 0]])])
    assert.ok(!got.some(c => c[0] === "다음 흐름"))
    assert.deepEqual(got.find(c => c[0] === "가"), ["가", 1, 1])
  })
})
