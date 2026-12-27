/**
 * BIFF8 Worksheet 서브스트림의 셀 레코드 → RawCell 변환.
 *
 * 처리 대상: Number, RK, MulRk, LabelSst, BoolErr, Formula(+String), Label, Blank, MulBlank, MergeCells
 * 무시: Row 메타, GUTS, Header/Footer, Window 등
 *
 * 참조: docs/biff8-spec.md §3.4, §3.5
 */

import { escapeLiteralTags, tidyScriptTags, wrapScript } from "../script-tags.js"
import type { SstRun } from "./sst.js"
import { escapeLiteralDollar, MAX_TABLE_CELLS } from "../table/builder.js"
import { ALL_CELLS, markCell, type HidingStyles, type SheetHides, type ValueKind } from "../xlsx/invisible.js"
import {
  OP_NUMBER,
  OP_RK,
  OP_MULRK,
  OP_LABELSST,
  OP_LABEL,
  OP_FORMULA,
  OP_STRING,
  OP_BOOLERR,
  OP_BLANK,
  OP_MULBLANK,
  OP_MERGECELLS,
  OP_SHRFMLA,
  OP_ARRAY,
  OP_HLINK,
  OP_ROW,
  OP_COLINFO,
  OP_CONDFMT,
  OP_CONDFMT12,
  OP_BKHIM,
  OP_BOF,
  OP_EOF,
  DT_CHART,
  OP_CONTINUE,
  decodeMulRk,
  decodeRk,
  readCellHeader,
  type BiffRecord,
  type CellHeader,
} from "./record.js"
import { decodeUtf16Le, decodeCompressed } from "./encoding.js"
import { decodeHLink, hyperlinkRgce } from "./hlink.js"
import type { SheetLink } from "../xlsx/sheet-links.js"

export type CellValue = string | number | boolean | null

export interface RawCell {
  row: number
  col: number
  value: CellValue
}

export interface MergeRange {
  r1: number
  c1: number
  r2: number
  c2: number
}

export interface RawSheet {
  /** 시트 시작 BOF의 절대 오프셋 */
  bofOffset: number
  cells: RawCell[]
  merges: MergeRange[]
  /** 칸이 표 칸 상한(MAX_TABLE_CELLS)에 닿아 뒤 칸을 담지 않았다 */
  capped?: boolean
  /** 병합이 표 칸 상한에 닿아 뒤 병합을 담지 않았다 */
  mergesCapped?: boolean
  /** 칸 하이퍼링크(HLink): 링크를 건 칸 범위와 거르기 전 바깥 주소, 레코드 차례대로 */
  links?: SheetLink[]
}

/** BIFF8 열 끝(IV): 그 밖 좌표는 손상 레코드다. 시트 칸은 표 열 상한(200)이 아니라 칸 예산으로 막는다(xlsx/sheet-blocks) */
export const BIFF8_COLS = 256

/** BIFF8 표준 에러 코드 → 표시 문자열 */
function errorCodeToText(code: number): string {
  switch (code) {
    case 0x00:
      return "#NULL!"
    case 0x07:
      return "#DIV/0!"
    case 0x0f:
      return "#VALUE!"
    case 0x17:
      return "#REF!"
    case 0x1d:
      return "#NAME?"
    case 0x24:
      return "#NUM!"
    case 0x2a:
      return "#N/A"
    default:
      return `#ERR${code}`
  }
}

/**
 * BIFF8 Label 레코드의 단순 문자열 디코딩.
 * 구조: row(2) col(2) ixfe(2) cch(2) flags(1) rgb(...)
 * - flags bit 0: 1=UTF-16LE, 0=compressed
 */
function decodeLabelString(data: Buffer): string {
  if (data.length < 9) return ""
  const cch = data.readUInt16LE(6)
  const flags = data.readUInt8(8)
  const highByte = (flags & 0x01) !== 0
  const start = 9

  if (highByte) {
    const end = Math.min(start + cch * 2, data.length)
    return decodeUtf16Le(data.subarray(start, end))
  } else {
    const end = Math.min(start + cch, data.length)
    // compressed → utf16 패딩 후 디코딩
    const slice = data.subarray(start, end)
    const padded = Buffer.alloc(slice.length * 2)
    for (let i = 0; i < slice.length; i++) padded[i * 2] = slice[i]
    return decodeUtf16Le(padded)
  }
}

/**
 * Formula 레코드의 결과값 디코딩.
 *   val 8바이트:
 *     val[6..8] == 0xFFFF 이고:
 *       val[0]=0x00: 결과가 문자열 → 직후 String 레코드 참조
 *       val[0]=0x01: boolean → val[2] (0/1)
 *       val[0]=0x02: error → val[2]
 *       val[0]=0x03: empty
 *     그 외: double로 해석
 *
 * 반환:
 *   - 문자열 결과 신호: { kind: 'stringRef' }
 *   - 그 외: { kind: 'value', value: ... }
 */
type FormulaResult =
  | { kind: "stringRef" }
  | { kind: "value"; value: CellValue }

function decodeFormulaResult(val: Buffer): FormulaResult {
  if (val.length < 8) return { kind: "value", value: null }
  const tail = val.readUInt16LE(6)
  if (tail === 0xffff) {
    const code = val.readUInt8(0)
    if (code === 0x00) return { kind: "stringRef" }
    if (code === 0x01) return { kind: "value", value: val.readUInt8(2) === 1 }
    if (code === 0x02) return { kind: "value", value: errorCodeToText(val.readUInt8(2)) }
    return { kind: "value", value: null } // empty
  }
  return { kind: "value", value: val.readDoubleLE(0) }
}

/** 글자 폭(wide = UTF-16LE, 아니면 1바이트)대로 많아야 n 글자 */
function readChars(body: Buffer, wide: boolean, n: number): string {
  return wide ? decodeUtf16Le(body.subarray(0, Math.min(body.length, n * 2))) : decodeCompressed(body.subarray(0, Math.min(body.length, n)))
}

/**
 * Formula 직후의 String 레코드(records[at])에서 결과 문자열 디코딩. last 는 읽은 마지막 레코드(뒤 CONTINUE 까지).
 * 구조: cch(2) flags(1) rgb(...). 글이 레코드 한도(8,224바이트)를 넘으면 뒤 CONTINUE 에 이어지고, 조각마다 첫 바이트가
 * 그 조각의 글자 폭이다. 종전엔 첫 레코드만 읽어 20,000자 결과가 경고 없이 4,110자로 잘렸다
 */
function decodeFormulaString(records: BiffRecord[], at: number): { text: string; last: number } {
  const data = records[at].data
  if (data.length < 3) return { text: "", last: at }
  const cch = data.readUInt16LE(0)
  let text = readChars(data.subarray(3), (data[2] & 0x01) !== 0, cch)
  let last = at
  while (text.length < cch && records[last + 1]?.opcode === OP_CONTINUE && records[last + 1].data.length > 0) {
    const d = records[++last].data
    text += readChars(d.subarray(1), (d[0] & 0x01) !== 0, cch - text.length)
  }
  return { text, last }
}

/** SST 글 → 칸 글: 리터럴 $·태그 모양 글자를 이스케이프하고, 첨자 run 이 있으면 run 조각마다 <sup>·<sub> 로 감싼다 */
function sstCellText(text: string, runs: SstRun[] | undefined): string {
  const esc = (t: string) => escapeLiteralTags(escapeLiteralDollar(t))
  if (!runs) return esc(text)
  let out = esc(text.slice(0, runs[0][0]))
  for (let k = 0; k < runs.length; k++) {
    const end = k + 1 < runs.length ? runs[k + 1][0] : text.length
    out += wrapScript(esc(text.slice(runs[k][0], end)), runs[k][1])
  }
  return tidyScriptTags(out)
}

/**
 * 단일 Worksheet 서브스트림 (BOF~EOF) 의 셀 레코드 추출.
 * @param records 전체 레코드 배열
 * @param bofIndex 본 시트 BOF의 records 인덱스
 * @param sst 디코딩된 SST
 * @param convertNum 숫자 셀 변환 훅 (날짜 서식 xf → ISO 문자열) — 미지정 시 숫자 그대로
 * @param look 글을 안 보이게 하는 서식과, 이 시트에서 안 보이는 것을 모을 곳
 * @returns RawSheet — 다음 시트로 넘어갈 수 있는 endIndex 포함
 */
export function extractSheetCells(
  records: BiffRecord[],
  bofIndex: number,
  sst: string[],
  convertNum?: (n: number, ixfe: number) => CellValue,
  sstRuns?: Map<number, SstRun[]>,
  look?: { styles: HidingStyles; hides: SheetHides },
): { sheet: RawSheet; endIndex: number } {
  const cells: RawCell[] = []
  const merges: MergeRange[] = []
  const links: SheetLink[] = []
  const formulaLinks: SheetLink[] = [] // HYPERLINK 수식 칸의 주소: 한 칸에 둘 다 있으면 HLink 를 쓰게 뒤에 붙인다(XLSX 와 같다)
  const bofOffset = records[bofIndex].offset
  // 이스케이프한 SST 글: 같은 문자열을 가리키는 칸은 한 글을 같이 쓴다($·< 가 든 문자열을 칸마다 새로 만들면 칸 수만큼 곱으로 커졌다)
  const escapedSst = new Map<number, string>()
  // 칸은 BIFF8 열 끝 안만, 시트마다 표 칸 상한까지만 담는다. 종전엔 밖 칸도 객체로 다 만든 뒤 표로 펼 때 버려, MULRK 레코드
  // (칸 10,920개)로 된 16.5MB XLS 가 RSS 953MB, 열 256 안 칸만 31MB 면 2.2GB 였다. 상한에 닿으면 뒤 칸은 건너뛰고 병합만 더 읽는다
  let capped = false, mergesCapped = false
  const add = ({ row, col, ixfe }: CellHeader, value: CellValue, kind: ValueKind, isst?: number): void => {
    if (col >= BIFF8_COLS) return
    if (cells.length >= MAX_TABLE_CELLS) { capped = true; return }
    cells.push({ row, col, value })
    const xf = look?.styles.xfs.get(ixfe), runs = isst === undefined ? undefined : look?.styles.runs.get(isst)
    if (look && (xf || runs) && value !== null && value !== "") markCell(look.hides, row, col, xf, kind, runs)
  }

  let i = bofIndex + 1
  while (i < records.length) {
    const rec = records[i]
    if (rec.opcode === OP_EOF) {
      i++
      break
    }
    if (rec.opcode === OP_BOF) {
      // 칸에 띄운 차트는 시트 흐름 가운데의 차트 하위 흐름(BOF dt=0x20 … EOF)이다([MS-XLS] 2.1.7.20.5·2.1.7.20.6 OBJ = Obj *Continue *CHART).
      // 제 EOF 까지 건너뛴다: 그 뒤에 병합(MergeCells)이 온다. 종전엔 여기서 멈춰 차트가 든 시트의 병합이 다 빠졌다
      if (rec.data.length >= 4 && rec.data.readUInt16LE(2) === DT_CHART) {
        let depth = 0
        for (i++; i < records.length; i++) {
          if (records[i].opcode === OP_BOF) depth++
          else if (records[i].opcode === OP_EOF && depth-- === 0) break
        }
        i++
        continue
      }
      // 그 밖의 새 서브스트림 시작(EOF 없이 다음 시트) — 안전장치
      break
    }

    switch (rec.opcode) {
      case OP_NUMBER: {
        const h = readCellHeader(rec.data)
        if (h && rec.data.length >= 14) {
          const n = rec.data.readDoubleLE(6)
          add(h, convertNum ? convertNum(n, h.ixfe) : n, "number")
        }
        break
      }
      case OP_RK: {
        const h = readCellHeader(rec.data)
        if (h && rec.data.length >= 10) {
          const n = decodeRk(rec.data.readInt32LE(6))
          add(h, convertNum ? convertNum(n, h.ixfe) : n, "number")
        }
        break
      }
      case OP_MULRK: {
        const m = decodeMulRk(rec.data, BIFF8_COLS)
        if (m) {
          for (const c of m.cells) {
            add({ row: m.row, col: c.col, ixfe: c.ixfe }, convertNum ? convertNum(c.value, c.ixfe) : c.value, "number")
          }
        }
        break
      }
      case OP_LABELSST: {
        const h = readCellHeader(rec.data)
        if (h && rec.data.length >= 10) {
          const isst = rec.data.readUInt32LE(6)
          let value = escapedSst.get(isst)
          if (value === undefined) escapedSst.set(isst, (value = sstCellText(sst[isst] ?? "", sstRuns?.get(isst)))) // 태그 모양 글자 "<sub>" 는 \<sub> (#122)
          add(h, value, "text", isst)
        }
        break
      }
      case OP_LABEL: {
        const h = readCellHeader(rec.data)
        if (h) {
          add(h, escapeLiteralTags(escapeLiteralDollar(decodeLabelString(rec.data))), "text")
        }
        break
      }
      case OP_FORMULA: {
        const h = readCellHeader(rec.data)
        if (h && rec.data.length >= 14) {
          const result = decodeFormulaResult(rec.data.subarray(6, 14))
          // 수식 토큰(CellParsedFormula [MS-XLS] 2.5.198.3): cce(2) · rgce(cce)
          const link = rec.data.length > 22 && formulaLinks.length < MAX_TABLE_CELLS && h.col < BIFF8_COLS
            ? hyperlinkRgce(rec.data.subarray(22, 22 + rec.data.readUInt16LE(20))) : null
          if (link && !link.target.startsWith("#")) formulaLinks.push({ row: h.row, col: h.col, target: link.target })
          if (result.kind === "stringRef") {
            // 직후 String 레코드 찾기 — 공유수식 첫 셀은 ShrFmla/Array가 개재하므로 skip 탐색
            let j = i + 1
            while (j < records.length && (records[j].opcode === OP_SHRFMLA || records[j].opcode === OP_ARRAY)) j++
            const next = records[j]
            if (next && next.opcode === OP_STRING) {
              const { text, last } = decodeFormulaString(records, j)
              add(h, escapeLiteralTags(escapeLiteralDollar(text)), "text")
              i = last // String 레코드(와 이어진 CONTINUE)까지 건너뛰기
            } else {
              add(h, "", "text")
            }
          } else {
            // 결과가 빈 글로 남은 칸(계산한 적 없음)도 HYPERLINK 의 결과는 둘째 인자 그대로라 상수면 화면 글을 안다
            const v = result.value ?? (link?.label ? escapeLiteralTags(escapeLiteralDollar(link.label)) : null)
            // 값으로 온 글은 오류 값이다(글 결과는 위의 String 레코드로 온다). HYPERLINK 의 상수 글만 글이다
            add(h, convertNum && typeof v === "number" ? convertNum(v, h.ixfe) : v, typeof v === "number" ? "number" : result.value === null ? "text" : "other")
          }
        }
        break
      }
      case OP_BOOLERR: {
        const h = readCellHeader(rec.data)
        if (h && rec.data.length >= 8) {
          const v = rec.data.readUInt8(6)
          const isErr = rec.data.readUInt8(7) === 1
          add(h, isErr ? errorCodeToText(v) : v === 1, "other")
        }
        break
      }
      case OP_BLANK:
      case OP_MULBLANK: {
        // 빈 셀은 결과 그리드에서 자연 처리됨 — 명시적 추가 안 함
        break
      }
      case OP_MERGECELLS: {
        // [cmcs u16][Ref8U[cmcs] (각 8바이트: rwFirst rwLast colFirst colLast)]
        if (rec.data.length >= 2) {
          const cmcs = rec.data.readUInt16LE(0)
          let off = 2
          for (let k = 0; k < cmcs && off + 8 <= rec.data.length; k++) {
            const r1 = rec.data.readUInt16LE(off)
            const r2 = rec.data.readUInt16LE(off + 2)
            const c1 = rec.data.readUInt16LE(off + 4)
            const c2 = rec.data.readUInt16LE(off + 6)
            off += 8
            // 칸처럼 열 끝 밖 병합은 버리고 표 칸 상한까지만 담는다(병합 하나가 칸 하나를 머리로 가지므로 그 밖은 쓰이지 않는다).
            // 종전엔 레코드마다 병합 1,027개를 다 객체로 만들어 8.3MB XLS(병합 102만 개)가 RSS 342MB 로, 크기에 비례해 늘었다
            if (c1 >= BIFF8_COLS) continue
            if (merges.length >= MAX_TABLE_CELLS) { mergesCapped = true; break }
            merges.push({ r1, c1, r2, c2 })
          }
        }
        break
      }
      case OP_HLINK: {
        // 칸 하이퍼링크: 칸 읽기와 같은 걸음에서 모은다(링크 칸은 칸 상한 안만 쓰이므로 링크도 그 수까지)
        const l = links.length < MAX_TABLE_CELLS ? decodeHLink(rec.data) : null
        if (l && l.col < BIFF8_COLS) links.push({ row: l.row, col: l.col, endRow: l.endRow, endCol: l.endCol, target: l.url, ...(l.location ? { location: l.location } : {}) })
        break
      }
      // 보이지 않는 글(xlsx/invisible.ts): 숨긴 행·열과, 흰 글자를 보이게 하는 칠(조건부 서식의 범위, 시트 배경 그림)
      case OP_ROW:
        if (look && rec.data.length >= 14 && rec.data.readUInt16LE(12) & 0x20) look.hides.rows.add(rec.data.readUInt16LE(0))
        break
      case OP_COLINFO:
        if (look && rec.data.length >= 10 && rec.data.readUInt16LE(8) & 0x01) look.hides.cols.push([rec.data.readUInt16LE(0), rec.data.readUInt16LE(2)])
        break
      case OP_CONDFMT:
      case OP_CONDFMT12: {
        // refBound(rwFirst rwLast colFirst colLast): CondFmt 는 ccf(2)·플래그(2) 뒤, CondFmt12 는 그 앞에 머리 12바이트가 더 있다
        const at = rec.opcode === OP_CONDFMT ? 4 : 16
        if (!look || rec.data.length < at + 8) break
        const [r1, r2, c1, c2] = [0, 2, 4, 6].map(k => rec.data.readUInt16LE(at + k))
        look.hides.painted.push({ r1, c1, r2, c2 })
        break
      }
      case OP_BKHIM:
        look?.hides.painted.push(ALL_CELLS)
        break
      default:
        // 무시 (Window, GUTS, etc)
        break
    }

    i++
  }

  for (const l of formulaLinks) links.push(l)
  return {
    sheet: { bofOffset, cells, merges, ...(links.length ? { links } : {}), ...(capped ? { capped } : {}), ...(mergesCapped ? { mergesCapped } : {}) },
    endIndex: i,
  }
}
