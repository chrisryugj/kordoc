/**
 * .ppt 글의 모양: 문단 run 의 수준·글머리·자동 번호, 글자 run 의 첨자·Symbol 글꼴, 마스터와 문서 기본에서 물려받는 글머리.
 * 참조: [MS-PPT] 2.9.14~2.9.36, 2.9.41~2.9.45, 2.9.60~2.9.62, 2.9.67~2.9.68, 2.13.2
 */

import { checkboxGlyph } from "../shared/symbol-fonts.js"
import type { ScriptKind } from "../script-tags.js"
import {
  children, childOf, dataOf, RT_PROG_BINARY_TAG, RT_CSTRING, RT_BINARY_TAG_DATA_BLOB, RT_LIST, RT_PROG_TAGS, RT_OUTLINE_TEXT_PROPS9, RT_OUTLINE_TEXT_PROPS_HEADER9_ATOM, RT_STYLE_TEXT_PROP9_ATOM, RT_FONT_COLLECTION, RT_FONT_ENTITY_ATOM, RT_TEXT_MASTER_STYLE_ATOM,
  type PptRecord, type RecordBudget,
} from "./record.js"

// TextTypeEnum ([MS-PPT] 2.13.33)
export const TX_TITLE = 0, TX_BODY = 1, TX_NOTES = 2, TX_OTHER = 4, TX_CENTER_BODY = 5, TX_CENTER_TITLE = 6, TX_HALF_BODY = 7, TX_QUARTER_BODY = 8

/** 문단 하나의 수준(IndentLevel 0~4)·글머리·자동 번호·첨자와 Symbol 글꼴 범위. bullet 이 undefined 면 물려받는다 */
export interface ParaStyle { lvl: number; bullet?: boolean; autoNum?: AutoNumber; spans?: CharSpan[]; check?: string }

/** 문단 안 첨자·Symbol 글꼴 글의 글자 범위(문단 첫 글자부터) */
interface CharSpan { from: number; to: number; script?: ScriptKind; symbol?: boolean }

/** 글자 run 하나(모양이 같은 이웃 run 은 이어 붙인 것): 글 처음부터 센 범위, fontStyle.pp9rt, 첨자, Symbol 글꼴 */
interface CharRun { start: number; end: number; rt: number; script?: ScriptKind; symbol?: boolean }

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
export type TextStyles = Map<number, Array<boolean | undefined>>

/** 슬라이드 글이 물려받는 양식: 주 마스터 → 문서 기본 */
export interface InheritedStyles { master?: TextStyles; doc?: TextStyles }

/** 양식을 읽는 데 쓰는 문서 상태 */
export interface StyleCtx {
  stream: Buffer
  budget: RecordBudget
  /** 이름이 Symbol 인 글꼴 번호(FontEntityAtom 의 recInstance) */
  symbolFonts: Set<number>
  /** 문서 글꼴 목록: 글꼴 번호 → 이름. 글머리표 글꼴(bulletFontRef)이 Wingdings 인지 본다 */
  fontNames: Map<number, string>
}

// ─── 글머리 ([MS-PPT] 2.9.14~2.9.23, 2.9.35~2.9.36, 2.9.44~2.9.45) ─────

/** 글 양식 안 되풀이 항목 하나를 레코드 예산에서 뺀다(다 썼으면 false): 길이 0 인 run 과 자동 번호 항목은 글자 수로 세어지지 않아,
 *  슬라이드 2,000장이 그림 하나를 겹쳐 가리키는 1MB 파일이 장마다 다시 읽느라 16초였다 */
function spendItem(budget: RecordBudget): boolean {
  if (budget.left <= 0) { budget.exhausted = true; return false }
  budget.left--
  return true
}

/** TextPFException:mask 비트가 있는 필드만 정해진 순서로 온다. 글머리 켜짐(masks.hasBullet 이 있을 때만)과 다음 오프셋, 넘치면 null.
 *  char·font:문단이 적은 글머리표 글자(bulletChar)와 그 글꼴 번호(bulletFontRef, bulletFlags.fBulletHasFont 가 켜졌을 때만 유효: 2.9.20) */
function readPf(b: Buffer, at: number, end: number): { at: number; bullet?: boolean; char?: number; font?: number } | null {
  if (at + 4 > end) return null
  const m = b.readUInt32LE(at)
  at += 4
  let bullet: boolean | undefined
  let char: number | undefined, font: number | undefined, hasFont = false
  // bulletFlags:hasBullet·bulletHasFont·bulletHasColor·bulletHasSize 중 하나라도 있으면 온다. fHasBullet 은 masks.hasBullet 일 때만 믿는다
  if (m & 0xf) {
    if (at + 2 > end) return null
    if (m & 0x1) bullet = (b.readUInt16LE(at) & 0x1) === 1
    hasFont = (m & 0x2) !== 0 && (b.readUInt16LE(at) & 0x2) !== 0
    at += 2
  }
  if (m & 0x80 && at + 2 <= end) char = b.readUInt16LE(at)
  if (m & 0x10 && hasFont && at + (m & 0x80 ? 4 : 2) <= end) font = b.readUInt16LE(at + (m & 0x80 ? 2 : 0))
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
  return at <= end ? { at, bullet, char, font } : null
}

/** TextCFException 하나: 다음 오프셋과 fontStyle 의 pp9rt(10~13비트, 2.9.16)·기호 글자의 글꼴(symbolFontRef, 없으면 fontRef)·
 *  기준선 위치 position(맨 끝 필드). 넘치면 null.
 *  마스터 양식은 수준마다 pf 뒤에 cf 가 붙는다 */
function readCf(b: Buffer, at: number, end: number): { at: number; rt: number; font?: number; position: number } | null {
  if (at + 4 > end) return null
  const m = b.readUInt32LE(at)
  const rt = m & 0x3eb7 && at + 6 <= end ? (b.readUInt16LE(at + 4) >>> 10) & 0xf : 0
  // fontStyle(bold·italic·underline·shadow·fehint·kumi·emboss·fHasStyle)·fontRef·oldEAFontRef·ansiFontRef·symbolFontRef·fontSize·color(4)·position
  at += 4 + (m & 0x3eb7 ? 2 : 0)
  const fontAt = at + (m & 0x800000 ? (m & 0x10000 ? 2 : 0) + (m & 0x200000 ? 2 : 0) + (m & 0x400000 ? 2 : 0) : 0)
  const font = m & 0x810000 && fontAt + 2 <= end ? b.readUInt16LE(fontAt) : undefined
  at += (m & 0x10000 ? 2 : 0) + (m & 0x200000 ? 2 : 0) + (m & 0x400000 ? 2 : 0) + (m & 0x800000 ? 2 : 0)
    + (m & 0x20000 ? 2 : 0) + (m & 0x40000 ? 4 : 0) + (m & 0x80000 ? 2 : 0)
  return at <= end ? { at, rt, font, position: m & 0x80000 ? b.readInt16LE(at - 2) : 0 } : null
}

/** StyleTextPropAtom 의 문단 run(rgTextPFRun) → CR 로 나눈 문단마다 수준·글머리(문단은 첫 글자가 든 run 을 따른다)·첨자와 Symbol 글꼴 범위.
 *  text 는 NUL 을 지우기 전 글:run 의 글자 수와 맞춘다. 끝 문단 뒤 보이지 않는 문단 끝 한 글자까지 run 이 덮는다 */
export function paraStyles(ctx: StyleCtx, rec: PptRecord, text: string, prop9?: PptRecord): ParaStyle[] {
  const b = ctx.stream
  const runs: { start: number; end: number; lvl: number; bullet?: boolean; check?: string }[] = []
  const total = text.length + 1
  let at = rec.start
  let pos = 0
  while (pos < total && at + 6 <= rec.end) {
    const count = b.readUInt32LE(at)
    if (!count && !spendItem(ctx.budget)) break
    const pf = readPf(b, at + 6, rec.end)
    if (!pf) break
    // 체크 상자 글머리표는 항목의 상태라 상자 글자를 남긴다(PPTX a:buChar 와 같은 판정)
    const check = pf.char ? checkboxGlyph(String.fromCharCode(pf.char), pf.font !== undefined ? ctx.fontNames.get(pf.font) : null) : ""
    runs.push({ start: pos, end: pos + count, lvl: Math.min(b.readUInt16LE(at + 4), 4), bullet: pf.bullet, ...(check ? { check } : {}) })
    pos += count
    at = pf.at
  }
  // 자동 번호·첨자·글꼴:문단 run 이 글을 다 덮었을 때만 그 뒤 글자 run 을 믿는다
  const chars = pos >= total ? charRuns(ctx, at, rec.end, total) : []
  const numbers = prop9 ? autoNumberRuns(ctx, chars, prop9) : []
  const out: ParaStyle[] = []
  let start = 0
  let r = 0
  let n = 0
  let c = 0
  for (const line of text.split("\r")) {
    while (r < runs.length && runs[r].end <= start) r++
    while (n < numbers.length && numbers[n].end <= start) n++
    const run = runs[r] && runs[r].start <= start ? runs[r] : undefined
    while (c < chars.length && chars[c].end <= start) c++
    const spans: CharSpan[] = []
    for (let k = c; k < chars.length && chars[k].start < start + line.length; k++) {
      const { start: from, end: to, script, symbol } = chars[k]
      // 길이 0 인 run 은 빼 둔다: 글자 수 예산에 세어지지 않아, 빈 run 2만 개 든 두 글자 글을 도형 2,000개가 가리키는 0.28MB 파일이 23초였다
      if ((script || symbol) && to > from) spans.push({ from: Math.max(0, from - start), to: Math.min(line.length, to - start), script, symbol })
    }
    const num = numbers[n] && numbers[n].start <= start ? numbers[n].autoNum : undefined
    out.push({
      lvl: run ? run.lvl : 0,
      ...(run && run.bullet !== undefined ? { bullet: run.bullet } : {}),
      ...(run?.check ? { check: run.check } : {}),
      ...(num ? { autoNum: num } : {}),
      ...(spans.length ? { spans } : {}),
    })
    start += line.length + 1
  }
  return out
}

/** 글자 run(rgTextCFRun)들: 첨자는 position 의 부호(양수 위·음수 아래). 펴면 "10⁴" 가 "104" 로 값이 바뀐다 (PPTX a:rPr baseline 과 같은 표지) */
function charRuns(ctx: StyleCtx, at: number, end: number, total: number): CharRun[] {
  const b = ctx.stream
  const out: CharRun[] = []
  let pos = 0
  while (pos < total && at + 8 <= end) {
    const count = b.readUInt32LE(at)
    if (!count && !spendItem(ctx.budget)) break
    const cf = readCf(b, at + 4, end)
    if (!cf) break
    const script = cf.position > 0 ? "sup" : cf.position < 0 ? "sub" : undefined
    const symbol = cf.font !== undefined && ctx.symbolFonts.has(cf.font)
    const last = out[out.length - 1]
    if (last && last.rt === cf.rt && last.script === script && last.symbol === symbol) last.end = pos + count
    else out.push({ start: pos, end: pos + count, rt: cf.rt, script, symbol })
    pos += count
    at = cf.at
  }
  return out
}

/** 글자 run 을 fontStyle.pp9rt 가 같은 것끼리 이은 묶음마다 StyleTextProp9 항목을 붙인다 ([MS-PPT] 2.9.67):
 *  항목 i 는 i % 16 이 다음 묶음의 pp9rt 와 같을 때만 그 묶음 것이고, 아니면 건너뛴다. 묶음마다 글자 범위와 자동 번호 */
function autoNumberRuns(ctx: StyleCtx, chars: CharRun[], prop9: PptRecord): { start: number; end: number; autoNum?: AutoNumber }[] {
  const groups: { start: number; end: number; rt: number }[] = []
  for (const { start, end, rt } of chars) {
    const last = groups[groups.length - 1]
    if (last && last.rt === rt) last.end = end
    else groups.push({ start, end, rt })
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
function styleProp9Items(ctx: StyleCtx, rec: PptRecord): Array<AutoNumber | undefined> {
  const b = ctx.stream
  const out: Array<AutoNumber | undefined> = []
  let at = rec.start
  while (at + 12 <= rec.end && spendItem(ctx.budget)) {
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
export function progBlob(ctx: StyleCtx, progTags: PptRecord, name: string): PptRecord | undefined {
  for (const tag of children(ctx.stream, progTags, ctx.budget)) {
    if (tag.type !== RT_PROG_BINARY_TAG) continue
    const kids = children(ctx.stream, tag, ctx.budget)
    const tagName = kids.find(r => r.type === RT_CSTRING)
    if (!tagName || dataOf(ctx.stream, tagName).toString("utf16le") !== name) continue
    return kids.find(r => r.type === RT_BINARY_TAG_DATA_BLOB)
  }
  return undefined
}
export const pp9Blob = (ctx: StyleCtx, progTags: PptRecord) => progBlob(ctx, progTags, "___PPT9")

/** BinaryTagDataBlob 안에 이어 붙은 레코드들:그릇 표지(recVer 0xF)가 없어도 레코드를 담는다 */
export function recordsIn(ctx: StyleCtx, rec: PptRecord): PptRecord[] {
  return children(ctx.stream, { ...rec, ver: 0x0f }, ctx.budget)
}

/** 문서 꼬리표(DocInfoList → ProgTags → "___PPT9")의 OutlineTextProps9Container → "슬라이드 번호:글 번호" → StyleTextProp9Atom.
 *  글 번호는 OutlineTextPropsHeaderExAtom 의 recInstance:슬라이드 목록에서 그 슬라이드 뒤 몇 번째 TextHeaderAtom 인지 ([MS-PPT] 2.9.60~2.9.62) */
export function outlineProps9(ctx: StyleCtx, doc: PptRecord): Map<string, PptRecord> {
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

/** 문서 글꼴 목록(DocumentTextInfoContainer → FontCollectionContainer): 글꼴 번호(FontEntityAtom 의 recInstance) → 이름(lfFaceName, UTF-16 32자).
 *  같은 번호가 또 오면 앞의 것 */
export function fontNames(ctx: StyleCtx, environment: PptRecord): Map<number, string> {
  const out = new Map<number, string>()
  const list = childOf(ctx.stream, environment, RT_FONT_COLLECTION, ctx.budget)
  for (const rec of list ? children(ctx.stream, list, ctx.budget) : []) {
    if (rec.type === RT_FONT_ENTITY_ATOM && !out.has(rec.instance)) out.set(rec.instance, dataOf(ctx.stream, rec).toString("utf16le", 0, 64).replace(/\0[\s\S]*$/, ""))
  }
  return out
}

/** 그릇 안 TextMasterStyleAtom 들 → 글 종류별 수준 글머리. 수준마다 pf·cf 가 차례로 오고, 글 종류 5 이상은 수준 번호(level)가 앞에 붙는다 */
export function textStyles(ctx: StyleCtx, container: PptRecord): TextStyles {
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
      const cf = pf ? readCf(b, pf.at, rec.end) : null
      if (!pf || !cf) break
      // 적지 않은 글머리는 위 수준 값:PowerPoint 는 위 수준과 같은 속성을 적지 않는다
      if (lvl < 5) levels[lvl] = pf.bullet ?? (lvl > 0 ? levels[lvl - 1] : undefined)
      at = cf.at
    }
    out.set(rec.instance, levels)
  }
  return out
}

/** 문단이 정하지 않은 글머리:글 종류(반·4분의 1 본문은 본문까지, 글 종류가 없으면 "그 밖")의 수준 양식을 주 마스터 → 문서 기본 순서로.
 *  다 없으면 undefined 라 pushParagraphs 의 종전 기본값(본문 글만 글머리)을 쓴다 */
export function inheritedBullet(textType: number, lvl: number, styles: InheritedStyles): boolean | undefined {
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
