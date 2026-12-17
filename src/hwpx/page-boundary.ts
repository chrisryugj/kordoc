/**
 * HWPX 실제 페이지 경계 복원 (#66) — 한컴 저장본의 조판 캐시(linesegarray)로
 * 섹션 내 top-level 문단별 실제 페이지 배정을 계산한다.
 *
 * 신호 4종 (bench/corpus/pairs hwp↔hwpx↔pdf 6쌍 전수 일치로 검증):
 *  1. top-level 문단 lineseg vertpos 역행 — 페이지 로컬 좌표라 리셋 지점이 곧 경계.
 *     다단(colCount>1)은 단 이동도 리셋되므로 horzpos가 왼쪽으로 돌아올 때만 인정,
 *     "동일 v"도 문단 첫 seg + horzpos 비전진이면 경계 (svg-render 프리패스와 동일 규칙)
 *  2. 명시적 쪽나눔 <hp:p pageBreak="1"> — 같은 문단 첫 seg의 역행과 중복 시 1회만
 *  3. 페이지 걸침 표 내부 분할: 셀 직접 문단 흐름의 vertpos 리셋(셀 로컬 좌표도
 *     분할 시 0부터 재시작) — 행별 max 합산. top-level lineseg에 흔적 없는 경계 복원
 *  4. 분할 표 직후 top-level "중간높이"(v≥MIDPAGE_V) 역행 1회 억제 — 표 꼬리가
 *     다음 페이지 상단을 차지해 후속 텍스트가 중간 높이에서 재개되는 형태로,
 *     신호 3과 같은 경계의 이중 카운트를 막는다
 *  5. 행 사이에서만 쪽을 넘는 본문 표(신호 3 이 0, #369): 칸 안 줄에 흔적이 없어 행 높이로 본문에 흘려 센다
 *     (hwp-table-page.ts). 표 뒤 첫 문단은 표가 끝나는 쪽, 표 끝보다 위 절반에 저장됐으면 다음 쪽.
 *     행마다 쪽은 rowPages 로 내 IR 표 칸에 단다(쪽별 사영이 표를 그 쪽 행으로 가른다)
 *  6. 캐시가 글 미는 표 높이를 담지 않은 구간(다음 문단이 표 높이 0 처럼 저장됨, cacheMissesTable): 그 표의 문단부터 다음 쪽 나누기까지
 *     줄·표 행 높이로 다시 쌓는다(hwp-page-reflow.ts, 구간마다 프리패스를 한 번 더 돈다)
 *
 * lineseg flags bit0("페이지의 첫 줄", HWP5 스펙 표60)은 한컴 저장본에서 항상 0이라
 * 못 쓴다(실측). 렌더러(svg-render.ts)는 그리기용 seg 단위 배정이 필요해 이 모듈과
 * 별도 프리패스를 유지한다 — 신호 1 규칙을 고치면 양쪽을 함께 검토할 것.
 */

import { buildPara } from "../render/para-model.js"
import { hwpxSwitchBranch } from "./chart-switch.js"
import { anchorLineSpills, applyLineMarks, bandBreaks, cacheMissesTable, deferTable, exceedsPaper, flowTop, fullFloor, mayCrossPage, markZeroShift, placeTable, stackFits, unsizedRowsMatter, zeroTextBreaks, resetRowPages, bodyHeight, sideGap, SIDE_GAP_MIN, type CellParaPage, type FlowTable, type FlowCellInput, type TableSpot } from "../hwp-table-page.js"
import { PageReflow, type ReflowTable } from "../hwp-page-reflow.js"
import { childElements, fillMissingSegs, linesegsOf, localName, numAttr, OBJECT_TAGS, paraText } from "./page-dom.js"

/** 이 값 이상에서 시작하는 역행은 페이지 상단 리셋이 아니다 (신호 4 판별, HWPUNIT) */
const MIDPAGE_V = 2000

/** 섹션 페이지 감지 결과 */
export interface SectionPageDetect {
  /** top-level <hp:p> → 섹션 내 0-based 페이지 (문단 시작 위치 기준) */
  paraPage: Map<Element, number>
  /** 쪽을 걸친 본문 문단 → 그 문단의 차트/OLE 컨트롤별 0-based 페이지 */
  splitChartPages: Map<Element, Map<Element, number>>
  /** 섹션이 차지하는 페이지 수 (≥1) */
  pages: number
  /** 쪽 경계 신뢰 가능 여부 — 모든 본문 문단의 조판 캐시 또는 차트 전용 문단 사이 명시 쪽나눔 */
  usable: boolean
  /** 내부 경계가 감지되지 않은 용지 초과 표의 첫 시작 쪽 (구역 내 0-based). 행 높이 근거가 없는 표만 */
  uncertainFrom?: number
  /** 조판 캐시가 본문 표 높이를 담지 않은 첫 쪽 (구역 내 0-based, #373). 표 바로 뒤 문단이 표 바닥보다 위에 저장됐다 */
  cacheGapFrom?: number
  /** 칸 줄 정보 없는 글 칸의 저장 높이로만 행 쪽을 세어 쪽이 흔들릴 수 있는 표의 첫 쪽 (구역 내 0-based, #380) */
  unsizedFrom?: number
  /** 행 사이에서 쪽을 넘는 표(hp:tbl) → 행마다 구역 내 0-based 쪽 (#369) */
  rowPages: Map<Element, number[]>
  /** 칸 나눔으로 칸 글이 다음 쪽까지 이어진 행이 있는 표 → 행마다 글이 끝나는 구역 내 0-based 쪽 (행별 쪽 범위, #373) */
  rowEnds: Map<Element, number[]>
  /** 칸 안에서 쪽을 넘는 칸(hp:tc) → 직접 문단마다 글·구역 내 0-based 쪽 (cellParaPages) */
  cellPages: Map<Element, CellParaPage[]>
  /** 글자처럼 놓은 개체(표·그림·도형) 중 든 줄이 호스트 시작 쪽보다 뒤 쪽인 개체 → 구역 내 0-based 쪽 */
  ctrlPages: Map<Element, number>
}

const findDescendant = (root: Element, local: string, maxDepth = 8): Element | null => {
  if (maxDepth < 0) return null
  for (const c of childElements(root)) {
    if (localName(c) === local) return c
    const found = findDescendant(c, local, maxDepth - 1)
    if (found) return found
  }
  return null
}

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
function hasInlineObject(p: Element): boolean {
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
function inlineObjectSlots(p: Element): { objs: Array<{ el: Element; pos: number; rows: number }>; starts: number[] } {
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

function unwrapChartSwitch(el: Element): Element {
  if (localName(el) !== "switch") return el
  const selected = hwpxSwitchBranch(el)
  if (!selected) return el
  const [control, ...rest] = childElements(selected)
  return control && rest.length === 0 && localName(control) === "chart" ? control : el
}

function isInlineChart(el: Element): boolean {
  const chart = unwrapChartSwitch(el)
  return localName(chart) === "chart" &&
    childElements(chart).some(child => localName(child) === "pos" && child.getAttribute("treatAsChar") === "1")
}

/** 한 쪽에 글자처럼 배치한 차트 하나만 있으면 조판 캐시 없이도 명시적 쪽나눔을 따른다. */
function hasExplicitChartPages(paragraphs: Element[]): boolean {
  return paragraphs.every((p, i) => {
    if (localName(p) !== "p" || (i > 0 && p.getAttribute("pageBreak") !== "1") ||
      p.getAttribute("columnBreak") === "1") return false
    let hasChart = false
    for (const run of childElements(p)) {
      if (localName(run) === "linesegarray") continue
      if (localName(run) !== "run") return false
      for (const child of childElements(run)) {
        const tag = localName(child)
        if (tag === "t" && !child.textContent?.trim() && childElements(child).length === 0) continue
        if (i === 0 && tag === "secPr") continue
        if (i === 0 && tag === "ctrl") {
          const controls = childElements(child)
          if (controls.length === 1 && localName(controls[0]) === "colPr") continue
        }
        if (hasChart || !isInlineChart(child)) return false
        hasChart = true
      }
    }
    return hasChart
  })
}

function chartControls(el: Element, depth = 0): Element[] {
  const tag = localName(el)
  if (tag === "chart" || tag === "ole") return [el]
  if (depth >= 32) return []
  const singleControl = (wrapper: Element): Element[] => {
    const children = childElements(wrapper)
    return children.length === 1 ? chartControls(children[0], depth + 1) : []
  }
  if (tag === "ctrl") return singleControl(el)
  if (tag === "switch") return childElements(el).flatMap(singleControl)
  return []
}

function savedChartPages(
  p: Element, segs: Element[], breaks: { line: number; page: number }[], startPage: number,
): Map<Element, number> {
  const pages = new Map<Element, number>()
  const controls = new Map<Element, Element[]>()
  for (const run of childElements(p)) {
    const tag = localName(run)
    if (tag === "linesegarray" || tag === "deleteBegin" || tag === "deleteEnd") continue
    if (tag !== "run") return pages
    for (const child of childElements(run)) {
      const charts = chartControls(child)
      if (charts.length) controls.set(child, charts)
    }
  }
  if (!controls.size || segs.some(s => {
    const raw = s.getAttribute("textpos") ?? ""
    return !/^\d+$/.test(raw) || Number(raw) > 0x7fffffff
  })) return pages

  // 렌더와 같은 UTF-16 문자 스트림으로 탭·개체·구역 정의 슬롯을 센다.
  const slots = new Map<Element, number>()
  const model = buildPara(p, (el, index) => slots.set(el, index))
  const positions = model.segs.map(s => s.textpos)
  if (positions.length !== segs.length || positions[0] !== 0 ||
    positions.some((at, i) => at > model.chars.length || (i > 0 && at <= positions[i - 1]))) return pages

  let page = startPage
  let next = 0
  // 줄 경계는 8슬롯 컨트롤의 중간을 가를 수 없다. 모호한 캐시는 기존 문단 배정을 유지한다.
  for (const [el, at] of slots) {
    while (next < breaks.length && positions[breaks[next].line] <= at) page = breaks[next++].page
    if (next < breaks.length && positions[breaks[next].line] < at + 8) return new Map()
    for (const chart of controls.get(el) ?? []) pages.set(chart, page)
  }
  return pages
}

/**
 * 지역 좌표 다단 구역의 단 수(아니면 0): 최상위 단 정의가 하나뿐인 다단 구역에서 줄 horzpos 가 모두 단 폭보다 작으면 줄 좌표가 단 기준이다.
 * 그러면 오른쪽 단도 horzpos 0 이라 되돌림마다 다음 단, 마지막 단 다음이 새 쪽이다(렌더러 svg-section.ts localCols 와 같은 규칙. 2025 행정업무운영
 * 편람 별표·별지 2단 구역: 단마다 쪽으로 세어 한컴 PDF 15쪽을 26쪽으로 셌다)
 */
function localColumns(root: Element, colPr: Element | null, bodyW: number): number {
  const n = colPr ? numAttr(colPr, "colCount") : 1
  if (n < 2 || bodyW <= 0) return 0
  const top = childElements(root).filter(p => localName(p) === "p")
  const defs = top.flatMap(p => childElements(p).filter(r => localName(r) === "run").flatMap(r => childElements(r).filter(c => localName(c) === "ctrl")
    .flatMap(c => childElements(c).filter(e => localName(e) === "colPr"))))
  if (defs.length !== 1 || defs[0] !== colPr) return 0
  const colW = (bodyW - numAttr(colPr!, "sameGap") * (n - 1)) / n
  return top.every(p => linesegsOf(p).every(s => numAttr(s, "horzpos") < colW)) ? n : 0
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
function cellParaPages(
  tbl: Element,
  base: number,
  out: Map<Element, CellParaPage[]>,
  rowPages: Map<Element, number[]>,
  ctrlPages: Map<Element, number>,
  rowStart?: number[],
  textZero = false,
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
      const backs = paraBacks(p, prev, !!rowStart, textZero && !rowStart)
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
    // 위 행들의 칸 되돌림(쪽 나눔)만큼은 내려간다: 행 높이 흐름이 개체 줄이 남긴 쪽 바닥을 몰라 행 시작을 앞 쪽에 둔 표(rhwp issue5966)
    let above = 0
    for (const [r, m] of rowMax) if (r < c.row) above += m
    const start = base + Math.max(rowStart?.[c.row] ?? 0, above)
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
 * 줄 간격을 더하면 본문 바닥을 넘나: 한컴은 빈 꼬리 조각을 한 쪽 더 그린다(hwp5/page-boundary.ts 의 spill 과 같다)
 */
function tailSpills(tbl: Element, body: number): boolean {
  const om = childElements(tbl).find(e => localName(e) === "outMargin")
  const outs = om ? numAttr(om, "top") + numAttr(om, "bottom") : 0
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
        if (backs[k]) { resets++; carried += prevSp }
        prevSp = numAttr(s, "spacing")
        bottom = numAttr(s, "vertpos") + numAttr(s, "vertsize")
      })
    }
    const margins = cm ? numAttr(cm, "top") + numAttr(cm, "bottom") : 282
    if (resets && bottom + carried + margins > tail) { tail = bottom + carried + margins; base = bottom + margins }
  }
  return body > 0 && body - (base + outs) >= 1000 && tail + outs > body
}

function tableIntraBreaks(tbl: Element): number {
  return bandBreaks(tableIntraCells(tbl))
}

/** 칸마다 칸 안 되돌림 수(textZero 면 글 문단의 [0, 0] 줄도) */
function tableIntraCells(tbl: Element, textZero = false): Array<{ row: number; rowSpan: number; col: number; resets: number }> {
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

/**
 * 섹션 루트에서 top-level 문단별 페이지 배정을 계산한다.
 * 문단의 페이지 = 그 문단 내용이 시작되는 페이지 (명시 쪽나눔·첫 seg 역행 반영 후).
 */
export function detectHwpxSectionPages(root: Element, charSize?: CharSize, trackChartPages = false): SectionPageDetect {
  // 조판 캐시가 표 높이를 담지 않은 구간이 보이면 그 표의 문단부터 다음 쪽 나누기까지 다시 흘려 다시 센다(구간마다 한 번)
  const from = new Set<number>()
  let d = detectPass(root, from, charSize, trackChartPages)
  while (d.gapHost !== undefined && !from.has(d.gapHost) && from.size < 16) {
    from.add(d.gapHost)
    d = detectPass(root, from, charSize, trackChartPages)
  }
  return d
}

/** 글자 모양 id(charPrIDRef) → 글자 크기(HWPUNIT). 칸 줄 정보 없는 글 칸의 높이 근거를 따질 때 쓴다(#380) */
export type CharSize = (id: string) => number | undefined

function detectPass(root: Element, reflowFrom: Set<number>, charSize: CharSize | undefined, trackChartPages: boolean): SectionPageDetect & { gapHost?: number } {
  const section = findDescendant(root, "secPr")
  const paper = section && childElements(section).find(e => localName(e) === "pagePr")
  const colPr = findDescendant(root, "colPr")
  const multiCol = colPr ? numAttr(colPr, "colCount") > 1 : false

  const margin = paper ? childElements(paper).find(e => localName(e) === "margin") : undefined
  const m = (side: string): number => margin ? numAttr(margin, side) : 0
  const body = paper && margin ? bodyHeight({
    width: numAttr(paper, "width"), height: numAttr(paper, "height"), landscape: paper.getAttribute("landscape") === "NARROWLY",
    top: m("top"), bottom: m("bottom"), header: m("header"), footer: m("footer"),
    gutterTop: paper.getAttribute("gutterType") === "TOP_BOTTOM" ? m("gutter") : 0,
  }) : 0
  const slack = m("bottom") + m("footer")
  const paperW = paper ? (paper.getAttribute("landscape") === "NARROWLY" ? Math.max(numAttr(paper, "width"), numAttr(paper, "height")) : numAttr(paper, "width")) : 0
  const bodyW = paperW - m("left") - m("right") - (paper?.getAttribute("gutterType") === "TOP_BOTTOM" ? 0 : m("gutter"))
  const rowPages = new Map<Element, number[]>(), rowEnds = new Map<Element, number[]>(), cellPages = new Map<Element, CellParaPage[]>()
  const ctrlPages = new Map<Element, number>()
  /** 지역 좌표 다단 구역은 단을 쪽처럼 센다(cur 가 단 번호, 표도 단 높이로 흘린다). 돌려줄 때 단 수로 나눠 쪽으로 바꾼다 */
  const localCols = localColumns(root, colPr, bodyW)
  /** 뒤 글을 밀지 않는 표가 끝나는 쪽. 쪽 수만 늘린다 */
  let floatEnd = 0
  /** 통째 다음 쪽으로 미룬 표가 차지한 쪽 수. 캐시가 다음에 쪽을 넘길 때 더한다(deferTable) */
  let deferPages = 0
  /** 행으로 흘린 표가 끝나는 쪽·그 쪽 표 바닥. 다음 문단의 쪽을 정한다 */
  /** movedFrom: 통째 다음 쪽으로 간 표의 앵커 줄 vertpos, deferred: 그 뒤 앵커 쪽 바닥 빈 문단을 지났다 */
  /** carry: 끝 쪽 맨 위에 칸 나눔으로 넘긴 행 조각(TableFlow.carry) */
  let pending: { end: number; y: number; synthetic: boolean; carry: number; movedFrom?: number; deferred?: boolean } | undefined
  /** 글 미는 표의 쪽·위·바닥과 앵커 문단. 다음 문단이 표 높이 0 처럼 저장됐으면 캐시가 표 높이를 담지 않은 것이다 (cacheMissesTable) */
  let fitBottom: TableSpot | undefined
  let gapHost: number | undefined
  /** 마지막 글 미는 표가 끝나는 쪽·바닥 (뒤 문단 표의 자리 판정, flowTop floor) */
  let tableFloor: { page: number; y: number } | undefined
  /** 다시 흘리는 구간 (reflowFrom 문단부터 다음 쪽 나누기 앞까지) */
  let rf: PageReflow | undefined

  /** 앞 문단 마지막 줄 끝(vertpos + 줄 높이 + 간격)과 그 쪽 */
  let lastEnd = 0, lastPage = -1
  /** 마지막 글 있는 문단의 마지막 줄 바닥과 그 쪽 */
  let textLine: { page: number; y: number } | undefined

  const paraPage = new Map<Element, number>()
  const splitChartPages = new Map<Element, Map<Element, number>>()
  let uncertainFrom: number | undefined, cacheGapFrom: number | undefined, unsizedFrom: number | undefined
  let cur = 0
  let prevV = Number.NEGATIVE_INFINITY
  let prevH = Number.NEGATIVE_INFINITY
  let prevSegEnd = 0
  /** 앞 줄이 글자처럼 놓은 개체가 든 문단의 줄인가 */
  let prevObjLine = false
  let first = true
  let suppressMidReset = false
  let topParas = 0
  let parasWithSegs = 0

  const paragraphs = childElements(root)
  const tops = paragraphs.filter(p => localName(p) === "p")
  fillMissingSegs(tops, body)
  for (let ord = 0; ord < tops.length; ord++) {
    const p = tops[ord]
    topParas++

    const explicit = p.getAttribute("pageBreak") === "1"
    if (rf && explicit && !first) {
      // 다시 흘린 구간은 다음 쪽 나누기에서 끝난다: 새 쪽부터 캐시 좌표로 센다
      cur = rf.page
      floatEnd = Math.max(floatEnd, rf.floatEnd)
      if (rf.unmeasuredFrom !== undefined) cacheGapFrom ??= rf.unmeasuredFrom
      rf = undefined
      pending = fitBottom = undefined
    }
    let brokeByExplicit = false
    if (explicit && !first) {
      cur = localCols ? (Math.floor(cur / localCols) + 1) * localCols : cur + 1
      cur += deferPages
      deferPages = 0
      brokeByExplicit = true
      suppressMidReset = false
    }

    const segs = linesegsOf(p)
    if (segs.length > 0) parasWithSegs++
    let paraFirst = true
    let startPage = cur
    let breaks: { line: number; page: number }[] | undefined
    const inlineObj = hasInlineObject(p)
    // 떠 있는 개체(글자처럼 놓지 않은 표·그림 등)가 있는 문단
    const floatObj = childElements(p).some(r => localName(r) === "run" && childElements(r).some(o => OBJECT_TAGS.has(localName(o)) && childElements(o).find(e => localName(e) === "pos")?.getAttribute("treatAsChar") !== "1"))
    const blankPara = paraText(p).trim() === "" && !childElements(p).some(r => localName(r) === "run" && childElements(r).some(o => OBJECT_TAGS.has(localName(o))))
    // 글자처럼 놓은 개체만 든 한 줄 문단이 저장 자리에서 아래 여백까지도 넘친다(한 쪽에는 드는 높이): 줄은 다음 쪽 맨 위다(licbyl 공익직접지불금
    // 변경등록신고서 한컴 PDF 6쪽: 가로 쪽 본문 51026 에 줄 49105 높이 48750 의 첨부서류 서식 표). 뒤 문단이 넘긴 줄 아래 자리(줄 높이 이상)로
    // 되돌아가 저장됐으면 캐시가 거기서 쪽을 넘겼으니 이 문단만 다음 쪽에 둔다(rhwp issue7235 한컴 2020 PDF 6쪽: 쪽 바닥 67373 의 높이 10377 +
    // 간격 752 "< 사례 1 >" 상자, 뒤 문단 11129 도 6쪽). 뒤 문단이 그보다 위(쪽 맨 위 0 등)면 그 되돌림은 또 한 쪽이다(pairs 서울 DMC 공급공고
    // 26쪽: 쪽 바닥을 넘친 재무비율 표 줄 다음 쪽, 뒤 "<양식 14>" 0 은 그다음 쪽). 떠 있는 표에 밀린 앵커 줄은 표 첫 쪽 몫 아래에 저장된다(placeTable)
    const s0 = segs[0]
    const overflow = !!s0 && segs.length === 1 && inlineObj && !floatObj && body > 0 && numAttr(s0, "vertpos") > 0
      && numAttr(s0, "vertpos") + numAttr(s0, "vertsize") > body + slack && numAttr(s0, "vertsize") <= body
    const nextSeg = overflow && ord + 1 < tops.length ? linesegsOf(tops[ord + 1])[0] : undefined
    const overflowAhead = overflow && !!nextSeg && numAttr(nextSeg, "vertpos") < numAttr(s0, "vertpos") && numAttr(nextSeg, "vertpos") >= numAttr(s0, "vertsize")
      && tops[ord + 1].getAttribute("pageBreak") !== "1"
    for (let line = 0; line < segs.length; line++) {
      const s = segs[line]
      const v = numAttr(s, "vertpos")
      const h = numAttr(s, "horzpos")
      const vs = numAttr(s, "vertsize")
      const sp = numAttr(s, "spacing")
      if (rf) {
        prevV = v
        prevH = h
        prevSegEnd = v + vs + sp
        prevObjLine = inlineObj
        continue
      }
      const brk = v < prevV
        // 쪽 아래 절반에서 줄 하나 폭(MIDPAGE_V)도 안 되게 되돌아간 빈 문단(개체 없음)은 새 쪽이 아니다(편람 바닥 빈 문단 55174 뒤 54674, 한컴 PDF
        // 같은 쪽). 크게 되돌아간 빈 문단은 앞 쪽에서 넘어온 표 꼬리 아래일 수 있어 새 쪽이다(rhwp hwp_table_test 한컴 PDF 3쪽: 62125 뒤 39759)
        ? (!multiCol || h <= prevH) && !(paraFirst && blankPara && body > 0 && v >= body / 2 && prevV - v < MIDPAGE_V)
        // 쪽 아래 절반의 같은 vertpos 는 새 쪽이 아니다: 쪽 바닥 아래에 남긴 빈 문단들이 한 자리에 겹쳐 저장된다(렌더러 쪽 프리패스와 같은 규칙)
        // 글자처럼 놓은 개체가 있는 문단은 둘째 줄부터도 앞 줄이 자리를 차지했고(prevSegEnd > 0) 새 줄이 쪽 맨 위(v === 0)에서 다시 시작하면
        // 다음 쪽이다(쪽급 개체 줄 둘). 개체 없는 글 문단의 0, 0 줄은 쪽 나눔이 아니다(paraBacks)
        // 문단 첫 줄은 앞 줄이 자리를 차지했을 때만 본다(렌더러와 같다): 간격이 줄 높이만큼 음수인 빈 줄은 그 자리에서 끝난다(한성숙 국무총리 경제
        // 협·단체 간담회 보도자료 한컴 PDF 1쪽: 빈 문단 6590 높이 300 간격 -300 뒤 6590 의 제목 틀 표. 새 쪽으로 세어 문서가 한 쪽씩 밀렸다)
        : (v === prevV && h <= prevH && (paraFirst ? !(body > 0 && v >= body / 2) && prevSegEnd > v : inlineObj && v === 0 && prevSegEnd > 0 && vs > 0))
          || (paraFirst && overflow && !overflowAhead)
          // 글자처럼 놓은 개체 줄이 앞 개체 줄과 절반 넘게 겹쳐 저장됐으면 다음 쪽이다(licbyl 증권거래세법 시행규칙 주권등의 거래명세서 한컴 PDF 2쪽:
          // 앞쪽 서식 표 줄 0·높이 73291 뒤 뒤쪽 서식 표 줄 700)
          || (paraFirst && inlineObj && prevObjLine && prevSegEnd - v > Math.max(1000, vs / 2))
      if (paraFirst && pending && pending.movedFrom !== undefined && v > pending.movedFrom && !brokeByExplicit && paraText(p).trim() === "") {
        // 통째 다음 쪽으로 간 표 뒤 빈 문단이 앵커 줄 아래(앵커 쪽 바닥)에 저장됐다: 빈 문단은 종전처럼 표 끝 쪽(앵커 문단 뒤 cur 에 더한 쪽)에
        // 두고, 표 끝 쪽 판정은 다음 문단에서 한다. 다음 문단이 흘린 표 바닥에서 300 넘게 떨어졌으면 종전처럼 되돌아갈 때 그다음 쪽(issue5941
        // 한컴 2020 PDF: 앵커 쪽 바닥 빈 문단 뒤 52812 문단), 300 안이면 보통 규칙(after)대로 표 끝 쪽(rhwp issue1891 한컴 2020 PDF: 15598.
        // 종전엔 빈 문단 뒤 되돌림이 한 쪽을 더했다)
        pending.deferred = true
      } else if (paraFirst && pending) {
        // 신호 5 뒤 첫 문단: 행으로 흘린 표가 끝나는 쪽(표 끝 아래). 표 끝보다 위 절반에 저장됐으면 다음 쪽
        // 합성 캐시 표 뒤 문단의 저장 좌표는 믿지 않는다(쪽 나누기만 다음 쪽)
        // 흘린 표가 끝 쪽 맨 위로 넘긴 행 조각만큼 위에 저장된 문단은 같은 쪽이다: 캐시는 그 행을 앞 쪽에 다 담은 조판이다(rhwp issue1133 쪽 번호
        // 대조군 한컴 2020 PDF: 아래·꼬리말 여백만 늘린 문서, 표 뒤 빈 문단 16710 은 넘긴 조각 1682 를 더한 흐름 끝 18392 와 같은 3쪽)
        const after = pending.synthetic ? brokeByExplicit : (v < pending.y - 100 - pending.carry && v < body / 2) || brokeByExplicit
        if (pending.deferred && !brokeByExplicit && Math.abs(v - pending.y) > 300) cur = Math.max(cur, pending.end) + (brk ? 1 : 0)
        else cur = Math.max(cur, pending.end + (after ? 1 : 0))
        pending = undefined
      } else if (brk && !(paraFirst && brokeByExplicit)) {
        // 신호 4: 직전 표의 셀 카운트가 소비한 경계 — 표 꼬리 아래 중간높이 재개는 억제
        if (paraFirst && suppressMidReset && v >= MIDPAGE_V) {
          // 같은 페이지 계속
        } else {
          cur += 1 + deferPages
          deferPages = 0
          if (!paraFirst) (breaks ??= []).push({ line, page: cur })
        }
      }
      if (paraFirst) {
        suppressMidReset = false
        startPage = cur
        if (!brk && !brokeByExplicit && cacheMissesTable(fitBottom, cur, v)) gapHost ??= fitBottom!.host
        fitBottom = undefined
      }
      paraFirst = false
      prevV = v
      prevH = h
      prevSegEnd = v + vs + sp
      prevObjLine = inlineObj
    }
    // 캐시가 표 높이를 담지 않은 구간: 이 문단부터 줄·표 높이로 다시 쌓는다(hwp-page-reflow.ts)
    if (!rf && reflowFrom.has(ord) && body > 0 && !multiCol) rf = new PageReflow(startPage, segs.length ? numAttr(segs[0], "vertpos") : 0, body, slack)
    if (rf) {
      const tbls: Element[] = [], list: ReflowTable[] = []
      for (const r of childElements(p)) if (localName(r) === "run") for (const t of childElements(r)) {
        if (localName(t) !== "tbl") continue
        const k = childElements(t), pos = k.find(e => localName(e) === "pos"), om = k.find(e => localName(e) === "outMargin")
        if (pos?.getAttribute("treatAsChar") === "1" || (pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") continue
        tbls.push(t)
        const ft = hwpxFlowTable(t, 0, charSize)
        if (ft) { const zc = tableIntraCells(t, true); markZeroShift(ft, tableIntraBreaks(t), zc ? bandBreaks(zc) : 0, body, slack) }
        list.push({
          ft, pushes: tablePushesText(t, bodyW), declared: numAttr(k.find(e => localName(e) === "sz") ?? t, "height"),
          outTop: om ? numAttr(om, "top") : 0, outBottom: om ? numAttr(om, "bottom") : 0, vertOffset: Math.max(0, int32(pos ? numAttr(pos, "vertOffset") : 0)),
        })
      }
      const placed = rf.place({
        segs: segs.map(s => ({ v: numAttr(s, "vertpos"), vs: numAttr(s, "vertsize"), sp: numAttr(s, "spacing") })),
        hasText: paraText(p).trim() !== "", tables: list,
      }, ord + 1 < tops.length && plainPara(tops[ord + 1]))
      unsizedFrom ??= rf.unsizedFrom
      placed.rows.forEach((rows, n) => { if (rows) rowPages.set(tbls[n], rows) })
      placed.flows.forEach((f, n) => { if (f) applyLineMarks(list[n].ft!, f.flow, f.base, rowPages, cellPages) })
      paraPage.set(p, placed.page)
      first = false
      continue
    }
    // seg 없는 문단(빈 문단·캐시 누락)은 현재 페이지 상속. 넘친 한 줄 문단(뒤 문단이 쪽을 넘긴다)은 다음 쪽
    paraPage.set(p, overflowAhead && !brokeByExplicit ? startPage + 1 : startPage)
    if (breaks && trackChartPages) splitChartPages.set(p, savedChartPages(p, segs, breaks, startPage))
    // 글자처럼 놓은 개체(표·그림·도형)가 든 줄이 캐시에서 문단 시작 쪽보다 뒤 쪽이면 그 개체 블록을 그 쪽에 (hwp5/page-boundary.ts ctrlPages 와 대칭)
    if (breaks && inlineObj) {
      const { objs, starts } = inlineObjectSlots(p)
      for (const { el, pos } of objs) {
        let page = startPage
        for (const b of breaks) if (starts[b.line] <= pos) page = b.page
        if (page > startPage) ctrlPages.set(el, page)
      }
    }
    first = false
    // 문단 위 = 같은 쪽 앞 문단 끝(새 쪽이면 0). 새 쪽 첫 문단이면 앞 쪽 끝도 둔다(앞 쪽 끝에서 시작해 넘어온 표)
    const paraTop = startPage === lastPage ? lastEnd : 0
    const prevEnd = lastPage >= 0 && startPage === lastPage + 1 && segs.length ? lastEnd : undefined
    // 같은 쪽 앞 문단 끝: 글 없는 앵커 문단의 줄이 쪽 되돌림 없이 뒤 쪽에 저장된 표를 거기서 흘린다(placeTable sameTop). 표 하나뿐인 문단만
    // (rhwp float-stack-defer 한컴 2020 PDF: 한 문단의 둘째 표는 첫 표 아래, 줄 자리에서 다음 쪽으로)
    const sameTop = startPage === lastPage && segs.length && paraText(p).trim() === "" ? lastEnd : undefined
    // 같은 쪽 앞 글 줄 바닥: 표는 글 줄 위에 겹쳐 놓일 수 없다(flowTop floor)
    const textFloor = textLine && textLine.page === startPage ? textLine.y : 0
    if (segs.length) {
      const ls = segs[segs.length - 1]
      lastEnd = numAttr(ls, "vertpos") + numAttr(ls, "vertsize") + numAttr(ls, "spacing")
      lastPage = cur
      if (paraText(p).trim() !== "") textLine = { page: cur, y: numAttr(ls, "vertpos") + numAttr(ls, "vertsize") }
    }

    // 신호 3·5: 이 문단이 호스트하는 top-level 표의 쪽 나눔. 문단 뒤에 반영
    let add = 0, lineShift = 0
    let chain: { page: number; y?: number } | undefined
    /** 이 문단에서 쪽을 넘지 않은 바로 앞 글 미는 표의 쪽 */
    let samePage: number | undefined
    const segV = segs.length ? numAttr(segs[0], "vertpos") : 0
    // 앞 문단 글 미는 표의 바닥(같은 쪽일 때). 표는 그 위에 놓일 수 없다
    const floor = fullFloor(tableFloor, startPage, body)
    const tbls = childElements(p).filter(r => localName(r) === "run").flatMap(r => childElements(r).filter(t => localName(t) === "tbl"))
    // 글 없는 앵커 문단의 글 미는 표 여럿을 문단 위(새 쪽 첫 문단이면 먼저 앞 쪽 끝)부터 쌓아 앵커 줄이 마지막 표 아래에 있나(stackFits):
    // 첫 표는 그 자리, 뒤 표는 앞 표 아래. 앵커 줄에 글자처럼 놓은 표는 줄과 함께 간다
    const floats = tbls.filter(t => childElements(t).find(e => localName(e) === "pos")?.getAttribute("treatAsChar") !== "1")
    const stackFt = body > 0 && !multiCol && floats.length > 1 && paraText(p).trim() === "" && floats.every(t => tablePushesText(t, bodyW)) ? floats.map(t => hwpxFlowTable(t, 0, charSize)) : []
    const stacked = stackFt.length > 0 && segs.length && stackFt.every(f => f && !f.vertOffset)
      ? stackFits(stackFt as FlowTable[], [...(prevEnd !== undefined ? [{ top: prevEnd, page: -1 }] : []), { top: paraTop, page: 0 }], segV, numAttr(segs[0], "vertsize"), body, slack) : null
    const stack = !!stacked
    for (const t of tbls) {
      {
        const strictBreaks = tableIntraBreaks(t)
        // 다단 구역은 표가 쪽이 아니라 다음 단으로 흐른다. 단 흐름 모델은 없다(코퍼스 다단 문서 26건에 단 바닥을 넘는 칸 나눔 없는 표 0개).
        // 지역 좌표 다단은 단을 쪽처럼 세니 단 높이로 흘린다(편람 별표 4 서식 설계 기준 표: 한컴 PDF 단 여섯에 걸침)
        const ft = body > 0 && (!multiCol || localCols) ? hwpxFlowTable(t, 0, charSize) : null
        // 같은 문단에서 쪽을 넘지 않은 글 미는 표 뒤의 글 미는 표가 제 자리에서 본문에 들지 않고 한 쪽에는 들면 다음 쪽 맨 위다(licbyl 장애인복지법
        // 시행규칙 장애인재활 관련 기관 별표 한컴 PDF 2쪽: 오프셋 2067 의 교과목 표 73505 가 2쪽. 표를 앞 표 아래로 쌓지는 않는다: korea-kr 외교부 인사
        // 보도자료 한컴 PDF 1쪽, 같은 자리 두 표)
        // 앵커 줄이 표에 밀려 저장된 표(캐시가 그 표를 이 쪽에 둔 표)는 보지 않는다(rhwp issue3587 생성 문서: rhwp 조판 4쪽)
        const whole = ft ? ft.outTop + ft.declared + ft.outBottom : 0
        if (samePage !== undefined && !chain && ft && tablePushesText(t, bodyW) && segV - paraTop < whole - 100) {
          if (flowTop(segV, paraTop, paraText(p) !== "", ft, floor) + ft.declared + ft.outBottom > body && whole <= body) {
            chain = { page: samePage + 1, y: 0 }
            ctrlPages.set(t, chain.page)
          }
        }
        samePage = undefined
        // 같은 문단에서 앞 표가 쪽을 넘었으면 이 표는 그 표가 끝난 쪽, 그 표 아래에서 시작한다
        // 앞 글 줄 바닥은 글 없는 앵커 문단에서 앵커 줄 아래에 저장 높이째로도 들지 않는 표만 막는다(rhwp issue2006 한컴 PDF: 들면 앵커 줄 위
        // 자리가 행 높이로 잰 표보다 맞다. issue5701 한컴 2020 PDF: 글 있는 앵커 문단은 제 줄 아래 오프셋 자리)
        // 앵커 줄이 문단 위에서 표 높이만큼 내려가지 않았으면 표에 밀린 줄이 아니다: 표를 줄 위에 두면 앞 글과 겹친다, 앞 글 줄 바닥도 막는다
        // (2025 행정업무운영 편람 한컴 PDF 152쪽: 문단 위 29321 줄 30321 의 저장 높이 24855 큰글자 서식 표는 제목 아래에서 시작)
        const pushed = ft ? segV - paraTop >= ft.outTop + ft.declared + ft.outBottom - 100 : true
        const tf = ft && paraText(p).trim() === "" && (segV + ft.vertOffset + ft.outTop + ft.declared + ft.outBottom > body || !pushed) ? Math.max(floor, textFloor) : floor
        const top0 = stack && t === floats[0] ? stacked!.top : undefined
        const place = () => ft ? placeTable(ft, { segV, paraTop, hasText: paraText(p) !== "", body, slack, chainTop: chain?.y ?? top0, prevEnd: chain || stack ? undefined : prevEnd, floor: tf, sameTop: tbls.length === 1 ? sameTop : undefined }) : null
        let placed = place()
        // 글 문단의 문단 안 vertpos=0 줄도 칸 되돌림으로 셀까(zeroTextBreaks)
        const zeroCells = placed?.flow ? tableIntraCells(t, true) : undefined
        const zeroBreaks = zeroCells ? bandBreaks(zeroCells) : strictBreaks
        const textZero = zeroTextBreaks(strictBreaks, zeroBreaks, placed?.flow?.pages)
        // 세지 않은 [0, 0] 줄도 칸 글 줄 자리로는 앞 줄 끝에 이어 다시 흘린다(cellLines zeroShift)
        if (ft && placed?.flow && !textZero && zeroBreaks > strictBreaks) { ft.zeroShift = true; placed = place() }        const base = chain ? chain.page : top0 !== undefined ? startPage + stacked!.page : startPage - (placed?.shift ?? 0)
        const flow = placed?.flow
        // 쌓은 표가 앵커 문단 쪽이 아닌 쪽에서 시작하면(앵커 줄이 표 뒤 쪽으로 넘어갔으면 모든 표) 표 블록과 안 블록도 표가 시작하는 쪽
        if (stack && flow && (base + flow.rowPage[0] !== startPage || stacked!.moved)) ctrlPages.set(t, base + flow.rowPage[0])
        const breaks = textZero ? zeroBreaks : strictBreaks
        // 앞 쪽 끝에서 시작해 넘어온 표: 표 블록과 그 안 블록은 표가 시작하는 쪽(hwp5/page-boundary.ts 와 같다)
        if (placed?.shift) ctrlPages.set(t, base)
        // 통째 다음 쪽 맨 위로 미룬 표(deferTable): 표 블록·행은 다음 쪽, 쪽 수는 캐시가 다음에 쪽을 넘길 때 더한다
        const lastSeg = segs[segs.length - 1]
        const deferred = ft && flow && !breaks && !chain && !stack && !placed?.shift && segs.length && ord + 1 < tops.length && tablePushesText(t, bodyW)
          ? deferTable(ft, flow, body, slack, linesegsOf(tops[ord + 1])[0] ? numAttr(linesegsOf(tops[ord + 1])[0], "vertpos") : undefined,
            numAttr(lastSeg, "vertpos") + numAttr(lastSeg, "vertsize"), lastEnd) : null
        if (deferred) {
          rowPages.set(t, deferred.rowPage.map(d => base + 1 + d))
          ctrlPages.set(t, base + 1)
          deferPages += 1
          tableFloor = undefined
          continue
        }
        // 한 쪽에 든 표의 바닥은 저장 높이로(행 높이로 잰 바닥은 한컴이 그린 표보다 클 수 있다)
        if (flow && tablePushesText(t, bodyW)) tableFloor = { page: base + flow.pages, y: flow.pages ? flow.end : flow.top + ft!.declared }
        if (breaks) cellParaPages(t, base, cellPages, rowPages, ctrlPages, undefined, textZero)
        // 칸 줄 정보 없는 글 칸의 저장 높이로만 센 행 쪽이 칸 글 높이에 따라 흔들리는 표 (#380)
        if (ft && flow && unsizedRowsMatter(ft, flow, body, slack)) unsizedFrom ??= base + flow.rowPage[0]
        // 글 없는 앵커 문단의 하나뿐인 표가 통째 다음 쪽에서 시작하면 문단(표 블록) 쪽도 그 쪽
        if (flow && !chain && !placed?.shift && flow.rowPage[0] > 0 && tbls.length === 1 && paraText(p).trim() === "") paraPage.set(p, startPage + flow.rowPage[0])
        if (breaks || (ft && flow)) {
          // 빈 앵커 줄만 다음 쪽에 남은 경우 표를 담은 문단의 출력 위치만 앞당긴다. cur·lastPage는 줄의 실제 쪽이다.
          if (ft && flow && !flow.pages && !flow.synthetic && !breaks && !chain && !explicit && prevEnd !== undefined
            && segs.length === 1 && segV === 0 && anchorAloneOnNextPage(p, t, ft, body - prevEnd, numAttr(segs[0], "vertsize"))) {
            paraPage.set(p, startPage - 1)
            // 표 바닥은 앞 쪽이다(줄 쪽에 두면 뒤 표의 자리 판정이 앞 쪽 표 바닥을 본다)
            tableFloor = { page: startPage - 1, y: prevEnd + ft.outTop + ft.declared }
            continue
          }
          // 앵커 문단 바로 아래(표 높이 0 처럼)에 다음 문단이 저장됐나 볼 표: 한 쪽에 든 표는 위·바닥, 행 사이에서 넘는 표는 위
          // 첫 행이 앵커 쪽에 놓이는 표만(통째 다음 쪽으로 간 표 뒤 줄은 앵커 줄 바로 아래 쪽 바닥에 남는다)
          if (flow && !breaks && placed?.shift === 0 && !chain && flow.rowPage[0] === 0 && tablePushesText(t, bodyW)) fitBottom = { page: base, top: flow.top, bottom: flow.pages === 0 ? flow.end : undefined, hostBottom: segs.length ? numAttr(segs[segs.length - 1], "vertpos") + numAttr(segs[segs.length - 1], "vertsize") : lastEnd, hostEnd: lastEnd, host: ord }
          // 신호 3 표(칸 안 되돌림)도 행 높이로 흘린 쪽 수가 더 크면 그 값: 칸 안 되돌림은 행 사이 쪽 나눔을 못 센다
          // (licbyl 별표 허용물질: 827칸 표가 칸 안 되돌림 8번, 인쇄본 17쪽)
          // 칸 줄 되돌림으로만 센 표의 빈 꼬리 조각 (tailSpills)
          // 쪽 수는 표가 시작하는 쪽(base)부터: 앞 쪽에서 넘어온 표(shift)는 적어도 한 쪽, 칸 되돌림은 그 넘김도 센다
          // 흐름이 같은 쪽에 둔 칸 줄 되돌림(옛 캐시, TableFlow.stale)은 빼고 센다. 흐름이 되돌림 절반 넘게 다른 자리에서 가른 표는 흐름이 캐시와
          // 어긋났으니 되돌림대로(경찰복제 특수복식 별표 관광경찰대 표: 되돌림 다섯 모두 흐름과 달라, 한컴 PDF 30쪽). 쪽보다 높은 행을 되돌림으로 가른
          // 흐름(rolled)은 줄 자리가 되돌림에 기대니 빼지 않는다(rhwp issue1891 한컴 2020 PDF 70쪽)
          const counted = flow && flow.pages > 0 && flow.stale && !flow.rolled && 2 * flow.stale <= breaks && flow.pages < breaks ? Math.max(flow.pages, breaks - flow.stale) : breaks
          const span = Math.max(counted, placed?.shift ?? 0, flow?.pages ?? 0) + (breaks && (!flow || (flow.rolled && flow.pages <= breaks)) && tailSpills(t, body) ? 1 : 0)
          if (flow && flow.pages > 0 && flow.pages >= counted) {
            rowPages.set(t, flow.rowPage.map(d => base + d))
            if (flow.rowEnd.some((d, r) => d > flow.rowPage[r])) rowEnds.set(t, flow.rowEnd.map(d => base + d))
            applyLineMarks(ft!, flow, base, rowPages, cellPages)
            // 칸 줄 되돌림 수가 흘린 쪽 수와 같으면 되돌림이 행 최댓값인 칸의 문단 쪽은 흘린 행 시작 쪽 + 캐시 줄 되돌림으로 둔다(행 높이로 흘린
            // 줄 자리보다 정확하다. rhwp issue1891 한컴 2020 인쇄본: 쪽 바닥 칸 문단이 둘째 줄부터 다음 쪽)
            if (breaks === flow.pages) cellParaPages(t, base, cellPages, rowPages, ctrlPages, flow.rowPage)
          }
          // [0, 0] 줄까지 세어 흐름보다 쪽이 많은 표: 행 쪽은 칸 되돌림으로(resetRowPages)
          else if (textZero && zeroCells && span > 0) {
            const z = resetRowPages(zeroCells)
            rowPages.set(t, z.start.map(d => base + d))
            if (z.end.some((d, r) => d > z.start[r])) rowEnds.set(t, z.end.map(d => base + d))
          }
          // 여러 쪽에 걸치는데 행 쪽을 모르는 표: 빈 목록 → 칸에 짐작 표시만(행별 쪽 범위, #373)
          else if (span > 0) rowPages.set(t, [])
          // 이 문단에서 이미 더한 쪽(앞 표) 뒤로 늘어난 만큼만
          const pages = base + span - startPage - add
          if (pages > 0) {
            // 글을 밀지 않는 표(글 앞·뒤, 쪽 기준)는 쪽 수만 늘린다. 뒤 글은 제 줄 캐시대로 쪽을 넘긴다
            // (rhwp 제안요청서: 글 앞으로 놓은 요구사항 표 여럿이 쪽을 넘을 때마다 뒤 문단을 한 쪽씩 밀어 46쪽 문서가 50쪽)
            if (body <= 0 || tablePushesText(t, bodyW)) {
              add += pages
              // 첫 줄이 표 아래(표에 밀린 앵커 줄)면 문단 줄은 모두 표가 끝난 쪽부터다
              if (ft && pushed) lineShift += pages
              // 같은 문단의 다음 표는 이 표가 끝난 쪽에서(바닥을 알면 그 아래에서) 시작한다
              chain = { page: base + span, y: flow && flow.pages === span ? flow.end : undefined }
              if (!breaks && flow) pending = { end: base + flow.pages, y: flow.end, synthetic: flow.synthetic, carry: flow.carry ?? 0, ...(flow.rowPage[0] > 0 ? { movedFrom: segV } : {}) }
            } else floatEnd = Math.max(floatEnd, base + span)
          }
          // 쌓은 표는 쪽을 넘지 않아도 다음 표가 그 아래에서 시작한다
          else if (stack && flow) chain = { page: base + flow.pages, y: flow.pages ? flow.end : flow.end + ft!.outBottom }
          else if (flow && !flow.pages && tablePushesText(t, bodyW)) samePage = base
          continue
        }
        // 행 높이로 흘리지 못한 표가 쪽을 넘었을 수 있으면 행 쪽을 모른다: 빈 목록 → 칸에 짐작 표시만(행별 쪽 범위, #373)
        const splitMode = t.getAttribute("pageBreak")
        if (ft && (splitMode === "TABLE" || splitMode === "CELL") && childElements(t).find(e => localName(e) === "pos")?.getAttribute("treatAsChar") !== "1"
          && mayCrossPage(ft, chain?.y !== undefined ? chain.y + ft.outTop : flowTop(segV, paraTop, paraText(p) !== "", ft, floor), body)) rowPages.set(t, [])
        // 행 높이 근거가 없는(또는 본문 높이를 모르는) 나눔 표만: 용지보다 높으면 경고. 글자처럼 취급하는 표는 쪽에서 가르지 않는다
        if (!paper || uncertainFrom != null) continue
        const split = t.getAttribute("pageBreak")
        if (split !== "TABLE" && split !== "CELL") continue
        if (childElements(t).find(e => localName(e) === "pos")?.getAttribute("treatAsChar") === "1") continue
        const size = childElements(t).find(e => localName(e) === "sz")
        if (size?.getAttribute("heightRelTo") === "ABSOLUTE"
          && exceedsPaper(numAttr(size, "height"), numAttr(paper, "width"), numAttr(paper, "height"))) {
          uncertainFrom = startPage
        }
      }
    }
    if (add > 0) {
      cur += add
      suppressMidReset = true
    }
    // 쪽을 넘는 표에 밀린 첫 줄 뒤에서 되돌아간 줄의 글자처럼 놓은 개체는 표가 끝난 쪽 뒤다(줄 되돌림은 표 끝 쪽에서 센다. pairs 해외통계 채용
    // 공고 한컴 PDF: 1~3쪽 틀 표 아래 앵커 줄 68223, 다음 줄 0 의 "5. 응시 자격요건" 틀은 4쪽. 종전엔 2쪽)
    if (lineShift > 0 && breaks && inlineObj) for (const { el } of inlineObjectSlots(p).objs) {
      const page = ctrlPages.get(el)
      if (page !== undefined && page > startPage) ctrlPages.set(el, page + lineShift)
    }
    // 쌓은 표 아래에 들지 않은 앵커 줄: 문단(줄의 글자처럼 놓은 개체)은 마지막 표가 끝난 다음 쪽 맨 위(stackFits)
    if (stacked) fitBottom = undefined
    if (stacked?.moved && chain) {
      cur = chain.page + 1
      paraPage.set(p, cur)
      lastPage = cur
      pending = undefined
      suppressMidReset = false
    }
  }
  // 구역 끝까지 쪽을 넘기지 않았어도 미룬 표는 다음 쪽을 차지한다
  if (deferPages) floatEnd = Math.max(floatEnd, cur + deferPages)
  if (rf) {
    cur = rf.page
    floatEnd = Math.max(floatEnd, rf.floatEnd)
    if (rf.unmeasuredFrom !== undefined) cacheGapFrom ??= rf.unmeasuredFrom
  }
  if (localCols) {
    const pg = (d: number): number => Math.floor(d / localCols)
    for (const m of [paraPage, ctrlPages, ...splitChartPages.values()] as Map<Element, number>[]) for (const [k, d] of m) m.set(k, pg(d))
    for (const m of [rowPages, rowEnds]) for (const [k, ds] of m) m.set(k, ds.map(pg))
    for (const [k, list] of cellPages) cellPages.set(k, list.map(c => ({ ...c, page: pg(c.page) })))
    if (uncertainFrom !== undefined) uncertainFrom = pg(uncertainFrom)
    if (cacheGapFrom !== undefined) cacheGapFrom = pg(cacheGapFrom)
    if (unsizedFrom !== undefined) unsizedFrom = pg(unsizedFrom)
    cur = pg(cur)
    floatEnd = pg(floatEnd)
  }

  return {
    paraPage,
    splitChartPages,
    pages: Math.max(cur, floatEnd) + 1,
    uncertainFrom,
    cacheGapFrom,
    unsizedFrom,
    gapHost,
    rowPages,
    rowEnds,
    cellPages,
    ctrlPages,
    usable: (topParas > 0 && parasWithSegs === topParas && !staleTopCache(root, body, trackChartPages)) ||
      (trackChartPages && parasWithSegs === 0 && cur > 0 && !multiCol && hasExplicitChartPages(paragraphs)),
  }
}

/**
 * 한컴 캐시일 수 없는 최상위 줄: 쪽·단 나누기 없이 첫 줄 vertpos 0 인 문단이 다섯 이상 잇달고 그 앞 문단들 높이 합이 본문 높이 절반 이하
 * (렌더러 render/section-prep.ts staleTopCache 의 판정을 문단 수만 늘려 쓴다. 문단마다 줄 하나를 vertpos 0 으로 적은 변환본은 문단마다 새 쪽으로 읽혀
 * rhwp 규제영향분석서 64쪽 문서가 494쪽이었다). 이런 구역은 조판 캐시로 쪽을 셀 수 없다
 */
function staleTopCache(root: Element, body: number, trackChartPages: boolean): boolean {
  if (body <= 0) return false
  let run = 0, sum = 0
  for (const p of childElements(root)) {
    if (localName(p) !== "p") continue
    const segs = linesegsOf(p)
    if (!segs.length) continue
    if (numAttr(segs[0], "vertpos") !== 0 || p.getAttribute("pageBreak") === "1" || p.getAttribute("columnBreak") === "1") { run = 0; sum = 0; continue }
    // 렌더러는 셋째 문단(run ≥ 2)부터 다시 조판하지만 파서는 다시 조판하지 못해 캐시를 버리면 섹션 근사가 된다. 다섯째 문단부터만 버린다
    // (rhwp 한 쪽 그림 문단 셋·수식 문단 넷이 각 쪽인 표본은 인쇄본도 3·4쪽)
    if (run >= 4 && sum <= body / 2) return true
    const last = segs[segs.length - 1]
    // 글자처럼 놓은 개체가 줄보다 크면 개체 높이로 센다: 쪽을 넘는 그림 문단은 쪽 하나를 채운다
    let tallest = 0
    for (const r of childElements(p)) if (localName(r) === "run") for (const o of childElements(r)) {
      const k = childElements(trackChartPages ? unwrapChartSwitch(o) : o)
      if (k.find(e => localName(e) === "pos")?.getAttribute("treatAsChar") !== "1") continue
      const sz = k.find(e => localName(e) === "sz")
      if (sz) tallest = Math.max(tallest, numAttr(sz, "height"))
    }
    sum += Math.max(numAttr(last, "vertpos") + numAttr(last, "vertsize") + numAttr(last, "spacing"), tallest)
    run++
  }
  return false
}

/** 개체 없는 글 문단인가 (앞 앵커 문단의 줄 자리, hwp-page-reflow.ts) */
function plainPara(p: Element): boolean {
  for (const r of childElements(p)) if (localName(r) === "run") for (const o of childElements(r)) if (OBJECT_TAGS.has(localName(o))) return false
  return paraText(p).trim() !== ""
}


/** int32 로 저장된 음수(uint32 표기) */
const int32 = (v: number): number => v >= 2 ** 31 ? v - 2 ** 32 : v

/**
 * 표가 뒤 글을 표 아래로 미는지: 글자처럼 취급(줄이 표를 품는다), 문단 기준 위아래 배치, 옆에 글 들 자리가 없는 문단 기준 어울림.
 * 글 앞·뒤 배치와 쪽·종이 기준 표는 글을 밀지 않는다(렌더러 쪽 프리패스와 같은 구분). 그런 표가 쪽을 넘어도 뒤 글의 쪽은 그대로다
 */
function tablePushesText(tbl: Element, bodyW: number): boolean {
  const kids = childElements(tbl)
  const pos = kids.find(e => localName(e) === "pos")
  if (pos?.getAttribute("treatAsChar") === "1") return true
  if ((pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") return false
  const wrap = tbl.getAttribute("textWrap") ?? "TOP_AND_BOTTOM"
  if (wrap === "TOP_AND_BOTTOM") return true
  if (wrap !== "SQUARE") return false
  const om = kids.find(e => localName(e) === "outMargin")
  const w = numAttr(kids.find(e => localName(e) === "sz") ?? tbl, "width"), ho = int32(pos ? numAttr(pos, "horzOffset") : 0)
  const align = pos?.getAttribute("horzAlign") ?? "LEFT"
  const x0 = align === "RIGHT" ? bodyW - ho - w : align === "CENTER" ? (bodyW - w) / 2 + ho : ho
  const omL = om ? numAttr(om, "left") : 0, omR = om ? numAttr(om, "right") : 0
  return sideGap(x0 - omL, x0 + w + omR, bodyW) < SIDE_GAP_MIN
}

/**
 * #381: 표만 담은 빈 앵커 문단의 줄만 다음 쪽 맨 위로 넘어갔나(anchorLineSpills). 위아래 배치·절대 높이·칸 간격 0·본문 안·위 정렬·오프셋 0 인
 * 표가 문단의 유일한 내용일 때만 본다(HWP 는 hwp5/page-boundary.ts 의 같은 판정)
 */
function anchorAloneOnNextPage(p: Element, tbl: Element, ft: FlowTable, space: number, lineHeight: number): boolean {
  if (p.getAttribute("columnBreak") === "1") return false
  const kids = childElements(tbl)
  const pos = kids.find(e => localName(e) === "pos")
  if (kids.find(e => localName(e) === "sz")?.getAttribute("heightRelTo") !== "ABSOLUTE") return false
  if (tbl.getAttribute("textWrap") !== "TOP_AND_BOTTOM" || numAttr(tbl, "cellSpacing") !== 0
    || pos?.getAttribute("flowWithText") !== "1" || pos.getAttribute("holdAnchorAndSO") === "1"
    || pos.getAttribute("vertAlign") !== "TOP" || numAttr(pos, "vertOffset") !== 0) return false
  for (const run of childElements(p)) {
    if (localName(run) === "linesegarray") continue
    if (localName(run) !== "run" || childElements(run).some(e => e !== tbl && (localName(e) !== "t" || e.textContent))) return false
  }
  return anchorLineSpills(ft, space, lineHeight)
}

/**
 * 쪽 흐름에 넣을 본문 표: 글자처럼 취급하지 않고 문단에 붙어 흐르는(vertRelTo PARA) 나눔 표. 글자처럼 취급하는 표는 쪽에서 가르지 않는다.
 */
function hwpxFlowTable(tbl: Element, depth = 0, charSize?: CharSize): (FlowTable & { vertOffset: number }) | null {
  const kids = childElements(tbl)
  const pos = kids.find(e => localName(e) === "pos")
  if (pos?.getAttribute("treatAsChar") === "1" || (pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") return null
  const split = tbl.getAttribute("pageBreak")
  // 칸 안 중첩 표(depth > 0)는 높이만 잰다: 위아래 배치만, 나눔 설정은 보지 않는다
  if (depth > 0 ? (tbl.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") !== "TOP_AND_BOTTOM" : split !== "TABLE" && split !== "CELL") return null
  const inM = kids.find(e => localName(e) === "inMargin")
  const om = kids.find(e => localName(e) === "outMargin")
  const cells: FlowCellInput[] = []
  let rows = numAttr(tbl, "rowCnt")
  for (const tr of kids) {
    if (localName(tr) !== "tr") continue
    for (const tc of childElements(tr)) {
      if (localName(tc) !== "tc") continue
      const ck = childElements(tc)
      const addr = ck.find(e => localName(e) === "cellAddr"), sz = ck.find(e => localName(e) === "cellSz")
      if (!addr || !sz) continue
      const span = ck.find(e => localName(e) === "cellSpan")
      // hasMargin="0" 이면 칸 여백 대신 표 안 여백(렌더러 collectCells 와 같다)
      const m = tc.getAttribute("hasMargin") === "0" ? inM : ck.find(e => localName(e) === "cellMargin") ?? inM
      const mv = (side: string): number => {
        const v = m ? numAttr(m, side) : 141
        if (v < 0x8000) return v
        const d = inM ? numAttr(inM, side) : 141
        return d < 0x8000 ? d : 141
      }
      const sub = ck.find(e => localName(e) === "subList")
      const row = numAttr(addr, "rowAddr"), rowSpan = Math.max(1, span ? numAttr(span, "rowSpan") : 1)
      rows = Math.max(rows, row + rowSpan)
      cells.push({
        row, rowSpan, height: numAttr(sz, "height"), textWidth: numAttr(sz, "width") - mv("left") - mv("right"),
        marginT: mv("top"), marginB: mv("bottom"), header: tc.getAttribute("header") === "1",
        paras: sub ? childElements(sub).filter(q => localName(q) === "p").map(q => {
          const inner = depth < 3 ? childElements(q).filter(r => localName(r) === "run").flatMap(r => childElements(r).filter(o => localName(o) === "tbl")) : []
          const nest = inner.map(o => hwpxFlowTable(o, depth + 1)).filter(o => o !== null)
          const inline = inner.filter(o => childElements(o).find(e => localName(e) === "pos")?.getAttribute("treatAsChar") === "1")
            .map(o => ({ key: o, rows: numAttr(o, "rowCnt") }))
          const segs = linesegsOf(q).map(s => ({ v: numAttr(s, "vertpos"), vs: numAttr(s, "vertsize"), th: numAttr(s, "textheight"), sp: numAttr(s, "spacing"), hs: numAttr(s, "horzsize") }))
          // 줄 정보 없는 문단은 글자 크기를 둔다(unsizedRowsMatter)
          const size = !segs.length && charSize ? childElements(q).reduce((m, r) => localName(r) === "run" ? Math.max(m, charSize(r.getAttribute("charPrIDRef") ?? "") ?? 0) : m, 0) : 0
          return {
            text: paraText(q),
            segs,
            ...(nest.length ? { nest } : {}),
            ...(inline.length ? { inline } : {}),
            ...(size > 0 ? { size } : {}),
          }
        }) : [],
        key: tc,
      })
    }
  }
  return {
    key: tbl, rows, cells, cellSplit: split === "CELL", repeatHeader: tbl.getAttribute("repeatHeader") === "1",
    outTop: om ? numAttr(om, "top") : 0, outBottom: om ? numAttr(om, "bottom") : 0,
    declared: numAttr(kids.find(e => localName(e) === "sz") ?? tbl, "height"),
    vertOffset: Math.max(0, int32(pos ? numAttr(pos, "vertOffset") : 0)),
  }
}
