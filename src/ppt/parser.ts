/**
 * PowerPoint 97-2003 (.ppt) 파서 — 슬라이드 구조·글·발표자 노트.
 *
 * 흐름 ([MS-PPT] 2.1.2 "live record" 찾기):
 *   1. OLE2(cfb-lenient) → "Current User"·"PowerPoint Document" 스트림
 *   2. CurrentUserAtom.offsetToCurrentEdit → UserEditAtom 사슬(offsetLastEdit) → PersistDirectoryAtom 들로 persist 번호 → 오프셋 표
 *   3. 마지막 편집의 docPersistIdRef → DocumentContainer → 슬라이드 목록(SlideListWithText, instance 0)·노트 목록(instance 2)
 *   4. 슬라이드마다 SlideContainer 의 그림(Drawing → OfficeArt 도형)에서 글상자 글을 그리는 순서대로.
 *      개체 틀 글은 도형 안 OutlineTextRefAtom 이 슬라이드 목록의 글(TextHeaderAtom 다음 TextChars/BytesAtom)을 가리킨다
 *   5. 노트는 NotesContainer 의 NotesAtom.slideIdRef 로 슬라이드에 잇는다
 *
 * 출력 꼴은 PPTX 와 같다: 슬라이드 1장 = 1쪽, 제목 개체 틀 → 제목(가운데 제목 1단·제목 2단), 본문 개체 틀 → 글머리 목록,
 * 그 밖 글 → 문단, 발표자 노트 → 인용 문단, 숨긴 슬라이드는 건너뜀, 쪽 번호·날짜·바닥글 개체 틀은 버림.
 * 이 단계에서 읽지 않는 것: 글머리 수준·번호(StyleTextPropAtom), 표(도형 묶음), 그림, 메모, 차트·OLE 개체.
 *
 * 참조: [MS-PPT] 2.1.2, 2.3.2~2.3.6, 2.4.1, 2.4.14.3~2.4.14.7, 2.5.1, 2.5.6, 2.5.10, 2.5.12, 2.6.6,
 *       2.7.8 PlaceholderAtom, 2.9.41~2.9.43, 2.9.76~2.9.78, 2.13.24 · [MS-ODRAW] 2.2.13·2.2.14·2.2.16·2.2.40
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
  RT_DOCUMENT, RT_SLIDE, RT_NOTES, RT_NOTES_ATOM, RT_SLIDE_PERSIST_ATOM, RT_SLIDE_SHOW_SLIDE_INFO_ATOM, RT_DRAWING,
  RT_PLACEHOLDER_ATOM, RT_OUTLINE_TEXT_REF_ATOM, RT_TEXT_HEADER_ATOM, RT_TEXT_CHARS_ATOM, RT_TEXT_BYTES_ATOM,
  RT_SLIDE_LIST_WITH_TEXT, RT_USER_EDIT_ATOM, RT_CURRENT_USER_ATOM, RT_PERSIST_DIRECTORY_ATOM, RT_CRYPT_SESSION10_CONTAINER,
  OFFICE_ART_DG_CONTAINER, OFFICE_ART_SPGR_CONTAINER, OFFICE_ART_SP_CONTAINER, OFFICE_ART_FSP,
  OFFICE_ART_CLIENT_TEXTBOX, OFFICE_ART_CLIENT_DATA,
  type PptRecord, type RecordBudget,
} from "./record.js"

/** 슬라이드 수 상한 — PPTX 와 같은 값 */
const MAX_SLIDES = 2000
/** 편집 사슬(UserEditAtom) 길이 상한 — 오프셋이 줄어야만 이어지니 끝나긴 하지만, 사슬마다 persist 표를 읽는다 */
const MAX_EDITS = 10_000
/** persist 표 항목 수 상한(문서 하나, 모든 편집 합) — 슬라이드·노트·마스터·개체마다 하나라 보통 문서는 수백 개 */
const MAX_PERSIST_ENTRIES = 1_000_000

/** CurrentUserAtom.headerToken — 암호화 문서 ([MS-PPT] 2.3.2) */
const ENCRYPTED_TOKEN = 0xf3d1c4df

// TextTypeEnum ([MS-PPT] 2.13.33)
const TX_TITLE = 0, TX_BODY = 1, TX_NOTES = 2, TX_CENTER_BODY = 5, TX_CENTER_TITLE = 6, TX_HALF_BODY = 7, TX_QUARTER_BODY = 8

// PlaceholderEnum ([MS-PPT] 2.13.21) — 내용이 아닌 개체 틀: 노트의 슬라이드 그림, 날짜·쪽 번호·바닥글·머리글
const PT_MASTER_NOTES_BODY = 0x06, PT_NOTES_BODY = 0x0c
const SKIP_PLACEHOLDERS = new Set([0x05, 0x07, 0x08, 0x09, 0x0a, 0x0b])

/** 슬라이드 목록의 글 하나 (TextHeaderAtom + 글 atom) */
interface OutlineText { textType: number; text: string }

interface SlideEntry {
  persistId: number
  slideId: number
  /** 슬라이드 목록에서 이 슬라이드 뒤에 온 글 — OutlineTextRefAtom.index 가 가리킨다 */
  outline: OutlineText[]
}

/** 도형 하나의 글 */
interface ShapeText { textType: number; placement: number | undefined; text: string }

interface Ctx {
  stream: Buffer
  budget: RecordBudget
  text: TextBudget
  warnings: ParseWarning[]
}

// ─── 글 ────────────────────────────────────────────────

/** TextCharsAtom(UTF-16LE)·TextBytesAtom(바이트 = UTF-16 아래 바이트) */
function atomText(ctx: Ctx, rec: PptRecord): string {
  const data = dataOf(ctx.stream, rec)
  spendText(ctx.text, rec.type === RT_TEXT_CHARS_ATOM ? data.length >>> 1 : data.length)
  const raw = rec.type === RT_TEXT_CHARS_ATOM ? data.subarray(0, data.length & ~1).toString("utf16le") : data.toString("latin1")
  return raw.replace(/\u0000/g, "")
}

/** 글 → 문단. 문단 나눔은 CR(0x0D), 줄바꿈 VT(0x0B)는 PPTX a:br 처럼 공백. IR 규약대로 리터럴 $ 는 \$, 태그 꼴은 \<sub> */
function paragraphs(text: string, bullet: Para["bullet"]): Para[] {
  const out: Para[] = []
  for (const line of text.split("\r")) {
    const clean = escapeLiteralTags(escapeLiteralDollar(sanitizePua(line.replace(/[\u0000-\u0008\u000b-\u001f]/g, " ")))).replace(/\s+/g, " ").trim()
    if (clean) out.push({ text: clean, lvl: 0, bullet })
  }
  return out
}

/** 도형 글 → 블록 (PPTX walkShapes 의 p:sp 와 같은 꼴) */
function pushShape(shape: ShapeText, page: number, out: IRBlock[]): void {
  const t = shape.textType
  if (t === TX_TITLE || t === TX_CENTER_TITLE) {
    const text = paragraphs(shape.text, undefined).map(p => p.text).join(" ")
    if (text) out.push({ type: "heading", level: t === TX_CENTER_TITLE ? 1 : 2, text, pageNumber: page })
    return
  }
  const body = t === TX_BODY || t === TX_HALF_BODY || t === TX_QUARTER_BODY
  pushParagraphs(paragraphs(shape.text, undefined), body, page, out)
}

// ─── 문서 구조 ──────────────────────────────────────────

/** CurrentUserAtom → 마지막 편집 오프셋. 스트림이 없거나 머리가 틀리면 undefined (호출측이 스트림을 훑는다) */
function currentEditOffset(user: Buffer | null): number | undefined {
  const rec = user ? readRecord(user, 0) : null
  if (!user || !rec || rec.type !== RT_CURRENT_USER_ATOM || rec.end - rec.start < 12) return undefined
  if (user.readUInt32LE(rec.start + 4) === ENCRYPTED_TOKEN) throw new KordocError("PPT 파일이 암호화되어 있어 파싱할 수 없습니다")
  return user.readUInt32LE(rec.start + 8)
}

/** 맨 윗단 레코드를 차례로 훑어 마지막 UserEditAtom — Current User 스트림이 없거나 가리키는 곳이 틀린 파일 */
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
  // 편집 여럿이 한 persist 표를 가리키면 한 번만 읽는다 — 큰 표 하나를 편집 수만큼 다시 읽지 않게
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
    // 앞 편집은 이 편집보다 앞에 있어야 한다 — 거꾸로·제자리를 가리키는 사슬(손상·악성)은 여기서 끊는다
    if (edit.offsetLastEdit === 0 || edit.offsetLastEdit >= offset) break
    offset = edit.offsetLastEdit
  }
  if (!edits.length) throw new KordocError("PPT 편집 기록(UserEditAtom)을 찾지 못해 복구할 수 없습니다")
  const persist = new Map<number, number>()
  for (let i = dirs.length - 1; i >= 0; i--) for (const [id, at] of dirs[i]) persist.set(id, at)
  return { persist, newest: edits[0] }
}

/** persist 번호의 레코드 — 없거나 종류가 다르면 undefined */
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

/** 도형 하나 — 지운 도형(FSP fDeleted)은 건너뛴다. 글은 글상자 안의 글 atom 이나 OutlineTextRefAtom 이 가리키는 목록 글 */
function shapeText(ctx: Ctx, sp: PptRecord, outline: OutlineText[]): ShapeText | null {
  let placement: number | undefined
  let textType: number | undefined
  let text: string | undefined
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
          // 도형 여럿이 같은 목록 글을 가리켜도 낼 때마다 센다 — 큰 글 하나를 도형 수만큼 내는 파일을 글자 상한이 막는다
          if (ref) { spendText(ctx.text, ref.text.length); textType = ref.textType; text = ref.text }
        } else if (t.type === RT_TEXT_HEADER_ATOM && t.end - t.start >= 4) {
          textType = ctx.stream.readUInt32LE(t.start)
        } else if (t.type === RT_TEXT_CHARS_ATOM || t.type === RT_TEXT_BYTES_ATOM) {
          text = atomText(ctx, t)
        }
      }
    }
  }
  if (text === undefined || (placement !== undefined && SKIP_PLACEHOLDERS.has(placement))) return null
  return { textType: textType ?? -1, placement, text }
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
      if (s.textType === TX_NOTES || s.placement === PT_NOTES_BODY || s.placement === PT_MASTER_NOTES_BODY) paras.push(...paragraphs(s.text, undefined))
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
    // 숨긴 슬라이드 — SlideShowSlideInfoAtom 의 fHidden(플래그 u16 의 셋째 비트, 데이터 10바이트째)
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
      shapes = entry.outline.map(o => ({ textType: o.textType, placement: undefined, text: o.text }))
      if (shapes.some(s => s.text.trim())) warnings.push({ page, code: "PARTIAL_PARSE", message: `PPT ${page}쪽 슬라이드 그림을 읽지 못해 개체 틀 글만 냈습니다` })
    }
    for (const s of shapes) pushShape(s, page, blocks)
    const body = notes.get(entry.slideId)
    if (body) {
      const text = notesBody(body)
      blocks.push({ type: "paragraph", text: /^(?:- |\d+\. )/.test(text) ? `발표자 노트:\n\n${text}` : `발표자 노트: ${text}`, quote: true, preserveWhitespace: true, pageNumber: page })
    }
  }
  if (ctx.budget.exhausted) warnings.push({ code: "PARTIAL_PARSE", message: `PPT 레코드 수 상한에 걸려 뒤쪽 글을 읽지 않았습니다` })

  // 메타데이터 — OLE2 SummaryInformation (HWP5 와 같은 속성 집합). 슬라이드는 실제 표시 쪽이라 pageMode "layout"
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
