/** Page decorations are separate stories: their line positions never split body pages. */
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { masterStories, runningStories } from "../hwpx/running-stories.js"
import { buildPara, captionExtra, columnAt, columnGeom, columnLeft, columnWidth, elements, findFirst, isDeletedControl, lineSplitNotes, ln, num, type ParaObj } from "./para-model.js"
import { paraVertOffset } from "./object-anchor.js"
import { docColor } from "./head-styles.js"

export interface PageStory { sub: Element; page: number; x: number; y: number; width: number; layer?: -2 | 2; /** 머리말·꼬리말 영역 높이 */ area?: number; /** 줄을 뗀 사본의 첫 쪽: 그리기 전에 width 로 줄을 짠다 */ unlaid?: boolean }
/** numberOf: 구역 안 쪽(0부터) → 찍는 쪽 번호. 홀짝 머리말·꼬리말·바탕쪽을 그 번호로 고른다.
 *  carry: 앞 구역들에서 이어 온 머리말·꼬리말 정의 → 그 줄을 짠 본문 폭. 이 구역 것을 더해 다음 구역에 넘길 것으로 바꿔 둔다 */
export function pageStories(root: Element, masters: Element[], paraPages: Map<Element, number[]>, pageCount: number, pageBase: number,
  geom: { ML: number; MT: number; PH: number; BODY_W: number }, numberOf?: (page: number) => number, carry?: { decls: Map<Element, number> }): PageStory[] {
  const secPr = findFirst(root, "secPr")
  const pagePr = secPr && findChildByLocalName(secPr, "pagePr"), margin = pagePr && findChildByLocalName(pagePr, "margin")
  const printed = numberOf && ((n: number): number => numberOf(n - pageBase - 1))
  const laid = carry?.decls ?? new Map<Element, number>(), copies = new Map<Element, Element>()
  const running = runningStories(root, pageBase + 1, p => pageBase + (paraPages.get(p)?.[0] ?? 0) + 1, isDeletedControl, [...laid.keys()], printed)
  if (carry) carry.decls = new Map(running.carry().map(decl => [decl, laid.get(decl) ?? geom.BODY_W]))
  const mastersOnPage = masterStories(masters, pageBase + 1, pageBase + pageCount, printed)
  const out: PageStory[] = []
  for (let page = 0; page < pageCount; page++) {
    const n = pageBase + page + 1
    for (const master of running.hides("MasterPage", n) ? [] : mastersOnPage(n)) {
      const sub = findChildByLocalName(master, "subList")
      if (sub) out.push({ sub, page, x: geom.ML, y: geom.MT, width: geom.BODY_W, layer: num(master, "pageFront") ? 2 : -2 })
    }
    for (const kind of ["header", "footer"] as const) {
      const decl = running.active(kind, n)
      let sub = decl && findChildByLocalName(decl, "subList"), unlaid = false
      // 본문 폭이 1pt 넘게 다른 구역에서 이어 온 정의는 줄을 뗀 사본을 이 구역 폭으로 다시 짠다(rhwp issue9833 agri_vocational_education_report
      // 한컴 2020 PDF: 가로 구역 꼬리말의 가운데 정렬 도형이 뒤 세로 구역 쪽에서는 세로 본문 폭의 가운데다)
      if (sub && Math.abs((laid.get(decl!) ?? geom.BODY_W) - geom.BODY_W) > 100) {
        unlaid = !copies.has(sub)
        if (unlaid) copies.set(sub, unlaidCopy(sub))
        sub = copies.get(sub)!
      }
      if (sub) out.push({ sub, page, x: geom.ML, y: kind === "header" ? num(margin, "top", 5668) : geom.PH - num(margin, "bottom", 4252) - num(margin, "footer"), width: geom.BODY_W, area: num(margin, kind), ...(unlaid ? { unlaid } : {}) })
    }
  }
  return out
}

/** 저장된 줄을 뗀 사본. 오른쪽 탭의 저장 폭도 그 줄 폭으로 잰 값이라 함께 뗀다(안쪽 표 칸의 줄과 탭은 그대로) */
function unlaidCopy(sub: Element): Element {
  const copy = sub.cloneNode(true) as Element
  for (const p of elements(copy)) {
    const lsa = findChildByLocalName(p, "linesegarray")
    if (lsa) p.removeChild(lsa)
    for (const run of elements(p)) for (const t of elements(run)) for (const tab of elements(t)) if (ln(tab) === "tab" && tab.getAttribute("type") === "2") tab.removeAttribute("width")
  }
  return copy
}

/** 각주·미주 구분선 */
export interface NoteRule { page: number; x: number; y: number; length: number; type: string; widthMm: number; color: string }
/** noteLine 대로 구분선을 rules 에 넣는 함수. 길이 −1 은 기본 5cm(한컴 PDF 실측 14173), 단보다 긴 길이(미주 기본값 14692344)는 단 폭까지다
 *  (rhwp endnote-01 PDF: 본문 왼끝 56.6 ~ 오른끝 538.4). 색 none 은 흰 선이다(한컴 PDF 4문서) */
function noteRuler(line: Element | null, width: number, rules: NoteRule[]): (page: number, x: number, y: number) => void {
  const type = line?.getAttribute("type") ?? "SOLID", len = num(line, "length", -1), ink = line?.getAttribute("color")
  const look = { length: Math.min(len > 0 ? len : 14173, width), type, widthMm: Number.parseFloat(line?.getAttribute("width") ?? "0.12") || 0.12, color: ink === "none" ? "#FFFFFF" : docColor(ink, "#000000")! }
  return (page, x, y) => { if (type !== "NONE") rules.push({ page, x, y, ...look }) }
}

/** 글 없는 문단에 단 떠 있는 위아래 배치 개체(문단 기준). at: 문단 첫 줄에서 잰 위, h: 바깥 여백과 캡션을 더한 높이. 글 있는 문단의 개체는 줄 위에 있다 */
function floatsBelow(p: Element): Array<{ o: ParaObj; at: number; h: number; omT: number }> {
  const m = buildPara(p)
  if (!m.objs.length || m.objs.some(o => o.inline) || m.chars.some(c => c.ch !== "" && !c.nb && c.ch.trim() !== "")) return []
  return m.objs.flatMap(o => {
    const pos = findChildByLocalName(o.el, "pos"), om = findChildByLocalName(o.el, "outMargin"), omT = num(om, "top")
    if (o.el.getAttribute("textWrap") !== "TOP_AND_BOTTOM" || (pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") return []
    return [{ o, at: paraVertOffset(pos), h: omT + o.height + captionExtra(o.el) + num(om, "bottom"), omT }]
  })
}

/** vs: 줄 높이. h: 자리 높이, 떠 있는 개체(floatsBelow)가 달린 첫 줄이면 그 바닥까지다. 표로 끝나는 각주의 표 바닥이 본문 바닥이다(rhwp 1130000-201900011
 *  130쪽 한컴 PDF: 줄 바닥 1980, 표 바닥 6804 인 각주의 구분선이 본문 바닥에서 568 + 6804 위) */
interface NoteLine { p: Element; seg: Element; i: number; v: number; vs: number; h: number }
/** 각주 조각: 줄들과 그 조각의 위(온 각주는 0 = 하위 목록 맨 위, 넘어온 조각은 첫 줄 위). next: 다음 쪽 각주 자리로 이어진 조각.
 *  host: 각주보다 먼저 자리를 차지한 그 각주의 표(표 칸 각주면 그 표)가 쪽마다 놓인 바닥 */
interface NotePiece { ls: NoteLine[]; v0: number; next?: NotePiece; host?: HostPages; /** 다시 짜기가 줄 단위로 가르기로 한 각주(lineSplitNotes) */ cut?: boolean }

/** 줄 자리 [vertpos, horzpos] 가 앞 줄에서 되돌아갔거나 앞 줄과 같다(개체 옆에 나란한 조각은 뺀다): 다음 쪽이나 단에서 이어진 줄이다 */
export const carriedOver = (at: [number, number], prev: [number, number]): boolean => at[0] < prev[0] || (at[0] === prev[0] && at[1] <= prev[1])

/** 주석 줄을 쪽마다의 조각으로. 다음 쪽으로 이어진 줄은 그 쪽 각주 자리 맨 위를 0 으로 다시 세어 저장된다(한컴 PDF: rhwp
 *  1490000-201600081·1051000-201000050·labor_standards_report 등 9문서의 되돌아간 줄 32곳이 모두 다음 쪽 구분선 바로 아래, 그 쪽 각주 앞).
 *  줄 높이는 textheight 다. vertsize 에는 옛 높이가 남은 줄이 있다(저장본 212문서에서 둘이 다른 줄 1,863개의 다음 줄이 모두 textheight + 간격 아래) */
function notePiece(sub: Element, host?: HostPages): NotePiece {
  const first: NotePiece = { ls: [], v0: 0, host, cut: lineSplitNotes.has(sub) }
  let cur = first, prev: [number, number] = [Number.NEGATIVE_INFINITY, 0]
  for (const q of elements(sub)) if (ln(q) === "p") {
    const lsa = findChildByLocalName(q, "linesegarray")
    ;(lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []).forEach((seg, i) => {
      const at: [number, number] = [num(seg, "vertpos"), num(seg, "horzpos")]
      if (carriedOver(at, prev)) cur = cur.next = { ls: [], v0: 0, host }
      const vs = num(seg, "textheight", num(seg, "vertsize"))
      cur.ls.push({ p: q, seg, i, v: at[0], vs, h: i ? vs : floatsBelow(q).reduce((a, f) => Math.max(a, f.at + f.h), vs) })
      prev = at
    })
  }
  return first
}
const heightOf = (pc: NotePiece): number => pc.ls.reduce((a, l) => Math.max(a, l.v + l.h), 0) - pc.v0

/** 글을 위아래로 미는 표 */
const pushesText = (el: Element): boolean => ln(el) === "tbl" && el.getAttribute("textWrap") === "TOP_AND_BOTTOM"

/** 다 그려 봐야 각주 자리가 정해지는 본문 개체: 표 칸·글상자 안에 각주를 단 가장 바깥 개체 → 문서 차례의 각주. 같은 문단에서 뒤에 이어 각주를 바로 단
 *  표도 넣는다(그 각주도 표 조각 아래에 놓인다) */
export function hostedNotes(root: Element): Map<Element, Element[]> {
  const out = new Map<Element, Element[]>()
  if (!root.getElementsByTagName("hp:footNote").length) return out
  for (const p of elements(root)) if (ln(p) === "p") {
    let table: Element | undefined
    for (const run of elements(p)) if (ln(run) === "run") for (const el of elements(run)) {
      if (ln(el) === "ctrl") { if (table && !out.has(table) && findChildByLocalName(el, "footNote")) out.set(table, []); continue }
      const notes = notesIn(el, "footNote")
      if (notes.length) out.set(el, notes)
      if (pushesText(el)) table = el
    }
  }
  return out
}
/** run 의 자식 하나(주석 컨트롤이나 표·글상자)에 단 주석, 문서 차례. 지운 것과 다른 주석 안에 든 것은 뺀다 */
function notesIn(el: Element, kind: "footNote" | "endNote", out: Element[] = [], depth = 0): Element[] {
  if (ln(el) !== "ctrl") { if (depth < 65) for (const ch of elements(el)) notesIn(ch, kind, out, depth + 1); return out }
  const note = findChildByLocalName(el, kind)
  if (note && !isDeletedControl(note)) out.push(note)
  return out
}

/** 본문 개체를 그린 쪽(구역 안 0부터, 시작 쪽이 먼저) → 그 쪽 몫의 바닥(용지 위 기준) */
export type HostPages = Map<number, number>

/** 쪽 아래 각주의 자리. moves: 줄 단위로 쪽에 나눈 각주(paras) 줄의 쪽 본문 vertpos. 그리기 직전에 적는다 */
export interface FootNotes { stories: PageStory[]; rules: NoteRule[]; paras: Array<{ p: Element; pages: number[] }>; moves: Array<[Element, number]>; pageCount: number }

/**
 * 쪽 아래 각주 — 쪽마다 그 쪽에 놓인 문단의 각주를 모아 본문 바닥에서 각주 영역만큼 위에 놓는다(reflow 의 쪽 바닥 계산과 같은 모양):
 * 영역 = 구분선 위 간격(aboveLine) + 구분선 아래 간격(belowLine) + 각주 높이 합 + 각주 사이 간격(betweenNotes) × (개수 − 1).
 * 구분선은 왼쪽 여백에서 길이만큼(length −1 = 기본 5cm, 한컴 PDF 실측 14173). 각주 높이는 하위 목록 lineseg 와 떠 있는 표의 바닥.
 * 영역이 그 쪽 본문 글 아래 남은 자리보다 크면 드는 각주까지 그 쪽에 두고 나머지는 다음 쪽 각주 자리로 넘긴다(쪽보다 긴 각주는 줄
 * 단위로 가른다, noteLinesByPage: paras·pageCount). 종전엔 영역을 본문 바닥에서 위로만 잡아 구분선이 위 여백·용지 밖으로 나가고 각주가 본문 글에 겹쳤다
 *
 * hosted: 표 칸·글상자 안 각주(hostedNotes)와 그 개체를 그린 쪽. 각주 쪽은 참조 글자의 쪽이 아니라 바깥 개체로 정한다. 개체가 시작한 쪽부터
 * 그 쪽 몫 아래 남은 자리에 차례로 놓고, 안 들면 다음 쪽이다. 그래서 쪽 바닥까지 채우며 칸 안에서도 갈리는 표(CELL)는 표가 끝나는 쪽
 * (rhwp issue1937 35~41쪽 참조 18)~39) → 42·43쪽), 행 단위로 갈려 쪽 바닥이 남는 표(TABLE)는 표가 시작하는 쪽이 된다
 * (1480000-201900510 197쪽 참조 → 196쪽). 한컴 PDF 짝 35문서에서 글을 찾은 표 칸·글상자 각주 263개가 이대로다. 없으면 본문 각주만 놓는다
 */
export function footNoteStories(root: Element, paraPages: Map<Element, number[]>, geom: { ML: number; MT: number; BODY_W: number; BODY_H: number }, hosted?: { notes: Map<Element, Element[]>; at: Map<Element, HostPages> }): FootNotes {
  const pr = findFirst(root, "footNotePr")
  const sp = pr ? findChildByLocalName(pr, "noteSpacing") : null, line = pr ? findChildByLocalName(pr, "noteLine") : null
  const above = num(sp, "aboveLine", 850), below = num(sp, "belowLine", 567), between = num(sp, "betweenNotes", 283)
  const byPage = new Map<number, Array<{ sub: Element; h: number; pc: NotePiece }>>()
  const add = (fn: Element, page: number, host?: HostPages): void => {
    const sub = findChildByLocalName(fn, "subList")
    if (!sub) return
    const list = byPage.get(page) ?? [], pc = notePiece(sub, host)
    list.push({ sub, h: heightOf(pc), pc })
    byPage.set(page, list)
  }
  for (const p of elements(root)) if (ln(p) === "p") {
    const pages = paraPages.get(p) ?? []
    // 각주는 참조 글자가 든 줄의 쪽 — 쪽에 걸친 문단의 뒤 줄 각주는 다음 쪽(한컴 PDF: 쪽 바닥을 넘어 다음 쪽 첫 줄에 든 참조의 각주가 그 쪽 아래)
    const m = pages.length > 1 ? buildPara(p) : null
    let table: HostPages | undefined
    for (const run of elements(p)) if (ln(run) === "run") for (const ctrl of elements(run)) {
      const at = hosted?.at.get(ctrl), start = at?.keys().next().value
      if (pushesText(ctrl)) table = at
      if (start !== undefined) for (const fn of hosted!.notes.get(ctrl) ?? []) add(fn, start, pushesText(ctrl) ? at : undefined)
      const fn = ln(ctrl) === "ctrl" ? findChildByLocalName(ctrl, "footNote") : null
      if (!fn || isDeletedControl(fn)) continue
      let page = pages[0] ?? 0
      if (m) { const at = m.chars.findIndex(c => c.note === fn); if (at >= 0) { let k = 0; m.segs.forEach((sg, i) => { if (sg.textpos <= at) k = i }); page = pages[k] ?? page } }
      add(fn, page, table)
    }
  }
  const stories: PageStory[] = [], rules: NoteRule[] = [], rule = noteRuler(line, geom.BODY_W, rules)
  const areaOf = (hs: number[]): number => above + below + hs.reduce((a, h) => a + h, 0) + between * (hs.length - 1)
  const bottoms = byPage.size ? bodyBottoms(root, paraPages, geom.BODY_H) : new Map<number, number>()
  // 표 칸 각주는 그 쪽 표 조각 아래에 놓인다(표 문단의 줄은 표 아래나 다음 쪽에 저장된다). 그 쪽 아래에 이어 나오는 다른 표는 각주 뒤에 놓인 것이라
  // 보지 않는다(간장 기증자 보고서 PDF 12쪽: 첫 표의 각주 7)이 둘째 표가 채운 쪽 아래)
  const bottomOf = (page: number, pc: NotePiece): number => Math.max(bottoms.get(page) ?? 0, Math.min(geom.BODY_H, (pc.host?.get(page) ?? 0) - geom.MT))
  if ([...byPage].some(([page, notes]) => { const area = areaOf(notes.map(n => n.h)); return notes.some(n => n.pc.next || area > geom.BODY_H - bottomOf(page, n.pc)) })) {
    return { stories, rules, ...noteLinesByPage(byPage, bottomOf, geom.BODY_H, { above, below, between }, (page, y) => rule(page, geom.ML, geom.MT + y)) }
  }
  let pageCount = 0
  for (const [page, notes] of byPage) {
    const top = geom.MT + geom.BODY_H - areaOf(notes.map(n => n.h))
    rule(page, geom.ML, top + above)
    let y = top + above + below
    for (const n of notes) { stories.push({ sub: n.sub, page, x: geom.ML, y, width: geom.BODY_W }); y += n.h + between }
    pageCount = Math.max(pageCount, page + 1)
  }
  return { stories, rules, paras: [], moves: [], pageCount }
}

/** 쪽마다 본문 글 바닥(줄 vertpos + vertsize 의 최대, 본문 높이까지). 글도 개체도 없는 빈 문단은 세지 않는다. 한컴은 쪽 바닥의 빈 줄을
 *  각주 영역에 겹쳐 저장한다(한컴 PDF: 바닥 빈 줄 70512 + 1400 이 각주 영역 2620 에 걸친 쪽의 각주가 그 쪽 맨 아래) */
function bodyBottoms(root: Element, paraPages: Map<Element, number[]>, bodyH: number): Map<number, number> {
  const out = new Map<number, number>()
  for (const p of elements(root)) if (ln(p) === "p") {
    const m = buildPara(p)
    if (!m.objs.length && !m.chars.some(c => c.ch.trim() !== "")) continue
    const pages = paraPages.get(p) ?? []
    const lsa = findChildByLocalName(p, "linesegarray")
    const segs = lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []
    segs.forEach((sg, k) => {
      const page = pages[k] ?? pages[0] ?? 0
      out.set(page, Math.max(out.get(page) ?? 0, Math.min(bodyH, num(sg, "vertpos") + num(sg, "vertsize"))))
    })
  }
  return out
}

/**
 * 남은 자리보다 긴 각주가 있는 구역의 각주를 쪽에 나눠 놓는다. 쪽마다 앞 쪽에서 넘어온 각주 + 그 쪽 각주를 차례로, 본문 글 아래 남은
 * 자리에 드는 각주까지 그 쪽에 두고 그 뒤 각주는 다음 쪽 각주 자리로 넘긴다(넘어간 각주가 그 쪽 각주보다 먼저). 안 드는 각주는 통째로
 * 넘기고, 빈 쪽 각주 자리에도 안 드는(쪽보다 긴) 각주만 줄 단위로 갈라 남은 자리를 채운다(한컴 PDF: 쪽 끝 줄이 참조한 한 줄 각주 둘과
 * 표가 든 각주가 통째로 다음 쪽 각주 자리, 앞 각주는 제자리). 다만 다음 쪽 각주 자리에도 안 들고 모자란 만큼이 구분선 위 간격 안이면 그 쪽에
 * 둔다. PDF 짝 17문서에서 통째로 넘어간 각주 33개는 모두 다음 쪽에 자리가 있었고, 자리가 없는 셋(rhwp research-613 15·21쪽,
 * labor_standards_report 5쪽)은 제 쪽 맨 아래다. 넘기면 뒤 쪽 각주까지 차례로 밀렸다. 그 쪽에 놓는 각주는 본문 바닥에서 위로(영역만큼) 놓는다.
 * 각주 줄의 쪽 본문 vertpos 를 moves 로, 줄마다 쪽을 pages 로 돌려준다
 */
function noteLinesByPage(
  byPage: Map<number, Array<{ pc: NotePiece }>>, bottomOf: (page: number, pc: NotePiece) => number, bodyH: number,
  sp: { above: number; below: number; between: number }, rule: (page: number, y: number) => void,
): Pick<FootNotes, "paras" | "moves" | "pageCount"> {
  const pagesOf = new Map<Element, number[]>(), moves: FootNotes["moves"] = []
  const order = [...byPage.keys()].sort((a, b) => a - b)
  /** 빈 쪽의 각주 자리(구분선 위·아래 간격을 뺀 높이) */
  const blank = bodyH - sp.above - sp.below
  let carry: NotePiece[] = [], k = 0, page = order[0] ?? 0, last = 0
  while (k < order.length || carry.length) {
    if (!carry.length) page = order[k]
    const pieces = [...carry, ...(order[k] === page ? byPage.get(order[k++])!.map(n => n.pc) : [])].filter(pc => pc.ls.length)
    carry = []
    // 이 쪽에 둘 조각: 남은 자리(구분선 위·아래 간격 뒤)에 드는 각주까지. 안 드는 각주는 빈 쪽 각주 자리에 들면 통째로 넘기고,
    // 쪽보다 길면 드는 줄까지 이 쪽에 둔다. 글 없는 쪽에서 첫 줄도 안 들면 그 줄은 놓는다(쪽을 늘려도 끝나게)
    const take: NotePiece[] = []
    let used = 0
    for (const pc of pieces) {
      if (carry.length) { carry.push(pc); continue }
      const room = blank - bottomOf(page, pc), gap = take.length ? sp.between : 0
      let h = heightOf(pc)
      // 쪽이 차서 넘어간 줄이면 남은 자리가 다음 줄 두 줄보다 작다(쪽 흐름이 PDF 와 같은 26곳에서 가장 큰 남은 자리 1565, 다음 줄 1100). 더
      // 넉넉하면 줄마다 0 으로 적은 캐시라 앞 줄 아래에 이어 놓는다
      while (pc.next && room - used - gap - h >= 2 * pc.next.ls[0].vs) {
        const end = pc.ls[pc.ls.length - 1], d = end.v + (end.h > end.vs ? end.h : end.vs + num(end.seg, "spacing")) - pc.next.ls[0].v
        for (const l of pc.next.ls) { l.v += d; pc.ls.push(l); h = Math.max(h, l.v + l.h - pc.v0) }
        pc.next = pc.next.next
      }
      let j = pc.ls.length
      const over = used + gap + h - room
      if (over <= 0 || (over <= sp.above && h > blank - bottomOf(page + 1, pc))) { take.push(pc); used += gap + h }
      else {
        // 다시 짜기가 참조 줄을 이 쪽에 두고 가르기로 한 각주는 빈 쪽에 다 들어도 드는 줄까지 이 쪽에 둔다(rhwp issue9014 footnote-30-lines 한컴 2020 PDF:
        // 30줄 각주의 15줄이 참조 줄 아래, 나머지 15줄이 다음 쪽)
        if (h <= blank && !pc.cut) { carry.push(pc); continue }
        j = 0
        while (j < pc.ls.length && used + gap + pc.ls[j].v + pc.ls[j].h - pc.v0 <= room) j++
        if (j === 0 && !take.length && room === blank) j = 1
        if (j > 0) { take.push({ ls: pc.ls.slice(0, j), v0: pc.v0 }); used += gap + heightOf({ ls: pc.ls.slice(0, j), v0: pc.v0 }) }
      }
      if (j < pc.ls.length) carry.push({ ls: pc.ls.slice(j), v0: pc.ls[j].v, next: pc.next, host: pc.host, cut: pc.cut })
      else if (pc.next) carry.push(pc.next)
    }
    if (take.length) {
      const top = Math.max(0, blank - used)
      let y = top + sp.above + sp.below
      for (const pc of take) {
        for (const l of pc.ls) {
          moves.push([l.seg, y + l.v - pc.v0])
          const pages = pagesOf.get(l.p) ?? []
          pages[l.i] = page
          pagesOf.set(l.p, pages)
        }
        y += heightOf(pc) + sp.between
      }
      rule(page, top + sp.above)
      last = page
    }
    page++
  }
  return { paras: [...pagesOf].map(([p, pages]) => ({ p, pages })), moves, pageCount: last + 1 }
}

/** 구역 끝 미주의 자리. start: 미주가 시작한 단(본문 왼쪽에서)과 구분선 위·아래 간격. floats: 단 바닥에 안 들어 다음 단 맨 위로 옮긴 개체.
 *  cols: 미주가 흐르는 단(1단이면 없음) */
export interface EndNotes {
  paras: Array<{ p: Element; pages: number[] }>; rules: NoteRule[]; pageCount: number; start: { page: number; x: number; gap: number }
  floats: Map<Element, { page: number; dx: number; y: number }>; cols?: { n: number; w: number; gap: number; xs?: number[] }
}

/**
 * 미주 — 구역 본문 끝(마지막 줄 바닥) 뒤에 차례로 흘린다. 구분선은 본문 끝 + aboveLine, 미주는 구분선 + belowLine 부터, 미주 사이는 betweenNotes.
 * 단(colPr)을 채우면 다음 단, 마지막 단이면 다음 쪽 맨 위로 줄 단위로 넘어간다. 미주 하위 목록 lineseg 는 미주마다 0 부터인 지역 좌표라
 * 여기서 쪽 로컬 vertpos 와 단 오프셋을 더한 horzpos 로 다시 쓴다(한컴 PDF: 2단 시험지 미주 구분선 = 본문 끝 줄 바닥, 첫 미주 = 그 아래 576)
 */
export function endNoteLayout(root: Element, paraPages: Map<Element, number[]>, geom: { ML: number; MT: number; BODY_W: number; BODY_H: number }): EndNotes | null {
  if (!root.getElementsByTagName("hp:endNote").length) return null
  const notes: Element[] = []
  let last: { seg: Element; page: number } | null = null
  /** 구역 끝에 걸린 단 정의 — 미주는 구역 끝의 단으로 흐른다(한컴 PDF: 1단으로 시작해 2단으로 바뀐 구역의 미주가 두 단) */
  let endColPr: Element | null = null
  /** 각주를 단 마지막 쪽 */
  let footPage = -1
  for (const p of elements(root)) if (ln(p) === "p") {
    const lsa = findChildByLocalName(p, "linesegarray"), segs = lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []
    const pages = paraPages.get(p) ?? []
    if (segs.length) last = { seg: segs[segs.length - 1], page: pages[segs.length - 1] ?? pages[0] ?? 0 }
    for (const run of elements(p)) if (ln(run) === "run") for (const el of elements(run)) {
      if (ln(el) === "ctrl") endColPr = findChildByLocalName(el, "colPr") ?? endColPr
      for (const en of notesIn(el, "endNote")) {
        const sub = findChildByLocalName(en, "subList")
        if (sub) notes.push(sub)
      }
      if (notesIn(el, "footNote").length) footPage = Math.max(footPage, pages[pages.length - 1] ?? 0)
    }
  }
  if (!notes.length || !last) return null
  const pr = findFirst(root, "endNotePr")
  const sp = pr ? findChildByLocalName(pr, "noteSpacing") : null, line = pr ? findChildByLocalName(pr, "noteLine") : null
  const above = num(sp, "aboveLine", 0), below = num(sp, "belowLine", 567), between = num(sp, "betweenNotes", 283)
  const colPr = endColPr ?? findFirst(root, "colPr"), colG = columnGeom(colPr, geom.BODY_W), { n: nCol, w: colW, gap } = colG
  let page = last.page
  let col = nCol > 1 ? Math.min(nCol - 1, colG.xs ? columnAt(colG, num(last.seg, "horzpos")) : Math.max(0, Math.round(num(last.seg, "horzpos") / (colW + gap)))) : 0
  let y = num(last.seg, "vertpos") + num(last.seg, "vertsize") + above
  // 본문이 끝난 쪽에 각주가 있으면 미주는 다음 쪽 맨 위부터이고 구분선이 없다(한컴 2020 PDF: rhwp table-cell-notes hwp·hwpx, 본문이 쪽 위 1/5 에서 끝나는데
  // 미주 둘은 둘째 쪽 첫 줄. 각주가 없는 textbox-notes 는 본문 바로 아래)
  const apart = footPage === page
  if (apart) { page++; col = 0; y = 0 }
  const start = { page, x: columnLeft(colG, col), gap: apart ? 0 : above + below }
  const rules: NoteRule[] = []
  if (!apart) { noteRuler(line, columnWidth(colG, col), rules)(page, geom.ML + columnLeft(colG, col), geom.MT + y); y += below }
  const floats: EndNotes["floats"] = new Map()
  /** 다음 단 맨 위로 옮긴 개체 높이: 다음 단 첫 줄은 그 아래에 놓인다 */
  let carry = 0, far = page
  const next = (): void => { if (++col >= nCol) { col = 0; page++ } y = carry; carry = 0 }
  /** 문단(첫 줄 v)에 단 떠 있는 개체(floatsBelow)가 단 바닥에 안 들면 다음 단 맨 위로 옮긴다. 이 단의 뒤 줄은 개체에 밀리지 않는다
   *  (한컴 2024 PDF 시험지 해설: 줄 70860 의 그림 11694 가 오른쪽 단 맨 위, 다음 미주는 그 아래 117pt). 표는 그릴 때 행으로 갈라 다음 단에 넘긴다 */
  const moveFloats = (p: Element, v: number): void => {
    for (const { o, at, h, omT } of floatsBelow(p)) {
      if (o.tag === "tbl" || v + at + h <= geom.BODY_H || h > geom.BODY_H) continue
      const right = col + 1 < nCol
      far = right ? page : page + 1
      floats.set(o.el, { page: far, dx: colG.xs ? columnLeft(colG, right ? col + 1 : 0) - columnLeft(colG, col) : (right ? 1 : -col) * (colW + gap), y: geom.MT + carry + omT })
      carry += h
    }
  }
  const out: EndNotes["paras"] = []
  notes.forEach((sub, ni) => {
    if (ni > 0) y += between
    // 미주 줄 vertpos 는 미주 첫 줄이 0 이고, 단을 넘긴 줄부터는 다음 단 맨 위가 0 이다. 되돌아간 줄도 앞 줄(+간격) 뒤에 놓아 보고 단 바닥을 넘으면
    // 다음 단으로 보낸다. 저장본 31문서의 되돌아간 줄 가운데 610곳이 그렇게 놓여 저장 자리와 같고(한컴 2024 PDF 시험지 해설 14짝은 줄의 99.3% 이상이 세로
    // 4pt 안), 남은 것은 다시 조판하지 않아 자리가 낡은 줄이라 저장 자리 0 을 새 단으로 읽으면 앞 미주에 겹치거나 단이 비었다
    let end = y
    const pagesOf = new Map<Element, number[]>()
    for (const q of elements(sub)) if (ln(q) === "p") { pagesOf.set(q, []); out.push({ p: q, pages: pagesOf.get(q)! }) }
    const first = notePiece(sub)
    for (let pc: NotePiece | undefined = first; pc; pc = pc.next) if (pc.ls.length) {
      const top = pc.ls[0].v
      let base = end - top
      // 되돌아간 자리가 0 이 아니면 단에서 갈린 표의 나머지 행이 그 단 맨 위에 있다(저장 자리 3155 = 283 + 남은 두 행 1182 + 1407 + 283. 앞 단에는 1511 이 남았다)
      if (pc !== first && top > 0 && geom.BODY_H - end < 2 * pc.ls[0].vs) { next(); base = 0 }
      for (const l of pc.ls) {
        let v = base + l.v
        if (v + l.vs > geom.BODY_H && v > 0) { next(); base += y - v; v = y }
        l.seg.setAttribute("vertpos", String(v))
        l.seg.setAttribute("horzpos", String(num(l.seg, "horzpos") + columnLeft(colG, col)))
        pagesOf.get(l.p)!.push(page)
        y = v + l.vs
        end = y + num(l.seg, "spacing")
        if (l.i === 0) moveFloats(l.p, v)
      }
    }
  })
  return { paras: out, rules, pageCount: Math.max(page, far) + 1, start, floats, cols: nCol > 1 ? colG : undefined }
}

