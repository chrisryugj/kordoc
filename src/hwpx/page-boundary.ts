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
 *
 * lineseg flags bit0("페이지의 첫 줄", HWP5 스펙 표60)은 한컴 저장본에서 항상 0이라
 * 못 쓴다(실측). 렌더러(svg-render.ts)는 그리기용 seg 단위 배정이 필요해 이 모듈과
 * 별도 프리패스를 유지한다 — 신호 1 규칙을 고치면 양쪽을 함께 검토할 것.
 */

import { buildPara } from "../render/para-model.js"
import { hwpxSwitchBranch } from "./chart-switch.js"
import { bandBreaks, exceedsPaper, placeTable, bodyHeight, sideGap, SIDE_GAP_MIN, type FlowTable, type FlowCellInput } from "../hwp-table-page.js"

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
  /** 행 사이에서 쪽을 넘는 표(hp:tbl) → 행마다 구역 내 0-based 쪽 (#369) */
  rowPages: Map<Element, number[]>
}

const localName = (el: Element): string => {
  const n = el.nodeName
  const i = n.indexOf(":")
  return i >= 0 ? n.slice(i + 1) : n
}

const childElements = (parent: Node): Element[] => {
  const out: Element[] = []
  for (let c = parent.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 1) out.push(c as Element)
  }
  return out
}

const numAttr = (el: Element, name: string): number => {
  const v = el.getAttribute(name)
  const n = v == null ? NaN : Number(v)
  return Number.isFinite(n) ? n : 0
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

/** 문단의 linesegarray → lineseg 요소들 (없으면 빈 배열) */
function linesegsOf(p: Element): Element[] {
  const lsa = childElements(p).find(c => localName(c) === "linesegarray")
  return lsa ? childElements(lsa).filter(s => localName(s) === "lineseg") : []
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

/** 셀 직접 문단 흐름의 vertpos 리셋 수 — 중첩 표의 문단은 세지 않는다 */
function cellFlowResets(subList: Element): number {
  let prevV = Number.NEGATIVE_INFINITY
  let resets = 0
  for (const p of childElements(subList)) {
    if (localName(p) !== "p") continue
    for (const s of linesegsOf(p)) {
      const v = numAttr(s, "vertpos")
      if (v < prevV) resets++
      prevV = v
    }
  }
  return resets
}

/** 표의 내부 페이지 나눔 수: 칸마다 셀 흐름 리셋을 세어 행 묶음별로 합산(bandBreaks: 같은 행 셀들은 같은 경계에서 분할) */
function tableIntraBreaks(tbl: Element): number {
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
        rowSpan: span ? numAttr(span, "rowSpan") : 1, resets: cellFlowResets(sub),
      })
    }
  }
  return bandBreaks(cells)
}

/**
 * 섹션 루트에서 top-level 문단별 페이지 배정을 계산한다.
 * 문단의 페이지 = 그 문단 내용이 시작되는 페이지 (명시 쪽나눔·첫 seg 역행 반영 후).
 */
export function detectHwpxSectionPages(root: Element, trackChartPages = false): SectionPageDetect {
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
  const rowPages = new Map<Element, number[]>()
  /** 뒤 글을 밀지 않는 표가 끝나는 쪽. 쪽 수만 늘린다 */
  let floatEnd = 0
  /** 행으로 흘린 표가 끝나는 쪽·그 쪽 표 바닥. 다음 문단의 쪽을 정한다 */
  let pending: { end: number; y: number; synthetic: boolean } | undefined

  /** 앞 문단 마지막 줄 끝(vertpos + 줄 높이 + 간격)과 그 쪽 */
  let lastEnd = 0, lastPage = -1

  const paraPage = new Map<Element, number>()
  const splitChartPages = new Map<Element, Map<Element, number>>()
  let uncertainFrom: number | undefined
  let cur = 0
  let prevV = Number.NEGATIVE_INFINITY
  let prevH = Number.NEGATIVE_INFINITY
  let first = true
  let suppressMidReset = false
  let topParas = 0
  let parasWithSegs = 0

  const paragraphs = childElements(root)
  for (const p of paragraphs) {
    if (localName(p) !== "p") continue
    topParas++

    const explicit = p.getAttribute("pageBreak") === "1"
    let brokeByExplicit = false
    if (explicit && !first) {
      cur++
      brokeByExplicit = true
      suppressMidReset = false
    }

    const segs = linesegsOf(p)
    if (segs.length > 0) parasWithSegs++
    let paraFirst = true
    let startPage = cur
    let breaks: { line: number; page: number }[] | undefined
    for (let line = 0; line < segs.length; line++) {
      const s = segs[line]
      const v = numAttr(s, "vertpos")
      const h = numAttr(s, "horzpos")
      const brk = v < prevV
        ? (!multiCol || h <= prevH)
        // 쪽 아래 절반의 같은 vertpos 는 새 쪽이 아니다: 쪽 바닥 아래에 남긴 빈 문단들이 한 자리에 겹쳐 저장된다(렌더러 쪽 프리패스와 같은 규칙)
        : (paraFirst && v === prevV && h <= prevH && !(body > 0 && v >= body / 2))
      if (paraFirst && pending) {
        // 신호 5 뒤 첫 문단: 행으로 흘린 표가 끝나는 쪽(표 끝 아래). 표 끝보다 위 절반에 저장됐으면 다음 쪽
        // 합성 캐시 표 뒤 문단의 저장 좌표는 믿지 않는다(쪽 나누기만 다음 쪽)
        const after = pending.synthetic ? brokeByExplicit : (v < pending.y - 100 && v < body / 2) || brokeByExplicit
        cur = Math.max(cur, pending.end + (after ? 1 : 0))
        pending = undefined
      } else if (brk && !(paraFirst && brokeByExplicit)) {
        // 신호 4: 직전 표의 셀 카운트가 소비한 경계 — 표 꼬리 아래 중간높이 재개는 억제
        if (paraFirst && suppressMidReset && v >= MIDPAGE_V) {
          // 같은 페이지 계속
        } else {
          cur++
          if (trackChartPages && !paraFirst) (breaks ??= []).push({ line, page: cur })
        }
      }
      if (paraFirst) {
        suppressMidReset = false
        startPage = cur
      }
      paraFirst = false
      prevV = v
      prevH = h
    }
    // seg 없는 문단(빈 문단·캐시 누락)은 현재 페이지 상속
    paraPage.set(p, startPage)
    if (breaks) splitChartPages.set(p, savedChartPages(p, segs, breaks, startPage))
    first = false
    // 문단 위 = 같은 쪽 앞 문단 끝(새 쪽이면 0). 새 쪽 첫 문단이면 앞 쪽 끝도 둔다(앞 쪽 끝에서 시작해 넘어온 표)
    const paraTop = startPage === lastPage ? lastEnd : 0
    const prevEnd = lastPage >= 0 && startPage === lastPage + 1 && segs.length ? lastEnd : undefined
    if (segs.length) {
      const ls = segs[segs.length - 1]
      lastEnd = numAttr(ls, "vertpos") + numAttr(ls, "vertsize") + numAttr(ls, "spacing")
      lastPage = cur
    }

    // 신호 3·5: 이 문단이 호스트하는 top-level 표의 쪽 나눔. 문단 뒤에 반영
    let add = 0
    let chain: { page: number; y?: number } | undefined
    const segV = segs.length ? numAttr(segs[0], "vertpos") : 0
    for (const r of childElements(p)) {
      if (localName(r) !== "run") continue
      for (const t of childElements(r)) {
        if (localName(t) !== "tbl") continue
        const breaks = tableIntraBreaks(t)
        // 다단 구역은 표가 쪽이 아니라 다음 단으로 흐른다. 단 흐름 모델은 없다(코퍼스 다단 문서 26건에 단 바닥을 넘는 칸 나눔 없는 표 0개)
        const ft = body > 0 && !multiCol ? hwpxFlowTable(t) : null
        // 같은 문단에서 앞 표가 쪽을 넘었으면 이 표는 그 표가 끝난 쪽, 그 표 아래에서 시작한다
        const placed = ft ? placeTable(ft, { segV, paraTop, hasText: paraText(p) !== "", body, slack, chainTop: chain?.y, prevEnd: chain ? undefined : prevEnd }) : null
        const base = chain ? chain.page : startPage - (placed?.shift ?? 0)
        const flow = placed?.flow
        if (breaks || (ft && flow)) {
          // 신호 3 표(칸 안 되돌림)도 행 높이로 흘린 쪽 수가 더 크면 그 값: 칸 안 되돌림은 행 사이 쪽 나눔을 못 센다
          // (licbyl 별표 허용물질: 827칸 표가 칸 안 되돌림 8번, 인쇄본 17쪽)
          const span = Math.max(breaks + (placed?.shift ?? 0), flow?.pages ?? 0)
          if (flow && flow.pages > 0 && flow.pages >= breaks) rowPages.set(t, flow.rowPage.map(d => base + d))
          // 이 문단에서 이미 더한 쪽(앞 표) 뒤로 늘어난 만큼만
          const pages = base + span - startPage - add
          if (pages > 0) {
            // 글을 밀지 않는 표(글 앞·뒤, 쪽 기준)는 쪽 수만 늘린다. 뒤 글은 제 줄 캐시대로 쪽을 넘긴다
            // (rhwp 제안요청서: 글 앞으로 놓은 요구사항 표 여럿이 쪽을 넘을 때마다 뒤 문단을 한 쪽씩 밀어 46쪽 문서가 50쪽)
            if (body <= 0 || tablePushesText(t, bodyW)) {
              add += pages
              // 같은 문단의 다음 표는 이 표가 끝난 쪽에서(바닥을 알면 그 아래에서) 시작한다
              chain = { page: base + span, y: flow && flow.pages === span ? flow.end : undefined }
              if (!breaks && flow) pending = { end: base + flow.pages, y: flow.end, synthetic: flow.synthetic }
            } else floatEnd = Math.max(floatEnd, base + span)
          }
          continue
        }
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
  }

  return {
    paraPage,
    splitChartPages,
    pages: Math.max(cur, floatEnd) + 1,
    uncertainFrom,
    rowPages,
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

/** 칸 직접 문단의 글(hp:t) */
function paraText(p: Element): string {
  let s = ""
  for (const r of childElements(p)) if (localName(r) === "run") for (const t of childElements(r)) if (localName(t) === "t") s += t.textContent ?? ""
  return s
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
 * 쪽 흐름에 넣을 본문 표: 글자처럼 취급하지 않고 문단에 붙어 흐르는(vertRelTo PARA) 나눔 표. 글자처럼 취급하는 표는 쪽에서 가르지 않는다.
 */
function hwpxFlowTable(tbl: Element): (FlowTable & { vertOffset: number }) | null {
  const kids = childElements(tbl)
  const pos = kids.find(e => localName(e) === "pos")
  if (pos?.getAttribute("treatAsChar") === "1" || (pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") return null
  const split = tbl.getAttribute("pageBreak")
  if (split !== "TABLE" && split !== "CELL") return null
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
        paras: sub ? childElements(sub).filter(q => localName(q) === "p").map(q => ({
          text: paraText(q),
          segs: linesegsOf(q).map(s => ({ v: numAttr(s, "vertpos"), vs: numAttr(s, "vertsize"), th: numAttr(s, "textheight"), sp: numAttr(s, "spacing"), hs: numAttr(s, "horzsize") })),
        })) : [],
      })
    }
  }
  return {
    rows, cells, cellSplit: split === "CELL", repeatHeader: tbl.getAttribute("repeatHeader") === "1",
    outTop: om ? numAttr(om, "top") : 0, outBottom: om ? numAttr(om, "bottom") : 0,
    declared: numAttr(kids.find(e => localName(e) === "sz") ?? tbl, "height"),
    vertOffset: Math.max(0, int32(pos ? numAttr(pos, "vertOffset") : 0)),
  }
}
