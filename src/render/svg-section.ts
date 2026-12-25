/**
 * 레이아웃 렌더의 구역 하나 → 쪽 버퍼(svg-render 에서 나눔). 쪽 나눔 프리패스(조판 캐시 vertpos 되돌아감·표가 끝나는 쪽)와
 * 본문·바탕쪽·머리말·꼬리말·각주·미주 그리기, 쪽 테두리·단 구분선·쪽 번호
 */
// slop-gate: off (svg-render.ts 의 코드를 글자 그대로 옮겼다: 경고 글과 주석을 바꾸지 않는다)

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { maxOf } from "./layout.js"
import { type WrapMode } from "../hwpx/text-metrics.js"
import { DEFAULT_CHAR, docColor, hwpFaceToCssStack } from "./head-styles.js"
import { noteAreas, reflowSection } from "./reflow.js"
import { pageBottomReserve } from "./reflow-tables.js"
import { formatHeadNumber } from "./para-number.js"
import { ln, elements, num, findFirst, columnGeom, columnLeft, buildPara, isDeletedControl, prepareDeletedRanges, measureTableHeight, floatSpanX, sideGap, SIDE_GAP_MIN, pageFieldText, captionOf, captionExtra, paperOrigin, cellContentExtent, belowSplit, floatLead, floatFrom, turnedParas, noteOnlyPages } from "./para-model.js"
import { bodyControls, sectionPageNumbers } from "../hwpx/running-stories.js"
import { endNoteLayout, footNoteStories, hostedNotes, pageStories, type FootNotes, type NoteRule, type PageStory } from "./page-stories.js"
import { columnLines, globalizeColumnRegions, type ColumnLine } from "./column-regions.js"
import { absoluteSizes, absoluteTopCache, staleWidthStart, trimTrailingBlankPages } from "./section-prep.js"
import { overrunTop, staleTop } from "../hwp-stale-cache.js"
import { storedTops } from "../hwpx/page-dom.js"
import { atParaTop, floatPlacer, flowSquareStack, flowStackedFloats, linePushedBy, paraVertOffset, spaceAboveLine, squareInStack, squareStackTops, stackedFloatTops, tableCaptionPush } from "./object-anchor.js"
import { escapeXml, pt, emit, drawPara, drawText, type PageGeom, type Ctx, type PageNumDecl, type PaintJob } from "./svg-content.js"
import { textParts } from "./text-run.js"
import { tableContPages, cellFloatSpan } from "./svg-objects.js"
import { EdgeLines, lineSvg } from "./line-style.js"
import { boxFillSvg } from "./fill-paint.js"
import { addBoxEdges } from "./table-borders.js"
import { movedTables, pushedLeads } from "./table-pages.js"
import { noneFlows } from "./reflow-float.js"
import { staleNumberCellCache } from "./stale-cell-cache.js"
import { rewrapGuideParas } from "./guide-lines.js"

/** 렌더된 구역 — 페이지 버퍼 + 페이지 크기(구역별 pagePr 상이 가능) */
export interface RenderedSection { pages: string[][]; PW: number; pageH: number; clipId: string }

/**
 * 구역 하나를 렌더 → 페이지 버퍼. 공유 자원(styles/images/defs/warnings/stats)은 ctx로 넘겨
 * 이미지 심볼·통계·경고가 전 구역에 누적되게 한다(dataURI 중복·페이지 카운트 정합).
 */
export function renderSectionToPages(
  root: Element,
  geom: PageGeom,
  ctxBase: Omit<Ctx, "pages" | "page" | "geom" | "pageH" | "paintJobs" | "regionRotations">,
  doReflow: boolean,
  reflowMode: WrapMode,
  masters: Element[] = [],
  hasDeletionMarkers = true,
  lastSection = true,
): { pages: string[][]; pageH: number } {
  const { PW, PH, ML, MT, BODY_W, BODY_H } = geom
  // Tier-2 reflow — 캐시 없는 문단에 linesegarray 합성 주입. 혼합 캐시 문서(한컴
  // 저장본을 프로그램 편집해 일부 문단만 캐시 없음)도 reflow 옵션이면 진입한다 —
  // 전량 캐시 문서는 전 문단 skip(Tier-1 무회귀)이라 no-op.
  if (hasDeletionMarkers) prepareDeletedRanges(root)
  absoluteSizes(root, geom)
  // 바탕쪽도 같다. 쪽 폭 100% 꼬리 선이 100pt 로 자리 잡혀 286pt 오른쪽에서 용지 밖으로 나갔다(한컴 PDF: 85 ~ 756)
  for (const m of masters) absoluteSizes(m, geom)
  // 망가진 조판 캐시 — 쪽 나누기 없는 최상위 문단이 셋 이상 잇달아 vertpos 0 인데 앞 문단들 높이 합이 쪽 절반도 안 되면 한컴 캐시일 수 없다
  // (rhwp 시험 문서: 전 문단 vertpos 0 → 문단마다 새 쪽 33쪽, 한컴 PDF 2쪽). 최상위 문단 캐시를 버리고 다시 조판한다
  const stored = storedTops(root)
  const degenerate = staleTop(stored, BODY_H) || overrunTop(stored, BODY_H)
  if (degenerate) {
    for (const p of elements(root)) if (ln(p) === "p") { const lsa = findChildByLocalName(p, "linesegarray"); if (lsa) p.removeChild(lsa) }
    ctxBase.warnings.push("조판 캐시가 맞지 않아(최상위 문단이 모두 같은 자리) 다시 조판해 렌더")
  }
  // 칸 안 줄이 모두(또는 연달아 셋 이상) 같은 vertpos 인 캐시(줄이 나아가지 않는 저장) — 같은 vertpos 를 쪽 나눔으로 읽어 줄마다 새 쪽이 됐다
  // (조문대비표 55줄 → 쪽 54개, 쪽 되돌림 뒤 마지막 19줄이 모두 0 인 칸 → 머리 행만 든 쪽 18개). 그 칸 문단 캐시를 버리고 다시 조판한다
  for (const tc of Array.from(root.getElementsByTagName("*") as unknown as Element[]).filter(e => ln(e) === "tc")) {
    const sub = findChildByLocalName(tc, "subList")
    const paras = sub ? elements(sub).filter(q => ln(q) === "p") : []
    // 줄 높이나 문단에 앵커한 떠 있는 개체가 본문 절반을 넘는 줄 뒤의 같은 vertpos 는 그 줄이 쪽을 채워 생긴 쪽 나눔이다(rhwp issue10187 pps 한컴 2024 PDF
    // 17~22쪽: 12행 병합 칸의 쪽 높이 인라인 표 줄 0·떠 있는 39행 표 앵커 줄 0·"【별표 2】" 줄 0 이 각자 다른 쪽). 그런 줄이 낀 셋은 줄이 나아가지 않은 캐시가 아니다
    const vs: number[] = [], tall: boolean[] = []
    for (const q of paras) {
      const lsa = findChildByLocalName(q, "linesegarray"), segs = lsa ? elements(lsa).filter(sg => ln(sg) === "lineseg") : []
      const floatTall = elements(q).some(r => ln(r) === "run" && elements(r).some(o => findChildByLocalName(o, "pos")?.getAttribute("treatAsChar") === "0" && num(findChildByLocalName(o, "sz"), "height") >= BODY_H / 2))
      segs.forEach((sg, k) => { vs.push(num(sg, "vertpos")); tall.push(num(sg, "vertsize") >= BODY_H / 2 || (floatTall && k === segs.length - 1)) })
    }
    if (vs.length >= 3 && vs.some((v, i) => i >= 2 && v === vs[i - 1] && v === vs[i - 2] && !tall[i - 1] && !tall[i - 2])) for (const q of paras) { const lsa = findChildByLocalName(q, "linesegarray"); if (lsa) q.removeChild(lsa) }
    // 글만 든 칸 문단의 줄 글 높이가 글자 크기의 1.5배를 넘는 캐시 — 한컴이 저장한 줄일 수 없다(rhwp 시험 문서: 10pt 글에 글 높이 2518).
    // 한컴 PDF 는 다시 짜 칸 가운데에 놓았다(저장 기준선대로 그리면 4pt 아래). 그 칸 문단 캐시를 버리고 다시 조판한다
    else if (paras.some(q => {
      const runs = elements(q).filter(r => ln(r) === "run")
      if (!runs.length || runs.some(r => elements(r).some(c => ln(c) !== "t"))) return false
      const ch = maxOf(runs.map(r => (ctxBase.styles.charPr.get(r.getAttribute("charPrIDRef") ?? "") ?? DEFAULT_CHAR).height))
      const lsa = findChildByLocalName(q, "linesegarray")
      return (lsa ? elements(lsa) : []).some(sg => ln(sg) === "lineseg" && num(sg, "textheight") > ch * 1.5)
    })) for (const q of paras) { const lsa = findChildByLocalName(q, "linesegarray"); if (lsa) q.removeChild(lsa) }
    // 저장 높이보다 긴 번호 문단 칸 캐시를 다시 짜면 저장 높이에 드는 칸(stale-cell-cache.ts)
    else if (staleNumberCellCache(tc, root.ownerDocument as unknown as Document, ctxBase.styles, reflowMode)) for (const q of paras) { const lsa = findChildByLocalName(q, "linesegarray"); if (lsa) q.removeChild(lsa) }
  }
  // 쪽 절대 좌표로 적힌 캐시 — 본문·칸·글상자 줄이 모두 쪽 기준이라(칸 줄 시작 24610, 글상자 줄 = 상자 쪽 위치) 전부 버리고 다시 조판한다.
  // 그대로 쓰면 본문이 왼 여백만큼 오른쪽으로 밀려 잘리고 글상자 글은 상자 좌표의 두 배 자리(쪽 밖)에 그려졌다
  const absolute = !degenerate && absoluteTopCache(root, ML, BODY_W)
  if (absolute) {
    for (const lsa of Array.from(root.getElementsByTagName("*") as unknown as Element[]).filter(e => ln(e) === "linesegarray")) lsa.parentNode?.removeChild(lsa)
    ctxBase.warnings.push("조판 캐시가 쪽 기준 좌표로 적혀 있어 다시 조판해 렌더")
  }
  // 여백을 바꾸기 전 본문 폭으로 저장된 글 문단 줄: 그 문단부터 구역 끝까지 최상위 캐시를 버리고 지금 본문 폭으로 다시 짠다(staleWidthStart)
  const staleFrom = degenerate || absolute ? -1 : staleWidthStart(root, BODY_W, ctxBase.styles)
  if (staleFrom >= 0) {
    elements(root).filter(p => ln(p) === "p").slice(staleFrom).forEach(p => { const lsa = findChildByLocalName(p, "linesegarray"); if (lsa) p.removeChild(lsa) })
    ctxBase.warnings.push("옛 본문 폭으로 저장된 조판 캐시를 지금 본문 폭으로 다시 조판해 렌더")
  }
  rewrapGuideParas(root, ctxBase.styles, reflowMode)
  // 캐시 없는 최상위 문단이 섞인 문서(한컴 저장본에 개체만 든 문단 하나가 캐시 없이 남은 경우 등) — reflow 는 캐시 있는 문단은 그대로 두고
  // 없는 문단만 흐름 위치에 채운다. 종전엔 그 문단 개체를 쪽 맨 위(문단 원점)에 그렸다(보도자료 끝 로고 표가 1쪽 위에)
  // 칸·글상자·머리말 안 문단도 본다(한컴 저장본 꼬리말 글상자 문단이 캐시 없이 남아 그 안 표가 바깥 여백 없이 그려지던 것)
  const mixed = !doReflow && !degenerate && !absolute && Array.from(root.getElementsByTagName("*") as unknown as Element[]).some(p => ln(p) === "p" && !findChildByLocalName(p, "linesegarray"))
  // 저장 줄이 없는 최상위 문단: 다시 짜기가 채운 줄은 다단 영역도 1단으로 이어 쌓여 영역 좌표가 아니다(아래 단 영역 옮기기에서 뺀다)
  const uncachedTop = elements(root).some(p => ln(p) === "p" && !findChildByLocalName(p, "linesegarray"))
  /** 한컴 저장 줄을 그대로 쓰는 최상위 문단(다시 짜기는 줄 없는 문단만 채운다) */
  const savedTop = new Set(elements(root).filter(p => ln(p) === "p" && !!findChildByLocalName(p, "linesegarray")))
  const { probe, pageBase } = ctxBase
  if (doReflow || degenerate || absolute || mixed) reflowSection(root, ctxBase.styles, { BODY_W, BODY_H, slack: PH - MT - BODY_H }, reflowMode, probe && (() => probe.paged(pageBase)))

  // 페이지 분할 프리패스 — 최상위 lineseg vertpos는 페이지 로컬(페이지마다 0부터)이라
  // 역행 지점이 곧 페이지 경계다. 다단(colCount>1)은 단 이동도 vertpos가 리셋되지만
  // horzpos가 오른쪽으로 점프하므로, horzpos가 왼쪽으로 돌아올 때만 새 페이지로 본다.
  // vertpos "동일"도 문단 첫 seg + horzpos 비전진이면 경계다 — 페이지 전체가 표 하나인
  // 문단이 연속되면 vertpos가 매 페이지 0으로 같아서 strict 역행만으론 못 가른다
  // (의사일정표류: v0 문단 연속 → 뒤 페이지들이 전부 한 페이지에 겹침).
  // 문단 내부의 vertpos 동일 seg는 개체 좌우로 갈라진 같은 줄(h 우측 점프)이라 제외.
  const colPr = findFirst(root, "colPr")
  // 구역 중간 단 영역(다단 설정 나누기)은 줄 좌표를 쪽 좌표로 옮겨 두고, 다음 단으로 넘어간 줄은 쪽 나눔으로 보지 않는다(단 오프셋이 든 horzpos 라 아래 지역 좌표 판정은 안 한다)
  // 다시 짠 줄이 섞인 구역은 옮기지 않는다: 1단으로 쌓인 줄과 영역 좌표 줄이 섞여 단축키 표 3쪽 글 28개가 용지 밖으로 나갔다.
  // 저장 줄이 쪽 절대 좌표라 통째로 다시 짠 구역(absolute)은 옮긴다: 막으면 단 영역마다 쪽이 늘어 떠 있는 서식 문서(한컴 18쪽)가 22 → 65쪽
  const regions = uncachedTop && !absolute ? null : globalizeColumnRegions(root, BODY_W, BODY_H)
  const colSwitch = regions?.colSwitch
  const multiCol = num(colPr, "colCount", 1) > 1
  // 다단 lineseg 의 horzpos 는 단 기준 지역 좌표일 수 있다(한컴 저장 2단 시험지: 오른쪽 단도 horzpos 0) — 그러면 vertpos 리셋마다 단을 세고
  // 단 오프셋을 더해 그린다. 단 오프셋이 이미 든 문서(오른쪽 단 horzpos ≥ 단 폭)는 종전대로 horzpos 가 왼쪽으로 돌아올 때 새 쪽
  const colG = columnGeom(multiCol ? colPr : null, BODY_W), { n: nCol, w: colW } = colG
  let localCols = multiCol && !colSwitch
  if (localCols) for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    const lsa = findChildByLocalName(p, "linesegarray")
    for (const s of lsa ? elements(lsa) : []) if (ln(s) === "lineseg" && num(s, "horzpos") >= colW) { localCols = false; break }
    if (!localCols) break
  }
  const paraSegPages = new Map<Element, number[]>()
  const paraTops = new Map<Element, number>()
  /** 앞 쪽 끝에서 시작해 이 쪽으로 넘어온 떠 있는 표 — 쪽·위(그리기가 그 자리에 그린다) */
  const backPlace = new Map<Element, { page: number; y: number }>()
  const geom0 = ctxBase.styles.paraGeom
  /** 본문 표가 이어지는 마지막 쪽 */
  let tableEndPage = -1
  let nPages = 1
  let maxTopV = 0
  {
    let prevV = Number.NEGATIVE_INFINITY
    let prevH = Number.NEGATIVE_INFINITY
    /** 앞 줄 오른쪽 끝(horzpos + horzsize) */
    let prevHEnd = Number.NEGATIVE_INFINITY
    // 앞 줄의 끝(vertpos + vertsize + spacing) — 같은 vertpos 가 다시 와도 앞 줄이 그 자리에서 끝났으면(줄간격 음수로 겹친 줄) 새 쪽이 아니다.
    // 쪽 아래쪽의 같은 vertpos 도 새 쪽이 아니다 — 첫 빈 줄 감추기로 쪽 바닥 아래에 남긴 빈 문단들은 한 자리에 겹쳐 저장된다
    let prevEnd = Number.NEGATIVE_INFINITY
    /** 앞 줄의 글 끝(vertpos + 글 높이 + 간격). 개체 조종 글자만 든 줄은 줄 높이(vertsize)가 커도 글 높이만큼만 나아간다 */
    let prevTextEnd = Number.NEGATIVE_INFINITY
    let cur = 0, col = 0
    /** 쪽을 넘는 표가 끝나는 쪽 — 그 뒤 첫 쪽 리셋은 여기로 */
    let pendingEnd = 0, pendingEndY = 0, pendingTopY = -1
    /** pendingEnd 를 정한 표가 글 앞으로·글 뒤로 놓였다: 본문을 밀지 않는다 */
    let pendingOver = false
    /** 그 표의 바닥(아래 캡션과 바깥 아래 여백까지). 다시 짜기는 표 뒤 문단을 이 자리에 둔다 */
    let pendingBottom = Number.NaN
    let lastEnd = 0, lastPage = -1
    /** 앞 문단 아래 간격 — 문단 영역 위는 앞 문단 끝 + 이 간격(한컴 저장본: 아래 간격 600 뒤 문단의 떠 있는 표가 그 자리 + vertOffset) */
    let lastSA = 0
    /** 앞 문단까지 위아래 배치 표·그림·도형이 끝난 쪽·바닥(본문 로컬). 문단 위와 쌓인 개체의 문단 위 판정(flowStackedFloats floor) */
    let tbBottom: { page: number; y: number } | undefined
    /** 앞 문단들의 한 쪽에 든 위아래 배치 표(겹침 금지)가 차지한 자리: 쪽·위아래(본문 로컬)·가로, 바깥 여백까지 */
    const bands: Array<{ page: number; top: number; bottom: number; x: [number, number] }> = []
    /** 바로 앞 줄 — 쪽 바닥을 넘친 줄을 새 쪽으로 옮길 때 */
    let prevSeg: { s: Element; p: Element; pages: number[]; idx: number; vs: number; sp: number } | undefined
    /** 앞 쪽 바닥에 안 들어 새 쪽 맨 위로 넘어간 빈 문단만 있는 쪽 — 바로 뒤 쪽·단 나누기 문단이 이 쪽에 선다 */
    let overflowBlank = -1
    /** 지역 좌표 다단 — 단을 넘는 표가 끝나는 단(쪽 × 단 수 + 단)과 그 단의 표 바닥. 뒤 문단은 그 단에서(표 끝보다 위에 저장됐으면 다음 단) */
    let pendingCol = -1, pendingColY = 0
    /** 쪽을 넘는 어울림 표가 끝나는 쪽 — 뒤 문단은 옮기지 않고 쪽 수만 늘린다 */
    let floatEnd = 0
    /** 본문 바닥을 넘어 다음 쪽 맨 위로 넘긴 그림이 차지한 쪽과 그 쪽 첫 줄 자리(그림 몫) */
    const picPages = new Map<number, number>()
    /** 쪽마다 첫 줄 저장 vertpos · 그 쪽에 놓은 용지 기준 위 정렬 어울림·위아래 배치 개체의 바닥(본문 좌표) */
    const pageFirstV = new Map<number, number>(), paperBottoms = new Map<number, number[]>()
    /** 용지 기준 어울림·위아래 배치 개체가 옆 틈 없이 본문 아래 끝 너머까지 덮는 쪽과 그 덮인 범위(본문 좌표) */
    let cover: { page: number; top: number; bottom: number } | undefined
    /** 앞 문단 표 위 틈에 저장됐지만 제 위아래 배치 표가 그 틈에 들지 않아 앞 표 끝 쪽으로 옮긴 문단 — 그 표는 앞 표 바닥 아래에서 시작한다 */
    let floorPara: Element | undefined
    const topPs = elements(root).filter(q => ln(q) === "p")
    /** 쪽마다 나온 본문 각주의 영역 */
    const noteArea = noteAreas(root)
    /** 문단 p(줄 쪽 pages)의 표 tbl 이 page 쪽에서 시작할 때 비켜야 하는 각주 영역의 높이. 쪽 영역 제한을 끈 표(flowWithText 0)는 각주 위로도 내려간다
     *  (rhwp issue8520 scaffold_table_footnote 한컴 2024 PDF: 제한한 표는 두 행이 각주 영역 위에서 끝나고, 제한만 끈 같은 표는 다섯 행이 각주와 겹친다).
     *  글자처럼 취급하는 표는 줄 자리에 통째로 놓인다 */
    const notesFor = (tbl: Element, p: Element, pages: number[], page: number): number => {
      const pos = findChildByLocalName(tbl, "pos")
      return multiCol || localCols || pos?.getAttribute("treatAsChar") === "1" || pos?.getAttribute("flowWithText") === "0" ? 0 : noteArea.before(tbl, p, pages, page)
    }
    /** 그 표가 y(절대)에서 시작할 때 이어지는 쪽 수. 각주 영역과 줄 위로 올려 재는 몫(lead)을 그리기에도 남긴다(pushedLeads) */
    const planTable = (tbl: Element, p: Element, pages: number[], page: number, y: number, lead = 0): ReturnType<typeof tableContPages> => {
      const notes = notesFor(tbl, p, pages, page)
      if (lead || notes) pushedLeads.set(tbl, { ty: y, lead, notes })
      else pushedLeads.delete(tbl)
      return tableContPages(tbl, y, MT, BODY_H, ctxBase.extentMemo, PH - MT - BODY_H, cellFloatSpan(MT, BODY_H, ctxBase.extentMemo, PH - MT - BODY_H))
    }
    /** 최상위 줄마다 다음 최상위 줄의 저장 vertpos · 누적 저장 줄 쪽 나눔(spill)의 빼는 몫 · 앞 줄 저장 vertpos */
    const nextRaw = new Map<Element, number>()
    {
      let last: Element | undefined
      for (const q of topPs) { const l = findChildByLocalName(q, "linesegarray"); for (const sg of l ? elements(l) : []) if (ln(sg) === "lineseg") { if (last) nextRaw.set(last, num(sg, "vertpos")); last = sg } }
    }
    let spillBase = 0, prevRaw = Number.NEGATIVE_INFINITY
    /** 첫 빈 줄 감추기(secPr visibility hideFirstEmptyLine): 새 쪽 맨 위에 올 빈 문단을 앞 쪽 바닥 아래에 남긴다 */
    const hideFirstEmpty = findFirst(root, "visibility")?.getAttribute("hideFirstEmptyLine") === "1"
    for (const p of elements(root)) {
      if (ln(p) !== "p") continue
      const lsa = findChildByLocalName(p, "linesegarray")
      const segEls = lsa ? elements(lsa).filter(s => ln(s) === "lineseg") : []
      // 구역 끝 문단이 쪽 아래 붙임 위아래 배치 개체(vertRelTo=PAGE·vertAlign=BOTTOM, 결재문서 발신 틀)를 품으면 한컴은 그 줄을 쪽과 상관없이 vertpos 0 으로
      // 저장한다 — 되돌아감은 쪽 나눔 표지가 아니다. 앞 줄 끝 + 문단 간격 + 줄(간격 포함)이 개체 위에 들면 그 쪽에 두고 줄을 앞 줄 아래로 옮긴다
      // (한컴 PDF: 앞 줄 끝 7600 뒤 0 에 저장한 끝 문단·56600 뒤 0 에 저장한 끝 문단이 1쪽, 가린 결재문서 끝 문단도 1쪽. 저장 캐시 문서 21개는
      // 줄 간격까지 넣으면 개체 위에 227 이상 모자라 종전대로 새 쪽. 쪽 넘김 판정은 다시 짜기의 쪽 아래 붙임 몫(pageBottomReserve)과 같다)
      if (p === topPs[topPs.length - 1] && segEls.length === 1 && !multiCol && !localCols && pendingEnd <= cur && p.getAttribute("pageBreak") !== "1" &&
        num(segEls[0], "vertpos") < prevV && prevEnd > 0) {
        const reserve = pageBottomReserve(p)
        const at = prevEnd + lastSA + (geom0.get(p.getAttribute("paraPrIDRef") ?? "")?.spaceBefore ?? 0)
        if (reserve > 0 && at + num(segEls[0], "vertsize") + num(segEls[0], "spacing") <= BODY_H - reserve) segEls[0].setAttribute("vertpos", String(at))
      }
      // 문단의 글·떠 있는 개체 여부는 문단마다 한 번 — 줄마다 buildPara 를 다시 짜면 줄 수 × 글자 수라 20만 줄 문단에서 멈췄다
      let paraText: boolean | undefined, paraFloat: boolean | undefined
      const hasText = (): boolean => (paraText ??= buildPara(p).chars.some(c => c.ch.trim() !== ""))
      const hasFloat = (): boolean => (paraFloat ??= buildPara(p).objs.some(o => !o.inline))
      /** 글·개체·컨트롤 글이 없는 빈 문단인가 */
      let paraBlank: boolean | undefined
      const isBlank = (): boolean => (paraBlank ??= (() => { const pm = buildPara(p); return !pm.objs.length && !pm.chars.some(c => c.ch.trim() !== "" || !!c.ctrlText) })())
      const pagesOf: number[] = []
      /** 지역 좌표 다단에서 줄마다 단(쪽 × 단 수 + 단) */
      const colsOf: number[] = []
      let paraFirst = true
      for (const s of segEls) {
        // 누적으로 저장된 줄을 쪽 나눔한 뒤(아래 spill) 되돌아가지 않고 이어지는 줄은 넘긴 줄 자리를 새 쪽 0 으로 다시 적는다
        const raw = num(s, "vertpos")
        if (spillBase > 0) { if (raw >= prevRaw) s.setAttribute("vertpos", String(raw - spillBase)); else spillBase = 0 }
        prevRaw = raw
        let v = num(s, "vertpos")
        const h = num(s, "horzpos")
        if (localCols) {
          // 지역 좌표 다단 — 리셋마다 다음 단, 마지막 단 다음은 새 쪽
          if (paraFirst && pendingCol > cur * nCol + col) {
            // 앞 문단의 표가 단을 넘어 pendingCol 단에서 끝났다 — 한컴은 뒤 문단을 그 단 기준(표 끝 아래)으로 저장한다. 표 끝보다 위에 저장돼 있어도
            // 단 아래 절반이면 다음 단 맨 위가 아니다(표 끝을 조금 낮게 잰 것: 한컴 23684 에 저장된 뒤 문단, 잰 표 끝 25150)
            const g = v < pendingColY - 100 && v < BODY_H / 2 ? pendingCol + 1 : pendingCol
            cur = Math.floor(g / nCol); col = g % nCol
            pendingCol = -1
          } else if (v < prevV || (paraFirst && v === prevV && h <= prevH && v === 0 && prevEnd > v)) {
            // 쪽 나누기 문단은 남은 단을 건너 새 쪽
            if (paraFirst && p.getAttribute("pageBreak") === "1") { col = 0; cur++ } else if (++col >= nCol) { col = 0; cur++ }
          }
          if (col > 0) s.setAttribute("horzpos", String(h + Math.round(columnLeft(colG, col))))
        } else {
          // 세로 오프셋으로 앵커 줄 아래 띄운 표 위에 저장된 문단(되돌아가지 않고 표 위보다 위)은 앵커 쪽에 남는다 — 표 끝 쪽으로는 표 아래 문단부터
          // (한컴 PDF: vertOffset 8648 로 앵커 11200 아래 띄운 세 쪽 표 위 15400·17500 문단이 앵커 쪽, 58858 문단이 표 끝 쪽)
          // 글 앞으로·글 뒤로 놓은 표는 본문을 밀지 않는다: 뒤 문단은 저장 위치대로 흐른다(한컴 저장: 쪽 바닥에서 다음 쪽으로 이어지는 요구사항 표
          // 뒤 빈 문단들이 앵커 쪽에 이어지고, 넘친 문단은 다음 쪽 0 부터 표 꼬리 아래로 겹쳐 흐른다. 표 끝 쪽으로 보내면 되돌린 다음 문단이 한 쪽 더
          // 넘어가 표마다 1쪽씩 늘어 46 → 61쪽). 쪽 나누기 문단만 표 끝 다음 쪽이다(한컴 PDF: 글 앞 표 꼬리가 채운 쪽 다음에 쪽 나누기 "Ⅱ." 문단)
          // 그 틈에 저장된 문단이라도 제 위아래 배치 표가 틈(앞 표 위까지)에 들지 않으면 앵커 쪽에 남지 못한다: 문단은 앞 표가 끝나는 쪽, 표는 그 다음 쪽 맨 위
          // (rhwp issue8480 prism 한컴 2024 PDF 81~85쪽: 오프셋 3703 으로 줄 아래 띄운 <표 6>(앵커 쪽 9535 부터 두 쪽) 위 7812 에 저장된 빈 문단의
          // 57727 표가 83쪽 맨 위에서 84쪽까지, 뒤 문단은 82쪽 <표 6> 꼬리 아래, 쪽 나누기 문단은 85쪽. 앵커 쪽 7812 에 그려 두 표가 겹쳤다)
          const gapBlocked = paraFirst && pendingEnd > cur && v > prevV && v < pendingTopY - 100 && buildPara(p).objs.some(o => {
            const pos = findChildByLocalName(o.el, "pos")
            return o.tag === "tbl" && !o.inline && (o.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") === "TOP_AND_BOTTOM" && (pos?.getAttribute("vertRelTo") ?? "PARA") === "PARA" &&
              v + Math.max(0, paraVertOffset(pos)) + num(findChildByLocalName(o.el, "outMargin"), "top") + Math.max(o.height, measureTableHeight(o.el, ctxBase.extentMemo)) > pendingTopY
          })
          // 앞 줄에 이어지는 자리가 아니라 표 바닥에 꼭 맞춰 저장된 문단은 표 위 틈에 든 것이 아니다: 앵커 줄보다 아래 자리여도 표가 끝나는 쪽이다. 표째 다음 쪽으로
          // 간 표가 앵커 줄보다 낮은 데서 끝나면 이렇다(rhwp issue8688 1079930 한컴 저장본: 36032 줄에 앵커해 세 쪽 뒤 43942 에서 끝나는 표 뒤 빈 문단 43942.
          // 표 뒤 쪽에서 끝나는 표 다음 문단 2,299개 가운데 앵커 쪽에 남은 190개는 모두 앞 줄 끝에 이어진다). 다시 짜기가 표 바로 아래에 둔 문단(belowSplit)도 같다
          const underTable = paraFirst && pendingEnd > cur && (belowSplit.has(p) || (Math.abs(v - pendingBottom) <= 100 &&
            Math.abs(v - prevEnd - lastSA - (geom0.get(p.getAttribute("paraPrIDRef") ?? "")?.spaceBefore ?? 0)) > 100))
          const from = paraFirst ? floatFrom.get(p) : undefined
          if (from) {
            // 다시 짠 문단의 첫 줄이 제 표가 끝난 쪽에 있다. 표는 다시 짜기가 둔 자리에서 시작한다
            const omF = findChildByLocalName(from.tbl, "outMargin"), page = !from.turn ? cur : pendingEnd > cur ? pendingEnd + from.turn - 1 : cur + 1
            backPlace.set(from.tbl, { page, y: MT + from.top + num(omF, "top") + paraVertOffset(findChildByLocalName(from.tbl, "pos")) })
            cur = page + from.pages
            pendingEnd = 0
          } else if (gapBlocked && !underTable) { cur = pendingEnd; pendingEnd = 0; floorPara = p }
          else if (paraFirst && pendingEnd > cur && (underTable || !(v > prevV && v < pendingTopY - 100)) && !(pendingOver && p.getAttribute("pageBreak") !== "1")) {
            // 앞 문단의 표가 쪽을 넘어 pendingEnd 쪽에서 끝났다 — 이 문단은 그 쪽(표 끝 아래), 표 끝보다 위에 저장돼 있으면 다음 쪽.
            // 쪽 아래 절반에 저장된 문단은 다음 쪽 맨 위가 아니다(표 끝을 조금 낮게 잰 것: 쪽 바닥까지 채운 표 끝 41389, 한컴 표 바닥 41272 아래 41288 문단)
            // 쪽 나누기 문단은 표 꼬리 쪽 다음 쪽이다. 꼬리가 쪽 위쪽에서 끝나 저장 줄이 그 아래여도(한컴 PDF: 여러 쪽 법령 표 꼬리 아래 15000 에
            // 저장된 쪽 나누기 "3. 진로교육" 표 문단이 다음 쪽 맨 위. 꼬리 쪽에 두면 쪽 나누기마다 한 쪽씩 줄었다)
            // 아래 절반이라도 표 끝보다 한참(2000 넘게) 위에 저장된 떠 있는 개체 문단은 잰 표 끝의 오차가 아니다: 다음 쪽(개체 없는 문단은 보지 않는다,
            // parse 와 같다. #399 제안요청서: 두 쪽 표 끝 75544 뒤 47567 에 저장된
            // 다음 요구사항 표 문단은 줄이 제 표 47285 + 바깥 여백에 밀린 다음 쪽 자리. 같은 쪽에 두면 두 표가 겹치고 목차보다 한 쪽 적었다)
            // 개체 없는 문단이 쪽 맨 위가 아닌 자리(2000 넘게)에 잰 표 끝보다 조금(3000 안) 위로 저장됐으면 잰 표 끝이 길었던 것이다: 그 쪽 표 끝 아래
            // (한컴 PDF: 세 쪽 66행 위임전결 표 뒤 빈 문단 30681, 잰 표 끝 32887. 다음 쪽으로 보내 "5. 특별민원심사과" 부터 한 쪽씩 밀렸다).
            // 다시 짠 문단은 줄이 잰 표 끝을 따랐으니 보지 않는다(rhwp issue1891 80168 HWPX reflowPages 155 → 151쪽으로 줄었다)
            const overshoot = savedTop.has(p) && v >= 2000 && pendingEndY - v <= 3000 && !buildPara(p).objs.length
            cur = (v < pendingEndY - 100 && (v < BODY_H / 2 || (v < pendingEndY - 2000 && buildPara(p).objs.some(o => !o.inline))) && !overshoot) || p.getAttribute("pageBreak") === "1" ? pendingEnd + 1 : pendingEnd
            pendingEnd = 0
          } else {
            // 쪽 바닥을 넘친 줄 뒤에 그보다 조금 위(본문 아래 절반)로 저장된 빈 문단은 새 쪽이 아니다 — 쪽 바닥에 겹쳐 저장된 빈 줄
            // (한컴 PDF: 본문 55559 를 넘친 55174 빈 문단 뒤 54674 빈 문단이 같은 쪽. 새 쪽으로 읽어 편람에 빈 쪽이 넷 생겼다)
            // 다음 쪽 맨 위로 넘긴 그림 몫 자리에 저장된 빈 문단은 그 그림 쪽 첫 문단이다(rhwp issue8842 hpv_cohort_final_report 한컴 2020 PDF 162쪽:
            // 앞 쪽 바닥을 넘친 빈 줄 65363 뒤 60135 빈 문단 = 넘긴 원고 그림 60135 아래)
            const tailBlank = v < prevV && paraFirst && prevEnd > BODY_H && v > BODY_H / 2 && segEls.length === 1 &&
              !buildPara(p).objs.length && !buildPara(p).chars.some(c => c.ch.trim() !== "" || !!c.ctrlText) && !(Math.abs((picPages.get(cur + 1) ?? NaN) - v) <= 100)
            // 앞 문단이 개체·글 없는 빈 줄이고 이 문단(줄·떠 있는 개체)을 그 뒤에 이어도 본문에 들면 같은 vertpos 는 새 쪽이 아니다 — 한컴 캐시라면
            // 앞 줄 끝에 저장했다(rhwp stored-nested-content-flow 합성 입력 22개 한컴 2020 PDF 1쪽: 구역 정의만 든 빈 첫 문단과 다음 문단이 모두 vertpos 0)
            const blankFits = paraFirst && v === prevV && !!prevSeg && prevSeg.p !== p && p.getAttribute("columnBreak") !== "1" && (() => {
              const pm = buildPara(prevSeg!.p), m = buildPara(p)
              // 글자처럼 놓은 개체가 줄 높이보다 큰 캐시(줄이 개체를 담지 않음)는 그 판단 근거가 못 된다 — 종전대로 새 쪽
              const lineMax = maxOf(segEls.map(sg => num(sg, "vertsize")), 0), paraEnd = maxOf(segEls.map(sg => num(sg, "vertpos") + num(sg, "vertsize")), 0)
              return !pm.objs.length && !pm.chars.some(c => c.ch.trim() !== "" || !!c.ctrlText) && m.objs.every(o => !o.inline || o.height <= lineMax + 100) &&
                prevEnd + Math.max(paraEnd, maxOf(m.objs.filter(o => !o.inline).map(o => o.height), 0)) <= BODY_H
            })()
            // 문단 안 같은 vertpos 줄은 앞 줄 글이 나아간 때만 새 쪽이다(rhwp issue7333 aaaaaa 한컴 2020 PDF: 글 앞 사각형 조종 글자 줄(글 높이 1200,
            // 간격 −1200)과 인라인 표 줄이 둘 다 7760, 같은 쪽)
            // horzpos 가 앞 줄보다 큰 같은 vertpos 줄은 어울림 줄 조각·다음 단·앞 문단 옆에 놓인 문단이라 넘기지 않는데, 1단 구역의 문단 첫 줄이 앞 줄
            // 가로 범위 안에서 시작하면 옆에 놓일 수 없다(들여 쓴 것): 새 쪽(rhwp issue8677 1411000 한컴 2020 PDF 83·85쪽: 왼쪽 여백 200 인 쪽만 한 서식
            // 표 문단이 폭 42524 인 앞 서식 문단과 같은 vertpos 0, 앞 쪽에 겹쳐 그렸다. 문단을 나란히 놓은 issue2019 floating_form 66곳은 앞 줄 끝 뒤)
            const brk = v < prevV
              ? (!multiCol || h <= prevH) && !tailBlank && !colSwitch?.has(s)
              : (v === prevV && (h <= prevH || (paraFirst && !multiCol && !colSwitch?.has(s) && h < prevHEnd)) && prevEnd > v && v < BODY_H / 2 && !blankFits && (paraFirst || prevTextEnd > v))
            // 쪽 나누기 문단은 저장 vertpos 가 되돌아가지 않았어도 새 쪽 — 한컴 PDF: 쪽 나누기 목차 문단이 vertpos 1500 으로 저장돼도 다음 쪽 맨 위
            // 본문 아래쪽에 저장된 쪽 나누기 문단도 첫 줄이 제 위아래 개체에 밀린 자리(= 바깥 위 + 높이 + 바깥 아래, 새 쪽 맨 위 기준)면 새 쪽 —
            // 한컴 PDF: 줄 64320·66927 이 표 64038·66645(+바깥 여백)에 밀린 서식 표가 둘 다 다음 쪽 맨 위. 다시 짜기가 새 쪽에서 시작한 문단은 늘 새 쪽이다
            const pushedFromTop = (): boolean => buildPara(p).objs.some(o => !o.inline && (o.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") === "TOP_AND_BOTTOM" &&
              (findChildByLocalName(o.el, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA" && linePushedBy(o, v, 0))
            const pbrk = !brk && paraFirst && prevV !== Number.NEGATIVE_INFINITY && (turnedParas.has(p) || p.getAttribute("pageBreak") === "1" &&
              (v < BODY_H / 2 || pushedFromTop()))
            // 쪽 위쪽에서 앞 줄 끝보다 위에 시작하는 첫 줄은, 둘을 합치면 본문 높이를 넘으면 새 쪽이다 — 한컴은 쪽마다 쪽을 채우는
            // 인라인 표를 vertpos 0·700 으로 저장한다(한컴 PDF 2쪽, 0 으로 되돌아가지 않아 1쪽에 겹쳐 그리던 것).
            // 본문 아래쪽이어도 새 쪽 맨 위에 놓인 제 위아래 개체에 밀린 자리면 같다(rhwp issue8481 mode4 최종보고서 한컴 2024 PDF 165쪽: 0 에서 64090 을
            // 차지하는 표 줄 다음 문단의 첫 줄 62346 = 오프셋 2660 + 표 59120 + 바깥 여백 566. 앞 쪽 줄로 읽어 표가 오프셋 없이 165쪽 맨 위에 있었다)
            const obrk = !brk && !pbrk && !multiCol && paraFirst && v > prevV && v < prevEnd - 100 &&
              (v < BODY_H / 2 ? prevEnd + num(s, "vertsize") > BODY_H : prevEnd + v > BODY_H && pushedFromTop())
            // 앞 쪽 바닥에 안 들어 새 쪽 맨 위로 넘어간 빈 문단 바로 뒤의 단 나누기 문단은 그 쪽에 선다 — 한컴은 둘 다 새 쪽 0 에 저장하지만
            // 인쇄는 빈 쪽 없이 한 쪽(같은 판 한컴 PDF: 1단 구역 단 나누기 문제 문단이 넘어간 빈 문단과 같은 쪽 맨 위, 47 → 46쪽).
            // 쪽 나누기 문단이면 한컴도 빈 문단 쪽을 찍는다(같은 판 한컴 PDF: 넘어간 빈 문단 쪽 다음에 쪽 나누기 그림 문단이 새 쪽, 66쪽)
            const blankKeep = brk && paraFirst && v === 0 && !multiCol && overflowBlank === cur && cur > tableEndPage &&
              p.getAttribute("columnBreak") === "1" && p.getAttribute("pageBreak") !== "1"
            const overflowed = brk && paraFirst && !multiCol && prevEnd + num(s, "vertsize") > BODY_H && p.getAttribute("pageBreak") !== "1" && p.getAttribute("columnBreak") !== "1" &&
              segEls.length === 1 && !buildPara(p).objs.length && !buildPara(p).chars.some(c => c.ch.trim() !== "" || !!c.ctrlText)
            if (paraFirst) overflowBlank = -1
            // 그런 개체가 덮은 범위 안에 본문 폭으로 저장된 문단 첫 줄은 개체를 피한 줄이 아니다 — 개체 아래는 본문 밖이니 다음 쪽이다(rhwp issue8842
            // hpv_cohort_final_report 한컴 2020 PDF 169·170쪽: "[첨부 2 IRB 승인서]" 문단의 용지 기준 어울림 그림 둘(아래 끝 본문 67395 > 67184) 뒤
            // 60763 에 저장된 빈 문단부터 170쪽, 그 쪽에 앵커한 셋째 그림 아래 자리. 같은 쪽에 두어 그림 셋이 169쪽에 겹치고 한 쪽 모자랐다)
            const covered = !brk && !pbrk && !obrk && paraFirst && !multiCol && !!cover && cover.page === cur && v > prevV && v >= cover.top && v + num(s, "vertsize") <= cover.bottom &&
              num(s, "horzsize") >= BODY_W - 100
            // 되돌아가지 않고 본문 아래 끝보다 아래에 저장된 줄(쪽마다 0 부터 세지 않고 누적한 저장)은 다음 쪽 맨 위다 — 다음 줄도 되돌아가지 않을 때만
            // (rhwp issue3798 page_end_trailing_spill 한컴 2020 PDF 2쪽: 본문 70018 아래 71400·73800 … 에 저장된 "다음쪽본문" 여섯 줄이 2쪽 맨 위부터.
            // 한 쪽 캔버스를 늘려 그렸다). 다음 줄이 되돌아가면 종전대로(쪽 바닥을 넘친 줄 뒤 새 쪽)
            // 다음 줄이 같은 자리를 되풀이해도(한컴 쪽 나눔 표지) 종전대로다. rhwp issue5870 한컴 저장본: 본문 70014 아래 70840 의 줄 뒤 다음 문단 첫 줄도
            // 70840, 그다음 3220. 넘기면 그 줄 혼자 한 쪽이 되어 rhwp 시험의 63쪽이 64쪽이었다
            const nextV = nextRaw.get(s)
            // 구역 끝 줄(뒤 줄 없음)은 바닥이 본문 아래 끝을 넘기만 해도 다음 쪽 맨 위다 — 글 있는 줄만(rhwp issue9698 top_caption_picture_next_page 한컴 2020 PDF
            // 6쪽: 본문 65767 에 64656 + 1200 으로 89 넘친 끝 줄 "혜택 등을 부여하는 것으로 알려짐." 이 6쪽 맨 위. 5쪽 꼬리말 자리에 그렸다)
            // 저장 줄 그대로 쓰는 글 문단만 — 떠 있는 개체를 품은 문단 줄은 개체에 밀려 개체 바닥 아래(본문 밖)에 저장된다(쪽을 넘는 표의 앵커 줄)
            // 글 없는 빈 줄은 넘기지 않는다 — 한컴은 본문 아래로 넘친 끝 빈 문단으로 쪽을 늘리지 않는다(코리아 보도자료 156782384 한컴 PDF 4쪽:
            // 본문 72850 아래 72986 에 저장된 끝 빈 문단)
            // 첫 빈 줄 감추기를 끈 구역은 빈 줄도 글 줄처럼 넘긴다: 감추지 않는 빈 문단은 본문 아래에 남지 못한다(rhwp issue7486 pr7487 한컴 2020 PDF:
            // 빈 문단 91개를 1000·1300 씩, 61개를 1600 씩, 34개를 2000 씩, 23개를 3000 씩 쌓아 저장한 구역이 모두 2쪽. 넘기지 않아 1쪽이었다.
            // 156782384 는 감추기를 켠 구역이다)
            const plainSaved = savedTop.has(p) && !hasFloat() && (hasText() || (!hideFirstEmpty && isBlank()))
            const tailOver = nextV === undefined && v < BODY_H && v + num(s, "vertsize") > BODY_H && hasText()
            // 본문 높이가 0 이하인 쪽(여백이 용지보다 큰 합성 입력)은 줄마다 새 쪽이다(rhwp issue9807 same-page-shapes·paper-shapes 한컴 2024 PDF: 59528 × 9000
            // 용지에 위아래 여백 10504 — 49·12쪽, 쪽마다 한 줄. 한 쪽 캔버스를 늘려 1쪽이었다)
            // 용지 높이가 32비트 부호 범위를 넘어 음수로 읽힌 입력은 한컴 PDF 근거가 없어 넘기지 않는다(rhwp issue10093 pagepr_height_beyond_signed
            // 높이 3000000000: 9쪽이 333쪽이 됐다)
            const lineEach = BODY_H <= 0 && PH > 0 && !multiCol && prevV !== Number.NEGATIVE_INFINITY && v > prevV
            const spill = !brk && !pbrk && !obrk && !covered && !multiCol && (lineEach || (BODY_H > 0 && plainSaved && v > prevV && ((v >= BODY_H && (nextV === undefined || nextV > raw)) || tailOver)))
            if ((brk && !blankKeep) || pbrk || obrk || covered || spill) cur++
            // 다시 짜기가 이 문단 앞에 둔 각주만 든 쪽은 건너뛴다
            if (paraFirst && (brk || pbrk)) cur += noteOnlyPages.get(p) ?? 0
            if (spill) { spillBase += v; s.setAttribute("vertpos", "0"); v = 0 }
            if (overflowed) overflowBlank = cur
            // 쪽 바닥을 넘친 줄 다음에서 쪽이 바뀌고 그다음 줄이 그 줄을 새 쪽 맨 위에 둔 자리면(vertpos = 앞 줄 높이 + 간격), 넘친 줄도 새 쪽 맨 위다
            // — 한컴은 그 줄 vertpos 를 앞 쪽 값(73135, 본문 높이 72852)으로 저장하고 PDF 에선 다음 쪽 맨 위에 찍는다
            if (brk && prevSeg && prevV + prevSeg.vs > BODY_H && v === prevSeg.vs + prevSeg.sp && prevSeg.pages[prevSeg.idx] === cur - 1) {
              prevSeg.pages[prevSeg.idx] = cur
              prevSeg.s.setAttribute("vertpos", "0")
              if (prevSeg.idx === 0) paraTops.set(prevSeg.p, 0)
              if (prevSeg.p !== p) { lastPage = cur; lastEnd = v; lastSA = 0 }
            }
          }
        }
        // 쪽 나누기 문단이 되돌아가지 않고 앞 쪽에 이어지는 자리에 저장됐는데 제 개체에 밀린 자리도 아니면 낡은 값이다: 새 쪽 맨 위로 옮긴다(rhwp issue2063
        // continuation_bottom_reserve 한컴 PDF 4·7·10쪽: 5440 에 저장된 쪽 나누기 문단의 44042 표가 쪽 맨 위. 표본 2,976문서에서 개체가 하나인 다른 쪽
        // 나누기 문단은 제 표에 밀린 자리거나 용지 기준 개체다). 개체가 여럿인 문단은 밀린 몫을 가릴 근거가 없어 그대로 둔다
        if (paraFirst && !multiCol && !localCols && p.getAttribute("pageBreak") === "1" && savedTop.has(p) && prevV !== Number.NEGATIVE_INFINITY && v >= prevV) {
          const sb = geom0.get(p.getAttribute("paraPrIDRef") ?? "")?.spaceBefore ?? 0, fl = buildPara(p).objs.filter(o => !o.inline)
          if (v > sb + 300 && fl.length <= 1 && !fl.some(o => (findChildByLocalName(o.el, "pos")?.getAttribute("vertRelTo") ?? "PARA") !== "PARA" || linePushedBy(o, v, sb) || linePushedBy(o, v, 0))) {
            spillBase += v - sb
            s.setAttribute("vertpos", String(sb))
            v = sb
          }
        }
        paraFirst = false
        pagesOf.push(cur)
        if (!pageFirstV.has(cur)) pageFirstV.set(cur, v)
        colsOf.push(cur * nCol + col)
        prevSeg = { s, p, pages: pagesOf, idx: pagesOf.length - 1, vs: num(s, "vertsize"), sp: num(s, "spacing") }
        maxTopV = Math.max(maxTopV, v + num(s, "textheight", 1000))
        prevV = v
        prevH = h
        prevHEnd = h + num(s, "horzsize")
        prevEnd = v + num(s, "vertsize") + num(s, "spacing")
        prevTextEnd = v + num(s, "textheight", num(s, "vertsize")) + num(s, "spacing")
      }
      paraSegPages.set(p, pagesOf)
      const prevEnd0 = lastEnd, prevPage0 = lastPage
      // 문단 위는 앞 문단 끝 + 아래 간격이고, 앞 문단의 위아래 배치 개체가 그보다 아래로 뻗어 첫 줄이 그 바닥 아래에 저장됐으면 그 바닥이다(rhwp issue5714
      // vietnam_labor_report 한컴 2020 PDF 76·94쪽: 표 바닥 45171 뒤 빈 문단 줄 66753 = 45171 + 제 그림 21582, 그림은 줄 위. 앞 줄 끝에서 재면 밀린 줄인 줄 몰라
      // 그림을 줄 아래, 쪽 밖에 그렸다)
      const flowTop = pagesOf[0] === lastPage ? lastEnd + lastSA : 0
      if (segEls.length) paraTops.set(p, tbBottom?.page === pagesOf[0] && tbBottom.y > flowTop && num(segEls[0], "vertpos") >= tbBottom.y - 10 ? tbBottom.y : flowTop)
      if (segEls.length) { const ls = segEls[segEls.length - 1]; lastEnd = num(ls, "vertpos") + num(ls, "vertsize") + num(ls, "spacing"); lastPage = pagesOf[pagesOf.length - 1]; lastSA = geom0.get(p.getAttribute("paraPrIDRef") ?? "")?.spaceAfter ?? 0 }
      // 이 문단의 본문 표가 쪽을 넘어 이어지면, 다음 쪽 리셋은 표가 끝나는 쪽으로
      if (segEls.length) {
        const m0 = buildPara(p)
        let sqStack: Map<Element, number> | undefined
        let sqFlow: Map<Element, { page: number; y: number }> | undefined
        let tbStackP: Map<Element, number> | undefined
        let tbFlowP: ReturnType<typeof flowStackedFloats> | undefined
        let floatAt: ReturnType<typeof floatPlacer> | undefined
        /** 이 문단의 앞 표가 앵커 쪽에서 시작해 다음 쪽으로 이어졌다(앵커 쪽 뒤 글 자리를 그 표가 채운다) · 그 표로 정한 뒤 문단 위 한계 */
        let anchorFilled = false, anchorTopY = -1
        /** 첫 줄에 앵커한 위아래 배치 표가 그 줄 자리를 덮고 쪽을 넘었나, 그런 표들이 놓인 자리(그리기 고정)와 끝(쪽·바닥) */
        let lineCovered = false
        const ownFloats: Array<{ el: Element; page: number; y: number }> = []
        let ownEnd: { page: number; y: number } | undefined
        const tbFloorP = tbBottom && tbBottom.page === pagesOf[0] ? tbBottom.y : 0
        const tbAheadP = tbBottom && tbBottom.page > pagesOf[0] ? { pages: tbBottom.page - pagesOf[0], y: tbBottom.y } : undefined
        /** 문단의 위아래 배치 개체 수 · 글도 인라인 개체도 없는 문단인가 · 글이나 인라인 개체가 있나(개체마다 문단을 다시 훑으면 개체 수의 제곱이다) */
        const nTb = m0.objs.filter(q => !q.inline && (q.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") === "TOP_AND_BOTTOM").length
        /** 위아래 배치 개체와 함께 쌓는 어울림 개체 */
        const sqMixed = new Set(squareInStack(m0).map(q => q.el))
        const noInk = m0.objs.length > 0 && !m0.objs.some(q => q.inline) && !m0.chars.some(c => c.ch !== "" && !c.nb && c.ch.trim() !== "")
        const hasInk = m0.objs.length > 0 && (m0.objs.some(q => q.inline) || m0.chars.some(c => c.ch.trim() !== ""))
        for (const o of m0.objs) {
          // 용지 기준·위 정렬 어울림(위아래 배치) 개체가 옆에 글 들 틈(SIDE_GAP_MIN) 없이 본문 아래 끝 너머까지 덮으면 앵커 쪽의 덮인 범위를 적는다(위 covered)
          const wrapO = o.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM", posO = findChildByLocalName(o.el, "pos")
          if (!o.inline && !localCols && (wrapO === "SQUARE" || wrapO === "TOP_AND_BOTTOM") && posO?.getAttribute("vertRelTo") === "PAPER" && (posO.getAttribute("vertAlign") ?? "TOP") === "TOP"
            && sideGap(floatSpanX(o.el, o.width, BODY_W, m0.paraPrId != null ? geom0.get(m0.paraPrId) : undefined), BODY_W) < SIDE_GAP_MIN) {
            const omO = findChildByLocalName(o.el, "outMargin"), top = paraVertOffset(posO) - paperOrigin(o.el)[1] - num(omO, "top"), bottom = top + num(omO, "top") + o.height + num(omO, "bottom")
            if (bottom > BODY_H && top < BODY_H / 2) cover = { page: pagesOf[0], top, bottom }
          }
          // 용지 기준 위 정렬 어울림·위아래 배치 개체의 바닥(본문 좌표)을 놓인 쪽에 적는다. 새 쪽 첫 줄에 앵커한 그림인데 앞 쪽 첫 줄이 이 바닥 자리에
          // 저장됐고 앞 쪽에 놓인 개체로는 그 자리가 설명되지 않으면 그림은 앞 쪽이다. 한컴은 문단을 앞 쪽에서 짜며 그림을 먼저 놓고, 그림에 밀린 앞 쪽 줄
          // 뒤에 앵커 줄이 들지 않아 줄만 다음 쪽으로 보냈다(rhwp issue8842 hpv_cohort_final_report 한컴 2020 PDF 172쪽: 첫 줄 61656 = image81 바닥
          // 7187 + 62969 − 본문 위 8500, 앵커 줄은 173쪽 62532. 앵커 쪽에 그려 172쪽이 비고 173쪽에 그림 둘이 겹쳤다)
          if (!o.inline && !multiCol && !localCols && posO?.getAttribute("vertRelTo") === "PAPER" && (posO.getAttribute("vertAlign") ?? "TOP") === "TOP" && (wrapO === "SQUARE" || wrapO === "TOP_AND_BOTTOM")) {
            const omO = findChildByLocalName(o.el, "outMargin"), voO = num(posO, "vertOffset"), topO = (voO >= 2 ** 31 ? voO - 2 ** 32 : voO) + num(omO, "top")
            const botO = topO + o.height + num(omO, "bottom") - MT, fv = pageFirstV.get(prevPage0)
            const kO = Math.max(0, m0.segs.findIndex((sg, k) => sg.textpos <= o.index && (k === m0.segs.length - 1 || m0.segs[k + 1].textpos > o.index)))
            if (o.tag === "pic" && kO === 0 && pagesOf[0] === prevPage0 + 1 && pageFirstV.get(pagesOf[0]) === num(segEls[0], "vertpos") && fv !== undefined &&
              Math.abs(fv - botO) <= 10 && !(paperBottoms.get(prevPage0) ?? []).some(b => Math.abs(b - fv) <= 10)) {
              backPlace.set(o.el, { page: prevPage0, y: topO })
              paperBottoms.set(prevPage0, [...(paperBottoms.get(prevPage0) ?? []), botO])
              continue
            }
            paperBottoms.set(pagesOf[kO], [...(paperBottoms.get(pagesOf[kO]) ?? []), botO])
          }
          // 한 문단의 겹침 금지 어울림 그림 둘 이상은 가로로 겹치는 앞 그림 아래로 쌓이고, 남은 자리에 안 들면 다음 쪽 본문 맨 위에서 이어 쌓인다
          // (rhwp issue8842 hpv_cohort_final_report 한컴 2020 PDF 211~234쪽: 한 문단에 자리 0/0 으로 앵커한 42520×60110 그림 24장이 쪽마다 한 장,
          // 둘째부터 본문 맨 위. 저장 줄도 쪽마다 그림 옆 3480 폭이다. 앵커 자리에 24장을 겹쳐 그려 212쪽부터 비었다)
          if (o.tag === "pic" && !o.inline && !localCols) {
            const f = (sqFlow ??= flowSquareStack(m0, ctxBase.extentMemo, paraTops.get(p) ?? 0, BODY_H)).get(o.el)
            if (f) {
              backPlace.set(o.el, { page: pagesOf[0] + f.page, y: MT + f.y })
              floatEnd = Math.max(floatEnd, pagesOf[0] + f.page)
              continue
            }
          }
          if (o.tag !== "tbl") {
            if (o.inline || multiCol || regions?.paraCols.has(p) || (posO?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") continue
            const omO = findChildByLocalName(o.el, "outMargin"), need = num(omO, "top") + o.height + captionExtra(o.el) + num(omO, "bottom")
            const at = (floatAt ??= floatPlacer(p, m0, ML, MT, BODY_W, { geom, extentMemo: ctxBase.extentMemo, styles: ctxBase.styles, paraTops, page: pagesOf[0] }, 0, pagesOf))(o)
            let page = at.page ?? pagesOf[0], top = at.y - MT - num(omO, "top")
            // 쪽 영역 안으로 제한한 그림·도형은 바깥 여백과 캡션까지 본문 아래 끝에 들지 않으면 그 개체만 세로 오프셋 없이 다음 쪽 본문 맨 위다. 앵커 문단의 글은
            // 제자리고, 배치(어울림·위아래·글 앞뒤)와 앵커 문단의 글 여부는 상관없다. 한컴 PDF 짝에서 본문 바닥 근처에 놓인 그림 230개 가운데 다음 쪽 맨 위에
            // 찍힌 12개가 모두 넘치는 그림이고, 바닥에 꼭 맞는 그림 약 20개는 제자리다. 제한을 끈 그림은 넘쳐도 그 쪽에 남는다
            // (rhwp issue8660 한컴 2020 PDF: 본문 65762 를 75 넘은 그림은 2쪽, 꼭 맞으면 1쪽)
            if (posO?.getAttribute("flowWithText") !== "0" && top > 0 && top + need > BODY_H) {
              page++; top = 0
              if (wrapO === "TOP_AND_BOTTOM") {
                // 위아래 배치끼리는 겹치지 않는다: 그 쪽에 먼저 넘어간 개체 아래, 거기도 안 들면 또 다음 쪽(rhwp issue8842 hpv_cohort_final_report 한컴 2020 PDF
                // 160~162쪽: 한 쪽 바닥에 앵커한 원고 그림 둘이 차례로 다음 두 쪽 맨 위)
                if (tbBottom && tbBottom.page >= page) { page = tbBottom.page; top = tbBottom.y; if (top + need > BODY_H) { page++; top = 0 } }
                picPages.set(page, top + need)
                // 뒤 문단: 앵커 쪽에 이어 저장된 문단은 그 쪽, 되돌아간 문단은 그림 쪽의 그림 아래, 쪽 나누기 문단은 그다음 쪽(rhwp issue9698 top_caption_picture_next_page
                // 한컴 2020 PDF 3·4쪽: 43560 에 앵커한 위 캡션 그림 27330 이 4쪽 맨 위, 4쪽 첫 문단 27330. issue5941 native-neartop-reset 128~130쪽: 129쪽에 그림
                // 혼자, 뒤 쪽 나누기 문단은 130쪽)
                if (pagesOf[0] + 1 > pendingEnd) { pendingEnd = pagesOf[0] + 1; pendingEndY = need; pendingTopY = Number.POSITIVE_INFINITY; pendingOver = false; pendingBottom = Number.NaN }
              }
              backPlace.set(o.el, { page, y: MT + top + num(omO, "top") })
              floatEnd = Math.max(floatEnd, page)
            }
            if (wrapO === "TOP_AND_BOTTOM" && (!tbBottom || page > tbBottom.page || (page === tbBottom.page && top + need > tbBottom.y))) tbBottom = { page, y: top + need }
            continue
          }
          const pos = findChildByLocalName(o.el, "pos"), om = findChildByLocalName(o.el, "outMargin")
          if (!o.inline && (pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") continue
          // 앵커 글자가 든 줄(떠 있는 개체도 — anchorObject 와 같다)
          const segK = Math.max(0, m0.segs.findIndex((sg, k) => sg.textpos <= o.index && (k === m0.segs.length - 1 || m0.segs[k + 1].textpos > o.index)))
          const segV = num(segEls[segK], "vertpos")
          // 떠 있는 표 위치는 anchorObject 와 같은 규칙 — 글을 밀어낸 표(줄이 표 아래에 있음)는 줄 위쪽
          const h = Math.max(o.height, measureTableHeight(o.el, ctxBase.extentMemo)), omT = num(om, "top"), omB = num(om, "bottom")
          if (floatFrom.get(p)?.tbl === o.el) {
            // 자리는 줄을 읽을 때 정했다. 그 쪽의 각주 높이를 그리기에 넘긴다
            const at = backPlace.get(o.el)!, cap = captionOf(o.el)
            planTable(o.el, p, pagesOf, at.page, at.y + (cap?.side === "TOP" ? cap.h + cap.gap : 0))
            continue
          }
          // 다시 짠 문단은 다시 짜기가 둔 표 자리 그대로다
          const lead0 = segK === 0 && !localCols && !o.inline ? floatLead.get(o.el) : undefined
          const pushed = lead0 !== undefined ? segV - lead0 : segV - (omT + h + omB) - tableCaptionPush(o, segV, paraTops.get(p))
          // 줄을 아래로 미는 떠 있는 표: 위아래 배치와 옆에 글 들 틈(SIDE_GAP_MIN) 없는 어울림 표(rhwp issue1891 external_bindata_link 한컴 2020
          // PDF 27~30쪽: 온 폭 어울림 표 문단의 글 줄이 표 끝 쪽 표 끝 자리에 저장됐다)
          const wrap0 = o.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM"
          const pushLike = !o.inline && (wrap0 === "TOP_AND_BOTTOM" ||
            (wrap0 === "SQUARE" && sideGap(floatSpanX(o.el, o.width, BODY_W, m0.paraPrId != null ? geom0.get(m0.paraPrId) : undefined), BODY_W) < SIDE_GAP_MIN))
          // 새 쪽 첫 줄에 앵커한 위아래 표가 앵커 줄보다 높고, 앞 쪽 끝(앞 문단 끝)에서 시작해 가르면 그 끝이 앵커 줄 바로 위면 — 한컴은 표를 앞 쪽 끝에서
          // 시작해 이 쪽으로 넘기고 앵커 줄을 표 끝 아래에 저장한다(한컴 PDF: 21행 연락처 표가 앞 쪽 13행·이 쪽 8행, 앵커 줄 13086 = 8행 + 바깥 여백)
          if (!localCols && !o.inline && segK === 0 && pushed < -100 && prevPage0 >= 0 && pagesOf[0] === prevPage0 + 1 && pushLike) {
            const back = planTable(o.el, p, pagesOf, prevPage0, MT + prevEnd0 + omT)
            // 표가 앞 쪽 끝에서 두 쪽 넘게 이어지면 앵커 줄(과 뒤 줄)은 표가 끝나는 쪽이다 — 저장 리셋은 한 쪽만 넘긴 것으로 보인다
            // (한컴 PDF: 앞 문단 끝 27633 에서 시작한 3행 표가 두 쪽 넘어 23666 + 바깥 아래 283 = 앵커 줄 23949 에서 끝나는 HWP 저장본 — 한 쪽만 보면
            // 앵커 줄 쪽에 표를 다시 그려 한 쪽이 늘었다. 같은 내용 HWPX 저장본은 줄을 표 위에 두어 35쪽)
            if (back.pages >= 1 && Math.abs(back.endY - MT + omB - segV) <= 300) {
              backPlace.set(o.el, { page: prevPage0, y: MT + prevEnd0 + omT })
              if (back.pages > 1) { for (let j = segK; j < pagesOf.length; j++) pagesOf[j] += back.pages - 1; cur += back.pages - 1; lastPage = pagesOf[pagesOf.length - 1] }
              continue
            }
          }
          // 같은 쪽 앞 문단 뒤 글 없는 문단의 줄이 문단 위에서 시작한 제 위아래 배치 표가 쪽을 넘어 끝나는 자리(표 끝 쪽 좌표)면 한컴은 그 줄을 표 끝 쪽에
          // 저장했다 — 표는 문단 위에서 시작하고 줄(과 뒤 줄)은 표 끝 쪽(rhwp issue8891 facility_pollution 한컴 2020 PDF 140~144쪽: 12행 표가 문단 위
          // 9820 + 오프셋 153 + 위 캡션 아래에서 시작해 144쪽 13255 에서 끝나고, 앵커 줄 13273. 줄 자리에 표를 그려 34pt 아래로 밀리고 한 쪽 늘었다)
          if (!localCols && !o.inline && segK === 0 && pushed < -100 && pagesOf[0] === prevPage0 && paraTops.has(p) && segV > paraTops.get(p)! + 1000 &&
            pushLike && !m0.chars.some(c => c.ch.trim() !== "") && m0.objs.filter(q => !q.inline).length === 1) {
            const capF = captionOf(o.el), capOffF = capF?.side === "TOP" ? capF.h + capF.gap : 0
            const topF = MT + paraTops.get(p)! + Math.max(0, paraVertOffset(pos)) + omT
            const fwd = planTable(o.el, p, pagesOf, pagesOf[0], topF + capOffF)
            if (fwd.firstPage === 0 && fwd.pages >= 1 && Math.abs(fwd.endY - MT + omB - segV) <= 300) {
              backPlace.set(o.el, { page: pagesOf[0], y: topF })
              for (let j = segK; j < pagesOf.length; j++) pagesOf[j] += fwd.pages
              cur += fwd.pages; lastPage = pagesOf[pagesOf.length - 1]
              continue
            }
          }
          // 한 문단의 겹침 금지 어울림 표 둘 이상은 가로로 겹치면 앞 표 아래로 쌓인다 — 남은 자리에 표째 안 들면 다음 쪽 맨 위
          // (한컴 PDF: 같은 문단에 앵커한 14행 표(쪽 높이) 아래 6행 표가 첫 행이 앞 쪽 남은 자리에 드는데도 다음 쪽 맨 위, 같은 자리에 겹쳐 그리던 것)
          const sqTop = !localCols && !o.inline ? (sqStack ??= squareStackTops(m0, ctxBase.extentMemo)).get(o.el) : undefined
          if (sqTop !== undefined) {
            const anchorPage = pagesOf[segK]
            const y0 = (paraTops.get(p) ?? 0) + sqTop + num(om, "top")
            const next = y0 + Math.max(o.height, measureTableHeight(o.el, ctxBase.extentMemo)) > BODY_H
            const place = next ? { page: anchorPage + 1, y: MT + num(om, "top") } : { page: anchorPage, y: MT + y0 }
            backPlace.set(o.el, place)
            const spanS = planTable(o.el, p, pagesOf, place.page, place.y)
            if (place.page + spanS.pages > pendingEnd) { pendingEnd = place.page + spanS.pages; pendingEndY = spanS.endY - MT; pendingTopY = -1; pendingOver = false; pendingBottom = Number.NaN }
            continue
          }
          // 글을 밀지 않는 개체(어울림·글 앞뒤)는 그리기와 같이 문단 시작 기준(첫 줄이 개체 아래로 밀려 저장됐으면 문단 영역 위 + 위 간격)
          const wrapP = o.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM"
          const pTop = paraTops.get(p), sbP = m0.paraPrId != null ? geom0.get(m0.paraPrId)?.spaceBefore ?? 0 : 0
          // 글 없는 문단의 줄 제자리 — 그리기(svg-content)와 같이 개체만큼 밀려 저장된 줄은 빼고
          const stay = nTb < 2 && noInk &&
            !(!o.inline && wrapP === "TOP_AND_BOTTOM" && linePushedBy(o, segV, pTop))
          const nonPush = wrapP !== "TOP_AND_BOTTOM" && pTop !== undefined && segV > pTop + sbP + 100 ? pTop + sbP : undefined
          const voP = paraVertOffset(pos)
          const paraStart = segK === 0 && pTop !== undefined && pTop < segV ? pTop : segV
          // 오프셋이 앵커 줄 높이 이상인 개체는 줄 아래 — 그리기(anchorObject)와 같다
          const below = !o.inline && wrapP === "TOP_AND_BOTTOM" && voP + omT >= num(segEls[segK], "textheight") && !linePushedBy(o, segV, pTop)
          // 같은 문단의 위아래 배치 개체 둘 이상은 문단 위부터 쌓인 자리 — 그리기와 같다(한컴 PDF: 옆에 나란한 표 둘 중 오프셋 13322 표가 문단 위 + 오프셋 자리,
          // 줄 아래로 보면 쪽 바닥을 넘어 다음 쪽 나누기 문단 앞에 빈 쪽이 생겼다)
          const stackT = nTb + sqMixed.size >= 2 && !o.inline && (wrapP === "TOP_AND_BOTTOM" || sqMixed.has(o.el)) ? (tbStackP ??= stackedFloatTops(m0, ctxBase.extentMemo).tops).get(o.el) : undefined
          // 쌓인 개체를 쪽에 흘린 자리(flowStackedFloats). 문단 위를 앞 문단 표 아래로 바로잡고, 남은 자리에 안 드는 뒤 표는 다음 쪽 맨 위에서 이어 쌓는다
          const stackF = stackT !== undefined && !localCols ? (tbFlowP ??= flowStackedFloats(m0, ctxBase.extentMemo, flowTop, tbFloorP, num(segEls[0], "vertpos"), (el, pg) => BODY_H - notesFor(el, p, pagesOf, pagesOf[0] + pg), (el, y, page) => {
            // 위 캡션 표는 그리기(drawObject)와 같이 캡션 아래에서 행을 놓는다
            const c = captionOf(el)
            const s = planTable(el, p, pagesOf, pagesOf[0] + page, MT + y + (c?.side === "TOP" ? c.h + c.gap : 0))
            return { pages: s.pages, endY: s.endY - MT }
          }, tbAheadP)).get(o.el) : undefined
          const leadP = wrapP === "TOP_AND_BOTTOM" ? spaceAboveLine(segV, sbP, pTop, voP) : sbP
          const atTop = nTb === 1 && !noInk && !o.inline && atParaTop(o, m0, segV, num(segEls[segK], "textheight"), pTop, sbP, BODY_H)
          const ty0 = lead0 !== undefined ? MT + pushed + omT + voP : stackF ? MT + stackF.y : stackT !== undefined ? MT + (pTop ?? 0) + stackT : atTop ? MT + pTop! + omT + voP : o.inline ? MT + segV + omT : nonPush !== undefined ? MT + nonPush + omT + voP : MT + (below ? segV - (segK === 0 ? leadP : 0) : stay ? segV - leadP : pushed - voP >= -100 ? pushed - voP : paraStart) + omT + voP
          // 글 없는 문단의 위아래 배치 표 앵커 줄이 같은 쪽 앞 표의 잰 바닥이나 그 바로 위(1000 안)면 표는 앞 표 아래(parse overlapFloor 와 같다.
          // 줄 위에 두면 앞 표와 포개진다. rhwp issue8627 한컴 2020 PDF: 칸 안 그림으로 자란 앞 표 바닥 55318 바로 위 앵커 줄 54959 의 뒤 표)
          const overFloor = !o.inline && wrapP === "TOP_AND_BOTTOM" && nTb === 1 && segK === 0 && tbBottom && tbBottom.page === pagesOf[0] && floorPara !== p &&
            segV <= tbBottom.y && tbBottom.y - segV <= 1000 && !m0.chars.some(c => c.ch.trim() !== "") ? MT + tbBottom.y + omT : 0
          // 앞 문단의 표보다 위에서 시작해 그 표에 걸치는 뒤 문단의 표는 앞 표 바로 아래로 밀린다. 거기서 본문 바닥을 넘으면 칸 나눔 표도 가르지 않고 다음 쪽 맨 위다(gapNext).
          // 뒤 글은 저장된 줄 자리 그대로다. 겹침을 허용한 표, 쪽 영역 제한을 끈 표, 옆에 나란한 표, 앞 표 안에서 시작하는 표(앞 표 높이를 크게 어림한 것이다. licbyl 국민연금 연계법
          // 시행규칙 사망신고서 한컴 PDF 2쪽)는 밀리지 않는다(rhwp issue10691 float-table-crosses-band 7종
          // 한컴 2022·2024 PDF: 줄 11200 + 오프셋 4070 의 표 21901 과 줄 12800 의 표 24886 이 15270 과 37171 에, 40000 이면 2쪽 맨 위. 두 표를 겹쳐 그렸다)
          const spanB = floatSpanX(o.el, o.width, BODY_W, m0.paraPrId != null ? geom0.get(m0.paraPrId) : undefined)
          const solid = !o.inline && !multiCol && !localCols && wrapP === "TOP_AND_BOTTOM" && nTb === 1 && segK === 0 && pos?.getAttribute("allowOverlap") !== "1"
          let crossed = 0
          if (solid && pos?.getAttribute("flowWithText") !== "0") {
            const top0 = Math.max(ty0, overFloor) - MT - omT
            let top = top0
            for (const b of bands) {
              if (b.page !== pagesOf[0] || b.x[0] >= spanB[1] || spanB[0] >= b.x[1] || (top === top0 ? top >= b.top : top >= b.bottom)) continue
              if (top + omT + h + omB > b.top + 100) top = b.bottom
            }
            if (top > top0) crossed = MT + top + omT
          }
          const ty = Math.max(ty0, overFloor, crossed)
          if (overFloor > ty0 || crossed > 0 || lead0 !== undefined) backPlace.set(o.el, { page: pagesOf[0], y: ty })
          // 앞 표 위 틈에 들지 않아 앞 표 끝 쪽으로 옮긴 문단의 표는 그 쪽 다음 쪽 맨 위에서 시작한다. 문단 흐름은 앞 표 꼬리 아래에 이어진다
          // (rhwp issue8480 prism 한컴 2024 PDF 82~84쪽: 57727 표가 83쪽 맨 위에서 84쪽까지, 82쪽 <표 6> 꼬리 아래는 뒤 문단의 작은 표와 주석)
          const gapNext = !o.inline && wrapP === "TOP_AND_BOTTOM" && nTb === 1 && segK === 0 && (floorPara === p || crossed > 0 && crossed + h + omB > MT + BODY_H)
          // 위 캡션은 표 위에 선다. 행 계획은 그리기(drawObject)와 같이 캡션 아래 표 위에서
          const capTop = !o.inline ? captionOf(o.el) : null, capOff = capTop?.side === "TOP" ? capTop.h + capTop.gap : 0
          // 앞 표에 밀린 줄의 표는 줄 자리에 그리지만 첫 쪽에 남길 행은 줄 − 위 간격에서 잰다(planTableRows)
          let span = stackF ? { pages: stackF.page + stackF.pages, endY: MT + stackF.endY, firstPage: stackF.page }
            : planTable(o.el, p, pagesOf, pagesOf[segK], ty + capOff, lead0 === undefined && stay && !o.inline && leadP < sbP && ty === ty0 ? sbP - leadP : 0)
          if (gapNext) {
            backPlace.set(o.el, { page: pagesOf[0] + 1, y: MT + omT })
            movedTables.add(o.el)
            const s2 = planTable(o.el, p, pagesOf, pagesOf[0] + 1, MT + omT + capOff)
            span = { pages: 1 + s2.pages, endY: s2.endY, firstPage: 1 }
          }
          // 쪽 맨 위 나누지 않는(NONE) 위아래 배치 표가 잰 높이로 본문에 안 들고, 한컴 저장본이 뒤 문단을 표 아래로 밀지 않고 앵커 줄 바로 뒤(표 자리 안)에
          // 이어 저장했으면 한컴은 표를 다음 쪽 맨 위로 넘겼다. 뒤 문단은 앵커 쪽에 남는다(아래 movedNext). rhwp task2097 none_table_declared_fits
          // 한컴 2020 PDF 2쪽: 선언 69700 인 3행 NONE 표가 끝 행 글로 자라 본문 70018 을 넘자 2쪽 맨 위, 1000 에 저장된 "AFTER TABLE" 은 1쪽.
          // 1쪽에 그려 그 글과 겹치고 1쪽이었다. 다시 짠 문단은 뒤 문단 자리가 한컴 것이 아니라 보지 않는다. 다단 구역은 단 흐름이 따로라 걸지 않고,
          // 뒤 줄이 쪽·단 나누기 문단이면 그 자리는 옮긴 표지가 아니다(쪽 나누기 문단은 1500 같은 값으로도 저장된다)
          const nextV = segEls.length === 1 ? nextRaw.get(segEls[0]) : undefined
          const noneOver = !gapNext && !stackF && !multiCol && !localCols && capOff === 0 && span.pages === 0 && !o.inline && wrapP === "TOP_AND_BOTTOM" && nTb === 1 && segK === 0 &&
            (o.el.getAttribute("pageBreak") ?? "NONE") === "NONE" && ty - MT < 2000 && ty - MT + measureTableHeight(o.el, ctxBase.extentMemo) + omB > BODY_H
          // 줄이 밀리지 않은 문단의 안 드는 표는 아래 여백에 들어도 다음 쪽이다(atParaTop)
          const leftLine = atTop && pushed < pTop! - 100 && !gapNext && !multiCol && !localCols && capOff === 0 && span.pages === 0
          // 다시 짠 문단의 표는 다시 짜기(floatPlanEnd)가 뒤 문단을 앵커 쪽에 이어 짰다
          if (leftLine || noneOver && (lead0 !== undefined ? !capTop && noneFlows(o.el) : savedTop.has(p) && nextV !== undefined && nextV > segV && nextV < ty - MT + o.height - 100 &&
            !((q?: Element) => q?.getAttribute("pageBreak") === "1" || q?.getAttribute("columnBreak") === "1")(topPs.slice(topPs.indexOf(p) + 1).find(q => !!findChildByLocalName(q, "linesegarray"))))) {
            backPlace.set(o.el, { page: pagesOf[0] + 1, y: MT + omT })
            movedTables.add(o.el)
            const s2 = planTable(o.el, p, pagesOf, pagesOf[0] + 1, MT + omT)
            span = { pages: 1 + s2.pages, endY: s2.endY, firstPage: 1 }
          }
          // 표째 다음 쪽으로 간 위 캡션 표는 캡션도 그 쪽 맨 위, 표는 캡션 아래부터(한컴 PDF: 쪽 바닥 앵커 머리 행 되풀이 15행 표의 "<표 2>" 캡션이 다음 쪽 맨 위)
          // 앞 문단의 표가 끝나는 쪽으로 표째 넘어가면 그 표 아래에 쌓는다(hwpspec 한컴 2020 PDF 52쪽: 51쪽 바닥 줄 65395·67495 에 앵커한 16행 표 둘이 52쪽 위부터
          // 차례로, 뒤 문단 줄 47660 = 두 표 몫 23830 × 2. 둘 다 쪽 맨 위에 두면 포개진다).
          // 표째 넘어간 표의 행은 새 쪽에서 다시 정한다: 새 쪽에 다 드는 표는 쪽 바닥에 비우는 높이(cutSpare) 없이 놓인다
          const ahead = nTb === 1 && !gapNext && tbBottom && tbBottom.page === pagesOf[segK] + span.firstPage ? tbBottom.y : 0
          if (!stackF && !gapNext && !o.inline && span.firstPage > 0 && wrapP === "TOP_AND_BOTTOM") {
            const y2 = MT + ahead + omT, page2 = span.firstPage
            const s2 = planTable(o.el, p, pagesOf, pagesOf[segK] + page2, y2 + capOff)
            backPlace.set(o.el, { page: pagesOf[segK] + page2, y: y2 })
            span = { pages: page2 + s2.pages, endY: s2.endY, firstPage: page2 + s2.firstPage }
            floatEnd = Math.max(floatEnd, pagesOf[segK] + span.pages)
          }
          // 흘린 자리가 쌓은 자리와 다르면 그리기도 그 쪽·자리에(같으면 종전 그리기 그대로)
          if (stackF && (stackF.page > 0 || Math.abs(stackF.y - ((pTop ?? 0) + stackT!)) > 0.5)) backPlace.set(o.el, { page: (pagesOf[0] ?? cur) + stackF.page, y: ty })
          // 뒤 문단 쌓기의 바닥(flowStackedFloats floor): 위아래 배치 표가 끝나는 쪽·바닥. 제 줄이 표에 덮였는지는 줄을 미는 어울림 표도 본다
          if (pushLike) {
            const pg = (stackF ? pagesOf[0] ?? cur : pagesOf[segK]) + span.pages, y = (span.pages ? span.endY - MT : ty - MT + h) + (capTop?.side === "BOTTOM" ? capTop.h + capTop.gap : 0) + omB
            if (wrapP === "TOP_AND_BOTTOM" && (!tbBottom || pg > tbBottom.page || (pg === tbBottom.page && y > tbBottom.y))) tbBottom = { page: pg, y }
            if (solid && span.pages === 0) {
              const top = ty - MT - omT, k = bands.findIndex(b => b.page > pg || (b.page === pg && b.top > top))
              bands.splice(k < 0 ? bands.length : k, 0, { page: pg, top, bottom: y, x: spanB })
            }
            // 글·글자처럼 놓은 개체가 든 첫 줄 하나 쪽 문단의 표: 아래(문단 끝)에서 줄이 표에 덮였는지 본다
            if (!localCols && segK === 0 && pagesOf.every(q => q === pagesOf[0]) && hasInk) {
              ownFloats.push({ el: o.el, page: pagesOf[0] + (stackF?.page ?? 0), y: ty })
              if (!ownEnd || pg > ownEnd.page || (pg === ownEnd.page && y > ownEnd.y)) ownEnd = { page: pg, y }
              // 줄을 덮은 표가 앵커 쪽에서 끝나도 그 아래 쌓인 제 표가 다음 쪽으로 가면 줄은 표들 뒤다. 아래 옮기기는 표들 끝 쪽(ownEnd)이 앵커 쪽 뒤일 때만
              // (rhwp issue6946 44529 한컴 2020 PDF 7~9쪽: 신고서 앞쪽 표 67751 이 7쪽, 쌓인 뒤쪽 표가 8쪽, 줄 0 의 글자처럼 놓은 명령서 표는 9쪽)
              if ((stackF ? stackF.page === 0 : span.firstPage === 0) && !below && !linePushedBy(o, segV, pTop) && ty - MT < segV + num(segEls[0], "textheight") - 100) lineCovered = true
            }
          }
          // 앵커 쪽에 못 들어 다음 쪽으로 간 위아래 배치 표가 놓인 쪽에 그 문단의 다음 줄이 되감겨 저장됐고 표 끝 아래에 그 줄이 들지 않으면 그 줄부터
          // 표 끝 다음 쪽이다(rhwp issue8481 mode4 최종보고서 한컴 2024 PDF 165·166쪽: 쪽 바닥 줄 62346 에 앵커한 59120 표가 165쪽, 165쪽 0 에 저장된
          // 다음 줄의 글자처럼 놓은 51832 표는 166쪽. 165쪽에 두어 두 표가 겹치고 끝까지 한 쪽 모자랐다)
          if (!localCols && !o.inline && wrapP === "TOP_AND_BOTTOM" && span.firstPage > 0 && segK + 1 < pagesOf.length) {
            const j0 = segK + 1, endPage = pagesOf[segK] + span.pages, endY = span.endY - MT + omB
            if (pagesOf[j0] > pagesOf[segK] && pagesOf[j0] <= endPage && num(segEls[j0], "vertpos") < endY && endY + num(segEls[j0], "vertsize") > BODY_H) {
              const d = endPage + 1 - pagesOf[j0]
              for (let j = j0; j < pagesOf.length; j++) pagesOf[j] += d
              cur += d
              lastPage = pagesOf[pagesOf.length - 1]
            }
          }
          // 지역 좌표 다단 — 표는 쪽 대신 다음 단으로 이어진다(그리기 drawTable 의 colFlow 와 같다)
          if (localCols) {
            if (span.pages > 0 && o.el.getAttribute("pageBreak") !== "NONE" && colsOf[segK] + span.pages > pendingCol) { pendingCol = colsOf[segK] + span.pages; pendingColY = span.endY - MT }
            continue
          }
          // 쪽을 넘는 표 아래 앵커 문단의 쪽 리셋 뒤 줄은 표가 끝나는 쪽 다음부터 — 한컴은 앵커 줄을 저장 높이(sz) 기준 표 바닥 아래에 두고,
          // 리셋 뒤 줄은 표가 다 끝난 뒤의 쪽 기준으로 저장한다(한컴 PDF: 칸 글로 세 쪽에 걸친 틀 표(sz 67886) 아래 68223 앵커 줄 뒤
          // 리셋 줄의 인라인 틀 표가 4쪽 맨 위). 리셋이 없는 문단은 다음 문단을 표 끝 쪽으로 보내는 종전 규칙. 표 위 = 앵커 줄 − sz − 바깥 아래 여백
          const anchorPage = pagesOf[segK]
          // 다시 짠 문단에서 앞 쪽에 다 못 든 줄은 표가 끝나는 쪽의 표 아래다
          if (lead0 !== undefined && span.pages > 1 && pagesOf[pagesOf.length - 1] > anchorPage) {
            for (let j = segK + 1; j < pagesOf.length; j++) if (pagesOf[j] > anchorPage) pagesOf[j] += span.pages - 1
            cur += span.pages - 1
            lastPage = pagesOf[pagesOf.length - 1]
          }
          const sp = lead0 === undefined && !o.inline && !stay && nonPush === undefined && segV - (omT + o.height + omB) >= -100 && pagesOf.some((pg, j) => j > segK && pg > anchorPage)
            ? tableContPages(o.el, MT + segV - o.height - omB, MT, BODY_H, ctxBase.extentMemo, PH - MT - BODY_H, cellFloatSpan(MT, BODY_H, ctxBase.extentMemo, PH - MT - BODY_H))
            : undefined
          if (sp && sp.pages > 0) {
            for (let j = segK + 1; j < pagesOf.length; j++) if (pagesOf[j] > anchorPage) pagesOf[j] += sp.pages
            cur += sp.pages
            lastPage = pagesOf[pagesOf.length - 1]
            continue
          }
          // 나누지 않는 표(NONE)는 넘치면 표째 다음 쪽으로 가고 뒤 글은 앵커 쪽에 남는다 — 다음 문단을 표 끝 쪽으로 보내지 않는다
          // (한컴 PDF: 쪽 바닥 앵커 7행 방화 등급표는 다음 쪽 맨 위, 앵커 뒤 문단 73300 은 앞 쪽 바닥)
          // 옆에 자리가 남는 어울림 표는 뒤 글을 아래로 밀지 않는다 — 한컴은 뒤 문단을 표 옆 흐름 그대로 저장한다(한컴 PDF: 본문 51024 에 바깥 여백까지 48053 인
          // 두 쪽 어울림 표 옆 폭 2699 빈 문단 1756·3512… 이 표 끝 쪽으로 가지 않아 빈 쪽 없이 다음 쪽 나누기 문단). 표가 이어지는 쪽 수만 센다.
          // 본문보다 넓은 어울림 표는 위아래 배치처럼 뒤 문단을 표 아래로 민다(같은 판 PDF: 본문 39572 에 39849 표 뒤 문단이 표 끝 쪽)
          // 글이 둘레로 흐르는 표의 옆 자리는 글 들 틈(SIDE_GAP_MIN)부터다. 그보다 좁으면 뒤 문단은 표 옆에 못 들어 표가 끝난 뒤에 온다
          // (한컴 저장본: 옆 틈 502~1197 인 쪽을 넘는 표의 앵커 줄은 폭 0, 1703 부터는 틈에 줄. #319: 틈 1200 표 뒤 문단을 둘째 쪽 표 위에 겹쳤다).
          // 틈은 다시 짜기의 개체 영역과 같은 셈(floatSpanX)으로 왼쪽·오른쪽 중 넓은 쪽이다. 두 틈을 더하면 양쪽 1200 인 가운데 표를 옆 자리가 있다고 봐
          // 뒤 문단을 밀지 않았는데 다시 짜기는 그 문단을 표 끝 쪽 아래에 짜 둘째 쪽 표 위에 겹쳤다(60차 리뷰). 글 앞·뒤 표는 종전대로 남는 폭 합 1000
          const side = !o.inline && wrapP !== "TOP_AND_BOTTOM" && (wrapP === "BEHIND_TEXT" || wrapP === "IN_FRONT_OF_TEXT"
            ? BODY_W - (o.width + num(om, "left") + num(om, "right")) >= 1000
            : sideGap(floatSpanX(o.el, o.width, BODY_W, m0.paraPrId != null ? geom0.get(m0.paraPrId) : undefined), BODY_W) >= SIDE_GAP_MIN)
          if (side) { if (span.pages > 0) floatEnd = Math.max(floatEnd, (pagesOf[0] ?? cur) + span.pages); continue }
          // 다음 쪽 맨 위로 간 쌓인 표 — 앵커 쪽의 뒤 글은 표에 밀리지 않고 앵커 쪽에 남는다(쪽을 되돌리는 문단부터 표 끝 쪽. 한컴 PDF: 다음 쪽으로 간
          // 3행 표 앞 문단 28~37 이 앵커 쪽, 되돌린 38 이 표 끝 쪽 27153)
          // 같은 문단의 앞 표가 이미 앵커 쪽을 넘어 이어졌으면 앵커 쪽에 뒤 글 자리가 없다: 뒤 글은 종전 규칙대로 표 끝 쪽(rhwp issue10071
          // coanchored_float_order 한컴 2020 PDF: 쪽을 넘는 표 뒤에 쌓여 4쪽 맨 위로 간 그림 표, 뒤 빈 문단들과 "제2장" 표는 5쪽. 앵커 쪽에 두면 첫 표 위에 겹쳤다)
          const movedNext = span.firstPage > 0 && !o.inline && !anchorFilled
          // 나누지 않는 표도 다음 쪽 맨 위로 통째 간 위아래 배치 표면 같다: 앵커 쪽에 이어 저장된 뒤 문단은 앵커 쪽, 쪽을 되돌린 문단부터 표 쪽(표 끝 아래에
          // 안 들면 그다음 쪽). rhwp issue6795 1341000 한컴 PDF 12~14쪽: 앵커 줄 51636 의 54417 표가 13쪽에 혼자, vertpos 0 에 저장된 다음 문단의
          // 49691 인라인 표는 14쪽. 13쪽에 두어 두 표가 겹치고 끝까지 한 쪽 모자랐다.
          // 저장 줄 문단과, 뒤 글을 같은 규칙으로 짠 다시 짠 문단(floatLead)만이다. 그 밖의 다시 짜기는 표를 앵커 자리 높이로 쳐 뒤 문단을 새 쪽 0 에 짜므로,
          // 되돌린 문단으로 읽으면 한 쪽 늘었다(rhwp issue8471 pushed_none 한컴 2020 PDF 8쪽: 채움 20줄 뒤 30행 NONE 표가 7쪽, 쪽 나누기 "N4 머리" 는 8쪽)
          const noneMoved = movedNext && wrapP === "TOP_AND_BOTTOM" && (savedTop.has(p) || floatLead.has(o.el))
          if (span.pages > 0 && (o.el.getAttribute("pageBreak") !== "NONE" || noneMoved) && (pagesOf[0] ?? cur) + span.pages > pendingEnd) { pendingEnd = (pagesOf[0] ?? cur) + span.pages; pendingEndY = span.endY - MT; pendingTopY = movedNext ? Number.POSITIVE_INFINITY : anchorFilled ? anchorTopY : below && voP > 0 && ty - MT < BODY_H ? ty - MT : -1; pendingOver = wrapP === "IN_FRONT_OF_TEXT" || wrapP === "BEHIND_TEXT"; pendingBottom = pendingEndY + (capTop?.side === "BOTTOM" ? capTop.h + capTop.gap : 0) + omB }
          if (!anchorFilled && !o.inline && wrapP === "TOP_AND_BOTTOM" && span.firstPage === 0 && span.pages > 0) { anchorFilled = true; anchorTopY = below && voP > 0 && ty - MT < BODY_H ? ty - MT : -1 }
        }
        // 앵커 쪽에서 시작해 쪽을 넘는 제 위아래 배치 표가 첫 줄 자리를 덮으면(줄이 표 아래로 밀려 저장되지 않았다) 줄은 표들이 끝난 뒤다 — 표 끝 아래에
        // 저장되지 않았으면 다음 쪽 맨 위. 표는 앵커 쪽 자리에 그린다(rhwp issue9833 농업 직업교육 보고서 한컴 2020 PDF 275~280쪽: 두 쪽 표·그 아래 쌓인
        // 두 쪽 표 뒤, vertpos 0 에 저장된 줄의 글자처럼 놓은 표가 279쪽 맨 위. 앵커 쪽에 두면 첫 표 위에 겹치고 쪽이 하나 모자랐다)
        // 표 아닌 떠 있는 개체(그림·도형)가 같이 앵커한 문단은 옮기지 않는다 — 그 개체는 줄 쪽을 따라 그려진다
        if (lineCovered && ownEnd && ownEnd.page > pagesOf[0] && !m0.objs.some(q => !q.inline && q.tag !== "tbl")) {
          const v0 = num(segEls[0], "vertpos"), toNext = v0 < ownEnd.y - 100
          const d = (toNext ? ownEnd.page + 1 : ownEnd.page) - pagesOf[0]
          for (const f of ownFloats) if (!backPlace.has(f.el)) backPlace.set(f.el, { page: f.page, y: f.y })
          for (let j = 0; j < pagesOf.length; j++) pagesOf[j] += d
          cur += d
          lastPage = pagesOf[pagesOf.length - 1]
          // 표 끝 쪽에 남는 줄은 앵커 쪽 저장 자리가 아니라 표 바로 아래다 — 뒤 문단은 표 끝 아래 기준으로 저장됐다(rhwp pr-1674 HWPX 한컴 PDF 7쪽:
          // 표 끝 23949 아래 "☞ 임용예정직위…" 줄과 뒤 문단. 줄을 앵커 쪽 자리 27633 에 두면 뒤 문단이 되감겨 한 쪽 늘었다)
          if (!toNext) {
            const dv = ownEnd.y - v0
            for (const sg of segEls) sg.setAttribute("vertpos", String(num(sg, "vertpos") + dv))
            prevV += dv; prevEnd += dv; lastEnd += dv
            paraTops.set(p, ownEnd.y)
          } else paraTops.set(p, 0)
        }
      }
      noteArea.add(p, pagesOf)
      nPages = Math.max(nPages, cur + 1, pendingEnd + 1, floatEnd + 1, pendingCol >= 0 ? Math.floor(pendingCol / nCol) + 1 : 0)
      tableEndPage = Math.max(tableEndPage, pendingEnd, floatEnd, pendingCol >= 0 ? Math.floor(pendingCol / nCol) : -1)
    }
  }

  nPages = trimTrailingBlankPages(root, paraSegPages, nPages, tableEndPage, BODY_H, lastSection)
  ctxBase.probe?.paged(ctxBase.pageBase + nPages)
  // 리셋이 없는데 본문이 페이지를 넘는 파일(누적 vertpos 기록본) 방어 —
  // 한 페이지로 두되 캔버스만 내용 끝까지 늘려 잘림을 막는다. (region 클램프에 쓰므로 그리기 전에 확정)
  const pageH = nPages === 1 ? Math.max(PH, MT + maxTopV + 2000) : PH
  // 미주 배치를 먼저 — 미주로 늘어난 쪽에도 머리말·꼬리말·바탕쪽이 붙는다
  const ens = endNoteLayout(root, paraSegPages, geom)
  // 쪽 아래 각주도 먼저 놓는다. 쪽보다 긴 각주가 다음 쪽(들)로 이어져 늘어난 쪽에도 머리말·꼬리말이 붙는다(그리기는 본문 뒤)
  const notes = footNoteStories(root, paraSegPages, geom)
  // 표 칸·글상자 안 각주는 그 표가 쪽마다 어디까지 찼는지 알아야 해서 개체까지 다 그린 뒤에 본문 각주와 함께 다시 놓는다
  const hosted = hostedNotes(root)
  const ctx: Ctx = {
    ...ctxBase,
    pages: Array.from({ length: Math.max(nPages, ens?.pageCount ?? 0, notes.pageCount) }, () => []),
    page: 0,
    geom,
    pageH,
    paintJobs: [],
    regionRotations: [],
    hosts: hosted.size ? new Map() : undefined,
  }
  if (ctx.countOnly) return { pages: ctx.pages, pageH }
  const numbering = pageNumbering(root, paraSegPages, ctx), docPages = ctx.totalPages ?? ctx.pageBase + ctx.pages.length
  // 맞쪽 짝수 쪽 — 본문·각주·미주는 이동 묶음으로, 바탕쪽·머리말·꼬리말은 영역 원점을 옮긴다(용지 기준 개체는 제자리). 홀짝은 찍는 쪽 번호로
  // 정한다(rhwp 1490000-201900079 한컴 2020 PDF: 새 번호 1 인 열째 쪽 왼쪽 여백 96pt, 번호 2 인 열한째 쪽 85pt)
  const mirrorDx = (page: number): number => (geom.mirrorDx && numbering.numberOf(page) % 2 === 0 ? geom.mirrorDx : 0)
  const spaceBefore = (p: Element): number => geom0.get(p.getAttribute("paraPrIDRef") ?? "")?.spaceBefore ?? 0
  ctx.fillPageFields = bodyPageFields(root, numbering.numberOf, docPages)
  const runningCarry = { decls: ctxBase.runningCarry ?? new Map<Element, number>() }
  for (const story of pageStories(root, masters, paraSegPages, ctx.pages.length, ctx.pageBase, geom, numbering.numberOf, runningCarry)) {
    prepareDeletedRanges(story.sub)
    setPageFields(story.sub, numbering.numberOf(story.page), docPages)
    if (doReflow || story.unlaid) reflowSection(story.sub, ctx.styles, { BODY_W: story.width, BODY_H: 0 }, reflowMode)
    const draw = (): void => {
      ctx.page = story.page
      setPageFields(story.sub, numbering.numberOf(story.page), docPages) // 바탕쪽은 여러 쪽이 같은 요소를 나중에 그린다
      // 문단 위(본문과 같이 앞 문단 끝 + 아래 간격, 첫 문단 0). 비어 있으면 줄을 민 위아래 개체를 줄 자리에 그렸다
      // (한컴 PDF: 바탕쪽 위아래 그림 −3136 이 영역 위 − 31.36pt, 줄 자리 기준이면 80.5pt 아래)
      const tops = new Map<Element, number>()
      let end = 0, sa = 0
      for (const p of elements(story.sub)) {
        if (ln(p) !== "p") continue
        tops.set(p, end + sa)
        const segs = elements(findChildByLocalName(p, "linesegarray") ?? p).filter(s => ln(s) === "lineseg")
        const last = segs[segs.length - 1]
        if (last) { end = num(last, "vertpos") + num(last, "vertsize") + num(last, "spacing"); sa = geom0.get(p.getAttribute("paraPrIDRef") ?? "")?.spaceAfter ?? 0 }
      }
      const saved = ctx.paraTops
      ctx.paraTops = tops
      const x = story.x + mirrorDx(story.page), y = story.y + storyShift(story, ctx)
      // 머리말·꼬리말 안의 용지 기준 개체는 용지가 아니라 그 영역에서 잰다(한컴 PDF: 용지 기준 245·1066 인 머리말 그림이 왼쪽 여백 5669 + 245, 위 여백 2834 + 1066.
      // 용지에서 재면 꼬리말 로고가 쪽 왼쪽 위 구석에 그려졌다). 바탕쪽은 용지 그대로다
      if (story.area !== undefined) ctx.paper = { x, y, w: story.width, h: story.area }
      for (const p of elements(story.sub)) if (ln(p) === "p") drawPara(p, x, y, story.width, ctx, 0)
      ctx.paper = undefined
      ctx.paraTops = saved
      // 단 구분선만 바탕쪽에 둔 시험지(본문 단 정의에는 구분선이 없다)
      const paras = elements(story.sub).filter(p => ln(p) === "p").map((p): [Element, number[]] => [p, [story.page]])
      drawColumnLines(columnLines(new Map(paras), { w: story.width, h: 0 }, spaceBefore), ctx, page => story.x + mirrorDx(page), y)
    }
    if (story.layer !== undefined) { ctx.paintJobs!.push({ page: story.page, layer: story.layer, z: 0, draw: () => drawStacked(ctx, story.page, draw) }); continue }
    const from = ctx.paintJobs!.length
    draw()
    // 머리말·꼬리말의 떠 있는 글상자는 나중에 그린다: 그때도 그 쪽 번호를 다시 적는다(모든 쪽이 구역 마지막 쪽 번호로 찍히던 것)
    for (const job of ctx.paintJobs!.slice(from)) {
      job.story = true
      const late = job.draw
      job.draw = () => { setPageFields(story.sub, numbering.numberOf(story.page), docPages); late() }
    }
  }
  ctx.page = 0
  const bodyStart = ctx.pages.map(b => b.length)
  if (geom.mirrorDx) ctx.bodyDx = mirrorDx
  ctx.cols = multiCol ? colG : undefined
  ctx.colFlow = localCols ? { ...colG, x0: ML } : undefined
  ctx.paraTops = paraTops
  if (backPlace.size) ctx.objPlace = new Map([...(ctx.objPlace ?? []), ...backPlace])
  for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    // 구역 중간 단 영역 문단은 그 영역의 단 폭으로 개체를 앵커 줄이 든 단에 놓는다
    if (regions) ctx.cols = regions.paraCols.get(p) ?? (multiCol ? colG : undefined)
    drawPara(p, ML, MT, BODY_W, ctx, 0, paraSegPages.get(p))
  }
  ctx.cols = undefined
  ctx.colFlow = undefined
  ctx.paraTops = undefined
  // 쪽 아래 각주: 구분선과 각주 내용(본문 바닥에서 각주 영역만큼 위). 줄 단위로 쪽에 나눈 각주는 쪽 본문 좌표로 다시 적은 줄을 줄마다 쪽에
  const drawNoteRules = (rules: NoteRule[]): void => {
    for (const r of rules) {
      ctx.page = r.page
      emit(ctx, lineSvg(r.x, r.y, r.x + r.length, r.y, { type: r.type, widthPt: r.widthMm * 2.834645, color: escapeXml(r.color) }))
    }
  }
  const drawFootNotes = (foot: FootNotes): void => {
    drawNoteRules(foot.rules)
    for (const story of foot.stories) {
      ctx.page = story.page
      for (const p of elements(story.sub)) if (ln(p) === "p") drawPara(p, story.x, story.y, story.width, ctx, 0)
    }
    for (const [seg, v] of foot.moves) seg.setAttribute("vertpos", String(v))
    for (const e of foot.paras) drawPara(e.p, ML, MT, BODY_W, ctx, 0, e.pages)
  }
  if (!hosted.size) drawFootNotes(notes)
  // 미주 — 본문 끝 뒤에 단·쪽을 넘기며 흘린다(쪽이 모자라면 늘린다 — 쪽 수는 머리말·바탕쪽 전에 정했다)
  if (ens) {
    drawNoteRules(ens.rules)
    // 미주 문단의 떠 있는 개체도 앵커 줄이 든 단 기준(미주 줄 horzpos 에 단 오프셋을 넣었다). 단 바닥을 넘는 표는 다음 단에 잇는다
    ctx.cols = ens.cols
    ctx.colFlow = ens.cols && { ...ens.cols, x0: ML }
    if (ens.floats.size) ctx.objPlace = new Map([...(ctx.objPlace ?? []), ...ens.floats])
    for (const e of ens.paras) drawPara(e.p, ML, MT, BODY_W, ctx, 0, e.pages)
    ctx.cols = undefined
    ctx.colFlow = undefined
  }
  const wrapMirror = (bufs: string[][], from: (page: number) => number): void => {
    for (let page = 0; page < bufs.length; page++) {
      const dx = mirrorDx(page), at = from(page)
      if (!dx || !bufs[page] || bufs[page].length <= at) continue
      bufs[page].splice(at, 0, `<g transform="translate(${pt(dx)} 0)">`)
      bufs[page].push("</g>")
    }
  }
  ctx.bodyDx = undefined
  wrapMirror(ctx.pages, page => bodyStart[page] ?? 0)
  // 쪽 테두리, 단 구분선(미주 쪽 포함), 쪽 번호 — 그 컨트롤이 나온 쪽부터 쪽 아래(또는 위) 여백에 "기호 N 기호". 글자 크기는 10pt 고정,
  // 기준선은 아래 여백 위(한컴 PDF 실측: 글자 모양 크기와 무관하게 9.95pt, 가로 쪽 가운데, 기준선 = 쪽 높이 − 아래 여백 − 약 225). pageHiding hidePageNum 쪽은 뺀다
  const allPages = new Map(paraSegPages)
  for (const e of ens?.paras ?? []) allPages.set(e.p, e.pages)
  const backs = drawPageDecor(root, allPages, ctx, numbering.numberOf)
  const footPages = new Set([...notes.stories.map(s => s.page), ...notes.paras.flatMap(e => e.pages)])
  drawColumnLines(columnLines(allPages, { w: BODY_W, h: BODY_H }, spaceBefore, footPages, !!regions, ens?.start), ctx, page => ML + mirrorDx(page), MT)
  drawPageNumbers(root, numbering, ctx)
  ctx.page = 0
  const normal = ctx.pages
  const jobs = ctx.paintJobs!
  ctx.paintJobs = null
  const behind = Array.from({ length: ctx.pages.length }, () => [] as string[])
  const front = Array.from({ length: ctx.pages.length }, () => [] as string[])
  // 머리말·꼬리말은 글 앞 개체까지 본문보다 먼저 그린다(한컴 PDF 짝 11건 40쪽. hwpctl 14쪽: 꼬리말 띠를 본문 문단 배경이 덮는다)
  const story = Array.from({ length: ctx.pages.length }, () => [] as string[])
  for (const job of jobs.sort((a, b) => a.layer - b.layer || a.z - b.z)) {
    ctx.pages = job.layer < 0 ? behind : job.story ? story : front
    const before = ctx.pages.map(b => b.length)
    ctx.bodyDx = job.body ? mirrorDx : undefined
    job.draw()
    ctx.bodyDx = undefined
    if (job.body && geom.mirrorDx) wrapMirror(ctx.pages, page => before[page] ?? 0)
  }
  if (hosted.size) {
    const foot = footNoteStories(root, paraSegPages, geom, { notes: hosted, at: ctx.hosts! })
    while (normal.length < foot.pageCount) normal.push([])
    const before = normal.map(b => b.length)
    ctx.pages = normal
    if (geom.mirrorDx) ctx.bodyDx = mirrorDx
    drawFootNotes(foot)
    ctx.bodyDx = undefined
    wrapMirror(normal, page => before[page])
  }
  // 떠 있는 표가 쪽을 넘겨 이어지면 쪽 버퍼가 늘어난다 — 버퍼 중 가장 긴 쪽 수로 맞춘다
  const total = Math.max(normal.length, behind.length, front.length, story.length)
  ctx.pages = Array.from({ length: total }, (_, page) => {
    const own = normal[page] ?? [], at = bodyStart[page] ?? own.length
    return [...(backs[page] ? [backs[page]] : []), ...(behind[page] ?? []), ...own.slice(0, at), ...(story[page] ?? []), ...own.slice(at), ...(front[page] ?? [])]
  })
  // 다음 구역은 이 구역 마지막 쪽 번호 다음부터 센다(새 번호 컨트롤이 없으면)
  ctxBase.pageNumBase = numbering.numberOf(total - 1)
  ctxBase.pageNumDecl = numbering.decls[numbering.decls.length - 1]
  ctxBase.runningCarry = runningCarry.decls
  return { pages: ctx.pages, pageH }
}

/**
 * 쪽 테두리와 쪽 배경(secPr pageBorderFill).
 * 테두리는 textBorder="CONTENT" 면 용지 가장자리에서 오프셋만큼 안쪽(한컴 PDF 실측: 오프셋 왼쪽 1984 → x 19.84pt, 위 5669 → y 56.69pt), "PAPER" 면
 * 본문 영역에서 오프셋만큼 바깥쪽 사각형이다. 이름과 반대지만 쪽 테두리가 있는 짝 71문서가 모두 그렇다(CONTENT 51·PAPER 20). 쪽 짝·홀은 type 으로 고른다.
 * 배경은 테두리 자리와 따로 채울 영역(fillArea)을 칠한다. 돌려주는 것은 쪽마다의 배경이고, 글 뒤 개체와 바탕쪽보다 아래에 깔아야 한다.
 */
function drawPageDecor(root: Element, paraPages: Map<Element, number[]>, ctx: Ctx, numberOf: (page: number) => number): string[] {
  const { PW, PH, ML, MT, BODY_W, BODY_H } = ctx.geom, backs: string[] = []
  const secPr = findFirst(root, "secPr"), pagePr = findFirst(root, "pagePr"), margin = pagePr ? findChildByLocalName(pagePr, "margin") : null
  const fills = secPr ? elements(secPr).filter(e => ln(e) === "pageBorderFill") : []
  // 구역 visibility 의 테두리·배경 보이기(SHOW_FIRST 는 구역 첫 쪽만, HIDE_FIRST 는 첫 쪽 빼고)와 쪽 감추기(pageHiding hideBorder·hideFill)가 든 쪽
  // (rhwp issue10071 coanchored_float_order 한컴 2020 PDF: fill="SHOW_FIRST" 구역의 남색 배경은 1쪽에만, 감춘 쪽은 배경 없음)
  const vis = secPr ? findChildByLocalName(secPr, "visibility") : null
  const shown = (mode: string | null | undefined, page: number): boolean => mode === "SHOW_FIRST" ? page === 0 : mode === "HIDE_FIRST" ? page !== 0 : true
  const hideBorder = new Set<number>(), hideFill = new Set<number>()
  const on = (el: Element, a: string): boolean => /^(1|true)$/.test(el.getAttribute(a) ?? "")
  for (const { ctrl, page } of bodyControls(root, p => paraPages.get(p)?.[0] ?? 0, isDeletedControl)) {
    const ph = findChildByLocalName(ctrl, "pageHiding")
    if (ph && on(ph, "hideBorder")) hideBorder.add(page)
    if (ph && on(ph, "hideFill")) hideFill.add(page)
  }
  for (let page = 0; page < ctx.pages.length; page++) {
    const n = numberOf(page), dx = n % 2 ? 0 : ctx.geom.mirrorDx ?? 0
    // 양쪽(BOTH) 항목이 선·배경을 가지면 그것, 아니면 그 쪽 짝·홀 항목(한컴 저장본은 세 항목을 늘 쓰고, PDF 는 BOTH 테두리를 홀·짝 쪽 모두에 그린다)
    const visible = (f: Element | undefined) => { const b = f ? ctx.styles.borderFill.get(f.getAttribute("borderFillIDRef") ?? "") : undefined; return b && (b.top || b.bottom || b.left || b.right || b.fill || b.brush) ? b : undefined }
    const both = fills.find(f => (f.getAttribute("type") ?? "BOTH") === "BOTH"), parity = fills.find(f => f.getAttribute("type") === (n % 2 ? "ODD" : "EVEN"))
    const pf = visible(both) ? both : parity
    const bf = visible(pf)
    ctx.page = page
    if (pf && bf) {
      const off = findChildByLocalName(pf, "offset"), l = num(off, "left"), r = num(off, "right"), t = num(off, "top"), b = num(off, "bottom")
      const body = { x: ML + dx, y: MT, w: BODY_W, h: BODY_H }
      const head = on(pf, "headerInside") ? num(margin, "header") : 0, foot = on(pf, "footerInside") ? num(margin, "footer") : 0
      const box = pf.getAttribute("textBorder") === "PAPER" ? { x: body.x - l, y: MT - t - head, w: BODY_W + l + r, h: BODY_H + t + b + head + foot } : { x: l, y: t, w: PW - l - r, h: PH - t - b }
      const area = pf.getAttribute("fillArea")
      if (area !== "NONE" && shown(vis?.getAttribute("fill"), page) && !hideFill.has(page)) backs[page] = boxFillSvg(bf, area === "BORDER" ? box : area === "PAGE" ? body : { x: 0, y: 0, w: PW, h: PH }, ctx.paint)
      if (shown(vis?.getAttribute("border"), page) && !hideBorder.has(page)) {
        const lines = new EdgeLines()
        addBoxEdges(lines, bf, box)
        for (const s of lines.lines()) emit(ctx, s)
      }
    }
  }
  return backs
}

/** 쪽 page 의 바탕쪽 하나를 본문과 같은 차례로 찍는다: 글 뒤 개체, 글, 나머지 개체(같은 층은 zOrder 차례) */
function drawStacked(ctx: Ctx, page: number, draw: () => void): void {
  const out = ctx.pages, text: string[][] = [], jobs: PaintJob[] = []
  text[page] = []
  ctx.pages = text
  ctx.paintJobs = jobs
  draw()
  ctx.pages = out
  ctx.paintJobs = null
  jobs.sort((a, b) => a.layer - b.layer || a.z - b.z)
  for (const job of jobs) if (job.layer < 0) job.draw()
  text.forEach((parts, at) => { for (const s of parts) (out[at] ??= []).push(s) })
  for (const job of jobs) if (job.layer >= 0) job.draw()
}

/** 단 구분선. (x0, y0) 는 단 영역이 든 본문·바탕쪽 영역의 왼쪽 위(HWPUNIT), 쪽마다 맞쪽 이동은 부르는 쪽이 준다 */
function drawColumnLines(lines: ColumnLine[], ctx: Ctx, x0: (page: number) => number, y0: number): void {
  for (const { page, x, top, bottom, style } of lines) {
    const type = style.getAttribute("type") ?? "SOLID", w = (Number.parseFloat(style.getAttribute("width") ?? "0.12") || 0.12) * 2.834645, color = docColor(style.getAttribute("color"), "#000000")!
    ctx.page = page
    emit(ctx, lineSvg(x0(page) + x, y0 + top, x0(page) + x, y0 + bottom, type === "CIRCLE" ? { type, widthPt: 1.52 * w, color, dotStep: 3.64 * w } : { type, widthPt: w, color }))
  }
}

/** 머리말·꼬리말 목록의 세로 정렬: 영역에서 내용 높이를 뺀 만큼 내린다. 내용이 영역보다 크면 그대로다
 *  (한컴 PDF 꼬리말 13문서: 영역 4819 에 마지막 줄 바닥 3500 이면 13.19pt 아래. 내용 높이에는 문단에 걸린 어울림 그림도 든다) */
function storyShift(story: PageStory, ctx: Ctx): number {
  const va = story.sub.getAttribute("vertAlign")
  if (story.area === undefined || (va !== "BOTTOM" && va !== "CENTER")) return 0
  const free = Math.max(0, story.area - cellContentExtent({ el: story.sub, ca: 0, ra: 0, cs: 1, rs: 1, w: 0, h: 0, bfId: null, sub: story.sub, marginL: 0, marginR: 0, marginT: 0, marginB: 0 }, ctx.extentMemo))
  return va === "CENTER" ? free / 2 : free
}

interface PageNumbering { decls: PageNumDecl[]; hidden: Set<number>; numberOf: (page: number) => number }

/** 구역의 쪽 번호 위치·감춘 쪽과, 구역 안 쪽(0부터) → 쪽 번호. 쪽 번호 위치(pageNum)가 없는 구역도 새 번호는 센다 */
function pageNumbering(root: Element, paraPages: Map<Element, number[]>, ctx: Ctx): PageNumbering {
  // 위치 컨트롤이 없는 구역은 앞 구역 위치를 잇는다(같은 판 한컴 PDF: 첫 구역에만 pageNum 이 든 문서가 다음 구역 쪽에도 번호를 찍는다).
  // 위치가 여럿이면 그 쪽까지 나온 마지막 것이 이긴다(한컴 PDF: 첫 문단에 없음(NONE), 이어 아래 가운데가 든 문서가 번호를 찍는다)
  const decls: PageNumDecl[] = ctx.pageNumDecl ? [{ ...ctx.pageNumDecl, page: 0 }] : []
  const hidden = new Set<number>()
  const pageOf = (p: Element): number => paraPages.get(p)?.[0] ?? 0
  for (const { ctrl, run, page } of bodyControls(root, pageOf, isDeletedControl)) {
    const pn = findChildByLocalName(ctrl, "pageNum"), ph = findChildByLocalName(ctrl, "pageHiding")
    if (pn) decls.push({ el: pn, page, prId: run?.getAttribute("charPrIDRef") ?? null })
    if (ph && num(ph, "hidePageNum")) hidden.add(page)
  }
  // 새 번호(hp:newNum)로 다시 세고, 없으면 앞 구역 번호를 잇는다(sectionPageNumbers, 파서 머리말 차트와 같은 셈)
  return { decls, hidden, numberOf: sectionPageNumbers(root, pageOf, isDeletedControl, ctx.pageNumBase) }
}

/** 머리말·꼬리말·바탕쪽 안 쪽 번호 필드(autoNum numType="PAGE")에 그 쪽 번호를 적는다. 빈 글이면 "○○고등학교 [쪽 번호]" 꼬리말이 이름만 찍혔다.
 *  전체 쪽 수 필드(numType="TOTAL_PAGE")에는 문서 쪽 수 total(rhwp issue9873 master-number 한컴 2020 PDF: 바탕쪽 "1/2"·"2/2", 비워 "1/" 로 찍었다) */
function setPageFields(el: Element, n: number, total: number): void {
  const type = ln(el) === "autoNum" ? el.getAttribute("numType") : null
  if (type === "PAGE" || type === "TOTAL_PAGE") {
    const f = findChildByLocalName(el, "autoNumFormat")
    pageFieldText.set(el, (f?.getAttribute("prefixChar") ?? "") + formatHeadNumber(type === "PAGE" ? n : total, f?.getAttribute("type") ?? "DIGIT") + (f?.getAttribute("suffixChar") ?? ""))
  }
  for (const c of elements(el)) setPageFields(c, n, total)
}

/** 구역 안 요소에 쪽 번호·전체 쪽 수 필드가 있나 */
export function pageFieldsIn(root: Element, total = false): Element[] {
  return Array.from(root.getElementsByTagName("*") as unknown as Element[]).filter(e => ln(e) === "autoNum" && (e.getAttribute("numType") === "TOTAL_PAGE" || (!total && e.getAttribute("numType") === "PAGE")))
}

/** 본문·칸·글상자 문단 안 쪽 필드를 그 문단을 그릴 때 채우는 함수(필드가 없으면 undefined). 비워 두어 칸 글이 "-  /  -" 로 찍혔다
 *  (rhwp issue6986 cell-page-and-total-page 한컴 2020 PDF "- 1 / 1 -") */
function bodyPageFields(root: Element, numberOf: (page: number) => number, total: number): ((p: Element, page: number) => void) | undefined {
  const byPara = new Map<Element, Element[]>()
  for (const f of pageFieldsIn(root)) {
    let p = f.parentNode as Element | null
    while (p && ln(p) !== "p") p = p.parentNode as Element | null
    if (p) byPara.set(p, [...(byPara.get(p) ?? []), f])
  }
  return byPara.size ? (p, page) => { for (const f of byPara.get(p) ?? []) setPageFields(f, numberOf(page), total) } : undefined
}

/** "쪽 번호" 스타일이 없는 문서의 쪽 번호 글자 모양: 한컴 기본 함초롬돋움 10pt */
const PAGE_NUM_DEFAULT = { ...DEFAULT_CHAR, face: "함초롬돋움", fontFamily: hwpFaceToCssStack("함초롬돋움") }

function drawPageNumbers(root: Element, { decls, hidden, numberOf }: PageNumbering, ctx: Ctx): void {
  if (!decls.length) return
  const { PH, BODY_W } = ctx.geom
  const pagePr = findFirst(root, "pagePr"), margin = pagePr ? findChildByLocalName(pagePr, "margin") : null
  for (let page = 0; page < ctx.pages.length; page++) {
    const decl = decls.filter(d => d.page <= page).pop()
    if (!decl || hidden.has(page)) continue
    const pos = decl.el.getAttribute("pos") ?? "BOTTOM_CENTER"
    if (pos === "NONE") continue
    const side = decl.el.getAttribute("sideChar") ?? ""
    // 글꼴·크기는 "쪽 번호" 스타일의 글자 모양(한컴 PDF: 그 스타일이 굴림이면 굴림, 함초롬돋움이면 함초롬돋움 — 컨트롤이 든 글자 모양과 무관).
    // 크기도 그 스타일 것이다(같은 판 짝: 12pt 스타일 두 문서 모두 PDF 12pt, 10pt 스타일 291문서 10pt).
    // 스타일이 없으면 한컴 기본인 함초롬돋움 10pt 보통 굵기다(한컴 PDF: 스타일 없는 생성 보고서 네 개 모두 HCRDotum 10pt, "- 1 -" 빈칸 0.5em).
    // 컨트롤이 든 글자 모양을 빌리면 제목 글꼴(HY헤드라인M 진하게)로 굵고 붙게 찍혔다
    const st = ctx.styles.pageNumCharPr != null ? ctx.styles.charPr.get(ctx.styles.pageNumCharPr) ?? DEFAULT_CHAR : PAGE_NUM_DEFAULT
    const n = numberOf(page)
    const text = side ? `${side} ${formatHeadNumber(n, decl.el.getAttribute("formatType") ?? "DIGIT")} ${side}` : formatHeadNumber(n, decl.el.getAttribute("formatType") ?? "DIGIT")
    const w = textParts(text, st).reduce((a, p) => a + p.w, 0)
    // 가운데는 본문 영역 가운데(같은 판 한컴 PDF: 왼 5669·오른 6028 여백 쪽의 "- 1 -" 이 용지 가운데보다 1.8pt 왼쪽).
    // 바깥쪽은 홀수 쪽 오른쪽·짝수 쪽 왼쪽이고 안쪽은 그 반대다(rhwp hwpspec 20·21쪽)
    const odd = n % 2 !== 0, ML = ctx.geom.ML + (odd ? 0 : ctx.geom.mirrorDx ?? 0)
    const right = /RIGHT/.test(pos) || /^OUTSIDE/.test(pos) && odd || /^INSIDE/.test(pos) && !odd
    const x = right ? ML + BODY_W - w : /LEFT|SIDE/.test(pos) ? ML : ML + (BODY_W - w) / 2
    // 아래쪽 번호는 꼬리말 영역 바닥(아래 여백 위)에 놓인다 — 꼬리말 영역이 0 이면 아래 여백 가운데 위(한컴 PDF: 아래 2834·꼬리말 0 쪽 번호 기준선 쪽 위에서 825.3pt)
    const y = /TOP/.test(pos) ? num(margin, "top", 5668) - 225 : num(margin, "footer", 0) > 0 ? PH - num(margin, "bottom", 4252) - 225 : PH - Math.round(num(margin, "bottom", 4252) / 2) - 243
    ctx.page = page
    drawText(ctx, text, x, y, st)
  }
}
