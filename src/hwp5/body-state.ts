/** HWP 5.x 본문 파서의 상태·문맥 타입: 문서 전역 상태, 구역 파싱 문맥, 문단 안 컨트롤 (body.ts 에서 나눔) */

import { NumberingState } from "./numbering.js"
import { newTableCellBudget, type TableCellBudget } from "../table/builder.js"
import type { HwpDocInfo } from "./record.js"
import type { IRBlock, MemoNote, ParseWarning } from "../types.js"
import { invisibleLog, type Ground, type InvisibleLog } from "../invisible-text.js"

/** 중첩표/글상자 재귀 깊이 상한 — 표 "중첩 단계" 기준.
 *  실무 문서 중첩은 2~3단이라 8이면 충분하며, 바이너리 파싱 비용상
 *  filler/소스맵(16)보다 보수적으로 둔다. hwpx MAX_XML_DEPTH(200)는
 *  XML 요소 깊이라 좌표계가 다름 — 상수 통일 대상 아님 */
export const MAX_NEST_DEPTH = 8

/** 문서 전역 파싱 상태 — 섹션 간 유지 (번호 카운터, 머리말/꼬리말 등) */
export interface Hwp5DocState {
  numbering: NumberingState
  /** 구역 정의(secd)의 개요 번호 ID */
  outlineNumberingId: number
  /** 자동 번호 종류(0=쪽,1=각주,2=미주,3=그림,4=표,5=수식)별 다음 번호 */
  autoCounters: Map<number, number>
  /** 구역 정의의 주석 번호 모양 코드(표 134) — 1=각주·2=미주 (secd 자식 FOOTNOTE_SHAPE 첫째·둘째) */
  noteFormats: Map<number, number>
  /** 주석 번호 모양이 사용자 기호(0x81)일 때 구역 정의의 기호. 개체에 기호가 없으면 쓴다 */
  noteUserChars: Map<number, string>
  headerTexts: Set<string>
  /** 목차 항목 글 — 표 칸에서 풀려 나온 문단도 제목 추정에서 뺀다 (#121, HWPX SectionShared.tocTexts 와 같은 구실) */
  tocTexts: Set<string>
  headerBlocks: IRBlock[]
  footerBlocks: IRBlock[]
  /** 표 후행 빈 열(앵커 있는 입력란) 보존 — ParseOptions.keepTrailingEmptyCols (#47) */
  keepTrailingEmptyCols?: boolean
  /** 미기입 누름틀 안내문도 본문에 — ParseOptions.includeFieldPlaceholders (#92) */
  includeFieldPlaceholders?: boolean
  /** 그림 개체 설명문을 그림 블록 alt 로 — ParseOptions.imageAlt */
  imageAlt?: boolean
  /** 메모 (#180) — 붙은 글은 문단을 읽을 때, 메모 글은 마지막 구역 끝 메모 목록에서 채운다 */
  memos: MemoNote[]
  /** 제 구역 끝 목록에 번호가 없는 메모 — 구역을 다 읽은 뒤 마지막 구역 목록에서 채운다 */
  unlistedMemos: MemoNote[]
  /** 숨은 설명 컨트롤 → 글 (문서 순서, 같은 문단을 두 번 읽어도 하나). 받을 곳(shared/hidden-comments.ts)이 있을 때만 */
  hiddenComments?: Map<Buffer, string>
  /** OLE 개체 BinData storageId → 차트 표·엑셀 개체 표 블록. 파서가 BinData 를 읽어 채운다(없으면 개체를 건너뛴다) */
  oleBlocks?: (storageId: number) => IRBlock[]
  /** OLE 개체 storageId → 처음 그 개체 표를 낸 개체 레코드. 다른 레코드가 같은 개체를 다시 가리키면 표를 다시 내지 않는다(경고는 개체마다 한 번) */
  oleFirst?: Map<number, { first: unknown; warned: boolean }>
  /** 변경 추적 문서(FileHeader 플래그) — 영역 태그의 지운 구간 글을 내지 않는다(HWPX deleteBegin~deleteEnd 와 같은 최종본) */
  trackChanges?: boolean
  /** 지운 글을 뺐다는 경고를 이미 냈는가 (문서당 한 번) */
  deletedWarned?: boolean
  /** 글맵시 글을 뺐다는 경고를 이미 냈는가 (문서당 한 번) */
  textartWarned?: boolean
  /** 변경 추적으로 지운 그림의 BinData 스토리지 ID — 미참조 그림 스윕이 되살리지 않게 뺀다 (HWPX deletedImageRefs 대칭) */
  deletedImageIds?: Set<number>
  /** 문서 표 격자 칸 예산 (HWP3·HWPX 와 같은 규칙, table/builder claimTableCells). 파서가 다 읽은 뒤 tableBudgetWarning 으로 알린다 */
  tableBudget: TableCellBudget
  /** 보이지 않게 적힌 글 모음(hwp5/invisible.ts). seen 은 같은 문단을 두 번 읽어도 한 번만 세게 */
  invisible: { log: InvisibleLog; seen: Set<string> }
}

export function createHwp5DocState(): Hwp5DocState {
  return {
    numbering: new NumberingState(),
    outlineNumberingId: 0,
    autoCounters: new Map(),
    noteFormats: new Map(),
    noteUserChars: new Map(),
    headerTexts: new Set(),
    tocTexts: new Set(),
    headerBlocks: [],
    footerBlocks: [],
    memos: [],
    unlistedMemos: [],
    tableBudget: newTableCellBudget(),
    invisible: { log: invisibleLog(), seen: new Set() },
  }
}

/** 프리패스 페이지 맵. base: 이전 섹션 누적 페이지, pageAtPara: top-level 문단 순번별 페이지,
 *  rowPages: 행 사이에서 쪽을 넘는 표(CTRL_HEADER 레코드 자리) → 행마다 섹션 내 0-based 쪽 (#369), rowEnds: 행마다 칸 글이 끝나는 쪽 (#373),
 *  oleControlPages: OLE 개체 컨트롤 자리 → 놓인 쪽(차트 그림 쪽 배정) */
export interface Hwp5PageMap {
  base: number
  pageAtPara: number[]
  rowPages?: ReadonlyMap<number, number[]>
  rowEnds?: ReadonlyMap<number, number[]>
  cellPages?: ReadonlyMap<number, Array<{ text: string; page: number; split?: true }>>
  ctrlPages?: ReadonlyMap<number, number>
  oleControlPages?: ReadonlyMap<number, number>
}

export interface Hwp5Ctx {
  docInfo: HwpDocInfo | null
  warnings: ParseWarning[]
  sectionNum: number
  doc: Hwp5DocState
  depth: number
  /** 현재 페이지 (#66) — layout 모드에서 top-level 문단마다 갱신, 셀/중첩은 호스트 상속.
   *  섹션 근사 모드에선 sectionNum 고정 */
  page: number
  /** 프리패스 페이지 맵 (Hwp5PageMap 참고) */
  pageMap?: Hwp5PageMap
  /** 지금까지 만난 top-level 문단 수 (pageAtPara 인덱스) */
  topOrdinal: number
  /** 표 CTRL_HEADER 레코드 인덱스 → sourceId (table-ids.ts 프리패스, 렌더 region 조인 키 #76) */
  tableIds?: Map<number, string>
  /** 글상자 바로 안 문단 — HWPX drawText 문단처럼 강조 span 없이 평문 (글상자 안 표 칸은 칸 경로라 다시 끈다) */
  plainText?: boolean
  /** 지금 문단 목록 뒤의 가장 가까운 바탕(칸·표·글상자 채움)과 구역의 쪽 배경: 보이지 않는 글 판정 (hwp5/invisible.ts) */
  ground?: Ground
  pageGround?: Ground
  /** 머리말·꼬리말 안: 쪽마다 되풀이하는 글이라 보이지 않는 글 알림에 쪽을 적지 않는다 */
  running?: boolean
}

/** 문단 내 CTRL_HEADER 1개의 파싱 상태 */
export interface ParsedCtrl {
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
  /** 머리말·꼬리말 글: 컨트롤 자리가 지운 구간이 아닌 것을 확인한 뒤 문서 앞뒤에 담는다 */
  running?: string
  /** 숨은 설명 글: 컨트롤 자리가 지운 구간이 아닌 것을 확인한 뒤 담는다 */
  hiddenComment?: string
  /** 하이퍼링크 URL (%hlk) */
  href?: string
  /** 미기입 누름틀(%clk, 속성 bit 15 = 0)의 안내문 — 본문 run 에 같은 글이 있으면 값이 아니다 */
  guide?: string
  /** 메모('%unk' 필드 "MEMO/모양/번호/시각 하위/상위/작성자/") — 메모 글은 마지막 구역 끝 목록 (#180) */
  memo?: Pick<MemoNote, "number" | "author" | "createdAt">
  /** resolver 중복 매칭 방지 */
  resolved?: boolean
}
