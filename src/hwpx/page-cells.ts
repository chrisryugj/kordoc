/**
 * HWPX 쪽 경계 프리패스(page-boundary.ts)가 쓰는 칸 줄 되돌림 읽기: 칸 안 쪽 나눔 수, 칸 직접 문단 쪽(cellParaPages), 빈 꼬리 조각(tailSpills),
 * 문단 안 글자처럼 놓은 개체 자리.
 */

import { buildPara } from "../render/para-model.js"
import { bandBreaks, endsPageAt, type CellParaPage } from "../hwp-table-page.js"
import { childElements, linesegsOf, localName, numAttr, OBJECT_TAGS, paraText } from "./page-dom.js"

/** 칸 앞 줄의 vertpos·가로 위치·끝(vertpos + 줄 높이 + 간격. 간격 음수로 그 자리에서 끝난 빈 줄은 자리를 차지하지 않는다) */
interface PrevSeg { v: number; h: number; end: number }
const firstSeg = (): PrevSeg => ({ v: Number.NEGATIVE_INFINITY, h: 0, end: 0 })

/**
 * 칸 줄이 쪽을 넘어 되돌아갔나 보고 prev 를 이 줄로 옮긴다. vertpos 가 줄었거나, same 이면 자리를 차지한 앞 줄과 같은 vertpos 가 같거나 왼쪽
 * 가로 위치에서 다시 왔다: 첫 줄(vertpos 0)만 앞 쪽에 남기고 가른 칸은 다음 쪽 첫 줄도 0 이다(렌더러 cellLineBoxes 의 같은 vertpos 판정을 좁힌 것. rhwp issue1891
 * 한컴 2020 인쇄본: 쪽 바닥에 "1. 출입문 손잡이" 한 줄만 남은 칸). 줄 높이 0 인 줄은 자리를 차지하지 않는다(줄을 모두 0 높이로 적은 캐시)
 */
function rolledBack(s: Element, prev: PrevSeg, same: boolean): boolean {
  const v = numAttr(s, "vertpos"), h = numAttr(s, "horzpos")
  const vs = numAttr(s, "vertsize")
  const back = v < prev.v || (same && v === prev.v && h <= prev.h && prev.end > v && vs > 0)
  prev.v = v
  prev.h = h
  prev.end = v + vs + numAttr(s, "spacing")
  return back
}

/** 문단 안에 글자처럼 놓은 개체(표·그림·도형·수식 등)가 있나. 글이 비어도 줄 높이를 차지한다 */
export function hasInlineObject(p: Element): boolean {
  for (const r of childElements(p)) if (localName(r) === "run") for (const o of childElements(r)) {
    if (!OBJECT_TAGS.has(localName(o))) continue
    if (childElements(o).find(e => localName(e) === "pos")?.getAttribute("treatAsChar") === "1") return true
  }
  return false
}

/**
 * 문단 안 글자처럼 놓은 개체(표·그림·도형·수식 등)마다 글자 자리와 표 행 수(표가 아니면 0), 줄마다 시작 글자 자리. 글자 자리는 렌더 문단
 * 모형(buildPara)으로 센다: 탭·제목 차례 표시·글자 겹치기·양식 개체도 lineseg textpos 의 칸을 차지하고, 구역 첫 문단 둘째 줄부터 구역·단
 * 정의 칸을 빼고 저장한 textpos 도 거기서 고쳐 읽는다
 */
export function inlineObjectSlots(p: Element): { objs: Array<{ el: Element; pos: number; rows: number }>; starts: number[] } {
  const objs: Array<{ el: Element; pos: number; rows: number }> = []
  const model = buildPara(p, (c, pos) => {
    if (!OBJECT_TAGS.has(localName(c)) || childElements(c).find(e => localName(e) === "pos")?.getAttribute("treatAsChar") !== "1") return
    let rows = 0
    if (localName(c) === "tbl") {
      rows = numAttr(c, "rowCnt")
      for (const tr of childElements(c)) if (localName(tr) === "tr") for (const tc of childElements(tr)) {
        if (localName(tc) !== "tc") continue
        const k = childElements(tc)
        const a = k.find(e => localName(e) === "cellAddr"), sp = k.find(e => localName(e) === "cellSpan")
        if (a) rows = Math.max(rows, numAttr(a, "rowAddr") + Math.max(1, sp ? numAttr(sp, "rowSpan") : 1))
      }
    }
    objs.push({ el: c, pos, rows })
  })
  return { objs, starts: model.segs.map(s => s.textpos) }
}

/**
 * 칸 직접 문단의 줄마다 되돌림(rolledBack). 같은 vertpos 는 글이나 글자처럼 놓은 개체가 있는 문단의 첫 줄(또는 글자처럼 놓은 개체가 있는
 * 문단이면 둘째 줄부터라도 앞 줄이 자리를 차지한 뒤 쪽 맨 위 vertpos=0 에서 다시 시작하는 줄)만 본다: 한 자리에 겹쳐 저장한 빈 문단(rhwp 86712
 * 조문 대비표 칸: 빈 문단 수백 개가 모두 0), 칸 첫 문단이 아닌 단 정의(colPr) 문단(줄을 0 부터 다시 센다. 렌더러 startsColumnZone, 보도자료
 * 글자처럼 놓은 1칸 표)은 쪽 나눔이 아니다. 개체 없는 글 문단의 둘째 줄 vertpos=0(첫 줄만 쪽 바닥에 남긴 행)은 textZero 일 때만 센다(zeroTextBreaks).
 * strict(행 높이 흐름이 있는 칸)면 같은 vertpos 는 글자처럼 놓은 개체 문단만 본다: 글 줄을 0 에 다시 적은 칸은 같은 쪽이지만(별표 "3. 인력"),
 * 앞 글 줄과 같은 0 에 놓인 개체 줄은 다음 쪽이다(rhwp issue5966 "다. - 1. 구입강제" 뒤 글자처럼 놓은 표, 한컴 2020 PDF 126쪽)
 */
function paraBacks(p: Element, prev: PrevSeg, strict = false, textZero = false): boolean[] {
  const zone = prev.v > Number.NEGATIVE_INFINITY && childElements(p).some(r => localName(r) === "run"
    && childElements(r).some(c => localName(c) === "ctrl" && childElements(c).some(e => localName(e) === "colPr")))
  const obj = hasInlineObject(p)
  const same = !zone && (strict ? obj : paraText(p).trim() !== "" || obj)
  // 개체 없는 글 문단의 0, 0 줄(textZero): 첫 줄이 이미 되돌아간 0 이면 둘째 0 은 같은 쪽 나눔이다
  const out: boolean[] = []
  for (const s of linesegsOf(p)) out.push(rolledBack(s, prev, same && (!out.length || ((obj || (textZero && !out[0])) && numAttr(s, "vertpos") === 0))))
  return out
}

/** 셀 직접 문단 흐름의 vertpos 리셋 수 — 중첩 표의 문단은 세지 않는다 */
function cellFlowResets(subList: Element, textZero = false): number {
  const prev = firstSeg()
  let resets = 0
  for (const p of childElements(subList)) {
    if (localName(p) !== "p") continue
    resets += paraBacks(p, prev, false, textZero).filter(Boolean).length
  }
  return resets
}

/**
 * 칸 안에서 쪽을 넘는(줄 vertpos 되돌림) 칸의 직접 문단마다 쪽: 행이 시작하는 쪽 + 그 문단 첫 줄 앞의 되돌림 수 (#373).
 * 행 시작 쪽은 앞 행들의 되돌림(행마다 한 행 칸 중 최댓값)을 더한 값. 칸 글을 문단으로 풀 때(틀 표 풀기) 문단이 놓인 쪽이다.
 * 문단 안 글자처럼 놓은 개체(표·그림·도형)도 놓인 줄의 쪽을 ctrlPages(표는 rowPages 도)에 함께 달아 뒤 쪽으로 넘어간 개체가 앞 문단 쪽에
 * 붙지 않게 한다.
 * rowStart(행 높이로 흘린 행 시작 쪽 차이)를 주면 행 시작 쪽은 그 값이고, vertpos 가 줄어든 되돌림만 세어 그 수가 행 최댓값과 같은 한 행 칸만
 * 낸다(되돌림이 적은 칸은 쪽을 넘은 중첩 표 뒤처럼 되돌아가지 않은 쪽 나눔이 있을 수 있다. 행 사이 쪽 나눔은 되돌림에 없다. 같은 vertpos 는
 * 행 높이 흐름이 더 낫다: 별표 칸 "3. 인력" 뒤 0 에 다시 적은 줄이 한컴 PDF 에서는 같은 쪽)
 */
export function cellParaPages(
  tbl: Element,
  base: number,
  out: Map<Element, CellParaPage[]>,
  rowPages: Map<Element, number[]>,
  ctrlPages: Map<Element, number>,
  rowStart?: number[],
  textZero = false,
  /** 흘린 행 끝 쪽(TableFlow.rowEnd)을 주면 흘린 쪽 끝 행 칸만 본다(endsPageAt) */
  pageEndRows?: number[],
): void {
  type InlineMark = { el: Element; rows: number; reset: number }
  const cells: Array<{ tc: Element; row: number; span: number; paras: Array<{ text: string; resets: number; inlines: InlineMark[] }>; resets: number }> = []
  for (const tr of childElements(tbl)) if (localName(tr) === "tr") for (const tc of childElements(tr)) {
    if (localName(tc) !== "tc") continue
    const kids = childElements(tc)
    const addr = kids.find(e => localName(e) === "cellAddr"), span = kids.find(e => localName(e) === "cellSpan"), sub = kids.find(e => localName(e) === "subList")
    if (!sub) continue
    const prev = firstSeg()
    let resets = 0
    const paras: Array<{ text: string; resets: number; inlines: InlineMark[] }> = []
    for (const p of childElements(sub)) {
      if (localName(p) !== "p") continue
      const backs = pageEndRows ? paraBacks(p, prev, false, textZero) : paraBacks(p, prev, !!rowStart, textZero && !rowStart)
      if (backs[0]) resets++
      const paraReset = resets
      const lineResets: number[] = []
      backs.forEach((b, k) => {
        if (k > 0 && b) resets++
        lineResets.push(resets)
      })
      const slots = hasInlineObject(p) ? inlineObjectSlots(p) : undefined
      const inlines: InlineMark[] = (slots?.objs ?? []).map(({ el, pos, rows }) => {
        let r = paraReset
        slots!.starts.forEach((tp, k) => { if (tp <= pos && k < lineResets.length) r = lineResets[k] })
        return { el, rows, reset: r }
      })
      paras.push({ text: paraText(p), resets: paraReset, inlines })
    }
    cells.push({ tc, row: addr ? numAttr(addr, "rowAddr") : 0, span: span ? numAttr(span, "rowSpan") : 1, paras, resets })
  }
  const rowMax = new Map<number, number>()
  for (const c of cells) if (c.span <= 1) rowMax.set(c.row, Math.max(rowMax.get(c.row) ?? 0, c.resets))
  for (const c of cells) {
    if (!c.resets || (rowStart && (c.span > 1 || c.resets < (rowMax.get(c.row) ?? 0)))) continue
    if (pageEndRows && !endsPageAt(rowStart, pageEndRows, c.row, c.resets)) continue
    // 위 행들의 칸 되돌림(쪽 나눔)만큼은 내려간다: 행 높이 흐름이 개체 줄이 남긴 쪽 바닥을 몰라 행 시작을 앞 쪽에 둔 표(rhwp issue5966)
    let above = 0
    for (const [r, m] of rowMax) if (r < c.row) above += m
    const start = base + (pageEndRows ? rowStart![c.row] : Math.max(rowStart?.[c.row] ?? 0, above))
    out.set(c.tc, c.paras.map(p => ({ text: p.text, page: start + p.resets })))
    for (const p of c.paras) for (const t of p.inlines) {
      const pg = start + t.reset
      if (t.rows > 0 && (!!rowStart || !rowPages.has(t.el))) rowPages.set(t.el, new Array<number>(t.rows).fill(pg))
      if (pg > base) ctrlPages.set(t.el, pg)
    }
  }
}

/** 표의 내부 페이지 나눔 수: 칸마다 셀 흐름 리셋을 세어 행 묶음별로 합산(bandBreaks: 같은 행 셀들은 같은 경계에서 분할) */
/**
 * 칸 줄 되돌림으로만 센 표의 끝 쪽 칸 바닥(칸 위아래 여백 + 마지막 줄 바닥 + 표 바깥 위아래 여백) 아래 남는 자리가 1000 넘는데 쪽마다 넘긴
 * 줄 간격을 더하면 본문 바닥을 1000 넘게 넘나: 한컴은 빈 꼬리 조각을 한 쪽 더 그린다(hwp5/page-boundary.ts 의 spill 과 같다)
 */
export function tailSpills(tbl: Element, body: number): boolean {
  const om = childElements(tbl).find(e => localName(e) === "outMargin")
  const outs = om ? numAttr(om, "top") + numAttr(om, "bottom") : 0
  const { tail, base } = resetTail(tbl)
  return body > 0 && body - (base + outs) >= 1000 && tail + outs > body + 1000
}

/**
 * 칸 줄 되돌림 칸 가운데 꼬리가 가장 긴 칸의 끝 쪽 바닥(base = 마지막 줄 바닥 + 칸 위아래 여백)과, 쪽마다 넘긴 줄 간격을 더한 tail.
 * hwp5/page-boundary.ts tableIntraBreaks 의 tail·tailBase 와 같다
 */
export function resetTail(tbl: Element): { tail: number; base: number } {
  let tail = 0, base = 0
  for (const tr of childElements(tbl)) if (localName(tr) === "tr") for (const tc of childElements(tr)) {
    const k = localName(tc) === "tc" ? childElements(tc) : []
    const sub = k.find(e => localName(e) === "subList"), cm = k.find(e => localName(e) === "cellMargin")
    if (!sub) continue
    const prev = firstSeg()
    let prevSp = 0, carried = 0, bottom = 0, resets = 0
    for (const p of childElements(sub)) if (localName(p) === "p") {
      const backs = paraBacks(p, prev)
      linesegsOf(p).forEach((s, k) => {
        // 쪽 맨 위(0)로 되돌아간 줄만 넘긴 줄 간격을 더한다(hwp5/page-boundary.ts tableIntraBreaks 와 같다)
        if (backs[k]) { resets++; if (numAttr(s, "vertpos") <= 0) carried += prevSp }
        prevSp = numAttr(s, "spacing")
        bottom = numAttr(s, "vertpos") + numAttr(s, "vertsize")
      })
    }
    const margins = cm ? numAttr(cm, "top") + numAttr(cm, "bottom") : 282
    if (resets && bottom + carried + margins > tail) { tail = bottom + carried + margins; base = bottom + margins }
  }
  return { tail, base }
}

/** 한컴이 쪽에서 가르지 않는 표: 글자처럼 놓은 표와 나누지 않는 표(pageBreak NONE). 칸 줄이 되돌아가도 쪽 나눔이 아니라 칸 안의 단이나 맞지 않는
 *  캐시다(licbyl 5·18민주유공자 교육지원 신청서 한컴 PDF 2쪽: 둘째 쪽 표의 칸 글이 2단이라 3쪽으로 셌다. 렌더 table-pages.ts splitTable 과 같다) */
export const keptWhole = (tbl: Element): boolean => tbl.getAttribute("pageBreak") === "NONE" ||
  childElements(tbl).find(e => localName(e) === "pos")?.getAttribute("treatAsChar") === "1"

export function tableIntraBreaks(tbl: Element): number {
  return bandBreaks(tableIntraCells(tbl))
}

/** 칸마다 칸 안 되돌림 수(textZero 면 글 문단의 [0, 0] 줄도) */
export function tableIntraCells(tbl: Element, textZero = false): Array<{ row: number; rowSpan: number; col: number; resets: number }> {
  const cells: Array<{ row: number; rowSpan: number; col: number; resets: number }> = []
  for (const tr of childElements(tbl)) {
    if (localName(tr) !== "tr") continue
    for (const tc of childElements(tr)) {
      if (localName(tc) !== "tc") continue
      const kids = childElements(tc)
      const addr = kids.find(e => localName(e) === "cellAddr")
      const span = kids.find(e => localName(e) === "cellSpan")
      const sub = kids.find(e => localName(e) === "subList")
      if (!sub) continue
      cells.push({
        row: addr ? numAttr(addr, "rowAddr") : 0, col: addr ? numAttr(addr, "colAddr") : 0,
        rowSpan: span ? numAttr(span, "rowSpan") : 1, resets: cellFlowResets(sub, textZero),
      })
    }
  }
  return cells
}
