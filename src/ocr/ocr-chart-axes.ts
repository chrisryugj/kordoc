/**
 * OCR 쪽 그림 속 차트 글 — 스캔·이미지 쪽의 선·막대 그래프(생존 곡선 "100 90 … 10" 세로 눈금 + "0 6 12 … 84" 가로 눈금)는
 * 눈금·범례·곡선 위 표지가 낱글자 조각("H"·"+H #√ #"·"S")으로 흩어져 본문 사이에 끼었다. 원본 문서(HWP·PDF)에서 이런 차트는
 * 그림이라 글이 아니다(약품 설명서 Kaplan-Meier 곡선 쪽: 정답 글 4줄에 조각 40개).
 * 두 축이 다 있을 때만 차트로 본다: 왼쪽 세로 눈금(수 하나짜리 상자 4개+, 오른쪽 끝 맞춤, 값이 위→아래 한 간격으로 줄고 높이와 직선)과
 * 그 아래 가로 눈금(한 줄의 수 4개+, 한 간격). 축이 감싼 판 안 상자와 축 이름표 줄까지 뺀다
 */
import type { OcrItem } from "./engine.js"
import { maxOf, minOf } from "../pdf/large-arrays.js"

/** 눈금 하나: 축 방향 자리, 값, 그 수가 든 상자 */
interface Tick { pos: number; value: number; it: OcrItem }

const cx = (it: OcrItem) => it.x + it.w / 2
const cy = (it: OcrItem) => it.y + it.h / 2
const words = (it: OcrItem) => it.text.trim().split(/\s+/)
const sameLine = (a: OcrItem, b: OcrItem) => Math.abs(cy(a) - b.y - b.h / 2) <= Math.min(a.h, b.h) * 0.6
const bounds = (boxes: OcrItem[]) => ({
  x1: minOf(boxes.map(it => it.x)), x2: maxOf(boxes.map(it => it.x + it.w)), y1: minOf(boxes.map(it => it.y)), y2: maxOf(boxes.map(it => it.y + it.h)),
})

/** 수 하나짜리 상자의 값(아니면 NaN). 끝의 "-" 는 눈금 금이고, 시간 눈금("1:30")은 분으로 센다 */
function number(it: OcrItem): number {
  const [, hours, minutes, value] = /^\s*(?:(\d{1,2}):(\d{2})|(-?\d+(?:\.\d+)?)%?)\s*-?$/.exec(it.text) ?? []
  return hours ? Number(hours) * 60 + Number(minutes) : Number(value)
}

/** 이웃한 눈금 사이 값 차이와 자리 차이 */
const steps = (ticks: Tick[]) => ticks.slice(1).map((t, i) => ({ value: t.value - ticks[i].value, pos: t.pos - ticks[i].pos }))

/** 위→아래(왼→오) 차례 눈금에서 값이 한 간격으로 바뀌고 자리 간격도 고른 가장 긴 구간 — 축 끝에 붙은 원점 "0"·범례 수를 떼어 낸다 */
function evenRun(ticks: Tick[]): Tick[] {
  let best: Tick[] = []
  steps(ticks).forEach((first, s, all) => {
    if (first.value === 0 || first.pos <= 0) return
    // 값은 한 간격(OCR 이 눈금 하나쯤 잘못 읽은 "35" 는 자리로 넘긴다), 자리 간격은 첫 간격의 ±35%
    let end = s
    while (end < all.length && !(Math.abs(all[end].pos - first.pos) > first.pos * 0.35 || Math.abs(all[end].value - first.value) > Math.abs(first.value) * 0.25)) end++
    const run = ticks.slice(s, end + 1)
    if (run.length > best.length) best = run
  })
  return best
}

/** 씨앗 상자와 나란한 상자들을 along 차례로 읽어 눈금이 나오면 축 하나다. 축에 든 상자는 다시 씨앗이 되지 않는다 */
function findAxes(pool: OcrItem[], along: "x" | "y", beside: typeof sameLine, read: (line: OcrItem[]) => Tick[]) {
  const used = new Set<OcrItem>(), sorted = [...pool].sort((a, b) => a[along] - b[along])
  return pool.flatMap(seed => {
    const ticks = used.has(seed) ? [] : read(sorted.filter(it => beside(it, seed))), boxes = ticks.map(t => t.it)
    for (const it of boxes) used.add(it)
    return ticks.length ? [{ ...bounds(boxes), ticks, h: seed.h }] : []
  })
}

/** 차트 판 안 상자 번호 — 세로 눈금 아래 붙은 가로 눈금이 있는 판만(숲 그림은 가로 눈금 + 비교 이름표) */
export function chartPlotItems(items: OcrItem[]): Set<number> {
  const drop = new Set<number>()
  const dropWhere = (inside: (it: OcrItem) => boolean) => items.forEach((it, i) => { if (inside(it)) drop.add(i) })
  const dropRows = (top: number, bottom: number, h: number) => dropWhere(it => cy(it) >= top - h * 0.5 && cy(it) <= bottom + h * 0.5)
  const rows = [...new Set(items.map(cy))].sort((a, b) => a - b)
  /** at 줄에서 줄 사이가 줄 높이 2.5배 안으로 이어지는 끝 줄 번호. 아래로 갈 때는 "그림·Figure·표" 설명 줄 앞에서 멈춘다 */
  const reach = (at: number, step: 1 | -1, h: number) => {
    while (Math.abs(rows[at + step] - rows[at]) <= 2.5 * h &&
      !(step > 0 && items.some(it => Math.abs(cy(it) - rows[at + 1]) < h * 0.5 && /^(그림|Figure|Fig\.|표)\s*\d/.test(it.text.trim())))) at += step
    return at
  }

  const numbers = items.filter(it => !isNaN(number(it)))
  const ticksOf = (line: OcrItem[], pos: (it: OcrItem) => number) => line.map(it => ({ pos: pos(it), value: number(it), it }))
  // 세로 눈금 — 오른쪽 끝이 맞는 수 하나 상자들 가운데 위→아래 값이 한 간격으로 줄고 자리도 고른 4개+(0 에서 끝나면 3개+)
  const verticals = findAxes(numbers, "y", (it, seed) => Math.abs(it.x + it.w - seed.x - seed.w) <= seed.h * 0.8, column => {
    const run = evenRun(ticksOf(column, cy))
    return run.length >= (run[run.length - 1]?.value === 0 ? 3 : 4) && run[1].value < run[0].value ? run : []
  })
  // 가로 눈금 — 한 줄에 놓인 수만 든 상자들(OCR 이 "18 24 30"·"54" 로 나눠 읽는다)을 낱 수로 펼쳐, 왼→오 값이 한 간격으로 느는 4개+.
  // 상자 안 수는 글자 수 비례로 자리를 나눈다
  const horizontals = findAxes(items.filter(it => /^\s*(?:-?\d+(?:\.\d+)?%?(?:\s+|$))+$/.test(it.text)), "x", sameLine, row => {
    const run = evenRun(row.flatMap(it => {
      const text = it.text.trim(), per = it.w / text.length
      return [...text.matchAll(/\S+/g)].map(m => ({ pos: it.x + (m.index + m[0].length / 2) * per, value: parseFloat(m[0]), it }))
    }))
    return run.length > 3 && run[1].value > run[0].value ? run : []
  })
  // 숲 그림 가로 눈금 — 수 하나짜리 상자 3개+ 가 한 줄에 놓이고 자리가 값에 비례한다(OCR 이 눈금 "0" 을 놓쳐 간격이 고르지 않아도).
  // 값이 모두 같은 표 행("1 1 1")은 기울기가 모두 무한대라 눈금이 아니다
  const proportional = findAxes(numbers, "x", sameLine, row => {
    const ticks = ticksOf(row, cx), slopes = steps(ticks).map(d => d.pos / d.value)
    return row.length > 2 && minOf(slopes) > 0 && maxOf(slopes) < Infinity && maxOf(slopes) <= minOf(slopes) * 1.25 ? ticks : []
  })

  // 숲 그림(forest plot) — 세로 눈금 없이 가로 눈금 아래(「Favours …」)나 위(「← Placebo better」)에 비교 이름표가 붙는다(약품 설명서 하위군 분석
  // 그림). 원본에선 그림이라 글이 아니다. 눈금 줄에서 위아래로 줄 사이가 촘촘한 데까지 뺀다
  for (const { y1, y2, h } of [...horizontals, ...proportional]) {
    if (!items.some(it => cy(it) > y1 - 3 * h && cy(it) < y2 + 3 * h && /favou?r|better|우세/i.test(it.text))) continue
    const at = rows.findIndex(y => y >= y1), top = reach(at, -1, h), bottom = reach(at, 1, h)
    dropRows(top < at ? rows[top] : y1, bottom > at ? rows[bottom] : y2, h)
  }

  for (const { x1, x2, y1, ticks } of verticals) {
    const last = ticks[ticks.length - 1], bottom = last.it.y + last.it.h, h = ticks.reduce((sum, t) => sum + t.it.h, 0) / ticks.length
    // 가로 눈금은 세로 눈금 맨 아래 밑(줄 다섯 안 — 사이에 범례 줄이 끼기도 한다)에서 세로 눈금 오른쪽으로 뻗는다
    const axis = horizontals.find(a => a.y1 >= bottom - h && a.y1 <= bottom + 5 * h && a.x1 >= x1 - h && a.x1 <= x2 + 4 * h && a.x2 > x2 + 8 * h)
    // 막대 차트는 가로축이 범주 이름 줄이다("평일 토요일 일요일") — 맨 아래 눈금 바로 밑(줄 셋 안), 세로 눈금 오른쪽에 숫자 없는 짧은 글(낱말 넷 안)이
    // 둘 이상(한 상자에 여러 낱말이면 그 수) 같은 높이로 늘어선다. 이 꼴은 맨 아래 눈금이 0 인 축만(값 축 끝이 원점)
    const names = items.filter(it => cy(it) > bottom && cy(it) < bottom + 3 * h && it.x > x2 && /^\D*[가-힣A-Za-z]{2}\D*$/.test(it.text) && words(it).length <= 4)
      .filter((it, _, [first]) => Math.abs(cy(it) - cy(first)) <= h * 0.6)
    const base = axis ?? bounds(names)
    if (!axis && !(last.value === 0 && names.flatMap(words).length > 1 && base.x2 > x2 + 6 * h)) continue
    // 판: 세로 눈금 왼쪽 축 이름(세로로 쓴 "SURVIVAL")부터 가로 눈금(범주 줄) 오른쪽 끝까지, 맨 위 눈금 위로 한 눈금 간격(OCR 이 놓치거나 큰 상자로
    // 읽은 윗눈금 "100"·막대 위 값 표지)부터 가로 눈금 아래 축 이름 한 줄까지
    const left = x1 - 5 * h, right = base.x2 + (axis ? 2 : 1) * h, end = base.y2 + (axis ? 2.5 : 0.5) * h
    const top = y1 - Math.max(1.5 * h, (last.pos - ticks[0].pos) / (ticks.length - 1))
    dropWhere(it => cx(it) >= left && cx(it) <= right && cy(it) >= top && cy(it) <= end && it.x >= left - h && it.x + it.w <= right + h)
    // 판 바로 밑 위험 인원 표("Number at Risk" 와 군마다 인원 줄)도 그림이다 — 이름표부터 줄 사이가 촘촘한 데까지. 군 이름이 판 왼쪽 밖에서 시작해
    // 판 폭으로는 못 잡는다
    const risk = items.find(it => cy(it) > end - h && cy(it) < end + 4 * h && /at\s*risk|위험\s*(대상|인원)/i.test(it.text))
    if (risk) dropRows(cy(risk), rows[reach(rows.indexOf(cy(risk)), 1, h)], h)
  }
  return drop
}
