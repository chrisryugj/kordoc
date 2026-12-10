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
function blockText(b: IRBlock): string {
  if (b.type !== "table" || !b.table) return b.text ?? ""
  return b.table.cells.flat().map(c => c?.text ?? "").join("\n")
}

/** 문서 하나가 싣는 메모 글 상한(자, 메모마다 글·붙은 글·문단 합): 시트 표 글 예산과 같은 1,600만 자. 메모 수에 상한이 없어
 *  7KB PPTX(메모 4만 개가 2,000자 제목에 붙음) 결과가 1.6억 자였다 */
export const MAX_MEMO_CHARS = 16 * 1024 * 1024
/** 문서 하나가 싣는 메모 수 상한. 글이 짧아도 메모마다 객체·JSON 머리가 붙는다(41KB PPTX 메모 30만 개) */
export const MAX_MEMOS = 10_000

/** 메모 예산 — 문서마다 하나. 슬라이드마다 locateMemoBlocks 를 부르는 PPTX 는 같은 것을 넘긴다 */
export interface MemoBudget {
  chars: number
  count: number
  /** 상한을 넘어 싣지 않은 메모 수 */
  dropped: number
  dropWarning?: ParseWarning
}

export const memoBudget = (): MemoBudget => ({ chars: 0, count: 0, dropped: 0 })

/**
 * 메모마다 붙은 문단이 든 블록 순번 — 문서 순서라 앞 메모의 블록부터 찾고, 없으면 처음부터. 칸 차례는 MemoNote 순서로 맞춘다.
 * 메모 수·메모 글은 budget 상한까지 싣고, 넘으면 뒤 메모를 빼고 warnings 에 PARTIAL_PARSE
 */
export function locateMemoBlocks(blocks: IRBlock[], memos: MemoNote[], warnings?: ParseWarning[], budget = memoBudget()): MemoNote[] {
  const out: MemoNote[] = []
  if (budget.dropped || memos.length === 0) {
    budget.dropped += memos.length
    noteDropped(budget, warnings)
    return out
  }
  const keys = blocks.map(b => squash(blockText(b)))
  let from = 0
  const find = (k: string): number => {
    const i = keys.findIndex((t, j) => j >= from && t.includes(k))
    return i < 0 ? keys.findIndex(t => t.includes(k)) : i
  }
  // 바로 앞 메모와 같은 문단이면 찾은 블록이 같다: 한 문단 메모 N 개가 문단 글을 N 번 견주지 않게
  let prev: { paragraph: string; from: number; i: number } | undefined
  for (const m of memos) {
    const clipped = clip(m)
    const size = m.text.length + clipped.anchor.length + clipped.paragraph.length
    if (budget.dropped || budget.count >= MAX_MEMOS || budget.chars + size > MAX_MEMO_CHARS) {
      budget.dropped++
      continue
    }
    budget.count++
    budget.chars += size
    let i: number
    if (prev && prev.paragraph === m.paragraph && prev.from === from) i = prev.i
    else {
      const k = squash(m.paragraph)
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
  return out
}

function pushWarning(warnings: ParseWarning[]): ParseWarning {
  const w: ParseWarning = { code: "PARTIAL_PARSE", message: "" }
  warnings.push(w)
  return w
}

/** 뺀 메모 경고 — 문서에 하나. 슬라이드마다 부르면 같은 경고의 수를 고친다 */
function noteDropped(budget: MemoBudget, warnings?: ParseWarning[]): void {
  if (!budget.dropped || !warnings) return
  budget.dropWarning ??= pushWarning(warnings)
  budget.dropWarning.message = `메모가 문서 상한(메모 ${MAX_MEMOS.toLocaleString("en-US")}개, 메모 글 ${MAX_MEMO_CHARS.toLocaleString("en-US")}자)을 넘어 앞 메모 ${budget.count}개만 실었습니다. 뒤 메모 ${budget.dropped}개는 빠졌습니다`
}

/** 마크다운 끝 "메모" 절 — 메모마다 작성자·시각, 붙은 글, 메모 글 */
export function memosMarkdown(memos: MemoNote[]): string {
  const one = (s: string): string => escapeGfm(sanitizeText(s.replace(/\s*\n\s*/g, " / ")))
  const lines = memos.map((m, i) => {
    const when = m.createdAt?.replace("T", " ").replace(/(:\d\d)?Z?$/, "")
    const who = [m.author, when].filter(Boolean).join(", ")
    return `${i + 1}. ${who ? `(${one(who)}) ` : ""}「${one(m.anchor)}」 — ${one(m.text)}`
  })
  return `\n\n---\n\n**메모**\n\n${lines.join("\n")}\n`
}
