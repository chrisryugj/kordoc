/** HWPX 구역 끝 미주가 놓이는 마지막 쪽(흐름 규칙은 hwp-end-notes.ts)과 문단에 단 각주 높이 */

import { endNoteStart, flowEndNotes, type EndNoteLine } from "../hwp-end-notes.js"
import { floatsBelow, notesIn } from "../render/page-stories.js"
import { columnAt, columnGeom } from "../render/para-model.js"
import { noteBottom } from "../render/reflow-tables.js"
import { childElements, linesegsOf, localName, numAttr } from "./page-dom.js"

const child = (e: Element | undefined, name: string): Element | undefined => e && childElements(e).find(c => localName(c) === name)

/** 문단에 단 각주마다 높이. 쪽에서 갈리는 떠 있는 표 칸의 각주는 어느 쪽 것인지 몰라 뺀다(render/section-prep.ts trimTrailingBlankPages 와 같다) */
export function footNoteHeights(p: Element): number[] {
  const cut = (el: Element): boolean => localName(el) === "tbl" && /^(CELL|TABLE)$/.test(el.getAttribute("pageBreak") ?? "") && child(el, "pos")?.getAttribute("treatAsChar") !== "1"
  return childElements(p).filter(r => localName(r) === "run").flatMap(r => childElements(r)).filter(el => !cut(el)).flatMap(el => notesIn(el, "footNote")).filter(n => child(n, "subList")).map(noteBottom)
}

/**
 * endPages: 최상위 문단마다 끝난 쪽. end: 본문이 끝난 쪽, 단마다 0 부터 저장된 구역이면 단, 다시 흘린 구역이면 바닥. 미주가 없으면 end.page.
 * tablePages: 위가 top 인 표가 넘기는 쪽 수
 */
export function endNotesPage(section: Element | null, tops: Element[], endPages: number[], end: { page: number; col?: number; y?: number }, body: number, bodyW: number, tablePages: (tbl: Element, top: number) => number): number {
  const notes: Element[] = []
  let colPr: Element | null = null, footed = false, last: Element | undefined
  tops.forEach((p, i) => {
    last = linesegsOf(p).at(-1) ?? last
    for (const run of childElements(p)) if (localName(run) === "run") for (const el of childElements(run)) {
      if (localName(el) === "ctrl") colPr = child(el, "colPr") ?? colPr
      notesIn(el, "endNote", notes)
      footed ||= endPages[i] === end.page && notesIn(el, "footNote").length > 0
    }
  })
  if (!notes.length || !last || body <= 0) return end.page
  const lines = notes.map(n => childElements(child(n, "subList") ?? n).filter(p => localName(p) === "p").flatMap(p => linesegsOf(p).map((s, i): EndNoteLine => ({
    v: numAttr(s, "vertpos"), h: numAttr(s, "horzpos"), vs: numAttr(s, "textheight") || numAttr(s, "vertsize"), sp: numAttr(s, "spacing"),
    floats: i ? undefined : floatsBelow(p).map(f => f.o.tag === "tbl" ? { ...f, split: (top: number) => tablePages(f.o.el, top + f.omT) } : f),
  }))))
  const g = columnGeom(colPr, bodyW), sp = child(child(section ?? undefined, "endNotePr"), "noteSpacing")
  const gap = (name: string, d: number): number => sp?.getAttribute(name) ? numAttr(sp, name) : d
  const start = endNoteStart({
    page: end.page, col: end.col ?? Math.min(g.n - 1, columnAt(g, numAttr(last, "horzpos"))), y: end.y ?? numAttr(last, "vertpos") + numAttr(last, "vertsize"),
  }, gap("aboveLine", 0) + gap("belowLine", 567), footed)
  return flowEndNotes(lines, start, g.n, body, gap("betweenNotes", 283))
}
