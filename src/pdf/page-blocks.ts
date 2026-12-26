/**
 * 페이지 콘텐츠 추출 → IRBlock[] (v2: 바운딩 박스 + 페이지 번호)
 *
 * 선 기반 테이블 감지(line-detector) → 클러스터 감지(cluster-detector) →
 * XY-Cut 읽기 순서의 계층 fallback으로 페이지 텍스트를 블록화하고,
 * 페이지 걸친 표 병합까지 담당한다.
 *
 * 나눈 모듈: 격자가 있는 쪽의 블록 만들기는 page-grid-blocks.ts, 표 블록 도우미는 page-table-blocks.ts,
 * 선 정보 없는 쪽의 fallback 은 page-fallback.ts. 이 파일은 선·클립 격자 준비와 쪽 흐름(extractPageBlocksWithLines)을 맡는다.
 * 돌린 격자(rotatedGridBlocks)가 이 파일과 page-grid-blocks.ts 를 서로 부르므로 두 파일은 서로 import 한다(최상위 값은 리터럴뿐)
 */

import { GRID_GUTTERS, ocrGutterVerticals, splitItemsAcrossColumns, splitItemsAtGutters } from "./ocr-gutter-columns.js"
import type { IRBlock, BoundingBox } from "../types.js"
import { buildClipCellGrids, dropGridsInside, type ClipPage } from "./clip-cells.js"
import { dropShadingClipGrids, dropInsetClipGrids, dropHeadBandClipGrids, dropRuledFragmentClipGrids } from "./table-grid.js"
import { chainShortSegments, type ClipRect } from "./line-extract.js"
import { isTextRunClipStrip } from "./grid-classify.js"
import { extractLines, preprocessLines, filterPageBorderLines, closeOpenTableEdges, bridgeSplitColumnVerticals, buildTableGrids, type TableGrid, type LineSegment } from "./line-detector.js"
import { extendStraddledVerticals } from "./ocr-straddle-verticals.js"
import { sideTabGlyphs } from "./cluster-detector.js"
import { type NormItem, dominantStyle, groupByY, lineTracking, mergeLineSimple, sortLineByX, typedSpacePairs } from "./text-line.js"
import { fillBlanks } from "./blank-fills.js"
import { markUnderlineItems, wrapUnderlineRuns } from "./underline.js"
import { foldFractionBars, maskBars } from "./fraction-bars.js"
import { extractImageRegions, type ImageRegion } from "./image-regions.js"
import { recordClipCellEdges } from "./cell-edges.js"
import { WrapLexicon } from "./line-wrap.js"
import { closeShadedTableEdges, nestRestoredShadedGrids } from "./shaded-open-table.js"
import { closeOpenTableEnds } from "./open-table-ends.js"
import { extendHeaderBoxRows } from "./header-box-rows.js"
import { splitBudgetSubRows } from "./budget-sub-rows.js"
import { detectRuledBandTables } from "./ruled-band-tables.js"
import { detectTextBoxTables } from "./text-box-table.js"
import { bridgeSkippedRowVerticals } from "./vertical-bridge.js"
import { splitSidebarTitleRegion } from "./local-regions.js"
import { extendNestedShadedHeaders } from "./nested-shaded-headers.js"
import { attachSideTabBlocks } from "./side-tab-blocks.js"
import { byY } from "./y-window.js"

/** 그림 클립 판정 — 클립 사각형과 그림 영역의 변이 이 안(pt)이면 그 그림만 잘라 내는 클립이다 */
const IMAGE_CLIP_TOL = 1
import { stackedTableBands } from "./page-regions.js"
import { maxOf, minOf, pushAll } from "./large-arrays.js"
import { extractBlocksWithGrids } from "./page-grid-blocks.js"
import { extractPageBlocksFallback } from "./page-fallback.js"
export { isProseBesidePanel, attachParagraphNumbers } from "./page-table-blocks.js"
export { columnTextToBlocks, extractPageBlocksFallback } from "./page-fallback.js"

/** 쪽 사이로 넘기는 칸 이어짐 상태 — 앞 쪽 번호와 그 쪽 클립 사실 (다음 쪽 첫 클립이 앞 쪽 마지막 칸의 이어짐인지 가른다, clip-cells) */
export interface PageCarry { page?: number; clip?: ClipPage }

/**
 * 선 기반 테이블 감지를 우선 시도, 실패 시 기존 휴리스틱 fallback.
 * @param extraLines 그래픽 ops 밖에서 얻은 선 (래스터 괘선 감지 등, PDF pt·bottom-up)
 * @param carry 쪽 순서대로 부를 때 넘기는 칸 이어짐 상태 — 바로 앞 쪽 것만 쓰고 이 쪽 것으로 바꿔 둔다
 * @param lexicon 문서 어휘 증거(줄 꺾임 이음 판정) — 문서 파싱 동안 쪽마다 쌓는다. 없으면 이 쪽만으로
 */
export function extractPageBlocksWithLines(
  items: NormItem[],
  pageNum: number,
  opList: { fnArray: Uint32Array | number[]; argsArray: unknown[][] },
  pageWidth: number,
  pageHeight: number,
  /** unrotated: OCR 래스터를 기울기 보정으로 돌리지 않은 쪽 — 괘선 위치가 믿을 만해 열린 변 추정을 더 한다 */
  extraLines?: { horizontals: LineSegment[]; verticals: LineSegment[]; unrotated?: true },
  detectTables = true,
  carry?: PageCarry,
  lexicon?: WrapLexicon,
  verifiedRightArrows: ImageRegion[] = [],
  /** 호출한 쪽이 같은 opList 에서 이미 뽑은 그림 영역·선. 쪽마다 다시 뽑지 않게 넘긴다(읽기만 한다) */
  precomputedImages?: ImageRegion[],
  preExtractedLines?: ReturnType<typeof extractLines>,
): IRBlock[] {
  if (items.length === 0) {
    if (carry) carry.clip = undefined
    return []
  }
  // 쪽 옆 세로 책등·색인 탭 글자 기둥은 글 흐름(표 감지·XY-Cut)에서 뺀다 — 같은 높이 본문 제목을 XY-Cut 이 세로로 자르고("1-2) 폭력 대비" |
  // "및 대응의 적절성"), 클러스터 표의 첫 열이 됐다(#112·#119). 되풀이 제거용 글 블록은 기존 읽기 위치·기준선 묶음을 보존한다
  const tab = sideTabGlyphs(items, pageWidth)
  if (tab.size) {
    const body = extractPageBlocksWithLines(items.filter(i => !tab.has(i)), pageNum, opList, pageWidth, pageHeight, extraLines, detectTables, carry, lexicon, verifiedRightArrows, precomputedImages, preExtractedLines)
    return attachSideTabBlocks(tab, body, pageNum)
  }
  // 줄 꺾임 이음 판정의 어휘 증거 — 이 쪽 줄 글을 먼저 더해 쪽 안 어디서 판정하든 쪽 전체가 증거가 된다
  const lex = lexicon ?? new WrapLexicon()
  {
    let prev: { y: number; fs: number } | null = null
    for (const line of streamLines(items)) {
      const lineText = mergeLineSimple(line)
      lex.addLine(lineText)
      for (const pair of typedSpacePairs(line, lineText)) lex.addTypedPair(pair)
      const tracking = lineTracking(sortLineByX([...line]))
      if (tracking) lex.addTracking(tracking.fontSize, tracking.shift)
      // 넓은 줄(글자 크기 12배 이상) 사이 기준선 간격 — 줄 둘뿐인 묶음의 꺾임 판정 근거(bodyLineJoins)
      const fs = dominantStyle(line)?.fontSize ?? 0
      const left = minOf(line.map(i => i.x)), right = maxOf(line.map(i => i.x + i.w))
      const y = line.reduce((n, i) => n + i.y, 0) / line.length
      const wide = fs > 0 && right - left >= 12 * fs
      if (wide && prev && Math.abs(prev.fs - fs) <= 0.15 * fs) lex.addPitch(fs, prev.y - y)
      prev = wide ? { y, fs } : null
    }
  }

  // 1단계: PDF 그래픽 명령에서 선 추출
  const extracted = preExtractedLines ?? extractLines(opList.fnArray, opList.argsArray)
  let { horizontals, verticals } = extracted
  // 칸 변 괘선 판정(recordRowRules)은 그어진 획 그대로 본다 — 전처리가 열린 표 끝에 합성하는 가상 괘선은 빼고
  const rawRules = extracted.horizontals.concat(extracted.shortH)
  // 밑줄 빈칸("翻译成 ____ （语言）")은 앞 글에 공백으로 메우고 선에서 뺀다 — 빈칸 간격이 표 열·단 사이로 읽히지 않게 (blank-fills.ts)
  const filled = fillBlanks(items, horizontals, verticals)
  items = filled.items
  horizontals = filled.horizontals
  // 1.2단계: 셀 클립 사각형 → 테두리 없는 표 그리드 (법령 별지서식 외곽 표). 셀 기하가 확정돼
  // 있어 line 경로를 거치지 않고, 실선 표는 아래 line 경로가 그대로 맡는다 (clip-cells.ts)
  const prevPage = carry?.page === pageNum - 1 ? carry.clip : undefined
  // 그림 한 장을 잘라 내는 클립(네 변이 그 그림 영역과 맞는 사각형)끼리만 맞댄 묶음은 칸이 아니다 — 띠 그림을 쌓아 그린 상자는
  // 띠마다 클립을 깔아 맞댄 클립 묶음이 되고, 띠 이음선마다 행이 갈린 1열 표로 읽혔다(주택청약 FAQ: 1열 표 58개 579행 중 빈 행 165).
  // 그림 아닌 클립(글 칸)과 변을 맞댄 그림 클립은 여백 없이 그림만 든 표 칸이라 남긴다(한컴 보도자료 그림 칸)
  const images = precomputedImages ?? extractImageRegions(opList.fnArray, opList.argsArray)
  const clipRects = images.length ? withoutImageOnlyClips(extracted.clipRects, images) : extracted.clipRects
  const clipResult = detectTables
    ? buildClipCellGrids(clipRects, horizontals, verticals, pageWidth, pageHeight, items.map(it => ({ x: it.x + it.w / 2, y: it.y + it.h / 2 })), extracted.fillRects, prevPage, { h: extracted.shortH, v: extracted.shortV })
    : { grids: [], containers: [], page: undefined }
  if (carry) { carry.page = pageNum; carry.clip = clipResult.page }
  // 글 조각마다 깐 클립(ezPDF Builder·MS Print To PDF)이 맞대어 선 한 줄은 표가 아니다 (isTextRunClipStrip)
  const clipGrids = clipResult.grids.filter(g => !isTextRunClipStrip(g, items))
  // 클립 격자 칸의 보이는 변 — 합성 테두리를 더하기 전의 추출 선(짧은 조각 포함)으로 (보이지 않는 틀 표 풀기, cell-edges)
  recordClipCellEdges(clipGrids, horizontals.concat(extracted.shortH), verticals.concat(extracted.shortV), extracted.nonRules)
  // 짧은 괘선 조각 잇기는 칸 클립 격자가 없는 쪽에서만 (line-extract chainShortSegments) — 칸마다 클립이 있는 쪽은 잇기가
  // 필요 없고, 한컴 조직도 박스 조각을 이으면 여러 클립 표를 가로지르는 큰 선 격자가 생겨 클립 격자 틈으로 살아남는다
  // (rhwp multi-table-002 조직도 17x19 빈 격자가 부서명을 삼킴). 예산서(부천·속초)·MS Print To PDF 글자 클립 쪽은 잇는다
  if (clipGrids.length === 0) {
    horizontals = chainShortSegments(horizontals, extracted.shortH, "h")
    verticals = chainShortSegments(verticals, extracted.shortV, "v")
  }
  if (extraLines) {
    horizontals = horizontals.concat(extraLines.horizontals)
    verticals = verticals.concat(extraLines.verticals)
  }
  ;({ horizontals, verticals } = filterPageBorderLines(horizontals, verticals, pageWidth, pageHeight))

  // 1.5단계: 선 전처리 (ODL LinesPreprocessingConsumer 포팅)
  // 굵은 선 필터 + 음영 스택 제거 + 근접 평행 선 병합
  ;({ horizontals, verticals } = preprocessLines(horizontals, verticals, extracted.nonRules))

  // 1.55단계: 취소선 감지 — 텍스트 중심을 가로지르는 얇은 수평선 (ODL StrikethroughProcessor)
  markStrikethroughItems(items, horizontals)
  wrapStrikethroughRuns(items)

  // 1.555단계: 선으로 그은 분수 막대 — 막대 위·아래에 붙은 글을 `$\frac{}{}$` 한 아이템으로 접고 막대는 선에서 뺀다 (fraction-bars.ts)
  // OCR 쪽은 양끝이 세로 괘선에 닿는 선(표 칸 rule)을 막대 후보에서 뺀다 — raster ruling 은 cell rule 도 1pt 아래로 나와 굵기로 fraction bar 와
  // 못 가른다(OCR 벤치 web051: 표 cell 두 줄이 분수로 접힘). 통째로 끄면 시험지 수식의 진짜 분수 막대까지 안 접혔다(수능 수학 lim 분수)
  const ocrPage = !items.some(i => i.fontName !== "ocr")
  const onRule = (x: number, y: number) => verticals.some(v => Math.abs(v.x1 - x) <= 3 && Math.min(v.y1, v.y2) <= y + 3 && Math.max(v.y1, v.y2) >= y - 3)
  const barCandidates = ocrPage ? horizontals.filter(h => !(onRule(h.x1, h.y1) && onRule(h.x2, h.y1))) : horizontals
  const folded = foldFractionBars(items, barCandidates, verticals, maskBars(opList.fnArray, opList.argsArray))
  if (folded.bars.size) { items = folded.items; horizontals = horizontals.filter(l => !folded.bars.has(l)) }

  // 1.56단계: 밑줄 — 합성 테두리를 만들기 전에 원본 선으로 판정.
  // 감지 — baseline 바로 아래에 밀착한 얇은 수평선.
  // 개정문 추가·변경 표시, 제목 강조 보존용 (pdf-inspector underline 휴리스틱 참조)
  // 글자 밑줄은 표 행 경계가 아니다 — 칸 안 링크 밑줄이 행을 가르던 것(ODL 180)
  const underlines = new Set(markUnderlineItems(items, horizontals, verticals, extracted.nonRules))
  if (underlines.size) horizontals = horizontals.filter(l => !underlines.has(l))
  wrapUnderlineRuns(items)

  // 1.6단계: 개방 변 표 테두리 합성 — 좌/우 바깥 테두리 생략 스타일(행정문서 관행)의
  // 가장자리 열 소실 방지. 내부 수직선이 실존하는 정렬 괘선 묶음에만 발동.
  horizontals = closeOpenTableEnds(horizontals, verticals, items.every(it => it.seq !== undefined), {
    horizontals: rawRules, verticals: extracted.verticals.concat(extracted.shortV), nonRules: extracted.nonRules,
  })
  // 다른 상자 세로변 아래 열린 변 닫기 — OCR 쪽은 래스터를 돌리지 않았을 때만(돌린 쪽은 짧은 세로선이 덜 잡혀 표가 갈리거나 다른 상자와 붙었다)
  verticals = closeOpenTableEdges(horizontals, verticals, ocrPage && !!extraLines?.unrotated)

  // 1.65단계: 무괘선 요약행 밴드(예산서 재원구분 시/구 행 등)로 끊긴 동일 열
  // 수직선 브리지 — 표 파편화로 헤더행·부서/정책 요약행이 그리드에서 탈락하는 것 방지
  verticals = bridgeSplitColumnVerticals(horizontals, verticals)
  if (detectTables && clipGrids.length === 0) verticals = bridgeSkippedRowVerticals(horizontals, verticals, items)
  if (detectTables && clipGrids.length === 0) ({ horizontals, verticals } = extendHeaderBoxRows(horizontals, verticals, items))
  // 사업명세서 목·산출 내역 줄의 무괘선 하위 행 (budget-sub-rows)
  if (detectTables && clipGrids.length === 0) horizontals = splitBudgetSubRows(horizontals, verticals, items)

  const shadedEdges = detectTables ? closeShadedTableEdges(clipGrids, horizontals, verticals, extracted.fillRects) : undefined
  if (shadedEdges) ({ horizontals, verticals } = shadedEdges)

  // 2단계: 선으로 테이블 그리드 구성 (표 감지 opt-out 시 건너뜀 — #64)
  const ocrItems = items.length > 0 && items.every(it => it.fontName === "ocr")
  if (ocrItems && detectTables) verticals = extendStraddledVerticals(horizontals, verticals, items)
  let lineGrids = detectTables ? buildTableGrids(horizontals, verticals, !ocrItems) : []
  // OCR 통계표의 묶음 안 빈칸 열 — 숫자 값 빈 구간이 줄마다 맞으면 가상 세로선 (ocr-gutter-columns)
  // 가상선을 받은 격자만 그 영역 안 선으로 다시 짠다 — 전역으로 다시 짜면 바깥 틀 격자가 가상선을 먹고 쪽 전체 표가 된다
  if (ocrItems && lineGrids.length) {
    lineGrids = lineGrids.map(g => openSideColumns(g, horizontals, verticals, items, lineGrids))
    for (const [grid, gutters] of ocrGutterVerticals(lineGrids, items)) {
      const { x1, y1, x2, y2 } = grid.bbox, tol = 1.5
      const within = (l: LineSegment) => Math.min(l.x1, l.x2) >= x1 - tol && Math.max(l.x1, l.x2) <= x2 + tol && Math.min(l.y1, l.y2) >= y1 - tol && Math.max(l.y1, l.y2) <= y2 + tol
      const rebuilt = buildTableGrids(horizontals.filter(within), verticals.filter(within).concat(gutters), false)
      if (rebuilt.length !== 1) continue
      // 칸 안 중첩표 표지(lineNested)는 원래 격자 것을 잇는다
      const next: TableGrid = { ...rebuilt[0], ...(grid.lineNested ? { lineNested: true as const } : {}) }
      GRID_GUTTERS.set(next, gutters)
      lineGrids = lineGrids.map(g => g === grid ? next : g)
      items = splitItemsAtGutters(items, gutters)
    }
    items = splitItemsAcrossColumns(items, lineGrids)
  }
  if (shadedEdges) nestRestoredShadedGrids(lineGrids, shadedEdges.restored, horizontals, verticals)
  // 배경 칠한 칸에만 클립을 거는 제작기(cairo·한컴 구버전)의 음영 조각 격자는 버리고 온전한 선 표에 맡긴다 (dropShadingClipGrids)
  // Word 칸 여백 클립(칸 테두리 안쪽 글 영역)의 행 조각 격자도 선 표에 맡긴다 (dropInsetClipGrids)
  // 쪽 넘김 되풀이 머리 행 클립 띠도 선 표에 맡긴다 (dropHeadBandClipGrids)
  // 선 표 몇 칸에만 걸린 클립 조각 격자도 선 표에 맡긴다 (dropRuledFragmentClipGrids)
  const tableClipGrids = dropRuledFragmentClipGrids(dropHeadBandClipGrids(dropInsetClipGrids(dropShadingClipGrids(clipGrids, lineGrids, extracted.fillRects, verticals, horizontals), lineGrids), lineGrids), lineGrids, verticals, pageWidth, pageHeight, items.map(it => ({ x: it.x + it.w / 2, y: it.y + it.h / 2 })))
  recordClipCellEdges(extendNestedShadedHeaders(tableClipGrids, lineGrids, horizontals, verticals, extracted.fillRects),
    extracted.horizontals.concat(extracted.shortH), extracted.verticals.concat(extracted.shortV), extracted.nonRules)
  const grids = [...tableClipGrids, ...dropGridsInside(lineGrids, tableClipGrids, clipResult.containers, verticals)]
  const figures = () => extractImageRegions(opList.fnArray, opList.argsArray, true).filter(r => r.x2 - r.x1 >= 40 && r.y2 - r.y1 >= 40)
    .map(r => ({ x: r.x1, y: r.y1, w: r.x2 - r.x1, h: r.y2 - r.y1 }))

  // A rotated illustration can project a one-cell square far beyond the page.
  // Its lines are not evidence that all page text belongs to one table.
  if (grids.length === 1 && grids[0].rowYs.length === 2 && grids[0].colXs.length === 2 &&
      grids[0].bbox.x2 - grids[0].bbox.x1 > pageWidth * 1.2 &&
      grids[0].bbox.y2 - grids[0].bbox.y1 > pageHeight * 1.2) {
    return extractPageBlocksFallback(items, pageNum, true, detectTables, lex, figures())
  }

  // OCR 쪽의 격자가 작은 1칸 상자뿐이면(시험지 "짝수형" 표지, 쪽 넓이 2% 미만) 본문 경로로 — 상자 하나 때문에 격자 경로로 가면 상자 밖
  // 글을 띠마다 한 단으로 읽어 오른쪽 단이 머리글·왼쪽 단보다 먼저 나오거나(수능 국어 화법과 작문) 두 단 줄을 붙였다. 본문 경로는 쪽
  // 두 단을 먼저 가른다. 상자 글은 본문 글로 읽힌다
  // 쪽 전체 OCR 만(글이 쪽 높이 절반 넘게 퍼짐) — 그림 영역 OCR 의 차트 조각 순서는 그대로 둔다(ODL 099)
  const ocrSpan = ocrItems ? maxOf(items.map(it => it.y + it.h)) - minOf(items.map(it => it.y)) : 0
  // 쪽 전체 OCR 에서 다른 격자를 품은 큰 1칸 틀(쪽 넓이 절반 넘음)은 쪽 테두리다 — 품은 표 때문에 쪽 틀 판정을 건너뛰어 쪽 전체가
  // 1칸 표가 되고 안쪽 표가 그 칸 글로 뭉개졌다(관보 공고 쪽 테두리 안 검진단가 표)
  if (ocrItems && ocrSpan >= pageHeight * 0.5) {
    for (let i = grids.length - 1; i >= 0; i--) {
      const g = grids[i]
      if (g.rowYs.length !== 2 || g.colXs.length !== 2 || g.cells ||
          (g.bbox.x2 - g.bbox.x1) * (g.bbox.y2 - g.bbox.y1) < pageWidth * pageHeight * 0.5) continue
      const inner = grids.filter(o => o !== g && o.bbox.x1 >= g.bbox.x1 - 2 && o.bbox.x2 <= g.bbox.x2 + 2 && o.bbox.y1 >= g.bbox.y1 - 2 && o.bbox.y2 <= g.bbox.y2 + 2)
      if (inner.length === 0) continue
      grids.splice(i, 1)
      // 표 바깥 세로변이 테두리 세로선에 합쳐져(몇 pt 차) 첫 열·끝 열이 빠진 안쪽 표 — 표 위·아래 가로선이 테두리 변까지 뻗으면 그 변을 표 변으로
      for (const o of inner) {
        const spans = (x: number, toX: number) => [o.bbox.y1, o.bbox.y2].every(y => horizontals.some(h => Math.abs(h.y1 - y) < 3 &&
          Math.min(h.x1, h.x2) <= Math.min(x, toX) + 4 && Math.max(h.x1, h.x2) >= Math.max(x, toX) - 4))
        let colXs = o.colXs
        if (o.bbox.x1 - g.bbox.x1 > 20 && spans(g.bbox.x1, o.bbox.x2)) colXs = [g.bbox.x1, ...colXs]
        if (g.bbox.x2 - o.bbox.x2 > 20 && spans(o.bbox.x1, g.bbox.x2)) colXs = [...colXs, g.bbox.x2]
        if (colXs !== o.colXs) grids[grids.indexOf(o)] = { ...o, colXs, bbox: { ...o.bbox, x1: colXs[0], x2: colXs[colXs.length - 1] } }
      }
    }
  }
  // 안쪽 표들의 괘선이 쪽 테두리에 닿아 한 격자로 이어진 틀도 쪽 테두리다. 안쪽 열·행 선이 모두 품은 표의 선이고 품은 표 밖 넓이가 틀의 4분의 1 넘으면
  // (본문이 든 자리) 틀을 뺀다. 남기면 쪽 전체가 한 표가 되어 비교표 아래 본문까지 칸 글로 들어갔다(관보 행정예고 쪽 테두리 안 현행·개정안 표와 의견 표)
  if (ocrItems && ocrSpan >= pageHeight * 0.5) {
    for (let i = grids.length - 1; i >= 0; i--) {
      const g = grids[i]
      const area = (b: { x1: number; x2: number; y1: number; y2: number }) => (b.x2 - b.x1) * (b.y2 - b.y1)
      if (g.cells || area(g.bbox) < pageWidth * pageHeight * 0.5) continue
      const inner = grids.filter(o => o !== g && !o.cells && o.bbox.x1 >= g.bbox.x1 - 2 && o.bbox.x2 <= g.bbox.x2 + 2 && o.bbox.y1 >= g.bbox.y1 - 2 && o.bbox.y2 <= g.bbox.y2 + 2)
      if (inner.length === 0 || inner.reduce((s, o) => s + area(o.bbox), 0) > area(g.bbox) * 0.75) continue
      const own = (vs: number[], pick: (o: TableGrid) => number[]) => vs.slice(1, -1).every(v => inner.some(o => pick(o).some(w => Math.abs(w - v) <= 4)))
      if (own(g.colXs, o => o.colXs) && own(g.rowYs, o => o.rowYs)) grids.splice(i, 1)
    }
  }
  // 한 단 안에 든 1칸 틀(<보기> 상자, 쪽 폭 55% 미만)도 같다 — 틀 하나가 격자 경로를 끌면 두 단 줄을 이어 붙였다(수능 국어 6쪽)
  if (ocrItems && ocrSpan >= pageHeight * 0.5 && grids.length > 0 && grids.every(g => g.rowYs.length === 2 && g.colXs.length === 2 && !g.cells &&
      ((g.bbox.x2 - g.bbox.x1) * (g.bbox.y2 - g.bbox.y1) < pageWidth * pageHeight * 0.02 || g.bbox.x2 - g.bbox.x1 < pageWidth * 0.55))) {
    return ruledColumnBlocks(items, horizontals, verticals, pageWidth, pageHeight, pageNum, detectTables, lex)
      ?? extractPageBlocksFallback(items, pageNum, true, detectTables, lex, figures())
  }

  // 가로 괘선만 있는 표(booktabs)는 표를 먼저 세우고 나머지 글은 격자 경로의 두 단·밴드 순서를 따른다
  const ruled = detectTables && clipGrids.length === 0 ? detectRuledBandTables(horizontals, verticals, items, pageNum) : []
  // 괘선을 그림에 구운 슬라이드 표는 보이지 않는 글상자 틀이 칸이다 (text-box-table)
  if (detectTables && clipGrids.length === 0 && ruled.length === 0 && lineGrids.length === 0) pushAll(ruled, detectTextBoxTables(extracted.hiddenBoxes, items, pageNum))
  if (ruled.length > 0) {
    const imageRegions = images.filter(r => r.x2 - r.x1 >= 8 && r.y2 - r.y1 >= 8)
    return extractBlocksWithGrids(items, pageNum, pageWidth, pageHeight, grids, horizontals, verticals, imageRegions, lex, ruled, rawRules, verifiedRightArrows, !!extraLines?.unrotated)
  }

  // Repeated dense rows with explicit captions form independent table bands.
  // A broad decorative line grid can otherwise swallow the whole page.
  if (detectTables && stackedTableBands(items)) {
    return extractPageBlocksFallback(items, pageNum, true, detectTables, lex, figures())
  }

  // A small decorative box in the page margin is not a content grid. It must
  // not force a sidebar title and its prose through the table-first path.
  const sidebar = splitSidebarTitleRegion(items)
  if (sidebar && grids.every(grid => grid.rowYs.length === 2 && grid.colXs.length === 2 &&
      !items.some(item => item.x + item.w / 2 >= grid.bbox.x1 && item.x + item.w / 2 <= grid.bbox.x2 &&
        item.y + item.h / 2 >= grid.bbox.y1 && item.y + item.h / 2 <= grid.bbox.y2))) {
    return sidebar.flatMap((region, index) => extractPageBlocksFallback(region, pageNum, false, index === 2 ? false : detectTables, lex))
  }

  if (grids.length > 0) {
    // 셀 안 그림(로고·서명 등) — 8pt 미만 조각은 장식이라 제외
    const imageRegions = images.filter(r => r.x2 - r.x1 >= 8 && r.y2 - r.y1 >= 8)
    return extractBlocksWithGrids(items, pageNum, pageWidth, pageHeight, grids, horizontals, verticals, imageRegions, lex, [], rawRules, verifiedRightArrows, !!extraLines?.unrotated)
  }

  // Fallback: 기존 휴리스틱 (선이 없는 PDF). 단 안의 그림은 글이 없는 자리라 거터 판정에 점유 사각형으로 넘긴다
  return (ocrItems ? ruledColumnBlocks(items, horizontals, verticals, pageWidth, pageHeight, pageNum, detectTables, lex) : null)
    ?? extractPageBlocksFallback(items, pageNum, true, detectTables, lex, figures())
}

/**
 * OCR 쪽의 단 구분선 — 쪽 가운데(폭 40~60%)를 쪽 높이 45% 넘게 내리긋는 세로 괘선을 가로지르는 가로선이 없으면 두 단을 가르는 선이다.
 * 글이 적은 시험지 쪽(수학 "23. …" | "24. …")은 글만으로 단 틈을 못 찾아 두 단 줄을 이어 읽었다. 선 위(머리글)·두 단·선 아래(꼬리) 차례로
 * 읽는다. 선 양쪽에 글이 셋 이상씩 있을 때만
 */
function ruledColumnBlocks(items: NormItem[], horizontals: LineSegment[], verticals: LineSegment[], pageWidth: number, pageHeight: number,
  pageNum: number, detectTables: boolean, lex?: WrapLexicon): IRBlock[] | null {
  const rule = verticals.find(v => {
    const x = v.x1, top = Math.max(v.y1, v.y2), bottom = Math.min(v.y1, v.y2)
    if (x < pageWidth * 0.4 || x > pageWidth * 0.6 || top - bottom < pageHeight * 0.45) return false
    return !horizontals.some(h => Math.min(h.x1, h.x2) < x - 5 && Math.max(h.x1, h.x2) > x + 5 && h.y1 > bottom + 5 && h.y1 < top - 5)
  })
  if (!rule) return null
  const x = rule.x1, top = Math.max(rule.y1, rule.y2), bottom = Math.min(rule.y1, rule.y2)
  const mid = (it: NormItem) => it.y + it.h / 2
  const head = items.filter(it => mid(it) > top), foot = items.filter(it => mid(it) < bottom)
  const body = items.filter(it => mid(it) <= top && mid(it) >= bottom)
  const left = body.filter(it => it.x + it.w <= x + 2), right = body.filter(it => it.x >= x - 2)
  if (left.length < 3 || right.length < 3 || left.length + right.length < body.length) return null
  const read = (group: NormItem[], full: boolean) => group.length ? extractPageBlocksFallback(group, pageNum, full, detectTables, lex) : []
  return [...read(head, false), ...read(left, false), ...read(right, false), ...read(foot, false)]
}

// ─── 취소선 감지 (ODL StrikethroughProcessor 포팅) ─────
// Original work: Copyright 2025-2026 Hancom Inc. (Apache-2.0)
// https://github.com/opendataloader-project/opendataloader-pdf

/** 취소선 최대 두께 (pt) — 굵은 선은 배경 채움/테두리 */
const STRIKE_MAX_THICKNESS = 2.0
/** 취소선 두께 / 텍스트 높이 최대 비율 */
const STRIKE_MAX_THICKNESS_RATIO = 0.25
/** 선 Y와 텍스트 중심 Y의 허용 오차 (텍스트 높이 비율) */
const STRIKE_CENTER_TOLERANCE = 0.25
/** 선이 텍스트를 덮어야 하는 최소 수평 비율 */
const STRIKE_MIN_OVERLAP_RATIO = 0.8
/** 선 폭 / 매칭 텍스트 총폭 최대 비율 — 표 구분선/배경선 오탐 방지 */
const STRIKE_MAX_LINE_TO_TEXT_RATIO = 1.5

/**
 * 텍스트 중심을 가로지르는 얇은 수평선을 찾아 해당 아이템에 strike 마킹.
 * 법령 개정문(신구조문대비표)의 삭제 표시 텍스트 보존용.
 */
function markStrikethroughItems(items: NormItem[], horizontals: LineSegment[]): void {
  if (items.length === 0 || horizontals.length === 0) return
  // 선 가까운 조각만 본다(y-window): 글자 가운데가 선에 닿으려면 조각 y 는 선 아래 0.65em 안이다. 높이가 수가 아닌 조각은 늘 본다
  const heightOf = (item: NormItem) => item.h > 0 ? item.h : item.fontSize
  const near = byY(items, it => it.y, it => !Number.isFinite(heightOf(it)))
  let maxHeight = 0
  for (const item of items) { const h = heightOf(item); if (Number.isFinite(h) && h > maxHeight) maxHeight = h }

  for (const line of horizontals) {
    if (line.lineWidth > STRIKE_MAX_THICKNESS) continue
    const matches: NormItem[] = []
    for (const item of near(line.y1 - maxHeight * 0.65 - 1, line.y1 + 1)) {
      // OCR 글상자는 잉크 외곽 어림이라 그림 속 눈금선이 한가운데를 지나기 쉽다(차트 라벨 "Reading experience", ODL 107)
      if (item.fontName === "ocr") continue
      const h = item.h > 0 ? item.h : item.fontSize
      if (h <= 0 || item.w <= 0) continue
      if (line.lineWidth > h * STRIKE_MAX_THICKNESS_RATIO) continue
      // 글자 중심 근사: baseline(y) + 높이의 40% (한글 x-height 중앙)
      const centerY = item.y + h * 0.4
      if (Math.abs(line.y1 - centerY) > h * STRIKE_CENTER_TOLERANCE) continue
      const overlap = Math.min(line.x2, item.x + item.w) - Math.max(line.x1, item.x)
      if (overlap / item.w < STRIKE_MIN_OVERLAP_RATIO) continue
      matches.push(item)
    }
    if (matches.length === 0) continue
    // 선 폭이 매칭 텍스트 총폭의 1.5배 이내여야 취소선 (표 괘선 오탐 방지)
    let totalW = 0
    for (const m of matches) totalW += m.w
    if (totalW <= 0 || (line.x2 - line.x1) / totalW > STRIKE_MAX_LINE_TO_TEXT_RATIO) continue
    for (const m of matches) m.strike = true
  }
}

/**
 * strike 마킹된 연속 아이템 run을 ~~...~~ 마크다운으로 감싼다.
 * (같은 시각적 줄에서 인접한 마킹 아이템들을 하나의 run으로 묶음)
 */
function wrapStrikethroughRuns(items: NormItem[]): void {
  const struck = items.filter(i => i.strike)
  if (struck.length === 0) return

  // 줄 단위 그룹핑 (y ±3) 후 x 순 정렬
  const lines = new Map<number, NormItem[]>()
  for (const item of struck) {
    const key = Math.round(item.y / 3)
    const arr = lines.get(key) || []
    arr.push(item)
    lines.set(key, arr)
  }
  for (const arr of lines.values()) {
    arr.sort((a, b) => a.x - b.x)
    arr[0].text = "~~" + arr[0].text
    arr[arr.length - 1].text = arr[arr.length - 1].text + "~~"
  }
}

/**
 * 90° 돌려 찍은 표 — 가로로 긴 표를 세로 쪽에 반시계로 돌려 넣은 쪽(예산서 계속비 연도별 표, 기록관리 서식)은 격자의 행·열이 읽는 표의
 * 열·행이고 칸 글이 위로 진행한다. 그대로 세우면 행·열이 뒤바뀌고 사업명이 칸으로 끊겼다(khs 2014 계속비 "광양 | 복선전철"). 칸 글의
 * 80% 이상이 위로 진행하면 그 격자의 글과 괘선을 읽는 방향(x′=y, y′=쪽폭−x)으로 돌려 같은 쪽 파이프라인으로 표를 세우고, 블록 자리는 격자
 * 자리로 둔다. 아래로 진행하는 글이 섞이면 돌리지 않는다
 */
export function rotatedGridBlocks(
  grid: TableGrid, tableItems: NormItem[], horizontals: LineSegment[], verticals: LineSegment[],
  pageNum: number, pageWidth: number, pageHeight: number, lex?: WrapLexicon,
): IRBlock[] | null {
  const turned = tableItems.filter(it => it.rotated !== undefined)
  if (turned.length < tableItems.length * 0.8 || turned.some(it => it.rotatedDown)) return null
  const b = grid.bbox, pad = 3
  const inside = (l: LineSegment) => Math.min(l.x1, l.x2) >= b.x1 - pad && Math.max(l.x1, l.x2) <= b.x2 + pad &&
    Math.min(l.y1, l.y2) >= b.y1 - pad && Math.max(l.y1, l.y2) <= b.y2 + pad
  const W = pageWidth
  const items: NormItem[] = turned.map(it => ({ ...it, x: it.y, y: W - (it.x + it.w), w: it.rotated!, h: it.fontSize, rotated: undefined }))
  // 가로 괘선(y 일정)은 읽는 방향의 세로 괘선, 세로 괘선은 가로 괘선이 된다
  const vs = horizontals.filter(inside).map(l => ({ ...l, x1: l.y1, x2: l.y1, y1: W - Math.max(l.x1, l.x2), y2: W - Math.min(l.x1, l.x2) }))
  const hs = verticals.filter(inside).map(l => ({ ...l, x1: Math.min(l.y1, l.y2), x2: Math.max(l.y1, l.y2), y1: W - l.x1, y2: W - l.x1 }))
  const out = extractPageBlocksWithLines(items, pageNum, { fnArray: [], argsArray: [] }, pageHeight, pageWidth, { horizontals: hs, verticals: vs }, true, undefined, lex)
  if (!out.some(blk => blk.type === "table")) return null
  const bbox: BoundingBox = { page: pageNum, x: b.x1, y: b.y1, width: b.x2 - b.x1, height: b.y2 - b.y1 }
  return out.map(blk => ({ ...blk, bbox }))
}

/**
 * 선 기반 그리드가 감지된 경우: 테이블 영역의 텍스트는 셀에 매핑,
 * 나머지는 일반 텍스트 블록으로 처리.
 */
/**
 * 열린 표(바깥 세로 테두리 없음)의 바깥 이름표 열 — 격자는 첫·끝 세로선에서 끝나 그 바깥 이름표 열("계"·"19세 이하"…)이 표에서 빠졌다
 * (혼인 통계 연령별 표). 위·아래 가로 괘선이 둘 다 세로선 바깥까지(15pt 넘게) 뻗고 그 사이에 글이 있으면, 괘선 끝(짧은 쪽)에 가상 세로선을
 * 세우고 열을 더한다. 가로 괘선 증거가 없는 바깥 글(본문 여백 글)은 건드리지 않는다. 격자 안 글이 절반 넘게 숫자인 통계표만, 넓힐 자리에
 * 다른 격자가 없을 때만 — 서식(신청서)은 이웃 칸 격자가 붙어 괘선이 바깥까지 뻗는다
 */
export function openSideColumns(g: TableGrid, horizontals: LineSegment[], verticals: LineSegment[], items: NormItem[], grids: TableGrid[] = []): TableGrid {
  // 열 셋 이상 격자만 — 세로선 두 줄뿐인 좁은 쪽 번호 칸(개정 이력 표 "22·33·45")을 넓히면 옆 표 행을 삼켰다
  if (g.cells || g.colXs.length < 4) return g
  const { x1, x2, y1, y2 } = g.bbox
  const inside = items.filter(it => it.text.trim() && it.x >= x1 - 2 && it.x + it.w <= x2 + 2 && it.y >= y1 && it.y + it.h <= y2)
  if (!inside.length || inside.filter(it => /^[\d.,%()+\-−–△▲▽▼\s]+$/.test(it.text.trim())).length < inside.length * 0.5) return g
  const free = (a: number, b: number) => !grids.some(o => o !== g && o.bbox.x1 < b - 2 && o.bbox.x2 > a + 2 && o.bbox.y1 < y2 - 2 && o.bbox.y2 > y1 + 2)
  const reach = (y: number, side: -1 | 1): number | null => {
    const ends = horizontals.filter(h => Math.abs(h.y1 - y) <= 3).map(h => [Math.min(h.x1, h.x2), Math.max(h.x1, h.x2)])
      .filter(([a, b]) => side < 0 ? a <= x1 - 15 && b >= x1 - 3 : b >= x2 + 15 && a <= x2 + 3).map(([a, b]) => side < 0 ? a : b)
    return ends.length ? (side < 0 ? minOf(ends) : maxOf(ends)) : null
  }
  const textBetween = (a: number, b: number) => free(a, b) && items.some(it => it.text.trim() && it.x >= a - 2 && it.x + it.w <= b + 2 && it.y >= y1 && it.y + it.h <= y2)
  let colXs = g.colXs
  const lt = reach(y2, -1), lb = reach(y1, -1)
  if (lt !== null && lb !== null) {
    const left = Math.max(lt, lb)
    if (textBetween(left, x1)) { colXs = [left, ...colXs]; verticals.push({ x1: left, y1, x2: left, y2, lineWidth: 1 }) }
  }
  const rt = reach(y2, 1), rb = reach(y1, 1)
  if (rt !== null && rb !== null) {
    const right = Math.min(rt, rb)
    if (textBetween(x2, right)) { colXs = [...colXs, right]; verticals.push({ x1: right, y1, x2: right, y2, lineWidth: 1 }) }
  }
  return colXs === g.colXs ? g : { ...g, colXs, bbox: { ...g.bbox, x1: colXs[0], x2: colXs[colXs.length - 1] } }
}

/**
 * 어휘 증거용 줄 — 콘텐츠 스트림 순서(seq)대로 이어 가다 기준선이 바뀌거나 왼쪽으로 되돌아가거나 탭만큼 벌어지면 끊는다.
 * 쪽 전체를 y 로만 묶으면 같은 높이의 옆 칸 줄이 한 줄로 붙어("…공상공무 원 및 특별공로순직자의" — 왼 칸 끝 + 오른 칸 머리)
 * 가짜 띄움 증거가 생긴다. 한컴은 칸마다·줄마다 글을 차례로 내므로 스트림 순서가 칸 줄을 지킨다. seq 없는 아이템(OCR)은 y 묶음
 */
function streamLines(items: NormItem[]): NormItem[][] {
  if (items.some(i => i.seq === undefined)) return groupByY([...items].sort((a, b) => b.y - a.y || a.x - b.x))
  const lines: NormItem[][] = []
  let cur: NormItem[] = []
  for (const it of [...items].sort((a, b) => a.seq! - b.seq!)) {
    const last = cur[cur.length - 1]
    if (last && (Math.abs(it.y - last.y) > 3 || it.x < last.x - 1 || it.x - (last.x + last.w) > Math.max(2 * it.fontSize, 30))) {
      lines.push(cur)
      cur = []
    }
    cur.push(it)
  }
  if (cur.length) lines.push(cur)
  return lines
}

/** 그림 클립(네 변이 한 그림 영역과 IMAGE_CLIP_TOL 안)끼리만 맞댄 묶음을 통째로 뺀다 — 변을 맞댄 클립 묶음에 그림 아닌 클립이
 *  하나라도 있거나 그림 클립이 가로로도 맞대 있으면 묶음 전체를 남긴다 */
function withoutImageOnlyClips(clips: ClipRect[], images: ImageRegion[]): ClipRect[] {
  const near = (a: number, b: number) => Math.abs(a - b) <= IMAGE_CLIP_TOL
  const isImage = clips.map(c => images.some(r => near(r.x1, c.x1) && near(r.x2, c.x2) && near(r.y1, c.y1) && near(r.y2, c.y2)))
  if (!isImage.some(Boolean)) return clips
  const touches = (a: ClipRect, b: ClipRect) => {
    const ox = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1), oy = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1)
    return (oy > 0 && (near(a.x2, b.x1) || near(b.x2, a.x1))) || (ox > 0 && (near(a.y2, b.y1) || near(b.y2, a.y1)))
  }
  // 변을 맞댄 클립 묶음(연결 요소)마다 — 모두 그림 클립인 묶음만 뺀다
  const group = clips.map((_, i) => i)
  const find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i])))
  for (let i = 0; i < clips.length; i++) for (let j = i + 1; j < clips.length; j++) if (touches(clips[i], clips[j])) group[find(i)] = find(j)
  const keep = new Set<number>()
  clips.forEach((_, i) => { if (!isImage[i]) keep.add(find(i)) })
  // 띠를 세로로 쌓은 묶음(좌우 변이 모두 같은 그림 클립, 서로 다른 띠 셋 이상)만 뺀다 — 그림 클립끼리 가로로 맞댄 상자(보도자료 머리 상자·개념도)는
  // 빼면 그 안 글이 남은 클립 격자로 깨진 표가 됐다. 띠 둘(보도자료 배포 시각 그림 칸)은 상자가 아니다
  const members = new Map<number, number[]>()
  clips.forEach((_, i) => members.set(find(i), [...(members.get(find(i)) ?? []), i]))
  for (const [root, idx] of members) {
    if (keep.has(root)) continue
    const a = clips[idx[0]]
    const bands = new Set(idx.map(i => Math.round(clips[i].y1)))
    if (bands.size < 3 || !idx.every(i => near(clips[i].x1, a.x1) && near(clips[i].x2, a.x2))) keep.add(root)
  }
  return clips.filter((_, i) => keep.has(find(i)))
}
