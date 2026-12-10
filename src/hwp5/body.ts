/** HWP 5.x 본문 파서 — 섹션 레코드 → 문단 리스트·컨트롤 디스패치(표·그리기 개체·수식·각주·머리말·필드) → IRBlock */

import { tidyScriptTags, type ScriptKind } from "../script-tags.js"
import {
  extractEquationText, createParaTextState, appendParaText, LITERAL_DOLLAR_MARK, LITERAL_LT_MARK, resolveLiteralLt, TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE, TAG_PARA_RANGE_TAG, RANGE_TRACK_DELETE,
  TAG_CTRL_HEADER, TAG_LIST_HEADER, TAG_TABLE, TAG_EQEDIT, TAG_SHAPE_COMPONENT, TAG_SHAPE_COMPONENT_CONTAINER,
  TAG_SHAPE_COMPONENT_PICTURE, TAG_SHAPE_COMPONENT_OLE, TAG_MEMO_LIST, TAG_FOOTNOTE_SHAPE, fileTimeText, extractText, type HwpRecord, type HwpDocInfo, type IndexedControlResolver, type ParaTextState,
} from "./record.js"
import { NumberingState, expandNumberingFormat, formatNumber, shapeFormatToNumFmt } from "./numbering.js"
import { hwpEquationToLatex } from "./equation.js"
import { mathSpan } from "../math-span.js"
import {
  buildTable, claimTableCells, flattenLayoutTables, markNonLayoutTable, MAX_COLS, MAX_ROWS, MAX_TABLE_CELLS, newTableCellBudget,
  type TableCellBudget,
} from "../table/builder.js"
import {
  INLINE_TABLE_MARK, addressedGridSize, blocksPlainText, buildAddressedTable, cellTextFromBlocks, emitParagraphBlocks,
} from "./ir-assemble.js"
import type { CellContext, IRBlock, IRTable, IRSpan, MemoNote, ParseOptions, ParseWarning, InlineStyle } from "../types.js"
import type { Edges } from "../table/layout-frames.js"
import { applyZoneEdges, type CellZone } from "../table/cell-zones.js"
import { escapeLinkLabel, sanitizeHref } from "../utils.js"
import { takeTocLeaders } from "../toc-entry.js"
import { composeText } from "../shared/pua.js"
import { collectImageBlocks } from "./images.js"

/** 중첩표/글상자 재귀 깊이 상한 — 표 "중첩 단계" 기준.
 *  실무 문서 중첩은 2~3단이라 8이면 충분하며, 바이너리 파싱 비용상
 *  filler/소스맵(16)보다 보수적으로 둔다. hwpx MAX_XML_DEPTH(200)는
 *  XML 요소 깊이라 좌표계가 다름 — 상수 통일 대상 아님 */
const MAX_NEST_DEPTH = 8

// ─── 컨트롤 ID (u32 LE 정규화) ───────────────────────
// HWP는 ctrl_id를 DWORD(LE)로 저장한다. "tbl "은 파일에 [0x20,0x6c,0x62,0x74](" lbt")로
// 기록되므로, readUInt32LE로 읽으면 BE 문자열 상수 0x74626c20과 일치한다 (rhwp tags.rs 방식).

/** 4바이트 ASCII 문자열 → u32 컨트롤 ID 상수 ("tbl " → 0x74626c20) */
function cid(s: string): number {
  return ((s.charCodeAt(0) << 24) | (s.charCodeAt(1) << 16) | (s.charCodeAt(2) << 8) | s.charCodeAt(3)) >>> 0
}

const CTRL_TBL = cid("tbl ")    // 표
const CTRL_GSO = cid("gso ")    // 그리기 개체 (그림/글상자)
const CTRL_PIC = cid("$pic")    // 그리기 개체 첫 SHAPE_COMPONENT 의 그림 표지 (묶음은 "$con")
const CTRL_EQED = cid("eqed")   // 수식
const CTRL_HEAD = cid("head")   // 머리말
const CTRL_FOOT = cid("foot")   // 꼬리말
const CTRL_FN = cid("fn  ")     // 각주
const CTRL_EN = cid("en  ")     // 미주
const CTRL_ATNO = cid("atno")   // 자동 번호
const CTRL_NWNO = cid("nwno")   // 새 번호
const CTRL_PGNP = cid("pgnp")   // 쪽 번호 위치
const CTRL_PGHD = cid("pghd")   // 감추기
const CTRL_IDXM = cid("idxm")   // 찾아보기 표식
const CTRL_BOKM = cid("bokm")   // 책갈피
const CTRL_TCPS = cid("tcps")   // 글자 겹침
const CTRL_TDUT = cid("tdut")   // 덧말
const CTRL_TCMT = cid("tcmt")   // 숨은 설명
const CTRL_SECD = cid("secd")   // 구역 정의
const CTRL_COLD = cid("cold")   // 단 정의
const CTRL_FORM = cid("form")   // 양식 개체
const CTRL_OLE = cid("ole ")    // OLE 개체
const FIELD_HLK = cid("%hlk")   // 필드: 하이퍼링크
const FIELD_CLK = cid("%clk")   // 필드: 누름틀
const FIELD_UNK = cid("%unk")   // 필드: 그 밖(메모 "MEMO/…" 명령)
/**
 * HWPX run-spans 가 강조를 내지 않는 문단의 컨트롤 — run 자식이 되는 개체(표·그리기·수식·양식·OLE·글자 겹침·덧말)와 글을 담은 ctrl:
 * 찾아보기 표식·필드('%' 로 시작)는 열쇠·매개변수 글을 늘 담고, 각주·미주·머리말·꼬리말·숨은 설명은 안쪽 문단에 글이 있을 때만
 */
const NO_SPAN_CTRLS = new Set([cid("tbl "), cid("gso "), cid("eqed"), cid("form"), cid("ole "), cid("tcps"), cid("tdut"), cid("idxm")])
const TEXT_CTRLS = new Set([cid("fn  "), cid("en  "), cid("head"), cid("foot"), cid("tcmt")])

const KNOWN_CTRL_IDS = new Set([
  CTRL_TBL, CTRL_GSO, CTRL_EQED, CTRL_HEAD, CTRL_FOOT, CTRL_FN, CTRL_EN,
  CTRL_ATNO, CTRL_NWNO, CTRL_PGNP, CTRL_PGHD, CTRL_IDXM, CTRL_BOKM,
  CTRL_TCPS, CTRL_TDUT, CTRL_TCMT, CTRL_SECD, CTRL_COLD, CTRL_FORM, CTRL_OLE,
])

/** 필드 컨트롤 여부 (첫 바이트 '%') */
function isFieldCtrlId(id: number): boolean {
  return (id >>> 24) === 0x25
}

/** 바이트 순서 뒤집기 — 비표준 작성기의 BE 저장 ctrl_id 방어 */
function swap32(id: number): number {
  return (((id & 0xff) << 24) | (((id >>> 8) & 0xff) << 16) | (((id >>> 16) & 0xff) << 8) | ((id >>> 24) & 0xff)) >>> 0
}

/** LE로 읽은 ctrl_id를 정규화 — 알려진 ID/필드가 아니고 스왑하면 일치할 때만 스왑 */
function normalizeCtrlId(raw: number): number {
  if (KNOWN_CTRL_IDS.has(raw) || isFieldCtrlId(raw)) return raw
  const sw = swap32(raw)
  if (KNOWN_CTRL_IDS.has(sw) || isFieldCtrlId(sw)) return sw
  return raw
}

// ─── 수식 ────────────────────────────────────────────

function formatEquationForMarkdown(equation: string): string {
  return mathSpan(hwpEquationToLatex(equation))
}

/** 컨트롤 자식 레코드 범위에서 EQEDIT 수식 추출 */
function extractEquationFromSlice(records: HwpRecord[], start: number, end: number): string | null {
  for (let i = start; i < end; i++) {
    if (records[i].tagId !== TAG_EQEDIT) continue
    const equation = extractEquationText(records[i].data)
    return equation ? formatEquationForMarkdown(equation) : null
  }
  return null
}

// ─── 본문 파싱 (문단 리스트 + 컨트롤 디스패치) ───────

/** 문서 전역 파싱 상태 — 섹션 간 유지 (번호 카운터, 머리말/꼬리말 등) */
export interface Hwp5DocState {
  numbering: NumberingState
  /** 구역 정의(secd)의 개요 번호 ID */
  outlineNumberingId: number
  /** 자동 번호 종류(0=쪽,1=각주,2=미주,3=그림,4=표,5=수식)별 다음 번호 */
  autoCounters: Map<number, number>
  /** 구역 정의의 주석 번호 모양 코드(표 134) — 1=각주·2=미주 (secd 자식 FOOTNOTE_SHAPE 첫째·둘째) */
  noteFormats: Map<number, number>
  headerTexts: Set<string>
  /** 목차 항목 글 — 표 칸에서 풀려 나온 문단도 제목 추정에서 뺀다 (#121, HWPX SectionShared.tocTexts 와 같은 구실) */
  tocTexts: Set<string>
  headerBlocks: IRBlock[]
  footerBlocks: IRBlock[]
  /** 표 후행 빈 열(앵커 있는 입력란) 보존 — ParseOptions.keepTrailingEmptyCols (#47) */
  keepTrailingEmptyCols?: boolean
  /** 미기입 누름틀 안내문도 본문에 — ParseOptions.includeFieldPlaceholders (#92) */
  includeFieldPlaceholders?: boolean
  /** 메모 (#180) — 붙은 글은 문단을 읽을 때, 메모 글은 구역 끝 메모 목록에서 채운다 */
  memos: MemoNote[]
  /** OLE 개체 BinData storageId → 차트 표·엑셀 개체 표 블록. 파서가 BinData 를 읽어 채운다(없으면 개체를 건너뛴다) */
  oleBlocks?: (storageId: number) => IRBlock[]
  /** OLE 개체 storageId → 처음 그 개체 표를 낸 개체 레코드. 다른 레코드가 같은 개체를 다시 가리키면 표를 다시 내지 않는다(경고는 개체마다 한 번) */
  oleFirst?: Map<number, { first: unknown; warned: boolean }>
  /** 변경 추적 문서(FileHeader 플래그) — 영역 태그의 지운 구간 글을 내지 않는다(HWPX deleteBegin~deleteEnd 와 같은 최종본) */
  trackChanges?: boolean
  /** 지운 글을 뺐다는 경고를 이미 냈는가 (문서당 한 번) */
  deletedWarned?: boolean
  /** 변경 추적으로 지운 그림의 BinData 스토리지 ID — 미참조 그림 스윕이 되살리지 않게 뺀다 (HWPX deletedImageRefs 대칭) */
  deletedImageIds?: Set<number>
  /** 문서 표 격자 칸 예산 (HWP3·HWPX 와 같은 규칙, table/builder claimTableCells). 파서가 다 읽은 뒤 tableBudgetWarning 으로 알린다 */
  tableBudget: TableCellBudget
}

export function createHwp5DocState(): Hwp5DocState {
  return {
    numbering: new NumberingState(),
    outlineNumberingId: 0,
    autoCounters: new Map(),
    noteFormats: new Map(),
    headerTexts: new Set(),
    tocTexts: new Set(),
    headerBlocks: [],
    footerBlocks: [],
    memos: [],
    tableBudget: newTableCellBudget(),
  }
}

interface Hwp5Ctx {
  docInfo: HwpDocInfo | null
  warnings: ParseWarning[]
  sectionNum: number
  doc: Hwp5DocState
  depth: number
  /** 현재 페이지 (#66) — layout 모드에서 top-level 문단마다 갱신, 셀/중첩은 호스트 상속.
   *  섹션 근사 모드에선 sectionNum 고정 */
  page: number
  /** 프리패스 페이지 맵 — base: 이전 섹션 누적 페이지, pageAtPara: top-level 문단 순번별 페이지 */
  pageMap?: { base: number; pageAtPara: number[] }
  /** 지금까지 만난 top-level 문단 수 (pageAtPara 인덱스) */
  topOrdinal: number
  /** 표 CTRL_HEADER 레코드 인덱스 → sourceId (table-ids.ts 프리패스, 렌더 region 조인 키 #76) */
  tableIds?: Map<number, string>
  /** 글상자 바로 안 문단 — HWPX drawText 문단처럼 강조 span 없이 평문 (글상자 안 표 칸은 칸 경로라 다시 끈다) */
  plainText?: boolean
}

/** 섹션 레코드 → IRBlock[] (테스트에서 직접 사용 가능하도록 export) */
export function parseSection(
  records: HwpRecord[],
  docInfo: HwpDocInfo | null,
  warnings: ParseWarning[],
  sectionNum: number,
  doc?: Hwp5DocState,
  pageMap?: { base: number; pageAtPara: number[] },
  tableIds?: Map<number, string>,
): IRBlock[] {
  const ctx: Hwp5Ctx = {
    docInfo, warnings, sectionNum, doc: doc ?? createHwp5DocState(), depth: 0,
    page: pageMap ? pageMap.base + 1 : sectionNum, pageMap, topOrdinal: 0, tableIds,
  }
  const memoStart = ctx.doc.memos.length
  const blocks = parseParagraphList(records, 0, records.length, ctx)
  if (ctx.doc.memos.length > memoStart) fillMemoTexts(records, ctx.doc.memos.slice(memoStart), ctx)
  return blocks
}

/**
 * 메모 글 — 구역 마지막 문단 밑의 메모 목록(MEMO_LIST 번호 → 크기 없는 LIST_HEADER → 문단들)에서 번호로 찾아 채운다 (#180,
 * HWP→HWPX 변환기 sectionXml 과 같은 읽기)
 */
function fillMemoTexts(records: HwpRecord[], memos: MemoNote[], ctx: Hwp5Ctx): void {
  const texts = new Map<number, string>()
  for (let i = 0; i < records.length; i++) {
    if (records[i].tagId !== TAG_MEMO_LIST || records[i].data.length < 4) continue
    const num = records[i].data.readUInt32LE(0), level = records[i].level
    let k = i + 1
    if (records[k]?.tagId !== TAG_LIST_HEADER || records[k].level !== level) continue
    // 메모 문단마다 PARA_TEXT 글만 (문단 머리 번호를 풀지 않는다: 본문 번호 카운터를 건드리지 않게)
    const paras: string[] = []
    for (k++; k < records.length && records[k].level >= level && records[k].tagId !== TAG_MEMO_LIST; k++) {
      if (records[k].tagId !== TAG_PARA_HEADER || records[k].level !== level) continue
      let t = ""
      for (let e = k + 1; e < records.length && records[e].level > level; e++) if (records[e].tagId === TAG_PARA_TEXT) t += extractText(records[e].data)
      t = t.replace(/[\u0000-\u0008\u000b-\u001f]/g, "").replace(/[ \t]+/g, " ").trim()
      if (t) paras.push(t)
    }
    texts.set(num, paras.join("\n"))
  }
  for (const m of memos) if (m.number !== undefined && texts.has(m.number)) m.text = texts.get(m.number)!
}

/**
 * 레코드 범위에서 문단 리스트 파싱 (rhwp body_text.rs parse_paragraph_list 패턴).
 * 표 셀/글상자/머리말/각주 내부에서도 동일하게 재귀 사용된다.
 */
function parseParagraphList(records: HwpRecord[], start: number, end: number, ctx: Hwp5Ctx): IRBlock[] {
  const blocks: IRBlock[] = []
  let i = start
  while (i < end) {
    if (records[i].tagId === TAG_PARA_HEADER) {
      const baseLevel = records[i].level
      // 실제 페이지 갱신 (#66) — 프리패스의 top-level 문단 열거와 같은 순서(level 0)
      if (baseLevel === 0 && ctx.depth === 0 && ctx.pageMap) {
        const pg = ctx.pageMap.pageAtPara[ctx.topOrdinal]
        if (pg !== undefined) ctx.page = ctx.pageMap.base + pg + 1
        ctx.topOrdinal++
      }
      let j = i + 1
      while (j < end && records[j].level > baseLevel) j++
      // 하나씩: 글상자 문단 12만 개 같은 큰 배열은 push(...) 펼침에서 호출 스택이 넘쳐 구역째 빠진다
      for (const b of parseParagraph(records, i, j, ctx)) blocks.push(b)
      i = j
    } else {
      i++
    }
  }
  return blocks
}

/** 문단 내 CTRL_HEADER 1개의 파싱 상태 */
interface ParsedCtrl {
  /** 정규화된 컨트롤 ID (u32, BE 문자열 상수와 비교 가능) */
  id: number
  /** LE로 읽은 원본 ID — PARA_TEXT 인라인 컨트롤과의 대조용 */
  idRaw: number
  /** CTRL_HEADER 레코드 데이터 (ctrl_id 4바이트 포함) */
  data: Buffer
  childStart: number
  childEnd: number
  /** 인라인 치환 텍스트 (수식/자동번호/각주 마커) */
  inlineText?: string
  /** 문단 뒤에 붙는 블록 (표/이미지/글상자) */
  afterBlocks?: IRBlock[]
  /** 각주/미주 내용 ("1) 내용" 형식) */
  footnote?: string
  /** 각주/미주 본문 블록(머리 번호 포함, 그림 제외) — 주석 안 표를 IRBlock.footnoteBlocks 로 (#149) */
  noteBlocks?: IRBlock[]
  /** 주석 본문에 표가 있는가 */
  noteHasTable?: boolean
  /** 하이퍼링크 URL (%hlk) */
  href?: string
  /** 미기입 누름틀(%clk, 속성 bit 15 = 0)의 안내문 — 본문 run 에 같은 글이 있으면 값이 아니다 */
  guide?: string
  /** 메모('%unk' 필드 "MEMO/모양/번호/시각 하위/상위/작성자/") — 메모 글은 구역 끝 목록 (#180) */
  memo?: Pick<MemoNote, "number" | "author" | "createdAt">
  /** resolver 중복 매칭 방지 */
  resolved?: boolean
}

/** 문단 1개 파싱 → [문단 블록?, ...컨트롤 파생 블록] */
function parseParagraph(records: HwpRecord[], start: number, end: number, ctx: Hwp5Ctx): IRBlock[] {
  const header = records[start]
  const baseLevel = header.level
  const paraShapeId = header.data.length >= 10 ? header.data.readUInt16LE(8) : -1

  const textRecords: Buffer[] = []
  const charShapeIds: number[] = []
  /** 글자 모양 위치표 [WCHAR 위치, charShapeId] — 첨자 판정 */
  const charShapeRuns: Array<[number, number]> = []
  /** 변경 추적으로 지운 구간 [시작, 끝) — 변경 추적 문서만 */
  const deleted: Array<[number, number]> = []
  const ctrls: ParsedCtrl[] = []

  let i = start + 1
  while (i < end) {
    const rec = records[i]

    if (rec.tagId === TAG_CTRL_HEADER && rec.level === baseLevel + 1 && rec.data.length >= 4) {
      // 컨트롤 자식 레코드 범위 수집 (rhwp parse_paragraph 패턴)
      const childStart = i + 1
      let j = childStart
      while (j < end && records[j].level > baseLevel + 1) j++
      const idRaw = rec.data.readUInt32LE(0)
      ctrls.push({ id: normalizeCtrlId(idRaw), idRaw, data: rec.data, childStart, childEnd: j })
      i = j
      continue
    }

    if (rec.tagId === TAG_PARA_TEXT && rec.level === baseLevel + 1) {
      textRecords.push(rec.data)
    } else if (rec.tagId === TAG_CHAR_SHAPE && rec.level === baseLevel + 1 && rec.data.length >= 8) {
      // 구조: [position(u32) + charShapeId(u32)] * N
      for (let offset = 0; offset + 7 < rec.data.length; offset += 8) {
        charShapeIds.push(rec.data.readUInt32LE(offset + 4))
        charShapeRuns.push([rec.data.readUInt32LE(offset), rec.data.readUInt32LE(offset + 4)])
      }
    } else if (rec.tagId === TAG_PARA_RANGE_TAG && rec.level === baseLevel + 1 && ctx.doc.trackChanges) {
      // 구조: [시작(u32) + 끝(u32) + 종류·데이터(u32)] * N
      for (let offset = 0; offset + 11 < rec.data.length; offset += 12) {
        const from = rec.data.readUInt32LE(offset), to = rec.data.readUInt32LE(offset + 4)
        if (rec.data.readUInt32LE(offset + 8) >>> 24 === RANGE_TRACK_DELETE && to > from) deleted.push([from, to])
      }
    }
    i++
  }

  // 컨트롤별 효과 계산 (인라인 치환/파생 블록/각주/링크)
  for (const ctrl of ctrls) {
    applyCtrlEffect(ctrl, records, ctx)
    // 글자처럼 취급 표는 문단 글 흐름 안의 자리 — 표지를 심어 앞뒤 글을 나눈다 (#49/#50 HWPX 대칭)
    if (ctrl.id === CTRL_TBL && ctrl.afterBlocks && ctrl.data.length >= 8 && (ctrl.data.readUInt32LE(4) & 1)) {
      ctrl.inlineText = INLINE_TABLE_MARK
    }
  }

  // 텍스트 렌더링 — 확장 컨트롤 인덱스 ↔ CTRL_HEADER 순서 매핑
  const state = createParaTextState()
  state.dollarMark = true
  state.tocLeaders = true
  state.scriptAt = scriptLookup(charShapeRuns, ctx.docInfo)
  state.emphAt = emphasisLookup(charShapeRuns, ctx.docInfo)
  if (deleted.length > 0) state.deletedAt = deletedLookup(deleted)
  let inlined = false
  // 차례가 어긋난 컨트롤은 같은 ID 의 아직 안 쓴 첫 컨트롤로: ID 별 목록에 커서를 앞으로만(쓴 컨트롤은 다시 풀리지 않는다).
  // 종전 find 는 필드 끝(0x04)마다 처음부터 훑어 링크 4만 개 문단이 제곱 시간이었다
  let byId: Map<number, { list: ParsedCtrl[]; at: number }> | undefined
  const firstUnresolved = (id: number): ParsedCtrl | undefined => {
    if (!byId) {
      byId = new Map()
      for (const c of ctrls) for (const k of c.id === c.idRaw ? [c.id] : [c.idRaw, c.id]) {
        const e = byId.get(k)
        if (e) e.list.push(c)
        else byId.set(k, { list: [c], at: 0 })
      }
    }
    const e = byId.get(id)
    if (!e) return undefined
    while (e.at < e.list.length && e.list[e.at].resolved) e.at++
    return e.list[e.at]
  }
  const resolver: IndexedControlResolver = (idx, id, deleted) => {
    let ctrl = idx >= 0 && idx < ctrls.length ? ctrls[idx] : undefined
    if (!ctrl || (ctrl.idRaw !== id && ctrl.id !== id)) {
      ctrl = firstUnresolved(id)
    }
    if (!ctrl) return null
    ctrl.resolved = true
    // 변경 추적으로 지운 표·그리기 개체 — HWPX 의 DELETABLE_OBJECT_TAGS 처럼 최종본에서 뺀다. 지운 그림의 BinData 는 스윕에서도 뺀다
    if (deleted && ctrl.afterBlocks && (ctrl.id === CTRL_TBL || ctrl.id === CTRL_GSO)) {
      const ids = (ctx.doc.deletedImageIds ??= new Set())
      const pics: IRBlock[] = []
      collectImageBlocks(ctrl.afterBlocks, pics)
      for (const pic of pics) { const sid = parseInt(pic.text ?? "", 10); if (!isNaN(sid)) ids.add(sid) }
      ctrl.afterBlocks = undefined
      state.deletedText = true
      return null
    }
    if (ctrl.inlineText) inlined = true
    return ctrl.inlineText ?? null
  }
  for (const data of textRecords) {
    appendParaText(state, data, resolver)
  }
  if (state.deletedText && !ctx.doc.deletedWarned) {
    ctx.doc.deletedWarned = true
    ctx.warnings.push({ page: ctx.page, message: "변경추적 삭제 텍스트 출력 제외", code: "HIDDEN_TEXT_FILTERED" })
  }

  // FIELD_BEGIN/END 범위: 시작 위치 내림차순으로 고르고(뒤에서 고른 범위와 겹치면 건너뜀) 한 번에 잇는다. 하이퍼링크는 [anchor](url),
  // 미기입 누름틀의 안내문 run 은 지운다(한컴은 화면에만 흐리게 보이고 인쇄하지 않는다: PDF 실측).
  // 종전엔 범위마다 문단 글을 다시 잇고 고른 범위를 다 훑어 한 문단 링크 4만 개가 11초였다
  let text = state.text
  let fieldsApplied = false
  const memoAnchors: Array<NonNullable<ParsedCtrl["memo"]> & { raw: string }> = []
  if (state.fieldRanges.length > 0) {
    const ranges = [...state.fieldRanges].sort((a, b) => b.start - a.start)
    const edits: Array<{ start: number; end: number; text: string }> = []
    let applyFrom = Infinity // 고른 범위 중 가장 앞 시작: 내림차순이라 겹침은 이것과만 견주면 된다
    for (const r of ranges) {
      const ctrl = ctrls[r.ctrlIdx]
      if (!ctrl || r.end <= r.start) continue
      // 메모 — 글은 그대로 두고 붙은 글만 적는다 (#180)
      if (ctrl.memo) { memoAnchors.push({ ...ctrl.memo, raw: text.slice(r.start, r.end) }); continue }
      if (r.end > applyFrom) continue
      const anchor = text.slice(r.start, r.end)
      if (ctrl.guide !== undefined) {
        if (ctx.doc.includeFieldPlaceholders) continue
        const plain = anchor.replaceAll(LITERAL_DOLLAR_MARK, "$").replaceAll(LITERAL_LT_MARK, "<") // 안내문 원문과 맞댄다
        if (isClickHereGuideText(plain, ctrl.guide)) {
          edits.push({ start: r.start, end: r.end, text: "" })
          applyFrom = r.start
        }
        continue
      }
      if (!ctrl.href) continue
      const href = sanitizeHref(ctrl.href)
      if (!href) continue
      if (!anchor.trim() || anchor.includes(INLINE_TABLE_MARK)) continue
      edits.push({ start: r.start, end: r.end, text: `[${escapeLinkLabel(anchor)}](${href})` }) // 라벨 [·] 는 문자 참조로 ("[a]b](주소)" 방지)
      applyFrom = r.start
    }
    if (edits.length > 0) {
      const parts: string[] = []
      let at = 0
      for (let k = edits.length - 1; k >= 0; k--) { parts.push(text.slice(at, edits[k].start), edits[k].text); at = edits[k].end }
      parts.push(text.slice(at))
      text = parts.join("")
      fieldsApplied = true
    }
  }
  // 리터럴 $ → \$ (필드 위치를 다 쓴 뒤라 이제 두 글자로 늘려도 된다, escapeLiteralDollar 규약)
  if (text.includes(LITERAL_DOLLAR_MARK)) text = text.replaceAll(LITERAL_DOLLAR_MARK, "\\$")
  text = resolveLiteralLt(text)
  // 글자마다 여닫은 첨자 태그 정리 — HWPX section-walker 와 같은 꼴로
  text = tidyScriptTags(text)
  // 목차 항목(채움 탭 + 쪽 번호 줄) 판정 — 채움 탭 표지는 여기서 보통 탭이 된다 (#121, HWPX 와 같은 규칙)
  const toc = takeTocLeaders(text)
  text = toc.text
  // 인라인 강조 span — HWPX run-spans 와 같은 문단만: 개체·글 담은 컨트롤(각주 등)·강제 줄바꿈이 든 문단은 평문 경로(HWPX 는
  // 그런 문단에서 강조를 내지 않는다), 링크·누름틀 안내문·목차 문단은 글 위치가 어긋나 평문 경로. 필드는 글을 문단에 두므로 막지 않는다
  const holdsText = (c: ParsedCtrl): boolean => {
    for (let k = c.childStart; k < c.childEnd; k++) {
      if (records[k].tagId !== TAG_PARA_TEXT) continue
      const st = createParaTextState()
      appendParaText(st, records[k].data)
      if (st.text.trim()) return true
    }
    return false
  }
  const noSpan = ctx.plainText || inlined || fieldsApplied || toc.tocEntry || text.includes("\n")
    || ctrls.some(c => NO_SPAN_CTRLS.has(c.id) || (TEXT_CTRLS.has(c.id) && holdsText(c)))
  const spans = !noSpan ? emphasisSpans(state, text) : undefined
  if (memoAnchors.length) {
    const plain = (t: string): string => resolveLiteralLt(t.replaceAll(LITERAL_DOLLAR_MARK, "$")).replace(/\\</g, "<").replace(/[ \t]+/g, " ").trim()
    const paragraph = plain(text.replaceAll(INLINE_TABLE_MARK, ""))
    for (const { raw, ...memo } of memoAnchors.reverse()) {
      const anchor = plain(raw.replaceAll(INLINE_TABLE_MARK, ""))
      ctx.doc.memos.push({ text: "", ...memo, anchor, paragraph, offset: Math.max(0, paragraph.indexOf(anchor)) })
    }
  }

  // 문단번호/글머리표/개요 처리 (DocInfo PARA_SHAPE headType)
  let headingLevel = 0
  let headMarker: string | null = null
  const ps = ctx.docInfo && paraShapeId >= 0 && paraShapeId < ctx.docInfo.paraShapes.length
    ? ctx.docInfo.paraShapes[paraShapeId]
    : null
  if (ps && ps.headType > 0) {
    if (ps.headType === 1) {
      // 개요 — paraLevel 0-6 → heading 1-6 (개요 7수준은 H6로 클램프). 목차 항목은 개요 문단 모양을 빌려도 제목이 아니다
      if (!toc.tocEntry) headingLevel = Math.min(ps.paraLevel + 1, 6)
    }
    if (ps.headType === 1 || ps.headType === 2) {
      // 개요/번호 → NUMBERING 카운터 전진 + ^N 치환
      const nid = ps.numberingId || (ps.headType === 1 ? ctx.doc.outlineNumberingId : 0)
      const numbering = nid >= 1 ? ctx.docInfo?.numberings[nid - 1] : undefined
      if (numbering) {
        const counters = ctx.doc.numbering.advance(nid, ps.paraLevel)
        const fmt = numbering.levelFormats[Math.min(ps.paraLevel, 6)]
        if (fmt) {
          const headText = expandNumberingFormat(fmt, counters, numbering)
          if (headText) headMarker = headText
        }
      }
    } else if (ps.headType === 3) {
      // 글머리표 — U+FFFF는 이미지 글머리표 (문자 렌더링 불가)
      const bullet = ps.numberingId >= 1 ? ctx.docInfo?.bullets[ps.numberingId - 1] : undefined
      if (bullet && bullet.char !== "￿") headMarker = bullet.char
    }
  }

  if (toc.tocEntry) for (const line of text.split("\n")) if (line.trim()) {
    ctx.doc.tocTexts.add(line.trim())
    if (headMarker) ctx.doc.tocTexts.add(`${headMarker} ${line.trim()}`)
  }
  return emitParagraphBlocks({
    text,
    headMarker,
    headingLevel,
    tocEntry: toc.tocEntry,
    style: ctx.docInfo && charShapeIds.length > 0 ? resolveCharStyle(charShapeIds, ctx.docInfo) : undefined,
    footnotes: ctrls.filter(c => c.footnote).map(c => c.footnote!),
    footnoteBlocks: ctrls.some(c => c.noteHasTable) ? ctrls.flatMap(c => c.footnote ? c.noteBlocks ?? [] : []) : undefined,
    // 컨트롤 파생 블록 (표/이미지/글상자) — 컨트롤 순서대로
    objects: ctrls.filter(c => c.afterBlocks).map(c => ({ blocks: c.afterBlocks!, table: c.id === CTRL_TBL, inline: c.inlineText === INLINE_TABLE_MARK })),
    pageNumber: ctx.page,
    spans,
  })
}

/** 컨트롤 종류별 디스패치 (rhwp control.rs parse_control 대응) */
function applyCtrlEffect(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx): void {
  // 중첩 상한 아래 표·그리기 개체는 구조 없이 안 글만 그 자리에 (nestedText)
  if (ctx.depth >= MAX_NEST_DEPTH && (ctrl.id === CTRL_TBL || ctrl.id === CTRL_GSO)) {
    ctrl.inlineText = nestedText(records, ctrl.childStart, ctrl.childEnd) || undefined
    return
  }
  switch (ctrl.id) {
    case CTRL_TBL: {
      // 표를 세우지 않은 표(칸 예산)는 칸 글 문단이 표 자리에 온다
      const out = parseTableControl(ctrl, records, ctx)
      if (Array.isArray(out)) { if (out.length) ctrl.afterBlocks = out }
      else if (out) ctrl.afterBlocks = [{ type: "table", table: out, pageNumber: ctx.page }]
      return
    }
    case CTRL_GSO: {
      const blocks = parseGsoControl(ctrl, records, ctx)
      if (blocks.length > 0) ctrl.afterBlocks = blocks
      return
    }
    case CTRL_EQED: {
      // 변환 실패는 그 수식만 버리고 경고(HWPX 와 같다). 종전엔 예외가 구역 읽기까지 올라가 구역 하나가 통째로 빠졌다
      try {
        const eq = extractEquationFromSlice(records, ctrl.childStart, ctrl.childEnd)
        if (eq) ctrl.inlineText = eq
      } catch {
        ctx.warnings.push({ page: ctx.page, message: "수식 LaTeX 변환 실패: 수식 텍스트 제외", code: "PARTIAL_PARSE" })
      }
      return
    }
    case CTRL_FN:
    case CTRL_EN: {
      applyNoteEffect(ctrl, records, ctx, ctrl.id === CTRL_FN ? 1 : 2)
      return
    }
    case CTRL_HEAD:
    case CTRL_FOOT: {
      applyHeaderFooterEffect(ctrl, records, ctx, ctrl.id === CTRL_HEAD)
      return
    }
    case CTRL_ATNO: {
      // 자동 번호 (표 144): attr(u32) + number(u16) + 사용자기호 + 앞장식 + 뒤장식 (WCHAR)
      if (ctrl.data.length >= 8) {
        const attr = ctrl.data.readUInt32LE(4)
        const type = attr & 0x0f
        const format = (attr >>> 4) & 0xff
        // 각주·미주·그림·표·수식 번호는 한/글이 저장해 둔 값(u16@8, HWPX hp:autoNum num 과 같은 값)을 쓴다 — 문서 차례로 세면 세는
        // 경로를 타지 않는 앞 캡션만큼 모자랐다(tac-img-02 "<그림 5> 싱크홀 맵" 이 그림 3). 0 이면(저장 안 한 파일) 센다.
        // 쪽 번호(0)는 조판 때 정해지는 값이라 저장값이 그 쪽 번호가 아니다(편람 본문 "－346－")
        const stored = type !== 0 && ctrl.data.length >= 10 ? ctrl.data.readUInt16LE(8) : 0
        const num = stored || (ctx.doc.autoCounters.get(type) ?? 1)
        ctx.doc.autoCounters.set(type, num + 1)
        const prefix = ctrl.data.length >= 14 ? wcharAt(ctrl.data, 12) : ""
        const suffix = ctrl.data.length >= 16 ? wcharAt(ctrl.data, 14) : ""
        ctrl.inlineText = `${prefix}${formatNumber(num, shapeFormatToNumFmt(format))}${suffix}`
      }
      return
    }
    case CTRL_NWNO: {
      // 새 번호 지정 — 해당 종류의 카운터를 재설정 (표시 없음)
      if (ctrl.data.length >= 10) {
        const attr = ctrl.data.readUInt32LE(4)
        const type = attr & 0x0f
        const num = ctrl.data.readUInt16LE(8)
        if (num > 0) ctx.doc.autoCounters.set(type, num)
      }
      return
    }
    case CTRL_SECD: {
      // 구역 정의 — 개요 번호 ID (ctrl_id 4 + flags 4 + 간격 2*3 + tab 4 = offset 18)
      if (ctrl.data.length >= 20) {
        ctx.doc.outlineNumberingId = ctrl.data.readUInt16LE(18)
      }
      // 주석 모양(FOOTNOTE_SHAPE) — 첫째가 각주, 둘째가 미주. 속성 아래 8비트가 번호 모양
      let note = 1
      for (let i = ctrl.childStart; i < ctrl.childEnd && note <= 2; i++) {
        if (records[i].tagId !== TAG_FOOTNOTE_SHAPE || records[i].data.length < 4) continue
        ctx.doc.noteFormats.set(note++, records[i].data.readUInt32LE(0) & 0xff)
      }
      return
    }
    case CTRL_OLE: {
      ctx.warnings.push({ page: ctx.page, message: "스킵된 OLE 개체", code: "SKIPPED_OLE" })
      return
    }
    // 글자 겹침 — ctrl id 뒤 글자 수(WORD)·겹친 글자(WCHAR[n])·테두리 종류(BYTE, 0 = 없음). 종전엔 건너뛰어 법령 서식 원 번호(⑯·⑰)가 빠졌다
    case CTRL_TCPS: {
      const d = ctrl.data, n = d.length >= 6 ? d.readUInt16LE(4) : 0
      if (n > 0 && d.length >= 6 + 2 * n) ctrl.inlineText = composeText(d.toString("utf16le", 6, 6 + 2 * n), (d[6 + 2 * n] ?? 0) !== 0)
      return
    }
    // 덧말: ctrl id 뒤 본말(WORD 글자 수 + WCHAR)·덧말(같은 꼴) 글. 본말은 이 컨트롤 데이터에만 있어(문단 글에는 컨트롤 자리뿐) 건너뛰면
    // 낱말이 빠졌다("앞 뒤"). HWPX 와 같게 본말 뒤에 빈칸을 두고 덧말을 낸다. 리터럴 $·< 는 문단 글과 같은 표지로
    case CTRL_TDUT: {
      const d = ctrl.data, n = d.length >= 6 ? d.readUInt16LE(4) : 0
      if (n > 0 && d.length >= 6 + 2 * n) {
        const at = 6 + 2 * n, m = d.length >= at + 2 ? d.readUInt16LE(at) : 0
        const sub = m > 0 && d.length >= at + 2 + 2 * m ? d.toString("utf16le", at + 2, at + 2 + 2 * m).trim() : ""
        const main = d.toString("utf16le", 6, 6 + 2 * n)
        ctrl.inlineText = (sub ? `${main} ${sub}` : main).replaceAll("$", LITERAL_DOLLAR_MARK).replaceAll("<", LITERAL_LT_MARK)
      }
      return
    }
    // 숨은 설명/단 정의/쪽번호 위치/감추기/찾아보기/책갈피: 본문 텍스트 없음 또는 의도적 스킵
    case CTRL_TCMT:
    case CTRL_COLD:
    case CTRL_PGNP:
    case CTRL_PGHD:
    case CTRL_IDXM:
    case CTRL_BOKM:
    case CTRL_FORM:
      return
    default: {
      if (isFieldCtrlId(ctrl.id)) {
        applyFieldEffect(ctrl)
        return
      }
      // 알 수 없는 컨트롤 — LIST_HEADER 문단 리스트가 있으면 텍스트 보존 (정보손실 방지)
      const blocks = parseListHeaderParagraphs(ctrl, records, ctx)
      if (blocks.length > 0) ctrl.afterBlocks = blocks
    }
  }
}

/** WCHAR 1글자 읽기 (0이면 빈 문자열) */
function wcharAt(data: Buffer, offset: number): string {
  const code = data.readUInt16LE(offset)
  return code > 0 ? String.fromCharCode(code) : ""
}

/**
 * 중첩 상한(MAX_NEST_DEPTH) 아래 개체의 글: 더 재귀하지 않고 레코드 범위의 문단 글을 줄로 잇는다(리터럴 $·< 는 문단 글과 같은 표지).
 * 종전엔 9단 중첩표 가장 안쪽 글이 경고 없이 빠졌다(같은 문서 HWPX 는 남는다)
 */
function nestedText(records: HwpRecord[], start: number, end: number): string {
  const lines: string[] = []
  for (let i = start; i < end; i++) {
    if (records[i].tagId !== TAG_PARA_TEXT) continue
    const st = createParaTextState()
    st.dollarMark = true
    appendParaText(st, records[i].data)
    const t = st.text.replace(/[ \t]+/g, " ").trim()
    if (t) lines.push(t)
  }
  return lines.join("\n")
}

/** 컨트롤 자식에서 첫 LIST_HEADER 이후의 문단 리스트 파싱 (rhwp find_list_header_paragraphs) */
function parseListHeaderParagraphs(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx): IRBlock[] {
  if (ctx.depth >= MAX_NEST_DEPTH) {
    const text = nestedText(records, ctrl.childStart, ctrl.childEnd)
    return text ? [{ type: "paragraph", text: resolveLiteralLt(text.replaceAll(LITERAL_DOLLAR_MARK, "\\$")), pageNumber: ctx.page }] : []
  }
  for (let i = ctrl.childStart; i < ctrl.childEnd; i++) {
    if (records[i].tagId === TAG_LIST_HEADER) {
      return parseParagraphList(records, i + 1, ctrl.childEnd, { ...ctx, depth: ctx.depth + 1 })
    }
  }
  return []
}

/** 각주('fn  ')/미주('en  ') — 번호 + 장식문자 + 내용 (rhwp parse_footnote_control) */
function applyNoteEffect(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx, autoType: number): void {
  // ctrl 데이터: ctrl_id(4) + 번호(u32 — 아래 16비트 번호, 위 16비트 사용자 기호) + before(WCHAR) + after(WCHAR) + 속성(u32)
  // 번호는 한/글이 저장해 둔 값을 쓴다(HWPX hp:footNote number 와 같은 값 — 문서 차례로 센 계수기는 내용 안 atno 가 번호를 건너뛰게
  // 해 "1) 3) 5) 9)" 가 됐다). 번호 모양은 구역의 주석 모양이 정한다(종전엔 뒤 속성 u32 를 모양으로 읽었다).
  // 각주 내용 안의 atno(자동번호)가 같은 카운터를 소비하므로 카운터를 이 번호에 맞추고, 내용 파싱 후 안 움직였으면 직접 전진시킨다
  const stored = ctrl.data.length >= 8 ? ctrl.data.readUInt32LE(4) & 0xffff : 0
  const num = stored || (ctx.doc.autoCounters.get(autoType) ?? 1)
  ctx.doc.autoCounters.set(autoType, num)

  let before = ""
  let after = ""
  if (ctrl.data.length >= 12) {
    before = wcharAt(ctrl.data, 8)
    after = wcharAt(ctrl.data, 10)
  }
  const formatted = formatNumber(num, shapeFormatToNumFmt(ctx.doc.noteFormats.get(autoType) ?? 0))
  const marker = before || after ? `${before}${formatted}${after}` : `${formatted})`

  const blocks = parseListHeaderParagraphs(ctrl, records, ctx)
  const content = blocksPlainText(blocks, " ")
  if ((ctx.doc.autoCounters.get(autoType) ?? 1) <= num) {
    ctx.doc.autoCounters.set(autoType, num + 1)
  }
  ctrl.inlineText = marker
  // 각주 내용 첫머리의 atno가 이미 같은 마커를 생성했으면 중복 방지
  if (content) ctrl.footnote = content.startsWith(marker) ? content : `${marker} ${content}`
  // 주석 본문 구조 — HWPX collectSubListContent 와 같은 모양(글·표, 그림 제외, 머리 번호는 footnote 와 같게) (#149)
  if (content) {
    const kept = blocks.filter(b => b.type !== "image")
    ctrl.noteBlocks = content.startsWith(marker) ? kept : [{ type: "paragraph", text: marker, pageNumber: ctx.page }, ...kept]
    ctrl.noteHasTable = kept.some(b => b.type === "table" && b.table)
  }
}

/** 머리말('head')/꼬리말('foot') — 문서당 1회, 동일 텍스트 중복 제거 */
function applyHeaderFooterEffect(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx, isHeader: boolean): void {
  const text = blocksPlainText(parseListHeaderParagraphs(ctrl, records, ctx), "\n")
  if (!text) return
  const key = (isHeader ? "h:" : "f:") + text
  if (ctx.doc.headerTexts.has(key)) return
  ctx.doc.headerTexts.add(key)
  const block: IRBlock = { type: "paragraph", text, pageNumber: ctx.page }
  if (isHeader) ctx.doc.headerBlocks.push(block)
  else ctx.doc.footerBlocks.push(block)
}

/** 필드 컨트롤(%hlk/%clk 등) — command 파싱 (rhwp parse_field_control, 표 154) */
function applyFieldEffect(ctrl: ParsedCtrl): void {
  if (ctrl.id === FIELD_HLK) {
    const command = parseFieldCommand(ctrl.data)
    if (command) {
      const url = hyperlinkUrlFromCommand(command)
      if (url) ctrl.href = url
    }
  } else if (ctrl.id === FIELD_CLK) {
    // 누름틀 — 속성 bit 15(내용 수정됨)가 꺼진 미기입 필드는 한컴이 안내문(command Direction)을 본문 run 으로
    // 저장해 두고 화면에만 흐리게 그린다(인쇄·PDF 에 없음). 같은 글이면 값이 아니므로 parseParagraph 가 지운다
    // (rhwp clear_initial_field_texts 와 같은 이중 조건 — 수정됨 비트 + 안내문 일치)
    const guide = unfilledClickHereGuide(ctrl.data)
    if (guide) ctrl.guide = guide
  } else if (ctrl.id === FIELD_UNK) {
    const command = parseFieldCommand(ctrl.data)
    if (command?.startsWith("MEMO/")) {
      const [, , num = "", low = "0", high = "0", author = ""] = command.split("/")
      const memo: NonNullable<ParsedCtrl["memo"]> = {}
      if (/^\d+$/.test(num)) memo.number = Number(num)
      if (author) memo.author = author
      if (Number(low) || Number(high)) memo.createdAt = fileTimeText(Number(low) >>> 0, Number(high) >>> 0)
      ctrl.memo = memo
    }
  }
  // 그 밖의 필드: anchor 텍스트는 PARA_TEXT에 있으므로 그대로 보존됨
}

/** 미기입 누름틀(%clk, 속성 bit 15 = 0)이면 그 안내문, 아니면 undefined — patch 소스맵도 이 규칙으로 안내문을 뺀다 */
export function unfilledClickHereGuide(ctrlData: Buffer): string | undefined {
  if (ctrlData.length < 8 || normalizeCtrlId(ctrlData.readUInt32LE(0)) !== FIELD_CLK || ctrlData.readUInt32LE(4) & (1 << 15)) return undefined
  const command = parseFieldCommand(ctrlData)
  return command ? clickHereGuide(command) : undefined
}

/** 누름틀 값 자리 글이 안내문 그대로인가 (끝 공백 차이는 같다고 본다) */
export function isClickHereGuideText(text: string, guide: string): boolean {
  return text === guide || text.trimEnd() === guide
}

/** 누름틀 command 의 안내문 — `Direction:wstring:<N>:` 뒤 N자 (UTF-16) */
function clickHereGuide(command: string): string | undefined {
  const m = /Direction:wstring:(\d+):/.exec(command)
  if (!m) return undefined
  const start = m.index + m[0].length
  return command.slice(start, start + Number(m[1])) || undefined
}

/** 필드 CTRL_HEADER 데이터에서 command 추출 — ctrl_id(4) + 속성(4) + 기타(1) + len(u16) + UTF-16LE */
function parseFieldCommand(data: Buffer): string | null {
  if (data.length < 11) return null
  const cmdLen = data.readUInt16LE(9)
  if (cmdLen === 0) return null
  const start = 11
  const end = start + cmdLen * 2
  if (end > data.length) return null
  return data.subarray(start, end).toString("utf16le").replace(/\0+$/, "")
}

/** %hlk command에서 URL 추출 — 첫 ';' 구분 토큰 ('\;' 이스케이프 존중). mailto/책갈피(#) 포함 */
function hyperlinkUrlFromCommand(command: string): string | null {
  let url = ""
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (c === "\\" && i + 1 < command.length) {
      url += command[i + 1]
      i++
      continue
    }
    if (c === ";") break
    url += c
  }
  url = url.trim()
  return url.length > 0 && url.length < 2000 ? url : null
}

// ─── 표 파싱 ─────────────────────────────────────────

/** HWP5 셀 — CellContext + 중첩 구조 */
interface Hwp5Cell extends CellContext {
  blocks?: IRBlock[]
  isHeader?: boolean
  /** 칸의 보이는 변 (LIST_HEADER borderFillId u16@32 → DocInfo BORDER_FILL) */
  edges?: Edges
  /** 칸 높이가 A4 용지보다 크다 — 여러 쪽에 걸친 칸 */
  pageSpanning?: boolean
  /** 칸 안 블록 전부. 표를 세우지 않을 때(칸 예산) 문단으로 낸다 */
  paras?: IRBlock[]
}

/** A4 용지 높이 (HWPUNIT, 297mm) — 이보다 높은 칸은 한 쪽에 들어갈 수 없다 */
const A4_HEIGHT = 84188

/** 레이아웃 표 해체(flattenLayoutTables)는 여러 쪽에 걸친 칸이 있는 본문 상자만 — 나머지 표는 같은 문서의 HWPX 처럼 표로 둔다.
 *  보도자료 본문 전체를 9쪽짜리 3×1 상자에 담은 문서(rhwp issue3637)는 표로 두면 문서가 거대한 HTML 칸 하나가 된다 */
function keepUnlessPageSpanning(table: IRTable, cells: Hwp5Cell[]): void {
  if (!cells.some(c => c.pageSpanning)) markNonLayoutTable(table)
}

/**
 * 표 컨트롤 파싱 (rhwp parse_table_control).
 * HWPTAG_TABLE 레코드 '이전'의 LIST_HEADER는 캡션, '이후'는 셀.
 * 격자가 셀 수의 SPARSE_GRID_RATIO 배를 넘거나 문서 표 칸 예산을 넘으면 표 대신 캡션·칸 글 문단 블록을 돌려준다
 */
function parseTableControl(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx): IRTable | IRBlock[] | null {
  if (ctx.depth >= MAX_NEST_DEPTH) return null
  const { childStart, childEnd } = ctrl
  // sourceId — CTRL_HEADER 레코드 인덱스(childStart − 1)로 프리패스 순번을 찾는다 (렌더 어댑터와 같은 키)
  const sourceId = ctx.tableIds?.get(childStart - 1)

  // HWPTAG_TABLE 레코드에서 행/열 수 — 직계 자식 레벨(CTRL_HEADER + 1)의 것만. 캡션 문단 안 표는 자기 TABLE
  // 레코드를 바깥 TABLE 보다 먼저 방출하므로 첫 TABLE 을 집으면 행/열이 그 표 것이 되고 캡션이 잘린다
  // (rhwp #3528 — 저장 순서 CTRL_HEADER → 캡션 LIST_HEADER·문단 → TABLE → 셀). hwp5-patch 스캔과 같은 규칙
  const directLevel = records[childStart - 1].level + 1
  let rows = 0
  let cols = 0
  let tableIdx = -1
  for (let i = childStart; i < childEnd; i++) {
    if (records[i].tagId === TAG_TABLE && records[i].level === directLevel && records[i].data.length >= 8) {
      // 선언 행 수는 칸을 다 모은 뒤 tableRowCap 으로 묶는다
      rows = records[i].data.readUInt16LE(4)
      cols = Math.min(records[i].data.readUInt16LE(6), MAX_COLS)
      tableIdx = i
      break
    }
  }
  if (tableIdx < 0) return null

  // 캡션: TABLE 레코드 이전의 LIST_HEADER — 문단 리스트 머리 8바이트 뒤 캡션 속성의 낮은 두 비트가 방향(0 왼쪽·1 오른쪽·2 위·3 아래,
  // 같은 문서 HWPX 의 hp:caption side 와 일치)
  let caption: string | undefined
  let captionBelow = false
  for (let i = childStart; i < tableIdx; i++) {
    if (records[i].tagId === TAG_LIST_HEADER) {
      const capBlocks = parseParagraphList(records, i + 1, tableIdx, { ...ctx, depth: ctx.depth + 1 })
      const capText = blocksPlainText(capBlocks, " ")
      if (capText) caption = capText
      captionBelow = records[i].data.length >= 12 && (records[i].data.readUInt32LE(8) & 3) === 3
      break
    }
  }

  // 셀: TABLE 레코드 이후의 LIST_HEADER
  const cells: Hwp5Cell[] = []
  let i = tableIdx + 1
  while (i < childEnd) {
    const rec = records[i]
    if (rec.tagId === TAG_LIST_HEADER) {
      const cellLevel = rec.level
      let j = i + 1
      while (j < childEnd) {
        const r = records[j]
        if (r.level < cellLevel) break
        if (r.level === cellLevel && (r.tagId === TAG_LIST_HEADER || r.tagId === TAG_TABLE)) break
        j++
      }
      cells.push(parseCell(records, i, j, ctx))
      i = j
      continue
    }
    i++
  }

  if (cells.length === 0) return null
  const rowCap = tableRowCap(records[tableIdx].data, cells)
  // 격자 상한 밖 칸은 버리지 않고 마지막 칸 글에 합친다: 표 모양이 원본과 달라졌음을 알린다
  const folded = (n: number): void => {
    ctx.warnings.push({ page: ctx.page, message: `표 칸 ${n}개가 격자 상한(행 ${rowCap}·열 ${MAX_COLS}·칸 ${MAX_TABLE_CELLS}) 밖이라 마지막 칸에 글을 합쳤습니다`, code: "TRUNCATED_TABLE" })
  }
  // 칸 예산: 격자를 깔기 전에 묻는다. 종전엔 칸마다 행·열 자리를 엇갈리게 둔 계단꼴 셀 1만 개 표 하나가 1만×200 격자였고
  // 문서 단위 예산이 없어 표 수만큼 곱해졌다(표 4개 107KB 가 최대 RSS 1.4GB·42.5초). 세우지 않는 표는 캡션과 칸 글을 문단으로(글 손실 금지)
  const asParagraphs = (): IRBlock[] => {
    const cap: IRBlock[] = caption ? [{ type: "paragraph", text: caption, pageNumber: ctx.page }] : []
    const body = cells.flatMap(c => c.paras ?? [])
    return captionBelow ? [...body, ...cap] : [...cap, ...body]
  }

  // colAddr/rowAddr 절대 좌표 — builder 직접 배치로 HWPX 와 같은 표 계약(후행 빈 열 트림 등, ir-assemble.ts)
  if (cells.some(c => c.colAddr !== undefined && c.rowAddr !== undefined)) {
    const size = addressedGridSize(cells, rows, cols, rowCap)
    if (!claimTableCells(ctx.doc.tableBudget, size.rows * size.cols, cells.length)) return asParagraphs()
    applyZoneEdges(cells, tableZones(records[tableIdx].data, ctx.docInfo?.borderEdges))
    const table = buildAddressedTable(cells, rows, cols, ctx.doc.keepTrailingEmptyCols, rowCap, folded)
    if (!table) return null
    if (caption) table.caption = caption
    if (caption && captionBelow) table.captionBelow = true
    if (sourceId) table.sourceId = sourceId
    keepUnlessPageSpanning(table, cells)
    return table
  }

  // 좌표 없는 셀 + 행·열 0 손상 레코드 — 셀마다 한 행으로 (글 손실 금지)
  if (rows === 0 || cols === 0) { rows = cells.length; cols = 1 }
  rows = Math.min(rows, rowCap, Math.floor(MAX_TABLE_CELLS / cols))
  if (!claimTableCells(ctx.doc.tableBudget, rows * cols, cells.length)) return asParagraphs()
  const cellRows = arrangeCells(rows, cols, cells, folded)
  const table = buildTable(cellRows, { keepAnchoredEmptyCols: ctx.doc.keepTrailingEmptyCols })
  if (caption && table.rows > 0) table.caption = caption
  if (caption && captionBelow && table.rows > 0) table.captionBelow = true
  if (sourceId && table.rows > 0) table.sourceId = sourceId
  keepUnlessPageSpanning(table, cells)
  return table.rows > 0 ? table : null
}

/**
 * 표 격자 행 상한. TABLE 레코드의 행 수(u16)는 그대로 믿지 않는다(칸 하나에 65535행을 적은 표 3개, 3KB 가 표마다 1만×200 격자를
 * 그려 7.7초·마크다운 1,806만 자였다). 정상 표는 모든 행이 어느 칸에 덮이므로 행 수 ≤ 칸 rowSpan 합이고, 레코드가 실제로 담은 행
 * (속성·행·열·간격·안 여백 18바이트 뒤 행마다 칸 수 u16, HWPX tr 자리)에 칸 수 + 1 을 더한 값을 넘지 않는다(builder rowCap 과
 * 같은 규칙). 코퍼스 HWP5 표 11,019개 모두 선언 행 수가 두 값 안이다
 */
function tableRowCap(data: Buffer, cells: Hwp5Cell[]): number {
  const listed = Math.min(data.readUInt16LE(4), Math.max(0, (data.length - 18) >> 1))
  let spanRows = 0
  for (const c of cells) spanRows += c.rowSpan
  return Math.min(spanRows, listed + cells.length + 1)
}

/** TABLE 레코드 영역 목록: 속성 u32·행 u16·열 u16·간격 i16·안 여백 i16×4·행 크기 u16×행 수·테두리 u16 뒤 영역 수 u16, 영역마다
 *  시작 행·열·끝 행·열·테두리(1-based) u16 */
function tableZones(data: Buffer, defs: Edges[] | undefined): CellZone[] {
  if (!defs?.length || data.length < 22) return []
  const rows = data.readUInt16LE(4)
  let o = 18 + rows * 2 + 2
  if (o + 2 > data.length) return []
  const n = data.readUInt16LE(o)
  o += 2
  const out: CellZone[] = []
  for (let k = 0; k < n && o + 10 <= data.length; k++, o += 10) {
    const [sr, sc, er, ec, bf] = [0, 2, 4, 6, 8].map(d => data.readUInt16LE(o + d))
    const edges = bf > 0 ? defs[bf - 1] : undefined
    if (edges && (edges.t || edges.b || edges.l || edges.r) && er >= sr && ec >= sc) out.push({ sr, sc, er, ec, edges })
  }
  return out
}

/**
 * 표 셀 파싱 (rhwp parse_cell) — LIST_HEADER 구조:
 *   paraCount(u16) + listAttr(u32) + widthRef(u16) + colAddr(u16) + rowAddr(u16) + colSpan(u16) + rowSpan(u16)
 *   offset: 0          2              6              8              10             12             14
 * widthRef bit 2 = 제목 셀(is_header).
 * 셀 내부 문단 리스트는 재귀 파싱 — 중첩표는 IRCell.blocks에 IRBlock(type:'table')로 보존.
 */
function parseCell(records: HwpRecord[], lhIdx: number, end: number, ctx: Hwp5Ctx): Hwp5Cell {
  const rec = records[lhIdx]
  let colSpan = 1
  let rowSpan = 1
  let colAddr: number | undefined
  let rowAddr: number | undefined
  let isHeader = false
  if (rec.data.length >= 16) {
    isHeader = (rec.data.readUInt16LE(6) & 0x04) !== 0
    colAddr = rec.data.readUInt16LE(8)
    rowAddr = rec.data.readUInt16LE(10)
    const cs = rec.data.readUInt16LE(12)
    const rs = rec.data.readUInt16LE(14)
    if (cs > 0) colSpan = Math.min(cs, MAX_COLS)
    if (rs > 0) rowSpan = Math.min(rs, MAX_ROWS)
  }

  const blocks = ctx.depth < MAX_NEST_DEPTH
    ? parseParagraphList(records, lhIdx + 1, end, { ...ctx, depth: ctx.depth + 1, plainText: false })
    : []

  // 하위 호환 텍스트: 문단 평탄화 + 이미지 sentinel + 중첩표 평문 (각주는 문단 글에 접힌다)
  const { text, hasStructure } = cellTextFromBlocks(blocks)
  const cell: Hwp5Cell = { text, colSpan, rowSpan, colAddr, rowAddr, paras: blocks }
  if (hasStructure && blocks.length > 0) cell.blocks = blocks
  if (isHeader) cell.isHeader = true
  if (rec.data.length >= 24 && rec.data.readUInt32LE(20) > A4_HEIGHT) cell.pageSpanning = true
  if (rec.data.length >= 34) {
    const borderFillId = rec.data.readUInt16LE(32)
    const definitions = ctx.docInfo?.borderEdges
    // 1-based 목록이 확인되면 0은 선 없음이다. 정의가 없는 파일은 미상으로 유지한다.
    const edges = borderFillId === 0 && definitions?.length
      ? { t: false, b: false, l: false, r: false }
      : definitions?.[borderFillId - 1]
    if (edges) cell.edges = edges
  }
  return cell
}

/** colAddr 없는 셀(짧은 LIST_HEADER)의 순차 배치 폴백: 좌표가 있으면 parseTableControl 이 builder 직접 배치.
 *  격자에 다 못 들어간 칸은 마지막으로 놓은 칸 글에 잇는다(종전엔 경고 없이 버렸다) */
function arrangeCells(rows: number, cols: number, cells: Hwp5Cell[], onFold: (n: number) => void): Hwp5Cell[][] {
  const grid: (Hwp5Cell | null)[][] = Array.from({ length: rows }, () => Array(cols).fill(null))
  let cellIdx = 0
  let last: Hwp5Cell | undefined
  for (let r = 0; r < rows && cellIdx < cells.length; r++) {
    for (let c = 0; c < cols && cellIdx < cells.length; c++) {
      if (grid[r][c] !== null) continue
      const cell = cells[cellIdx++]
      grid[r][c] = cell
      last = cell

      for (let dr = 0; dr < cell.rowSpan; dr++) {
        for (let dc = 0; dc < cell.colSpan; dc++) {
          if (dr === 0 && dc === 0) continue
          if (r + dr < rows && c + dc < cols)
            grid[r + dr][c + dc] = { text: "", colSpan: 1, rowSpan: 1 }
        }
      }
    }
  }
  if (last && cellIdx < cells.length) {
    onFold(cells.length - cellIdx)
    for (; cellIdx < cells.length; cellIdx++) {
      const t = cells[cellIdx].text
      if (t.trim()) last.text = last.text.trim() ? `${last.text}\n${t}` : t
    }
  }
  return grid.map(row => row.map(c => c || { text: "", colSpan: 1, rowSpan: 1 }))
}

// ─── 그리기 개체(GSO) 파싱 ───────────────────────────

/**
 * GSO 컨트롤 파싱 (rhwp parse_gso_control).
 * - SHAPE_COMPONENT '이전' LIST_HEADER = 캡션
 * - SHAPE_COMPONENT '이후' 첫 LIST_HEADER = 글상자 문단 리스트
 * - SHAPE_COMPONENT_PICTURE 레코드 → binDataId(고정 오프셋 71) → 이미지 블록
 */
function parseGsoControl(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx): IRBlock[] {
  if (ctx.depth >= MAX_NEST_DEPTH) return []
  const { childStart, childEnd } = ctrl
  const blocks: IRBlock[] = []

  // 첫 SHAPE_COMPONENT(_CONTAINER) 위치
  let scIdx = -1
  for (let i = childStart; i < childEnd; i++) {
    const t = records[i].tagId
    if (t === TAG_SHAPE_COMPONENT || t === TAG_SHAPE_COMPONENT_CONTAINER) {
      scIdx = i
      break
    }
  }

  // 캡션: SHAPE_COMPONENT 이전의 LIST_HEADER. 그림 하나($pic)의 캡션 방향(표 캡션과 같은 속성 비트)이 아래면 그림 뒤에 — HWPX 가
  // hp:pic 캡션을 그림 뒤에 내는 것과 같게(정책연구용역 중간진도보고서 "그림 20." 이 그림 앞에 나와 같은 문서 HWPX 와 순서가 갈렸다).
  // 묶음($con)·글상자 캡션은 HWPX 도 개체 앞 문단 글로 내니 종전대로 앞에
  const picture = scIdx >= 0 && records[scIdx].data.length >= 4 && records[scIdx].data.readUInt32LE(0) === CTRL_PIC
  let captionBlocks: IRBlock[] = []
  if (scIdx > childStart) {
    for (let i = childStart; i < scIdx; i++) {
      if (records[i].tagId === TAG_LIST_HEADER) {
        const cap = parseParagraphList(records, i + 1, scIdx, { ...ctx, depth: ctx.depth + 1 })
        if (picture && records[i].data.length >= 12 && (records[i].data.readUInt32LE(8) & 3) === 3) captionBlocks = cap
        else for (const b of cap) blocks.push(b)
        break
      }
    }
  }

  // 글상자: SHAPE_COMPONENT 이후 첫 LIST_HEADER부터 끝까지
  const scanStart = scIdx >= 0 ? scIdx + 1 : childStart
  let textListIdx = -1
  for (let i = scanStart; i < childEnd; i++) {
    if (records[i].tagId === TAG_LIST_HEADER) {
      textListIdx = i
      break
    }
  }

  // 그림: 글상자 리스트 이전 구간에서 SHAPE_COMPONENT_PICTURE 스캔
  // (글상자 내부의 중첩 gso 그림은 문단 리스트 재귀에서 처리되므로 이중 집계 없음)
  const picEnd = textListIdx >= 0 ? textListIdx : childEnd
  for (let i = scanStart; i < picEnd; i++) {
    if (records[i].tagId === TAG_SHAPE_COMPONENT_PICTURE) {
      const img = pictureToImageBlock(records[i].data, ctx)
      if (img) blocks.push(img)
    } else if (records[i].tagId === TAG_SHAPE_COMPONENT_OLE && ctx.doc.oleBlocks && records[i].data.length >= 14) {
      // OLE 개체: 속성(4)·범위(4+4) 뒤 BinData id(u16 @12). 차트는 OOXML 차트 스트림, 엑셀 개체는 시트를 표로 (HWPX 와 같은 표)
      const binId = records[i].data.readUInt16LE(12)
      const item = ctx.docInfo?.binData[binId - 1]
      const storageId = item && item.storageId > 0 ? item.storageId : binId
      // 같은 개체를 개체 레코드 여럿이 가리키면 표를 처음 자리에만 낸다 — 8KB 개체를 200번 가리킨 문서가 31초·RSS 2.8GB 였다
      const seen = (ctx.doc.oleFirst ??= new Map()).get(storageId)
      if (!seen) ctx.doc.oleFirst.set(storageId, { first: records[i], warned: false })
      else if (seen.first !== records[i]) {
        if (!seen.warned) {
          seen.warned = true
          ctx.warnings.push({ page: ctx.page, message: `OLE 개체(BinData ${storageId})를 본문 여러 곳이 가리켜 개체 표는 처음 자리에만 냈습니다`, code: "PARTIAL_PARSE" })
        }
        continue
      }
      for (const b of ctx.doc.oleBlocks(storageId)) blocks.push({ ...b, pageNumber: ctx.page })
    }
  }

  if (textListIdx >= 0) {
    for (const b of parseParagraphList(records, textListIdx + 1, childEnd, { ...ctx, depth: ctx.depth + 1, plainText: true })) blocks.push(b)
  }
  for (const b of captionBlocks) blocks.push(b)

  return blocks
}

/**
 * SHAPE_COMPONENT_PICTURE → 이미지 블록.
 * rhwp parse_picture(shape.rs)의 고정 레이아웃:
 *   borderColor(4) + borderWidth(4) + borderAttr(4) + 꼭짓점 x4/y4(32) + crop(16)
 *   + padding(8) + 밝기(1)/대비(1)/효과(1) = 71 → binDataId(u16 @71)
 * binDataId는 DocInfo BIN_DATA 1-based 인덱스 → storage_id로 변환 (스트림명 BIN%04X 16진).
 */
function pictureToImageBlock(data: Buffer, ctx: Hwp5Ctx): IRBlock | null {
  if (data.length < 73) return null
  const binDataId = data.readUInt16LE(71)
  if (binDataId === 0) return null

  const item = ctx.docInfo?.binData[binDataId - 1]
  if (item?.kind === "link") {
    ctx.warnings.push({ page: ctx.page, message: `외부 연결 이미지 (binDataId ${binDataId})`, code: "SKIPPED_IMAGE" })
    return null
  }
  // DocInfo BIN_DATA가 없으면 binDataId == storageId 관례에 폴백
  const storageId = item && item.storageId > 0 ? item.storageId : binDataId
  return { type: "image", text: String(storageId), pageNumber: ctx.page }
}

// ─── 스타일 ──────────────────────────────────────────

/**
 * 글자 위치 → 첨자 종류. CharShape attr bit 15 = 위 첨자, bit 16 = 아래 첨자(HWP5 스펙 표 35 — 계량법 별표
 * "10⁴ m²" 의 위첨자 글자 모양 id 가 HWPX supscript charPr id 와 같음을 실측). 첨자 글자 모양이 없으면 undefined
 */
function scriptLookup(runs: Array<[number, number]>, docInfo: HwpDocInfo | null): ((pos: number) => ScriptKind | null) | undefined {
  if (!docInfo || !runs.length) return undefined
  const kindOf = (id: number): ScriptKind | null => {
    const f = docInfo.charShapes[id]?.attrFlags ?? 0
    return f & (1 << 15) ? "sup" : f & (1 << 16) ? "sub" : null
  }
  if (!runs.some(([, id]) => kindOf(id))) return undefined
  let k = -1 // 글자 위치는 늘어나는 순서로 묻는다 — 커서를 앞으로만(되돌아가면 처음부터)
  return (pos) => {
    if (k >= 0 && runs[k][0] > pos) k = -1
    while (k + 1 < runs.length && runs[k + 1][0] <= pos) k++
    return k >= 0 ? kindOf(runs[k][1]) : null
  }
}

/**
 * 글자 위치 → 변경 추적으로 지운 구간 안인가. 구간을 시작 순으로 정렬하고 앞 구간들 끝의 최댓값을 두어, 늘어나는 위치에 커서를 앞으로만
 * 옮긴다(되돌아가면 처음부터). 종전엔 글자마다 구간을 다 훑어 한 문단 구간 1만 6천 개 × 글 40만 자가 8초였다
 */
function deletedLookup(ranges: Array<[number, number]>): (pos: number) => boolean {
  ranges.sort((a, b) => a[0] - b[0])
  const reach: number[] = []
  let far = -1
  for (const [, to] of ranges) reach.push(far = Math.max(far, to))
  let k = -1
  return (pos) => {
    if (k >= 0 && ranges[k][0] > pos) k = -1
    while (k + 1 < ranges.length && ranges[k + 1][0] <= pos) k++
    return k >= 0 && reach[k] > pos
  }
}

const EMPH_BOLD = 1, EMPH_ITALIC = 2, EMPH_STRIKE = 4, EMPH_UNDERLINE = 8

/**
 * 글자 위치 → 강조 키(굵게·기울임·취소선·밑줄 비트). 판정은 HWPX 글자 모양(styles.ts)과 같다 — 굵게 bit 1·기울임 bit 0,
 * 취소선은 모양까지(hasRealStrike), 밑줄은 글자 아래만(hasRealUnderline). 강조 글자 모양이 없으면 undefined
 */
function emphasisLookup(runs: Array<[number, number]>, docInfo: HwpDocInfo | null): ((pos: number) => number) | undefined {
  if (!docInfo || !runs.length) return undefined
  const keyOf = (id: number): number => {
    const f = docInfo.charShapes[id]?.attrFlags ?? 0
    return (f & 0x02 ? EMPH_BOLD : 0) | (f & 0x01 ? EMPH_ITALIC : 0) | (hasRealStrike(f) ? EMPH_STRIKE : 0) | (hasRealUnderline(f) ? EMPH_UNDERLINE : 0)
  }
  if (!runs.some(([, id]) => keyOf(id))) return undefined
  let k = -1 // 글자 위치는 늘어나는 순서로 묻는다 — 커서를 앞으로만(되돌아가면 처음부터)
  return (pos) => {
    if (k >= 0 && runs[k][0] > pos) k = -1
    while (k + 1 < runs.length && runs[k + 1][0] <= pos) k++
    return k >= 0 ? keyOf(runs[k][1]) : 0
  }
}

/**
 * 강조 키가 바뀐 자리(emphRuns)로 문단 글을 span 으로 나눈다 — 문단 글과 같은 정리(리터럴 표지·첨자 태그)를 span 마다 하고,
 * 이은 글이 문단 글과 같을 때만(HWPX run-spans 무결성 가드와 같다). 강조 span 이 없거나 첨자 태그가 span 경계에 걸리면 undefined
 */
function emphasisSpans(state: ParaTextState, text: string): IRSpan[] | undefined {
  const runs = state.emphRuns
  if (!runs?.some(([, key]) => key)) return undefined
  const spans: Array<IRSpan & { key: number }> = []
  for (let r = 0; r < runs.length; r++) {
    const end = r + 1 < runs.length ? runs[r + 1][0] : state.text.length
    const raw = state.text.slice(r === 0 ? 0 : runs[r][0], end) // 첫 키 앞 글(제어 문자 자리)은 첫 span 에
    const t = tidyScriptTags(resolveLiteralLt(raw.replaceAll(LITERAL_DOLLAR_MARK, "\\$")))
    if (!t) continue
    const key = runs[r][1], last = spans[spans.length - 1]
    if (last && last.key === key) { last.text += t; continue }
    spans.push({ text: t, key })
  }
  const flat = (s: string): string => s.replace(/[ \t]+/g, " ").trim()
  if (flat(spans.map(s => s.text).join("")) !== flat(text)) return undefined
  const tagsPaired = (s: string): boolean => ["sup", "sub"].every(t => (s.split(`<${t}>`).length) === (s.split(`</${t}>`).length))
  if (!spans.every(s => tagsPaired(s.text))) return undefined
  return spans.map(({ text: t, key }) => {
    const span: IRSpan = { text: t }
    if (key & EMPH_BOLD) span.bold = true
    if (key & EMPH_ITALIC) span.italic = true
    if (key & EMPH_STRIKE) span.strike = true
    if (key & EMPH_UNDERLINE) span.underline = true
    return span
  })
}

/** CHAR_SHAPE ID 배열에서 대표 스타일 결정 (최빈값) */
function resolveCharStyle(charShapeIds: number[], docInfo: HwpDocInfo): InlineStyle | undefined {
  if (charShapeIds.length === 0 || docInfo.charShapes.length === 0) return undefined

  // 가장 많이 나타나는 charShapeId 사용
  const freq = new Map<number, number>()
  let maxCount = 0, dominantId = charShapeIds[0]
  for (const id of charShapeIds) {
    const count = (freq.get(id) || 0) + 1
    freq.set(id, count)
    if (count > maxCount) { maxCount = count; dominantId = id }
  }

  const cs = docInfo.charShapes[dominantId]
  if (!cs) return undefined

  const style: InlineStyle = {}
  if (cs.fontSize > 0) style.fontSize = cs.fontSize / 10  // 0.1pt → pt
  if (cs.attrFlags & 0x01) style.italic = true
  if (cs.attrFlags & 0x02) style.bold = true
  if (hasRealStrike(cs.attrFlags)) style.strike = true
  if (hasRealUnderline(cs.attrFlags)) style.underline = true

  return (style.fontSize || style.bold || style.italic || style.strike || style.underline) ? style : undefined
}

/**
 * CharShape attr 의 취소선 판정 — 비트(18-20)만 믿으면 안 된다: 한컴은 취소선 없는
 * 문자에도 1을 기본값으로 넣는다. 진짜 판별자는 취소선 모양(bit 26-29)이며, 취소선이
 * 없으면 표 27 선 종류(0~12)가 아닌 placeholder(15 등)가 들어온다. 알 수 없는 값은
 * fail-closed 로 no-strike (rhwp 0a967e0d, HWPX isRealStrikeShape 와 같은 원리).
 */
export function hasRealStrike(attrFlags: number): boolean {
  const strikeBits = (attrFlags >> 18) & 0x07
  const shapeId = (attrFlags >> 26) & 0x0f
  return strikeBits !== 0 && shapeId <= 12
}

/**
 * CharShape attr 의 밑줄 판정 — bit 2-3 밑줄 종류 (0=없음, 1=글자 아래, 3=글자 위;
 * rhwp doc_info 직렬화와 동일 레이아웃). 취소선과 달리 종류 비트 자체가 판별자다
 * (HWPX 실측: 밑줄 없는 charPr 는 type="NONE"=비트 0). BOTTOM(1)만 인정 —
 * 윗줄(3)·미지 값은 fail-closed.
 */
export function hasRealUnderline(attrFlags: number): boolean {
  return ((attrFlags >> 2) & 0x03) === 1
}
