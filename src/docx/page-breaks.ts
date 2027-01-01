/**
 * Word 조판 쪽 표지(w:lastRenderedPageBreak) — 세기, 그리고 쪽을 넘는 문단을 쪽별 마크다운(pages)에서 쪽마다 가르기.
 * 문서 블록·마크다운은 가르지 않는다: 가르면 Word 조판의 쪽 끝에서 문단이 둘이 되고 낱말이 끊긴다("국외 문헌(알" / "파벳 순)")
 */

import type { IRBlock, IRCell, ParseWarning } from "../types.js"
import { splitRowPagedTables } from "../hwp-table-page.js"
import { markCellSplits } from "../pdf/table-pages.js"
import { stripScriptTags } from "../script-tags.js"
import { MAX_DOC_TEXT } from "../text-budget.js"
import { HEADER_COPIES } from "../table/layout-frames.js"
import { markContinuedList } from "../table/markdown.js"
import { collectInline, isHiddenRun } from "./inline.js"
import { samePages } from "./page-compare.js"
import { effectiveChildElements, getChildElements, matchesLocal } from "./xml.js"

export interface RenderedPageBreaks {
  /** 첫 글자 앞 표지 수 — 요소가 새 쪽에서 시작한다 */
  leading: number
  /** 첫 글자 뒤 표지 수 — 다음 요소부터 새 쪽이다 */
  trailing: number
  /** 그림(a:blip·v:imagedata) → 그 앞 표지 수. 글 뒤 표지 다음의 그림은 문단과 다른 쪽에 있다 */
  imageBreaks: Map<Element, number>
  text: boolean
  inside?: boolean
}

/**
 * 블록 요소 하나에 든 Word 조판 쪽 나눔 표지(w:lastRenderedPageBreak)를 센다.
 * 명시 나눔(w:br type="page"·w:pageBreakBefore)은 따로 세지 않는다 — 표지가 빠진 문서는 app.xml Pages 대조에서 걸러진다.
 * 글상자(w:txbxContent)는 본문 쪽 흐름 밖이고 mc:Fallback 은 Choice 의 사본이라 건너뛴다.
 */
export function countRenderedPageBreaks(
  node: Element,
  acc: RenderedPageBreaks = { leading: 0, trailing: 0, imageBreaks: new Map(), text: false },
  depth = 0,
): RenderedPageBreaks {
  if (depth > 40) return acc
  for (const el of effectiveChildElements(node)) {
    if (matchesLocal(el, "txbxContent") || matchesLocal(el, "Fallback")) continue
    if (matchesLocal(el, "lastRenderedPageBreak")) {
      if (acc.text) acc.trailing++
      else acc.leading++
    } else if (matchesLocal(el, "t") && el.textContent) {
      if (acc.trailing) acc.inside = true
      acc.text = true
    } else if (matchesLocal(el, "blip") || matchesLocal(el, "imagedata")) {
      acc.imageBreaks.set(el, acc.leading + acc.trailing)
    } else {
      countRenderedPageBreaks(el, acc, depth + 1)
    }
  }
  return acc
}

// ─── 가르는 모양(허용 목록) ─────────────────────────────
// 여기 적은 모양만 쪽마다 가른다. 나머지는 모두 시작 쪽에 그대로 두고 PAGE_BOUNDARY_APPROXIMATE 경고를 남긴다.
//  1. 본문 문단: isTextParagraph 이고 표지마다 앞뒤에 글이 있다 (paragraphPieces, paragraphCuts)
//  2. 표: 세로 병합·옛 가로 병합·지운 칸이 없고, 표지가 든 행은 칸마다 isTextParagraph 문단뿐이며, 그 행의 표지는 행 첫 글 앞이거나 한 칸의 글과 글
//     사이에만 있다. 머리 행 안에는 표지가 없다 (tableRowBreaks). 첫 행의 쪽이 표가 시작하는 쪽과 같다 (parseTable)
//  3. 뒤 조각이 목록·제목 표지로 시작하지 않는다 (MARKER_HEAD)
//  4. 옵션을 다 건 끝 마크다운에서 가른 쪽들을 이은 것이 가르지 않은 것과 같다: 블록의 종류·순서와 글 (splitsCleanly, samePages)
//  5. 하위 목록 항목: 다음 쪽에서 더 얕은 항목이 바로 이어지지 않는다 (splitBlocks)

/** 문단 바로 아래에 와도 되는 요소. 링크·필드·수식·그림·글상자는 없다 (콘텐츠 컨트롤·삽입한 글은 effectiveChildElements 가 편다) */
const PARAGRAPH_PARTS = new Set(["pPr", "r", "bookmarkStart", "bookmarkEnd", "proofErr", "permStart", "permEnd", "commentRangeStart", "commentRangeEnd"])
/** 실행 안에 와도 되는 요소 */
const RUN_PARTS = new Set([
  "rPr", "t", "tab", "br", "cr", "noBreakHyphen", "softHyphen", "lastRenderedPageBreak", "footnoteReference", "endnoteReference", "commentReference",
])

/** 글과 각주 참조만 든 문단인가 */
function isTextParagraph(p: Element): boolean {
  return effectiveChildElements(p).every(el => PARAGRAPH_PARTS.has(el.localName)
    && (el.localName !== "r" || (!isHiddenRun(el) && effectiveChildElements(el).every(c => RUN_PARTS.has(c.localName)))))
}

/** 문단 가운데서 갈린 뒤 조각의 첫 글자: 문단 첫머리에 오면 목록·제목·인용으로 읽힌다 */
const MARKER_HEAD = /^\s*(?:[-+*>#|=~`_]|\d{1,9}[.)](?:\s|$))/

/** 행마다: 행 첫 글 앞 표지 수, 글이 쪽을 넘는 칸(w:tc)과 그 안 표지 수 */
export interface RowBreaks { before: number; cell?: Element; inside: number }

/** 표의 행마다 쪽 표지가 놓인 자리. 허용 목록에 없는 모양이면 undefined. head: 머리 행 반복 행 수 */
export function tableRowBreaks(rows: Element[], head: number): RowBreaks[] | undefined {
  const out: RowBreaks[] = []
  for (const [r, tr] of rows.entries()) {
    const cells = getChildElements(tr, "tc")
    if (cells.some(tc => getChildElements(tc, "tcPr").some(pr => ["vMerge", "hMerge", "cellDel"].some(name => getChildElements(pr, name).length)))) return
    const { leading, trailing } = countRenderedPageBreaks(tr)
    const row: RowBreaks = { before: 0, inside: 0 }
    out.push(row)
    if (!leading && !trailing) continue
    let started = false
    for (const tc of cells) {
      let text = false, open = false // 이 칸에 글이 나왔나, 표지 뒤에 아직 글이 없나
      for (const p of effectiveChildElements(tc)) {
        if (matchesLocal(p, "tcPr")) continue
        if (!matchesLocal(p, "p") || !isTextParagraph(p)) return
        for (const el of effectiveChildElements(p).flatMap(run => matchesLocal(run, "r") ? effectiveChildElements(run) : [])) {
          if (matchesLocal(el, "lastRenderedPageBreak")) {
            if (!started) { row.before++; continue }
            if (!text || open || (row.cell && row.cell !== tc)) return
            row.cell = tc
            row.inside++
            open = true
          } else if (matchesLocal(el, "t") ? el.textContent : /^(?:noBreakHyphen|footnoteReference|endnoteReference)$/.test(el.localName)) {
            started = text = true
            open = false
          }
        }
      }
      if (open) return
    }
    if (row.before + row.inside !== leading + trailing || (r < head && (row.inside || (r > 0 && row.before)))) return
  }
  return out
}

/** 문단을 쪽 표지마다 나눈 조각. at·noteAt: 문단 글·각주 글에서 조각이 시작하는 자리 */
interface ParagraphPiece { text: string; note: string; at: number; noteAt: number }

/**
 * 문단을 쪽 표지마다 나눠 조각마다 글을 모은다(collectInline). 조각 글을 공백만 사이에 두고 이은 것이 문단 글과 같을 때만 낸다:
 * 첨자 안의 표지는 조각마다 표기가 달라져 같지 않다. 글을 찾아 맞추지 않으니 같은 글이 되풀이돼도 자리가 틀리지 않는다
 */
function paragraphPieces(
  p: Element, footnotes: Map<string, string>, rels: Map<string, string>, budget: PageSplitBudget,
): { text: string; note: string; pieces: ParagraphPiece[] } | undefined {
  if (!isTextParagraph(p)) return
  const blank = (el: Element): Element => el.ownerDocument!.createElement(el.nodeName)
  const els = [blank(p)]
  for (const el of effectiveChildElements(p)) {
    if (!matchesLocal(el, "r")) continue
    const children = effectiveChildElements(el)
    const style = children.find(c => matchesLocal(c, "rPr"))
    let run: Element | undefined, styleLength: number | undefined
    for (const child of children) {
      if (child === style) continue
      if (matchesLocal(child, "lastRenderedPageBreak")) { els.push(blank(p)); run = undefined; continue }
      if (!run) {
        run = blank(el)
        if (style) {
          // 한 실행에 표지가 많으면 서식을 그만큼 복사한다
          if (!budget.spend(0, styleLength ??= style.toString().length)) return
          run.appendChild(style.cloneNode(true))
        }
        els[els.length - 1].appendChild(run)
      }
      run.appendChild(child.cloneNode(true))
    }
  }
  const { text, footnoteText: note = "" } = collectInline(p, footnotes, rels)
  const pieces: ParagraphPiece[] = []
  let at = 0, noteAt = 0
  for (const el of els) {
    const piece = collectInline(el, footnotes, rels)
    if (piece.text) while (/\s/.test(text[at] ?? "")) at++
    if (piece.footnoteText && note[noteAt] === " ") noteAt++
    const own = { text: piece.text, note: piece.footnoteText ?? "", at, noteAt }
    if (!text.startsWith(own.text, at) || !note.startsWith(own.note, noteAt)) return
    pieces.push(own)
    at += own.text.length
    noteAt += own.note.length
  }
  return at === text.length && noteAt === note.length ? { text, note, pieces } : undefined
}

export interface PageCut { at: number; page: number; noteAt?: number }

/** 본문 문단 블록에서 첫 글 뒤 표지마다 뒤 쪽 글이 시작하는 자리. 번호·체크 상자는 글 앞에 붙는다. leading: 첫 글 앞 표지 수, page: 첫 글이 놓인 쪽 */
export function paragraphCuts(
  block: IRBlock, p: Element, leading: number, page: number, footnotes: Map<string, string>, rels: Map<string, string>, budget: PageSplitBudget,
): PageCut[] | undefined {
  const found = paragraphPieces(p, footnotes, rels, budget)
  if (!found || !block.text?.endsWith(found.text) || (block.footnoteText ?? "") !== found.note) return
  const label = block.text.length - found.text.length
  if (found.pieces.some((x, i) => i < leading ? x.text || x.note : !x.text || (i > leading && MARKER_HEAD.test(x.text)))) return
  return found.pieces.slice(leading + 1).map((x, i) => ({ at: label + x.at, page: page + i + 1, noteAt: x.noteAt }))
}

/** 칸 글에서 뒤 쪽 글이 시작하는 자리: 줄 차례와 그 줄 안 자리 */
export interface CellBreak { line: number; col: number }

/**
 * 표 칸 문단의 표지마다 뒤 쪽 글이 시작하는 자리(표지 차례, 정해지지 않으면 undefined). index: 이 문단 줄의 차례, line: 그 줄 글.
 * 칸 글은 각주를 문단 끝에 붙이므로 각주 참조가 마지막 조각에 있을 때만 문단 가운데서 가른다
 */
export function cellParagraphBreaks(
  p: Element, line: string, index: number, footnotes: Map<string, string>, rels: Map<string, string>, budget: PageSplitBudget,
): Array<CellBreak | undefined> {
  const { leading, trailing } = countRenderedPageBreaks(p)
  const none = new Array<undefined>(leading + trailing).fill(undefined)
  if (!none.length) return []
  const found = paragraphPieces(p, footnotes, rels, budget)
  if (!found) return none
  const { text, note, pieces } = found
  const suffix = note ? ` (주: ${note})` : ""
  if (!text || !line.endsWith(text + suffix)) return none
  const label = line.length - suffix.length - text.length
  const noted = pieces.slice(0, -1).some(x => x.note)
  return pieces.slice(1).map(x => {
    if (noted || !x.text) return undefined
    if (x.at === 0) return { line: index, col: 0 }
    return MARKER_HEAD.test(x.text) ? undefined : { line: index, col: label + x.at }
  })
}

/** 표 하나에서 칸 글을 가르는 표지 수 상한: splitPageTables 가 가를 때마다 한 단 깊어진다. 공개 DOCX 233건의 표당 최댓값 23의 20배 남짓 */
export const MAX_TABLE_SPLITS = 500

/**
 * 문서 하나가 쪽마다 가르는 데 쓰는 양. 표지는 문서를 만든 쪽이 얼마든지 넣을 수 있다. 넘으면 그 문단·표는 가르지 않는다.
 * cells: 칸 글을 가를 때마다 다시 까는 표 칸 수와 되풀이 머리 행 칸 수(칸마다 150바이트 남짓이라 100만 칸이 약 150MB),
 * text: 표지마다 남은 칸 글을 다시 자르는 글자 수(표지 수 × 글 길이, splitCell)와 표지마다 복사하는 실행 서식의 길이, 되풀이 머리 행 글자 수. 본문 글자 예산과 같은 값
 */
export class PageSplitBudget {
  private cells = 1_000_000
  private text = MAX_DOC_TEXT

  /** 둘 다 남았을 때만 쓴다 */
  spend(cells: number, text: number): boolean {
    if (cells > this.cells || text > this.text) return false
    this.cells -= cells
    this.text -= text
    return true
  }
}

/** 문단 블록·표 칸 → 글 안에서 뒤 쪽 글이 시작하는 자리들. text·note 는 자리를 잰 때의 글과 각주 */
const PAGE_CUTS = new WeakMap<IRBlock | IRCell, { text: string; note: string; cuts: PageCut[] }>()

const noteOf = (target: IRBlock | IRCell): string => ("footnoteText" in target && target.footnoteText) || ""

/**
 * 쪽을 넘는 문단 블록·표 칸에 뒤 쪽 글이 시작하는 자리를 단다 — 쪽별 사영(splitPagedBlocks)이 그 자리에서 가른다. 표의 칸은 한꺼번에 받는다.
 * 자리가 하나라도 없거나, 예산을 넘으면 하나도 달지 않고 false
 */
export function markPageCuts(marks: Array<{ target: IRBlock | IRCell; cuts: PageCut[] | undefined }>, budget: PageSplitBudget): boolean {
  if (!marks.every(({ target, cuts }) => cuts && budget.spend(0, cuts.length * (target.text ?? "").length))) return false
  for (const { target, cuts } of marks) PAGE_CUTS.set(target, { text: target.text ?? "", note: noteOf(target), cuts: cuts! })
  return true
}

/** 자리들(오름차순)을 지금 글의 자리로 옮긴다: 첨자 태그 걷기가 파서 뒤에 글을 고친다. 자리 사이 조각을 이은 것이 지금 글과 다르면 undefined */
function moveCuts(was: string, now: string, ats: number[]): number[] | undefined {
  if (was === now) return ats
  const plain = [0, ...ats].map((from, i) => stripScriptTags({ markdown: was.slice(from, ats[i]) }).markdown)
  let at = 0
  return plain.join("") === now ? plain.slice(0, -1).map(t => at += t.length) : undefined
}

/** 단 자리(지금 글 기준). 하나라도 옮길 수 없으면 undefined */
function pageCuts(target: IRBlock | IRCell): PageCut[] | undefined {
  const marked = PAGE_CUTS.get(target)
  if (!marked) return undefined
  const ats = moveCuts(marked.text, target.text ?? "", marked.cuts.map(c => c.at))
  const noteAts = moveCuts(marked.note, noteOf(target), marked.cuts.map(c => c.noteAt ?? 0))
  return ats && noteAts && marked.cuts.map((c, i) => ({ at: ats[i], page: c.page, noteAt: noteAts[i] }))
}

export const approximateWarning = (page: number): ParseWarning => ({
  code: "PAGE_BOUNDARY_APPROXIMATE", page,
  message: `DOCX ${page}쪽에서 다음 쪽으로 이어지는 표나 문단을 시작 쪽에 표시했습니다. 이어지는 쪽도 원본에서 확인하세요.`,
})

/**
 * 자리를 다 단 문단·표의 경고 → 그 블록. 블록은 시작 쪽에 그대로 있으니 파서는 경고를 남기고, 쪽별 마크다운을 내는 parse() 만
 * 실제로 가른 뒤 걷는다
 */
export const SPLIT_WARNINGS = new WeakMap<ParseWarning, IRBlock>()

/** 블록들을 옵션을 다 건 끝 마크다운으로 */
type RenderPage = (blocks: IRBlock[]) => string

/** 견줄 때 옆에 둘 블록. 표는 맞닿은 행만 둔다: 1열 표의 끝 줄이 목록이면 다음 문단이 거기 붙고, 큰 표를 자리마다 다시 그리지 않는다 */
function neighbor(b: IRBlock | undefined, row: 0 | -1): IRBlock[] {
  if (!b) return []
  if (!b.table || b.table.rows < 2) return [{ ...b, children: undefined }]
  return [{ ...b, table: { ...b.table, rows: 1, cells: [b.table.cells.at(row)!].map(row => row.map(cell => cell && { ...cell, rowSpan: 1 })) } }]
}

/** 가른 조각이 끝 마크다운에서 통째로 그린 것과 같은가. 앞뒤 블록과 함께 그린다: "[별표 N]" 문단은 다음 문단과 합쳐진다 */
function splitsCleanly(b: IRBlock, pieces: IRBlock[], before: IRBlock | undefined, after: IRBlock | undefined, render: RenderPage): boolean {
  const own = (x: IRBlock, note = true): IRBlock => ({ ...x, children: undefined, ...(note ? {} : { footnoteText: undefined }) })
  // 각주는 참조가 있는 조각의 글 뒤에 붙는다. 글은 각주 없이 견주고, 각주를 붙여도 글이 그대로인지 따로 본다
  if (b.footnoteText && ![b, ...pieces].every(x => render([own(x)]).startsWith(render([own(x, false)])))) return false
  const pages = pieces.map((x, k) => render([...(k ? [] : neighbor(before, -1)), own(x, false), ...(k < pieces.length - 1 ? [] : neighbor(after, 0))]))
  const table = pieces[pieces.length - 1].table
  const header = table ? HEADER_COPIES.get(table) ?? 0 : 0
  const whole = render([...neighbor(before, -1), own(b, false), ...neighbor(after, 0)])
  // 줄로 나가는 블록의 첫 조각은 글자 그대로 앞부분이어야 한다: 들여쓰기가 달라지면 앞의 목록에 붙거나 떨어진다
  if ((!table || table.cols === 1) && !whole.startsWith(pages[0].trimEnd())) return false
  return samePages(whole, pages,
    header ? render([{ ...b, table: { ...table!, rows: header, cells: table!.cells.slice(0, header) } }]) : "")
}

/**
 * 쪽별 사영용 블록 — 쪽을 넘는 문단을 쪽 표지 자리에서 쪽마다 가른다. 첫 조각은 블록 그대로(제목·목록 표지), 뒤 조각은 그 쪽의 문단이다.
 * 각주는 참조가 있는 조각에 싣는다. 표 칸은 자리만 옮겨 달고 표를 가르는 것은 splitPageTables 가 한다.
 * 문서 블록·마크다운은 그대로 두고 새 배열만 낸다. 경고는 다 가른 것을 걷고, 앞 쪽에 둔 하위 항목을 더한다
 */
export function splitPagedBlocks(blocks: IRBlock[], warnings: ParseWarning[], render: RenderPage): { blocks: IRBlock[]; warnings: ParseWarning[] } {
  const placed = new Set<IRBlock>(), held = new Set<number>()
  // 쪽 번호 없는 블록은 앞 블록의 쪽에 실린다(blocksToPages). 가르면 앞 블록의 쪽이 바뀌니 먼저 적어 둔다
  let page = blocks.find(b => b.pageNumber !== undefined)?.pageNumber
  const numbered = blocks.map(b => {
    if (b.pageNumber === undefined && page !== undefined) return { ...b, pageNumber: page }
    page = b.pageNumber
    return b
  })
  const out = splitBlocks(numbered, placed, held, render)
  const left = warnings.filter(w => { const b = SPLIT_WARNINGS.get(w); return !b || !placed.has(b) })
  const known = new Set(left.filter(w => w.code === "PAGE_BOUNDARY_APPROXIMATE").map(w => w.page))
  return { blocks: out, warnings: [...left, ...[...held].filter(page => !known.has(page)).map(approximateWarning)] }
}

/**
 * 부모와 다른 쪽의 하위 목록 항목은 그 자리부터 꺼내 쪽마다 "이어진 목록" 하나로 묶는다(PDF splitPageBreakWraps 와 같은 꼴 — 그 모듈은
 * 줄바꿈 사전을 끌고 와 불러 쓰지 않는다): 다음 쪽 글이 부모가 있는 앞 쪽에 실렸다. 다만 그 쪽에서 더 얕은 항목이 바로 이어지면 둘의 수준이
 * 구분되지 않으니 앞 쪽에 그대로 두고 그 쪽을 held 에 적는다.
 * next: 이 목록 바로 뒤 더 얕은 항목의 쪽, limit: 이 쪽부터는 글을 가르지 않는다(뒤 항목을 앞 쪽에 두어 차례가 바뀐다)
 */
function splitBlocks(blocks: IRBlock[], placed: Set<IRBlock>, held: Set<number>, render: RenderPage, next?: number, limit = Infinity): IRBlock[] {
  const done: IRBlock[] = []
  for (const [i, b] of blocks.entries()) done.push(...splitBlock(b, i))
  return done

  function splitBlock(b: IRBlock, i: number): IRBlock[] {
    // 앞 블록도 갈렸으면 이 블록과 맞닿는 것은 그 마지막 조각이다
    const last = done[done.length - 1], before = last && placed.has(last) && last.table ? splitRowPagedTables([last]).at(-1) : last
    if (b.table) return [splitTable(b, placed, before, blocks[i + 1], render)]
    const after = blocks[i + 1]
    const nextPage = after ? (after.type === "list" ? after.pageNumber : undefined) : next
    const holds = nextPage !== undefined && b.pageNumber !== nextPage && !!b.children?.some(c => c.pageNumber === nextPage)
    const until = holds ? Math.min(limit, nextPage) : limit
    const pieces: IRBlock[] = []
    const cuts = pageCuts(b)
    if (cuts?.every(c => c.page < until)) {
      const note = noteOf(b)
      let from: PageCut = { at: 0, noteAt: 0, page: b.pageNumber ?? 0 }
      for (const cut of [...cuts, { at: b.text!.length, noteAt: note.length, page: 0 }]) {
        const text = b.text!.slice(from.at, cut.at).trim(), footnoteText = note.slice(from.noteAt, cut.noteAt).trim() || undefined
        pieces.push({ ...(pieces.length ? { type: "paragraph" } : b), text, pageNumber: from.page, ...(note ? { footnoteText } : {}) })
        from = cut
      }
      if (splitsCleanly(b, pieces, before, after, render)) placed.add(b)
      else pieces.length = 0
    }
    if (PAGE_CUTS.has(b) && !placed.has(b) && b.pageNumber !== undefined) held.add(b.pageNumber)
    const [first = b, ...tails] = pieces
    if (!first.children?.length) return [first, ...tails]
    let page = first.pageNumber
    const kids = splitBlocks(first.children, placed, held, render, nextPage, until).map(c => {
      if (holds && c.pageNumber === nextPage) { held.add(page!); return { ...c, pageNumber: page } }
      page = c.pageNumber ?? page
      return c
    })
    const out = first.pageNumber === undefined ? -1 : kids.findIndex(c => c.pageNumber !== undefined && c.pageNumber !== first.pageNumber)
    if (out < 0) return [kids.some((c, k) => c !== first.children![k]) ? { ...first, children: kids } : first, ...tails]
    const moved: IRBlock[] = []
    let run: IRBlock | undefined
    for (const c of kids.slice(out)) {
      // 하위 항목은 목록 표지가 있다(nestBulletItems). 없는 것은 아래 수준에서 이미 꺼낸 뒤 조각 문단·이어진 목록이라 그대로 낸다
      if (!c.listMarker) { moved.push(c); run = undefined; continue }
      if (!run || (c.pageNumber !== undefined && c.pageNumber !== run.pageNumber)) {
        run = { type: "list", listType: first.listType, text: first.text, pageNumber: c.pageNumber, children: [] }
        markContinuedList(run)
        moved.push(run)
      }
      run.children!.push(c)
    }
    return [{ ...first, children: kids.slice(0, out) }, ...tails, ...moved]
  }
}


/** 표 칸의 자리를 표를 가르는 쪽(splitPageTables)에 넘긴다. 가른 모양이 달라지면 쪽 표시가 없는 새 칸으로 바꿔 시작 쪽에 통째로 둔다 */
function splitTable(b: IRBlock, placed: Set<IRBlock>, before: IRBlock | undefined, after: IRBlock | undefined, render: RenderPage): IRBlock {
  const table = b.table!
  const cells = table.cells.flat().filter(cell => cell && PAGE_CUTS.has(cell))
  const cuts = cells.map(pageCuts)
  if (cuts.every(c => c !== undefined)) {
    cells.forEach((cell, i) => markCellSplits(cell, cuts[i]!))
    const parts = splitRowPagedTables([b])
    if (parts.length < 2 || splitsCleanly(b, parts, before, after, render)) { placed.add(b); return b }
  }
  return { ...b, table: { ...table, cells: table.cells.map(row => row.map(cell => cell && { ...cell })) } }
}
