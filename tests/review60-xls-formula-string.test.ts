/**
 * 60차 리뷰: XLS 수식 결과 문자열(FORMULA 뒤 STRING 레코드)은 레코드 한도(8,224바이트)를 넘으면 뒤 CONTINUE 에 이어지는데,
 * 첫 레코드만 읽어 20,000자 결과가 경고 없이 4,110자로 잘렸다. CONTINUE 조각은 첫 바이트가 그 조각의 글자 폭이다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { extractSheetCells } from "../src/xls/cell.js"
import type { BiffRecord } from "../src/xls/record.js"

const r = (opcode: number, data: Buffer): BiffRecord => ({ opcode, data, offset: 0 })
const cellHead = (row: number, col: number, size: number) => { const d = Buffer.alloc(size); d.writeUInt16LE(row, 0); d.writeUInt16LE(col, 2); return d }

test("XLS: 수식 결과 문자열을 CONTINUE 조각까지 이어 읽는다(조각마다 글자 폭을 다시 본다)", () => {
  const a = "가".repeat(4110), b = "a".repeat(5000), c = "나".repeat(10890)
  const formula = cellHead(0, 0, 22); formula[6] = 0x00; formula.writeUInt16LE(0xffff, 12) // 결과 = 문자열(뒤 STRING)
  const strHead = Buffer.alloc(3); strHead.writeUInt16LE(a.length + b.length + c.length, 0); strHead[2] = 1
  const label = cellHead(1, 0, 9); label.writeUInt16LE(4, 6); label[8] = 1
  const records = [
    r(0x0809, Buffer.alloc(16)),
    r(0x0006, formula),
    r(0x0207, Buffer.concat([strHead, Buffer.from(a, "utf16le")])), // 3 + 8,220바이트
    r(0x003c, Buffer.concat([Buffer.from([0]), Buffer.from(b, "latin1")])), // 1바이트 글자 조각
    r(0x003c, Buffer.concat([Buffer.from([1]), Buffer.from(c.slice(0, 4000), "utf16le")])),
    r(0x003c, Buffer.concat([Buffer.from([1]), Buffer.from(c.slice(4000), "utf16le")])),
    r(0x0204, Buffer.concat([label, Buffer.from("다음 칸", "utf16le")])),
    r(0x000a, Buffer.alloc(0)),
  ]
  const { sheet } = extractSheetCells(records, 0, [])
  assert.equal(sheet.cells.length, 2)
  const v = sheet.cells[0].value as string
  assert.equal(v.length, 20000)
  assert.ok(v === a + b + c, "이은 글이 원문과 같다")
  assert.deepEqual(sheet.cells[1], { row: 1, col: 0, value: "다음 칸" })
})

test("XLS: 한 레코드에 다 든 수식 결과 문자열은 종전과 같다", () => {
  const formula = cellHead(0, 0, 22); formula.writeUInt16LE(0xffff, 12)
  const s = Buffer.alloc(3); s.writeUInt16LE(5, 0)
  const records = [r(0x0809, Buffer.alloc(16)), r(0x0006, formula), r(0x0207, Buffer.concat([s, Buffer.from("hello", "latin1")])), r(0x000a, Buffer.alloc(0))]
  assert.deepEqual(extractSheetCells(records, 0, []).sheet.cells, [{ row: 0, col: 0, value: "hello" }])
})
