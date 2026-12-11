/**
 * HWPX 파서 — manifest 멀티섹션, colSpan/rowSpan, 중첩테이블
 *
 * lexdiff 기반 + edu-facility-ai 손상ZIP 복구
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
import { blocksToMarkdown, tableBudgetWarning, type TableCellBudget } from "../table/builder.js"
import { unframeLayoutTables } from "../table/layout-frames.js"
import type { DocumentMetadata, InternalParseResult, IRBlock, OutlineItem, ParseOptions, ParseWarning } from "../types.js"
import { KordocError, precheckZipSize } from "../utils.js"
// 테스트 호환성 re-export
export { precheckZipSize } from "../utils.js"
import { parsePageRange } from "../page-range.js"
import { isComFallbackAvailable, isEncryptedHwpx, extractTextViaCom, comResultToParseResult } from "./com-fallback.js"
import { decryptHwpxInPlace, lockedHwpxError } from "./crypto.js"
import { applyPageText, createSectionShared, MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES, readZipEntry, ZipBombError } from "./parser-shared.js"
import { extractHwpxStyles, detectHwpxHeadings } from "./styles.js"
import { parseSectionXml } from "./section-walker.js"
import { extractImagesFromZip } from "./images.js"
import { extractHwpxMetadata } from "./metadata.js"
import { extractFromBrokenZip, resolveSectionPaths, readKordocLayout } from "./zip-sections.js"
import { locateMemoBlocks } from "../memo-notes.js"
import { parseChartXml } from "../shared/chart-xml.js"
import { budgetedChartBlocks } from "../shared/chart-budget.js"
import { oleObjectBlocks } from "../hwp5/ole-chart.js"

export { extractHwpxMetadataOnly } from "./metadata.js"

/** Section fallback must replace provisional layout pages throughout the block tree. */
function assignSectionPage(block: IRBlock, sectionNum: number): void {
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

/** BinData/*.ole(4바이트 길이 머리 + 복합 문서) → 차트·엑셀 개체 표 블록. 본문 hp:ole binaryItemIDRef(확장자 뺀 이름)가 가리킨다 */
async function loadHwpxOles(zip: JSZip, warnings: ParseWarning[], budget: TableCellBudget): Promise<Map<string, IRBlock[]>> {
  const out = new Map<string, IRBlock[]>()
  for (const name of Object.keys(zip.files).filter(n => /^BinData\/[^/]+\.ole$/i.test(n))) {
    try {
      const blocks = oleObjectBlocks(Buffer.from(await readZipEntry(zip.file(name)!, "uint8array")), warnings, budget)
      if (blocks.length) out.set(name.slice(8).replace(/\.ole$/i, ""), blocks)
    } catch {
      // 깨진 개체는 건너뛴다
    }
  }
  return out
}

/** Chart/chartN.xml(OOXML chartSpace) → 표 블록. 본문 hp:chart chartIDRef 가 이 경로를 가리킨다 */
async function loadHwpxCharts(zip: JSZip, warnings: ParseWarning[], budget: TableCellBudget): Promise<Map<string, IRBlock[]>> {
  const out = new Map<string, IRBlock[]>()
  for (const name of Object.keys(zip.files).filter(n => /^Chart\/chart\d*\.xml$/i.test(n))) {
    try {
      const chart = parseChartXml(await readZipEntry(zip.file(name)!, "text"), warnings)
      if (chart) out.set(name, budgetedChartBlocks(chart, budget))
    } catch {
      // 깨진 차트 파트는 건너뛴다 — 본문 파싱을 막지 않는다
    }
  }
  return out
}

export async function parseHwpxDocument(buffer: ArrayBuffer, options?: ParseOptions): Promise<InternalParseResult> {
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
  const decompressed = { total: 0 }

  // 메타데이터 추출 (best-effort)
  const metadata: DocumentMetadata = {}
  await extractHwpxMetadata(zip, metadata, decompressed)

  // 스타일 정보 추출 (best-effort)
  const styleMap = await extractHwpxStyles(zip, decompressed)
  const warnings: ParseWarning[] = []

  const sectionPaths = await resolveSectionPaths(zip)
  if (sectionPaths.length === 0) throw new KordocError("HWPX에서 섹션 파일을 찾을 수 없습니다")

  // (#66) 실제 페이지 경계: 조판 캐시(linesegarray)가 있으면 pages 필터를 실제 페이지로
  // 적용해야 하므로 섹션을 미리 스킵할 수 없다 — 전 섹션 파싱 후 모드 확정, 블록 단위 필터.
  let allBlocks: IRBlock[] = []
  const shared = createSectionShared()
  // 자사 생성 파일 왕복 채널 게이트 — 인라인 강조 span·인용 복원은 default 레이아웃 한정
  shared.kordocLayout = await readKordocLayout(zip)
  shared.keepTrailingEmptyCols = options?.keepTrailingEmptyCols
  shared.keepEmptyParagraphs = options?.keepEmptyParagraphs
  shared.includeFieldPlaceholders = options?.includeFieldPlaceholders
  // charts 옵션을 켰을 때만(차트·엑셀 개체). 원본 표 구조 모드(layoutTables "keep", 패치·세션·양식)는 내지 않는다 — 표 서수가 hp:tbl 과 어긋난다
  if (options?.charts && options.layoutTables !== "keep") {
    // 차트 표도 본문 표와 같은 문서 표 칸 예산에 든다
    shared.charts = await loadHwpxCharts(zip, warnings, shared.tableBudget)
    shared.oles = await loadHwpxOles(zip, warnings, shared.tableBudget)
  }
  // 섹션 근사 폴백 시 블록 pageNumber를 섹션 번호로 되돌리기 위한 구간 기록
  const sectionRanges: Array<{ sectionNum: number; start: number; end: number }> = []
  let parsedSections = 0
  for (let si = 0; si < sectionPaths.length; si++) {
    const file = zip.file(sectionPaths[si])
    if (!file) continue
    try {
      const xml = await readZipEntry(file, "text", decompressed.total)
      decompressed.total += xml.length * 2
      if (decompressed.total > MAX_DECOMPRESS_SIZE) throw new ZipBombError("ZIP 압축 해제 크기 초과 (ZIP bomb 의심)")
      const start = allBlocks.length
      // 펼침 인자(push(...))는 블록 약 12만 개부터 호출 스택을 넘어 구역이 통째로 빠진다. 하나씩 넣는다
      for (const b of parseSectionXml(xml, styleMap, warnings, si + 1, shared)) allBlocks.push(b)
      sectionRanges.push({ sectionNum: si + 1, start, end: allBlocks.length })
      parsedSections++
      options?.onProgress?.(parsedSections, sectionPaths.length)
    } catch (secErr) {
      // bomb 가드만 전체 실패로 승격 — 한 섹션의 XML fatalError(KordocError)는
      // PARTIAL_PARSE로 강등해 나머지 섹션 파싱을 계속한다
      if (secErr instanceof ZipBombError) throw secErr
      warnings.push({ page: si + 1, message: `섹션 ${si + 1} 파싱 실패: ${secErr instanceof Error ? secErr.message : "알 수 없는 오류"}`, code: "PARTIAL_PARSE" })
    }
  }
  // 칸 예산으로 표 대신 칸 글을 문단으로 낸 표가 있으면 경고 하나
  const budgetWarning = tableBudgetWarning(shared.tableBudget)
  if (budgetWarning) warnings.push(budgetWarning)

  // 페이지 모드 확정 — 전 섹션의 조판 캐시가 신뢰 가능할 때만 실제 페이지(layout)
  const layoutPages = shared.pageState.allUsable && parsedSections > 0
  metadata.pageMode = layoutPages ? "layout" : "section"
  metadata.pageCount = layoutPages ? Math.max(shared.pageState.base, 1) : sectionPaths.length
  if (!layoutPages) {
    // 섹션 근사 — 종전(v4.7.2까지) 의미 그대로 pageNumber = 섹션 번호
    for (const r of sectionRanges) {
      for (let b = r.start; b < r.end; b++) assignSectionPage(allBlocks[b], r.sectionNum)
    }
  }

  // 페이지 범위 필터 — layout: 실제 페이지, section: 섹션 번호 (종전 섹션 스킵과 동일 결과)
  if (options?.pages) {
    const pageFilter = parsePageRange(options.pages, metadata.pageCount)
    allBlocks = allBlocks.filter(b => b.pageNumber != null && pageFilter.has(b.pageNumber))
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
  const shown = options?.layoutTables === "keep" ? blocks : unframeLayoutTables(blocks, !!options?.keepTrailingEmptyCols)

  // 스타일 기반 헤딩 감지
  detectHwpxHeadings(shown, styleMap, shared.tocTexts)

  // outline 구축
  const outline: OutlineItem[] = shown
    .filter(b => b.type === "heading" && b.level && b.text)
    .map(b => ({ level: b.level!, text: b.text!, pageNumber: b.pageNumber }))

  const markdown = blocksToMarkdown(shown, { tableFormat: options?.tableFormat })
  const memos = shared.memos.list.length ? locateMemoBlocks(shown, shared.memos.list, warnings) : undefined
  return { markdown, blocks: shown, metadata, outline: outline.length > 0 ? outline : undefined, warnings: warnings.length > 0 ? warnings : undefined, images: images.length > 0 ? images : undefined, memos }
}

