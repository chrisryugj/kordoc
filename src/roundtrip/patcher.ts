/**
 * HWPX 서식 보존 무손실 라운드트립 패치 — v3.0 킬러기능.
 *
 * parse()로 얻은 마크다운을 편집한 뒤 patchHwpx()에 넘기면, 원본 HWPX의
 * ZIP/XML 구조를 그대로 두고 변경된 문단/셀의 텍스트만 in-place 치환한다.
 * 스타일·이미지·표 구조·설정은 1바이트도 건드리지 않는다 (section XML 외
 * ZIP 엔트리는 원본 바이트 그대로, 변경 문단도 run 구조·charPr 보존).
 *
 * 지원: 문단/헤딩 텍스트 수정, 표 셀 텍스트 수정 (GFM·HTML·1x1·1열 표),
 * 문단 → GFM 표 인플레이스 변환 (v3.5 — table-insert.ts),
 * GFM/HTML 표 행 추가/삭제 (v3.7 — table-rows.ts, 병합 교차·개체 포함 행은 skip),
 * 문단 추가/삭제 (structure-edit.ts — 추가 문단은 같은 항목 부호 원본 문단의 서식 복제).
 * 미지원(graceful skip): 블록 순서 변경, 표 열/병합 변경,
 * 캡션·각주·머리말/꼬리말·이미지 변경. skipped[]에 사유와 함께 보고된다.
 */

import JSZip from "jszip"
import { parseHwpxDocument } from "../hwpx/parser.js"
import { blocksToMarkdown, isEmptyColumnTable } from "../table/builder.js"
import { normalizedSimilarity } from "../diff/text-diff.js"
import type { ExtractedImage, IRBlock, IRTable, PatchOptions, PatchResult, PatchSkip, PatchSkipCode, DiffResult, BlockDiff } from "../types.js"
import type { SkipFn, SkipWhy } from "./skip-why.js"
import {
  scanSectionXml, shownText, buildParagraphSplices, markerRunSplices, applySplices, changedLinesegRemovalSplices, findElementEnd, decodeXmlEntities,
  type SectionScan, type ScanParagraph, type ScanCell, type ScanTable, type SpliceEdit,
} from "./source-map.js"
import { noteFormatFrom, noteRefMark, type NoteNumberFormat } from "../hwpx/notes.js"
import { patchZipEntries } from "./zip-patch.js"
import { checkPatchIntegrity } from "./integrity.js"
import { stripHeadMarker, stripShownHeadMarker, noScriptTags, scriptSpans,
  splitMarkdownUnits, joinBoxLines, boxLines, looseRaw, normForMatch, sanitizeText, unescapeGfm, summarize, parseGfmTable, parseHtmlTable, htmlCellInnerToLines, literalMarks,
  alignUnits, alignUnitsEx, alignImageNames, editedFromVisual, editedFromWideCols, tableShapesKnown, LAYOUT_MODE_MISMATCH, removeNoteMarks, NOTE_TEXT_UNSUPPORTED,
  coarsePairDoubtful, COARSE_PAIR_SKIP, DRAWN_ALIGN_SKIP, MATH_EDIT_SKIP, type MdUnit,
} from "./markdown-units.js"
import { markBreaks, breaksToLines, sameLines } from "../table/break-marks.js"
import { CELL_BR } from "../table/md-escape.js"
import { maskMath, sameMaths } from "../math-span.js"
import { patchGfmTable, patchHtmlTable, patchTextChunkTable, EMPHASIS_NOTE, STYLE_ONLY_SKIP } from "./table-patch.js"
import { appendBorderFills, createBorderVariants, type BorderVariants } from "./border-variants.js"
import { collectMaxNumericId, injectCellBorderFill, buildTableParagraphXml } from "./table-insert.js"
import { resolveSectionEntryNames } from "./hwpx-entries.js"
import { detectFormat } from "../detect.js"
import { unescapeLinkLabel } from "../utils.js"
import { patchHwp } from "./hwp5-patch.js"
import { parseEmphasis, styledInline, minimalTextSplices, flagsPerChar, restyledKept, type InsertStyle } from "./inline-edit.js"
import { charPrBook, type CharPrBook } from "./char-pr.js"
import { clickHereEditSplices } from "../form/click-here.js"
import { noteEditSplices } from "./note-edit.js"
import { lineBreakTextSplices, putBreaks } from "./line-break-edit.js"
import { skipBoxPara } from "./check-box.js"
import { fallbackTextEdit, fallbackTableEdits, fallbackStyle, sectionParagraphs, styledText, type CellEdit, type StyledText } from "./text-fallback.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { refreshHwpxPreview } from "./preview-text.js"
import { createStructureEditor, dropPlacementNotes, noteMovedParas, pairTablesInGaps, charStyles } from "./structure-edit.js"
import { linkFieldSplices, newLinks, noteTextLinks } from "./link-fields.js"
import { takeImageSwaps } from "./image-swap.js"
import { applyHwpxImageSwaps } from "./image-swap-hwpx.js"

export type { PatchOptions, PatchResult, PatchSkip } from "../types.js"

// ─── 메인 API ────────────────────────────────────────

/**
 * 패치 입구 검사(patchHwpx·patchHwp 공용): 원본은 Uint8Array(Buffer)·ArrayBuffer, 편집본은 문자열.
 * ArrayBuffer 는 Uint8Array 로 보고, 그 밖은 던지지 않고 PatchResult 로 거절한다(ArrayBuffer 가 original.subarray TypeError 였다)
 */
export function patchInput(original: unknown, editedMarkdown: unknown): Uint8Array | PatchResult {
  const fail = (error: string): PatchResult => ({ success: false, applied: 0, skipped: [], error })
  if (typeof editedMarkdown !== "string") return fail("편집 마크다운은 문자열이어야 합니다")
  if (original instanceof Uint8Array) return original
  if (original instanceof ArrayBuffer) return new Uint8Array(original)
  return fail("원본은 Uint8Array(Buffer) 또는 ArrayBuffer 여야 합니다")
}

/**
 * 원본 HWPX와 편집된 마크다운으로 서식 보존 패치본을 만든다.
 *
 * @param source 원본 HWPX 바이트(Uint8Array·Buffer·ArrayBuffer, 속이 HWP 5.x 인 문서는 patchHwp 로 넘긴다)
 * @param editedMarkdown parse(original).markdown을 편집한 마크다운
 */
export async function patchHwpx(
  source: Uint8Array | ArrayBuffer,
  editedMarkdown: string,
  options?: PatchOptions,
): Promise<PatchResult> {
  const input = patchInput(source, editedMarkdown)
  if (!(input instanceof Uint8Array)) return input
  const original = input
  const skipped: PatchSkip[] = []
  let applied = 0

  // 0) 포맷은 parse() 처럼 확장자가 아니라 매직 바이트로 가른다. 정책브리핑 보도자료는 .hwpx 이름에 HWP 5.x
  //    바이너리를 싣기도 해서(korea-kr-pairs 5건·pairs2 7건, 반대로 .hwp 이름의 HWPX 1건, rhwp·seoul2 9건) 확장자를
  //    믿고 부르면 parse 는 되는데 패치만 "손상된 HWPX" 로 실패했다 — HWP5 는 patchHwp 로 넘기고, 패처가 없는
  //    포맷(HWP 3.x·PDF 등)은 손상 오보 대신 포맷을 밝혀 거절한다
  const format = detectFormat(new Uint8Array(original.subarray(0, 512)).buffer) // Buffer.slice 는 view — 복사해 잰다
  if (format === "hwp") return patchHwp(original, editedMarkdown, options)
  if (format !== "hwpx") {
    return { success: false, applied: 0, skipped, error: `서식 보존 패치는 HWPX·HWP 5.x 문서만 지원합니다 (감지된 포맷: ${format})` }
  }

  // 1) 원본 파싱 (기존 파서 그대로 — IR 블록과 마크다운 확보)
  //    원본 표 서수로 위치를 찾으므로 틀 표를 풀지 않은 keep 출력이 기준 — 편집본이 기본(visual) 출력이면 분명히 알린다
  //    편집본이 끝 빈 열 보존(--keep-empty-cols) 추출이면 그 IR 이 기준 — 기본 추출은 끝 빈 입력칸을 잘라 그 칸을 채울 수 없다 (#144)
  let origBlocks: IRBlock[]
  let origParsed: { markdown: string; images?: ExtractedImage[] }
  let keepTrailingEmptyCols = false
  try {
    const trimmed = await parseHwpxDocument(u8ToArrayBuffer(original), { layoutTables: "keep" })
    // parse() 가 바꾼 그림 확장자(BMP → PNG 등)는 원본 이름으로 — 그림 블록이 "바뀜"으로 건너뛰지 않게
    editedMarkdown = alignImageNames(editedMarkdown, trimmed.markdown)
    // 편집본 표가 모두 끝 빈 열을 자른 추출의 표 모양이면 보존 추출과 견줄 것이 없다. 큰 표 문서를 한 번 더 파싱하지 않는다
    const wide = tableShapesKnown(trimmed.markdown, editedMarkdown) ? null
      : await parseHwpxDocument(u8ToArrayBuffer(original), { layoutTables: "keep", keepTrailingEmptyCols: true })
    keepTrailingEmptyCols = !!wide && editedFromWideCols(trimmed.markdown, wide.markdown, editedMarkdown)
    const parsed = keepTrailingEmptyCols && wide ? wide : trimmed
    origBlocks = parsed.blocks
    origParsed = parsed
    const visual = await parseHwpxDocument(u8ToArrayBuffer(original), { keepTrailingEmptyCols })
    // 기본 출력이 keep 과 달라도 글을 고치지 않았다면 위치 매핑 없이 원본을 그대로 돌려준다 (HWP5 patchHwp 와 같은 규칙)
    if (parsed.markdown !== visual.markdown && editedMarkdown === visual.markdown) {
      const verification = options?.verify === false ? undefined
        : diffUnitLists(splitMarkdownUnits(visual.markdown), splitMarkdownUnits(editedMarkdown))
      return { success: true, data: new Uint8Array(original), applied: 0, skipped, verification }
    }
    if (editedFromVisual(parsed.markdown, visual.markdown, editedMarkdown)) return { success: false, applied: 0, skipped, error: LAYOUT_MODE_MISMATCH }
  } catch (err) {
    return { success: false, applied: 0, skipped, error: `원본 HWPX 파싱 실패: ${err instanceof Error ? err.message : String(err)}` }
  }

  // 2) 소스맵 — section XML 직접 스캔 (DOM 재직렬화 없음)
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(original)
  } catch {
    return { success: false, applied: 0, skipped, error: "ZIP 로드 실패" }
  }
  const sectionPaths = await resolveSectionEntryNames(zip)
  if (sectionPaths.length === 0) {
    return { success: false, applied: 0, skipped, error: "HWPX 섹션 파일을 찾을 수 없습니다" }
  }
  const scans: SectionScan[] = []
  for (let i = 0; i < sectionPaths.length; i++) {
    const xml = await readZipEntry(zip.file(sectionPaths[i])!, "text")
    scans.push(scanSectionXml(xml, i))
  }

  // 2b) header.xml 로드 — 문단→표 변환 시 셀 테두리 borderFill 주입 대상
  //     (header 엔트리를 못 찾으면 tableInsert undefined → 문단→표 변환만 graceful skip)
  let tableInsert: TableInsertState | undefined
  let borders: BorderVariants | undefined
  const headerEntryName = await resolveHeaderEntryName(zip)
  if (headerEntryName) {
    const headerXml = await readZipEntry(zip.file(headerEntryName)!, "text")
    const maxId = collectMaxNumericId([...scans.map(s => s.xml), headerXml])
    tableInsert = { headerEntryName, headerXml, headerSplices: [], borderFillId: null, nextId: maxId + 1 }
    const ti = tableInsert
    borders = createBorderVariants(headerXml, () => ti.nextId++)
  }

  // 3) 유닛 구성 + 정렬 (마크다운 도메인 diff)
  const origUnits = buildOrigUnits(origBlocks), boxed = boxPictures(origUnits, origBlocks)
  const editedUnits = joinBoxLines(splitMarkdownUnits(editedMarkdown), boxed)
  const { pairs, coarse } = alignUnitsEx(origUnits.map(u => looseRaw(u.raw)), editedUnits.map(u => looseRaw(u.raw)))
  // 3b) 그림 경로만 바뀐 곳(#271): 편집 유닛은 원본 경로로 되돌리고 그림 데이터는 6) 앞에서 바꾼다
  const swaps = takeImageSwaps(pairs, origUnits, editedUnits)

  // 4) 본문 문단 ↔ 소스맵 문단 매핑 (정규화 텍스트 + 등장 순서)
  const paraMap = resolveParagraphMappings(origBlocks, scans)
  const scanTables = scans.flatMap(s => s.tables.filter(t => t.rows.length > 0 && !t.channel && !t.deleted))
  const obTableOrdinals = buildTableOrdinals(origBlocks)

  // 5) 변경 적용 — 문단 추가·삭제(structure)는 정확 정렬(LCS 또는 대형 문서 Myers)일 때만: 거친 정렬(coarse)은 가운데 구간을
  //    통째로 삭제+추가로 보고하므로 그대로 반영하면 원본 서식이 전부 복제본으로 갈린다
  const sectionSplices: SpliceEdit[][] = scans.map(() => [])
  const structural = options?.structure !== false && !coarse
  const charBook = tableInsert && charPrBook(tableInsert.headerXml)
  const ctx: PatchCtx = { origBlocks, paraMap, scans, scanTables, obTableOrdinals, sectionSplices, skipped, tableInsert, structure: structural, borders, charBook,
    unitKeys: origUnits.map(u => (u.kind === "text" && !origBlocks[u.blockIdx]?.headOnly ? fallbackText(u.raw, origBlocks[u.blockIdx]).plain.replace(/\s+/g, "") : "")), origUnits }
  const ordered = structural ? pairTablesInGaps(pairs, origUnits, editedUnits) : pairs
  const struct = structural ? createStructureEditor({
    keptUnits: new Set(ordered.flatMap(([oi, ei]) => (oi !== null && ei !== null ? [oi] : []))),
    origUnits, origBlocks, paraMap, scans, scanTables, obTableOrdinals, sectionSplices, skipped,
    inlineOf: oi => textUnitInline(origUnits[oi].raw, origBlocks[origUnits[oi].blockIdx]),
    tableXml: (edited, outerParaPrId) => newTableParagraph(edited, outerParaPrId, tableInsert, charBook),
    chars: tableInsert && charStyles(tableInsert.headerXml, scans.map(s => s.xml)),
    book: charBook,
  }) : null
  let lastOi: number | null = null
  const added: number[] = []
  for (const [oi, ei] of ordered) {
    if (oi !== null && ei !== null) {
      lastOi = oi
      const orig = origUnits[oi]
      const edited = editedUnits[ei]
      if (looseRaw(orig.raw) === looseRaw(edited.raw) || orig.kind === "text" && edited.kind === "text" && sameLines(orig.raw, edited.raw)) continue
      // 거친 정렬은 가운데를 자리대로 짝짓는다. 문단 하나를 빼고 하나를 넣은 편집이면 사이 짝이 한 칸씩 밀려 있다
      if (coarse && coarsePairDoubtful(orig, edited)) {
        skipped.push({ reasonCode: "COARSE_ALIGN", reason: COARSE_PAIR_SKIP, before: summarize(orig.raw), after: summarize(edited.raw) })
        continue
      }
      const restyled = struct?.restyle(oi, edited) ?? null
      applied += restyled ?? modifyUnit(oi, orig, edited, ctx)
    } else if (oi !== null) {
      lastOi = oi
      // 상자를 내지 않던 추출의 편집본에는 상자가 없다. 지우라는 뜻인지 알 수 없어 입력 자리를 남긴다
      const table = origBlocks[origUnits[oi].blockIdx]?.table
      if (table && isEmptyColumnTable(table)) skipped.push({ reasonCode: "BLOCK_REMOVE_UNSUPPORTED", reason: "빈 입력 상자 삭제는 미지원 — 원본 유지", before: summarize(origUnits[oi].raw) })
      else if (struct) applied += struct.remove(oi)
      else skipped.push({ reasonCode: "STRUCTURE_OFF_REMOVE", reason: "블록 삭제는 미지원 (structure: false) — 원본 유지", before: summarize(origUnits[oi].raw) })
    } else if (ei !== null) {
      if (struct) {
        const n = struct.insert(editedUnits[ei], lastOi)
        if (n) added.push(ei)
        applied += n
      }
      else skipped.push({ reasonCode: "STRUCTURE_OFF_ADD", reason: "블록 추가는 미지원 (structure: false)", after: summarize(editedUnits[ei].raw) })
    }
  }
  if (struct) scans.forEach((_, i) => sectionSplices[i].push(...struct.staleCacheSplices(i)))
  const swapped = await applyHwpxImageSwaps({ swaps, zip, sections: scans, sectionSplices, images: origParsed.images ?? [],
    origMarkdown: origParsed.markdown, source: options?.images, edited: editedUnits, skipped })
  applied += swapped.applied

  // 6) ZIP 재조립 — 수정된 섹션만 교체, 나머지는 원본 바이트 그대로
  const replacements = new Map<string, Uint8Array>(swapped.files)
  const edited: Array<{ name: string; xml: string; splices: SpliceEdit[] }> = []
  const encoder = new TextEncoder()
  const links = newLinks(origParsed.markdown, editedMarkdown)
  try {
    for (let i = 0; i < scans.length; i++) {
      if (sectionSplices[i].length === 0) continue
      if (links.size) sectionSplices[i] = linkFieldSplices(scans[i].xml, sectionSplices[i], links, i)
      edited.push({ name: sectionPaths[i], xml: scans[i].xml, splices: [...sectionSplices[i]] })
      // 글이 바뀐 문단의 줄 레이아웃 캐시(linesegarray)만 비운다: 어긋난 캐시는 한컴 변조 경고를 띄우고,
      // 손대지 않은 문단의 캐시까지 지우면 자체 조판이 없는 뷰어가 쪽 전체를 다시 짜 깨진다 (changedLinesegRemovalSplices).
      // 삭제된 행(<hp:tr>) 범위 안의 linesegarray는 삭제 splice에 포함되므로 제외
      sectionSplices[i].push(...changedLinesegRemovalSplices(scans[i].xml, sectionSplices[i]))
      const newXml = applySplices(scans[i].xml, sectionSplices[i])
      replacements.set(sectionPaths[i], encoder.encode(newXml))
    }
    // header.xml 변경 — 문단→표 변환으로 셀 테두리 borderFill이 주입된 경우만
    // 행 추가가 만든 테두리 변형도 같은 header 에 덧붙인다
    if (tableInsert && (tableInsert.headerSplices.length > 0 || borders?.added().length || charBook?.added())) {
      const newHeader = charBook!.apply(appendBorderFills(applySplices(tableInsert.headerXml, tableInsert.headerSplices), borders?.added() ?? []))
      replacements.set(tableInsert.headerEntryName, encoder.encode(newHeader))
    }
  } catch (err) {
    return { success: false, applied: 0, skipped, error: `소스맵 splice 실패: ${err instanceof Error ? err.message : String(err)}` }
  }

  let data: Uint8Array
  const warnings: string[] = []
  // 패치본 재파싱은 한 번만: 미리보기 글과 검증이 같이 쓴다(미리보기 글 엔트리는 파서가 읽지 않는다). 원본 구조 그대로(keep)라
  // 미리보기 글도 한글처럼 표를 행마다 칸 글로 쓴다. 종전엔 미리보기용 기본 출력 파싱을 따로 해 큰 표 문서에서 시간이 두 배였다
  let reparsed: Promise<{ markdown: string; blocks: IRBlock[] }> | undefined
  const reparse = (d: Uint8Array) => (reparsed ??= parseHwpxDocument(u8ToArrayBuffer(d), { layoutTables: "keep", keepTrailingEmptyCols }))
  if (replacements.size === 0) {
    data = new Uint8Array(original) // Buffer.slice는 view라 명시적 복사
  } else {
    try {
      // 미리보기 글(Preview/PrvText.txt) — 고친 본문으로 다시 쓴다. 고치기 전 글(지운 개인정보 포함)이 남지 않게 (#248)
      data = await refreshHwpxPreview(zip, original, replacements, patchZipEntries(original, replacements, undefined, swapped.renames), warnings, swapped.renames,
        async d => (await reparse(d)).blocks)
    } catch (err) {
      return { success: false, applied: 0, skipped, error: `ZIP 재조립 실패: ${err instanceof Error ? err.message : String(err)}` }
    }
  }

  // 7) 자동 검증 — 바이트·구조 무결성(교체 안 한 엔트리 그대로·XML 엄격 파싱·글만 고친 섹션 태그 보존) 뒤 패치본 재파싱 vs
  //    편집 마크다운. 무결성이 깨졌으면 패처 결함이라 깨진 파일을 내보내지 않는다
  let verification: DiffResult | undefined
  if (options?.verify !== false) {
    const issues = replacements.size > 0 ? checkPatchIntegrity(original, data, replacements, edited, swapped.renames) : []
    if (issues.length) return { success: false, applied, skipped, error: `패치본 무결성 검사 실패 — 패치 중단: ${issues.join("; ")}` }
    try {
      const got = joinBoxLines(splitMarkdownUnits((await reparse(data)).markdown), boxed).map(breaksShown)
      const want = filledBoxesAsText(editedUnits).map(breaksShown)
      verification = diffUnitLists(got, want)
      dropPlacementNotes(skipped, verification)
      noteMovedParas(skipped, got, want, added)
      if (links.size) noteTextLinks(skipped, links, origParsed.markdown, (await reparse(data)).markdown)
    } catch (err) {
      return { success: false, applied, skipped, error: `패치본 재파싱 실패 — 패치 중단: ${err instanceof Error ? err.message : String(err)}` }
    }
  }

  return { success: true, data, applied, skipped, verification, ...(warnings.length ? { warnings } : {}) }
}

// ─── 유닛 구성 ───────────────────────────────────────

export interface OrigUnit extends MdUnit {
  /** 출처 IR 블록 인덱스 */
  blockIdx: number
  role?: "caption"
  /** 한 문단 블록이 여러 유닛으로 갈라짐 (강제 줄바꿈 \n\n, 문단 내 '|' 줄, [별표] 2블록
   *  병합) — 유닛 하나의 수정이 문단 전체를 덮어쓰므로 부분 수정 미지원 처리 */
  fragment?: boolean
  /** 강제 줄바꿈 빈 줄로 갈라진 문단 조각의 순번 — 조각 글만 바꿔 문단 전체 글로 다시 맞춘다 */
  part?: number
}

/**
 * IR 블록별 개별 렌더링으로 유닛 생성 — blocksToMarkdown의 [별표 N] 2블록
 * 병합 규칙을 재현해 전체 렌더와 동일한 분할을 보장한다.
 */
export function buildOrigUnits(blocks: IRBlock[]): OrigUnit[] {
  const units: OrigUnit[] = []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    let consume = 1
    let chunk: string
    if (block.type === "paragraph" && block.text && /^\[별표\s*\d+/.test(sanitizeText(block.text))) {
      const next = blocks[i + 1]
      if (next?.type === "paragraph" && next.text && /관련\)?$/.test(next.text)) consume = 2
      chunk = blocksToMarkdown(blocks.slice(i, i + consume))
    } else {
      chunk = blocksToMarkdown([block])
    }
    if (chunk) {
      const subUnits = block.type === "table" ? joinBoxLines(splitMarkdownUnits(chunk)) : splitMarkdownUnits(chunk)
      // 문단/헤딩 블록이 여러 유닛으로 갈라지거나 [별표] 2블록 병합이면 부분 수정 불가
      const isFragment = consume === 2
        || ((block.type === "paragraph" || block.type === "heading") && subUnits.length > 1)
      for (let s = 0; s < subUnits.length; s++) {
        const u: OrigUnit = { ...subUnits[s], blockIdx: i, fragment: isFragment || undefined }
        if (isFragment && consume === 1 && block.text?.includes("\n")) u.part = s
        // 표 캡션 — 표 유닛 앞의 **...** 텍스트 유닛
        if (block.type === "table" && block.table?.caption && s === 0 && subUnits.length > 1 && u.kind === "text" && u.raw.startsWith("**")) {
          u.role = "caption"
        }
        units.push(u)
      }
    }
    i += consume - 1
  }
  return units
}

/** 1×1·1열 표 유닛에 든 그림 줄. 편집본에서 이 그림이 든 줄 묶음도 한 유닛으로 본다 (joinBoxLines) */
export function boxPictures(units: OrigUnit[], blocks: IRBlock[]): Set<string> {
  return new Set(units.flatMap(u => (blocks[u.blockIdx].type === "table" && (u.kind === "text" || u.kind === "image") ? u.lines.filter(l => /^!\[[^\]]*\]\([^)]*\)$/.test(l)) : [])))
}

/** 1×1·1열 표의 줄 수가 달라진 편집인가(<br> 도 줄). 문단을 더하고 빼는 일이라 글 찾기로 쓰면 새 줄이 앞줄 끝에 이어진다 */
export const boxLinesChanged = (orig: OrigUnit, edited: MdUnit, block: IRBlock | undefined): boolean =>
  orig.kind === "text" && block?.type === "table" && orig.lines.flatMap(boxLines).length !== edited.lines.flatMap(boxLines).length

/** OB 표 블록 인덱스 → 최상위 표 서수 */
export function buildTableOrdinals(blocks: IRBlock[]): Map<number, number> {
  const map = new Map<number, number>()
  let ordinal = 0
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].type === "table" && blocks[i].table) map.set(i, ordinal++)
  }
  return map
}

// ─── 유닛 정렬 — markdown-units.ts로 이동 (표 행 정렬과 공용), re-export로 하위 호환 유지

export { alignUnits, type AlignedPair } from "./markdown-units.js"

// ─── 문단 매핑 ───────────────────────────────────────

export interface ParaMapping {
  para?: ScanParagraph
  /** 자동번호 접두가 IR 텍스트에 붙어 있었음 (스캔 텍스트에는 없음) */
  prefixStripped?: boolean
  /** 파서가 본문에 끼운 각주·미주 참조 부호(문서 순서) — hp:t 에 없으므로 편집 텍스트에서 뺀다 */
  noteMarks?: string[]
  /** 파서가 본문 앞·뒤에 옮겨 낸 머리말·꼬리말 블록. 본문 문단과 짝짓지 않는다 */
  pageText?: "header" | "footer"
}

/**
 * OB 문단/헤딩 블록 → 스캔 문단 매핑.
 * 같은 정규화 텍스트끼리 등장 순서대로 페어링 (중복 문단 대응).
 * 머리말/꼬리말로 배치된 선두/말미 블록은 매핑에서 제외.
 */
export function resolveParagraphMappings(blocks: IRBlock[], scans: SectionScan[]): Map<number, ParaMapping> {
  const buckets = new Map<string, ScanParagraph[]>()
  for (const scan of scans) {
    // kordoc 장식표의 제목·요약 칸 문단 — 파서가 그 칸 글을 heading·인용문 블록으로 낸다 (문서 순서로 끼운다)
    const channel = scan.tables.flatMap(t => t.channelCell?.paragraphs ?? [])
    const paras = channel.length ? [...scan.bodyParagraphs, ...channel].sort((a, b) => a.start - b.start) : scan.bodyParagraphs
    for (const para of paras) {
      // 변경 추적으로 지운 문단은 파서가 내지 않는다. 같은 글의 보이는 문단 대신 짝지어지면 지운 글이 바뀐다
      if (para.deleted) continue
      const key = normForMatch(shownText(para))
      if (!key) continue
      let list = buckets.get(key)
      if (!list) buckets.set(key, (list = []))
      list.push(para)
    }
  }
  const pageText = pageTextBlocks(blocks, scans.flatMap(s => s.headerTexts), scans.flatMap(s => s.footerTexts))

  // 각주·미주 문단 — 파서가 본문에 끼운 참조 부호("1)"·"문1）")만큼 IR 텍스트가 스캔 텍스트보다 길다.
  // 부호는 그 문단 XML 의 개체 속성·구역 번호 모양에서 파서와 같은 함수(notes.ts noteRefMark)로 재구성
  const noted = scans.flatMap(scan => {
    if (!/<(?:\w+:)?(?:footNote|endNote)\b/.test(scan.xml)) return []
    const fmts = sectionNoteFormats(scan.xml)
    return scan.bodyParagraphs
      .map(p => ({ key: normForMatch(shownText(p)), marks: paraNoteMarks(scan.xml, p, fmts) }))
      .filter(x => x.key && x.marks.length > 0)
  })

  const counters = new Map<string, number>()
  const result = new Map<number, ParaMapping>()
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if ((b.type !== "paragraph" && b.type !== "heading") || !b.text) continue
    if (b.headOnly) { result.set(i, {}); continue } // 문서에 없는 글: 같은 글자("☐")를 쓴 문단의 순번을 쓰지 않는다
    const page = pageText.get(i)
    if (page) { result.set(i, { pageText: page }); continue }

    // 첨자 태그는 파서 표기(원문 hp:t 엔 없다)라 떼고 맞댄다 — 종전엔 위첨자가 든 문단은 늘 매핑에 실패해 원문 글 찾기로 갔다
    const text = maskMath(noScriptTags(b.text)).text
    let key = normForMatch(text)
    let prefixStripped = false
    let noteMarks: string[] | undefined
    if (!buckets.has(key)) {
      // 자동번호/글머리 접두 제거 후 재시도 (resolveParaHeading가 붙인 prefix)
      const sp = text.indexOf(" ")
      const alt = sp > 0 ? normForMatch(text.slice(sp + 1)) : ""
      if (alt && buckets.has(alt)) { key = alt; prefixStripped = true }
      else {
        // 각주·미주 참조 부호를 뺀 텍스트가 그 문단 스캔 텍스트와 같으면 그 문단 (접두 제거와도 조합)
        for (const n of noted) {
          if (textWithoutMarks(key, n.key, n.marks)) { key = n.key; noteMarks = n.marks; break }
          if (alt && textWithoutMarks(alt, n.key, n.marks)) { key = n.key; noteMarks = n.marks; prefixStripped = true; break }
        }
      }
    }
    const list = buckets.get(key)
    if (!list) { result.set(i, {}); continue }
    const occ = counters.get(key) ?? 0
    counters.set(key, occ + 1)
    result.set(i, occ < list.length ? { para: list[occ], prefixStripped, noteMarks } : {})
  }
  return result
}

/**
 * 파서가 본문 앞·뒤에 옮겨 낸 머리말·꼬리말 블록(HWPX applyPageText·HWP5 headerBlocks). 파서는 같은 글의 머리말을 한 번만, 문서
 * 순서로 내므로 원문 머리말 글 목록(중복 뺌)을 차례로 맞대 앞에서부터, 꼬리말은 뒤에서부터 짝을 찾는다. 맞는 글이 없는 항목은
 * 파서가 내지 않은 것(쪽 번호뿐인 머리말 등)이라 건너뛴다. 머리말 수만큼만 세므로 같은 글의 본문 문단이 바로 이어져도 본문으로 남는다.
 * (detectHwpxHeadings 가 머리말 블록을 heading 으로 바꿀 수 있어 heading 도 본다)
 */
export function pageTextBlocks(blocks: IRBlock[], headerTexts: string[], footerTexts: string[]): Map<number, "header" | "footer"> {
  const out = new Map<number, "header" | "footer">()
  const list = (texts: string[]) => [...new Set(texts.map(normForMatch).filter(Boolean))]
  const keyOf = (i: number): string | null => {
    const b = blocks[i]
    return b && (b.type === "paragraph" || b.type === "heading") && b.text ? normForMatch(noScriptTags(b.text)) : null
  }
  const heads = list(headerTexts)
  for (let i = 0, k = 0; k < heads.length && keyOf(i) !== null; k++) if (keyOf(i) === heads[k]) out.set(i++, "header")
  const feet = list(footerTexts)
  for (let i = blocks.length - 1, k = feet.length - 1; k >= 0 && i >= 0 && !out.has(i) && keyOf(i) !== null; k--) if (keyOf(i) === feet[k]) out.set(i--, "footer")
  return out
}

/** 구역 첫 secPr 의 footNotePr/endNotePr > autoNumFormat — 파서 notes.readSectionNoteFormats 의 정규식판 */
function sectionNoteFormats(xml: string): { footnote?: NoteNumberFormat; endnote?: NoteNumberFormat } {
  const pick = (tag: string): NoteNumberFormat | undefined => {
    const m = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>\\s*<(?:\\w+:)?autoNumFormat\\b([^>]*?)/?>`).exec(xml)
    return m ? noteFormatFrom(n => xmlAttr(m[1], n)) : undefined
  }
  return { footnote: pick("footNotePr"), endnote: pick("endNotePr") }
}

function xmlAttr(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`).exec(attrs)
  return m ? decodeXmlEntities(m[1]) : undefined
}

/**
 * 문단 자신의 각주·미주 본문 참조 부호(문서 순서) — 문단 안 표·글상자·캡션·주석 본문 속 주석은
 * 각자 다른 문단 소관이라 세지 않는다 (파서 extractParagraphInfo 가 부호를 끼우는 범위와 같다)
 */
export function paraNoteMarks(xml: string, para: ScanParagraph, fmts: { footnote?: NoteNumberFormat; endnote?: NoteNumberFormat }): string[] {
  const end = findElementEnd(xml, para.start)
  if (end < 0) return []
  const seg = xml.slice(para.start, end)
  if (!/<(?:\w+:)?(?:footNote|endNote)\b/.test(seg)) return []
  const marks: string[] = []
  let depth = 0
  for (const m of seg.matchAll(/<(\/?)(?:\w+:)?(tbl|drawText|caption|footNote|endNote|header|footer|memo|hiddenComment)\b([^>]*?)(\/?)>/g)) {
    const [, close, tag, attrs, selfClose] = m
    if (selfClose) continue
    if (close) { depth = Math.max(0, depth - 1); continue }
    if (depth === 0 && (tag === "footNote" || tag === "endNote")) {
      const get = (n: string) => xmlAttr(attrs, n)
      marks.push(noteRefMark(
        { number: get("number"), prefixChar: get("prefixChar"), suffixChar: get("suffixChar"), userChar: get("userChar") },
        tag === "endNote" ? fmts.endnote : fmts.footnote,
      ))
    }
    depth++
  }
  return marks
}

/** IR 정규화 텍스트에서 부호를 (순서대로) 빼면 스캔 정규화 텍스트와 같은가 — 글자 우선 두 포인터 */
function textWithoutMarks(irKey: string, scanKey: string, marks: string[]): boolean {
  let i = 0, j = 0, k = 0
  while (i < irKey.length) {
    if (j < scanKey.length && irKey[i] === scanKey[j]) { i++; j++; continue }
    if (k < marks.length && marks[k] && irKey.startsWith(marks[k], i)) { i += marks[k].length; k++; continue }
    if (irKey[i] === " " && (j === 0 || scanKey[j - 1] === " ")) { i++; continue } // 부호 앞뒤 공백 붕괴 차이
    return false
  }
  return j === scanKey.length && k === marks.length
}

export { removeNoteMarks }

// ─── 변경 처리 ───────────────────────────────────────

/**
 * 문단→표 인플레이스 변환 상태 — header.xml에 셀 테두리 borderFill을 1회 주입하고
 * 표 instId를 문서 전역 유니크하게 발급한다. header 엔트리를 못 찾으면 null
 * (그 경우 문단→표 변환은 graceful skip).
 */
interface TableInsertState {
  headerEntryName: string
  headerXml: string
  headerSplices: SpliceEdit[]
  /** 첫 표 삽입 시 header에 추가한 셀 테두리 borderFill id (없으면 아직 미주입) */
  borderFillId: number | null
  /** 다음 발급할 instId (문서 전역 max+1부터 증가) */
  nextId: number
}

interface PatchCtx {
  origBlocks: IRBlock[]
  paraMap: Map<number, ParaMapping>
  scans: SectionScan[]
  scanTables: ScanTable[]
  obTableOrdinals: Map<number, number>
  sectionSplices: SpliceEdit[][]
  skipped: PatchSkip[]
  /** 문단→표 인플레이스 변환용 (header 엔트리 해석 실패 시 undefined) */
  tableInsert?: TableInsertState
  /** 문단 추가·삭제 반영 (표 칸 안 줄 수 변경 포함) */
  structure?: boolean
  /** 행 추가 복제 행 테두리 고침 (table-rows) */
  borders?: BorderVariants
  /** 원본 유닛별 글 열쇠(공백 뺀 평문, 글 유닛만) — 글로 찾아 고치기의 등장 순번 */
  unitKeys: string[]
  /** 원본 유닛: 글로 찾아 고칠 범위(앞뒤로 원문 자리를 아는 유닛 사이) */
  origUnits: OrigUnit[]
  /** 글로 찾아 고치기 대상 문단 전부 (문서 순서, 처음 쓸 때 만든다) */
  allParas?: ScanParagraph[]
  /** header 글자 모양 책 — 새 글을 마크다운 서식대로 넣을 때 서식만 다른 글자 모양 (header 를 못 읽으면 없음) */
  charBook?: CharPrBook
}

/** 원본 유닛의 원문 자리 [섹션, XML 위치, 안쪽 마지막 위치(표)]: 문단 매핑·표 서수로 짚은 유닛만 */
function unitPos(u: OrigUnit, ctx: PatchCtx): UnitPos | undefined {
  const b = ctx.origBlocks[u.blockIdx]
  if (b?.type === "table" && b.table) {
    if (ctx.obTableOrdinals.size !== ctx.scanTables.length) return undefined
    const o = ctx.obTableOrdinals.get(u.blockIdx)
    const t = o !== undefined ? ctx.scanTables[o] : undefined
    const end = t ? findElementEnd(ctx.scans[t.sectionIndex].xml, t.start) : -1
    return t && [t.sectionIndex, t.start, end > t.start ? end - 1 : t.start]
  }
  const p = ctx.paraMap.get(u.blockIdx)?.para
  return p && [p.sectionIndex, p.start]
}

/** 유닛의 원문 자리 [섹션, 시작 위치, 안쪽 마지막 위치]: 셋째 값은 표처럼 안에 문단을 품은 블록만 (앞 경계로 쓸 때 그 안을 뺀다) */
export type UnitPos = [number, number, number?]

/**
 * 좌표로 못 고친 유닛을 글로 찾을 범위: 앞뒤로 원문 자리를 아는 가장 가까운 유닛(같은 블록 제외) 사이의 문단. 종전엔 문서 전체에서
 * 찾아 같은 글이 든 다른 표 칸·머리말을 고쳤다(글자처럼 놓은 표 앞 글, 48차 리뷰). 앞 경계가 표면 그 표의 칸은 범위 밖이다.
 * 머리말·꼬리말 블록은 머리말·꼬리말 문단에서만, 본문 유닛은 그 밖에서만 찾는다. occ·total 은 그 사이 유닛 가운데 같은 글의
 * 순번·수 (IR 순서 = 문서 순서인 구간)
 */
export function fallbackScope<P extends { sectionIndex: number; pageText?: "header" | "footer" }>(
  oi: number, units: OrigUnit[], keys: string[], paras: P[], at: (p: P) => number,
  posOf: (u: OrigUnit) => UnitPos | undefined, pageOf: (u: OrigUnit) => "header" | "footer" | undefined,
): { scope: P[]; occ: number; total: number } {
  const page = pageOf(units[oi])
  if (page) {
    const same = units.flatMap((u, i) => (pageOf(u) === page && keys[i] === keys[oi] ? [i] : []))
    return { scope: paras.filter(p => p.pageText === page), occ: same.indexOf(oi), total: same.length }
  }
  const block = units[oi].blockIdx
  let lo = oi - 1, hi = oi + 1
  let prev: UnitPos | undefined, to: UnitPos | undefined
  for (; lo >= 0; lo--) if (units[lo].blockIdx !== block && (prev = posOf(units[lo]))) break
  for (; hi < units.length; hi++) if (units[hi].blockIdx !== block && (to = posOf(units[hi]))) break
  const from: UnitPos | undefined = prev && [prev[0], prev[2] ?? prev[1]]
  // paras 는 [섹션, 위치] 오름차순이라 경계는 이분 탐색
  const first = (pos: UnitPos | undefined, strict: boolean): number => {
    if (!pos) return strict ? 0 : paras.length
    let a = 0, b = paras.length
    while (a < b) {
      const mid = (a + b) >> 1
      const p = paras[mid], s = p.sectionIndex - pos[0] || at(p) - pos[1]
      if (s < 0 || (strict && s === 0)) a = mid + 1
      else b = mid
    }
    return a
  }
  const scope = paras.slice(first(from, true), first(to, false)).filter(p => !p.pageText)
  let occ = 0, total = 0
  for (let i = lo + 1; i < hi; i++) {
    if (keys[i] !== keys[oi] || pageOf(units[i])) continue
    total++
    if (i < oi) occ++
  }
  return { scope, occ, total }
}

/** 글로 찾아 고치기용 글(줄은 "\n"): 그림 줄은 빼고 강조 표지·첨자 태그는 서식 비트로 (원문 hp:t 에 없는 표기) */
export function fallbackText(raw: string, block: IRBlock | undefined): StyledText {
  const inline = block ? textUnitInline(raw, block, "\n") : raw.split("\n").map(l => l.trim()).filter(Boolean).join("\n")
  return styledText(inline.replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(CELL_BR, "\n"))
}

/** 표 유닛 → 행별 칸 글 (GFM·HTML). 칸 안 그림·중첩표는 null 칸 글로. literal 은 원본 HTML 표의 literalMarks */
export function tableUnitCells(u: MdUnit, literal: RegExp): StyledText[][] | null {
  if (u.kind === "gfm-table") {
    return parseGfmTable(u.raw.split("\n")).map(r => r.map(c => styledText(c.replace(CELL_BR, "\n").replace(/\\\|/g, "|"))))
  }
  if (u.kind === "html-table") {
    const rows = parseHtmlTable(u.raw)
    if (!rows) return null
    return rows.map(r => r.cells.map(c => {
      const { lines, hadNonText } = htmlCellInnerToLines(c.inner, literal)
      return hadNonText ? { plain: "\u0000" + lines.join("\n"), flags: [] } : styledText(lines.join("\n"))
    }))
  }
  return null
}

/** 중첩표·그림이 든 칸 중 그 안이 바뀐 칸 — tableUnitCells 는 이 부분을 걷어내 글 찾기 경로에 보이지 않으므로 따로 보고한다 (#287) */
export function hiddenCellEdits(orig: MdUnit, edited: MdUnit): Array<{ before: string; after: string }> {
  if (orig.kind !== "html-table" || edited.kind !== "html-table") return []
  const o = parseHtmlTable(orig.raw), e = parseHtmlTable(edited.raw)
  if (!o || !e) return []
  const out: Array<{ before: string; after: string }> = []
  o.forEach((r, i) => r.cells.forEach((c, j) => {
    const ec = e[i]?.cells[j]
    if (!ec || c.inner === ec.inner || !/<(?:table|img)[\s>]/i.test(c.inner)) return
    // 보이는 칸 글이 바뀐 칸은 글 찾기 경로가 이미 다루거나 보고한다
    if (htmlCellInnerToLines(c.inner).lines.join("\n") !== htmlCellInnerToLines(ec.inner).lines.join("\n")) return
    out.push({ before: c.inner, after: ec.inner })
  }))
  return out
}
/** 수식이 든 문단·칸의 글을 원문과 맞대지 못했다 */
export const HIDDEN_CELL_SKIP = "중첩표·그림이 든 칸은 이 경로로 고치지 못함. 이 칸만 미적용"

/**
 * 변경 유닛 처리 — 좌표 경로(handleModifiedUnit)가 한 건도 못 고쳤으면 그 경로의 splice·건너뜀을 되돌리고
 * 원문 글을 문단에서 찾아 고친다(text-fallback). 서식은 원문 문단·칸 그대로고 새 글만 마크다운대로 넣는다
 */
function modifyUnit(oi: number, orig: OrigUnit, edited: MdUnit, ctx: PatchCtx): number {
  if (ctx.origBlocks[orig.blockIdx]?.headOnly) return skipBoxPara(orig, edited, ctx.skipped)
  const snap = ctx.sectionSplices.map(s => s.length)
  const skipSnap = ctx.skipped.length
  const n = handleModifiedUnit(orig, edited, ctx)
  const fresh = ctx.skipped.slice(skipSnap)
  if (n > 0 || fresh.length === 0 || fresh.every(s => s.partial)) return n
  if (orig.kind === "separator" || orig.kind === "image" || orig.kind !== edited.kind) return n
  if (boxLinesChanged(orig, edited, ctx.origBlocks[orig.blockIdx])) return n
  // 첨자를 바꾼 편집은 글 찾기가 태그를 걷고 평문으로 써 "10<sup>4</sup>" 가 "104" 가 된다: 좌표 경로의 건너뜀을 그대로 둔다
  if (scriptSpans(orig.raw) !== scriptSpans(edited.raw)) return n
  const removed = ctx.sectionSplices.map((s, i) => s.splice(snap[i]))
  const block = ctx.origBlocks[orig.blockIdx]
  let applied = 0
  let failed: CellEdit[] = [], unstyled: CellEdit[] = [], styleOnly: CellEdit[] = []
  let hidden: CellEdit[] = []
  // 글로 찾을 범위: 앞뒤로 자리를 아는 원문 블록 사이 (문서 전체에서 찾으면 같은 글의 다른 칸·머리말을 고친다)
  ctx.allParas ??= ctx.scans.flatMap(s => sectionParagraphs(s))
  const range = fallbackScope(oi, ctx.origUnits, ctx.unitKeys, ctx.allParas, p => p.start,
    u => unitPos(u, ctx), u => ctx.paraMap.get(u.blockIdx)?.pageText)
  if (orig.kind === "text") {
    const o = fallbackText(orig.raw, block), e = fallbackText(edited.raw, block)
    const style = fallbackStyle(o, e, ctx.charBook)
    if (sameMaths(o.maths ?? [], e.maths ?? []) && fallbackTextEdit(ctx, o.plain, e.plain, range.occ, Math.max(range.total, 1), range.scope, style)) applied = 1
    if (style.missed) unstyled = [{ before: orig.raw, after: edited.raw }]
  } else {
    const literal = literalMarks(orig.raw)
    const o = tableUnitCells(orig, literal), e = tableUnitCells(edited, literal)
    if (o && e && o.length === e.length && o.every((r, i) => r.length === e[i].length)
      && o.every((r, i) => r.every((c, j) => !c.plain.startsWith("\u0000") || c.plain === e[i][j].plain))) {
      const ordinal = ctx.obTableOrdinals.size === ctx.scanTables.length ? ctx.obTableOrdinals.get(orig.blockIdx) : undefined
      const r = fallbackTableEdits(ctx, ordinal !== undefined ? ctx.scanTables[ordinal] : undefined, o, e, range.scope)
      ;({ applied, failed, unstyled, styleOnly } = r)
      hidden = hiddenCellEdits(orig, edited)
    }
  }
  if (applied === 0) {
    removed.forEach((r, i) => ctx.sectionSplices[i].push(...r))
    return n
  }
  ctx.skipped.length = skipSnap
  for (const f of failed) ctx.skipped.push({ reasonCode: f.reasonCode ?? "CELL_MAP_MISS", reason: f.reason ?? "표 칸 위치를 찾지 못함: 이 칸만 미적용", before: summarize(f.before), after: summarize(f.after) })
  for (const f of styleOnly) ctx.skipped.push({ reasonCode: "STYLE_ONLY", reason: STYLE_ONLY_SKIP, before: summarize(f.before), after: summarize(f.after) })
  for (const f of unstyled) ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(f.before), after: summarize(f.after), partial: true })
  for (const f of hidden) ctx.skipped.push({ reasonCode: "CELL_COMPLEX", reason: HIDDEN_CELL_SKIP, before: summarize(f.before), after: summarize(f.after) })
  return applied
}

/** 변경된 유닛 쌍 처리 — 적용 건수 반환 */
function handleModifiedUnit(orig: OrigUnit, edited: MdUnit, ctx: PatchCtx): number {
  const block = ctx.origBlocks[orig.blockIdx]
  const skip = (reasonCode: PatchSkipCode, reason: string) => {
    ctx.skipped.push({ reasonCode, reason, before: summarize(orig.raw), after: summarize(edited.raw) })
    return 0
  }

  if (orig.role === "caption") return skip("CAPTION_EDIT", "표 캡션 수정은 미지원 (v1)")
  if (!block) return skip("SOURCE_MAP_MISS", "블록 매핑 실패")
  // 그림만 든 1×1·1열 표는 그림 유닛이다: 그 앞뒤에 글 줄을 더한 편집은 칸 편집으로 받는다
  const box = block.type === "table" && edited.kind === "text"
  if (orig.kind === "separator" || orig.kind === "image" && !box) return skip("UNSUPPORTED_BLOCK", "이미지/구분선 변경은 미지원")
  if (orig.fragment && orig.part === undefined) return skip("PARA_SPLIT", "문단 분절(강제 줄바꿈/병합 유닛) — 부분 수정은 미지원 (v1)")

  if (block.type === "table" && block.table) {
    if (orig.kind !== edited.kind && !(box && orig.kind === "image")) return skip("BLOCK_KIND_CHANGE", "표 ↔ 비표 변경은 미지원 (표 구조 변경)")
    // IR 최상위 표 수 ≠ 스캔 최상위 표 수면 서수가 밀려 엉뚱한 표가 수정될 수 있음
    if (ctx.obTableOrdinals.size !== ctx.scanTables.length) return skip("TABLE_MAP_MISS", "표 개수 불일치 — 소스맵 신뢰 불가")
    const ordinal = ctx.obTableOrdinals.get(orig.blockIdx)
    const scanTable = ordinal !== undefined ? ctx.scanTables[ordinal] : undefined
    if (!scanTable) return skip("TABLE_MAP_MISS", "표 소스맵 매핑 실패")
    if (orig.kind === "gfm-table") return patchGfmTable(block.table, scanTable, orig, edited, ctx, skip)
    if (orig.kind === "html-table") return patchHtmlTable(block.table, scanTable, orig, edited, ctx, skip)
    return patchTextChunkTable(block.table, scanTable, orig, edited, ctx, skip)
  }

  if ((block.type === "paragraph" || block.type === "heading") && orig.kind === "text") {
    if (edited.kind === "text") return patchParagraphUnit(block, orig, edited, ctx, skip)
    // 문단/헤딩 → 표 인플레이스 변환 (v3.5) — 원본 문단을 그 자리에서 표로 치환
    if (edited.kind === "gfm-table") return convertParagraphToTable(block, orig, edited, ctx, skip)
    if (edited.kind === "html-table") return skip("BLOCK_KIND_CHANGE", "문단→병합표(HTML) 변환은 미지원 — GFM 표(| 헤더 | … |)로 작성하세요")
  }

  return skip("BLOCK_KIND_CHANGE", "지원하지 않는 블록 유형 변경")
}

// ── 문단 → 표 인플레이스 변환 ──

/** 문단 여는 태그에서 paraPrIDRef 추출 (표를 담는 바깥 문단에 승계) */
function extractParaPrIdRef(xml: string, start: number): number | null {
  const gt = xml.indexOf(">", start)
  if (gt < 0) return null
  const m = xml.slice(start, gt + 1).match(/paraPrIDRef="(\d+)"/)
  return m ? parseInt(m[1], 10) : null
}

/**
 * 원본 문단(text)을 편집된 GFM 표로 그 자리에서 치환한다.
 * 문단 <hp:p> 전체 범위를 표 문단 XML로 splice 교체하고, 셀 테두리용 borderFill을
 * header.xml에 (문서당 1회) 주입한다. 원본의 다른 문단·표·서식은 보존된다.
 */
function convertParagraphToTable(
  block: IRBlock, orig: OrigUnit, edited: MdUnit, ctx: PatchCtx,
  skip: SkipFn,
): number {
  const ti = ctx.tableInsert
  if (!ti) return skip("TABLE_BORDER_MISSING", "문단→표 변환 불가 — header 엔트리(borderFills) 해석 실패")

  const mapping = ctx.paraMap.get(orig.blockIdx)
  if (!mapping?.para) return skip("SOURCE_MAP_MISS", "문단 소스맵 매핑 실패 (머리말/글상자/캡션 영역) — 표 변환 불가")
  const para = mapping.para
  if (para.kind !== "body") return skip("BLOCK_KIND_CHANGE", "본문 외 영역(표 셀/글상자) 문단의 표 변환은 미지원")
  if (para.drawn) return skip("BLOCK_KIND_CHANGE", "수식·겹친 글자·양식 개체가 든 문단의 표 변환은 미지원 (그 개체가 사라짐)")

  const scan = ctx.scans[para.sectionIndex]
  if (!scan) return skip("SOURCE_MAP_MISS", "섹션 매핑 실패")
  const pEnd = findElementEnd(scan.xml, para.start)
  if (pEnd < 0) return skip("SOURCE_MAP_MISS", "문단 끝 위치 탐색 실패")

  // 편집 GFM 표 → 행렬
  const rows = parseGfmTable(edited.lines)
  if (rows.length === 0 || rows.every(r => r.length === 0)) return skip("EMPTY_TABLE", "표 내용이 비어 있음")

  // 셀 테두리 borderFill 확보 (문서당 1회) — header.xml에 append splice 기록
  if (ti.borderFillId === null) {
    const inj = injectCellBorderFill(ti.headerXml, ti.nextId++)
    if (!inj) return skip("TABLE_BORDER_MISSING", "header <hh:borderFills> 구조를 찾을 수 없어 표 테두리 생성 불가")
    ti.borderFillId = inj.borderFillId
    ti.headerSplices.push(...inj.headerSplices)
  }

  const outerParaPrId = extractParaPrIdRef(scan.xml, para.start) ?? 0
  const tableXml = buildTableParagraphXml(rows, {
    borderFillId: ti.borderFillId,
    outerParaPrId,
    cellParaPrId: 0,
    cellCharPrId: 0,
    tableId: ti.nextId++,
    charPrFor: cellCharPrFor(ctx.charBook),
  })

  ctx.sectionSplices[para.sectionIndex].push({ start: para.start, end: pEnd, replacement: tableXml })
  return 1
}

/** 추가된 GFM 표 → 표 문단 XML (문단→표 변환과 같은 빌더·셀 테두리) — 못 만들면 사유 */
/** 새 표 칸 글의 서식 비트 → 칸 기본 글자 모양(0)에서 그 비트만 다른 글자 모양 (header 책이 없으면 표지만 걷고 평문) */
function cellCharPrFor(book: CharPrBook | undefined): (flags: number) => string | undefined {
  return flags => book?.variant("0", flags)
}

function newTableParagraph(edited: MdUnit, outerParaPrId: number, ti: TableInsertState | undefined, book?: CharPrBook): string | SkipWhy {
  if (!ti) return { reasonCode: "TABLE_BORDER_MISSING", reason: "표 추가 불가 — header 엔트리(borderFills) 해석 실패" }
  const rows = parseGfmTable(edited.lines)
  if (rows.length === 0 || rows.every(r => r.length === 0)) return { reasonCode: "EMPTY_TABLE", reason: "표 내용이 비어 있음" }
  if (ti.borderFillId === null) {
    const inj = injectCellBorderFill(ti.headerXml, ti.nextId++)
    if (!inj) return { reasonCode: "TABLE_BORDER_MISSING", reason: "header <hh:borderFills> 구조를 찾을 수 없어 표 테두리 생성 불가" }
    ti.borderFillId = inj.borderFillId
    ti.headerSplices.push(...inj.headerSplices)
  }
  return buildTableParagraphXml(rows, { borderFillId: ti.borderFillId, outerParaPrId, cellParaPrId: 0, cellCharPrId: 0, tableId: ti.nextId++, charPrFor: cellCharPrFor(book) })
}

// ── 문단 ──

function patchParagraphUnit(
  block: IRBlock, orig: OrigUnit, edited: MdUnit, ctx: PatchCtx,
  skip: SkipFn,
): number {
  const mapping = ctx.paraMap.get(orig.blockIdx)
  if (!mapping?.para) return skip("SOURCE_MAP_MISS", "문단 소스맵 매핑 실패 (머리말/글상자/캡션 영역이거나 텍스트 불일치)")

  // 문단 내 강제 줄바꿈(<hp:lineBreak/>) — 줄바꿈을 "\n" 으로 맞대 바뀐 자리만 고친다
  if (block.text && block.text.includes("\n")) return patchLineBreakParagraph(block, orig, edited, mapping, ctx, skip)

  // 편집 마크다운 → 평문 + 서식 조각 (강조 표지·첨자 태그는 걷는다: 조각 경계가 run 서식 경계, 원문 hp:t 엔 태그가 없다)
  // 수식 개체는 그대로 두고 앞뒤 글만 고친다: 양쪽 수식을 같은 표지로 바꿔 맞댄다
  const eq = !!mapping.para.drawn || !!mapping.para.notes?.some(ps => ps.some(p => p.drawn)), om = eqInline(orig.raw, block, eq), nm = eqInline(markBreaks(edited.raw), block, eq)
  if (!sameMaths(om.maths, nm.maths)) return skip("MATH_EDIT", MATH_EDIT_SKIP)
  const origInline = styledInline(om.text)
  const newInline = styledInline(nm.text)
  let origPlain = origInline.plain
  let newPlain = newInline.plain
  // 각주·참조 부호·자동번호 접두를 떼면 조각 좌표가 어긋나므로 그때는 문단 단위 diff 만
  const segsUsable = !block.footnoteText && !mapping.noteMarks?.length && !mapping.prefixStripped

  // 각주 표기 처리 — 본문이 아닌 각주 ctrl에 있으므로 분리
  let noteEdited = false
  let noteApplied = false
  if (block.footnoteText) {
    // 주석 안 표(#149)는 마크다운에 HTML 격자로 나가 footnoteText(평탄화 글)와 모양이 다르다 — 원본 마크다운 표기와 견준다
    const mdNote = origPlain.match(/\s*\(주: ([\s\S]*)\)$/)?.[1]
    const origNote = block.footnoteBlocks ? mdNote : undefined
    origPlain = origPlain.replace(/\s*\(주: [\s\S]*\)$/, "")
    const noteMatch = newPlain.match(/\s*\(주: ([\s\S]*)\)$/)
    if (noteMatch) {
      newPlain = newPlain.slice(0, noteMatch.index).trimEnd()
      if (normForMatch(noteMatch[1]) !== normForMatch(origNote ?? (eq ? mdNote : undefined) ?? block.footnoteText)) {
        // 각주 글을 고친 편집 — 각주 본문 문단에 싣는다(주석 안 표는 격자 표기라 미지원). 못 실으면 알리고 본문만
        const sp = block.footnoteBlocks ? { reasonCode: "FOOTNOTE_TEXT" as const, reason: NOTE_TEXT_UNSUPPORTED }
          : noteEditSplices(mapping.para, ctx.scans[mapping.para.sectionIndex]?.xml, mdNote ?? block.footnoteText, noteMatch[1])
        if (!Array.isArray(sp)) ctx.skipped.push({ ...sp, before: summarize(block.footnoteText), after: summarize(noteMatch[1]) })
        else if (sp.length) {
          ctx.sectionSplices[mapping.para.sectionIndex].push(...sp)
          noteApplied = true
        }
        noteEdited = true
      }
    } else {
      ctx.skipped.push({ reasonCode: "FOOTNOTE_MARK", reason: "각주 표기 삭제는 미지원 — 각주 유지, 본문만 적용", before: summarize(`(주: ${block.footnoteText})`) })
    }
  }

  // 각주·미주 참조 부호 — 개체가 그리는 글이라 hp:t 에 쓰지 않는다
  if (mapping.noteMarks?.length) {
    origPlain = removeNoteMarks(origPlain, mapping.noteMarks).text
    const r = removeNoteMarks(newPlain, mapping.noteMarks)
    newPlain = r.text
    if (r.missing.length) ctx.skipped.push({ reasonCode: "FOOTNOTE_MARK", reason: "각주 참조 부호 삭제는 미지원 — 각주 유지, 본문만 적용", before: summarize(r.missing.join(" ")) })
  }

  // 자동번호·글머리표 접두 — XML에 없는 텍스트이므로 떼고 기록
  if (mapping.prefixStripped) {
    origPlain = stripShownHeadMarker(block.text!, origPlain)
    const head = stripHeadMarker(block.text!, newPlain)
    newPlain = head.text
    if (head.note) ctx.skipped.push({ reasonCode: "HEAD_MARKER", reason: head.note, after: summarize(newPlain), partial: true })
  }

  // 각주 글만 고친 편집 — 각주 문단에 실었으면 적용, 못 실었으면 위에서 알렸다
  if (newPlain === origPlain) {
    if (!noteEdited) return skip("STYLE_ONLY", "텍스트 외 변경(헤딩 레벨/서식)만 감지 — 스타일 변경은 미지원")
    return noteApplied ? 1 : 0
  }

  // 단일 hp:t로 합쳐 기록하면 재파싱 sanitize에서 변형되는 텍스트(run 경계 이중 공백 등)
  //: 기록 후 동일 렌더가 보장되지 않으므로 미지원. 단 원문 문단이 이미 그 꼴(균등 띄어쓰기 "기   간"이 마크다운에
  // 그대로 보이는 서식 문단)이면 같은 렌더 경로를 타므로 허용한다: 바뀐 자리만 고쳐 원문 띄어쓰기는 그대로 남는다
  const lines = breaksToLines(newPlain)
  if (sanitizeText(lines) !== lines && sanitizeText(origPlain) === origPlain) {
    return Math.max(skip("WHITESPACE_UNSTABLE", "공백 정규화 불안정 텍스트 — 패치 시 원문 보존 불가로 미지원"), noteApplied ? 1 : 0)
  }

  const xml = ctx.scans[mapping.para.sectionIndex]?.xml
  // 새 글은 마크다운 서식대로 — 바뀐 자리가 다른 서식 run 에 들면 서식만 다른 글자 모양 run 으로 (굵은 제목 끝에 붙인 글).
  // 머리 기호·각주 표기를 뗀 글은 그만큼 좌표를 민다(앞에서 뗐으면 뒤 맞춤, 뒤에서 뗐으면 앞 맞춤). 가운데서 뗀 참조 부호는 못 맞춘다
  const book = ctx.charBook
  const off = newInline.plain.endsWith(newPlain) && origInline.plain.endsWith(origPlain) ? newInline.plain.length - newPlain.length
    : newInline.plain.startsWith(newPlain) && origInline.plain.startsWith(origPlain) ? 0 : -1
  const style: InsertStyle | undefined = book && off >= 0 && !mapping.noteMarks?.length ? {
    flags: flagsPerChar(newInline.segs, newInline.flags).slice(off), known: origInline.flags.reduce((a, b) => a | b, 0),
    flagsOf: id => book.flagsOf(id), variant: (id, f) => book.variant(id, f),
  } : undefined
  if (mapping.para.drawn) {
    // 문단 통째 쓰기는 수식 앞뒤 글을 섞으므로 바뀐 자리만
    const sp = xml ? lineBreakTextSplices(mapping.para, xml, origPlain, breaksToLines(newPlain), style) : null
    if (!sp) return Math.max(skip("INLINE_OBJECT", DRAWN_ALIGN_SKIP), noteApplied ? 1 : 0)
    ctx.sectionSplices[mapping.para.sectionIndex].push(...sp)
    if (style ? style.missed || restyledKept(origInline, newInline, origInline.plain, newInline.plain) : newInline.flags.some(Boolean)) {
      ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(orig.raw), after: summarize(edited.raw), partial: true })
    }
    return 1
  }
  // 미기입 누름틀 자리에 쓴 값은 누름틀에 채운다 — 아니면 바뀐 자리만, 그것도 안 되면 문단 통째
  const minimal = xml ? minimalTextSplices(mapping.para, xml, origPlain, newPlain, segsUsable ? origInline.segs : undefined, segsUsable ? newInline.segs : undefined, style) : null
  const splices = (xml ? clickHereEditSplices(mapping.para, xml, origPlain, newPlain) : null)
    ?? minimal ?? (xml ? markerRunSplices(mapping.para, xml, newPlain) : null) ?? buildParagraphSplices(mapping.para, newPlain, xml)
  if (splices === null) return Math.max(skip("TEXT_SLOT_MISSING", "문단에 텍스트 노드를 만들 수 없음"), noteApplied ? 1 : 0)
  ctx.sectionSplices[mapping.para.sectionIndex].push(...splices.map(s => ({ ...s, replacement: putBreaks(s.replacement, mapping.para!) })))
  // 강조가 바뀐 편집인데 새 글 서식을 못 맞췄거나(좌표·글자 모양) 바뀐 자리 밖 글의 강조를 바꿨으면 부분 적용으로 알린다
  if (origInline.segs.length !== newInline.segs.length
    && (!minimal || !style || style.missed || restyledKept(origInline, newInline, origInline.plain, newInline.plain))) {
    ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(orig.raw), after: summarize(edited.raw), partial: true })
  }
  return 1
}

/** 강제 줄바꿈 문단: 마크다운 줄을 "\n" 으로 이은 평문끼리 diff 해 줄바꿈 요소를 지키며 고친다. 줄바꿈을 늘리고 줄여도 된다 */
function patchLineBreakParagraph(
  block: IRBlock, orig: OrigUnit, edited: MdUnit, mapping: ParaMapping, ctx: PatchCtx,
  skip: SkipFn,
): number {
  if (block.footnoteText || mapping.noteMarks?.length || mapping.prefixStripped) {
    return skip("FORCED_LINE_BREAK", "강제 줄바꿈 문단의 각주·자동번호 — 수정 미지원")
  }
  const inline = (raw: string) => {
    const { text, maths } = eqInline(markBreaks(raw), block, !!mapping.para!.drawn, "\n"), st = styledInline(text)
    return { plain: breaksToLines(st.plain), segs: st.segs.map(breaksToLines), flags: st.flags, maths }
  }
  const o = inline(orig.raw), n = inline(edited.raw)
  if (!sameMaths(o.maths, n.maths)) return skip("MATH_EDIT", MATH_EDIT_SKIP)
  let origNorm = o.plain, newNorm = n.plain, flags = flagsPerChar(n.segs, n.flags)
  if (newNorm === origNorm) return skip("STYLE_ONLY", "텍스트 외 변경(헤딩 레벨/서식)만 감지 — 스타일 변경은 미지원")
  if (newNorm.split("\n").some(l => sanitizeText(l) !== l) && origNorm.split("\n").every(l => sanitizeText(l) === l)) {
    return skip("WHITESPACE_UNSTABLE", "공백 정규화 불안정 텍스트 — 패치 시 원문 보존 불가로 미지원")
  }
  // 빈 줄(줄바꿈 둘)로 갈라진 조각 — 문단 전체 글에서 이 조각 자리만 바꾼다
  if (orig.part !== undefined) {
    const parts = splitMarkdownUnits(blocksToMarkdown([block])).map(u => inline(u.raw).plain)
    if (parts[orig.part] !== origNorm) return skip("FORCED_LINE_BREAK", "문단 분절(강제 줄바꿈) 조각 매핑 실패 — 미지원")
    origNorm = parts.join("\n\n")
    flags = [...new Array<number>(parts.slice(0, orig.part).reduce((sum, p) => sum + p.length + 2, 0)).fill(0), ...flags]
    parts[orig.part] = newNorm
    newNorm = parts.join("\n\n")
  }
  const xml = ctx.scans[mapping.para!.sectionIndex]?.xml, book = ctx.charBook
  const style: InsertStyle | undefined = book && {
    flags, known: o.flags.reduce((a, b) => a | b, 0), flagsOf: id => book.flagsOf(id), variant: (id, f) => book.variant(id, f),
  }
  const splices = xml ? lineBreakTextSplices(mapping.para!, xml, origNorm, newNorm, style) : null
  if (!splices) return skip("FORCED_LINE_BREAK", "강제 줄바꿈 문단을 원문과 맞대지 못함: 미지원")
  ctx.sectionSplices[mapping.para!.sectionIndex].push(...splices)
  if (style ? style.missed || restyledKept(o, n, o.plain, n.plain) : n.flags.some(Boolean)) {
    ctx.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: EMPHASIS_NOTE, before: summarize(orig.raw), after: summarize(edited.raw), partial: true })
  }
  return 1
}

/** 텍스트 유닛 마크다운 → 평문 (builder 렌더링의 역변환): 강조 표지(** · <u> 등)는 걷는다 (글자로 찍히지 않게) */
export function textUnitToPlain(raw: string, block: IRBlock): string {
  return parseEmphasis(textUnitInline(raw, block)).plain
}

/** 텍스트 유닛 마크다운 → 강조 표지·첨자 태그를 걷은 평문과 조각마다 서식 비트 (styledInline). sep 은 마크다운 줄 잇기 */
export function textUnitStyled(raw: string, block: IRBlock, sep = " "): { plain: string; segs: string[]; flags: number[] } {
  return styledInline(textUnitInline(raw, block, sep))
}

/** textUnitInline 에서 수식을 표지로 바꾼 글과 수식 목록. 수식 개체가 없는 문단(eq 거짓)은 그대로 */
function eqInline(raw: string, block: IRBlock, eq: boolean, sep = " "): { text: string; maths: string[] } {
  const text = textUnitInline(raw, block, sep)
  return eq ? maskMath(text) : { text, maths: [] }
}

/** 텍스트 유닛 마크다운 → 강조 표지가 남은 인라인 글 (헤딩 접두·링크·관련 이탤릭만 벗김) */
function textUnitInline(raw: string, block: IRBlock, sep = " "): string {
  // 여러 줄(soft-wrap)은 한 문단으로 — 강제 줄바꿈 문단은 줄을 "\n" 으로 잇는다
  let text = raw.split("\n").map(l => l.trim()).filter(Boolean).join(sep)
  // 헤딩 접두 — 헤딩/[별표] 블록만 (리터럴 '# '로 시작하는 일반 문단은 보존)
  if (block.type === "heading" || (block.text && /^\[별표\s*\d+/.test(sanitizeText(block.text)))) {
    text = text.replace(/^#{1,6}\s+/, "")
  }
  // 링크: 원본이 href 블록일 때 표시 텍스트만 (라벨의 문자 참조 &#91;·&#93; 는 [·] 로)
  if (block.href) {
    const linkMatch = text.match(/^\[([\s\S]*)\]\([^)]*\)$/)
    if (linkMatch) text = unescapeLinkLabel(linkMatch[1])
  }
  // *(...관련)* 이탤릭 래핑
  if (/^\*[^*][\s\S]*\*$/.test(text) && block.text && /^\([^)]*조[^)]*관련\)$/.test(sanitizeText(block.text))) {
    text = text.slice(1, -1)
  }
  return text
}

// ─── 검증 diff ───────────────────────────────────────

/** 검증 비교용: 강제 줄바꿈은 편집본이 <br>, 다시 읽은 글이 줄이라 줄로 맞춘다 (글자 "\<br>" 는 그대로) */
export const breaksShown = (u: MdUnit): MdUnit => ({ ...u, raw: u.raw.replace(CELL_BR, "\n") })

/** 유닛 목록 diff → DiffResult (검증 리포트용) */
export function diffUnitLists(a: MdUnit[], b: MdUnit[]): DiffResult {
  // 다시 읽은 표에는 생략했던 끝 파이프가 붙는다. 셀 안의 이스케이프한 파이프는 그대로 비교한다.
  const comparable = (u: MdUnit) => {
    const raw = looseRaw(u.raw)
    return u.kind === "gfm-table" ? raw.split("\n").map(l => l.trimEnd().replace(/(?<!\\)\|$/, "").trimEnd()).join("\n") : raw
  }
  const left = a.map(comparable), right = b.map(comparable)
  const pairs = alignUnits(left, right)
  const stats = { added: 0, removed: 0, modified: 0, unchanged: 0 }
  const diffs: BlockDiff[] = []
  for (const [ai, bi] of pairs) {
    if (ai !== null && bi !== null) {
      if (left[ai] === right[bi]) { stats.unchanged++; continue }
      stats.modified++
      diffs.push({ type: "modified", before: unitToBlock(a[ai]), after: unitToBlock(b[bi]), similarity: normalizedSimilarity(a[ai].raw, b[bi].raw) })
    } else if (ai !== null) {
      stats.removed++
      diffs.push({ type: "removed", before: unitToBlock(a[ai]) })
    } else if (bi !== null) {
      stats.added++
      diffs.push({ type: "added", after: unitToBlock(b[bi]) })
    }
  }
  return { stats, diffs }
}

/** 글을 채운 1열 HTML 표(빈 입력 상자)를 다시 읽을 때 나오는 글 유닛으로 — 상자는 비어 있을 때만 표로 나온다. 유닛 수는 그대로 */
export function filledBoxesAsText(units: MdUnit[]): MdUnit[] {
  return units.map(u => {
    const rows = u.kind === "html-table" ? parseHtmlTable(u.raw) : null
    if (!rows?.length || rows.some(r => r.cells.length !== 1 || r.cells[0].colSpan > 1 || r.cells[0].rowSpan > 1)) return u
    const cells = rows.map(r => htmlCellInnerToLines(r.cells[0].inner))
    if (cells.some(c => c.hadNonText)) return u
    const table: IRTable = { rows: rows.length, cols: 1, hasHeader: false, cells: cells.map(c => [{ text: c.lines.join("\n"), colSpan: 1, rowSpan: 1 }]) }
    const text = splitMarkdownUnits(blocksToMarkdown([{ type: "table", table }]))
    return text.length === 1 ? text[0] : u
  })
}

function unitToBlock(u: MdUnit): IRBlock {
  return { type: "paragraph", text: u.raw }
}

// ─── 헬퍼 ────────────────────────────────────────────

function u8ToArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer
}

/** header.xml ZIP 엔트리 경로 해석 — 대부분 Contents/header.xml, manifest/스캔 fallback */
export async function resolveHeaderEntryName(zip: JSZip): Promise<string | null> {
  for (const p of ["Contents/header.xml", "header.xml"]) {
    if (zip.file(p)) return p
  }
  for (const mp of ["Contents/content.hpf", "content.hpf"]) {
    const f = zip.file(mp)
    if (!f) continue
    const xml = await readZipEntry(f, "text")
    const m = xml.match(/<opf:item\b[^>]*\bid="header"[^>]*\bhref="([^"]+)"/i)
      || xml.match(/<opf:item\b[^>]*\bhref="([^"]*header[^"]*\.xml)"/i)
    if (m) {
      let href = m[1]
      if (!href.startsWith("/") && !href.startsWith("Contents/")) href = "Contents/" + href
      if (zip.file(href)) return href
    }
  }
  const found = Object.keys(zip.files).find(n => /header\.xml$/i.test(n))
  return found ?? null
}

// 섹션 엔트리 해석은 hwpx-entries.ts로 이동 (session/filler 공용) — re-export로 하위 호환 유지
export { resolveSectionEntryNames } from "./hwpx-entries.js"
