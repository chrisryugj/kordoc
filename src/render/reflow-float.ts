/** 다시 짜기에서 떠 있는 표가 끝나는 자리와, 쪽을 넘는 표가 뒤 글을 막는 띠 */
import { buildPara, captionOf, type ExtentMemo } from "./para-model.js"
import { tableContPages, cellFloatSpan } from "./svg-objects.js"
import { pushedLeads } from "./table-pages.js"
import { paraVertOffset } from "./object-anchor.js"
import { bulletEmptyHost, spacesHost, notesLeft, splitFloatTableRemainder, splitMovedLast, splitTurnsLast, type SplitNotes } from "./reflow-tables.js"
import type { RenderParaGeom, RenderStyles } from "./head-styles.js"
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { geomMemo, ln, elements, num, type WrapZone } from "./reflow-para.js"

/** 쪽을 따라 흐르고 쪽에서 나누지 않는 표 */
export function noneFlows(tbl: Element): boolean {
  return (tbl.getAttribute("pageBreak") ?? "NONE") === "NONE" && findChildByLocalName(tbl, "pos")?.getAttribute("flowWithText") !== "0"
}

/** 떠 있는 표가 끝나는 쪽(0 = 이 쪽)과 그 쪽 바닥 y, 첫 쪽 조각의 바닥 first, 표째 다음 쪽으로 갔는가 */
interface FloatEnd { page: number; y: number; first: number; whole: boolean }
/**
 * 떠 있는 표 tbl 을 top(바깥 위 여백 아래, 위 캡션 앞)에 놓고 그리기 쪽 계획(tableContPages)으로 가른 끝: 끝나는 쪽(0 = 이 쪽), 그 쪽 바닥(아래 캡션과 바깥 아래
 * 여백까지), 첫 쪽 조각의 바닥. 표째 다음 쪽으로 가면 위 캡션과 함께 그 쪽 맨 위에서 다시 잰다(svg-section 과 같다). notes 는 첫 쪽에서 표가 비켜야 하는
 * 높이다. whole 은 첫 행부터 안 들어 표째 다음 쪽으로 갔는가. 행이 없는 표는 undefined
 */
export function floatPlanEnd(tbl: Element, top: number, bodyH: number, slack: number, memo: ExtentMemo, notes: number): FloatEnd | undefined {
  const om = findChildByLocalName(tbl, "outMargin"), cap = captionOf(tbl), capAbove = cap?.side === "TOP" ? cap.h + cap.gap : 0
  const plan = (ty: number, notes: number): ReturnType<typeof tableContPages> => {
    if (notes) pushedLeads.set(tbl, { ty, lead: 0, notes })
    const r = tableContPages(tbl, ty, 0, bodyH, memo, slack, cellFloatSpan(0, bodyH, memo, slack))
    pushedLeads.delete(tbl)
    return r
  }
  const at = plan(top + capAbove, notes)
  // 쪽 맨 위에서도 안 드는 나누지 않는 표는 다음 쪽에서 넘친다(svg-section 과 같은 조건)
  if (at.firstPage === 0 && !cap && top < 2000 && at.endY + num(om, "bottom") > bodyH && noneFlows(tbl)) return { page: 1, y: num(om, "top") + at.endY - top + num(om, "bottom"), first: Number.POSITIVE_INFINITY, whole: true }
  const moved = at.firstPage > 0 ? plan(num(om, "top") + capAbove, 0) : undefined
  return !at.ends.length ? undefined : {
    page: moved ? at.firstPage + moved.pages : at.pages,
    y: (moved ?? at).endY + (cap?.side === "BOTTOM" ? cap.h + cap.gap : 0) + num(om, "bottom"),
    first: at.ends[0] ?? Number.POSITIVE_INFINITY,
    whole: at.firstPage > 0,
  }
}

/**
 * 저장 줄 하나만 든 글 없는 문단의 문단 기준 위아래 배치 표가 끝나는 쪽(0 = 이 쪽)과 그 쪽 바닥(바깥 아래 여백 포함, 본문 좌표). 줄이 표에 밀려
 * 저장되지 않은(앞 내용 바닥 prevBottom 에서 표 높이만큼 내려가지 않은) 문단만. 밀린 줄은 이미 표 아래다. 그리기 쪽 계획(tableContPages)과 같은
 * 행 조각으로 잰다(표 위 = 줄 − 위 간격 + 바깥 위 여백 + 오프셋, 쪽 프리패스의 제자리 줄 표와 같다). notes 는 첫 쪽에서 표가 비켜야 하는 각주 영역의 높이,
 * top 은 표가 막기 시작하는 자리(바깥 위 여백 앞)다. 표가 여럿이면 가장 멀리 끝나는 표의 끝과 가장 위의 top. 그런 표가 없으면 undefined
 */
export function cachedFloatEnd(p: Element, lsa: Element, spaceBefore: number, prevBottom: number, bodyH: number, slack: number, memo: ExtentMemo, notes: number): FloatEnd & { top: number } | undefined {
  const segs = elements(lsa).filter(e => ln(e) === "lineseg"), m = buildPara(p)
  if (segs.length !== 1 || m.chars.some(c => c.ch.trim() !== "")) return undefined
  let end: FloatEnd & { top: number } | undefined
  for (const o of m.objs) {
    if (o.inline || o.tag !== "tbl" || (o.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") !== "TOP_AND_BOTTOM") continue
    const pos = findChildByLocalName(o.el, "pos"), vo = paraVertOffset(pos), omT = num(findChildByLocalName(o.el, "outMargin"), "top")
    if ((pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA" || num(segs[0], "vertpos") >= prevBottom + vo + omT + o.height - 100) continue
    const top = num(segs[0], "vertpos") - spaceBefore + vo, e = floatPlanEnd(o.el, top + omT, bodyH, slack, memo, notes)
    if (!e) continue
    const far = !end || e.page > end.page || (e.page === end.page && e.y > end.y) ? e : end
    end = { ...far, top: Math.min(top, end?.top ?? top), whole: e.whole && (end?.whole ?? true) }
  }
  return end
}

/**
 * splitFloatTableRemainder 로 표를 가르고(칸 줄도 쪽마다 다시 적는다) 표가 끝나는 자리는 그리기 쪽 계획(tableContPages)으로 돌려준다. 넘긴 쪽 수가 서로
 * 다르면 가른 값 그대로. (rhwp issue6854 70833 한컴 PDF 17쪽: 1행 표 끝 조각이 남은 저장 높이까지 7045, 남은 글만 구한 6342 아래에 짠 뒤 문단은
 * 그릴 때 표 끝보다 위라 다음 쪽으로 넘어갔다)
 */
export function floatRemainder(p: Element, startV: number, lim: number, bodyH: number, styles: RenderStyles, withText = false, notes?: SplitNotes): number | undefined {
  const end = splitFloatTableRemainder(p, startV, lim, bodyH, styles, withText, notes)
  if (end === undefined || !splitMovedLast) return end
  const memo = geomMemo(styles)
  let best = 0
  for (const o of buildPara(p).objs) {
    if (o.inline || o.tag !== "tbl" || !/^(TOP_AND_BOTTOM|SQUARE)$/.test(o.el.getAttribute("textWrap") ?? "")) continue
    const pos = findChildByLocalName(o.el, "pos")
    if ((pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") continue
    // 각주나 쪽 아래에 붙은 개체가 올린 첫 쪽 바닥(lim)은 각주 영역처럼 넘긴다
    const e = floatPlanEnd(o.el, startV + Math.max(0, num(pos, "vertOffset")) + num(findChildByLocalName(o.el, "outMargin"), "top"), bodyH, 0, memo, bodyH - lim)
    if (!e || e.page !== splitTurnsLast) return end
    best = Math.max(best, e.y)
  }
  return best || end
}

/** 떠 있는 개체가 문단 기준 위아래 배치 표 하나뿐인 문단의 그 표. index 는 앵커 글자 자리, outT 는 바깥 위 여백, ink 는 줄이 표에 밀리는 문단인가(글·글자처럼 취급한 개체·공백) */
export interface SoloTable { tbl: Element; index: number; vo: number; outT: number; ink: boolean }
export function soloTable(p: Element, g?: RenderParaGeom): SoloTable | undefined {
  const m = buildPara(p), floats = m.objs.filter(o => !o.inline), o = floats[0]
  if (floats.length !== 1 || o.tag !== "tbl" || o.el.getAttribute("textWrap") !== "TOP_AND_BOTTOM" || bulletEmptyHost(p, g)) return undefined
  const pos = findChildByLocalName(o.el, "pos"), vo = paraVertOffset(pos)
  if ((pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA" || vo < 0) return undefined
  return { tbl: o.el, index: o.index, vo, outT: num(findChildByLocalName(o.el, "outMargin"), "top"), ink: m.chars.some(c => c.ch !== "" && !c.nb && c.ch.trim() !== "") || m.objs.some(q => q.inline) || spacesHost(p) }
}

const FULL = -1e8
/** 쪽 바닥을 넘어 다음 쪽 위로 이어질 온 폭 띠(쪽을 넘는 표·다음 쪽으로 간 그림). 뒤에 또 넘어가는 개체는 그 아래에 쌓인다 */
export function pendingBand(zones: WrapZone[], bodyH: number): WrapZone | undefined {
  return zones.find(z => z.left <= FULL && z.carry !== undefined && !z.paper && (z.nextPage || z.bottom > bodyH))
}
/** 새 쪽 맨 위를 막은 온 폭 띠의 바닥. 넘어온 줄은 그 아래에서 시작한다 */
export function topBand(zones: WrapZone[]): number {
  return zones.reduce((a, z) => (z.left <= FULL && z.top <= 0 && !z.nextPage ? Math.max(a, z.bottom) : a), 0)
}

/** 한 쪽에 놓은 각주의 수·높이 합과, 그 쪽에 안 들어 다음 쪽으로 가는 각주의 높이 */
export interface EndNotes { n: number; s: number; left: number[] }
export const sumOf = (a: number[]): number => a.reduce((x, y) => x + y, 0)
/** must 는 그 쪽 글의 각주(늘 그 쪽), cells 는 y 에서 끝난 표의 칸 각주(표 아래에 드는 만큼) */
export function endNotesOf(must: number[], cells: number[], y: number, bodyH: number, area: SplitNotes["area"]): EndNotes {
  const left = notesLeft(cells, y, bodyH, must.length, sumOf(must), area), k = cells.length - left.length
  return { n: must.length + k, s: sumOf(must) + sumOf(cells.slice(0, k)), left }
}
