/**
 * PPT 안 엑셀 개체(OLE) → 시트 표 (charts 옵션, [MS-PPT] 2.7.7 ExObjRefAtom·2.10.12 ExOleObjAtom·2.10.34~2.10.36 ExOleObjStg).
 * 도형의 ExObjRefAtom 이 바깥 개체 번호를, 문서 바깥 개체 목록의 ExOleEmbedContainer 가 그 번호의 저장소 persist 번호를 준다.
 * 저장소는 recInstance 1 이면 4바이트 decompressedSize 뒤 zlib(RFC 1950), 0 이면 그대로인 복합 문서다. 그 안 Workbook(BIFF8)을
 * HWP 엑셀 개체와 같은 표로 낸다(캡션 "엑셀 개체: 시트 이름"). 링크 개체(ExOleLinkContainer)는 바깥 파일을 가리키므로 읽지 않는다.
 */
import { inflateSync } from "zlib"
import type { IRBlock, ParseWarning } from "../types.js"
import type { TableCellBudget } from "../table/builder.js"
import { workbookStorageBlocks } from "../hwp5/ole-chart.js"
import { pushCapped } from "../shared/warning-cap.js"
import { MAX_SHEET_TEXT, type SheetTextBudget } from "../xlsx/sheet-blocks.js"
import { blockTextLength, spendText, type TextBudget } from "../text-budget.js"
import { readRecord, RT_EXTERNAL_OLE_OBJECT_STG } from "./record.js"

/** 문서 하나에서 읽는 바깥 개체 저장소(ExOleObjStg) 바이트 합계 상한: 푼 바이트와 무압축 저장소 바이트를 함께 센다 */
const MAX_OLE_STORAGE_BYTES = 64 * 1024 * 1024

/** charts 옵션의 엑셀 개체: 바깥 개체 번호 → 저장소 persist 번호, 읽은 저장소의 표(저장소 레코드 자리마다 한 번), 예산 */
export interface OleObjects {
  persistOf: Map<number, number>
  persist: Map<number, number>
  /** 저장소 레코드 자리(오프셋) → 표: persist 번호 여럿이 한 자리를 가리켜도(손상·악성) 한 번만 읽는다 */
  read: Map<number, IRBlock[]>
  /** 읽은 저장소 바이트(실패한 풀기는 그 상한만큼 쓴 것으로 센다) */
  bytes: number
  tableBudget: TableCellBudget
  sheetText: SheetTextBudget
}

/** 엑셀 개체 시트 표도 문서의 표 칸 예산과 문서 하나의 시트 글자 예산을 쓴다(HWP 엑셀 개체와 같다) */
export const oleObjects = (persistOf: Map<number, number>, persist: Map<number, number>, tableBudget: TableCellBudget): OleObjects =>
  ({ persistOf, persist, read: new Map(), bytes: 0, tableBudget, sheetText: { left: MAX_SHEET_TEXT, cells: tableBudget } })

/**
 * 바깥 개체 번호 id 의 시트 표. 같은 저장소는 한 번만 풀고 읽는다. 풀 크기는 decompressedSize 와 문서의 남은 예산까지, 풀다 실패하면
 * 그 상한만큼 쓴 것으로 센다(같은 폭탄을 여러 도형이 가리켜도 되풀이해 풀지 못하게). 낼 때마다 본문 글자 예산에 센다(PPTX 차트와 같다):
 * 큰 시트 하나를 도형 수천 개가 가리켜도 결과 글이 도형 수만큼 불지 않게
 */
export function oleBlocks(stream: Buffer, ole: OleObjects, text: TextBudget, warnings: ParseWarning[], id: number, page: number): IRBlock[] {
  const persistId = ole.persistOf.get(id)
  const at = persistId === undefined ? undefined : ole.persist.get(persistId)
  if (at === undefined) return []
  let blocks = ole.read.get(at)
  if (!blocks) {
    blocks = []
    ole.read.set(at, blocks)
    const found = readRecord(stream, at)
    const rec = found?.type === RT_EXTERNAL_OLE_OBJECT_STG ? found : undefined
    // 같은 사유 경고는 문서마다 10건 뒤로 한 줄(그림 경고와 같다)
    const skip = (why: string) => pushCapped(warnings, "PPT OLE 개체", why, { page, code: "PARTIAL_PARSE", message: `PPT ${page}쪽 OLE 개체 ${id}번: ${why}` })
    let storage: Buffer | undefined
    if (rec && rec.instance === 1 && rec.end - rec.start > 4) {
      const max = Math.min(stream.readUInt32LE(rec.start), MAX_OLE_STORAGE_BYTES - ole.bytes)
      if (max <= 0) {
        skip(`저장소 크기가 0 이거나 풀린 바이트 합계 상한(${MAX_OLE_STORAGE_BYTES / 1048576}MB)을 넘어 읽지 않았습니다`)
      } else {
        try {
          storage = inflateSync(stream.subarray(rec.start + 4, rec.end), { maxOutputLength: max })
          ole.bytes += storage.length
        } catch {
          ole.bytes += max
          skip("압축 저장소를 풀지 못했습니다")
        }
      }
    } else if (rec && rec.instance === 0) {
      // 무압축 저장소도 같은 합계에 센다: 서로 겹친 저장소 레코드 여럿이 큰 몸 하나를 함께 덮으면 레코드마다 복합 문서를 다시 읽었다
      if (rec.end - rec.start > MAX_OLE_STORAGE_BYTES - ole.bytes) {
        skip(`저장소가 바이트 합계 상한(${MAX_OLE_STORAGE_BYTES / 1048576}MB)을 넘어 읽지 않았습니다`)
      } else {
        storage = stream.subarray(rec.start, rec.end)
        ole.bytes += storage.length
      }
    }
    if (storage) blocks = workbookStorageBlocks(storage, warnings, ole.tableBudget, ole.sheetText)
    ole.read.set(at, blocks)
  }
  for (const b of blocks) spendText(text, blockTextLength(b))
  return blocks.map(b => ({ ...b, pageNumber: page }))
}
