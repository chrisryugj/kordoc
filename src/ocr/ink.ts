/** 검출 박스 픽셀 분석의 바탕(line-split.ts 에서 나눔): 박스 휘도 추출, 잉크 대비 통계, 잉크 연결 성분 */

/** 배열 하나에 매달아 두는 최근 값의 수 — 쪽 픽셀이면 최근 상자 수 */
const RECENT = 64

/**
 * 같은 배열·같은 인자로 다시 부르면 앞서 구한 값을 준다 — 엔진은 줄마다 같은 상자를 여러 판정에 되풀이해 넘긴다. 값을 나눠 쓰므로 받는
 * 쪽은 제자리에서 바꾸지 않는다(정렬은 복사한 뒤에)
 */
function remember<A extends unknown[], R>(make: (source: Uint8Array, ...rest: A) => R, memo = new WeakMap<Uint8Array, Map<string, R>>()) {
  return (source: Uint8Array, ...rest: A): R => {
    const key = JSON.stringify(rest), kept = memo.get(source) ?? new Map<string, R>()
    if (!kept.has(key)) {
      memo.set(source, kept.set(key, make(source, ...rest)))
      if (kept.size > RECENT) kept.delete(kept.keys().next().value!)
    }
    return kept.get(key)!
  }
}

const crops = new WeakMap<Uint8Array, Map<string, Uint8Array>>()

/** 떠 둔 상자를 버린다 — 쪽 픽셀은 바뀔 수 있어(워터마크 보정이 같은 버퍼를 고쳐 쓴다) 엔진이 쪽을 읽기 시작할 때 부른다 */
export function forgetInk(rgba: Uint8Array): void {
  crops.delete(rgba)
}

/** RGBA 페이지에서 박스 영역 휘도(BT.601 정수 근사) 추출 */
export const grayCrop = remember((rgba, pageW: number, box: { x: number; y: number; w: number; h: number }): Uint8Array => {
  const out = new Uint8Array(box.w * box.h)
  for (let y = 0; y < box.h; y++) {
    let si = ((box.y + y) * pageW + box.x) * 4
    let di = y * box.w
    for (let x = 0; x < box.w; x++, si += 4, di++) {
      out[di] = (rgba[si] * 77 + rgba[si + 1] * 150 + rgba[si + 2] * 29) >> 8
    }
  }
  return out
}, crops)

/** 휘도 분포 (256칸) */
export const histogram = remember((gray): Uint32Array => {
  const hist = new Uint32Array(256)
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++
  return hist
})

/** 어두운 쪽부터 줄 세운 휘도의 rank 번째(0 부터) */
export function grayAt(gray: Uint8Array, rank: number): number {
  const hist = histogram(gray)
  let v = 0
  for (let n = hist[0]; n <= rank;) n += hist[++v]
  return v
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

/** Otsu 이진화 — 잉크 극성(소수 클래스)과 대비. 한 가지 휘도뿐이면 대비 0 */
export const inkStats = remember((gray): InkStats => {
  const hist = histogram(gray), total = gray.length
  let sumAll = 0
  for (let v = 0; v < 256; v++) sumAll += v * hist[v]
  let wB = 0, sumB = 0, best = -1, stats: InkStats = { threshold: 127, darkInk: true, contrast: 0, inkRatio: 0 }
  for (let t = 0; t < 256; t++) {
    wB += hist[t]
    sumB += t * hist[t]
    const wF = total - wB
    if (wB === 0 || wF === 0) continue
    const mB = sumB / wB, mF = (sumAll - sumB) / wF
    const between = wB * wF * (mB - mF) * (mB - mF)
    if (between > best) { best = between; stats = { threshold: t, darkInk: wB <= wF, contrast: mF - mB, inkRatio: Math.min(wB, wF) / total } }
  }
  return stats
})

export type Comp = { x0: number; x1: number; y0: number; y1: number; id: number }

/**
 * 글자 잉크 연결 성분(8-이웃) — 성분마다 bbox, label 은 픽셀별 성분 번호(0 = 배경). 박스를 관통하는 칸 경계
 * 괘선 성분(박스 높이·폭의 85%+, inkBounds 와 같은 기준)은 글자가 아니라 뺀다 — 괘선이 가장 큰 성분이 되면
 * 글자 높이가 부풀어 숫자들이 "점"으로 잡혔다(goesan-budget-2013 두 칸을 문 박스 "8,000 │ 1,000").
 * 잉크 외곽에 맞춘 상자(tight)에서는 글자도 높이를 다 채우므로 폭으로만 괘선을 거른다.
 * 번호는 뺀 괘선까지 차례로 매겨 성분마다 하나뿐이다 — 괘선이 다음 글자와 번호를 나눠 쓰면 그 글자의 획으로 세졌다(칸 괘선 옆 "II" → "Ⅲ")
 */
export const components = remember((gray, w: number, h: number, ink: InkStats, crop: "detected" | "tight" = "detected"): { comps: Comp[]; label: Int32Array } => {
  // 밝은 잉크는 휘도를 뒤집어 어두운 잉크처럼 본다
  const cut = Math.floor(ink.threshold), flip = ink.darkInk ? 0 : 255, darkest = ink.darkInk ? cut : 254 - cut
  // 행마다 잉크 토막 [from, to) 을 뜨고, 닿는 윗행 토막과 한 성분으로 잇는다 — first 는 같은 성분의 더 앞선 토막(없으면 자신)
  const from: number[] = [], to: number[] = [], first: number[] = []
  const root = (i: number) => { while (first[i] !== i) i = first[i] = first[first[i]]; return i }
  for (let y = 0, above = 0; y < h; y++) {
    const row = from.length, end = (y + 1) * w
    for (let p = end - w; p < end; p++) {
      if ((gray[p] ^ flip) > darkest) continue
      const i = from.length, start = p
      while (++p < end && (gray[p] ^ flip) <= darkest);
      from.push(start)
      to.push(p)
      first.push(i)
      // 닿을 수 없는 윗행 토막은 넘긴다 — 이 행 첫 토막에서는 늘 멈춘다
      while (to[above] < start - w) above++
      for (let j = above; j < row && from[j] <= p - w; j++) {
        const a = root(i), b = root(j)
        first[Math.max(a, b)] = Math.min(a, b)
      }
    }
    above = row
  }
  // 성분 차례는 첫 화소 차례 — 가장 앞선 토막이 성분을 연다
  const owner: Comp[] = [], comps: Comp[] = [], label = new Int32Array(w * h)
  for (let i = 0; i < from.length; i++) {
    const y = Math.floor(from[i] / w), x0 = from[i] - y * w, x1 = to[i] - y * w
    const c = owner[root(i)] ?? { x0, x1, y0: y, y1: y, id: 0 }
    c.x0 = Math.min(c.x0, x0)
    c.x1 = Math.max(c.x1, x1)
    c.y1 = y + 1
    owner.push(c)
  }
  for (let i = 0, count = 0; i < from.length; i++) {
    const c = owner[i]
    if (first[i] === i) {
      c.id = ++count
      if ((crop === "tight" || c.y1 - c.y0 < h * 0.85) && c.x1 - c.x0 < w * 0.85) comps.push(c)
    }
    for (let p = from[i]; p < to[i]; p++) label[p] = c.id
  }
  return { comps, label }
})
