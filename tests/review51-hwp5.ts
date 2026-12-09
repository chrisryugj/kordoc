/** 51차 리뷰 HWP5·HWPX 표 칸 예산 시험 공용: 계단꼴 표·넓은 표를 HWP5 레코드와 HWPX 구역 XML 로 합성한다 */
import JSZip from "jszip"
import type { HwpRecord } from "../src/hwp5/record.js"
import { paraHeader, paraText, charShape, ctrlHeader, tableRec, listHeader } from "./fixtures/hwp5-records.js"
import { packHwp5 } from "./review48-hwp5.js"

/** 칸 글 표지 */
export const MARK = "zq"

/** 표 칸: 행·열 자리, 열 병합 수, 글 */
export interface Spot { row: number; col: number; cs?: number; text: string }

/** 계단꼴: 칸 k 를 행 k·열 min(k, 199) 에 둔다. 칸 n 개가 n 행 × 200 열 격자를 만든다 */
export const staircase = (n: number): Spot[] => Array.from({ length: n }, (_, k) => ({ row: k, col: Math.min(k, 199), text: MARK }))

/** 셀 수의 50배 격자(비율 상한 안): 머리 행 200칸 + 50열씩 병합한 4칸 행 rows 개 → 격자 (rows + 1) × 200 */
export function wideRows(rows: number): Spot[] {
  const out: Spot[] = []
  for (let c = 0; c < 200; c++) out.push({ row: 0, col: c, text: "hd" })
  for (let r = 1; r <= rows; r++) for (let k = 0; k < 4; k++) out.push({ row: r, col: k * 50, cs: 50, text: k === 0 ? MARK : "" })
  return out
}

/** 보통 표: rows × cols, 칸마다 "r행c열" 글 */
export const plain = (rows: number, cols: number): Spot[] =>
  Array.from({ length: rows * cols }, (_, k) => ({ row: Math.floor(k / cols), col: k % cols, text: `r${Math.floor(k / cols)}c${k % cols}` }))

const rowsOf = (spots: Spot[]): number => spots.reduce((n, s) => Math.max(n, s.row + 1), 0)
const colsOf = (spots: Spot[]): number => spots.reduce((n, s) => Math.max(n, s.col + (s.cs ?? 1)), 0)

/** HWP5: 문단 하나 = 표 하나(선언 행·열 수 = 칸이 쓰는 행·열 수) */
export function hwp5TablePara(spots: Spot[]): HwpRecord[] {
  const out: HwpRecord[] = [paraHeader(0), paraText(1, [{ ctrl: "tbl " }]), charShape(1, [[0, 0]]),
    ctrlHeader(1, "tbl ", { tac: false, w: 1000, h: 1000 }), tableRec(2, rowsOf(spots), colsOf(spots))]
  for (const s of spots) {
    out.push(listHeader(2, { col: s.col, row: s.row, cs: s.cs ?? 1, w: 1000, h: 1000 }), paraHeader(2))
    if (s.text) out.push(paraText(3, [s.text]), charShape(3, [[0, 0]]))
  }
  return out
}
export const hwp5Doc = (tables: Spot[][]): Buffer => packHwp5([tables.flatMap(t => hwp5TablePara(t))], { compressed: true })

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const hp = (inner: string): string => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`
const tc = (s: Spot): string => `<hp:tc borderFillIDRef="1"><hp:subList>${s.text ? hp(`<hp:t>${s.text}</hp:t>`) : ""}</hp:subList>` +
  `<hp:cellAddr colAddr="${s.col}" rowAddr="${s.row}"/><hp:cellSpan colSpan="${s.cs ?? 1}" rowSpan="1"/></hp:tc>`
/** HWPX 표 XML: 행마다 hp:tr (칸은 cellAddr 로 자리를 밝힌다) */
export function hwpxTable(spots: Spot[], inner = new Map<number, string>()): string {
  const byRow = new Map<number, string[]>()
  spots.forEach((s, k) => {
    const cell = inner.has(k) ? tc(s).replace("</hp:subList>", `${hp(inner.get(k)!)}</hp:subList>`) : tc(s)
    const row = byRow.get(s.row)
    if (row) row.push(cell)
    else byRow.set(s.row, [cell])
  })
  const trs = [...byRow.keys()].sort((a, b) => a - b).map(r => `<hp:tr>${byRow.get(r)!.join("")}</hp:tr>`).join("")
  return `<hp:tbl id="1" rowCnt="${rowsOf(spots)}" colCnt="${colsOf(spots)}"><hp:pos treatAsChar="0"/>${trs}</hp:tbl>`
}
export async function hwpxDoc(tablesXml: string[]): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip", { compression: "STORE" })
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${SEC_NS}>${tablesXml.map(t => hp(t)).join("")}</hs:sec>`)
  return await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}
