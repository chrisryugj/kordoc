import type { PageArtwork } from "./page-artwork.js"

export type CopyPixels = (source: Uint8Array) => Uint8Array
type Test = (at: number, x: number, y: number) => unknown

/** 너비 w·높이 h 판에서 사각형 안의 자리를 위에서부터 훑는다. 판 밖은 자르고, test 가 참인 자리에서 멈춰 참을 돌려준다. */
const scanner = (w: number, h: number, unit: number) => (x0: number, y0: number, x1: number, y1: number, test: Test) => {
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) if (test((y * w + x) * unit, x, y)) return true
  }
  return false
}

/** 쪽을 step 화소 칸으로 나눈 격자. p 는 RGBA 화소의 바이트 자리, i 는 왼쪽 위부터 센 칸 번호다. */
export function grid(data: Uint8Array, width: number, height: number, step: number) {
  const cols = Math.floor(width / step), rows = Math.floor(height / step), mid = Math.floor(step / 2), somePixel = scanner(width, height, 4)
  const row = (i: number) => i / cols | 0
  const at = (x: number, y: number) => ((y * step + mid) * width + x * step + mid) * 4
  const least = (p: number) => Math.min(data[p], data[p + 1], data[p + 2]), most = (p: number) => Math.max(data[p], data[p + 1], data[p + 2])
  // 불투명하지 않은 화소의 low·high 는 NaN 이라 어떤 비교도 참이 되지 않는다.
  const low = (p: number) => data[p + 3] === 255 ? least(p) : NaN
  const high = (p: number) => data[p + 3] === 255 ? most(p) : NaN
  return {
    data, width, height, step, cols, rows, n: cols * rows, mid, row, least, most, low, high, somePixel,
    someCell: scanner(cols, rows, 1),
    /** 채널 차 */
    chroma: (p: number) => high(p) - low(p),
    /** 칸 한가운데 화소. at 은 칸을 열·행으로 받는다. */
    at, center: (i: number) => at(i % cols, row(i)),
    /** 칸과 그 둘레 pad 화소 안을 훑는다. */
    around: (i: number, pad: number, test: Test) =>
      somePixel(i % cols * step - pad, row(i) * step - pad, (i % cols + 1) * step + pad, (row(i) + 1) * step + pad, test),
    /** 상하좌우로 맞닿은 화소 */
    beside: (p: number, test: (p: number) => boolean) => test(p - 4) || test(p + 4) || test(p - width * 4) || test(p + width * 4),
  }
}
export type Grid = ReturnType<typeof grid>

/** 농도마다 센 수와 빨강·파랑의 합. top 은 가장 잦은 농도이고, 수가 같으면 먼저 그 수에 이른 농도다. */
export class Tally {
  counts = new Uint32Array(256)
  red = new Uint32Array(256)
  blue = new Uint32Array(256)
  top = 0

  add(tone: number, r = 0, b = 0): void {
    this.red[tone] += r
    this.blue[tone] += b
    if (++this.counts[tone] > this.most) this.top = tone
  }

  get most() { return this.counts[this.top] }
  /** 가장 잦은 농도의 평균 빨강·파랑 */
  get tint() { return [this.red, this.blue].map(sum => sum[this.top] / this.most) }
}

/** 농도가 from 이상 to 이하이고 상하좌우 셋 이상이 획(peak 에서 tolerance 안)인 안쪽 칸. 가는 괘선과 글자 가장자리는 빠진다. */
export function insideStroke({ cols, n }: Grid, tones: ArrayLike<number>, peak: number, tolerance: number, from = peak - tolerance, to = peak + tolerance): number[] {
  const cells: number[] = []
  for (let i = cols; i < n - cols; i++) {
    if (tones[i] >= from && tones[i] <= to && i % cols && (i + 1) % cols &&
        [1, -1, cols, -cols].filter(d => Math.abs(tones[i + d] - peak) <= tolerance).length >= 3) cells.push(i)
  }
  return cells
}

/** 획 칸들의 무게중심과 분산·공분산 */
export function spread(cells: number[], { cols, row }: Grid) {
  const mean = (f: (x: number, y: number) => number) => cells.reduce((sum, i) => sum + f(i % cols, row(i)), 0) / cells.length
  const mx = mean(x => x), my = mean((_, y) => y)
  return { mx, my, vx: mean(x => x * x) - mx * mx, vy: mean((_, y) => y * y) - my * my, cov: mean((x, y) => x * y) - mx * my }
}

/** 획 칸 중심에서 두 칸 안의 화소를 한 번씩만 본다. 칸이 위에서부터 오므로 열마다 마지막으로 본 행 아래에서 이어 간다. */
export function aroundStroke({ width, height, step, cols, mid, row }: Grid, cells: number[], pad: number, visit: (p: number) => void): void {
  const bottom = new Uint32Array(width), radius = step * 2
  for (const i of cells) {
    const cx = i % cols * step + mid, cy = row(i) * step + mid, end = Math.min(height - 1 - pad, cy + radius)
    for (let x = Math.max(pad, cx - radius); x <= Math.min(width - 1 - pad, cx + radius); x++) {
      for (let y = Math.max(pad, bottom[x] + 1, cy - radius); y <= end; y++) visit((y * width + x) * 4)
      bottom[x] = end
    }
  }
}

/** 옅은 무늬가 없을 때만, 본문을 가로지르는 짙은 회색 사선 문구를 찾는다. */
export function darkDiagonal(g: Grid, copy: CopyPixels, art?: PageArtwork): Uint8Array {
  const { data, width, height, step, cols, rows, n, row, least, most, low, chroma, at, beside } = g
  // RGBA와 BGRA에서 같은 녹색 채널만 4칸마다 먼저 본다. 회색 반점이 드문 쪽은 여기서 끝낸다.
  const probe = new Tally(), grays = new Tally()
  for (let y = 0; y < rows; y += 4) for (let x = 0; x < cols; x += 4) {
    const v = data[at(x, y) + 1]
    if (v >= 105 && v < 145) probe.add(v)
  }
  if (probe.most < n * 0.00005) return data
  const tones = new Int16Array(n)
  for (let y = 0; y < rows; y++) for (let x = 0, p = at(0, y); x < cols; x++, p += step * 4) {
    const v = most(p), gray = data[p + 3] === 255 && v - least(p) <= 5
    tones[y * cols + x] = gray ? v : -1
    if (gray && v >= 110 && v < 145) grays.add(v)
  }
  const peak = grays.top
  if (grays.most < n * 0.0015) return data

  // 중심과 이웃 세 칸 이상이 같은 농도인 굵은 획으로만 직선을 맞춘다.
  const near = (i: number) => Math.abs(tones[i] - peak) <= 8
  const strokes = insideStroke(g, tones, peak, 8), count = strokes.length, last = new Int32Array(cols), split = new Set<number>()
  for (const i of strokes) {
    const x = i % cols, y = row(i)
    if (last[x] && y - last[x] > Math.min(cols, rows) * 0.015 && tones[Math.floor((last[x] + y) / 2) * cols + x] >= 235) split.add(x)
    last[x] = y
  }
  if (count < n * 0.005 || count > n * 0.06 || split.size < cols * 0.2 || split.size > cols * 0.85) return data
  // 두 축에 걸쳐 충분히 길고 한 직선에 밀집해야 한다.
  const { mx, my, vx, vy, cov } = spread(strokes, g)
  if (vx < cols * cols * 0.025 || vy < rows * rows * 0.025 || cov * cov < 0.95 * vx * vy) return data

  // 단선·평행선 제외. 중심선에도 획과 흰 틈이 있고, 멀리 떨어진 여러 곳에서 본문 잉크가 획을 갈라야 한다.
  const line = (x: number) => my + (x - mx) * cov / vx
  const onBand = (i: number) => Math.abs(row(i) - line(i % cols)) < rows * 0.095
  let letters = 0, blank = 0, runs = 0
  for (let x = 0; x < cols; x++) {
    const i = Math.round(line(x)) * cols + x
    if (tones[i] >= 235) blank++
    if (!near(i)) continue
    if (blank >= 2) runs++
    letters++
    blank = 0
  }
  if (letters < cols * 0.12 || runs < 6) return data
  // 세 방향이 회색인 잉크만 교차로 센다. 끊기지 않는 표·차트의 괘선은 제외된다.
  const crossings = insideStroke(g, tones, peak, 8, 0, (peak - 1) / 2).filter(onBand).map(i => i % cols).sort((a, b) => a - b)
  if (crossings.length < 8 || crossings[crossings.length - 1] - crossings[0] < cols * 0.25) return data

  // 사선 방향으로 조금 밀었을 때 같은 획이 주기적으로 겹치면 빗금이나 반복 도형이다.
  const band = strokes.filter(onBand), sample = band.filter((_, k) => k % Math.ceil(count / 1024) === 0)
  for (let dx = Math.max(4, Math.round(cols * 0.03)); dx < cols * 0.23; dx++) {
    const delta = dx + Math.round(dx * cov / vx) * cols
    if (sample.filter(i => i % cols >= dx && near(i - delta)).length >= sample.length * 0.6) return data
  }

  const out = copy(data)
  aroundStroke(g, band, 1, p => {
    const v = low(p)
    // 본문 글자 가장자리의 회색은 글자 쪽에 남긴다.
    if (v >= Math.max(110, peak - 14) && v < 250 && chroma(p) <= 8 && !(v > peak && beside(p, q => least(q) < 100))) {
      out[p] = out[p + 1] = out[p + 2] = Math.min(255, Math.round(v * 255 / peak))
    }
  })
  art?.keepFigures(data, out, width, height)
  return out
}
