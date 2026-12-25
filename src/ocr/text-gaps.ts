import { type Span, grayCrop, inkMap, inkStats, spans } from "./line-split.js"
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
