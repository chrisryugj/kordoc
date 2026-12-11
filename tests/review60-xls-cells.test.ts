/**
 * 60차 리뷰: XLS(BIFF8) 칸 추출(xls/cell.ts extractSheetCells)이 칸마다 RawCell 객체를 만들고, BIFF8 열 끝(256) 밖 칸과 표 칸 상한
 * (200만) 밖 칸도 다 만든 뒤에야 표로 펼 때 버렸다. MULRK 한 레코드(최대 65,535바이트)는 칸 10,920개를 6바이트씩 담아 입력 바이트의
 * 약 50배를 썼다. 메모 없는 시트에도 sheetNotes 가 모든 칸으로 "행,열" 키 Map 을 만들었다(256만 칸: 0.6초·힙 445MB).
 * 실측(RSS 최고): MULRK 250개(열 0~10919, 16.5MB) 953MB / 열 256 안 MULRK 2만 개(31MB) 2.2GB.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { extractSheetCells } from "../src/xls/cell.js"
import { sheetNotes } from "../src/xls/notes.js"
import { MAX_TABLE_CELLS } from "../src/table/builder.js"
import type { BiffRecord } from "../src/xls/record.js"

const CFB = createRequire(import.meta.url)("cfb")
const INDEX = fileURLToPath(new URL("../src/index.ts", import.meta.url))

const rec = (op: number, data: Buffer = Buffer.alloc(0)) => { const h = Buffer.alloc(4); h.writeUInt16LE(op, 0); h.writeUInt16LE(data.length, 2); return Buffer.concat([h, data]) }
const bof = (dt: number) => { const d = Buffer.alloc(16); d.writeUInt16LE(0x0600, 0); d.writeUInt16LE(dt, 2); return rec(0x0809, d) }
const EOF = rec(0x000a)
/** MULRK 몸: 행 row, 열 0 부터 count 칸(정수 RK, 값 = 열 + 1) */
function mulrkData(row: number, count: number): Buffer {
  const d = Buffer.alloc(4 + count * 6 + 2)
  d.writeUInt16LE(row, 0); d.writeUInt16LE(0, 2)
  for (let i = 0; i < count; i++) d.writeUInt32LE(((i + 1) << 2) | 2, 4 + i * 6 + 2)
  d.writeUInt16LE(count - 1, 4 + count * 6)
  return d
}
function xls(records: number, count: number): Buffer {
  const sheet = Buffer.concat([bof(0x0010), ...Array.from({ length: records }, (_, i) => rec(0x00bd, mulrkData(i, count))), EOF])
  const head = bof(0x0005)
  const bsLen = 4 + 8 + 4 // 레코드 머리 + 고정 8 + 이름 "S1" UTF-16
  const bs = Buffer.alloc(8); bs.writeUInt32LE(head.length + bsLen + EOF.length, 0); bs[6] = 2; bs[7] = 1
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/Workbook", Buffer.concat([head, rec(0x0085, Buffer.concat([bs, Buffer.from("S1", "utf16le")])), EOF, sheet]))
  return CFB.write(cfb, { type: "buffer" })
}

test("XLS: 열 256 밖 칸이 대부분인 16.5MB XLS 를 힙 256MB 에서 읽는다(밖 칸을 객체로 만들지 않는다)", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r60-xls-"))
  try {
    const f = join(dir, "mulrk.xls"), script = join(dir, "run.mjs")
    writeFileSync(f, xls(250, 10920))
    writeFileSync(script, [
      `import { readFileSync } from "node:fs"`,
      `const { parse } = await import(${JSON.stringify(INDEX)})`,
      `const b = readFileSync(${JSON.stringify(f)})`,
      `const r = await parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))`,
      `const t = r.blocks?.find(x => x.type === "table")?.table`,
      `console.log(JSON.stringify({ ok: r.success, rows: t?.rows, cols: t?.cols, last: t?.cells[0][t.cols - 1].text }))`,
    ].join("\n"))
    const r = spawnSync(process.execPath, ["--max-old-space-size=256", "--import", "tsx", script], { encoding: "utf-8", timeout: 120000 })
    assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ""} ${(r.stderr ?? "").split("\n").find(l => /heap|memory/i.test(l)) ?? ""}`)
    const out = JSON.parse(r.stdout.trim().split("\n").pop()!)
    assert.deepEqual(out, { ok: true, rows: 250, cols: 256, last: "256" })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("XLS: 시트 칸은 표 칸 상한까지만 담고(capped) 그 뒤 병합은 그대로 읽는다", () => {
  const r = (opcode: number, data: Buffer): BiffRecord => ({ opcode, data, offset: 0 })
  const rows = Math.ceil(MAX_TABLE_CELLS / 256) + 10
  const one = mulrkData(0, 256)
  const merge = Buffer.alloc(10); merge.writeUInt16LE(1, 0); merge.writeUInt16LE(0, 2); merge.writeUInt16LE(1, 4); merge.writeUInt16LE(0, 6); merge.writeUInt16LE(1, 8)
  const records: BiffRecord[] = [r(0x0809, Buffer.alloc(16))]
  for (let i = 0; i < rows; i++) { const d = Buffer.from(one); d.writeUInt16LE(i, 0); records.push(r(0x00bd, d)) }
  records.push(r(0x00e5, merge), r(0x000a, Buffer.alloc(0)))
  const { sheet } = extractSheetCells(records, 0, [])
  assert.equal(sheet.cells.length, MAX_TABLE_CELLS)
  assert.equal(sheet.capped, true)
  assert.equal(sheet.merges.length, 1)
  // 상한 밑이면 표지가 없다
  const small = extractSheetCells([records[0], records[1], records.at(-1)!], 0, [])
  assert.equal(small.sheet.cells.length, 256)
  assert.equal(small.sheet.capped, undefined)
})

test("XLS: 병합도 열 끝 밖은 버리고 표 칸 상한까지만 담는다(mergesCapped)", () => {
  const r = (opcode: number, data: Buffer): BiffRecord => ({ opcode, data, offset: 0 })
  const mergeRec = (ranges: Array<[number, number, number, number]>) => {
    const d = Buffer.alloc(2 + ranges.length * 8); d.writeUInt16LE(ranges.length, 0)
    ranges.forEach(([r1, r2, c1, c2], k) => { d.writeUInt16LE(r1, 2 + k * 8); d.writeUInt16LE(r2, 4 + k * 8); d.writeUInt16LE(c1, 6 + k * 8); d.writeUInt16LE(c2, 8 + k * 8) })
    return r(0x00e5, d)
  }
  const head = mergeRec([[0, 1, 300, 301], [0, 1, 1, 2]]) // 열 300 병합은 버린다
  const full = mergeRec(Array.from({ length: 1027 }, (_, k) => [k * 2, k * 2 + 1, 0, 1] as [number, number, number, number]))
  const records: BiffRecord[] = [r(0x0809, Buffer.alloc(16)), head]
  for (let i = 0; i < Math.ceil(MAX_TABLE_CELLS / 1027) + 2; i++) records.push(full)
  records.push(r(0x000a, Buffer.alloc(0)))
  const { sheet } = extractSheetCells(records, 0, [])
  assert.equal(sheet.merges.length, MAX_TABLE_CELLS)
  assert.equal(sheet.mergesCapped, true)
  assert.deepEqual(sheet.merges[0], { r1: 0, c1: 1, r2: 1, c2: 2 })
  const small = extractSheetCells([records[0], head, records.at(-1)!], 0, []).sheet
  assert.equal(small.merges.length, 1)
  assert.equal(small.mergesCapped, undefined)
})

test("XLS: 메모 없는 시트는 칸을 훑지 않는다(칸 Map 을 만들지 않는다)", () => {
  const records: BiffRecord[] = [{ opcode: 0x0809, data: Buffer.alloc(16), offset: 0 }, { opcode: 0x000a, data: Buffer.alloc(0), offset: 0 }]
  const untouchable = new Proxy([], { get() { throw new Error("칸을 훑었다") } })
  assert.deepEqual(sheetNotes(records, 0, untouchable as never), [])
})
