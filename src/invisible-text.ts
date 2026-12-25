/**
 * 보이지 않게 적힌 글 알림: 흰 바탕에 흰 글자, 3pt 미만 글자, 엑셀의 숨긴 시트·행·열. 파서가 읽으면서 아는 모양과 바탕만으로 찾고 글은 빼지 않는다(원문 보존).
 * kordoc 을 쓰는 앱이 문서를 AI 에게 읽힐 때 사람 눈에 안 보이는 글(숨긴 지시문)을 가려 낼 수 있게 사실만 낸다: 어느 글이 왜 안 보이는지.
 * 로고 옆에 흰 글자로 적은 기관 이름처럼 해롭지 않은 것도 같이 걸린다. 가리는 것은 호출자 몫이다.
 * 파서(HWPX·HWP 5.x·DOCX·PDF·XLSX)는 문단·줄·칸마다 모으고(noteInvisible·addInvisible), 블록을 다 만든 뒤 reportInvisible 이 블록 표지와 경고를 단다
 */

import type { IRBlock, InvisibleText, ParseWarning } from "./types.js"

export type InvisibleReason = InvisibleText["reason"]
/**
 * 바탕 하나가 칠한 것: 흰색 계열이면 "white", 그 밖의 색·무늬·그러데이션·그림이면 "painted", 칠하지 않으면 undefined.
 * 문단·칸·표·글상자·쪽 가운데 글에 가장 가까운 칠이 글 뒤에 보인다(한글은 바깥 것부터 덮어 그린다): 남색 표 안 흰 칸의 흰 글자는 보이지 않는다
 */
export type Ground = "white" | "painted"

/** 이보다 작은 글자(pt)는 보이지 않는 글로 센다 */
export const INVISIBLE_PT = 3
/** 흰색 계열: 채널마다 이 값 이상 */
const WHITE_MIN = 0xf8
/** 문서 하나에서 자리까지 싣는 곳 수. 넘으면 수만 센다(흰 글자 문단 수만 개를 심은 문서가 결과를 불리지 않게) */
export const MAX_INVISIBLE_HITS = 200
/** 곳마다 내는 경고 수 */
const MAX_INVISIBLE_WARNINGS = 20
/**
 * 경고는 이 글자 수부터 곳마다 낸다. 더 짧은 곳(로고 그림 옆 흰 글자 한두 자)은 블록 표지에만 싣는다: 코퍼스 HWPX 에서 걸린 곳 넷 가운데
 * 셋이 3자 이하라 곳마다 알리면 문서 7%에 경고가 붙는다. 짧은 곳으로 나눠 심은 문서를 놓치지 않게, 짧은 곳의 글자 합이
 * SHORT_TOTAL_CHARS 이상이면 한 줄로 알린다
 */
const WARN_MIN_CHARS = 4
const SHORT_TOTAL_CHARS = 20
const SNIPPET = 80
/** 블록 찾기에 쓰는 글자 수 상한. 문단이 더 길면 보이지 않는 글 둘레만 견준다 */
const KEY_MAX = 200
/** 블록을 찾으며 훑는 블록 글 상한(자, 문서 하나): 칸 글 50만 자 표 하나에 200곳이 든 문서가 이 안에 든다 */
const SCAN_BUDGET = 512 * 1024 * 1024

export const isWhitish = (r: number, g: number, b: number): boolean => r >= WHITE_MIN && g >= WHITE_MIN && b >= WHITE_MIN

/** "#RRGGBB"(·"RRGGBB"·"#AARRGGBB") 가 흰색 계열인가. "none"·"auto"·빈 값은 아니다 */
export function isWhitishHex(color: string | null | undefined): boolean {
  const m = /^#?(?:[0-9a-f]{2})?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color ?? "")
  return !!m && isWhitish(parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16))
}

/** 문단에서 읽은 보이지 않는 글 조각 */
export interface InvisiblePiece {
  /** IR 글 표기 그대로(리터럴 `\$` 등) */
  text: string
  reason: InvisibleReason
  /** 앞 조각과의 사이에 보이는 글이 있다 */
  apart: boolean
}

interface InvisibleHit {
  text: string
  chars: number
  reason: InvisibleReason
  page?: number
  /** 문단 글(블록을 찾는 데 쓴다). 한 문단의 곳들은 para 순번이 같다 */
  context: string
  para: number
  /** PDF: 글이 시작하는 자리(블록 bbox 와 같은 좌표)와, 앞 곳에서 줄만 바뀌어 이어진 글인가(같은 블록이면 한 곳으로 센다) */
  at?: { x: number; y: number }
  goesOn?: boolean
  /** 엑셀: 글이 든 표 블록(있으면 글로 찾지 않는다)과 칸 주소 */
  block?: IRBlock
  cells?: string
}

/** 문서 하나의 보이지 않는 글 모음 */
export interface InvisibleLog {
  hits: InvisibleHit[]
  /** 지금까지 모은 문단 수 */
  paras: number
  /** MAX_INVISIBLE_HITS 를 넘어 자리를 싣지 않은 곳: 4자 이상인 곳 수, 더 짧은 곳 수와 그 글자 수 */
  more: { long: number; short: number; shortChars: number }
}

export const invisibleLog = (): InvisibleLog => ({ hits: [], paras: 0, more: { long: 0, short: 0, shortChars: 0 } })

/** IR 표기를 푼 글: 리터럴 `\$`·`\<` 는 "$"·"<" 로, 첨자·밑줄 태그와 파서 안 표지(U+001C~001F)는 뺀다 */
const unmark = (s: string): string => s.replace(/[\x1C-\x1F]/g, "").replace(/\\([$<])|<\/?(?:u|sup|sub)>/g, (_m, literal?: string) => literal ?? "")
/** 견주는 글: 표기를 풀고 빈칸을 뺀다 */
const squash = (s: string): string => unmark(s).replace(/\s+/g, "")
/** 글자 수: 표기를 풀고 빈칸을 뺀 길이 */
export const inkLength = (s: string): number => (/[\s\\<\x1C-\x1F]/.test(s) ? squash(s).length : s.length)

/**
 * 문단 하나의 보이지 않는 조각을 곳으로 모은다. 사이에 보이는 글이 없는 같은 까닭의 조각은 한 곳이다(낱말마다 글자 모양을 나눈 문서가 곳 수를
 * 불리지 않게). 글자·숫자가 없는 곳(흰 글머리표·빈칸)은 세지 않는다
 * @param context 문단 글 전체. 어느 블록의 글인지 이것으로 찾는다: 글 한두 자는 여러 블록에 있다
 */
export function noteInvisible(log: InvisibleLog, pieces: InvisiblePiece[], context: string, page: number | undefined): void {
  const para = log.paras++
  for (let i = 0; i < pieces.length;) {
    const { reason } = pieces[i], parts = [pieces[i].text]
    for (i++; i < pieces.length && !pieces[i].apart && pieces[i].reason === reason; i++) parts.push(pieces[i].text)
    addInvisible(log, { text: parts.join(""), reason, context, para, ...(page !== undefined ? { page } : {}) })
  }
}

/** 곳 하나를 모은다. 글을 앞부분만 담은 곳은 글자 수(chars)를 따로 준다 */
export function addInvisible(log: InvisibleLog, hit: Omit<InvisibleHit, "chars"> & { chars?: number }): void {
  if (!/[\p{L}\p{N}]/u.test(hit.text)) return
  const chars = hit.chars ?? inkLength(hit.text)
  if (log.hits.length < MAX_INVISIBLE_HITS) log.hits.push({ ...hit, chars })
  else if (chars >= WARN_MIN_CHARS) log.more.long++
  else { log.more.short++; log.more.shortChars += chars }
}

/** 블록 글: 표는 칸 글까지(칸 안 글을 그 표 블록에 달려고), 목록은 딸린 항목까지 */
function blockText(b: IRBlock): string {
  const own = b.type === "table" && b.table
    ? (b.table.caption ?? "") + "\n" + b.table.cells.flat().map(c => c?.text ?? "").join("\n")
    : (b.text ?? "") + (b.footnoteText ? "\n" + b.footnoteText : "")
  return b.children?.length ? own + "\n" + b.children.map(blockText).join("\n") : own
}

/** 블록 하나의 대조 글: 줄(문단·칸 안 줄)마다 나눈 것과 이은 것 */
interface BlockKey { lines: string; flat: string }

/**
 * 곳마다 그 글이 든 블록 순번을 찾는 함수(못 찾으면 -1). 같은 쪽에서 문단 글과 같은 줄이 있는 블록 → 문단 글을 품은 블록 → 그 글만 품은 블록 차례로 보고,
 * 없으면 다른 쪽에서 본다(다른 쪽에서 품은 블록은 네 글자부터: 짧은 글은 어느 블록에나 있다). 글 자리를 아는 PDF 는 같은 쪽 대신 그 자리를 품은
 * 블록부터 본다. 문서 순서로 모았으니 앞 곳의 블록부터 끝까지 보고 처음으로 돌아온다
 */
function blockFinder(blocks: IRBlock[]): (hit: InvisibleHit) => number {
  const keys: Array<BlockKey | undefined> = new Array(blocks.length)
  const keyAt = (j: number): BlockKey => keys[j] ??= (lines => ({ lines: `\n${lines.join("\n")}\n`, flat: lines.join("") }))(blockText(blocks[j]).split("\n").map(squash).filter(Boolean))
  let budget = SCAN_BUDGET, from = 0, prev: { hit: InvisibleHit; context: string; at: number } | undefined
  return hit => {
    if (prev && prev.hit.para === hit.para) return prev.at
    const own = squash(hit.text), whole = squash(hit.context), i = whole.indexOf(own)
    const context = whole.length <= KEY_MAX ? whole : whole.slice(Math.max(0, i - 40), Math.max(0, i - 40) + KEY_MAX)
    const near = ({ bbox, pageNumber }: IRBlock): boolean => hit.at && bbox
      ? bbox.page === hit.page && Math.abs(hit.at.x - bbox.x - bbox.width / 2) <= bbox.width / 2 + 2 && Math.abs(hit.at.y - bbox.y - bbox.height / 2) <= bbox.height / 2 + 2
      : hit.page === undefined || pageNumber === undefined || pageNumber === hit.page
    // 앞 문단과 같은 글이면 그 다음 블록부터(같은 글을 문단마다 심은 문서)
    const start = prev && prev.context === context ? from + 1 : from
    const scan = (test: (key: BlockKey) => boolean, anyPage: boolean): number => {
      for (let n = 0; n < blocks.length && budget > 0; n++) {
        const j = (start + n) % blocks.length
        if (!anyPage && !near(blocks[j])) continue
        const key = keyAt(j)
        budget -= key.flat.length + 1
        if (test(key)) return j
      }
      return -1
    }
    let at = -1
    for (const anyPage of hit.at && own.length < WARN_MIN_CHARS ? [false] : [false, true]) {
      if (at < 0 && context === whole) at = scan(k => k.lines.includes(`\n${context}\n`), anyPage)
      for (const text of [context, own.slice(0, KEY_MAX)]) {
        if (at < 0 && (!anyPage || text.length >= WARN_MIN_CHARS)) at = scan(k => k.flat.includes(text), anyPage)
      }
    }
    if (at >= 0) from = at
    prev = { hit, context, at }
    return at
  }
}

const REASON_LABEL: Record<Exclude<InvisibleReason, "hidden">, string> = { color: "흰 글자", size: `${INVISIBLE_PT}pt 미만 글자`, mode: "그리지 않는 글자" }
/** 경고에 적는 까닭. 엑셀이면 칸 주소까지("흰 글자 B3:C9"·"숨긴 행 5:20"·"숨긴 시트") */
const reasonLabel = ({ reason, cells }: InvisibleText): string => {
  const what = reason !== "hidden" ? REASON_LABEL[reason] : cells ? `숨긴 ${/^\d/.test(cells) ? "행" : "열"}` : "숨긴 시트"
  return cells ? `${what} ${cells}` : what
}

/** 결과에 없을 수 있는 글을 가리는 기준 */
export interface InvisibleScope {
  /** 쪽 범위로 거른 문서가 남긴 쪽. 쪽을 넘는 표는 뒤 쪽 행의 글도 시작 쪽으로 모이므로 다른 쪽 글도 블록에서 먼저 찾아 본다 */
  pages?: { has(page: number): boolean }
  /** 블록에서 찾은 글만 알린다: 쪽을 모르는 채 거른 DOCX, 머리글·쪽 번호를 걸러 내는 PDF */
  foundOnly?: boolean
}

/**
 * 모은 곳마다 그 글이 든 블록에 `invisibleText` 를 달고, 4자 이상인 곳마다 경고(INVISIBLE_TEXT)를 낸다. 블록을 못 찾으면(틀 표 풀기가 글을 다시
 * 짠 경우 등) 경고만 낸다. 모은 것이 없으면 아무것도 하지 않는다
 */
export function reportInvisible(log: InvisibleLog, blocks: IRBlock[], warnings: ParseWarning[], { pages, foundOnly }: InvisibleScope = {}): void {
  if (log.hits.length === 0) return
  const find = blockFinder(blocks)
  const places: Array<{ entry: InvisibleText; page?: number }> = []
  let prevAt = -1
  for (const hit of log.hits) {
    const outside = !!pages && !(hit.page !== undefined && pages.has(hit.page))
    if (outside && hit.chars < WARN_MIN_CHARS) continue
    const at = hit.block ? blocks.indexOf(hit.block) : find(hit)
    if (at < 0 && (outside || foundOnly)) continue
    const text = unmark(hit.text).replace(/\s+/g, " ").trim(), last = places[places.length - 1]?.entry
    if (hit.goesOn && at === prevAt && last?.reason === hit.reason) {
      last.text = `${last.text} ${text}`.slice(0, SNIPPET)
      last.chars += hit.chars
      continue
    }
    prevAt = at
    const entry: InvisibleText = { text: text.slice(0, SNIPPET), chars: hit.chars, reason: hit.reason, ...(hit.cells ? { cells: hit.cells } : {}) }
    if (at >= 0) (blocks[at].invisibleText ??= []).push(entry)
    places.push({ entry, page: (at >= 0 ? blocks[at].pageNumber : undefined) ?? hit.page })
  }
  const found = places.filter(p => p.entry.chars >= WARN_MIN_CHARS), long = found.length + log.more.long
  const short = places.length - found.length + log.more.short
  const shortChars = places.reduce((n, p) => p.entry.chars < WARN_MIN_CHARS ? n + p.entry.chars : n, log.more.shortChars)
  found.slice(0, MAX_INVISIBLE_WARNINGS).forEach(({ entry, page }, n) => warnings.push({
    ...(page !== undefined ? { page } : {}),
    message: `보이지 않는 글 ${n + 1}/${long}곳(${reasonLabel(entry)}, ${entry.chars}자): ${entry.text.slice(0, 40)}`,
    code: "INVISIBLE_TEXT",
  }))
  if (shortChars >= SHORT_TOTAL_CHARS) {
    warnings.push({ message: `보이지 않는 짧은 글(${WARN_MIN_CHARS}자 미만) ${short}곳, 합쳐 ${shortChars}자: 자리는 블록 invisibleText`, code: "INVISIBLE_TEXT" })
  }
  if (long > MAX_INVISIBLE_WARNINGS) {
    warnings.push({ message: `보이지 않는 글 ${long}곳 가운데 ${MAX_INVISIBLE_WARNINGS}곳만 경고로 냈습니다${log.more.long || log.more.short ? ` (자리는 ${MAX_INVISIBLE_HITS}곳까지 블록에 표시)` : ""}`, code: "INVISIBLE_TEXT" })
  }
}
