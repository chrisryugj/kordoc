/** Page decorations are separate stories: their line positions never split body pages. */
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { buildPara, elements, findFirst, isDeletedControl, ln, num } from "./para-model.js"
import { docColor } from "./head-styles.js"

/**
 * 구역 본문의 컨트롤과 그 쪽. 표 칸·글상자 안 문단의 컨트롤도 낸다(쪽은 그 표가 달린 최상위 문단의 첫 줄): 보도자료는 첫 머리 표 칸에
 * 쪽 번호 위치가 든 문서가 많아 최상위 문단만 보면 모든 쪽에 번호가 없었다. 머리말·각주 같은 컨트롤과 구역 정의(secPr 에 든 꼬리말) 안은 따로 된 이야기라
 * 들어가지 않는다
 */
export function bodyControls(root: Element, paraPages: Map<Element, number[]>): Array<{ ctrl: Element; run: Element | null; page: number }> {
  const out: Array<{ ctrl: Element; run: Element | null; page: number }> = []
  const walk = (el: Element, run: Element | null, page: number): void => {
    for (const c of elements(el)) {
      const tag = ln(c)
      if (tag === "ctrl") out.push({ ctrl: c, run, page })
      else if (tag !== "t" && tag !== "linesegarray" && tag !== "secPr" && !isDeletedControl(c)) walk(c, tag === "run" ? c : run, page)
    }
  }
  for (const p of elements(root)) if (ln(p) === "p") walk(p, null, paraPages.get(p)?.[0] ?? 0)
  return out
}

export interface PageStory { sub: Element; page: number; x: number; y: number; width: number; layer?: -2 | 2 }
export function pageStories(root: Element, masters: Element[], paraPages: Map<Element, number[]>, pageCount: number, pageBase: number,
  geom: { ML: number; MT: number; PH: number; BODY_W: number }): PageStory[] {
  const secPr = findFirst(root, "secPr"), visibility = secPr && findChildByLocalName(secPr, "visibility")
  const pagePr = secPr && findChildByLocalName(secPr, "pagePr"), margin = pagePr && findChildByLocalName(pagePr, "margin")
  const declarations: Array<{ el: Element; page: number; kind: string }> = []
  const hidden = new Map<number, Set<string>>()
  for (const { ctrl, page } of bodyControls(root, paraPages)) for (const el of elements(ctrl)) {
    if (isDeletedControl(el)) continue
    const kind = ln(el)
    if (kind === "header" || kind === "footer") declarations.push({ el, page, kind })
    else if (kind === "pageHiding") {
      const kinds = hidden.get(page) ?? new Set<string>()
      for (const name of ["Header", "Footer", "MasterPage"]) if (num(el, `hide${name}`)) kinds.add(name)
      hidden.set(page, kinds)
    }
  }
  const parity = (type: string, n: number): boolean => type === "BOTH" || (type === "ODD" && n % 2 === 1) || (type === "EVEN" && n % 2 === 0)
  const out: PageStory[] = []
  for (let page = 0; page < pageCount; page++) {
    const n = pageBase + page + 1
    const hides = (name: string): boolean => hidden.get(page)?.has(name) === true || (page === 0 && num(visibility, `hideFirst${name}`) !== 0)
    if (!hides("MasterPage")) {
      // ODD/EVEN replace BOTH on their pages; they are not an overlay.
      const matching = masters.filter(m => m.getAttribute("type") === (n % 2 ? "ODD" : "EVEN"))
      const both = masters.filter(m => (m.getAttribute("type") || "BOTH") === "BOTH")
      const normal = (matching.length ? matching : both).slice(-1)
      const specific = masters.filter(m => m.getAttribute("type") === "LAST_PAGE" ? page === pageCount - 1 : m.getAttribute("type") === "OPTIONAL_PAGE" && num(m, "pageNumber") === page + 1)
      const special = specific.slice(-1)
      const selected = special.length && !num(special[0], "pageDuplicate") ? special : [...normal, ...special]
      for (const master of selected) {
        const sub = findChildByLocalName(master, "subList")
        if (sub) out.push({ sub, page, x: geom.ML, y: geom.MT, width: geom.BODY_W, layer: num(master, "pageFront") ? 2 : -2 })
      }
    }
    for (const kind of ["header", "footer"]) {
      if (hides(kind === "header" ? "Header" : "Footer")) continue
      const eligible = declarations.filter(d => d.kind === kind && d.page <= page && parity(d.el.getAttribute("applyPageType") || "BOTH", n))
      const decl = eligible[eligible.length - 1]
      const sub = decl && findChildByLocalName(decl.el, "subList")
      if (sub) out.push({ sub, page, x: geom.ML, y: kind === "header" ? num(margin, "top", 5668) : geom.PH - num(margin, "bottom", 4252) - num(margin, "footer"), width: geom.BODY_W })
    }
  }
  return out
}

/** 각주 구분선 — 쪽 아래 각주 영역 맨 위 */
export interface NoteRule { page: number; x: number; y: number; length: number; widthMm: number; color: string }

/**
 * 쪽 아래 각주 — 쪽마다 그 쪽에 놓인 문단의 각주를 모아 본문 바닥에서 각주 영역만큼 위에 놓는다(reflow 의 쪽 바닥 계산과 같은 모양):
 * 영역 = 구분선 위 간격(aboveLine) + 구분선 아래 간격(belowLine) + 각주 높이 합 + 각주 사이 간격(betweenNotes) × (개수 − 1).
 * 구분선은 왼쪽 여백에서 길이만큼(length −1 = 기본 5cm, 한컴 PDF 실측 14173). 각주 높이는 하위 목록 lineseg 바닥.
 * 영역이 그 쪽 본문 글 아래 남은 자리보다 크면 드는 각주까지 그 쪽에 두고 나머지는 다음 쪽 각주 자리로 넘긴다(쪽보다 긴 각주는 줄
 * 단위로 가른다, noteLinesByPage: paras·pageCount). 종전엔 영역을 본문 바닥에서 위로만 잡아 구분선이 위 여백·용지 밖으로 나가고 각주가 본문 글에 겹쳤다
 */
export function footNoteStories(root: Element, paraPages: Map<Element, number[]>, geom: { ML: number; MT: number; BODY_W: number; BODY_H: number }): { stories: PageStory[]; rules: NoteRule[]; paras: Array<{ p: Element; pages: number[] }>; pageCount: number } {
  const pr = findFirst(root, "footNotePr")
  const sp = pr ? findChildByLocalName(pr, "noteSpacing") : null, line = pr ? findChildByLocalName(pr, "noteLine") : null
  const above = num(sp, "aboveLine", 850), below = num(sp, "belowLine", 567), between = num(sp, "betweenNotes", 283)
  const byPage = new Map<number, Array<{ sub: Element; h: number }>>()
  for (const p of elements(root)) if (ln(p) === "p") {
    const pages = paraPages.get(p) ?? []
    // 각주는 참조 글자가 든 줄의 쪽 — 쪽에 걸친 문단의 뒤 줄 각주는 다음 쪽(한컴 PDF: 쪽 바닥을 넘어 다음 쪽 첫 줄에 든 참조의 각주가 그 쪽 아래)
    const m = pages.length > 1 ? buildPara(p) : null
    for (const run of elements(p)) if (ln(run) === "run") for (const ctrl of elements(run)) if (ln(ctrl) === "ctrl") {
      const fn = findChildByLocalName(ctrl, "footNote")
      const sub = fn && !isDeletedControl(fn) ? findChildByLocalName(fn, "subList") : null
      if (!sub) continue
      let page = pages[0] ?? 0
      if (m) { const at = m.chars.findIndex(c => c.note === fn); if (at >= 0) { let k = 0; m.segs.forEach((sg, i) => { if (sg.textpos <= at) k = i }); page = pages[k] ?? page } }
      let h = 0
      for (const q of elements(sub)) if (ln(q) === "p") {
        const lsa = findChildByLocalName(q, "linesegarray")
        for (const seg of lsa ? elements(lsa) : []) if (ln(seg) === "lineseg") h = Math.max(h, num(seg, "vertpos") + num(seg, "vertsize"))
      }
      const list = byPage.get(page) ?? []
      list.push({ sub, h })
      byPage.set(page, list)
    }
  }
  const stories: PageStory[] = [], rules: NoteRule[] = []
  const lenAttr = num(line, "length", -1), widthMm = Number.parseFloat(line?.getAttribute("width") ?? "0.12") || 0.12
  const lineType = line?.getAttribute("type") ?? "SOLID"
  const rule = (page: number, y: number): void => {
    if (lineType !== "NONE") rules.push({ page, x: geom.ML, y, length: lenAttr > 0 ? lenAttr : 14173, widthMm, color: docColor(line?.getAttribute("color"), "#000000")! })
  }
  const areaOf = (hs: number[]): number => above + below + hs.reduce((a, h) => a + h, 0) + between * (hs.length - 1)
  const bottoms = byPage.size ? bodyBottoms(root, paraPages, geom.BODY_H) : new Map<number, number>()
  if ([...byPage].some(([page, notes]) => areaOf(notes.map(n => n.h)) > geom.BODY_H - (bottoms.get(page) ?? 0))) {
    return { stories, rules, ...noteLinesByPage(byPage, bottoms, geom.BODY_H, { above, below, between }, (page, y) => rule(page, geom.MT + y)) }
  }
  let pageCount = 0
  for (const [page, notes] of byPage) {
    const top = geom.MT + geom.BODY_H - areaOf(notes.map(n => n.h))
    rule(page, top + above)
    let y = top + above + below
    for (const n of notes) { stories.push({ sub: n.sub, page, x: geom.ML, y, width: geom.BODY_W }); y += n.h + between }
    pageCount = Math.max(pageCount, page + 1)
  }
  return { stories, rules, paras: [], pageCount }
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
 * 표가 든 각주가 통째로 다음 쪽 각주 자리, 앞 각주는 제자리). 그 쪽에 놓는 각주는 종전처럼 본문 바닥에서 위로(영역만큼) 놓는다.
 * 각주 줄 vertpos 는 쪽 본문 좌표로 다시 적고, 줄마다 쪽을 pages 로 돌려준다
 */
function noteLinesByPage(
  byPage: Map<number, Array<{ sub: Element; h: number }>>, bottoms: Map<number, number>, bodyH: number,
  sp: { above: number; below: number; between: number }, rule: (page: number, y: number) => void,
): { paras: Array<{ p: Element; pages: number[] }>; pageCount: number } {
  interface NoteLine { p: Element; seg: Element; i: number; v: number; vs: number }
  const linesOf = (sub: Element): NoteLine[] => {
    const out: NoteLine[] = []
    for (const q of elements(sub)) if (ln(q) === "p") {
      const lsa = findChildByLocalName(q, "linesegarray")
      ;(lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []).forEach((seg, i) => out.push({ p: q, seg, i, v: num(seg, "vertpos"), vs: num(seg, "vertsize") }))
    }
    return out
  }
  /** 각주 조각: 줄들과 그 조각의 위(온 각주는 0 = 하위 목록 맨 위, 넘어온 조각은 첫 줄 위) */
  interface Piece { ls: NoteLine[]; v0: number }
  const heightOf = (pc: Piece): number => pc.ls.reduce((a, l) => Math.max(a, l.v + l.vs), 0) - pc.v0
  const pagesOf = new Map<Element, number[]>()
  const order = [...byPage.keys()].sort((a, b) => a - b)
  let carry: Piece[] = [], k = 0, page = order[0] ?? 0, last = 0
  while (k < order.length || carry.length) {
    if (!carry.length) page = order[k]
    const pieces = [...carry, ...(order[k] === page ? byPage.get(order[k++])!.map(n => ({ ls: linesOf(n.sub), v0: 0 })) : [])].filter(pc => pc.ls.length)
    carry = []
    const bottom = bottoms.get(page) ?? 0
    // 이 쪽에 둘 조각: 남은 자리(구분선 위·아래 간격 뒤)에 드는 각주까지. 안 드는 각주는 빈 쪽 각주 자리에 들면 통째로 넘기고,
    // 쪽보다 길면 드는 줄까지 이 쪽에 둔다. 글 없는 쪽에서 첫 줄도 안 들면 그 줄은 놓는다(쪽을 늘려도 끝나게)
    const room = bodyH - bottom - sp.above - sp.below
    const take: Piece[] = []
    let used = 0
    for (const pc of pieces) {
      if (carry.length) { carry.push(pc); continue }
      const gap = take.length ? sp.between : 0, h = heightOf(pc)
      if (used + gap + h <= room) { take.push(pc); used += gap + h; continue }
      if (h + sp.above + sp.below <= bodyH && (take.length || bottom > 0)) { carry.push(pc); continue }
      let j = 0
      while (j < pc.ls.length && used + gap + pc.ls[j].v + pc.ls[j].vs - pc.v0 <= room) j++
      if (j === 0 && !take.length && bottom === 0) j = 1
      if (j > 0) { take.push({ ls: pc.ls.slice(0, j), v0: pc.v0 }); used += gap + heightOf({ ls: pc.ls.slice(0, j), v0: pc.v0 }) }
      if (j < pc.ls.length) carry.push({ ls: pc.ls.slice(j), v0: pc.ls[j].v })
    }
    if (take.length) {
      const top = Math.max(bottom, bodyH - (sp.above + sp.below + used))
      let y = top + sp.above + sp.below
      for (const pc of take) {
        for (const l of pc.ls) {
          l.seg.setAttribute("vertpos", String(y + l.v - pc.v0))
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
  return { paras: [...pagesOf].map(([p, pages]) => ({ p, pages })), pageCount: last + 1 }
}

/**
 * 미주 — 구역 본문 끝(마지막 줄 바닥) 뒤에 차례로 흘린다. 구분선은 본문 끝 + aboveLine, 미주는 구분선 + belowLine 부터, 미주 사이는 betweenNotes.
 * 단(colPr)을 채우면 다음 단, 마지막 단이면 다음 쪽 맨 위로 줄 단위로 넘어간다. 미주 하위 목록 lineseg 는 미주마다 0 부터인 지역 좌표라
 * 여기서 쪽 로컬 vertpos 와 단 오프셋을 더한 horzpos 로 다시 쓴다(한컴 PDF: 2단 시험지 미주 구분선 = 본문 끝 줄 바닥, 첫 미주 = 그 아래 576)
 */
export function endNoteLayout(root: Element, paraPages: Map<Element, number[]>, geom: { ML: number; MT: number; BODY_W: number; BODY_H: number }): { paras: Array<{ p: Element; pages: number[] }>; rules: NoteRule[]; pageCount: number } | null {
  const notes: Element[] = []
  let last: { seg: Element; page: number } | null = null
  /** 구역 끝에 걸린 단 정의 — 미주는 구역 끝의 단으로 흐른다(한컴 PDF: 1단으로 시작해 2단으로 바뀐 구역의 미주가 두 단) */
  let endColPr: Element | null = null
  for (const p of elements(root)) if (ln(p) === "p") {
    const lsa = findChildByLocalName(p, "linesegarray"), segs = lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []
    const pages = paraPages.get(p) ?? []
    if (segs.length) last = { seg: segs[segs.length - 1], page: pages[segs.length - 1] ?? pages[0] ?? 0 }
    for (const run of elements(p)) if (ln(run) === "run") for (const ctrl of elements(run)) if (ln(ctrl) === "ctrl") {
      endColPr = findChildByLocalName(ctrl, "colPr") ?? endColPr
      const en = findChildByLocalName(ctrl, "endNote")
      const sub = en && !isDeletedControl(en) ? findChildByLocalName(en, "subList") : null
      if (sub) notes.push(sub)
    }
  }
  if (!notes.length || !last) return null
  const pr = findFirst(root, "endNotePr")
  const sp = pr ? findChildByLocalName(pr, "noteSpacing") : null, line = pr ? findChildByLocalName(pr, "noteLine") : null
  const above = num(sp, "aboveLine", 0), below = num(sp, "belowLine", 567), between = num(sp, "betweenNotes", 283)
  const colPr = endColPr ?? findFirst(root, "colPr"), nCol = Math.max(1, num(colPr, "colCount", 1)), gap = nCol > 1 ? num(colPr, "sameGap", 0) : 0
  const colW = (geom.BODY_W - gap * (nCol - 1)) / nCol
  let page = last.page
  let col = nCol > 1 ? Math.min(nCol - 1, Math.max(0, Math.round(num(last.seg, "horzpos") / (colW + gap)))) : 0
  let y = num(last.seg, "vertpos") + num(last.seg, "vertsize") + above
  const rules: NoteRule[] = []
  const lenAttr = num(line, "length", -1), widthMm = Number.parseFloat(line?.getAttribute("width") ?? "0.12") || 0.12
  if ((line?.getAttribute("type") ?? "SOLID") !== "NONE") rules.push({ page, x: geom.ML + col * (colW + gap), y: geom.MT + y, length: lenAttr > 0 ? lenAttr : 14173, widthMm, color: docColor(line?.getAttribute("color"), "#000000")! })
  y += below
  const next = (): void => { if (++col >= nCol) { col = 0; page++ } y = 0 }
  const out: Array<{ p: Element; pages: number[] }> = []
  notes.forEach((sub, ni) => {
    if (ni > 0) y += between
    let base = y
    // 미주 줄 vertpos 는 미주 첫 줄 기준(0)이고, 단을 넘긴 문단은 그 문단 첫 줄 기준 0 부터 다시 센다 — 되돌아간 줄은 앞 줄(+간격) 뒤에 잇고,
    // 단 넘김은 줄이 단 바닥을 넘을 때 일어난다(한컴 PDF 시험지 해설: 되돌아간 2298 줄은 왼쪽 단 바닥, 다음 줄 2750 이 오른쪽 단 맨 위 0,
    // 떠 있는 그래프 6852 + 97 − 2750 = 4199 ↔ PDF 4197)
    let prevRaw = Number.NEGATIVE_INFINITY, flowEnd = y
    for (const q of elements(sub)) if (ln(q) === "p") {
      const lsa = findChildByLocalName(q, "linesegarray"), segs = lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []
      const pages: number[] = []
      for (const seg of segs) {
        const raw = num(seg, "vertpos")
        if (raw < prevRaw) base = flowEnd - raw
        prevRaw = raw
        let v = base + raw
        const vs = num(seg, "vertsize")
        if (v + vs > geom.BODY_H && v > 0) { const shift = v; next(); base -= shift; v = 0 }
        seg.setAttribute("vertpos", String(v))
        seg.setAttribute("horzpos", String(num(seg, "horzpos") + col * (colW + gap)))
        pages.push(page)
        y = v + vs
        flowEnd = y + num(seg, "spacing")
      }
      out.push({ p: q, pages })
    }
  })
  return { paras: out, rules, pageCount: page + 1 }
}

