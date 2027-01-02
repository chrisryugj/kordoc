/**
 * HWP 5.x 바이너리 서식 보존 무손실 라운드트립 패치 — patchHwpx의 HWP5 대응.
 *
 * parse()로 얻은 마크다운을 편집한 뒤 patchHwp()에 넘기면, 원본 HWP의
 * CFB/레코드 구조를 그대로 두고 변경된 문단/표 셀의 PARA_TEXT만 치환한다.
 * 연쇄 갱신: PARA_HEADER nChars, CHAR_SHAPE 위치, LINE_SEG 삭제(한컴이 줄 나눔을 다시 짬), 레코드
 * 크기 재계산 → 섹션 스트림 재직렬화 → deflate 재압축 → CFB 재조립.
 *
 * 안전 게이트 (하나라도 깨지면 해당 수정은 graceful skip — 파일 무결성 우선):
 *  - 섹션 레코드 재직렬화가 원본과 바이트 동일해야 패치 허용
 *  - PARA_TEXT 1개 + 레코드 텍스트 재구성 일치 문단만 수정 — 글 가운데 탭·필드가 있으면 바뀐 글자만 고치고 제어 문자는 바이트째 둔다
 *  - 배포용/암호화/DRM 문서는 전체 거부
 *
 * 지원: 본문 문단/헤딩 텍스트 수정, GFM 표 셀 텍스트 수정 (좌표 기반). 미기입 누름틀의 안내문은 파서처럼 글에서 빼고 맞대며,
 * 그 자리에 쓴 값은 누름틀에 채운다(수정 표시 bit 15).
 * 미지원(graceful skip): 블록 추가/삭제, 표 구조 변경, HTML 표 셀, 캡션·각주·
 * 머리말/꼬리말, 편집이 제어 문자에 걸치는 문단. skipped[]에 사유 보고.
 *
 * 나눈 모듈: 마크다운 단위 ↔ 스캔 문단·표 대응은 hwp5-edit-map.ts, 수정 단위 적용(문단·표 칸 글 고치기)은 hwp5-edit-apply.ts.
 * 이 파일은 섹션 스캔, patchHwp 흐름(검사·대응·적용·스트림 재조립), 꼬리 보존 재압축(compressWithTail)을 맡는다
 */

import { deflateRawSync } from "zlib"
import cfb from "cfb"
import { joinedSections, openHwp5Container, parseHwp5Document, readHwp5SectionStreams, HWP5_PASSWORD_REQUIRED } from "../hwp5/parser.js"
import { overlapText, rubyText } from "../hwp5/body-objects.js"
import { unfilledClickHereGuide, isClickHereGuideText } from "../hwp5/body.js"
import {
  decompressStream, parseFileHeader, createParaTextState, appendParaText, readRecords, parseDocInfo,
  TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE, TAG_PARA_RANGE_TAG, TAG_CTRL_HEADER, TAG_LIST_HEADER, TAG_TABLE, TAG_ID_MAPPINGS, TAG_DOC_CHAR_SHAPE,
  FLAG_COMPRESSED, FLAG_ENCRYPTED, FLAG_DISTRIBUTION, FLAG_DRM, FLAG_TRACK_CHANGES,
} from "../hwp5/record.js"
import type { ExtractedImage, IRBlock, PatchOptions, PatchResult, PatchSkip, DiffResult } from "../types.js"
import { breaksShown, diffUnitLists, patchHwpx, patchInput, fallbackText } from "./patcher.js"
import { mergedTablesAsRead } from "./table-form.js"
import { boxPictures, buildOrigUnits, joinSplitBoxes, type OrigUnit } from "./block-map.js"
import { applyMarked, splitGluedBlocks, unwrapFence } from "./block-marks.js"
import { previewTextFromBlocks, PREVIEW_IMAGE_NOTE } from "./preview-text.js"
import { fixTopLevelLastMark } from "./hwp5-cell-lines.js"
import { dropPlacementNotes, newParaAfterObject, noteMovedParas } from "./structure-edit.js"
import { newLinks, noteTextLinks } from "./link-fields.js"
import { anchorAfter, anchorAfterHost, topParaOf, ownPictures, newBlockText, deleteBodyPara, addBodyPara, type BodyAnchor } from "./hwp5-body-paras.js"
import { detectFormat } from "../detect.js"
import { splitMarkdownUnits, joinBoxLines, looseRaw, alignUnitsEx, alignImageNames, summarize, editedFromVisual, editedFromWideCols, tableShapesKnown, LAYOUT_MODE_MISMATCH, coarsePairDoubtful, COARSE_PAIR_SKIP } from "./markdown-units.js"
import { rebaseVisual } from "./visual-edits.js"
import { readCharRefs } from "./char-refs.js"
import { sameLines } from "../table/break-marks.js"
import { EMPHASIS_NOTE } from "./table-patch.js"
import { hwpCharBook, type HwpCharBook } from "./hwp5-char-shape.js"
import { replaceOleStream, renameOleStream } from "./ole-surgeon.js"
import { assertCfbLibraryInput, findCfb } from "../hwp5/cfb-read.js"
import { renumberImages, takeImageSwaps } from "./image-swap.js"
import { applyHwp5ImageSwaps, blankDroppedPictures } from "./image-swap-hwp5.js"
import { acceptTrackedDeletes } from "./hwp5-track-accept.js"
import { resolveParaMappings, resolveTableMappings } from "./hwp5-edit-map.js"
import { type PatchCtx5, modifyUnit5 } from "./hwp5-edit-apply.js"
import { mapTexts, mathCodes, type MathCodes } from "./hwp5-math.js"

export { splitParaText } from "./hwp5-para-stage.js"

// 찾기는 경로 사전을 한 번 만드는 findCfb(라이브러리 찾기는 부를 때마다 전체 경로를 대문자로 다시 만든다)
const CFB: CfbModule = { parse: cfb.parse as CfbModule["parse"], find: findCfb }

interface CfbEntry { name?: string; content?: Buffer | Uint8Array; size?: number }
interface CfbContainer { FileIndex: CfbEntry[]; FullPaths: string[] }
interface CfbModule {
  parse(data: Buffer): CfbContainer
  find(cfb: CfbContainer, path: string): CfbEntry | null
}

// 본문 레코드 태그 — record.ts의 TAG_PARA_SHAPE(0x45)는 본문 맥락에선 LINE_SEG
const TAG_PARA_LINE_SEG = 0x0045
/** 새 평문 문단이 본뜰 문단 모양이 모두 문단 머리(개요·번호·글머리표) 있는 모양일 때의 건너뜀 사유 */
export const NEW_PARA_HEADED = "블록 추가: 본뜰 문단 모양에 문단 번호·글머리표가 있어 미지원 (새 평문이 번호 문단이 되고 뒤 번호가 밀림)"

/** 4바이트 ASCII → u32 컨트롤 ID ("tbl " → 0x74626c20) — parser.ts cid와 동일 */
function cid(s: string): number {
  return ((s.charCodeAt(0) << 24) | (s.charCodeAt(1) << 16) | (s.charCodeAt(2) << 8) | s.charCodeAt(3)) >>> 0
}
const CTRL_TBL = cid("tbl ")
const CTRL_GSO = cid("gso ")
const CTRL_FN = cid("fn  ")
const CTRL_EN = cid("en  ")
const CTRL_HEAD = cid("head")
const CTRL_FOOT = cid("foot")
const CTRL_EQED = cid("eqed")
const CTRL_TCPS = cid("tcps")
const CTRL_TDUT = cid("tdut")

function swap32(id: number): number {
  return (((id & 0xff) << 24) | (((id >>> 8) & 0xff) << 16) | (((id >>> 16) & 0xff) << 8) | ((id >>> 24) & 0xff)) >>> 0
}
function isCtrl(rec: RawRecord, id: number): boolean {
  if (rec.tagId !== TAG_CTRL_HEADER || rec.data.length < 4) return false
  const raw = rec.data.readUInt32LE(0)
  return raw === id || swap32(raw) === id
}

// ─── 레코드 입출력 (엄격 모드 + 재직렬화 동일성 게이트) ──

export interface RawRecord { tagId: number; level: number; data: Buffer }

/** 스트림 끝까지 정확히 소비될 때만 성공 — 잔여/비정형 바이트가 있으면 null */
function readRecordsStrict(stream: Buffer): RawRecord[] | null {
  const recs: RawRecord[] = []
  let off = 0
  while (off < stream.length) {
    if (off + 4 > stream.length) return null
    const h = stream.readUInt32LE(off); off += 4
    const tagId = h & 0x3ff
    const level = (h >>> 10) & 0x3ff
    let size = (h >>> 20) & 0xfff
    if (size === 0xfff) {
      if (off + 4 > stream.length) return null
      size = stream.readUInt32LE(off); off += 4
    }
    if (off + size > stream.length) return null
    recs.push({ tagId, level, data: stream.subarray(off, off + size) })
    off += size
  }
  return recs
}

function serializeRecords(recs: RawRecord[], repl?: Map<number, Buffer | null>, inserts?: Map<number, RawRecord[]>): Buffer {
  const parts: Buffer[] = []
  const push = (tagId: number, level: number, data: Buffer) => {
    const ext = data.length >= 0xfff
    const header = Buffer.alloc(ext ? 8 : 4)
    header.writeUInt32LE(((tagId & 0x3ff) | ((level & 0x3ff) << 10) | ((ext ? 0xfff : data.length) << 20)) >>> 0, 0)
    if (ext) header.writeUInt32LE(data.length, 4)
    parts.push(header, data)
  }
  for (let i = 0; i < recs.length; i++) {
    for (const ins of inserts?.get(i) ?? []) push(ins.tagId, ins.level, ins.data)
    const data = repl?.get(i)
    if (data !== null) push(recs[i].tagId, recs[i].level, data ?? recs[i].data)
  }
  // 섹션 맨 끝에 붙인 레코드(마지막 칸 끝 문단 뒤에 더한 문단 등)
  for (const ins of inserts?.get(recs.length) ?? []) push(ins.tagId, ins.level, ins.data)
  return Buffer.concat(parts)
}

/** 문단 끝 문자(0x0d) 하나만 남은 PARA_TEXT 는 쓰지 않는다. 한글은 빈 문단을 PARA_TEXT 없이(nChars 1) 저장하고, 끝 문자만 든
 *  PARA_TEXT 가 있으면 한글 뷰어가 파일이 손상됐다고 연다(#236, 글이 든 칸을 빈칸으로 만든 패치) */
function dropBareParaEnds(scan: SectionScan5): void {
  const bare = (d: Buffer): boolean => d.length === 2 && d.readUInt16LE(0) === 0x0d
  for (const [i, d] of scan.repl) if (d && scan.records[i].tagId === TAG_PARA_TEXT && bare(d)) scan.repl.set(i, null)
  for (const [i, list] of scan.inserts) scan.inserts.set(i, list.filter(x => !(x.tagId === TAG_PARA_TEXT && bare(x.data))))
}

// ─── 섹션 스캔 ───────────────────────────────────────

export interface ScanPara5 {
  sectionIndex: number
  headerIdx: number
  kind: "body" | "cell" | "other"
  /** PARA_TEXT 레코드 인덱스: -1=없음(빈 문단), -2=복수(미지원) */
  textIdx: number
  charShapeIdx: number
  lineSegIdx: number
  rangeTagCount: number
  /** 범위 태그(형광펜·글자 스타일) 레코드. -1=없음 */
  rangeIdx: number
  ctrlMask: number
  nCharsRaw: number
  /** extractText 결과 (트림 전 원문) — 미기입 누름틀 안내문은 파서처럼 뺀다 */
  rawText: string
  /** 미기입 누름틀 안내문 구간 (뺄 전 글 위치, 오름차순)과 그 누름틀 CTRL_HEADER 레코드 — rawText 에 없다 */
  guides: Array<{ start: number; end: number; ctrl: number }>
  /** 글을 그리는 컨트롤(수식·글자 겹침·덧말)의 PARA_TEXT 바이트 자리 → rawText 에 넣은 글. 수식은 표지다 (hwp5-math) */
  ctrlTexts?: Map<number, string>
  /** 이 문단에 달린 각주·미주마다 그 본문 문단(컨트롤 순서 = 글 속 각주 순서). 각주 문단은 kind "other" 라 달린 문단을 거쳐서만 고친다 (#240) */
  notes?: ScanPara5[][]
  /** 머리말·꼬리말 안 문단. 파서는 이 글을 본문 앞·뒤 블록으로 옮겨 내므로 그 블록만 이 문단을 고친다 */
  pageText?: "header" | "footer"
}

export interface ScanCell5 {
  /** 칸 머리(LIST_HEADER) 레코드 — 첫 2바이트가 칸 문단 수 */
  listHeaderIdx: number
  paras: ScanPara5[]
  /** 칸 문단에 앵커된 중첩 표 (레코드 순서 — IR 칸 blocks 의 표 순서와 같다) */
  tables: ScanTable5[]
}

export interface ScanTable5 {
  sectionIndex: number
  /** 표 컨트롤을 담은 문단(PARA_HEADER) 레코드 — 표 뒤에 문단을 끼울 자리 */
  hostIdx: number
  /** HWPTAG_TABLE 레코드 — 행 수·행별 칸 수 */
  tableIdx: number
  rows: number
  cols: number
  /** "row,col" → 셀 (앵커 좌표 기준) */
  cells: Map<string, ScanCell5>
}

export interface SectionScan5 {
  records: RawRecord[]
  /** 재직렬화 바이트 동일성 통과 여부 — 실패 시 이 섹션 패치 금지 */
  safe: boolean
  paras: ScanPara5[]
  tables: ScanTable5[]
  compressed: boolean
  /** 수정 스테이징: 레코드 인덱스 → 새 데이터 (null 이면 그 레코드를 뺀다) */
  repl: Map<number, Buffer | null>
  /** 삽입 스테이징: 레코드 인덱스 → 그 레코드 앞에 삽입할 신규 레코드들 */
  inserts: Map<number, RawRecord[]>
  /** 머리말·꼬리말 컨트롤마다 그 글(문단을 "\n" 으로 이음, 레코드 순서). 파서가 본문 앞·뒤에 옮겨 낸 블록을 가린다 */
  headerTexts: string[]
  footerTexts: string[]
}

function scanSection(stream: Buffer, sectionIndex: number, compressed: boolean, math?: MathCodes): SectionScan5 {
  const records = readRecordsStrict(stream)
  if (!records) return { records: [], safe: false, paras: [], tables: [], compressed, repl: new Map(), inserts: new Map(), headerTexts: [], footerTexts: [] }
  const safe = serializeRecords(records).equals(stream)

  // 부모 인덱스 계산 (level 기반 스택)
  const parent = new Int32Array(records.length).fill(-1)
  const stack: number[] = []
  for (let i = 0; i < records.length; i++) {
    while (stack.length > 0 && records[stack[stack.length - 1]].level >= records[i].level) stack.pop()
    parent[i] = stack.length > 0 ? stack[stack.length - 1] : -1
    stack.push(i)
  }
  const ancestorCtrl = (i: number, id: number): boolean => {
    for (let p = parent[i]; p >= 0; p = parent[p]) if (isCtrl(records[p], id)) return true
    return false
  }

  // 문단 수집
  const paras: ScanPara5[] = []
  const parasByHeader = new Map<number, ScanPara5>()
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]
    if (rec.tagId !== TAG_PARA_HEADER || rec.data.length < 18) continue
    let textIdx = -1
    let charShapeIdx = -1
    let lineSegIdx = -1
    let rangeIdx = -1
    const state = createParaTextState()
    const ctrlRecs: number[] = [], textRecs: number[] = []
    for (let j = i + 1; j < records.length && records[j].level > rec.level; j++) {
      if (records[j].level !== rec.level + 1) continue
      const t = records[j].tagId
      if (t === TAG_PARA_TEXT) {
        textIdx = textIdx === -1 ? j : -2
        textRecs.push(j)
      } else if (t === TAG_CHAR_SHAPE && charShapeIdx === -1) charShapeIdx = j
      else if (t === TAG_PARA_LINE_SEG && lineSegIdx === -1) lineSegIdx = j
      else if (t === TAG_PARA_RANGE_TAG && rangeIdx === -1) rangeIdx = j
      else if (t === TAG_CTRL_HEADER) ctrlRecs.push(j)
    }
    // 컨트롤이 그리는 글도 파서처럼 그 자리에 둔다. 수식은 표지로
    let ctrlTexts: ScanPara5["ctrlTexts"], mathEnd = -1
    for (const j of textRecs) appendParaText(state, records[j].data, (idx, _id, _del, position) => {
      const at = ctrlRecs[idx]
      if (at === undefined) return null
      const code = isCtrl(records[at], CTRL_EQED) ? math?.ofControl(records, at) : null
      const shown = code ? (position === mathEnd ? " " : "") + code  // 맞닿은 수식 둘 사이에는 파서가 빈칸을 둔다
        : isCtrl(records[at], CTRL_TCPS) ? overlapText(records[at].data) : isCtrl(records[at], CTRL_TDUT) ? rubyText(records[at].data) : ""
      if (code) mathEnd = position + 8
      if (shown) (ctrlTexts ??= new Map()).set(position * 2, shown)
      return shown || null
    })
    // 미기입 누름틀 안내문은 파서가 글에서 뺀다(인쇄되지 않는 글) — 소스맵 글도 빼야 IR 문단과 맞는다
    const guides: ScanPara5["guides"] = []
    for (const r of [...state.fieldRanges].sort((a, b) => a.start - b.start)) {
      const ctrl = ctrlRecs[r.ctrlIdx] ?? -1
      const guide = ctrl >= 0 ? unfilledClickHereGuide(records[ctrl].data) : undefined
      if (guide === undefined || !isClickHereGuideText(state.text.slice(r.start, r.end), guide)) continue
      if (guides.length && r.start < guides[guides.length - 1].end) continue
      guides.push({ start: r.start, end: r.end, ctrl })
    }
    let rawText = state.text
    for (const g of [...guides].reverse()) rawText = rawText.slice(0, g.start) + rawText.slice(g.end)

    // 분류: 컨트롤 무관(또는 글상자 내부) → body, 그 외 → other.
    // 표 셀 문단은 아래 표 수집 패스에서 "cell"로 재분류된다 (셀 문단은
    // LIST_HEADER의 자식이 아니라 같은 레벨 형제 — 부모 체인으론 식별 불가).
    let ctrlSeen = false, nonGso = false
    for (let a = parent[i]; a >= 0; a = parent[a]) {
      if (records[a].tagId === TAG_CTRL_HEADER) {
        ctrlSeen = true
        if (!isCtrl(records[a], CTRL_GSO)) nonGso = true
      }
    }
    const kind: ScanPara5["kind"] = !ctrlSeen || !nonGso ? "body" : "other"

    const para: ScanPara5 = {
      sectionIndex, headerIdx: i, kind, textIdx, charShapeIdx, lineSegIdx,
      rangeTagCount: rec.data.readUInt16LE(14),
      rangeIdx,
      ctrlMask: rec.data.readUInt32LE(4),
      nCharsRaw: rec.data.readUInt32LE(0),
      rawText,
      guides,
      ctrlTexts,
    }
    paras.push(para)
    parasByHeader.set(i, para)
  }

  // 머리말·꼬리말 컨트롤 안 문단 (안의 표 칸 문단까지): 파서가 컨트롤 글을 문단 "\n" 으로 이어 본문 앞·뒤 블록으로 낸다
  const headerTexts: string[] = [], footerTexts: string[] = []
  for (let i = 0; i < records.length; i++) {
    const kind = isCtrl(records[i], CTRL_HEAD) ? "header" : isCtrl(records[i], CTRL_FOOT) ? "footer" : undefined
    if (!kind) continue
    const lines: string[] = []
    for (let j = i + 1; j < records.length && records[j].level > records[i].level; j++) {
      const p = parasByHeader.get(j)
      if (!p) continue
      p.pageText = kind
      if (parent[j] === i) lines.push(p.rawText)
    }
    const text = lines.join("\n").trim()
    if (text) (kind === "header" ? headerTexts : footerTexts).push(text)
  }

  // 각주·미주 본문 문단 — 각주 컨트롤의 LIST_HEADER 아래 문단은 컨트롤 직속(칸 문단과 같은 꼴)이다. 달린 문단의 notes 로 올린다
  for (let i = 0; i < records.length; i++) {
    if (!isCtrl(records[i], CTRL_FN) && !isCtrl(records[i], CTRL_EN)) continue
    const host = parent[i] >= 0 ? parasByHeader.get(parent[i]) : undefined
    if (!host) continue
    const list: ScanPara5[] = []
    for (let j = i + 1; j < records.length && records[j].level > records[i].level; j++) {
      const np = parent[j] === i ? parasByHeader.get(j) : undefined
      if (np) list.push(np)
    }
    (host.notes ??= []).push(list)
  }

  /** 표 CTRL_HEADER(i) → 소스맵 표. 칸마다 칸 문단에 앵커된 중첩 표도 모은다 (깊이 8 — 파서 중첩 상한과 같은 폭) */
  const scanTable = (i: number, depth: number): ScanTable5 | null => {
    const ctrlLevel = records[i].level
    let rows = 0, cols = 0, tableIdx = -1
    for (let j = i + 1; j < records.length && records[j].level > ctrlLevel; j++) {
      if (records[j].level === ctrlLevel + 1 && records[j].tagId === TAG_TABLE && records[j].data.length >= 8) {
        rows = records[j].data.readUInt16LE(4)
        cols = records[j].data.readUInt16LE(6)
        tableIdx = j
        break
      }
    }
    if (tableIdx < 0 || rows === 0 || cols === 0) return null
    // 셀 문단은 LIST_HEADER와 같은 레벨의 후속 형제 — parser.ts parseCell과 동일 경계
    const cells = new Map<string, ScanCell5>()
    let j = tableIdx + 1
    while (j < records.length && records[j].level > ctrlLevel) {
      if (records[j].tagId !== TAG_LIST_HEADER) { j++; continue }
      const lh = records[j]
      const cellLevel = lh.level
      const cellParas: ScanPara5[] = []
      const cellTables: ScanTable5[] = []
      let k = j + 1
      while (k < records.length) {
        const r = records[k]
        if (r.level < cellLevel) break
        if (r.level === cellLevel && (r.tagId === TAG_LIST_HEADER || r.tagId === TAG_TABLE)) break
        if (r.level === cellLevel && r.tagId === TAG_PARA_HEADER) {
          const cp = parasByHeader.get(k)
          if (cp) { cp.kind = "cell"; cellParas.push(cp) }
        }
        // 칸 문단 직속 표 컨트롤 = 칸 안 중첩 표
        if (r.level === cellLevel + 1 && depth < 8 && isCtrl(r, CTRL_TBL) && records[parent[k]]?.tagId === TAG_PARA_HEADER) {
          const nested = scanTable(k, depth + 1)
          if (nested) cellTables.push(nested)
        }
        k++
      }
      if (lh.data.length >= 16) {
        cells.set(`${lh.data.readUInt16LE(10)},${lh.data.readUInt16LE(8)}`, { listHeaderIdx: j, paras: cellParas, tables: cellTables })
      }
      j = k
    }
    return { sectionIndex, hostIdx: parent[i], tableIdx, rows, cols, cells }
  }

  // 최상위 표 수집 (다른 tbl 내부에 중첩된 표 제외 — IR 최상위 표 서수와 정렬). 중첩 표는 칸의 tables 로
  const tables: ScanTable5[] = []
  for (let i = 0; i < records.length; i++) {
    if (!isCtrl(records[i], CTRL_TBL) || ancestorCtrl(i, CTRL_TBL)) continue
    const t = scanTable(i, 0)
    if (t) tables.push(t)
  }

  return { records, safe, paras, tables, compressed, repl: new Map(), inserts: new Map(), headerTexts, footerTexts }
}

// ─── 메인 API ────────────────────────────────────────

/**
 * 원본 HWP 5.x와 편집된 마크다운으로 서식 보존 패치본을 만든다.
 *
 * @param source 원본 HWP 바이트(Uint8Array·Buffer·ArrayBuffer, OLE2/CFB. 속이 HWPX(ZIP)인 문서는 patchHwpx 로 넘긴다)
 * @param editedMarkdown parse(original).markdown을 편집한 마크다운
 */
export async function patchHwp(
  source: Uint8Array | ArrayBuffer,
  editedMarkdown: string,
  options?: PatchOptions,
): Promise<PatchResult> {
  const input = patchInput(source, editedMarkdown)
  if (!(input instanceof Uint8Array)) return input
  const original = input
  // .hwp 이름의 HWPX 등 속이 HWP 5.x 가 아닌 입력 — 매직 바이트 판정·거절은 patchHwpx 한 곳에서 (설명도 거기)
  if (detectFormat(new Uint8Array(original.subarray(0, 512)).buffer) !== "hwp") return patchHwpx(original, editedMarkdown, options)
  const skipped: PatchSkip[] = []
  let applied = 0
  const originalBuf = Buffer.from(original.buffer, original.byteOffset, original.byteLength)

  // 1) CFB + FileHeader — 배포용/암호화 거부
  let cfb: CfbContainer
  try {
    // 라이브러리가 끝없이 돌거나 제곱으로 부푸는 컨테이너(순환 사슬·깊은 디렉터리)는 부르기 전에 거른다
    assertCfbLibraryInput(originalBuf)
    cfb = CFB.parse(originalBuf)
  } catch (err) {
    return fail(`CFB 컨테이너 파싱 실패: ${msg(err)}`)
  }
  const fhEntry = CFB.find(cfb, "/FileHeader")
  if (!fhEntry?.content) return fail("FileHeader 스트림이 없습니다 — HWP 5.x 파일이 아닙니다")
  let flags: number
  try {
    flags = parseFileHeader(Buffer.from(fhEntry.content)).flags
  } catch (err) {
    return fail(`FileHeader 파싱 실패: ${msg(err)}`)
  }
  // 열기 암호 문서는 파서와 같은 암호 안내로(DRM 이 함께 걸렸으면 파서처럼 DRM 쪽으로): MCP 가 그 문장을 도구에 맞게 바꾼다
  if ((flags & FLAG_ENCRYPTED) && !(flags & FLAG_DRM)) return fail(HWP5_PASSWORD_REQUIRED)
  if (flags & (FLAG_ENCRYPTED | FLAG_DISTRIBUTION | FLAG_DRM)) {
    return fail("암호화/배포용/DRM 문서는 패치를 지원하지 않습니다")
  }
  const compressed = (flags & FLAG_COMPRESSED) !== 0
  // 글자 모양 책 — 새 글을 마크다운 서식대로 넣을 짝 글자 모양 (DocInfo 를 못 읽으면 없음: 서식은 들어갈 run 그대로). 짝이 없을 때
  // 새로 만드는 건 DocInfo 를 바이트 그대로 다시 쓸 수 있고 ID_MAPPINGS 글자 모양 개수가 레코드 수와 맞을 때만
  let charBook: HwpCharBook | undefined
  let docInfoRecs: RawRecord[] | undefined
  let docInfoRead: RawRecord[] = []
  try {
    const di = CFB.find(cfb, "/DocInfo")?.content
    if (di) {
      const stream = compressed ? decompressStream(Buffer.from(di)) : Buffer.from(di)
      const recs = readRecordsStrict(stream)
      const idm = recs?.find(r => r.tagId === TAG_ID_MAPPINGS)
      const writable = !!recs && !!idm && idm.data.length >= 40 && serializeRecords(recs).equals(stream)
        && idm.data.readInt32LE(36) === recs.filter(r => r.tagId === TAG_DOC_CHAR_SHAPE).length
        && recs.map(r => r.tagId).lastIndexOf(TAG_DOC_CHAR_SHAPE) < recs.length - 1
      docInfoRead = recs ?? readRecords(stream)
      charBook = hwpCharBook(docInfoRead, writable)
      if (writable) docInfoRecs = recs!
    }
  } catch { /* 책 없이 — 서식은 run 그대로 */ }

  // 2) 원본 파싱 (기존 파서 그대로 — IR 블록 확보)
  //    원본 표 서수로 위치를 찾으므로 틀 표를 풀지 않은 keep 출력이 기준 — 편집본이 기본(visual) 출력이면 분명히 알린다
  //    편집본이 끝 빈 열 보존(--keep-empty-cols) 추출이면 그 IR 이 기준 — 기본 추출은 끝 빈 입력칸을 잘라 그 칸을 채울 수 없다 (#144)
  let origBlocks: IRBlock[]
  let origParsed: { markdown: string; images?: ExtractedImage[] }
  let keepTrailingEmptyCols = false
  try {
    const trimmed = parseHwp5Document(originalBuf, { layoutTables: "keep" })
    // parse() 가 바꾼 그림 확장자(BMP → PNG 등)는 원본 이름으로 — 그림 블록이 "바뀜"으로 건너뛰지 않게
    editedMarkdown = readCharRefs(alignImageNames(unwrapFence(editedMarkdown), trimmed.markdown), trimmed.markdown)
    // 편집본 표가 모두 끝 빈 열을 자른 추출의 표 모양이면 보존 추출을 따로 파싱하지 않는다 (HWPX patcher 와 같다)
    const wide = tableShapesKnown(trimmed.markdown, editedMarkdown) ? null
      : parseHwp5Document(originalBuf, { layoutTables: "keep", keepTrailingEmptyCols: true })
    keepTrailingEmptyCols = !!wide && editedFromWideCols(trimmed.markdown, wide.markdown, editedMarkdown)
    const kept = keepTrailingEmptyCols && wide ? wide : trimmed
    origBlocks = kept.blocks
    origParsed = kept
    const visual = parseHwp5Document(originalBuf, { keepTrailingEmptyCols }).markdown
    // 기본 출력이 keep과 달라도 글을 고치지 않았다면 위치 매핑 없이 원본을 그대로 돌려준다.
    if (kept.markdown !== visual && editedMarkdown === visual) {
      const verification = options?.verify === false ? undefined
        : diffUnitLists(splitMarkdownUnits(visual), splitMarkdownUnits(editedMarkdown))
      return { success: true, data: new Uint8Array(original), applied: 0, skipped, verification }
    }
    if (editedFromVisual(kept.markdown, visual, editedMarkdown)) {
      // 끝 빈 열을 남긴 추출인지는 기본 출력끼리 다시 견준다 (HWPX patcher 와 같다)
      let from = visual
      if (wide) {
        const other = parseHwp5Document(originalBuf, { keepTrailingEmptyCols: !keepTrailingEmptyCols }).markdown
        if (editedFromWideCols(keepTrailingEmptyCols ? other : from, keepTrailingEmptyCols ? from : other, editedMarkdown) !== keepTrailingEmptyCols) {
          keepTrailingEmptyCols = !keepTrailingEmptyCols
          origParsed = keepTrailingEmptyCols ? wide : trimmed
          origBlocks = (keepTrailingEmptyCols ? wide : trimmed).blocks
          from = other
        }
      }
      const moved = rebaseVisual(from, editedMarkdown, origParsed.markdown)
      if (moved === null) return fail(LAYOUT_MODE_MISMATCH)
      editedMarkdown = moved
    }
  } catch (err) {
    return fail(`원본 HWP 파싱 실패: ${msg(err)}`)
  }

  // 3) 섹션 스트림 스캔
  const sectionPaths = cfb.FullPaths
    .map(p => p.replace(/^Root Entry/, ""))
    .filter(p => /^\/BodyText\/Section\d+$/.test(p))
    .sort((a, b) => Number(a.match(/\d+$/)![0]) - Number(b.match(/\d+$/)![0]))
  if (sectionPaths.length === 0) return fail("BodyText 섹션 스트림을 찾을 수 없습니다")
  // 변경 추적으로 합쳐진 구역은 같은 글이 구역마다 한 벌씩 저장돼 있다. 한 벌만 고치고 추적 표시를 끄면 한글이 옛 글이 든 나머지 벌까지 그린다
  if ((flags & FLAG_TRACK_CHANGES) && editedMarkdown !== origParsed.markdown) {
    const c = openHwp5Container(originalBuf)
    if (joinedSections(c, readHwp5SectionStreams(c)).size) return fail("변경 추적으로 구역이 합쳐진 문서라 고칠 수 없습니다. 한글에서 변경 내용을 모두 적용해 저장한 파일로 다시 고치세요")
  }

  const scans: SectionScan5[] = []
  const math = mathCodes(origParsed.markdown, editedMarkdown)
  if (math) mapTexts(origBlocks, math.mask)
  // 변경 추적 문서: 고친 것이 있으면 아래(6)에서 추적 표시를 끈다. 그러면 파서는 추적으로 지운 구간을 숨기지 않아 지운 글이 되살아난다.
  // 본문의 추적 지움을 먼저 수락해(지운 글을 실제로 지움) 그 본문을 스캔·편집하고, 고친 것이 있으면 그 구역도 다시 쓴다.
  // 지운 글을 뺀 문단 글은 파서 글(지움을 숨긴 글)과 같아 지운 구간이 든 문단도 짝지어 고칠 수 있다
  const accepted = new Set<number>()
  let trackFailed = 0
  for (let i = 0; i < sectionPaths.length; i++) {
    const entry = CFB.find(cfb, sectionPaths[i])
    if (!entry?.content) return fail(`섹션 스트림 읽기 실패: ${sectionPaths[i]}`)
    let stream: Buffer
    try {
      stream = compressed ? decompressStream(Buffer.from(entry.content)) : Buffer.from(entry.content)
    } catch (err) {
      return fail(`섹션 압축 해제 실패: ${msg(err)}`)
    }
    if (flags & FLAG_TRACK_CHANGES) {
      const recs = readRecordsStrict(stream)
      const acc = recs && serializeRecords(recs).equals(stream) ? acceptTrackedDeletes(recs) : null
      if (acc) {
        trackFailed += acc.failed
        if (acc.paras) { stream = serializeRecords(acc.records); accepted.add(i) }
      }
    }
    scans.push(scanSection(stream, i, compressed, math))
  }

  // 4) 유닛 구성 + 정렬 (HWPX 패처와 동일한 마크다운 도메인 diff)
  const origUnits = buildOrigUnits(origBlocks), boxed = boxPictures(origUnits, origBlocks)
  const editedUnits = splitGluedBlocks(joinSplitBoxes(joinBoxLines(splitMarkdownUnits(math ? math.mask(editedMarkdown) : editedMarkdown), boxed), origUnits, origBlocks), origUnits, k => origBlocks[origUnits[k].blockIdx].type === "table")
  // 거친 정렬(대형 문서에서 편집이 너무 많음)의 추가·삭제는 실제 편집이 아닐 수 있다 — 본문 문단 더하기·빼기를 하지 않는다
  const { pairs, coarse } = alignUnitsEx(origUnits.map(u => looseRaw(u.raw)), editedUnits.map(u => looseRaw(u.raw)))
  // 그림 경로만 바뀐 곳(#271): 편집 유닛은 원본 경로로 되돌리고 그림 데이터는 아래에서 바꾼다
  const swaps = takeImageSwaps(pairs, origUnits, editedUnits)

  const tableMap = resolveTableMappings(origBlocks, scans.flatMap(s => s.tables))
  // IR 표로 짝지은 표의 칸 문단(중첩 표 포함)은 그 표 블록 몫이다. 문단 블록과 짝지으면 같은 글의 표 칸을 고친다 (48차 리뷰)
  const tableParas = new Set<ScanPara5>()
  const addTable = (t: ScanTable5): void => { for (const c of t.cells.values()) { c.paras.forEach(p => tableParas.add(p)); c.tables.forEach(addTable) } }
  for (const t of tableMap.values()) addTable(t)
  const paraMap = resolveParaMappings(origBlocks, scans, tableParas)

  // 5) 변경 적용 (스테이징)
  const ctx: PatchCtx5 = { origBlocks, paraMap, scans, tableMap, skipped, keepLineseg: options?.keepLineseg === true, charBook }
  const unitKeys = origUnits.map(u => (u.kind === "text" && !origBlocks[u.blockIdx]?.headOnly ? fallbackText(u.raw, origBlocks[u.blockIdx]).plain.replace(/\s+/g, "") : ""))
  // 본문 문단 더하기·빼기 — 바로 앞 원문 블록(문단·표 담은 문단) 뒤가 새 문단 자리다
  let anchor: BodyAnchor | null = null, anchorBlock = -1
  const bodyEdited = new Set<SectionScan5>()
  // 문단 모양의 문단 머리(개요·번호·글머리표): 새 문단은 문단 모양을 본뜨므로 머리 있는 모양을 본뜨면 새 평문이 번호 문단이 되고 뒤 번호가 밀린다
  // (HWPX 구조 편집이 자동 번호 문단을 견본에서 빼는 것과 같다). DocInfo 를 못 읽으면 머리 없음으로 본다
  const paraHeads = parseDocInfo(docInfoRead.map(r => ({ ...r, size: r.data.length }))).paraShapes.map(s => s.headType)
  const headed = (p: ScanPara5): boolean => {
    const d = scans[p.sectionIndex].records[p.headerIdx].data
    return d.length >= 10 && (paraHeads[d.readUInt16LE(8)] ?? 0) > 0
  }
  const plainBlock = (i: number): ScanPara5 | undefined => {
    const b = origBlocks[i], p = paraMap.get(i)?.para
    return b?.type === "paragraph" && b.text && !b.style?.bold && p && p.kind === "body" && scans[p.sectionIndex].records[p.headerIdx].level === 0 && !headed(p) ? p : undefined
  }
  /** 같은 수준 제목 문단(컨트롤 없는 본문 맨 위) — 가까운 것부터 */
  const headingTemplateNear = (i: number, level: number): ScanPara5 | undefined => {
    const ok = (k: number): ScanPara5 | undefined => {
      const b = origBlocks[k], p = paraMap.get(k)?.para
      return b?.type === "heading" && (b.level ?? 2) === level && p && p.kind === "body" && scans[p.sectionIndex].records[p.headerIdx].level === 0 && p.ctrlMask === 0 ? p : undefined
    }
    for (let d = 0; d < origBlocks.length; d++) {
      const p = (i - d >= 0 ? ok(i - d) : undefined) ?? ok(i + d + 1)
      if (p) return p
      if (i - d < 0 && i + d + 1 >= origBlocks.length) break
    }
    return undefined
  }
  /** 같은 구역의 가까운 평문 문단. 다른 구역 문단의 레코드 번호로 새 문단 머리·글자 모양을 읽으면 엉뚱한 레코드를 복사한다 */
  const plainTemplateNear = (i: number, section: number): ScanPara5 | undefined => {
    if (i < 0 || plainBlock(i)) return undefined  // 앞 블록이 평문 문단이면 그 모양 그대로
    const near = (k: number) => { const p = plainBlock(k); return p?.sectionIndex === section ? p : undefined }
    for (let d = 1; d <= 30; d++) {
      const p = near(i + d) ?? near(i - d)
      if (p) return p
    }
    return undefined
  }
  const anchorOf = (u: OrigUnit): BodyAnchor | null => {
    if (u.fragment) return null
    if (u.kind === "text") {
      const p = paraMap.get(u.blockIdx)?.para
      return p ? anchorAfter(scans[p.sectionIndex], p) : null
    }
    const t = tableMap.get(u.blockIdx)
    return t ? anchorAfterHost(scans[t.sectionIndex], t.hostIdx, scans[t.sectionIndex].paras) : null
  }
  // 개체를 띄운 문단: 파서는 그 문단 글 뒤에 표·그림·글상자 블록을 낸다. 문단 글 바로 뒤(개체 블록 앞)에 넣은 새 문단도 레코드로는 그 문단
  // (컨트롤 포함) 뒤에만 들어가 다시 읽으면 개체 뒤에 온다. 자리가 다르다고 부분 적용으로 알린다. 그림 블록은 레코드 자리를 몰라 바로 앞
  // 블록의 문단에 든 그림 수만큼만 그 문단 것으로 센다 (HWPX structure-edit lastUnitOf 와 같다)
  const hostOf = (bi: number): string | undefined => {
    const t = tableMap.get(bi), p = paraMap.get(bi)?.para
    return t ? `${t.sectionIndex}:${topParaOf(scans[t.sectionIndex], t.hostIdx)}` : p && `${p.sectionIndex}:${topParaOf(scans[p.sectionIndex], p.headerIdx)}`
  }
  const hostLast = new Map<string, { bi: number; what: "표" | "그림" | "글상자" }>()
  {
    let cur: string | undefined, pics = 0
    origBlocks.forEach((b, bi) => {
      if (b.type === "image") {
        if (cur && pics > 0) { pics--; hostLast.set(cur, { bi, what: "그림" }) }
        return
      }
      const host = hostOf(bi)
      if (!host) pics = 0
      else if (host !== cur) { const [s, h] = host.split(":").map(Number); pics = ownPictures(scans[s], h) }
      cur = host
      if (host) hostLast.set(host, { bi, what: b.type === "table" ? "표" : "글상자" })
    })
  }
  const pastObject = (u: OrigUnit): "표" | "그림" | "글상자" | undefined => {
    const host = u.fragment ? undefined : hostOf(u.blockIdx)
    const last = host ? hostLast.get(host) : undefined
    return last && last.bi > u.blockIdx ? last.what : undefined
  }
  let anchorPast: ReturnType<typeof pastObject>
  const added: number[] = []
  const notePast = (raw: string): void => { if (anchorPast) skipped.push({ reasonCode: "NEW_PARA_PLACEMENT", reason: newParaAfterObject(anchorPast), after: summarize(raw), partial: true }) }
  for (const [oi, ei] of pairs) {
    if (oi !== null && ei !== null) {
      const orig = origUnits[oi]
      const edited = editedUnits[ei]
      anchor = anchorOf(orig); anchorBlock = orig.blockIdx; anchorPast = pastObject(orig)
      if (looseRaw(orig.raw) === looseRaw(edited.raw) || orig.kind === "text" && edited.kind === "text" && sameLines(orig.raw, edited.raw)) continue
      // 거친 정렬은 가운데를 자리대로 짝짓는다. 종류나 글이 크게 다른 짝은 한 칸 밀린 짝일 수 있어 건너뛴다 (HWPX 와 같다)
      if (coarse && coarsePairDoubtful(orig, edited)) {
        skipped.push({ reasonCode: "COARSE_ALIGN", reason: COARSE_PAIR_SKIP, before: summarize(orig.raw), after: summarize(edited.raw) })
        continue
      }
      applied += applyMarked(orig, edited, skipped, u => modifyUnit5(oi, orig, u, ctx, unitKeys, origUnits))
    } else if (oi !== null) {
      const u = origUnits[oi], p = u.kind === "text" && !u.fragment ? paraMap.get(u.blockIdx)?.para : undefined
      anchor = anchorOf(u); anchorBlock = u.blockIdx; anchorPast = pastObject(u)
      if (p && !coarse && deleteBodyPara(scans[p.sectionIndex], p)) { applied++; bodyEdited.add(scans[p.sectionIndex]); continue }
      skipped.push({ reasonCode: "BLOCK_REMOVE_UNSUPPORTED", reason: "블록 삭제는 미지원 (v1), 원본 유지", before: summarize(u.raw) })
    } else if (ei !== null) {
      // 새 제목 "## 절" — 같은 수준 원문 제목 문단(글자 크기·문단 모양)을 본뜬다. 같은 수준 제목이 없으면 건너뜀
      const plain = editedUnits[ei].kind === "text" && !editedUnits[ei].code
      const hm = plain ? /^(#{1,6})\s+(.+)$/.exec(editedUnits[ei].raw.trim()) : null
      if (hm && anchor && anchor.scan.safe && !coarse) {
        const nt = newBlockText(hm[2]), tpl = headingTemplateNear(anchorBlock, hm[1].length)
        if (nt && tpl && tpl.sectionIndex === scans.indexOf(anchor.scan)) {
          const missed = addBodyPara({ ...anchor, tpl }, nt, charBook, true)
          if (missed) skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, after: summarize(editedUnits[ei].raw), partial: true })
          notePast(editedUnits[ei].raw)
          applied++; added.push(ei); bodyEdited.add(anchor.scan); continue
        }
      }
      const text = plain && !hm ? newBlockText(editedUnits[ei].raw) : null
      // 새 문단이 앞 제목·굵은 문단 모양을 물려받으면 제목·굵은 글로 읽힌다. 가까운 평문 문단 모양으로. 강조 조각은 서식만 다른 글자 모양.
      // 문단 머리(번호·글머리표) 있는 모양만 남으면 넣지 않는다. 새 평문이 "2." 번호 문단이 되어 뒤 번호를 민다
      const tpl = text && anchor ? plainTemplateNear(anchorBlock, scans.indexOf(anchor.scan)) ?? anchor.tpl : undefined
      if (text && anchor && tpl && !headed(tpl) && anchor.scan.safe && !coarse) {
        const missed = addBodyPara({ ...anchor, tpl }, text, charBook)
        if (missed) skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, after: summarize(editedUnits[ei].raw), partial: true })
        notePast(editedUnits[ei].raw)
        applied++; added.push(ei); bodyEdited.add(anchor.scan); continue
      }
      skipped.push({ reasonCode: "BLOCK_ADD_UNSUPPORTED", reason: !text ? "블록 추가는 글 문단만 지원 (본뜰 제목이 없는 새 제목·인용·표·코드·수식·링크는 미지원)" : tpl && headed(tpl) ? NEW_PARA_HEADED : "블록 추가: 앞 원문 블록을 못 찾아 미지원", after: summarize(editedUnits[ei].raw) })
    }
  }
  for (const scan of bodyEdited) fixTopLevelLastMark(scan)
  const swapped = await applyHwp5ImageSwaps({
    swaps, readBin: path => { const c = CFB.find(cfb, path)?.content; return c ? Buffer.from(c) : undefined },
    docInfo: docInfoRecs, docInfoRead, docCompressed: compressed, sections: scans, images: origParsed.images ?? [],
    origMarkdown: origParsed.markdown, source: options?.images, edited: editedUnits, skipped,
  })
  applied += swapped.applied
  if (math) mapTexts([skipped, editedUnits], math.unmask)

  // 6) 섹션 재직렬화 + 재압축 + 섹터 레벨 in-place 교체 — 컨테이너 전체 재조립 없음
  //    (수정된 섹션의 데이터 섹터/FAT 체인/디렉토리 start·size 외에는 원본 바이트 유지)
  let data: Uint8Array
  const warnings: string[] = []
  // 패치본 재파싱은 한 번만: 미리보기 글과 검증이 같이 쓴다(PrvText 는 파서가 읽지 않는다). 원본 구조 그대로(keep) 파싱이라
  // 미리보기 글도 한글처럼 표를 행마다 칸 글로 쓴다 (HWPX patcher 와 같다)
  let reparsed: ReturnType<typeof parseHwp5Document> | undefined
  const dirty = scans.some(s => s.repl.size > 0 || s.inserts.size > 0) || swapped.streams.length > 0
  if (!dirty) {
    data = new Uint8Array(original)
  } else {
    try {
      let out = originalBuf
      for (let i = 0; i < scans.length; i++) {
        if (scans[i].repl.size === 0 && scans[i].inserts.size === 0 && !accepted.has(i)) continue
        dropBareParaEnds(scans[i])
        const newStream = serializeRecords(scans[i].records, scans[i].repl, scans[i].inserts)
        const content = compressed ? compressWithTail(newStream) : newStream
        out = replaceOleStream(out, sectionPaths[i], content)
      }
      // 그림 교체(BinData 스트림 내용, 형식이 바뀌면 이름)와 지운 행의 그림 비우기
      for (const st of [...swapped.streams, ...blankDroppedPictures({ sections: scans, docInfo: docInfoRead, docCompressed: compressed, names: (cfb.FileIndex ?? []).map(e => e?.name ?? "") })]) {
        out = replaceOleStream(out, st.path, st.content)
        if (st.rename) out = renameOleStream(out, st.path, st.rename)
      }
      // 새로 만든 글자 모양(붙인 글을 마크다운 서식대로): CHAR_SHAPE 끝에 덧붙이고 ID_MAPPINGS 개수를 올린다.
      // 그림 교체로 BIN_DATA 확장자를 고쳤어도 다시 쓴다
      const added = charBook?.added() ?? []
      if ((added.length || swapped.docInfoDirty) && docInfoRecs) {
        const last = docInfoRecs.map(r => r.tagId).lastIndexOf(TAG_DOC_CHAR_SHAPE)
        const idm = docInfoRecs.findIndex(r => r.tagId === TAG_ID_MAPPINGS)
        const counts = Buffer.from(docInfoRecs[idm].data)
        counts.writeInt32LE(counts.readInt32LE(36) + added.length, 36)
        const stream = serializeRecords(docInfoRecs, added.length ? new Map([[idm, counts]]) : new Map(),
          added.length ? new Map([[last + 1, added.map(data => ({ tagId: TAG_DOC_CHAR_SHAPE, level: docInfoRecs![last].level, data }))]]) : new Map())
        out = replaceOleStream(out, "/DocInfo", compressed ? compressWithTail(stream) : stream)
      }
      // 변경 추적 문서는 한컴이 ViewText(고치기 전 사본)를 그려 고친 글이 화면에 안 나온다 — 추적 표시를 끄면 BodyText 를 그린다
      // (한컴 맥 실측: 표시를 끈 패치본은 고친 글이 보이고 글자 수가 추적 기록을 뺀 지금 내용만큼으로 준다)
      if (flags & FLAG_TRACK_CHANGES) {
        const header = Buffer.from(fhEntry.content)
        header.writeUInt32LE((flags & ~FLAG_TRACK_CHANGES) >>> 0, 36)
        out = replaceOleStream(out, "/FileHeader", header)
        warnings.push("변경 내용 추적 문서라 한글이 고친 본문을 그리도록 추적 표시를 껐습니다. 한글에서는 지금 내용만 보이고 누가 무엇을 바꿨는지의 기록은 보이지 않습니다(원본 파일에는 남아 있음)." +
          (accepted.size ? " 추적으로 지운 글은 패치본에서 실제로 지웠습니다(지움 수락)." : ""))
        if (trackFailed) warnings.push(`추적으로 지운 구간이 든 문단 ${trackFailed}개는 문단 레코드를 맞게 고칠 수 없어 지움을 수락하지 못했습니다. 그 문단의 지운 글이 다시 보일 수 있습니다.`)
      }
      // 미리보기 글(PrvText, UTF-16LE) — 고친 본문으로 다시 쓴다. 고치기 전 글(지운 개인정보 포함)이 남지 않게 (#248)
      if (CFB.find(cfb, "/PrvText")?.content) {
        reparsed = parseHwp5Document(out, { layoutTables: "keep", keepTrailingEmptyCols })
        const text = previewTextFromBlocks(reparsed.blocks)
        out = replaceOleStream(out, "/PrvText", Buffer.from(text, "utf16le"))
      }
      if (CFB.find(cfb, "/PrvImage")?.content) warnings.push(PREVIEW_IMAGE_NOTE)
      data = new Uint8Array(out)
    } catch (err) {
      return { success: false, applied: 0, skipped, error: `HWP 섹터 수술 실패: ${msg(err)}` }
    }
  }

  // 7) 자동 검증 — 패치본 재파싱 vs 편집 마크다운
  let verification: DiffResult | undefined
  if (options?.verify !== false) {
    try {
      reparsed ??= parseHwp5Document(Buffer.from(data), { layoutTables: "keep", keepTrailingEmptyCols })
      const got = mergedTablesAsRead(joinBoxLines(splitMarkdownUnits(reparsed.markdown), boxed)).map(breaksShown), want = mergedTablesAsRead(renumberImages(editedUnits, origParsed.images, reparsed.images)).map(breaksShown)
      verification = diffUnitLists(got, want)
      dropPlacementNotes(skipped, verification)
      noteMovedParas(skipped, got, want, added)
      noteTextLinks(skipped, newLinks(origParsed.markdown, editedMarkdown, pairs.flatMap(([oi, ei]): Array<[string, string]> => (oi !== null && ei !== null ? [[origUnits[oi].raw, editedUnits[ei].raw]] : []))), origParsed.markdown, reparsed.markdown)
    } catch (err) {
      return { success: false, applied, skipped, error: `패치본 재파싱 실패 — 패치 중단: ${msg(err)}` }
    }
  }

  return { success: true, data, applied, skipped, verification, ...(warnings.length ? { warnings } : {}) }

  function fail(error: string): PatchResult {
    return { success: false, applied: 0, skipped, error }
  }
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// ─── 문단 매핑 (IR 블록 ↔ 스캔 문단) ─────────────────

// CRC-32 (IEEE) — zlib.crc32 는 Node 22.2+ 전용이라 engines(>=18) 범위에서 직접 계산한다
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/**
 * 한컴 압축 스트림 재현 — raw deflate 뒤 8바이트 꼬리(CRC32(비압축) LE + 비압축 크기 LE).
 * 한컴 실저장본의 BodyText/DocInfo 압축 스트림 전수에서 확인된 형식(#71, 코퍼스 실측 7/7).
 * 꼬리 없이도 inflateRawSync 는 열리지만, 원본 충실성을 위해 재작성 스트림에도 복원한다.
 */
export function compressWithTail(raw: Buffer): Buffer {
  const tail = Buffer.alloc(8)
  tail.writeUInt32LE(crc32(raw), 0)
  tail.writeUInt32LE(raw.length >>> 0, 4)
  return Buffer.concat([deflateRawSync(raw), tail])
}
