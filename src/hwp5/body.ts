/** HWP 5.x 본문 파서 — 섹션 레코드 → 문단 리스트·컨트롤 디스패치(표·그리기 개체·수식·각주·머리말·필드) → IRBlock */

import { tidyScriptTags } from "../script-tags.js"
import {
  createParaTextState, appendParaText, appendTrackDeleteRanges, LITERAL_DOLLAR_MARK, LITERAL_LT_MARK, resolveLiteralLt, TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE, TAG_PARA_RANGE_TAG,
  TAG_CTRL_HEADER, TAG_LIST_HEADER, TAG_TABLE, TAG_SHAPE_COMPONENT, TAG_SHAPE_COMPONENT_CONTAINER,
  TAG_SHAPE_COMPONENT_PICTURE, TAG_SHAPE_COMPONENT_OLE, TAG_FOOTNOTE_SHAPE, TAG_EQEDIT, type HwpRecord, type HwpDocInfo, type IndexedControlResolver,
} from "./record.js"
import { expandNumberingFormat, formatHwpNumber, shapeFormatToNumFmt } from "./numbering.js"
import {
  buildTable, claimTableCells, flattenLayoutTables, MAX_COLS, MAX_ROWS, MAX_TABLE_CELLS,
} from "../table/builder.js"
import {
  INLINE_TABLE_MARK, addressedGridSize, blocksPlainText, buildAddressedTable, cellTextFromBlocks, emitParagraphBlocks,
} from "./ir-assemble.js"
import type { IRBlock, IRTable, ParseOptions, ParseWarning } from "../types.js"
import type { Ground } from "../invisible-text.js"
import { applyZoneEdges } from "../table/cell-zones.js"
import { escapeLinkLabel, sanitizeHref } from "../utils.js"
import { takeTocLeaders } from "../toc-entry.js"
import { editText, formButtonLabel, formProps, pushButtonText } from "../shared/form-object.js"
import { collectImageBlocks } from "./images.js"
import { MAX_NEST_DEPTH, createHwp5DocState, type Hwp5DocState, type Hwp5Ctx, type Hwp5PageMap, type ParsedCtrl } from "./body-state.js"
import {
  CTRL_TBL, CTRL_GSO, CTRL_PIC, CTRL_EQED, CTRL_HEAD, CTRL_FOOT, CTRL_FN, CTRL_EN, CTRL_ATNO, CTRL_NWNO, CTRL_PGNP, CTRL_PGHD,
  CTRL_IDXM, CTRL_BOKM, CTRL_TCPS, CTRL_TDUT, CTRL_TCMT, CTRL_SECD, CTRL_COLD, CTRL_FORM, CTRL_OLE, NO_SPAN_CTRLS, TEXT_CTRLS,
  isFieldCtrlId, normalizeCtrlId, fillMemoTexts, wcharAt, applyFieldEffect, isClickHereGuideText,
} from "./body-ctrl.js"
import {
  extractEquationFromSlice, nestedText, A4_HEIGHT, keepUnlessPageSpanning, tableRowCap, tableZones, arrangeCells, pictureToImageBlock, objectDescription,
  overlapText, rubyText, type Hwp5Cell,
} from "./body-objects.js"
import { userCommentText } from "../hwpx/section-shape.js"
import { cleanImageAlt } from "../shared/image-alt.js"
import { markRepeatHeader, markRowPages } from "../hwp-table-page.js"
import { CELL_PARA_PAGES } from "../table/layout-frames.js"
import { scriptLookup, deletedLookup, emphasisLookup, emphasisSpans, resolveCharStyle } from "./body-style.js"
import { noteParagraphInvisible, pageGround, shapeGround, tableGround } from "./invisible.js"

// 나눈 모듈의 이름을 이 파일에서도 그대로 내보낸다(바깥 import 줄 유지)
export { createHwp5DocState, type Hwp5DocState } from "./body-state.js"
export { unfilledClickHereGuide, isClickHereGuideText } from "./body-ctrl.js"
export { hasRealStrike, hasRealUnderline } from "./body-style.js"

/** 양식 개체 레코드 (HWPTAG_BEGIN + 75) */
const TAG_FORM_OBJECT = 0x5b
/** 글맵시 개체 요소 레코드 (HWPTAG_BEGIN + 74) */
const TAG_SHAPE_COMPONENT_TEXTART = 0x5a
/** 주석·자동 번호 모양(표 134) 0x81: 사용자 지정 문자 반복 */
const NOTE_USER_CHAR = 0x81

// ─── 본문 파싱 (문단 리스트 + 컨트롤 디스패치) ───────

/** 섹션 레코드 → IRBlock[] (테스트에서 직접 사용 가능하도록 export) */
export function parseSection(
  records: HwpRecord[],
  docInfo: HwpDocInfo | null,
  warnings: ParseWarning[],
  sectionNum: number,
  doc?: Hwp5DocState,
  pageMap?: Hwp5PageMap,
  tableIds?: Map<number, string>,
): IRBlock[] {
  const ctx: Hwp5Ctx = {
    docInfo, warnings, sectionNum, doc: doc ?? createHwp5DocState(), depth: 0,
    page: pageMap ? pageMap.base + 1 : sectionNum, pageMap, topOrdinal: 0, tableIds,
  }
  ctx.ground = ctx.pageGround = pageGround(records, docInfo?.fills)
  const memoStart = ctx.doc.memos.length
  const blocks = parseParagraphList(records, 0, records.length, ctx)
  if (ctx.doc.memos.length > memoStart) ctx.doc.unlistedMemos = ctx.doc.unlistedMemos.concat(fillMemoTexts(records, ctx.doc.memos.slice(memoStart)))
  return blocks
}

/**
 * 레코드 범위에서 문단 리스트 파싱 (rhwp body_text.rs parse_paragraph_list 패턴).
 * 표 셀/글상자/머리말/각주 내부에서도 동일하게 재귀 사용된다.
 */
function parseParagraphList(records: HwpRecord[], start: number, end: number, ctx: Hwp5Ctx): IRBlock[] {
  const blocks: IRBlock[] = []
  let i = start
  while (i < end) {
    if (records[i].tagId === TAG_PARA_HEADER) {
      const baseLevel = records[i].level
      // 실제 페이지 갱신 (#66) — 프리패스의 top-level 문단 열거와 같은 순서(level 0)
      if (baseLevel === 0 && ctx.depth === 0 && ctx.pageMap) {
        const pg = ctx.pageMap.pageAtPara[ctx.topOrdinal]
        if (pg !== undefined) ctx.page = ctx.pageMap.base + pg + 1
        ctx.topOrdinal++
      }
      let j = i + 1
      while (j < end && records[j].level > baseLevel) j++
      // 하나씩: 글상자 문단 12만 개 같은 큰 배열은 push(...) 펼침에서 호출 스택이 넘쳐 구역째 빠진다
      for (const b of parseParagraph(records, i, j, ctx)) blocks.push(b)
      i = j
    } else {
      i++
    }
  }
  return blocks
}

/** 문단 1개 파싱 → [문단 블록?, ...컨트롤 파생 블록] */
function parseParagraph(records: HwpRecord[], start: number, end: number, ctx: Hwp5Ctx): IRBlock[] {
  const header = records[start]
  const baseLevel = header.level
  const paraShapeId = header.data.length >= 10 ? header.data.readUInt16LE(8) : -1

  const textRecords: Buffer[] = []
  const charShapeIds: number[] = []
  /** 글자 모양 위치표 [WCHAR 위치, charShapeId] — 첨자 판정 */
  const charShapeRuns: Array<[number, number]> = []
  /** 변경 추적으로 지운 구간 [시작, 끝) — 변경 추적 문서만 */
  const deleted: Array<[number, number]> = []
  const ctrls: ParsedCtrl[] = []

  let i = start + 1
  while (i < end) {
    const rec = records[i]

    if (rec.tagId === TAG_CTRL_HEADER && rec.level === baseLevel + 1 && rec.data.length >= 4) {
      // 컨트롤 자식 레코드 범위 수집 (rhwp parse_paragraph 패턴)
      const childStart = i + 1
      let j = childStart
      while (j < end && records[j].level > baseLevel + 1) j++
      const idRaw = rec.data.readUInt32LE(0)
      ctrls.push({ id: normalizeCtrlId(idRaw), idRaw, data: rec.data, childStart, childEnd: j })
      i = j
      continue
    }

    if (rec.tagId === TAG_PARA_TEXT && rec.level === baseLevel + 1) {
      textRecords.push(rec.data)
    } else if (rec.tagId === TAG_CHAR_SHAPE && rec.level === baseLevel + 1 && rec.data.length >= 8) {
      // 구조: [position(u32) + charShapeId(u32)] * N
      for (let offset = 0; offset + 7 < rec.data.length; offset += 8) {
        charShapeIds.push(rec.data.readUInt32LE(offset + 4))
        charShapeRuns.push([rec.data.readUInt32LE(offset), rec.data.readUInt32LE(offset + 4)])
      }
    } else if (rec.tagId === TAG_PARA_RANGE_TAG && rec.level === baseLevel + 1 && ctx.doc.trackChanges) {
      appendTrackDeleteRanges(rec.data, deleted)
    }
    i++
  }

  const deletedAt = deleted.length > 0 ? deletedLookup(deleted) : undefined
  noteParagraphInvisible(textRecords, charShapeRuns, deletedAt, paraShapeId, `${ctx.sectionNum}:${start}`, ctx)

  // 컨트롤별 효과 계산 (인라인 치환/파생 블록/각주/링크)
  for (const ctrl of ctrls) {
    applyCtrlEffect(ctrl, records, ctx)
    // 글자처럼 취급 표는 문단 글 흐름 안의 자리 — 표지를 심어 앞뒤 글을 나눈다 (#49/#50 HWPX 대칭)
    if (ctrl.id === CTRL_TBL && ctrl.afterBlocks && ctrl.data.length >= 8 && (ctrl.data.readUInt32LE(4) & 1)) {
      ctrl.inlineText = INLINE_TABLE_MARK
    }
  }

  // 텍스트 렌더링 — 확장 컨트롤 인덱스 ↔ CTRL_HEADER 순서 매핑
  const state = createParaTextState()
  state.dollarMark = true
  state.tocLeaders = true
  state.scriptAt = scriptLookup(charShapeRuns, ctx.docInfo)
  state.emphAt = emphasisLookup(charShapeRuns, ctx.docInfo)
  if (deletedAt) state.deletedAt = deletedAt
  let inlined = false
  // 차례가 어긋난 컨트롤은 같은 ID 의 아직 안 쓴 첫 컨트롤로: ID 별 목록에 커서를 앞으로만(쓴 컨트롤은 다시 풀리지 않는다).
  // 종전 find 는 필드 끝(0x04)마다 처음부터 훑어 링크 4만 개 문단이 제곱 시간이었다
  let byId: Map<number, { list: ParsedCtrl[]; at: number }> | undefined
  const firstUnresolved = (id: number): ParsedCtrl | undefined => {
    if (!byId) {
      byId = new Map()
      for (const c of ctrls) for (const k of c.id === c.idRaw ? [c.id] : [c.idRaw, c.id]) {
        const e = byId.get(k)
        if (e) e.list.push(c)
        else byId.set(k, { list: [c], at: 0 })
      }
    }
    const e = byId.get(id)
    if (!e) return undefined
    while (e.at < e.list.length && e.list[e.at].resolved) e.at++
    return e.list[e.at]
  }
  const resolver: IndexedControlResolver = (idx, id, deleted) => {
    let ctrl = idx >= 0 && idx < ctrls.length ? ctrls[idx] : undefined
    if (!ctrl || (ctrl.idRaw !== id && ctrl.id !== id)) {
      ctrl = firstUnresolved(id)
    }
    if (!ctrl) return null
    ctrl.resolved = true
    // 변경 추적으로 지운 컨트롤(표·그리기 개체·각주·수식·글자 겹침·덧말·머리말 …): HWPX 처럼 최종본에서 뺀다. 종전엔 표와 그리기 개체만
    // 빼서 지운 각주 글과 머리말이 남았다. 지운 그림의 BinData 는 스윕에서도 뺀다
    if (deleted) {
      if (ctrl.afterBlocks) {
        const ids = (ctx.doc.deletedImageIds ??= new Set())
        const pics: IRBlock[] = []
        collectImageBlocks(ctrl.afterBlocks, pics)
        for (const pic of pics) { const sid = parseInt(pic.text ?? "", 10); if (!isNaN(sid)) ids.add(sid) }
      }
      if (ctrl.afterBlocks || ctrl.inlineText || ctrl.footnote || ctrl.running) state.deletedText = true
      ctrl.afterBlocks = ctrl.inlineText = ctrl.footnote = ctrl.noteBlocks = ctrl.noteHasTable = ctrl.running = ctrl.memo = ctrl.hiddenComment = undefined
      return null
    }
    if (ctrl.inlineText) inlined = true
    return ctrl.inlineText ?? null
  }
  for (const data of textRecords) {
    appendParaText(state, data, resolver)
  }
  for (const ctrl of ctrls) if (ctrl.running) addRunningText(ctrl, ctx)
  for (const ctrl of ctrls) if (ctrl.hiddenComment) ctx.doc.hiddenComments?.set(ctrl.data, ctrl.hiddenComment)
  // 문단 안에서 끝나지 않은 메모는 문단 끝까지 붙은 글로 (HWPX 와 같다, #180). 종전엔 짝을 못 찾아 메모가 경고 없이 빠졌다
  for (const open of state.fieldStack) if (ctrls[open.ctrlIdx]?.memo) state.fieldRanges.push({ start: open.start, end: state.text.length, ctrlIdx: open.ctrlIdx })
  if (state.deletedText && !ctx.doc.deletedWarned) {
    ctx.doc.deletedWarned = true
    ctx.warnings.push({ page: ctx.page, message: "변경추적 삭제 텍스트 출력 제외", code: "HIDDEN_TEXT_FILTERED" })
  }

  // FIELD_BEGIN/END 범위: 시작 위치 내림차순으로 고르고(뒤에서 고른 범위와 겹치면 건너뜀) 한 번에 잇는다. 하이퍼링크는 [anchor](url),
  // 미기입 누름틀의 안내문 run 은 지운다(한컴은 화면에만 흐리게 보이고 인쇄하지 않는다: PDF 실측).
  // 종전엔 범위마다 문단 글을 다시 잇고 고른 범위를 다 훑어 한 문단 링크 4만 개가 11초였다
  let text = state.text
  let fieldsApplied = false
  const memoAnchors: Array<NonNullable<ParsedCtrl["memo"]> & { raw: string }> = []
  if (state.fieldRanges.length > 0) {
    const ranges = [...state.fieldRanges].sort((a, b) => b.start - a.start)
    const edits: Array<{ start: number; end: number; text: string }> = []
    let applyFrom = Infinity // 고른 범위 중 가장 앞 시작: 내림차순이라 겹침은 이것과만 견주면 된다
    for (const r of ranges) {
      const ctrl = ctrls[r.ctrlIdx]
      // 메모: 글은 그대로 두고 붙은 글만 적는다 (#180). 붙은 글이 없는 메모도 남긴다(HWPX 와 같다)
      if (ctrl?.memo) { memoAnchors.push({ ...ctrl.memo, raw: text.slice(r.start, r.end) }); continue }
      if (!ctrl || r.end <= r.start) continue
      if (r.end > applyFrom) continue
      const anchor = text.slice(r.start, r.end)
      if (ctrl.guide !== undefined) {
        if (ctx.doc.includeFieldPlaceholders) continue
        const plain = anchor.replaceAll(LITERAL_DOLLAR_MARK, "$").replaceAll(LITERAL_LT_MARK, "<") // 안내문 원문과 맞댄다
        if (isClickHereGuideText(plain, ctrl.guide)) {
          edits.push({ start: r.start, end: r.end, text: "" })
          applyFrom = r.start
        }
        continue
      }
      if (!ctrl.href) continue
      const href = sanitizeHref(ctrl.href)
      if (!href) continue
      if (!anchor.trim() || anchor.includes(INLINE_TABLE_MARK)) continue
      edits.push({ start: r.start, end: r.end, text: `[${escapeLinkLabel(anchor)}](${href})` }) // 라벨 [·] 는 문자 참조로 ("[a]b](주소)" 방지)
      applyFrom = r.start
    }
    if (edits.length > 0) {
      const parts: string[] = []
      let at = 0
      for (let k = edits.length - 1; k >= 0; k--) { parts.push(text.slice(at, edits[k].start), edits[k].text); at = edits[k].end }
      parts.push(text.slice(at))
      text = parts.join("")
      fieldsApplied = true
    }
  }
  // 리터럴 $ → \$ (필드 위치를 다 쓴 뒤라 이제 두 글자로 늘려도 된다, escapeLiteralDollar 규약)
  if (text.includes(LITERAL_DOLLAR_MARK)) text = text.replaceAll(LITERAL_DOLLAR_MARK, "\\$")
  text = resolveLiteralLt(text)
  // 글자마다 여닫은 첨자 태그 정리 — HWPX section-walker 와 같은 꼴로
  text = tidyScriptTags(text)
  // 목차 항목(채움 탭 + 쪽 번호 줄) 판정 — 채움 탭 표지는 여기서 보통 탭이 된다 (#121, HWPX 와 같은 규칙)
  const toc = takeTocLeaders(text)
  text = toc.text
  // 인라인 강조 span — HWPX run-spans 와 같은 문단만: 개체·글 담은 컨트롤(각주 등)·강제 줄바꿈이 든 문단은 평문 경로(HWPX 는
  // 그런 문단에서 강조를 내지 않는다), 링크·누름틀 안내문·목차 문단은 글 위치가 어긋나 평문 경로. 필드는 글을 문단에 두므로 막지 않는다
  const holdsText = (c: ParsedCtrl): boolean => {
    for (let k = c.childStart; k < c.childEnd; k++) {
      if (records[k].tagId !== TAG_PARA_TEXT) continue
      const st = createParaTextState()
      appendParaText(st, records[k].data)
      if (st.text.trim()) return true
    }
    return false
  }
  const noSpan = ctx.plainText || inlined || fieldsApplied || toc.tocEntry || text.includes("\n")
    || ctrls.some(c => NO_SPAN_CTRLS.has(c.id) || (TEXT_CTRLS.has(c.id) && holdsText(c)))
  const spans = !noSpan ? emphasisSpans(state, text) : undefined
  if (memoAnchors.length) {
    const plain = (t: string): string => resolveLiteralLt(t.replaceAll(LITERAL_DOLLAR_MARK, "$")).replace(/\\</g, "<").replace(/[ \t]+/g, " ").trim()
    const paragraph = plain(text.replaceAll(INLINE_TABLE_MARK, ""))
    for (const { raw, ...memo } of memoAnchors.reverse()) {
      const anchor = plain(raw.replaceAll(INLINE_TABLE_MARK, ""))
      ctx.doc.memos.push({ text: "", ...memo, anchor, paragraph, offset: Math.max(0, paragraph.indexOf(anchor)) })
    }
  }

  // 문단번호/글머리표/개요 처리 (DocInfo PARA_SHAPE headType)
  let headingLevel = 0
  let headMarker: string | null = null
  let checkBox = false
  const ps = ctx.docInfo && paraShapeId >= 0 && paraShapeId < ctx.docInfo.paraShapes.length
    ? ctx.docInfo.paraShapes[paraShapeId]
    : null
  if (ps && ps.headType > 0) {
    if (ps.headType === 1) {
      // 개요 — paraLevel 0-6 → heading 1-6 (개요 7수준은 H6로 클램프). 목차 항목은 개요 문단 모양을 빌려도 제목이 아니다
      if (!toc.tocEntry) headingLevel = Math.min(ps.paraLevel + 1, 6)
    }
    if (ps.headType === 1 || ps.headType === 2) {
      // 개요/번호 → NUMBERING 카운터 전진 + ^N 치환
      const nid = ps.numberingId || (ps.headType === 1 ? ctx.doc.outlineNumberingId : 0)
      const numbering = nid >= 1 ? ctx.docInfo?.numberings[nid - 1] : undefined
      if (numbering) {
        const counters = ctx.doc.numbering.advance(nid, ps.paraLevel)
        const fmt = numbering.levelFormats[Math.min(ps.paraLevel, 6)]
        if (fmt) {
          const headText = expandNumberingFormat(fmt, counters, numbering)
          if (headText) headMarker = headText
        }
      }
    } else if (ps.headType === 3) {
      // 글머리표 — U+FFFF는 이미지 글머리표 (문자 렌더링 불가)
      const bullet = ps.numberingId >= 1 ? ctx.docInfo?.bullets[ps.numberingId - 1] : undefined
      if (bullet && bullet.char !== "￿") {
        // 체크형은 켜진 문단에 켜진 글자를 찍는다. 켜진 글자가 없으면 아무것도 찍지 않는다 (HWPX resolveParaHeading 과 같다)
        headMarker = (ps.checked ? bullet.checkedChar : undefined) ?? bullet.char
        checkBox = bullet.checkedChar !== undefined && deleted.length === 0
      }
    }
  }

  if (toc.tocEntry) for (const line of text.split("\n")) if (line.trim()) {
    ctx.doc.tocTexts.add(line.trim())
    if (headMarker) ctx.doc.tocTexts.add(`${headMarker} ${line.trim()}`)
  }
  return emitParagraphBlocks({
    text,
    headMarker,
    checkBox,
    headingLevel,
    tocEntry: toc.tocEntry,
    style: ctx.docInfo && charShapeIds.length > 0 ? resolveCharStyle(charShapeIds, ctx.docInfo) : undefined,
    footnotes: ctrls.filter(c => c.footnote).map(c => c.footnote!),
    footnoteBlocks: ctrls.some(c => c.noteHasTable) ? ctrls.flatMap(c => c.footnote ? c.noteBlocks ?? [] : []) : undefined,
    // 컨트롤 파생 블록 (표/이미지/글상자) — 컨트롤 순서대로
    objects: ctrls.filter(c => c.afterBlocks).map(c => ({ blocks: c.afterBlocks!, table: c.id === CTRL_TBL, inline: c.inlineText === INLINE_TABLE_MARK })),
    pageNumber: ctx.page,
    spans,
  })
}

/** 컨트롤 종류별 디스패치 (rhwp control.rs parse_control 대응) */
function applyCtrlEffect(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx): void {
  // 중첩 상한 아래 표·그리기 개체는 구조 없이 안 글만 그 자리에 (nestedText)
  if (ctx.depth >= MAX_NEST_DEPTH && (ctrl.id === CTRL_TBL || ctrl.id === CTRL_GSO)) {
    ctrl.inlineText = nestedText(records, ctrl.childStart, ctrl.childEnd) || undefined
    return
  }
  switch (ctrl.id) {
    case CTRL_TBL: {
      // 표를 세우지 않은 표(칸 예산)는 칸 글 문단이 표 자리에 온다
      // 글자처럼 놓은 표가 든 줄이 뒤 쪽이면 표와 그 안 블록을 그 쪽에 (프리패스 ctrlPages: 본문·칸 안 중첩 표 모두)
      const cp = ctx.pageMap?.ctrlPages?.get(ctrl.childStart - 1)
      const paraPage = ctx.page
      if (cp !== undefined) ctx.page = ctx.pageMap!.base + cp + 1
      const out = parseTableControl(ctrl, records, ctx)
      if (Array.isArray(out)) { if (out.length) ctrl.afterBlocks = out }
      else if (out) ctrl.afterBlocks = [{ type: "table", table: out, pageNumber: ctx.page }]
      ctx.page = paraPage
      return
    }
    case CTRL_GSO: {
      const cp = ctx.pageMap?.ctrlPages?.get(ctrl.childStart - 1)
      const paraPage = ctx.page
      if (cp !== undefined) ctx.page = ctx.pageMap!.base + cp + 1
      const blocks = parseGsoControl(ctrl, records, ctx)
      if (blocks.length > 0) ctrl.afterBlocks = blocks
      ctx.page = paraPage
      return
    }
    case CTRL_EQED: {
      // 변환 실패는 그 수식만 버리고 경고(HWPX 와 같다). 종전엔 예외가 구역 읽기까지 올라가 구역 하나가 통째로 빠졌다
      try {
        const eq = extractEquationFromSlice(records, ctrl.childStart, ctrl.childEnd)
        // 수식 캡션: EQEDIT 앞 LIST_HEADER 문단(HWPX hp:equation > hp:caption 과 같은 글). 캡션 방향(속성 u32@8 아래 2비트) 왼쪽·위면 수식 앞
        let cap = ""
        let first = false
        for (let i = ctrl.childStart; i < ctrl.childEnd && records[i].tagId !== TAG_EQEDIT; i++) {
          if (records[i].tagId !== TAG_LIST_HEADER) continue
          let end = i + 1
          while (end < ctrl.childEnd && records[end].tagId !== TAG_EQEDIT) end++
          cap = blocksPlainText(parseParagraphList(records, i + 1, end, { ...ctx, depth: ctx.depth + 1 }), " ").trim()
          first = records[i].data.length >= 12 && (records[i].data.readUInt32LE(8) & 3) % 2 === 0
          break
        }
        const parts = cap ? (first ? [cap, eq] : [eq, cap]) : [eq]
        if (eq || cap) ctrl.inlineText = parts.filter(Boolean).join(" ")
      } catch {
        ctx.warnings.push({ page: ctx.page, message: "수식 LaTeX 변환 실패: 수식 텍스트 제외", code: "PARTIAL_PARSE" })
      }
      return
    }
    case CTRL_FN:
    case CTRL_EN: {
      applyNoteEffect(ctrl, records, ctx, ctrl.id === CTRL_FN ? 1 : 2)
      return
    }
    case CTRL_HEAD:
    case CTRL_FOOT: {
      readRunningText(ctrl, records, ctx)
      return
    }
    case CTRL_ATNO: {
      // 자동 번호 (표 144): attr(u32) + number(u16) + 사용자기호 + 앞장식 + 뒤장식 (WCHAR)
      if (ctrl.data.length >= 8) {
        const attr = ctrl.data.readUInt32LE(4)
        const type = attr & 0x0f
        const format = (attr >>> 4) & 0xff
        // 쪽 번호(0)·전체 쪽수(6)는 조판 때 정해지는 값이라 저장값도 나온 차례도 그 쪽 번호가 아니다(편람 본문 "－346－"). HWPX
        // (isRenderedAutoNum)처럼 글로 내지 않는다. 종전엔 차례대로 1, 2, 3 을 찍어 목차에 12쪽인 장의 머리말이 "제Ⅱ장 … 4" 였다
        if (type === 0 || type === 6) return
        // 각주·미주·그림·표·수식 번호는 한/글이 저장해 둔 값(u16@8, HWPX hp:autoNum num 과 같은 값)을 쓴다 — 문서 차례로 세면 세는
        // 경로를 타지 않는 앞 캡션만큼 모자랐다(tac-img-02 "<그림 5> 싱크홀 맵" 이 그림 3). 0 이면(저장 안 한 파일) 센다
        const stored = ctrl.data.length >= 10 ? ctrl.data.readUInt16LE(8) : 0
        const num = stored || (ctx.doc.autoCounters.get(type) ?? 1)
        ctx.doc.autoCounters.set(type, num + 1)
        // 0x81 은 번호 대신 사용자 기호(u16@10, 예 ※)
        if (format === NOTE_USER_CHAR) {
          ctrl.inlineText = [12, 10, 14].map(at => ctrl.data.length >= at + 2 ? wcharAt(ctrl.data, at) : "").join("")
          return
        }
        const prefix = ctrl.data.length >= 14 ? wcharAt(ctrl.data, 12) : ""
        const suffix = ctrl.data.length >= 16 ? wcharAt(ctrl.data, 14) : ""
        ctrl.inlineText = `${prefix}${formatHwpNumber(num, shapeFormatToNumFmt(format))}${suffix}`
      }
      return
    }
    case CTRL_NWNO: {
      // 새 번호 지정 — 해당 종류의 카운터를 재설정 (표시 없음)
      if (ctrl.data.length >= 10) {
        const attr = ctrl.data.readUInt32LE(4)
        const type = attr & 0x0f
        const num = ctrl.data.readUInt16LE(8)
        if (num > 0) ctx.doc.autoCounters.set(type, num)
      }
      return
    }
    case CTRL_SECD: {
      // 구역 정의 — 개요 번호 ID (ctrl_id 4 + flags 4 + 간격 2*3 + tab 4 = offset 18)
      if (ctrl.data.length >= 20) {
        ctx.doc.outlineNumberingId = ctrl.data.readUInt16LE(18)
      }
      // 주석 모양(FOOTNOTE_SHAPE) — 첫째가 각주, 둘째가 미주. 속성 아래 8비트가 번호 모양
      let note = 1
      for (let i = ctrl.childStart; i < ctrl.childEnd && note <= 2; i++) {
        if (records[i].tagId !== TAG_FOOTNOTE_SHAPE || records[i].data.length < 4) continue
        if (records[i].data.length >= 6) ctx.doc.noteUserChars.set(note, wcharAt(records[i].data, 4))
        ctx.doc.noteFormats.set(note++, records[i].data.readUInt32LE(0) & 0xff)
      }
      return
    }
    case CTRL_OLE: {
      ctx.warnings.push({ page: ctx.page, message: "스킵된 OLE 개체", code: "SKIPPED_OLE" })
      return
    }
    // 글자 겹침 — ctrl id 뒤 글자 수(WORD)·겹친 글자(WCHAR[n])·테두리 종류(BYTE, 0 = 없음). 종전엔 건너뛰어 법령 서식 원 번호(⑯·⑰)가 빠졌다
    case CTRL_TCPS: {
      ctrl.inlineText = overlapText(ctrl.data) || undefined
      return
    }
    // 덧말: ctrl id 뒤 본말(WORD 글자 수 + WCHAR)·덧말(같은 꼴) 글. 본말은 이 컨트롤 데이터에만 있어(문단 글에는 컨트롤 자리뿐) 건너뛰면
    // 낱말이 빠졌다("앞 뒤"). HWPX 와 같게 본말 뒤에 빈칸을 두고 덧말을 낸다. 리터럴 $·< 는 문단 글과 같은 표지로
    case CTRL_TDUT: {
      ctrl.inlineText = rubyText(ctrl.data).replaceAll("$", LITERAL_DOLLAR_MARK).replaceAll("<", LITERAL_LT_MARK) || undefined
      return
    }
    // 양식 개체: 입력 상자("tde+")와 콤보 상자("boc+")는 적힌 글(Text), 명령 단추("tbp+")는 이름, 선택 상자·라디오 단추는 한컴이 인쇄하는 상자 기호와 캡션(HWPX hp:checkBtn·hp:radioBtn 과 같은 글). 캡션·값은 자식
    // FORM_OBJECT(종류 id 4바이트, 글자 수 WORD@12, 속성 문자열@14)에, 개체 폭은 개체 공통 속성(u32@16)에 있다. 종전엔 통째로 건너뛰어
    // form-002.hwp 의 선택 상자가 하나도 안 나왔다
    case CTRL_FORM: {
      let rec: Buffer | undefined
      for (let k = ctrl.childStart; k < ctrl.childEnd && !rec; k++) if (records[k].tagId === TAG_FORM_OBJECT) rec = records[k].data
      const kind = rec && rec.length >= 14 ? rec.toString("latin1", 0, 4) : ""
      if (!rec || !/^(?:tb[crp]|tde|boc)\+$/.test(kind) || ctrl.data.length < 20) return
      const p = formProps(rec.toString("utf16le", 14, Math.min(rec.length, 14 + rec.readUInt16LE(12) * 2)))
      // 여러 줄 입력 상자의 CRLF 는 줄바꿈 하나, 다른 제어 글자는 뺀다(U+001E 는 파서 안 표 자리 표지라 문단이 갈라졌다)
      const printed = Number(p.get("Printable") ?? 1) !== 0
      const label = kind === "tde+" ? editText((p.get("Text") ?? "").replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f]/g, ""), p.get("PasswordChar") ?? "")
        : kind === "boc+" ? (printed ? p.get("Text") ?? "" : "")
        : kind === "tbp+" ? (printed ? pushButtonText(p.get("Caption") ?? "") : "")
        : formButtonLabel(Number(p.get("Value") ?? 0) === 1, kind === "tbr+", ctrl.data.readUInt32LE(16), p.get("Caption") ?? "")
      ctrl.inlineText = label.replaceAll("$", LITERAL_DOLLAR_MARK).replaceAll("<", LITERAL_LT_MARK)
      return
    }
    // 숨은 설명: 본문에 내지 않는다. 글은 받을 곳이 있을 때만 모은다
    case CTRL_TCMT:
      if (ctx.doc.hiddenComments) ctrl.hiddenComment = nestedText(records, ctrl.childStart, ctrl.childEnd).replaceAll(LITERAL_DOLLAR_MARK, "$").replaceAll(LITERAL_LT_MARK, "<")
      return
    // 단 정의/쪽번호 위치/감추기/찾아보기/책갈피: 본문 텍스트 없음 또는 의도적 스킵
    case CTRL_COLD:
    case CTRL_PGNP:
    case CTRL_PGHD:
    case CTRL_IDXM:
    case CTRL_BOKM:
      return
    default: {
      if (isFieldCtrlId(ctrl.id)) {
        applyFieldEffect(ctrl)
        return
      }
      // 알 수 없는 컨트롤 — LIST_HEADER 문단 리스트가 있으면 텍스트 보존 (정보손실 방지)
      const blocks = parseListHeaderParagraphs(ctrl, records, ctx)
      if (blocks.length > 0) ctrl.afterBlocks = blocks
    }
  }
}

/** 컨트롤 자식에서 첫 LIST_HEADER 이후의 문단 리스트 파싱 (rhwp find_list_header_paragraphs) */
function parseListHeaderParagraphs(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx): IRBlock[] {
  if (ctx.depth >= MAX_NEST_DEPTH) {
    const text = nestedText(records, ctrl.childStart, ctrl.childEnd)
    return text ? [{ type: "paragraph", text: resolveLiteralLt(text.replaceAll(LITERAL_DOLLAR_MARK, "\\$")), pageNumber: ctx.page }] : []
  }
  for (let i = ctrl.childStart; i < ctrl.childEnd; i++) {
    if (records[i].tagId === TAG_LIST_HEADER) {
      return parseParagraphList(records, i + 1, ctrl.childEnd, { ...ctx, depth: ctx.depth + 1 })
    }
  }
  return []
}

/** 각주('fn  ')/미주('en  ') — 번호 + 장식문자 + 내용 (rhwp parse_footnote_control) */
function applyNoteEffect(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx, autoType: number): void {
  // ctrl 데이터: ctrl_id(4) + 번호(u32 — 아래 16비트 번호, 위 16비트 사용자 기호) + before(WCHAR) + after(WCHAR) + 속성(u32)
  // 번호는 한/글이 저장해 둔 값을 쓴다(HWPX hp:footNote number 와 같은 값 — 문서 차례로 센 계수기는 내용 안 atno 가 번호를 건너뛰게
  // 해 "1) 3) 5) 9)" 가 됐다). 번호 모양은 구역의 주석 모양이 정한다(종전엔 뒤 속성 u32 를 모양으로 읽었다).
  // 각주 내용 안의 atno(자동번호)가 같은 카운터를 소비하므로 카운터를 이 번호에 맞추고, 내용 파싱 후 안 움직였으면 직접 전진시킨다
  const stored = ctrl.data.length >= 8 ? ctrl.data.readUInt32LE(4) & 0xffff : 0
  const num = stored || (ctx.doc.autoCounters.get(autoType) ?? 1)
  ctx.doc.autoCounters.set(autoType, num)

  let before = ""
  let after = ""
  if (ctrl.data.length >= 12) {
    before = wcharAt(ctrl.data, 8)
    after = wcharAt(ctrl.data, 10)
  }
  // 번호 모양 0x81 은 사용자 기호(개체의 번호 칸 위 16비트, 없으면 구역 정의의 기호). 종전엔 "※" 가 "1" 이 됐다
  const userChar = ctx.doc.noteFormats.get(autoType) === NOTE_USER_CHAR
  const formatted = userChar ? (ctrl.data.length >= 8 && wcharAt(ctrl.data, 6)) || ctx.doc.noteUserChars.get(autoType) || ""
    : formatHwpNumber(num, shapeFormatToNumFmt(ctx.doc.noteFormats.get(autoType) ?? 0))
  const marker = before || after || userChar ? `${before}${formatted}${after}` : `${formatted})`

  // 주석·머리말은 쪽의 제자리에 찍힌다: 그것을 단 칸의 바탕이 아니라 쪽 배경 위다
  const blocks = parseListHeaderParagraphs(ctrl, records, { ...ctx, ground: ctx.pageGround })
  const content = blocksPlainText(blocks, " ")
  if ((ctx.doc.autoCounters.get(autoType) ?? 1) <= num) {
    ctx.doc.autoCounters.set(autoType, num + 1)
  }
  ctrl.inlineText = marker
  // 각주 내용 첫머리의 atno가 이미 같은 마커를 생성했으면 중복 방지
  if (content) ctrl.footnote = content.startsWith(marker) ? content : `${marker} ${content}`
  // 주석 본문 구조 — HWPX collectSubListContent 와 같은 모양(글·표, 그림 제외, 머리 번호는 footnote 와 같게) (#149)
  if (content) {
    const kept = blocks.filter(b => b.type !== "image")
    ctrl.noteBlocks = content.startsWith(marker) ? kept : [{ type: "paragraph", text: marker, pageNumber: ctx.page }, ...kept]
    ctrl.noteHasTable = kept.some(b => b.type === "table" && b.table)
  }
}

/** 쪽 번호 자리(atno 종류 0) 컨트롤인가 */
const isPageNumberCtrl = (r: HwpRecord): boolean =>
  r.tagId === TAG_CTRL_HEADER && r.data.length >= 8 && normalizeCtrlId(r.data.readUInt32LE(0)) === CTRL_ATNO && (r.data[4] & 0x0f) === 0

/** 머리말('head')/꼬리말('foot') 글 읽기. 담기는 문단 글에서 지운 구간을 가린 뒤(addRunningText) */
function readRunningText(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx): void {
  const text = blocksPlainText(parseListHeaderParagraphs(ctrl, records, { ...ctx, ground: ctx.pageGround, running: true }), "\n")
  if (!text) return
  // 쪽 번호와 장식뿐인 머리말·꼬리말("- 1 -" 에서 번호가 빠진 "- -")은 본문 정보가 아니다 (HWPX section-walker 와 같은 판정)
  if (!/\p{L}/u.test(text) && records.slice(ctrl.childStart, ctrl.childEnd).some(isPageNumberCtrl)) return
  ctrl.running = text
}

/** 머리말·꼬리말 담기: 문서당 1회, 동일 텍스트 중복 제거 */
function addRunningText(ctrl: ParsedCtrl, ctx: Hwp5Ctx): void {
  const isHeader = ctrl.id === CTRL_HEAD, text = ctrl.running!
  const key = (isHeader ? "h:" : "f:") + text
  if (ctx.doc.headerTexts.has(key)) return
  ctx.doc.headerTexts.add(key)
  const block: IRBlock = { type: "paragraph", text, pageNumber: ctx.page }
  if (isHeader) ctx.doc.headerBlocks.push(block)
  else ctx.doc.footerBlocks.push(block)
}

// ─── 표 파싱 ─────────────────────────────────────────

/**
 * 표 컨트롤 파싱 (rhwp parse_table_control).
 * HWPTAG_TABLE 레코드 '이전'의 LIST_HEADER는 캡션, '이후'는 셀.
 * 격자가 셀 수의 SPARSE_GRID_RATIO 배를 넘거나 문서 표 칸 예산을 넘으면 표 대신 캡션·칸 글 문단 블록을 돌려준다
 */
function parseTableControl(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx): IRTable | IRBlock[] | null {
  if (ctx.depth >= MAX_NEST_DEPTH) return null
  const { childStart, childEnd } = ctrl
  // sourceId — CTRL_HEADER 레코드 인덱스(childStart − 1)로 프리패스 순번을 찾는다 (렌더 어댑터와 같은 키)
  const sourceId = ctx.tableIds?.get(childStart - 1)

  // HWPTAG_TABLE 레코드에서 행/열 수 — 직계 자식 레벨(CTRL_HEADER + 1)의 것만. 캡션 문단 안 표는 자기 TABLE
  // 레코드를 바깥 TABLE 보다 먼저 방출하므로 첫 TABLE 을 집으면 행/열이 그 표 것이 되고 캡션이 잘린다
  // (rhwp #3528 — 저장 순서 CTRL_HEADER → 캡션 LIST_HEADER·문단 → TABLE → 셀). hwp5-patch 스캔과 같은 규칙
  const directLevel = records[childStart - 1].level + 1
  let rows = 0
  let cols = 0
  let tableIdx = -1
  for (let i = childStart; i < childEnd; i++) {
    if (records[i].tagId === TAG_TABLE && records[i].level === directLevel && records[i].data.length >= 8) {
      // 선언 행 수는 칸을 다 모은 뒤 tableRowCap 으로 묶는다
      rows = records[i].data.readUInt16LE(4)
      cols = Math.min(records[i].data.readUInt16LE(6), MAX_COLS)
      tableIdx = i
      break
    }
  }
  if (tableIdx < 0) return null

  // 캡션: TABLE 레코드 이전의 LIST_HEADER — 문단 리스트 머리 8바이트 뒤 캡션 속성의 낮은 두 비트가 방향(0 왼쪽·1 오른쪽·2 위·3 아래,
  // 같은 문서 HWPX 의 hp:caption side 와 일치)
  let caption: string | undefined
  let captionBelow = false
  for (let i = childStart; i < tableIdx; i++) {
    if (records[i].tagId === TAG_LIST_HEADER) {
      const capBlocks = parseParagraphList(records, i + 1, tableIdx, { ...ctx, depth: ctx.depth + 1 })
      const capText = blocksPlainText(capBlocks, " ")
      if (capText) caption = capText
      captionBelow = records[i].data.length >= 12 && (records[i].data.readUInt32LE(8) & 3) === 3
      break
    }
  }

  // 셀: TABLE 레코드 이후의 LIST_HEADER
  const cells: Hwp5Cell[] = [], listAt: number[] = [], under = tableGround(records[tableIdx].data, ctx.docInfo?.fills)
  let i = tableIdx + 1
  while (i < childEnd) {
    const rec = records[i]
    if (rec.tagId === TAG_LIST_HEADER) {
      const cellLevel = rec.level
      let j = i + 1
      while (j < childEnd) {
        const r = records[j]
        if (r.level < cellLevel) break
        if (r.level === cellLevel && (r.tagId === TAG_LIST_HEADER || r.tagId === TAG_TABLE)) break
        j++
      }
      cells.push(parseCell(records, i, j, ctx, under(rec.data)))
      listAt.push(i)
      i = j
      continue
    }
    i++
  }

  if (cells.length === 0) return null
  const rowCap = tableRowCap(records[tableIdx].data, cells)
  // 격자 상한 밖 칸은 버리지 않고 마지막 칸 글에 합친다: 표 모양이 원본과 달라졌음을 알린다
  const folded = (n: number): void => {
    ctx.warnings.push({ page: ctx.page, message: `표 칸 ${n}개가 격자 상한(행 ${rowCap}·열 ${MAX_COLS}·칸 ${MAX_TABLE_CELLS}) 밖이라 마지막 칸에 글을 합쳤습니다`, code: "TRUNCATED_TABLE" })
  }
  // 칸 예산: 격자를 깔기 전에 묻는다. 종전엔 칸마다 행·열 자리를 엇갈리게 둔 계단꼴 셀 1만 개 표 하나가 1만×200 격자였고
  // 문서 단위 예산이 없어 표 수만큼 곱해졌다(표 4개 107KB 가 최대 RSS 1.4GB·42.5초). 세우지 않는 표는 캡션과 칸 글을 문단으로(글 손실 금지)
  const asParagraphs = (): IRBlock[] => {
    const cap: IRBlock[] = caption ? [{ type: "paragraph", text: caption, pageNumber: ctx.page }] : []
    const body = cells.flatMap(c => c.paras ?? [])
    return captionBelow ? [...body, ...cap] : [...cap, ...body]
  }

  // colAddr/rowAddr 절대 좌표 — builder 직접 배치로 HWPX 와 같은 표 계약(후행 빈 열 트림 등, ir-assemble.ts)
  if (cells.some(c => c.colAddr !== undefined && c.rowAddr !== undefined)) {
    const size = addressedGridSize(cells, rows, cols, rowCap)
    if (!claimTableCells(ctx.doc.tableBudget, size.rows * size.cols, cells.length)) return asParagraphs()
    applyZoneEdges(cells, tableZones(records[tableIdx].data, ctx.docInfo?.borderEdges))
    const table = buildAddressedTable(cells, rows, cols, ctx.doc.keepTrailingEmptyCols, rowCap, folded)
    if (!table) return null
    if (caption) table.caption = caption
    if (caption && captionBelow) table.captionBelow = true
    if (sourceId) table.sourceId = sourceId
    keepUnlessPageSpanning(table, cells)
    markTableRowPages(table, childStart - 1, ctx, records[tableIdx].data)
    // 칸 문단이 여러 쪽에 놓인 칸: 문단마다 쪽 (틀 표 풀기가 칸 글을 문단으로 꺼낼 때, #373)
    const pm = ctx.pageMap
    if (pm?.cellPages?.size) cells.forEach((c, n) => {
      const marks = pm.cellPages!.get(listAt[n]), target = marks && table.cells[c.rowAddr ?? 0]?.[c.colAddr ?? 0]
      if (target) CELL_PARA_PAGES.set(target, marks!.map(m => ({ ...m, page: pm.base + m.page + 1 })))
    })
    return table
  }

  // 좌표 없는 셀 + 행·열 0 손상 레코드 — 셀마다 한 행으로 (글 손실 금지)
  if (rows === 0 || cols === 0) { rows = cells.length; cols = 1 }
  rows = Math.min(rows, rowCap, Math.floor(MAX_TABLE_CELLS / cols))
  if (!claimTableCells(ctx.doc.tableBudget, rows * cols, cells.length)) return asParagraphs()
  const cellRows = arrangeCells(rows, cols, cells, folded)
  const table = buildTable(cellRows, { keepAnchoredEmptyCols: ctx.doc.keepTrailingEmptyCols })
  if (caption && table.rows > 0) table.caption = caption
  if (caption && captionBelow && table.rows > 0) table.captionBelow = true
  if (sourceId && table.rows > 0) table.sourceId = sourceId
  keepUnlessPageSpanning(table, cells)
  markTableRowPages(table, childStart - 1, ctx, records[tableIdx].data)
  const pm = ctx.pageMap
  if (pm?.cellPages?.size && table.rows > 0) {
    const idxOf = new Map(cells.map((c, n) => [c, listAt[n]]))
    for (let r = 0; r < cellRows.length; r++) for (let c = 0; c < cellRows[r].length; c++) {
      const lh = idxOf.get(cellRows[r][c])
      const marks = lh !== undefined ? pm.cellPages!.get(lh) : undefined
      const target = marks && table.cells[r]?.[c]
      if (target) CELL_PARA_PAGES.set(target, marks!.map(m => ({ ...m, page: pm.base + m.page + 1 })))
    }
  }
  return table.rows > 0 ? table : null
}

/** 행 사이에서 쪽을 넘는 본문 표면 칸에 행 쪽 표시 (#369). 프리패스는 본문(깊이 0) 표만 셌다.
 *  TABLE 속성 bit 2(머리 행 반복)가 서면 머리 칸을 기억해 쪽별 사영이 이어진 쪽 조각 앞에 다시 붙인다 */
function markTableRowPages(table: IRTable, ctrlIdx: number, ctx: Hwp5Ctx, tableAttr: Buffer): void {
  const rp = ctx.pageMap?.rowPages?.get(ctrlIdx)
  // 칸 안 중첩 표는 프리패스가 행 쪽을 센 표(캐시가 담지 않은 중첩 표로 칸을 키운 표, #373)만
  if (ctx.depth !== 0 && !rp) return
  const toPage = (p: number): number => ctx.pageMap!.base + p + 1
  if (rp) markRowPages(table, rp.map(toPage), ctx.pageMap?.rowEnds?.get(ctrlIdx)?.map(toPage))
  if (tableAttr.length >= 4 && (tableAttr.readUInt32LE(0) & 0x04) !== 0) markRepeatHeader(table)
}

/**
 * 표 셀 파싱 (rhwp parse_cell) — LIST_HEADER 구조:
 *   paraCount(u16) + listAttr(u32) + widthRef(u16) + colAddr(u16) + rowAddr(u16) + colSpan(u16) + rowSpan(u16)
 *   offset: 0          2              6              8              10             12             14
 * widthRef bit 2 = 제목 셀(is_header).
 * 셀 내부 문단 리스트는 재귀 파싱 — 중첩표는 IRCell.blocks에 IRBlock(type:'table')로 보존.
 * under 는 칸에 채움이 없을 때 뒤에 보이는 표 영역·표 바탕 (hwp5/invisible.ts tableGround)
 */
function parseCell(records: HwpRecord[], lhIdx: number, end: number, ctx: Hwp5Ctx, under?: Ground): Hwp5Cell {
  const rec = records[lhIdx]
  let colSpan = 1
  let rowSpan = 1
  let colAddr: number | undefined
  let rowAddr: number | undefined
  let isHeader = false
  if (rec.data.length >= 16) {
    isHeader = (rec.data.readUInt16LE(6) & 0x04) !== 0
    colAddr = rec.data.readUInt16LE(8)
    rowAddr = rec.data.readUInt16LE(10)
    const cs = rec.data.readUInt16LE(12)
    const rs = rec.data.readUInt16LE(14)
    if (cs > 0) colSpan = Math.min(cs, MAX_COLS)
    if (rs > 0) rowSpan = Math.min(rs, MAX_ROWS)
  }

  const blocks = ctx.depth < MAX_NEST_DEPTH
    ? parseParagraphList(records, lhIdx + 1, end, { ...ctx, depth: ctx.depth + 1, plainText: false, ground: (rec.data.length >= 34 ? ctx.docInfo?.fills?.[rec.data.readUInt16LE(32) - 1] : undefined) ?? under ?? ctx.ground })
    : []

  // 하위 호환 텍스트: 문단 평탄화 + 이미지 sentinel + 중첩표 평문 (각주는 문단 글에 접힌다)
  const { text, hasStructure } = cellTextFromBlocks(blocks)
  const cell: Hwp5Cell = { text, colSpan, rowSpan, colAddr, rowAddr, paras: blocks }
  if (hasStructure && blocks.length > 0) cell.blocks = blocks
  if (isHeader) cell.isHeader = true
  if (rec.data.length >= 24 && rec.data.readUInt32LE(20) > A4_HEIGHT) cell.pageSpanning = true
  if (rec.data.length >= 34) {
    const borderFillId = rec.data.readUInt16LE(32)
    const definitions = ctx.docInfo?.borderEdges
    // 1-based 목록이 확인되면 0은 선 없음이다. 정의가 없는 파일은 미상으로 유지한다.
    const edges = borderFillId === 0 && definitions?.length
      ? { t: false, b: false, l: false, r: false }
      : definitions?.[borderFillId - 1]
    if (edges) cell.edges = edges
  }
  return cell
}

// ─── 그리기 개체(GSO) 파싱 ───────────────────────────

/**
 * GSO 컨트롤 파싱 (rhwp parse_gso_control).
 * - SHAPE_COMPONENT '이전' LIST_HEADER = 캡션
 * - SHAPE_COMPONENT '이후' 첫 LIST_HEADER = 글상자 문단 리스트
 * - SHAPE_COMPONENT_PICTURE 레코드 → binDataId(고정 오프셋 71) → 이미지 블록
 */
function parseGsoControl(ctrl: ParsedCtrl, records: HwpRecord[], ctx: Hwp5Ctx): IRBlock[] {
  if (ctx.depth >= MAX_NEST_DEPTH) return []
  const { childStart, childEnd } = ctrl
  const blocks: IRBlock[] = []

  // 첫 SHAPE_COMPONENT(_CONTAINER) 위치
  let scIdx = -1
  for (let i = childStart; i < childEnd; i++) {
    const t = records[i].tagId
    if (t === TAG_SHAPE_COMPONENT || t === TAG_SHAPE_COMPONENT_CONTAINER) {
      scIdx = i
      break
    }
  }
  // 글맵시(SHAPE_COMPONENT_TEXTART): 레코드 안 글 자리를 공개 문서로 확인하지 못해 글은 내지 않고 빠졌다는 경고만 (HWPX 는 text 속성으로 낸다)
  for (let i = childStart; i < childEnd && !ctx.doc.textartWarned; i++) {
    if (records[i].tagId !== TAG_SHAPE_COMPONENT_TEXTART) continue
    ctx.doc.textartWarned = true
    ctx.warnings.push({ page: ctx.page, message: "글맵시 글 제외: HWP 글맵시 개체", code: "UNSUPPORTED_ELEMENT" })
  }

  // 캡션: SHAPE_COMPONENT 이전의 LIST_HEADER. 그림 하나($pic)의 캡션 방향(표 캡션과 같은 속성 비트)이 아래면 그림 뒤에 — HWPX 가
  // hp:pic 캡션을 그림 뒤에 내는 것과 같게(정책연구용역 중간진도보고서 "그림 20." 이 그림 앞에 나와 같은 문서 HWPX 와 순서가 갈렸다).
  // 묶음($con)·글상자 캡션은 HWPX 도 개체 앞 문단 글로 내니 종전대로 앞에
  const picture = scIdx >= 0 && records[scIdx].data.length >= 4 && records[scIdx].data.readUInt32LE(0) === CTRL_PIC
  let captionBlocks: IRBlock[] = []
  if (scIdx > childStart) {
    for (let i = childStart; i < scIdx; i++) {
      if (records[i].tagId === TAG_LIST_HEADER) {
        const cap = parseParagraphList(records, i + 1, scIdx, { ...ctx, depth: ctx.depth + 1 })
        if (picture && records[i].data.length >= 12 && (records[i].data.readUInt32LE(8) & 3) === 3) captionBlocks = cap
        else for (const b of cap) blocks.push(b)
        break
      }
    }
  }

  // 글상자: SHAPE_COMPONENT 이후 첫 LIST_HEADER부터 끝까지
  const scanStart = scIdx >= 0 ? scIdx + 1 : childStart
  let textListIdx = -1
  for (let i = scanStart; i < childEnd; i++) {
    if (records[i].tagId === TAG_LIST_HEADER) {
      textListIdx = i
      break
    }
  }

  // 그림: 글상자 리스트 이전 구간에서 SHAPE_COMPONENT_PICTURE 스캔
  // (글상자 내부의 중첩 gso 그림은 문단 리스트 재귀에서 처리되므로 이중 집계 없음)
  const picEnd = textListIdx >= 0 ? textListIdx : childEnd
  for (let i = scanStart; i < picEnd; i++) {
    if (records[i].tagId === TAG_SHAPE_COMPONENT_PICTURE) {
      const img = pictureToImageBlock(records[i].data, ctx)
      if (img && picture && ctx.doc.imageAlt) {
        const alt = cleanImageAlt(userCommentText(objectDescription(ctrl.data)))
        if (alt) img.alt = alt
      }
      if (img) blocks.push(img)
    } else if (records[i].tagId === TAG_SHAPE_COMPONENT_OLE && ctx.doc.oleBlocks && records[i].data.length >= 14) {
      // OLE 개체: 속성(4)·범위(4+4) 뒤 BinData id(u16 @12). 차트는 OOXML 차트 스트림, 엑셀 개체는 시트를 표로 (HWPX 와 같은 표)
      const binId = records[i].data.readUInt16LE(12)
      const item = ctx.docInfo?.binData[binId - 1]
      const storageId = item && item.storageId > 0 ? item.storageId : binId
      // 같은 개체를 개체 레코드 여럿이 가리키면 표를 처음 자리에만 낸다. 8KB 개체를 200번 가리킨 문서가 31초·RSS 2.8GB 였다
      const seen = (ctx.doc.oleFirst ??= new Map()).get(storageId)
      if (!seen) ctx.doc.oleFirst.set(storageId, { first: records[i], warned: false })
      else if (seen.first !== records[i]) {
        if (!seen.warned) {
          seen.warned = true
          ctx.warnings.push({ page: ctx.page, message: `OLE 개체(BinData ${storageId})를 본문 여러 곳이 가리켜 개체 표는 처음 자리에만 냈습니다`, code: "PARTIAL_PARSE" })
        }
        continue
      }
      const pageNumber = ctx.pageMap?.oleControlPages?.get(childStart - 1) ?? ctx.page
      for (const b of ctx.doc.oleBlocks(storageId)) blocks.push({ ...b, pageNumber })
    }
  }

  if (textListIdx >= 0) {
    for (const b of parseParagraphList(records, textListIdx + 1, childEnd, { ...ctx, depth: ctx.depth + 1, plainText: true, ground: (ctx.docInfo?.fills && shapeGround(records, scanStart - 1, childEnd)) ?? ctx.ground })) blocks.push(b)
  }
  for (const b of captionBlocks) blocks.push(b)

  return blocks
}
