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
 * 그림: 그림 도형의 pib → 문서 BStore → Pictures 스트림의 BLIP 을 그리는 차례 그대로 image 블록으로, 설명(imageAlt)은 속성표 wzDescription(pictures.ts).
 * 글 링크: 글 뒤 누르면 할 일(주소 열기)·글 범위 짝 → 문서 바깥 개체 목록의 링크 주소, PPTX 와 같은 "[글](주소)"(발표자 노트는 PPTX 처럼 글만).
 * 표: 그룹 도형의 tableProperties fIsTable → 칸 사각형(OfficeArtChildAnchor) 모서리로 격자, 덮는 칸은 병합(PPTX 와 같은 buildTable).
 * 메모: 슬라이드 꼬리표 "___PPT10" 의 Comment10Container → 결과 memos(붙은 글은 PPTX 옛 메모처럼 슬라이드 제목).
 * 이 단계에서 읽지 않는 것: 마스터의 번호 양식(TextMasterStyle9Atom), 채우기 그림, 차트·OLE 개체.
 *
 * 참조: [MS-PPT] 2.1.2, 2.3.2~2.3.6, 2.4.1, 2.4.14.3~2.4.14.7, 2.5.1, 2.5.6, 2.5.10, 2.5.12, 2.5.19~2.5.29, 2.6.6,
 *       2.7.8 PlaceholderAtom, 2.7.16~2.7.18, 2.9.1, 2.9.16~2.9.17, 2.9.26~2.9.27, 2.9.32, 2.9.60~2.9.62, 2.9.67~2.9.68, 2.13.2, 2.9.14~2.9.15, 2.9.20~2.9.23, 2.9.35~2.9.36, 2.9.41~2.9.45, 2.9.76~2.9.78, 2.13.24 · [MS-ODRAW] 2.2.13·2.2.14·2.2.16·2.2.40
 */

import type { CellContext, IRBlock, DocumentMetadata, MemoNote, InternalParseResult, ParseOptions, ParseWarning } from "../types.js"
import { KordocError, escapeLinkLabel, sanitizeHref } from "../utils.js"
import { parsePageRange } from "../page-range.js"
import { blocksToMarkdown, buildTable, escapeLiteralDollar, newTableCellBudget, refusedTableParagraphs, sanitizePua, tableBudgetWarning, type TableCellBudget } from "../table/builder.js"
import { escapeLiteralTags } from "../script-tags.js"
import { parseLenientCfb } from "../hwp5/cfb-lenient.js"
import { summaryInfoMetadata } from "../hwp5/parser.js"
import { notesBody, pushParagraphs, type Para } from "../pptx/parser.js"
import { spendText, textBudget, type TextBudget } from "../text-budget.js"
import { locateMemoBlocks, memoBudget } from "../memo-notes.js"
import { OFFICE_ART_FOPT, OFFICE_ART_TERTIARY_FOPT, pictureBlock, pictureStore, shapeDescription, shapePib } from "./pictures.js"
import {
  readRecord, children, childOf, dataOf, recordBudget, MAX_DEPTH,
  RT_STYLE_TEXT_PROP9_ATOM, RT_OUTLINE_TEXT_PROPS9, RT_OUTLINE_TEXT_PROPS_HEADER9_ATOM, RT_CSTRING, RT_LIST, RT_PROG_TAGS, RT_PROG_BINARY_TAG, RT_BINARY_TAG_DATA_BLOB,
  RT_DOCUMENT, RT_SLIDE, RT_NOTES, RT_SLIDE_ATOM, RT_ENVIRONMENT, RT_MAIN_MASTER, RT_STYLE_TEXT_PROP_ATOM, RT_TEXT_MASTER_STYLE_ATOM, RT_NOTES_ATOM, RT_SLIDE_PERSIST_ATOM, RT_SLIDE_SHOW_SLIDE_INFO_ATOM, RT_DRAWING,
  RT_PLACEHOLDER_ATOM, RT_OUTLINE_TEXT_REF_ATOM, RT_TEXT_HEADER_ATOM, RT_TEXT_CHARS_ATOM, RT_TEXT_BYTES_ATOM,
  RT_EXTERNAL_OBJECT_LIST, RT_EXTERNAL_HYPERLINK, RT_EXTERNAL_HYPERLINK_ATOM, RT_TEXT_INTERACTIVE_INFO_ATOM, RT_INTERACTIVE_INFO, RT_INTERACTIVE_INFO_ATOM,
  RT_SLIDE_LIST_WITH_TEXT, RT_USER_EDIT_ATOM, RT_CURRENT_USER_ATOM, RT_PERSIST_DIRECTORY_ATOM, RT_CRYPT_SESSION10_CONTAINER, RT_COMMENT10, RT_COMMENT10_ATOM,
  OFFICE_ART_DG_CONTAINER, OFFICE_ART_SPGR_CONTAINER, OFFICE_ART_SP_CONTAINER, OFFICE_ART_FSP,
  OFFICE_ART_CLIENT_TEXTBOX, OFFICE_ART_CLIENT_DATA, OFFICE_ART_CHILD_ANCHOR,
  type PptRecord, type RecordBudget,
} from "./record.js"

/** 슬라이드 수 상한:PPTX 와 같은 값 */
const MAX_SLIDES = 2000
/** 편집 사슬(UserEditAtom) 길이 상한:오프셋이 줄어야만 이어지니 끝나긴 하지만, 사슬마다 persist 표를 읽는다 */
const MAX_EDITS = 10_000
/** persist 표 항목 수 상한(문서 하나, 모든 편집 합):슬라이드·노트·마스터·개체마다 하나라 보통 문서는 수백 개 */
const MAX_PERSIST_ENTRIES = 1_000_000

/** CurrentUserAtom.headerToken:암호화 문서 ([MS-PPT] 2.3.2) */
const ENCRYPTED_TOKEN = 0xf3d1c4df

// TextTypeEnum ([MS-PPT] 2.13.33)
const TX_TITLE = 0, TX_BODY = 1, TX_NOTES = 2, TX_OTHER = 4, TX_CENTER_BODY = 5, TX_CENTER_TITLE = 6, TX_HALF_BODY = 7, TX_QUARTER_BODY = 8

// PlaceholderEnum ([MS-PPT] 2.13.21):내용이 아닌 개체 틀: 노트의 슬라이드 그림, 날짜·쪽 번호·바닥글·머리글
const PT_MASTER_NOTES_BODY = 0x06, PT_NOTES_BODY = 0x0c
const SKIP_PLACEHOLDERS = new Set([0x05, 0x07, 0x08, 0x09, 0x0a, 0x0b])

/** 슬라이드 목록의 글 하나 (TextHeaderAtom + 글 atom + StyleTextPropAtom) */
interface OutlineText { textType: number; text: string; styles?: ParaStyle[]; links?: TextLink[]; collect?: ReturnType<typeof linkCollector> }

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
type Drawn = ShapeText | { pib: number; description?: string } | { cells: TableCell[] }

/** 표 칸 하나:그룹 좌표의 칸 사각형(OfficeArtChildAnchor)과 글 */
interface TableCell { left: number; top: number; right: number; bottom: number; text: ShapeText | null }

/** 선 도형(msosptLine):표 그룹 안의 칸 테두리 */
const MSOSPT_LINE = 20

/** 문단 하나의 수준(IndentLevel 0~4)·글머리·자동 번호. bullet 이 undefined 면 물려받는다 */
interface ParaStyle { lvl: number; bullet?: boolean; autoNum?: AutoNumber }

/** 자동 번호: 체계 이름(PPTX a:buAutoNum@type 과 같은 이름, autoNumLabel 이 읽는다)·시작 번호 */
interface AutoNumber { scheme: string; startAt: number }

/** TextAutoNumberSchemeEnum ([MS-PPT] 2.13.2) 값 순서대로의 체계 이름: ECMA-376 ST_TextAutonumberScheme 의 같은 체계 */
const AUTO_NUMBER_SCHEMES = [
  "alphaLcPeriod", "alphaUcPeriod", "arabicParenR", "arabicPeriod", "romanLcParenBoth", "romanLcParenR", "romanLcPeriod", "romanUcPeriod",
  "alphaLcParenBoth", "alphaLcParenR", "alphaUcParenBoth", "alphaUcParenR", "arabicParenBoth", "arabicPlain", "romanUcParenBoth", "romanUcParenR",
  "ea1ChsPlain", "ea1ChsPeriod", "circleNumDbPlain", "circleNumWdWhitePlain", "circleNumWdBlackPlain", "ea1ChtPlain", "ea1ChtPeriod",
  "arabic1Minus", "arabic2Minus", "hebrew2Minus", "ea1JpnKorPlain", "ea1JpnKorPeriod", "arabicDbPlain", "arabicDbPeriod",
  "thaiAlphaPeriod", "thaiAlphaParenR", "thaiAlphaParenBoth", "thaiNumPeriod", "thaiNumParenR", "thaiNumParenBoth",
  "hindiAlphaPeriod", "hindiNumPeriod", "ea1JpnChsDbPeriod", "hindiNumParenR", "hindiAlpha1Period",
]

/** 글 양식(TextMasterStyleAtom 묶음): 글 종류(TextTypeEnum) → 수준별 글머리 켜짐(undefined = 정하지 않음) */
type TextStyles = Map<number, Array<boolean | undefined>>

/** 슬라이드 글이 물려받는 양식: 주 마스터 → 문서 기본 */
interface InheritedStyles { master?: TextStyles; doc?: TextStyles }

interface Ctx {
  stream: Buffer
  budget: RecordBudget
  text: TextBudget
  warnings: ParseWarning[]
  /** 그림 설명을 읽을지(ParseOptions.imageAlt) */
  imageAlt?: boolean
  /** 문서의 바깥 링크:ExHyperlinkAtom 의 번호 → 살균한 주소 */
  hyperlinks?: Map<number, string>
}

// ─── 글 ────────────────────────────────────────────────

/** TextCharsAtom(UTF-16LE)·TextBytesAtom(바이트 = UTF-16 아래 바이트). NUL 은 문단에서 지운다:StyleTextPropAtom 의 글자 수는 NUL 까지 센다 */
function atomText(ctx: Ctx, rec: PptRecord): string {
  const data = dataOf(ctx.stream, rec)
  spendText(ctx.text, rec.type === RT_TEXT_CHARS_ATOM ? data.length >>> 1 : data.length)
  return rec.type === RT_TEXT_CHARS_ATOM ? data.subarray(0, data.length & ~1).toString("utf16le") : data.toString("latin1")
}

/** 글 조각 하나:NUL 은 지우고 제어 문자는 공백, IR 규약대로 리터럴 $ 는 \$, 태그 꼴은 \<sub> */
const cleanPiece = (s: string) => escapeLiteralTags(escapeLiteralDollar(sanitizePua(s.replace(/\u0000/g, "").replace(/[\u0001-\u0008\u000b-\u001f]/g, " "))))

/** 문단 하나(글 안 start 부터):링크 범위에 든 조각은 "[글](주소)". 같은 주소가 이어진 조각은 한 링크(PPTX 와 같은 꼴) */
function lineText(line: string, start: number, links?: TextLink[]): string {
  const inLine = links?.filter(l => l.begin < start + line.length && l.end > start)
  if (!inLine?.length) return cleanPiece(line)
  const hrefs: Array<string | undefined> = new Array(line.length)
  for (const l of inLine) for (let i = Math.max(l.begin, start); i < Math.min(l.end, start + line.length); i++) hrefs[i - start] = l.href
  let out = ""
  for (let i = 0; i < line.length;) {
    let j = i + 1
    while (j < line.length && hrefs[j] === hrefs[i]) j++
    const piece = cleanPiece(line.slice(i, j))
    // 라벨의 [·] 는 문자 참조로(escapeLinkLabel). 빈 라벨은 링크로 만들지 않는다
    out += hrefs[i] && piece.trim() ? `[${escapeLinkLabel(piece)}](${hrefs[i]})` : piece
    i = j
  }
  return out
}

/** 글 → 문단. 문단 나눔은 CR(0x0D), 줄바꿈 VT(0x0B)는 PPTX a:br 처럼 공백.
 *  styles 는 CR 로 나눈 문단마다(빈 문단 포함) 수준·글머리: 문단이 정하지 않은 글머리는 bullet undefined 로 둔다 */
function paragraphs(text: string, styles?: ParaStyle[], links?: TextLink[]): Para[] {
  const out: Para[] = []
  let start = 0
  text.split("\r").forEach((line, i) => {
    const clean = lineText(line, start, links).replace(/\s+/g, " ").trim()
    start += line.length + 1
    if (!clean) return
    const style = styles?.[i]
    const bullet: Para["bullet"] = style?.bullet === undefined ? undefined : style.bullet ? "unordered" : "none"
    out.push({ text: clean, lvl: style?.lvl ?? 0, bullet, ...(style?.autoNum ? { autoNum: style.autoNum } : {}) })
  })
  return out
}

// ─── 링크 ([MS-PPT] 2.6.7·2.6.10, 2.9.57, 2.10.16~2.10.19) ─────

/** II_HyperlinkAction:주소를 연다. 슬라이드로 건너뛰기(II_JumpAction) 등은 바깥 주소가 아니라 링크로 내지 않는다(PPTX 와 같음) */
const II_HYPERLINK_ACTION = 0x04

/** 문서의 바깥 개체 목록(ExObjListContainer)에서 링크(ExHyperlinkContainer):번호 → 대상 주소(TargetAtom, instance 1).
 *  sanitizeHref 를 통과한 주소만(PPTX 의 바깥 관계와 같은 살균) */
function hyperlinks(ctx: Ctx, docKids: PptRecord[]): Map<number, string> {
  const out = new Map<number, string>()
  const list = docKids.find(r => r.type === RT_EXTERNAL_OBJECT_LIST)
  if (!list) return out
  for (const rec of children(ctx.stream, list, ctx.budget)) {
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

// ─── 글머리 ([MS-PPT] 2.9.14~2.9.23, 2.9.35~2.9.36, 2.9.44~2.9.45) ─────

/** TextPFException:mask 비트가 있는 필드만 정해진 순서로 온다. 글머리 켜짐(masks.hasBullet 이 있을 때만)과 다음 오프셋, 넘치면 null */
function readPf(b: Buffer, at: number, end: number): { at: number; bullet?: boolean } | null {
  if (at + 4 > end) return null
  const m = b.readUInt32LE(at)
  at += 4
  let bullet: boolean | undefined
  // bulletFlags:hasBullet·bulletHasFont·bulletHasColor·bulletHasSize 중 하나라도 있으면 온다. fHasBullet 은 masks.hasBullet 일 때만 믿는다
  if (m & 0xf) {
    if (at + 2 > end) return null
    if (m & 0x1) bullet = (b.readUInt16LE(at) & 0x1) === 1
    at += 2
  }
  // bulletChar·bulletFontRef·bulletSize·bulletColor(4)·textAlignment·lineSpacing·spaceBefore·spaceAfter·leftMargin·indent·defaultTabSize
  at += (m & 0x80 ? 2 : 0) + (m & 0x10 ? 2 : 0) + (m & 0x40 ? 2 : 0) + (m & 0x20 ? 4 : 0) + (m & 0x800 ? 2 : 0) + (m & 0x1000 ? 2 : 0)
    + (m & 0x2000 ? 2 : 0) + (m & 0x4000 ? 2 : 0) + (m & 0x100 ? 2 : 0) + (m & 0x400 ? 2 : 0) + (m & 0x8000 ? 2 : 0)
  // tabStops:count(u16) + TabStop(4바이트) count 개
  if (m & 0x100000) {
    if (at + 2 > end) return null
    at += 2 + b.readUInt16LE(at) * 4
  }
  // fontAlign·wrapFlags(charWrap·wordWrap·overflow 중 하나)·textDirection
  at += (m & 0x10000 ? 2 : 0) + (m & 0xe0000 ? 2 : 0) + (m & 0x200000 ? 2 : 0)
  return at <= end ? { at, bullet } : null
}

/** TextCFException 을 건너뛴 다음 오프셋:마스터 양식은 수준마다 pf 뒤에 cf 가 붙는다. 넘치면 null */
function skipCf(b: Buffer, at: number, end: number): number | null {
  if (at + 4 > end) return null
  const m = b.readUInt32LE(at)
  // fontStyle(bold·italic·underline·shadow·fehint·kumi·emboss·fHasStyle)·fontRef·oldEAFontRef·ansiFontRef·symbolFontRef·fontSize·color(4)·position
  at += 4 + (m & 0x3cb7 ? 2 : 0) + (m & 0x10000 ? 2 : 0) + (m & 0x200000 ? 2 : 0) + (m & 0x400000 ? 2 : 0) + (m & 0x800000 ? 2 : 0)
    + (m & 0x20000 ? 2 : 0) + (m & 0x40000 ? 4 : 0) + (m & 0x80000 ? 2 : 0)
  return at <= end ? at : null
}

/** StyleTextPropAtom 의 문단 run(rgTextPFRun) → CR 로 나눈 문단마다 수준·글머리. 문단은 첫 글자가 든 run 을 따른다.
 *  text 는 NUL 을 지우기 전 글:run 의 글자 수와 맞춘다. 끝 문단 뒤 보이지 않는 문단 끝 한 글자까지 run 이 덮는다 */
function paraStyles(ctx: Ctx, rec: PptRecord, text: string, prop9?: PptRecord): ParaStyle[] {
  const b = ctx.stream
  const runs: { start: number; end: number; lvl: number; bullet?: boolean }[] = []
  const total = text.length + 1
  let at = rec.start
  let pos = 0
  while (pos < total && at + 6 <= rec.end) {
    const count = b.readUInt32LE(at)
    const pf = readPf(b, at + 6, rec.end)
    if (!pf) break
    runs.push({ start: pos, end: pos + count, lvl: Math.min(b.readUInt16LE(at + 4), 4), bullet: pf.bullet })
    pos += count
    at = pf.at
  }
  // 자동 번호:문단 run 이 글을 다 덮었을 때만 그 뒤 글자 run 을 믿는다
  const numbers = prop9 && pos >= total ? autoNumberRuns(ctx, at, rec.end, total, prop9) : []
  const out: ParaStyle[] = []
  let start = 0
  let r = 0
  let n = 0
  for (const line of text.split("\r")) {
    while (r < runs.length && runs[r].end <= start) r++
    while (n < numbers.length && numbers[n].end <= start) n++
    const run = runs[r] && runs[r].start <= start ? runs[r] : undefined
    const num = numbers[n] && numbers[n].start <= start ? numbers[n].autoNum : undefined
    out.push({
      lvl: run ? run.lvl : 0,
      ...(run && run.bullet !== undefined ? { bullet: run.bullet } : {}),
      ...(num ? { autoNum: num } : {}),
    })
    start += line.length + 1
  }
  return out
}

/** 글자 run(rgTextCFRun)을 fontStyle.pp9rt 가 같은 것끼리 이은 묶음마다 StyleTextProp9 항목을 붙인다 ([MS-PPT] 2.9.67):
 *  항목 i 는 i % 16 이 다음 묶음의 pp9rt 와 같을 때만 그 묶음 것이고, 아니면 건너뛴다. 묶음마다 글자 범위와 자동 번호 */
function autoNumberRuns(ctx: Ctx, at: number, end: number, total: number, prop9: PptRecord): { start: number; end: number; autoNum?: AutoNumber }[] {
  const b = ctx.stream
  const groups: { start: number; end: number; rt: number }[] = []
  let pos = 0
  while (pos < total && at + 8 <= end) {
    const count = b.readUInt32LE(at)
    const m = b.readUInt32LE(at + 4)
    // fontStyle 이 있으면 그 10~13비트가 pp9rt (2.9.16), 없으면 0
    const rt = m & 0x3cb7 && at + 10 <= end ? (b.readUInt16LE(at + 8) >>> 10) & 0xf : 0
    const next = skipCf(b, at + 4, end)
    if (next === null) break
    const last = groups[groups.length - 1]
    if (last && last.rt === rt) last.end = pos + count
    else groups.push({ start: pos, end: pos + count, rt })
    pos += count
    at = next
  }
  const items = styleProp9Items(ctx, prop9)
  const out: { start: number; end: number; autoNum?: AutoNumber }[] = []
  let i = 0
  for (const g of groups) {
    while (i < items.length && i % 16 !== g.rt) i++
    if (i >= items.length) break
    const autoNum = items[i]
    out.push({ start: g.start, end: g.end, ...(autoNum ? { autoNum } : {}) })
    i++
  }
  return out
}

/** StyleTextProp9Atom → 항목마다 자동 번호(fBulletHasAutoNumber 가 1 일 때만, 체계가 없으면 "1." 1부터). 항목은 pf9·cf9·si 가 차례로 온다 */
function styleProp9Items(ctx: Ctx, rec: PptRecord): Array<AutoNumber | undefined> {
  const b = ctx.stream
  const out: Array<AutoNumber | undefined> = []
  let at = rec.start
  while (at + 12 <= rec.end) {
    // pf9 (2.9.26):bulletBlipRef(masks.bulletBlip)·fBulletHasAutoNumber(bulletHasScheme)·bulletAutoNumberScheme(bulletScheme, 체계 u16 + 시작 번호 i16)
    const m = b.readUInt32LE(at)
    let p = at + 4 + (m & 0x800000 ? 2 : 0)
    let has = 0
    if (m & 0x2000000) {
      if (p + 2 > rec.end) break
      has = b.readInt16LE(p)
      p += 2
    }
    let scheme = 3
    let startAt = 1
    if (m & 0x1000000) {
      if (p + 4 > rec.end) break
      scheme = b.readUInt16LE(p)
      startAt = Math.max(1, b.readInt16LE(p + 2))
      p += 4
    }
    // cf9 (2.9.17):masks.pp10ext 면 pp10runid·unused 4바이트
    if (p + 4 > rec.end) break
    p += 4 + (b.readUInt32LE(p) & 0x100000 ? 4 : 0)
    // si (2.9.32):spellInfo·lid·altLid·bidi·(pp10runid·reserved3·grammarError 4바이트)·smartTags(개수 u32 + 4바이트씩)
    if (p + 4 > rec.end) break
    const si = b.readUInt32LE(p)
    p += 4 + (si & 0x1 ? 2 : 0) + (si & 0x2 ? 2 : 0) + (si & 0x4 ? 2 : 0) + (si & 0x40 ? 2 : 0) + (si & 0x20 ? 4 : 0)
    if (si & 0x200) {
      if (p + 4 > rec.end) break
      p += 4 + b.readUInt32LE(p) * 4
    }
    if (p > rec.end) break
    out.push(has === 1 ? { scheme: AUTO_NUMBER_SCHEMES[scheme] ?? "arabicPeriod", startAt } : undefined)
    at = p
  }
  return out
}

/** 꼬리표 그릇(RT_ProgTags)에서 이름이 name("___PPT9"·"___PPT10") 인 꼬리표의 데이터(BinaryTagDataBlob) ([MS-PPT] 2.7.16~2.7.18, 2.5.19~2.5.24) */
function progBlob(ctx: Ctx, progTags: PptRecord, name: string): PptRecord | undefined {
  for (const tag of children(ctx.stream, progTags, ctx.budget)) {
    if (tag.type !== RT_PROG_BINARY_TAG) continue
    const kids = children(ctx.stream, tag, ctx.budget)
    const tagName = kids.find(r => r.type === RT_CSTRING)
    if (!tagName || dataOf(ctx.stream, tagName).toString("utf16le") !== name) continue
    return kids.find(r => r.type === RT_BINARY_TAG_DATA_BLOB)
  }
  return undefined
}
const pp9Blob = (ctx: Ctx, progTags: PptRecord) => progBlob(ctx, progTags, "___PPT9")

/** BinaryTagDataBlob 안에 이어 붙은 레코드들:그릇 표지(recVer 0xF)가 없어도 레코드를 담는다 */
function recordsIn(ctx: Ctx, rec: PptRecord): PptRecord[] {
  return children(ctx.stream, { ...rec, ver: 0x0f }, ctx.budget)
}

/** 문서 꼬리표(DocInfoList → ProgTags → "___PPT9")의 OutlineTextProps9Container → "슬라이드 번호:글 번호" → StyleTextProp9Atom.
 *  글 번호는 OutlineTextPropsHeaderExAtom 의 recInstance:슬라이드 목록에서 그 슬라이드 뒤 몇 번째 TextHeaderAtom 인지 ([MS-PPT] 2.9.60~2.9.62) */
function outlineProps9(ctx: Ctx, doc: PptRecord): Map<string, PptRecord> {
  const out = new Map<string, PptRecord>()
  const list = childOf(ctx.stream, doc, RT_LIST, ctx.budget)
  const tags = list ? childOf(ctx.stream, list, RT_PROG_TAGS, ctx.budget) : undefined
  const blob = tags ? pp9Blob(ctx, tags) : undefined
  if (!blob) return out
  for (const box of recordsIn(ctx, blob)) {
    if (box.type !== RT_OUTLINE_TEXT_PROPS9) continue
    let key: string | undefined
    for (const rec of children(ctx.stream, box, ctx.budget)) {
      if (rec.type === RT_OUTLINE_TEXT_PROPS_HEADER9_ATOM && rec.end - rec.start >= 4) key = `${ctx.stream.readUInt32LE(rec.start)}:${rec.instance}`
      else if (rec.type === RT_STYLE_TEXT_PROP9_ATOM && key !== undefined) {
        if (!out.has(key)) out.set(key, rec)
        key = undefined
      }
    }
  }
  return out
}

/** 그릇 안 TextMasterStyleAtom 들 → 글 종류별 수준 글머리. 수준마다 pf·cf 가 차례로 오고, 글 종류 5 이상은 수준 번호(level)가 앞에 붙는다 */
function textStyles(ctx: Ctx, container: PptRecord): TextStyles {
  const out: TextStyles = new Map()
  const b = ctx.stream
  for (const rec of children(b, container, ctx.budget)) {
    if (rec.type !== RT_TEXT_MASTER_STYLE_ATOM || out.has(rec.instance) || rec.end - rec.start < 2) continue
    const levels: Array<boolean | undefined> = []
    const count = Math.min(b.readUInt16LE(rec.start), 5)
    let at = rec.start + 2
    for (let i = 0; i < count; i++) {
      let lvl = i
      if (rec.instance >= TX_CENTER_BODY) {
        if (at + 2 > rec.end) break
        lvl = b.readUInt16LE(at)
        at += 2
      }
      const pf = readPf(b, at, rec.end)
      const next = pf ? skipCf(b, pf.at, rec.end) : null
      if (!pf || next === null) break
      if (lvl < 5) levels[lvl] = pf.bullet
      at = next
    }
    out.set(rec.instance, levels)
  }
  return out
}

/** 문단이 정하지 않은 글머리:글 종류(반·4분의 1 본문은 본문까지, 글 종류가 없으면 "그 밖")의 수준 양식을 주 마스터 → 문서 기본 순서로.
 *  다 없으면 undefined 라 pushParagraphs 의 종전 기본값(본문 글만 글머리)을 쓴다 */
function inheritedBullet(textType: number, lvl: number, styles: InheritedStyles): boolean | undefined {
  const t = textType < 0 ? TX_OTHER : textType
  const types = t === TX_HALF_BODY || t === TX_QUARTER_BODY ? [t, TX_BODY] : [t]
  for (const src of [styles.master, styles.doc]) {
    for (const type of types) {
      const v = src?.get(type)?.[lvl]
      if (v !== undefined) return v
    }
  }
  return undefined
}

/** 도형 글 → 블록 (PPTX walkShapes 의 p:sp 와 같은 꼴) */
function pushShape(shape: ShapeText, page: number, out: IRBlock[], styles: InheritedStyles): void {
  const t = shape.textType
  if (t === TX_TITLE || t === TX_CENTER_TITLE) {
    const text = paragraphs(shape.text, undefined, shape.links).map(p => p.text).join(" ")
    if (text) out.push({ type: "heading", level: t === TX_CENTER_TITLE ? 1 : 2, text, pageNumber: page })
    return
  }
  const body = t === TX_BODY || t === TX_HALF_BODY || t === TX_QUARTER_BODY
  const paras = paragraphs(shape.text, shape.styles, shape.links)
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

/** CurrentUserAtom → 마지막 편집 오프셋. 스트림이 없거나 머리가 틀리면 undefined (호출측이 스트림을 훑는다) */
function currentEditOffset(user: Buffer | null): number | undefined {
  const rec = user ? readRecord(user, 0) : null
  if (!user || !rec || rec.type !== RT_CURRENT_USER_ATOM || rec.end - rec.start < 12) return undefined
  if (user.readUInt32LE(rec.start + 4) === ENCRYPTED_TOKEN) throw new KordocError("PPT 파일이 암호화되어 있어 파싱할 수 없습니다")
  return user.readUInt32LE(rec.start + 8)
}

/** 맨 윗단 레코드를 차례로 훑어 마지막 UserEditAtom:Current User 스트림이 없거나 가리키는 곳이 틀린 파일 */
function lastUserEdit(ctx: Ctx): number | undefined {
  let found: number | undefined
  let at = 0
  while (at + 8 <= ctx.stream.length && ctx.budget.left > 0) {
    const rec = readRecord(ctx.stream, at)
    if (!rec) break
    ctx.budget.left--
    if (rec.type === RT_USER_EDIT_ATOM) found = rec.offset
    at = rec.end
  }
  return found
}

interface Edit { offsetLastEdit: number; offsetPersistDirectory: number; docPersistIdRef: number; encryptSessionPersistIdRef?: number }

function readEdit(stream: Buffer, offset: number): Edit | null {
  const rec = readRecord(stream, offset)
  if (!rec || rec.type !== RT_USER_EDIT_ATOM || rec.end - rec.start < 0x1c) return null
  const d = rec.start
  return {
    offsetLastEdit: stream.readUInt32LE(d + 8),
    offsetPersistDirectory: stream.readUInt32LE(d + 12),
    docPersistIdRef: stream.readUInt32LE(d + 16),
    ...(rec.end - rec.start >= 0x20 ? { encryptSessionPersistIdRef: stream.readUInt32LE(d + 28) } : {}),
  }
}

/** PersistDirectoryAtom 항목들: persistId(20비트) + cPersist(12비트) + 오프셋 cPersist 개. left 는 문서 하나의 남은 항목 수 */
function readPersistDirectory(stream: Buffer, offset: number, into: [number, number][], left: { n: number }): void {
  const rec = readRecord(stream, offset)
  if (!rec || rec.type !== RT_PERSIST_DIRECTORY_ATOM) return
  let at = rec.start
  while (at + 4 <= rec.end && left.n > 0) {
    const head = stream.readUInt32LE(at)
    const first = head & 0xfffff
    const count = head >>> 20
    at += 4
    for (let i = 0; i < count && at + 4 <= rec.end && left.n > 0; i++, at += 4, left.n--) {
      into.push([first + i, stream.readUInt32LE(at)])
    }
  }
}

/** 편집 사슬을 따라 persist 번호 → 오프셋 표. 오래된 편집부터 넣어 새 편집이 덮는다 ([MS-PPT] 2.1.2 Part 1 8단계) */
function persistDirectory(ctx: Ctx, start: number): { persist: Map<number, number>; newest: Edit } {
  const edits: Edit[] = []
  const dirs: [number, number][][] = []
  // 편집 여럿이 한 persist 표를 가리키면 한 번만 읽는다:큰 표 하나를 편집 수만큼 다시 읽지 않게
  const readDirs = new Set<number>()
  const left = { n: MAX_PERSIST_ENTRIES }
  let offset = start
  while (edits.length < MAX_EDITS) {
    const edit = readEdit(ctx.stream, offset)
    if (!edit) break
    edits.push(edit)
    const entries: [number, number][] = []
    if (!readDirs.has(edit.offsetPersistDirectory)) {
      readDirs.add(edit.offsetPersistDirectory)
      readPersistDirectory(ctx.stream, edit.offsetPersistDirectory, entries, left)
    }
    dirs.push(entries)
    // 앞 편집은 이 편집보다 앞에 있어야 한다:거꾸로·제자리를 가리키는 사슬(손상·악성)은 여기서 끊는다
    if (edit.offsetLastEdit === 0 || edit.offsetLastEdit >= offset) break
    offset = edit.offsetLastEdit
  }
  if (!edits.length) throw new KordocError("PPT 편집 기록(UserEditAtom)을 찾지 못해 복구할 수 없습니다")
  const persist = new Map<number, number>()
  for (let i = dirs.length - 1; i >= 0; i--) for (const [id, at] of dirs[i]) persist.set(id, at)
  return { persist, newest: edits[0] }
}

/** persist 번호의 레코드:없거나 종류가 다르면 undefined */
function persistRecord(ctx: Ctx, persist: Map<number, number>, id: number, type: number): PptRecord | undefined {
  const at = persist.get(id)
  const rec = at === undefined ? null : readRecord(ctx.stream, at)
  return rec && rec.type === type ? rec : undefined
}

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
      cur.outline[cur.outline.length - 1].text = atomText(ctx, rec)
    } else if (rec.type === RT_STYLE_TEXT_PROP_ATOM && cur.outline.length) {
      const last = cur.outline[cur.outline.length - 1]
      last.styles = paraStyles(ctx, rec, last.text, props9.get(`${cur.slideId}:${cur.outline.length - 1}`))
    }
  }
  return slides
}

// ─── 도형 ──────────────────────────────────────────────

/** 그림 그릇(Drawing → OfficeArtDgContainer → 그룹 OfficeArtSpgrContainer → 도형 OfficeArtSpContainer)을 그리는 순서대로 걸어 도형 글을 모은다.
 *  그룹 안의 그룹도 SpgrContainer 라 같은 걸음으로 들어간다 */
function drawingTexts(ctx: Ctx, drawing: PptRecord, outline: OutlineText[], page: number): Drawn[] {
  const out: Drawn[] = []
  let deep = false
  // 도형의 자식은 한 번만 걷는다:그림·글·표 판정이 함께 읽어도 레코드 예산을 두 번 쓰지 않게
  const drawShape = (kids: PptRecord[]) => {
    const picture = shapePicture(ctx, kids)
    if (picture) out.push(picture)
    const shape = shapeText(ctx, kids, outline)
    if (shape) out.push(shape)
  }
  const walk = (items: PptRecord[], depth: number) => {
    if (depth > MAX_DEPTH) { deep = true; return }
    // 그룹의 첫 도형은 그룹 자신:속성표에 fIsTable 이 서면 그룹이 표다
    const first = items[0]?.type === OFFICE_ART_SP_CONTAINER ? children(ctx.stream, items[0], ctx.budget) : undefined
    if (first && isTableGroup(ctx, first)) {
      const cells = tableCells(ctx, items.slice(1), outline)
      if (cells.length) { out.push({ cells }); return }
    }
    items.forEach((child, i) => {
      if (child.type === OFFICE_ART_DG_CONTAINER || child.type === OFFICE_ART_SPGR_CONTAINER) walk(children(ctx.stream, child, ctx.budget), depth + 1)
      else if (child.type === OFFICE_ART_SP_CONTAINER) drawShape(i === 0 && first ? first : children(ctx.stream, child, ctx.budget))
    })
  }
  walk(children(ctx.stream, drawing, ctx.budget), 0)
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

/** 표 그룹의 칸:그룹 좌표 사각형(OfficeArtChildAnchor)이 있는 도형마다 한 칸. 칸 테두리 선 도형과 지운 도형은 뺀다 */
function tableCells(ctx: Ctx, items: PptRecord[], outline: OutlineText[]): TableCell[] {
  const cells: TableCell[] = []
  for (const item of items) {
    if (item.type !== OFFICE_ART_SP_CONTAINER) continue
    const kids = children(ctx.stream, item, ctx.budget)
    const fsp = kids.find(r => r.type === OFFICE_ART_FSP)
    if (!fsp || fsp.instance === MSOSPT_LINE || (fsp.end - fsp.start >= 8 && ctx.stream.readUInt32LE(fsp.start + 4) & 0x8)) continue
    const anchor = kids.find(r => r.type === OFFICE_ART_CHILD_ANCHOR)
    if (!anchor || anchor.end - anchor.start < 16) continue
    const [left, top, right, bottom] = [0, 4, 8, 12].map(o => ctx.stream.readInt32LE(anchor.start + o))
    if (right > left && bottom > top) cells.push({ left, top, right, bottom, text: shapeText(ctx, kids, outline) })
  }
  return cells
}

/** 칸 사각형 → 표 블록:칸 모서리의 x·y 를 모아 격자를 짓고, 여러 격자 칸을 덮는 사각형은 병합 칸(colSpan·rowSpan).
 *  칸 글은 문단을 줄바꿈으로 잇는다(PPTX 표 칸과 같다) */
function tableBlocks(cells: TableCell[], page: number, keepEmptyCols?: boolean, budget?: TableCellBudget): IRBlock[] {
  const xs = [...new Set(cells.flatMap(c => [c.left, c.right]))].sort((a, b) => a - b)
  const ys = [...new Set(cells.flatMap(c => [c.top, c.bottom]))].sort((a, b) => a - b)
  const col = new Map(xs.map((x, i) => [x, i])), row = new Map(ys.map((y, i) => [y, i]))
  const rows: CellContext[][] = ys.slice(1).map(() => [])
  for (const c of [...cells].sort((a, b) => a.top - b.top || a.left - b.left)) {
    const r = row.get(c.top)!, colAddr = col.get(c.left)!
    const text = c.text ? paragraphs(c.text.text, c.text.styles, c.text.links).map(p => p.text).join("\n") : ""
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
      if (ctx.imageAlt) description ??= shapeDescription(ctx.stream, rec)
    } else if (rec.type === OFFICE_ART_TERTIARY_FOPT && ctx.imageAlt) {
      description ??= shapeDescription(ctx.stream, rec)
    }
  }
  return pib === undefined ? undefined : { pib, ...(description ? { description } : {}) }
}

/** 도형 하나:지운 도형(FSP fDeleted)은 건너뛴다. 글은 글상자 안의 글 atom 이나 OutlineTextRefAtom 이 가리키는 목록 글 */
function shapeText(ctx: Ctx, kids: PptRecord[], outline: OutlineText[]): ShapeText | null {
  let placement: number | undefined
  let textType: number | undefined
  let text: string | undefined
  let styles: ParaStyle[] | undefined
  let styleRec: PptRecord | undefined
  let prop9: PptRecord | undefined
  let fromOutline = false
  let links: TextLink[] | undefined
  const collect = ctx.hyperlinks?.size ? linkCollector(ctx) : undefined
  for (const rec of kids) {
    if (rec.type === OFFICE_ART_FSP && rec.end - rec.start >= 8) {
      if (ctx.stream.readUInt32LE(rec.start + 4) & 0x8) return null // fDeleted
    } else if (rec.type === OFFICE_ART_CLIENT_DATA) {
      const kids = children(ctx.stream, rec, ctx.budget)
      const ph = kids.find(r => r.type === RT_PLACEHOLDER_ATOM)
      if (ph && ph.end - ph.start >= 5) placement = ctx.stream[ph.start + 4]
      // 글상자의 자동 번호:도형 꼬리표 "___PPT9" 의 StyleTextProp9Atom
      const tags = kids.find(r => r.type === RT_PROG_TAGS)
      const blob = tags ? pp9Blob(ctx, tags) : undefined
      if (blob) prop9 = recordsIn(ctx, blob).find(r => r.type === RT_STYLE_TEXT_PROP9_ATOM)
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
          styleRec = undefined
        } else if (t.type === RT_STYLE_TEXT_PROP_ATOM && text !== undefined && !fromOutline) {
          styleRec = t
        } else if ((t.type === RT_INTERACTIVE_INFO || t.type === RT_TEXT_INTERACTIVE_INFO_ATOM) && collect && !fromOutline) {
          collect.take(t)
        }
      }
    }
  }
  if (text === undefined || (placement !== undefined && SKIP_PLACEHOLDERS.has(placement))) return null
  if (styleRec && !fromOutline) styles = paraStyles(ctx, styleRec, text, prop9)
  if (!fromOutline && collect?.links.length) links = collect.links
  return { textType: textType ?? -1, placement, text, ...(styles ? { styles } : {}), ...(links ? { links } : {}) }
}

// ─── 메모 ([MS-PPT] 2.5.19~2.5.29) ─────────────────────

/** 슬라이드 메모(댓글):슬라이드 꼬리표 "___PPT10" 의 Comment10Container 마다 하나, 적힌 차례대로.
 *  붙은 글은 PPTX 옛 메모(p:cm)처럼 슬라이드 제목. 시각(DateTimeStruct = SYSTEMTIME)은 초까지, 글이 없는 메모는 뺀다 */
function slideComments(ctx: Ctx, slideKids: PptRecord[], title: string): MemoNote[] {
  const tags = slideKids.find(r => r.type === RT_PROG_TAGS)
  const blob = tags ? progBlob(ctx, tags, "___PPT10") : undefined
  if (!blob) return []
  const out: MemoNote[] = []
  for (const rec of recordsIn(ctx, blob)) {
    if (rec.type !== RT_COMMENT10) continue
    let author: string | undefined, text = "", createdAt: string | undefined
    for (const k of children(ctx.stream, rec, ctx.budget)) {
      if (k.type === RT_CSTRING && k.instance <= 1) {
        const s = ctx.stream.toString("utf16le", k.start, k.start + ((k.end - k.start) & ~1)).replace(/\0[\s\S]*$/, "")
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
function slideTitle(shapes: Drawn[]): string {
  for (const s of shapes) {
    if ("pib" in s || "cells" in s || (s.textType !== TX_TITLE && s.textType !== TX_CENTER_TITLE)) continue
    return s.text.split("\r").map(l => l.replace(/\u0000/g, "").replace(/[\u0001-\u001f]/g, " ").trim()).filter(Boolean).join(" ")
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

/** 노트 목록(instance 2) → 슬라이드 번호(slideId) → 노트 본문 개체 틀 문단 */
function notesBySlide(ctx: Ctx, list: PptRecord | undefined, persist: Map<number, number>): Map<number, Para[]> {
  const out = new Map<number, Para[]>()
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
    const paras: Para[] = []
    for (const s of drawingTexts(ctx, drawing, [], 0)) {
      if ("pib" in s || "cells" in s) continue
      if (s.textType === TX_NOTES || s.placement === PT_NOTES_BODY || s.placement === PT_MASTER_NOTES_BODY) paras.push(...paragraphs(s.text))
    }
    if (paras.length) out.set(slideId, paras)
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
  const stream = cfb.findStream("PowerPoint Document")
  if (!stream) throw new KordocError("PPT 본문 스트림(PowerPoint Document)이 없어 복구할 수 없습니다")

  const warnings: ParseWarning[] = []
  const ctx: Ctx = { stream, budget: recordBudget(), text: textBudget("PPT"), warnings, imageAlt: options?.imageAlt === true }

  // 1~2. 편집 사슬 → persist 표. Current User 가 없거나 틀리면 스트림의 마지막 편집으로
  let start = currentEditOffset(cfb.findStream("Current User"))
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
  ctx.hyperlinks = hyperlinks(ctx, docKids)
  const lists = docKids.filter(r => r.type === RT_SLIDE_LIST_WITH_TEXT)
  const slideListRec = lists.find(r => r.instance === 0)
  const slides = slideListRec ? slideList(ctx, slideListRec, outlineProps9(ctx, doc)) : []
  if (slides.length > MAX_SLIDES) throw new KordocError(`PPT 슬라이드 수 초과: ${slides.length} (최대 ${MAX_SLIDES})`)
  const notes = notesBySlide(ctx, lists.find(r => r.instance === 2), persist)
  const masterListRec = lists.find(r => r.instance === 1)
  const masters = masterListRec ? masterList(ctx, masterListRec) : new Map<number, number>()
  const environment = docKids.find(r => r.type === RT_ENVIRONMENT)
  const docStyles = environment ? textStyles(ctx, environment) : undefined
  const masterCache = new Map<number, TextStyles | undefined>()
  // 그림: QR(qrCodes)은 images:false 여도 그림을 읽는다(바이트는 parse() 가 뗀다, PPTX 와 같음)
  const pictures = pictureStore(stream, doc, cfb.findStream("Pictures"), ctx.budget, options?.images !== false || options?.qrCodes === true)

  // 4~5. 슬라이드마다 도형 글 + 노트
  const blocks: IRBlock[] = []
  // 문서 표 칸 예산(PPTX 와 같은 newTableCellBudget):격자가 칸 수보다 터무니없이 크면 칸 글을 문단으로
  const tableBudget = newTableCellBudget()
  const memos: MemoNote[] = []
  const memoBudgetLeft = memoBudget()
  const pageFilter = options?.pages ? parsePageRange(options.pages, slides.length) : null
  const readSlides = new Map<number, number>()
  for (let i = 0; i < slides.length; i++) {
    const page = i + 1
    if (pageFilter && !pageFilter.has(page)) continue
    const entry = slides[i]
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
    if (drawing) shapes = drawingTexts(ctx, drawing, entry.outline, page)
    else {
      // 슬라이드 레코드나 그림을 못 읽으면 슬라이드 목록의 개체 틀 글만이라도
      shapes = entry.outline.map(o => ({ textType: o.textType, placement: undefined, text: o.text, ...(o.styles ? { styles: o.styles } : {}) }))
      if (entry.outline.some(o => o.text.trim())) warnings.push({ page, code: "PARTIAL_PARSE", message: `PPT ${page}쪽 슬라이드 그림을 읽지 못해 개체 틀 글만 냈습니다` })
    }
    const inherited: InheritedStyles = { master: masterStyles(ctx, slideMasterId(ctx, kids), masters, persist, masterCache), doc: docStyles }
    const first = blocks.length
    for (const s of shapes) {
      if ("pib" in s) {
        const image = pictureBlock(pictures, s.pib, page, warnings, s.description)
        if (image) blocks.push(image)
      } else if ("cells" in s) blocks.push(...tableBlocks(s.cells, page, options?.keepTrailingEmptyCols, tableBudget))
      else pushShape(s, page, blocks, inherited)
    }
    const body = notes.get(entry.slideId)
    if (body) {
      const text = notesBody(body)
      blocks.push({ type: "paragraph", text: /^(?:- |\d+\. )/.test(text) ? `발표자 노트:\n\n${text}` : `발표자 노트: ${text}`, quote: true, preserveWhitespace: true, pageNumber: page })
    }
    // 슬라이드 메모 — 본문에 섞지 않고 결과 memos 로(PPTX 와 같다). 블록 순번은 이 슬라이드 블록 안에서, 못 찾으면 슬라이드 첫 블록
    const found = slideComments(ctx, kids, slideTitle(shapes))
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
  const summary = cfb.findStream("\x05SummaryInformation")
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
