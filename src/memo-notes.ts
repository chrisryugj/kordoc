/**
 * 메모(한글 "메모 넣기") 결과 손질 (#180) — 메모가 붙은 블록 순번 찾기와 마크다운 끝 "메모" 절. HWPX·HWP5 파서가 같이 쓴다.
 * 메모는 본문 마크다운에 섞지 않는다(채점·patch 소스맵 불변) — 끝 절은 `memos` 옵션을 켰을 때만
 */

import type { IRBlock, MemoNote } from "./types.js"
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

/** 메모마다 붙은 문단이 든 블록 순번 — 문서 순서라 앞 메모의 블록부터 찾고, 없으면 처음부터. 칸 차례는 MemoNote 순서로 맞춘다 */
export function locateMemoBlocks(blocks: IRBlock[], memos: MemoNote[]): MemoNote[] {
  const keys = blocks.map(b => squash(blockText(b)))
  let from = 0
  // 바로 앞 메모와 같은 문단이면 찾은 블록이 같다: 한 문단 메모 N 개가 문단 글을 N 번 견주지 않게
  let prev: { paragraph: string; from: number; i: number } | undefined
  return memos.map(m => {
    let i: number
    if (prev && prev.paragraph === m.paragraph && prev.from === from) i = prev.i
    else {
      const k = squash(m.paragraph)
      i = k ? keys.findIndex((t, j) => j >= from && t.includes(k)) : -1
      if (k && i < 0) i = keys.findIndex(t => t.includes(k))
    }
    if (i >= 0) from = i
    prev = { paragraph: m.paragraph, from, i }
    const out: MemoNote = { text: m.text, ...clip(m) }
    if (i >= 0) out.blockIndex = i
    if (m.author !== undefined) out.author = m.author
    if (m.createdAt !== undefined) out.createdAt = m.createdAt
    if (m.number !== undefined) out.number = m.number
    return out
  })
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
