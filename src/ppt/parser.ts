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
 * 이 단계에서 읽지 않는 것: 자동 번호(PP9 확장 StyleTextProp9Atom, 글머리로 냄), 표(도형 묶음), 그림, 메모, 차트·OLE 개체.
 *
 * 참조: [MS-PPT] 2.1.2, 2.3.2~2.3.6, 2.4.1, 2.4.14.3~2.4.14.7, 2.5.1, 2.5.6, 2.5.10, 2.5.12, 2.6.6,
 *       2.7.8 PlaceholderAtom, 2.9.1, 2.9.14~2.9.15, 2.9.20~2.9.23, 2.9.35~2.9.36, 2.9.41~2.9.45, 2.9.76~2.9.78, 2.13.24 · [MS-ODRAW] 2.2.13·2.2.14·2.2.16·2.2.40
 */

import type { IRBlock, DocumentMetadata, InternalParseResult, ParseOptions, ParseWarning } from "../types.js"
import { KordocError } from "../utils.js"
import { parsePageRange } from "../page-range.js"
import { blocksToMarkdown, escapeLiteralDollar, sanitizePua } from "../table/builder.js"
import { escapeLiteralTags } from "../script-tags.js"
import { parseLenientCfb } from "../hwp5/cfb-lenient.js"
import { summaryInfoMetadata } from "../hwp5/parser.js"
import { notesBody, pushParagraphs, type Para } from "../pptx/parser.js"
import { spendText, textBudget, type TextBudget } from "../text-budget.js"
import {
  readRecord, children, childOf, dataOf, recordBudget, MAX_DEPTH,
  RT_DOCUMENT, RT_SLIDE, RT_NOTES, RT_SLIDE_ATOM, RT_ENVIRONMENT, RT_MAIN_MASTER, RT_STYLE_TEXT_PROP_ATOM, RT_TEXT_MASTER_STYLE_ATOM, RT_NOTES_ATOM, RT_SLIDE_PERSIST_ATOM, RT_SLIDE_SHOW_SLIDE_INFO_ATOM, RT_DRAWING,
  RT_PLACEHOLDER_ATOM, RT_OUTLINE_TEXT_REF_ATOM, RT_TEXT_HEADER_ATOM, RT_TEXT_CHARS_ATOM, RT_TEXT_BYTES_ATOM,
  RT_SLIDE_LIST_WITH_TEXT, RT_USER_EDIT_ATOM, RT_CURRENT_USER_ATOM, RT_PERSIST_DIRECTORY_ATOM, RT_CRYPT_SESSION10_CONTAINER,
  OFFICE_ART_DG_CONTAINER, OFFICE_ART_SPGR_CONTAINER, OFFICE_ART_SP_CONTAINER, OFFICE_ART_FSP,
  OFFICE_ART_CLIENT_TEXTBOX, OFFICE_ART_CLIENT_DATA,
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
interface OutlineText { textType: number; text: string; styles?: ParaStyle[] }

interface SlideEntry {
  persistId: number
  slideId: number
  /** 슬라이드 목록에서 이 슬라이드 뒤에 온 글:OutlineTextRefAtom.index 가 가리킨다 */
  outline: OutlineText[]
}

/** 도형 하나의 글 */
interface ShapeText { textType: number; placement: number | undefined; text: string; styles?: ParaStyle[] }

/** 문단 하나의 수준(IndentLevel 0~4)·글머리. bullet 이 undefined 면 물려받는다 */
interface ParaStyle { lvl: number; bullet?: boolean }

/** 글 양식(TextMasterStyleAtom 묶음): 글 종류(TextTypeEnum) → 수준별 글머리 켜짐(undefined = 정하지 않음) */
type TextStyles = Map<number, Array<boolean | undefined>>

/** 슬라이드 글이 물려받는 양식: 주 마스터 → 문서 기본 */
interface InheritedStyles { master?: TextStyles; doc?: TextStyles }

interface Ctx {
  stream: Buffer
  budget: RecordBudget
  text: TextBudget
  warnings: ParseWarning[]
}

// ─── 글 ────────────────────────────────────────────────

/** TextCharsAtom(UTF-16LE)·TextBytesAtom(바이트 = UTF-16 아래 바이트). NUL 은 문단에서 지운다:StyleTextPropAtom 의 글자 수는 NUL 까지 센다 */
function atomText(ctx: Ctx, rec: PptRecord): string {
  const data = dataOf(ctx.stream, rec)
  spendText(ctx.text, rec.type === RT_TEXT_CHARS_ATOM ? data.length >>> 1 : data.length)
  return rec.type === RT_TEXT_CHARS_ATOM ? data.subarray(0, data.length & ~1).toString("utf16le") : data.toString("latin1")
}

/** 글 → 문단. 문단 나눔은 CR(0x0D), 줄바꿈 VT(0x0B)는 PPTX a:br 처럼 공백. IR 규약대로 리터럴 $ 는 \$, 태그 꼴은 \<sub>.
 *  styles 는 CR 로 나눈 문단마다(빈 문단 포함) 수준·글머리: 문단이 정하지 않은 글머리는 bullet undefined 로 둔다 */
function paragraphs(text: string, styles?: ParaStyle[]): Para[] {
  const out: Para[] = []
  text.split("\r").forEach((line, i) => {
    const clean = escapeLiteralTags(escapeLiteralDollar(sanitizePua(line.replace(/\u0000/g, "").replace(/[\u0001-\u0008\u000b-\u001f]/g, " ")))).replace(/\s+/g, " ").trim()
    if (!clean) return
    const style = styles?.[i]
    const bullet: Para["bullet"] = style?.bullet === undefined ? undefined : style.bullet ? "unordered" : "none"
    out.push({ text: clean, lvl: style?.lvl ?? 0, bullet })
  })
  return out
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
function paraStyles(ctx: Ctx, rec: PptRecord, text: string): ParaStyle[] {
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
  const out: ParaStyle[] = []
  let start = 0
  let r = 0
  for (const line of text.split("\r")) {
    while (r < runs.length && runs[r].end <= start) r++
    const run = runs[r]
    out.push(run && run.start <= start ? { lvl: run.lvl, ...(run.bullet === undefined ? {} : { bullet: run.bullet }) } : { lvl: 0 })
    start += line.length + 1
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
    const text = paragraphs(shape.text).map(p => p.text).join(" ")
    if (text) out.push({ type: "heading", level: t === TX_CENTER_TITLE ? 1 : 2, text, pageNumber: page })
    return
  }
  const body = t === TX_BODY || t === TX_HALF_BODY || t === TX_QUARTER_BODY
  const paras = paragraphs(shape.text, shape.styles)
  for (const p of paras) {
    if (p.bullet !== undefined) continue
    const inherited = inheritedBullet(t, p.lvl, styles)
    if (inherited !== undefined) p.bullet = inherited ? "unordered" : "none"
  }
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
function slideList(ctx: Ctx, list: PptRecord): SlideEntry[] {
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
    } else if ((rec.type === RT_TEXT_CHARS_ATOM || rec.type === RT_TEXT_BYTES_ATOM) && cur.outline.length) {
      cur.outline[cur.outline.length - 1].text = atomText(ctx, rec)
    } else if (rec.type === RT_STYLE_TEXT_PROP_ATOM && cur.outline.length) {
      const last = cur.outline[cur.outline.length - 1]
      last.styles = paraStyles(ctx, rec, last.text)
    }
  }
  return slides
}

// ─── 도형 ──────────────────────────────────────────────

/** 그림 그릇(Drawing → OfficeArtDgContainer → 그룹 OfficeArtSpgrContainer → 도형 OfficeArtSpContainer)을 그리는 순서대로 걸어 도형 글을 모은다.
 *  그룹 안의 그룹도 SpgrContainer 라 같은 걸음으로 들어간다 */
function drawingTexts(ctx: Ctx, drawing: PptRecord, outline: OutlineText[], page: number): ShapeText[] {
  const out: ShapeText[] = []
  let deep = false
  const walk = (rec: PptRecord, depth: number) => {
    if (depth > MAX_DEPTH) { deep = true; return }
    for (const child of children(ctx.stream, rec, ctx.budget)) {
      if (child.type === OFFICE_ART_DG_CONTAINER || child.type === OFFICE_ART_SPGR_CONTAINER) walk(child, depth + 1)
      else if (child.type === OFFICE_ART_SP_CONTAINER) {
        const shape = shapeText(ctx, child, outline)
        if (shape) out.push(shape)
      }
    }
  }
  walk(drawing, 0)
  if (deep) ctx.warnings.push({ page, code: "PARTIAL_PARSE", message: `PPT ${page}쪽: 그룹이 ${MAX_DEPTH}겹 넘게 중첩돼 더 안쪽 도형의 글은 읽지 않았습니다` })
  return out
}

/** 도형 하나:지운 도형(FSP fDeleted)은 건너뛴다. 글은 글상자 안의 글 atom 이나 OutlineTextRefAtom 이 가리키는 목록 글 */
function shapeText(ctx: Ctx, sp: PptRecord, outline: OutlineText[]): ShapeText | null {
  let placement: number | undefined
  let textType: number | undefined
  let text: string | undefined
  let styles: ParaStyle[] | undefined
  let fromOutline = false
  for (const rec of children(ctx.stream, sp, ctx.budget)) {
    if (rec.type === OFFICE_ART_FSP && rec.end - rec.start >= 8) {
      if (ctx.stream.readUInt32LE(rec.start + 4) & 0x8) return null // fDeleted
    } else if (rec.type === OFFICE_ART_CLIENT_DATA) {
      const ph = childOf(ctx.stream, rec, RT_PLACEHOLDER_ATOM, ctx.budget)
      if (ph && ph.end - ph.start >= 5) placement = ctx.stream[ph.start + 4]
    } else if (rec.type === OFFICE_ART_CLIENT_TEXTBOX) {
      for (const t of children(ctx.stream, rec, ctx.budget)) {
        if (t.type === RT_OUTLINE_TEXT_REF_ATOM && t.end - t.start >= 4) {
          const ref = outline[ctx.stream.readInt32LE(t.start)]
          // 도형 여럿이 같은 목록 글을 가리켜도 낼 때마다 센다:큰 글 하나를 도형 수만큼 내는 파일을 글자 상한이 막는다
          if (ref) { spendText(ctx.text, ref.text.length); textType = ref.textType; text = ref.text; styles = ref.styles; fromOutline = true }
        } else if (t.type === RT_TEXT_HEADER_ATOM && t.end - t.start >= 4) {
          textType = ctx.stream.readUInt32LE(t.start)
        } else if (t.type === RT_TEXT_CHARS_ATOM || t.type === RT_TEXT_BYTES_ATOM) {
          text = atomText(ctx, t)
          styles = undefined
        } else if (t.type === RT_STYLE_TEXT_PROP_ATOM && text !== undefined && !fromOutline) {
          styles = paraStyles(ctx, t, text)
        }
      }
    }
  }
  if (text === undefined || (placement !== undefined && SKIP_PLACEHOLDERS.has(placement))) return null
  return { textType: textType ?? -1, placement, text, ...(styles ? { styles } : {}) }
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
  const ctx: Ctx = { stream, budget: recordBudget(), text: textBudget("PPT"), warnings }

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
  const lists = children(stream, doc, ctx.budget).filter(r => r.type === RT_SLIDE_LIST_WITH_TEXT)
  const slideListRec = lists.find(r => r.instance === 0)
  const slides = slideListRec ? slideList(ctx, slideListRec) : []
  if (slides.length > MAX_SLIDES) throw new KordocError(`PPT 슬라이드 수 초과: ${slides.length} (최대 ${MAX_SLIDES})`)
  const notes = notesBySlide(ctx, lists.find(r => r.instance === 2), persist)
  const masterListRec = lists.find(r => r.instance === 1)
  const masters = masterListRec ? masterList(ctx, masterListRec) : new Map<number, number>()
  const environment = children(stream, doc, ctx.budget).find(r => r.type === RT_ENVIRONMENT)
  const docStyles = environment ? textStyles(ctx, environment) : undefined
  const masterCache = new Map<number, TextStyles | undefined>()

  // 4~5. 슬라이드마다 도형 글 + 노트
  const blocks: IRBlock[] = []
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
    let shapes: ShapeText[]
    if (drawing) shapes = drawingTexts(ctx, drawing, entry.outline, page)
    else {
      // 슬라이드 레코드나 그림을 못 읽으면 슬라이드 목록의 개체 틀 글만이라도
      shapes = entry.outline.map(o => ({ textType: o.textType, placement: undefined, text: o.text, ...(o.styles ? { styles: o.styles } : {}) }))
      if (shapes.some(s => s.text.trim())) warnings.push({ page, code: "PARTIAL_PARSE", message: `PPT ${page}쪽 슬라이드 그림을 읽지 못해 개체 틀 글만 냈습니다` })
    }
    const inherited: InheritedStyles = { master: masterStyles(ctx, slideMasterId(ctx, kids), masters, persist, masterCache), doc: docStyles }
    for (const s of shapes) pushShape(s, page, blocks, inherited)
    const body = notes.get(entry.slideId)
    if (body) {
      const text = notesBody(body)
      blocks.push({ type: "paragraph", text: /^(?:- |\d+\. )/.test(text) ? `발표자 노트:\n\n${text}` : `발표자 노트: ${text}`, quote: true, preserveWhitespace: true, pageNumber: page })
    }
  }
  if (ctx.budget.exhausted) warnings.push({ code: "PARTIAL_PARSE", message: `PPT 레코드 수 상한에 걸려 뒤쪽 글을 읽지 않았습니다` })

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
  }
}
