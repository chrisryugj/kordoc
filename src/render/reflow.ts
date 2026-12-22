/**
 * Tier-2 reflow — 조판 캐시(linesegarray)가 없는 문단에 좌표를 합성 주입한다.
 *
 * 한컴은 저장 시 각 줄의 좌표(vertpos/horzpos/…)를 linesegarray로 캐시한다.
 * markdownToHwpx 산출물·에이전트 생성본·편집본엔 이 캐시가 없어 svg-render가
 * KordocError로 거부한다. reflow는 `simulateWrap`(수평, 실측 98% 일치)과 세로 모델
 * (실측 — `.claude/plans/render-poc/findings.md`)로 lineseg를 계산해 DOM
 * `<hp:p>`에 `<hp:linesegarray>`를 append → 그 뒤는 기존 렌더 파이프가 그대로 소비한다.
 *
 * 세로 모델(HWPUNIT): textheight = 줄 지배 charPr.height, baseline = round(0.85×th),
 * 줄 pitch = round(th × lineSpacing%/100), spacing(leading) = pitch − th.
 * 문단 세로 흐름 = 본문영역 로컬 누적(다음문단 = 이전끝 + pitch + next + prev).
 *
 * 원칙: 한컴본 캐시는 절대 건드리지 않는다(Tier-1 무회귀). segs가 있는 문단은 건너뛴다.
 * Phase 3(v4.0.4): 개체 세로 흐름 — float(TOP_AND_BOTTOM)는 텍스트를 outMargin 포함
 * 개체 아래로 밀고, PAGE/PAPER 앵커·BEHIND/IN_FRONT는 흐름 불참, inline 표는 실효높이
 * +leading 전진. 혼합 캐시 문서는 캐시 문단의 한컴 좌표로 커서를 이어 받는다
 * (seoul 코퍼스 자기일관성 59/59 — 36264961 전 문단 d=0 실측).
 *
 * 나눈 모듈: 문단 하나의 줄 나눔(reflowPara)은 reflow-para.ts, 글자 폭은 reflow-glyph.ts.
 * 이 파일은 문단·개체 세로 흐름, 각주·미주 배치, 구역 진입(reflowSection)을 맡는다
 */

import { buildPara, findFirst, isDeletedControl, measureTableHeight, OBJ_TAGS, sideGap, SIDE_GAP_MIN, collectCells, measureTableRowHeights, type ExtentMemo } from "./para-model.js"
import { planTableRows } from "./table-pages.js"
import { paraVertOffset } from "./object-anchor.js"
import { squareTableOver, bulletEmptyHost, hasTbFloat, m0Objs, bandTableOver, splitFloatTableRemainder, subFloatBottoms, pageBottomReserve, columnWidthIn, reflowSubListsIn, reflowTablesIn, splitWhole, splitNotesLast, splitMovedLast, splitTurnsLast, type SubFloat, type FlowCounter } from "./reflow-tables.js"
import type { NumberCounters } from "./para-number.js"
import type { WrapMode } from "../hwpx/text-metrics.js"
import type { RenderStyles } from "./head-styles.js"
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { cachedParagraphBottom } from "./reflow-cache.js"
import { geomMemo, ln, elements, num, type WrapZone, reflowPara } from "./reflow-para.js"
import { carriedOver } from "./page-stories.js"
export { joinsJamo, hancomLangOf, glyphWidth } from "./reflow-glyph.js"

/** 문단의 합성 linesegarray 줄들의 vertpos를 delta만큼 이동 (페이지 로컬 리셋용) */
function shiftParaVert(p: Element, delta: number): void {
  for (const lsa of elements(p)) {
    if (ln(lsa) !== "linesegarray") continue
    for (const seg of elements(lsa)) {
      if (ln(seg) !== "lineseg") continue
      seg.setAttribute("vertpos", String(num(seg, "vertpos") + delta))
    }
  }
}

export interface ReflowGeom {
  BODY_W: number
  BODY_H: number
  /** 본문 아래 넘침 여유(아래 여백 + 꼬리말). 저장 줄 문단의 표가 끝나는 자리를 그리기 쪽 계획(planTableRows)과 같게 잰다 */
  slack?: number
}

/** 쪽이 넘어갈 때 — 쪽 바닥을 넘는 문단 기준 어울림 개체는 다음 쪽 위로 옮겨 그 쪽의 줄을 좁힌다(나머지 영역은 버린다).
 *  한컴 저장본: 쪽 아래 56427 문단의 그림(오프셋 3566, 높이 25554, 바깥 510)이 다음 쪽 0~30000 줄을 좁히고 32000 줄부터 온 폭 */
function carryZones(zones: WrapZone[], bodyH: number, oneColumn: boolean, samePage = false): void {
  // 다단(단 폭 흐름)은 개체가 다음 단으로 가므로 옮기지 않는다(시험지 2단 문서: 옮기면 손해)
  // 가운데 쪽이 남은 나눔 표는 새 쪽도 온 높이로 막고(이어진 좌표로는 표가 끝나는 쪽까지) 다음 쪽으로 다시 옮긴다
  const moved = oneColumn ? zones.filter(z => z.carry !== undefined && (z.bottom > bodyH || z.nextPage)).map(z => (z.fullPages ?? 0) > 0
    ? { ...z, top: 0, bottom: bodyH * z.fullPages! + z.carry!, nextPage: undefined, fullPages: z.fullPages! - 1 }
    : { ...z, top: 0, bottom: z.carry!, carry: undefined, nextPage: undefined, fullPages: undefined }) : []
  // 같은 쪽의 다음 단으로 가면 용지 기준 띠는 그 자리에 남는다 — 한컴 저장본: 2단 시험지 1쪽 머리 표(용지 위 10885, 바닥 + 바깥 아래 = 본문 7060) 아래
  // 오른쪽 단 첫 줄 7060. 띠를 버려 오른쪽 단이 0 에서 시작했다
  const kept = samePage ? zones.filter(z => z.paper) : []
  zones.length = 0
  zones.push(...kept, ...moved)
}

/** 쪽 바닥을 넘는 어울림 개체 영역 중 옆에 글 들 틈(SIDE_GAP_MIN 이상, 쪽 나눔과 같은 판정)을 남긴 것. 뒤 문단은 쪽마다 그 틈에 흐른다 */
function stripZone(zones: WrapZone[], bodyH: number, areaW: number): WrapZone | undefined {
  return zones.find(z => z.carry !== undefined && z.bottom > bodyH && sideGap([z.left, z.right], areaW) >= SIDE_GAP_MIN)
}

/** 틈 영역을 갈린 표가 끝나는 쪽까지 잇는다. turns: 표가 넘긴 쪽 수, end: 마지막 쪽 표 바닥(바깥 아래 여백 포함).
 *  이 쪽에서 짜는 문단(쪽 나눔 앞 이어진 좌표)도 표가 끝날 때까지 틈에 둔다. 표 높이까지만 두면 쪽마다 남는 바닥 자리만큼 일찍 끝나
 *  셋째 쪽 줄이 온 폭이 됐다.
 *  whole: 첫 행부터 안 들어 표째 다음 쪽으로 간 표. 이 쪽은 막지 않고 다음 쪽부터 잇는다(넘긴 쪽 수에 그 옮김이 들어 있다) */
function carryStrip(z: WrapZone, turns: number, end: number, bodyH: number, whole = false): void {
  z.carry = end
  z.fullPages = turns - 1
  if (whole) { z.top = -1; z.bottom = -1; z.nextPage = true; z.anchor = undefined; return }
  z.bottom = Math.max(z.bottom, bodyH * turns + end)
}

/** 자란 표로 볼 높이 차(HWPUNIT) — 다시 짠 칸 줄과 한컴 줄의 글꼴 근사 차이보다 크고 한 줄보다 작게 */
const STALE_SLACK = 500
/** 캐시 없는 문단 뒤 캐시 문단을 다시 짠 바닥 아래로 옮기는 최대 차이 — 쪽 넘김 차이(수만)는 넘는다. 위로 옮기는 것은 제한하지 않는다 */
const STALE_CACHE_SHIFT = 2000
/** 본문 맨 위 근처. 다시 짠 문단 뒤 저장 줄이 이보다 아래면 옛 자리가 새 쪽 맨 위가 아니다(그보다 크게 옮겨도 같은 쪽) */
const STALE_TOP_V = 2000

/** 문단에 든 글자처럼 취급 표 중 캐시 없는 칸 문단이 있는 표 — 칸 글을 다시 짜므로 저장 높이보다 자랄 수 있다 */
function regrownInlineTables(p: Element): Element[] {
  const out: Element[] = []
  for (const run of elements(p)) {
    if (ln(run) !== "run") continue
    for (const o of elements(run)) {
      if (ln(o) !== "tbl" || findChildByLocalName(o, "pos")?.getAttribute("treatAsChar") !== "1") continue
      if (Array.from(o.getElementsByTagName("*") as unknown as Element[]).some(e => ln(e) === "p" && !findChildByLocalName(e, "linesegarray"))) out.push(o)
    }
  }
  return out
}

function pageTopBand(p: Element): [number, number] {
  let top = Infinity, bot = 0
  for (const run of elements(p)) {
    if (ln(run) !== "run") continue
    for (const o of elements(run)) {
      if (!OBJ_TAGS.has(ln(o)) || o.getAttribute("textWrap") !== "TOP_AND_BOTTOM") continue
      const pos = findChildByLocalName(o, "pos")
      if (pos?.getAttribute("treatAsChar") === "1" || pos?.getAttribute("vertRelTo") !== "PAGE" || (pos?.getAttribute("vertAlign") ?? "TOP") !== "TOP") continue
      const om = findChildByLocalName(o, "outMargin"), sz = findChildByLocalName(o, "sz")
      const h = ln(o) === "tbl" ? Math.max(num(sz, "height"), measureTableHeight(o)) : num(sz, "height")
      const vo = Math.max(0, num(pos, "vertOffset"))
      top = Math.min(top, vo); bot = Math.max(bot, vo + num(om, "top") + h + num(om, "bottom"))
    }
  }
  return bot > 0 ? [top, bot] : [0, 0]
}

/**
 * 저장 줄 하나만 든 글 없는 문단의 문단 기준 위아래 배치 표가 끝나는 쪽(0 = 이 쪽)과 그 쪽 바닥(바깥 아래 여백 포함, 본문 좌표). 줄이 표에 밀려
 * 저장되지 않은(앞 내용 바닥 prevBottom 에서 표 높이만큼 내려가지 않은) 문단만. 밀린 줄은 이미 표 아래다. 그리기 쪽 계획(planTableRows)과 같은
 * 행 조각으로 잰다(표 위 = 줄 − 위 간격 + 바깥 위 여백 + 오프셋, 쪽 프리패스의 제자리 줄 표와 같다). 그런 표가 없으면 undefined
 */
function cachedFloatEnd(p: Element, lsa: Element, spaceBefore: number, prevBottom: number, bodyH: number, slack: number, memo: ExtentMemo): { page: number; y: number } | undefined {
  const segs = elements(lsa).filter(e => ln(e) === "lineseg"), m = buildPara(p)
  if (segs.length !== 1 || m.chars.some(c => c.ch.trim() !== "")) return undefined
  let end: { page: number; y: number } | undefined
  for (const o of m.objs) {
    if (o.inline || o.tag !== "tbl" || (o.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") !== "TOP_AND_BOTTOM") continue
    const pos = findChildByLocalName(o.el, "pos"), om = findChildByLocalName(o.el, "outMargin")
    const vo = paraVertOffset(pos), omT = num(om, "top")
    if ((pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA" || num(segs[0], "vertpos") >= prevBottom + vo + omT + o.height - 100) continue
    const pcs = planTableRows(o.el, collectCells(o.el), measureTableRowHeights(o.el, memo), num(segs[0], "vertpos") - spaceBefore + omT + vo, 0, bodyH, slack).flat()
    if (!pcs.length) continue
    const last = pcs.reduce((a, b) => (b.page > a.page || (b.page === a.page && b.y + b.h > a.y + a.h) ? b : a))
    const e = { page: last.page, y: last.y + last.h + num(om, "bottom") }
    if (!end || e.page > end.page || (e.page === end.page && e.y > end.y)) end = e
  }
  return end
}

/** 구역 각주 모양의 간격(secPr footNotePr noteSpacing) — 구분선 위·아래, 각주 사이 */
function footNoteSpacing(root: Element): { above: number; below: number; between: number } {
  const pr = root.getElementsByTagName("hp:footNotePr")[0] as unknown as Element | undefined
  const sp = pr ? findChildByLocalName(pr, "noteSpacing") : null
  return { above: num(sp, "aboveLine", 850), below: num(sp, "belowLine", 567), between: num(sp, "betweenNotes", 283) }
}

/** 각주 하위 목록 높이 — lineseg 바닥(이미 reflow 된 것) */
function footNoteBottom(fn: Element): number {
  const sub = findChildByLocalName(fn, "subList")
  let bottom = 0
  for (const q of sub ? elements(sub) : []) {
    if (ln(q) !== "p") continue
    const lsa = findChildByLocalName(q, "linesegarray")
    for (const seg of lsa ? elements(lsa) : []) if (ln(seg) === "lineseg") bottom = Math.max(bottom, num(seg, "vertpos") + num(seg, "vertsize"))
  }
  return bottom
}

/** 문단에 든 각주마다 [높이, 참조 글자 자리] — 본문 참조는 그 컨트롤 칸, 표 칸·글상자 안 각주는 그 개체 칸 */
function footNoteRefs(p: Element): Array<[number, number]> {
  const m = buildPara(p)
  const out: Array<[number, number]> = []
  m.chars.forEach((c, i) => { if (c.note && ln(c.note) === "footNote") out.push([footNoteBottom(c.note), i]) })
  for (const o of m.objs) for (const fn of Array.from(o.el.getElementsByTagName("hp:footNote") as unknown as Element[])) out.push([footNoteBottom(fn), o.index])
  return out
}

/** 문단에 든 각주마다 높이 — 하위 목록 lineseg 바닥(이미 reflow 된 것). 문단 안 표 칸·글상자에 붙은 각주도 그 쪽 각주다 */
function footNoteHeights(p: Element, ownOnly = false): number[] {
  const out: number[] = []
  // (한컴 저장본: 그림 표 칸 안 각주 4줄이 있는 쪽은 본문 바닥이 그만큼 올라 다음 제목이 새 쪽으로)
  for (const fn of Array.from(p.getElementsByTagName("hp:footNote") as unknown as Element[])) {
    const sub = findChildByLocalName(fn, "subList")
    if (!sub) continue
    // ownOnly: 쪽에서 갈리는 떠 있는 표(CELL·TABLE) 칸 안의 각주는 뺀다
    if (ownOnly) {
      let a: Node | null = fn.parentNode, inSplit = false
      while (a && a !== p) { const e = a as Element; if (ln(e) === "tbl" && (e.getAttribute("pageBreak") === "CELL" || e.getAttribute("pageBreak") === "TABLE") && findChildByLocalName(e, "pos")?.getAttribute("treatAsChar") !== "1") inSplit = true; a = a.parentNode }
      if (inSplit) continue
    }
    let bottom = 0
    for (const q of elements(sub)) {
      if (ln(q) !== "p") continue
      const lsa = findChildByLocalName(q, "linesegarray")
      for (const seg of lsa ? elements(lsa) : []) if (ln(seg) === "lineseg") bottom = Math.max(bottom, num(seg, "vertpos") + num(seg, "vertsize"))
    }
    out.push(bottom)
  }
  return out
}

/**
 * 한 블록 컨테이너(본문 root 또는 셀 subList) 안 문단들을 세로 흐름으로 reflow.
 * @param bodyH 최상위(본문)일 때만 >0 — 문단 단위 자동 페이지 나눔(vertpos 페이지 로컬 리셋).
 *   셀 subList는 0(페이지 나눔 없음).
 */
function reflowBlockFlow(
  container: Element,
  doc: Document,
  styles: RenderStyles,
  areaW: number,
  mode: WrapMode,
  counter: FlowCounter,
  bodyH: number,
  slack = 0,
): void {
  let cursorV = 0
  let prevSpaceAfter = 0
  /** 앞 문단(글 없는)의 떠 있는 개체 바닥 — 다음 문단 첫 줄은 그 아래(간격을 더하지 않는다) */
  let floatFloor = 0
  /** 이 쪽(단)에 놓인 각주 수·높이 합 */
  let pageNotes = 0, pageFoot = 0
  /** 쪽 끝 줄과 함께 안 들어 다음 쪽으로 넘긴 각주 수·높이 */
  let carryNotes = 0, carryFoot = 0
  /** 앞 문단까지 이 쪽에 놓인 내용 바닥(끝 줄 바닥, 쪽을 넘긴 표는 그 나머지 바닥) — 넘친 각주를 잴 때 */
  let contentBottom = 0
  /** 떠 있는 표가 쪽 바닥을 넘어 나뉘어 이 문단 뒤로 새 쪽이 시작됐다 — 앞 쪽 각주는 새 쪽 각주 영역에 들지 않는다 */
  let splitPage = false
  const footSp = footNoteSpacing(container)
  /** 이 흐름에 앵커된 어울림 개체 영역 — 뒤 문단의 줄도 피해 간다 */
  const zones: WrapZone[] = []
  /** 이 쪽에서 글이 내려갈 수 있는 바닥 — 쪽 아래에 붙은 위아래 배치 개체(결재란 표 등)가 있으면 그만큼 올라온다 */
  let pageLimit = bodyH
  /** 바로 앞에 놓은 문단(쪽에 걸치지 않고 제자리에 놓인 경우만) — '다음 문단과 함께' 처리용 */
  let prevPlaced: { p: Element; startV: number; top: number; h: number; spaceAfter: number; keepWithNext: boolean } | undefined
  // 구역 본문의 다단(colPr colCount>1) — 단 정의가 나온 문단부터 단 폭으로 채운다(한컴 다단 편집 lineseg horzsize 실측)
  const bodyFlow = areaW === counter.bodyW && bodyH > 0
  // 첫 빈 줄 감추기(secPr visibility hideFirstEmptyLine) — 새 쪽 맨 위에 올 빈 문단(이어진 둘까지)은 앞 쪽 바닥 아래에 남긴다(새 쪽은 다음 글부터)
  const vis = bodyH > 0 ? findFirst(container, "visibility") : null
  const hideFirstEmpty = vis?.getAttribute("hideFirstEmptyLine") === "1"
  /** 이어서 쪽 바닥 아래에 감춘 빈 문단 수 — 둘까지만 감추고 셋째부터는 새 쪽 맨 위에 놓는다
   *  (한컴 저장본: 빈 문단 둘이 같은 자리 74144·74144 에 감춰지고 다음 개체 문단이 새 쪽 0, 이어진 빈 문단 셋째는 새 쪽 0) */
  let hidPrev = 0
  // 칸 안 다단 — 단 폭으로 채우고, 단 나누기 문단은 다음 단 맨 위(한컴 저장본: 2단 칸의 단 나누기 문단 vertpos 0, 줄 폭 19420)
  const cellW = areaW
  let cellCols = 1, cellCol = 0
  /** 칸 글로 자란 표를 지났다 — 뒤 문단의 저장 자리는 모두 옛 표 높이 기준이라 흐름 끝까지 다시 짠다 */
  let staleRest = false
  /** 앞 문단을 다시 짰다 · 뒤 캐시 문단에 줄 이동량 · 앞 캐시 문단의 저장 바닥 */
  let prevReflowed = false, cacheShift = 0, lastStored = 0
  /** 이어 다시 짠 문단들의 첫 문단이 시작한 자리 */
  let reflowRunTop = 0
  /** 본문 다단의 지금 단(0 부터) — 쪽 나누기면 0, 줄이 넘치거나 단 나누기면 다음 단(마지막 단 다음은 0). 같은 쪽의 다음 단이면 참 */
  let flowCol = 0
  const nextColumn = (pageBreak: boolean): boolean => {
    const n = bodyFlow && areaW < counter.bodyW! ? Math.max(1, Math.round(counter.bodyW! / areaW)) : 1
    flowCol = pageBreak || n <= 1 ? 0 : (flowCol + 1) % n
    return flowCol !== 0
  }
  /** 글 있는 앵커 문단 p 의 어울림 나눔 표가 옆에 글 들 틈을 남기면(from 뒤에 넣은 제 영역) 표를 top 에서 행 단위로 갈라 그 틈을 표가 끝나는
   *  쪽까지 잇는다(빈 앵커 문단과 같은 carryStrip). 위아래 배치 개체가 함께 든 문단과 다단은 그대로 */
  const textAnchorStrip = (p: Element, from: number, top: number, lim: number, notes?: Parameters<typeof splitFloatTableRemainder>[6]): void => {
    if (bodyH <= 0 || areaW !== counter.bodyW || hasTbFloat(p) || !buildPara(p).chars.some(c => c.ch !== "")) return
    const strip = stripZone(zones.slice(from), bodyH, areaW)
    const end = strip ? splitFloatTableRemainder(p, top, lim, bodyH, styles, true, notes) : undefined
    if (strip && end !== undefined && splitMovedLast) carryStrip(strip, splitTurnsLast, end, bodyH, splitWhole)
  }
  /** 본문 문단마다 앞·뒤 문단 — 떠 있는 표 뒤 빈 단 나누기 문단은 뒤가 쪽 나누기·구역 끝이면 넘기지 않는다(아래 explicitBreak) */
  const bodyPs = bodyFlow ? elements(container).filter(e => ln(e) === "p") : []
  const nbrBodyP = new Map(bodyPs.map((q, i) => [q, [bodyPs[i - 1], bodyPs[i + 1]]] as const))
  for (const p of elements(container)) {
    if (ln(p) !== "p") continue
    counter.tick?.()
    if (bodyFlow) { const colW = columnWidthIn(p, counter.bodyW!); if (colW !== undefined) areaW = colW }
    else if (bodyH === 0) {
      const colW = columnWidthIn(p, cellW)
      if (colW !== undefined) { cellCols = colW === cellW ? 1 : Math.round((cellW + 1) / (colW + 1)); areaW = colW }
      if (cellCols > 1 && cellCol < cellCols - 1 && cursorV > 0 && p.getAttribute("columnBreak") === "1") { cellCol++; cursorV = 0; prevSpaceAfter = 0 }
    }
    // 문단 안 표 셀을 먼저 셀 로컬 좌표로 reflow (본문 세로 흐름과 무관) —
    // reflowPara의 표 실효높이 측정이 셀 lineseg를 읽으므로 호스트 문단보다 앞서야 한다
    const regrown = regrownInlineTables(p)
    reflowTablesIn(p, doc, styles, mode, counter, reflowBlockFlow)
    reflowSubListsIn(p, doc, styles, mode, counter, reflowBlockFlow, bodyFlow ? areaW : undefined)
    const g = styles.paraGeom.get(p.getAttribute("paraPrIDRef") ?? "")
    const cursorBefore = cursorV
    let startV = Math.max(cursorV + prevSpaceAfter + (g?.spaceBefore ?? 0), floatFloor)
    floatFloor = 0
    // 쪽 위에 붙은 위아래 배치 개체(vertRelTo=PAGE·vertAlign=TOP, 두문 결재표 등)는 그 아래부터 글을 놓는다(한컴 저장본: 첫 줄 vertpos 17304 = 표 바닥)
    if (bodyH > 0) { const [top, bot] = pageTopBand(p); if (bot > 0 && top <= startV && startV < bot) startV = bot }
    // 낡은 조판 캐시 — 한컴은 열 때 늘 다시 짜서 칸 글이 늘어난 표는 행이 자라고 뒤 문단이 밀린다. 캐시를 믿으면 옛 자리에 그려 자란 표와
    // 겹쳤다(패치로 칸 글만 늘린 표). 칸 글을 다시 짠 글자처럼 취급 표가 저장 높이보다 자라면 그 문단부터 흐름 끝까지 캐시를 버리고 다시 짠다
    // (뒤 문단 하나만 버리면 밀려 넘어간 쪽에서 다음 캐시 문단을 새 쪽 첫 줄로 보고 옛 자리, 쪽 아래에 그렸다)
    staleRest ||= regrown.some(t => measureTableHeight(t, geomMemo(styles)) > num(findChildByLocalName(t, "sz"), "height") + STALE_SLACK)
    const lsaC = staleRest ? findChildByLocalName(p, "linesegarray") : null
    if (lsaC) p.removeChild(lsaC)
    const numsBefore: NumberCounters = new Map([...(counter.nums ?? [])].map(([k, v]) => [k, v.slice()]))
    const zonesBefore = zones.length
    let res = reflowPara(p, doc, styles, areaW, startV, mode, zones, counter.nums, bodyH > 0, bodyH)
    // 앞 문단의 띠에 밀려 첫 줄이 띠 아래로 간 문단은 앵커 개체도 함께 옮긴다 — 띠 바닥에서 다시 조판
    // (한컴 저장본: 띠 표 바닥 22846 에 밀린 위 간격 1416 문단의 표가 22846 − 1416 + 오프셋 2638 에, 다음 문단은 그 바닥 35236)
    if (res && bodyFlow) {
      const lsa0 = findChildByLocalName(p, "linesegarray"), s0 = lsa0 ? elements(lsa0).find(e => ln(e) === "lineseg") : undefined
      const v0 = s0 ? num(s0, "vertpos") : startV
      const bandZ = v0 > startV ? zones.slice(0, zonesBefore).find(z => z.left <= -1e8 && z.bottom === v0 && z.top < v0) : undefined
      if (bandZ && hasTbFloat(p)) {
        p.removeChild(lsa0!)
        zones.length = zonesBefore
        res = reflowPara(p, doc, styles, areaW, v0, mode, zones, new Map([...numsBefore].map(([k, v]) => [k, v.slice()])), bodyH > 0, bodyH)
        startV = v0
      }
    }
    if (!res) {
      // 캐시 보유 문단(Tier-1) — 한컴 실좌표로 커서를 전진시킨다. 혼합 캐시 문서
      // (한컴 저장본을 프로그램 편집해 일부 문단만 캐시가 없는 경우)에서 캐시 없는
      // 문단이 흐름 위치 대신 0에 겹쳐 그려지던 결함 수정 (36264961 실측: 캐시 문단
      // p18 57165+1300+780 → 캐시 없는 p19가 정확히 59245에 붙는다).
      const lsa = findChildByLocalName(p, "linesegarray")
      // 캐시 없는 문단 바로 뒤 캐시 문단의 저장 자리는 앞 문단의 옛 높이 기준이다 — 한컴은 열 때 다시 짜서 다시 짠 바닥에 붙인다.
      // 어긋난 만큼 이 문단과 같은 쪽의 뒤 캐시 문단을 함께 옮긴다(한컴 PDF: 줄 정보 없는 9pt 머리 문단 1440 뒤 표 문단의 저장 자리 1920 이 1440 에).
      // 위로는 얼마든 옮긴다(같은 판 한컴 PDF: 사진을 지운 표의 낡은 sz 11565 아래 저장된 뒤 문단 36800 이 102.8pt 위). 쪽 넘김으로 생긴 차이(수만, 아래로)와
      // 쪽에 걸친 문단은 건드리지 않는다
      if (lsa && (bodyFlow || bodyH === 0)) {
        const segs = elements(lsa).filter(e => ln(e) === "lineseg")
        const vs = segs.map(e => num(e, "vertpos")), v0 = vs[0] ?? 0
        const mono = vs.every((v, i) => i === 0 || v >= vs[i - 1])
        // 다시 짠 끝보다 크게 위라도 옛 자리가 본문 맨 위 근처가 아니고 다시 짠 문단이 시작한 자리보다 아래면 같은 쪽이다. 다시 짠 끝 아래로 옮긴다
        // (rhwp issue8282 tac_picture_square_textbox_left_overlap 한컴 2020 PDF 1쪽: 여섯 줄로 다시 짠 문단 끝 13047, 두 줄 적게 센 "다음 문단" 저장 9847.
        // 쪽 넘김으로 읽어 2쪽이었다). 쪽 아래 붙임 위아래 배치 개체(결재란 꼴)가 든 문단은 옮긴 자리가 그 개체 위에 들 때만이다. 안 들면 저장 자리
        // (되돌림)로 두어 쪽 프리패스가 개체와 함께 다음 쪽으로 보낸다(아차산메아리 게재 요청 공문: 쪽 아래쪽까지 다시 짠 본문 뒤 18380 에 저장된 끝 문단을
        // 그 아래로 옮겨 쪽 아래 결재란 표 27207 이 "붙임" 줄 위에 겹쳤다)
        if (prevReflowed) {
          const d = startV - v0, reserve = bodyH > 0 ? pageBottomReserve(p) : 0, last = segs[segs.length - 1]
          const fitsReserve = reserve <= 0 || !last || startV + vs[vs.length - 1] - v0 + num(last, "vertsize") + num(last, "spacing") <= bodyH - reserve
          cacheShift = mono && v0 > 0 && (d <= STALE_CACHE_SHIFT || (v0 >= STALE_TOP_V && v0 >= reflowRunTop && fitsReserve)) ? d : 0
        }
        else if (cacheShift && (!mono || v0 < lastStored)) cacheShift = 0
        if (segs.length) lastStored = vs[vs.length - 1] + num(segs[segs.length - 1], "vertsize")
        if (cacheShift) shiftParaVert(p, cacheShift)
      }
      prevReflowed = false
      if (lsa) {
        const bottom = cachedParagraphBottom(lsa, bodyFlow)
        if (Number.isFinite(bottom)) {
          cursorV = bottom
          prevSpaceAfter = g?.spaceAfter ?? 0
          const segsL = elements(lsa).filter(e => ln(e) === "lineseg"), lastL = segsL[segsL.length - 1]
          // 쪽 바닥을 넘친 끝 줄 — 한컴은 그 줄을 다음 쪽 맨 위에 그린다(그리기의 넘친 줄 옮기기와 같은 조건). 뒤에 다시 짜는 문단은 새 쪽의
          // 그 줄 아래(줄 높이 + 간격)부터(한컴 PDF: 본문 69786 을 넘은 빈 줄 70746 뒤 줄 정보 없는 문단이 새 쪽 둘째 줄 25.2pt 아래)
          if (bodyFlow && lastL && num(lastL, "vertpos") + num(lastL, "vertsize") > bodyH) { cursorV = num(lastL, "vertsize") + num(lastL, "spacing"); prevSpaceAfter = 0 }
        }
        // 저장 줄 아래로 띄운 위아래 배치 표가 든 글 없는 문단 뒤에 다시 짜는 문단이 오면 그 문단은 표 아래부터, 표가 쪽을 넘으면 다음 쪽 표 나머지 아래
        // (rhwp issue9983 deleted-row 한컴 2024 PDF 6·7쪽: 67678 줄 아래 448 띄운 칸 나눔 표가 7쪽으로 갈리고 줄 정보 없는 "② 이해관계자 의견수렴" 은
        // 7쪽 표 나머지 바로 아래. 저장 줄 바로 뒤 68278 에 짜 6쪽 표 위에 겹치거나 7쪽 바닥에 그렸다)
        const nextQ = nbrBodyP.get(p)?.[1]
        const end = bodyFlow && nextQ && !findChildByLocalName(nextQ, "linesegarray") ? cachedFloatEnd(p, lsa, g?.spaceBefore ?? 0, cursorBefore, bodyH, slack, geomMemo(styles)) : undefined
        if (end && end.page > 0) { cursorV = 0; floatFloor = end.y; zones.length = 0 }
        else if (end) floatFloor = end.y
      }
      continue
    }
    const paraH = res.paraBottom - startV
    if (!prevReflowed) reflowRunTop = startV
    prevReflowed = true
    // 페이지 넘김은 줄 단위다: 줄 vertpos + vertsize 가 본문 높이를 넘으면 그 줄부터 다음 쪽 맨 위(0)에서 이어진다
    // (간격 몫은 넣지 않는다 — 한컴 저장본에서 쪽에 걸친 문단 97개 중 86개, 나머지는 칸 안 쪽 나눔). 문단 첫 줄은 쪽보다 높아도
    // 쪽 중간에서 넘치면 새 쪽 맨 위로(한컴 저장본: 쪽 높이 표 75704 뒤 쪽보다 153 높은 표 문단이 새 쪽 0, 68984 의 표 줄 71603 도 새 쪽 0).
    // 명시적 쪽 나눔(hp:p pageBreak="1" — 한컴 '쪽 나누기' 저장 속성)과 첫 줄부터 넘치는 문단은 문단째 다음 쪽으로.
    // 단 나누기(hp:p columnBreak="1")도 같다 — 새 단 맨 위(다단 문서는 단마다 본문 높이로 쪽처럼 흐른다)
    // 떠 있는 표 바로 뒤 빈 단 나누기 문단은 뒤가 쪽 나누기 문단이거나 구역 끝이면 넘기지 않는다 — 표가 끝난 쪽(단)에 남는다(한컴 저장본: 쪽을 넘는
    // 별표 표 뒤 빈 단 나누기 문단 둘이 41288·28030 으로 같은 쪽, 하나는 구역 끝·하나는 뒤가 쪽 나누기. 단 나누기 문단 249개 중 이 꼴은 이 둘뿐이고
    // 뒤가 쪽 나누기인 다른 둘은 글이 있거나 앞에 표가 없다. 새 쪽으로 옮겨 편람 다시 짠 판에 빈 쪽이 둘 생겼다)
    const [prevQ, nextQ] = nbrBodyP.get(p) ?? []
    const idleColBreak = bodyFlow && !!prevQ && buildPara(prevQ).objs.some(o => o.tag === "tbl" && !o.inline) && (!nextQ || nextQ.getAttribute("pageBreak") === "1") &&
      !Array.from(p.getElementsByTagName("hp:t") as unknown as Element[]).some(t => (t.textContent ?? "").trim() !== "") && !elements(p).some(r => ln(r) === "run" && elements(r).some(o => OBJ_TAGS.has(ln(o))))
    const colBreak = p.getAttribute("columnBreak") === "1" && !idleColBreak
    const explicitBreak = bodyH > 0 && startV > 0 && (p.getAttribute("pageBreak") === "1" || colBreak || !!g?.pageBreakBefore)
    const lines = bodyH > 0 ? elements(findChildByLocalName(p, "linesegarray") ?? p).filter(e => ln(e) === "lineseg") : []
    // 쪽 아래에 붙은 위아래 배치 개체(vertRelTo=PAGE·vertAlign=BOTTOM)는 그 쪽 바닥을 개체 몫만큼 올린다 — 앵커 문단이 그 위에 못 들어가면
    // 문단째(개체와 함께) 다음 쪽으로(한컴 저장본: 결재란 표 26793 이 붙은 끝 문단이 새 쪽 0 에서 시작)
    const reserve = bodyH > 0 ? pageBottomReserve(p) : 0
    // 쪽 아래 각주 영역은 본문 바닥을 올린다 — 이 쪽에 놓인 문단의 각주 + 이 문단의 각주, 구분선 위·아래 간격과 각주 사이 간격 포함
    // (한컴 저장본: 각주 900·2072 둘인 쪽은 본문 71714 − (850 + 567 + 2972 + 283) = 67042 까지, 68136 에 닿는 줄은 다음 쪽)
    const fns = bodyH > 0 ? footNoteHeights(p) : []
    const footArea = (n: number, sum: number): number => (n > 0 ? footSp.above + footSp.below + sum + footSp.between * (n - 1) : 0)
    const fnSum = fns.reduce((a, b) => a + b, 0)
    const limFoot = bodyH - footArea(pageNotes + fns.length, pageFoot + fnSum)
    const lim = Math.min(reserve > 0 ? Math.min(pageLimit, bodyH - reserve) : pageLimit, limFoot)
    // 쪽에서 갈리는 떠 있는 표의 칸 안 각주는 앵커 줄과 함께 세지 않는다 — 표를 행으로 가를 때 행이 놓인 쪽의 각주로 센다
    // (한컴 저장본: 칸 안 각주 6개인 7행 표의 빈 앵커 줄 53532 는 제자리, 표는 행마다 각주 영역을 올리며 갈린다)
    const fnsOwn = fns.length ? footNoteHeights(p, true) : fns, ownSum = fnsOwn.reduce((a, b) => a + b, 0)
    const limOwn = fnsOwn.length < fns.length ? Math.min(reserve > 0 ? Math.min(pageLimit, bodyH - reserve) : pageLimit, bodyH - footArea(pageNotes + fnsOwn.length, pageFoot + ownSum)) : lim
    // 줄마다 쪽 바닥 — 그 줄까지 참조된 각주만 이 쪽 각주 영역에 든다(쪽에 걸친 문단: 뒤 줄의 각주는 다음 쪽)
    const refs = bodyH > 0 && fns.length ? footNoteRefs(p) : []
    const tpOf = (seg: Element): number => num(seg, "textpos")
    const limAt = (i: number): number => {
      if (!refs.length) return lim
      const end = i + 1 < lines.length ? tpOf(lines[i + 1]) : Number.POSITIVE_INFINITY
      // 둘째 줄부터는 그 줄 자신의 각주를 빼고 잰다 — 줄은 들고 각주만 안 들면 줄은 이 쪽, 각주는 다음 쪽(아래)
      const inn = refs.filter(([, at]) => at < (i > 0 ? tpOf(lines[i]) : end))
      const base = reserve > 0 ? Math.min(pageLimit, bodyH - reserve) : pageLimit
      return Math.min(base, bodyH - footArea(pageNotes + inn.length, pageFoot + inn.reduce((a, [h]) => a + h, 0)))
    }
    // 줄 바닥이 쪽 바닥과 같으면 넘친 것으로 본다(+1) — 저장본에 본문 높이에서 딱 끝나는 줄은 없고, 그런 줄은 다음 쪽 맨 위(한컴 저장본: 68718 + 1300 = 70018 인 줄이 새 쪽 0)
    const lineBottom = (seg: Element): number => num(seg, "vertpos") + num(seg, "vertsize") + (reserve > 0 ? num(seg, "spacing") : 0) + 1
    let firstOver = lines.length > 0 && startV > 0 && lineBottom(lines[0]) > (limOwn !== lim ? limOwn : limAt(0))
    // 글머리표 빈 호스트의 줄은 표 아래 — 넘침은 줄이 아니라 표(행 나눔)로 본다
    const BUH = bodyH > 0 && bulletEmptyHost(p, g)
    if (firstOver && BUH) firstOver = false
    let hidden = false
    if (firstOver && hideFirstEmpty && lines.length === 1 && hidPrev < 2) {
      const pm = buildPara(p)
      if (pm.objs.length === 0 && !pm.chars.some(c => c.ch.trim() !== "")) { firstOver = false; hidden = true }
    }
    /** 줄 단위 쪽 넘김으로 뒤 줄들이 옮겨 간 양(음수) — 0 이면 쪽이 안 나뉘었다 */
    let off = 0
    // 넘치는 첫 줄 번호 — 외톨이줄 보호면 쪽 끝 첫 줄 하나만 남기지 않고(문단째), 다음 쪽에 마지막 줄 하나만 보내지 않는다(한 줄 앞에서)
    let cut = -1
    if (!explicitBreak && !firstOver && lines.length > 1) {
      cut = lines.findIndex((seg, i) => i > 0 && lineBottom(seg) > limAt(i) && num(seg, "vertsize") <= bodyH)
      if (cut > 0 && g?.widowOrphan && lines.length >= 3 && cut === lines.length - 1) cut--
    }
    // 외톨이줄 보호로 첫 줄만 남거나, 문단 보호(keepLines)면 쪽에 걸치지 않고 문단째 넘긴다
    const orphan = (cut === 1 && !!g?.widowOrphan) || (cut > 0 && !!g?.keepLines)
    /** cut 번째 줄부터 다음 쪽 맨 위로 — 그 뒤에도 쪽 바닥을 넘는 줄마다 또 다음 쪽. 뒤 줄들이 옮겨 간 양(음수)을 돌려준다 */
    const splitFrom = (segs: Element[], cut: number): number => {
      let o = 0
      for (let i = cut; i < segs.length; i++) {
        const seg = segs[i]
        let vp = num(seg, "vertpos") + o
        const vs = num(seg, "vertsize")
        if (i === cut || (vp > 0 && vp + vs > bodyH && vs <= bodyH)) { o -= vp; vp = 0; carryZones(zones, bodyH, areaW === counter.bodyW, nextColumn(false)) }
        seg.setAttribute("vertpos", String(vp))
      }
      return o
    }
    /** 새 쪽 맨 위로 옮긴 문단도 그 쪽 바닥을 넘는 줄부터 다시 쪽을 나눈다 (한컴 저장본: 쪽 나누기 문단에 쪽 크기 그림 둘 → 두 줄 모두 vertpos 0) */
    const splitMoved = (): number => {
      const segs = elements(findChildByLocalName(p, "linesegarray") ?? p).filter(e => ln(e) === "lineseg")
      const c = segs.findIndex((seg, i) => i > 0 && num(seg, "vertpos") > 0 && lineBottom(seg) > bodyH && num(seg, "vertsize") <= bodyH)
      return c > 0 ? splitFrom(segs, c) : 0
    }
    // 글 있는 앵커 문단의 어울림 나눔 표도 옆에 글 들 틈이 남으면 빈 앵커 문단(아래)처럼 쪽마다 그 틈을 표가 끝나는 쪽까지 잇는다. 문단 줄을
    // 쪽으로 가르기 전에 잇는다. 종전엔 틈 영역을 한 쪽만 옮겨(표 높이만큼) 셋째 쪽부터 뒤 문단이 온 폭으로 표 위에 그려졌다(60차 리뷰)
    if (!explicitBreak && !firstOver && !orphan) textAnchorStrip(p, zonesBefore, startV - (g?.spaceBefore ?? 0), limOwn, { n0: pageNotes + fnsOwn.length, s0: pageFoot + ownSum, area: footArea })
    if (cut > 0 && !orphan) off = splitFrom(lines, cut)
    if (explicitBreak || firstOver || orphan || (bodyH > 0 && startV > 0 && lines.length === 0 && res.paraBottom > bodyH && paraH <= bodyH)) {
      // 다음 쪽으로 옮기는 문단이 옛 자리에서 넣은 제 개체 영역은 버린다 — 새 쪽에서 다시 조판하면 새 자리에 다시 생긴다(남기면 넘어간 개체로 새 쪽 위를 막는다.
      // 한컴 PDF: 쪽 나누기 빈 문단의 어울림 표 55942 가 새 쪽 맨 위, 줄도 0)
      const own = zones.length > zonesBefore
      zones.length = zonesBefore
      const samePage = nextColumn(p.getAttribute("pageBreak") === "1" || !!g?.pageBreakBefore)
      if (zones.length || own) {
        // 앞 쪽의 어울림 개체는 새 쪽 줄을 좁히지 않는다 — 비우고 새 쪽 상단에서 다시 조판(쪽 바닥을 넘어 옮겨지는 개체만 남긴다)
        carryZones(zones, bodyH, areaW === counter.bodyW, samePage)
        const lsa = findChildByLocalName(p, "linesegarray")
        if (lsa) p.removeChild(lsa)
        const zb = zones.length
        const sb0 = g?.spaceBefore ?? 0
        let moveRes = reflowPara(p, doc, styles, areaW, sb0, mode, zones, new Map([...numsBefore].map(([k, v]) => [k, v.slice()])), true, bodyH)! // 번호는 이미 셌다 — 센 직전 상태로 다시
        // 옮겨 온 개체 띠에 밀린 첫 줄이면 앵커 표도 그 아래로(위 띠 규칙과 같다)
        const lsaM = findChildByLocalName(p, "linesegarray"), sM = lsaM ? elements(lsaM).find(e => ln(e) === "lineseg") : undefined
        const vM = sM ? num(sM, "vertpos") : sb0
        if (vM > sb0 && zones.slice(0, zb).some(z => z.left <= -1e8 && z.bottom === vM && z.top < vM) && hasTbFloat(p)) {
          p.removeChild(lsaM!); zones.length = zb
          moveRes = reflowPara(p, doc, styles, areaW, vM, mode, zones, new Map([...numsBefore].map(([k, v]) => [k, v.slice()])), true, bodyH)!
        }
        textAnchorStrip(p, zb, 0, bodyH)
        cursorV = moveRes.paraBottom + splitMoved()
        // 새 쪽 맨 위로 옮긴 글 없는 문단의 어울림 표가 그 쪽보다 길면 그 쪽부터 행 단위로 나눈다
        if (bodyH > 0 && squareTableOver(p, 0, bodyH)) {
          const split2 = splitFloatTableRemainder(p, 0, bodyH, bodyH, styles)
          // 표 옆에 글 들 틈(1440 이상)이 남으면 뒤 문단은 쪽마다 그 틈에 흐르고, 다음 쪽 띠는 표가 끝나는 자리까지(carry)
          // (한컴 저장본: 폭 48053 어울림 표 옆 틈 2699 에 빈 문단이 첫 쪽 39줄·다음 쪽 36줄, 그 뒤 문단이 표 아래 63216)
          const strip = split2 !== undefined ? stripZone(zones.slice(zb), bodyH, areaW) : undefined
          if (strip) carryStrip(strip, splitTurnsLast, split2!, bodyH)
          else if (split2 !== undefined) { cursorV = 0; floatFloor = split2; zones.length = 0; splitPage = true }
        }
      } else {
        // 새 페이지 상단으로 이동 → 프리패스가 vertpos 역행 감지. 문단 위 간격은 새 쪽에서도 남는다(한컴 저장본: 새 쪽 첫 줄 vertpos = prev 1200)
        const top = g?.spaceBefore ?? 0
        shiftParaVert(p, top - startV)
        cursorV = paraH + top + splitMoved()
        // 새 쪽으로 옮겨서도 쪽보다 높으면(쪽 나누기 문단의 긴 떠 있는 표) 그 표를 그 쪽부터 나눈다
        if (bodyH > 0 && (top + paraH > bodyH || squareTableOver(p, top, bodyH))) {
          const split2 = splitFloatTableRemainder(p, top, bodyH, bodyH, styles)
          if (split2 !== undefined) { cursorV = 0; floatFloor = split2; zones.length = 0; splitPage = true }
        }
        // 앞 문단이 '다음 문단과 함께'면 그 문단도 새 쪽으로 — 앞 문단을 새 쪽 위에 두고 이 문단을 그 아래로
        if (prevPlaced?.keepWithNext && prevPlaced.startV > prevPlaced.top) {
          shiftParaVert(prevPlaced.p, prevPlaced.top - prevPlaced.startV)
          const base = prevPlaced.top + prevPlaced.h + prevPlaced.spaceAfter
          shiftParaVert(p, base)
          cursorV += base
        }
      }
    } else {
      cursorV = (res.floatFloor > 0 && off === 0 ? res.textBottom : res.paraBottom) + off
      if (res.floatFloor > 0 && off === 0) floatFloor = res.floatFloor
      // 글 없는 앵커 문단의 떠 있는 위아래 배치 표가 쪽 바닥을 넘으면 행 단위로 다음 쪽으로 나뉜다 — 다음 문단은 다음 쪽의 남은 행 아래
      // (한컴 저장본: 1쪽에 행 바닥 + outMargin 아래가 본문 높이 안에 드는 22행, 2쪽에 8행 × 1482 + 141 = 다음 문단 vertpos 11997)
      // 표는 문단 위 여백 앞에서 가른다 — 글머리표 빈 호스트 경로와 같다(한컴 저장본: 위 여백 500 문단의 2행 칸 안 나눔 표의 첫 조각
      // 11,058(= 저장 표 높이 12,840 − 앞 행 1,782)은 위 여백 앞에서 재야 쪽 바닥 안에 든다)
      const split = bodyH > 0 && off === 0 && (res.paraBottom > lim || squareTableOver(p, startV, lim)) ? splitFloatTableRemainder(p, startV - (g?.spaceBefore ?? 0), limOwn, bodyH, styles, false, { n0: pageNotes + fnsOwn.length, s0: pageFoot + ownSum, area: footArea }) : undefined
      // 오프셋 둔 표가 첫 행부터 안 들어 통째로 다음 쪽 맨 위로 가면(다음 쪽에 다 들 때) 이 쪽은 표 자리부터 띠 — 그 위에 드는 뒤 글은 이 쪽에 남고,
      // 다음 쪽 글은 그 표 아래에서(한컴 저장본: 오프셋 3022 그림 표 23062 의 빈 앵커 59941 뒤 문단 61941 은 제자리, 그다음은 새 쪽 23628 = 283 + 23062 + 283)
      const tEl = split !== undefined && splitWhole ? m0Objs(p) : undefined
      const tVo = tEl ? num(findChildByLocalName(tEl, "pos"), "vertOffset") : 0
      const tOm = tEl ? findChildByLocalName(tEl, "outMargin") : null
      // 옆에 글 들 틈(1440 이상)이 남은 어울림 표가 이 쪽에서 갈리면 뒤 문단은 새 쪽 맨 위로 옮긴 앵커 문단(위)처럼 쪽마다 그 틈에 흐른다.
      // 셋 이상 쪽에 걸치면 가운데 쪽은 온 높이로 막는다(#319: 넷째 쪽에서 끝나는 표 뒤 문단을 넷째 쪽 표 아래 자리로 잡아, 쪽 나눔은 한 쪽만
      // 넘긴 둘째 쪽 표 위에 겹쳤다. 한컴 저장본: 옆 틈 1806 인 네 쪽 표의 빈 앵커 줄 1440 뒤 빈 문단 4660·6900 이 첫 쪽 표 옆 틈)
      // 위아래 배치 개체가 함께 든 문단과 다단(새 단으로 영역을 옮기지 않는다)은 종전대로 뒤 문단을 마지막 쪽 표 아래로.
      // 첫 행부터 안 들어 표째 다음 쪽으로 간 표도 같다: 이 쪽은 막지 않고 다음 쪽부터 틈을 잇는다(60차 리뷰: 표 끝 쪽 아래 자리로 잡은 뒤 문단을
      // 쪽 나눔은 옆 자리가 있다고 보고 밀지 않아 둘째·셋째 쪽 표 위에 겹쳤다)
      const strip = split !== undefined && splitMovedLast && areaW === counter.bodyW && !hasTbFloat(p) ? stripZone(zones.slice(zonesBefore), bodyH, areaW) : undefined
      if (tEl && tVo > 0 && tVo < 2 ** 31 && num(tOm, "top") + measureTableHeight(tEl) + num(tOm, "bottom") <= bodyH) {
        const tTop = startV - (g?.spaceBefore ?? 0) + tVo
        zones.push({ top: tTop, bottom: Math.max(bodyH + 1, tTop + 1), left: -1e9, right: 1e9, flow: "BOTH_SIDES", carry: split })
        floatFloor = 0; cursorV = res.textBottom
      } else if (strip) carryStrip(strip, splitTurnsLast, split!, bodyH, !!tEl)
      else if (split !== undefined && splitMovedLast) {
        cursorV = 0; floatFloor = split; zones.length = 0; splitPage = true
        // 줄이 표 아래에 있는 호스트(글머리표 빈 문단)는 줄도 마지막 쪽의 표 나머지 아래로
        const own = BUH ? elements(findChildByLocalName(p, "linesegarray") ?? p).filter(e => ln(e) === "lineseg") : []
        if (own.length) {
          const d = split - num(own[0], "vertpos")
          for (const sg of own) sg.setAttribute("vertpos", String(num(sg, "vertpos") + d))
          cursorV = res.textBottom + d; floatFloor = 0
        }
      }
      // 글 있는 앵커 문단도 옆에 글 들 폭이 없는 어울림 나눔 표가 쪽 바닥을 넘으면 행 단위로 나뉘고, 문단 글은 마지막 쪽의 표 아래로 간다
      // (한컴 저장본: 폭 47903 표가 다음 쪽에서 끝난 뒤 앵커 글 줄이 표 바닥 아래, 다음 문단도 그 아래)
      else if (bodyH > 0 && off === 0 && squareTableOver(p, startV, lim, true, areaW, g)) {
        const split3 = splitFloatTableRemainder(p, startV, lim, bodyH, styles, true)
        const lsa = findChildByLocalName(p, "linesegarray")
        const own = lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []
        // 글 줄이 표 위끝(문단 위 + 세로 오프셋 + 바깥 여백 위)보다 위에서 끝나면 글은 제자리, 다음 문단만 마지막 쪽의 표 나머지 아래로
        // (한컴 저장본: 오프셋 2829 어울림 36행 표의 앵커 글 한 줄 41803 은 첫 쪽 제자리, 다음 문단은 셋째 쪽 표 나머지 아래 29276)
        const sq = m0Objs(p), sqPos = sq ? findChildByLocalName(sq, "pos") : null
        const sqVo = num(sqPos, "vertOffset"), sqTop = startV + Math.max(0, sqVo >= 2 ** 31 ? sqVo - 2 ** 32 : sqVo) + num(sq ? findChildByLocalName(sq, "outMargin") : null, "top")
        if (split3 !== undefined && sq && own.length && own.every(sg => num(sg, "vertpos") + num(sg, "vertsize") <= sqTop)) {
          cursorV = 0; floatFloor = split3; zones.length = 0; splitPage = true
        } else if (split3 !== undefined && own.length) {
          const d = split3 - num(own[0], "vertpos")
          for (const sg of own) sg.setAttribute("vertpos", String(num(sg, "vertpos") + d))
          cursorV = res.textBottom + d; zones.length = 0; splitPage = true
        }
      }
      // 글 있는 문단의 띠(글 아래 오프셋) 위아래 배치 표가 쪽 바닥을 넘으면 행 단위로 나뉜다 — 문단 글은 제자리(띠 위), 다음 문단은 마지막 쪽의 표 아래
      // (한컴 저장본: 오프셋 2636 표의 앵커 "조직 및 인력" 7100 은 제자리, 다음 문단은 다음 쪽 표 나머지 아래 68152). 넘침은 칸 내용 높이로 본다(묵은 칸 높이는 안 봄)
      else if (bodyH > 0 && off === 0 && bandTableOver(p, startV - (g?.spaceBefore ?? 0), lim)) {
        const BU = BUH
        const split4 = splitFloatTableRemainder(p, startV - (g?.spaceBefore ?? 0), BU ? limOwn : lim, bodyH, styles, true, BU ? { n0: pageNotes + fnsOwn.length, s0: pageFoot + ownSum, area: footArea } : undefined)
        if (split4 !== undefined) {
          cursorV = 0; floatFloor = split4; zones.length = 0; splitPage = true
          const own = BU && splitMovedLast ? elements(findChildByLocalName(p, "linesegarray") ?? p).filter(e => ln(e) === "lineseg") : []
          if (own.length) {
            const d = split4 - num(own[0], "vertpos")
            for (const sg of own) sg.setAttribute("vertpos", String(num(sg, "vertpos") + d))
            cursorV = res.textBottom + d; floatFloor = 0
          }
        }
      }
    }
    // 쪽 바닥 아래에 감춘 빈 문단은 높이를 차지하지 않는다 — 커서·아래 간격을 그 문단 앞 그대로 둔다
    // (한컴 저장본: 감춘 빈 문단이 이어지면 56197·56197 처럼 겹치고, 위 간격 800 인 감춘 문단 55899 뒤 위 간격 0 문단은 55099)
    const keepCursor = hidden && !explicitBreak
    hidPrev = hidden ? hidPrev + 1 : 0
    prevPlaced = off === 0 && !(explicitBreak || firstOver || orphan) ? { p, startV, top: g?.spaceBefore ?? 0, h: paraH, spaceAfter: res.spaceAfter, keepWithNext: !!g?.keepWithNext } : undefined
    // 새 쪽으로 넘어갔으면 바닥을 되돌리고, 이 문단의 쪽 아래 개체가 있는 쪽이면 그 몫을 남긴다
    const moved = explicitBreak || firstOver || orphan || off !== 0
    pageLimit = reserve > 0 ? bodyH - reserve : moved ? bodyH : Math.min(pageLimit, reserve > 0 ? bodyH - reserve : pageLimit)
    if (moved && refs.length && cut > 0 && !orphan && !explicitBreak && !firstOver) {
      // 쪽에 걸친 문단: 넘어간 줄의 각주만 새 쪽 각주
      // 쪽 끝 줄의 각주가 그 줄과 함께 안 들면(줄만 남았으면) 그 각주도 다음 쪽
      // (한컴 저장본: 각주 900 참조 줄 68915 는 각주 영역 850 + 567 + 900 과 함께 본문 71714 에 안 들지만 그 쪽 끝 줄로 남는다)
      const lastKept = lines[cut - 1], fromKept = tpOf(lastKept)
      const keptRefs = refs.filter(([, at]) => at >= fromKept && at < tpOf(lines[cut]))
      const before = refs.filter(([, at]) => at < fromKept)
      const pushed = keptRefs.length && cut > 1 && lineBottom(lastKept) > bodyH - footArea(pageNotes + before.length + keptRefs.length, pageFoot + [...before, ...keptRefs].reduce((a2, [h]) => a2 + h, 0))
      const from = pushed ? fromKept : tpOf(lines[cut]), mv = refs.filter(([, at]) => at >= from)
      pageNotes = mv.length; pageFoot = mv.reduce((a, [h]) => a + h, 0)
      pageNotes += carryNotes; pageFoot += carryFoot; carryNotes = 0; carryFoot = 0
    } else if (moved) {
      // 앞 쪽 각주가 그 쪽 내용 바닥 아래에 다 안 들면 남는 몫은 다음 쪽 각주 영역으로 이어진다(본문이 먼저 — 각주 많은 표가 그 쪽에 다 들고,
      // 한컴 저장본: 칸 안 각주 18개 표 다음 쪽은 본문이 30000 근처에서 끊긴다)
      {
        const prevBottom = off !== 0 && cut > 0 ? num(lines[cut - 1], "vertpos") + num(lines[cut - 1], "vertsize") : contentBottom
        const excess = footArea(pageNotes, pageFoot) - (bodyH - prevBottom)
        if (excess > 0 && pageNotes > 0) { carryNotes += 1; carryFoot += excess }
      }
      pageNotes = fns.length + carryNotes; pageFoot = fnSum + carryFoot; carryNotes = 0; carryFoot = 0
    } else if (splitPage) { pageNotes = splitNotesLast.n; pageFoot = splitNotesLast.s; carryNotes = 0; carryFoot = 0 } else {
      // 쪽 끝 줄이 제 각주와 함께 안 드는데 문단이 그 쪽에서 끝났으면 그 각주는 다음 쪽 각주 영역으로 넘어간다
      const last = lines[lines.length - 1]
      const lastRefs = last && lines.length > 1 ? refs.filter(([, at]) => at >= tpOf(last)) : []
      const lastSum = lastRefs.reduce((a, [h]) => a + h, 0)
      if (lastRefs.length && lineBottom(last) > bodyH - footArea(pageNotes + fns.length, pageFoot + fnSum)) {
        pageNotes += fns.length - lastRefs.length; pageFoot += fnSum - lastSum; carryNotes += lastRefs.length; carryFoot += lastSum
      } else { pageNotes += fns.length; pageFoot += fnSum }
    }
    {
      const lsa2 = findChildByLocalName(p, "linesegarray"), segs2 = lsa2 ? elements(lsa2).filter(e => ln(e) === "lineseg") : [], lastSeg = segs2[segs2.length - 1]
      const lb = lastSeg ? num(lastSeg, "vertpos") + num(lastSeg, "vertsize") : 0
      contentBottom = splitPage ? floatFloor : keepCursor ? contentBottom : Math.max(lb, res.floatFloor > 0 && off === 0 ? floatFloor : 0)
    }
    splitPage = false
    if (keepCursor) cursorV = cursorBefore
    else prevSpaceAfter = res.spaceAfter
    counter.n++
  }
}

/**
 * section root의 조판 캐시 없는 문단에 linesegarray를 합성 주입한다(표 셀 재귀 포함).
 * 반환: 합성한 문단 수. tick 은 문단마다 부른다(던지면 거기서 멈춘다).
 * (Phase 2~3: 최상위 텍스트 + 표 셀 내부. 개체 밀어내기·자동 페이지 분할은 후속.)
 */
export function reflowSection(
  root: Element,
  styles: RenderStyles,
  geom: ReflowGeom,
  mode: WrapMode = "keep",
  tick?: () => void,
): number {
  const doc = root.ownerDocument as unknown as Document
  // 줄을 저장한 미주는 단을 넘긴 자리도 적혀 있다: 다시 흘리지 않는다
  const saved = new Set(Array.from(root.getElementsByTagName("hp:endNote") as unknown as Element[]).map(en => findChildByLocalName(en, "subList"))
    .filter(sub => sub && elements(sub).every(q => ln(q) !== "p" || findChildByLocalName(q, "linesegarray"))))
  // 미주는 구역 끝에 모여 놓인다 — 폭은 구역 끝의 단 폭(중간에 2단으로 바뀐 구역의 미주 lineseg 폭 = 그 단 폭)
  let endNoteW: number | undefined
  for (const p of elements(root)) if (ln(p) === "p") endNoteW = columnWidthIn(p, geom.BODY_W) ?? endNoteW
  const counter: FlowCounter = { n: 0, bodyW: geom.BODY_W, endNoteW, nums: new Map(), tick }
  reflowBlockFlow(root, doc, styles, geom.BODY_W, mode, counter, geom.BODY_H, geom.slack)
  if (geom.BODY_H > 0) flowEndNotes(root, geom.BODY_H, saved)
  return counter.n
}

/**
 * 구역 끝 미주를 단(쪽) 높이로 흘린다 — 미주 줄은 미주 첫 줄 기준(0)으로 적히고, 단 바닥을 넘는 줄부터 다음 단 맨 위 0 에서 다시 센다.
 * 미주는 본문 끝 줄 바닥 + 구분선 위·아래 간격에서 시작하고, 미주 사이는 앞 미주 끝 줄 바닥 + 미주 사이 간격
 * (한컴 저장본: 2단 시험지 해설 미주 46개, 단 높이 75117·미주 사이 1984 로 흘리면 단 넘김 902곳 중 894곳이 맞는다)
 */
function flowEndNotes(root: Element, bodyH: number, saved: Set<Element | null>): void {
  const notes: Element[] = []
  let last: Element | undefined
  for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    const lsa = findChildByLocalName(p, "linesegarray"), segs = lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []
    if (segs.length) last = segs[segs.length - 1]
    for (const run of elements(p)) if (ln(run) === "run") for (const ctrl of elements(run)) if (ln(ctrl) === "ctrl") {
      // 렌더(endNoteLayout)와 같은 미주 — 지워진 변경 추적 미주는 뺀다
      const en = findChildByLocalName(ctrl, "endNote"), sub = en && !isDeletedControl(en) ? findChildByLocalName(en, "subList") : null
      if (sub) notes.push(sub)
    }
  }
  if (!notes.length || !last) return
  const pr = findFirst(root, "endNotePr"), sp = pr ? findChildByLocalName(pr, "noteSpacing") : null
  let y = num(last, "vertpos") + num(last, "vertsize") + num(sp, "aboveLine", 0) + num(sp, "belowLine", 567)
  /** 단 바닥을 넘어 다음 단 맨 위로 옮겨 간 개체 몫 — 다음 단 첫 줄은 그 아래에서 */
  let pend = 0
  notes.forEach((sub, ni) => {
    if (ni > 0) y += num(sp, "betweenNotes", 283)
    // 첫 단 조각은 미주 첫 줄 기준(off = 미주 시작 자리), 단을 넘긴 뒤로는 그 단 맨 위 기준
    let base = y, off = y, shift = 0
    if (saved.has(sub)) {
      let prev: [number, number] = [Number.NEGATIVE_INFINITY, 0]
      for (const q of elements(sub)) if (ln(q) === "p") for (const seg of elements(findChildByLocalName(q, "linesegarray")!)) if (ln(seg) === "lineseg") {
        const at: [number, number] = [num(seg, "vertpos"), num(seg, "horzpos")], h = num(seg, "textheight")
        if (carriedOver(at, prev)) base = 0
        else if (base + at[0] + h > bodyH) base = -at[0]
        prev = at
        y = base + at[0] + h
      }
      return
    }
    // 단 바닥을 넘는 위아래 배치 개체는 칸 안 나눔처럼 다음 단 맨 위로 옮겨 가고 이 단의 뒤 글은 개체에 밀리지 않는다(한컴 저장본: 그림 11694 뒤 줄이
    // 앞 줄 + 1352 에 그대로). 칸 안 나눔(CELL) 표는 드는 행만 남기고 나머지 행 + 바깥 위아래 여백이 다음 단 맨 위 — 뒤 글은 그 아래
    // (한컴 저장본: 3행 표의 첫 행 1182 가 단 바닥에 남고 다음 단 첫 줄 283 + 1182 + 1407 + 283 = 3155)
    let forced: { at: number; rem: number } | undefined
    const floats = subFloatBottoms(sub), done = new Set<SubFloat>()
    for (const q of elements(sub)) {
      if (ln(q) !== "p") continue
      const lsa = findChildByLocalName(q, "linesegarray")
      for (const seg of lsa ? elements(lsa) : []) {
        if (ln(seg) !== "lineseg") continue
        const raw0 = num(seg, "vertpos"), vs = num(seg, "vertsize")
        for (const f of floats) {
          if (done.has(f) || raw0 < f.bottom) continue
          done.add(f)
          if (!(base + f.lineBottom - shift <= bodyH && base + f.bottom - shift > bodyH)) continue
          if (f.rows?.length && f.el?.getAttribute("pageBreak") === "CELL") {
            let yy = base + f.bottom - f.carry - shift + f.outT!, k = 0
            while (k < f.rows.length && yy + f.rows[k] <= bodyH) yy += f.rows[k++]
            if (k === f.rows.length) continue
            forced = { at: f.bottom, rem: f.outT! + f.rows.slice(k).reduce((a, b) => a + b, 0) + f.outB! }
            continue
          }
          shift += f.bottom - f.hostEnd; pend = Math.max(pend, f.carry)
        }
        const raw = raw0 - shift
        let v = base + raw
        if (forced && raw0 >= forced.at) { base = forced.rem - forced.at + shift; v = base + raw; off = 0; forced = undefined }
        else if (v + vs > bodyH && v > 0) { base = pend - raw; v = pend; off = 0; pend = 0 }
        seg.setAttribute("vertpos", String(v - off))
        y = v + vs
      }
    }
  })
}
