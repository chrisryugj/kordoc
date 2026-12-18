/**
 * PowerPoint 97-2003 (.ppt) 레코드 리더.
 *
 * "PowerPoint Document" 스트림은 레코드 나무다. 레코드마다 8바이트 머리(RecordHeader:
 * recVer 4비트 + recInstance 12비트 u16, recType u16, recLen u32)가 붙고, recVer 0xF 는 자식 레코드를 담는 그릇이다.
 * 그림 레코드(OfficeArt, [MS-ODRAW] 2.2.1)도 같은 머리 꼴이라 한 리더로 걷는다.
 *
 * 참조: [MS-PPT] 2.3.1 RecordHeader, 2.13.24 RecordType · [MS-ODRAW] 2.2.1 OfficeArtRecordHeader
 */

// ─── 레코드 종류 ([MS-PPT] 2.13.24) ─────────────────────

export const RT_DOCUMENT = 0x03e8
export const RT_DOCUMENT_ATOM = 0x03e9
export const RT_SLIDE = 0x03ee
export const RT_NOTES = 0x03f0
export const RT_NOTES_ATOM = 0x03f1
export const RT_SLIDE_ATOM = 0x03ef
export const RT_ENVIRONMENT = 0x03f2
export const RT_SLIDE_PERSIST_ATOM = 0x03f3
export const RT_MAIN_MASTER = 0x03f8
export const RT_SLIDE_SHOW_SLIDE_INFO_ATOM = 0x03f9
export const RT_LIST = 0x07d0
export const RT_FONT_COLLECTION = 0x07d5
export const RT_DRAWING = 0x040c
export const RT_ROUND_TRIP_HF_PLACEHOLDER12_ATOM = 0x0420
export const RT_PLACEHOLDER_ATOM = 0x0bc3
export const RT_OUTLINE_TEXT_REF_ATOM = 0x0f9e
export const RT_TEXT_HEADER_ATOM = 0x0f9f
export const RT_TEXT_CHARS_ATOM = 0x0fa0
export const RT_STYLE_TEXT_PROP_ATOM = 0x0fa1
export const RT_TEXT_MASTER_STYLE_ATOM = 0x0fa3
export const RT_TEXT_BYTES_ATOM = 0x0fa8
export const RT_STYLE_TEXT_PROP9_ATOM = 0x0fac
export const RT_OUTLINE_TEXT_PROPS9 = 0x0fae
export const RT_OUTLINE_TEXT_PROPS_HEADER9_ATOM = 0x0faf
export const RT_FONT_ENTITY_ATOM = 0x0fb7
export const RT_CSTRING = 0x0fba
export const RT_SLIDE_NUMBER_MC_ATOM = 0x0fd8
export const RT_DATE_TIME_MC_ATOM = 0x0ff7
export const RT_GENERIC_DATE_MC_ATOM = 0x0ff8
export const RT_HEADER_MC_ATOM = 0x0ff9
export const RT_FOOTER_MC_ATOM = 0x0ffa
export const RT_RTF_DATE_TIME_MC_ATOM = 0x1015
export const RT_SLIDE_LIST_WITH_TEXT = 0x0ff0
export const RT_EXTERNAL_OBJECT_LIST = 0x0409
export const RT_EXTERNAL_HYPERLINK = 0x0fd7
export const RT_EXTERNAL_HYPERLINK_ATOM = 0x0fd3
export const RT_EXTERNAL_OLE_EMBED = 0x0fcc
export const RT_EXTERNAL_OLE_OBJECT_ATOM = 0x0fc3
export const RT_EXTERNAL_OBJECT_REF_ATOM = 0x0bc1
export const RT_EXTERNAL_OLE_OBJECT_STG = 0x1011
export const RT_TEXT_INTERACTIVE_INFO_ATOM = 0x0fdf
export const RT_INTERACTIVE_INFO = 0x0ff2
export const RT_INTERACTIVE_INFO_ATOM = 0x0ff3
export const RT_USER_EDIT_ATOM = 0x0ff5
export const RT_CURRENT_USER_ATOM = 0x0ff6
export const RT_PROG_TAGS = 0x1388
export const RT_PROG_BINARY_TAG = 0x138a
export const RT_BINARY_TAG_DATA_BLOB = 0x138b
export const RT_PERSIST_DIRECTORY_ATOM = 0x1772
export const RT_COMMENT10 = 0x2ee0
export const RT_COMMENT10_ATOM = 0x2ee1
export const RT_CRYPT_SESSION10_CONTAINER = 0x2f14

// 그림 레코드 ([MS-ODRAW] 2.2.13·2.2.14·2.2.16·2.2.40, [MS-PPT] 2.7.3·2.9.76)
export const OFFICE_ART_DG_CONTAINER = 0xf002
export const OFFICE_ART_SPGR_CONTAINER = 0xf003
export const OFFICE_ART_SP_CONTAINER = 0xf004
export const OFFICE_ART_FSP = 0xf00a
export const OFFICE_ART_CLIENT_TEXTBOX = 0xf00d
export const OFFICE_ART_CHILD_ANCHOR = 0xf00f
export const OFFICE_ART_CLIENT_ANCHOR = 0xf010
export const OFFICE_ART_CLIENT_DATA = 0xf011

// ─── 상한 ──────────────────────────────────────────

/** 문서 하나에서 걷는 레코드 수:작은 그릇을 잔뜩 겹친 파일이 시간·메모리를 먹지 않게 (XLS MAX_RECORDS 와 같은 값) */
export const MAX_RECORDS = 1_000_000
/** 그릇 중첩 깊이:보통 문서는 슬라이드 → 그림 → 그룹 → 도형 → 글상자로 열 겹 안팎 */
export const MAX_DEPTH = 64

// ─── 타입 ──────────────────────────────────────────

export interface PptRecord {
  /** recVer:0xF 면 그릇 */
  ver: number
  instance: number
  type: number
  /** 머리 시작 오프셋 */
  offset: number
  /** 데이터 시작(머리 다음) */
  start: number
  /** 데이터 끝(스트림 끝에서 자른 값) */
  end: number
}

/** 레코드를 몇 개 걸었는지:문서 하나에 하나를 두고 모든 걷기가 함께 쓴다 */
export interface RecordBudget {
  left: number
  /** 상한에 걸려 멈춘 적이 있으면 true:호출측이 경고한다 */
  exhausted: boolean
}

export const recordBudget = (): RecordBudget => ({ left: MAX_RECORDS, exhausted: false })

/** offset 의 레코드 머리. 머리가 스트림을 넘거나 데이터가 스트림 끝을 넘으면 null (잘린 레코드는 믿지 않는다) */
export function readRecord(stream: Buffer, offset: number): PptRecord | null {
  if (!Number.isInteger(offset) || offset < 0 || offset + 8 > stream.length) return null
  const verInst = stream.readUInt16LE(offset)
  const type = stream.readUInt16LE(offset + 2)
  const len = stream.readUInt32LE(offset + 4)
  const start = offset + 8
  if (start + len > stream.length) return null
  return { ver: verInst & 0x0f, instance: verInst >>> 4, type, offset, start, end: start + len }
}

/** 그릇의 자식 레코드:잘린 자식에서 멈춘다. 예산을 다 쓰면 멈추고 exhausted 를 세운다 */
export function children(stream: Buffer, parent: PptRecord, budget: RecordBudget): PptRecord[] {
  const out: PptRecord[] = []
  if (parent.ver !== 0x0f) return out
  let at = parent.start
  while (at + 8 <= parent.end) {
    if (budget.left <= 0) { budget.exhausted = true; break }
    const rec = readRecord(stream, at)
    if (!rec || rec.end > parent.end) break
    budget.left--
    out.push(rec)
    at = rec.end
  }
  return out
}

/** 첫 자식 중 type 이 맞는 것 */
export function childOf(stream: Buffer, parent: PptRecord, type: number, budget: RecordBudget): PptRecord | undefined {
  return children(stream, parent, budget).find(r => r.type === type)
}

/** 레코드 데이터 바이트 */
export const dataOf = (stream: Buffer, rec: PptRecord): Buffer => stream.subarray(rec.start, rec.end)
