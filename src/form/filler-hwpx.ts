/**
 * HWPX 원본 서식 유지 채우기 — section XML 오프셋 splice (v3.1, 바이트 보존)
 *
 * v3.0까지는 xmldom 전체 재직렬화 방식이라 변경하지 않은 영역도 속성 순서·
 * 공백·자기닫힘 표기가 바뀔 수 있었다. v3.1부터 patchHwpx와 동일한
 * source-map splice + ZIP in-place 재조립을 사용해, 변경 문단 외 XML과
 * 비변경 ZIP 엔트리를 1바이트도 건드리지 않는다.
 *
 * 전략 (v3.0과 동일, 적용 순서 보존):
 * 0. 인셀 패턴 — 체크박스 □→☑, 괄호 빈칸 (  )→(값)
 * 1. 인접 라벨-값 셀 — label | value. 칸 안 괄호 빈칸 (한자：  )→(한자：값) 은 행 차례로 값을 골라 두고 맨 나중에 적는다
 * 2. 헤더+데이터 행 — 첫 행이 전부 라벨이면 열 단위 매칭 (나중 쓰기 우선 — v3.0 동일)
 * 3. 인라인 "라벨: 값"과 고르기 줄(□ 예 □ 아니오) — 표 밖 본문/글상자/머리말·꼬리말·각주 문단
 *
 * 적용 범위는 v3.0과 동일하게 머리말/꼬리말 등 ctrl 내부 표·문단을 포함하고
 * (scan.orphanTables/excludedParagraphs), 셀 라벨 판정은 v3.0과 동일하게
 * 글상자(drawText) 문단을 제외한다. 패턴 매칭·범위 치환은 hp:t 연결 텍스트
 * (t-도메인) 좌표로 수행해 사이에 끼인 tab/br 요소를 건드리지 않는다.
 *
 * v3.0과의 의도적 차이: 인셀 패턴(전략 0)은 문단 단위로 매칭한다 — 문단
 * 경계에 걸친 패턴(극히 드묾)은 채우지 않는다.
 */

import JSZip from "jszip"
import { isLabelCell, isChoiceText, readableText, isColumnHeaderRow, isSubLabelBeside, isNameSubLabel, isDatePlaceholder, isItemHead, isUnitLabelBeside, singleColumnHeads, isInCellLabelRow, inCellLabel, joinLines } from "./recognize.js"
import { processChartRows } from "./process-chart.js"
import { bodyEnd, canFillInLabel, isBesideName, isGivenName, isGroupName, isTallHead, isDivider, isEndLead, isHangulSlot, isHangulValue, isHeadOverSlot, nameBlockCells, nameLine, keepReason, isBlankBelow, isBlankSlot, isGroupHeadBelow, isStackedHead, isPairOverBody, notUnderHead, isHeadPair, rowShapes, BlankPicker, settleKept, noteReplaced, type Kept } from "./keep.js"
import { fillClickHereInXml } from "./click-here.js"
import { KordocError, precheckZipSize } from "../utils.js"
import { normalizeLabel, labelNames, notePattern, findMatchingKey, normalizeValues, resolveUnmatched, isForeignLabel as isForeignLabelCell, isExplainedLabel, isOthersSign, isPrintedName, isNextSigner, ANNOTATION_BLANK_RE, ANNOTATION_ONLY_RE, scanInlineSegments, matchInlineSegment, clampSegmentEnd, signSlot, signKey, namedCells, CELL_COLON_RE, padInsertion, printedUnit, cellValueSlot, besideBlankSlot, inCellSlot, numberSlot, bareNumber, isAllLabelRow, isFilledPairs, pairValueCells, settleOverwrites, settleLeftover, ValueCursor, type FillValue , type FillInput, type Overwrite, type PatternFilled } from "./match.js"
import { checkMarks, fillInCellPatterns } from "./cell-patterns.js"
import { parenBlanks, blankNames, blankFill, withoutParenBlanks, isBlankOnly, beforeBlank, insideBlank, fillGap, textWidth } from "./paren-blank.js"
import type { FormField } from "../types.js"

import {
  scanSectionXml, buildParagraphSplices, plainSegments, segmentSplices, applySplices, paraTText, paraTextPureT, shownText,
  changedLinesegRemovalSplices, findElementEnd, decodeXmlEntities, paraTCharMap, buildMappedRangeSplices,
  type ScanParagraph, type ScanCell, type ScanTable, type SectionScan, type SpliceEdit,
} from "../roundtrip/source-map.js"
import { firstIndex } from "../shared/first-index.js"
import { patchZipEntries } from "../roundtrip/zip-patch.js"
import { refreshHwpxPreview } from "../roundtrip/preview-text.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { charPrBook, recolorRun, shownCharPr, type CharPrBook } from "../roundtrip/char-pr.js"
import { styleSplice, runOpenAt, EMPH_SUP, EMPH_SUB, EMPH_SCRIPT, EMPH_UNDERLINE, type InsertStyle } from "../roundtrip/inline-edit.js"

/** 채우기 결과 */
export interface HwpxFillResult {
  /** 채워진 HWPX 바이너리 */
  buffer: ArrayBuffer
  /** 실제 채워진 필드 목록 */
  filled: FormField[]
  /** 매칭 실패한 라벨 */
  unmatched: string[]
  /** 비치명 경고 (입력 라벨 정규화 충돌 등) — 없으면 생략 */
  warnings?: string[]
}

/** 문단별 편집 원장 — 전략들이 의도를 누적하고 마지막에 splice로 변환 */
interface ParaEditLedger {
  /** 문단 전체 재작성 (우선 — 설정되면 ranges 무시, 나중 쓰기 우선) */
  fullText?: string
  /** 매칭 도메인(paraTText ?? para.text) 좌표의 부분 치환 (start===end는 삽입) */
  ranges: Array<{ start: number; end: number; replacement: string }>
  /** 이 문단 편집과 연결된 filled 레코드 인덱스 — splice 실패 시 회수 */
  filledIdx: number[]
  /** 이 문단 편집과 연결된 매칭 키 — splice 실패 시 unmatched 복원용 */
  matchKeys: string[]
  /** 빈 값 칸에 쓸 때 글자 색을 맞출 이름표 글자 모양 id (빈 run 에 숨은 색은 서식에 보이지 않는다) */
  colorFrom?: string
}

/**
 * HWPX 원본을 직접 수정하여 서식 필드를 채움 — 스타일 100% 보존.
 *
 * @param hwpxBuffer 원본 HWPX 파일 버퍼
 * @param values 채울 값 맵 (라벨 → 값). 값이 배열이면 같은 라벨의 등장 순서대로
 *   하나씩 소진된다 — 2~30장 반복 양식·명부형 표(헤더+여러 데이터 행) 채우기용.
 *   문자열이면 모든 등장에 동일값 (두 번째 이후 등장은 빈 칸·첫 등장과 같은 견본 글일 때만, 열 머리 표는 첫 데이터 행만).
 * @returns HwpxFillResult
 */
export async function fillHwpx(
  hwpxBuffer: ArrayBuffer,
  values: Record<string, FillInput>,
  /** 이 정규화 라벨의 셀은 어떤 키로도 채우지 않음 — require_unique 2차에서 거부된
   *  라벨 셀이 접두사 매칭으로 남의 값에 오염되는 것을 차단 (sfill-2) */
  blockedLabels?: Set<string>,
): Promise<HwpxFillResult> {
  const u8 = new Uint8Array(hwpxBuffer)
  precheckZipSize(hwpxBuffer) // 파싱 경로와 같은 ZIP bomb 가드 — fill 은 parse 없이 직행할 수 있다
  const zip = await JSZip.loadAsync(hwpxBuffer)
  // v3.0과 동일한 글롭 — filler 매칭은 라벨 기반(국소적)이라 manifest 비등재
  // 섹션을 포함해도 안전하고, 빼면 그 섹션의 양식이 조용히 누락된다
  const sectionPaths = Object.keys(zip.files)
    .filter(name => /[Ss]ection\d+\.xml$/i.test(name))
    .sort()
  if (sectionPaths.length === 0) {
    throw new KordocError("HWPX에서 섹션 파일을 찾을 수 없습니다")
  }

  const warnings: string[] = []
  const normalizedValues = normalizeValues(values, warnings)
  const cursor = new ValueCursor(normalizedValues)
  // 글자 모양 책: 첨자 run 을 읽어 체크 상자·이름표 옆 첨자 주석을 IR 처럼 태그로 보고, 첨자 run 자리에 쓴 값은 첨자 아닌 글자 모양으로
  const headerName = zip.file("Contents/header.xml") ? "Contents/header.xml" : Object.keys(zip.files).find(n => /header\.xml$/i.test(n))
  const headerXml = headerName ? await readZipEntry(zip.file(headerName)!, "text") : undefined
  const book = headerXml !== undefined ? charPrBook(headerXml) : undefined
  /** 새 값은 첨자 비트만 끈 글자 모양으로 (그 밖 run 서식은 그대로) */
  const plainValue = (n: number): InsertStyle | undefined => book && {
    flags: new Array<number>(n).fill(0), known: EMPH_SCRIPT, flagsOf: id => book.flagsOf(id), variant: (id, f) => book.variant(id, f),
  }
  const matchedLabels = new Set<string>()
  /** splice 실패 회수를 위해 null 자리표시 허용 — 마지막에 filter */
  const filled: Array<FormField | null> = []
  /** 같은 칸을 뒤 키가 다시 써서 filled 에서 뺀 기록 */
  const overwrites: Overwrite[] = []
  /** splice 실패로 회수된 키 / 성공 적용된 키 — unmatched 복원 판단용 */
  const failedKeys = new Set<string>()
  const succeededKeys = new Set<string>()
  const replacements = new Map<string, Uint8Array>()
  const encoder = new TextEncoder()

  // ── 전략 F: 누름틀(CLICK_HERE) 우선 매칭 — 표준 서식(기안문 등) 지원 ──
  // 필드 name과 정규화 정확 일치한 키는 여기서 채워지고 라벨 매칭에서 제외된다
  // (누름틀은 서식 제작자의 명시적 계약이라 라벨 추정보다 우선).
  // 모든 섹션을 먼저 훑은 뒤에 키를 제거해야 섹션2+의 동명 누름틀이 굶지 않는다.
  const sectionXmls = new Map<string, string>()
  /** 누름틀을 채운 섹션 → 고친 자리(채운 xml 좌표) */
  const fieldModified = new Map<string, number[]>()
  const fieldMatchedKeys = new Set<string>()
  for (const p of sectionPaths) {
    const xml = await readZipEntry(zip.file(p)!, "text")
    const outcome = fillClickHereInXml(xml, cursor, blockedLabels)
    sectionXmls.set(p, outcome.xml ?? xml)
    if (outcome.xml !== null) fieldModified.set(p, outcome.changedAt)
    for (const f of outcome.filled) filled.push(f)
    for (const k of outcome.matchedKeys) fieldMatchedKeys.add(k)
  }
  for (const k of fieldMatchedKeys) {
    matchedLabels.add(k)
    normalizedValues.delete(k)
  }

  const scans = sectionPaths.map((p, si) => scanSectionXml(sectionXmls.get(p)!, si, true))
  /** 라벨/값 판정용 칸 글: 글상자를 빼고 문단을 구분자 없이 잇는다(v3.0 extractCellText 와 같다). 자간 맞춤용 빈칸 여럿은 읽은 글(IR)처럼 하나로 본다:
   *  줄 앞뒤 빈칸도 뺀다: "과징금 ⏎또는 ⏎과태료⏎(원)" 이 세 어절로 보여 두 단 머리가 풀리고 "사건번호" 값이 옆 머리를 덮었다.
   *  겹쳐 쓴 번호("⑫" = 원 안에 12)도 읽은 글처럼 넣는다: 빠뜨리면 번호 붙은 옆 머리를 값 칸으로 보았다.
   *  종전엔 빈칸까지 세어 30자가 넘는 이름표("주소      (전화번호       )")를 이름표로 못 읽었다. 칸마다 열 번쯤 보므로 한 번만 만들어 적어 둔다 */
  const cellText = (cell: ScanCell, xml: string): string =>
    (cell.text ??= readableText(joinLines(cell.paragraphs.filter(p => !p.inTextbox).map(p => p.drawn ? shownText(p) : paraTText(p, xml) ?? p.text).join("\n").replace(/ {2,}/g, " ").replace(/ ?\n ?/g, "\n")).replace(/ {2,}/g, " ")))
  // 문서에 이름이 꼭 같은 칸·인라인 이름표가 있는 키는 앞부분 맞춤을 하지 않는다 (52차). 모든 섹션을 먼저 훑는다
  for (let si = 0; si < scans.length; si++) {
    const xml = sectionXmls.get(sectionPaths[si])!
    const inline = (p: ScanParagraph): string[] =>
      scanInlineSegments(paraTText(p, xml) ?? p.text).flatMap(seg => (seg.extLabel !== undefined ? [seg.label, seg.extLabel] : [seg.label]))
    for (const table of collectAllTables(scans[si])) {
      for (const row of table.rows) {
        for (const cell of row) {
          const paras = cell.paragraphs.filter(p => !p.inTextbox), t = cellText(cell, xml)
          cursor.addDocLabels([t, withoutParenBlanks(t), ...paras.flatMap(inline), ...blankNames(t)])
        }
      }
    }
    for (const para of [...scans[si].bodyParagraphs, ...scans[si].excludedParagraphs]) cursor.addDocLabels(inline(para))
  }
  /** 덮지 않아 넣지 못한 자리 (keepReason) */
  const kept: Kept[] = []
  // 문서 어딘가에 제 칸(표 라벨 칸·인라인 "라벨:")이 있는 스칼라 키는 어노테이션 빈칸 "(전화번호: )" 으로 채우지 않는다.
  // 법령 서식은 설계자·시공자·감리자 칸마다 "(전화번호: )" 를 두어 신고인 전화번호가 남의 칸 네 곳에 들어갔다 (착공신고서)
  const annotationSkip = new Set<string>()
  for (let si = 0; si < scans.length; si++) {
    const xml = sectionXmls.get(sectionPaths[si])!
    for (const table of collectAllTables(scans[si])) {
      for (const row of table.rows) {
        for (const cell of row) {
          const t = withoutParenBlanks(cellText(cell, xml))
          if (!isLabelCell(t) || ANNOTATION_BLANK_RE.test(t)) continue // 어노테이션 빈칸 칸 자신은 제 칸이 아니다
          const key = findMatchingKey(normalizeLabel(t), cursor, t)
          if (key !== undefined && !cursor.isArray(key)) annotationSkip.add(key)
        }
      }
    }
    for (const para of scans[si].bodyParagraphs) {
      for (const seg of scanInlineSegments(paraTText(para, xml) ?? para.text)) {
        const key = matchInlineSegment(seg, cursor, blockedLabels)?.key
        if (key !== undefined && !cursor.isArray(key)) annotationSkip.add(key)
      }
    }
  }
  /** 채운 칸 좌표(FormField.target)용 표 번호 — 섹션을 이어 문서 순서(XML 위치)로 매긴다. 채우는 순서와는 무관. 머리말·꼬리말·각주 안 표는 읽은 블록에
   *  없으므로 본문 표 뒤 번호를 준다: 종전엔 머리말에 표가 있으면 그 뒤 표가 모두 하나씩 밀려 parse·extractTables 의 번호와 어긋났다 */
  const tableNo = new Map<ScanTable, number>()
  for (const part of ["tables", "orphanTables"] as const) for (const scan of scans) {
    for (const t of collectTables(scan[part]).sort((a, b) => a.start - b.start)) tableNo.set(t, tableNo.size)
  }

  for (let si = 0; si < sectionPaths.length; si++) {
    const xml = sectionXmls.get(sectionPaths[si])!
    const scan = scans[si]

    const ledger = new Map<ScanParagraph, ParaEditLedger>()
    const led = (p: ScanParagraph): ParaEditLedger => {
      let l = ledger.get(p)
      if (!l) ledger.set(p, (l = { ranges: [], filledIdx: [], matchKeys: [] }))
      return l
    }

    /** 매칭/치환 좌표 도메인 텍스트 — t-도메인 우선, 엔티티 포함 시 para.text */
    const matchText = (p: ScanParagraph): string => paraTText(p, xml) ?? p.text
    /** 라벨/값 판정용 셀 텍스트 */
    const cellLabelText = (cell: ScanCell): string => cellText(cell, xml)
    /** 한 문단 안에서 줄을 나눈 "이름⏎(설명)"에서 이름이 끝나는 자리. 스캔한 글은 줄바꿈이 빈칸이라 한 줄로 보인다(블록은 두 줄이다) */
    const noteBreak = (p: ScanParagraph): number | undefined =>
      /<(?:\w+:)?(?:lineBreak|br)\b/.test(xml.slice(p.start, findElementEnd(xml, p.start))) ? /(?<!\s)\s+[(（][^()（）]+[)）]\s*$/.exec(matchText(p))?.index : undefined
    /** 값 자리 판정용 칸 문단 글 (keepReason) */
    const cellLines = (cell: ScanCell): string[] => cell.paragraphs.filter(p => !p.inTextbox).flatMap(p => {
      const text = matchText(p), at = noteBreak(p)
      return at === undefined ? [text] : [text.slice(0, at), text.slice(at).trim()]
    })
    /** 칸의 양식 선택 상자·라디오 단추 이름. 글이 개체에만 있어 칸 글로는 빈칸으로 보인다: 종전엔 상자 옆에 값을 덧붙였다("☐ 공개☐ 비공개공개") */
    const formBoxes = (cell: ScanCell): string[] => cell.tables.length ? [] : cell.paragraphs.filter(p => !p.inTextbox).flatMap(p =>
      [...xml.slice(p.start, findElementEnd(xml, p.start)).matchAll(/<(?:\w+:)?(?:checkBtn|radioBtn)\b((?:"[^"]*"|[^">])*)>/g)].map(m => decodeXmlEntities(/\bcaption="([^"]*)"/.exec(m[1])?.[1] ?? "").trim()))
    /** 그림이 든 칸인가. 칸 글로는 빈칸으로 보인다(읽은 블록은 "![image](…)" 로 본다) */
    const hasPicture = (cell: ScanCell): boolean => cell.paragraphs.some(p => /<(?:\w+:)?pic\b/.test(xml.slice(p.start, findElementEnd(xml, p.start))))
    /** 문단 안 hp:t 의 run 글자 모양이 가진 강조 비트 */
    const flagsAt = (p: ScanParagraph, pos: number): number => {
      const id = /\bcharPrIDRef="(\d{1,10})"/.exec(runOpenAt(xml, p, pos)?.tag ?? "")?.[1]
      return (id !== undefined ? book?.flagsOf(id) : undefined) ?? 0
    }
    /**
     * 첨자 run 글을 <sup>·<sub> 로 감싼 글(IR 글과 같은 표기)과 그 좌표 → t-도메인 좌표. 인셀 패턴·인라인 이름표가 "□<sup>주</sup>신규"·
     * "신청인<sup>1)</sup>:" 의 첨자 주석을 가린다(종전엔 "□주신규"·"신청인1):" 로 읽어 못 채웠다). 첨자 run 이 없거나 엔티티 문단이면 null
     */
    const scripted = (p: ScanParagraph): { text: string; raw: (i: number) => number } | null => {
      if (!book || paraTText(p, xml) === null) return null
      const live = p.tRanges.filter(t => !t.selfClosing && t.contentEnd > t.contentStart)
      const kinds = live.map(t => {
        const f = flagsAt(p, t.contentStart)
        return f & EMPH_SUP ? "sup" : f & EMPH_SUB ? "sub" : ""
      })
      if (!kinds.some(Boolean)) return null
      let text = "", n = 0
      const at: number[] = []
      const put = (s: string, raw: boolean): void => { for (let i = 0; i < s.length; i++) { at.push(n); text += s[i]; if (raw) n++ } }
      live.forEach((t, k) => {
        if (kinds[k]) put(`<${kinds[k]}>`, false)
        put(xml.slice(t.contentStart, t.contentEnd), true)
        if (kinds[k]) put(`</${kinds[k]}>`, false)
      })
      return { text, raw: i => (i < at.length ? at[i] : n) }
    }

    /** 문단 글을 run 글자 모양의 밑줄 여부와 함께 hp:t 마다 나눈 것(t-도메인 [a, b)). 엔티티 문단이면 빈 목록 */
    const linesOf = (p: ScanParagraph): LinedSegment[] => {
      if (!book || paraTText(p, xml) === null) return []
      let n = 0
      return p.tRanges.filter(t => !t.selfClosing && t.contentEnd > t.contentStart)
        .map(t => ({ a: n, b: n += t.contentEnd - t.contentStart, lined: !!(flagsAt(p, t.contentStart) & EMPH_UNDERLINE) }))
    }
    const linedSegments = new Map<ScanParagraph, LinedSegment[]>()

    /**
     * 이름표와 값 자리 사이 [from, to)(t-도메인)의 빈칸 가운데 밑줄 그은 run 의 빈칸("성명: ______ (인)" 을 밑줄 글자 모양으로 그린 것).
     * 이름표까지 밑줄이면 줄 전체 밑줄이라 보지 않는다
     */
    const underlinedBlank = (p: ScanParagraph, from: number, to: number): [number, number] | null => {
      if (from < 1 || to - from < 2) return null
      let segs = linedSegments.get(p)
      if (!segs) linedSegments.set(p, (segs = linesOf(p)))
      let blank: [number, number] | null = null
      for (let k = firstIndex(segs, s => s.b >= from); k < segs.length && segs[k].a < to; k++) {
        const { a, b, lined } = segs[k]
        if (!lined) { if (blank && blank[1] - blank[0] >= 2) break; blank = null; continue }
        if (a < from && b >= from) return null
        const s = Math.max(a, from), e = Math.min(b, to)
        if (s < e) blank = blank && blank[1] === s ? [blank[0], e] : [s, e]
      }
      return blank && blank[1] - blank[0] >= 2 ? blank : null
    }

    // 표 수집 — 문서 순서 DFS (중첩표 + 머리말 등 ctrl 내부 고아 표 포함)
    const allTables = collectAllTables(scan)
    // 전용 글자 화살표는 그대로 본다: 표준 화살표로 바꾸면 "편입되는 지역 → 편입받는 지역" 입력란 줄이 절차 그림이 된다 (processChartMap 과 같다)
    const process = processChartScan(scan, cell => cellLines(cell).join("\n"))
    /** 값을 쓴 칸의 격자 좌표 — 칸 주소가 없으면 스캔 순번으로 */
    const targetOf = (table: ScanTable, cell: ScanCell, rowIdx: number, colIdx: number) =>
      ({ table: tableNo.get(table)!, row: cell.rowAddr ?? rowIdx, col: cell.colAddr ?? colIdx })

    /** 문단 글 안에서 채운 것을 원장에 적는다. 바뀐 자리마다 치환 — 나머지 run 서식 보존 */
    const noteEdits = (para: ScanParagraph, tagged: ReturnType<typeof scripted>, { matches, edits }: ReturnType<typeof checkMarks>, target?: FormField["target"]): void => {
      const l = led(para)
      for (const e of edits) l.ranges.push(tagged ? { ...e, start: tagged.raw(e.start), end: tagged.raw(e.end) } : e)
      for (const m of matches) {
        l.filledIdx.push(filled.length)
        l.matchKeys.push(m.key)
        filled.push({ label: m.label, value: m.value, row: -1, col: -1, key: m.key, ...(target ? { target } : {}) })
      }
    }

    // ── 전략 0: 인셀 패턴. 표의 행마다 그 행의 이름표(전략 1)보다 먼저 ──
    const patternApplied: PatternFilled<ScanCell> = new Map()
    const fillPatterns = (table: ScanTable, ri: number): void => {
      for (const [ci, cell] of table.rows[ri].entries()) {
        for (const para of cell.paragraphs) {
          if (ledger.get(para)?.fullText !== undefined) continue
          const tagged = scripted(para)
          const text = tagged?.text ?? matchText(para)
          const result = fillInCellPatterns(text, cursor, matchedLabels, blockedLabels)
          if (!result) continue
          noteEdits(para, tagged, result, targetOf(table, cell, ri, ci))
          notePattern(patternApplied, cell, result.matches.map(m => m.key))
        }
      }
    }

    /** 괄호 빈칸에 적을 글. 값은 표의 행 차례로 고르고(배열 값이 문서 차례로 들어간다) 원장에는 전략 3 뒤에 옮긴다: 그동안 칸 판정은 채우기 전 글로 한다 */
    const blankEdits: Array<{ para: ScanParagraph; start: number; end: number; replacement: string; idx: number; key: string }> = []
    const blanks = new BlankPicker(cursor, matchedLabels, annotationSkip, blockedLabels)
    /** 칸의 괄호 빈칸("(한자：    )"·"주소⏎(전화번호 :    )")마다 값을 고른다. head: 열 머리 행이라 이름표에 딸린 괄호의 값 자리는 아래 칸이다 */
    const fillBlanks = (table: ScanTable, rowIdx: number, colIdx: number, head = false): void => {
      const cell = table.rows[rowIdx][colIdx]
      for (const para of cell.paragraphs) {
        const text = matchText(para), items = parenBlanks(text).flatMap(b => b.items)
        if (!items.length) continue
        const beside = table.rows[rowIdx][colIdx + 1] as ScanCell | undefined, below = table.cellByAnchor.get(`${(cell.rowAddr ?? NaN) + cell.rowSpan},${cell.colAddr}`)
        const place = { own: para.inTextbox ? "" : withoutParenBlanks(cellLabelText(cell)), head, beside: beside && cellLines(beside), below: below && cellLines(below) }
        blanks.pick(place, items, (i, key, value) => {
          blankEdits.push({ para, ...trimEdit(text, items[i].at, items[i].end, blankFill(items[i], value)), idx: filled.length, key })
          filled.push({ label: items[i].name, value, row: -1, col: -1, key, target: targetOf(table, cell, rowIdx, colIdx) })
        })
      }
    }

    /** 값 칸 쓰기 (전략 1·2, 나중 쓰기 우선은 v3.0 replaceCellText 와 같다). 앞서 이 칸에 쓴 값은 덮이므로 그 기록을 filled 에서 빼
     *  overwrites 로 옮긴다. 칸 끝 날인·단위와 칸 안 이름표는 두고 값 자리만 바꾼다 (cellValueSlot) */
    const writeCell = (cell: ScanCell, value: string, record: FormField, labelCell?: ScanCell): void => {
      for (const p of cell.paragraphs) {
        const l = ledger.get(p)
        if (!l) continue
        for (const idx of l.filledIdx) {
          const prev = filled[idx]
          if (prev) overwrites.push({ prev, by: record })
          filled[idx] = null
        }
        l.fullText = undefined
        l.colorFrom = undefined
        l.ranges = []
        l.filledIdx = []
        l.matchKeys = []
      }
      const paras = cell.paragraphs.filter(p => !p.inTextbox), lines = paras.filter(p => matchText(p).trim())
      // 괄호 빈칸이 든 칸은 그 앞 글("홍길동 (한자:    )" 의 이름)만 바꾼다. "(전화번호:    )" 뿐이면 그 위 빈 줄이나 괄호 앞 빈칸이 값 자리다
      const own = lines.filter(p => !isBlankOnly(matchText(p))), line = own.length ? own[0] : lines[0], above = !own.length && line && line !== paras[0]
      const text = line ? matchText(line) : "", slot = !line || own.length > 1 || above ? null : cellValueSlot(text) ?? besideBlankSlot(text, own.length < lines.length)
      if (slot) {
        const l = led(line)
        l.ranges.push({ start: slot.start, end: slot.end, replacement: slot.fill(value) })
        l.filledIdx.push(filled.length)
        l.matchKeys.push(record.key!)
      } else {
        const l0 = led(above ? paras[0] : cell.paragraphs[0])
        l0.fullText = value
        // 빈 칸의 빈 run 에 서식에서 보이지 않던 색(파랑·빨강)이 남은 공개 서식이 있다(별지 268개 중 33개): 값은 이름표 글자 색으로
        if (own.length === 0 && labelCell) l0.colorFrom = shownCharPr(labelCell, xml)
        l0.filledIdx.push(filled.length)
        l0.matchKeys.push(record.key!)
        for (let k = 1; k < cell.paragraphs.length && !above; k++) led(cell.paragraphs[k]).fullText = ""
      }
      filled.push(noteReplaced(record, slot ? [text.slice(slot.start, slot.end)] : own.map(matchText)))
    }

    // 표마다 한 번만 구하는 것. 칸마다 표를 다시 훑으면 칸 수의 제곱이다: 6만 칸 명부 표 하나에 10초
    const colsOf = perTable(tableCols), besideOf = perTable(t => edgeNeighbors(t, colsOf(t))), rowsOf = perTable(cellRows), edgesOf = perTable(rowEdges)
    /** 칸의 폭. 어느 칸도 시작하지 않는 표 끝 열은 세지 않는다 (tableCols) */
    const widthOf = (table: ScanTable, cell: ScanCell): number => Math.min(cell.colSpan, colsOf(table) - (cell.colAddr ?? 0))
    const isForeignLabel = (text: string): boolean => isForeignLabelCell(text, cursor)
    const laterOk = (key: string, current: string): boolean => cursor.laterOk(key, current)
    const markFirst = (key: string, current: string): void => cursor.markFirst(key, current)
    /** 대장·명단의 열 머리 아래 빈 칸에 쓴다(isHeadOverSlot). 배열은 아래로 이어지는 같은 폭의 빈 칸에 차례로. tall: 옆 칸보다 높은 이름표. 쓴 자리가 있으면 true */
    const fillUnderHead = (table: ScanTable, head: ScanCell, labelText: string, key: string, colIdx: number, tall = false): boolean => {
      const edge = head.rowAddr === undefined || head.colAddr === undefined ? undefined : edgesOf(table).get(head.rowAddr + head.rowSpan)
      const placed = (c: ScanCell) => ({ col: c.colAddr!, colSpan: c.colSpan, lines: cellLines(c) })
      if (!edge || (!cursor.isArray(key) && matchedLabels.has(key)) || !isHeadOverSlot(head.colAddr!, edge.over.map(placed), edge.under.map(placed)) || (tall && !isTallHead(edge.over.map(placed)))) return false
      const below = (c: ScanCell) => table.cellByAnchor.get(`${c.rowAddr! + c.rowSpan},${head.colAddr}`)
      let wrote = false
      for (let c = below(head); c && c.colSpan === head.colSpan && c.paragraphs.length > 0 && c.tables.length === 0 && isBlankBelow(cellLines(c)) && !formBoxes(c).length && !hasPicture(c) && cursor.available(key); c = below(c)) {
        const value = cursor.consume(key)!, rowIdx = rowsOf(table).get(c)!
        matchedLabels.add(key)
        markFirst(key, "")
        writeCell(c, value, { label: labelText.trim().replace(/[:：]\s*$/, ""), value, row: rowIdx, col: colIdx, key, target: targetOf(table, c, rowIdx, table.rows[rowIdx].indexOf(c)) }, head)
        wrote = true
        if (!cursor.isArray(key)) break
      }
      return wrote
    }

    /** 칸 안 라벨(법령 서식 "건축주"·"전화번호" 넓은 칸): 옆이 값 칸이 아니면 라벨 칸 안, 라벨 뒤에 값을 적는다. 괄호 빈칸이 딸렸으면
     *  ("주소      (전화번호       )") 이름과 괄호 사이다. 스칼라는 첫 등장만 (설계자·시공자 칸의 같은 라벨은 남의 칸). 쓴 자리가 있으면 true */
    const fillInLabelCell = (table: ScanTable, cell: ScanCell, labelText: string, key: string, rowIdx: number, colIdx: number, stacked: boolean, upper: boolean): boolean => {
      if (!upper && !labelNames(cellLabelText(cell)).includes(key)) return false // 이름이 앞부분만 같은 칸 안에는 쓰지 않는다 (52차)
      if (!cursor.isArray(key) && matchedLabels.has(key)) return false
      const paras = cell.paragraphs.filter(p => !p.inTextbox && matchText(p).trim() && !isBlankOnly(matchText(p)))
      if (cell.tables.length > 0 || nameLine(paras.map(matchText)) === undefined) return false // 서명란 줄은 날인 표시 앞이 값 자리다 (전략 3)
      // 넓은 칸(두 칸 이상)이거나 행의 오른쪽 끝 칸: 「인적사항」 옆 「성명(법인명 또는 사업자명)」처럼 이름만 있는 끝 칸은 이름 뒤가 값 자리다
      if (widthOf(table, cell) < 2 && !stacked && !(isRightmost(colsOf(table), cell) && hasRowHead(besideOf(table), cell, (c, reaches) => (reaches || isChoiceText(cellLabelText(c))) && isEndLead(c, cellLabelText(c))))) return false
      const l = led(paras[0])
      if (l.fullText !== undefined || l.ranges.length > 0) return false
      const value = cursor.consume(key)
      if (value === undefined) return false
      const text = matchText(paras[0]), gap = beforeBlank(text), note = noteBreak(paras[0])
      if (gap?.beside) {
        // 이름표 끝 글자부터 바꿔 값이 이름표 글자 모양을 받는다(괄호 앞 빈칸은 괄호의 작은 글자인 서식이 있다). 첨자 주석으로 끝나는 이름표는 두고 뒤에 적는다
        const e = fillGap(text, gap.start, gap.end, value), from = scripted(paras[0]) ? gap.start : gap.start - 1
        l.ranges.push({ start: from, end: e.end, replacement: text.slice(from, gap.start) + e.replacement })
      } else l.ranges.push({ start: note ?? gap?.start ?? text.trimEnd().length, end: note ?? gap?.end ?? text.length, replacement: " " + value })
      l.filledIdx.push(filled.length)
      l.matchKeys.push(key)
      matchedLabels.add(key)
      markFirst(key, labelText)
      filled.push({ label: labelText.trim().replace(/[:：]\s*$/, ""), value, row: rowIdx, col: colIdx, key, target: targetOf(table, cell, rowIdx, colIdx) })
      return true
    }

    /** 「증 제      호」 번호 자리: 이름표 칸 안의 제와 호 사이가 값 자리다. 옆 칸(토지출입증은 사진 자리 위 빈 칸)에 쓰지 않는다.
     *  값에 「제 … 호」가 붙어 오면 떼고 번호만 넣는다. 쓴 자리가 있으면 true */
    const fillNumberSlot = (table: ScanTable, cell: ScanCell, labelText: string, key: string, rowIdx: number, colIdx: number): boolean => {
      const paras = cell.paragraphs.filter(p => !p.inTextbox && matchText(p).trim())
      if (paras.length !== 1 || cell.tables.length > 0) return false
      const text = matchText(paras[0])
      const slot = numberSlot(text)
      if (!slot) return false
      if (key !== normalizeLabel(labelText)) return false
      if (!cursor.isArray(key) && matchedLabels.has(key)) return true
      const l = led(paras[0])
      if (l.fullText !== undefined || l.ranges.length > 0) return true
      const value = cursor.consume(key)
      if (value === undefined) return true
      const bare = bareNumber(value)
      l.ranges.push({ start: slot.start, end: slot.end, replacement: slot.fill(bare) })
      l.filledIdx.push(filled.length)
      l.matchKeys.push(key)
      matchedLabels.add(key)
      markFirst(key, labelText)
      filled.push({ label: labelText.trim(), value: bare, row: rowIdx, col: colIdx, key, target: targetOf(table, cell, rowIdx, colIdx) })
      return true
    }

    /** 칸 안 이름표 줄의 칸("성명(한글):"): 이름이 키와 꼭 같으면 쌍점 뒤에 값을 적는다(이미 든 값은 바꾼다). 스칼라는 첫 등장만 (filler.ts
     *  fillInCellLabels 와 같은 규칙). 인라인 이름표 읽기(전략 3)는 쌍점 앞이 글자인 이름만 읽어 괄호로 끝나는 이름을 못 채운다 */
    const fillInCellColon = (table: ScanTable, cell: ScanCell, rowIdx: number, colIdx: number): void => {
      const paras = cell.paragraphs.filter(p => !p.inTextbox && matchText(p).trim())
      if (paras.length !== 1 || cell.tables.length > 0) return
      const text = matchText(paras[0])
      const name = inCellLabel(text)
      const key = name === undefined ? "" : normalizeLabel(name)
      if (!key || blockedLabels?.has(key) || !cursor.has(key) || (!cursor.isArray(key) && matchedLabels.has(key))) return
      const l = led(paras[0]), slot = inCellSlot(text.trimEnd()), end = slot.end === text.trimEnd().length ? text.length : slot.end
      if (l.fullText !== undefined || l.ranges.some(r => r.start < end && slot.start < r.end)) return
      const current = text.slice(slot.start, end), target = targetOf(table, cell, rowIdx, colIdx), why = keepReason([current], false)
      if (why) { kept.push({ key, label: name!, text: current, reason: why, where: "뒤", target }); return } // 고르기 칸("성별: □ 남 □ 여")
      const value = cursor.consume(key)
      if (value === undefined) return
      l.ranges.push({ start: slot.start, end, replacement: slot.fill(value) })
      l.filledIdx.push(filled.length)
      l.matchKeys.push(key)
      matchedLabels.add(key)
      markFirst(key, current)
      filled.push(noteReplaced({ label: name!, value, row: rowIdx, col: colIdx, key, target }, [current]))
    }
    // ── 전략 1 + 2: 표 단위 인터리브 (v3.0 DOM 버전과 동일 순서) ──
    for (const table of allTables) {
      const spans = (row: ScanCell[]) => row.map(c => ({ text: cellLabelText(c), colSpan: c.colSpan }))
      /** 값 칸 없이 쌓은 이름 칸: 이름 뒤가 값 자리다 */
      const names = nameBlockCells(table.rows.flatMap(row => row.flatMap(cell => cell.rowAddr === undefined || cell.colAddr === undefined ? [] : [{ row: cell.rowAddr, col: cell.colAddr, cell }])), cellLabelText)
      const firstRowAllLabels = table.rows.length >= 2 && table.rows[0].length > 0 && table.rows[0].every(cell => {
        const t = cellLabelText(cell).trim()
        return t.length > 0 && t.length <= 20 && isLabelCell(t) && !names.has(cell)
      }) && !isPairOverBody(spans(table.rows[0]), spans(table.rows[1]))
      // 열 머리 행: 라벨이 위, 값이 아래 (표 가운데 구역마다 머리 행이 다시 나오는 신청서·왼쪽 구역 라벨 rowSpan 포함).
      // 인식(extractFormSchema)과 같은 규칙. 이 행은 옆 칸으로 채우지 않는다: 옆 칸은 다음 머리다
      const headerRows = new Set<number>()
      for (let r = 0; r + 1 < table.rows.length; r++) {
        const heads = table.rows[r].filter(c => c.rowSpan <= 1)
        const below = heads.map(h => table.rows[r + 1].find(c => c.colAddr === h.colAddr))
        if (isColumnHeaderRow(heads.map(cellLabelText), below.map(b => (b ? cellLabelText(b) : undefined)))) headerRows.add(r)
      }
      // 첫 행이 전부 라벨 + 둘째 행 첫 셀이 라벨 아님: 헤더 이웃 셀("품명"→"규격") 오염 방지 (IR 경로 isHeaderDataTable과 동일 규칙)
      const skipRows = new Set(headerRows)
      if (firstRowAllLabels) {
        const d0 = table.rows[1][0]
        if (d0 === undefined || !isLabelCell(cellLabelText(d0)) || isDatePlaceholder(cellLabelText(d0))) skipRows.add(0) // "년 월 - 년 월" 자리표시는 값 칸 (#146)
      }
      // 2단 머리(#146): 열 머리 행 바로 위 행이 전부 라벨이고, 그 행 칸이 머리 행까지 내려오는 세로 병합("기 간"·"근 무 처")이거나
      // 묶음 가로 병합("담당업무" → "분야"·"내용")뿐이면 두 행이 한 머리 덩어리다. 세로 병합 칸도 열 머리로 보고, 위 행은 옆 칸
      // 채우기에서 뺀다 — 종전엔 세로 병합 열을 못 채우고 "근무처" 값이 옆 묶음 머리 "담당업무" 칸에 들어갔다
      const spanHeads = new Map<number, ScanCell[]>()
      for (const h of headerRows) {
        const above = table.rows[h - 1], at = table.rows[h][0]?.rowAddr
        if (!above?.length || at === undefined) continue
        const reaches = (c: ScanCell) => c.rowSpan > 1 && c.rowAddr !== undefined && c.rowAddr + c.rowSpan - 1 === at
        const fits = (c: ScanCell) => reaches(c) || (c.rowSpan === 1 && c.colSpan > 1) || (!c.colAddr && c.rowSpan > 2) // 왼쪽 끝 행 머리("토지에 관한 사항")는 있어도 된다
        if (!above.every(c => (isLabelCell(cellLabelText(c)) || isItemHead(cellLabelText(c))) && fits(c)) || !above.some(reaches)) continue
        spanHeads.set(h, above.filter(reaches))
        skipRows.add(h - 1)
      }

      // 1열 표: 이름표 아래 빈 행이 값 자리 (singleColumnHeads, 인식과 같은 규칙). 종전엔 첫 행 이름표만 채웠다
      const singleHeads = table.rows.length >= 2 && table.rows.every(row => row.length === 1 && row[0].colSpan === table.rows[0][0].colSpan)
        ? singleColumnHeads(table.rows.map(row => cellLabelText(row[0]))) : []
      // 칸마다 제 이름표와 쌍점이 있는 줄: 열 머리 행(아래가 값 자리)이 아니면 칸 안 쌍점 뒤가 값 자리
      const inCellRows = new Set(table.rows.filter((row, r) => !skipRows.has(r) && isInCellLabelRow(row.map(cellLabelText)) && isInCellLabelRow(row.map(c => cellLines(c).join("\n")))))

      // 이름표·값·이름표·값 꼴 표의 값 열 칸은 이름표가 아니다 (pairValueCells, 인식과 같은 규칙). 병합 없는 고른 격자만
      const grid = table.rows.every(row => row.every(c => c.rowSpan <= 1 && c.colSpan <= 1)) ? table.rows.map(row => row.map(cellLabelText)) : []
      const pairValues = pairValueCells(grid), filledPairs = isFilledPairs(grid, pairValues)

      /** 열 머리 이름마다 처음 나온 머리 행 (headedAbove) */
      const firstHeads = new Map<string, number>()
      for (const h of headerRows) for (const c of table.rows[h]) {
        const key = normalizeLabel(withoutParenBlanks(cellLabelText(c)))
        firstHeads.set(key, Math.min(h, firstHeads.get(key) ?? h))
      }
      /** 위쪽 열 머리 행에 같은 이름이 있으면 그 아래 칸이 값 자리다(전략 2): 표 가운데 이름표 행의 칸 안에 먼저 적지 않는다 */
      const headedAbove = (key: string, rowIdx: number): boolean => (firstHeads.get(key) ?? rowIdx) < rowIdx

      /** 처리 절차 그림 행(processChartRows)은 격자 행 번호로 본다 */
      const inProcess = (rowIdx: number): boolean => process.get(table)?.has(table.rows[rowIdx]?.[0]?.rowAddr ?? rowIdx) ?? false
      /** "성 명" 옆 "한글" 칸 → 윗이름의 키 (isHangulSlot) */
      const hangul = new Map<ScanCell, string>()
      /** 같은 이름의 대장 줄 아래에 쌓은 이름 칸("신고인 | 성명"): 대장 줄을 채운 뒤에 적어야 배열 값이 문서 차례로 들어간다 */
      const afterHeads: Array<() => boolean> = []
      // 전략 1: 인접 라벨-값 셀
      for (let rowIdx = 0; rowIdx < table.rows.length; rowIdx++) {
        fillPatterns(table, rowIdx)
        const cells = table.rows[rowIdx], blanksOnly = (head: boolean): void => cells.forEach((_, i) => fillBlanks(table, rowIdx, i, head))
        if (skipRows.has(rowIdx) || inProcess(rowIdx)) { blanksOnly(skipRows.has(rowIdx)); continue }
        // 칸마다 제 이름표와 쌍점이 있는 줄("성명: | 생년월일:")은 칸 안 쌍점 뒤가 값 자리다: 옆 칸에 쓰지 않는다
        if (inCellRows.has(cells)) {
          for (let colIdx = 0; colIdx < cells.length; colIdx++) fillInCellColon(table, cells[colIdx], rowIdx, colIdx)
          blanksOnly(false)
          continue
        }
        // 칸이 모두 이름표인 행: 옆 칸은 다음 머리라 값 칸이 아니다(isAllLabelRow). 첫 행이면 열 머리라 아래 전략 2 가 머리 아래 칸에
        // 쓰고, 표 가운데 행이면 칸 안 라벨 채우기만 한다("신청인 | 성명(법인명) | 생년월일(법인등록번호)")
        const allLabels = !(filledPairs && rowIdx > 0) && isAllLabelRow(cells.map(cellLabelText), (cells[0]?.rowSpan ?? 1) > 1)
        const top = allLabels && rowIdx === 0 && firstRowAllLabels
        if (top && cells[0].rowSpan < 2) { blanksOnly(true); continue }
        for (let colIdx = 0; colIdx < cells.length; colIdx++) {
          fillBlanks(table, rowIdx, colIdx)
          if (pairValues.has(colIdx)) continue
          // 괄호 빈칸을 뺀 글로 이름표를 본다: "(생년월일: )" 칸은 이름표가 아니라 값 자리고, "주소⏎(전화번호 :    )" 칸의 이름은 "주소" 다
          const rawLabel = cellLabelText(cells[colIdx]), labelText = withoutParenBlanks(rawLabel)
          // 단위 괄호 이름표("면적(㎡)")는 옆 칸이 값 꼴일 때만 이름표다 (isUnitLabelBeside)
          if (!hangul.has(cells[colIdx]) && !names.has(cells[colIdx]) && !isLabelCell(labelText) && !(cells[colIdx + 1] && isUnitLabelBeside(labelText, cellLabelText(cells[colIdx + 1]), cells[colIdx + 2] && cellLabelText(cells[colIdx + 2])))
            && !isGivenName(rawLabel, cursor, cells[colIdx + 1] && cellLines(cells[colIdx + 1]))) continue

          if (ANNOTATION_ONLY_RE.test(labelText.trim())) continue // "(생년월일: )" 칸은 이름표가 아니라 값 자리다
          const normalizedCellLabel = normalizeLabel(labelText)
          if (!normalizedCellLabel) continue
          if (blockedLabels?.has(normalizedCellLabel)) continue
          const upper = hangul.get(cells[colIdx]), matchKey = upper ?? findMatchingKey(normalizedCellLabel, cursor, rawLabel)
          if (matchKey === undefined || patternApplied.get(cells[colIdx])?.has(matchKey)) continue

          if (fillNumberSlot(table, cells[colIdx], labelText, matchKey, rowIdx, colIdx)) continue
          const valueCell = cells[colIdx + 1] as ScanCell | undefined
          const valueText = valueCell ? cellLabelText(valueCell) : ""
          // 하위 라벨 칸("성 명")은 값 자리가 아니다 — 종전엔 "성명" 키를 함께 줄 때만 남의 라벨로 봐(isForeignLabel) 배열 값이 밀렸다 (#145)
          const afterCell = cells[colIdx + 2] as ScanCell | undefined
          if (valueCell && isHangulSlot(cells[colIdx], valueCell, cellLines(valueCell), afterCell && cellLabelText(afterCell)) && labelNames(rawLabel).includes(matchKey) && !cursor.has(normalizeLabel(valueText))) { hangul.set(valueCell, matchKey); continue }
          if (valueCell && !names.has(cells[colIdx]) && upper === undefined && isSubLabelBeside(cells[colIdx].rowSpan, valueText, afterCell && cellLabelText(afterCell))) {
            if (!top && fillUnderHead(table, cells[colIdx], labelText, matchKey, colIdx, true)) continue
            if (cells[colIdx].rowSpan > valueCell.rowSpan && matchKey === normalizedCellLabel) cursor.groupNames.add(matchKey)
            continue
          }
          const named = upper !== undefined || labelNames(rawLabel).includes(matchKey), explained = named && (isExplainedLabel(valueText, cursor) || isOthersSign(labelText, valueText) || isPrintedName(labelText, valueText))
          const groupName = named && !!valueCell && isGroupName(cells[colIdx], !cells[colIdx].colAddr, valueCell) && (allLabels || explained || isForeignLabel(valueText))
          if (explained || groupName) kept.push({ key: matchKey, label: labelText, text: valueText, reason: "head", where: "옆", target: targetOf(table, valueCell!, rowIdx, colIdx + 1) })
          if (groupName) { if (top || !fillUnderHead(table, cells[colIdx], labelText, matchKey, colIdx, true)) cursor.groupNames.add(matchKey); continue }
          // 이름표 칸이 옆 "(전화번호:    )" 칸보다 두 칸 넘게 넓으면 이름표 칸 안이 값 자리다("영업소 소재지" 16칸 | 괄호 7칸)
          const roomy = named && !!valueCell && isBlankOnly(valueText) && cells[colIdx].colSpan >= widthOf(table, valueCell) + 2
          const stacked = names.has(cells[colIdx])
          if (!valueCell || (upper !== undefined ? !isHangulValue(cellLines(valueCell)) : stacked || allLabels || isForeignLabel(valueText) || explained || roomy || isDivider(valueText, afterCell && cellLabelText(afterCell)))) { // "한글" 칸은 옆이 제 값 칸이 아닐 때만
            const own = cells[colIdx], at = (r: number, k = 0) => table.cellByAnchor.get(`${r},${(own.colAddr ?? NaN) + k}`)
            const under = Array.from({ length: own.colSpan }, (_, k) => at((own.rowAddr ?? NaN) + own.rowSpan, k)).filter((c, k): c is ScanCell => !!c && k + c.colSpan <= own.colSpan)
            const next = top ? at(cells[0].rowSpan) : undefined
            const inside = (): boolean => fillInLabelCell(table, own, labelText, matchKey, rowIdx, colIdx, stacked || upper !== undefined, upper !== undefined)
            if (stacked && headedAbove(matchKey, rowIdx)) { afterHeads.push(inside); continue }
            if (named && !stacked && !top && upper === undefined && !headedAbove(matchKey, rowIdx) && fillUnderHead(table, own, labelText, matchKey, colIdx)) continue
            if ((stacked || (canFillInLabel(own, under.map(cellLabelText), rowIdx > 0 && (!!cells[0].colAddr || cells[0].rowSpan > 1 || rawLabel !== labelText), top, next && { colSpan: next.colSpan, text: cellLabelText(next) }, cells) && !headedAbove(matchKey, rowIdx))) && inside()) continue
            if (!roomy) continue
          }
          if (isNameSubLabel(cells[colIdx].rowSpan, valueText)) continue
          const boxes = formBoxes(valueCell)
          if (boxes.length) {
            kept.push({ key: matchKey, label: labelText, text: boxes.join(" "), reason: "box", where: "옆", target: targetOf(table, valueCell, rowIdx, colIdx + 1) })
            continue
          }
          const taken = valueCell.paragraphs.some(p => ledger.get(p)?.filledIdx.length) // 머리 아래 칸으로 먼저 적은 값(fillUnderHead)이 있다
          if (!laterOk(matchKey, taken ? "적은 값" : valueText) || (cursor.groupNames.has(matchKey) && (taken || !isBlankSlot(cellLines(valueCell))))) continue
          // 덮지 않을 자리: 이름이 앞부분만 같은 칸의 글, 아래가 값 자리인 이름표 옆 머리, 묶음 머리 (52차, filler 와 같다)
          const lc = cells[colIdx]
          const below = lc.rowAddr !== undefined && lc.colAddr !== undefined ? table.cellByAnchor.get(`${lc.rowAddr + lc.rowSpan},${lc.colAddr}`) : undefined
          const vr = valueCell.rowAddr, vcol = valueCell.colAddr
          const subCells = lc.rowAddr !== undefined && vr !== undefined && vcol !== undefined && vr + valueCell.rowSpan < lc.rowAddr + lc.rowSpan
            ? Array.from({ length: valueCell.colSpan }, (_, k) => table.cellByAnchor.get(`${vr + valueCell.rowSpan},${vcol + k}`)).filter((c): c is ScanCell => !!c)
            : []
          const pairs: Array<[string, string | undefined]> = [[valueText, afterCell && cellLabelText(afterCell)]]
          for (let rr = (vr ?? NaN) + valueCell.rowSpan; rr < (lc.rowAddr ?? NaN) + lc.rowSpan; rr++) {
            const head = table.cellByAnchor.get(`${rr},${vcol}`), next = head && table.cellByAnchor.get(`${rr},${vcol! + head.colSpan}`)
            if (head) pairs.push([cellLabelText(head), next && cellLabelText(next)])
          }
          const reason = keepReason(cellLines(valueCell), !named, !!below && below.colSpan === lc.colSpan && isBlankBelow(cellLines(below)), isGroupHeadBelow(subCells.map(cellLabelText)) || isHeadPair(labelText, valueText) || (!cursor.isArray(matchKey) && isStackedHead(pairs)))
          if (reason) {
            if (!named || !fillUnderHead(table, lc, labelText, matchKey, colIdx)) kept.push({ key: matchKey, label: labelText, text: valueText, reason, where: "옆", target: targetOf(table, valueCell, rowIdx, colIdx + 1) })
            continue
          }

          if (patternApplied.has(valueCell)) {
            // 전략 0이 이미 인셀 패턴을 채움 — 값을 앞에 삽입 (패턴 보존)
            const target = valueCell.paragraphs.find(p => p.tRanges.length > 0) ?? valueCell.paragraphs[0]
            if (!target) continue
            const l = led(target)
            if (l.fullText !== undefined) continue
            const newValue = cursor.consume(matchKey)
            if (newValue === undefined) continue // 배열 값 소진 — 이후 등장은 채우지 않음
            l.ranges.push({ start: 0, end: 0, replacement: newValue + " " })
            l.filledIdx.push(filled.length)
            l.matchKeys.push(matchKey)
            matchedLabels.add(matchKey)
            markFirst(matchKey, valueText)
            filled.push({
              label: labelText.trim().replace(/[:：]\s*$/, ""),
              value: newValue,
              row: rowIdx,
              col: colIdx,
              key: matchKey,
              target: targetOf(table, valueCell, rowIdx, colIdx + 1),
            })
          } else {
            if (valueCell.paragraphs.length === 0) continue
            const newValue = cursor.consume(matchKey)
            if (newValue === undefined) continue // 배열 값 소진
            matchedLabels.add(matchKey)
            markFirst(matchKey, valueText)
            writeCell(valueCell, newValue, {
              label: labelText.trim().replace(/[:：]\s*$/, ""),
              value: newValue,
              row: rowIdx,
              col: colIdx,
              key: matchKey,
              target: targetOf(table, valueCell, rowIdx, colIdx + 1),
            }, lc)
            // 여러 행에 걸친 이름표(「유효기간」 옆 「년 월 일부터」/「년 월 일까지」): 배열의 남은 값은 이름표가 걸친 다음 행의
            // 같은 열 빈 값 칸에 차례로. 종전엔 첫 행만 채우고 둘째 값을 경고 없이 버렸다(자연공원법 토지출입증)
            if (cursor.isArray(matchKey) && lc.rowAddr !== undefined && vr !== undefined && vcol !== undefined) {
              for (let r = vr + valueCell.rowSpan; r < lc.rowAddr + lc.rowSpan && cursor.available(matchKey); r++) {
                const next = table.cellByAnchor.get(`${r},${vcol}`)
                if (!next || next.paragraphs.length === 0 || !isBlankSlot(cellLines(next))) break
                const rowAt = rowsOf(table).get(next)!
                const v = cursor.consume(matchKey)!
                writeCell(next, v, {
                  label: labelText.trim().replace(/[:：]\s*$/, ""),
                  value: v,
                  row: rowAt,
                  col: colIdx,
                  key: matchKey,
                  target: targetOf(table, next, rowAt, table.rows[rowAt].indexOf(next)),
                }, lc)
              }
            }
          }
        }
      }

      // 전략 2: 열 머리 행 + 그 아래 데이터 행 (첫 행이 전부 라벨인 표 포함). 값 칸은 행 순번이 아니라 칸 좌표로 맞춘다.
      // 왼쪽에 구역 라벨 rowSpan 칸이 있으면 데이터 행 칸이 하나 적어 순번 대응은 값이 한 칸씩 밀린다.
      // 배열은 다음 머리 행 전까지 행마다, 스칼라는 첫 데이터 행만
      const verticalRows = new Set([...headerRows, ...singleHeads])
      if (firstRowAllLabels) verticalRows.add(0)
      const shapes = rowShapes(table.rows.length, table.rows.flatMap((row, r) => row.map(c => ({ row: r, col: c.colAddr ?? 0, rowSpan: c.rowSpan }))))
      for (const h of [...verticalRows].sort((a, b) => a - b)) {
        if (inProcess(h)) continue
        // 여러 행에 걸친 왼쪽 행 머리("가구원")는 이 줄의 열 머리가 아니다: 종전엔 표 아래의 "…교육지원을 신청합니다." 문장을 그 값으로 덮었다
        const headerCells = [...(spanHeads.get(h) ?? []), ...table.rows[h].filter(c => c.rowSpan <= 1 || !headerRows.has(h))].sort((a, b) => (a.colAddr ?? 0) - (b.colAddr ?? 0))
        /** 이 머리 행에서 값 이름과 꼭 맞는 머리: 있으면 앞부분만 같은 머리("위원" 값의 "위원장")에는 쓰지 않는다 */
        const exactHeads = new Set(headerCells.map(c => normalizeLabel(withoutParenBlanks(cellLabelText(c)))))
        /** 스칼라 키가 이미 첫 데이터 칸을 본 열: 그 칸이 줄 이름표("고등학교")라 못 썼어도 아래 행으로 내려가지 않는다 */
        const scalarSeen = new Set<number>()
        const end = bodyEnd(shapes, h, y => verticalRows.has(y))
        /** 첫 자료 줄에서 빈 칸인 열 (bodyEnd) */
        const opensBlank = headerCells.map(c => table.rows[h + 1]?.some(d => d.colAddr === c.colAddr && isBlankSlot(cellLines(d))))
        for (let rowIdx = h + 1; rowIdx < table.rows.length && !verticalRows.has(rowIdx); rowIdx++) {
          if (inProcess(rowIdx)) continue
          const dataCells = table.rows[rowIdx]
          for (let colIdx = 0; colIdx < headerCells.length; colIdx++) {
            const dataCell = dataCells.find(c => c.colAddr === headerCells[colIdx].colAddr)
            if (!dataCell || names.has(dataCell) || (rowIdx >= end && opensBlank[colIdx])) continue
            const left = () => { const c = dataCells.find(c => c.colAddr! + c.colSpan === dataCell.colAddr); return c ? cellLabelText(c) : "" }
            if (isBesideName(headerCells[colIdx].colSpan, dataCell.colSpan, left)) continue
            const rawHead = cellLabelText(headerCells[colIdx]), headText = withoutParenBlanks(rawHead), headerLabel = normalizeLabel(headText)
            if (!headerLabel || blockedLabels?.has(headerLabel)) continue
            const matchKey = findMatchingKey(headerLabel, cursor, rawHead)
            if (matchKey === undefined || (matchKey !== headerLabel && exactHeads.has(matchKey))) continue
            // 스칼라: 첫 데이터 행만(기존 동작). 배열: 행마다 다음 값 소진(명부형 표)
            if (!cursor.isArray(matchKey) && (matchedLabels.has(matchKey) || scalarSeen.has(colIdx))) continue
            if (!cursor.isArray(matchKey)) scalarSeen.add(colIdx)
            if (isForeignLabel(cellLabelText(dataCell))) continue
            const boxes = formBoxes(dataCell)
            if (boxes.length) {
              kept.push({ key: matchKey, label: headText, text: boxes.join(" "), reason: "box", where: "아래", target: targetOf(table, dataCell, rowIdx, dataCells.indexOf(dataCell)) })
              continue
            }
            const why = notUnderHead(headerCells[colIdx].colSpan, dataCell.colSpan, cellLines(dataCell))
              ?? keepReason(cellLines(dataCell), !labelNames(rawHead).includes(matchKey))
            if (why) {
              kept.push({ key: matchKey, label: headText, text: cellLabelText(dataCell), reason: why, where: "아래", target: targetOf(table, dataCell, rowIdx, dataCells.indexOf(dataCell)) })
              continue
            }

            if (patternApplied.has(dataCell)) {
              // 전략 0이 이미 인셀 패턴을 채움: fullText로 폐기하지 않고 값을 앞에 삽입
              // (전략 1의 patternApplied 분기와 동일 계약: filled 기록·소비값 보존)
              const target = dataCell.paragraphs.find(p => p.tRanges.length > 0) ?? dataCell.paragraphs[0]
              if (!target) continue
              const l = led(target)
              if (l.fullText !== undefined) continue
              const newValue = cursor.consume(matchKey)
              if (newValue === undefined) continue // 배열 값 소진
              l.ranges.push({ start: 0, end: 0, replacement: newValue + " " })
              l.filledIdx.push(filled.length)
              l.matchKeys.push(matchKey)
              matchedLabels.add(matchKey)
              markFirst(matchKey, cellLabelText(dataCell))
              filled.push({
                label: headText.trim(),
                value: newValue,
                row: rowIdx,
                col: colIdx,
                key: matchKey,
                target: targetOf(table, dataCell, rowIdx, dataCells.indexOf(dataCell)),
              })
              continue
            }

            const newValue = cursor.consume(matchKey)
            if (newValue === undefined) continue // 배열 값 소진

            if (dataCell.paragraphs.length === 0) continue
            matchedLabels.add(matchKey)
            markFirst(matchKey, cellLabelText(dataCell))
            writeCell(dataCell, newValue, {
              label: headText.trim(),
              value: newValue,
              row: rowIdx,
              col: colIdx,
              key: matchKey,
              target: targetOf(table, dataCell, rowIdx, dataCells.indexOf(dataCell)),
            }, headerCells[colIdx])
          }
        }
      }
      for (const write of afterHeads) write()
    }

    blanks.finish()

    // ── 전략 3: 인라인 "라벨: 값" (표 밖 본문/글상자 + 머리말·꼬리말 등) ──
    // 세그먼트 단위 분해 — 한 문단 다중 라벨("성명:  작성일자: ") 지원.
    // 좌표는 전부 원본 도메인이라 문단당 여러 range를 안전하게 누적할 수 있다
    // (겹침은 원장 변환 단계에서 앞선 전략 우선으로 제거).
    // 한 칸짜리 표(서약서·확인서 상자)의 칸 문단도 본문처럼 읽는다 — "업 체 명 :"·"대 표 자 : (인)" 줄이 표 밖이면 채워지고
    // 상자 안이면 못 채웠다 (#146). 여러 칸 표는 라벨 칸("성명:")이 제 칸에 덧쓰지 않게 전략 1·2 에만 맡긴다.
    // 배열 값이 문서 순서로 소진되게 본문 문단 사이에 제자리로 끼운다
    const boxOf = new Map<ScanParagraph, ScanTable>()
    for (const t of allTables) {
      if (t.rows.length !== 1 || t.rows[0].length !== 1 || t.rows[0][0].tables.length > 0) continue
      for (const p of t.rows[0][0].paragraphs) if (!p.inTextbox) boxOf.set(p, t)
    }
    const boxParagraphs = [...boxOf.keys()]
    // 여러 칸 표라도 행의 오른쪽 끝 칸 안 「사건번호 :」처럼 이름과 쌍점만 있는 문단(옆에 값 칸이 없다)은 그 뒤가 값 자리다.
    // 이름이 키와 꼭 같을 때만 채운다(cellColonParas). 제목 칸 끝 줄의 사건번호를 종전엔 채우지 못했다(과태료 부과 사전통지서).
    // 뒤에 괄호 빈칸이 딸린 「주소:        (전화번호:      )」 줄도 같다
    const cellColonParas = new Map<ScanParagraph, ReturnType<typeof targetOf>>()
    for (const t of allTables) {
      if (boxOf.has(t.rows[0]?.[0]?.paragraphs[0])) continue
      const cols = colsOf(t)
      for (const [ri, row] of t.rows.entries()) for (const [ci, c] of row.entries()) {
        if (!isRightmost(cols, c) || c.tables.length > 0) continue
        for (const p of c.paragraphs) if (!p.inTextbox && CELL_COLON_RE.test(withoutParenBlanks(matchText(p))) && !ledger.has(p)) cellColonParas.set(p, targetOf(t, c, ri, ci))
      }
    }
    // 여러 칸 표의 칸 안 서명란 줄(signSlot). 옆·아래 칸에 값을 적은 이름표 칸은 뺀다
    const signCells = new Map<ScanParagraph, ReturnType<typeof targetOf>>(), named = namedCells([...filled, ...kept])
    for (const t of allTables) {
      if (boxOf.has(t.rows[0]?.[0]?.paragraphs[0])) continue
      for (const [ri, row] of t.rows.entries()) for (const [ci, c] of row.entries()) {
        for (const p of c.paragraphs) {
          if (p.inTextbox || !signSlot(matchText(p)) || named.get(tableNo.get(t)!)?.has(normalizeLabel(cellLabelText(c)))) continue
          signCells.set(p, targetOf(t, c, ri, ci))
        }
      }
    }
    /** 서명란 줄 하나: 이름표 뒤 두 칸을 띄워 적고 적은 폭만큼 빈칸을 줄인다. 이름표 끝 글자부터 바꿔 값이 이름표 글자 모양을 받는다
     *  (빈칸은 날인 표시처럼 작은 회색 글자인 서식이 많다). 밑줄 그은 빈칸이면 밑줄 위에 적는다 */
    const fillSignLine = (para: ScanParagraph, text: string, sign: NonNullable<ReturnType<typeof signSlot>>): void => {
      const key = signKey(text, sign.label, cursor, blockedLabels), box = boxOf.get(para), target = signCells.get(para) ?? (box && targetOf(box, box.rows[0][0], 0, 0))
      if (!key || isNextSigner(key, cursor, filled, target)) return
      const value = cursor.consume(key)
      if (value === undefined) return
      const l = led(para), v = value.trim(), wide = textWidth(v), gap = text.slice(sign.start, sign.end), room = !/[^ ]/.test(gap) && gap.length >= wide + 3
      const lined = underlinedBlank(para, sign.start, sign.end)
      if (lined) l.ranges.push({ start: lined[0], end: lined[1], replacement: ` ${v}${" ".repeat(Math.max(1, lined[1] - lined[0] - 1 - wide))}` })
      else l.ranges.push({ start: sign.start - 1, end: sign.start + (room ? wide + 2 : 0), replacement: text[sign.start - 1] + (room ? "  " : " ") + v })
      markFirst(key, "")
      matchedLabels.add(key)
      l.filledIdx.push(filled.length)
      l.matchKeys.push(key)
      filled.push({ label: sign.label, value, row: -1, col: -1, key, ...(target ? { target } : {}) })
    }
    // 표 밖 고르기 줄("□ 동의함 □ 동의하지 않음"). 표 칸의 표지는 전략 0 이 골랐다
    for (const para of [...scan.bodyParagraphs, ...scan.excludedParagraphs]) {
      const tagged = scripted(para), text = tagged?.text ?? matchText(para)
      if (isChoiceText(text)) noteEdits(para, tagged, checkMarks(text, cursor, matchedLabels))
    }
    const inlineParagraphs = [...scan.bodyParagraphs, ...boxParagraphs, ...cellColonParas.keys(), ...signCells.keys()].sort((a, b) => a.start - b.start)
    for (const para of [...inlineParagraphs, ...scan.excludedParagraphs]) {
      const existing = ledger.get(para)
      if (existing?.fullText !== undefined) continue
      const tagged = scripted(para)
      const text = tagged?.text ?? matchText(para)
      const shown = tagged ? matchText(para) : text // 첨자 표지가 없는 글
      const toRaw = (i: number): number => (tagged ? tagged.raw(i) : i)
      const sign = existing?.ranges.length ? undefined : signSlot(matchText(para))
      if (sign) { fillSignLine(para, matchText(para), sign); continue }
      // 확장 라벨("신청인 성명") 정확 매칭 우선 — "성명" 붕괴 방지 (blockedLabels 포함 판정).
      // 매칭을 선계산해 다음 세그먼트가 확장 매칭이면 이전 값 끝을 그 어절 앞으로 당긴다.
      const segments = scanInlineSegments(text)
      const matches = segments.map(seg => matchInlineSegment(seg, cursor, blockedLabels))
      // 표 안 괄호 빈칸은 fillBlanks 가 맡는다: 종전엔 상자 안 "(생년월일:     )" 에 같은 값을 두 번 적었다
      const inBlank = boxOf.has(para) || cellColonParas.has(para) ? insideBlank(matchText(para)) : () => false
      const blankStarts = new Set(parenBlanks(text).map(b => b.start))
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i]
        const matched = matches[i]
        if (matched === undefined || inBlank(toRaw(seg.labelStart))) continue
        const matchKey = matched.key
        if (cellColonParas.has(para) && ((!matched.viaExt && matchKey !== normalizeLabel(seg.label)) || (!cursor.isArray(matchKey) && matchedLabels.has(matchKey)))) continue
        const ve = clampSegmentEnd(text, seg, segments[i + 1], matches[i + 1]?.viaExt ?? false)
        if (!laterOk(matchKey, text.slice(seg.valueStart, ve))) continue
        const box = boxOf.get(para), at = box ? targetOf(box, box.rows[0][0], 0, 0) : cellColonParas.get(para)
        const why = keepReason([text.slice(seg.valueStart, ve)], !matched.viaExt && matchKey !== normalizeLabel(seg.label))
        if (why) {
          kept.push({ key: matchKey, label: matched.label, text: text.slice(seg.valueStart, ve), reason: why, where: "뒤", ...(at ? { target: at } : {}) })
          continue
        }
        const newValue = cursor.consume(matchKey)
        if (newValue === undefined) continue // 배열 값 소진
        markFirst(matchKey, text.slice(seg.valueStart, ve))
        const old = text.slice(seg.valueStart, ve), printed = printedUnit(old, newValue)
        // 빈 자리 삽입은 콜론·다음 라벨과 붙지 않게 공백 부착
        const replacement = seg.valueStart === ve
          ? padInsertion(text, seg.valueStart, newValue)
          : printed ? printed.bare + printed.unit : newValue
        const l = led(para)
        // 밑줄 그은 빈칸 바로 뒤가 값 자리 끝이거나 단위면 그 빈칸 위에 적고 남는 폭은 빈칸으로 둔다. 종전엔 밑줄 뒤에 적어 밑줄이 비고 날인 표시가 밀렸다
        let gap = seg.valueStart
        while (gap > 0 && /[ \t]/.test(text[gap - 1])) gap--
        const lined = !old || printed?.unit === old ? underlinedBlank(para, toRaw(gap), toRaw(seg.valueStart)) : null
        if (lined) {
          const value = printed?.bare ?? newValue.trim()
          const wide = textWidth(value)
          l.ranges.push({ start: lined[0], end: lined[1], replacement: ` ${value}${" ".repeat(Math.max(1, lined[1] - lined[0] - 1 - wide))}` })
        } else if (!old && gap < ve && blankStarts.has(ve)) {
          // "주소:            (전화번호:      )": 쌍점 바로 뒤에 적고 적은 폭만큼 줄여 괄호 자리를 지킨다. "성명:        (인)" 은 전처럼 날인 표시 앞에 적는다
          const e = fillGap(text, gap, ve, newValue)
          l.ranges.push({ start: toRaw(e.start), end: toRaw(e.end), replacement: e.replacement })
        } else l.ranges.push({ start: toRaw(seg.valueStart), end: toRaw(ve), replacement })
        matchedLabels.add(matchKey)
        l.filledIdx.push(filled.length)
        l.matchKeys.push(matchKey)
        filled.push(noteReplaced({ label: matched.label.trim(), value: newValue, row: -1, col: -1, key: matchKey, ...(at ? { target: at } : {}) }, [shown.slice(toRaw(seg.valueStart), toRaw(ve))]))
      }
    }

    for (const { para, start, end, replacement, idx, key } of blankEdits) {
      const l = led(para)
      if (l.fullText !== undefined) { filled[idx] = null; failedKeys.add(key); continue }
      l.ranges.push({ start, end, replacement })
      l.filledIdx.push(idx)
      l.matchKeys.push(key)
    }

    // ── 원장 → splice 변환 ──
    const splices: SpliceEdit[] = []
    for (const [para, l] of ledger) {
      let paraSplices: SpliceEdit[] | null = null

      if (l.fullText !== undefined) {
        paraSplices = buildParagraphSplices(para, l.fullText, xml)
        if (paraSplices && l.fullText && l.colorFrom !== undefined && book) recolorRun(para, xml, l.colorFrom, book, paraSplices)
      } else if (l.ranges.length > 0) {
        // 겹침 제거 (앞선 전략 우선)
        const sorted = [...l.ranges].sort((a, b) => a.start - b.start || a.end - b.end)
        const merged: typeof sorted = []
        for (const r of sorted) {
          const prev = merged[merged.length - 1]
          if (prev && r.start < prev.end) continue
          merged.push(r)
        }
        if (paraTText(para, xml) !== null) {
          // t-도메인 정밀 치환 — tab/br 요소를 건드리지 않고 run 서식 보존
          const precise: SpliceEdit[] = [], segs = plainSegments(para, xml)
          let ok = true
          for (const r of merged) {
            const sp = segs && segmentSplices(segs, r.start, r.end, r.replacement)
            if (!sp) { ok = false; break }
            // 값 자리가 첨자 run(각주 표시 "1)" 등)이면 값이 위첨자로 들어갔다: 첨자 비트만 끈 글자 모양 run 으로
            const style = r.replacement ? plainValue(r.replacement.length) : undefined
            precise.push(...((style && styleSplice(sp[0], r.replacement, 0, para, xml, style)) ?? [sp[0]]), ...sp.slice(1))
          }
          paraSplices = ok ? precise : null
        } else if ((paraSplices = mappedRangeSplices(para, xml, merged)) !== null) {
          // 엔티티(&amp; 등) 포함 문단도 글자마다 원문 범위를 단 좌표계로 그 범위만 바꿨다(run 서식 보존). 종전엔 아래 전체 재작성으로
          // 문단 글을 첫 run 하나에 몰아 굵게 등 글자 모양이 사라졌다
        } else if (paraTextPureT(para, xml)) {
          // 엔티티 포함 문단 — para.text 좌표로 기록했으므로 문자열 적용 후
          // 전체 재작성 폴백 (tab/br 등 비-t 기여가 없을 때만 안전)
          let text = para.text
          for (let k = merged.length - 1; k >= 0; k--) {
            const r = merged[k]
            text = text.slice(0, r.start) + r.replacement + text.slice(r.end)
          }
          paraSplices = buildParagraphSplices(para, text, xml)
        }
        // 그 밖(엔티티 + tab/br, 좌표계를 못 맞춤)은 안전한 치환 경로 없음: paraSplices null, 채우기 포기
      }

      if (paraSplices === null) {
        // 적용할 수 없는 문단 — filled 레코드와 매칭 키를 회수해 unmatched로 복원
        for (const idx of l.filledIdx) filled[idx] = null
        for (const k of l.matchKeys) failedKeys.add(k)
        continue
      }
      for (const k of l.matchKeys) succeededKeys.add(k)
      for (const s of paraSplices) splices.push(s) // 한 문단에 수만 곳이면 펼침 인자는 스택 넘침
    }

    const fieldAt = fieldModified.get(sectionPaths[si])
    if (splices.length > 0 || fieldAt) {
      // 글이 바뀐 문단(누름틀 채움 포함)의 줄 레이아웃 캐시(linesegarray)만 비운다: 어긋난 캐시는 한컴 변조
      // 경고·옛 줄배치 렌더를 낳고, 손대지 않은 문단까지 지우면 자체 조판이 없는 뷰어가 쪽 전체를 다시 짠다 (patchHwpx와 동일)
      const marks = (fieldAt ?? []).map(at => ({ start: at, end: at, replacement: "" }))
      for (const s of changedLinesegRemovalSplices(xml, [...splices, ...marks])) splices.push(s) // 바뀐 문단마다 하나라 펼침 인자는 스택 넘침
      replacements.set(sectionPaths[si], encoder.encode(applySplices(xml, splices)))
    }
  }

  // splice 실패로만 쓰인 키는 unmatched로 복원 (다른 곳에 성공 적용됐으면 유지).
  // 배열 값은 실패분의 커서가 이미 전진해 그 값이 무음 소실되므로,
  // 부분 성공이어도 unmatched로 보고해 호출자가 유실을 알 수 있게 한다.
  for (const k of failedKeys) {
    if (!succeededKeys.has(k) || cursor.isArray(k)) matchedLabels.delete(k)
  }

  // 첨자 아닌 짝 글자 모양을 새로 만들었으면 header 끝에 덧붙인다
  if (book?.added() && headerName && headerXml !== undefined) replacements.set(headerName, encoder.encode(book.apply(headerXml)))
  const cleanFilled = filled.filter((f): f is FormField => f !== null)
  settleOverwrites(overwrites, cleanFilled, cursor, matchedLabels, values, warnings)
  settleKept(kept, matchedLabels, values, warnings)
  settleLeftover(cursor, values, warnings)
  const unmatched = resolveUnmatched(normalizedValues, matchedLabels, values)
  // 미리보기 글(Preview/PrvText.txt)도 채운 본문으로 (patch 와 같다, #248)
  const out = replacements.size > 0 ? await refreshHwpxPreview(zip, u8, replacements, patchZipEntries(u8, replacements), warnings) : new Uint8Array(u8)
  return {
    buffer: out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer,
    filled: cleanFilled,
    unmatched,
    ...(warnings.length > 0 ? { warnings } : {}),
  }
}

/** 문단 글 조각과 밑줄 여부 (underlinedBlank) */
interface LinedSegment { a: number; b: number; lined: boolean }

/** 글 [start, end) 를 replacement 로 바꿀 때 실제로 달라지는 자리만: 값이 빈칸 run 의 글자 모양을 받는다 */
function trimEdit(text: string, start: number, end: number, replacement: string): { start: number; end: number; replacement: string } {
  let a = 0, z = 0
  const most = Math.min(end - start, replacement.length)
  while (a < most && text[start + a] === replacement[a]) a++
  while (z < most - a && text[end - 1 - z] === replacement[replacement.length - 1 - z]) z++
  return { start: start + a, end: end - z, replacement: replacement.slice(a, replacement.length - z) }
}

/** para.text 좌표(엔티티를 푼 글)의 범위 치환을 원문 범위로 옮긴다. 좌표계가 para.text 와 다르거나(PUA 등) 옮길 수 없으면 null */
function mappedRangeSplices(para: ScanParagraph, xml: string, ranges: Array<{ start: number; end: number; replacement: string }>): SpliceEdit[] | null {
  const map = paraTCharMap(para, xml)
  if (map.text !== para.text) return null
  const out: SpliceEdit[] = []
  for (const r of ranges) {
    const sp = buildMappedRangeSplices(map, r.start, r.end, r.replacement)
    if (!sp) return null
    out.push(...sp)
  }
  return out
}

/** 표마다 처리 절차 그림 행(processChartRows, 격자 행 번호). 처리 절차 행 칸 안의 표는 통째로 (IR 경로 processChartMap 과 같은 규칙) */
function processChartScan(scan: SectionScan, text: (cell: ScanCell) => string): Map<ScanTable, Set<number>> {
  const out = new Map<ScanTable, Set<number>>()
  const walk = (tables: ScanTable[], whole: boolean, depth: number): void => {
    if (depth > 16) return
    for (const t of tables) {
      const grid: string[][] = []
      t.rows.forEach((row, ri) => { for (const c of row) (grid[c.rowAddr ?? ri] ??= []).push(text(c)) })
      const rows = whole ? new Set(Array.from(grid, (_, r) => r)) : processChartRows(Array.from(grid, r => r ?? []))
      out.set(t, rows)
      t.rows.forEach((row, ri) => { for (const c of row) walk(c.tables, rows.has(c.rowAddr ?? ri), depth + 1) })
    }
  }
  walk(scan.tables, false, 0)
  walk(scan.orphanTables, false, 0)
  return out
}

/** 표마다 한 번만 계산해 기억한다 */
function perTable<T>(make: (table: ScanTable) => T): (table: ScanTable) => T {
  const made = new Map<ScanTable, T>()
  return table => {
    let v = made.get(table)
    if (v === undefined) made.set(table, (v = make(table)))
    return v
  }
}

/** 표 열 수: 칸이 시작하는 가장 오른쪽 열까지. 어느 칸도 시작하지 않는 끝 열은 읽은 블록(filler.ts)에도 없다 */
function tableCols(table: ScanTable): number {
  let cols = 0
  for (const row of table.rows) for (const c of row) if (c.colAddr !== undefined) cols = Math.max(cols, c.colAddr + 1)
  return cols
}

/** 칸 → 그 칸이 든 행의 순번 */
function cellRows(table: ScanTable): Map<ScanCell, number> {
  const out = new Map<ScanCell, number>()
  table.rows.forEach((row, ri) => { for (const c of row) if (!out.has(c)) out.set(c, ri) })
  return out
}

/** 끝 열 바로 왼쪽 열을 덮는 칸들(문서 순서). tidy: 행 차례로 놓이고 서로 겹치지 않아 이분 탐색으로 찾을 수 있다 */
interface EdgeNeighbors { cells: ScanCell[]; tidy: boolean }

function edgeNeighbors(table: ScanTable, cols: number): EdgeNeighbors {
  const out: EdgeNeighbors = { cells: [], tidy: true }
  let end = 0
  for (const row of table.rows) for (const c of row) {
    if (c.rowAddr === undefined || c.colAddr === undefined || c.colAddr > cols - 2 || c.colAddr + c.colSpan < cols - 1) continue
    if (c.rowAddr < end) out.tidy = false
    end = Math.max(end, c.rowAddr + c.rowSpan)
    out.cells.push(c)
  }
  return out
}

/** 왼쪽 바로 옆(같은 행을 덮는) 칸이 행 머리 이름표나 빗금인가 (isEndLead, 「인적사항」 · 「설치자」). cell 은 너비 한 칸의 오른쪽 끝 칸.
 *  cell 보다 먼저 끝나는 칸은 아래 열들을 묶는 열 머리다("지정대상 (분야)" 한 행 | "평가⏎(평점)" 두 행). 고르기 칸은 머리가 아니라 먼저 끝나도 된다.
 *  칸이 겹친 표(tidy 아님)면 문서에서 앞선 칸을 본다 */
function hasRowHead({ cells, tidy }: EdgeNeighbors, cell: ScanCell, isLead: (cell: ScanCell, reaches: boolean) => boolean): boolean {
  const r = cell.rowAddr
  if (r === undefined || !cell.colAddr) return false
  const covers = (c: ScanCell): boolean => c.rowAddr! <= r && r < c.rowAddr! + c.rowSpan
  let lo = 0, hi = tidy ? cells.length : 0 // 시작 행이 r 보다 큰 첫 칸
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cells[mid].rowAddr! <= r) lo = mid + 1; else hi = mid }
  const h = tidy ? cells[lo - 1] : cells.find(covers)
  if (!h || !covers(h)) return false
  return isLead(h, h.rowAddr! + h.rowSpan >= r + cell.rowSpan)
}

/** 행의 오른쪽 끝 칸인가 (cols: tableCols) */
function isRightmost(cols: number, cell: ScanCell): boolean {
  if (cell.colAddr === undefined) return false
  return cell.colAddr + cell.colSpan >= cols
}

/** 행 번호 → 바로 앞 행에서 끝나는 칸과 그 행에서 시작하는 칸 (isHeadOverSlot) */
function rowEdges(table: ScanTable): Map<number, { over: ScanCell[]; under: ScanCell[] }> {
  const out = new Map<number, { over: ScanCell[]; under: ScanCell[] }>()
  const at = (r: number): { over: ScanCell[]; under: ScanCell[] } => {
    let e = out.get(r)
    if (!e) out.set(r, (e = { over: [], under: [] }))
    return e
  }
  for (const row of table.rows) for (const c of row) {
    if (c.rowAddr === undefined || c.colAddr === undefined) continue
    at(c.rowAddr).under.push(c)
    at(c.rowAddr + c.rowSpan).over.push(c)
  }
  return out
}

/** 섹션의 표: 문서 순서 DFS (중첩표 + 머리말 등 ctrl 내부 고아 표 포함) */
function collectAllTables(scan: SectionScan): ScanTable[] {
  return [...collectTables(scan.tables), ...collectTables(scan.orphanTables)]
}

function collectTables(tables: ScanTable[]): ScanTable[] {
  const out: ScanTable[] = []
  const walk = (tables: ScanTable[], depth: number): void => {
    if (depth > 16) return
    for (const t of tables) {
      out.push(t)
      for (const row of t.rows) {
        for (const cell of row) walk(cell.tables, depth + 1)
      }
    }
  }
  walk(tables, 0)
  return out
}
