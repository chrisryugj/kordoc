/**
 * PowerPoint 97-2003 (.ppt) 파서:슬라이드 구조·글·발표자 노트.
 *
 * 흐름 ([MS-PPT] 2.1.2 "live record" 찾기):
 *   1. OLE2(cfb-lenient) → "Current User"·"PowerPoint Document" 스트림
 *   2. CurrentUserAtom.offsetToCurrentEdit → UserEditAtom 사슬(offsetLastEdit) → PersistDirectoryAtom 들로 persist 번호 → 오프셋 표
 *   3. 마지막 편집의 docPersistIdRef → DocumentContainer → 슬라이드 목록(SlideListWithText, instance 0)·노트 목록(instance 2)
 *   4. 슬라이드마다 SlideContainer 의 그림(Drawing → OfficeArt 도형)에서 글상자 글을 그리는 순서대로.
 *      개체 틀 글은 도형 안 OutlineTextRefAtom 이 슬라이드 목록의 글(TextHeaderAtom 다음 TextChars/BytesAtom)을 가리킨다
 *   5. 노트는 NotesContainer 의 NotesAtom.slideIdRef 로 슬라이드에 잇는다
 *
 * 출력 꼴은 PPTX 와 같다: 슬라이드 1장 = 1쪽, 제목 개체 틀 → 제목(가운데 제목 1단·제목 2단), 글머리 문단 → 목록(수준 1 이상은 2단),
 * 그 밖 글 → 문단, 발표자 노트 → 인용 문단, 숨긴 슬라이드는 건너뜀, 쪽 번호·날짜·바닥글 개체 틀은 버림.
 * 글머리·수준: 글 뒤 StyleTextPropAtom 의 문단 run(수준·hasBullet). 문단이 정하지 않은 글머리는 글 종류(TextHeaderAtom)·수준별로 슬라이드
 * 주 마스터의 TextMasterStyleAtom, 그다음 문서 기본(DocumentTextInfoContainer)에서 물려받고, 다 없으면 종전처럼 본문 글만 글머리.
 * 개체 틀이 아닌 글상자도 제 글 종류의 양식을 따른다(본문 종류 글상자는 PowerPoint 도 본문 양식의 글머리를 그린다).
 * 자동 번호: PP9 확장의 StyleTextProp9Atom(글상자는 도형 꼬리표 "___PPT9", 개체 틀 글은 문서 꼬리표의 OutlineTextProps9Container).
 * 그 항목은 글자 run 의 fontStyle.pp9rt 묶음 순서로 문단에 붙고, fBulletHasAutoNumber 가 선 글머리 문단을 번호 목록(체계·시작 번호)으로 낸다.
 * 쪽 번호·날짜·바닥글: 개체 틀은 PlaceholderAtom 이나 RoundTripHFPlaceholder12Atom 으로 알아보고, 글 속 자리("*")는 쪽 번호면 슬라이드 번호, 그 밖은 빈 글.
 * 첨자: 글자 run 의 position(기준선 위치, 양수 위·음수 아래) → <sup>·<sub> (scriptTags 로 끈다).
 * Symbol 글꼴: 글자 run 의 symbolFontRef(없으면 fontRef) → FontCollection 이름이 Symbol 이면 U+F0xx 를 Symbol 글꼴표로.
 * 워드아트: 글상자 없는 도형의 속성표 gtextUNICODE → 문단.
 * 그림: 그림 도형의 pib → 문서 BStore → Pictures 스트림의 BLIP 을 그리는 차례 그대로 image 블록으로, 설명(imageAlt)은 속성표 wzDescription(pictures.ts).
 * 글 링크: 글 뒤 누르면 할 일(주소 열기)·글 범위 짝 → 문서 바깥 개체 목록의 링크 주소, PPTX 와 같은 "[글](주소)"(발표자 노트는 PPTX 처럼 글만).
 * 표: 그룹 도형의 tableProperties fIsTable → 칸 사각형(OfficeArtChildAnchor) 모서리로 격자, 덮는 칸은 병합(PPTX 와 같은 buildTable).
 * 메모: 슬라이드 꼬리표 "___PPT10" 의 Comment10Container → 결과 memos(붙은 글은 PPTX 옛 메모처럼 슬라이드 제목).
 * 읽는 순서: 기본은 그리는 순서, pptxOrder "position" 이면 도형 자리로 PPTX 와 같은 자르기(order.ts).
 * 엑셀 개체(OLE): charts 옵션이면 바깥 개체 저장소의 Workbook 을 시트 표로(ole.ts).
 * 이 단계에서 읽지 않는 것: 마스터의 번호 양식(TextMasterStyle9Atom), 채우기 그림, 엑셀이 아닌 OLE 개체(미리보기 그림만).
 *
 * 참조: [MS-PPT] 2.1.2, 2.3.2~2.3.6, 2.4.1, 2.4.14.3~2.4.14.7, 2.5.1, 2.5.6, 2.5.10, 2.5.12, 2.5.19~2.5.29, 2.6.6,
 *       2.7.8 PlaceholderAtom, 2.7.16~2.7.18, 2.9.1, 2.9.16~2.9.17, 2.9.26~2.9.27, 2.9.32, 2.9.60~2.9.62, 2.9.67~2.9.68, 2.13.2, 2.9.14~2.9.15, 2.9.20~2.9.23, 2.9.35~2.9.36, 2.9.41~2.9.45, 2.9.76~2.9.78, 2.13.24 · [MS-ODRAW] 2.2.13·2.2.14·2.2.16·2.2.40
 */

import type { CellContext, IRBlock, DocumentMetadata, MemoNote, InternalParseResult, ParseOptions, ParseWarning } from "../types.js"
import { KordocError, escapeLinkLabel, sanitizeHref } from "../utils.js"
import { parsePageRange } from "../page-range.js"
import { blocksToMarkdown, buildTable, escapeLiteralDollar, newTableCellBudget, refusedTableParagraphs, sanitizePua, tableBudgetWarning, type TableCellBudget } from "../table/builder.js"
import { isSymbolFont, symbolText } from "../docx/symbol-font.js"
import { escapeLiteralTags, tidyScriptTags, wrapScript } from "../script-tags.js"
import { parseLenientCfb } from "../hwp5/cfb-lenient.js"
import { summaryInfoMetadata } from "../hwp5/parser.js"
import { cellParagraphText, notesBody, ORDER_BUDGET, pushParagraphs, type Box, type Para } from "../pptx/parser.js"
import { spendText, textBudget, type TextBudget } from "../text-budget.js"
import { oleBlocks, oleObjects, type OleObjects } from "./ole.js"
import { positionOrder, shapeAnchor, type PptUnit } from "./order.js"
import { currentEditOffset, lastUserEdit, readEdit, persistDirectory, persistRecord } from "./edits.js"
import {
  paraStyles, progBlob, pp9Blob, recordsIn, outlineProps9, fontNames, textStyles, inheritedBullet,
  TX_TITLE, TX_BODY, TX_NOTES, TX_CENTER_TITLE, TX_HALF_BODY, TX_QUARTER_BODY,
  type ParaStyle, type TextStyles, type InheritedStyles, type StyleCtx,
} from "./text-styles.js"
import { locateMemoBlocks, memoBudget, MAX_MEMO_CHARS } from "../memo-notes.js"
import { OFFICE_ART_FOPT, OFFICE_ART_TERTIARY_FOPT, pictureBlock, pictureStore, PROP_DESCRIPTION, PROP_GTEXT, shapePib, shapeTextProp } from "./pictures.js"
import {
  children, childOf, dataOf, recordBudget, MAX_DEPTH,
  RT_STYLE_TEXT_PROP9_ATOM, RT_CSTRING, RT_PROG_TAGS,
  RT_DOCUMENT, RT_SLIDE, RT_NOTES, RT_SLIDE_ATOM, RT_ENVIRONMENT, RT_MAIN_MASTER, RT_STYLE_TEXT_PROP_ATOM, RT_NOTES_ATOM, RT_SLIDE_PERSIST_ATOM, RT_SLIDE_SHOW_SLIDE_INFO_ATOM, RT_DRAWING,
  RT_DOCUMENT_ATOM, RT_ROUND_TRIP_HF_PLACEHOLDER12_ATOM, RT_SLIDE_NUMBER_MC_ATOM, RT_DATE_TIME_MC_ATOM, RT_GENERIC_DATE_MC_ATOM, RT_HEADER_MC_ATOM, RT_FOOTER_MC_ATOM, RT_RTF_DATE_TIME_MC_ATOM,
  RT_PLACEHOLDER_ATOM, RT_OUTLINE_TEXT_REF_ATOM, RT_TEXT_HEADER_ATOM, RT_TEXT_CHARS_ATOM, RT_TEXT_BYTES_ATOM,
  RT_EXTERNAL_OBJECT_LIST, RT_EXTERNAL_HYPERLINK, RT_EXTERNAL_HYPERLINK_ATOM, RT_EXTERNAL_OLE_EMBED, RT_EXTERNAL_OLE_OBJECT_ATOM, RT_EXTERNAL_OBJECT_REF_ATOM, RT_TEXT_INTERACTIVE_INFO_ATOM, RT_INTERACTIVE_INFO, RT_INTERACTIVE_INFO_ATOM,
  RT_SLIDE_LIST_WITH_TEXT, RT_CRYPT_SESSION10_CONTAINER, RT_COMMENT10, RT_COMMENT10_ATOM,
  OFFICE_ART_DG_CONTAINER, OFFICE_ART_SPGR_CONTAINER, OFFICE_ART_SP_CONTAINER, OFFICE_ART_FSP,
  OFFICE_ART_CLIENT_TEXTBOX, OFFICE_ART_CLIENT_DATA, OFFICE_ART_CHILD_ANCHOR,
  type PptRecord,
} from "./record.js"

/** 슬라이드 수 상한:PPTX 와 같은 값 */
const MAX_SLIDES = 2000

// PlaceholderEnum ([MS-PPT] 2.13.21):내용이 아닌 개체 틀: 노트의 슬라이드 그림, 날짜·쪽 번호·바닥글·머리글
const PT_MASTER_NOTES_BODY = 0x06, PT_NOTES_BODY = 0x0c
const SKIP_PLACEHOLDERS = new Set([0x05, 0x07, 0x08, 0x09, 0x0a, 0x0b])

/** 글 안 "*" 한 글자를 바꿔 그리는 자리의 레코드: 날짜·머리글·바닥글과 쪽 번호 ([MS-PPT] 의 …MCAtom, 첫 4바이트가 글자 위치) */
const META_ATOMS = new Set([RT_SLIDE_NUMBER_MC_ATOM, RT_DATE_TIME_MC_ATOM, RT_GENERIC_DATE_MC_ATOM, RT_HEADER_MC_ATOM, RT_FOOTER_MC_ATOM, RT_RTF_DATE_TIME_MC_ATOM])
/** 그 자리를 글에 표시해 두는 글자(유니코드 비문자라 원문에 없다). 양식 run 의 글자 수가 어긋나지 않게 한 글자를 한 글자로 바꾼다 */
const META_BLANK = "\ufdd0", META_SLIDE_NUMBER = "\ufdd1"

/** 슬라이드 목록의 글 하나 (TextHeaderAtom + 글 atom + StyleTextPropAtom·메타 글자 atom·글 링크) */
interface OutlineText { textType: number; text: string; styleRec?: PptRecord; styles?: ParaStyle[]; metas?: PptRecord[]; links?: TextLink[]; collect?: ReturnType<typeof linkCollector> }

interface SlideEntry {
  persistId: number
  slideId: number
  /** 슬라이드 목록에서 이 슬라이드 뒤에 온 글:OutlineTextRefAtom.index 가 가리킨다 */
  outline: OutlineText[]
}

/** 도형 하나의 글 */
interface ShapeText { textType: number; placement: number | undefined; text: string; styles?: ParaStyle[]; links?: TextLink[] }

/** 글 링크:글 안 [begin, end) 글자(문단 나눔 CR 포함)가 가리키는 주소 */
interface TextLink { begin: number; end: number; href: string }

/** 그림 그릇에서 그리는 차례대로 모은 것: 도형 글 또는 그림(BStore 번호 pib, 설명) */
type Drawn = ShapeText | { pib: number; description?: string } | { cells: TableCell[] } | { blocks: IRBlock[] }

/** 표 칸 하나:그룹 좌표의 칸 사각형(OfficeArtChildAnchor)과 글 */
interface TableCell { left: number; top: number; right: number; bottom: number; text: ShapeText | null }

/** 선 도형(msosptLine):표 그룹 안의 칸 테두리 */
const MSOSPT_LINE = 20

interface Ctx extends StyleCtx {
  text: TextBudget
  warnings: ParseWarning[]
  /** 그림 설명을 읽을지(ParseOptions.imageAlt) */
  imageAlt?: boolean
  /** 지금까지 푼 슬라이드 메모 글자 수(메모 글 상한에 견준다) */
  memoRead: number
  /** 문서의 바깥 링크:ExHyperlinkAtom 의 번호 → 살균한 주소 */
  hyperlinks?: Map<number, string>
  /** charts 옵션이면 문서의 엑셀 개체(ExOleEmbedContainer) */
  ole?: OleObjects

}

// ─── 글 ────────────────────────────────────────────────

/** TextCharsAtom(UTF-16LE)·TextBytesAtom(바이트 = UTF-16 아래 바이트). NUL 은 문단에서 지운다:StyleTextPropAtom 의 글자 수는 NUL 까지 센다 */
function atomText(ctx: Ctx, rec: PptRecord): string {
  const data = dataOf(ctx.stream, rec)
  spendText(ctx.text, rec.type === RT_TEXT_CHARS_ATOM ? data.length >>> 1 : data.length)
  return rec.type === RT_TEXT_CHARS_ATOM ? data.subarray(0, data.length & ~1).toString("utf16le") : data.toString("latin1")
}

/** 메타 글자 레코드가 가리키는 "*" 를 자리 표시 글자로 */
function markMetas(ctx: Ctx, text: string, metas: PptRecord[] | undefined): string {
  if (!metas?.length) return text
  const out = text.split("")
  for (const rec of metas) {
    const at = rec.end - rec.start >= 4 ? ctx.stream.readUInt32LE(rec.start) : out.length
    if (out[at] === "*") out[at] = rec.type === RT_SLIDE_NUMBER_MC_ATOM ? META_SLIDE_NUMBER : META_BLANK
  }
  return out.join("")
}

/** 글 → 문단. 문단 나눔은 CR(0x0D), 줄바꿈 VT(0x0B)는 PPTX a:br 처럼 공백. IR 규약대로 리터럴 $ 는 \$, 태그 꼴은 \<sub>.
 *  styles 는 CR 로 나눈 문단마다(빈 문단 포함) 수준·글머리·첨자·Symbol 글꼴: 문단이 정하지 않은 글머리는 bullet undefined 로 둔다. 쪽 번호 자리는 slideNumber 로.
 *  links(글 처음부터 센 글자 범위, 문단 나눔 CR 포함)에 든 조각은 "[글](주소)": 같은 주소가 이어진 조각은 한 링크(PPTX 와 같은 꼴) */
function paragraphs(text: string, styles: ParaStyle[] | undefined, slideNumber: string, links?: TextLink[]): Para[] {
  const out: Para[] = []
  const piece = (t: string) => escapeLiteralTags(escapeLiteralDollar(sanitizePua(t.replace(/[\u0000\ufdd0]/g, "").replace(/\ufdd1/g, slideNumber).replace(/[\u0001-\u0008\u000b-\u001f]/g, " "))))
  const ranges = linkRanges(links)
  let li = 0
  let start = 0
  text.split("\r").forEach((line, i) => {
    const style = styles?.[i]
    const spans = style?.spans ?? []
    // 문단 안 [from, to) 글: 첨자·Symbol 글꼴 범위는 그 안으로 잘라 표지를 단다. 조각은 앞에서 뒤로 오니 지난 범위는 다시 보지 않는다
    let si = 0
    const styled = (from: number, to: number): string => {
      let joined = ""
      let at = from
      while (si < spans.length && spans[si].to <= from) si++
      for (let k = si; k < spans.length && spans[k].from < to; k++) {
        const a = Math.max(spans[k].from, at), b = Math.min(spans[k].to, to)
        if (b <= a) continue
        const own = line.slice(a, b)
        joined += piece(line.slice(at, a)) + wrapScript(piece(spans[k].symbol ? symbolText(own) : own), spans[k].script)
        at = b
      }
      return joined + piece(line.slice(at, to))
    }
    // 링크 범위도 한 번 훑는다: 종전엔 문단마다 링크 목록 전체를 거르고 글자마다 주소를 칠해, 문단 6만 개 × 링크 6만 개가 9.5초였다
    const end = start + line.length
    while (li < ranges.length && ranges[li].end <= start) li++
    let joined = ""
    let at = 0
    for (let k = li; k < ranges.length && ranges[k].begin < end; k++) {
      const a = Math.max(ranges[k].begin, start) - start, b = Math.min(ranges[k].end, end) - start
      if (a > at) joined += styled(at, a)
      const inner = styled(a, b)
      // 라벨의 [·] 는 문자 참조로(escapeLinkLabel). 빈 라벨은 링크로 만들지 않는다
      joined += inner.trim() ? `[${escapeLinkLabel(inner)}](${ranges[k].href})` : inner
      at = b
    }
    joined += styled(at, line.length)
    start = end + 1
    const clean = tidyScriptTags(joined.replace(/\s+/g, " ").trim())
    if (!clean) return
    const bullet: Para["bullet"] = style?.bullet === undefined ? undefined : style.bullet ? "unordered" : "none"
    out.push({ text: clean, lvl: style?.lvl ?? 0, bullet, ...(style?.autoNum ? { autoNum: style.autoNum } : {}), ...(style?.check && bullet !== "none" ? { check: style.check } : {}) })
  })
  return out
}

// ─── 링크 ([MS-PPT] 2.6.7·2.6.10, 2.9.57, 2.10.16~2.10.19) ─────

/** II_HyperlinkAction:주소를 연다. 슬라이드로 건너뛰기(II_JumpAction) 등은 바깥 주소가 아니라 링크로 내지 않는다(PPTX 와 같음) */
const II_HYPERLINK_ACTION = 0x04

/** 문서의 바깥 개체 목록(ExObjListContainer)에서 링크(ExHyperlinkContainer):번호 → 대상 주소(TargetAtom, instance 1).
 *  sanitizeHref 를 통과한 주소만(PPTX 의 바깥 관계와 같은 살균) */
function hyperlinks(ctx: Ctx, docKids: PptRecord[], ole?: Map<number, number>): Map<number, string> {
  const out = new Map<number, string>()
  const list = docKids.find(r => r.type === RT_EXTERNAL_OBJECT_LIST)
  if (!list) return out
  for (const rec of children(ctx.stream, list, ctx.budget)) {
    // 끼운 OLE 개체(ExOleEmbedContainer):ExOleObjAtom 의 exObjId(8바이트째) → 저장소 persistIdRef(16바이트째). 같은 목록 걸음에서 함께 읽는다
    if (rec.type === RT_EXTERNAL_OLE_EMBED && ole) {
      const atom = children(ctx.stream, rec, ctx.budget).find(k => k.type === RT_EXTERNAL_OLE_OBJECT_ATOM)
      if (atom && atom.end - atom.start >= 20) ole.set(ctx.stream.readUInt32LE(atom.start + 8), ctx.stream.readUInt32LE(atom.start + 16))
      continue
    }
    if (rec.type !== RT_EXTERNAL_HYPERLINK) continue
    let id: number | undefined, target: string | undefined
    for (const k of children(ctx.stream, rec, ctx.budget)) {
      if (k.type === RT_EXTERNAL_HYPERLINK_ATOM && k.end - k.start >= 4) id = ctx.stream.readUInt32LE(k.start)
      else if (k.type === RT_CSTRING && k.instance === 1) target = ctx.stream.toString("utf16le", k.start, k.start + ((k.end - k.start) & ~1))
    }
    const href = target === undefined ? null : sanitizeHref(target.replace(/\0[\s\S]*$/, ""))
    if (id !== undefined && href) out.set(id, href)
  }
  return out
}

/** 글 링크 범위를 앞에서부터 겹치지 않게: 겹친 범위(손상·악성)는 앞 범위가 이기고, 같은 주소가 맞닿은 범위는 한 링크로 잇는다 */
function linkRanges(links: TextLink[] | undefined): TextLink[] {
  const out: TextLink[] = []
  for (const l of [...(links ?? [])].sort((a, b) => a.begin - b.begin)) {
    const last = out[out.length - 1]
    const begin = last ? Math.max(l.begin, last.end) : l.begin
    if (l.end <= begin) continue
    if (last && last.end === begin && last.href === l.href) last.end = l.end
    else out.push({ begin, end: l.end, href: l.href })
  }
  return out
}

/** 글 링크 모으기:누르면 할 일(MouseClickInteractiveInfoContainer, instance 0)과 바로 뒤 글 범위(MouseClickTextInteractiveInfoAtom)가 짝.
 *  마우스를 올리면 할 일(instance 1)은 링크가 아니다 */
function linkCollector(ctx: Ctx): { take: (rec: PptRecord) => void; links: TextLink[] } {
  const links: TextLink[] = []
  let href: string | undefined
  const take = (rec: PptRecord) => {
    if (rec.type === RT_INTERACTIVE_INFO) {
      href = undefined
      if (rec.instance !== 0 || !ctx.hyperlinks?.size) return
      const atom = childOf(ctx.stream, rec, RT_INTERACTIVE_INFO_ATOM, ctx.budget)
      if (atom && atom.end - atom.start >= 16 && ctx.stream[atom.start + 8] === II_HYPERLINK_ACTION) href = ctx.hyperlinks.get(ctx.stream.readUInt32LE(atom.start + 4))
    } else if (rec.type === RT_TEXT_INTERACTIVE_INFO_ATOM) {
      if (rec.instance === 0 && href && rec.end - rec.start >= 8) {
        const begin = ctx.stream.readInt32LE(rec.start), end = ctx.stream.readInt32LE(rec.start + 4)
        if (begin >= 0 && end > begin) links.push({ begin, end, href })
      }
      href = undefined
    }
  }
  return { take, links }
}

/** 도형 글 → 블록 (PPTX walkShapes 의 p:sp 와 같은 꼴) */
function pushShape(shape: ShapeText, page: number, out: IRBlock[], styles: InheritedStyles, slideNumber: string): void {
  // 쪽 번호·날짜 자리뿐인 글상자는 개체 틀 표지가 없어도 내용이 아니다 (종전엔 슬라이드마다 "*" 문단이 나왔다)
  if (/[\ufdd0\ufdd1]/.test(shape.text) && !/[^\ufdd0\ufdd1\u0000\s]/.test(shape.text)) return
  const t = shape.textType
  if (t === TX_TITLE || t === TX_CENTER_TITLE) {
    const text = paragraphs(shape.text, shape.styles, slideNumber, shape.links).map(p => p.text).join(" ")
    if (text) out.push({ type: "heading", level: t === TX_CENTER_TITLE ? 1 : 2, text, pageNumber: page })
    return
  }
  const body = t === TX_BODY || t === TX_HALF_BODY || t === TX_QUARTER_BODY
  const paras = paragraphs(shape.text, shape.styles, slideNumber, shape.links)
  for (const p of paras) {
    if (p.bullet !== undefined) continue
    const inherited = inheritedBullet(t, p.lvl, styles)
    if (inherited !== undefined) p.bullet = inherited ? "unordered" : "none"
  }
  // 자동 번호는 글머리가 켜진 문단에만 그려진다
  for (const p of paras) if (p.autoNum && (p.bullet ?? (body ? "unordered" : "none")) === "unordered") p.bullet = "ordered"
  pushParagraphs(paras, body, page, out)
}

// ─── 문서 구조 ──────────────────────────────────────────
/** 슬라이드 목록: SlidePersistAtom 마다 슬라이드 하나, 그 뒤 TextHeaderAtom·글 atom 이 그 슬라이드의 개체 틀 글 */
function slideList(ctx: Ctx, list: PptRecord, props9: Map<string, PptRecord>): SlideEntry[] {
  const slides: SlideEntry[] = []
  let cur: SlideEntry | undefined
  for (const rec of children(ctx.stream, list, ctx.budget)) {
    if (rec.type === RT_SLIDE_PERSIST_ATOM && rec.end - rec.start >= 16) {
      cur = { persistId: ctx.stream.readUInt32LE(rec.start), slideId: ctx.stream.readUInt32LE(rec.start + 12), outline: [] }
      slides.push(cur)
    } else if (!cur) {
      continue
    } else if (rec.type === RT_TEXT_HEADER_ATOM && rec.end - rec.start >= 4) {
      cur.outline.push({ textType: ctx.stream.readUInt32LE(rec.start), text: "" })
    } else if ((rec.type === RT_INTERACTIVE_INFO || rec.type === RT_TEXT_INTERACTIVE_INFO_ATOM) && cur.outline.length) {
      const last = cur.outline[cur.outline.length - 1]
      last.collect ??= linkCollector(ctx)
      last.collect.take(rec)
      if (last.collect.links.length) last.links = last.collect.links
    } else if ((rec.type === RT_TEXT_CHARS_ATOM || rec.type === RT_TEXT_BYTES_ATOM) && cur.outline.length) {
      const last = cur.outline[cur.outline.length - 1]
      last.text = atomText(ctx, rec)
      // 글 범위는 바로 앞 글 atom 의 글자를 센다: 새 글이 오면 앞 글의 링크는 버린다
      last.links = last.collect = undefined
    } else if (rec.type === RT_STYLE_TEXT_PROP_ATOM && cur.outline.length) {
      cur.outline[cur.outline.length - 1].styleRec = rec
    } else if (META_ATOMS.has(rec.type) && cur.outline.length) {
      (cur.outline[cur.outline.length - 1].metas ??= []).push(rec)
    }
  }
  // 글 양식은 목록을 다 읽은 뒤 글마다 한 번만:레코드를 만날 때마다 글 전체를 문단으로 나누면 빈 양식 레코드 1,000개 든 995KB 파일이 33초였다
  for (const s of slides) s.outline.forEach((o, i) => {
    if (o.styleRec) o.styles = paraStyles(ctx, o.styleRec, o.text, props9.get(`${s.slideId}:${i}`))
    o.text = markMetas(ctx, o.text, o.metas)
  })
  return slides
}

// ─── 도형 ──────────────────────────────────────────────

/** 그림 그릇(Drawing → OfficeArtDgContainer → 그룹 OfficeArtSpgrContainer → 도형 OfficeArtSpContainer)을 그리는 순서대로 걸어 도형 글을 모은다.
 *  그룹 안의 그룹도 SpgrContainer 라 같은 걸음으로 들어간다. order 가 있으면(pptxOrder "position") 겹마다 화면 위치 순서로 놓는다(positionOrder) */
function drawingTexts(ctx: Ctx, drawing: PptRecord, outline: OutlineText[], page: number, order?: { left: number }): Drawn[] {
  let deep = false
  // 도형의 자식은 한 번만 걷는다:그림·글·표·자리 판정이 함께 읽어도 레코드 예산을 두 번 쓰지 않게
  const drawShape = (kids: PptRecord[]): Drawn[] => {
    const out: Drawn[] = []
    const found: { ole?: number } = {}
    const shape = shapeText(ctx, kids, outline, ctx.ole ? found : undefined)
    // charts 옵션: 엑셀 개체는 미리보기 그림 대신 시트 표(ODT 차트 개체와 같다). 엑셀이 아니거나 못 읽으면 미리보기 그림
    const ole = ctx.ole && found.ole !== undefined ? oleBlocks(ctx.stream, ctx.ole, ctx.text, ctx.warnings, found.ole, page) : []
    const picture = ole.length ? undefined : shapePicture(ctx, kids)
    if (ole.length) out.push({ blocks: ole })
    if (picture) out.push(picture)
    if (shape) out.push(shape)
    return out
  }
  /** 한 겹(그릇·그룹)을 걸어 낸 것과 그 그룹 자신의 자리(첫 도형의 앵커) */
  const walk = (rec: PptRecord, depth: number, top: boolean): { drawn: Drawn[]; box?: Box } => {
    if (depth > MAX_DEPTH) { deep = true; return { drawn: [] } }
    const items = children(ctx.stream, rec, ctx.budget)
    // 그룹의 첫 도형은 그룹 자신:속성표에 fIsTable 이 서면 그룹이 표다
    const first = items[0]?.type === OFFICE_ART_SP_CONTAINER ? children(ctx.stream, items[0], ctx.budget) : undefined
    const isTable = first !== undefined && isTableGroup(ctx, first)
    // 표 그룹 안에서 칸이 아닌 것(칸 사각형 없는 도형·그림·안쪽 그룹)은 표 뒤에 그리는 차례대로 낸다: 종전엔 칸이 하나라도 있으면 경고 없이 버렸다
    const cells: TableCell[] = []
    // 이 겹의 도형·안쪽 그룹 하나씩(그리는 차례). 그룹 자신의 도형은 겹 맨 앞에 둔다
    const self: Drawn[] = []
    const units: PptUnit<Drawn>[] = []
    items.forEach((child, i) => {
      if (child.type === OFFICE_ART_DG_CONTAINER || child.type === OFFICE_ART_SPGR_CONTAINER) {
        const inner = walk(child, depth + 1, rec.type === OFFICE_ART_DG_CONTAINER && child.type === OFFICE_ART_SPGR_CONTAINER)
        units.push({ drawn: inner.drawn, box: inner.box, title: false })
      } else if (child.type === OFFICE_ART_SP_CONTAINER) {
        if (i === 0 && first) {
          if (!isTable) self.push(...drawShape(first))
          return
        }
        const kids = children(ctx.stream, child, ctx.budget)
        const cell = isTable ? tableCell(ctx, kids, outline) : undefined
        if (cell) cells.push(cell)
        else {
          const drawn = drawShape(kids)
          units.push({ drawn, box: order ? shapeAnchor(ctx.stream, kids) : undefined, title: drawn.some(d => "textType" in d && (d.textType === TX_TITLE || d.textType === TX_CENTER_TITLE)) })
        }
      }
    })
    const box = order && first ? shapeAnchor(ctx.stream, first) : undefined
    // 표 그룹 안은 표 하나 다음 칸이 아닌 것을 그리는 차례대로(PPTX 표가 한 덩어리인 것과 같다)
    const ordered = order && !isTable ? positionOrder(units, top, order) : units
    const drawn = [...self, ...(cells.length ? [{ cells }] : []), ...ordered.flatMap(u => u.drawn)]
    return { drawn, ...(box ? { box } : {}) }
  }
  const out = walk(drawing, 0, false).drawn
  if (deep) ctx.warnings.push({ page, code: "PARTIAL_PARSE", message: `PPT ${page}쪽: 그룹이 ${MAX_DEPTH}겹 넘게 중첩돼 더 안쪽 도형의 글은 읽지 않았습니다` })
  return out
}

// ─── 표 ([MS-ODRAW] 2.2.59 TABLEFLAGS, 2.3.4.36 tableProperties, 2.2.39 OfficeArtChildAnchor) ─────

/** 그룹 도형의 주·제3 속성표에 tableProperties(0x039F) 의 fIsTable 이 서 있나 */
function isTableGroup(ctx: Ctx, kids: PptRecord[]): boolean {
  for (const rec of kids) {
    if (rec.type !== OFFICE_ART_FOPT && rec.type !== OFFICE_ART_TERTIARY_FOPT) continue
    for (let i = 0; i < rec.instance; i++) {
      const at = rec.start + i * 6
      if (at + 6 > rec.end) break
      if ((ctx.stream.readUInt16LE(at) & 0x3fff) === 0x039f) return (ctx.stream.readUInt32LE(at + 2) & 0x1) !== 0
    }
  }
  return false
}

/** 표 그룹 안 도형 하나가 칸이면 그 칸: 그룹 좌표 사각형(OfficeArtChildAnchor)이 있는 도형. 칸 테두리 선 도형과 지운 도형은 칸이 아니다 */
function tableCell(ctx: Ctx, kids: PptRecord[], outline: OutlineText[]): TableCell | undefined {
  const fsp = kids.find(r => r.type === OFFICE_ART_FSP)
  if (!fsp || fsp.instance === MSOSPT_LINE || (fsp.end - fsp.start >= 8 && ctx.stream.readUInt32LE(fsp.start + 4) & 0x8)) return undefined
  const anchor = kids.find(r => r.type === OFFICE_ART_CHILD_ANCHOR)
  if (!anchor || anchor.end - anchor.start < 16) return undefined
  const [left, top, right, bottom] = [0, 4, 8, 12].map(o => ctx.stream.readInt32LE(anchor.start + o))
  return right > left && bottom > top ? { left, top, right, bottom, text: shapeText(ctx, kids, outline) } : undefined
}

/** 칸 사각형 → 표 블록:칸 모서리의 x·y 를 모아 격자를 짓고, 여러 격자 칸을 덮는 사각형은 병합 칸(colSpan·rowSpan).
 *  칸 글은 문단을 줄바꿈으로 잇고, 자동 번호와 글머리표는 글 앞에 적는다(PPTX 표 칸과 같은 cellParagraphText) */
function tableBlocks(cells: TableCell[], page: number, slideNumber: string, keepEmptyCols?: boolean, budget?: TableCellBudget): IRBlock[] {
  const xs = [...new Set(cells.flatMap(c => [c.left, c.right]))].sort((a, b) => a - b)
  const ys = [...new Set(cells.flatMap(c => [c.top, c.bottom]))].sort((a, b) => a - b)
  const col = new Map(xs.map((x, i) => [x, i])), row = new Map(ys.map((y, i) => [y, i]))
  const rows: CellContext[][] = ys.slice(1).map(() => [])
  for (const c of [...cells].sort((a, b) => a.top - b.top || a.left - b.left)) {
    const r = row.get(c.top)!, colAddr = col.get(c.left)!
    const text = c.text ? cellParagraphText(paragraphs(c.text.text, c.text.styles, slideNumber, c.text.links)
      .map(p => p.autoNum && p.bullet === "unordered" ? { ...p, bullet: "ordered" as const } : p)) : ""
    rows[r].push({ text, colSpan: col.get(c.right)! - colAddr, rowSpan: row.get(c.bottom)! - r, colAddr, rowAddr: r })
  }
  const refused = budget?.refused ?? 0
  const table = buildTable(rows, { keepAnchoredEmptyCols: keepEmptyCols, budget })
  if (budget && budget.refused > refused) return refusedTableParagraphs(rows, page)
  if (table.rows === 0 || table.cols === 0) return []
  return [{ type: "table", table, pageNumber: page }]
}

/** 도형의 그림:지운 도형(FSP fDeleted)이 아니고 주 속성표에 pib 가 있으면. 설명은 imageAlt 일 때만 주·제3 속성표의 wzDescription(주 속성표 먼저) */
function shapePicture(ctx: Ctx, kids: PptRecord[]): { pib: number; description?: string } | undefined {
  let pib: number | undefined
  let description: string | undefined
  for (const rec of kids) {
    if (rec.type === OFFICE_ART_FSP && rec.end - rec.start >= 8) {
      if (ctx.stream.readUInt32LE(rec.start + 4) & 0x8) return undefined
    } else if (rec.type === OFFICE_ART_FOPT) {
      pib = shapePib(ctx.stream, rec)
      if (ctx.imageAlt) description ??= shapeTextProp(ctx.stream, rec, PROP_DESCRIPTION)
    } else if (rec.type === OFFICE_ART_TERTIARY_FOPT && ctx.imageAlt) {
      description ??= shapeTextProp(ctx.stream, rec, PROP_DESCRIPTION)
    }
  }
  // 설명도 본문 글자 예산에 센다:슬라이드 레코드 여럿이 그림 그릇 하나를 겹쳐 가리키면 0.8MB 파일이 1억 6천만 자를 냈다
  if (description) spendText(ctx.text, description.length)
  return pib === undefined ? undefined : { pib, ...(description ? { description } : {}) }
}

/** 도형 하나:지운 도형(FSP fDeleted)은 건너뛴다. 글은 글상자 안의 글 atom 이나 OutlineTextRefAtom 이 가리키는 목록 글,
 *  글상자 글이 없으면 워드아트 글(주 속성표의 gtextUNICODE):종전엔 글상자만 봐 워드아트 제목이 경고 없이 빠졌다 */
function shapeText(ctx: Ctx, kids: PptRecord[], outline: OutlineText[], found?: { ole?: number }): ShapeText | null {
  let placement: number | undefined
  let textType: number | undefined
  let text: string | undefined
  let styles: ParaStyle[] | undefined
  let styleRec: PptRecord | undefined
  let prop9: PptRecord | undefined
  let fromOutline = false
  let fopt: PptRecord | undefined
  let metas: PptRecord[] = []
  let links: TextLink[] | undefined
  const newCollector = () => (ctx.hyperlinks?.size ? linkCollector(ctx) : undefined)
  let collect = newCollector()
  for (const rec of kids) {
    if (rec.type === OFFICE_ART_FSP && rec.end - rec.start >= 8) {
      if (ctx.stream.readUInt32LE(rec.start + 4) & 0x8) { // fDeleted: 앞서 읽은 OLE 개체 번호도 버린다
        if (found) found.ole = undefined
        return null
      }
    } else if (rec.type === OFFICE_ART_FOPT) {
      fopt ??= rec
    } else if (rec.type === OFFICE_ART_CLIENT_DATA) {
      const kids = children(ctx.stream, rec, ctx.budget)
      const ph = kids.find(r => r.type === RT_PLACEHOLDER_ATOM)
      if (ph && ph.end - ph.start >= 5) placement = ctx.stream[ph.start + 4]
      // PowerPoint 2007 이후판은 날짜·쪽 번호·바닥글 개체 틀을 PlaceholderAtom 대신 이 표지로 적는다
      const hf = kids.find(r => r.type === RT_ROUND_TRIP_HF_PLACEHOLDER12_ATOM)
      if (placement === undefined && hf && hf.end > hf.start) placement = ctx.stream[hf.start]
      // 글상자의 자동 번호:도형 꼬리표 "___PPT9" 의 StyleTextProp9Atom
      const tags = kids.find(r => r.type === RT_PROG_TAGS)
      const blob = tags ? pp9Blob(ctx, tags) : undefined
      if (blob) prop9 = recordsIn(ctx, blob).find(r => r.type === RT_STYLE_TEXT_PROP9_ATOM)
      // OLE 개체 도형:ExObjRefAtom 이 바깥 개체 번호를 가리킨다(charts 옵션일 때만 본다)
      const ref = found ? kids.find(r => r.type === RT_EXTERNAL_OBJECT_REF_ATOM) : undefined
      if (found && ref && ref.end - ref.start >= 4) found.ole = ctx.stream.readUInt32LE(ref.start)
    } else if (rec.type === OFFICE_ART_CLIENT_TEXTBOX) {
      for (const t of children(ctx.stream, rec, ctx.budget)) {
        if (t.type === RT_OUTLINE_TEXT_REF_ATOM && t.end - t.start >= 4) {
          const ref = outline[ctx.stream.readInt32LE(t.start)]
          // 도형 여럿이 같은 목록 글을 가리켜도 낼 때마다 센다:큰 글 하나를 도형 수만큼 내는 파일을 글자 상한이 막는다
          if (ref) { spendText(ctx.text, ref.text.length); textType = ref.textType; text = ref.text; styles = ref.styles; links = ref.links; fromOutline = true }
        } else if (t.type === RT_TEXT_HEADER_ATOM && t.end - t.start >= 4) {
          textType = ctx.stream.readUInt32LE(t.start)
        } else if (t.type === RT_TEXT_CHARS_ATOM || t.type === RT_TEXT_BYTES_ATOM) {
          text = atomText(ctx, t)
          // 글 범위는 바로 앞 글 atom 의 글자를 센다: 새 글이 오면 앞 글의 링크는 버린다(양식·메타 글자와 같다)
          styleRec = undefined
          metas = []
          collect = newCollector()
        } else if (t.type === RT_STYLE_TEXT_PROP_ATOM && text !== undefined && !fromOutline) {
          styleRec = t
        } else if (META_ATOMS.has(t.type) && text !== undefined && !fromOutline) {
          metas.push(t)
        } else if ((t.type === RT_INTERACTIVE_INFO || t.type === RT_TEXT_INTERACTIVE_INFO_ATOM) && collect && text !== undefined && !fromOutline) {
          collect.take(t)
        }
      }
    }
  }
  if (placement !== undefined && SKIP_PLACEHOLDERS.has(placement)) {
    if (found) found.ole = undefined
    return null
  }
  // 쓸 때만 풀고, 공백뿐이어도 센다: 도형마다 먼저 풀면 글상자 글 뒤에 둔 큰 워드아트 글이 본문 글자 예산 밖에서 장마다 풀렸다
  const wordArt = fopt && !text?.trim() ? shapeTextProp(ctx.stream, fopt, PROP_GTEXT) : undefined
  if (wordArt) spendText(ctx.text, wordArt.length)
  if (wordArt?.trim()) {
    // 워드아트에는 글머리가 없다: 마스터 양식에서 물려받지 않게 문단마다 꺼 둔다
    text = wordArt.replace(/\r?\n/g, "\r")
    return { textType: -1, placement, text, styles: text.split("\r").map(() => ({ lvl: 0, bullet: false })) }
  }
  if (text === undefined) return null
  if (styleRec && !fromOutline) styles = paraStyles(ctx, styleRec, text, prop9)
  text = markMetas(ctx, text, metas)
  if (!fromOutline && collect?.links.length) links = collect.links
  return { textType: textType ?? -1, placement, text, ...(styles ? { styles } : {}), ...(links ? { links } : {}) }
}

// ─── 메모 ([MS-PPT] 2.5.19~2.5.29) ─────────────────────

/** 슬라이드 메모(댓글):슬라이드 꼬리표 "___PPT10" 의 Comment10Container 마다 하나, 적힌 차례대로.
 *  붙은 글은 PPTX 옛 메모(p:cm)처럼 슬라이드 제목. 시각(DateTimeStruct = SYSTEMTIME)은 초까지, 글이 없는 메모는 뺀다 */
function slideComments(ctx: Ctx, slideKids: PptRecord[], title: string): MemoNote[] {
  const tags = slideKids.find(r => r.type === RT_PROG_TAGS)
  const blob = tags ? progBlob(ctx, tags, "___PPT10") : undefined
  if (!blob || ctx.memoRead > MAX_MEMO_CHARS) return []
  const out: MemoNote[] = []
  for (const rec of recordsIn(ctx, blob)) {
    if (rec.type !== RT_COMMENT10) continue
    let author: string | undefined, text = "", createdAt: string | undefined
    for (const k of children(ctx.stream, rec, ctx.budget)) {
      if (k.type === RT_CSTRING && k.instance <= 1) {
        // 푼 메모 글(작성자 포함)은 문서 하나에 메모 글 상한까지: 겹친 슬라이드 레코드가 큰 메모 꼬리표 하나를 함께 가리키면 장마다 다시 풀었다
        // (공백뿐인 100만 자 메모를 2,000장이 가리키는 2MB 파일이 2.8초). 실은 메모 예산이 글을 세지만, 버리는 공백 메모는 세지 않는다
        ctx.memoRead += (k.end - k.start) >>> 1
        if (ctx.memoRead > MAX_MEMO_CHARS) {
          ctx.warnings.push({ code: "PARTIAL_PARSE", message: `PPT 메모 글이 문서 상한(${MAX_MEMO_CHARS.toLocaleString("en-US")}자)을 넘어 뒤 메모는 읽지 않았습니다` })
          return out
        }
        const s =ctx.stream.toString("utf16le", k.start, k.start + ((k.end - k.start) & ~1)).replace(/\0[\s\S]*$/, "")
        if (k.instance === 0) author = s.trim() || undefined
        else text = s.replace(/\r\n?/g, "\n").trim()
      } else if (k.type === RT_COMMENT10_ATOM && k.end - k.start >= 20) {
        const [y, mo, , d, h, mi, se] = [0, 2, 4, 6, 8, 10, 12].map(o => ctx.stream.readUInt16LE(k.start + 4 + o))
        const p2 = (n: number) => String(n).padStart(2, "0")
        if (y >= 1601 && y <= 9999 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h < 24 && mi < 60 && se < 60) createdAt = `${y}-${p2(mo)}-${p2(d)}T${p2(h)}:${p2(mi)}:${p2(se)}`
      }
    }
    if (text) out.push({ text, anchor: title, paragraph: title, offset: 0, ...(author ? { author } : {}), ...(createdAt ? { createdAt } : {}) })
  }
  return out
}

/** 슬라이드 제목(제목·가운데 제목 개체 틀)의 평문:문단은 공백으로 잇는다(PPTX 메모의 제목과 같은 꼴) */
function slideTitle(shapes: Drawn[], slideNumber: string): string {
  for (const s of shapes) {
    if ("pib" in s || "cells" in s || "blocks" in s || (s.textType !== TX_TITLE && s.textType !== TX_CENTER_TITLE)) continue
    // 쪽 번호·날짜 자리 표시 글자(markMetas)는 제목 블록처럼 슬라이드 번호·빈 글로: 그대로 두면 유니코드 비문자가 붙은 글에 남았다
    return s.text.split(META_BLANK).join("").split(META_SLIDE_NUMBER).join(slideNumber).split("\r").map(l => l.replace(/\u0000/g, "").replace(/[\u0001-\u001f]/g, " ").trim()).filter(Boolean).join(" ")
  }
  return ""
}

// ─── 마스터 ────────────────────────────────────────────

/** 마스터 목록(instance 1): MasterPersistAtom 의 masterId → persist 번호 ([MS-PPT] 2.4.14.1·2.4.14.2) */
function masterList(ctx: Ctx, list: PptRecord): Map<number, number> {
  const out = new Map<number, number>()
  for (const rec of children(ctx.stream, list, ctx.budget)) {
    if (rec.type === RT_SLIDE_PERSIST_ATOM && rec.end - rec.start >= 16) out.set(ctx.stream.readUInt32LE(rec.start + 12), ctx.stream.readUInt32LE(rec.start))
  }
  return out
}

/** SlideAtom.masterIdRef ([MS-PPT] 2.5.10):0 은 없음 */
function slideMasterId(ctx: Ctx, kids: PptRecord[]): number | undefined {
  const atom = kids.find(r => r.type === RT_SLIDE_ATOM)
  return atom && atom.end - atom.start >= 16 ? ctx.stream.readUInt32LE(atom.start + 12) || undefined : undefined
}

/** 슬라이드의 주 마스터 글 양식. 제목 마스터(SlideContainer)는 글 양식이 없어 그 SlideAtom 이 가리키는 주 마스터로 한 번 더 간다 */
function masterStyles(ctx: Ctx, masterId: number | undefined, masters: Map<number, number>, persist: Map<number, number>, cache: Map<number, TextStyles | undefined>): TextStyles | undefined {
  if (masterId === undefined) return undefined
  if (cache.has(masterId)) return cache.get(masterId)
  let found: TextStyles | undefined
  let id: number | undefined = masterId
  for (let hop = 0; hop < 2 && id !== undefined; hop++) {
    const persistId = masters.get(id)
    if (persistId === undefined) break
    const main = persistRecord(ctx, persist, persistId, RT_MAIN_MASTER)
    if (main) { found = textStyles(ctx, main); break }
    const title = persistRecord(ctx, persist, persistId, RT_SLIDE)
    id = title ? slideMasterId(ctx, children(ctx.stream, title, ctx.budget)) : undefined
  }
  cache.set(masterId, found)
  return found
}

// ─── 노트 ──────────────────────────────────────────────

/** 노트 목록(instance 2) → 슬라이드 번호(slideId) → 노트 본문 개체 틀 글 */
function notesBySlide(ctx: Ctx, list: PptRecord | undefined, persist: Map<number, number>): Map<number, ShapeText[]> {
  const out = new Map<number, ShapeText[]>()
  if (!list) return out
  const seen = new Set<number>()
  for (const rec of children(ctx.stream, list, ctx.budget)) {
    if (rec.type !== RT_SLIDE_PERSIST_ATOM || rec.end - rec.start < 4) continue
    const id = ctx.stream.readUInt32LE(rec.start)
    const offset = persist.get(id)
    // 노트 여럿이 같은 레코드를 가리키면 한 번만 (PPTX readNotes 와 같은 까닭)
    if (offset === undefined || seen.has(offset)) continue
    seen.add(offset)
    const notes = persistRecord(ctx, persist, id, RT_NOTES)
    if (!notes) continue
    const kids = children(ctx.stream, notes, ctx.budget)
    const atom = kids.find(r => r.type === RT_NOTES_ATOM)
    const drawing = kids.find(r => r.type === RT_DRAWING)
    if (!atom || atom.end - atom.start < 4 || !drawing) continue
    const slideId = ctx.stream.readUInt32LE(atom.start)
    if (!slideId || out.has(slideId)) continue
    const texts: ShapeText[] = []
    for (const s of drawingTexts(ctx, drawing, [], 0)) {
      if ("pib" in s || "cells" in s || "blocks" in s) continue
      if (s.textType === TX_NOTES || s.placement === PT_NOTES_BODY || s.placement === PT_MASTER_NOTES_BODY) texts.push(s)
    }
    if (texts.some(s => s.text.trim())) out.set(slideId, texts)
  }
  return out
}

// ─── 진입점 ────────────────────────────────────────────

export async function parsePptDocument(buffer: ArrayBuffer, options?: ParseOptions): Promise<InternalParseResult> {
  let cfb: ReturnType<typeof parseLenientCfb>
  try {
    cfb = parseLenientCfb(Buffer.from(buffer))
  } catch (err) {
    throw new KordocError(`PPT 컨테이너(OLE2)를 복구할 수 없습니다: ${err instanceof Error ? err.message : String(err)}`)
  }
  // 스트림은 파일 크기까지 받는다:기본 상한(100MB)만 쓰면 사진이 많은 .ppt 는 Pictures 하나 때문에 글까지 실패했다(images: false 여도).
  // 디렉터리에 적힌 크기가 그보다도 크면(손상) 없는 스트림으로 친다
  const streamOf = (name: string): Buffer | null => {
    try { return cfb.findStream(name, buffer.byteLength) } catch { return null }
  }
  const stream = streamOf("PowerPoint Document")
  if (!stream) throw new KordocError("PPT 본문 스트림(PowerPoint Document)이 없어 복구할 수 없습니다")

  const warnings: ParseWarning[] = []
  const ctx: Ctx = { stream, budget: recordBudget(), text: textBudget("PPT"), warnings, imageAlt: options?.imageAlt === true, symbolFonts: new Set(), fontNames: new Map(), memoRead: 0 }

  // 1~2. 편집 사슬 → persist 표. Current User 가 없거나 틀리면 스트림의 마지막 편집으로
  let start = currentEditOffset(streamOf("Current User"))
  if (start === undefined || !readEdit(stream, start)) {
    const found = lastUserEdit(ctx)
    if (found !== undefined && found !== start) warnings.push({ code: "PARTIAL_PARSE", message: "PPT Current User 스트림이 가리키는 편집 기록이 없어 본문 스트림의 마지막 편집 기록으로 읽었습니다" })
    start = found
  }
  if (start === undefined) throw new KordocError("PPT 편집 기록(UserEditAtom)을 찾지 못해 복구할 수 없습니다")
  const { persist, newest } = persistDirectory(ctx, start)
  if (newest.encryptSessionPersistIdRef && persistRecord(ctx, persist, newest.encryptSessionPersistIdRef, RT_CRYPT_SESSION10_CONTAINER)) {
    throw new KordocError("PPT 파일이 암호화되어 있어 파싱할 수 없습니다")
  }

  // 3. 문서 → 슬라이드·노트 목록
  const doc = persistRecord(ctx, persist, newest.docPersistIdRef, RT_DOCUMENT)
  if (!doc) throw new KordocError("PPT 문서 레코드(DocumentContainer)를 찾지 못해 복구할 수 없습니다")
  const docKids = children(stream, doc, ctx.budget)
  // charts 옵션: 엑셀 개체(OLE)를 시트 표로. 원본 표 구조 모드(layoutTables "keep")는 내지 않는다(HWP 엑셀 개체와 같다)
  const olePersist = options?.charts && options.layoutTables !== "keep" ? new Map<number, number>() : undefined
  ctx.hyperlinks = hyperlinks(ctx, docKids, olePersist)
  const lists = docKids.filter(r => r.type === RT_SLIDE_LIST_WITH_TEXT)
  const environment = docKids.find(r => r.type === RT_ENVIRONMENT)
  if (environment) {
    ctx.fontNames = fontNames(ctx, environment)
    for (const [index, name] of ctx.fontNames) if (isSymbolFont(name)) ctx.symbolFonts.add(index)
  }
  const slideListRec = lists.find(r => r.instance === 0)
  const slides = slideListRec ? slideList(ctx, slideListRec, outlineProps9(ctx, doc)) : []
  if (slides.length > MAX_SLIDES) throw new KordocError(`PPT 슬라이드 수 초과: ${slides.length} (최대 ${MAX_SLIDES})`)
  const notes = notesBySlide(ctx, lists.find(r => r.instance === 2), persist)
  const masterListRec = lists.find(r => r.instance === 1)
  const masters = masterListRec ? masterList(ctx, masterListRec) : new Map<number, number>()
  const docStyles = environment ? textStyles(ctx, environment) : undefined
  const masterCache = new Map<number, TextStyles | undefined>()
  // 그림: QR(qrCodes)은 images:false 여도 그림을 읽는다(바이트는 parse() 가 뗀다, PPTX 와 같음)
  const pictures = pictureStore(stream, doc, streamOf("Pictures"), ctx.budget, options?.images !== false || options?.qrCodes === true)

  // 첫 슬라이드 번호(DocumentAtom.firstSlideNumber): 글 속 쪽 번호 자리에만 쓴다(pageNumber 는 늘 1부터)
  const docAtom = children(stream, doc, ctx.budget).find(r => r.type === RT_DOCUMENT_ATOM)
  const firstNumber = docAtom && docAtom.end - docAtom.start >= 34 ? stream.readUInt16LE(docAtom.start + 32) : 1

  // 4~5. 슬라이드마다 도형 글 + 노트
  const blocks: IRBlock[] = []
  // 문서 표 칸 예산(PPTX 와 같은 newTableCellBudget):격자가 칸 수보다 터무니없이 크면 칸 글을 문단으로
  const tableBudget = newTableCellBudget()
  // 엑셀 개체 시트 표도 같은 표 칸 예산과 문서 하나의 시트 글자 예산을 쓴다(HWP 엑셀 개체와 같다)
  if (olePersist?.size) ctx.ole = oleObjects(olePersist, persist, tableBudget)
  const memos: MemoNote[] = []
  const memoBudgetLeft = memoBudget()
  const pageFilter = options?.pages ? parsePageRange(options.pages, slides.length) : null
  const readSlides = new Map<number, number>()
  // 읽는 순서: 기본은 그리는 순서, pptxOrder "position" 이면 화면 위치(PPTX 와 같은 자르기·문서 하나의 예산).
  // 원본 표 구조 모드(layoutTables "keep")는 그리는 순서 그대로(PPTX 와 같다)
  const order = options?.pptxOrder === "position" && options?.layoutTables !== "keep" ? { left: ORDER_BUDGET } : undefined
  for (let i = 0; i < slides.length; i++) {
    const page = i + 1
    if (pageFilter && !pageFilter.has(page)) continue
    const entry = slides[i]
    const slideNumber = String(firstNumber + i)
    const offset = persist.get(entry.persistId)
    const firstPage = offset === undefined ? undefined : readSlides.get(offset)
    if (firstPage !== undefined) {
      warnings.push({ page, code: "PARTIAL_PARSE", message: `PPT ${page}쪽은 ${firstPage}쪽과 같은 슬라이드 레코드라 다시 읽지 않았습니다` })
      continue
    }
    if (offset !== undefined) readSlides.set(offset, page)
    const slide = persistRecord(ctx, persist, entry.persistId, RT_SLIDE)
    const kids = slide ? children(stream, slide, ctx.budget) : []
    // 숨긴 슬라이드:SlideShowSlideInfoAtom 의 fHidden(플래그 u16 의 셋째 비트, 데이터 10바이트째)
    const show = kids.find(r => r.type === RT_SLIDE_SHOW_SLIDE_INFO_ATOM)
    if (show && show.end - show.start >= 12 && stream.readUInt16LE(show.start + 10) & 0x4) {
      warnings.push({ page, code: "HIDDEN_TEXT_FILTERED", message: `PPT 숨긴 슬라이드 ${page}쪽을 건너뜁니다` })
      continue
    }
    const drawing = kids.find(r => r.type === RT_DRAWING)
    let shapes: Drawn[]
    if (drawing) shapes = drawingTexts(ctx, drawing, entry.outline, page, order)
    else {
      // 슬라이드 레코드나 그림을 못 읽으면 슬라이드 목록의 개체 틀 글만이라도
      shapes = entry.outline.map(o => ({ textType: o.textType, placement: undefined, text: o.text, ...(o.styles ? { styles: o.styles } : {}), ...(o.links ? { links: o.links } : {}) }))
      warnings.push({ page, code: "PARTIAL_PARSE", message: `PPT ${page}쪽 슬라이드 그림을 읽지 못해 ${entry.outline.some(o => o.text.trim()) ? "개체 틀 글만 냈습니다" : "글을 내지 못했습니다"}` })
    }
    const inherited: InheritedStyles = { master: masterStyles(ctx, slideMasterId(ctx, kids), masters, persist, masterCache), doc: docStyles }
    const first = blocks.length
    for (const s of shapes) {
      if ("pib" in s) {
        const image = pictureBlock(pictures, s.pib, page, warnings, s.description)
        if (image) blocks.push(image)
      } else if ("cells" in s) blocks.push(...tableBlocks(s.cells, page, slideNumber, options?.keepTrailingEmptyCols, tableBudget))
      else if ("blocks" in s) for (const b of s.blocks) blocks.push(b)
      else pushShape(s, page, blocks, inherited, slideNumber)
    }
    // 노트의 글머리·번호는 문단이 정한 것만(PPTX 와 같다):마스터 양식은 보지 않는다
    const body = (notes.get(entry.slideId) ?? []).flatMap(s => paragraphs(s.text, s.styles, slideNumber))
    for (const p of body) if (p.autoNum && p.bullet === "unordered") p.bullet = "ordered"
    const text = notesBody(body)
    if (text) blocks.push({ type: "paragraph", text, quote: true, preserveWhitespace: true, pageNumber: page })
    // 슬라이드 메모: 본문에 섞지 않고 결과 memos 로(PPTX 와 같다). 블록 순번은 이 슬라이드 블록 안에서, 못 찾으면 슬라이드 첫 블록
    const found = slideComments(ctx, kids, slideTitle(shapes, slideNumber))
    if (found.length) {
      for (const m of locateMemoBlocks(blocks.slice(first), found, warnings, memoBudgetLeft)) {
        if (m.blockIndex !== undefined) m.blockIndex += first
        else if (blocks.length > first) m.blockIndex = first
        memos.push(m)
      }
    }
  }
  if (ctx.budget.exhausted) warnings.push({ code: "PARTIAL_PARSE", message: `PPT 레코드 수 상한에 걸려 뒤쪽 글을 읽지 않았습니다` })
  const budgetWarning = tableBudgetWarning(tableBudget)
  if (budgetWarning) warnings.push(budgetWarning)

  // 메타데이터:OLE2 SummaryInformation (HWP5 와 같은 속성 집합). 슬라이드는 실제 표시 쪽이라 pageMode "layout"
  const metadata: DocumentMetadata = { pageCount: slides.length, pageMode: "layout" }
  const summary = streamOf("\x05SummaryInformation")
  if (summary) summaryInfoMetadata(summary, metadata)

  const outline = blocks
    .filter(b => b.type === "heading")
    .map(b => ({ level: b.level ?? 2, text: b.text ?? "", pageNumber: b.pageNumber }))

  return {
    markdown: blocksToMarkdown(blocks, { tableFormat: options?.tableFormat }),
    blocks,
    metadata,
    outline: outline.length > 0 ? outline : undefined,
    warnings: warnings.length > 0 ? warnings : undefined,
    images: pictures.images.length > 0 ? pictures.images : undefined,
    ...(memos.length ? { memos } : {}),
  }
}
