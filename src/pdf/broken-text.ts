/**
 * 텍스트층이 대부분 멀쩡한 쪽에서 유니코드를 모르는 글자만 OCR 로 채운다 (ocr: true·OcrProvider).
 *
 * 폰트 하나만 ToUnicode 가 없거나 숫자만 대체 문자(U+FFFD)로 매핑한 PDF 가 있다("위스키 700ml" → "위스키 ���ml"). 쪽 판정(quality.ts)은
 * 깨진 글자가 5% 이상이어야 쪽 전체를 OCR 로 읽으므로 그 아래면 글자를 잃는다. 여기서는 그런 쪽의 깨진 글자가 든 조각만 이미지로 잘라
 * 읽고, 같은 폰트의 같은 글자 코드는 같은 글자라는 점으로 읽은 글자를 확인해 채운다.
 */

import type { LineRead, LineRegion, RegionReader } from "../ocr/pdf-ocr.js"
import type { ParseWarning } from "../types.js"
import { BLANK_GLYPH, BLANK_MAX, BLANK_MIN, computePageQuality, isBlankGlyph, type PageQuality } from "./quality.js"
import type { PdfTextItem } from "./text-line.js"

/** 깨진 글자가 이 비율 이상인 쪽은 채우지 않는다. 앞뒤로 맞춰 볼 글자가 모자란다. 공개 PDF 1,118개에서 깨진 글자가 있는 쪽은 절반이 5% 아래, 3분의 1이 50% 위다 */
const MAX_LOST_SHARE = 0.2
/** 깨진 글자 앞뒤로 맞춰 볼 남은 글자 수. 조각 전체를 맞추면 다른 단어 한 글자만 잘못 읽어도 못 채운다 */
const CONTEXT = 3
/** 이웃 조각으로 볼 거리 (글자 크기 배) */
const NEAR = 0.3
/** 앞뒤로 살펴볼 위치 수, 읽을 조각의 길이, 쪽마다의 조각 수 상한. 조작한 PDF 가 정규식 길이와 OCR 호출 수를 키우지 못하게 한다 */
const MAX_REACH = 16, MAX_LENGTH = 500, MAX_TEXTS = 200
/** 문서마다 읽을 조각 수 상한. 공개 PDF 1,118개에서 가장 많은 문서가 79쪽 887개다. 쪽마다의 상한만으로는 27KB PDF 가 OCR 을 4,000번 부른다 */
const MAX_DOC_TEXTS = 1000

export interface BrokenText {
  item: PdfTextItem
  str: string
  /** 깨진 글자: str 의 위치 → 글자 코드 */
  lost: Map<number, number>
  /** 잘라 읽을 영역 (PDF 좌표, 아래가 0) */
  region: LineRegion
  /** 바로 옆에 붙은 조각. 그 글자가 잘라 낸 이미지에 끼어들 수 있다 */
  left?: PdfTextItem
  right?: PdfTextItem
}

/** 글리프 이름·윤곽으로 되살리는 단계를 지난 뒤에도 깨져 있는 글자 */
function lostIn({ str, lost }: PdfTextItem): Map<number, number> {
  const out = new Map<number, number>()
  if (!lost?.ambiguous && lost?.text.length === str.length) lost.at.forEach((k, n) => { if (str[k] === lost.text[k]) out.set(k, lost.codes[n]!) })
  return out
}

/** OCR 로 읽을 조각. 홀로 있거나 글 앞에 붙은 기호 하나(글머리표)는 읽지 않되, 깨진 조각에 붙어 있으면 그 글의 일부라 읽는다("−" + "2.5") */
export function brokenTexts(items: PdfTextItem[]): BrokenText[] {
  const found: Array<{ item: PdfTextItem; lost: Map<number, number> }> = []
  let chars = 0, broken = 0
  for (const item of items) {
    chars += item.str.replace(/[\s\u2065\u1fff]/g, "").length
    const lost = lostIn(item), [a, b, c, d] = item.transform as [number, number, number, number]
    broken += lost.size
    if (lost.size && !b && !c && a > 0 && d > 0 && item.str.length <= MAX_LENGTH && !(lost.size === 1 && lost.has(0) && item.str.length > 1)) found.push({ item, lost })
  }
  if (broken >= chars * MAX_LOST_SHARE || found.length > MAX_TEXTS) return []
  return found.flatMap(({ item, lost }) => {
    const [x, y, d] = [item.transform[4]!, item.transform[5]!, item.transform[3]!], end = x + item.width
    const beside = (edge: number) => items.find(o => o !== item && !!o.str.trim() && Math.abs(o.transform[5]! - y) < d / 2 &&
      o.transform[4]! < edge + d * NEAR && o.transform[4]! + o.width > edge - d * NEAR)
    const left = beside(x), right = beside(end)
    if (item.str.length === 1 && ![left, right].some(o => o && lostIn(o).size)) return []
    // 위아래는 글자가 다 들어오게, 좌우는 이웃 조각의 글자가 끼지 않게 자른다
    const region = { x1: x - d * 0.05, y1: y - d * 0.25, x2: end + d * 0.05, y2: y + d, glyphs: item.lost!.spans }
    return [{ item, str: item.str, lost, region, left, right }]
  })
}

/** 깨진 글자의 폭(1/1000em) */
const widths = ({ item }: BrokenText): number[] => item.lost!.spans.map(([x1, x2]) => (x2 - x1) / item.transform[3]! * 1000)

/**
 * 아무것도 그려지지 않은 깨진 글자는 공백으로 정한다. OCR 이 공백으로 읽었다는 것만으로는 글자를 빠뜨린 것과 구분하지 못한다.
 * 글자만큼 넓은 자리도 비어 있는 폰트는 렌더러가 그리지 못한 것(파일이 없는 폰트)이라 쓰지 않는다
 */
function withBlanks(broken: BrokenText[], reads: LineRead[]): BrokenText[] {
  const undrawn = new Set(broken.filter((b, i) => widths(b).some((w, n) => w > BLANK_MAX && reads[i]!.blank[n])).map(b => b.item.fontName))
  return broken.map((b, i) => {
    if (undrawn.has(b.item.fontName)) return b
    const str = b.str.split(""), lost = new Map(b.lost), at = b.item.lost!.at
    widths(b).forEach((w, n) => {
      if (reads[i]!.blank[n] && w >= BLANK_MIN && w <= BLANK_MAX && /[\p{Cc}\ufffd]/u.test(str[at[n]!]!) && lost.delete(at[n]!)) str[at[n]!] = BLANK_GLYPH
    })
    return { ...b, str: str.join(""), lost }
  })
}

/** 글자가 모두 깨진 조각. 앞뒤로 맞춰 볼 글자가 없다 */
const isWhole = ({ str, lost }: BrokenText): boolean => str.split("").every((ch, k) => lost.has(k) || !ch.trim() || isBlankGlyph(ch.charCodeAt(0)))

/** 같은 글자로 볼 닮은 글자. OCR 이 폰트에 따라 바꿔 읽는다 */
const ALIKE = [/^[0Oo]$/, /^[1lI|]$/, /^[xX×]$/, /^['`‘’´]$/, /^["“”]$/, /^[-‐–—−]$/]
const isSame = (a: string, b: string): boolean => a === b || ALIKE.some(set => set.test(a) && set.test(b))

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")

/**
 * 읽은 글에서 깨진 위치마다 들어갈 글자. 이어진 깨진 글자 앞뒤의 남은 글자가 읽은 글의 한 곳에만 맞고, 글자 수도 같을 때만 낸다.
 * 숫자 한 자리를 빠뜨리고 읽은 글이 그럴듯한 다른 수가 되지 않게 한다("��%" 를 "5%" 로 읽으면 쓰지 않는다).
 * sure 가 false 면 이웃 조각의 글자일 수 있다. 이웃 조각의 맞닿은 글자와 같으면 아예 버린다("A" 옆의 "˚" 를 "A" 로 읽음)
 */
function readChars({ str: text, lost, left, right }: BrokenText, read: string): Map<number, { ch: string; sure: boolean }> {
  const str = text.replace(/[\u2065\u1fff]/g, " ")
  const out = new Map<number, { ch: string; sure: boolean }>(), seen = read.normalize("NFC").replace(/\s+/g, " ").trim()
  const kept = (k: number) => !lost.has(k) && !!str[k]?.trim()
  for (let from = 0; from < str.length; from++) {
    if (!lost.has(from)) continue
    let to = from
    while (lost.has(to + 1)) to++
    let a = from, b = to
    for (let n = 0; a > 0 && n < CONTEXT && from - a < MAX_REACH;) if (kept(--a)) n++
    for (let n = 0; b < str.length - 1 && n < CONTEXT && b - to < MAX_REACH;) if (kept(++b)) n++
    let pattern = a === 0 ? "^" : ""
    for (let k = a; k <= b; k++) {
      if (lost.has(k)) pattern += k >= from && k <= to ? "(\\S)" : "\\S"
      // OCR 은 숫자 앞 공백을 자주 빠뜨린다
      else if (!str[k]!.trim()) pattern += k > a && str[k - 1]!.trim() ? " ?" : ""
      else pattern += (k > a && kept(k - 1) ? " ?" : "") + escape(str[k]!)
    }
    const found = [...seen.matchAll(new RegExp(pattern + (b === str.length - 1 ? "$" : ""), "gu"))].map(m => m.slice(1))
    const first = from === 0 ? left?.str.trim().at(-1) : undefined, last = to === str.length - 1 ? right?.str.trim()[0] : undefined
    if (found.length === 1 && found[0]![0] !== first && found[0]!.at(-1) !== last) found[0]!.forEach((ch, n) => out.set(from + n, { ch, sure: !first && !last }))
    from = to
  }
  return out
}

/** 채운 조각 글, 채운 글자 수, 깨진 채 남은 글자 수 */
export interface FilledText { text: string; filled: number; left: number }

/**
 * 한 쪽의 깨진 글자를 읽은 글로 채운 조각 글. 같은 폰트의 같은 글자 코드를 읽은 글자 가운데 절반을 넘는 것만 쓴다(조각마다 한 표).
 * 이웃 글자가 끼어든 조각("국내�" 를 "국내유" 로 읽음)은 읽을 때마다 글자가 달라 빠진다. 다른 조각에는 두 조각 이상이 같게 읽은 글자만 채운다.
 * 통째로 깨진 조각에서 읽은 글자는 확인할 앞뒤 글자가 없어, 앞뒤가 맞은 조각의 표가 있으면 그쪽을 따른다. 다른 숫자·영문자로 읽히기 쉬운
 * 숫자·영문자는 남은 글자가 있는 조각에 쓰지 않는다(수식의 "α"·"–" 는 쓴다).
 * 숫자를 한 조각만 낮은 확신도로 읽었으면 쓰지 않는다.
 * 통째로 깨진 조각은 일부만 채우면 그럴듯한 다른 글이 되어("−2.5" → "M2.5") 붙어 있는 조각까지 다 채울 수 있을 때만 채운다
 */
export function fillBrokenTexts(texts: BrokenText[], reads: LineRead[]): FilledText[] {
  const broken = withBlanks(texts, reads), key = (b: BrokenText, k: number) => `${b.item.fontName}|${b.lost.get(k)}`
  // 통째로 깨진 여러 글자를 낮은 확신도로 읽은 것은 쓰지 않는다(수식의 큰 괄호 ")]}" 를 "(ci" 로 읽음)
  const own = broken.map((b, i) => reads[i]!.weak && b.lost.size > 1 && isWhole(b) ? new Map<number, { ch: string; sure: boolean }>() : readChars(b, reads[i]!.text))
  // 유니코드가 없어도 글자 코드가 유니코드와 같은 폰트가 있다. 읽은 글자와 같으면 멀쩡한 글이라 OCR 로 고치지 않는다
  const intact = new Set(broken.filter((b, i) => [...own[i]!].some(([k, { ch }]) => isSame(ch, b.str[k]!))).map(b => b.item.fontName))
  const agreed = new Map<string, { ch: string; n: number; checked: boolean }>()
  for (const checked of [false, true]) {
    const votes = new Map<string, Map<string, { by: Set<number>; sure: boolean }>>()
    broken.forEach((b, i) => {
      if (isWhole(b) === checked) return
      for (const [k, { ch, sure }] of own[i]!) {
        const seen = votes.get(key(b, k)) ?? new Map<string, { by: Set<number>; sure: boolean }>(), vote = seen.get(ch) ?? { by: new Set<number>(), sure: false }
        vote.by.add(i); vote.sure ||= sure
        votes.set(key(b, k), seen.set(ch, vote))
      }
    })
    for (const [k, seen] of votes) {
      const total = [...seen.values()].reduce((sum, { by }) => sum + by.size, 0)
      agreed.delete(k)
      for (const [ch, { by, sure }] of seen) if (by.size * 2 > total && (sure || by.size > 1)) agreed.set(k, { ch, n: by.size, checked })
    }
  }
  const filled = new Map<PdfTextItem, FilledText>(), open = new Set<PdfTextItem>()
  broken.forEach((b, i) => {
    let n = texts[i]!.lost.size - b.lost.size, left = 0 // 공백으로 정한 글자도 채운 것이다
    const text = b.str.split("").map((ch, k) => {
      if (!b.lost.has(k) || intact.has(b.item.fontName) && /[^\p{Cc}\ufffd]/u.test(ch)) return ch
      const got = agreed.get(key(b, k))
      // 인식 사전에 없는 화살표("⇨")는 부등호로 읽힌다
      if (got && !/[<>]/.test(got.ch) && !(got.n === 1 && reads[i]!.weak && /[0-9]/.test(got.ch)) && (got.n > 1 && (got.checked || isWhole(b) || !/[0-9A-Za-z]/.test(got.ch)) || own[i]!.get(k)?.ch === got.ch)) {
        if (got.ch !== ch) n++
        return got.ch
      }
      left++
      return ch
    }).join("")
    filled.set(b.item, { text, filled: n, left })
    if (left) open.add(b.item)
  })
  const whole = broken.filter(isWhole)
  // 읽지 않기로 한 조각(글머리표)도 깨진 채 남는다
  const unread = (o: PdfTextItem | undefined) => !!o && (open.has(o) || !filled.has(o) && lostIn(o).size > 0)
  for (let grown = true; grown;) {
    grown = false
    for (const b of whole) if (!open.has(b.item) && (unread(b.left) || unread(b.right))) { open.add(b.item); grown = true }
  }
  broken.forEach((b, i) => { if (isWhole(b) && open.has(b.item)) filled.set(b.item, { text: b.item.str, filled: 0, left: texts[i]!.lost.size }) })
  return broken.map(b => filled.get(b.item)!)
}

/** 문서 하나의 깨진 글자를 쪽마다 채우고, 채운 글자 수와 못 읽은 이유를 모은다 */
export class BrokenTextFiller {
  private reader?: RegionReader
  private unfilled?: PageQuality[]
  private texts = 0
  private stopped = false
  private readonly pages = new Map<number, { filled: number; left: number; error?: string }>()

  /** judge 는 채우지 않고 읽은 문서의 쪽 판정. 깨진 글자가 있는 문서에서만 한 번 부른다 */
  constructor(private readonly open: () => Promise<RegionReader>, private readonly judge: () => Promise<PageQuality[]>) {}

  /**
   * 조각의 글을 제자리에서 채우고, 채운 쪽이면 채우기 전의 쪽 판정을 돌려준다. 채운 글로 판정하면 글자 수가 달라져(목차의 점선이 빠지고, 겹쳐
   * 찍은 글이 남는다) 쪽 전체를 OCR 로 읽을지가 바뀐다. 채우다 실패해도 텍스트층은 그대로 남는다
   */
  async fill(page: number, items: PdfTextItem[]): Promise<PageQuality | undefined> {
    const broken = this.stopped ? [] : brokenTexts(items)
    // 조각으로 세어 이미 많이 깨진 쪽은 채워도 일부만 바뀐다("에 대하여" 가 "에에 대/" 로 나왔다)
    if (!broken.length || computePageQuality(page, items.map(it => it.str).join("")).needsOcr) return undefined
    try {
      const quality = (this.unfilled ??= await this.judge()).find(q => q.page === page)
      if (!quality || quality.needsOcr) return undefined
      if (this.texts + broken.length > MAX_DOC_TEXTS) throw new Error(`문서마다 ${MAX_DOC_TEXTS}곳까지만 읽습니다`)
      this.texts += broken.length
      this.reader ??= await this.open()
      const reads = await this.reader.read(page, broken.map(b => b.region)), texts = fillBrokenTexts(broken, reads)
      const sum = (n: (t: FilledText) => number) => texts.reduce((total, t) => total + n(t), 0), error = reads.find(r => r.error)?.error
      this.stopped = this.reader.stopped
      this.pages.set(page, { filled: sum(t => t.filled), left: sum(t => t.left), error: error && this.stopped ? `${error} (뒤 쪽도 읽지 않습니다)` : error })
      broken.forEach(({ item }, i) => { item.str = texts[i]!.text })
      return quality
    } catch (e) { // 의존성·모델이 없거나 상한에 닿았으면 뒤 쪽도 같다
      this.stopped = true
      this.pages.set(page, { filled: 0, left: 0, error: `${e instanceof Error ? e.message : String(e)} (뒤 쪽도 읽지 않습니다)` })
      return undefined
    }
  }

  /** 쪽마다 하나. 쪽 전체를 OCR 글로 바꾼 쪽(replaced)은 채운 글자가 남지 않아 뺀다. 텍스트층은 그대로라 못 읽은 것은 OCR_FAILED 가 아니다 */
  warnings(replaced: Set<number>): ParseWarning[] {
    return [...this.pages].filter(([page]) => !replaced.has(page)).flatMap(([page, { filled, left, error }]) => [
      ...(filled ? [{ page, message: `페이지 ${page}: 유니코드를 모르는 글자 ${filled}개를 OCR 로 채웠습니다${left ? ` (${left}개는 깨진 채 남음)` : ""}`, code: "OCR_APPLIED" as const }] : []),
      ...(error ? [{ page, message: `페이지 ${page}: 깨진 글자를 OCR 로 읽지 못해 텍스트층 그대로 둡니다: ${error}`, code: "OCR_FALLBACK" as const }] : []),
    ])
  }

  close(): void {
    this.reader?.close()
    this.reader = undefined
  }
}
