export interface Ring { cx: number; cy: number; inner: number; outer: number }

/** 글자·괘선이 테두리를 잘라도 남은 호의 격자로 원의 중심을 맞춘다. */
export function doubleRing(data: Uint8Array, width: number, step: number, tiles: Int32Array,
  w: number, h: number, tone: number, tolerance: number): Ring | undefined {
  const span = Math.max(w, h)
  if (span < 20 || Math.min(w, h) * 2 < span) return
  const cols = Math.floor(width / step), size = tiles.length
  // x² + y² = 2ax + 2by + c 를 최소제곱법으로 맞춰 (a,b)를 구한다.
  let sx = 0, sy = 0, xx = 0, xy = 0, yy = 0, xq = 0, yq = 0
  for (let k = 0; k < size; k++) {
    const x = tiles[k] % cols, y = Math.floor(tiles[k] / cols), q = x * x + y * y
    sx += x; sy += y; xx += x * x; yy += y * y; xy += x * y; xq += x * q; yq += y * q
  }
  const q = (xx + yy) / size
  xx -= sx * sx / size; yy -= sy * sy / size; xy -= sx * sy / size
  xq -= sx * q; yq -= sy * q
  const det = 2 * (xx * yy - xy * xy)
  if (det <= 0) return
  const a = (xq * yy - yq * xy) / det, b = (yq * xx - xq * xy) / det
  const radius = Math.sqrt((xx + yy) / size + (a - sx / size) ** 2 + (b - sy / size) ** 2)
  if (!(radius >= span * 0.4 && radius <= span * 0.75)) return
  const cx = (a + 0.5) * step - 0.5, cy = (b + 0.5) * step - 0.5
  // 기준 반지름의 1/4부터 두 배까지 본다. 얇은 원은 격자에서 끊기기 쉬워 원본에서 16개 방향의 농도를 확인한다.
  const start = Math.floor(radius * step / 4), height = data.length / (width * 4)
  const counts = new Uint8Array(Math.ceil(radius * step * 1.75))
  // 기울여 찍은 도장의 두 축은 공분산으로 추정한다. 원으로 확인되지 않고 축 차이가 작을 때만 타원도 본다.
  const skew = Math.hypot(xx - yy, 2 * xy) / (xx + yy)
  function sample(ellipse: boolean): Ring | undefined {
    const ex = ellipse ? (xx - yy) / (2 * (xx + yy)) : 0
    const ey = ellipse ? xy / (xx + yy) : 0
    if (ellipse) counts.fill(0)
    for (let k = 0; k < 16; k++) {
      const cos = Math.cos(k * Math.PI / 8), sin = Math.sin(k * Math.PI / 8)
      const dx = cos * (1 + ex) + sin * ey, dy = sin * (1 - ex) + cos * ey
      for (let j = 0; j < counts.length; j++) {
        const x = Math.round(cx + dx * (start + j)), y = Math.round(cy + dy * (start + j))
        if (x < 0 || x >= width || y < 0 || y >= height) break
        const p = (y * width + x) * 4
        const low = Math.min(data[p], data[p + 1], data[p + 2])
        if (data[p + 3] === 255 && Math.abs(low - tone) <= tolerance) counts[j]++
      }
    }
    // 둥근 글자 한 획이 찌그러져도 두 원이 되지 않도록 원 사이의 빈 구간도 확인한다.
    const minGap = step * 2
    let first = -1, last = -1, gap = 0, separated = false
    for (let j = 0; j < counts.length; j++) {
      if (counts[j] <= 4) {
        if (first >= 0) gap++
        continue
      }
      if (gap < minGap) gap = 0
      if (counts[j] < 12) continue
      if (first < 0) first = j
      else if (gap >= minGap) separated = true
      last = j
    }
    if (!separated) return
    // 기울어진 테두리는 중심에서 먼 가장자리까지 같은 농도인 방향이 일부만 남는다.
    while (first > 0 && counts[first - 1] > 4) first--
    while (last + 1 < counts.length && counts[last + 1] > 4) last++
    const stretch = ellipse ? skew / 2 : 0
    const inner = Math.max(0, (start + first) * (1 - stretch) - step * 2)
    return { cx, cy, inner, outer: (start + last) * (1 + stretch) + step * 2 }
  }
  return sample(false) ?? (skew < 0.25 ? sample(true) : undefined)
}

/** 글자나 괘선에 끊겨 다른 성분으로 처리한 도장 테두리도 돌려놓는다. */
export function restoreRings(data: Uint8Array, result: Uint8Array, width: number, height: number, rings: Ring[]): void {
  for (const { cx, cy, inner, outer } of rings) {
    const end = Math.min(width - 1, Math.floor(cx + outer))
    for (let y = Math.max(0, Math.ceil(cy - outer)); y <= Math.min(height - 1, cy + outer); y++) {
      const dy2 = (y - cy) ** 2
      for (let x = Math.max(0, Math.ceil(cx - outer)); x <= end; x++) {
        const r2 = (x - cx) ** 2 + dy2
        if (r2 < inner ** 2 || r2 > outer ** 2) continue
        const p = (y * width + x) * 4
        result[p] = data[p]; result[p + 1] = data[p + 1]; result[p + 2] = data[p + 2]
      }
    }
  }
}
