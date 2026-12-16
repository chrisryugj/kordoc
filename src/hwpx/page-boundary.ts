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

import { exceedsPaper, flowTableRows, flowTop, bodyHeight, sideGap, SIDE_GAP_MIN, type FlowTable, type FlowCellInput } from "../hwp-table-page.js"

/** 이 값 이상에서 시작하는 역행은 페이지 상단 리셋이 아니다 (신호 4 판별, HWPUNIT) */
const MIDPAGE_V = 2000

/** 섹션 페이지 감지 결과 */
export interface SectionPageDetect {
  /** top-level <hp:p> → 섹션 내 0-based 페이지 (문단 시작 위치 기준) */
  paraPage: Map<Element, number>
  /** 섹션이 차지하는 페이지 수 (≥1) */
  pages: number
  /** 조판 캐시 신뢰 가능 여부 — top-level 문단 전부가 lineseg를 가질 때만 true */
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

/** 표의 내부 페이지 나눔 수 — 행별 max(셀 흐름 리셋) 합산 (같은 행 셀들은 같은 경계에서 분할) */
function tableIntraBreaks(tbl: Element): number {
  const rowMax = new Map<number, number>()
  for (const tr of childElements(tbl)) {
    if (localName(tr) !== "tr") continue
    for (const tc of childElements(tr)) {
      if (localName(tc) !== "tc") continue
      const addr = childElements(tc).find(e => localName(e) === "cellAddr")
      const row = addr ? numAttr(addr, "rowAddr") : 0
      const sub = childElements(tc).find(e => localName(e) === "subList")
      if (!sub) continue
      const r = cellFlowResets(sub)
      rowMax.set(row, Math.max(rowMax.get(row) ?? 0, r))
    }
  }
  let sum = 0
  for (const v of rowMax.values()) sum += v
  return sum
}

/**
 * 섹션 루트에서 top-level 문단별 페이지 배정을 계산한다.
 * 문단의 페이지 = 그 문단 내용이 시작되는 페이지 (명시 쪽나눔·첫 seg 역행 반영 후).
 */
export function detectHwpxSectionPages(root: Element): SectionPageDetect {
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
  let uncertainFrom: number | undefined
  let cur = 0
  let prevV = Number.NEGATIVE_INFINITY
  let prevH = Number.NEGATIVE_INFINITY
  let first = true
  let suppressMidReset = false
  let topParas = 0
  let parasWithSegs = 0

  for (const p of childElements(root)) {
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
    for (const s of segs) {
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
    first = false
    // 문단 위 = 같은 쪽 앞 문단 끝(새 쪽이면 0)
    const paraTop = startPage === lastPage ? lastEnd : 0
    if (segs.length) {
      const ls = segs[segs.length - 1]
      lastEnd = numAttr(ls, "vertpos") + numAttr(ls, "vertsize") + numAttr(ls, "spacing")
      lastPage = cur
    }

    // 신호 3: 이 문단이 호스트하는 top-level 표의 내부 분할 — 문단 뒤에 반영
    let add = 0
    let chain: { page: number; y: number } | undefined
    for (const r of childElements(p)) {
      if (localName(r) !== "run") continue
      for (const t of childElements(r)) {
        if (localName(t) !== "tbl") continue
        const breaks = tableIntraBreaks(t)
        add += breaks
        if (breaks) continue
        // 신호 5: 행 사이에서만 쪽을 넘는 표는 행 높이로 흘려 센다(#369)
        const ft = body > 0 ? hwpxFlowTable(t, bodyW) : null
        // 같은 문단에서 앞 표가 쪽을 넘었으면 이 표는 그 표가 끝난 쪽, 그 표 아래에서 시작한다
        const base = chain?.page ?? startPage
        const top = !ft ? 0 : chain ? chain.y + ft.outTop : flowTop(segs.length ? numAttr(segs[0], "vertpos") : 0, paraTop, paraText(p) !== "", ft)
        const flow = ft ? flowTableRows(ft, top, body, slack) : null
        if (ft && flow) {
          if (flow.pages > 0) {
            rowPages.set(t, flow.rowPage.map(d => base + d))
            if (ft.push) {
              add += flow.pages
              pending = { end: base + flow.pages, y: flow.end, synthetic: flow.synthetic }
              chain = { page: base + flow.pages, y: flow.end }
            } else floatEnd = Math.max(floatEnd, base + flow.pages)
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
    pages: Math.max(cur, floatEnd) + 1,
    uncertainFrom,
    rowPages,
    usable: topParas > 0 && parasWithSegs === topParas,
  }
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
 * 쪽 흐름에 넣을 본문 표: 글자처럼 취급하지 않고 문단에 붙어 흐르는(vertRelTo PARA) 나눔 표. 글자처럼 취급하는 표는 쪽에서 가르지 않는다.
 * push: 뒤 글을 표 아래로 미는 표(위아래 배치, 옆에 글 들 틈이 없는 어울림). 아니면 쪽 수만 늘리고 뒤 글은 제자리
 */
function hwpxFlowTable(tbl: Element, bodyW: number): (FlowTable & { vertOffset: number; push: boolean }) | null {
  const kids = childElements(tbl)
  const pos = kids.find(e => localName(e) === "pos")
  if (pos?.getAttribute("treatAsChar") === "1" || (pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") return null
  const split = tbl.getAttribute("pageBreak")
  if (split !== "TABLE" && split !== "CELL") return null
  const inM = kids.find(e => localName(e) === "inMargin")
  const om = kids.find(e => localName(e) === "outMargin")
  const wrap = tbl.getAttribute("textWrap") ?? "TOP_AND_BOTTOM"
  const w = numAttr(kids.find(e => localName(e) === "sz") ?? tbl, "width"), ho = int32(pos ? numAttr(pos, "horzOffset") : 0)
  const align = pos?.getAttribute("horzAlign") ?? "LEFT"
  const x0 = align === "RIGHT" ? bodyW - ho - w : align === "CENTER" ? (bodyW - w) / 2 + ho : ho
  const omL = om ? numAttr(om, "left") : 0, omR = om ? numAttr(om, "right") : 0
  const push = wrap === "TOP_AND_BOTTOM" || (wrap === "SQUARE" && sideGap(x0 - omL, x0 + w + omR, bodyW) < SIDE_GAP_MIN)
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
    push,
  }
}
