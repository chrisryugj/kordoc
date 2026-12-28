import type { OcrChar } from "../types.js"
import { type InkStats, type Span, grayCrop, inkMap, inkStats, spans } from "./line-split.js"
import type { Box } from "./crop.js"

/** at는 UTF-16 문자열 위치, left/right는 현재 좌표계의 x 구간이다. */
export interface OcrTextGap { at: number; left: number; right: number }

const evidence = new WeakMap<object, { text: string; gaps: OcrTextGap[] }>()
const NO_GAPS: OcrTextGap[] = []

export function rememberOcrTextGaps(item: { text: string }, gaps: OcrTextGap[]): void {
  if (gaps.length) evidence.set(item, { text: item.text, gaps })
}

export function ocrTextGaps(item: { text: string }): OcrTextGap[] {
  const saved = evidence.get(item)
  return saved?.text === item.text ? saved.gaps : NO_GAPS
}

export function copyOcrTextGaps(source: { text: string }, target: { text: string }, scale = 1, offsetX = 0): void {
  const gaps = ocrTextGaps(source)
  if (source.text !== target.text) return
  rememberOcrTextGaps(target, scale === 1 && offsetX === 0 ? gaps : gaps.map(g => ({ ...g, left: g.left * scale + offsetX, right: g.right * scale + offsetX })))
}

/** CTC 위치로 이웃 글자를 찾고, 실제 pixel의 빈 구간만 분리 근거로 보존한다. */
export function findOcrTextGaps(rgba: Uint8Array, pageW: number, box: Box, read: string, text: string, steps: number[], stepPx: number): OcrTextGap[] {
  const { x, w, h } = box, chars = [...read], min = Math.max(3, h * 0.25)
  if (read.replace(/\s/g, "") !== text.replace(/\s/g, "") || chars.length !== steps.length) return []
  // 글자마다 앞 글자 자리에서 제 자리까지의 구간 — 틈은 구간보다 넓을 수 없으므로 좁은 구간은 픽셀을 보지 않는다
  const places = steps.filter((_, i) => /\S/.test(chars[i])).map(step => (step + 0.5) * stepPx)
  const slots = [...text.matchAll(/\S/gu)].map(({ index }, i) => ({ at: index, from: Math.max(0, Math.floor(places[i - 1]) + 1), end: Math.min(w, Math.ceil(places[i])) })).filter(s => s.end - s.from >= min)
  if (!slots.length) return []
  const gray = grayCrop(rgba, pageW, box), ink = inkStats(gray)
  if (!ink.darkInk || ink.contrast < 35) return []
  // 상자에 걸친 칸 괘선 행은 글자 사이 빈 열을 모두 막는다 — 빼고 센다(통계표 "4,280 (100.0)" 칸 위아래 실선·점선). 실선은 폭의 85%,
  // 점선(점 사이가 비어 40% 안팎)은 상자 위아래 1/4 띠에서 35% 넘게 잉크인 행 — 글자 획 행은 띠 안에서 30% 를 잘 안 넘는다
  const { on, cols, rows } = inkMap(gray, w, h, ink), lines = [...rows.keys()].filter(y => rows[y] > w * (y < h * 0.25 || y >= h * 0.75 ? 0.35 : 0.85))
  return slots.flatMap(({ at, from, end }) => {
    const blank = spans(end - from, k => cols[from + k] - lines.filter(y => on(from + k, y)).length <= Math.max(1, Math.floor(h * 0.03)))
    const [a, b] = blank.reduce<Span>((m, s) => (s[1] - s[0] > m[1] - m[0] ? s : m), [0, 0])
    return b - a >= min ? [{ at, left: x + from + a, right: x + from + b }] : []
  })
}

/** 낱말 사이로 보는 빈 폭: 그 줄 자간보다 글자 높이의 이만큼 넘게 벌어진 자리 (글자층 PDF 70쪽에서 놓친 빈칸 759곳을 넣고 15곳을 잘못 넣었다. 0.24 는 56곳) */
const WORD_GAP = 0.28
/** 전각 괄호·따옴표 바깥쪽은 글자 안이 반 칸 비어 있어 이만큼 벌어져야 한다 */
const BRACKET_GAP = 0.65
/** 줄 자간을 그 줄에서 잴 한글 이웃 쌍의 최소 수 */
const MIN_PAIRS = 5
/** 가운뎃점·붙임표·빗금은 글자 폭 안이 비고, 쉼표·닫는 괄호는 앞 글자에, 여는 괄호는 뒤 글자에 붙여 쓴다 */
const TIGHT = "·ㆍ•‧/~\\-–—_=+*…′″→←", NO_SPACE_AFTER = new RegExp(`[${TIGHT}‘“'"(\\[「『【〈《]`), NO_SPACE_BEFORE = new RegExp(`[${TIGHT}’”'".,:;)\\]」』】〉》]`)
const OPENING = /[‘“「『【〈《]/, CLOSING = /[’”」』】〉》]/, HANGUL = /[가-힣]/

/** 모델이 읽은 글자 사이의 빈 폭. chars: 빈칸 아닌 글자, blank[k]: k 번째 글자 앞의 가장 넓은 빈 열 구간 ÷ 글자 높이, own: 이 줄의 자간(짧은 줄은 없음) */
export interface LetterGaps { chars: string[]; blank: number[]; own?: number }
const pairAt = (chars: string[], k: number) => k > 0 && HANGUL.test(chars[k - 1]) && HANGUL.test(chars[k])

/** 줄 그림에서 글자 사이의 빈 폭을 잰다. 자간은 한글 이웃 쌍의 아래쪽 4분위다. 줄마다 0~0.2 로 달라 고정값으로는 낱말 사이를 못 가른다 */
export function measureLetterGaps(gray: Uint8Array, { w, h }: Box, ink: InkStats, read: string, steps: number[], stepPx: number): LetterGaps | undefined {
  const all = [...read], idx = [...all.keys()].filter(i => all[i].trim()), chars = idx.map(i => all[i])
  if (all.length !== steps.length || !ink.darkInk || ink.contrast < 35 || !HANGUL.test(read)) return undefined
  const { on, cols, rows } = inkMap(gray, w, h, ink), lines = [...rows.keys()].filter(y => rows[y] > w * 0.85), inked = [...rows.keys()].filter(y => rows[y] > Math.max(1, w * 0.01) && rows[y] <= w * 0.85)
  if (!inked.length) return undefined
  // 줄 끝 여백은 글자 사이가 아니다
  let last = w - 1
  while (last > 0 && !cols[last]) last--
  const place = idx.map(i => (steps[i] + 0.5) * stepPx), height = inked[inked.length - 1] + 1 - inked[0]
  const blank = chars.map((_, k) => {
    const from = k ? Math.max(0, Math.floor(place[k - 1])) : 0, end = k ? Math.min(last + 1, Math.ceil(place[k])) : 0
    return spans(Math.max(0, end - from), x => cols[from + x] - lines.filter(y => on(from + x, y)).length <= Math.floor(h * 0.02)).reduce((m, [p, q]) => Math.max(m, q - p), 0) / height
  })
  const pairs = blank.filter((_, k) => pairAt(chars, k)).sort((x, y) => x - y)
  return { chars, blank, ...(pairs.length >= MIN_PAIRS && { own: pairs[pairs.length >> 2] }) }
}

/**
 * 인식 모델이 빠뜨린 띄어쓰기: 낱말 사이만큼 벌어진 자리를 text 의 글자(코드 포인트) 순번으로 낸다. 그 글자 앞에 빈칸이 들어간다.
 * 빈칸은 모델이 읽는 글자 가운데 하나라 양쪽 맞춤 줄이나 스캔에서 자주 빠졌다("이협약은충남대학교병원"). usual: 쪽 줄들의 자간 가운데 값으로, 짧은
 * 줄에만 쓴다. 짧은 줄의 한글이 모두 벌어졌으면 자간을 넓힌 제목("목 차")이라 넣지 않는다. text 는 기호를 되살린 글이라 앞뒤 같은 글자로 자리를 맞춘다
 */
export function wordSpaces({ chars: a, blank, own }: LetterGaps, text: string, usual?: number): number[] {
  const base = own ?? usual, out = [...text], at = [...out.keys()].filter(i => out[i].trim()), b = at.map(i => out[i])
  if (base === undefined || (own === undefined && !blank.some((v, k) => pairAt(a, k) && v < base + WORD_GAP / 2))) return []
  let head = 0, tail = 0
  while (head < a.length && a[head] === b[head]) head++
  while (tail < a.length && tail < b.length && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  return a.flatMap((_, k) => {
    const j = !k ? 0 : a.length === b.length || k < head ? k : k > a.length - tail ? k + b.length - a.length : 0
    if (!j || at[j] - at[j - 1] > 1) return []
    const [p, q] = [b[j - 1], b[j]], need = CLOSING.test(p) || OPENING.test(q) ? BRACKET_GAP : WORD_GAP
    // 줄 머리 붙임표는 글머리다
    if (blank[k] < base + need || (NO_SPACE_AFTER.test(p) && !(j === 1 && p === "-")) || NO_SPACE_BEFORE.test(q) || /\d\d/.test(p + q)) return []
    return [at[j]]
  })
}

/** 줄 글에 빈칸을 넣고(before: 글자 순번), 글자별 정보와 빈 구간의 글자 위치도 함께 옮긴다. 넣은 빈칸의 신뢰도는 앞뒤 글자 가운데 낮은 값이다 */
export function spaceItem(item: { text: string; chars?: OcrChar[] }, before: number[]): void {
  if (!before.length) return
  const cps = [...item.text], offset = before.map(i => cps.slice(0, i).join("").length), gaps = ocrTextGaps(item)
  item.text = cps.map((c, i) => before.includes(i) ? " " + c : c).join("")
  rememberOcrTextGaps(item, gaps.map(g => ({ ...g, at: g.at + offset.filter(o => o <= g.at).length })))
  if (item.chars) item.chars = item.chars.flatMap((c, i, list) => {
    if (!before.includes(i)) return [c]
    const p = list[i - 1], x = p.box.x + p.box.w
    return [{ text: " ", box: { ...c.box, x, w: Math.max(0, c.box.x - x) }, confidence: Math.min(p.confidence, c.confidence) }, c]
  })
}
