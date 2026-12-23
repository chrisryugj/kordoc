/**
 * 값을 안 채운 누름틀의 안내문이 빠지면 줄이 달라지는 문단. 한컴은 안내문까지 넣어 나눈 줄을 저장하고, 인쇄에서는 안내문이 없는 글로 줄을 다시 나눈다
 * (한컴 PDF: rhwp 56345 7쪽은 안내문 두 줄이 빈 줄 하나가 되어 뒤 글이 22.4pt 올라가고 8쪽 첫 빈 줄까지 7쪽에 든다. issue-986-receipt 는
 * 안내문 칸이 한 줄이 되어 그 행이 11.2pt 낮아지고 아래 표도 그만큼 올라간다)
 */

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { clickHereGuide } from "../hwpx/section-nodes.js"
import type { WrapMode } from "../hwpx/text-metrics.js"
import type { RenderStyles } from "./head-styles.js"
import { ln, elements, num, buildPara, dropFieldGuides, measureTableHeight, storedBreaks, type ParaModel } from "./para-model.js"
import { geomMemo, reflowPara } from "./reflow-para.js"
import { reflowSection } from "./reflow.js"

const dropLines = (p: Element): void => { const lsa = findChildByLocalName(p, "linesegarray"); if (lsa) p.removeChild(lsa) }

/** 요소를 품은 가장 가까운 문단 */
function paraOf(el: Element): Element | null {
  let p = el.parentNode as Element | null
  while (p && ln(p) !== "p") p = p.parentNode as Element | null
  return p
}

/** 문단이 놓인 글 영역의 폭(저장된 첫 줄 오른쪽 끝 + 오른쪽 여백) */
const areaWidth = ({ segs, paraPrId }: ParaModel, styles: RenderStyles): number =>
  segs[0].horzpos + segs[0].horzsize + (styles.paraGeom.get(paraPrId ?? "")?.marginRight ?? 0)

/** 안내문이 빠져 줄 시작이 달라지는가. 한 줄짜리와 개체 옆을 흐르는 줄은 저장된 줄 그대로다 */
function linesMove(p: Element, styles: RenderStyles, mode: WrapMode): boolean {
  const m = buildPara(p), left = styles.paraGeom.get(m.paraPrId ?? "")?.marginLeft ?? 0
  if (new Set(m.segs.map(s => s.vertpos)).size < 2 || m.segs.some(s => Math.abs(s.horzpos - left) > 3 || Math.abs(s.horzsize - m.segs[0].horzsize) > 3) || !dropFieldGuides(m)) return false
  /** 다시 나눈 줄 시작. filled 면 안내문을 채운 값으로 보고 넣는다 */
  const starts = (filled: boolean): string => {
    const c = p.cloneNode(true) as Element
    dropLines(c)
    if (filled) for (const f of Array.from(c.getElementsByTagName("hp:fieldBegin") as unknown as Element[])) f.setAttribute("dirty", "1")
    reflowPara(c, p.ownerDocument as unknown as Document, styles, areaWidth(m, styles), 0, mode, [], new Map(), false)
    return buildPara(c).segs.map(s => s.textpos).join()
  }
  const bare = starts(false)
  return bare !== starts(true) && bare !== m.segs.map(s => s.textpos).join()
}

/**
 * 그런 문단의 저장된 줄을 버려 다시 짜기가 새로 나누게 한다. 표 칸·글상자 안은 그 자리에서 다시 짜고, 그래서 표 높이가 달라지면 표가 든 문단도
 * 다시 놓는다(안쪽 표부터). 본문 문단의 높이가 달라지면 쪽마다 드는 글도 달라지므로 뒤 문단의 줄도 다음 쪽 나누기 앞까지 다시 놓는다.
 * 다단 구역과, 같은 쪽 앞 문단에 어울림 개체가 있는 본문 문단은 저장된 줄 그대로다(다시 짜기는 구역 중간의 단 영역을 놓지 못하고, 저장된 줄을 그대로
 * 쓰는 문단의 개체를 피하지 못한다)
 */
export function rewrapGuideParas(root: Element, styles: RenderStyles, mode: WrapMode): void {
  const seen = new Set<Element>(), guided = new Set<Element>(), top = new Set<Element>()
  for (const f of Array.from(root.getElementsByTagName("hp:fieldBegin") as unknown as Element[])) {
    const p = clickHereGuide(f) === undefined ? null : paraOf(f)
    if (!p || seen.has(p)) continue
    seen.add(p)
    if (linesMove(p, styles, mode)) guided.add(p)
  }
  if (!guided.size) return
  const height = (t: Element): number => measureTableHeight(t, geomMemo(styles))
  /** 저장된 줄을 버린다. 자리만 달라지는 문단은 줄 시작을 남긴다 */
  const release = (p: Element): void => {
    const { segs } = buildPara(p)
    if (!guided.has(p) && segs.length) storedBreaks.set(p, segs)
    dropLines(p)
  }
  for (let paras = guided; paras.size;) {
    const subs = new Map<Element, number>(), tables = new Map<Element, number>()
    for (const p of paras) {
      const sub = p.parentNode as Element, tc = sub.parentNode as Element, m = buildPara(p)
      if (sub === root) { top.add(p); continue }
      if (!m.segs.length) continue
      subs.set(sub, areaWidth(m, styles))
      const t = ln(tc) === "tc" ? tc.parentNode!.parentNode as Element : undefined
      if (t && !tables.has(t)) tables.set(t, height(t))
    }
    for (const p of paras) if (p.parentNode !== root) release(p)
    for (const [sub, w] of subs) reflowSection(sub, styles, { BODY_W: w, BODY_H: 0 }, mode)
    paras = new Set()
    for (const [t, h] of tables) {
      const now = height(t), sz = findChildByLocalName(t, "sz"), p = paraOf(t)
      if (now === h || !p) continue
      // 표 저장 높이가 옛 행 합이면 새 행 합으로: 개체 자리와 줄 높이를 재는 쪽은 저장 높이보다 낮게 보지 않는다
      if (sz && Math.abs(num(sz, "height") - h) <= 2) sz.setAttribute("height", String(Math.round(now)))
      paras.add(p)
    }
  }
  if (Array.from(root.getElementsByTagName("hp:colPr") as unknown as Element[]).some(c => num(c, "colCount") > 1)) return
  let stale = false, beside = false, prevV = 0
  if (top.size) for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    const { segs, objs } = buildPara(p), breaks = p.getAttribute("pageBreak") === "1" || p.getAttribute("columnBreak") === "1" || styles.paraGeom.get(p.getAttribute("paraPrIDRef") ?? "")?.pageBreakBefore
    if (breaks) stale = false
    if (breaks || (segs[0]?.vertpos ?? prevV) < prevV) beside = false
    prevV = segs[segs.length - 1]?.vertpos ?? prevV
    if (top.has(p) && !beside) stale = true
    if (stale) release(p)
    else beside ||= objs.some(o => !o.inline && /^(SQUARE|TIGHT|THROUGH)$/.test(o.el.getAttribute("textWrap") ?? ""))
  }
}
