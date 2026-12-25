/**
 * 메모(한글 "메모 넣기") 결과 손질 (#180) — 메모가 붙은 블록 순번 찾기와 마크다운 끝 "메모" 절. HWPX·HWP5 파서가 같이 쓴다.
 * 메모는 본문 마크다운에 섞지 않는다(채점·patch 소스맵 불변) — 끝 절은 `memos` 옵션을 켰을 때만
 */

import type { IRBlock, MemoNote, ParseWarning } from "./types.js"
import { escapeGfm, sanitizeText } from "./table/builder.js"
import { unescapeLinkLabel } from "./utils.js"

/** 메모 하나가 싣는 붙은 글·문단 글 상한(자). 문단이 넘으면 메모 자리 앞뒤 MEMO_CONTEXT 자만 싣는다 */
export const MEMO_TEXT_MAX = 2000
const MEMO_CONTEXT = 500

/** 블록 글의 표기를 푼다: 링크 "[글](주소)" → 글, 리터럴 "\$"·"\<" → "$"·"<", 첨자·밑줄 표지는 뺀다. 메모 문단은 표기 없는 글이라
 *  블록 글과 그대로 견주면 $·링크가 든 문단의 메모가 블록을 못 찾았다 */
const unmark = (s: string): string => unescapeLinkLabel(s
  .replace(/\[([^\]]*)\]\([^)\s]*\)/g, "$1")
  .replace(/<\/?(?:u|sup|sub)>/g, "")
  .replace(/\\([$<])/g, "$1"))
const squash = (s: string): string => sanitizeText(unmark(s)).replace(/\s+/g, "")

/** 긴 문단은 메모 자리 둘레만, 긴 붙은 글은 앞 MEMO_TEXT_MAX 자만: 한 문단에 메모 N 개면 결과가 N × 문단 길이였다(7KB ODT 메모 500개 JSON 302MB) */
function clip(m: MemoNote): Pick<MemoNote, "anchor" | "paragraph" | "offset"> {
  const anchor = m.anchor.length > MEMO_TEXT_MAX ? m.anchor.slice(0, MEMO_TEXT_MAX) : m.anchor
  if (m.paragraph.length <= MEMO_TEXT_MAX) return { anchor, paragraph: m.paragraph, offset: m.offset }
  const start = Math.max(0, Math.min(m.offset, m.paragraph.length) - MEMO_CONTEXT)
  const end = Math.min(m.paragraph.length, m.offset + anchor.length + MEMO_CONTEXT)
  return { anchor, paragraph: m.paragraph.slice(start, end), offset: m.offset - start }
}

/** 블록 글 — 표는 칸 글까지 (칸 안 메모를 그 표 블록에 붙이려고) */
function blockText(b: IRBlock | undefined): string {
  if (!b) return ""
  if (b.type !== "table" || !b.table) return b.text ?? ""
  return b.table.cells.flat().map(c => c?.text ?? "").join("\n")
}

/** 문서 하나가 싣는 메모 글 상한(자, 메모마다 글·붙은 글·문단·작성자 합): 시트 표 글 예산과 같은 1,600만 자. 메모 수에 상한이 없어
 *  7KB PPTX(메모 4만 개가 2,000자 제목에 붙음) 결과가 1.6억 자였다 */
export const MAX_MEMO_CHARS = 16 * 1024 * 1024
/** 문서 하나가 싣는 메모 수 상한. 글이 짧아도 메모마다 객체·JSON 머리가 붙는다(41KB PPTX 메모 30만 개) */
export const MAX_MEMOS = 10_000
/** 메모가 붙은 블록을 글 포함으로 찾을 때 훑는 블록 글 상한(자, 문서 하나). 메모가 문서 순서를 오가면 메모마다 블록을 다시 훑었다 */
const MEMO_SCAN_BUDGET = 64 * 1024 * 1024

/** 메모 예산: 문서마다 하나. 슬라이드마다 locateMemoBlocks 를 부르는 PPTX 는 같은 것을 넘긴다 */
export interface MemoBudget {
  chars: number
  count: number
  /** 상한을 넘어 싣지 않은 메모 수 */
  dropped: number
  /** 남은 찾기 예산과 그것이 모자라 블록을 못 정한 메모 수 */
  scan: number
  unplaced: number
  dropWarning?: ParseWarning
  scanWarning?: ParseWarning
}

export const memoBudget = (): MemoBudget => ({ chars: 0, count: 0, dropped: 0, scan: MEMO_SCAN_BUDGET, unplaced: 0 })

/** 좌표로 블록을 이미 아는 시트도 문단 검색 없이 같은 메모 상한을 적용한다. */
export function claimMemo(m: MemoNote, budget: MemoBudget) {
  const clipped = clip(m)
  const size = m.text.length + clipped.anchor.length + clipped.paragraph.length + (m.author?.length ?? 0)
  if (budget.dropped || budget.count >= MAX_MEMOS || budget.chars + size > MAX_MEMO_CHARS) {
    budget.dropped++
    return undefined
  }
  budget.count++
  budget.chars += size
  return clipped
}

/**
 * 메모마다 붙은 문단이 든 블록 순번: 문서 순서라 앞 메모의 블록부터 찾고, 없으면 앞쪽에서. 칸 차례는 MemoNote 순서로 맞춘다.
 * 문단 글과 같은 글의 블록은 색인으로 찾는다: 메모가 뒤 문단부터 붙으면(PPTX 새 메모는 단 순서) 메모마다 블록을 처음부터 다시 훑어
 * 메모 수 × 블록 수였다. 앞 메모 블록 뒤에 같은 글 블록이 있으면 그 사이만 글 포함으로 훑고(표 칸 메모는 표 블록이 먼저),
 * 없으면 앞 메모 블록에서 가장 가까운 앞쪽 같은 글 블록. 같은 글 블록이 없는 문단(표 칸·여러 문단 제목)만 글 포함으로 훑는다.
 * 메모 수·메모 글은 budget 상한까지 싣고, 넘으면 뒤 메모를 빼고 warnings 에 PARTIAL_PARSE
 */
export function locateMemoBlocks(blocks: IRBlock[], memos: MemoNote[], warnings?: ParseWarning[], budget = memoBudget()): MemoNote[] {
  const out: MemoNote[] = []
  if (budget.dropped || memos.length === 0) {
    budget.dropped += memos.length
    noteDropped(budget, warnings)
    return out
  }
  // 블록마다 찾는 글: 블록 글에 하위 목록 항목(children) 글을 이은 것. 정확히 같은 글 색인(exact)에는 블록 글과 항목 글을 따로 넣되
  // 순번은 모두 그 항목을 품은 최상위 블록의 것이다: 하위 항목에 단 메모가 그 블록에 붙는다
  const exact = new Map<string, number[]>()
  const index = (t: string, j: number): void => {
    if (!t) return
    const list = exact.get(t)
    if (!list) exact.set(t, [j])
    else if (list[list.length - 1] !== j) list.push(j)
  }
  // 빈 자리(undefined)는 건너뛴다. Array.from 은 성긴 배열의 빈 자리도 돌아 빈 글을 둔다(map 은 빈 자리를 비워 둬 keys[j].length 가 터진다)
  const keys = Array.from(blocks, (b: IRBlock | undefined, j) => {
    const own = squash(blockText(b))
    index(own, j)
    let key = own
    // 항목 글은 재귀 없이 문서 순서로 모은다: 깊은 사슬이 호출 스택을 넘기지 않게
    const todo = [...(b?.children ?? [])].reverse()
    while (todo.length) {
      const c = todo.pop()
      if (!c) continue
      const t = squash(blockText(c))
      index(t, j)
      key += t
      if (c.children) for (let i = c.children.length - 1; i >= 0; i--) todo.push(c.children[i])
    }
    return key
  })
  const missing = new Set<string>()
  // [lo, hi) 에서 k 를 품은 첫 블록. 없으면 -1, 찾기 예산이 다하면 -2
  const scan = (lo: number, hi: number, k: string): number => {
    for (let j = lo; j < hi; j++) {
      if (budget.scan <= 0) return -2
      budget.scan -= keys[j].length + 1
      if (keys[j].includes(k)) return j
    }
    return -1
  }
  let from = 0
  const find = (k: string): number => {
    const same = exact.get(k)
    if (same) {
      // from 이상인 첫 같은 글 블록 (이분 찾기)
      let lo = 0, hi = same.length
      while (lo < hi) { const mid = (lo + hi) >> 1; if (same[mid] < from) lo = mid + 1; else hi = mid }
      if (lo < same.length) {
        // 찾기 예산이 다하면(-2) 같은 글 블록
        const j = scan(from, same[lo], k)
        return j >= 0 ? j : same[lo]
      }
      return same[same.length - 1]
    }
    if (missing.has(k)) return -1
    let j = scan(from, keys.length, k)
    if (j === -1) j = scan(0, from, k)
    if (j === -1) missing.add(k)
    if (j === -2) budget.unplaced++
    return j
  }
  // 문단 글마다 정규화한 글: 메모가 긴 문단 둘을 번갈아 가리키면 메모마다 문단 전체를 다시 정규화해 메모 수 × 문단 길이였다
  // (12KB PPTX 100만 자 문단 둘 × 메모 4,000개 149초)
  const squashed = new Map<string, string>()
  // 바로 앞 메모와 같은 문단이면 찾은 블록이 같다: 한 문단 메모 N 개가 문단 글을 N 번 견주지 않게
  let prev: { paragraph: string; from: number; i: number } | undefined
  for (const m of memos) {
    const clipped = claimMemo(m, budget)
    if (!clipped) continue
    let i: number
    if (prev && prev.paragraph === m.paragraph && prev.from === from) i = prev.i
    else {
      let k = squashed.get(m.paragraph)
      if (k === undefined) squashed.set(m.paragraph, k = squash(m.paragraph))
      i = k ? find(k) : -1
    }
    if (i >= 0) from = i
    prev = { paragraph: m.paragraph, from, i }
    const note: MemoNote = { text: m.text, ...clipped }
    if (i >= 0) note.blockIndex = i
    if (m.author !== undefined) note.author = m.author
    if (m.createdAt !== undefined) note.createdAt = m.createdAt
    if (m.number !== undefined) note.number = m.number
    out.push(note)
  }
  noteDropped(budget, warnings)
  if (budget.unplaced && warnings) {
    budget.scanWarning ??= pushWarning(warnings)
    budget.scanWarning.message = `메모 ${budget.unplaced}개는 붙은 블록을 찾는 상한을 넘어 블록 순번을 정하지 않았습니다`
  }
  return out
}

function pushWarning(warnings: ParseWarning[]): ParseWarning {
  const w: ParseWarning = { code: "PARTIAL_PARSE", message: "" }
  warnings.push(w)
  return w
}

/** 뺀 메모 경고: 문서에 하나. 슬라이드마다 부르면 같은 경고의 수를 고친다 */
export function noteDropped(budget: MemoBudget, warnings?: ParseWarning[]): void {
  if (!budget.dropped || !warnings) return
  budget.dropWarning ??= pushWarning(warnings)
  budget.dropWarning.message = `메모가 문서 상한(메모 ${MAX_MEMOS.toLocaleString("en-US")}개, 메모 글 ${MAX_MEMO_CHARS.toLocaleString("en-US")}자)을 넘어 앞 메모 ${budget.count}개만 실었습니다. 뒤 메모 ${budget.dropped}개는 빠졌습니다`
}

/** 마크다운 끝 "메모" 절 — 메모마다 작성자·시각, 붙은 글, 메모 글 */
export function memosMarkdown(memos: MemoNote[], render = (text: string) => escapeGfm(sanitizeText(text))): string {
  const one = (s: string): string => render(s.replace(/\s*\n\s*/g, " / "))
  const lines = memos.map((m, i) => {
    // 분까지만: 초(소수 초 포함)와 시간대 표기를 뗀다
    const when = m.createdAt?.replace(/^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d).*$/, "$1 $2")
    const cell = m.sourceCell
    const location = cell && `시트 ${cell.sheetNumber} ${cell.address}`
    const details = [m.author, when, location].filter(Boolean).join(", ")
    const anchor = cell && !m.paragraph ? "" : `「${one(m.anchor)}」 `
    return `${i + 1}. ${details ? `(${one(details)}) ` : ""}${anchor}— ${one(m.text)}`
  })
  return `\n\n---\n\n**메모**\n\n${lines.join("\n")}\n`
}
