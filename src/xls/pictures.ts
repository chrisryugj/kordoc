/**
 * XLS 그림 — [MS-XLS] 2.4.170 MsoDrawing·2.4.171 MsoDrawingGroup 과 [MS-ODRAW] 의 OfficeArt 레코드.
 *
 * - 통합 문서 그림 저장소: Globals 의 MsoDrawingGroup(0x00EB, 뒤 Continue 포함) = OfficeArtDggContainer → BStore 의 FBSE 마다 BLIP.
 *   XLS 에는 delay 스트림이 없어 BLIP 은 FBSE 안 embeddedBlip 이다([MS-ODRAW] 2.2.32)
 * - 시트 그림: 시트의 MsoDrawing(0x00EC, 뒤 Continue 포함)을 이은 것이 OfficeArtDgContainer 하나다(사이의 Obj·TxO 는 따로 오는 레코드라
 *   잇지 않는다, MSODRAWING = MsoDrawing *Continue). 그룹 → 도형을 그리는 차례대로 걷고, 주 속성표의 pib 가 있으면 그림이다
 * - pib → BStore → BLIP 풀기·번호·바이트 상한은 PPT 그림(ppt/pictures.ts)과 같은 것을 쓴다
 * - 그림 설명(imageAlt): 주·제3 속성표의 wzDescription(0x0381, [MS-ODRAW] 2.3.4.3), 거르기는 다른 형식과 같은 cleanImageAlt
 */
import type { IRBlock, ParseWarning } from "../types.js"
import { bstoreBlips, newPictureStore, OFFICE_ART_DGG_CONTAINER, OFFICE_ART_FOPT, OFFICE_ART_TERTIARY_FOPT, pictureBlock, PROP_DESCRIPTION, shapePib, shapeTextProp, type PictureStore } from "../ppt/pictures.js"
import { children, MAX_DEPTH, OFFICE_ART_DG_CONTAINER, OFFICE_ART_FSP, OFFICE_ART_SP_CONTAINER, OFFICE_ART_SPGR_CONTAINER, readRecord, type PptRecord, type RecordBudget } from "../ppt/record.js"
import { OP_BOF, OP_CONTINUE, OP_EOF, type BiffRecord } from "./record.js"

const OP_MSODRAWINGGROUP = 0x00eb, OP_MSODRAWING = 0x00ec

/** [from, to) 의 opcode 레코드와 바로 뒤 Continue 들의 데이터를 이은 것. 하위 흐름(BOF…EOF, 시트 안 차트)은 건너뛴다 */
function joined(records: BiffRecord[], from: number, to: number, opcode: number): Buffer {
  const parts: Buffer[] = []
  let depth = 0, inside = false
  for (let i = from; i < to; i++) {
    const r = records[i]
    if (r.opcode === OP_BOF) { depth++; inside = false; continue }
    if (r.opcode === OP_EOF) { if (depth-- === 0) break; inside = false; continue }
    if (depth > 0) continue
    if (r.opcode === opcode) { parts.push(r.data); inside = true }
    else if (r.opcode === OP_CONTINUE && inside) parts.push(r.data)
    else inside = false
  }
  return parts.length === 1 ? parts[0] : Buffer.concat(parts)
}

/** 통합 문서 그림 저장소: Globals(records[1, globalsEnd))의 MsoDrawingGroup. 없으면 빈 저장소(pib 는 모두 읽을 수 없음) */
export function workbookPictures(records: BiffRecord[], globalsEnd: number, keep: boolean, budget: RecordBudget): PictureStore {
  const stream = joined(records, 1, globalsEnd, OP_MSODRAWINGGROUP)
  const dgg = readRecord(stream, 0)
  return newPictureStore(dgg && dgg.type === OFFICE_ART_DGG_CONTAINER ? bstoreBlips(stream, dgg, null, budget) : [], keep, "xls")
}

/** 시트 하나의 그림 블록(그리는 차례대로). bofIndex 는 시트 BOF 레코드 순번, page 는 시트 순번(1부터). withAlt(imageAlt)면 그림 설명도 */
export function sheetPictureBlocks(records: BiffRecord[], bofIndex: number, store: PictureStore, page: number, warnings: ParseWarning[], budget: RecordBudget, withAlt = false): IRBlock[] {
  const stream = joined(records, bofIndex + 1, records.length, OP_MSODRAWING)
  const dg = readRecord(stream, 0)
  const out: IRBlock[] = []
  if (!dg || dg.type !== OFFICE_ART_DG_CONTAINER) return out
  const walk = (parent: PptRecord, depth: number): void => {
    if (depth > MAX_DEPTH) return
    for (const rec of children(stream, parent, budget)) {
      if (rec.type === OFFICE_ART_SPGR_CONTAINER) walk(rec, depth + 1)
      else if (rec.type === OFFICE_ART_SP_CONTAINER) {
        const picture = shapePicture(stream, children(stream, rec, budget), withAlt)
        const block = picture ? pictureBlock(store, picture.pib, page, warnings, picture.description) : null
        if (block) out.push(block)
      }
    }
  }
  walk(dg, 0)
  return out
}

/** 도형의 그림: 지운 도형(FSP fDeleted)이 아니고 주 속성표에 pib 가 있으면. 설명은 withAlt 일 때만 주·제3 속성표의 wzDescription(주 먼저, PPT 와 같다) */
function shapePicture(stream: Buffer, kids: PptRecord[], withAlt: boolean): { pib: number; description?: string } | undefined {
  let pib: number | undefined
  let description: string | undefined
  for (const rec of kids) {
    if (rec.type === OFFICE_ART_FSP && rec.end - rec.start >= 8) {
      if (stream.readUInt32LE(rec.start + 4) & 0x8) return undefined
    } else if (rec.type === OFFICE_ART_FOPT) {
      pib = shapePib(stream, rec)
      if (withAlt) description ??= shapeTextProp(stream, rec, PROP_DESCRIPTION)
    } else if (rec.type === OFFICE_ART_TERTIARY_FOPT && withAlt) {
      description ??= shapeTextProp(stream, rec, PROP_DESCRIPTION)
    }
  }
  return pib === undefined ? undefined : { pib, ...(description ? { description } : {}) }
}
