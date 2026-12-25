/**
 * XLS (BIFF8) 파서 — Workbook 스트림 → IRBlock[].
 *
 * 흐름:
 *   1. cfb-lenient로 OLE2 컨테이너 → "Workbook" 스트림 추출
 *   2. readRecords로 BIFF 레코드 시퀀스 파싱
 *   3. Globals 서브스트림: BoundSheet8 수집 + SST 디코딩
 *   4. 각 시트 BOF 인덱스 찾기 → extractSheetCells
 *   5. RawSheet → heading + IRTable 블록 변환
 *
 * 참조: docs/biff8-spec.md
 */

import type {
  IRBlock,
  MemoNote,
  DocumentMetadata,
  InternalParseResult,
  ParseOptions,
  ParseWarning,
} from "../types.js"
import { KordocError } from "../utils.js"
import { parsePageRange } from "../page-range.js"
import { blocksToMarkdown, MAX_TABLE_CELLS, type TableCellBudget } from "../table/builder.js"
import { parseLenientCfb } from "../hwp5/cfb-lenient.js"
import { summaryInfoMetadata } from "../hwp5/summary-info.js"
import {
  readRecords,
  decodeBof,
  MAX_RECORDS,
  OP_BOF,
  OP_EOF,
  OP_BOUNDSHEET8,
  OP_FILEPASS,
  OP_CODEPAGE,
  OP_DATE1904,
  OP_FORMAT,
  OP_XF, OP_FONT, OP_PALETTE,
  DT_GLOBALS,
  DT_WORKSHEET,
  type BiffRecord,
} from "./record.js"
import { decodeSSTRuns, type SstRun } from "./sst.js"
import type { ScriptKind } from "../script-tags.js"
import { extractSheetCells, BIFF8_COLS, type RawSheet, type CellValue } from "./cell.js"
import { decodeUtf16Le } from "./encoding.js"
import { dateKindOfFmt, dateSerialToIso, digitFormat, percentDecimals, percentText, type DateKind, type DigitFormat, type PercentDigits } from "../xlsx/parser.js"
import { MAX_SHEET_TEXT, MAX_SHEETS, sheetCapWarning, sheetToBlocks, type SheetTextBudget } from "../xlsx/sheet-blocks.js"
import { sheetNotes, sheetTextObjects } from "./notes.js"
import { sheetPictureBlocks, workbookPictures } from "./pictures.js"
import { recordBudget } from "../ppt/record.js"
import { linkSheetCells } from "../xlsx/sheet-links.js"
import { locateMemoBlocks } from "../memo-notes.js"
import { invisibleLog, reportInvisible, type InvisibleLog } from "../invisible-text.js"
import { hiddenTexts, invisibleCells, noteSheetInvisible, sheetHides, type SheetHides } from "../xlsx/invisible.js"
import { fontAt, xlsHiding, type XlsHiding } from "./invisible.js"

/** 문서 정보 스트림에서 읽는 바이트 상한: 제목·지은이·날짜는 앞쪽에 있고 뒤는 미리보기 그림이다 */
const MAX_SUMMARY_BYTES = 1024 * 1024

// ─── BoundSheet8 ─────────────────────────────────

interface BoundSheet {
  name: string
  /** Workbook 스트림 절대 오프셋 — 본 시트 BOF 위치 */
  lbPlyPos: number
  /** 0=Worksheet, 1=Chart, 2=Macro */
  dt: number
  /** 숨긴 시트(hsState 1 = 숨김, 2 = 아주 숨김) */
  hidden: boolean
}

/**
 * BoundSheet8 레코드 디코딩.
 * 구조: lbPlyPos(4) hsState(1) dt(1) stName(ShortXLUnicodeString)
 *   ShortXLUnicodeString: cch(1) flags(1) chars(...)
 *   flags bit 0: 1=UTF-16LE, 0=compressed
 */
function decodeBoundSheet(data: Buffer): BoundSheet | null {
  if (data.length < 8) return null
  const lbPlyPos = data.readUInt32LE(0)
  const hidden = (data.readUInt8(4) & 0x03) !== 0
  const dt = data.readUInt8(5)
  const cch = data.readUInt8(6)
  const flags = data.readUInt8(7)
  const highByte = (flags & 0x01) !== 0
  const start = 8

  let name: string
  if (highByte) {
    const end = Math.min(start + cch * 2, data.length)
    name = decodeUtf16Le(data.subarray(start, end))
  } else {
    const end = Math.min(start + cch, data.length)
    const slice = data.subarray(start, end)
    const padded = Buffer.alloc(slice.length * 2)
    for (let i = 0; i < slice.length; i++) padded[i * 2] = slice[i]
    name = decodeUtf16Le(padded)
  }

  return { name, lbPlyPos, dt, hidden }
}

// ─── Globals 처리 ────────────────────────────────

interface GlobalsResult {
  sheets: BoundSheet[]
  sst: string[]
  /** isst → 첨자 run (첨자 run 이 든 문자열만) */
  sstRuns: Map<number, SstRun[]>
  codePage: number
  encrypted: boolean
  /** XF 인덱스(ixfe) → 날짜 서식 종류 (날짜 아닌 xf는 미포함) */
  dateXfs: Map<number, DateKind>
  /** XF 인덱스(ixfe) → 0 채움 숫자 서식 (xlsx digitFormat) */
  digitXfs: Map<number, DigitFormat>
  /** XF 인덱스(ixfe) → 백분율 서식 소수 자리 (xlsxPercent 옵션일 때만 채움) */
  percentXfs: Map<number, PercentDigits>
  /** 글을 안 보이게 하는 서식 (invisible.ts) */
  hiding: XlsHiding
  /** DATE1904 레코드 — 1904 날짜 체계 */
  date1904: boolean
  /** Globals 서브스트림이 끝난 records 인덱스 */
  endIndex: number
}

/** Format 레코드(0x041E) 디코딩 — ifmt(2) + XLUnicodeString(cch(2) flags(1) rgb) */
function decodeFormatRecord(data: Buffer): { ifmt: number; code: string } | null {
  if (data.length < 5) return null
  const ifmt = data.readUInt16LE(0)
  const cch = data.readUInt16LE(2)
  const flags = data.readUInt8(4)
  const highByte = (flags & 0x01) !== 0
  const start = 5

  let code: string
  if (highByte) {
    const end = Math.min(start + cch * 2, data.length)
    code = decodeUtf16Le(data.subarray(start, end))
  } else {
    const end = Math.min(start + cch, data.length)
    const slice = data.subarray(start, end)
    const padded = Buffer.alloc(slice.length * 2)
    for (let i = 0; i < slice.length; i++) padded[i * 2] = slice[i]
    code = decodeUtf16Le(padded)
  }
  return { ifmt, code }
}

function processGlobals(records: BiffRecord[], percent = false): GlobalsResult {
  const sheets: BoundSheet[] = []
  let codePage = 1200
  let encrypted = false
  let date1904 = false
  const customFormats = new Map<number, string>()
  const xfs: Buffer[] = [] // XF 레코드 순서 = ixfe 인덱스
  const fonts: Buffer[] = [] // Font 레코드 순서 = 글꼴 번호 (fontAt)
  let palette: Buffer | undefined

  // 첫 BOF는 records[0]이어야 함
  const firstBof = records[0]
  if (!firstBof || firstBof.opcode !== OP_BOF) {
    throw new KordocError("XLS: 첫 레코드가 BOF가 아님")
  }
  const bof = decodeBof(firstBof.data)
  if (!bof || bof.dt !== DT_GLOBALS) {
    throw new KordocError("XLS: Globals 서브스트림 BOF 누락")
  }

  let i = 1
  while (i < records.length) {
    const r = records[i]
    if (r.opcode === OP_EOF) {
      i++
      break
    }
    if (r.opcode === OP_BOUNDSHEET8) {
      const bs = decodeBoundSheet(r.data)
      if (bs) sheets.push(bs)
    } else if (r.opcode === OP_CODEPAGE && r.data.length >= 2) {
      codePage = r.data.readUInt16LE(0)
    } else if (r.opcode === OP_FILEPASS) {
      encrypted = true
    } else if (r.opcode === OP_DATE1904 && r.data.length >= 2) {
      date1904 = r.data.readUInt16LE(0) === 1
    } else if (r.opcode === OP_FORMAT) {
      const f = decodeFormatRecord(r.data)
      if (f) customFormats.set(f.ifmt, f.code)
    } else if (r.opcode === OP_FONT) {
      fonts.push(r.data)
    } else if (r.opcode === OP_PALETTE) {
      palette = r.data
    } else if (r.opcode === OP_XF && r.data.length >= 4) {
      xfs.push(r.data)
    }
    i++
  }

  // XF 인덱스별 날짜·0 채움 서식 판정 (내장 + 커스텀 Format)
  const dateXfs = new Map<number, DateKind>()
  const digitXfs = new Map<number, DigitFormat>()
  const percentXfs = new Map<number, PercentDigits>()
  for (let k = 0; k < xfs.length; k++) {
    const ifmt = xfs[k].readUInt16LE(2) // XF: ifnt(2) ifmt(2) …
    const kind = dateKindOfFmt(ifmt, customFormats)
    if (kind) dateXfs.set(k, kind)
    const digits = digitFormat(customFormats.get(ifmt) ?? "")
    if (digits) digitXfs.set(k, digits)
    // 백분율 서식: 내장 9 "0%"·10 "0.00%"([MS-XLS] 2.4.126 Format 의 내장 서식 번호는 XLSX numFmtId 와 같다)·% 든 사용자 서식
    const pct = percent && !kind ? percentDecimals(ifmt, customFormats) : null
    if (pct) percentXfs.set(k, pct)
  }

  // SST는 Globals 내부 어딘가 — 전체 records 검색하되 첫 EOF 이전만
  const globalsRecords = records.slice(0, i)
  // Font: dyHeight(2) flags(2) icv(2) bls(2) sss(2) …, sss 1 = 위첨자, 2 = 아래첨자 ([MS-XLS] 2.4.122)
  const fontScripts = fonts.map((d): ScriptKind | null => {
    const sss = d.length >= 10 ? d.readUInt16LE(8) : 0
    return sss === 1 ? "sup" : sss === 2 ? "sub" : null
  })
  const scriptOf = fontScripts.some(Boolean) ? (ifnt: number) => fontAt(fontScripts, ifnt) ?? null : undefined
  const hiding = xlsHiding(fonts, xfs, palette, customFormats)
  const { strings: sst, runs: sstRuns } = decodeSSTRuns(globalsRecords, scriptOf, hiding)

  return { sheets, sst, sstRuns, codePage, encrypted, dateXfs, digitXfs, percentXfs, hiding, date1904, endIndex: i }
}

// ─── 시트 BOF 인덱스 찾기 ─────────────────────────

export function findSheetBofIndex(records: BiffRecord[], lbPlyPos: number): number {
  // 정확한 매칭 우선
  const exact = records.findIndex(
    r => r.opcode === OP_BOF && r.offset === lbPlyPos,
  )
  if (exact >= 0) return exact

  // 못 찾으면 최근접(오프셋 ≥ lbPlyPos) BOF — 일괄 두 번째 BOF 폴백은
  // 미매칭 시트가 전부 시트1 복제로 나오던 결함 (첫 BOF는 Globals라 제외)
  let best = -1
  let bestOffset = Infinity
  for (let idx = 1; idx < records.length; idx++) {
    const r = records[idx]
    if (r.opcode !== OP_BOF) continue
    if (r.offset >= lbPlyPos && r.offset < bestOffset) {
      best = idx
      bestOffset = r.offset
    }
  }
  return best
}

// ─── RawSheet → IRBlock[] ────────────────────────

function cellValueToText(v: CellValue): string {
  if (v === null || v === undefined) return ""
  if (typeof v === "number") {
    // 부동소수점 아티팩트 정리
    if (Number.isInteger(v)) return v.toString()
    const cleaned = parseFloat(v.toPrecision(15)).toString()
    return cleaned
  }
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE"
  return v
}

/** RawSheet → 행별 칸 글(희소) + 병합 → 공용 시트 표 (xlsx/sheet-blocks). 열은 BIFF8 열 끝 안만(칸은 extractSheetCells 가 이미 거른다) */
function rawSheetToBlocks(
  sheetName: string,
  sheet: RawSheet,
  sheetIndex: number,
  warnings: ParseWarning[],
  keepAnchoredEmptyCols: boolean | undefined,
  textBudget: SheetTextBudget,
  hides: SheetHides,
  invisible: InvisibleLog,
): IRBlock[] {
  const rows = new Map<number, string[]>()
  let maxCol = -1
  for (const c of sheet.cells) {
    let row = rows.get(c.row)
    if (!row) rows.set(c.row, (row = []))
    while (row.length <= c.col) row.push("")
    row[c.col] = cellValueToText(c.value)
    if (c.col > maxCol) maxCol = c.col
  }
  const merges = sheet.merges.map(m => {
    const c2 = Math.min(m.c2, BIFF8_COLS - 1)
    maxCol = Math.max(maxCol, c2)
    return c2 === m.c2 ? m : { ...m, c2 }
  })
  const unseen = invisibleCells(rows, merges, hides)
  // 칸 하이퍼링크 → "[글](주소)" (XLSX 칸 링크와 같은 도우미)
  if (sheet.links) linkSheetCells(rows, sheet.links)
  const blocks = sheetToBlocks(sheetName, rows, maxCol, merges, sheetIndex, warnings, keepAnchoredEmptyCols, textBudget)
  const tableBlock = blocks.find(b => b.type === "table")
  const table = tableBlock?.table
  if (table) {
    let count = textBudget.sourceMergeCount ?? 0
    for (const m of sheet.merges) {
      if (m.r1 > m.r2 || m.c1 > m.c2 || m.c2 >= BIFF8_COLS) continue
      if (count >= MAX_TABLE_CELLS) {
        warnings.push({
          page: sheetIndex + 1,
          message: `시트 "${sheetName}": 통합 문서 원본 병합 상한(${MAX_TABLE_CELLS.toLocaleString("en-US")}개)을 넘어 뒤 병합 좌표는 보존하지 않았습니다`,
          code: "TRUNCATED_TABLE",
        })
        break
      }
      (table.sourceMerges ??= []).push(m)
      count++
    }
    textBudget.sourceMergeCount = count
  }
  noteSheetInvisible(invisible, unseen, sheetIndex + 1, tableBlock)
  return blocks
}

// ─── 메인 ─────────────────────────────────────────

export async function parseXlsDocument(buffer: ArrayBuffer, options?: ParseOptions): Promise<InternalParseResult> {
  // 시트 그림은 xlsxImages 를 켰을 때만(본문 칸 밖 자료, 끄면 출력 불변)
  return parseXlsDocumentSync(buffer, options, undefined, undefined, options?.xlsxImages === true)
}

/**
 * 동기판: HWP 문서 안 엑셀 개체(OLE)처럼 동기 파서 안에서 읽을 때.
 * tableCells 는 바깥 문서의 표 칸 예산: 주면 시트 표가 그 예산을 함께 쓴다(없으면 통합 문서마다 새 예산).
 * sheetText 는 바깥 문서의 시트 글자 예산: 주면 그 남은 양을 함께 쓴다(없으면 통합 문서마다 1,600만 자).
 * pictures 면 시트 그림을 그림 블록과 결과 images 로 낸다: 바깥 문서 안 개체로 읽을 때는 그림 이름이 바깥 문서 그림과 겹치니 끈다
 */
export function parseXlsDocumentSync(
  buffer: ArrayBuffer | Uint8Array,
  options?: ParseOptions,
  tableCells?: TableCellBudget,
  sheetText?: SheetTextBudget,
  pictures = false,
): InternalParseResult {
  const buf = buffer instanceof Uint8Array ? Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength) : Buffer.from(buffer)

  // 1. OLE2 컨테이너 → Workbook 스트림
  let cfb
  try {
    cfb = parseLenientCfb(buf)
  } catch (e) {
    throw new KordocError(
      `XLS: OLE2 시그니처 검증 실패 — ${e instanceof Error ? e.message : "알 수 없는 오류"}`,
    )
  }

  const wb = cfb.findStream("/Workbook") ?? cfb.findStream("/Book")
  if (!wb) {
    throw new KordocError("XLS: Workbook 스트림이 없음 (BIFF5 또는 비표준 파일)")
  }

  // 2. BIFF 레코드 시퀀스
  const readInfo: { truncated?: boolean } = {}
  const records = readRecords(wb, readInfo)
  if (records.length === 0) {
    throw new KordocError("XLS: 시그니처 레코드가 없음 (Workbook 스트림 손상)")
  }

  // 3. BIFF 버전 체크
  const firstBof = decodeBof(records[0].data)
  if (firstBof && firstBof.vers !== 0x0600) {
    throw new KordocError(
      `XLS: BIFF8(0x0600)만 지원 — 본 파일은 0x${firstBof.vers.toString(16)}`,
    )
  }

  // 4. Globals 처리
  const globals = processGlobals(records, options?.xlsxPercent === true)
  const warnings: ParseWarning[] = []

  // 다른 포맷(HWP5/HWP3/HWPX)과 동일하게 throw → success:false + ENCRYPTED.
  // 종전엔 success:true + 빈 markdown 을 돌려줘 호출자가 실패를 감지 못했다.
  if (globals.encrypted) {
    throw new KordocError("XLS 파일이 암호화되어 있어 파싱할 수 없습니다")
  }

  // 날짜·0 채움 서식 셀 변환 훅: 숫자 시리얼 → ISO 문자열, 1023456789(서식 000-0000-0000) → 010-2345-6789.
  // 0 채움을 XLSX 에만 걸어 둬, .xls 명단의 주민·전화번호가 앞 0 과 줄표 없이 나와 가리기가 놓쳤다.
  // xlsxPercent 면 백분율 서식 칸도 화면처럼 0.25 → "25%" (XLSX 와 같은 순서: 날짜 → 백분율 → 0 채움)
  const convertNum = globals.dateXfs.size > 0 || globals.digitXfs.size > 0 || globals.percentXfs.size > 0
    ? (n: number, ixfe: number): CellValue => {
        const kind = globals.dateXfs.get(ixfe)
        if (kind) {
          const iso = dateSerialToIso(n, globals.date1904, kind)
          if (iso) return iso
        }
        const pct = globals.percentXfs.get(ixfe)
        if (pct) return percentText(String(n), pct) ?? n
        return globals.digitXfs.get(ixfe)?.(String(n)) ?? n
      }
    : undefined

  // 레코드 상한에서 읽기를 멈췄으면 그 뒤가 빠졌다고 알린다. 멈춘 자리가 든 시트(시작이 마지막으로 읽은 레코드 앞인 시트 가운데
  // 가장 뒤)를 경고에 적는다. 종전엔 65,000행 × 16열 시트(레코드 104만 개)가 62,500행에서 경고 없이 끝났다
  if (readInfo.truncated) {
    const last = records[records.length - 1].offset
    let cut = -1
    globals.sheets.forEach((s, k) => { if (s.lbPlyPos <= last && (cut < 0 || s.lbPlyPos >= globals.sheets[cut].lbPlyPos)) cut = k })
    const later = globals.sheets.some(s => s.lbPlyPos > last)
    const where = cut < 0 ? "뒤 내용이" : `시트 "${globals.sheets[cut].name}" 의 뒤쪽 내용${later ? "과 그 뒤 시트가" : "이"}`
    warnings.push({ ...(cut >= 0 ? { page: cut + 1 } : {}), message: `XLS 레코드 ${MAX_RECORDS.toLocaleString("en-US")}개 상한에서 읽기를 멈춰 ${where} 빠졌습니다`, code: "PARTIAL_PARSE" })
  }

  // 5. 페이지/시트 필터
  const totalSheets = Math.min(globals.sheets.length, MAX_SHEETS)
  const capWarning = sheetCapWarning(globals.sheets.length)
  if (capWarning) warnings.push(capWarning)
  const pageFilter = options?.pages !== undefined ? parsePageRange(options.pages, totalSheets) : null

  // 6. 각 시트 처리
  const allBlocks: IRBlock[] = []
  const invisible = invisibleLog()
  const memos: MemoNote[] = []
  // 바깥 문서가 준 글자 예산(OLE 엑셀 개체)이 있으면 그것을 같이 쓴다
  const textBudget: SheetTextBudget = sheetText ?? { left: MAX_SHEET_TEXT }
  textBudget.cells ??= tableCells
  const readBofs = new Map<number, string>() // 읽은 시트 BOF 레코드 순번 → 처음 읽은 시트 이름
  // 그림: OfficeArt 레코드 걷기는 통합 문서 하나에 예산 하나. QR(qrCodes)은 images: false 여도 그림을 읽는다(바이트는 parse() 가 뗀다)
  const drawingBudget = recordBudget()
  const store = pictures ? workbookPictures(records, globals.endIndex, options?.images !== false || options?.qrCodes === true, drawingBudget) : undefined
  for (let i = 0; i < totalSheets; i++) {
    if (pageFilter && !pageFilter.has(i + 1)) continue
    const meta = globals.sheets[i]
    // BoundSheet8.dt: 0=Worksheet, 1=Macro, 2=Chart — 워크시트만 처리
    if (meta.dt !== 0) continue

    options?.onProgress?.(i + 1, totalSheets)

    const bofIdx = findSheetBofIndex(records, meta.lbPlyPos)
    if (bofIdx < 0) {
      warnings.push({
        page: i + 1,
        message: `시트 "${meta.name}" BOF를 찾을 수 없음 (lbPlyPos=${meta.lbPlyPos})`,
        code: "PARTIAL_PARSE",
      })
      continue
    }

    // 시트 BOF 검증
    const sheetBof = decodeBof(records[bofIdx].data)
    if (sheetBof && sheetBof.dt !== DT_WORKSHEET) {
      // 차트/매크로 등은 스킵
      continue
    }
    // BoundSheet 여럿이 같은 시트 BOF 를 가리키면 같은 표를 시트 수만큼 다시 만들었다: 한 번만 읽고 알린다
    const first = readBofs.get(bofIdx)
    if (first !== undefined) {
      warnings.push({ page: i + 1, message: `시트 "${meta.name}" 는 앞 시트 "${first}" 와 같은 시트 자리(lbPlyPos=${meta.lbPlyPos})를 가리켜 다시 읽지 않았습니다`, code: "PARTIAL_PARSE" })
      continue
    }
    readBofs.set(bofIdx, meta.name)

    try {
      const hides = sheetHides(meta.hidden)
      const { sheet } = extractSheetCells(records, bofIdx, globals.sst, convertNum, globals.sstRuns, { styles: globals.hiding.styles, hides })
      if (sheet.capped) {
        warnings.push({ page: i + 1, message: `시트 "${meta.name}": 칸이 표 칸 상한(${MAX_TABLE_CELLS.toLocaleString("en-US")}개)을 넘어 뒤 칸은 읽지 않았습니다`, code: "TRUNCATED_TABLE" })
      }
      if (sheet.mergesCapped) {
        warnings.push({ page: i + 1, message: `시트 "${meta.name}": 병합이 표 칸 상한(${MAX_TABLE_CELLS.toLocaleString("en-US")}개)을 넘어 뒤 병합은 읽지 않았습니다`, code: "TRUNCATED_TABLE" })
      }
      const blocks = rawSheetToBlocks(meta.name, sheet, i, warnings, options?.keepTrailingEmptyCols, textBudget, hides, invisible)
      for (const b of blocks) allBlocks.push(b) // 표 칸 예산에 걸린 시트는 칸 글 문단 수십만 개라 펼침 인자로 넘기지 않는다
      // 글상자·도형·체크 상자 글 — 시트 표 뒤 문단으로(칸 밖에 띄운 글도 문서 내용이다)
      for (const text of sheetTextObjects(records, bofIdx)) {
        allBlocks.push({ type: "paragraph", text, pageNumber: i + 1 })
        if (meta.hidden) noteSheetInvisible(invisible, hiddenTexts([text]), i + 1, allBlocks[allBlocks.length - 1])
      }
      // 그림 — 글상자 글 뒤에 그리는 차례대로
      if (store) {
        for (const b of sheetPictureBlocks(records, bofIdx, store, i + 1, warnings, drawingBudget, options?.imageAlt === true)) {
          // 그림 설명도 시트 글자 예산에 든다(글상자 글과 같다): 넘으면 설명만 뺀다
          if (b.alt && b.alt.length > textBudget.left) { delete b.alt; textBudget.left = 0 } else if (b.alt) textBudget.left -= b.alt.length
          allBlocks.push(b)
        }
      }
      // 칸 메모 — 본문 표에는 섞지 않고 결과 memos 로(XLSX 칸 메모와 같다)
      for (const m of sheetNotes(records, bofIdx, sheet.cells)) memos.push(m) // 칸 메모 수십만 개도 펼침 인자 스택 넘침 없이
    } catch (e) {
      warnings.push({
        page: i + 1,
        message: `시트 "${meta.name}" 파싱 실패: ${e instanceof Error ? e.message : "알 수 없는 오류"}`,
        code: "PARTIAL_PARSE",
      })
    }
  }

  // 7. 메타데이터
  const metadata: DocumentMetadata = {
    pageCount: totalSheets,
  }
  // 문서 정보(제목·지은이·날짜): OLE2 SummaryInformation, HWP5·PPT 와 같은 속성 집합. 스트림이 깨졌으면 정보 없이 낸다
  try {
    const summary = cfb.findStream("/\x05SummaryInformation", MAX_SUMMARY_BYTES)
    if (summary) summaryInfoMetadata(summary, metadata)
  } catch { /* 시트 글은 이미 읽었다 */ }
  const located = memos.length ? locateMemoBlocks(allBlocks, memos, warnings) : []
  reportInvisible(invisible, allBlocks, warnings)
  if (drawingBudget.exhausted) warnings.push({ message: "XLS 그리기 레코드가 상한을 넘어 뒤 그림은 읽지 않았습니다", code: "PARTIAL_PARSE" })

  return {
    markdown: blocksToMarkdown(allBlocks, { tableFormat: options?.tableFormat }),
    blocks: allBlocks,
    metadata,
    warnings: warnings.length > 0 ? warnings : undefined,
    ...(store?.images.length ? { images: store.images } : {}),
    ...(located.length ? { memos: located } : {}),
  }
}
