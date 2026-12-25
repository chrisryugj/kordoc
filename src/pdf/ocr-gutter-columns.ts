/**
 * OCR 괘선 표의 빈칸 열 — 통계표는 열 묶음 경계에만 세로선을 긋고 묶음 안 열(합계출산율·기대수명·국내순이동)은 빈칸으로만 가른다.
 * 격자 칸 하나에 세 열 값이 "0.64 84.8 -107" 로 붙어 열이 모자랐다(시도별 장래인구추계 가정치 22열 → 8열).
 *
 * 격자 열마다 숫자 값이 픽셀 빈 구간(ocrTextGaps)이나 따로 읽힌 상자로 갈린 글줄을 모아, 서로 다른 글줄 둘 이상이 같이 비운 x 를 찾는다.
 * 그 x 를 가로지르는 글(묶음 제목 "중위 추계" 등)이 없는 격자 행 범위에만 가상 세로선을 긋는다 — 묶음 제목은 위 칸에서 칸 합침으로 남는다.
 */

import type { LineSegment, TableGrid } from "./line-types.js"
import type { NormItem } from "./text-line.js"
import { ocrTextGaps } from "../ocr/text-gaps.js"
import { commonGap, OCR_GROUPED_NUMBER } from "./ocr-column-cuts.js"

/** 값 토큰 — 수(쉼표·소수점·백분율·부호), 괄호 친 수(구성비·증감률 "(1.7)"), 빈 값 표지(-) */
const isValue = (text: string) => /^(?:\(?[+-]?\d+(?:[,.]\d+)*%?\)?|[-–—])$/.test(text)

/** 이음매가 수 하나의 안이다("1," 뒤 "234", "4,1" 뒤 "11"). 온전한 수 뒤의 수는 이웃 열의 값이다(인식기가 값 사이 공백을 빠뜨린 "0.71.0") */
const inNumber = (left: string, right: string) => /(?:\d[,.]|,\d{1,2})$/.test(left) && /^\d/.test(right) || /\d$/.test(left) && /^[,.]\d/.test(right)

/** glued: 앞 토큰과 사이에 공백이 없던 글 */
interface Span { left: number; right: number; text: string; estimated?: true; glued?: boolean }

const centerIn = (it: NormItem, b: TableGrid["bbox"]) =>
  it.x + it.w / 2 > b.x1 && it.x + it.w / 2 < b.x2 && it.y + it.h / 2 > b.y1 && it.y + it.h / 2 < b.y2

/** 상자 하나를 픽셀 빈 구간에서 가른 토큰 구간 */
function itemSpans(it: NormItem, evidence = ocrTextGaps(it)): Span[] {
  const gaps = evidence.filter(g => g.left > it.x && g.right < it.x + it.w).sort((a, b) => a.at - b.at)
  return Array.from({ length: gaps.length + 1 }, (_, i) => {
    const from = gaps[i - 1]?.at ?? 0
    return { left: gaps[i - 1]?.right ?? it.x, right: gaps[i]?.left ?? it.x + it.w, text: it.text.slice(from, gaps[i]?.at).trim(), glued: from > 0 && !/\s/.test(it.text.slice(from - 1, from + 1)) }
  })
}

/** 격자의 가상 세로선 — 그 격자의 칸 뽑기(칸 합침)에만 쓴다. 쪽 전역 세로선에 넣으면 틀·프로즈 상자 판정이 흔들린다 */
export const GRID_GUTTERS = new WeakMap<TableGrid, LineSegment[]>()

/** 격자마다 그을 가상 세로선 (없는 격자는 빠진다) */
export function ocrGutterVerticals(grids: TableGrid[], items: NormItem[]): Map<TableGrid, LineSegment[]> {
  const out = new Map<TableGrid, LineSegment[]>()
  for (const grid of grids) {
    const box = grid.bbox
    // 다른 격자를 품은 틀(쪽 테두리 상자)은 표가 아니다 — 안쪽 격자가 맡는다
    if (grid.cells || grids.some(({ bbox: b }) => b !== box && b.x1 >= box.x1 - 1 && b.x2 <= box.x2 + 1 && b.y1 >= box.y1 - 1 && b.y2 <= box.y2 + 1)) continue
    const gutters = grid.colXs.slice(1).flatMap((x2, c) => {
      const column = { ...box, x1: grid.colXs[c], x2 }
      return columnGutters(grid.rowYs, column, items.filter(it => it.fontName === "ocr" && centerIn(it, column)))
    })
    if (gutters.length) out.set(grid, gutters)
  }
  return out
}

/** 격자 열 하나의 글에서 찾은 가상 세로선 */
function columnGutters(rowYs: number[], { x1, x2 }: TableGrid["bbox"], items: NormItem[]): LineSegment[] {
  const size = items.map(it => it.h).sort((a, b) => a - b)[items.length >> 1]
  // 글줄 — 기준선이 글 높이 절반 안. words: 빈 구간 근거로 가른 토큰(지지에 쓴다), cover: 근거 없는 상자는 어림으로 가른 구간(막힘에만 쓴다).
  // 첫 상자가 근거로 갈린 글줄은 둘이 한 배열이라 뒤 상자의 토큰이 두 번 든다 — 판정이 여기에 맞춰져 있어 그대로 둔다
  const lines: Array<{ y: number; words: Span[]; cover: Span[] }> = []
  for (const it of items.sort((a, b) => b.y - a.y)) {
    const grouped = OCR_GROUPED_NUMBER.test(it.text.trim())
    const words = itemSpans(it, grouped ? [] : undefined), cover = grouped || words.length > 1 ? words : estimatedSpans(it)
    const line = lines.find(l => Math.abs(l.y - it.y) <= size * 0.5)
    if (line) { line.words.push(...words); line.cover.push(...cover) } else lines.push({ y: it.y, words, cover })
  }
  for (const l of lines) l.words = l.words.filter(w => w.text).sort((a, b) => a.left - b.left)
  // 값 토큰 둘 사이 빈 구간 (글자 높이 0.3 이상). 칸 토큰이 모두 값인 글줄만 — "15 - 29세" 같은 구간 표지는 값 둘이 아니다.
  // 천 단위 묶음이 틈으로 갈린 것("34,875,1 12,751")은 열 틈이 아니다. 수와 괄호 백분율 "18 (18.2%)" 은 한 값(n (%))이다 —
  // 칸 안 두 줄 값이 "1817 | (18.2%) (17.2%)" 로 갈렸다(약 설명서 이상사례 표)
  let gaps = lines.filter(l => l.words.every(w => isValue(w.text))).flatMap(({ y, words }) => words.slice(1).flatMap((next, k) =>
    next.left - words[k].right >= size * 0.3 && !/,\d{1,2} |^\d[\d,]* \(\d+(?:\.\d+)?%\)$/.test(`${words[k].text} ${next.text}`) ? [{ left: words[k].right, right: next.left, y }] : []))
  // 값 글줄 셋 이상·40% 이상이 같은 틈을 비워야 열이다 — 몇 줄만 우연히 맞은 틈(묶음 숫자 OCR 틈)은 아니다.
  // 본문 두 행뿐인 작은 표(연평균 증감률 "1.3 -1.0" / "0.7 -0.1")는 값 글줄 전부가 같은 틈을 비우면 열이다
  const valueLines = lines.filter(l => l.words.some(w => isValue(w.text))).length, minSupport = valueLines === 2 ? 2 : Math.max(3, valueLines * 0.4)
  const margin = size * 0.3, out: LineSegment[] = []
  // 서로 다른 글줄 빈 구간이 가장 많이 겹치는 x 부터
  for (let x = commonGap(gaps); x !== undefined; x = commonGap(gaps)) {
    const cut = x, meets = (g: { left: number; right: number }) => g.left <= cut && g.right >= cut
    const support = [...new Set(gaps.filter(meets).map(g => g.y))]
    gaps = gaps.filter(g => !meets(g))
    if (cut - x1 < margin || x2 - cut < margin || support.length < minSupport) continue
    const crosses = ({ words: [a, b, ...more], cover }: typeof lines[number]) =>
      cover.some(s => s.estimated ? cut - s.left > size * 0.6 && s.right - cut > size * 0.6 : s.left < cut - 0.5 && s.right > cut + 0.5) ||
      // 값 아닌 글 둘뿐인 글줄이 틈 양옆에 글자 높이 1.2 배 안으로 붙으면(띄어 쓴 머리 "자기 집"·"전 세") x 를 가로지른다 — 두 열에
      // 걸친 머리 칸이다. 열마다 따로 선 머리 줄("제조업  서비스  건설", "합계 기대 국내")은 셋 이상이거나 멀어 막지 않는다
      b && !more.length && !isValue(a.text) && !isValue(b.text) && a.right <= cut && b.left >= cut && b.left - a.right <= size * 1.2
    // 격자 행마다 지지 글줄 수. x 를 가로지르는 글줄이 그 1/4 을 넘으면 막힌 행(-1)이다 — 지지 없는 머리 행(묶음 제목)은 한 줄로 막힌다.
    // 본문이 괘선 없이 한 격자 행이면 빈 구간 근거를 못 얻은 상자 한둘이 행 전체를 막지 않게 한다
    const rows = rowYs.slice(1).map((bottom, r) => {
      const inRow = (y: number) => y < rowYs[r] && y > bottom, n = support.filter(inRow).length
      return lines.filter(l => inRow(l.y) && crosses(l)).length > n * 0.25 ? -1 : n
    })
    // 막히지 않은 연속 행 가운데 지지 글줄이 가장 많은 구간
    let most = 0, from = 0, to = 0
    for (let r = 0, end = 0; r < rows.length; r = end + 1) {
      let n = 0
      for (end = r; rows[end] >= 0; end++) n += rows[end]
      if (n > most) { most = n; from = r; to = end }
    }
    if (most >= Math.min(3, minSupport)) out.push({ x1: cut, y1: rowYs[to], x2: cut, y2: rowYs[from], lineWidth: 0.5 })
  }
  return out
}

/** 가상 세로선이 지나는 상자를 그 빈 틈에서 쪼갠다 — 빈 구간 근거가 있으면 그 자리, 없으면 어림한 공백 자리가 선에서 글자 높이 0.6 안일 때만 */
export function splitItemsAtGutters(items: NormItem[], cuts: LineSegment[]): NormItem[] {
  return items.flatMap(it => {
    const cy = it.y + it.h / 2, read = itemSpans(it), spans = read.length > 1 ? read : estimatedSpans(it)
    // 선마다 그 선을 사이에 둔 이웃 토큰 경계를 찾아 조각 경계로
    const breaks = cuts.filter(l => it.fontName === "ocr" && cy > l.y1 && cy < l.y2 && l.x1 > it.x && l.x1 < it.x + it.w)
      .map(l => spans.findIndex((s, i) => i > 0 && spans[i - 1].right <= l.x1 + it.h * 0.6 && s.left >= l.x1 - it.h * 0.6))
    const starts = [...new Set([0, ...breaks])].filter(k => k >= 0).sort((a, b) => a - b)
    return starts.length < 2 ? [it] : starts.map((from, i) => {
      const group = spans.slice(from, starts[i + 1]), x = group[0].left
      return { ...it, text: group.reduce((text, g, k) => text + (k && !(g.glued && inNumber(text, g.text)) ? " " : "") + g.text, ""), x, w: Math.max(1, group[group.length - 1].right - x), ...(from > 0 && { hasSpaceBefore: true }) }
    })
  })
}

/** 빈 구간 증거 없는 상자의 낱말 구간 어림 — 글자 폭(한글 1·숫자·로마자 0.55·기호 0.35·공백 0.3 em) 비례. 막힘 판정에만 쓴다 */
function estimatedSpans(it: NormItem): Span[] {
  const ems = (s: string) => [...s].reduce((n, ch) => n + (/[가-힣ㄱ-ㆎ一-鿿]/.test(ch) ? 1 : /[\p{L}\p{N}]/u.test(ch) ? 0.55 : /\s/.test(ch) ? 0.3 : 0.35), 0)
  const parts = it.text.split(/(\s+)/), k = it.w / ems(it.text), spans: Span[] = []
  if (parts.length < 3) return itemSpans(it, [])
  // 토큰 경계 = 어림한 공백 가운데 (어림 오차는 쓰는 쪽이 글자 높이 0.6 만큼 봐준다)
  let x = it.x
  for (const text of parts) {
    const w = ems(text) * k, last = text.trim() ? undefined : spans[spans.length - 1]
    if (text.trim()) spans.push({ left: x, right: x + w, text, estimated: true })
    if (last) last.right = x + w / 2
    x += w
    if (last) x -= w / 2
  }
  return spans
}

/**
 * 격자 열 여럿에 걸친 OCR 상자 쪼개기 — 검출기가 이웃 칸 수를 한 상자로 묶고 인식기가 공백까지 빠뜨려 "0.50.71.0"·"7.4 10.3" 이 한 칸에
 * 들어가고 이웃 칸이 비었다(통계표 성·연령별 비율). 상자가 가로지르는 열 경계 수 + 1 = k 이고 글이 값 k 개로 정확히 갈리면 —
 * 공백으로, 또는 소수 자릿수가 같은 수가 이어 붙은 꼴로 — 값마다 그 열 가운데에 놓는다
 */
export function splitItemsAcrossColumns(items: NormItem[], grids: TableGrid[]): NormItem[] {
  return items.flatMap(it => {
    const tol = Math.max(1, it.h * 0.2), colXs = grids.find(g => !g.cells && centerIn(it, g.bbox))?.colXs ?? []
    const crossed = colXs.filter(x => x > it.x + tol && x < it.x + it.w - tol), k = crossed.length + 1, first = colXs.indexOf(crossed[0]) - 1
    // 격자 바깥 변까지 넘은 상자는 값을 놓을 열이 모자란다 — 그대로 둔다
    const values = k > 1 && first >= 0 && first + k < colXs.length && it.fontName === "ocr" ? valueTokens(it.text.trim(), k) : null
    return values?.map((text, i) => {
      const l = colXs[first + i], r = colXs[first + i + 1], w = Math.min(it.w / k, (r - l) * 0.8)
      return { ...it, text, x: (l + r) / 2 - w / 2, w, ...(i > 0 && { hasSpaceBefore: true }) }
    }) ?? [it]
  })
}

/** 글을 값 k 개로 — 공백으로 갈린 값 토큰, 아니면 소수 자릿수 d(1·2) 가 같은 수 k 개가 이어 붙은 꼴, 아니면 천 단위 쉼표 정수 k 개가
 *  이어 붙은 꼴("7,3022,6071,364" — 쉼표 뒤 세 자리가 끝나는 자리가 다음 수의 머리라 한 가지로만 갈린다) */
function valueTokens(text: string, k: number): string[] | null {
  const parts = text.split(/\s+/), bare = parts.join("")
  if (parts.length === k && parts.every(isValue)) return parts
  // 앞뒤 "|" 는 인식기가 표 테두리를 읽은 것이다
  for (const [body, tail] of [[bare, "*\\.\\d"], [bare, "*\\.\\d{2}"], [bare.replace(/^\|+|\|+$/g, ""), "+"]]) {
    const one = `[-−]?\\d{1,3}(?:,\\d{3})${tail}`
    if (new RegExp(`^(?:${one}){${k}}$`).test(body)) return body.match(new RegExp(one, "g"))
  }
  return null
}
