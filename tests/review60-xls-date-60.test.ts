/**
 * 60차 리뷰: 1900 체계 날짜 시리얼 59 와 60 이 둘 다 1900-02-28 로 나왔다. 엑셀은 60 을 있다고 치는 1900-02-29 로 보인다.
 * XLS·XLSX 가 같은 dateSerialToIso 를 쓰므로 둘 다 엑셀 화면처럼 1900-02-29 로 낸다(앞뒤 시리얼과 1904 체계는 그대로)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { dateSerialToIso } from "../src/xlsx/parser.js"
import { parse } from "../src/index.js"

const CFB = createRequire(import.meta.url)("cfb")

test("날짜 시리얼 60 은 1900-02-29(59·61 과 1904 체계는 그대로)", () => {
  assert.equal(dateSerialToIso(59, false, "date"), "1900-02-28")
  assert.equal(dateSerialToIso(60, false, "date"), "1900-02-29")
  assert.equal(dateSerialToIso(60.5, false, "datetime"), "1900-02-29T12:00:00")
  assert.equal(dateSerialToIso(59.75, false, "datetime"), "1900-02-28T18:00:00")
  assert.equal(dateSerialToIso(61, false, "date"), "1900-03-01")
  assert.equal(dateSerialToIso(60.9999999999, false, "datetime"), "1900-03-01T00:00:00")
  assert.equal(dateSerialToIso(60, true, "date"), "1904-03-01")
})

test("XLS: 날짜 서식 칸의 시리얼 59·60 이 다른 날짜로 나온다", async () => {
  const rec = (op: number, data: Buffer = Buffer.alloc(0)) => { const h = Buffer.alloc(4); h.writeUInt16LE(op, 0); h.writeUInt16LE(data.length, 2); return Buffer.concat([h, data]) }
  const bof = (dt: number) => { const d = Buffer.alloc(16); d.writeUInt16LE(0x0600, 0); d.writeUInt16LE(dt, 2); return rec(0x0809, d) }
  const EOF = rec(0x000a)
  const number = (row: number, v: number) => { const d = Buffer.alloc(14); d.writeUInt16LE(row, 0); d.writeUInt16LE(1, 4); d.writeDoubleLE(v, 6); return rec(0x0203, d) }
  const xf = (ifmt: number) => { const x = Buffer.alloc(20); x.writeUInt16LE(ifmt, 2); return rec(0x00e0, x) }
  const head = Buffer.concat([bof(0x0005), xf(0), xf(14)]) // XF 1 = 내장 날짜 서식 14
  const bs = Buffer.alloc(8); bs[6] = 2; bs[7] = 1
  const bsRec = rec(0x0085, Buffer.concat([bs, Buffer.from("S1", "utf16le")]))
  bsRec.writeUInt32LE(head.length + bsRec.length + EOF.length, 4)
  const sheet = Buffer.concat([bof(0x0010), number(0, 59), number(1, 60), number(2, 61), EOF])
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/Workbook", Buffer.concat([head, bsRec, EOF, sheet]))
  const buf: Buffer = CFB.write(cfb, { type: "buffer" })
  const r = await parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
  assert.ok(r.success)
  const cells = r.blocks.find(b => b.type === "table")!.table!.cells.map(row => row[0].text)
  assert.deepEqual(cells, ["1900-02-28", "1900-02-29", "1900-03-01"])
})
