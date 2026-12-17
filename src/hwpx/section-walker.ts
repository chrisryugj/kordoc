/**
 * HWPX 섹션 XML 워커 (parser.ts에서 분리).
 *
 * walkSection ↔ walkParagraphChildren ↔ extractParagraphInfo ↔ handleShape ↔
 * extractDrawTextBlocks가 상호재귀하는 클러스터라 한 파일로 유지한다 —
 * 더 쪼개면 인위적 경계에 순환 import만 생김. 클러스터를 다시 부르지 않는 말단 판독 도우미만 section-nodes.ts 에 둔다.
 * 결과 모양(문단 정보·subList 수집·왕복 채널)과 셀 병합·span 가드는 section-results.ts 에 둔다.
 */

import { cleanImageAlt, stripNonText } from "../shared/image-alt.js"
import { collectImageRefs, DELETABLE_OBJECT_TAGS, extractImageRef, findDescendant, findTopLevelTbls, inIndependentDeletionStory, markDeletedObjects, orphanDeleteBegins, userShapeComment } from "./section-shape.js"
import { KordocError, escapeLinkLabel, sanitizeHref, stripDtd } from "../utils.js"
import { escapeLiteralTags, wrapScript, tidyScriptTags } from "../script-tags.js"
import { captionedText, convertTableToText, escapeLiteralDollar, MAX_COLS, MAX_ROWS } from "../table/builder.js"
import type { IRBlock, IRCell, IRSpan, IRTable, InlineStyle, MemoNote, ParseWarning } from "../types.js"
import { hwpEquationToLatex } from "../hwp5/equation.js"
import { mathSpan } from "../math-span.js"
import {
  clampSpan,
  createSectionShared,
  createXmlParser,
  extractTextFromNode,
  findChildByLocalName,
  MAX_XML_DEPTH,
  type SectionShared,
  type TableState,
  type WalkCtx,
  warnDepthCut,
  claimObject,
} from "./parser-shared.js"
import { findKordocMarkedCell, hasPageAutoNum, hasObjectDescendant, isInlineTbl, formButtonText, PH_OPEN, PH_CLOSE, clickHereGuide, extractHyperlinkHref, isInDeletedRange, runHasOnlyText, withPrefixSpan, stripPlaceholderMarks } from "./section-nodes.js"
import type { HwpxStyleMap } from "./styles.js"
import { resolveParaHeading } from "./para-heading.js"
import { takeTocLeaders, TOC_ENTRY_BLOCKS, TOC_LEADER } from "../toc-entry.js"
import { completeTable } from "./table-build.js"
import { detectHwpxSectionPages } from "./page-boundary.js"
import { tablePageMeta } from "./table-page-meta.js"
import { noteAttrsOf, noteAutoNumOf, noteRefMark, readSectionNoteFormats } from "./notes.js"
import { extractRunSpans, gongmunDepthFromIndent, KORDOC_PARA_QUOTE, spanModeOf } from "./run-spans.js"
import { composeText } from "../shared/pua.js"
import { mergeBlocksIntoCell, spansMatchText, type KordocTableChannel, type ParagraphInfo, type SubListContent } from "./section-results.js"
import { elementChildren, localName } from "../shared/xml.js"
import { hwpxSwitchBranch } from "./chart-switch.js"

// ─── 섹션 XML 파싱 ──────────────────────────────────

export function readSectionXml(xml: string, warnings?: ParseWarning[]): Document {
  return createXmlParser(warnings).parseFromString(stripDtd(xml), "text/xml")
}

export function parseSectionXml(xml: string, styleMap?: HwpxStyleMap, warnings?: ParseWarning[], sectionNum?: number, shared?: SectionShared): IRBlock[] {
  return parseSectionDocument(readSectionXml(xml, warnings), xml.includes("deleteBegin"), styleMap, warnings, sectionNum, shared)
}

export function parseSectionDocument(doc: Document, hasDeleteBegins: boolean, styleMap?: HwpxStyleMap, warnings?: ParseWarning[], sectionNum?: number, shared?: SectionShared, inspectChartSource?: (doc: Document, ctx: WalkCtx) => void): IRBlock[] {
  if (!doc.documentElement) return []

  const ctx: WalkCtx = { styleMap, warnings, sectionNum, shared: shared ?? createSectionShared() }
  // 변경추적 삭제 구간은 섹션 경계를 넘지 않음 — 비정상 파일에서 본문 전체 소실 방지
  ctx.shared.track.deleteDepth = 0
  // 삭제 시작 표지가 없는 구역은 짝을 찾지 않는다 (트리 전체를 네 번 훑었다: 55만 요소 구역에서 0.07초)
  ctx.shared.track.orphanBegins = hasDeleteBegins ? orphanDeleteBegins(doc.documentElement as unknown as Element) : new WeakSet()

  // 실제 페이지 프리패스 (#66) — 조판 캐시로 top-level 문단별 페이지 배정.
  // 신뢰 불가(usable=false) 섹션이 하나라도 있으면 호출자(parser.ts)가 섹션 근사로 되돌린다.
  const detect = detectHwpxSectionPages(doc.documentElement as unknown as Element, ctx.shared.chartCases || !!inspectChartSource)
  const ps = ctx.shared.pageState
  if (!detect.usable) ps.allUsable = false
  ctx.paraPage = detect.paraPage
  ctx.splitChartPages = detect.splitChartPages
  ctx.rowPages = detect.rowPages
  ctx.rowEnds = detect.rowEnds
  ctx.cellPages = detect.cellPages
  ctx.pageBase = ps.base
  ctx.page = ps.base + 1
  if (detect.uncertainFrom != null) ps.uncertainFrom ??= ps.base + detect.uncertainFrom + 1
  if (detect.cacheGapFrom != null) ps.cacheGapFrom ??= ps.base + detect.cacheGapFrom + 1
  ps.base += detect.pages

  // secPr outlineShapeIDRef — 개요 문단의 자동번호 정의 참조
  for (const tagName of ["hp:secPr", "secPr"]) {
    const els = doc.getElementsByTagName(tagName)
    if (els.length > 0) {
      const v = els[0].getAttribute("outlineShapeIDRef")
      if (v) ctx.outlineNumId = v
      break
    }
  }
  // 각주·미주 번호 모양 — 본문 참조 부호("1)"·"문1）") 재구성 (notes.ts)
  ctx.noteFormats = readSectionNoteFormats(doc.documentElement as unknown as Element)

  const blocks: IRBlock[] = []
  walkSection(doc.documentElement as unknown as Node, blocks, null, [], ctx)
  inspectChartSource?.(doc, ctx)
  return blocks
}

function walkSection(
  node: Node, blocks: IRBlock[],
  tableCtx: TableState | null, tableStack: TableState[],
  ctx: WalkCtx, depth: number = 0
): void {
  if (depth > MAX_XML_DEPTH) return warnDepthCut(node, ctx)
  const children = node.childNodes
  if (!children) return

  for (let i = 0; i < children.length; i++) {
    const el = children[i] as Element
    if (el.nodeType !== 1) continue
    if (ctx.shared.track.deletedObjects.has(el)) continue

    const tag = el.tagName || el.localName || ""
    const localTag = tag.replace(/^[^:]+:/, "")

    switch (localTag) {
      case "tbl": {
        // kordoc 왕복 채널 (v4.0.5 P2) — 생성기가 heading 의미를 장식표(개조식 표지·
        // 장헤더·1페이지형 제목박스)에 인코딩할 때 제목 셀 name 속성에 심은 마커.
        // 마커가 있으면 표 대신 heading으로 복원(h#), 파생물(목차·제목반복)은 스킵해
        // 재파싱 중복을 막는다. 최상위 표에서만 판독 — 셀 안 중첩표는 일반 표 취급.
        if (!tableCtx) {
          const chan = kordocTableChannel(el, ctx)
          if (chan) {
            if (chan.kind === "heading" && chan.text) {
              blocks.push({ type: "heading", level: chan.level, text: chan.text, pageNumber: ctx.page })
            } else if (chan.kind === "quote" && chan.text) {
              blocks.push({ type: "paragraph", text: chan.text, quote: true, pageNumber: ctx.page })
            }
            break
          }
        }
        if (tableCtx) tableStack.push(tableCtx)
        const newTable: TableState = { rows: [], currentRow: [], cell: null, sourceId: el.getAttribute("id") ?? undefined, ...tablePageMeta(el, tableCtx, ctx) }
        inIndependentDeletionStory(ctx.shared.track, () => walkSection(el, blocks, newTable, tableStack, ctx, depth + 1))
        tableCtx = completeTable(newTable, tableStack, blocks, ctx)
        break
      }

      // 표/도표 캡션 — IRTable.caption으로 보존 (v3.0, 기존 무음 드롭 수정)
      case "caption": {
        const cap = inIndependentDeletionStory(ctx.shared.track, () => collectSubListContent(el, ctx))
        if (cap.text) {
          if (tableCtx) {
            tableCtx.caption = (tableCtx.caption ? tableCtx.caption + "\n" : "") + cap.text
            if (cap.hasStructure) for (const b of cap.blocks) (tableCtx.captionBlocks ??= []).push(b)
            if (el.getAttribute("side") === "BOTTOM") tableCtx.captionBelow = true
          } else {
            // 활성 표 컨텍스트 밖의 캡션 — 무음 드롭 대신 문단으로 보존 (#46)
            blocks.push({ type: "paragraph", text: cap.text, pageNumber: ctx.page })
          }
        }
        break
      }

      case "tr":
        if (tableCtx) {
          tableCtx.currentRow = []
          walkSection(el, blocks, tableCtx, tableStack, ctx, depth + 1)
          // 빈 <hp:tr/> 도 행이다 — 위 행 병합에 통째로 덮인 행을 한컴·rhwp 는 빈 tr 로 쓴다.
          // 버리면 행 수가 줄어 그 아래 앵커가 격자 밖으로 밀렸다 (builder 는 이제 앵커 행으로 격자를 늘림)
          tableCtx.rows.push(tableCtx.currentRow)
          tableCtx.currentRow = []
        }
        break

      case "tc":
        if (tableCtx) {
          tableCtx.cell = { text: "", colSpan: 1, rowSpan: 1 }
          if (el.getAttribute("header") === "1" || el.getAttribute("header") === "true") tableCtx.cell.isHeader = true
          const edges = ctx.styleMap?.borderEdges.get(el.getAttribute("borderFillIDRef") ?? "")
          if (edges) tableCtx.cell.edges = edges
          if (ctx.cellPages?.has(el)) tableCtx.cell.paraPages = ctx.cellPages.get(el)!.map(e => ({ ...e, page: ctx.pageBase! + e.page + 1 }))
          walkSection(el, blocks, tableCtx, tableStack, ctx, depth + 1)
          if (tableCtx.cell) {
            tableCtx.currentRow.push(tableCtx.cell)
            tableCtx.cell = null
          }
        }
        break

      case "cellzone":
        if (tableCtx && !tableCtx.cell) {
          const edges = ctx.styleMap?.borderEdges.get(el.getAttribute("borderFillIDRef") ?? "")
          const n = (k: string) => parseInt(el.getAttribute(k) || "", 10)
          const [sr, sc, er, ec] = [n("startRowAddr"), n("startColAddr"), n("endRowAddr"), n("endColAddr")]
          if (edges && (edges.t || edges.b || edges.l || edges.r) && [sr, sc, er, ec].every(v => v >= 0) && er >= sr && ec >= sc) (tableCtx.zones ??= []).push({ sr, sc, er, ec, edges })
        }
        break

      case "cellAddr":
        if (tableCtx?.cell) {
          const ca = parseInt(el.getAttribute("colAddr") || "", 10)
          const ra = parseInt(el.getAttribute("rowAddr") || "", 10)
          if (!isNaN(ca)) tableCtx.cell.colAddr = ca
          if (!isNaN(ra)) tableCtx.cell.rowAddr = ra
        }
        break

      case "cellSpan":
        if (tableCtx?.cell) {
          const rawCs = parseInt(el.getAttribute("colSpan") || "1", 10)
          const cs = isNaN(rawCs) ? 1 : rawCs
          const rawRs = parseInt(el.getAttribute("rowSpan") || "1", 10)
          const rs = isNaN(rawRs) ? 1 : rawRs
          tableCtx.cell.colSpan = clampSpan(cs, MAX_COLS)
          tableCtx.cell.rowSpan = clampSpan(rs, MAX_ROWS)
        }
        break

      case "p": {
        // 실제 페이지 갱신 (#66) — 프리패스 맵은 top-level 문단만 담아 중첩 문단은 자연 상속
        const paraPg = ctx.paraPage?.get(el)
        if (paraPg !== undefined && ctx.pageBase !== undefined) ctx.page = ctx.pageBase + paraPg + 1
        const { text: rawText, href, footnote, footnoteBlocks, style, segments, placeholderSpans, tocEntry } = extractParagraphInfo(el, ctx.styleMap, ctx)
        let text = rawText
        let headingLevel: number | undefined
        // 자동번호/글머리표/개요 접두 재현 (v3.0). 텍스트 유무와 무관하게 호출 —
        // 한글은 빈 번호 문단도 번호를 소비하므로, 텍스트 있을 때만 advance하면
        // 빈 문단 이후 항목 전부가 1씩 낮게 재현된다 (v4.0.5 카운터 드리프트)
        const ph = resolveParaHeading(el, ctx)
        if (text) {
          if (ph?.prefix) text = ph.prefix + " " + text
          // 목차 항목은 개요 문단 모양을 빌려도 제목이 아니다 (#121)
          headingLevel = tocEntry ? undefined : ph?.headingLevel
          if (tocEntry) for (const line of text.split("\n")) if (line.trim()) ctx.shared.tocTexts.add(line.trim())
        }
        // 인라인 표 포함 문단 (#49/#50) — 문단 텍스트를 통째로 먼저 push하면 원문에서
        // 표가 앞설 때 순서가 역전된다. 표 경계 조각을 walkParagraphChildren의 onTbl
        // 콜백으로 표 직전마다 방출해 문서 순서를 보존한다 (treatAsChar inline 표 배치).
        if (segments) {
          const cell = tableCtx?.cell ?? null
          // 문단 시작 — 인라인 줄은 아직 닫힘. 첫 항목은 이전 문단과 `\n`으로 분리되고,
          // 이후 같은 문단의 글자취급 표·텍스트끼리는 공백으로 이어진다 (#52 후속)
          if (cell) cell.lineOpen = false
          const segs = [...segments]
          if (ph?.prefix) {
            const fi = segs.findIndex(s => s)
            if (fi >= 0) segs[fi] = ph.prefix + " " + segs[fi]
          }
          let segIdx = 0
          let first = true
          let lastCellBlock: IRBlock | undefined
          const flush = () => {
            const s = segs[segIdx++]
            if (!s) return
            const block: IRBlock = { type: "paragraph", text: s, pageNumber: ctx.page }
            if (cell) lastCellBlock = block
            if (first && !cell) {
              first = false
              if (style) block.style = style
              if (href) block.href = href
              if (footnote) block.footnoteText = footnote
              if (footnoteBlocks) block.footnoteBlocks = footnoteBlocks
            }
            if (cell) {
              // IRCell.text 평탄화는 blocks 순서를 따라야 한다 (#52, 타입 계약). 종전엔
              // 문단 텍스트를 통째로 선append해 중첩표 평탄화(completeTable)보다 앞서
              // 역전됐다 — 세그먼트를 표와 교대로 나온 자리에서 이어붙여 문서 순서 보존.
              // 텍스트 조각은 인라인 흐름 — 줄이 열려 있으면(직전이 글자취급 표·텍스트)
              // 공백으로 잇고, 아니면 `\n`(문단 첫 항목). 원문 " 부터 "가 cleanParaText로
              // 트림돼 공백 정보가 사라지므로 공백 연결로 원문 한 줄을 재현한다 (#52 후속).
              cell.text += (cell.text ? (cell.lineOpen ? " " : "\n") : "") + s
              cell.lineOpen = true
              ;(cell.blocks ??= []).push(block)
            } else blocks.push(block)
          }
          // 조각 k 는 글자처럼 놓인 표 k 앞 글이다(\x1E 경계는 그 표에만). 떠 있는 표는 경계가 없어 지금 조각만 앞당겨 내고 차례를
          // 먹지 않는다. 종전엔 떠 있는 표도 조각 하나를 먹어 그 뒤 글자처럼 놓인 표가 자기 뒤 글보다 늦게 나왔다
          let inlineSeen = 0
          const onTbl = (inline: boolean) => {
            if (inline) { while (segIdx <= inlineSeen) flush(); inlineSeen++ } else if (segIdx <= inlineSeen) flush()
          }
          tableCtx = walkParagraphChildren(el, blocks, tableCtx, tableStack, ctx, depth + 1, onTbl)
          while (segIdx < segs.length) flush()
          // 셀 각주(주석) — 세그먼트 평탄화 뒤 종전과 동일하게 보존 (희소 경로). 셀 blocks 도
          // 마지막 조각에 footnoteText 로 달아 HTML 셀 렌더가 주석을 잃지 않게 한다
          if (footnote && cell) {
            cell.text += (cell.text ? "\n" : "") + `(주: ${footnote})`
            if (lastCellBlock) lastCellBlock.footnoteText = footnote
            if (lastCellBlock && footnoteBlocks) lastCellBlock.footnoteBlocks = footnoteBlocks
          }
          break
        }
        if (text) {
          if (tableCtx?.cell) {
            const cell = tableCtx.cell
            // 선두 빈 문단 뒤(keepEmptyParagraphs)엔 cell.text가 ""라도 문단 경계 `\n` 필요 (#57).
            // 셀 각주는 평탄화 텍스트(GFM 셀)엔 인라인 "(주: …)", 셀 문단 블록엔 본문 문단과 같은
            // footnoteText 슬롯으로 — 블록 텍스트가 셀 글 그대로라 표 내용 대조·span 복원이 맞는다
            cell.text += ((cell.text || cell.paraSeen) ? "\n" : "") + (footnote ? `${text} (주: ${footnote})` : text)
            cell.paraSeen = true
            const cellBlock: IRBlock = { type: "paragraph", text, pageNumber: ctx.page }
            if (style) cellBlock.style = style
            if (footnote) cellBlock.footnoteText = footnote
            if (footnoteBlocks) cellBlock.footnoteBlocks = footnoteBlocks
            // 왕복 채널 — 셀 문단도 인라인 강조 span 복원 (v4.0.4: 최상위 한정 확장,
            // v4.0.5: gongmun·외래 확장). GFM 셀 방출이 마커를 재방출하고 generateRuns가
            // 되읽는다. 자사 default 외에는 혼합 가드 — 전체 볼드 셀은 헤더행·라벨열의
            // 구조 서식이 지배적이라 마커를 억제한다
            const cellSpanMode = spanModeOf(ctx.shared.kordocLayout)
            if (cellSpanMode && !tocEntry) {
              const spans = extractRunSpans(el, ctx, cellSpanMode, cellSpanMode !== "kordoc")
              if (spans && spansMatchText(spans, ph?.prefix, text)) cellBlock.spans = withPrefixSpan(spans, ph?.prefix)
            }
            if (!cellBlock.spans && placeholderSpans) cellBlock.spans = withPrefixSpan(placeholderSpans, ph?.prefix)
            ;(cell.blocks ??= []).push(cellBlock)
          } else if (!tableCtx) {
            // 구분선 문단('─' 연속 — kordoc 생성기의 hr 렌더) → separator 복원.
            // 재파싱 시 장식 대시가 본문 텍스트로 남던 왕복 비대칭 수정 (v4.0.5 P2).
            // kordocLayout 채널 있는 자사 생성 문서 한정 — 외래 문서의 실제 '─' 장식
            // 문단이 separator로 둔갑하는 것 방지
            if (ctx.shared.kordocLayout && /^─{10,}$/.test(text)) {
              blocks.push({ type: "separator", pageNumber: ctx.page })
              // p 내부 구조 자식 처리 경로 유지를 위해 아래 공통 처리로 진행
              tableCtx = walkParagraphChildren(el, blocks, tableCtx, tableStack, ctx, depth + 1)
              break
            }
            const block: IRBlock = { type: headingLevel ? "heading" : "paragraph", text, pageNumber: ctx.page }
            if (headingLevel) block.level = headingLevel
            if (tocEntry) TOC_ENTRY_BLOCKS.add(block)
            if (style) block.style = style
            if (href) block.href = href
            if (footnote) block.footnoteText = footnote
            if (footnoteBlocks) block.footnoteBlocks = footnoteBlocks
            // 들여쓰기 관찰 슬롯 (v4.0.4) — paraPr hc:left + 양수 hc:intent(첫줄).
            // 마크다운 방출엔 불참 — gongmun 리스트 depth 재유도 등 소비자 몫
            const ind = ctx.styleMap?.paraIndents.get(el.getAttribute("paraPrIDRef") ?? "")
            if (ind) {
              const eff = ind.left + Math.max(0, ind.intent)
              if (eff > 0) block.indent = eff
            }
            // indent 소비 (v4.0.5) — 자사 gongmun 파일의 md 리스트 충돌 부호('- '·'1) ')는
            // 재생성 시 md 파서가 list_item으로 선점해 리터럴 부호 재분류(gen-gongmun-fit)가
            // 못 받고 depth0으로 붕괴한다. paraPr 들여쓰기를 run 글자크기(=levelIndent
            // 단위)로 역산해 blocksToMarkdown이 2칸/단계 선행 공백을 방출하게 한다
            if (ctx.shared.kordocLayout === "gongmun" && block.indent && /^(?:-|\d{1,3}\)) /.test(text)) {
              const depth = gongmunDepthFromIndent(el, block.indent, ctx)
              if (depth) block.listDepth = depth
            }
            // 왕복 채널(자사 생성 파일 + 외래 실속성) — 인라인 강조 span·인용 복원
            const spanMode = spanModeOf(ctx.shared.kordocLayout)
            if (!headingLevel && spanMode) {
              // 목차 항목(채움 탭 + 쪽 번호)은 평문 — span 은 탭을 빈칸으로 읽어 제목과 쪽 번호 사이 탭이 사라진다 (HWP5 목차 문단과 같다)
              if (!tocEntry) {
                // 자동번호·글머리표 문단은 접두를 강조 없는 첫 span 으로 (HWP5 문단 머리표 span 과 같다)
                const spans = extractRunSpans(el, ctx, spanMode, spanMode === "gongmun")
                // 무결성 가드: span 연결이 블록 텍스트와 일치할 때만 (cleanText 변형과
                // 어긋난 문단은 평문 유지 — 마커가 본문을 오염시키지 않게)
                if (spans && spansMatchText(spans, ph?.prefix, text)) block.spans = withPrefixSpan(spans, ph?.prefix)
              }
              // 인용 paraPr 규약은 자사 파일 한정(외래는 무규약) — gongmun도 기본
              // 0~7 paraPr 블록을 공유하므로 6번=인용 유효 (실측 프리셋 인용은 ※ 문단으로
              // 방출돼 여기 안 옴 — 글리프 재분류가 왕복 담당)
              if (spanMode !== "foreign" && el.getAttribute("paraPrIDRef") === KORDOC_PARA_QUOTE) block.quote = true
            }
            if (!headingLevel && !block.spans && placeholderSpans) block.spans = withPrefixSpan(placeholderSpans, ph?.prefix)
            // 제목 문단의 미기입 누름틀 안내문은 제목·목차 글에서 뺀다 — 제목 갈래는 span 을 안 보므로 "# 여기에 제목을 입력하세요" 가
            // 나왔다(HWP5 는 안내문 run 을 지운다). 안내문뿐이면 안내문 표시 문단으로 남긴다(마크다운에서 빠지고 IR 글엔 남는다)
            if (headingLevel && placeholderSpans) {
              const shown = withPrefixSpan(placeholderSpans.filter(s => !s.placeholder), ph?.prefix).map(s => s.text).join("").trim()
              if (shown) block.text = shown
              else { block.type = "paragraph"; delete block.level; block.spans = withPrefixSpan(placeholderSpans, ph?.prefix) }
            }
            blocks.push(block)
          } else {
            // 표 내부지만 셀 밖(비정상 경로) — 무음 드롭 대신 본문 문단으로 보존
            blocks.push({ type: "paragraph", text, pageNumber: ctx.page })
          }
        } else if (ctx.shared.keepEmptyParagraphs && !hasObjectDescendant(el)) {
          // 빈 문단 보존 (#57, opt-in) — 본문은 text:"" 문단 블록, 셀은 빈 줄로 순서대로.
          // 개체(표·그림·글상자) 문단은 개체 출력이 따로 방출되므로 제외 (이중 줄 방지).
          // 기본(off)은 종전 동작 그대로 — 조판용 여백 문단이 지워진다.
          if (tableCtx?.cell) {
            const cell = tableCtx.cell
            if (cell.text || cell.paraSeen) cell.text += "\n"
            cell.paraSeen = true
            cell.lineOpen = false // 문단 경계 — 인라인 흐름 닫힘
            ;(cell.blocks ??= []).push({ type: "paragraph", text: "", pageNumber: ctx.page })
          } else if (!tableCtx) {
            blocks.push({ type: "paragraph", text: "", pageNumber: ctx.page })
          }
        }
        // <p> 내부의 <tbl>만 별도 처리 — extractParagraphInfo가 이미 텍스트를 추출했으므로
        // 전체 walkSection 재귀 대신 테이블/이미지 자식만 선택적으로 처리
        tableCtx = walkParagraphChildren(el, blocks, tableCtx, tableStack, ctx, depth + 1)
        break
      }

      // 이미지/그림/글상자 — 이미지·텍스트·캡션 병행 추출
      case "pic": case "shape": case "drawingObject": {
        if (tableCtx?.cell) {
          const sink: IRBlock[] = []
          handleShape(el, sink, ctx)
          mergeBlocksIntoCell(tableCtx.cell, sink)
        } else {
          handleShape(el, blocks, ctx)
        }
        break
      }

      // 메모 — 본문 혼입 차단 (v3.0)
      case "memogroup": case "memo": {
        if (ctx.warnings && extractTextFromNode(el)) {
          ctx.warnings.push({ page: ctx.page, message: "메모 텍스트 본문 제외: memogroup", code: "HIDDEN_TEXT_FILTERED" })
        }
        break
      }

      default:
        walkSection(el, blocks, tableCtx, tableStack, ctx, depth + 1)
        break
    }
  }
}

/**
 * 도형/그림 공통 처리 — 글상자 텍스트와 이미지를 병행 추출하고(기존 상호배타 수정),
 * 도형 캡션은 문단으로 보존한다. 둘 다 없으면 SKIPPED_IMAGE 경고.
 */
function handleShape(el: Element, sink: IRBlock[], ctx: WalkCtx): void {
  // 캡션은 삭제 개체만 미리 표시하고, 번호·주석 처리는 원래 글상자→캡션 순서로 수행한다.
  const capEl = findChildByLocalName(el, "caption")
  if (capEl) markDeletedObjects(capEl, ctx.shared.track.deletedObjects, ctx.shared.track.deletedImageRefs, ctx.shared.track.orphanBegins,
    ctx.shared.chartCases ? hwpxSwitchBranch : undefined)
  const imgRef = extractImageRef(el, 0, ctx.shared.track.deletedObjects)
  const drawTextChild = findDescendant(el, "drawText", 0, ctx.shared.track.deletedObjects)

  if (imgRef) {
    const block: IRBlock = { type: "image", text: imgRef, pageNumber: ctx.page }
    // 사용자 입력 그림 설명: 이미지 추출 실패 시 대체 문단의 각주로 표시된다(footnoteText). 날 NUL 은 마크다운 이스케이프 가림 표지와
    // 겹쳐 "undefined" 가 나오니 제어 문자·짝 잃은 서러게이트만 뺀다(stripNonText, 자동 설명 거르기는 imageAlt 몫)
    const alt = userShapeComment(el)
    const note = alt && stripNonText(alt)
    if (note) block.footnoteText = note
    // imageAlt 면 PPTX·DOCX 와 같은 그림 설명 줄(*그림: 설명*)로: 경로·파일 이름·프로그램이 매긴 이름은 cleanImageAlt 가 뺀다
    const shown = ctx.shared.imageAlt ? cleanImageAlt(alt) : null
    if (shown) block.alt = shown
    sink.push(block)
  }
  if (drawTextChild) {
    extractDrawTextBlocks(drawTextChild, sink, ctx)
  }
  // 도형 캡션 (그림 캡션 등) — 이미지 아래 문단으로 보존
  if (capEl) {
    const capText = collectSubListText(capEl, ctx)
    if (capText) sink.push({ type: "paragraph", text: capText, pageNumber: ctx.page })
  }

  // 그림 참조가 빈 그림 틀(hc:img binaryItemIDRef="" — 서명 칸·사진 붙일 자리)은 건너뛴 그림이 없다. 경고하지 않는다
  const emptyFrame = !imgRef && [...el.getElementsByTagName("*")].some(c => (c.localName ?? c.tagName.replace(/^[^:]+:/, "")) === "img" && c.getAttribute("binaryItemIDRef") === "")
  if (!imgRef && !drawTextChild && !emptyFrame && ctx.warnings && ctx.sectionNum) {
    const localTag = (el.tagName || el.localName || "").replace(/^[^:]+:/, "")
    ctx.warnings.push({ page: ctx.page, message: `스킵된 요소: ${localTag}`, code: "SKIPPED_IMAGE" })
  }
}

/**
 * kordoc 생성기의 장식표 왕복 마커 판독 (v4.0.5 P2).
 * 제목 셀 `name="__kordoc_h1~6"` → heading 복원, `__kordoc_summary` → 제목 뒤 `>` 요약 인용문 복원(개조식·보고서 요약 상자 —
 * 종전엔 일반 문단으로 풀려 md→hwpx→md→hwpx 에서 상자가 사라졌다), `__kordoc_toc`/`__kordoc_skip` →
 * 파생물(목차·표지 제목 반복)이므로 통째 스킵. 마커 없으면 null(일반 표).
 */
function kordocTableChannel(tblEl: Element, ctx: WalkCtx): KordocTableChannel | null {
  const found = findKordocMarkedCell(tblEl, 0)
  if (!found) return null
  const m = found.name.match(/^__kordoc_(?:h([1-6])(n)?|(toc|skip)|(summary))$/)
  if (!m) return null
  if (m[3]) return { kind: "skip" }
  const text = collectSubListText(found.cell, ctx).trim()
  if (m[4]) return { kind: "quote", text }
  // `__kordoc_h3n` — 개조식 절 띠: 번호는 같은 행 첫 칸에 있다 → "1. 제목"
  if (m[2]) {
    const first = Array.from(found.cell.parentNode?.childNodes ?? []).find((c) => c.nodeType === 1 && ((c as Element).tagName || "").replace(/^[^:]+:/, "") === "tc")
    const num = first && first !== found.cell ? collectSubListText(first, ctx).trim() : ""
    return { kind: "heading", level: Number(m[1]), text: /^\d{1,2}$/.test(num) ? `${num}. ${text}` : text }
  }
  return { kind: "heading", level: Number(m[1]), text }
}

/**
 * 문단의 보이는 글: 미기입 누름틀 안내문을 뺀다(한컴은 인쇄하지 않는다). 안내문 표시 span 을 달 수 없는 글 경로(머리말·꼬리말·
 * 각주·캡션 글)용: 본문·표 칸·글상자 문단은 span 으로 마크다운에서만 빼고 IR 글에는 남긴다
 */
function shownParaText(info: { text: string; placeholderSpans?: IRSpan[] }): string {
  return info.placeholderSpans ? info.placeholderSpans.filter(s => !s.placeholder).map(s => s.text).join("").trim() : info.text
}

/** caption/header/footer 등의 subList 내부 문단 텍스트 수집 */
function collectSubListText(el: Node, ctx: WalkCtx, depth = 0): string {
  return inIndependentDeletionStory(ctx.shared.track, () => collectSubListContent(el, ctx, depth).text)
}

/**
 * subList 내부를 텍스트와 블록으로 동시 수집 — 캡션 안 중첩표를 구조로도 보존하기
 * 위해 collectSubListText를 확장 (#55). 텍스트 조립 규칙은 종전과 동일.
 */
function collectSubListContent(el: Node, ctx: WalkCtx, depth = 0, sep = "\n"): SubListContent {
  const out: SubListContent = { text: "", blocks: [], hasStructure: false }
  if (depth > 10) return out
  const parts: string[] = []
  const children = el.childNodes
  if (!children) return out
  for (let i = 0; i < children.length; i++) {
    const ch = children[i] as Element
    if (ch.nodeType !== 1 || ctx.shared.track.deletedObjects.has(ch)) continue
    const tag = (ch.tagName || ch.localName || "").replace(/^[^:]+:/, "")
    if (tag === "p" || tag === "para") {
      let t = shownParaText(extractParagraphInfo(ch, ctx.styleMap, ctx))
      // 캡션·머리말·주석 문단도 글머리표·번호를 한컴이 그린다 (추진일정 캡션 "※ 상기 추진일정…",
      // 한컴 PDF 실렌더). 본문·글상자 경로와 같이 텍스트 유무와 무관하게 불러 번호 카운터를 소비
      const ph = resolveParaHeading(ch, ctx)
      if (t && ph?.prefix) t = ph.prefix + " " + t
      if (t) {
        parts.push(t)
        out.blocks.push({ type: "paragraph", text: t, pageNumber: ctx.page })
      }
      // 문단 run 안의 중첩표 (hp:p > hp:run > hp:tbl — HWPX 표준 배치)
      const tbls: Element[] = []
      findTopLevelTbls(ch, tbls, ctx.shared.track.deletedObjects)
      for (const tbl of tbls) {
        const built = buildSubListTable(tbl, ctx, depth)
        if (built.text) parts.push(built.text)
        if (built.block) {
          out.blocks.push(built.block)
          out.hasStructure = true
        }
      }
      // 문단 안 글상자 글 (hp:rect > hp:drawText) — extractParagraphInfo 는 글상자를 건너뛰므로
      // 따로 모은다 (미주 풀이 박스·머리말 도형 글이 통째로 빠지던 것, 3-09월_교육_통합 미주)
      for (const t of drawTextParaTexts(ch, ctx)) {
        parts.push(t)
        out.blocks.push({ type: "paragraph", text: t, pageNumber: ctx.page })
      }
    } else if (tag === "tbl") {
      const built = buildSubListTable(ch, ctx, depth)
      if (built.text) parts.push(built.text)
      if (built.block) {
        out.blocks.push(built.block)
        out.hasStructure = true
      }
    } else {
      const sub = collectSubListContent(ch, ctx, depth + 1, sep)
      if (sub.text) parts.push(sub.text)
      for (const b of sub.blocks) out.blocks.push(b) // 글상자 문단 수십만 개도 펼침 인자 스택 넘침 없이
      if (sub.hasStructure) out.hasStructure = true
    }
  }
  out.text = parts.join(sep).trim()
  return out
}

/**
 * 문단 안 글상자(drawText) 문단 글 — 자동번호 접두 포함, 표 내부·중첩 글상자 미진입.
 * 글상자 안 표는 findTopLevelTbls 가 따로 모은다 (중복 방출·번호 이중 전진 방지)
 */
function drawTextParaTexts(para: Element, ctx: WalkCtx): string[] {
  const out: string[] = []
  const visit = (node: Node, depth: number, inDrawText: boolean) => {
    if (depth > MAX_XML_DEPTH) return warnDepthCut(node, ctx)
    const kids = node.childNodes
    if (!kids) return
    for (let i = 0; i < kids.length; i++) {
      const ch = kids[i] as Element
      if (ch.nodeType !== 1 || ctx.shared.track.deletedObjects.has(ch)) continue
      const tag = (ch.tagName || ch.localName || "").replace(/^[^:]+:/, "")
      // 숨은 설명 안 글상자는 인쇄되지 않는 글이라 뺀다(본문 문단 경로와 같게)
      if (tag === "tbl" || tag === "footNote" || tag === "endNote" || tag === "hiddenComment") continue
      if (tag === "drawText") { if (!inDrawText) visit(ch, depth + 1, true); continue }
      if (inDrawText && (tag === "p" || tag === "para")) {
        let t = shownParaText(extractParagraphInfo(ch, ctx.styleMap, ctx)).trim()
        const ph = resolveParaHeading(ch, ctx)
        if (t && ph?.prefix) t = ph.prefix + " " + t
        if (t) out.push(t)
        continue
      }
      visit(ch, depth + 1, inDrawText)
    }
  }
  visit(para, 0, false)
  return out
}

/**
 * 캡션/머리말 내 중첩표 구성 — 셀 텍스트를 표 평탄화 규칙(" / " 구분·행별 줄바꿈)으로
 * 순서 보존 이어붙이고(#46), 같은 표를 IRBlock으로도 만들어 구조를 남긴다 (#55).
 * 스킵하면 캡션 표 내용이 통째로 무음 유실됨.
 */
function buildSubListTable(el: Element, ctx: WalkCtx, depth: number): { text: string; block: IRBlock | null } {
  const sink: IRBlock[] = []
  const st: TableState = { rows: [], currentRow: [], cell: null, sourceId: el.getAttribute("id") ?? undefined }
  walkSection(el, sink, st, [], ctx, depth + 1)
  let flat = convertTableToText(st.rows)
  if (st.caption) flat = captionedText(flat, st.caption, st.captionBelow)
  // completeTable은 부모 표가 없으면 IRTable 블록을 sink에 넣는다 (셀 blocks·제목셀 재부착 포함)
  const built: IRBlock[] = []
  completeTable(st, [], built, ctx)
  return { text: flat, block: built.find(b => b.type === "table") ?? null }
}

function* visibleChartObjects(branch: Element, deleted: WeakSet<Element>, ctx: WalkCtx, depth: number): Generator<Element> {
  if (depth > MAX_XML_DEPTH) return warnDepthCut(branch, ctx)
  for (const child of elementChildren(branch)) {
    if (deleted.has(child)) continue
    const tag = localName(child)
    if (tag === "hiddenComment" || tag === "shapeComment" || tag === "parameters") continue
    if (tag === "switch") {
      const selected = hwpxSwitchBranch(child)
      if (selected) yield* visibleChartObjects(selected, deleted, ctx, depth + 2)
      continue
    }
    if (tag === "chart" || tag === "ole") yield child
    yield* visibleChartObjects(child, deleted, ctx, depth + 1)
  }
}

/**
 * <p> 내부에서 텍스트가 아닌 구조적 자식만 처리 (tbl, pic, shape). tableCtx 반환으로 상태 전파.
 * onTbl: 각 표 처리 직전 호출 — 호출자가 표 앞 텍스트 조각을 먼저 방출해
 * 문서 순서를 보존한다 (#49/#50, extractParagraphInfo의 \x1E 마커와 1:1 대응)
 */
function walkParagraphChildren(
  node: Element, blocks: IRBlock[],
  tableCtx: TableState | null, tableStack: TableState[],
  ctx: WalkCtx, depth: number = 0, onTbl?: (inline: boolean) => void
): TableState | null {
  if (depth > MAX_XML_DEPTH) { warnDepthCut(node, ctx); return tableCtx }
  const children = node.childNodes
  if (!children) return tableCtx
  const chartPages = ctx.splitChartPages?.get(node)
  const walkChildren = (parent: Node, d: number, inShape = false) => {
    if (d > MAX_XML_DEPTH) return warnDepthCut(parent, ctx)
    const kids = parent.childNodes
    if (!kids) return
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i] as Element
      if (el.nodeType !== 1) continue
      if (ctx.shared.track.deletedObjects.has(el)) continue
      const tag = el.tagName || el.localName || ""
      const localTag = tag.replace(/^[^:]+:/, "")

      if (localTag === "tbl") {
        // 표 앞 텍스트 조각 선방출 — 문서 순서 보존 (#49/#50/#53). inline·float 표
        // 모두 직전에 방출한다: float 표는 흐름 불참이지만 자기보다 앞선 텍스트를
        // 추월하면 안 된다 (#53 — 같은 문단에 inline 표가 있을 때, 텍스트 조각이 다음
        // inline 표 직전까지 미뤄져 그 사이 float 표가 텍스트를 건너뛰던 역전 수정).
        // flush는 세그먼트 소진(빈/undefined)에 안전한 no-op이라 float가 여럿이어도 무해.
        if (onTbl) onTbl(isInlineTbl(el))
        // kordoc 왕복 채널 (v4.0.5 P2) — walkSection tbl 케이스와 동일 판독.
        // 최상위(셀 밖) 표에서만: heading 복원 또는 파생물(목차·제목반복) 스킵
        if (!tableCtx) {
          const chan = kordocTableChannel(el, ctx)
          if (chan) {
            if (chan.kind === "heading" && chan.text) {
              blocks.push({ type: "heading", level: chan.level, text: chan.text, pageNumber: ctx.page })
            } else if (chan.kind === "quote" && chan.text) {
              blocks.push({ type: "paragraph", text: chan.text, quote: true, pageNumber: ctx.page })
            }
            continue
          }
        }
        // 테이블은 walkSection으로 위임. inline 플래그로 완료 시 부모 셀 텍스트를
        // 같은 줄(공백)로 이을지 결정한다 (#52 후속 — 글자취급 표는 앞뒤 텍스트와 한 줄)
        if (tableCtx) tableStack.push(tableCtx)
        const newTable: TableState = { rows: [], currentRow: [], cell: null, inline: isInlineTbl(el), sourceId: el.getAttribute("id") ?? undefined, ...tablePageMeta(el, tableCtx, ctx) }
        // 지운 표는 deletedObjects 가 걸렀다 — 살아 있는 표는 문단 글 뒤에 걸으므로, 표 뒤에서 시작해 다음 문단으로 이어지는 삭제
        // 구간의 깊이가 칸 글·캡션까지 비웠다. 칸은 독립 이야기다 (도형 글상자·캡션과 같은 규칙, inIndependentDeletionStory)
        inIndependentDeletionStory(ctx.shared.track, () => walkSection(el, blocks, newTable, tableStack, ctx, d + 1))
        tableCtx = completeTable(newTable, tableStack, blocks, ctx)
      } else if (localTag === "caption" && !inShape) {
        // ctrl 래핑 표 캡션 — 도형(rect 등) 자체 캡션은 기존 텍스트 추출 경로에 맡긴다.
        // 셀 안이면 표 caption이 아니라 개체 캡션이므로 셀 텍스트로 귀속 (오귀속 방지)
        const cap = inIndependentDeletionStory(ctx.shared.track, () => collectSubListContent(el, ctx))
        if (cap.text) {
          if (tableCtx?.cell) mergeBlocksIntoCell(tableCtx.cell, [{ type: "paragraph", text: cap.text, pageNumber: ctx.page }])
          else if (tableCtx) {
            tableCtx.caption = (tableCtx.caption ? tableCtx.caption + "\n" : "") + cap.text
            if (cap.hasStructure) for (const b of cap.blocks) (tableCtx.captionBlocks ??= []).push(b)
            if (el.getAttribute("side") === "BOTTOM") tableCtx.captionBelow = true
          }
          else blocks.push({ type: "paragraph", text: cap.text, pageNumber: ctx.page })
        }
      } else if (localTag === "pic" || localTag === "shape" || localTag === "drawingObject") {
        // 글상자 텍스트 + 이미지 병행 추출 — 셀 안이면 위치 보존을 위해 IRCell.blocks로
        if (tableCtx?.cell) {
          const sink: IRBlock[] = []
          handleShape(el, sink, ctx)
          mergeBlocksIntoCell(tableCtx.cell, sink)
        } else {
          handleShape(el, blocks, ctx)
        }
      } else if (localTag === "drawText") {
        // 글상자(TextBox) 안 텍스트 추출 — <hp:p> 순회
        if (tableCtx?.cell) {
          const sink: IRBlock[] = []
          extractDrawTextBlocks(el, sink, ctx)
          mergeBlocksIntoCell(tableCtx.cell, sink)
        } else {
          extractDrawTextBlocks(el, blocks, ctx)
        }
      } else if (localTag === "switch" || localTag === "ole" || localTag === "chart") {
        const parts = ctx.shared.chartParts
        if (!parts) continue
        const describe = (object: Element) => {
          const chart = localName(object) === "chart"
          const ref = object.getAttribute(chart ? "chartIDRef" : "binaryItemIDRef") ?? ""
          return { object, chart, name: chart ? parts.path(ref) : parts.olePath(ref) }
        }
        const read = (objects: ReturnType<typeof describe>[]) => objects.flatMap(item => {
          const { chart, name } = item
          const found = name ? parts.readBudgetedBlocks(chart, name) : undefined
          return name && found?.length ? [{ ...item, name, found }] : []
        })
        const branch = localTag === "switch" ? hwpxSwitchBranch(el) : undefined
        const primary = (localTag === "switch"
          ? (branch ? [...visibleChartObjects(branch, ctx.shared.track.deletedObjects, ctx, d + 2)] : [])
          : [el]).map(describe)
        const fallback = branch && primary.length && primary.every(item => item.chart)
          ? findChildByLocalName(el, "default") : null
        const canDraw = parts.canDraw
        const preferFallback = fallback && fallback !== branch && canDraw &&
          primary.every(({ name }) => !name || !canDraw(name))
        let chosen = preferFallback ? [] : read(primary)
        if (!chosen.length && fallback && fallback !== branch) {
          const deleted = new WeakSet<Element>()
          markDeletedObjects(fallback, deleted, new Set(), orphanDeleteBegins(fallback), hwpxSwitchBranch)
          chosen = read([...visibleChartObjects(fallback, deleted, ctx, d + 2)].map(describe))
        }
        if (!chosen.length && preferFallback) chosen = read(primary)
        for (const { chart, name, object, found } of chosen) {
          if (!claimObject(ctx, chart ? "차트" : "OLE 개체", name, object)) continue
          const localPage = chartPages?.get(object)
          const pageNumber = localPage !== undefined && ctx.pageBase !== undefined ? ctx.pageBase + localPage + 1 : ctx.page
          if (tableCtx?.cell) mergeBlocksIntoCell(tableCtx.cell, found.map(block => ({ ...block, pageNumber })))
          else for (const block of found) blocks.push({ ...block, pageNumber })
        }
      } else if (localTag === "r" || localTag === "run" || localTag === "ctrl") {
        // <hp:run>, <hp:ctrl> 내부에 테이블/캡션이 포함될 수 있음 — 재귀
        walkChildren(el, d + 1, inShape)
      } else if (localTag === "rect" || localTag === "ellipse" || localTag === "polygon"
        || localTag === "line" || localTag === "arc" || localTag === "curve"
        || localTag === "connectLine" || localTag === "container") {
        // 도형 요소 내부에 테이블/이미지/글상자가 포함될 수 있음 — 재귀 (도형 자체 캡션은 제외)
        walkChildren(el, d + 1, true)
      }
    }
  }
  walkChildren(node, depth)
  return tableCtx
}

/** drawText(글상자) 내부의 <p> 요소들에서 텍스트를 추출하여 paragraph 블록 생성 */
function extractDrawTextBlocks(drawTextNode: Node, blocks: IRBlock[], ctx: WalkCtx): void {
  inIndependentDeletionStory(ctx.shared.track, () => extractDrawTextStory(drawTextNode, blocks, ctx))
}

function extractDrawTextStory(drawTextNode: Node, blocks: IRBlock[], ctx: WalkCtx): void {
  const children = drawTextNode.childNodes
  if (!children) return
  for (let i = 0; i < children.length; i++) {
    const child = children[i] as Element
    if (child.nodeType !== 1) continue
    const tag = (child.tagName || child.localName || "").replace(/^[^:]+:/, "")
    if (tag === "subList" || tag === "p" || tag === "para") {
      // subList 안의 <p>들을 순회
      if (tag === "subList") {
        extractDrawTextStory(child, blocks, ctx)
      } else {
        const info = extractParagraphInfo(child, ctx.styleMap, ctx)
        let text = info.text.trim()
        // 텍스트 유무와 무관하게 호출 — 본문 경로와 동일. 빈 번호 문단도 카운터를
        // 소비하므로 텍스트 있을 때만 호출하면 이후 항목 번호가 낮게 재현된다
        const ph = resolveParaHeading(child, ctx)
        if (text) {
          if (ph?.prefix) text = ph.prefix + " " + text
          const block: IRBlock = { type: "paragraph", text, style: info.style ?? undefined, pageNumber: ctx.page }
          if (info.href) block.href = info.href
          if (info.footnote) block.footnoteText = info.footnote
          if (info.footnoteBlocks) block.footnoteBlocks = info.footnoteBlocks
          // 미기입 누름틀 안내문은 본문 문단처럼 안내문 표시 span 으로: 마크다운에서 빠지고 IR 글엔 남는다
          if (info.placeholderSpans) block.spans = withPrefixSpan(info.placeholderSpans, ph?.prefix)
          // 목차 항목(채움 탭 + 쪽 번호 줄)은 본문 문단과 같게 표시: 글자 크기 제목 판정(detectHwpxHeadings)이 "##" 으로 올리지 않는다
          if (info.tocEntry) {
            TOC_ENTRY_BLOCKS.add(block)
            for (const line of text.split("\n")) if (line.trim()) ctx.shared.tocTexts.add(line.trim())
          }
          blocks.push(block)
        }
        // 글상자 안 문단에 포함된 표/도형도 재귀 처리 — 조직도용 "글상자 안 표" 보존
        // (실증: 국방부 TF 5×7 조직표가 rect>drawText>p>tbl 구조로 통째 소실되던 케이스)
        walkParagraphChildren(child, blocks, null, [], ctx)
      }
    }
  }
}

/** fieldBegin 이 메모(type MEMO)면 작성자·시각·번호와 메모 글(안쪽 subList 문단) — 붙은 글·문단은 fieldEnd 에서 (#180) */
function memoOf(fieldBegin: Element, ctx: WalkCtx): Pick<MemoNote, "text" | "author" | "createdAt" | "number"> | undefined {
  if ((fieldBegin.getAttribute("type") || "").toUpperCase() !== "MEMO") return undefined
  const params: Record<string, string> = {}
  const kids = findChildByLocalName(fieldBegin, "parameters")?.childNodes
  for (let i = 0; i < (kids?.length ?? 0); i++) {
    const ch = kids![i] as Element
    if (ch.nodeType === 1 && ch.getAttribute("name")) params[ch.getAttribute("name")!] = (ch.textContent || "").trim()
  }
  // 메모 글 — subList 문단마다 글만 (문단 머리 번호를 풀지 않는다: 본문 번호 카운터를 건드리지 않게)
  const lines: string[] = []
  const kids2 = findChildByLocalName(fieldBegin, "subList")?.childNodes
  for (let i = 0; i < (kids2?.length ?? 0); i++) {
    const p = kids2![i] as Element
    if (p.nodeType !== 1 || (p.tagName || p.localName || "").replace(/^[^:]+:/, "") !== "p") continue
    const t = extractParagraphInfo(p, ctx.styleMap, ctx).text
    if (t) lines.push(t.replace(/\\([$<])/g, "$1"))
  }
  const num = Number(params.Number)
  const memo: Pick<MemoNote, "text" | "author" | "createdAt" | "number"> = { text: lines.join("\n") }
  if (params.Author) memo.author = params.Author
  if (params.CreateDateTime) memo.createdAt = params.CreateDateTime
  if (params.Number !== undefined && Number.isFinite(num)) memo.number = num
  return memo
}

function extractParagraphInfo(para: Element, styleMap?: HwpxStyleMap, ctx?: WalkCtx): ParagraphInfo {
  let text = ""
  let href: string | undefined
  let footnote: string | undefined
  let noteBlocks: IRBlock[] | undefined
  let noteHasTable = false
  let charPrId: string | undefined

  // 하이퍼링크 필드 범위 — fieldBegin/fieldEnd의 텍스트 오프셋을 추적해 필드 extent만
  // 인라인 [anchor](url)로 방출 (HWP5 fieldRanges와 동일 모델). extent를 못 닫으면
  // (문단 경계 걸침 등) 기존 문단 전체 href로 폴백.
  const linkRanges: Array<{ url: string; start: number; end?: number }> = []
  type MemoDraft = Pick<MemoNote, "text" | "author" | "createdAt" | "number">
  const openFields: Array<{ id: string | null; rangeIdx?: number; guide?: string; start?: number; memo?: MemoDraft }> = []
  const memos: Array<MemoDraft & { raw: string }> = []
  const onFieldBegin = (el: Element) => {
    const id = el.getAttribute("id")
    const url = extractHyperlinkHref(el)
    if (url) {
      linkRanges.push({ url, start: text.length })
      openFields.push({ id, rangeIdx: linkRanges.length - 1 })
      if (!href) href = url
    } else if (ctx && (el.getAttribute("type") || "").toUpperCase() === "MEMO") {
      // 메모 — 같은 문단을 두 번 읽어도 한 번만 (#180)
      const memo = ctx.shared.memos.seen.has(el) ? undefined : memoOf(el, ctx)
      ctx.shared.memos.seen.add(el)
      openFields.push(memo ? { id, memo, start: text.length } : { id })
    } else {
      const guide = clickHereGuide(el)
      openFields.push(guide ? { id, guide, start: text.length } : { id })
    }
  }
  const onFieldEnd = (el: Element) => {
    // fieldEnd 는 beginIDRef 로 제 fieldBegin 과 짝짓는다. 범위가 엇갈린 필드(앞 필드보다 먼저 끝나는 뒤 필드)를 마지막에 연 필드와
    // 짝지으면 두 필드의 붙은 글이 서로 바뀐다. 짝이 열려 있지 않으면(참조 없음·맞는 id 없음) 종전처럼 마지막에 연 필드
    const ref = el.getAttribute("beginIDRef")
    let at = openFields.length - 1
    if (ref) for (let i = openFields.length - 1; i >= 0; i--) if (openFields[i].id === ref) { at = i; break }
    const open = at >= 0 ? openFields.splice(at, 1)[0] : undefined
    if (open?.memo && open.start !== undefined) memos.push({ ...open.memo, raw: text.slice(open.start) })
    if (open?.rangeIdx !== undefined) linkRanges[open.rangeIdx].end = text.length
    // 미기입 누름틀: 값 자리 글이 안내문 그대로면 표지로 감싼다 (글은 IR 에 남고 마크다운에서만 빠진다)
    if (open?.guide !== undefined && open.start !== undefined) {
      const value = text.slice(open.start).replace(/\\([$<])/g, "$1")
      if (value && (value === open.guide || value.trimEnd() === open.guide)) {
        text = text.slice(0, open.start) + PH_OPEN + text.slice(open.start) + PH_CLOSE
      }
    }
  }

  // 문단의 스타일 참조 → charPr로 간접 조회
  // HWPX <p>에는 paraPrIDRef/styleIDRef가 있고, charPrIDRef는 <r> 요소에 있음
  // 여기서는 일단 null — <r> 요소에서 charPrIDRef를 가져옴

  // 각주/미주 — 개체 자리에 본문 참조 부호(한컴 실렌더 "액체1)와"), 주석 본문은 문단 모델로
  // (수식 LaTeX·필드 매개변수 제외·표 구분, HWP5 applyNoteEffect 와 같은 표기 — notes.ts)
  const addNote = (noteEl: Element, tag: string) => {
    if (isInDeletedRange(ctx)) return
    const endnote = tag === "endNote" || tag === "en"
    text += noteRefMark(noteAttrsOf(noteEl), endnote ? ctx?.noteFormats?.endnote : ctx?.noteFormats?.footnote)
    const sub = ctx ? collectSubListContent(noteEl, ctx, 0, " ") : undefined
    const noteText = sub ? sub.text : extractTextFromNode(noteEl)
    if (noteText) footnote = (footnote ? footnote + "; " : "") + noteText
    // 주석 안 표 — 평탄화 글엔 " / " 로 섞여 원문 "/" 와 칸 구분을 가를 수 없다. 구조 블록도 남긴다 (#149)
    if (sub) {
      for (const b of sub.blocks) (noteBlocks ??= []).push(b)
      if (sub.hasStructure) noteHasTable = true
    }
  }

  /** <hp:ctrl> 자식 선별 순회 — 머리말/꼬리말/각주/미주/하이퍼링크/변경추적 (v3.0) */
  const handleCtrl = (ctrlEl: Element) => {
    const kids = ctrlEl.childNodes
    if (!kids) return
    for (let j = 0; j < kids.length; j++) {
      const k = kids[j] as Element
      if (k.nodeType !== 1) continue
      const ktag = (k.tagName || k.localName || "").replace(/^[^:]+:/, "")
      if (isInDeletedRange(ctx) && DELETABLE_OBJECT_TAGS.has(ktag)) {
        ctx!.shared.track.deletedObjects.add(k)
        collectImageRefs(k, ctx!.shared.track.deletedImageRefs)
        continue
      }
      switch (ktag) {
        // 머리말/꼬리말 — 문서당 1회 수집, 본문 앞/뒤 배치
        // 페이지 번호 크롬(autoNum PAGE + 문자 없는 잔여 텍스트, 예: "- 1 -")은 본문 정보가
        // 아니므로 방출하지 않는다
        case "header": case "footer": {
          // 변경 추적으로 지운 머리말·꼬리말은 내지 않는다 — 안쪽 글은 독립 이야기(collectSubListText)라 바깥 삭제 깊이를 0 으로 두어 되살아났다
          if (!ctx || isInDeletedRange(ctx)) break
          const t = collectSubListText(k, ctx)
          if (t && hasPageAutoNum(k) && !/\p{L}/u.test(t)) break
          if (t) {
            const bucket = ktag === "header" ? ctx.shared.pageText.headers : ctx.shared.pageText.footers
            if (!bucket.includes(t)) bucket.push(t)
          }
          break
        }

        // 각주/미주 — 개체 자리에 참조 부호, 본문은 해당 문단의 footnote로 인라인 보존
        case "footNote": case "endNote": addNote(k, ktag); break

        // 하이퍼링크 — fieldBegin type=HYPERLINK의 Path 파라미터 (extent 오프셋 추적)
        case "fieldBegin": onFieldBegin(k); break
        case "fieldEnd": onFieldEnd(k); break

        // 변경추적 — 삭제 구간(deleteBegin~End)의 텍스트는 출력 제외 (최종본 상태 재현)
        case "deleteBegin":
          if (ctx && !ctx.shared.track.orphanBegins?.has(k)) ctx.shared.track.deleteDepth++
          break
        case "deleteEnd":
          if (ctx && ctx.shared.track.deleteDepth > 0) ctx.shared.track.deleteDepth--
          break
        case "insertBegin": case "insertEnd": break  // 삽입분은 최종본에 포함

        // 숨은 설명 — 본문 혼입 차단
        case "hiddenComment": {
          if (ctx?.warnings && extractTextFromNode(k)) {
            ctx.warnings.push({ page: ctx.page, message: "숨은 설명 텍스트 제외: hiddenComment", code: "HIDDEN_TEXT_FILTERED" })
          }
          break
        }

        // 자동번호 — 주석 머리 번호("1)"·"문1）")·캡션 번호("<그림 1>")만 그린다. 쪽번호 등은 종전대로 미방출
        case "autoNum":
          if (!isInDeletedRange(ctx)) text += noteAutoNumOf(k)
          break

        // 콘텐츠 없는 제어 요소 — 스킵
        case "bookmark": case "pageNum": case "pageNumCtrl": case "pageHiding":
        case "newNum": case "indexmark": case "colPr":
          break

        // 캡션 — walkParagraphChildren의 caption 분기가 보존하므로 손실 경고 대상 아님
        case "caption":
          break

        // 미지원 요소 — 텍스트를 가졌으면 무음 손실 대신 경고
        default: {
          if (ctx?.warnings && extractTextFromNode(k)) {
            ctx.warnings.push({ page: ctx.page, message: `미지원 제어 요소의 텍스트 손실: ${ktag}`, code: "UNSUPPORTED_ELEMENT" })
          }
        }
      }
    }
  }

  const walk = (node: Node, depth: number = 0) => {
    if (depth > MAX_XML_DEPTH) return warnDepthCut(node, ctx)
    const children = node.childNodes
    if (!children) return
    for (let i = 0; i < children.length; i++) {
      const child = children[i] as Element
      // CDATA(4)도 텍스트 — 빠뜨리면 CDATA로 저장된 문단이 통째로 사라진다 (shared/xml.ts isTextNode 참조)
      if (child.nodeType === 3 || child.nodeType === 4) {
        const t = child.textContent || ""
        // 글자는 hp:t 안에만 있다 — 들여 써 저장한 XML(다른 제작기)의 hp:run 사이 줄바꿈·들여쓰기 공백은 글이 아니다
        // (issue2019 별지 서식: 낱말마다 run 을 갈라 줄바꿈 공백이 낱말 사이 빈 줄로 나왔다)
        if (child.nodeType === 3 && !/\S/.test(t) && ((node as Element).localName ?? "").replace(/^[^:]+:/, "") !== "t") continue
        if (isInDeletedRange(ctx)) {
          if (t && ctx && !ctx.shared.track.warned) {
            ctx.shared.track.warned = true
            ctx.warnings?.push({ page: ctx.page, message: "변경추적 삭제 텍스트 출력 제외", code: "HIDDEN_TEXT_FILTERED" })
          }
        } else {
          // \x1E는 인라인 표 경계 마커로 예약(원문 혼입 방지, #49/#50). \x1C·\x1D(누름틀 안내문 표지)·\x1F(채움 탭 표지)도
          // 내부 표지라 원문 글자는 뺀다(보이지 않는 제어 글자). 종전엔 원문 \x1C…\x1D 사이 글이 안내문으로 읽혀 빠졌다.
          // 리터럴 $ 는 \$ — $…$ 는 아래 수식 스팬 전용 (escapeLiteralDollar), 태그 모양 글자 "<sub>" 는 \<sub> (escapeLiteralTags, #122)
          text += escapeLiteralTags(escapeLiteralDollar(t.replace(/[\x1C-\x1F]/g, "")))
        }
        continue
      }
      if (child.nodeType !== 1) continue

      const tag = (child.tagName || child.localName || "").replace(/^[^:]+:/, "")
      // 현재 위치의 삭제 상태를 기록한다 — 구조 pass 시점에는 deleteEnd를 이미 지난다.
      if (isInDeletedRange(ctx) && DELETABLE_OBJECT_TAGS.has(tag)) {
        ctx!.shared.track.deletedObjects.add(child)
        collectImageRefs(child, ctx!.shared.track.deletedImageRefs)
        continue
      }
      // 지운 구간의 탭·줄 나눔·빈칸 요소도 글자다: 최종본에 내지 않는다(HWP 5.x 지운 구간의 탭·줄 나눔·묶음 빈칸과 같다).
      // 종전엔 hp:t 글만 숨겨 "앞글<지움>삭제<hp:tab/>글</지움>뒷글" 이 "앞글 뒷글"(줄 나눔이면 "앞글\n뒷글")이 됐다
      if (/^(?:tab|br|lineBreak|fwSpace|hwSpace|nbSpace)$/.test(tag) && isInDeletedRange(ctx)) continue
      switch (tag) {
        case "t": walk(child, depth + 1); break  // 자식 순회 (tab 등 하위 요소 처리)
        // 탭 — 채움(leader≠0, 목차 점선) 탭도 보통 탭. 채움선은 글이 아니라 내지 않고 뒤 글은 남긴다(PDF tab-leaders 가
        // 점 채움을 탭 하나로 바꾸고 쪽 번호를 남기는 것과 같다). 종전엔 채움 탭 뒤를 쪽 번호로 보고 잘라, 목차 쪽 번호만이 아니라
        // 일정표 "사용자 의견조사 ····· '26년 8~9월"(gate-fill 36646162)의 일정, 줄바꿈 뒤 다음 목차 항목
        // "<참고2> 직종별사업체노동력조사 개요"(rhwp issue6044)까지 사라졌다
        // (채움 탭은 목차 항목 판정까지 TOC_LEADER 표지로 들고 가다 보통 탭으로 바꾼다 — toc-entry.ts)
        case "tab": text += /^(?:|0|NONE)$/i.test(child.getAttribute("leader") ?? "") ? "\t" : TOC_LEADER; break
        case "br":
          if ((child.getAttribute("type") || "line") === "line") text += "\n"
          break
        case "lineBreak": text += "\n"; break // 강제 줄바꿈 — ref 추출기·소스맵 스캐너와 동일 모델
        // 고정폭·묶음 빈칸 — 묶음 빈칸(nbSpace)을 빠뜨리면 "2026.<nbSpace/>9." 가 "2026.9." 로 붙는다
        case "fwSpace": case "hwSpace": case "nbSpace": text += " "; break
        // 테이블 자체는 walkSection에서 처리 — 글자취급(inline) 표만 경계 마커를 남겨
        // 표 앞뒤 텍스트를 문서 순서대로 분할 방출할 수 있게 한다 (#49/#50).
        // float·페이지 앵커 표는 텍스트 흐름 불참(reflow 모델 정합) — 종전대로 텍스트 뒤 방출
        case "tbl":
          if (isInlineTbl(child)) text += "\x1E"
          break

        // 글자 겹치기 — 겹친 글은 composeText 속성에 있어 종전엔 통째로 빠졌다(법령 서식 원 번호 ⑯·⑰, 시험지 네모 번호 10)
        case "compose":
          if (!isInDeletedRange(ctx)) text += escapeLiteralTags(escapeLiteralDollar(composeText(child.getAttribute("composeText") ?? "", (child.getAttribute("circleType") ?? "CHAR") !== "CHAR")))
          break

        // 양식 선택 상자·라디오 단추 — 한컴이 그리는 상자 기호와 캡션 글 (종전엔 통째로 빠졌다: form-002 "원천기술형"·서울 결재 "부분공개")
        // 지운 구간의 양식 단추·수식은 글처럼 내지 않는다 (최종본). 캡션의 리터럴 $·태그 모양 글자는 본문 글과 같은 표지로(수식·첨자가 되지 않게)
        case "checkBtn": case "radioBtn": if (!isInDeletedRange(ctx)) text += escapeLiteralTags(escapeLiteralDollar(formButtonText(child, tag === "radioBtn"))); break

        // 글맵시: 글은 text 속성(OWPML 글맵시 요소의 내용 속성)에만 있고 자식은 모양·글꼴 설정뿐이라 종전엔 경고 없이 빠졌다. 앞뒤 글과 띄운다.
        // 자식은 종전대로 걷는다(캡션 글은 나오고 모양 설명 shapeComment 는 빠진다)
        case "textart": {
          const art = (child.getAttribute("text") ?? "").replace(/[\x1C-\x1F]/g, "").trim()
          if (art && !isInDeletedRange(ctx)) text += (text && !/\s$/.test(text) ? " " : "") + escapeLiteralTags(escapeLiteralDollar(art)) + " "
          walk(child, depth + 1)
          break
        }

        // 하이퍼링크
        case "hyperlink": {
          const url = child.getAttribute("url") || child.getAttribute("href") || ""
          if (url) {
            // XSS 방지: 추출 시점에서 href 살균
            const safe = sanitizeHref(url)
            if (safe) href = safe
          }
          // 하이퍼링크 내 텍스트 추출
          walk(child, depth + 1)
          break
        }

        // 각주/미주
        case "footNote": case "endNote": case "fn": case "en": addNote(child, tag); break

        // 대체 표현 묶음 — 한컴은 지원하는 hp:case 하나만 그린다(차트, 없으면 hp:default 의 OLE).
        // 둘 다 순회하면 같은 캡션이 두 번 나온다 (1790387 [그림 5] 이중 방출)
        case "switch": {
          const branch = ctx?.shared.chartCases
            ? hwpxSwitchBranch(child)
            : findChildByLocalName(child, "case") ?? findChildByLocalName(child, "default")
          if (branch) walk(branch, depth + 1)
          break
        }

        // 제어 요소 — 선별 순회 (머리말/꼬리말/각주/하이퍼링크/변경추적, v3.0)
        case "ctrl": handleCtrl(child); break

        // run 직계 fieldBegin (비표준 경로) — 하이퍼링크 URL·extent 추적
        case "fieldBegin": onFieldBegin(child); break

        // run 직계 변경추적 마커 (비표준 경로)
        case "deleteBegin": if (ctx && !ctx.shared.track.orphanBegins?.has(child)) ctx.shared.track.deleteDepth++; break
        case "deleteEnd": if (ctx && ctx.shared.track.deleteDepth > 0) ctx.shared.track.deleteDepth--; break
        case "insertBegin": case "insertEnd": break

        case "fieldEnd": onFieldEnd(child); break
        case "parameters": case "stringParam": case "integerParam":
        case "boolParam": case "floatParam":
        case "secPr":  // 섹션 속성 (페이지 설정 등)
        case "colPr":  // 다단 속성
        case "linesegarray": case "lineseg":  // 레이아웃 정보
        // 도형/이미지 요소 — 대체텍스트("사각형입니다." 등) 누출 방지 (walkParagraphChildren에서 처리)
        case "pic": case "shape": case "drawingObject":
        case "shapeComment": case "drawText":
          break

        // 수식: <hp:equation> 내부의 <hp:script> 에 HULK-style equation
        // 스크립트가 담겨 있음. hml-equation-parser 로 LaTeX 변환 후 `$...$`
        // 로 래핑. 실패/빈 스크립트면 무시 (대체 텍스트 누출 방지).
        case "equation": {
          if (isInDeletedRange(ctx)) break
          // 수식 캡션: 차트·OLE 캡션처럼 글자 걷기로(위·왼쪽 캡션은 수식 앞, 아래·오른쪽은 뒤). 종전엔 스크립트만 읽어 캡션이 빠졌다
          const eqCaption = findChildByLocalName(child, "caption")
          const captionFirst = /^(?:TOP|LEFT)$/.test(eqCaption?.getAttribute("side") ?? "")
          if (eqCaption && captionFirst) { walk(eqCaption, depth + 1); text += " " }
          const script = findChildByLocalName(child, "script")
          const raw = script ? extractTextFromNode(script) : ""
          if (raw.trim()) {
            try {
              // HWP5·HWP3·렌더와 같은 변환 — 같은 한컴 수식 언어라 소문자 명령(le·left·sin)·맨 첨자("2^3-1" = 2^{3-1})도 같게 읽는다
              const latex = hwpEquationToLatex(raw).trim()
              if (latex) text += " " + mathSpan(latex) + " "
            } catch {
              // 변환 실패 시 드롭 — 깨진 대체 텍스트 누출 방지. 드롭 사실은 경고로 남긴다
              if (ctx?.warnings) {
                ctx.warnings.push({
                  page: ctx.page,
                  message: `수식 LaTeX 변환 실패 — 수식 텍스트 제외: ${raw.trim().slice(0, 40)}`,
                  code: "PARTIAL_PARSE",
                })
              }
            }
          }
          if (eqCaption && !captionFirst) { text += " "; walk(eqCaption, depth + 1) }
          break
        }

        // 덧말(hp:dutmal): 본말(mainText) 뒤에 빈칸을 두고 덧말(subText)을 낸다. 종전엔 둘을 바로 이어 한 낱말로 붙었다
        // ("팀단위 훈련전술훈련 30%"). 덧말은 문서 글이라(채점 정답도 담는다) 버리지 않는다
        case "dutmal": {
          const main = findChildByLocalName(child, "mainText"), sub = findChildByLocalName(child, "subText")
          if (main) walk(main, depth + 1)
          if (sub) {
            const before = text.length
            if (text && !/\s$/.test(text)) text += " "
            const at = text.length
            walk(sub, depth + 1)
            if (text.length === at) text = text.slice(0, before)
          }
          break
        }

        // run 요소: 첫 run 의 charPrIDRef 를 문단 대표 스타일로(한글 저장본은 hp:run, 종전엔 hp:r 만 읽어 글자 크기 제목이 없었다). 첨자 글자 모양이면 이 run 이 더한 글을 <sup>·<sub> 로
        // (개체·각주 등 컨트롤을 품은 run·필드 경계가 걸친 run 은 글 위치가 섞여 감싸지 않는다)
        case "r": case "run": {
          const runCharPr = child.getAttribute("charPrIDRef")
          if (runCharPr && !charPrId) charPrId = runCharPr
          const script = runCharPr ? styleMap?.charProperties.get(runCharPr)?.script : undefined
          const start = text.length, nLinks = linkRanges.length, nOpen = openFields.length
          walk(child, depth + 1)
          if (script && linkRanges.length === nLinks && openFields.length === nOpen && runHasOnlyText(child)) {
            const added = text.slice(start)
            // 글만 든 run 의 $ 는 리터럴(\$)이라 감싸도 된다(수식은 글만 든 run 이 아니다). 종전엔 $ 가 든 첨자 글을 감싸지 않아 "x<sup>\$a\$</sup>" 가 "x\$a\$"
            if (added && !/[\x1E\n]/.test(added)) text = text.slice(0, start) + wrapScript(added, script)
          }
          break
        }

        default: walk(child, depth + 1); break
      }
    }
  }
  walk(para)

  // 하이퍼링크 extent 인라인 적용 — 시작 내림차순 치환(HWP5와 동일), 겹침 금지.
  // anchor가 줄바꿈·표 경계 마커를 품으면 문법이 깨지므로 그 필드는 건너뛴다. 대괄호는 문자 참조로(escapeLinkLabel) :
  // 종전엔 대괄호 든 필드를 건너뛰어 문단 전체 href 폴백이 "[전 a]b 후](주소)" 로 문단째 깨진 링크를 냈다
  {
    const applied: Array<[number, number]> = []
    const closed = linkRanges
      .filter(r => r.end !== undefined && r.end > r.start)
      .sort((a, b) => b.start - a.start)
    for (const r of closed) {
      if (applied.some(([s, e]) => r.start < e && r.end! > s)) continue
      const anchor = text.slice(r.start, r.end!)
      if (!anchor.trim() || /[\n\x1E]/.test(anchor)) continue
      text = text.slice(0, r.start) + `[${escapeLinkLabel(anchor)}](${r.url})` + text.slice(r.end!)
      applied.push([r.start, r.end!])
    }
    if (applied.length) href = undefined // 문단 전체 href 중복 방지
  }

  // run 마다 감싼 첨자 태그 정리(이웃 합치기·공백은 밖으로) — 링크 치환이 글 위치를 다 쓴 뒤
  text = tidyScriptTags(text)

  // 목차 항목(채움 탭 + 쪽 번호 줄) 판정 — 채움 탭 표지는 여기서 보통 탭이 된다 (#121)
  const toc = takeTocLeaders(text)
  text = toc.text
  const tocEntry = toc.tocEntry

  const cleanParaText = (raw: string): string => {
    let t = raw.replace(/[ \t]+/g, " ").trim()
    // 한글 이미지 OLE 대체 텍스트 필터링 ("그림입니다. 원본 그림의 이름: ...")
    if (/^그림입니다\.?\s*원본\s*그림의\s*(이름|크기)/.test(t)) t = ""
    // 멀티라인으로 삽입된 OLE 대체 텍스트도 제거
    t = t.replace(/그림입니다\.?\s*원본\s*그림의\s*(이름|크기)[^\n]*(\n[^\n]*원본\s*그림의\s*(이름|크기)[^\n]*)*/g, "").trim()
    // HWP 도형/개체 대체텍스트 제거 ("사각형입니다.", "개체 입니다." 등)
    // 행 전체 일치(^…$m)로 한정 — 무앵커면 "붙임 문서는 표 입니다." 같은 본문 중간을 오삭제한다.
    // NOTE: "수식" 은 제거 목록에서 빠져있음 — <hp:equation> 파싱으로 LaTeX 본문이 이미
    // `$...$` 형태로 삽입되기 때문에 여기서 지울 alt-text 는 존재하지 않는다.
    return t.replace(/^(?:모서리가 둥근 |둥근 )?(?:사각형|직사각형|정사각형|원|타원|삼각형|선|직선|곡선|화살표|오각형|육각형|팔각형|별|십자|구름|마름모|도넛|평행사변형|사다리꼴|개체|그리기\s?개체|묶음\s?개체|글상자|표|그림|OLE\s?개체)\s?입니다\.?$/gm, "").trim()
  }

  // 인라인 표 경계(\x1E)로 분할 — 표 전후 텍스트를 문서 순서대로 방출 (#49/#50).
  // text는 마커 제거 후 기존과 동일 파이프라인 (표 없는 문단은 바이트 동일)
  let segments: string[] | undefined
  if (text.includes("\x1E")) {
    // 인라인 표 문단은 조각 방출이라 안내문 표시 없이 원문 유지
    segments = text.split("\x1E").map(s => cleanParaText(stripPlaceholderMarks(s)))
    text = text.replace(/\x1E/g, "")
  }
  let cleanText = cleanParaText(segments ? stripPlaceholderMarks(text) : text)
  let placeholderSpans: IRSpan[] | undefined
  if (cleanText.includes(PH_OPEN)) {
    placeholderSpans = []
    for (const part of cleanText.split(/(\x1C[^\x1C\x1D]*\x1D)/)) {
      if (!part) continue
      if (part.startsWith(PH_OPEN)) placeholderSpans.push({ text: part.slice(1, -1), placeholder: true })
      else placeholderSpans.push({ text: stripPlaceholderMarks(part) })
    }
    cleanText = stripPlaceholderMarks(cleanText)
    // includeFieldPlaceholders(#92) 면 안내문도 보이는 글 — 표시 span 을 두지 않는다
    if (ctx?.shared.includeFieldPlaceholders || !placeholderSpans.some(s => s.placeholder && s.text)) placeholderSpans = undefined
  }

  // 스타일 정보 조회
  let style: InlineStyle | undefined
  if (styleMap && charPrId) {
    const charProp = styleMap.charProperties.get(charPrId)
    if (charProp) {
      style = {}
      if (charProp.fontSize) style.fontSize = charProp.fontSize
      if (charProp.bold) style.bold = true
      if (charProp.italic) style.italic = true
      if (charProp.fontName) style.fontName = charProp.fontName
      if (!style.fontSize && !style.bold && !style.italic) style = undefined
    }
  }

  // 메모 — 문단을 넘어가는 메모(끝을 못 만난 것)는 문단 끝까지를 붙은 글로 (#180)
  for (const open of openFields) if (open.memo && open.start !== undefined) memos.push({ ...open.memo, raw: text.slice(open.start) })
  if (memos.length && ctx) {
    const unescape = (s: string): string => s.replace(/\\([$<])/g, "$1")
    const paragraph = unescape(cleanText)
    for (const { raw, ...memo } of memos) {
      const anchor = unescape(stripPlaceholderMarks(raw).replace(/\x1E/g, "").replace(/[ \t]+/g, " ").trim())
      ctx.shared.memos.list.push({ ...memo, anchor, paragraph, offset: Math.max(0, paragraph.indexOf(anchor)) })
    }
  }

  return { text: cleanText, href, footnote, footnoteBlocks: noteHasTable ? noteBlocks : undefined, style, segments, placeholderSpans, ...(tocEntry ? { tocEntry } : {}) }
}
