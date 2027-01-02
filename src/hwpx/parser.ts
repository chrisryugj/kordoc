/**
 * HWPX 파서 — manifest 멀티섹션, colSpan/rowSpan, 중첩테이블
 *
 * 같은 저자의 lexdiff 에서 옮긴 코드 + 손상 ZIP 복구
 *
 * 엔트리(parseHwpxDocument)와 재수출만 남김 — 구현은 목적별 모듈로 분리:
 *   parser-shared.ts  — 공유 상수(ZIP 한도)·타입(SectionShared/WalkCtx)·XML 유틸
 *   styles.ts         — head.xml 스타일/번호매기기 파싱 + 스타일 기반 헤딩 감지
 *   para-heading.ts   — 항목부호 자동번호 포맷 해석
 *   section-walker.ts — 섹션 XML 워커 (상호재귀 클러스터)
 *   table-build.ts    — TableState → IRTable 구성
 *   images.ts         — 이미지 ref → ZIP 바이너리 해제
 *   metadata.ts       — Dublin Core 메타데이터
 *   zip-sections.ts   — 손상 ZIP 복구 + Manifest 섹션 경로 해석
 */

import JSZip from "jszip"
import { blocksToMarkdown, showEmptyColumnTables, tableBudgetWarning } from "../table/builder.js"
import { liftCellPages, stampCellParaPages, unframeLayoutTables } from "../table/layout-frames.js"
import { tableCacheWarning, tablePageWarning, tableUnsizedWarning, clearRowPages } from "../hwp-table-page.js"
import { MAX_AUTO_REFLOW, reflowPageWarning, reflowStopWarning, reflowFailWarning, reflowBudgetWarning } from "../reflow-notices.js"
import { renderedSectionPages } from "./page-reflow-fallback.js"
import { MAX_PROBE_MS, sectionProbeSize, type PageProbe, type ProbeSize } from "../render/page-probe.js"
import { splitRowPagedTables } from "../hwp-table-page.js"
import type { DocumentMetadata, InternalParseResult, IRBlock, OutlineItem, ParseOptions, ParseWarning } from "../types.js"
import { KordocError, precheckZipSize } from "../utils.js"
// 테스트 호환성 re-export
export { precheckZipSize } from "../utils.js"
import { parsePageRange } from "../page-range.js"
import { isComFallbackAvailable, isEncryptedHwpx, extractTextViaCom, comResultToParseResult } from "./com-fallback.js"
import { decryptHwpxInPlace, lockedHwpxError } from "./crypto.js"
import { applyPageText, createSectionShared, dropFrameCopies, MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES, readZipEntry, ZipBombError, type BinaryBudget } from "./parser-shared.js"
import { extractHwpxStyles, detectHwpxHeadings } from "./styles.js"
import { parseSectionDocument } from "./section-walker.js"
import { readSectionSource, sectionSourceDocument, type SectionSource } from "./section-source.js"
import { blankSection } from "./page-dom.js"
import { hwpxSectionTrail } from "../page-trail-break.js"
import { extractImagesFromZip } from "./images.js"
import { extractHwpxMetadata } from "./metadata.js"
import { extractFromBrokenZip, resolveSectionPaths, readKordocLayout } from "./zip-sections.js"
import { locateMemoBlocks } from "../memo-notes.js"
import { reportInvisible } from "../invisible-text.js"
import { hiddenComments, type HiddenCommentOptions } from "../shared/hidden-comments.js"
import { HwpxChartRenderSource } from "./chart-render-source.js"
import { CHART_ELEMENT, hwpxMayHoldCharts, loadHwpxChartParts } from "./chart-parts.js"

export { extractHwpxMetadataOnly } from "./metadata.js"

/** Section fallback must replace provisional layout pages throughout the block tree. */
function assignSectionPage(block: IRBlock, sectionNum: number | undefined): void {
  const pending = [block]
  while (pending.length > 0) {
    const current = pending.pop()!
    current.pageNumber = sectionNum
    for (const child of current.children ?? []) pending.push(child)
    for (const caption of current.table?.captionBlocks ?? []) pending.push(caption)
    for (const row of current.table?.cells ?? []) {
      for (const cell of row) {
        for (const child of cell.blocks ?? []) pending.push(child)
      }
    }
  }
}

// stripDtd는 utils.js에서 import

/** 이 ZIP 바이트의 엔트리 글을 이미 갖고 있다(엔트리 이름 → UTF-8 로 읽은 글). 가리기가 방금 써서 바로 다시 읽는 결과 파일의
 *  구역을 다시 풀고 읽지 않게 한다(33MB 구역이면 0.07초와 100MB). 글은 그 엔트리를 UTF-8 로 읽은 것과 같아야 한다 */
const knownEntryTexts = new WeakMap<ArrayBuffer, ReadonlyMap<string, string>>()
export function withKnownEntryTexts(buffer: ArrayBuffer, texts: ReadonlyMap<string, string>): ArrayBuffer {
  knownEntryTexts.set(buffer, texts)
  return buffer
}

/** chartScan: chartImages 차트 준비를 미리 거르지 않는다(차트 요소를 본 뒤 다시 읽을 때).
 *  probe: reflowPages 로 렌더러가 그린 쪽(조판 캐시로 못 센 구역이 있어 다시 읽을 때).
 *  auto: 공개 parse 에 reflowPages 를 주지 않은 기본 경로(큰 문서는 다시 짜지 않는다, MAX_AUTO_REFLOW)
 *  textOnly: 블록 글만 쓰는 읽기(미리보기 글). 쪽을 세지 않고 마크다운을 만들지 않는다. 블록 글은 같다 */
export async function parseHwpxDocument(buffer: ArrayBuffer, options?: ParseOptions & HiddenCommentOptions, chartScan = false, probe?: PageProbe | null, auto = false, textOnly = false): Promise<InternalParseResult> {
  const known = knownEntryTexts.get(buffer)
  // Best-effort 사전 검증 — CD 선언 크기 기반 (위조 가능, 실제 방어는 per-file 누적 체크)
  precheckZipSize(buffer, MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES)

  let zip: JSZip

  try {
    zip = await JSZip.loadAsync(buffer)
  } catch {
    return extractFromBrokenZip(buffer, options)
  }

  // loadAsync 후 실제 엔트리 수 검증 — CD 위조와 무관한 진짜 방어선
  const actualEntryCount = Object.keys(zip.files).length
  if (actualEntryCount > MAX_ZIP_ENTRIES) {
    throw new KordocError("ZIP 엔트리 수 초과 (ZIP bomb 의심)")
  }

  // ── 암호 감지: manifest.xml에 encryption-data가 있으면 비밀번호 복호 → COM fallback ──
  const manifestFile = zip.file("META-INF/manifest.xml")
  if (manifestFile) {
    const manifestXml = await readZipEntry(manifestFile, "text")
    if (isEncryptedHwpx(manifestXml)) {
      // 비밀번호가 주어졌으면 제자리 복호 — 이후 경로는 평문 문서와 완전히 같다
      if (options?.password) {
        await decryptHwpxInPlace(zip, manifestXml, options.password)
      } else {
        // 파일 경로가 options에 있으면 COM fallback 시도
        // (DRM 문서용 — 열기 암호 문서는 COM 도 암호 없이 못 여니 실패하면 아래 암호 안내로 끝낸다, #93)
        if (isComFallbackAvailable(options) && options?.filePath) {
          try {
            const { pages, pageCount, warnings } = await extractTextViaCom(options.filePath)
            if (pages.some(p => p && p.trim().length > 0)) {
              return comResultToParseResult(pages, pageCount, warnings)
            }
          } catch { /* COM 실패 — 암호 안내로 */ }
        }
        // 메시지에 "DRM"을 넣지 않는다 — classifyError가 DRM_PROTECTED(비밀번호로 못 여는
        // 문서보안)로 분류해, 정작 암호만 주면 열리는 문서를 호출자가 포기하게 만든다.
        throw await lockedHwpxError(zip)
      }
    }
  }

  // ZIP 전체 파일 누적 압축해제 크기 추적 (비섹션 파일 포함)
  const decompressed: BinaryBudget = { total: 0 }

  // 메타데이터 추출 (best-effort)
  const metadata: DocumentMetadata = {}
  await extractHwpxMetadata(zip, metadata, decompressed)

  // 스타일 정보 추출 (best-effort)
  const styleMap = await extractHwpxStyles(zip, decompressed)
  const warnings: ParseWarning[] = []

  const sectionPaths = await resolveSectionPaths(zip)
  if (sectionPaths.length === 0) throw new KordocError("HWPX에서 섹션 파일을 찾을 수 없습니다")
  // 한컴은 header 의 구역 수만큼만 연다(render/svg-render.ts 와 같다. rhwp hwpx-02 한컴 PDF 5쪽: secCnt 1 에 구역 파일 둘, 둘째 구역 글이 PDF 에 없다).
  // 뒤 구역은 글만 내고 쪽은 주지 않는다
  const openCount = Math.min(styleMap.sectionCount ?? Infinity, sectionPaths.length)
  if (openCount < sectionPaths.length) warnings.push({ message: `문서 머리에 적힌 구역 수는 ${openCount}, 구역 파일은 ${sectionPaths.length}개: 한글은 ${openCount + 1}번째 구역부터 열지 않습니다(글은 쪽 번호 없이 결과에 넣었습니다)`, code: "INVISIBLE_TEXT" })

  // (#66) 실제 페이지 경계: 조판 캐시(linesegarray)가 있으면 pages 필터를 실제 페이지로
  // 적용해야 하므로 섹션을 미리 스킵할 수 없다 — 전 섹션 파싱 후 모드 확정, 블록 단위 필터.
  let allBlocks: IRBlock[] = []
  const shared = createSectionShared()
  // 자사 생성 파일 왕복 채널 게이트 — 인라인 강조 span·인용 복원은 default 레이아웃 한정
  shared.kordocLayout = await readKordocLayout(zip)
  shared.keepTrailingEmptyCols = options?.keepTrailingEmptyCols
  shared.keepEmptyParagraphs = options?.keepEmptyParagraphs
  shared.includeFieldPlaceholders = options?.includeFieldPlaceholders
  shared.imageAlt = options?.imageAlt
  shared.skipPages = textOnly
  const hiddenSink = options?.[hiddenComments]
  if (hiddenSink) shared.hiddenComments = new Map()
  const wantCharts = options?.chartImages === true && options.images !== false
  const chartTables = options?.charts === true && options.layoutTables !== "keep"
  if (wantCharts || chartTables) decompressed.oleBytes = new Map()
  // 차트가 있을 수 없는 문서(차트 파트·차트를 담은 OLE·바탕쪽 차트가 없다)는 차트 준비 없이 기본 경로대로 읽는다
  const renderCharts = wantCharts && (chartScan || await hwpxMayHoldCharts(zip, decompressed))
  let sawChartElement = false
  const chartParts = renderCharts || chartTables
    ? await loadHwpxChartParts(zip, renderCharts, chartTables ? { warnings, budget: shared.tableBudget } : undefined, decompressed)
    : undefined
  if (chartParts) shared.chartCases = true
  if (chartTables) shared.chartParts = chartParts
  // 섹션 근사 폴백 시 블록 pageNumber를 섹션 번호로 되돌리기 위한 구간 기록
  const sectionRanges: Array<{ sectionNum: number; start: number; end: number; faint: number }> = []
  const chartSource = renderCharts && chartParts ? new HwpxChartRenderSource(zip, chartParts) : undefined
  let parsedSections = 0
  /** 구역마다 렌더러가 찍지 않는 문서 끝 빈 구역 후보면 그 구역이 더한 쪽 수, 아니면 -1 */
  const blankPages: number[] = []
  /** 구역마다 마지막 구역이면 세지 않을 끝 쪽 나누기 빈 문단 쪽 수(page-trail-break.ts) */
  const trailPages: number[] = []
  /** 기본 경로(auto)의 다시 짜기 크기 상한에 쓸 구역 크기(ZIP 항목 이름별): 렌더러가 같은 구역을 DOM 으로 짓기 전에 상한을 본다.
   *  2만 행 표 구역(XML 69MB)은 크기를 세려고 구역 글과 DOM 을 한 번 더 들어 살아 있는 힙이 574MB 였다(다시 짜기를 끈 parse 는 238MB) */
  const probeSizes = auto && options?.reflowPages && !probe ? new Map<string, ProbeSize>() : undefined
  /** 구역 하나를 읽어 블록을 더한다. 따로 둔 함수라 구역 원문과 DOM 이 이 구역을 다 읽으면 놓인다: 구역 고리 안에 두면 await 로 멈춘
   *  parseHwpxDocument 가 마지막 구역의 원문과 DOM 을 끝까지(다시 짜 그리기와 그림 읽기 동안) 쥐고 있었다 */
  const readSection = async (si: number, file: JSZip.JSZipObject): Promise<void> => {
    const knownXml = known?.get(sectionPaths[si])
    const scanCharts = wantCharts && !renderCharts && !sawChartElement
    const src: SectionSource = knownXml !== undefined
      ? { xml: knownXml, chars: knownXml.length, hasDeleteBegins: knownXml.includes("deleteBegin") }
      : await readSectionSource(file, decompressed.total, scanCharts)
    decompressed.total += src.chars * 2
    if (decompressed.total > MAX_DECOMPRESS_SIZE) throw new ZipBombError("ZIP 압축 해제 크기 초과 (ZIP bomb 의심)")
    if (scanCharts) sawChartElement = CHART_ELEMENT.test(src.xml!)
    const start = allBlocks.length
    const document = sectionSourceDocument(src, warnings)
    if (probeSizes && document.documentElement) probeSizes.set(file.name, sectionProbeSize(document.documentElement as unknown as Element))
    // reflowPages 두 번째 읽기: 조판 캐시로 못 센 구역은 렌더러가 그린 쪽으로(page-reflow-fallback.ts)
    if (probe) shared.reflowPages = root => renderedSectionPages(root, probe.get(sectionPaths[si]))
    if (chartParts) await chartParts.readDocument(document)
    const baseBefore = shared.pageState.base, stateBefore = { ...shared.pageState }
    const section = parseSectionDocument(document, src.hasDeleteBegins, styleMap, warnings, si + 1, shared,
      chartSource ? (doc, ctx) => chartSource.inspectSection(file.name, doc, ctx) : undefined)
    if (si >= openCount) {
      shared.pageState = stateBefore
      clearRowPages(section)
      for (const b of section) assignSectionPage(b, undefined)
    }
    // 펼침 인자는 블록 약 12만 개부터 호출 스택을 넘어 구역이 통째로 빠진다.
    for (const b of section) allBlocks.push(b)
    sectionRanges.push({ sectionNum: si + 1, start, end: allBlocks.length, faint: shared.invisible.log.hits.length })
    blankPages[si] = si > 0 && section.length === 0 && blankSection(document.documentElement as unknown as Element) ? shared.pageState.base - baseBefore : -1
    trailPages[si] = hwpxSectionTrail.get(document.documentElement as unknown as Element) ?? 0
    parsedSections++
    options?.onProgress?.(parsedSections, sectionPaths.length)
  }
  for (let si = 0; si < sectionPaths.length; si++) {
    const file = zip.file(sectionPaths[si])
    if (!file) { chartSource?.skip(sectionPaths[si]); continue }
    try {
      await readSection(si, file)
    } catch (secErr) {
      // bomb 가드만 전체 실패로 승격 — 한 섹션의 XML fatalError(KordocError)는
      // PARTIAL_PARSE로 강등해 나머지 섹션 파싱을 계속한다
      if (secErr instanceof ZipBombError) throw secErr
      chartSource?.skip(sectionPaths[si])
      warnings.push({ page: si + 1, message: `섹션 ${si + 1} 파싱 실패: ${secErr instanceof Error ? secErr.message : "알 수 없는 오류"}`, code: "PARTIAL_PARSE" })
    }
  }
  // 차트 파트가 빠진 차트 요소가 있었다(손상 문서): 차트 준비를 켜고 다시 읽어 생략 경고를 낸다
  if (sawChartElement) return parseHwpxDocument(buffer, options, true, probe, auto)
  // reflowPages: 조판 캐시로 못 센 구역이 있으면 문서를 렌더러로 다시 짜 그린 쪽을 모아 한 번 더 읽는다(공개 parse·parseHwpx 는 기본 켬).
  // 쪽·시간 상한(auto 는 문서 크기 상한도)에 닿거나 그리지 못하면 섹션 근사 그대로 두고 경고로 남긴다. 표 칸 예산을 넘은 문서는 렌더러도 그만큼 무거워 다시 짜지 않는다
  if (options?.reflowPages && !probe && !shared.pageState.allUsable && parsedSections > 0 && shared.tableBudget.refused) warnings.push(reflowBudgetWarning())
  else if (options?.reflowPages && !probe && !shared.pageState.allUsable && parsedSections > 0) {
    const { probeRenderedPages } = await import("../render/document.js")
    const rendered = await probeRenderedPages(buffer, "hwpx", options?.password, false, performance.now() + MAX_PROBE_MS, auto ? MAX_AUTO_REFLOW : undefined, probeSizes)
    if (rendered?.stopped) warnings.push(reflowStopWarning(rendered.stopped))
    else if (rendered) return parseHwpxDocument(buffer, options, chartScan, rendered, auto)
    else warnings.push(reflowFailWarning())
  }
  // 칸 예산으로 표 대신 칸 글을 문단으로 낸 표가 있으면 경고 하나
  const budgetWarning = tableBudgetWarning(shared.tableBudget)
  if (budgetWarning) warnings.push(budgetWarning)

  // 페이지 모드 확정 — 전 섹션의 조판 캐시가 신뢰 가능할 때만 실제 페이지(layout)
  const layoutPages = shared.pageState.allUsable && parsedSections > 0
  if (layoutPages && shared.pageState.uncertainFrom != null) warnings.push(tablePageWarning(shared.pageState.uncertainFrom))
  if (layoutPages && shared.pageState.cacheGapFrom != null) warnings.push(tableCacheWarning(shared.pageState.cacheGapFrom))
  if (layoutPages && shared.pageState.unsizedFrom != null) warnings.push(tableUnsizedWarning(shared.pageState.unsizedFrom))
  const reflowFrom = layoutPages ? shared.pageState.reflowFrom : undefined
  if (reflowFrom != null) warnings.push(reflowPageWarning(reflowFrom))
  metadata.pageMode = reflowFrom != null ? "reflow" : layoutPages ? "layout" : "section"
  // 다시 그린 쪽으로 읽었는데도 섹션 근사면(그린 쪽을 문단에 맞추지 못함) 경로를 경고로 남긴다
  if (probe && !layoutPages) warnings.push(reflowFailWarning())
  // 문서 끝의 빈 구역(글·개체·바탕쪽 없음)은 쪽으로 세지 않는다 — 렌더러도 찍지 않는다(licbyl2 과세자료 제출 서식 HWPX 한컴 PDF 1쪽:
  // 서식 구역 뒤 빈 구역이 조판 캐시로 한 쪽이라 2쪽이었다)
  let tailBlank = 0
  let lastSec = openCount - 1
  for (; lastSec > 0 && (blankPages[lastSec] ?? -1) >= 0; lastSec--) tailBlank += blankPages[lastSec]
  // 내용 있는 마지막 구역 끝의 쪽 나누기 빈 문단 쪽도 렌더처럼 세지 않는다(앞 쪽 내용이 본문 위 40% 를 넘을 때, page-trail-break.ts)
  tailBlank += trailPages[lastSec] ?? 0
  metadata.pageCount = layoutPages ? Math.max(shared.pageState.base - tailBlank, 1) : sectionPaths.length
  if (!layoutPages) {
    // 섹션 근사 — 종전(v4.7.2까지) 의미 그대로 pageNumber = 섹션 번호
    clearRowPages(allBlocks)
    let h = 0
    for (const r of sectionRanges) {
      for (let b = r.start; b < r.end; b++) assignSectionPage(allBlocks[b], r.sectionNum)
      for (const hits = shared.invisible.log.hits; h < r.faint; h++) if (hits[h].page !== undefined) hits[h].page = r.sectionNum
    }
  }

  allBlocks = dropFrameCopies(allBlocks, shared.frames)

  // 페이지 범위 필터 — layout: 실제 페이지, section: 섹션 번호 (종전 섹션 스킵과 동일 결과)
  const pageFilter = options?.pages ? parsePageRange(options.pages, metadata.pageCount) : undefined
  if (pageFilter) {
    // 쪽을 넘는 표는 행이 놓인 쪽마다 갈라 그 쪽 행만 남긴다(#369)
    allBlocks = (layoutPages ? splitRowPagedTables(allBlocks) : allBlocks).filter(b => b.pageNumber != null && pageFilter.has(b.pageNumber))
    if (!layoutPages) {
      warnings.push({ code: "PAGE_BOUNDARY_APPROXIMATE", message: "조판 캐시가 없어 pages 필터를 섹션 단위 근사로 적용했습니다" })
    }
  }
  const blocks = allBlocks

  // 머리말/꼬리말 — 문서당 1회, 본문 앞/뒤에 자연스럽게 배치
  applyPageText(blocks, shared)

  // 이미지 블록에서 ZIP 바이너리 추출 — 전체 파싱 시 본문 미참조 BinData(꼬리말 그림·imgBrush 배경)도 스윕
  const images = await extractImagesFromZip(zip, blocks, decompressed, warnings, !options?.pages, shared.track.deletedImageRefs)

  // 보이지 않는 틀 표 풀기 (v4.17.0) — 헤딩 감지 전에: 틀에서 나온 문단도 제목 후보
  // 표로 남는 칸도 칸 안 블록에 놓인 쪽을 단다(칸 문단이 여러 쪽에 놓인 칸)
  stampCellParaPages(blocks)
  const shown = options?.layoutTables === "keep" ? blocks : unframeLayoutTables(blocks, !!options?.keepTrailingEmptyCols)
  if (options?.layoutTables !== "keep") liftCellPages(shown)

  if (options?.keepTrailingEmptyCols) showEmptyColumnTables(shown)

  // 스타일 기반 헤딩 감지
  detectHwpxHeadings(shown, styleMap, shared.tocTexts)

  // outline 구축
  const outline: OutlineItem[] = shown
    .filter(b => b.type === "heading" && b.level && b.text)
    .map(b => ({ level: b.level!, text: b.text!, pageNumber: b.pageNumber }))

  const markdown = textOnly ? "" : blocksToMarkdown(shown, { tableFormat: options?.tableFormat })
  const memos = shared.memos.list.length ? locateMemoBlocks(shown, shared.memos.list, warnings) : undefined
  if (hiddenSink) hiddenSink.texts = [...shared.hiddenComments!.values()].filter(Boolean)
  reportInvisible(shared.invisible.log, shown, warnings, { pages: pageFilter })
  const charts = await chartSource?.prepare({ pageMode: metadata.pageMode, pageCount: metadata.pageCount }, options?.pages, warnings)
  return { markdown, blocks: shown, metadata, outline: outline.length > 0 ? outline : undefined, warnings: warnings.length > 0 ? warnings : undefined, images: images.length > 0 ? images : undefined, memos, ...(charts && chartSource ? {
    nativeChartImages: charts.charts, chartRenderBuffer: charts.legacy,
    chartRenderProxyPrefix: charts.proxyPrefix, chartAnchorPages: charts.anchors,
    readChartOle: (section, paragraph, _control, _warnings, cell) => chartSource.readOle(section, paragraph, cell),
  } : wantCharts ? { chartRenderBuffer: null } : {}) }
}

