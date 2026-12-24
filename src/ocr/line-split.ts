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
export { grayCrop, inkStats } from "./ink.js"
export type { InkStats } from "./ink.js"
export { leadingTriangle, arrowGlyph, bracketFeatures, slantedPair, romanStems, circledAt, ringBoxes, quoteHead, gapGlyphs, ringBullet, dashRatio, leadingRing, discAt, serifOne, starRun, bracketShape, leadingBullet } from "./glyph-shapes.js"
export type { BracketFeatures } from "./glyph-shapes.js"
export { checkboxFrames } from "./checkbox-frames.js"
export type { CheckboxFrame } from "./checkbox-frames.js"

/**
 * 행 투영의 빈 띠로 밴드 분할. 반환: 밴드별 [y0, y1) 행 구간과 괘선을 뺀 잉크 [x0, x1) 열 구간
 * (박스 로컬). 분할 불가면 길이 1.
 * @param minBandRatio 밴드 최소 높이 = 이 비율 × 글자 크기. 이보다 얇은 조각(한 글자 안의
 *   획 띠 "을"의 ㅇ/ㅡ/ㄹ, 밑줄, 박스 끝에 걸린 이웃 글자 조각)은 간격이 좁은 쪽 이웃 밴드에
 *   흡수된다. 글자 크기는 밴드별 잉크 가로 폭의 중앙값 — 박스 폭은 unclip 여백만큼 글자보다
 *   넓고(◎ 40px 에 박스 92px) 박스 전체 잉크 폭은 옆 열 글자 조각에 끌려가서, 둘 다 쓰면
 *   제대로 된 글자 밴드까지 합쳐진다(함평 목차 실측). 획 조각도 가로 폭은 글자 폭(ㅡ)이라
 *   중앙값이 흔들리지 않는다
 */
export function splitRowBands(
  gray: Uint8Array,
  w: number,
  h: number,
  ink: InkStats,
  minBandRatio: number,
): Array<{ y0: number; y1: number; x0: number; x1: number }> {
  const isInk = (v: number) => (ink.darkInk ? v <= ink.threshold : v > ink.threshold)
  // 박스를 관통하는 괘선 — 세로선(행 85%+ 에 잉크인 열)은 투영에서 빼고, 가로선(남은 폭
  // 85%+ 가 잉크인 행)은 빈 행(구분자)으로 본다. 표 칸 사이 세로쓰기 라벨("국/균/도/시")
  // 박스는 칸 경계 세로선을 끼고 잡혀 빈 행이 하나도 없다(부천 예산서 실측)
  const colInk = new Uint32Array(w)
  for (let y = 0; y < h; y++) {
    const off = y * w
    for (let x = 0; x < w; x++) if (isInk(gray[off + x])) colInk[x]++
  }
  const ruleCol = new Uint8Array(w)
  let liveW = 0
  for (let x = 0; x < w; x++) { if (colInk[x] >= h * 0.85) ruleCol[x] = 1; else liveW++ }
  const rowInk = new Uint32Array(h)
  for (let y = 0; y < h; y++) {
    let n = 0
    const off = y * w
    for (let x = 0; x < w; x++) if (!ruleCol[x] && isInk(gray[off + x])) n++
    rowInk[y] = n >= liveW * 0.85 ? 0 : n
  }
  // 안티앨리어싱·잡티 허용: 폭의 2% (최소 1px) 이하면 빈 행
  const blank = Math.max(1, Math.floor(w * 0.02))
  let bands: Array<[number, number]> = []
  let start = -1
  for (let y = 0; y <= h; y++) {
    const on = y < h && rowInk[y] > blank
    if (on && start < 0) start = y
    else if (!on && start >= 0) { bands.push([start, y]); start = -1 }
  }
  const inkCols = (y0: number, y1: number): [number, number] => {
    let x0 = w, x1 = -1
    for (let y = y0; y < y1; y++) {
      const off = y * w
      for (let x = 0; x < w; x++) if (!ruleCol[x] && isInk(gray[off + x])) { if (x < x0) x0 = x; if (x > x1) x1 = x }
    }
    return x1 >= x0 ? [x0, x1 + 1] : [0, w]
  }
  if (bands.length <= 1) return [{ y0: bands[0]?.[0] ?? 0, y1: bands[0]?.[1] ?? h, x0: 0, x1: w }]
  const widths = bands.map(([y0, y1]) => { const [a, b] = inkCols(y0, y1); return b - a }).sort((a, b) => a - b)
  const charSize = widths[widths.length >> 1]
  const minBand = Math.max(3, minBandRatio * charSize)
  // 글자 안 빈 행(“업”의 어/ㅂ 사이 2px) — 간격이 글자 크기 15% 이하이고 합쳐도 한 글자
  // 높이(1.3배) 안이면 한 밴드. 세로쓰기의 글자 사이 간격은 이보다 넓고, 두 글자를 합치면
  // 높이 상한에 걸린다
  for (let i = 0; i + 1 < bands.length;) {
    const gap = bands[i + 1][0] - bands[i][1]
    if (gap <= Math.max(2, charSize * 0.15) && bands[i + 1][1] - bands[i][0] <= charSize * 1.3) {
      bands.splice(i, 2, [bands[i][0], bands[i + 1][1]])
    } else i++
  }
  // 박스 위아래 끝에 걸린 얇은 조각 = 이웃 줄 글자의 끝자락 — 합치지 않고 버린다
  while (bands.length > 1 && bands[0][0] <= 1 && bands[0][1] - bands[0][0] < minBand) bands.shift()
  while (bands.length > 1 && bands[bands.length - 1][1] >= h - 1 && bands[bands.length - 1][1] - bands[bands.length - 1][0] < minBand) bands.pop()
  // 얇은 밴드 흡수 — 간격이 더 좁은 쪽 이웃과 합침 (가장 얇은 것부터 반복)
  for (;;) {
    let idx = -1, minH = Infinity
    for (let i = 0; i < bands.length; i++) {
      const bh = bands[i][1] - bands[i][0]
      if (bh < minBand && bh < minH) { minH = bh; idx = i }
    }
    if (idx < 0 || bands.length === 1) break
    const gapPrev = idx > 0 ? bands[idx][0] - bands[idx - 1][1] : Infinity
    const gapNext = idx < bands.length - 1 ? bands[idx + 1][0] - bands[idx][1] : Infinity
    const j = gapPrev <= gapNext ? idx - 1 : idx + 1
    const a = Math.min(idx, j), b = Math.max(idx, j)
    bands = [...bands.slice(0, a), [bands[a][0], bands[b][1]], ...bands.slice(b + 1)]
  }
  if (bands.length === 1) return [{ y0: bands[0][0], y1: bands[0][1], x0: 0, x1: w }]
  return bands.map(([y0, y1]) => { const [x0, x1] = inkCols(y0, y1); return { y0, y1, x0, x1 } })
}

/** 골짜기 행 잉크가 줄 잉크 중앙값의 이 배수 이하일 때만 가른다 */
const VALLEY_MAX = 0.35

/**
 * 줄끼리 맞닿아 빈 행이 없는 여러 줄 상자를 k 줄로 가른다. 행 투영(칸 세로 괘선 열은 뺌)을 세 행씩 고르게 한 뒤 j/k 높이 둘레
 * (줄 높이 0.3배 안)에서 가장 옅은 행을 경계로 삼는다. 촘촘한 표 칸 "위장관계 / 구역 / 설사" 는 줄 사이 빈 행이 없어 splitRowBands 가
 * 한 띠로 두었다. 어느 경계든 골짜기가 VALLEY_MAX 보다 진하면 null
 */
export function valleyBands(gray: Uint8Array, w: number, h: number, ink: InkStats, k: number): Array<{ y0: number; y1: number; x0: number; x1: number }> | null {
  if (k < 2) return null
  const isInk = (v: number) => (ink.darkInk ? v <= ink.threshold : v > ink.threshold)
  const colInk = new Uint32Array(w)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (isInk(gray[y * w + x])) colInk[x]++
  const live = (x: number) => colInk[x] < h * 0.85
  const row = new Float64Array(h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (live(x) && isInk(gray[y * w + x])) row[y]++
  const sm = (y: number) => (row[Math.max(0, y - 1)] + row[y] + row[Math.min(h - 1, y + 1)]) / 3
  const inked = [...row].filter(v => v > 0).sort((a, b) => a - b)
  const med = inked[inked.length >> 1]
  if (!med) return null
  const cuts: number[] = []
  for (let j = 1; j < k; j++) {
    const c = (h * j) / k, r = (h / k) * 0.3
    let best = -1, bestV = Infinity
    for (let y = Math.max(1, Math.round(c - r)); y <= Math.min(h - 2, Math.round(c + r)); y++) { const v = sm(y); if (v < bestV) { bestV = v; best = y } }
    if (best < 0 || bestV > med * VALLEY_MAX || (cuts.length && best <= cuts[cuts.length - 1])) return null
    cuts.push(best)
  }
  const edges = [0, ...cuts, h]
  return edges.slice(1).map((y1, i) => {
    const y0 = edges[i]
    let x0 = w, x1 = -1
    for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) if (live(x) && isInk(gray[y * w + x])) { if (x < x0) x0 = x; if (x > x1) x1 = x }
    return { y0, y1, x0: x1 >= x0 ? x0 : 0, x1: x1 >= x0 ? x1 + 1 : w }
  })
}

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
export function leaderRuns(
  gray: Uint8Array,
  w: number,
  h: number,
  ink: InkStats,
  minDots: number,
): Array<[number, number]> {
  const comps = components(gray, w, h, ink).comps.sort((a, b) => a.x0 - b.x0)
  // x 구간이 겹치는 성분끼리 한 덩어리
  const blobs: Array<{ x0: number; x1: number; y0: number; y1: number }> = []
  for (const c of comps) {
    const last = blobs[blobs.length - 1]
    if (last && c.x0 < last.x1) { last.x1 = Math.max(last.x1, c.x1); last.y0 = Math.min(last.y0, c.y0); last.y1 = Math.max(last.y1, c.y1) }
    else blobs.push({ x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1 })
  }
  let charH = 0
  for (const b of blobs) charH = Math.max(charH, b.y1 - b.y0)
  if (charH < 8) return []
  const small = (c: { x0: number; x1: number; y0: number; y1: number }) => c.x1 - c.x0 <= charH * 0.3 && c.y1 - c.y0 <= charH * 0.3
  let bandTop = h, bandBot = 0
  for (const c of comps) if (!small(c)) { bandTop = Math.min(bandTop, c.y0); bandBot = Math.max(bandBot, c.y1) }
  const cy = (c: { y0: number; y1: number }) => (c.y0 + c.y1) / 2
  const isDot = (b: { x0: number; x1: number; y0: number; y1: number }) => small(b) && cy(b) >= bandTop && cy(b) <= bandBot
  const runs: Array<[number, number]> = []
  for (let i = 0; i < blobs.length;) {
    if (!isDot(blobs[i])) { i++; continue }
    let j = i
    while (j + 1 < blobs.length && isDot(blobs[j + 1]) && blobs[j + 1].x0 - blobs[j].x1 <= charH
      && Math.abs(cy(blobs[j + 1]) - cy(blobs[i])) <= charH * 0.2) j++
    const x0 = blobs[i].x0, x1 = blobs[j].x1, y = cy(blobs[i])
    const onLine = comps.some(c => !small(c) && c.y0 <= y && c.y1 >= y
      && ((c.x1 <= x0 + 2 && c.x1 >= x0 - 2 * charH) || (c.x0 >= x1 - 2 && c.x0 <= x1 + 2 * charH)))
    const run = blobs.slice(i, j + 1).filter(b => b.x0 > 0 && b.x1 < w)
    const spread = (xs: number[]) => {
      const v = [...xs].sort((a, b) => a - b).slice(xs.length >= 5 ? 1 : 0, xs.length >= 5 ? -1 : undefined)
      return v[v.length - 1] / Math.max(1, v[0])
    }
    const even = run.length >= 2 && spread(run.map(b => b.x1 - b.x0)) <= 2.5 && spread(run.map(b => b.y1 - b.y0)) <= 2.5
      && spread(run.slice(1).map((b, k) => b.x0 - run[k].x0)) <= 1.8
    if (j - i + 1 >= minDots && onLine && even) runs.push([x0, x1])
    i = j + 1
  }
  return runs
}

/**
 * 박스 안 잉크 외곽 (박스 로컬, [x0,x1)·[y0,y1)) — 관통 괘선(행/열 85%+ 잉크)의 픽셀은 뺀다.
 * det 박스는 unclip 여백만큼 글자보다 커서(본문 10pt 에 박스 높이 ≈ 1.5em) 이를 그대로
 * 좌표로 넘기면 글자 크기·줄 기준선·칸 배정이 텍스트층 아이템과 어긋난다. 표 칸 숫자 박스는
 * 칸 경계 괘선을 물고 잡히므로(고산 예산서 실측) 괘선 픽셀을 빼지 않으면 외곽이 박스 전체가
 * 된다. 잉크가 없으면 박스 전체.
 */
export function inkBounds(
  gray: Uint8Array,
  w: number,
  h: number,
  ink: InkStats,
): { x0: number; y0: number; x1: number; y1: number } {
  const isInk = (v: number) => (ink.darkInk ? v <= ink.threshold : v > ink.threshold)
  const colInk = new Uint32Array(w)
  const rowInk = new Uint32Array(h)
  for (let y = 0; y < h; y++) {
    const off = y * w
    for (let x = 0; x < w; x++) if (isInk(gray[off + x])) { colInk[x]++; rowInk[y]++ }
  }
  const ruleCol = new Uint8Array(w), ruleRow = new Uint8Array(h)
  for (let x = 0; x < w; x++) if (colInk[x] >= h * 0.85) ruleCol[x] = 1
  for (let y = 0; y < h; y++) if (rowInk[y] >= w * 0.85) ruleRow[y] = 1
  // 세로 괘선의 번진 가장자리 — 기울기 보정으로 다시 돌린 세로 괘선은 보간 때문에 옆 열로 번져(잉크 62%) 글 잉크로 잡히고, 숫자 상자가
  // 그 열의 세로 범위만큼 위아래로 부풀었다(3° 기운 예산서 "500" 19 → 44px, 세부 행이 위 행에 합쳐짐). 좌우 15% 띠의 괘선 열에 붙은
  // 열이 잉크 절반을 넘으면 괘선으로 본다. 가로 괘선 쪽에 같은 규칙을 걸면 기운 서식 표의 행이 다시 짜여 CER 이 올랐다(허가신청서 서식)
  for (const r of [ruleCol.slice()]) for (let x = 0; x < w; x++) if (!r[x] && (x < w * 0.15 || x >= w * 0.85) && ((x > 0 && r[x - 1]) || (x + 1 < w && r[x + 1])) && colInk[x] >= h * 0.5) ruleCol[x] = 1
  // 점선 칸 괘선 너머의 이웃 칸 글자 끝자락 — 점선은 잉크가 절반쯤이라 85% 문턱에 안 걸려, 숫자 상자 외곽이 윗행 쉼표 꼬리까지 늘어나
  // 이웃 행 값과 한 칸에 몰렸다(성남시 혼인 건수 표 "1,605<br>3,388"). 상자 위아래 30% 띠의 점선(짧고 고른 조각이 폭 85% 넘게)
  // 너머에 잉크가 있을 때만 그 점선과 너머를 뺀다 — 너머가 비면 그대로 둔다(외곽이 줄면 띄어 쓴 머리 "전  세" 가 글자마다 갈렸다)
  let top = 0, bottom = h
  const inkRow = (y: number) => { for (let x = 0, off = y * w; x < w; x++) if (!ruleCol[x] && isInk(gray[off + x])) return true; return false }
  for (let y = Math.floor(h * 0.3); y >= 1; y--) {
    if (ruleRow[y] || !dottedRow(gray, w, h, y, isInk)) continue
    let beyond = false
    for (let k = 0; k < y && !beyond; k++) if (!ruleRow[k] && inkRow(k) && !dottedRow(gray, w, h, k, isInk)) beyond = true
    if (beyond) { top = y + 1; break }
  }
  for (let y = Math.ceil(h * 0.7); y < h - 1; y++) {
    if (ruleRow[y] || !dottedRow(gray, w, h, y, isInk)) continue
    let beyond = false
    for (let k = y + 1; k < h && !beyond; k++) if (!ruleRow[k] && inkRow(k) && !dottedRow(gray, w, h, k, isInk)) beyond = true
    if (beyond) { bottom = y; break }
  }
  let x0 = w, x1 = -1, y0 = h, y1 = -1
  for (let y = top; y < bottom; y++) {
    if (ruleRow[y]) continue
    const off = y * w
    for (let x = 0; x < w; x++) {
      if (ruleCol[x] || !isInk(gray[off + x])) continue
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  if (x1 < x0 || y1 < y0) return { x0: 0, y0: 0, x1: w, y1: h }
  // 상자 테두리 옆 번진 띠 — 잡음·흐림·회전 보간이 섞이면 테두리에 붙은 열에 잉크가 남아(테두리 열 66/66, 바로 옆 열 20/66) 외곽이
  // 테두리까지 늘었다(조직도 팀 상자 "폐기물관리"·"산단폐기물" 이 테두리에 닿아 상자 밖 글이 됨). 외곽 끝이 괘선 열에 바로 붙은 2열
  // 안 무리(열마다 잉크 높이 45% 이하)이고 본문 잉크와 빈 열 3개 넘게 떨어져 있으면 뺀다
  const colAt = (x: number) => {
    let n = 0
    for (let y = Math.max(y0, top); y <= Math.min(y1, bottom - 1); y++) if (!ruleRow[y] && isInk(gray[y * w + x])) n++
    return n
  }
  const trimSpecks = (edge: number, d: number) => {
    let k = edge, n = 0
    for (; n < 2 && k >= 0 && k < w && !ruleCol[k] && colAt(k) > 0; n++, k -= d) if (colAt(k) > h * 0.45) return edge
    const touches = [edge + d, edge + 2 * d].some(r => r >= 0 && r < w && ruleCol[r])
    if (!touches || !n) return edge
    let gap = 0
    for (; k >= 0 && k < w && !ruleCol[k] && colAt(k) === 0; k -= d) gap++
    return gap >= 3 && k >= 0 && k < w && !ruleCol[k] ? k : edge
  }
  x1 = trimSpecks(x1, 1)
  x0 = trimSpecks(x0, -1)
  return { x0, y0, x1: x1 + 1, y1: y1 + 1 }
}

/**
 * 한 줄이 점선인가 — 조각 6개 이상이 길이 85% 넘게 걸치고, 조각·틈이 짧고(중앙값 4px 이하) 고르며(틈 최대가 중앙값의 2.5배 이하),
 * 얇다(3px 옆 줄의 같은 자리 잉크가 조각 픽셀의 30% 미만). 작은 대문자 글줄("DEPARTMENT STORE" 로고)을 가로지르는 행도
 * 짧고 고른 조각이지만 획이 옆 줄로 이어진다. at(i) = 줄의 i 번째 픽셀이 잉크인가, side(d, i) = d 만큼 옆 줄의 i 번째(없으면 null)
 */
function dottedLine(n: number, at: (i: number) => boolean, side: (d: number, i: number) => boolean | null): boolean {
  const runs: Array<[number, number]> = []
  for (let i = 0; i < n;) {
    if (!at(i)) { i++; continue }
    let e = i
    while (e < n && at(e)) e++
    runs.push([i, e])
    i = e
  }
  if (runs.length < 6 || runs[runs.length - 1][1] - runs[0][0] < n * 0.85) return false
  const med = (v: number[]) => [...v].sort((p, q) => p - q)[v.length >> 1]
  const lens = runs.map(([a, b]) => b - a), gaps = runs.slice(1).map(([a], i) => a - runs[i][1])
  const ml = med(lens), mg = med(gaps)
  if (!(ml <= 4 && mg <= 4 && Math.max(...lens) <= Math.max(3, ml * 2.5) && Math.max(...gaps) <= Math.max(3, mg * 2.5))) return false
  let px = 0
  for (const [a, b] of runs) px += b - a
  for (const d of [-3, 3]) {
    let n = 0, seen = false
    for (const [a, b] of runs) for (let i = a; i < b; i++) {
      const v = side(d, i)
      if (v === null) break
      seen = true
      if (v) n++
    }
    if (seen && n >= px * 0.3) return false
  }
  return true
}

function dottedRow(gray: Uint8Array, w: number, h: number, y: number, isInk: (v: number) => boolean): boolean {
  return dottedLine(w, x => isInk(gray[y * w + x]), (d, x) => (y + d < 0 || y + d >= h ? null : isInk(gray[(y + d) * w + x])))
}


/**
 * 한 줄 박스 위아래 끝에 걸린 이웃 줄 글자 끝자락 — 줄 간격이 좁은 칸(조직도 상자 "노동 / 시장 / 정책관")은 검출 박스가 위아래 줄
 * 글자 끝을 물어, 인식기가 그 조각을 받침으로 읽었다("노동" → "논동"·"시장" → "싫장"·"근로" → "근록", web068). 박스 끝 행(1px 안)에
 * 닿은 잉크 띠가 빈 행으로 글줄과 떨어져 있고 가장 높은 띠의 45% 미만이면, 그 띠와 다음 띠 사이 빈 행 가운데까지 잘라낸 세로 구간을
 * 낸다(높이 24px 이상, 남는 띠가 글자 두 자 이상인 글줄일 때만). 괘선(행·열 85% 이상 잉크)은 splitRowBands 처럼 빼고 본다. 좌우 끝 20% 안의 세로 테두리(상자 테두리 — 인식기가 "|"·"["·"(" 로
 * 읽었다)도 그 바깥에 글 잉크가 없으면 괘선 안쪽으로 잘라낸다. 걸린 것이 없으면 null
 */
export function edgeTrim(gray: Uint8Array, w: number, h: number, ink: InkStats): { x0: number; x1: number; y0: number; y1: number } | null {
  const isInk = (v: number) => (ink.darkInk ? v <= ink.threshold : v > ink.threshold)
  const colInk = new Uint32Array(w)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (isInk(gray[y * w + x])) colInk[x]++
  const ruleCol = new Uint8Array(w)
  let liveW = 0
  for (let x = 0; x < w; x++) { if (colInk[x] >= h * 0.85) ruleCol[x] = 1; else liveW++ }
  const blank = Math.max(1, Math.floor(w * 0.02))
  const bands: Array<[number, number]> = []
  let start = -1
  for (let y = 0; y <= h; y++) {
    let n = 0
    if (y < h) for (let x = 0; x < w; x++) if (!ruleCol[x] && isInk(gray[y * w + x])) n++
    const on = y < h && n > blank && n < liveW * 0.85
    if (on && start < 0) start = y
    else if (!on && start >= 0) { bands.push([start, y]); start = -1 }
  }
  let y0 = 0, y1 = h
  if (bands.length >= 2 && h >= 24) {
    const mh = Math.max(...bands.map(([a, b]) => b - a))
    const [top, next] = [bands[0], bands[1]], [bot, prev] = [bands[bands.length - 1], bands[bands.length - 2]]
    if (top[0] <= 1 && top[1] - top[0] < mh * 0.45) y0 = (top[1] + next[0]) >> 1
    if (bot[1] >= h - 1 && bot[1] - bot[0] < mh * 0.45) y1 = (bot[0] + prev[1] + 1) >> 1
    // 남는 띠가 글줄이어야 한다 — 글자 크기(띠 높이 30% 이상 폭) 잉크 열 토막이 둘 이상. 아이콘("Q" 로 읽힌 돋보기)·큰 장 번호 한 자
    // (옅은 "6" 의 끊긴 윗곡선이 조각으로 잘렸다)는 그대로 둔다
    if (y0 > 0 || y1 < h) {
      let runs = 0, len = 0
      for (let x = 0; x <= w; x++) {
        let on = false
        if (x < w && !ruleCol[x]) for (let y = y0; y < y1 && !on; y++) on = isInk(gray[y * w + x])
        if (on) len++
        else { if (len >= (y1 - y0) * 0.3) runs++; len = 0 }
      }
      if (runs < 2) { y0 = 0; y1 = h }
    }
  }
  // 좌우 끝 세로 괘선 — 박스 높이 95% 이상을 관통하는 열이고, 그 바깥 열엔 잉크가 없고, 안쪽으로 빈 열 틈(높이 10%, 2px 이상)을
  // 두고 글이 시작해야 한다. 큰 제목 글자의 세로 줄기("D")도 박스 높이 85% 를 넘어 테두리로 잘렸다(ODL 073 "Defensoria" → "ria")
  // 박스 위아래 끝에 걸친 가로 괘선 행(폭의 85% 넘게 잉크)은 글로 보지 않는다 — 그 행 때문에 모든 열이 글 열이 돼 테두리를 찾기 전에
  // 멈췄다(통계표 칸 상자 윗변)
  const ruleRow = new Uint8Array(h)
  for (let y = 0; y < h; y++) { let n = 0; for (let x = 0; x < w; x++) if (isInk(gray[y * w + x])) n++; if (n >= w * 0.85) ruleRow[y] = 1 }
  const textCol = (x: number) => { for (let y = y0; y < y1; y++) if (!ruleRow[y] && isInk(gray[y * w + x])) return true; return false }
  // 점선 세로선도 테두리다 — 맨 위·맨 아래 10% 에 잉크가 닿고 빈 토막이 높이 15% 이하로 촘촘한 열(잉크 35% 이상). 글자 획은 박스
  // 위아래 여백에 못 닿는다(통계표 점선 칸 사이 "60.5" → "(.5")
  const dotted = (x: number) => {
    if (colInk[x] < h * 0.35) return false
    let first = -1, last = -1, run = 0, maxRun = 0
    for (let y = 0; y < h; y++) {
      if (isInk(gray[y * w + x])) { if (first < 0) first = y; last = y; maxRun = Math.max(maxRun, first === y ? 0 : run); run = 0 } else run++
    }
    return first <= h * 0.1 && last >= h * 0.9 && maxRun <= h * 0.15
  }
  const border = (x: number) => colInk[x] >= h * 0.95 || dotted(x)
  const gap = Math.max(2, Math.round(h * 0.1))
  const clearFrom = (x: number, dir: 1 | -1) => { for (let k = 0; k < gap; k++) { const c = x + dir * k; if (c < 0 || c >= w || textCol(c)) return false } return true }
  // 겹선(‖) — 테두리 바로 안쪽(빈 틈 gap 안)에 또 테두리가 서면 둘을 한 테두리로 본다(통계표 머리 열 겹선 옆 "0:36" → ":36")
  const runEnd = (x: number, dir: 1 | -1) => {
    let e = x
    for (;;) {
      while (e + dir >= 0 && e + dir < w && border(e + dir)) e += dir
      let k = 1
      while (k <= gap && e + dir * k >= 0 && e + dir * k < w && !border(e + dir * k) && !textCol(e + dir * k)) k++
      if (k <= gap && e + dir * k >= 0 && e + dir * k < w && border(e + dir * k)) e += dir * k
      else return e
    }
  }
  let x0 = 0, x1 = w
  // 글이 먼저 나와도 끝 20% 안에 높이를 꽉 채운 실선이 있으면 그 너머는 이웃 칸 글자 끝자락이다(검출 박스가 칸 괘선을 넘어 옆 칸
  // "73.1" 의 끝을 물어 "60.5" 가 "(.5" 로 읽혔다) — 실선이고 안쪽 틈이 비었을 때만
  const solidAt = (from: number, to: number, dir: 1 | -1) => { for (let x = from; dir > 0 ? x < to : x >= to; x += dir) if (colInk[x] >= h * 0.95) return x; return -1 }
  for (let x = 0; x < w * 0.2; x++) {
    if (border(x)) { const e = runEnd(x, 1); if (clearFrom(e + 1, 1)) x0 = e + 1; break }
    if (textCol(x)) { const s = solidAt(x + 1, Math.floor(w * 0.2), 1); if (s >= 0) { const e = runEnd(s, 1); if (clearFrom(e + 1, 1)) x0 = e + 1 } break }
  }
  for (let x = w - 1; x >= w * 0.8; x--) {
    if (border(x)) { const e = runEnd(x, -1); if (clearFrom(e - 1, -1)) x1 = e; break }
    if (textCol(x)) { const s = solidAt(x - 1, Math.ceil(w * 0.8), -1); if (s >= 0) { const e = runEnd(s, -1); if (clearFrom(e - 1, -1)) x1 = e } break }
  }
  return y0 > 0 || y1 < h || x0 > 0 || x1 < w ? { x0, x1, y0, y1 } : null
}

/** 키 큰 잉크 덩어리의 가로 구간: 글자 높이 절반 이상 성분을 x 가 겹치는 것끼리 묶는다(한 글자 = 한 덩어리, 점·쉼표는 안 셈) */
export function tallInkRuns(gray: Uint8Array, w: number, h: number, ink: InkStats): Array<{ x0: number; x1: number }> {
  const { comps } = components(gray, w, h, ink)
  let charH = 0
  for (const c of comps) charH = Math.max(charH, c.y1 - c.y0)
  const runs: Array<{ x0: number; x1: number }> = []
  for (const c of comps.filter(c => c.y1 - c.y0 >= charH * 0.5).sort((a, b) => a.x0 - b.x0)) {
    const last = runs[runs.length - 1]
    if (last && c.x0 < last.x1) last.x1 = Math.max(last.x1, c.x1)
    else runs.push({ x0: c.x0, x1: c.x1 })
  }
  return runs
}

/** 키 큰 잉크 덩어리 수 (tallInkRuns) */
export function tallInkCount(gray: Uint8Array, w: number, h: number, ink: InkStats): number {
  return tallInkRuns(gray, w, h, ink).length
}

/** 세로로 쌓인 글자로 볼 잉크 키/폭 비 — 한 글자는 1 안팎, 두 글자 세로쓰기는 2 안팎 */
const STACK_INK_RATIO = 1.6

/**
 * 세로로 쌓인 두세 글자 상자의 글자 띠 — 표 머리 "서/울"·"부/산" 은 여백 붙은 검출 상자 키가 폭의 1.3배라 세로 상자 가르기(engine TALL_RATIO)에
 * 안 걸려 한 줄로 읽히고("설울"·빈 글) 버려진다. 잉크가 폭의 STACK_INK_RATIO 배 넘게 길고 글자 띠 2~4개로 갈릴 때만 띠를 낸다
 */
export function stackedGlyphBands(gray: Uint8Array, w: number, h: number, ink: InkStats): Array<{ y0: number; y1: number; x0: number; x1: number }> | null {
  const ib = inkBounds(gray, w, h, ink)
  if (ib.y1 - ib.y0 < STACK_INK_RATIO * (ib.x1 - ib.x0)) return null
  const bands = splitRowBands(gray, w, h, ink, 0.45)
  return bands.length >= 2 && bands.length <= 4 ? bands : null
}
