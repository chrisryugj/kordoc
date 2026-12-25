/** 51차 리뷰 XLS 시험 공용: 합성 BIFF8 통합 문서 빌더(시트 여러 개, cfb 로 Workbook 스트림을 감싼다) */
import { createRequire } from "node:module"

interface CfbDoc { [key: string]: unknown }
const require = createRequire(import.meta.url)
const CFB: {
  utils: { cfb_new(): CfbDoc; cfb_add(cfb: CfbDoc, path: string, data: Buffer): void }
  write(cfb: CfbDoc, opts: { type: "buffer" }): Buffer
} = require("cfb")

export function rec(opcode: number, data: Buffer = Buffer.alloc(0)): Buffer {
  const h = Buffer.alloc(4)
  h.writeUInt16LE(opcode, 0)
  h.writeUInt16LE(data.length, 2)
  return Buffer.concat([h, data])
}
function bof(dt: number): Buffer {
  const d = Buffer.alloc(16)
  d.writeUInt16LE(0x0600, 0)
  d.writeUInt16LE(dt, 2)
  return rec(0x0809, d)
}
const EOF = rec(0x000a)

/** LABEL(0x0204): row col ixfe cch flags(1=UTF-16) 글 */
export function label(row: number, col: number, text: string): Buffer {
  const d = Buffer.alloc(9)
  d.writeUInt16LE(row, 0)
  d.writeUInt16LE(col, 2)
  d.writeUInt16LE(text.length, 6)
  d[8] = 1
  return rec(0x0204, Buffer.concat([d, Buffer.from(text, "utf16le")]))
}
/** BLANK(0x0201): 글 없는 칸 (서식만) */
export function blank(row: number, col: number): Buffer {
  const d = Buffer.alloc(6)
  d.writeUInt16LE(row, 0)
  d.writeUInt16LE(col, 2)
  return rec(0x0201, d)
}
/** MERGECELLS(0x00E5): 범위 [r1, r2, c1, c2] 목록 (레코드 하나에 1,024개까지) */
export function mergeCells(ranges: Array<[number, number, number, number]>): Buffer[] {
  const out: Buffer[] = []
  for (let k = 0; k < ranges.length; k += 1024) {
    const part = ranges.slice(k, k + 1024)
    const d = Buffer.alloc(2 + 8 * part.length)
    d.writeUInt16LE(part.length, 0)
    part.forEach((r, i) => r.forEach((v, j) => d.writeUInt16LE(v, 2 + i * 8 + j * 2)))
    out.push(rec(0x00e5, d))
  }
  return out
}
/** BoundSheet8: lbPlyPos(4) hsState(1) dt(1) cch(1) flags(1=UTF-16) 이름 */
function boundSheet(name: string, pos: number, state = 0): Buffer {
  const d = Buffer.alloc(8)
  d.writeUInt32LE(pos, 0)
  d[4] = state
  d[6] = name.length
  d[7] = 1
  return rec(0x0085, Buffer.concat([d, Buffer.from(name, "utf16le")]))
}

/** NUMBER(0x0203): ixfe 서식의 숫자 칸 */
export function number(row: number, col: number, value: number, ixfe = 0): Buffer {
  const d = Buffer.alloc(14)
  d.writeUInt16LE(row, 0)
  d.writeUInt16LE(col, 2)
  d.writeUInt16LE(ixfe, 4)
  d.writeDoubleLE(value, 6)
  return rec(0x0203, d)
}
/** 사용자 숫자 서식 목록 → FORMAT(0x041E)·XF(0x00E0) 레코드. XF 0 은 일반, XF k 는 codes[k-1] */
export function formats(codes: string[]): Buffer[] {
  const format = codes.map((code, k) => {
    const d = Buffer.alloc(5)
    d.writeUInt16LE(164 + k, 0)
    d.writeUInt16LE(code.length, 2)
    d[4] = 1
    return rec(0x041e, Buffer.concat([d, Buffer.from(code, "utf16le")]))
  })
  const xf = [0, ...codes.map((_, k) => 164 + k)].map(ifmt => { const d = Buffer.alloc(20); d.writeUInt16LE(ifmt, 2); return rec(0x00e0, d) })
  return [...format, ...xf]
}

/** 시트마다 셀 레코드 목록 → XLS 파일 바이트 (Globals: BOF·globals·BoundSheet8·EOF, 시트: BOF·레코드·EOF) */
export function makeXls(sheets: Array<{ name: string; records: Buffer[]; state?: number }>, globals: Buffer[] = []): ArrayBuffer {
  const head = Buffer.concat([bof(0x0005), ...globals])
  const bodies = sheets.map(s => Buffer.concat([bof(0x0010), ...s.records, EOF]))
  let pos = head.length + sheets.reduce((n, s) => n + boundSheet(s.name, 0).length, 0) + EOF.length
  const bounds = sheets.map((s, i) => { const b = boundSheet(s.name, pos, s.state); pos += bodies[i].length; return b })
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/Workbook", Buffer.concat([head, ...bounds, EOF, ...bodies]))
  const out = CFB.write(cfb, { type: "buffer" })
  return new Uint8Array(out).buffer
}
