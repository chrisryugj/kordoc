/**
 * 검출 박스 픽셀 분석 — 행 밴드 분할 + 잉크 대비.
 *
 * DB 검출기는 줄 간격보다 글자 간격이 넓으면 글자를 세로로 잇는다: 표 머리의 세로쓰기
 * ("국/균/도/시", "사회복지과"), 균등배분 목차의 같은 열 글자들이 키 큰 박스 하나가 되고,
 * 인식기(높이 48 고정)는 이를 짓눌러 빈 문자열이나 저신뢰 쓰레기를 낸다(실측: 코퍼스
 * 80쪽에서 GT 글자 0.55% 가 이런 박스와 함께 폐기). 박스 안 행 투영의 빈 띠로 밴드를
 * 갈라 밴드마다 따로 인식하면 글자가 자기 위치(행)를 되찾는다.
 *
 * 잉크 대비는 배경 무늬(연한 바탕의 흰 도안)를 글자로 읽는 환각을 거른다 — 진짜 글자는
 * 전경/배경 평균 휘도 차가 크다.
 *
 * 나눈 모듈: 휘도·잉크 통계·연결 성분은 ink.ts, 글리프 모양 판정은 glyph-shapes.ts, 서식 체크 칸은 checkbox-frames.ts(여기서 다시 내보낸다)
 */

import { type InkStats, components } from "./ink.js"
export { grayCrop, inkStats, type InkStats } from "./ink.js"
export * from "./glyph-shapes.js"
export { checkboxFrames } from "./checkbox-frames.js"

/** 반열린 구간 [시작, 끝) */
export type Span = [number, number]
/** 박스 로컬 [y0, y1) 행 · [x0, x1) 열 */
export type Band = { y0: number; y1: number; x0: number; x1: number }

/** from 에서 to 앞까지 한 칸씩(d) 가며 f 인 첫 자리 — 없으면 to */
export function seek(from: number, to: number, f: (i: number) => unknown, d = 1): number {
  while (from !== to && !f(from)) from += d
  return from
}
/** from..to-1 가운데 f 인 것의 수 */
export function count(from: number, to: number, f: (i: number) => unknown): number {
  let n = 0
  for (let i = from; i < to; i++) if (f(i)) n++
  return n
}
/** from..to-1 가운데 f 가 가장 작은 첫 자리 — 비었으면 from */
export function lowest(from: number, to: number, f: (i: number) => number): number {
  let best = from
  for (let i = from + 1; i < to; i++) if (f(i) < f(best)) best = i
  return best
}
/** 0..n-1 에서 on 이 이어진 구간들 */
export function spans(n: number, on: (i: number) => unknown): Span[] {
  const out: Span[] = []
  for (let i = 0; i < n; i++) {
    const from = i
    while (i < n && on(i)) i++
    if (i > from) out.push([from, i])
  }
  return out
}
/** 양 끝에서 trim(at) 만큼 덜어낸 [시작, 끝) — at(k) 는 그 끝에서 k 번째 자리 */
const fromEnds = (n: number, trim: (at: (k: number) => number) => number): Span => [trim(k => k), n - trim(k => n - 1 - k)]
/** 가운데 값(짝수 개면 뒤쪽) — 비었으면 undefined 라 견줌이 모두 거짓이 된다 */
export const median = (v: ArrayLike<number>): number => Float64Array.from(v).sort()[v.length >> 1]

type InkMap = ReturnType<typeof inkMap>
/**
 * 박스 잉크 지도 — on: 픽셀이 잉크인가, cols·rows: 열·행의 잉크 수, rule·rules: 박스를 관통하는 세로 괘선 열(행 85%+ 에 잉크)인가와 그 목록,
 * text: 괘선 열을 뺀 행의 잉크 수
 */
export function inkMap(gray: Uint8Array, w: number, h: number, { threshold, darkInk }: Pick<InkStats, "threshold" | "darkInk">) {
  const cols = new Uint32Array(w), rows = new Uint32Array(h), rules: number[] = [], light = darkInk ? 0 : 1
  for (let y = 0, p = 0; y < h; y++) {
    let n = 0
    for (let x = 0; x < w; x++, p++) {
      const v = ((gray[p] - threshold - 1) >>> 31) ^ light   // 아래 on 을 갈래 없이 — 글자 경계마다 갈래 예측이 빗나간다
      cols[x] += v
      n += v
    }
    rows[y] = n
  }
  const on = (x: number, y: number) => (darkInk ? gray[y * w + x] <= threshold : gray[y * w + x] > threshold), rule = (x: number) => cols[x] >= h * 0.85
  for (let x = 0; x < w; x++) if (rule(x)) rules.push(x)
  return { w, h, on, cols, rows, rule, rules, text: (y: number) => rows[y] - rules.filter(x => on(x, y)).length }
}
/** 글 잉크가 있는 행 띠들. 안티앨리어싱·잡티(폭의 2%, 최소 1px 이하)는 빈 행이고, 가로 괘선(괘선 열을 뺀 폭의 85%+ 가 잉크인 행)도 구분자로 본다 */
const rowBands = ({ w, h, text, rules }: InkMap) => spans(h, y => text(y) > Math.max(1, Math.floor(w * 0.02)) && text(y) < (w - rules.length) * 0.85)
/** 행 [y0, y1) 에 괘선 아닌 잉크가 있는 열 구간들 */
const textCols = ({ w, on, rule }: InkMap, y0: number, y1: number) => spans(w, x => !rule(x) && seek(y0, y1, y => on(x, y)) < y1)
/** 행 띠에 괘선을 뺀 잉크의 열 범위를 붙인다 — 잉크가 없으면 전체 폭 */
function toBand(m: InkMap, [y0, y1]: Span): Band {
  const cols = textCols(m, y0, y1)
  return { y0, y1, x0: cols[0]?.[0] ?? 0, x1: cols.at(-1)?.[1] ?? m.w }
}

/**
 * 행 투영의 빈 띠로 밴드 분할. 반환: 밴드별 [y0, y1) 행 구간과 괘선을 뺀 잉크 [x0, x1) 열 구간
 * (박스 로컬). 분할 불가면 길이 1(전체 폭). 표 칸 사이 세로쓰기 라벨("국/균/도/시") 박스는 칸 경계 세로선을
 * 끼고 잡혀 빈 행이 하나도 없으므로(부천 예산서 실측) 세로 괘선은 투영에서 뺀다.
 * @param minBandRatio 밴드 최소 높이 = 이 비율 × 글자 크기. 이보다 얇은 조각(한 글자 안의
 *   획 띠 "을"의 ㅇ/ㅡ/ㄹ, 밑줄, 박스 끝에 걸린 이웃 글자 조각)은 간격이 좁은 쪽 이웃 밴드에
 *   흡수된다. 글자 크기는 밴드별 잉크 가로 폭의 중앙값 — 박스 폭은 unclip 여백만큼 글자보다
 *   넓고(◎ 40px 에 박스 92px) 박스 전체 잉크 폭은 옆 열 글자 조각에 끌려가서, 둘 다 쓰면
 *   제대로 된 글자 밴드까지 합쳐진다(함평 목차 실측). 획 조각도 가로 폭은 글자 폭(ㅡ)이라
 *   중앙값이 흔들리지 않는다
 */
export function splitRowBands(gray: Uint8Array, w: number, h: number, ink: InkStats, minBandRatio: number): Band[] {
  const m = inkMap(gray, w, h, ink), bands = rowBands(m)
  const charSize = median(bands.map(b => toBand(m, b)).map(b => b.x1 - b.x0)), minBand = Math.max(3, minBandRatio * charSize)
  const size = (i: number) => bands[i][1] - bands[i][0], gap = (i: number) => bands[i + 1][0] - bands[i][1]
  const join = (i: number) => bands.splice(i, 2, [bands[i][0], bands[i + 1][1]])
  // 글자 안 빈 행(“업”의 어/ㅂ 사이 2px) — 간격이 글자 크기 15% 이하이고 합쳐도 한 글자
  // 높이(1.3배) 안이면 한 밴드. 세로쓰기의 글자 사이 간격은 이보다 넓고, 두 글자를 합치면
  // 높이 상한에 걸린다
  for (let i = 0; i + 1 < bands.length;) {
    if (gap(i) <= Math.max(2, charSize * 0.15) && bands[i + 1][1] - bands[i][0] <= charSize * 1.3) join(i)
    else i++
  }
  // 박스 위아래 끝에 걸린 얇은 조각 = 이웃 줄 글자의 끝자락 — 합치지 않고 버린다
  while (bands.length > 1 && bands[0][0] <= 1 && size(0) < minBand) bands.shift()
  while (bands.length > 1 && bands.at(-1)![1] >= h - 1 && size(bands.length - 1) < minBand) bands.pop()
  // 얇은 밴드 흡수 — 간격이 더 좁은 쪽 이웃과 합침 (가장 얇은 것부터 반복)
  while (bands.length > 1) {
    const i = lowest(0, bands.length, size)
    if (size(i) >= minBand) break
    join(i > 0 && (i === bands.length - 1 || gap(i - 1) <= gap(i)) ? i - 1 : i)
  }
  if (bands.length > 1) return bands.map(b => toBand(m, b))
  const [y0, y1] = bands[0] ?? [0, h]
  return [{ y0, y1, x0: 0, x1: w }]
}

/** 골짜기 행 잉크가 줄 잉크 중앙값의 이 배수 이하일 때만 가른다 */
const VALLEY_MAX = 0.35

/**
 * 줄끼리 맞닿아 빈 행이 없는 여러 줄 상자를 k 줄로 가른다. 행 투영(칸 세로 괘선 열은 뺌)을 세 행씩 고르게 한 뒤 j/k 높이 둘레
 * (줄 높이 0.3배 안)에서 가장 옅은 행을 경계로 삼는다. 촘촘한 표 칸 "위장관계 / 구역 / 설사" 는 줄 사이 빈 행이 없어 splitRowBands 가
 * 한 띠로 두었다. 어느 경계든 골짜기가 VALLEY_MAX 보다 진하면 null
 */
export function valleyBands(gray: Uint8Array, w: number, h: number, ink: InkStats, k: number): Band[] | null {
  if (k < 2) return null
  const m = inkMap(gray, w, h, ink), rows = Array.from(m.rows, (_, y) => m.text(y)), edges = [0]
  const mean = (y: number) => (rows[y - 1] + rows[y] + rows[y + 1]) / 3, deepest = median(rows.filter(n => n > 0)) * VALLEY_MAX
  for (let j = 1; j < k; j++) {
    const c = (h * j) / k, r = (h / k) * 0.3, y = lowest(Math.round(c - r), Math.round(c + r) + 1, mean)   // 맨 위·맨 아래 행은 NaN 이라 가르지 않는다
    if (!(mean(y) <= deepest) || y <= edges[j - 1]) return null
    edges.push(y)
  }
  return edges.map((y0, i) => toBand(m, [y0, edges[i + 1] ?? h]))
}

/** 왼쪽부터 보아 앞 무리와의 틈이 gap 보다 좁은 것끼리 묶은 외곽들. gap 0 은 x 구간이 겹치는 것끼리다 */
export function chain(parts: Band[], gap = 0): Band[] {
  const out: Band[] = []
  for (const { x0, x1, y0, y1 } of [...parts].sort((a, b) => a.x0 - b.x0)) {
    const last = out.at(-1)
    if (last && x0 - last.x1 < gap) { last.x1 = Math.max(last.x1, x1); last.y0 = Math.min(last.y0, y0); last.y1 = Math.max(last.y1, y1) }
    else out.push({ x0, x1, y0, y1 })
  }
  return out
}
const tallest = (v: Band[]) => v.reduce((max, b) => Math.max(max, b.y1 - b.y0), 0)

/**
 * 목차 리더 점("·········")의 가로 구간들 (박스 로컬 [x0, x1)). 검출기는 쪽번호를 앞쪽 리더 점과 한 박스로
 * 묶는데, 인식기는 점 무리 뒤 숫자를 망친다 — "·····5"→"…55", "·····141"→"…11", "·····203"→"03"
 * (changwon-plan2026 목차 실측, 코퍼스 80쪽의 리더 섞인 박스 192개). 점 무리를 빼고 앞뒤 글만 따로 인식한다.
 * 잉크 연결 성분(8-이웃)을 x 가 겹치는 것끼리 묶은 글자 덩어리 단위로 본다 — 한글 한 글자는 여러 성분("소" = ㅅ+ㅗ)
 * 이라 성분 하나로 글자 높이를 재면 굵은 리더 점(9px)이 점으로 안 잡혔다(yeosu 목차). 점: 글자 높이(가장 큰 덩어리
 * 높이) 30% 이하의 작은 덩어리이고 중심이 글자 띠(점 크기를 넘는 성분들의 세로 범위) 안 — 박스 위아래 여백에 걸친
 * 점선 괘선 조각은 띠 밖이다(changwon 정원표 칸 실측). 무리: x 순서로 연달아 놓인 점들이 세로 중심 한 줄(±20%)·
 * 간격 글자 높이 이하로 minDots 개+. 리더는 같은 줄 글자를 잇는다 — 무리 앞이나 뒤 글자 높이 2배 안에 점 높이를
 * 세로로 품는 글자 성분이 있어야 한다. 두 행 사이 점선 괘선을 문 박스(위아래 행 글자가 띠를 넓힘)는 여기서 걸린다.
 * 리더는 같은 글리프를 고른 간격으로 찍은 것이라 점 크기(최대/최소 2.5배 이내)·주기(1.8배 이내)가 고르다 — 작은
 * 글꼴의 가는 획이 이진화로 쪼갠 조각("gifted.kaist.ac.kr", pen-cyberbridge 흐름도)은 여기서 걸린다. 박스 끝에 닿아
 * 잘린 점은 통계에서 빼고, 값이 5개 이상이면 양 끝값도 뺀다.
 */
export function leaderRuns(gray: Uint8Array, w: number, h: number, ink: InkStats, minDots: number): Span[] {
  const { comps } = components(gray, w, h, ink), blobs = chain(comps), charH = tallest(blobs), out: Span[] = []
  if (charH < 8) return out
  const small = (c: Band) => Math.max(c.x1 - c.x0, c.y1 - c.y0) <= charH * 0.3, mid = (c: Band) => (c.y0 + c.y1) / 2, letters = comps.filter(c => !small(c))
  const even = (v: number[], max: number) => { v.sort((a, b) => a - b); const k = +(v.length >= 5); return v[v.length - 1 - k] / Math.max(1, v[k]) <= max }
  for (let i = 0, j = 0; i < blobs.length; i = Math.max(j, i + 1)) {
    const y = mid(blobs[i])
    const dot = (b: Band) => small(b) && Math.abs(mid(b) - y) <= charH * 0.2 && letters.some(c => c.y0 <= mid(b)) && letters.some(c => c.y1 >= mid(b))
    j = seek(i, blobs.length, k => !dot(blobs[k]) || (k > i && blobs[k].x0 - blobs[k - 1].x1 > charH))
    if (j - i < minDots) continue
    const x0 = blobs[i].x0, x1 = blobs[j - 1].x1, dots = blobs.slice(i, j).filter(b => b.x0 > 0 && b.x1 < w)
    if (even(dots.map(b => b.x1 - b.x0), 2.5) && even(dots.map(b => b.y1 - b.y0), 2.5) && even(dots.slice(1).map((b, k) => b.x0 - dots[k].x0), 1.8)
      && letters.some(c => c.y0 <= y && c.y1 >= y && ((c.x1 <= x0 + 2 && c.x1 >= x0 - 2 * charH) || (c.x0 >= x1 - 2 && c.x0 <= x1 + 2 * charH)))) out.push([x0, x1])
  }
  return out
}

/**
 * 박스 안 잉크 외곽 (박스 로컬, [x0,x1)·[y0,y1)) — 관통 괘선(행/열 85%+ 잉크)의 픽셀은 뺀다.
 * det 박스는 unclip 여백만큼 글자보다 커서(본문 10pt 에 박스 높이 ≈ 1.5em) 이를 그대로
 * 좌표로 넘기면 글자 크기·줄 기준선·칸 배정이 텍스트층 아이템과 어긋난다. 표 칸 숫자 박스는
 * 칸 경계 괘선을 물고 잡히므로(고산 예산서 실측) 괘선 픽셀을 빼지 않으면 외곽이 박스 전체가
 * 된다. 잉크가 없으면 박스 전체.
 */
export function inkBounds(gray: Uint8Array, w: number, h: number, ink: InkStats): Band {
  const m = inkMap(gray, w, h, ink), { on, cols, rows } = m
  // 세로 괘선의 번진 가장자리 — 기울기 보정으로 다시 돌린 세로 괘선은 보간 때문에 옆 열로 번져(잉크 62%) 글 잉크로 잡히고, 숫자 상자가
  // 그 열의 세로 범위만큼 위아래로 부풀었다(3° 기운 예산서 "500" 19 → 44px, 세부 행이 위 행에 합쳐짐). 좌우 15% 띠의 괘선 열에 붙은
  // 열이 잉크 절반을 넘으면 괘선으로 본다. 가로 괘선 쪽에 같은 규칙을 걸면 기운 서식 표의 행이 다시 짜여 CER 이 올랐다(허가신청서 서식)
  const rule = (x: number) => m.rule(x) || ((x < w * 0.15 || x >= w * 0.85) && (m.rule(x - 1) || m.rule(x + 1)) && cols[x] >= h * 0.5)
  const lined = (y: number) => rows[y] >= w * 0.85, inked = (y: number) => rows[y] > 0 && !lined(y) && seek(0, w, x => on(x, y) && !rule(x)) < w
  // 점선 칸 괘선 너머의 이웃 칸 글자 끝자락 — 점선은 잉크가 절반쯤이라 85% 문턱에 안 걸려, 숫자 상자 외곽이 윗행 쉼표 꼬리까지 늘어나
  // 이웃 행 값과 한 칸에 몰렸다(성남시 혼인 건수 표 "1,605<br>3,388"). 상자 위아래 30% 띠의 점선(짧고 고른 조각이 폭 85% 넘게)
  // 너머에 잉크가 있을 때만 그 점선과 너머를 뺀다 — 너머가 비면 그대로 둔다(외곽이 줄면 띄어 쓴 머리 "전  세" 가 글자마다 갈렸다)
  const dotted = (y: number) => !lined(y) && dottedRow(m, y)
  const [y0, y1] = fromEnds(h, at => {
    const first = seek(0, h, k => inked(at(k)) && !dotted(at(k)))
    const line = seek(Math.max(first, Math.floor(h * 0.3)), first, k => (at(k) <= h * 0.3 || at(k) >= h * 0.7) && dotted(at(k)), -1)
    return seek(line > first ? line + 1 : 0, h, k => inked(at(k)))
  })
  const whole = { x0: 0, y0: 0, x1: w, y1: h }
  if (y0 >= y1) return whole
  /** 외곽 행 안에서 센 열 잉크 — 괘선 열과 상자 밖은 -1 */
  const colAt = (x: number) => (x < 0 || x >= w || rule(x) ? -1 : cols[x] && count(y0, y1, y => on(x, y) && !lined(y)))
  // 상자 테두리 옆 번진 띠 — 잡음·흐림·회전 보간이 섞이면 테두리에 붙은 열에 잉크가 남아(테두리 열 66/66, 바로 옆 열 20/66) 외곽이
  // 테두리까지 늘었다(조직도 팀 상자 "폐기물관리"·"산단폐기물" 이 테두리에 닿아 상자 밖 글이 됨). 외곽 끝이 괘선 열에 바로 붙은 2열
  // 안 무리(열마다 잉크 높이 45% 이하)이고 본문 잉크와 빈 열 3개 넘게 떨어져 있으면 뺀다
  const [x0, x1] = fromEnds(w, at => {
    const ink = (k: number) => colAt(at(k)), edge = seek(0, w, k => ink(k) > 0), from = edge + (ink(edge + 1) > 0 ? 2 : 1), body = seek(from, w, ink)
    const speck = (rule(at(edge - 1)) || rule(at(edge - 2))) && Math.max(ink(edge), ink(edge + 1)) <= h * 0.45
    return speck && body - from >= 3 && ink(body) > 0 ? body : edge
  })
  // 양 끝 괘선의 번짐뿐이면 서로를 본문으로 보아 두 끝이 엇갈린다 — 글이 없는 상자다
  return x0 < x1 ? { x0, y0, x1, y1 } : whole
}

/**
 * 한 행이 점선인가 — 조각 6개 이상이 길이 85% 넘게 걸치고, 조각·틈이 짧고(중앙값 4px 이하) 고르며(최대가 중앙값의 2.5배 이하),
 * 얇다(3px 옆 줄의 같은 자리 잉크가 조각 픽셀의 30% 미만). 작은 대문자 글줄("DEPARTMENT STORE" 로고)을 가로지르는 행도
 * 짧고 고른 조각이지만 획이 옆 줄로 이어진다
 */
function dottedRow({ w, on, rows }: InkMap, y: number): boolean {
  const runs = spans(w, x => on(x, y))
  const even = (v: number[]) => { const max = Math.max(...v); return max <= 10 && median(v) <= 4 && max <= Math.max(3, median(v) * 2.5) }
  return runs.length >= 6 && runs.at(-1)![1] - runs[0][0] >= w * 0.85 && even(runs.map(([a, b]) => b - a)) && even(runs.slice(1).map(([a], i) => a - runs[i][1]))
    && [-3, 3].every(d => count(0, w, x => on(x, y) && on(x, y + d)) < rows[y] * 0.3)
}

/**
 * 한 줄 박스 위아래 끝에 걸린 이웃 줄 글자 끝자락 — 줄 간격이 좁은 칸(조직도 상자 "노동 / 시장 / 정책관")은 검출 박스가 위아래 줄
 * 글자 끝을 물어, 인식기가 그 조각을 받침으로 읽었다("노동" → "논동"·"시장" → "싫장"·"근로" → "근록", web068). 박스 끝 행(1px 안)에
 * 닿은 잉크 띠가 빈 행으로 글줄과 떨어져 있고 가장 높은 띠의 45% 미만이면, 그 띠와 다음 띠 사이 빈 행 가운데까지 잘라낸 세로 구간을
 * 낸다(높이 24px 이상, 남는 띠가 글자 두 자 이상인 글줄일 때만). 괘선(행·열 85% 이상 잉크)은 splitRowBands 처럼 빼고 본다. 좌우 끝 20% 안의 세로 테두리(상자 테두리 — 인식기가 "|"·"["·"(" 로
 * 읽었다)도 그 바깥에 글 잉크가 없으면 괘선 안쪽으로 잘라낸다. 걸린 것이 없으면 null
 */
export function edgeTrim(gray: Uint8Array, w: number, h: number, ink: InkStats): Band | null {
  const m = inkMap(gray, w, h, ink), { on, cols, rows } = m, size = ([a, b]: Span) => b - a, bands = rowBands(m)
  let y0 = 0, y1 = h
  if (bands.length > 1 && h >= 24) {
    const top = bands[0], bot = bands.at(-1)!, thin = Math.max(...bands.map(size)) * 0.45
    if (top[0] <= 1 && size(top) < thin) y0 = (top[1] + bands[1][0]) >> 1
    if (bot[1] >= h - 1 && size(bot) < thin) y1 = (bot[0] + bands.at(-2)![1] + 1) >> 1
    // 남는 띠가 글줄이어야 한다 — 글자 크기(띠 높이 30% 이상 폭) 잉크 열 토막이 둘 이상. 아이콘("Q" 로 읽힌 돋보기)·큰 장 번호 한 자
    // (옅은 "6" 의 끊긴 윗곡선이 조각으로 잘렸다)는 그대로 둔다
    if (size([y0, y1]) < h && textCols(m, y0, y1).filter(s => size(s) >= (y1 - y0) * 0.3).length < 2) { y0 = 0; y1 = h }
  }
  // 좌우 끝 세로 괘선 — 박스 높이 95% 이상을 관통하는 열이고, 그 바깥 열엔 잉크가 없고, 안쪽으로 빈 열 틈(높이 10%, 2px 이상)을
  // 두고 글이 시작해야 한다. 큰 제목 글자의 세로 줄기("D")도 박스 높이 85% 를 넘어 테두리로 잘렸다(ODL 073 "Defensoria" → "ria")
  // 박스 위아래 끝에 걸친 가로 괘선 행(폭의 85% 넘게 잉크)은 글로 보지 않는다 — 그 행 때문에 모든 열이 글 열이 돼 테두리를 찾기 전에
  // 멈췄다(통계표 칸 상자 윗변)
  const isText = (x: number) => seek(y0, y1, y => on(x, y) && rows[y] < w * 0.85) < y1, solid = (x: number) => cols[x] >= h * 0.95
  // 점선 세로선도 테두리다 — 맨 위·맨 아래 10% 에 잉크가 닿고 빈 토막이 높이 15% 이하로 촘촘한 열(잉크 35% 이상). 글자 획은 박스
  // 위아래 여백에 못 닿는다(통계표 점선 칸 사이 "60.5" → "(.5")
  const border = (x: number) => {
    if (solid(x) || !(cols[x] >= h * 0.35)) return solid(x)
    const runs = spans(h, y => on(x, y))
    return runs[0][0] <= h * 0.1 && runs.at(-1)![1] - 1 >= h * 0.9 && runs.every(([a], i) => !i || a - runs[i - 1][1] <= h * 0.15)
  }
  const gap = Math.max(2, Math.round(h * 0.1)), reach = Math.floor(w * 0.2)
  /** 한쪽 끝에서 잘라낼 열 수. at(k) = 그 끝에서 k 번째 열, end 앞까지에서 테두리를 찾고 안쪽 gap 열이 비지 않았으면 테두리로 보지 않는다 */
  const frame = (at: (k: number) => number, end: number) => {
    let k = seek(0, end, k => border(at(k)) || isText(at(k)))
    if (k === end) return 0
    // 글이 먼저 나와도 끝 20% 안에 높이를 꽉 채운 실선이 있으면 그 너머는 이웃 칸 글자 끝자락이다(검출 박스가 칸 괘선을 넘어 옆 칸
    // "73.1" 의 끝을 물어 "60.5" 가 "(.5" 로 읽혔다) — 실선이고 안쪽 틈이 비었을 때만
    if (!border(at(k))) do {
      if (++k >= reach) return 0
    } while (!solid(at(k)))
    // 겹선(‖) — 테두리 바로 안쪽(빈 틈 gap 안)에 또 테두리가 서면 둘을 한 테두리로 본다(통계표 머리 열 겹선 옆 "0:36" → ":36")
    for (let i = 1; i <= gap; i++) {
      if (border(at(k + i))) { k += i; i = 0 }
      else if (k + i >= w || isText(at(k + i))) return 0
    }
    return k + 1
  }
  const x0 = frame(k => k, Math.ceil(w * 0.2)), x1 = w - frame(k => w - 1 - k, reach)
  // 세로선만 늘어선 상자(바코드)는 양쪽 테두리가 엇갈린다 — 남길 글이 없으면 자르지 않는다
  return x0 < x1 && (y0 > 0 || y1 < h || x0 > 0 || x1 < w) ? { x0, x1, y0, y1 } : null
}

/** 키 큰 잉크 덩어리의 가로 구간: 글자 높이 절반 이상 성분을 x 가 겹치는 것끼리 묶는다(한 글자 = 한 덩어리, 점·쉼표는 안 셈) */
export function tallInkRuns(gray: Uint8Array, w: number, h: number, ink: InkStats): Array<{ x0: number; x1: number }> {
  const { comps } = components(gray, w, h, ink), charH = tallest(comps)
  return chain(comps.filter(c => c.y1 - c.y0 >= charH * 0.5)).map(({ x0, x1 }) => ({ x0, x1 }))
}

/** 키 큰 잉크 덩어리 수 (tallInkRuns) */
export const tallInkCount = (...crop: Parameters<typeof tallInkRuns>): number => tallInkRuns(...crop).length

/** 세로로 쌓인 글자로 볼 잉크 키/폭 비 — 한 글자는 1 안팎, 두 글자 세로쓰기는 2 안팎 */
const STACK_INK_RATIO = 1.6

/**
 * 세로로 쌓인 두세 글자 상자의 글자 띠 — 표 머리 "서/울"·"부/산" 은 여백 붙은 검출 상자 키가 폭의 1.3배라 세로 상자 가르기(engine TALL_RATIO)에
 * 안 걸려 한 줄로 읽히고("설울"·빈 글) 버려진다. 잉크가 폭의 STACK_INK_RATIO 배 넘게 길고 글자 띠 2~4개로 갈릴 때만 띠를 낸다
 */
export function stackedGlyphBands(gray: Uint8Array, w: number, h: number, ink: InkStats): Band[] | null {
  const { x0, x1, y0, y1 } = inkBounds(gray, w, h, ink)
  if (y1 - y0 < STACK_INK_RATIO * (x1 - x0)) return null
  const bands = splitRowBands(gray, w, h, ink, 0.45)
  return bands.length > 1 && bands.length < 5 ? bands : null
}
