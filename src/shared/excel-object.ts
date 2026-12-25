/**
 * DOCX·PPTX 에 끼운 엑셀 개체(word·ppt/embeddings 의 통합 문서) → 시트 표 (charts 옵션). HWP·HWPX·PPT 엑셀 개체와 같은 꼴(캡션 "엑셀 개체: 시트 이름").
 * 새 형식(.xlsx·.xlsm)은 ZIP 그대로, 옛 형식(.xls·oleObjectN.bin)은 Workbook 스트림이 든 복합 문서로 든다. 둘 다 앞 바이트로 가린다
 */
import type JSZip from "jszip"
import type { IRBlock, ParseWarning } from "../types.js"
import type { TableCellBudget } from "../table/builder.js"
import { workbookStorageBlocks, workbookTables } from "../hwp5/ole-chart.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { KordocError, precheckZipSize } from "../utils.js"
import { parseXlsxDocument } from "../xlsx/parser.js"
import { MAX_SHEET_TEXT, type SheetTextBudget } from "../xlsx/sheet-blocks.js"
import { pushCapped } from "./warning-cap.js"

/** 문서 하나에서 엑셀 개체로 푸는 바이트 합계 상한: 개체 파트와 그 안 ZIP 이 풀리는 크기를 함께 센다. 개체 폴더는 바깥 문서의 압축 해제 사전 검사가
 *  빼고 세므로 여기서 따로 막는다(PPT 바깥 개체 저장소와 같은 값) */
const MAX_OBJECT_BYTES = 64 * 1024 * 1024
const OVER_LIMIT = `풀린 바이트 합계 상한(${MAX_OBJECT_BYTES / 1048576}MB)을 넘어 읽지 않았습니다`

/** 문서 하나의 엑셀 개체: 읽은 파트의 표(파트마다 한 번)와 예산. 시트 표는 문서의 표 칸 예산과 문서 하나의 시트 글자 예산을 함께 쓴다 */
export interface ExcelObjects {
  zip: JSZip
  read: Map<string, IRBlock[]>
  bytes: number
  sheetText: SheetTextBudget
}

export const excelObjects = (zip: JSZip, cells: TableCellBudget): ExcelObjects =>
  ({ zip, read: new Map(), bytes: 0, sheetText: { left: MAX_SHEET_TEXT, cells } })

/**
 * 중앙 디렉터리가 끝 레코드(PK\5\6) 바로 앞에서 끝나고 ZIP64 표지(0xFFFF·0xFFFFFFFF)가 없는 보통 ZIP 인가. 앞에 바이트를 덧붙였거나 ZIP64 면
 * JSZip 은 목록 자리를 옮겨 읽어, 사전 검사(precheckZipSize)가 크기를 센 목록과 실제로 푸는 목록이 다를 수 있다
 */
function isPlainZip(data: Uint8Array): boolean {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength), end = bytes.lastIndexOf("PK\x05\x06", undefined, "latin1")
  if (end < 0 || end + 22 > bytes.length) return false
  if ([4, 6, 8, 10].some(at => bytes.readUInt16LE(end + at) === 0xffff)) return false
  return bytes.readUInt32LE(end + 12) + bytes.readUInt32LE(end + 16) === end
}

/** 엑셀 개체인가: 개체의 프로그램 이름(progId)이나 파트의 확장자. Word·수식 개체를 풀어 보지 않게 먼저 거른다 */
export const isExcelObject = (progId: string | null, part: string): boolean =>
  /^Excel\./i.test(progId ?? "") || /\.xls[xm]?$/i.test(part)

/** 파트 part 의 시트 표. 엑셀 통합 문서가 아니거나 못 읽으면 빈 배열(부른 쪽이 미리보기 그림을 낸다). where 는 경고 머리("PPTX 3쪽") */
export async function excelObjectBlocks(objects: ExcelObjects, part: string, warnings: ParseWarning[], where: string, page?: number): Promise<IRBlock[]> {
  const file = objects.zip.file(part)
  if (!file) return []
  const cached = objects.read.get(file.name)
  if (cached) return cached
  let blocks: IRBlock[] = []
  try {
    // 적힌 크기로 먼저 막고 푸는 데 실패해도 그만큼 쓴 것으로 센다(readZipEntry 는 적힌 크기에서 끊는다)
    // JSZip 은 2GB 넘는 크기를 음수로 읽는다: 음수도 상한을 넘은 것이다
    const size = (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? -1
    if (size < 0 || size > MAX_OBJECT_BYTES - objects.bytes) throw new KordocError(OVER_LIMIT)
    objects.bytes += size
    const data = await readZipEntry(file, "uint8array", 0, size)
    const { buffer, byteOffset, byteLength } = data
    if (data[0] === 0x50 && data[1] === 0x4b) {
      const book = buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer
      const { totalUncompressed } = precheckZipSize(book, Infinity)
      if (totalUncompressed === 0 || !isPlainZip(data)) throw new KordocError("ZIP 목록을 읽을 수 없습니다")
      if (totalUncompressed > MAX_OBJECT_BYTES - objects.bytes) throw new KordocError(OVER_LIMIT)
      objects.bytes += totalUncompressed
      blocks = workbookTables(await parseXlsxDocument(book, undefined, objects.sheetText), warnings)
    } else {
      blocks = workbookStorageBlocks(Buffer.from(buffer, byteOffset, byteLength), warnings, objects.sheetText.cells, objects.sheetText)
    }
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    pushCapped(warnings, "엑셀 개체", why, { ...(page ? { page } : {}), code: "PARTIAL_PARSE", message: `${where} 엑셀 개체(${part})를 읽지 못했습니다: ${why}` })
  }
  objects.read.set(file.name, blocks)
  return blocks
}
