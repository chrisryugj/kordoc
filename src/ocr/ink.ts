/** 검출 박스 픽셀 분석의 바탕(line-split.ts 에서 나눔): 박스 휘도 추출, 잉크 대비 통계, 잉크 연결 성분 */

/** RGBA 페이지에서 박스 영역 휘도(BT.601 정수 근사) 추출 */
export function grayCrop(
  rgba: Uint8Array,
  pageW: number,
  box: { x: number; y: number; w: number; h: number },
): Uint8Array {
  const out = new Uint8Array(box.w * box.h)
  for (let y = 0; y < box.h; y++) {
    let si = ((box.y + y) * pageW + box.x) * 4
    let di = y * box.w
    for (let x = 0; x < box.w; x++, si += 4, di++) {
      out[di] = (rgba[si] * 77 + rgba[si + 1] * 150 + rgba[si + 2] * 29) >> 8
    }
  }
  return out
}

export interface InkStats {
  /** Otsu 임계값 */
  threshold: number
  /** 잉크 = 소수 클래스. true 면 어두운 쪽이 잉크(일반 문서) */
  darkInk: boolean
  /** 두 클래스 평균 휘도 차 (0~255) — 글자 대비 */
  contrast: number
  /** 잉크 픽셀 비율 */
  inkRatio: number
}

/** Otsu 이진화 — 잉크 극성(소수 클래스)과 대비 */
export function inkStats(gray: Uint8Array): InkStats {
  const hist = new Uint32Array(256)
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++
  const total = gray.length
  let sumAll = 0
  for (let v = 0; v < 256; v++) sumAll += v * hist[v]
  let wB = 0, sumB = 0, best = -1, thr = 127
  for (let t = 0; t < 256; t++) {
    wB += hist[t]
    if (wB === 0) continue
    const wF = total - wB
    if (wF === 0) break
    sumB += t * hist[t]
    const mB = sumB / wB
    const mF = (sumAll - sumB) / wF
    const between = wB * wF * (mB - mF) * (mB - mF)
    if (between > best) { best = between; thr = t }
  }
  let nDark = 0, sDark = 0
  for (let v = 0; v <= thr; v++) { nDark += hist[v]; sDark += v * hist[v] }
  const nLight = total - nDark
  const sLight = sumAll - sDark
  if (nDark === 0 || nLight === 0) return { threshold: thr, darkInk: true, contrast: 0, inkRatio: 0 }
  const darkInk = nDark <= nLight
  return {
    threshold: thr,
    darkInk,
    contrast: sLight / nLight - sDark / nDark,
    inkRatio: (darkInk ? nDark : nLight) / total,
  }
}

export type Comp = { x0: number; x1: number; y0: number; y1: number; id: number }

/**
 * 글자 잉크 연결 성분(8-이웃) — 성분마다 bbox, label 은 픽셀별 성분 번호(0 = 배경). 박스를 관통하는 칸 경계
 * 괘선 성분(박스 높이·폭의 85%+, inkBounds 와 같은 기준)은 글자가 아니라 뺀다 — 괘선이 가장 큰 성분이 되면
 * 글자 높이가 부풀어 숫자들이 "점"으로 잡혔다(goesan-budget-2013 두 칸을 문 박스 "8,000 │ 1,000").
 * 잉크 외곽에 맞춘 상자(tight)에서는 글자도 높이를 다 채우므로 폭으로만 괘선을 거른다.
 */
export function components(gray: Uint8Array, w: number, h: number, ink: InkStats, crop: "detected" | "tight" = "detected"): { comps: Comp[]; label: Int32Array } {
  const isInk = (v: number) => (ink.darkInk ? v <= ink.threshold : v > ink.threshold)
  const comps: Comp[] = []
  const label = new Int32Array(w * h)
  const stack: number[] = []
  for (let p0 = 0; p0 < w * h; p0++) {
    if (label[p0] || !isInk(gray[p0])) continue
    const c = { x0: w, x1: 0, y0: h, y1: 0, id: comps.length + 1 }
    label[p0] = c.id
    stack.push(p0)
    while (stack.length) {
      const p = stack.pop()!
      const x = p % w, y = (p / w) | 0
      if (x < c.x0) c.x0 = x
      if (x + 1 > c.x1) c.x1 = x + 1
      if (y < c.y0) c.y0 = y
      if (y + 1 > c.y1) c.y1 = y + 1
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
        const q = ny * w + nx
        if (!label[q] && isInk(gray[q])) { label[q] = c.id; stack.push(q) }
      }
    }
    if ((crop === "tight" || c.y1 - c.y0 < h * 0.85) && c.x1 - c.x0 < w * 0.85) comps.push(c)
  }
  return { comps, label }
}
