/**
 * RAG용 구조 보존 청킹 — IRBlock[] → DocChunk[].
 *
 * 문서의 위계(마크다운 헤딩 스택 + 개조식 리스트 깊이)를 breadcrumb으로 보존한
 * 청크 목록을 만든다. 토큰 상한·오버랩 등 자르기 정책은 의도적으로 없다 —
 * "구조 트리 제공"까지가 이 모듈의 몫이고 실제 분할은 소비자(RAG 파이프라인)가 한다.
 *
 * breadcrumb 규칙:
 * - 헤딩(level 1~6)은 스택 구조: 같거나 깊은 level을 팝하고 push, 리스트 위계 리셋. "[별표 N]" 문단도 2단계 헤딩(마크다운과 같다)
 * - 리스트 항목은 깊이 d 등장 시 depth>=d를 팝하고 push — 하위 항목이 뒤따르면
 *   그 breadcrumb으로 승격되고, 자식이 없으면 다음 형제/헤딩이 팝해 자연 소멸
 * - 깊이는 IR의 listDepth(목록 블록·생성 공문서 문단). listDepth가 없는 개조식 선두 부호 문단은 부호로 정한다:
 *   같은 부류 부호가 스택에 있으면 그 형제, 같은 계열(기호 □ > ○ > - > ㆍ, 번호 1. > 가. > 1) > 가) > (1) > (가) > ① > ㉮)에서
 *   같거나 아래 순위 부호가 있으면 그 자리부터 팝, 아니면 한 단계 아래. 보고서 장 번호(Ⅰ. Ⅱ.)는 맨 위
 *   (파서는 실문서 HWP·HWPX 에 listDepth 를 채우지 않아 모든 부호가 depth 0 이던 것: □ 뒤 ○ 가 □ 를 팝했다)
 * - 깊이가 없는 목록 블록(DOCX·PPTX·PDF 목록, ODT 목록 항목)도 같은 규칙: 글이나 목록 표지의 부호로 정한다(1.1.·제1장·[1] 같은 자동 번호 라벨 포함,
 *   부호가 없으면 "-"). 목록 블록의 자식은 부호와 무관하게 부모 항목 바로 아래
 * - 본문 끝 표시("… 끝."·"- 끝 -")에서 항목 위계와 항목 부호로 시작하는 헤딩("□ 행정사항")을 닫는다
 * - 목록 블록의 자식(ODT 목록 항목 안 제목·문단·표)은 펴서 각각 청크로 본다(표는 표 청크)
 * - breadcrumb 글은 평문: IR 이스케이프(\$·\<sup>)를 풀고 첨자는 "^"·"_" 표기(--plain 과 같다), 밑줄 표지는 걷는다
 * - breadcrumb 항목 글은 200자, 청크 하나의 경로 글 합은 1,000자까지(넘으면 앞부분 + "…")
 * - 청크의 breadcrumb은 자기 자신을 제외한 상위 경로다
 */

import type { IRBlock, RowPageRange } from "./types.js"
import { assignTableIds, blocksToMarkdown } from "./table/builder.js"
import { plainScripts } from "./script-tags.js"

export interface DocChunk {
  /** "c0001" 순번 id — 같은 입력이면 같은 출력 (결정적) */
  id: string
  type: "text" | "table" | "heading"
  /** 상위 헤딩 + 리스트 위계 경로 (예: ["1. 개요", "가. 목적"]) */
  breadcrumb: string[]
  /** 청크 본문 마크다운 — 표는 GFM/HTML 그대로 (blocksToMarkdown 재사용) */
  text: string
  /** 원본 페이지/섹션 번호 (1-based) — IR에 없으면 생략 */
  page?: number
  /** 원본 IRBlock 인덱스 범위 [start, end] (양끝 포함), 출처 앵커. 목록 자식 청크는 그 목록 블록 인덱스 */
  blockRange: [number, number]
  /** 표 청크 전용 구조 요약: cells·merges는 includeTableCells 옵션 시에만 */
  table?: {
    rows: number
    cols: number
    cells?: string[][]
    /** 합친 칸(행·열 합치기) 앵커: 합친 칸이 있는 표만. cells 의 덮인 자리는 앵커 칸이 차지한다 */
    merges?: Array<{ row: number; col: number; rowSpan: number; colSpan: number }>
    /** 행마다 원본 쪽 범위. 표에 `IRTable.rowPages` 가 있을 때만(`ParseOptions.rowPages`, #373) */
    rowPages?: RowPageRange[]
  }
}

export interface ChunkOptions {
  /** 표 청크에 셀 텍스트 행렬(과 합친 칸) 포함 여부 (기본 false) */
  includeTableCells?: boolean
  /**
   * "section"(기본): 같은 breadcrumb 아래 연속 텍스트 블록을 하나로 병합,
   * "block": IRBlock 1개 = 청크 1개
   */
  granularity?: "block" | "section"
  /** 같은 위계라도 쪽 번호가 바뀌면 청크를 나눈다. */
  splitByPage?: boolean
  /** 표 출력 형식 — `ParseOptions.tableFormat` 과 같다. "gfm" 이면 표 id 를 문서 전체 순번으로 붙인 뒤 청크마다 렌더한다 */
  tableFormat?: "gfm"
}

/**
 * 개조식/항목부호 선두 마커: listDepth 미기재 리스트 항목 식별용.
 * gongmun 8단계 부호(1. 가. 1) 가) (1) (가) ① ㉮)와 개조식 글머리(□ ○ - 등), 보고서 장 번호(Ⅰ. Ⅱ.),
 * 한/글 문단 번호의 자모 모양(ㄱ. ㄱ) (ㄱ) ㉠ ㈀ — numbering.ts 의 HANGUL_JAMO·CIRCLED_HANGUL_JAMO).
 * "※" 는 앞 항목에 딸린 참고·주석 줄이라 항목으로 보지 않는다: 항목으로 보면 ※ 줄이
 * 앞 항목을 팝하고 상위로 올라가, 뒤따르는 본문·표·그림이 모두 그 주석 아래로 들어간다
 */
const LIST_MARKER_RE =
  /^(?:[□■◇◆○◎●◦ㅇ•▪ㆍ·▸▶-]|[Ⅰ-Ⅻ][.)]|\d{1,3}[.)]|[가나다라마바사아자차카타파하ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ][.)]|\([가나다라마바사아자차카타파하ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ0-9]{1,3}\)|[①-⑳㉠-㉭㉮-㉻㈀-㈍㈎-㈛])\s/

/**
 * 월·일 날짜로 시작하는 줄("12. 31.(목)까지 제출"·"3. 15. 부터"·"1. 5.(월) ~ 1. 9.(금)"): 첫 "12. " 가 번호 부호 꼴이지만 항목이 아니다.
 * 날 뒤 마침표 다음이 빈칸·괄호(요일)·물결표·줄 끝일 때만: "2. 3개 기관" 같은 번호 항목은 그대로
 */
const DATE_LEAD_RE = /^(?:0?[1-9]|1[0-2])\.\s*(?:0?[1-9]|[12]\d|3[01])\.(?=[\s(~～]|$)/

/**
 * 공문서 본문 끝 표시: 마지막 줄(붙임 목록이면 마지막 붙임 줄) 끝에 띄어 쓴 "끝." 또는 줄 하나 "- 끝 -".
 * 띄어 쓴 낱말 "끝." 으로 줄이 끝날 때만: "끝났다."·"…의끝." 처럼 붙은 글은 보지 않는다
 */
const END_MARK_RE = /(?:^|\s)끝\.$|^-\s*끝\s*-$/

/** 부호 계열과 순위: 같은 계열 안에서만 순위로 견준다 (작을수록 위) */
const SYMBOL_RANK: Record<string, [string, number]> = {
  "□": ["□", 1], "■": ["□", 1],
  "○": ["○", 2], "◎": ["○", 2], "●": ["○", 2], "◦": ["○", 2], "ㅇ": ["○", 2],
  "-": ["-", 3],
  "ㆍ": ["ㆍ", 4], "·": ["ㆍ", 4], "•": ["ㆍ", 4], "▪": ["ㆍ", 4],
}

interface Marker { cls: string; fam: "roman" | "sym" | "num" | "other"; rank: number }

/** 항목 부호 문단의 부류·계열·순위 (LIST_MARKER_RE 로 항목인 글) */
function markerOf(text: string): Marker {
  const c = text[0]
  if (/[Ⅰ-Ⅻ]/.test(c)) return { cls: "Ⅰ.", fam: "roman", rank: 0 }
  const sym = SYMBOL_RANK[c]
  if (sym) return { cls: sym[0], fam: "sym", rank: sym[1] }
  const num: Array<[RegExp, string, number]> = [
    [/^\d{1,3}\./, "1.", 1], [/^[가-하]\./, "가.", 2], [/^\d{1,3}\)/, "1)", 3], [/^[가-하]\)/, "가)", 4],
    [/^\(\d{1,3}\)/, "(1)", 5], [/^\([가-하]\)/, "(가)", 6], [/^[①-⑳]/, "①", 7], [/^[㉮-㉻]/, "㉮", 8],
  ]
  for (const [re, cls, rank] of num) if (re.test(text)) return { cls, fam: "num", rank }
  // 자모 번호·◇·▶ 등: 모양이 같은 부호끼리만 형제
  return { cls: text.replace(/^(\(?)[ㄱ-ㅎ]/, "$1ㄱ").replace(/^[㉠-㉭]/, "㉠").replace(/^[㈀-㈍]/, "㈀").replace(/\s[\s\S]*$/, ""), fam: "other", rank: 0 }
}

/** 자동 번호 라벨: LIST_MARKER_RE 에 없는 꼴("A."·"[1]"·"iv)"·"제1장"). 목록 블록에서만 본다 */
const LIST_LABEL_RE = /^(?:[([]?[A-Za-z0-9]{1,5}[)\].]|제\d+[편장절관조항])(?=\s)/

/** 목록 블록 글의 부호. 다단계 번호(1.1., 1.2.1)는 "1." 과 "가." 사이에서 자릿수가 많을수록 아래, 부호가 없으면 "-" */
function listMarkerOf(text: string): Marker {
  const path = /^\d{1,3}(?:\.\d{1,3})+\.?(?=\s)/.exec(text)
  if (path) {
    const depth = path[0].split(".").filter(Boolean).length
    return { cls: `1.${depth}`, fam: "num", rank: 1 + Math.min(9, depth - 1) / 10 }
  }
  if (LIST_MARKER_RE.test(text) && !DATE_LEAD_RE.test(text)) return markerOf(text)
  const label = LIST_LABEL_RE.exec(text)
  return label ? { cls: label[0].replace(/[A-Z]+/, "A").replace(/[a-z]+/, "a").replace(/\d+/, "1"), fam: "other", rank: 0 } : markerOf("- ")
}

/** b 가 a 의 위계 아래에 설 수 없는가: 같은 계열에서 순위가 같거나 높으면(작으면) 형제·윗단계. 장 번호는 무엇의 아래도 아니고,
 *  다단계 번호(1.1.)는 글머리 "-"·"ㆍ" 의 아래가 아니다 */
function notBelow(a: Marker, b: Marker): boolean {
  return (/^1\.\d/.test(b.cls) && a.fam === "sym" && a.rank > 2) || b.fam === "roman" || (a.fam === b.fam && a.fam !== "other" && b.rank <= a.rank)
}

/**
 * breadcrumb 항목 글 상한과 청크 하나의 경로 글 합 상한. 경로는 청크마다 실리니 긴 항목(문단 하나가 수만 자인 개조식 항목) 아래
 * 청크가 많으면 경로 글이 청크 수만큼 곱해졌다(40만 자 입력에 경로 합 7.8억 자). 넘으면 앞부분과 "…" 만
 */
const MAX_CRUMB_CHARS = 200, MAX_CRUMB_TOTAL = 1000

/** 글을 max 자 안으로(넘으면 앞 max−1 자 + "…", 서로게이트 짝을 가르지 않는다) */
function clipText(s: string, max: number): string {
  if (s.length <= max) return s
  let end = max - 1
  const c = s.charCodeAt(end - 1)
  if (c >= 0xd800 && c <= 0xdbff) end--
  return s.slice(0, end) + "…"
}

/** breadcrumb 글은 평문으로: 첨자는 "^"·"_" 표기, 밑줄 표지는 걷고, IR 이스케이프(\$·\<sup>)를 푼다. 길면 MAX_CRUMB_CHARS 자로 */
function crumbText(text: string): string {
  return clipText(plainScripts(text).replace(/(?<!\\)<\/?u>/g, "").replace(/\\(?=\$|<\/?(?:u|sup|sub)>)/g, ""), MAX_CRUMB_CHARS)
}

/** 청크 하나의 경로: 글 합이 MAX_CRUMB_TOTAL 을 넘으면 항목마다 같은 몫(최소 16자)으로 줄인다(단계 수는 그대로) */
function fitCrumb(path: string[]): string[] {
  let total = 0
  for (const s of path) total += s.length
  if (total <= MAX_CRUMB_TOTAL) return path
  const each = Math.max(16, Math.floor(MAX_CRUMB_TOTAL / path.length))
  return path.map(s => clipText(s, each))
}

/** 헤딩 단계: 마크다운 렌더와 같은 단계(1~6 정수, 없거나 0·NaN 이면 2) */
function headingLevel(level: number | undefined): number {
  return Math.max(1, Math.min(Math.floor(level || 2), 6))
}

/** 목록 스택 깊이 상한: listDepth 가 끝없이 깊어지는 입력에서 청크마다 경로를 복사해 블록 수의 제곱이 되지 않게 */
const MAX_LIST_DEPTH = 32

/** 목록 블록의 자식을 펴 문서 순서로 (자식은 그 목록 블록 인덱스로 센다). parent 는 부모 항목의 out 순번 */
function flatten(blocks: IRBlock[]): Array<{ block: IRBlock; idx: number; parent?: number }> {
  const out: Array<{ block: IRBlock; idx: number; parent?: number }> = []
  const walk = (b: IRBlock, idx: number, parent?: number): void => {
    if (b.type !== "list" || !b.children?.length) { out.push({ block: b, idx, parent }); return }
    // 글이 빈 목록 항목(첫 자식이 제목·표)은 항목이 아니다(부호 "-" 만 breadcrumb 에 남았다)
    const own = b.text?.trim() ? out.push({ block: { ...b, children: undefined }, idx, parent }) - 1 : parent
    for (const c of b.children) walk(c, idx, own)
  }
  blocks.forEach((b, i) => walk(b, i))
  return out
}

function sameBreadcrumb(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

export function blocksToChunks(blocks: IRBlock[], options?: ChunkOptions): DocChunk[] {
  const granularity = options?.granularity ?? "section"
  const includeCells = options?.includeTableCells ?? false
  const mdOptions = { tableFormat: options?.tableFormat }
  // 청크 단위 렌더가 t1 부터 다시 매기지 않게 문서 전체에서 먼저 (parse 가 이미 붙였으면 그대로)
  if (options?.tableFormat === "gfm") assignTableIds(blocks)

  const chunks: DocChunk[] = []
  const headingStack: { level: number; text: string }[] = []
  /** 항목 스택: level 은 깊이(listDepth 또는 부호로 정한 자리), marker 는 부호로 정한 항목의 부호 */
  const listStack: { level: number; text: string; marker?: Marker }[] = []
  /** 펼친 항목 순번 → 그 항목까지의 항목 스택 길이. epoch 는 스택을 비운 횟수(제목·본문 끝): 비운 뒤엔 옛 길이를 쓰지 않는다 */
  const under = new Map<number, { length: number; epoch: number }>()
  let epoch = 0
  const crumb = () => fitCrumb([...headingStack.map(h => h.text), ...listStack.map(l => l.text)])

  const push = (
    type: DocChunk["type"],
    breadcrumb: string[],
    text: string,
    blockRange: [number, number],
    page?: number,
    table?: DocChunk["table"]
  ) => {
    const chunk: DocChunk = { id: "c" + String(chunks.length + 1).padStart(4, "0"), type, breadcrumb, text, blockRange }
    if (page !== undefined) chunk.page = page
    if (table) chunk.table = table
    chunks.push(chunk)
  }

  // section 병합 누적 상태 — 같은 breadcrumb의 연속 텍스트 블록
  let run: { breadcrumb: string[]; blocks: IRBlock[]; start: number; end: number; page?: number } | null = null
  const flushRun = () => {
    if (!run) return
    push("text", run.breadcrumb, blocksToMarkdown(run.blocks, mdOptions), [run.start, run.end], run.page)
    run = null
  }

  /** 헤딩 청크: 같거나 깊은 단계를 팝한 경로가 그 청크의 breadcrumb, 그 뒤 자기를 push */
  const pushHeading = (level: number, text: string, md: string, range: [number, number], page?: number): void => {
    flushRun()
    while (headingStack.length && headingStack[headingStack.length - 1].level >= level) headingStack.pop()
    listStack.length = 0 // 새 헤딩 = 리스트 위계 리셋
    epoch++
    push("heading", crumb(), md, range, page)
    headingStack.push({ level, text })
  }

  const items = flatten(blocks)
  for (let k = 0; k < items.length; k++) {
    const { block, idx: i, parent } = items[k]
    const trimmed = (block.text ?? "").trim()
    if (parent !== undefined) {
      const at = under.get(parent)
      listStack.length = Math.min(listStack.length, at?.epoch === epoch ? at.length : 0)
    }

    if (block.type === "heading") {
      const level = headingLevel(block.level)
      const md = blocksToMarkdown([{ ...block, level }], mdOptions)
      if (!md) continue // 빈 블록 스킵, 스택에도 불참
      pushHeading(level, crumbText(trimmed), md, [i, i], block.pageNumber)
      continue
    }

    // "[별표 N]" 문단: 마크다운이 "## [별표 N] (제N조 관련)" 2단계 제목으로 낸다: 뒤 본문의 breadcrumb 이 된다
    if (block.type === "paragraph" && /^\[별표\s*\d+/.test(trimmed)) {
      const next = items[k + 1]
      const withNext = next && next.idx !== i && next.block.type === "paragraph" && next.block.text && /관련\)?$/.test(next.block.text)
      const md = blocksToMarkdown(withNext ? [block, next.block] : [block], mdOptions)
      if (!md) continue
      pushHeading(2, crumbText(withNext ? `${trimmed} ${next.block.text!.trim()}` : trimmed), md, [i, withNext ? next.idx : i], block.pageNumber)
      if (withNext) k++
      continue
    }

    const md = blocksToMarkdown([block], mdOptions)
    if (!md) continue // 빈 블록 스킵, 스택에도 불참

    if (block.type === "table" && block.table) {
      // 표는 항상 독립 청크 — 병합 금지
      flushRun()
      const t = block.table
      const summary: NonNullable<DocChunk["table"]> = { rows: t.rows, cols: t.cols }
      if (includeCells) {
        summary.cells = t.cells.map(row => row.map(c => c.text))
        const merges: NonNullable<NonNullable<DocChunk["table"]>["merges"]> = []
        const seen = new Set<object>()
        t.cells.forEach((row, r) => row.forEach((c, col) => {
          if (!c || seen.has(c) || (c.colSpan <= 1 && c.rowSpan <= 1)) return
          seen.add(c)
          merges.push({ row: r, col, rowSpan: c.rowSpan, colSpan: c.colSpan })
        }))
        if (merges.length) summary.merges = merges
      }
      if (t.rowPages) summary.rowPages = t.rowPages
      push("table", crumb(), md, [i, i], block.pageNumber, summary)
      continue
    }

    // 텍스트 계열 (paragraph·list·image·separator)
    const end = END_MARK_RE.test(trimmed)
    const item = !end && (block.listDepth !== undefined || block.type === "list" || (block.type === "paragraph" && LIST_MARKER_RE.test(trimmed) && !DATE_LEAD_RE.test(trimmed)))
    let level = 0
    let marker: Marker | undefined
    if (item) {
      if (block.listDepth !== undefined) {
        level = block.listDepth
        while (listStack.length && listStack[listStack.length - 1].level >= level) listStack.pop()
      } else {
        // 종전엔 깊이 없는 목록 블록을 모두 0단으로 보아 자동 번호 문서의 "1. > 가. > 1)" 경로가 맨 끝 항목만 남았다
        // "붙임 1. …" 목록 줄은 앞 항목에 딸리지 않는다: 위계를 닫고, 뒤따르는 "2. …" 와 형제가 되게 붙임 뒤 번호를 부호로
        const attach = block.type === "list" ? /^붙\s*임\s*/.exec(trimmed)?.[0] ?? "" : ""
        if (attach) listStack.length = 0
        const text = trimmed.slice(attach.length)
        const bare = block.type === "list" && listMarkerOf(text).cls === "-" // 글에 부호가 없으면 목록 표지로
        marker = block.type !== "list" ? markerOf(trimmed)
          : listMarkerOf(bare ? `${block.listMarker ?? (block.listType === "ordered" ? "1." : "-")} ${text}` : text)
        const m = marker
        const at = parent !== undefined ? -1 : listStack.findIndex(e => e.marker && (e.marker.cls === m.cls || notBelow(e.marker, m)))
        if (at >= 0) listStack.length = at
        level = listStack.length ? listStack[listStack.length - 1].level + 1 : 0
      }
    }
    const breadcrumb = crumb()
    if (item) {
      // 자동 번호 라벨이 글에 든 항목(ODT "가. 목적")의 목록 표지 "-" 는 경로에 싣지 않는다
      const own = block.listMarker === "-" && marker && marker.cls !== "-"
      const label = crumbText([own ? "" : block.listMarker, block.text].filter(Boolean).join(" ").trim())
      if (listStack.length >= MAX_LIST_DEPTH) listStack.length = MAX_LIST_DEPTH - 1
      listStack.push({ level, text: label, ...(marker ? { marker } : {}) })
      under.set(k, { length: listStack.length, epoch })
    }
    // 공문서 본문 끝 표시("… 1부.  끝."·"- 끝 -"): 뒤따르는 담당 부서 표·붙임은 마지막 항목의 하위가 아니다. 개조식 절 제목이
    // 헤딩으로 잡힌 문서("□ 행정사항")는 그 헤딩도 닫는다
    if (end) {
      listStack.length = 0
      epoch++
      while (headingStack.length && LIST_MARKER_RE.test(headingStack[headingStack.length - 1].text)) headingStack.pop()
    }

    if (granularity === "block") {
      push("text", breadcrumb, md, [i, i], block.pageNumber)
      continue
    }
    if (run && (!options?.splitByPage || run.page === block.pageNumber) && sameBreadcrumb(run.breadcrumb, breadcrumb)) {
      run.blocks.push(block)
      run.end = i
      if (run.page === undefined) run.page = block.pageNumber
    } else {
      flushRun()
      run = { breadcrumb, blocks: [block], start: i, end: i, page: block.pageNumber }
    }
  }
  flushRun()

  return chunks
}
