/**
 * HWPX 섹션 XML 워커 (parser.ts에서 분리).
 *
 * walkSection ↔ walkParagraphChildren ↔ handleShape ↔ extractDrawTextBlocks 가 서로 부르는 함수라 한 파일에 둔다.
 * 문단 글 읽기는 paragraph-info.ts, 이 함수들을 다시 부르지 않는 판독 도우미는 section-nodes.ts 에 둔다.
 * 결과 모양(문단 정보·subList 수집·왕복 채널)과 셀 병합·span 가드는 section-results.ts 에 둔다.
 */

import { cleanImageAlt, stripNonText } from "../shared/image-alt.js"
import { extractImageRef, findDescendant, findTopLevelTbls, inIndependentDeletionStory, markDeletedObjects, orphanDeleteBegins, skippedShapeWarning, userShapeComment } from "./section-shape.js"
import { stripDtd } from "../utils.js"
import { captionedText, convertTableToText, MAX_COLS, MAX_ROWS } from "../table/builder.js"
import type { IRBlock, IRSpan, ParseWarning } from "../types.js"
import {
  atCtrlPage,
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
} from "./parser-shared.js"
import { findKordocMarkedCell, hasObjectDescendant, isInlineTbl, isInDeletedRange, withPrefixSpan } from "./section-nodes.js"
import type { HwpxStyleMap } from "./styles.js"
import { resolveParaHeading, type ResolvedParaHeading } from "./para-heading.js"
import { TOC_ENTRY_BLOCKS } from "../toc-entry.js"
import { completeTable } from "./table-build.js"
import { detectHwpxSectionPages, UNCOUNTED_PAGES } from "./page-boundary.js"
import { tablePageMeta } from "./table-page-meta.js"
import { readSectionNoteFormats } from "./notes.js"
import { extractRunSpans, gongmunDepthFromIndent, KORDOC_PARA_QUOTE, spanModeOf } from "./run-spans.js"
import { mergeBlocksIntoCell, spansMatchText, type KordocTableChannel, type ParagraphInfo, type SubListContent } from "./section-results.js"
import { readParagraphInfo } from "./paragraph-info.js"
import { hwpxSwitchBranch } from "./chart-switch.js"
import { chartObjectBlocks } from "./chart-objects.js"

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
  // 신뢰 불가(usable=false) 섹션이 하나라도 있으면 호출자(parser.ts)가 섹션 근사로 되돌린다. reflowPages 면 캐시로 못 센 구역을 다시 짠 사본에서 센다.
  const detect = ctx.shared.skipPages ? UNCOUNTED_PAGES : detectHwpxSectionPages(doc.documentElement as unknown as Element, id => { const pt = styleMap?.charProperties.get(id)?.fontSize; return pt ? Math.round(pt * 100) : undefined }, ctx.shared.chartCases || !!inspectChartSource, ctx.shared.reflowPages, styleMap?.spaceBefore)
  const ps = ctx.shared.pageState
  if (!detect.usable) ps.allUsable = false
  ctx.paraPage = detect.paraPage
  ctx.splitChartPages = detect.splitChartPages
  ctx.rowPages = detect.rowPages
  ctx.rowEnds = detect.rowEnds
  ctx.cellPages = detect.cellPages
  ctx.ctrlPages = detect.ctrlPages
  ctx.pageBase = ps.base
  ctx.page = ps.base + 1
  if (detect.uncertainFrom != null) ps.uncertainFrom ??= ps.base + detect.uncertainFrom + 1
  if (detect.cacheGapFrom != null) ps.cacheGapFrom ??= ps.base + detect.cacheGapFrom + 1
  if (detect.unsizedFrom != null) ps.unsizedFrom ??= ps.base + detect.unsizedFrom + 1
  if (detect.reflowed) ps.reflowFrom ??= ps.base + 1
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
        tableCtx = atCtrlPage(el, ctx, () => {
          const newTable: TableState = { rows: [], currentRow: [], cell: null, sourceId: el.getAttribute("id") ?? undefined, ...tablePageMeta(el, tableCtx, ctx) }
          inIndependentDeletionStory(ctx.shared.track, () => walkSection(el, blocks, newTable, tableStack, ctx, depth + 1))
          return completeTable(newTable, tableStack, blocks, ctx)
        })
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
        const deletedBefore = ctx.shared.track.deleteDepth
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
        const box = text ? "" : loneCheckBox(el, ph, ctx)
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
              const spans = extractRunSpans(el, ctx, cellSpanMode, cellSpanMode !== "kordoc", deletedBefore)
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
                const spans = extractRunSpans(el, ctx, spanMode, spanMode === "gongmun", deletedBefore)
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
        } else if (box || (ctx.shared.keepEmptyParagraphs && !hasObjectDescendant(el))) {
          // 체크형 글머리표 상자만 있는 문단은 상자를 글로. 글자 크기는 싣지 않는다(큰 글자 상자를 제목으로 보지 않게).
          // 빈 문단 보존 (#57, opt-in) — 본문은 text:"" 문단 블록, 셀은 빈 줄로 순서대로.
          // 개체(표·그림·글상자) 문단은 개체 출력이 따로 방출되므로 제외 (이중 줄 방지).
          // 기본(off)은 종전 동작 그대로 — 조판용 여백 문단이 지워진다.
          if (tableCtx?.cell) {
            const cell = tableCtx.cell
            if (cell.text || cell.paraSeen) cell.text += "\n"
            cell.text += box
            cell.paraSeen = true
            cell.lineOpen = false // 문단 경계 — 인라인 흐름 닫힘
            ;(cell.blocks ??= []).push({ type: "paragraph", text: box, pageNumber: ctx.page, ...(box && { headOnly: true }) })
          } else if (!tableCtx) {
            blocks.push({ type: "paragraph", text: box, pageNumber: ctx.page, ...(box && { headOnly: true }) })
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
  // 글자처럼 놓은 그림·도형이 든 줄이 뒤 쪽이면 그 쪽에 (프리패스 ctrlPages)
  atCtrlPage(el, ctx, () => shapeBlocks(el, sink, ctx))
}

function shapeBlocks(el: Element, sink: IRBlock[], ctx: WalkCtx): void {
  // 캡션은 삭제 개체만 미리 표시하고, 번호·주석 처리는 원래 글상자→캡션 순서로 수행한다.
  const capEl = findChildByLocalName(el, "caption")
  if (capEl) markDeletedObjects(capEl, ctx.shared.track.deletedObjects, ctx.shared.track.deletedImageRefs, ctx.shared.track.orphanBegins, ctx.shared.chartCases ? hwpxSwitchBranch : undefined)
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
    skippedShapeWarning(ctx.warnings, ctx.page, localTag)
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

/** 글이 없는 문단에 낼 체크형 글머리표 상자. 개체가 놓인 문단과 변경 추적으로 글을 지운 문단은 내지 않는다 */
function loneCheckBox(para: Element, ph: ResolvedParaHeading | null, ctx: WalkCtx): string {
  if (!ph?.checkBox || !ph.prefix || isInDeletedRange(ctx) || hasObjectDescendant(para)) return ""
  const written = Array.from(para.childNodes).some(run => Array.from(run.childNodes ?? []).some(t => /(?:^|:)t$/.test(t.nodeName) && /\S/.test(t.textContent ?? "")))
  return written ? "" : ph.prefix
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
      t = t ? (ph?.prefix ? ph.prefix + " " + t : t) : loneCheckBox(ch, ph, ctx)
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
        t = t ? (ph?.prefix ? ph.prefix + " " + t : t) : loneCheckBox(ch, ph, ctx)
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
        tableCtx = atCtrlPage(el, ctx, () => {
          const newTable: TableState = { rows: [], currentRow: [], cell: null, inline: isInlineTbl(el), sourceId: el.getAttribute("id") ?? undefined, ...tablePageMeta(el, tableCtx, ctx) }
          // 지운 표는 deletedObjects 가 걸렀다. 살아 있는 표는 문단 글 뒤에 걸으므로, 표 뒤에서 시작해 다음 문단으로 이어지는 삭제
          // 구간의 깊이가 칸 글·캡션까지 비웠다. 칸은 독립 이야기다 (도형 글상자·캡션과 같은 규칙, inIndependentDeletionStory)
          inIndependentDeletionStory(ctx.shared.track, () => walkSection(el, blocks, newTable, tableStack, ctx, d + 1))
          return completeTable(newTable, tableStack, blocks, ctx)
        })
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
        // 차트·OLE 개체(엑셀 개체): 미리 읽어 둔 표를 그 자리에 (셀 안이면 칸 블록으로, chart-objects.ts)
        const found = chartObjectBlocks(el, d, ctx, chartPages)
        if (tableCtx?.cell) mergeBlocksIntoCell(tableCtx.cell, found)
        else for (const block of found) blocks.push(block)
      } else if (localTag === "r" || localTag === "run" || localTag === "ctrl") {
        // <hp:run>, <hp:ctrl> 내부에 테이블/캡션이 포함될 수 있음 — 재귀
        walkChildren(el, d + 1, inShape)
      } else if (localTag === "rect" || localTag === "ellipse" || localTag === "polygon"
        || localTag === "line" || localTag === "arc" || localTag === "curve"
        || localTag === "connectLine" || localTag === "container") {
        // 도형 요소 내부에 테이블/이미지/글상자가 포함될 수 있음 — 재귀 (도형 자체 캡션은 제외)
        atCtrlPage(el, ctx, () => walkChildren(el, d + 1, true))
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
        } else if ((text = loneCheckBox(child, ph, ctx))) blocks.push({ type: "paragraph", text, pageNumber: ctx.page, headOnly: true })
        // 글상자 안 문단에 포함된 표/도형도 재귀 처리 — 조직도용 "글상자 안 표" 보존
        // (실증: 국방부 TF 5×7 조직표가 rect>drawText>p>tbl 구조로 통째 소실되던 케이스)
        walkParagraphChildren(child, blocks, null, [], ctx)
      }
    }
  }
}

function extractParagraphInfo(para: Element, styleMap?: HwpxStyleMap, ctx?: WalkCtx): ParagraphInfo {
  return readParagraphInfo(para, collectSubListContent, styleMap, ctx)
}
