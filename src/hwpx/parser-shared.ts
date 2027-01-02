/**
 * HWPX 파서 공유 상수/타입/유틸 (parser.ts에서 분리).
 * ZIP 한도, 섹션 공유 상태(SectionShared), walk 컨텍스트(WalkCtx), XML 유틸.
 */

import { inflateRawSync } from "zlib"
import { DOMParser } from "../xml/dom.js"
import type JSZip from "jszip"
import { KordocError, unzipLimitBytes } from "../utils.js"
import type { CellContext, IRBlock, MemoNote, ParseWarning } from "../types.js"
import { invisibleLog, type InvisibleLog } from "../invisible-text.js"
// WalkCtx.styleMap 타입 참조 — 타입 전용이라 styles.ts와의 순환은 컴파일 시 소거됨
import type { HwpxStyleMap } from "./styles.js"
import type { HwpxChartParts } from "./chart-parts.js"
import type { SectionPageDetect } from "./page-boundary.js"
import type { NoteNumberFormat } from "./notes.js"
import { isFrameCopy, type FrameCell } from "./kordoc-frames.js"
import type { Edges } from "../table/layout-frames.js"
import type { CellZone } from "../table/cell-zones.js"
import { MAX_XML_DEPTH, extractTextFromNode, pruneDeepElements } from "../shared/xml.js"
import { newTableCellBudget, type TableCellBudget } from "../table/builder.js"
import { inflatedFront, inflatedHead, plainImage, type PackedImage } from "../image/packed.js"

// 256MB — rhwp 1만 건 실문서 서베이에서 section1.xml 단독 75.2MB(압축비 35:1) 정상
// 문서가 확인됨 (rhwp #1917). 종전 100MB 총합 컷은 대형 실문서를 ZIP bomb 으로 오인 거부.
export const MAX_DECOMPRESS_SIZE = unzipLimitBytes(256 * 1024 * 1024)
/** 손상 ZIP 복구 시 최대 엔트리 수 */
export const MAX_ZIP_ENTRIES = 500

/** ZIP bomb 가드 전용 에러 — per-section catch가 XML fatalError(PARTIAL_PARSE로 강등)와
 *  구분해 이것만 재던진다. KordocError 서브클래스라 sanitizeError allowlist는 그대로 통과 */
export class ZipBombError extends KordocError {
  constructor(message: string) {
    super(message)
    this.name = "ZipBombError"
  }
}

/**
 * ZIP 엔트리를 압축 해제 상한까지만 푼다 — 중앙 디렉터리의 크기 필드는 위조할 수 있어 사전 검사(precheckZipSize)를 지나고,
 * 다 푼 뒤 재는 누적 검사로는 엔트리 하나가 상한의 몇 배를 메모리에 올리는 것을 못 막았다(크기 필드 100B·실제 800MB manifest →
 * RSS +1GB, rhwp #7602 의 엔트리별 읽기 상한과 같은 방어). used 는 이미 푼 누적량 — 누적 집계는 호출부가 종전대로 한다.
 * 글은 JSZip async("text") 와 같은 Buffer UTF-8 디코딩(BOM 보존). "xml" 은 UTF-16 으로 적은 파트도 읽는다(xmlText): 읽기만 하는
 * 형식(OOXML·ODF)이 쓴다. 글을 고쳐 되쓰는 HWPX 길은 "text" 그대로다(UTF-16 선언이 남은 채 UTF-8 로 저장되지 않게)
 */
export function readZipEntry(file: JSZip.JSZipObject, type: "text" | "xml", used?: number, maxEntryBytes?: number): Promise<string>
export function readZipEntry(file: JSZip.JSZipObject, type: "uint8array", used?: number, maxEntryBytes?: number): Promise<Uint8Array>
export function readZipEntry(file: JSZip.JSZipObject, type: "text" | "xml" | "uint8array", used = 0, maxEntryBytes = MAX_DECOMPRESS_SIZE): Promise<string | Uint8Array> {
  // 중앙 디렉터리가 선언한 크기: JSZip 도 다 푼 뒤 실제 크기와 다르면 오류를 낸다. 넘는 순간 끊으면 선언 크기 합을 보는
  // 사전 검사(precheckZipSize)가 실제 해제량의 상한이 된다(엔트리마다 작게 속여 여럿 담은 폭탄)
  const data = (file as unknown as { _data?: { uncompressedSize?: unknown; compressedContent?: unknown; compression?: { magic?: unknown } } })._data
  const declared = data?.uncompressedSize
  const limit = typeof declared === "number" && declared >= 0 ? Math.min(declared, maxEntryBytes) : maxEntryBytes
  // Deflate 엔트리는 zlib 으로 한 번에 푼다: JSZip 의 JS 풀기(64KB 조각)는 33MB 구역 하나에 0.1초였다(가리기는 네 번 푼다).
  // 선언 크기와 딱 맞게 풀렸을 때만 쓰고, 상한을 넘거나 깨졌거나 크기가 다르면 아래 JSZip 길로 다시 풀어 종전과 같은 결과·오류를 낸다
  if (data?.compression?.magic === "\x08\x00" && data.compressedContent instanceof Uint8Array && typeof declared === "number" && declared <= limit && used + declared <= MAX_DECOMPRESS_SIZE) {
    let out: Buffer | null = null
    // 출력 조각을 선언 크기 하나로 잡는다(16KB 조각 수천 개를 이어 붙이지 않게). 깨진 엔트리가 큰 크기를 선언해도 먼저 잡는 것은 64MB 까지.
    // 압축 바이트로 낼 수 있는 크기(Deflate 는 많아야 1,032배)면 64MB 넘는 선언도 한 조각이다: 69MB 구역은 64MB 조각 둘에 이은 사본까지 197MB 를 잡았다
    const piece = declared <= data.compressedContent.length * 1032 ? declared : Math.min(declared, 64 << 20)
    try { out = inflateRawSync(data.compressedContent, { maxOutputLength: Math.max(1, declared), chunkSize: Math.max(64, piece) }) } catch { out = null }
    if (out && out.length === declared) {
      if (type !== "uint8array") return Promise.resolve(type === "xml" ? xmlText(out) : utf8Text(out))
      // 바이트는 단독 버퍼로 (작은 결과는 공유 풀의 조각일 수 있다)
      if (out.byteOffset === 0 && out.buffer.byteLength === out.length) return Promise.resolve(new Uint8Array(out.buffer, 0, out.length))
      const own = new Uint8Array(out.length)
      own.set(out)
      return Promise.resolve(own)
    }
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    const stream = file.nodeStream("nodebuffer")
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (used + size > MAX_DECOMPRESS_SIZE || size > limit) {
        stream.pause()
        reject(new ZipBombError("ZIP 압축 해제 크기 초과 (ZIP bomb 의심)"))
        return
      }
      chunks.push(chunk)
    })
    stream.on("error", reject)
    stream.on("end", () => {
      if (type !== "uint8array") {
        const all = Buffer.concat(chunks, size)
        return resolve(type === "xml" ? xmlText(all) : utf8Text(all))
      }
      // 바이트는 단독 버퍼로 — Buffer.concat 은 작은 크기를 공유 풀에서 잘라 줘 data.buffer 가 남의 64KB 가 된다
      const out = new Uint8Array(size)
      let at = 0
      for (const c of chunks) { out.set(c, at); at += c.length }
      resolve(out)
    })
  })
}

/**
 * ZIP 엔트리를 압축된 채로 든 그림으로(렌더용): 부를 때마다 푼다. 적힌 크기와 다르게 풀리는 엔트리(깨졌거나 크기를 속인 폭탄)는 적힌 크기에서
 * 끊고 null 이다. 암호를 푼 파트(decryptHwpxInPlace 가 되돌려 넣은 바이트)는 이미 풀려 있는 그 바이트를 함께 쓴다
 */
export async function packedZipEntry(file: JSZip.JSZipObject): Promise<PackedImage> {
  // 연 엔트리는 압축 바이트를 든 객체, 넣은 파트는 그 바이트의 Promise 다
  const data = await (file as unknown as { _data?: { uncompressedSize?: unknown; compressedContent?: unknown; compression?: { magic?: unknown } } | Promise<Uint8Array> })._data
  if (data instanceof Uint8Array) return plainImage(data)
  const packed = data?.compressedContent, size = data?.uncompressedSize, method = data?.compression?.magic
  if (!(packed instanceof Uint8Array) || typeof size !== "number" || (method !== "\x08\x00" && method !== "\x00\x00")) return plainImage(await readZipEntry(file, "uint8array"))
  if (method === "\x00\x00") return { ...plainImage(packed), read: max => size > max ? size : packed.length === size ? packed : null }
  return {
    head: inflatedHead(packed),
    front: n => inflatedFront(packed, n),
    read: max => {
      if (size > max) return size
      try {
        const out = inflateRawSync(packed, { maxOutputLength: Math.max(1, size), chunkSize: Math.max(64, size) })
        return out.length === size ? out : null
      } catch { return null }
    },
  }
}

export interface BinaryBudget {
  total: number
  oleBytes?: Map<string, Uint8Array>
}

export async function readBinaryEntry(file: JSZip.JSZipObject, budget: BinaryBudget): Promise<Uint8Array> {
  const cached = budget.oleBytes?.get(file.name)
  if (cached) return cached
  const bytes = await readZipEntry(file, "uint8array", budget.total)
  budget.total += bytes.byteLength
  if (/^BinData\/[^/]+\.(ole|bin)$/i.test(file.name)) budget.oleBytes?.set(file.name, bytes)
  return bytes
}

const UTF8_PIECE = 512 * 1024
const utf8Pieces = new TextDecoder("utf-8", { ignoreBOM: true })

/**
 * Buffer.toString("utf-8") 과 같은 글. 큰 바이트(4MB 넘게)는 조각마다 풀어 잇는다: Node 는 큰 글을 V8 힙 밖(malloc)의 외부 문자열로
 * 만드는데, 맥은 놓은 큰 malloc 자리를 프로세스에 둔 채 RSS 로 센다(33MB 구역 글 하나가 66MB). 조각 글을 이은 글은 V8 힙에 있어
 * GC 가 거두면 OS 에 돌아간다. 맨 앞 BOM 은 남긴다(ignoreBOM), 깨진 바이트는 둘 다 U+FFFD
 */
export function utf8Text(bytes: Uint8Array): string {
  if (bytes.length <= 4 * 1024 * 1024) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString("utf-8")
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += UTF8_PIECE) {
    const end = Math.min(bytes.length, i + UTF8_PIECE)
    parts.push(utf8Pieces.decode(bytes.subarray(i, end), { stream: end < bytes.length }))
  }
  return parts.join("")
}

/**
 * XML 파트의 글. OPC 패키지의 XML 은 UTF-8 이나 UTF-16 이고(ECMA-376 2부 OPC) XML 처리기는 둘 다 읽어야 한다(XML 1.0 §4.3.3).
 * UTF-16 은 앞머리로 가린다: BOM(FF FE·FE FF), BOM 이 없으면 "<?" 두 글자(XML 1.0 부록 F). 나머지는 utf8Text 그대로
 */
export function xmlText(bytes: Uint8Array): string {
  const head = bytes.length < 4 ? 0 : (bytes[0] << 24 | bytes[1] << 16 | bytes[2] << 8 | bytes[3]) >>> 0
  if (head >>> 16 === 0xFFFE || head === 0x3C003F00) return new TextDecoder("utf-16le").decode(bytes)
  if (head >>> 16 === 0xFEFF || head === 0x003C003F) return new TextDecoder("utf-16be").decode(bytes)
  return utf8Text(bytes)
}

/** colSpan/rowSpan을 안전한 범위로 클램핑 */
export function clampSpan(val: number, max: number): number {
  return Math.max(1, Math.min(val, max))
}

// XML DOM 헬퍼 정본은 src/shared/xml.ts — 하위호환 재수출 (section-walker, render/* 등이
// 이 모듈에서 import). MAX_XML_DEPTH 의미(요소 깊이 ≠ 표 중첩 단계)는 정본 주석 참조.
export { MAX_XML_DEPTH, findChildByLocalName, extractTextFromNode } from "../shared/xml.js"

/** 셀 컨텍스트 확장 — 중첩표/이미지/다중문단 블록과 제목셀 여부를 IRCell로 전달 (v3.0) */
export interface CellCtxEx extends CellContext {
  blocks?: IRBlock[]
  /** 중첩표/이미지 등 구조 콘텐츠 존재 — true일 때만 IRCell.blocks로 attach */
  hasStructure?: boolean
  isHeader?: boolean
  /** 칸의 보이는 변 (borderFillIDRef → header borderFill) — IR 칸의 CELL_EDGES 로 옮긴다 (v4.17.0) */
  edges?: Edges
  /** 칸 안에서 쪽을 넘는 칸의 직접 문단마다 글·쪽(1-based) — IR 칸의 CELL_PARA_PAGES 로 옮긴다 (#373) */
  paraPages?: Array<{ text: string; page: number; split?: true }>
  /**
   * cell.text 평탄화 조립용 임시 상태 (#52 후속) — 인라인 흐름(글자취급 표·같은 문단
   * 텍스트)이 "열려" 있어 다음 인라인 항목을 `\n`이 아니라 공백으로 이어야 하는지.
   * 문단 경계·블록/float 표에서 닫힌다(false). 최종 IRCell로는 나가지 않는 워크 전용 필드.
   */
  lineOpen?: boolean
  /**
   * keepEmptyParagraphs 조립용 임시 상태 (#57) — 이 셀에서 문단(빈 문단 포함)을 하나라도
   * 봤는지. 선두 빈 문단은 cell.text가 계속 ""라 truthiness로 구분할 수 없어 별도 추적한다.
   * 옵션 off일 땐 미사용. 최종 IRCell로는 나가지 않는 워크 전용 필드.
   */
  paraSeen?: boolean
}

export interface TableState {
  rows: CellContext[][]
  currentRow: CellContext[]
  cell: CellCtxEx | null
  /** hp:caption 텍스트 — IRTable.caption으로 전달 (v3.0) */
  caption?: string
  /** hp:caption 내부 블록(중첩표 포함) — IRTable.captionBlocks로 전달 (#55) */
  captionBlocks?: IRBlock[]
  /** hp:caption side="BOTTOM" — 표 아래 캡션(IRTable.captionBelow) */
  captionBelow?: boolean
  /**
   * 글자취급(treatAsChar="1") 표 여부 — 부모 셀 텍스트 평탄화 시 앞뒤 텍스트와 같은 줄로
   * 공백 연결할지 판단 (#52 후속). 블록/float 표(기본 undefined)는 종전대로 `\n`.
   */
  inline?: boolean
  /** hp:tbl id — IRTable.sourceId (렌더 region 조인 키, #76) */
  sourceId?: string
  /** hp:cellzone: 칸 영역 테두리. 영역 둘레 변에서 영역 쪽 선이 보이면 칸 변을 덮는다(안쪽 칸 사이 변은 그대로) */
  zones?: CellZone[]
  /** 행 사이에서 쪽을 넘는 본문 표의 행마다 쪽(1-based, #369). 칸에 쪽 표시(CELL_PAGES)를 단다 */
  rowPages?: number[]
  /** 칸 나눔으로 칸 글이 다음 쪽까지 이어진 행이 있으면 행마다 글이 끝나는 쪽(1-based, #373) */
  rowEnds?: number[]
  /** hp:tbl repeatHeader="1": 쪽별 사영에서 이어진 쪽 조각 앞에 머리 행을 다시 붙인다(#369) */
  repeatHeader?: boolean
}

/** 섹션 간 공유 상태 — 자동번호 카운터, 머리말/꼬리말, 변경추적 */
export interface SectionShared {
  /** numbering id → 레벨별(1..10)로 몇 번째인가(시작 번호를 더하기 전, hwp5/numbering numberCounts) */
  numState: Map<string, number[]>
  pageText: { headers: string[]; footers: string[] }
  track: { deleteDepth: number; warned: boolean; deletedObjects: WeakSet<Element>; deletedImageRefs: Set<string>; orphanBegins?: WeakSet<Element> }
  /** content.hpf kordoc-layout 메타 ("default"|"gongmun") — 자사 생성 파일 왕복 채널
   *  게이트. null/미설정 = 외래 파일 (id 기반 인라인 강조·인용 복원 꺼짐) */
  kordocLayout?: string | null
  /** 표 후행 빈 열(앵커 있는 입력란) 보존 — ParseOptions.keepTrailingEmptyCols (#47) */
  keepTrailingEmptyCols?: boolean
  /** 빈 문단 보존 — ParseOptions.keepEmptyParagraphs (#57) */
  keepEmptyParagraphs?: boolean
  /** 미기입 누름틀 안내문도 마크다운에 — ParseOptions.includeFieldPlaceholders (#92) */
  includeFieldPlaceholders?: boolean
  /** 그림 설명(개체 설명문 hp:shapeComment)을 그림 블록 alt 로 — ParseOptions.imageAlt */
  imageAlt?: boolean
  /** 실제 페이지 경계 상태 (#66) — base: 이전 섹션까지 누적 페이지 수,
   *  allUsable: 지금까지 파싱한 전 섹션이 조판 캐시(linesegarray)를 신뢰 가능 */
  pageState: { base: number; allUsable: boolean; uncertainFrom?: number; cacheGapFrom?: number; unsizedFrom?: number; reflowFrom?: number }
  /** ParseOptions.reflowPages: 조판 캐시로 쪽을 못 센 지금 구역의 쪽을 렌더러가 그린 쪽으로 세는 함수(page-reflow-fallback.ts). 끄면 없음 */
  reflowPages?: (root: Element) => SectionPageDetect | null
  /** 쪽을 세지 않는다 (블록 글만 쓰는 읽기, parseHwpxDocument textOnly) */
  skipPages?: boolean
  /** 목차 항목(채움 탭 + 쪽 번호 줄) 글 — 표 칸 안 목차는 틀 표 풀기가 문단을 새로 만들어 블록 표시가 사라지므로 글로도 기억한다 (#121) */
  tocTexts: Set<string>
  /** 메모(fieldBegin type=MEMO) — 문서 순서 (#180). seen 은 같은 문단을 두 번 읽을 때 겹치지 않게 */
  memos: { list: MemoNote[]; seen: WeakSet<Element> }
  /** 숨은 설명 요소 → 글 (문서 순서, 같은 문단을 두 번 읽어도 하나). 받을 곳(shared/hidden-comments.ts)이 있을 때만 */
  hiddenComments?: Map<Element, string>
  /** 차트·OLE 대체 갈래와 차트 쪽 위치를 판독한다 */
  chartCases?: true
  /** 차트 파트(chart, chartIDRef 예: "Chart/chart1.xml")·OLE 개체(binaryItemIDRef 예: "ole1") → 차트·엑셀 개체 표 블록. 원본은 파서가
   *  섹션을 걷기 전에 읽어 두고(탐색기는 zip 에 닿지 않는다) 표는 탐색기가 개체를 만난 차례에 만든다(예산을 본문 차례대로) */
  chartParts?: Pick<HwpxChartParts, "path" | "olePath" | "readBudgetedBlocks" | "canDraw">
  /** 차트·OLE 개체 참조(종류 + chartIDRef·binaryItemIDRef) → 처음 그 표를 낸 요소 (claimObject) */
  objFirst?: Map<string, { first: Element; warned: boolean }>
  /** 깊이 상한으로 글을 버렸다고 이미 알렸나 (warnDepthCut) */
  depthWarned?: boolean
  /** 문서 표 격자 칸 예산 (HWP3·HWP5 와 같은 규칙, table/builder claimTableCells). 파서가 다 읽은 뒤 tableBudgetWarning 으로 알린다 */
  tableBudget: TableCellBudget
  /** 보이지 않게 적힌 글 모음(hwpx/invisible.ts). seen 은 같은 문단을 두 번 읽어도 한 번만 세게 */
  invisible: { log: InvisibleLog; seen: WeakSet<Element> }
  /** kordoc 제목 틀에서 읽은 제목(titleKeys)과, 그 사본일 수 있는 목차·표지 제목 표의 블록. 다 읽은 뒤 dropFrameCopies 가 뺀다 */
  frames: { titles: Set<string>; copies: Map<IRBlock, FrameCell> }
}

/** 모든 줄이 본문 제목에 따로 있는 목차·제목 사본 표를 뺀다. 한 줄이라도 없으면 표로 남긴다 (kordoc-frames.ts) */
export function dropFrameCopies(blocks: IRBlock[], { titles, copies }: SectionShared["frames"]): IRBlock[] {
  return copies.size ? blocks.filter(b => !copies.has(b) || !isFrameCopy(copies.get(b)!, titles)) : blocks
}

export function createSectionShared(): SectionShared {
  return {
    numState: new Map(),
    pageText: { headers: [], footers: [] },
    track: { deleteDepth: 0, warned: false, deletedObjects: new WeakSet(), deletedImageRefs: new Set() },
    pageState: { base: 0, allUsable: true },
    tocTexts: new Set(),
    memos: { list: [], seen: new WeakSet() },
    tableBudget: newTableCellBudget(),
    invisible: { log: invisibleLog(), seen: new WeakSet() },
    frames: { titles: new Set(), copies: new Map() },
  }
}

/** walk 함수들이 공유하는 파싱 컨텍스트 — 개별 optional 파라미터를 하나로 묶어 시그니처 안정화 */
export interface WalkCtx {
  styleMap?: HwpxStyleMap
  warnings?: ParseWarning[]
  sectionNum?: number
  shared: SectionShared
  /** secPr outlineShapeIDRef — 개요(OUTLINE) 문단이 사용하는 numbering id */
  outlineNumId?: string
  /** secPr footNotePr/endNotePr 번호 모양 — 각주·미주 본문 참조 부호 재구성 (notes.ts) */
  noteFormats?: { footnote?: NoteNumberFormat; endnote?: NoteNumberFormat }
  /** 현재 페이지 (#66) — top-level 문단 진입 시 paraPage로 갱신, 셀/중첩은 호스트 상속 */
  page?: number
  /** 섹션 프리패스 결과: top-level <hp:p> → 섹션 내 0-based 페이지 */
  paraPage?: Map<Element, number>
  /** 쪽을 걸친 본문 문단 → 차트/OLE 컨트롤별 섹션 내 0-based 페이지 */
  splitChartPages?: Map<Element, Map<Element, number>>
  /** 섹션 프리패스 결과: 행 사이에서 쪽을 넘는 본문 표 → 행마다 섹션 내 0-based 쪽 (#369) */
  rowPages?: Map<Element, number[]>
  /** 섹션 프리패스 결과: 칸 글이 다음 쪽까지 이어진 행이 있는 표 → 행마다 글이 끝나는 섹션 내 0-based 쪽 (#373) */
  rowEnds?: Map<Element, number[]>
  /** 섹션 프리패스 결과: 칸 안에서 쪽을 넘는 칸(hp:tc) → 직접 문단마다 글·섹션 내 0-based 쪽 (#373) */
  cellPages?: Map<Element, Array<{ text: string; page: number; split?: true }>>
  /** 섹션 프리패스 결과: 글자처럼 놓은 개체(표·그림·도형) 중 든 줄이 호스트 시작 쪽보다 뒤 쪽인 개체 → 섹션 내 0-based 쪽 */
  ctrlPages?: Map<Element, number>
  /** 이전 섹션까지 누적 페이지 수 (전역 페이지 = pageBase + 섹션 내 페이지 + 1) */
  pageBase?: number
}

/** 개체 el 이 프리패스 ctrlPages 에 있으면 walk 동안 ctx.page 를 그 쪽으로 두고 끝나면 되돌린다 */
export function atCtrlPage<T>(el: Element, ctx: WalkCtx, walk: () => T): T {
  const cp = ctx.ctrlPages?.get(el), prev = ctx.page
  if (cp !== undefined && ctx.pageBase !== undefined) ctx.page = ctx.pageBase + cp + 1
  try {
    return walk()
  } finally {
    ctx.page = prev
  }
}

/** 요소 깊이 상한(MAX_XML_DEPTH)에서 안쪽을 걷지 않고 돌아갈 때, 그 안에 글이 있으면 문서마다 한 번 알린다(종전엔 말없이 버렸다) */
export function warnDepthCut(node: Node, ctx: WalkCtx | undefined): void {
  if (!ctx || ctx.shared.depthWarned || !extractTextFromNode(node).trim()) return
  ctx.shared.depthWarned = true
  ctx.warnings?.push({ page: ctx.page, message: `XML 중첩이 깊이 상한(${MAX_XML_DEPTH})을 넘어 그 안쪽 글을 읽지 못했습니다`, code: "PARTIAL_PARSE" })
}

/**
 * 차트·OLE 개체 표를 이 요소 자리에 내도 되는가. 같은 개체를 요소 여럿이 가리키면 처음 요소에만 낸다(같은 요소를 다시 걸으면 그대로 낸다).
 * 8KB 엑셀 개체를 200번 가리킨 HWPX 가 32초·RSS 2.8GB 였다. 뒤 요소는 개체마다 한 번 PARTIAL_PARSE 로 알린다
 */
export function claimObject(ctx: WalkCtx, kind: string, ref: string, el: Element): boolean {
  const key = `${kind}:${ref}`
  const seen = (ctx.shared.objFirst ??= new Map()).get(key)
  if (!seen) { ctx.shared.objFirst.set(key, { first: el, warned: false }); return true }
  if (seen.first === el) return true
  if (!seen.warned) {
    seen.warned = true
    ctx.warnings?.push({ page: ctx.page, message: `${kind}(${ref})를 본문 여러 곳이 가리켜 개체 표는 처음 자리에만 냈습니다`, code: "PARTIAL_PARSE" })
  }
  return false
}

/** XML DOMParser 생성 — onError 콜백으로 고쳐 읽은 XML 경고 수집 */
export function createXmlParser(warnings?: ParseWarning[]): DOMParser {
  return new DOMParser({
    onError(level: "warning" | "error" | "fatalError", msg: string) {
      if (level === "fatalError") throw new KordocError(`XML 파싱 실패: ${msg}`)
      warnings?.push({ code: "MALFORMED_XML", message: `XML ${level === "warning" ? "경고" : "오류"}: ${msg}` })
    },
  })
}

/** header.xml 을 읽는다. 닫는 태그가 빠진 정의는 뒤 정의를 모두 품으므로 MAX_XML_DEPTH 를 넘게 겹친 것은 뺀다(글자 모양 16,000개를 읽는 데 15초였다) */
export function parseHeaderXml(xml: string): Document {
  const doc = createXmlParser().parseFromString(xml, "text/xml")
  if (doc.documentElement) pruneDeepElements(doc.documentElement, MAX_XML_DEPTH)
  return doc
}

/** 수집된 머리말/꼬리말을 본문 앞/뒤 문단으로 배치 */
export function applyPageText(blocks: IRBlock[], shared: SectionShared): void {
  const { headers, footers } = shared.pageText
  if (headers.length > 0) {
    blocks.unshift(...headers.map(t => ({ type: "paragraph" as const, text: t, pageNumber: 1 })))
  }
  if (footers.length > 0) {
    blocks.push(...footers.map(t => ({ type: "paragraph" as const, text: t })))
  }
}

