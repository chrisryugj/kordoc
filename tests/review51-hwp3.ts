/** 51차 리뷰 HWP3 시험 공용: 합성 HWP3 빌더(hwp3-structure.test.ts 와 같은 골격, 본문 압축 선택)와 표 모양 */
import { deflateRawSync } from "node:zlib"

export function buildHwp3(body: Buffer, compress = false): ArrayBuffer {
  const sig = Buffer.alloc(30)
  Buffer.from("HWP Document File V3.00", "ascii").copy(sig)
  const docInfo = Buffer.alloc(128)
  if (compress) docInfo[124] = 1 // 압축 플래그
  const file = Buffer.concat([sig, docInfo, Buffer.alloc(1008), compress ? deflateRawSync(body, { level: 9 }) : body])
  return new Uint8Array(file).buffer
}
export const PREAMBLE = Buffer.alloc(16) // 글꼴 7종 × 0 + 스타일 0
const END = Buffer.alloc(43) // 문단 리스트 끝 (char_count 0)

interface Piece { bytes: Buffer; hchars: number }
const text = (s: string): Piece => {
  const b = Buffer.alloc(s.length * 2)
  ;[...s].forEach((c, i) => b.writeUInt16LE(c.charCodeAt(0), i * 2))
  return { bytes: b, hchars: s.length }
}
export function para(...pieces: Piece[]): Buffer {
  const header = Buffer.alloc(43)
  header[0] = 1 // followPrev=1 → ParaShape 없음
  header.writeUInt16LE(pieces.reduce((s, p) => s + p.hchars, 0), 1)
  return Buffer.concat([header, ...pieces.map(p => p.bytes)])
}
export const list = (...paras: Buffer[]): Buffer => Buffer.concat([...paras, END])

export interface CellSpec { x: number; y: number; w: number; h: number; text?: string }
/** ch=10 표: 84 byte 정보 + 셀 정보 27 × n + 셀 문단 리스트 n + 캡션 리스트 */
export function table(cells: CellSpec[]): Piece {
  const info = Buffer.alloc(84)
  info[8] = 1 // 글자처럼 취급 아님
  info.writeUInt16LE(cells.length, 80)
  const cellInfo = Buffer.alloc(27 * cells.length)
  cells.forEach((c, k) => {
    cellInfo.writeUInt16LE(c.x, k * 27 + 4)
    cellInfo.writeUInt16LE(c.y, k * 27 + 6)
    cellInfo.writeUInt16LE(c.w, k * 27 + 8)
    cellInfo.writeUInt16LE(c.h, k * 27 + 10)
  })
  const lists = cells.map(c => (c.text ? list(para(text(c.text))) : END))
  const h = Buffer.alloc(8)
  h.writeUInt16LE(10, 0)
  h.writeUInt16LE(10, 6)
  return { bytes: Buffer.concat([h, info, cellInfo, ...lists, END]), hchars: 4 }
}

/** 표 n 개가 각각 문단 하나를 차지하는 문서 */
export const docOfTables = (tables: CellSpec[][], compress = false): ArrayBuffer =>
  buildHwp3(Buffer.concat([PREAMBLE, list(...tables.map(t => para(table(t))))]), compress)

/** 셀 글 표지. 문자 스트림은 조합형이라 빌더는 ASCII 글만 쓴다 */
export const MARK = "zq"

/** 계단꼴 표: 셀마다 왼쪽 변 x·위쪽 변 y 가 하나씩 다르다. 셀 n 개가 행 경계 n·열 경계 n 을 만든다 */
export const staircase = (n: number): CellSpec[] => Array.from({ length: n }, (_, k) => ({ x: k, y: k, w: 1, h: 1, text: MARK }))

/** 셀 수의 50배 격자(비율 상한 안): 머리 행 200칸 + 4칸씩 rows 줄 → 격자 (rows + 1) × 200 */
export function wideRows(rows: number): CellSpec[] {
  const cells: CellSpec[] = []
  for (let c = 0; c < 200; c++) cells.push({ x: c, y: 0, w: 1, h: 1, text: "hd" })
  for (let r = 1; r <= rows; r++) for (let k = 0; k < 4; k++) cells.push({ x: k * 50, y: r, w: 50, h: 1, text: k === 0 ? MARK : "" })
  return cells
}
