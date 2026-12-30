/**
 * hayro 쪽 사건열로 글 조각(PdfTextItem)을 만든다 — 판정 모듈이 읽는 조각 모양과 끊는 규칙(글꼴·크기 바뀜, Q 로 글꼴이 바뀐 상태 복귀,
 * 태그·Do 에서 끊기, 글자 틈은 앞 글자 폭만큼 나아간 자리(자간 제외)에서 글자 크기로 잰다)은 pdf.js getTextContent 와 같다(Apache-2.0 — NOTICE).
 * 글자 자리는 엔진이 pdf.js 의 글 상태 셈(f64)으로 따로 낸 값을 쓴다 — 틈이 문턱에 딱 걸릴 때도 pdf.js 와 같은 쪽으로 끊는다.
 */

import { normalizeUnicode } from "./ops.js"
import { transformedRect } from "./image-regions.js"
import { bidi } from "./bidi.js"
import type { HayroDoc } from "./hayro.js"
import type { PdfTextItem } from "./text-line.js"
import type { InvisibleReason } from "../invisible-text.js"
import { pdfString } from "./hayro-meta.js"
import { uprightTurn, turnedTransform, type PageTurn } from "./page-rotation.js"
import { blankGlyphs } from "./symbol-glyphs.js"
import { BLANK_CODE, BLANK_MAX, BLANK_MIN, isBlankGlyph, NUL_BLANK_CODE } from "./quality.js"

export const EV = { GLYPH: 1, SAVE: 2, RESTORE: 3, BEGIN_TEXT: 4, END_TEXT: 5, FONT: 6, XOBJECT: 7, MARK_BEGIN: 8, MARK_END: 9,
  CLIP_PUSH: 10, CLIP_POP: 11, RUN_END: 12, TEXT_MATRIX: 13, PATH: 20, IMAGE: 21, FORM_BEGIN: 22, FORM_END: 23, FONT_KEY: 24,
  /** ExtGState /SMask 그룹의 내용 — pdfjs 는 연산자 목록에만 끼워 넣고 글 추출은 들여다보지 않는다 */
  SMASK_BEGIN: 25, SMASK_END: 26,
  /** Tz(가로 비율, 퍼센트) */
  HSCALE: 27,
  /** w(선 굵기) */
  LINE_WIDTH: 28,
  /** 연산자 목록의 CTM 에 곱할 행렬(주석 appearance 앞뒤) */
  CTM: 29 } as const
const { GLYPH, SAVE, RESTORE, FONT, XOBJECT, MARK_BEGIN, MARK_END } = EV
const FIXED: Record<number, number> = { 1: 32, 6: 4, 7: 2, 8: 5, 21: 11, 22: 11, 24: 2, 27: 2, 28: 2, 29: 7 }

/** 경로 조각 수(또는 사각형 표시 −1)부터 쓰는 수의 개수. 조각: 0 MoveTo·1 LineTo·2 2차 곡선·3 3차 곡선·4 닫기·5 `re` 로 시작한 MoveTo */
export function pathLength(ev: ArrayLike<number>, at: number): number {
  const n = ev[at]!
  if (n === -1) return 5
  let k = at + 1
  for (let s = 0; s < n; s++) { const op = ev[k]!; k += op === 0 || op === 1 || op === 5 ? 3 : op === 2 ? 5 : op === 3 ? 7 : 1 }
  return k - at
}

/** 사건 하나의 길이 */
export function eventLength(ev: ArrayLike<number>, i: number): number {
  const t = ev[i]!
  if (t === EV.PATH) return 13 + pathLength(ev, i + 13)
  if (t === EV.CLIP_PUSH) return 2 + pathLength(ev, i + 2)
  return FIXED[t] ?? 1
}
const UNITS_PER_EM = 1000
/** 유니코드가 있어도 글자를 알 수 없는 것: 제어 문자·대체 문자(U+FFFD) */
const LOST_CHAR = /^[\p{Cc}\ufffd]$/u
const TRACKING = 0.102, NOT_A_SPACE = 0.03, NEGATIVE = -0.2, IN_FLOW_MIN = 0.102, IN_FLOW_MAX = 0.6, VERTICAL_SHIFT = 0.25
/** pdfjs getCharUnicodeCategory 의 식 — 1번째 묶음이 공백 글자, 3번째 묶음이 서식 문자 */
const SPECIAL_CHAR = /^(\s)|(\p{Mn})|(\p{Cf})$/u

export interface LabelRange { first: number; last: number }

interface PageText {
  items: PdfTextItem[]
  /** 원래 쪽 범위와 회전, 본문 방향을 따라 글과 선에 적용할 변환. 글 조각은 아직 원 좌표다. */
  view: number[]
  rotate: number
  turn: PageTurn | null
  /** 태그 문구와 쪽 번호 외에 큰 반투명 사선만 있을 때. 쪽 전체가 그림이면 그 문구가 본문 OCR을 막지 않게 한다. */
  scanLabel?: LabelRange
  labelIfUnlinked?: PdfTextItem & LabelRange
  /** 콘텐츠 순서의 Tf 글꼴 열쇠 — pdfjs setFont 순서와 짝지어 loadedName 으로 바꾼다 */
  fonts: string[]
  /** 글꼴 열쇠 → BaseFont */
  fontNames: Map<string, string>
  /** 쪽 밖(또는 자리가 NaN)에 찍혀 버린 글자 수. 큰 cm·Tc 뒤 글은 보이는 자리에 없다 */
  offPage: number
}

export interface HayroTextPage extends PageText {
  /** 쪽 사건열과 문자열 표 — 그리기 명령 어댑터(hayro-ops)가 같은 것을 쓴다 */
  events: ArrayLike<number>
  strings: string[]
  /** 일 상한에 닿아 쪽 뒷부분(또는 주석·소프트 마스크)을 읽지 않았다 */
  cut: boolean
  /** MAX_GLYPH_TEXT 자를 넘어 자른 글리프 글(문자열 표 항목) 수 */
  clippedGlyphTexts: number
  /** 내용 스트림이 있는데 글자·경로·그림·폼을 하나도 얻지 못했다(엔진이 잘못된 연산자에서 해석을 멈춘 쪽 등) */
  unread: boolean
  /** 내용 스트림이 비었다(없거나, 압축 폭탄이라 풀지 않았거나) */
  emptyContent: boolean
  /** 엔진이 내용 스트림 하나(쪽·폼·주석)를 읽을 수 없는 피연산자·연산자에서 멈춰 뒷부분을 읽지 않았다 */
  aborted: boolean
  /** 이 쪽에서 처음 푼 스트림 가운데 풀린 크기 상한을 넘어 읽지 않은 것의 수 */
  decodeLimits: number
  /** 그리지 않는 글자나 3pt 미만 글자, 흰 글자가 있다 (pdf/invisible.ts 가 이런 쪽만 본다) */
  faint: boolean
}

/** 글자 크기(글자 행렬의 세로 벡터)의 제곱: 한컴 PDF 의 3pt 글자는 2.98pt 로 나와 2.95pt 와 견준다. 0.5pt 아래 글자는 text-line.ts 가 출력에서 뺀다 */
const TINY_MAX = (2.95 / UNITS_PER_EM) ** 2, TINY_MIN = (0.5 / UNITS_PER_EM) ** 2
/** 글자 사건 하나가 보이지 않는 까닭: 그리지 않음(글 렌더 모드 3, 다 비치는 글자), 3pt 미만, 흰 글자(바탕을 칠했으면 보인다: pdf/invisible.ts) */
export function glyphInvisibility(ev: ArrayLike<number>, i: number): InvisibleReason | undefined {
  if (ev[i + 13] === 1) return "mode"
  const size = ev[i + 5]! ** 2 + ev[i + 6]! ** 2
  if (size < TINY_MAX && size >= TINY_MIN) return "size"
  return ev[i + 13] === 5 ? "color" : undefined
}

export interface HayroFontInfo { name: string; subtype: string; composite: boolean; differences: Array<[number, string]>; toUnicode: Array<[number, string]> }

/** 사설 영역(U+E000–F8FF) 글자인지 — 사건의 글자 값(유니코드 하나)으로 */
const isPrivateUse = (cp: number) => cp >= 0xe000 && cp <= 0xf8ff

/**
 * /ActualText 가 붙은 묶음(BDC … EMC)의 글자가 모두 사설 영역이면 /ActualText 로 바꾼다 — Chrome 인쇄 PDF 는 Pretendard 고정폭 숫자의
 * ToUnicode 를 사설 영역으로 적고 실제 숫자는 /ActualText 에 둔다(목차 쪽 번호). 다른 글자는 pdf.js 처럼 ToUnicode 그대로 둔다.
 * 글자 수가 같으면 하나씩, 다르면 첫 글자에 통째로 싣고 나머지는 빈 글자로
 */
function applyActualText(ev: ArrayLike<number> & { [i: number]: number }, strs: string[]): void {
  // 글자는 가장 안쪽 /ActualText 묶음에만 적는다(겹친 깊이 × 글자 수로 불어나지 않게). 안에 /ActualText 묶음을 품은 바깥 묶음은 손대지 않는다
  const open: Array<{ text: string; glyphs: number[]; nested: boolean } | null> = []
  const actual: Array<{ text: string; glyphs: number[]; nested: boolean }> = []
  for (let i = 0; i < ev.length; i += eventLength(ev, i)) {
    const t = ev[i]!
    if (t === MARK_BEGIN) {
      const o = ev[i + 3] ? { text: pdfString(strs[ev[i + 3]! - 1] ?? ""), glyphs: [], nested: false } : null
      if (o) { const outer = actual[actual.length - 1]; if (outer) outer.nested = true; actual.push(o) }
      open.push(o)
    } else if (t === GLYPH) actual[actual.length - 1]?.glyphs.push(i)
    else if (t === MARK_END) {
      const o = open.pop()
      if (!o) continue
      actual.pop()
      if (o.nested || !o.text || !o.glyphs.length || !o.glyphs.every(g => isPrivateUse(ev[g + 1]!))) continue
      const chars = [...o.text]
      const whole = chars.length !== o.glyphs.length
      o.glyphs.forEach((g, k) => { const s = whole ? (k ? "" : o.text) : chars[k]!; strs.push(s); ev[g + 1] = -strs.length })
    }
  }
}

/**
 * 글리프 하나가 매기는 글의 상한(글자 수). ToUnicode 는 글리프 하나를 합자·결합 글자 몇 자로 매긴다(코퍼스 PDF 1,911개, 글리프 1,193만 개에서
 * 여러 글자 매김은 최대 2자). 글리프 하나를 아주 긴 글로 매기면 그 글리프를 찍을 때마다 글이 불어 1.4KB PDF 가 4초 만에 RSS 3GB 를 넘었다
 */
export const MAX_GLYPH_TEXT = 32

/**
 * 사건열을 한 번 훑는다: 글리프가 가리키는 여러 글자 매김(문자열 표)을 앞 MAX_GLYPH_TEXT 자로 자르고(제자리, clipped 는 자른 문자열 수),
 * /ActualText 묶음이 있나(hasActualText, 없으면 applyActualText 를 건너뛴다), 글자·경로·그림·폼 그리기가 하나라도 있나(hasDraw),
 * 보이지 않는 글자가 있나(faint), 제어 문자로 적은 글자가 있나(hasControl)를 센다. 공백 자리표시(quality.ts)와 같은 코드는 모르는 글자(U+FFFD)로 바꾼다
 */
function prepareEvents(ev: ArrayLike<number> & { [i: number]: number }, strs: string[]): { clipped: number; hasActualText: boolean; hasDraw: boolean; faint: boolean; hasControl: boolean } {
  let clipped = 0
  let hasActualText = false
  let hasDraw = false
  let faint = false
  let hasControl = false
  let seen: Set<number> | undefined
  for (let i = 0; i < ev.length; i += eventLength(ev, i)) {
    const t = ev[i]!
    if (t === GLYPH) {
      hasDraw = true
      if (!faint && glyphInvisibility(ev, i)) faint = true
      if (isBlankGlyph(ev[i + 1] || ev[i + 2]!)) ev[i + 1] = 0xfffd
      const cp = ev[i + 1]!
      if (isControlCode(cp)) hasControl = true
      if (cp < 0) {
        const k = -cp - 1
        seen ??= new Set<number>()
        if (!seen.has(k)) {
          seen.add(k)
          const s = strs[k]?.replace(/[\u2065\u1fff]/g, "\ufffd")
          if (s !== undefined) strs[k] = s
          if (s !== undefined && s.length > MAX_GLYPH_TEXT) {
            const chars = Array.from(s)
            if (chars.length > MAX_GLYPH_TEXT) {
              strs[k] = chars.slice(0, MAX_GLYPH_TEXT).join("")
              clipped++
            }
          }
        }
      }
    } else if (t === MARK_BEGIN) {
      if (ev[i + 3]) hasActualText = true
    } else if (!hasDraw && (t === EV.PATH || t === EV.IMAGE || t === EV.XOBJECT || t === EV.FORM_BEGIN)) {
      hasDraw = true
    }
  }
  return { clipped, hasActualText, hasDraw, faint, hasControl }
}

/** 공개 PDF 1,118개에서 공백 글리프가 매핑된 제어 문자는 이 범위뿐이라 나머지(U+000E~001F·C1)는 손대지 않는다. U+0000 은 사건열에 0x110000 으로 온다 (0 은 "유니코드 없음") */
const isControlCode = (cp: number) => cp >= 1 && cp <= 8 || cp === 0x110000

/** 문서의 폰트마다 글리프가 공백인지 판정하는 함수. Type3 은 restoreControlSpaces 몫이라 null */
type IsBlank = (gid: number, width: number, code: number) => boolean
const blankFonts = new WeakMap<HayroDoc, Map<string, IsBlank | null>>()

/**
 * 글리프 윤곽이 비었으면 공백이다(폭이 0 에 가까운 글리프는 띄어쓰기가 아니다). 윤곽을 읽지 못하는 폰트(CFF·Type1)는 공백으로 정해진 글자 코드이고
 * (Type0 은 CID 1, 그 밖은 32), 공백으로 매핑된 글리프가 따로 없고, 폭이 공백 범위일 때만이다. "i"·"," 도 폭은 공백과 같다
 */
function blankTest(doc: HayroDoc, key: string): IsBlank | null {
  try {
    const info = hayroFontInfo(doc, key)
    if (!info || info.subtype === "Type3") return null
    const empty = blankGlyphs(doc.fontFile(key))
    if (empty) return (gid, width) => width >= BLANK_MIN && empty(gid)
    const space = info.composite ? 1 : 32
    if (info.toUnicode.some(([, u]) => u === " ") || info.differences.some(([code, name]) => code === space && name !== "space")) return null
    return (_, width, code) => code === space && width >= BLANK_MIN && width <= BLANK_MAX
  } catch { return null } // 폰트 정보를 못 읽으면 글자를 바꾸지 않는다
}

/**
 * ToUnicode 가 제어 문자(U+0000~0008)로 매핑한 공백 글리프를 공백 자리표시(quality.ts)로 바꾼다(제자리). 제어 문자는 뒤에서 지워져
 * 낱말이 붙었다("데이터 거버넌스" → "데이터거버넌스")
 */
function restoreBlankGlyphs(doc: HayroDoc, ev: ArrayLike<number> & { [i: number]: number }, strs: string[]): void {
  let fonts = blankFonts.get(doc)
  if (!fonts) blankFonts.set(doc, fonts = new Map())
  const saved: string[] = []
  let font = ""
  for (let i = 0; i < ev.length; i += eventLength(ev, i)) {
    const t = ev[i]!
    if (t === EV.SAVE || t === EV.FORM_BEGIN) saved.push(font)
    else if (t === EV.RESTORE || t === EV.FORM_END) font = saved.pop() ?? font
    else if (t === EV.FONT) font = `hy_${strs[ev[i + 1]!] ?? ""}`
    else if (t === EV.FONT_KEY) font = strs[ev[i + 1]!] || font
    else if (t === GLYPH && isControlCode(ev[i + 1]!)) {
      if (!fonts.has(font)) fonts.set(font, blankTest(doc, font))
      if (fonts.get(font)?.(ev[i + 14]!, ev[i + 15]!, ev[i + 2]!)) ev[i + 1] = ev[i + 1] === 0x110000 ? NUL_BLANK_CODE : BLANK_CODE
    }
  }
}

/** 쪽(1부터)의 글 조각과 사건열 */
export function hayroTextPage(doc: HayroDoc, pageNumber: number, diagonals?: Map<number, string>): HayroTextPage {
  const { events, strings, cut, ops, aborted, decodeLimits } = doc.events(pageNumber - 1)
  // /ActualText 로 바꾼 글(묶음 하나에 한 번씩 싣는다)은 자르지 않게 그 앞에서 자른다
  const { clipped: clippedGlyphTexts, hasActualText, hasDraw, faint, hasControl } = prepareEvents(events, strings)
  if (hasControl) restoreBlankGlyphs(doc, events, strings)
  if (hasActualText) applyActualText(events, strings)
  const context = cut || aborted || decodeLimits || clippedGlyphTexts ? undefined : diagonals
  const page = buildItems(events, strings, doc.pageView(pageNumber - 1), doc.pageRotate(pageNumber - 1), pageNumber, context)
  if (diagonals?.size) diagonals.delete(pageNumber)
  // 첫 연산자에서 멈춘 쪽은 센 일이 0 이어도 내용 스트림이 있다
  return { ...page, events, strings, cut, clippedGlyphTexts, unread: (ops > 0 || aborted) && !hasDraw,
    emptyContent: ops === 0 && !aborted, aborted, decodeLimits, faint }
}

/** 글꼴 열쇠(hy_객체번호_세대)의 사전 정보 */
export function hayroFontInfo(doc: HayroDoc, key: string): HayroFontInfo | null {
  const raw = doc.fontInfo(key)
  return raw ? JSON.parse(raw) as HayroFontInfo : null
}

/** gaps: 공백 글리프 없이 글자 틈만으로 낱말을 가른 자리마다 [str 순번, 틈 시작, 틈 끝](조각 시작에서 잰 진행 거리). tight: 낱말 안 글자 틈의 최댓값(글자 크기 배) */
interface Item { str: string[]; t: number[]; fontName: string; gaps?: number[]; tight: number; lost?: Array<[at: number, code: number, x1: number, x2: number]>; ambiguous?: boolean }

/**
 * pdfjs textContentItem 의 값 가운데 조각을 끊어도(flush) 다음 조각을 열 때까지 남는 것 — 끝자리·폭·배율·높이·글자 크기·글꼴.
 * width 는 텍스트 공간 폭이고 그 부호(sign)가 틈 문턱의 방향이다(Tm 으로 배율이 바뀌면 0)
 */
interface Tci { prev: number[] | null; width: number; totalWidth: number; scale: number; height: number; fs: number; fontName: string }
const freshTci = (): Tci => ({ prev: null, width: 0, totalWidth: 0, scale: 0, height: 0, fs: 0, fontName: "" })

/**
 * pdfjs compareWithLastPosition 의 회전 풀기 — 지금 글자 행렬 m 이 축에 맞으면(0·90·180·270도) 두 자리를 그 각도로 돌리고,
 * 아니면(기울임·임의 회전) 두 자리를 각자 행렬(m·앞 글자 pm)의 회전으로 푼다. 돌린 x 차이가 진행, y 차이가 줄 바뀜
 */
function unrotate(x: number, y: number, m: number[], lx: number, ly: number, pm: number[]): [number, number, number, number] {
  if (m[0] && m[1] === 0 && m[2] === 0) return m[0] > 0 ? [x, y, lx, ly] : [-x, -y, -lx, -ly]
  if (m[1] && m[0] === 0 && m[3] === 0) return m[1] > 0 ? [y, x, ly, lx] : [-y, -x, -ly, -lx]
  const inv = (u: number, v: number, k: number[]) => { const s = Math.hypot(k[0]!, k[1]!); return [(k[0]! * u + k[1]! * v) / s, (k[2]! * u + k[3]! * v) / s] }
  return [...inv(x, y, m), ...inv(lx, ly, pm)] as [number, number, number, number]
}

/** 글자 틈 자리를 낱말 순번으로: 조각 글은 뒤에서 공백·호환 문자가 정리돼도 낱말 수는 그대로다. at 은 [앞 낱말 수, 틈 시작, 틈 끝] 을 늘어놓은 것 */
function wordGaps(str: string[], gaps: number[], tight: number): PdfTextItem["gaps"] {
  const at: number[] = []
  let words = 0, inWord = false, g = 0
  for (let i = 0; i < str.length; i++) {
    if (g < gaps.length && gaps[g] === i) { at.push(words, gaps[g + 1]!, gaps[g + 2]!); g += 3 }
    for (const ch of str[i]!) { const space = !ch.trim(); if (!space && !inWord) words++; inWord = !space }
  }
  // 조각 끝 틈(뒤에 글자가 없다)은 가를 자리가 아니다
  while (at.length && at[at.length - 3] === words) at.length -= 3
  return { words, at, tight }
}

/** 글자 사건에서 pdf.js 셈 값이 시작하는 자리 — [시작 행렬 6, 끝자리 2, CTM a·b, Tlm a·b, 글자 크기, 폭, 폭 × Tz] (rust/hayro-pdf Pj::glyph) */
const PJ = 16

function watermarkGap(prev: PdfTextItem, next: PdfTextItem, width = prev.width): number | undefined {
  if (prev.watermark !== next.watermark || prev.width <= 0 || next.width <= 0 || !prev.height) return
  const [a, b, c, d, x, y] = prev.transform, t = next.transform
  if (a !== t[0] || b !== t[1] || c !== t[2] || d !== t[3]) return
  const dx = t[4] - x, dy = t[5] - y, scale = Math.hypot(a, b)
  if (!scale || Math.abs(dx * b - dy * a) > scale * prev.height * NOT_A_SPACE) return
  const gap = (dx * a + dy * b) / scale - width
  if (gap >= -prev.height * NOT_A_SPACE && gap <= prev.height * IN_FLOW_MAX) return gap
}

export function joinWatermarkRuns(items: PdfTextItem[]): void {
  if (items.length < 2) return
  let count = 0, space = false
  for (const it of items) {
    if (!it.str.trim()) { space ||= !!it.str; continue }
    const prev = items[count - 1]
    const gap = prev && watermarkGap(prev, it)
    if (gap === undefined) items[count++] = it
    else {
      const sep = space || gap >= prev.height * IN_FLOW_MIN ? " " : ""
      items[count - 1] = { ...prev, str: prev.str + sep + it.str, width: prev.width + gap + it.width }
    }
    space = false
  }
  items.length = count
}

const ROTATION_ROUNDING_PT = 0.01
const MAX_REPEATED_LABEL_CHARS = 256

function diagonalLabel(items: PdfTextItem[], first: number, last: number, count: number) {
  const mark = items[first], a = Math.abs(mark.transform[0]), b = Math.abs(mark.transform[1])
  const minor = Math.min(a, b), major = Math.max(a, b)
  if (mark.watermark || mark.height + ROTATION_ROUNDING_PT < 36 || minor * 4 < major) return
  let width = mark.width, parts = 1
  for (let j = first + 1; j <= last; j++) {
    const it = items[j]
    if (!it.str.trim()) continue
    parts++
    const gap = watermarkGap(mark, it, width)
    if (gap === undefined) return
    width += gap + it.width
  }
  if (parts !== count || width < 2 * mark.height) return
  let before = first - 1, after = last + 1
  while (before >= 0 && !items[before].str.trim()) before--
  while (after < items.length && !items[after].str.trim()) after++
  if (before >= 0 && watermarkGap(items[before], mark) !== undefined) return
  if (after < items.length && watermarkGap(mark, items[after], width) !== undefined) return
  return { ...mark, width, first, last, nearAxis: minor * 2 < major }
}

/** 쪽 번호는 세운 쪽의 위·아래 여백 중앙에 쪽 차례와 같은 수 하나가 있을 때만 허용한다. 숫자 자체는 본문에 남긴다. */
function loneScanLabel(mark: PdfTextItem & LabelRange, items: PdfTextItem[], view: number[], turn: PageTurn | null, pageNumber: number): boolean {
  let numbered = false
  for (let i = 0; i < items.length; i++) {
    if (i >= mark.first && i <= mark.last) continue
    const it = items[i]
    if (it.watermark || !it.str.trim()) continue
    if (numbered || it.str.trim() !== String(pageNumber) || !it.height || it.height * 3 > mark.height) return false
    const [a, b, , d, x, y] = turn ? turnedTransform(it.transform, turn) : it.transform
    if (a <= 0 || b !== 0 || d <= 0 || it.width <= 0) return false
    const cx = x + it.width / 2, cy = y + it.height / 2
    if (Math.abs(cx - (view[0] + view[2]) / 2) > (view[2] - view[0]) * 0.1 ||
        Math.min(cy - view[1], view[3] - cy) > (view[3] - view[1]) * 0.1) return false
    numbered = true
  }
  return true
}

/** 곡선은 양 끝점과 제어점이 이루는 볼록 껍질을 벗어나지 않는다. 경로를 펼치지 않고
 * 모든 점이 문구와 떨어져 있는 쪽의 채움만 통과시킨다. */
export function fillBounds(ev: ArrayLike<number>, at: number, ctm: number[]) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  let k = at + 1
  for (let j = 0; j < ev[at]; j++) {
    const op = ev[k++]
    if (op === 4) continue
    const points = op === 0 || op === 1 || op === 5 ? 1 : op === 2 ? 2 : op === 3 ? 3 : 0
    if (!points) return
    for (let p = 0; p < points; p++) {
      const x = ev[k++], y = ev[k++]
      x1 = Math.min(x1, x); x2 = Math.max(x2, x)
      y1 = Math.min(y1, y); y2 = Math.max(y2, y)
    }
  }
  if (!Number.isFinite(x1 + x2 + y1 + y2)) return
  const box = transformedRect(ctm, x1, y1, x2 - x1, y2 - y1)
  if (Number.isFinite(box.x1 + box.x2 + box.y1 + box.y2)) return box
}

/** 사선 뒤에 그린 표지 그림·배경이 글자를 가릴 수 있다. */
function coveredUnderlay(mark: PdfTextItem, ev: ArrayLike<number>, start: number, end: number): boolean {
  const [a, b] = mark.transform
  const label = transformedRect(mark.transform, 0, 0, mark.width / Math.hypot(a, b), 1)
  for (let i = start; i < end; i += eventLength(ev, i)) {
    const type = ev[i]
    if (type === EV.PATH || type === EV.IMAGE) {
      const image = type === EV.IMAGE
      const j = i + (image ? 3 : 7)
      const ctm = [ev[j], ev[j + 1], ev[j + 2], ev[j + 3], ev[j + 4], ev[j + 5]]
      let box
      if (image) box = transformedRect(ctm, 0, 0, ev[i + 1], ev[i + 2])
      else if (ev[i + 13] === -1) box = transformedRect(ctm, ev[i + 14], ev[i + 15], ev[i + 16], ev[i + 17])
      else if (ev[i + 13] === 5 && ev[i + 14] === 5) {
        // re 한 개가 M L L L Z로 풀린 경우 (hayro-ops의 pathArgs).
        const x = ev[i + 15], y = ev[i + 16]
        box = transformedRect(ctm, x, y, ev[i + 18] - x, ev[i + 22] - y)
      } else if (ev[i + 1] === 1 || ev[i + 1] === 2) {
        // 긋기는 굵기와 모서리 모양 때문에 제어점 밖까지 닿을 수 있다.
        box = fillBounds(ev, i + 13, ctm)
        if (!box) return true
      } else return true
      if (box.x1 <= label.x2 && box.x2 >= label.x1 && box.y1 <= label.y2 && box.y2 >= label.y1) return true
    }
  }
  return false
}

/** 긴 본문 세 줄과 사선의 교차. 글자를 따로 그린 줄은 낱말 간격 이내의 조각만 잇는다. */
function crossesProse(mark: PdfTextItem, items: PdfTextItem[], view: number[], turn: PageTurn | null, underlay = false) {
  const [a, b, c, d, x, y] = turn ? turnedTransform(mark.transform, turn) : mark.transform
  const scale = mark.width / Math.hypot(a, b), endX = x + a * scale, endY = y + b * scale
  if (underlay && Math.hypot(x + endX - view[0] - view[2], y + endY - view[1] - view[3]) > 2 * mark.height) return false
  const lo = Math.min(y, endY), hi = Math.max(y, endY)
  if (Math.min(x, endX) + Math.min(0, c) < view[0] || Math.max(x, endX) + Math.max(0, c) > view[2] ||
      lo + Math.min(0, d) < view[1] || hi + Math.max(0, d) > view[3]) return false

  const hits = new Set<number>()
  let low = Infinity, high = -Infinity
  let left = 0, right = 0, baseline = -Infinity, height = 0
  let lineHeight = 0, letters = false
  for (const it of items) {
    if (it.watermark || !it.height || it.height * 3 > mark.height || !it.str.trim()) continue
    const [, tilt, , , u, v] = turn ? turnedTransform(it.transform, turn) : it.transform
    if (tilt || it.width <= 0) continue
    const key = Math.round(v), gap = u - right, em = Math.min(height, it.height)
    if (key !== baseline || gap < -em * NOT_A_SPACE || gap > em * IN_FLOW_MAX) {
      left = u
      lineHeight = 0
      letters = false
    }
    right = u + it.width
    baseline = key
    height = it.height
    lineHeight = Math.max(lineHeight, height)
    // 큰 문구보다 폭이 좁은 단도 본문 글꼴로 12em 이상이고 한 글자 이상 겹치면 센다.
    const requireText = underlay || right - left < 2 * mark.height
    if (requireText) {
      letters ||= /\p{L}/u.test(it.str)
      if (!letters || right - left < 12 * lineHeight) continue
    }
    // 본문 높이 v에서 사선의 기준선부터 윗변까지 잘라 남는 구간을 구한다.
    // t는 글자 높이 방향의 비율이다. 글자 행렬의 부호가 바뀌면 양 끝도 뒤집힌다.
    if (v < lo + Math.min(0, d) || v > hi + Math.max(0, d)) continue
    const t0 = d ? Math.max(0, (v - (d > 0 ? hi : lo)) / d) : 0
    const t1 = d ? Math.min(1, (v - (d > 0 ? lo : hi)) / d) : 1
    const cut = x + (v - y) * a / b, shift = c - d * a / b
    const from = cut + t0 * shift, to = cut + t1 * shift
    const overlap = Math.min(right, Math.max(from, to)) - Math.max(left, Math.min(from, to))
    if (overlap >= (requireText ? lineHeight : 0)) {
      hits.add(key)
      low = Math.min(low, key); high = Math.max(high, key)
    }
  }
  if (hits.size < 3 || high - low < mark.height / 2) return false
  for (const key of hits) if (key > low + 3 && key < high - 3) return true
  return false
}

function diagonalPlacement(mark: PdfTextItem, items: PdfTextItem[], view: number[], turn: PageTurn | null, checkColumns = false): "crossing" | "body" | "blank" | undefined {
  const [a, b, c, d, x, y] = turn ? turnedTransform(mark.transform, turn) : mark.transform
  const scale = mark.width / Math.hypot(a, b), endX = x + a * scale, endY = y + b * scale
  const centered = Math.hypot(x + endX - view[0] - view[2], y + endY - view[1] - view[3]) <= 2 * mark.height
  if (checkColumns && !centered) return crossesProse(mark, items, view, turn) ? "crossing" : undefined
  const lo = Math.min(y, endY), hi = Math.max(y, endY)
  const rows = new Map<number, { left: boolean; right: boolean; hit: boolean; width: number; first: number; last: number }>()
  let near = false, bottom = Infinity, top = -Infinity
  let direct: number | undefined
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  for (const it of items) {
    if (it.watermark) continue
    const [, tilt, , , u, v] = turn ? turnedTransform(it.transform, turn) : it.transform
    if (tilt || !it.height || it.height * 3 > mark.height || !it.str.trim()) continue
    if (it.width >= 2 * it.height) {
      x1 = Math.min(x1, u); y1 = Math.min(y1, v)
      x2 = Math.max(x2, u + it.width); y2 = Math.max(y2, v + it.height)
      if (v >= lo - mark.height && v <= hi + mark.height) near = true
      // 중앙 문구의 윗변이 기준선 중점과 같은 x에 걸친 본문 글을 가로지르면 그 줄도 센다.
      const mid = v + it.height / 2 - d, upper = x + c + (mid - y) * a / b
      const centerX = (x + endX) / 2
      if (centered && mid >= lo && mid <= hi && u <= upper && upper <= u + it.width && u <= centerX && centerX <= u + it.width) {
        bottom = Math.min(bottom, v); top = Math.max(top, v)
      }
    }
    if (v < lo || v > hi) continue
    const cut = x + (v - y) * a / b, key = Math.round(v)
    let row = rows.get(key)
    if (!row) rows.set(key, row = { left: false, right: false, hit: false, width: 0, first: Infinity, last: -Infinity })
    const left = u <= cut, right = u + it.width >= cut
    row.left ||= left
    row.right ||= right
    if (row.left && row.right) { bottom = Math.min(bottom, v); top = Math.max(top, v) }
    if (checkColumns && centered && it.width >= 2 * it.height) {
      if (u + it.width < cut) row.first = Math.min(row.first, Math.round(u))
      if (u > cut) row.last = Math.max(row.last, Math.round(u))
    }
    // 직전 쪽의 근거는 본문 두 줄을 직접 가른 문구로 한정한다. 짧은 눈금 값은 줄 폭이 모자란다.
    row.hit ||= left && right && it.width >= it.height
    row.width += it.width
    if (centered && row.hit && row.width >= 2 * mark.height) {
      if (direct !== undefined && Math.abs(v - direct) > 3) return "crossing"
      direct ??= v
    }
  }
  if (checkColumns && centered && top - bottom > 3) {
    const columns = new Map<string, number>()
    for (const { first, last } of rows.values()) {
      if (first >= last) continue
      const key = `${first},${last}`
      const count = (columns.get(key) ?? 0) + 1
      if (count >= 3) return "crossing"
      columns.set(key, count)
    }
  }
  if (checkColumns && crossesProse(mark, items, view, turn)) return "crossing"
  if (top - bottom > 3) return "body"
  if (centered && !near && !rows.size) return "blank"
  // 빈칸에 걸쳐 글줄이 없을 때는 쪽 중심에서 1em 안이고, 돌린 문구 전체가 본문 범위 안이어야 한다. 짧은 눈금은 범위에서 뺀다.
  if (near && centered &&
    x1 <= Math.min(x, endX) + Math.min(0, c) && x2 >= Math.max(x, endX) + Math.max(0, c) &&
    y1 <= Math.min(y, endY) + Math.min(0, d) && y2 >= Math.max(y, endY) + Math.max(0, d)) return "body"
}

/** @param view pdfjs page.view [x0,y0,x1,y1] — 이 상자 밖에 찍히는 글자는 pdfjs 처럼 버린다(자리만 나아가고 조각·끝자리는 그대로) */
function buildItems(ev: ArrayLike<number>, strs: string[], view: number[], rotate: number, pageNumber: number, diagonals?: Map<number, string>): PageText {
  const items: PdfTextItem[] = []
  let offPage = 0
  const fonts: string[] = []
  const fontNames = new Map<string, string>()
  /** font 는 글꼴 열쇠(FONT_KEY 뒤에는 글꼴 사전 객체), res 는 Tf 의 자원 이름 — pdfjs 는 같은 이름·크기의 Tf 에서 조각을 끊지 않는다 */
  let font: string | null = null, res: string | null = null, size = 0
  const stack: Array<[string | null, string | null, number]> = []
  let item: Item | null = null
  let skipped = false
  let visibility = 0, frontLabel = false, firstFaint = -1, lastFaint = -1, faintCount = 0
  let firstMedium = -1, lastMedium = -1, mediumCount = 0
  let lastUnderlay = -1, underlayCount = 0, underlayStart = 0, coverEnd = 0
  let stamps: Set<PdfTextItem> | undefined
  let tci = freshTci()
  const last = [" ", " "]; let lastPos = 0
  const saveLastChar = (c: string) => { const next = (lastPos + 1) % 2; const r = last[lastPos] !== " " && last[next] === " "; last[lastPos] = c; lastPos = next; return r }
  const shouldAddWhitespace = () => last[lastPos] !== " " && last[(lastPos + 1) % 2] === " "
  const resetLastChars = () => { last[0] = last[1] = " "; lastPos = 0 }
  const flush = (eol = false) => {
    if (!item) return
    tci.totalWidth += tci.width * tci.scale
    // pdfjs runBidiTransform — normalizeUnicode 로 합자(ﬁ ﬂ)·호환 문자를 풀고, bidi 로 오른쪽에서 왼쪽으로 쓰는 글자를 논리 순서로 되돌린다
    const it: PdfTextItem & { hasEOL?: boolean } = { str: bidi(normalizeUnicode(item.str.join(""))).str, transform: item.t, width: tci.totalWidth, height: tci.height, fontName: item.fontName }
    if (res === "arXivStAmP" && /^arXiv:\d{4}\.\d{4,5}v\d+\b/.test(it.str)) (stamps ??= new Set()).add(it)
    if (visibility === 3 && !markDepth && it.str.trim()) {
      if (!mediumCount) firstMedium = items.length
      lastMedium = items.length
      mediumCount++
    }
    // 공백 조각은 세지 않는다. 맨 앞부터 여기까지 다른 글이 섞였는지는 diagonalLabel에서 확인한다.
    if (visibility === 4 && !markDepth && it.str.trim()) {
      lastUnderlay = items.length
      underlayCount++
    }
    if (visibility === 2 && it.str.trim()) {
      if (!faintCount) firstFaint = items.length
      lastFaint = items.length
      faintCount++
    }
    if (item.gaps) it.gaps = wordGaps(item.str, item.gaps, item.tight)
    // 호환 문자를 풀거나 방향을 바꾼 조각은 위치가 어긋나 기록하지 않는다
    if (item.lost && it.str === item.str.join("")) {
      const starts: number[] = []
      let at = 0
      for (const u of item.str) { starts.push(at); at += u.length }
      it.lost = { text: it.str, at: item.lost.map(([k]) => starts[k]!), codes: item.lost.map(([, code]) => code), spans: item.lost.map(([, , x1, x2]) => [x1, x2]), ambiguous: item.ambiguous }
    }
    if (eol) it.hasEOL = true
    items.push(it)
    item = null
  }
  /** pdfjs appendEOL — 조각이 있으면 줄 끝 표시를 달아 끊고, 없으면 지금 글자 자리·배율(getCurrentTextTransform)로 빈 줄 끝 조각을 낸다 */
  const eol = (t: number[]) => {
    resetLastChars()
    if (item) flush(true)
    else items.push({ str: "", transform: t, width: 0, height: 0, fontName: font ?? "", hasEOL: true } as PdfTextItem)
  }
  /** pdfjs pushWhitespace — 자리는 앞 글자 끝(prevTransform), 글꼴은 앞 조각 것, 너비는 텍스트 공간 */
  const pushWhitespace = (width: number) => {
    items.push({ str: " ", transform: tci.prev!, width, height: 0, fontName: tci.fontName })
  }

  /** 조각이 있을 때 Tm 이 왔다 — pdfjs updateAdvanceScale 은 그때 배율을 바꾸고 폭을 0 으로 되돌린다(배율은 다음 글자에서 읽는다) */
  let maskDepth = 0, tmLive = false
  // pdfjs 는 폼 XObject 를 새 getTextContent 호출로 읽는다 — 안에서는 새 textContentItem 이고, 끝나면 바깥 것으로 돌아온다
  const tciStack: Tci[] = []
  // MARK_BEGIN = [종류, 태그, MCID, ActualText, 워터마크]. 닫힌 최외곽 범위만 한 번 표시한다.
  // 폼 안의 불균형한 EMC가 호출한 쪽의 표식을 닫거나, 닫히지 않은 표식이 다음 본문으로 새지 않도록 한다.
  let depth = 0, base = 0, markDepth = 0, markStart = 0
  let beforeMarkIndex = -1, beforeMarkCount = 0
  const bases: number[] = []
  for (let i = 0; i < ev.length; i += eventLength(ev, i)) {
    const type = ev[i]!
    if (type === EV.SMASK_BEGIN) { maskDepth++; continue }
    if (type === EV.SMASK_END) { maskDepth--; continue }
    if (maskDepth) continue
    if (type === EV.TEXT_MATRIX) { if (item) tmLive = true }
    else if (type === SAVE) stack.push([font, res, size])
    else if (type === RESTORE) {
      const [f, r, s] = stack.pop() ?? [null, null, 0]
      if (f !== font || s !== size || r !== res) flush()
      font = f; res = r; size = s
    } else if (type === FONT) {
      const name = strs[ev[i + 1]!] ?? "", s = ev[i + 2]!
      const key = `hy_${name}`
      fonts.push(key)
      if (!fontNames.has(key)) fontNames.set(key, strs[ev[i + 3]!] ?? "")
      if (font && res === name && size === s) continue
      flush()
      font = key; res = name; size = s
    } else if (type === EV.FONT_KEY) {
      // Tf 바로 뒤 — 자원 이름 대신 글꼴 사전 객체로 열쇠를 바꾼다(쪽마다 같은 이름이 다른 글꼴일 수 있다)
      const key = strs[ev[i + 1]!] ?? ""
      const prevKey = fonts[fonts.length - 1]
      if (key && prevKey !== undefined) {
        if (!fontNames.has(key)) fontNames.set(key, fontNames.get(prevKey) ?? "")
        fonts[fonts.length - 1] = key
        if (font === prevKey) font = key
        if (item?.fontName === prevKey) { item.fontName = key; tci.fontName = key }
      }
    } else if (type === XOBJECT) flush()
    else if (type === MARK_BEGIN) {
      flush()
      depth++
      if (!markDepth && ev[i + 4]) {
        markDepth = depth; markStart = items.length
        beforeMarkIndex = lastFaint; beforeMarkCount = faintCount
      }
    } else if (type === MARK_END) {
      flush()
      if (depth <= base) continue
      if (depth === markDepth) {
        for (let j = markStart; j < items.length; j++) items[j].watermark = markStart + 1
        // 닫힌 태그 안의 반투명 글은 태그 없는 문구의 후보 수에서 뺀다.
        lastFaint = beforeMarkIndex; faintCount = beforeMarkCount
        markDepth = 0
      }
      depth--
    } else if (type === EV.FORM_BEGIN) {
      flush(); resetLastChars(); tciStack.push(tci); tci = freshTci()
      bases.push(base); base = depth
    } else if (type === EV.FORM_END) {
      flush(); resetLastChars(); tci = tciStack.pop() ?? freshTci()
      if (markDepth > base) markDepth = 0
      depth = base; base = bases.pop() ?? 0
    } else if (type === GLYPH) {
      const cp = ev[i + 1]!
      // 유니코드 없음(cp 0)은 pdf.js 처럼 글자 코드를 글자로(크레이트 shadow.rs 의 폭 셈과 같게). 이 글자로 quality 가 NEEDS_OCR 을 판정한다
      let u = cp === 0x110000 ? "\u0000" : cp > 0 ? String.fromCodePoint(cp) : cp < 0 ? strs[-cp - 1] ?? "" : String.fromCharCode(ev[i + 2]!)
      // Word 가 수학 글꼴의 보조 평면 글자(𝜇 U+1D707 등)를 낸 PDF 는 ToUnicode 에 글리프 하나를 같은 글자 두 번("𝜇𝜇")으로 적는다.
      // 한 번만 낸다("10 𝜇𝜇L" → "10 𝜇L", ODL 122). pdf.js·pdftotext 는 두 번 낸다
      if (u.length === 4 && u.codePointAt(0)! > 0xffff && u.slice(0, 2) === u.slice(2)) u = u.slice(0, 2)
      // 자리·배율은 pdf.js 셈 값(hayro 의 글 상태는 f32 라 끝자리가 다르다)
      const t = [ev[i + PJ]!, ev[i + PJ + 1]!, ev[i + PJ + 2]!, ev[i + PJ + 3]!, ev[i + PJ + 4]!, ev[i + PJ + 5]!]
      const x = t[4]!, y = t[5]!, endX = ev[i + PJ + 6]!, endY = ev[i + PJ + 7]!
      const fs = ev[i + PJ + 12]!, sd = ev[i + PJ + 13]!, sdx = ev[i + PJ + 14]!
      const scale = () => Math.hypot(ev[i + PJ + 8]!, ev[i + PJ + 9]!) * Math.hypot(ev[i + PJ + 10]!, ev[i + PJ + 11]!)
      if (tmLive) {
        const sc = scale()
        if (sc !== tci.scale) { tci.totalWidth += tci.width * tci.scale; tci.width = 0; tci.scale = sc }
        tmLive = false
      }
      // pdfjs getCharUnicodeCategory — 첫 글자가 공백이면 공백 글자, 서식 문자(\p{Cf})는 자리째 건너뛴다.
      // ToUnicode 가 U+0000 으로 매긴 글자(cp 0x110000)는 pdfjs 처럼 글자로 둔다
      const cat = SPECIAL_CHAR.exec(u)
      if (!u || cat?.[1]) {
        // 유니코드를 몰라 글자 코드를 글자로 썼는데 그 코드가 공백 문자다: 글자인지 공백인지 몰라 깨진 글자 수를 셀 수 없다. 바로 뒤 조각도
        // 단어의 뒷부분일 수 있다("Volume 14" 에서 "ume 14" 만 채워졌다)
        if (cp === 0) { skipped = true; if (item) item.ambiguous = true }
        saveLastChar(" "); continue
      }
      if (cat?.[3]) continue
      // pdfjs isZeroWidthDiacritic — 결합 문자(\p{Mn})는 자리 비교 없이 지금 조각에 붙이고 폭은 0 이다(크레이트 Pj::glyph 도 나아가지 않는다)
      // 유니코드를 몰라 글자 코드를 글자로 쓴 것(cp 0)은 코드가 우연히 결합 문자여도 제 폭이 있는 글자다("면담 및 시군" 의 "및" 이 폭 0 인 숨은 글로 빠졌다)
      const diacritic = cp !== 0 && !!cat?.[2]
      // pdfjs compareWithLastPosition 첫 검사: 글자 폭은 텍스트 공간 값 그대로 더한다(pdfjs 와 같은 셈).
      // 자리가 NaN 인 글자(행렬에 무한대가 섞여 ∞ − ∞ 가 된 자리)도 쪽 밖으로 본다: 비교가 모두 거짓이라 그냥 두면 NaN 조각이 읽기 순서를 흐트러뜨린다
      if (!diacritic && view.length === 4 && !(x + sd >= view[0]! && x <= view[2]! && y >= view[1]! && y <= view[3]!)) { offPage++; continue }
      // pdfjs compareWithLastPosition — 조각을 끊은 뒤에도 마지막 글자 끝자리(prevTransform)와 비교한다
      const prev = tci.prev
      if (!diacritic && prev && (x !== prev[4] || y !== prev[5])) {
        const [px, py, lx, ly] = unrotate(x, y, t, prev[4]!, prev[5]!, prev)
        const advanceX = (px - lx) / tci.scale, advanceY = Math.abs(py - ly)
        const o = Math.sign(tci.width), f = tci.fs
        if (advanceX < o * (f * NEGATIVE)) {
          if (advanceY > 0.5 * tci.height) eol(t)
          else { resetLastChars(); flush() }
        } else if (advanceY > tci.height) eol(t)
        else {
          if (advanceX <= o * (f * NOT_A_SPACE)) resetLastChars()
          if (advanceX <= o * (f * TRACKING)) {
            if (shouldAddWhitespace()) { resetLastChars(); flush(); pushWhitespace(Math.abs(advanceX)) }
            else { tci.width += advanceX; if (item && f) item.tight = Math.max(item.tight, o * advanceX / f) }
          } else if (o * (f * IN_FLOW_MIN) <= advanceX && advanceX <= o * (f * IN_FLOW_MAX)) {
            if (item) {
              // 가장 최근 글자는 lastPos 의 다음 자리에 있다(saveLastChar). 공백 글리프가 있던 자리는 친 공백이라 빼고 글자 틈만 적는다
              if (last[(lastPos + 1) % 2] !== " ") {
                const [sx] = unrotate(item.t[4]!, item.t[5]!, t, 0, 0, prev)
                ;(item.gaps ??= []).push(item.str.length, lx - sx, px - sx)
              }
              resetLastChars(); item.str.push(" ")
            }
            if (!item) { resetLastChars(); pushWhitespace(Math.abs(advanceX)) }
            else tci.width += advanceX
          } else {
            flush(); resetLastChars(); pushWhitespace(Math.abs(advanceX))
          }
          if (advanceY > tci.height * VERTICAL_SHIFT) flush()
        }
      }
      // pdfjs ensureTextContentItem — 조각을 열 때 자리·높이·배율·문턱(글자 크기)을 잡는다
      if (!item) {
        item = { str: [], t, fontName: font ?? "", tight: 0 }
        visibility = ev[i + 13]!
        // 공백·쪽 밖 글리프 때문에 가림 검사가 일찍 끝나지 않게 실제 글 조각의 시작점을 쓴다.
        if (!items.length) underlayStart = i
        else if (underlayCount > 0 && !coverEnd && visibility !== 4) {
          // 보이지 않는 OCR 글을 먼저 쓰고 그 위에 스캔을 올리기도 한다. 이때는 쪽 끝까지 가림을 본다.
          coverEnd = visibility === 1 ? ev.length : i
        }
        // FONT_KEY가 쪽 안의 자원 이름을 글꼴 객체 열쇠로 바꾼 경우에만 다른 쪽과 대조한다.
        if (visibility === 2) frontLabel = !!font && !!res && font !== `hy_${res}`
        tci.fontName = item.fontName; tci.width = tci.totalWidth = 0; tci.height = Math.hypot(t[2]!, t[3]!); tci.scale = scale(); tci.fs = fs
      } else if (visibility !== ev[i + 13]) visibility = 0
      if (skipped) { item.ambiguous = true; skipped = false }
      tci.width += sdx
      // 폭이 0 인 글자는 끝자리(prevTransform)를 바꾸지 않는다
      if (sdx) tci.prev = [t[0]!, t[1]!, t[2]!, t[3]!, endX, endY]
      if (saveLastChar(u)) item.str.push(" ")
      // 객체 번호가 없는 폰트는 다른 폼의 폰트와 열쇠(자원 이름)가 겹칠 수 있어 기록하지 않는다
      if ((cp === 0 || LOST_CHAR.test(u)) && font !== `hy_${res}`) {
        ;(item.lost ??= []).push([item.str.length, ev[i + 2]!, t[4]!, endX])
        // 숨긴 글을 채우면 숨긴 글 알림(invisible.ts)이 본문에서 그 글을 찾지 못한다. 짙은 바탕 위의 흰 글자도 숨긴 글과 가르지 않고 뺀다
        if (glyphInvisibility(ev, i)) item.ambiguous = true
      }
      item.str.push(u)
    } else if (frontLabel && (type === EV.PATH || type === EV.IMAGE)) frontLabel = false
  }
  flush()
  // 본문 방향으로 세워 문구를 판정하되 가림·글리프 복원이 끝날 때까지 원 좌표를 유지한다.
  const turn = uprightTurn(items, ((rotate % 360) + 360) % 360, view, stamps)
  if (stamps) for (const it of stamps) {
    const t = turn ? turnedTransform(it.transform, turn) : it.transform
    if (t[1] !== 0 && !it.watermark) it.watermark = true
  }
  const page: PageText = { items, fonts, fontNames, offPage, view, rotate, turn }
  if (!faintCount && !mediumCount) {
    if (!underlayCount || !coverEnd) return page
    const mark = diagonalLabel(items, 0, lastUnderlay, underlayCount)
    const upright = turn ? [0, 0, turn.width, turn.height] : view
    if (mark && !mark.nearAxis && crossesProse(mark, items, upright, turn, true) && !coveredUnderlay(mark, ev, underlayStart, coverEnd)) {
      page.labelIfUnlinked = mark
    }
    return page
  }

  const mark = faintCount ? diagonalLabel(items, firstFaint, lastFaint, faintCount)
    : diagonalLabel(items, firstMedium, lastMedium, mediumCount)
  if (!mark) return page
  const upright = turn ? [0, 0, turn.width, turn.height] : view
  if (!faintCount || mark.nearAxis) {
    const crossing = diagonalPlacement(mark, items, upright, turn, true) === "crossing"
    page.labelIfUnlinked = crossing ? mark : undefined
    return page
  }
  if (loneScanLabel(mark, items, upright, turn, pageNumber)) {
    page.scanLabel = mark
    return page
  }
  const placement = diagonalPlacement(mark, items, upright, turn)
  // 본문 두 줄을 직접 가른 마지막 한 조각만 바로 다음 쪽의 빈 곳에 다시 찍힌 문구의 근거로 쓴다.
  if (diagonals && frontLabel && mark.first === mark.last && mark.last === items.length - 1 &&
      (placement === "crossing" || placement === "blank") && mark.str.length <= MAX_REPEATED_LABEL_CHARS) {
    const key = JSON.stringify([view, rotate, !!turn, mark.transform, mark.width, mark.fontName, mark.str])
    if (placement === "crossing") diagonals.set(pageNumber + 1, key)
    else if (diagonals.get(pageNumber) === key) page.labelIfUnlinked = mark
  }
  if (placement === "crossing" || placement === "body") {
    for (let j = mark.first; j <= mark.last; j++) items[j].watermark = "inferred"
  }
  return page
}
