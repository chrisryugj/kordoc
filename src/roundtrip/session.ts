/**
 * HWPX 문서 세션 — 에디터 통합용 블록 단위 증분 패치 API (v3.1).
 *
 * patchHwpx가 "편집된 마크다운 전체"를 받아 내부에서 LCS 정렬하는 것과 달리,
 * 세션은 블록 인덱스로 직접 편집을 지정한다 (에디터의 블록 클릭-편집에 대응).
 *
 * 설계 원칙:
 * - 매핑은 patcher와 동일한 알고리즘 재사용 (정규화 텍스트 버킷 + 표 서수) —
 *   "n회 연속 patchBlocks ≡ 일괄 patchHwpx" 동등성이 성립하는 근거.
 * - 패치 후 상태는 새 바이트에서 전체 재구축 (오프셋 리베이스 대신 재스캔 —
 *   성능보다 정합성). patchBlocks 호출 후 이전 블록 인덱스는 무효이며
 *   session.blocks를 다시 읽어야 한다.
 * - capability()는 patcher의 graceful-skip 게이트를 사전 판정으로 노출 —
 *   에디터가 편집 전에 잠금 UI를 띄울 수 있는 단일 진실 소스.
 */

import JSZip from "jszip"
import { parseHwpxDocument } from "../hwpx/parser.js"
import { detectFormat } from "../detect.js"
import type { IRBlock, IRCell, IRTable, PatchOptions, PatchResult, PatchSkip, PatchSkipCode, DiffResult } from "../types.js"
import {
  scanSectionXml, shownText, buildParagraphSplices, applySplices, changedLinesegRemovalSplices,
  type SectionScan, type ScanCell, type ScanTable, type SpliceEdit, type ScanParagraph,
} from "./source-map.js"
import { labelEdit, settleFrames, syncFrameCopies } from "./frame-tables.js"
import { patchZipEntries } from "./zip-patch.js"
import { refreshHwpxPreview } from "./preview-text.js"
import { resolveSectionEntryNames } from "./hwpx-entries.js"
import { resolveHeaderEntryName, removeNoteMarks, diffUnitLists, fallbackText, unitKeysOf, unitScope, type FindCtx } from "./patcher.js"
import { resolveParagraphMappings, buildTableOrdinals, buildOrigUnits, type OrigUnit, type ParaMapping } from "./block-map.js"
import { fallbackTextEdit, findTextRun, prepareFallback, type HeadNote, type StyledText } from "./text-fallback.js"
import { sameLinkPair } from "./link-fields.js"
import { blocksToMarkdown } from "../table/builder.js"
import { noteObjectMove } from "./cell-plan.js"
import { cellHeads, noteHeads } from "./cell-heads.js"
import { cellBox } from "./check-box.js"
import { applyBoxEdit, applyCellEdit, cellTextMatchesScan, scanCellText, CELL_COMPLEX_SKIP, STYLE_ONLY_SKIP, stripCellTokens, extractCellTokens } from "./table-patch.js"
import { splitMarkdownUnits, normForMatch, rereadsDifferent, REREAD_SKIP, sanitizeText, summarize, stripHeadMarker, stripShownHeadMarker, scriptSpans, DRAWN_ALIGN_SKIP, MATH_EDIT_SKIP } from "./markdown-units.js"
import { maskMath, sameMaths } from "../math-span.js"
import { mapPuaText } from "../shared/pua.js"
import { lineBreakTextSplices, paraLines } from "./line-break-edit.js"
import { charPrBook } from "./char-pr.js"
import { minimalTextSplices, styledInline } from "./inline-edit.js"
import { readZipEntry } from "../hwpx/parser-shared.js"

// ─── 공개 타입 ───────────────────────────────────────

/** 블록 편집 가능성 — 에디터 잠금 UI의 근거 */
export type BlockCapability = "text" | "cell-text" | "locked"

export interface CellCapability {
  editable: boolean
  /** 편집 불가 사유의 안정된 코드 (PATCH_SKIP_CODES, 패치 건너뜀과 같은 목록) */
  reasonCode?: PatchSkipCode
  /** 편집 불가 사유 (한국어) */
  reason?: string
}

export interface BlockCapabilityInfo {
  capability: BlockCapability
  /** locked 사유의 안정된 코드 (PATCH_SKIP_CODES, 패치 건너뜀과 같은 목록) */
  reasonCode?: PatchSkipCode
  /** locked 사유 (한국어) */
  reason?: string
  /** 표 블록: IRTable 격자 좌표(row×col)별 셀 편집 가능 여부 */
  cells?: CellCapability[][]
}

/** 블록 → 원본 위치 참조 (에디터 하이라이트/점프용) */
export interface BlockSourceRef {
  kind: "paragraph" | "table"
  /** 0-based 섹션 인덱스 */
  sectionIndex: number
  /** 섹션 XML 내 시작 문자 오프셋 (<hp:p>/<hp:tbl> 여는 태그) */
  xmlStart: number
}

/** 블록 단위 편집 — patchBlocks 입력 */
export interface BlockEdit {
  /** session.blocks 기준 0-based 블록 인덱스 */
  blockIndex: number
  /**
   * 문단/헤딩 블록의 새 텍스트 (평문). 원래 글에 줄바꿈이 있는 문단이면 "\n" 은 강제 줄바꿈이고, 아니면 한 문단으로 잇는다.
   * 링크가 든 문단은 블록 글의 `[글](주소)` 표기를 둔 채 글만 고친다.
   * 빈 문자열(비우기)은 미지원 — patchHwpx의 "블록 삭제 미지원"과 정합
   * (비우면 재파싱 시 블록 핸들이 사라져 세션으로 복구 불가).
   */
  newText?: string
  /** 표 블록의 셀 편집 (IRTable 격자 좌표 기준). 이미지가 든 셀은 이미지
   *  토큰(`![image](...)`/`[이미지: ...]`)을 유지한 채 텍스트만 수정해야 한다. 글은 블록 글 표기(`<sup>`·`\$`)나 평문.
   *  중첩 표가 든 셀은 편집하지 않는다 (capability 가 editable: false). */
  cells?: Array<{ row: number; col: number; text: string }>
}

// ─── 내부 상태 ───────────────────────────────────────

interface SessionState {
  bytes: Uint8Array
  blocks: IRBlock[]
  markdown: string
  sectionPaths: string[]
  scans: SectionScan[]
  paraMap: Map<number, ParaMapping>
  scanTables: ScanTable[]
  tableOrdinals: Map<number, number>
  /** 여러 블록이 한 유닛으로 합쳐지거나 '|' 줄로 갈라지는 블록 (부분 수정 불가) */
  fragmentBlocks: Set<number>
  units: OrigUnit[]
  /** 좌표 매핑이 없는 문단을 글로 찾을 때 (처음 쓸 때 만든다) */
  find?: FindCtx
  /** header.xml 엔트리 (글자 모양 책용, 못 찾으면 없음) */
  header?: { name: string; xml: string }
}

async function buildState(bytes: Uint8Array): Promise<SessionState> {
  // 확장자와 속이 다른 문서(.hwpx 이름의 HWP 5.x 등)는 "손상된 HWPX" 로 오보하지 말고 포맷을 밝힌다 (patchHwpx 0단계 참조)
  const format = detectFormat(new Uint8Array(bytes.subarray(0, 512)).buffer)
  if (format !== "hwpx") throw new Error(`HWPX 세션은 HWPX 문서만 엽니다 (감지된 포맷: ${format}) — HWP 5.x 는 patchHwp 로 패치하세요`)
  const parsed = await parseHwpxDocument(u8ToArrayBuffer(bytes), { layoutTables: "keep" })
  const zip = await JSZip.loadAsync(bytes)
  const sectionPaths = await resolveSectionEntryNames(zip)
  if (sectionPaths.length === 0) {
    throw new Error("HWPX 섹션 파일을 찾을 수 없습니다")
  }
  const scans: SectionScan[] = []
  for (let i = 0; i < sectionPaths.length; i++) {
    const xml = await readZipEntry(zip.file(sectionPaths[i])!, "text")
    scans.push(scanSectionXml(xml, i, true))
  }
  settleFrames(scans)
  const headerName = await resolveHeaderEntryName(zip)
  const header = headerName ? { name: headerName, xml: await readZipEntry(zip.file(headerName)!, "text") } : undefined
  const paraMap = resolveParagraphMappings(parsed.blocks, scans)
  const scanTables = scans.flatMap(s => s.tables.filter(t => t.rows.length > 0 && !t.channel && !t.deleted))
  const tableOrdinals = buildTableOrdinals(parsed.blocks)
  const fragmentBlocks = new Set<number>()
  const unitBlocks = new Set<number>()
  const units = buildOrigUnits(parsed.blocks)
  for (const u of units) {
    unitBlocks.add(u.blockIdx)
    // 강제 줄바꿈으로 갈라진 한 문단(part)은 세션이 문단 글 전체를 받으므로 고칠 수 있다
    if (u.fragment && u.part === undefined) fragmentBlocks.add(u.blockIdx)
  }
  // 유닛이 없는 문단/헤딩 블록 = [별표] 병합 등으로 다른 블록 유닛에 흡수됨 —
  // patchHwpx가 fragment로 skip하는 영역이므로 세션도 잠가 동등성 유지
  for (let i = 0; i < parsed.blocks.length; i++) {
    const b = parsed.blocks[i]
    if ((b.type === "paragraph" || b.type === "heading") && b.text && !unitBlocks.has(i)) {
      fragmentBlocks.add(i)
    }
  }
  return {
    bytes, blocks: parsed.blocks, markdown: parsed.markdown,
    sectionPaths, scans, paraMap, scanTables, tableOrdinals, fragmentBlocks, units, header,
  }
}

function u8ToArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer
}

/**
 * IR 글 → 평문과 서식 조각 (styledInline). IR 은 리터럴 $ 를 \$, 태그 꼴 글자 "<sub>" 를 \< 로 담고 첨자를 <sup>·<sub> 로 감싸며 그 밖
 * 글자(* ~ ` \)는 그대로다. 그 글자들을 마크다운 이스케이프로 바꿔 넘겨 이스케이프는 원래 글자로, 표지는 서식 조각으로 걷는다.
 * 편집 글도 같은 규칙이라 블록 글을 고쳐 넘기든 평문을 넘기든 원문 hp:t 와 같은 평문 좌표다
 */
function irInline(text: string): { plain: string; segs: string[]; flags: number[] } {
  return styledInline(irToMarkdown(text))
}

/** IR 글 → 같은 글의 마크다운 표기 (칸 편집기 applyCellEdit 는 마크다운을 받는다: 글자 "<br>" 도 줄바꿈이 되지 않게 이스케이프) */
function irToMarkdown(text: string): string {
  return text.replace(/\\(?!\$|<\/?(?:u|sup|sub)>)|[*~`]|<(?=br\s*\/?>)/gi, "\\$&")
}

/** 편집 글이 첨자 표지를 쓰면서 원래 글과 다르게 썼는가. 표지 없는 평문은 글만 보는 편집이라 아니다 */
const scriptsChanged = (orig: string, edited: string): boolean => /(?<!\\)<su[bp]>/.test(edited) && scriptSpans(edited) !== scriptSpans(orig)

/** 다시 읽은 글 비교용: 공백 차이(접힌 균등 띄어쓰기·탭)와 PUA 표시는 같게 본다 */
const flatText = (s: string): string => sanitizeText(s).replace(/\s+/g, " ").trim()

/** 고친 문단: 다시 만든 상태에서 그 블록 글이 want 인지 본다 */
interface ParaCheck { edit: number; para: ScanParagraph; want: string; before: string; after: string }

/** 글로 찾아 고친 블록(looseEdit): 같은 번호의 블록 글이 편집 글 그대로인지 본다 */
interface BlockCheck { edit: number; block: number; before: string; after: string }

/** 좌표 매핑이 없는 문단 블록(누리집 링크가 든 글·글상자 글)을 글로 찾을 글과 범위. 유닛 하나로 나가는 글 블록만 */
function looseText(st: SessionState, i: number): { raw: string; text: StyledText; scope: ScanParagraph[]; occ: number; total: number } | null {
  const oi = st.units.findIndex(u => u.blockIdx === i), u = st.units[oi]
  if (!u || u.kind !== "text" || st.units[oi + 1]?.blockIdx === i || st.blocks[i].headOnly) return null
  st.find ??= {
    origBlocks: st.blocks, paraMap: st.paraMap, scans: st.scans, scanTables: st.scanTables, obTableOrdinals: st.tableOrdinals,
    unitKeys: unitKeysOf(st.units, st.blocks), origUnits: st.units,
  }
  return { raw: u.raw, text: fallbackText(u.raw, st.blocks[i]), ...unitScope(oi, st.find) }
}

/** 좌표 매핑이 없는 문단 블록을 글로 찾아 고친다 (patchHwpx 의 modifyUnit 과 같은 길). 링크 주소·첨자·수식을 바꾼 편집은 받지 않는다 */
function looseEdit(st: SessionState, i: number, newText: string, sectionSplices: SpliceEdit[][], head: HeadNote): boolean {
  const at = looseText(st, i), block = st.blocks[i]
  if (!at || at.text.maths?.length || scriptsChanged(block.text ?? "", newText)) return false
  const text = block.text?.includes("\n") ? newText : newText.split("\n").map(l => l.trim()).filter(Boolean).join(" ")
  const edited = splitMarkdownUnits(blocksToMarkdown([{ ...block, text }]))
  if (edited.length !== 1 || edited[0].kind !== "text") return false
  const [o, e] = sameLinkPair(at.text, fallbackText(edited[0].raw, block))
  return fallbackTextEdit({ scans: st.scans, sectionSplices }, o.plain, e.plain, at.occ, Math.max(at.total, 1), at.scope, undefined, head)
}

/** 좌표 매핑이 없는 문단 블록의 글을 원문에서 찾을 수 있는가 */
function looseFound(st: SessionState, i: number): boolean {
  const at = looseText(st, i)
  if (!at || at.text.maths?.length) return false
  const { origPlain, opt } = prepareFallback(sameLinkPair(at.text, at.text)[0].plain, "")
  return !!findTextRun(st.scans, origPlain, opt, at.occ, Math.max(at.total, 1), at.scope)
}

const BREAK_MARK_SKIP = "강제 줄바꿈 문단의 각주·자동번호 — 수정 미지원"
const BLOCK_BLANK = "블록 비우기/삭제는 미지원 (v1): 원본 유지"
const PARA_VERIFY_SKIP = "다시 읽은 글이 편집과 다름: 원문에 그대로 쓸 수 없는 글이라 원본 유지"

/** 섹션의 문단 매핑 대상(본문·글상자 문단, 장식표 제목 칸 문단). 글만 고친 패치는 문단 수·차례를 바꾸지 않아 전후 같은 자리다 */
function mappedParas(scan: SectionScan): ScanParagraph[] {
  return [...scan.bodyParagraphs, ...scan.tables.flatMap(t => t.channelParas ?? [])]
}

/** 블록 글 → 문단에 쓰는 평문: 표지·이스케이프를 걷고 각주 참조 부호·자동번호 접두를 뗀다 (patchParagraphPlain 의 원래 글과 같은 규칙) */
function corePlain(text: string, mapping: ParaMapping): string {
  let plain = irInline(mapPuaText(mapping.para?.drawn ? maskMath(text).text : text)).plain
  if (mapping.noteMarks?.length) plain = removeNoteMarks(plain, mapping.noteMarks).text
  if (mapping.prefixStripped) plain = stripShownHeadMarker(text, plain)
  return plain
}

/** 다시 만든 상태에서 고친 블록 글(블록이 없으면 그 문단 글)이 의도한 글과 다른 편집들 */
function mismatchedParaEdits(prev: SessionState, next: SessionState, checks: ParaCheck[]): ParaCheck[] {
  if (!checks.length) return []
  const slots = new Map<ScanParagraph, { s: number; k: number }>()
  for (const s of new Set(checks.map(c => c.para.sectionIndex))) mappedParas(prev.scans[s]).forEach((p, k) => slots.set(p, { s, k }))
  const nextSlots = new Map<number, ScanParagraph[]>()
  const blockOf = new Map<ScanParagraph, number>()
  for (const [bi, m] of next.paraMap) if (m.para) blockOf.set(m.para, bi)
  return checks.filter(c => {
    const at = slots.get(c.para)
    if (!at || !next.scans[at.s]) return true
    let list = nextSlots.get(at.s)
    if (!list) nextSlots.set(at.s, (list = mappedParas(next.scans[at.s])))
    const para = list[at.k]
    if (!para) return true
    const bi = blockOf.get(para)
    const got = bi !== undefined ? corePlain(next.blocks[bi].text ?? "", next.paraMap.get(bi)!) : shownText(para)
    return flatText(got) !== flatText(c.want)
  })
}

/** IR 셀 텍스트 → 마크다운 렌더와 동일 규칙의 비어있지 않은 라인들. 첨자 표지·\$ 는 걷은 평문 (문단 편집과 같은 irInline) */
function irCellLines(text: string): string[] {
  return stripCellTokens(text).split("\n").map(s => irInline(s).plain.trim()).filter(Boolean)
}

// ─── 세션 ────────────────────────────────────────────

export class HwpxSession {
  private state: SessionState

  private constructor(state: SessionState) {
    this.state = state
  }

  /** HWPX 바이트로 세션을 연다 (입력은 복사되어 외부 변이와 격리) */
  static async open(input: Uint8Array | ArrayBuffer): Promise<HwpxSession> {
    // 주의: new Uint8Array(ArrayBuffer)는 복사가 아닌 뷰 — slice로 명시 복사
    const bytes = input instanceof Uint8Array ? new Uint8Array(input) : new Uint8Array(input.slice(0))
    return new HwpxSession(await buildState(bytes))
  }

  /** 현재 문서의 IR 블록 — patchBlocks 후 갱신되므로 호출마다 다시 읽을 것 */
  get blocks(): IRBlock[] {
    return this.state.blocks
  }

  /** 현재 문서의 마크다운 */
  get markdown(): string {
    return this.state.markdown
  }

  /** 현재 문서 바이트 (복사본) */
  get bytes(): Uint8Array {
    return new Uint8Array(this.state.bytes)
  }

  /** 블록 → 원본 위치 참조. 매핑 실패 시 undefined */
  sourceRef(blockIndex: number): BlockSourceRef | undefined {
    const st = this.state
    const block = st.blocks[blockIndex]
    if (!block) return undefined
    if (block.type === "paragraph" || block.type === "heading") {
      const para = st.paraMap.get(blockIndex)?.para
      if (!para) return undefined
      return { kind: "paragraph", sectionIndex: para.sectionIndex, xmlStart: para.start }
    }
    if (block.type === "table" && block.table) {
      if (st.tableOrdinals.size !== st.scanTables.length) return undefined
      const ordinal = st.tableOrdinals.get(blockIndex)
      const t = ordinal !== undefined ? st.scanTables[ordinal] : undefined
      if (!t) return undefined
      return { kind: "table", sectionIndex: t.sectionIndex, xmlStart: t.start }
    }
    return undefined
  }

  /** 블록 편집 가능성 사전 판정 — patcher graceful-skip 게이트의 사전 버전 */
  capability(blockIndex: number): BlockCapabilityInfo {
    const st = this.state
    const block = st.blocks[blockIndex]
    if (!block) return { capability: "locked", reasonCode: "BLOCK_OUT_OF_RANGE", reason: "블록 인덱스 범위 밖" }

    if (block.type === "paragraph" || block.type === "heading") {
      if (st.fragmentBlocks.has(blockIndex)) {
        return { capability: "locked", reasonCode: "PARA_SPLIT", reason: "문단 분절(강제 줄바꿈/병합 유닛) — 부분 수정은 미지원 (v1)" }
      }
      const mapping = st.paraMap.get(blockIndex)
      if (!mapping?.para) {
        if (looseFound(st, blockIndex)) return { capability: "text" }
        return { capability: "locked", reasonCode: "SOURCE_MAP_MISS", reason: "문단 소스맵 매핑 실패 (머리말/글상자/캡션 영역이거나 텍스트 불일치)" }
      }
      if (block.text?.includes("\n") && (mapping.noteMarks?.length || mapping.prefixStripped)) {
        return { capability: "locked", reasonCode: "FORCED_LINE_BREAK", reason: BREAK_MARK_SKIP }
      }
      return { capability: "text" }
    }

    if (block.type === "table" && block.table) {
      if (st.tableOrdinals.size !== st.scanTables.length) {
        return { capability: "locked", reasonCode: "TABLE_MAP_MISS", reason: "표 개수 불일치 — 소스맵 신뢰 불가" }
      }
      const ordinal = st.tableOrdinals.get(blockIndex)
      const scanTable = ordinal !== undefined ? st.scanTables[ordinal] : undefined
      if (!scanTable) {
        return { capability: "locked", reasonCode: "TABLE_MAP_MISS", reason: "표 소스맵 매핑 실패" }
      }
      const table = block.table
      const cells: CellCapability[][] = []
      let anyEditable = false
      for (let r = 0; r < table.rows; r++) {
        const row: CellCapability[] = []
        for (let c = 0; c < table.cols; c++) {
          const info = cellStaticCheck(table, scanTable, r, c, st.scans)
          if (info.editable) anyEditable = true
          row.push(info)
        }
        cells.push(row)
      }
      if (!anyEditable) return { capability: "locked", reasonCode: "NO_EDITABLE_CELL", reason: "편집 가능한 셀 없음", cells }
      return { capability: "cell-text", cells }
    }

    return { capability: "locked", reasonCode: "UNSUPPORTED_BLOCK", reason: `${block.type} 블록 편집은 미지원 (v1)` }
  }

  /** 전 블록의 편집 가능성 */
  capabilities(): BlockCapabilityInfo[] {
    return this.state.blocks.map((_, i) => this.capability(i))
  }

  /**
   * 블록 단위 증분 패치 — 적용 후 세션 상태가 새 바이트로 갱신된다.
   *
   * - 호출은 내부적으로 직렬화된다 (동시 호출 시 도착 순서대로 누적 적용)
   * - 무변경 편집(현재 텍스트와 동일)은 조용히 건너뜀 (applied/skipped 모두 제외)
   * - 변경이 하나도 적용되지 않으면 반환 data는 현재 문서와 바이트 동일
   * - changes는 "패치 전 → 후" 문서 diff — modified 수가 기대 편집 수와
   *   일치하는지 확인 용도. patchHwpx의 verification(잔차 검증)과 의미가 다르다.
   */
  async patchBlocks(edits: BlockEdit[], options?: PatchOptions): Promise<PatchResult> {
    // 재진입 직렬화 — 겹치는 호출이 서로의 상태 갱신을 덮어쓰는 lost-update 방지
    const run = this.opQueue.then(() => this.patchBlocksInner(edits, options))
    this.opQueue = run.then(() => undefined, () => undefined)
    return run
  }

  private opQueue: Promise<void> = Promise.resolve()

  private async patchBlocksInner(edits: BlockEdit[], options?: PatchOptions): Promise<PatchResult> {
    // 편집 목록이 배열이 아니면(null 등) 던지지 않고 거절한다. 문서는 그대로
    if (!Array.isArray(edits)) return { success: false, applied: 0, skipped: [], error: "편집 목록(edits)은 배열이어야 합니다" }
    const st = this.state
    const skipped: PatchSkip[] = []
    let applied = 0
    const sectionSplices: SpliceEdit[][] = st.scans.map(() => [])
    // 칸에 넣는 첨자는 patchHwpx 처럼 글자 모양으로 (없는 짝은 만들어 header 에 덧붙인다)
    const charBook = st.header && edits.some(e => Array.isArray(e?.cells)) ? charPrBook(st.header.xml) : undefined
    const cellCtx = { scans: st.scans, sectionSplices, skipped, charBook }
    const seenParas = new Set<number>()
    const seenCells = new Set<string>()
    const checks: ParaCheck[] = [], blockChecks: BlockCheck[] = []

    for (let k = 0; k < edits.length; k++) {
      const edit = edits[k]
      // 글은 문자열만. 숫자 newText·칸 text 가 split TypeError 로 호출 전체를 던졌다
      if (!edit || typeof edit !== "object" || (edit.newText !== undefined && typeof edit.newText !== "string") ||
          (edit.cells !== undefined && (!Array.isArray(edit.cells) || edit.cells.some(c => !c || typeof c.text !== "string")))) {
        skipped.push({ reasonCode: "EDIT_FORMAT", reason: "편집 형식 오류: newText·cells[].text 는 문자열, cells 는 배열" })
        continue
      }
      const i = edit.blockIndex
      const block = st.blocks[i]
      if (!block) {
        skipped.push({ reasonCode: "BLOCK_OUT_OF_RANGE", reason: `블록 인덱스 범위 밖: ${i}` })
        continue
      }

      // ── 표 셀 편집 ──
      if (block.type === "table" && block.table) {
        if (!edit.cells?.length) {
          skipped.push({ reasonCode: "EDIT_FORMAT", reason: "표 블록에는 cells 편집만 지원", before: summarize(block.table.caption ?? "(표)") })
          continue
        }
        if (st.tableOrdinals.size !== st.scanTables.length) {
          skipped.push({ reasonCode: "TABLE_MAP_MISS", reason: "표 개수 불일치 — 소스맵 신뢰 불가" })
          continue
        }
        const ordinal = st.tableOrdinals.get(i)
        const scanTable = ordinal !== undefined ? st.scanTables[ordinal] : undefined
        if (!scanTable) {
          skipped.push({ reasonCode: "TABLE_MAP_MISS", reason: "표 소스맵 매핑 실패" })
          continue
        }
        for (const cellEdit of edit.cells) {
          const key = `${i}:${cellEdit.row},${cellEdit.col}`
          if (seenCells.has(key)) {
            skipped.push({ reasonCode: "DUPLICATE_EDIT", reason: "같은 셀에 중복 편집 — 먼저 적용된 편집 유지", after: summarize(cellEdit.text) })
            continue
          }
          const irCell = block.table.cells[cellEdit.row]?.[cellEdit.col]
          if (!irCell) {
            skipped.push({ reasonCode: "CELL_OUT_OF_RANGE", reason: `셀 좌표 범위 밖: ${cellEdit.row},${cellEdit.col}`, after: summarize(cellEdit.text) })
            continue
          }
          // 이미지 토큰은 본문 텍스트가 아님 — 변경 불가, 기록 전 제거
          if (extractCellTokens(irCell.text) !== extractCellTokens(cellEdit.text)) {
            skipped.push({ reasonCode: "CELL_IMAGE", reason: "셀 내 이미지 변경은 미지원", before: summarize(irCell.text), after: summarize(cellEdit.text) })
            continue
          }
          const newLines = irCellLines(cellEdit.text)
          const origLines = irCellLines(sanitizeText(irCell.text))
          if (newLines.join("\n") === origLines.join("\n") && !scriptsChanged(irCell.text, cellEdit.text)) {
            // 글은 그대로: 그림만 옮긴 편집이면 알린다
            noteObjectMove(skipped, 0, skipped.length, irToMarkdown(irCell.text), irToMarkdown(cellEdit.text))
            continue
          }
          // 중첩 표가 든 칸: 넘어온 글이 어느 표의 글인지 가릴 수 없다 (cellStaticCheck 와 같은 판정)
          const scanCell = scanTable.cellByAnchor.get(`${cellEdit.row},${cellEdit.col}`)
          if (scanCell && !cellMapped(irCell, scanCell)) {
            skipped.push({ reasonCode: "CELL_COMPLEX", reason: CELL_COMPLEX_SKIP, before: summarize(irCell.text), after: summarize(cellEdit.text) })
            continue
          }
          const n = applyCellEdit(
            block.table, scanTable, cellEdit.row, cellEdit.col, newLines, cellCtx,
            irToMarkdown(irCell.text), irToMarkdown(cellEdit.text), origLines.length,
          )
          // splice가 실제 생성된 편집만 슬롯 점유 (no-op/skip은 후속 편집 허용)
          if (n > 0) seenCells.add(key)
          applied += n
        }
        continue
      }

      // ── 문단/헤딩 텍스트 편집 ──
      if ((block.type === "paragraph" || block.type === "heading") && edit.newText !== undefined) {
        if (seenParas.has(i)) {
          skipped.push({ reasonCode: "DUPLICATE_EDIT", reason: "같은 블록에 중복 편집 — 먼저 적용된 편집 유지", after: summarize(edit.newText) })
          continue
        }
        const n = this.patchParagraphPlain(i, block, edit.newText, sectionSplices, skipped, k, checks, blockChecks)
        // splice가 실제 생성된 편집만 슬롯 점유 (no-op/skip은 후속 편집 허용)
        if (n > 0) seenParas.add(i)
        applied += n
        continue
      }

      skipped.push({
        reasonCode: "UNSUPPORTED_BLOCK", reason: `지원하지 않는 블록 유형(${block.type}) 또는 편집 형식`,
        before: summarize(block.text ?? ""),
      })
    }

    syncFrameCopies(st.scans, sectionSplices)

    // ── splice 적용 + ZIP 재조립 (patcher와 동일 경로) ──
    const replacements = new Map<string, Uint8Array>()
    const encoder = new TextEncoder()
    try {
      for (let s = 0; s < st.scans.length; s++) {
        if (sectionSplices[s].length === 0) continue
        // 글이 바뀐 문단의 줄 레이아웃 캐시(linesegarray)만 비운다 (patchHwpx와 동일: changedLinesegRemovalSplices)
        sectionSplices[s].push(...changedLinesegRemovalSplices(st.scans[s].xml, sectionSplices[s]))
        replacements.set(st.sectionPaths[s], encoder.encode(applySplices(st.scans[s].xml, sectionSplices[s])))
      }
      if (charBook?.added()) replacements.set(st.header!.name, encoder.encode(charBook.apply(st.header!.xml)))
    } catch (err) {
      return { success: false, applied: 0, skipped, error: `소스맵 splice 실패: ${err instanceof Error ? err.message : String(err)}` }
    }

    if (replacements.size === 0) {
      // 무변경 — patchHwpx와 결과 형태를 맞추기 위해 changes(전부 unchanged)도 채운다
      let changes: DiffResult | undefined
      if (options?.verify !== false) {
        const units = splitMarkdownUnits(st.markdown)
        changes = diffUnitLists(units, units)
      }
      return { success: true, data: new Uint8Array(st.bytes), applied, skipped, changes }
    }

    let data: Uint8Array
    try {
      // 미리보기 글(Preview/PrvText.txt)도 고친 본문으로 — patchHwpx 와 같은 바이트 (#248)
      data = await refreshHwpxPreview(await JSZip.loadAsync(st.bytes), st.bytes, replacements, patchZipEntries(st.bytes, replacements), [])
    } catch (err) {
      return { success: false, applied: 0, skipped, error: `ZIP 재조립 실패: ${err instanceof Error ? err.message : String(err)}` }
    }

    // ── 상태 재구축 + 검증 ──
    const beforeMarkdown = st.markdown
    let newState: SessionState
    try {
      newState = await buildState(data)
    } catch (err) {
      // 세션은 이전 상태 유지 — 깨진 바이트를 노출하지 않는다
      return { success: false, applied, skipped, error: `패치본 재파싱 실패 — 패치 중단: ${err instanceof Error ? err.message : String(err)}` }
    }
    // 고친 블록 글이 의도한 글인지 다시 읽어 본다. 다르면 그 편집을 빼고 처음부터 다시 적용하고 건너뜀으로 알린다(세션 상태는 아직 그대로)
    const bad = [...mismatchedParaEdits(st, newState, checks), ...blockChecks.filter(c => flatText(newState.blocks[c.block]?.text ?? "") !== flatText(c.after))]
    if (bad.length) {
      const drop = new Set(bad.map(c => c.edit))
      const res = await this.patchBlocksInner(edits.filter((_, k) => !drop.has(k)), options)
      res.skipped.push(...bad.map((c): PatchSkip => ({ reasonCode: "VERIFY_MISMATCH", reason: PARA_VERIFY_SKIP, before: summarize(c.before), after: summarize(c.after) })))
      return res
    }
    this.state = newState

    let changes: DiffResult | undefined
    if (options?.verify !== false) {
      changes = diffUnitLists(splitMarkdownUnits(beforeMarkdown), splitMarkdownUnits(newState.markdown))
    }

    // 반환 버퍼는 내부 상태와 분리 (호출자 변조가 후속 패치를 오염시키지 않도록)
    return { success: true, data: new Uint8Array(data), applied, skipped, changes }
  }

  /** 문단/헤딩 평문 편집 — patcher.patchParagraphUnit의 평문 입력 버전 */
  private patchParagraphPlain(
    blockIndex: number, block: IRBlock, newTextRaw: string,
    sectionSplices: SpliceEdit[][], skipped: PatchSkip[], editNo: number, checks: ParaCheck[], blockChecks: BlockCheck[],
  ): number {
    const skip = (reasonCode: PatchSkipCode, reason: string) => {
      skipped.push({ reasonCode, reason, before: summarize(block.text ?? ""), after: summarize(newTextRaw) })
      return 0
    }
    const st = this.state

    // 무변경은 조용히 통과. IR 이스케이프·첨자 표지를 걷은 평문으로 본다: 블록 글과 같은 평문($5)을 넘겨도 다시 쓰지 않는다
    if (newTextRaw === (block.text ?? "") || irInline(newTextRaw).plain === irInline(block.text ?? "").plain) {
      return scriptsChanged(block.text ?? "", newTextRaw) ? skip("STYLE_ONLY", STYLE_ONLY_SKIP) : 0
    }

    if (st.fragmentBlocks.has(blockIndex)) {
      return skip("PARA_SPLIT", "문단 분절(강제 줄바꿈/병합 유닛) — 부분 수정은 미지원 (v1)")
    }
    const mapping = st.paraMap.get(blockIndex)
    // 줄 여럿인 요약 상자는 줄이 상자 칸의 문단이라 칸 편집으로 넣는다 (patchHwpx 와 같다)
    if (mapping?.box && !mapping.para) {
      const lines = irCellLines(newTextRaw)
      if (!lines.length) return skip("BLOCK_REMOVE_UNSUPPORTED", BLOCK_BLANK)
      const n = applyBoxEdit(block.text ?? "", mapping.box, lines, { scans: st.scans, sectionSplices, skipped }, irToMarkdown(block.text ?? ""), irToMarkdown(newTextRaw))
      if (n) blockChecks.push({ edit: editNo, block: blockIndex, before: block.text ?? "", after: newTextRaw })
      return n
    }
    if (!mapping?.para) {
      const head: HeadNote = {}, done = looseEdit(st, blockIndex, newTextRaw, sectionSplices, head)
      noteHeads(skipped, head, +done, skipped.length, block.text ?? "", newTextRaw)
      if (done) {
        // 바꾸거나 지운 머리 기호는 문서에 그대로 남는다
        const after = head.note ? `${head.mark} ${stripHeadMarker(block.text ?? "", newTextRaw).text}` : newTextRaw
        blockChecks.push({ edit: editNo, block: blockIndex, before: block.text ?? "", after })
        return 1
      }
      return head.note ? 0 : skip("SOURCE_MAP_MISS", "문단 소스맵 매핑 실패 (머리말/글상자/캡션 영역이거나 텍스트 불일치)")
    }
    // 강제 줄바꿈이 든 문단은 줄바꿈을 "\n" 으로 맞대 바뀐 자리만 고친다(patchLineBreakParagraph 와 같다). 편집 글의 줄바꿈도 강제 줄바꿈이다
    const broken = !!block.text?.includes("\n")
    if (broken && (mapping.noteMarks?.length || mapping.prefixStripped)) return skip("FORCED_LINE_BREAK", BREAK_MARK_SKIP)

    // 여러 줄 입력은 한 문단으로 (마크다운 soft-wrap과 동일 규칙). 원래 글·편집 글 모두 IR 이스케이프(\$·\<)를 원래 글자로, 첨자
    // 표지를 서식 조각으로 걷어 원문 hp:t 와 같은 평문 좌표에 둔다. 종전엔 IR 글 그대로 맞대 늘 어긋나 문단을 통째로 다시 썼다
    // (역슬래시·태그가 본문 글자로 들어가고 고친 글이 첫 run 에 몰림, 53차 리뷰)
    // 수식 개체는 그대로 두고 앞뒤 글만 고친다 (patcher 와 같다)
    const byLine = (t: string) => t.split("\n").map(l => l.trim()).join("\n").trim()
    const joined = broken ? byLine(newTextRaw) : newTextRaw.split("\n").map(l => l.trim()).filter(Boolean).join(" "), eq = !!mapping.para.drawn
    const origText = broken ? byLine(block.text!) : block.text ?? ""
    const nm = maskMath(joined), om = maskMath(origText)
    if (eq && !sameMaths(om.maths, nm.maths)) return skip("MATH_EDIT", MATH_EDIT_SKIP)
    // 한컴 사용자 영역 기호는 patchHwpx 가 받는 마크다운처럼 표시 글자로 맞댄다. 종전엔 그 기호가 든 문단의 편집을 모두 건너뛰었다
    const newInline = irInline(mapPuaText(eq ? nm.text : joined))
    const origInline = irInline(mapPuaText(eq ? om.text : origText))
    let newPlain = newInline.plain
    // 바뀐 자리를 잡을 원래 글: 편집 글과 같은 규칙(각주 부호·머리 기호 떼기)을 거친 IR 평문
    let origPlain = origInline.plain

    // 각주·미주 참조 부호 — 개체가 그리는 글이라 hp:t 에 쓰지 않는다 (patcher 와 동일 규칙)
    if (mapping.noteMarks?.length) {
      const r = removeNoteMarks(newPlain, mapping.noteMarks)
      newPlain = r.text
      origPlain = removeNoteMarks(origPlain, mapping.noteMarks).text
      if (r.missing.length) skipped.push({ reasonCode: "FOOTNOTE_MARK", reason: "각주 참조 부호 삭제는 미지원 — 각주 유지, 본문만 적용", before: summarize(r.missing.join(" ")) })
    }

    // 자동번호·글머리표 접두 — XML에 없는 텍스트이므로 떼고 기록 (patcher와 동일 규칙)
    let side: SpliceEdit[] = []
    if (mapping.prefixStripped) {
      origPlain = stripShownHeadMarker(block.text!, origPlain)
      const own = labelEdit(mapping.para, origPlain, newPlain, st.scans[mapping.para.sectionIndex]?.xml)
      const head = own ? { text: own.title } : stripHeadMarker(block.text!, newPlain)
      newPlain = head.text
      if (head.note) skipped.push({ reasonCode: "HEAD_MARKER", reason: head.note, after: summarize(newPlain), partial: true })
      if (own) side = own.splices
    }

    // 빈 문자열 비우기 — 재파싱 시 블록이 사라져 핸들이 영구 소실되고,
    // patchHwpx는 같은 의도(유닛 삭제)를 "블록 삭제 미지원"으로 skip하므로
    // 동등성을 위해 세션도 동일하게 거부한다
    if (newPlain === "") {
      return skip("BLOCK_REMOVE_UNSUPPORTED", BLOCK_BLANK)
    }
    // 머리 기호·각주 부호만 바꾼 편집: 그 몫은 위에서 알렸고 쓸 글은 그대로다. 제목 앞 칸(side)은 실제 글이라 고친다
    const kept = newPlain === origPlain
    if (kept && !side.length) return 0

    // 기록 후 재파싱 sanitize에서 변형되는 텍스트는 무손실 약속이 깨짐
    if (!kept && rereadsDifferent(newPlain)) {
      return skip("WHITESPACE_UNSTABLE", REREAD_SKIP)
    }

    // 바뀐 자리만 고친다(patchHwpx 와 같은 minimalTextSplices): 굵은 run·hp:t 안 탭 요소를 그대로 둔다. 종전엔 문단 글을 첫 run
    // 하나에 몰아 써 굵은 글과 보통 글이 합쳐지고 탭이 공백이 됐다(48차 리뷰). 맞대지 못하면 문단 통째 쓰기
    // 서식 조각(첨자 run 경계)이 양쪽에 같은 수면 조각마다 제 run 에 쓴다. 각주 부호·머리 기호를 뗀 글은 조각 좌표가 어긋나 문단 단위로
    const segsUsable = !mapping.noteMarks?.length && !mapping.prefixStripped
    const xml = st.scans[mapping.para.sectionIndex]?.xml
    const splices = kept ? [] : eq || broken ? xml ? lineBreakTextSplices(mapping.para, xml, origPlain, newPlain) : null : (xml ? minimalTextSplices(mapping.para, xml, origPlain, newPlain, segsUsable ? origInline.segs : undefined, segsUsable ? newInline.segs : undefined) : null)
      ?? buildParagraphSplices(mapping.para, newPlain, xml)
    if (splices === null) return eq ? skip("INLINE_OBJECT", DRAWN_ALIGN_SKIP) : broken ? skip("FORCED_LINE_BREAK", "강제 줄바꿈 문단을 원문과 맞대지 못함: 미지원") : skip("TEXT_SLOT_MISSING", "문단에 텍스트 노드를 만들 수 없음")
    sectionSplices[mapping.para.sectionIndex].push(...side, ...splices)
    if (side.length) blockChecks.push({ edit: editNo, block: blockIndex, before: block.text ?? "", after: newTextRaw })
    checks.push({ edit: editNo, para: mapping.para, want: newPlain, before: block.text ?? "", after: newTextRaw })
    return 1
  }
}

/** 칸 글이 칸 문단 글과 맞는가: 문단 모양이 찍는 상자·머리 기호는 빼고 */
const cellMapped = (irCell: IRCell, cell: ScanCell): boolean =>
  !!cellBox(irCell, cell) || cellTextMatchesScan(irCell, scanCellText(cell)) || !!cellHeads(irCell.text, cell.paragraphs.map(shownText))

/** 셀 정적 편집 가능성 — table-patch applyCellEdit의 정적 게이트 사전 판정 */
function cellStaticCheck(table: IRTable, scanTable: ScanTable, r: number, c: number, scans: SectionScan[]): CellCapability {
  const irCell = table.cells[r]?.[c]
  if (!irCell) return { editable: false, reasonCode: "CELL_OUT_OF_RANGE", reason: "셀 좌표 범위 밖" }

  const cell = scanTable.cellByAnchor.get(`${r},${c}`)
  if (!cell) return { editable: false, reasonCode: "MERGED_CELL", reason: "병합 영역의 빈 칸이거나 좌표 불일치" }

  // 스캔 문단 합산 ↔ IR 셀 텍스트 정규화 일치. applyCellEdit 는 중첩 표 밖 줄만 받아 중첩 표 칸을 봐주지만, 세션이 주고받는 칸 글은 중첩 표
  // 글까지 평탄화한 것이라 봐주지 않는다: 그 글 전체를 칸 문단에 한 번 더 썼다(서울시 결재문서의 제목·결재선 칸, 65차 리뷰)
  if (!cellMapped(irCell, cell)) return { editable: false, reasonCode: "CELL_COMPLEX", reason: CELL_COMPLEX_SKIP }

  const nonEmpty = cell.paragraphs.filter(p => normForMatch(shownText(p)) !== "")
  if (nonEmpty.length === 0) {
    // 빈 셀 — 삽입 가능한 문단이 있어야 채울 수 있음
    if (cell.paragraphs.length === 0) {
      return { editable: false, reasonCode: "TEXT_SLOT_MISSING", reason: "빈 셀에 문단이 없어 텍스트 삽입 불가" }
    }
    return { editable: true }
  }
  const lines = irCellLines(sanitizeText(irCell.text))
  // 강제 줄바꿈이 든 문단은 줄마다 고친다 (editCell 과 같다)
  const shown = nonEmpty.flatMap(p => paraLines(p, scans[p.sectionIndex].xml)).filter(l => normForMatch(l) !== "")
  if (lines.length !== nonEmpty.length && lines.length !== shown.length) {
    return { editable: false, reasonCode: "FORCED_LINE_BREAK", reason: "셀 줄 경계 매핑 모호 (리터럴 <br>/문단 내 줄바꿈) — 미지원" }
  }
  return { editable: true }
}

// ─── 편의 API ────────────────────────────────────────

/** HWPX 문서 세션 열기 */
export async function openHwpxDocument(input: Uint8Array | ArrayBuffer): Promise<HwpxSession> {
  return HwpxSession.open(input)
}

/** 원샷 블록 패치 — 세션 없이 한 번에 (stateless RPC용) */
export async function patchHwpxBlocks(
  original: Uint8Array | ArrayBuffer,
  edits: BlockEdit[],
  options?: PatchOptions,
): Promise<PatchResult> {
  const session = await HwpxSession.open(original)
  return session.patchBlocks(edits, options)
}
