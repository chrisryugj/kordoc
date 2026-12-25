import type { Shape } from "./watermark.js"

/** 글자·괘선이 테두리를 잘라도 남은 호의 격자로 두 겹 원의 중심을 맞추고, 그 테두리 화소를 keep 에 넘긴다. */
export function doubleRing(shape: Shape, tolerance: number, keep: (p: number) => void): boolean {
  const { width, height, step, cols, row, low, somePixel, cells, w, h, tone } = shape, longer = Math.max(w, h), size = cells.length
  if (longer < 20 || Math.min(w, h) * 2 < longer) return false
  // x² + y² = 2ax + 2by + c 를 최소제곱법으로 맞춰 (a,b)를 구한다.
  let sx = 0, sy = 0, xx = 0, xy = 0, yy = 0, xq = 0, yq = 0
  for (const i of cells) {
    const x = i % cols, y = row(i), q = x * x + y * y
    sx += x
    sy += y
    xx += x * x
    yy += y * y
    xy += x * y
    xq += x * q
    yq += y * q
  }
  const q = (xx + yy) / size
  xx -= sx * sx / size
  yy -= sy * sy / size
  xy -= sx * sy / size
  xq -= sx * q
  yq -= sy * q
  const det = 2 * (xx * yy - xy * xy)
  const a = (xq * yy - yq * xy) / det, b = (yq * xx - xq * xy) / det
  const radius = Math.sqrt((xx + yy) / size + (a - sx / size) ** 2 + (b - sy / size) ** 2)
  if (!(det > 0 && radius >= longer * 0.4 && radius <= longer * 0.75)) return false
  const cx = (a + 0.5) * step - 0.5, cy = (b + 0.5) * step - 0.5
  // 기준 반지름의 1/4부터 두 배까지 본다. 얇은 원은 격자에서 끊기기 쉬워 원본에서 16개 방향의 농도를 확인한다.
  const start = Math.floor(radius * step / 4)
  // 기울여 찍은 도장의 두 축은 공분산으로 추정한다. 원으로 확인되지 않고 축 차이가 작을 때만 타원(k=1)도 본다.
  const skew = Math.hypot(xx - yy, 2 * xy) / (xx + yy)
  return [0, 1].some(k => {
    if (k && skew >= 0.25) return false
    const counts = new Uint8Array(Math.ceil(radius * step * 1.75)), ex = k * (xx - yy) / (2 * (xx + yy)), ey = k * xy / (xx + yy)
    for (let turn = 0; turn < 16; turn++) {
      const cos = Math.cos(turn * Math.PI / 8), sin = Math.sin(turn * Math.PI / 8)
      const dx = cos * (1 + ex) + sin * ey, dy = sin * (1 - ex) + cos * ey
      for (let j = 0; j < counts.length; j++) {
        const x = Math.round(cx + dx * (start + j)), y = Math.round(cy + dy * (start + j))
        if (x < 0 || x >= width || y < 0 || y >= height) break
        if (Math.abs(low((y * width + x) * 4) - tone) <= tolerance) counts[j]++
      }
    }
    // 둥근 글자 한 획이 찌그러져도 두 원이 되지 않도록 원 사이의 빈 구간도 확인한다.
    let first = -1, last = -1, gap = 0, separated = false
    counts.forEach((c, j) => {
      if (c <= 4) gap++
      else if (gap < step * 2) gap = 0
      if (c < 12) return
      if (first < 0) {
        first = j
        gap = 0
      } else if (gap) separated = true
      last = j
    })
    if (!separated) return false
    // 기울어진 테두리는 중심에서 먼 가장자리까지 같은 농도인 방향이 일부만 남는다.
    while (counts[first - 1] > 4) first--
    while (counts[last + 1] > 4) last++
    const inner = Math.max(0, (start + first) * (1 - k * skew / 2) - step * 2), outer = (start + last) * (1 + k * skew / 2) + step * 2
    somePixel(Math.ceil(cx - outer), Math.ceil(cy - outer), Math.floor(cx + outer) + 1, Math.floor(cy + outer) + 1, (p, x, y) => {
      const r2 = (x - cx) ** 2 + (y - cy) ** 2
      if (r2 >= inner ** 2 && r2 <= outer ** 2) keep(p)
    })
    return true
  })
}
