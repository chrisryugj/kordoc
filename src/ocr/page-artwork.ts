import type { ImageRegion } from "../pdf/image-regions.js"

interface Fill extends ImageRegion {
  tone: number; chroma: number; rgb?: number
  /** 그래프면 PDF 좌표가 도형 안인지 단면으로 가린다 */
  covers?: (x: number, y: number) => boolean
}
const MAX_FILLS = 512
const MAX_CHARTS = 32
const MAX_OUTLINE_SEGMENTS = 256
const SLICES = 128

/** 변의 두 끝 — x 좌표 또는 y 좌표 */
const ends = (s: ImageRegion, alongX: boolean) => (alongX ? [s.x1, s.x2] as const : [s.y1, s.y2] as const)

/** 닫힌 윤곽을 한 축에서 본 값 — 외접 범위, 오간 거리, 바로 앞 변과 간격이 같은 변의 수. 끊긴 윤곽이면 undefined */
function extent(path: ImageRegion[], alongX: boolean) {
  let min = Infinity, max = -Infinity, travel = 0, same = 0, step = 0, at = ends(path[path.length - 1], alongX)[1]
  for (const s of path) {
    const [from, to] = ends(s, alongX), d = to - from
    if (at !== from) return
    // 작은 간격에서는 PDF 좌표의 반올림 오차(0.005pt)까지 허용한다.
    if (d && Math.abs(d - step) <= Math.max(0.005, Math.abs(d) * 0.001)) same++
    step = d || step
    travel += Math.abs(d)
    min = Math.min(min, from); max = Math.max(max, from)
    at = to
  }
  return { min, max, size: max - min, travel, same }
}

/** 닫힌 다각형의 넓이를 외접 사각형과 비교한다. 표본을 일정 간격으로 이은 그래프는
 * 가늘어도 남기고, 그 밖에는 안을 거의 다 채운 불투명한 도형만 남긴다. */
function chartBounds(path: ImageRegion[], alpha: number) {
  if (path.length < 4) return
  const x = extent(path, true), y = x && extent(path, false)
  if (!x || !y) return
  const box = x.size * y.size
  const area = Math.abs(path.reduce((sum, s) => sum + (s.x1 * s.y2 - s.x2 * s.y1), 0)) / 2
  if (!(area > 0 && area <= box * 1.001 && Number.isFinite(box))) return
  const solid = alpha === 1 && area >= box * 0.75
  // 한 축을 한 번씩 왕복한 도형의 단면만 쓴다. 같은 색의 사선이 외접 사각형 안을 지날 수 있다.
  const sliceable = (e: typeof x) => e.travel <= 2.001 * e.size && (solid || (e.same >= 8 && e.same * 3 >= path.length))
  const alongX = sliceable(x) && (!sliceable(y) || x.size >= y.size)
  if (!alongX && !sliceable(y)) return
  // 단면마다 나가는 변과 돌아오는 변의 교점을 하나씩만 둔다. 도형 하나에 최대 1KiB.
  const values = new Float32Array(2 * SLICES).fill(NaN)
  const { min, size } = alongX ? x : y
  for (const s of path) {
    const [a, b] = ends(s, alongX).map(u => SLICES * ((u - min) / size)), [from, to] = ends(s, !alongX)
    for (let i = Math.ceil(Math.min(a, b) - 0.5); i + 0.5 < Math.max(a, b); i++) {
      const at = 2 * i + (a < b ? 0 : 1)
      if (!Number.isNaN(values[at])) return
      values[at] = from + (to - from) * ((i + 0.5 - a) / (b - a))
    }
  }
  // 좌표를 반올림해 잘게 나눈 곧은 띠도 양 끝을 빼면 두께가 거의 일정하다.
  const spans = Array.from({ length: SLICES / 2 }, (_, i) => Math.abs(values[SLICES / 2 + 2 * i] - values[SLICES / 2 + 2 * i + 1]))
  const thinnest = Math.min(...spans)
  if (!solid && (!spans.every(Number.isFinite) || (thinnest > 0 && Math.max(...spans) <= 1.5 * thinnest))) return
  const covers = (px: number, py: number) => {
    const u = ((alongX ? px : py) - min) / size, v = alongX ? py : px, j = 2 * Math.floor(u * SLICES)
    return u >= 0 && u < 1 && (v - values[j]) * (v - values[j + 1]) <= 0
  }
  return { x1: x.min, x2: x.max, y1: y.min, y2: y.max, covers }
}

/** 도형으로 그린 글자 사이의 가는 획은 살짝 기운 칸과 모양이 같다.
 * 이웃한 윤곽의 양 끝이 획 너비 안에서 나란하고, 간격이 글자 높이의 절반 이내인지 본다. */
function besideOutline(r: ImageRegion, path: ImageRegion[]): boolean {
  const flat = r.y2 - r.y1 <= r.x2 - r.x1
  const [start, end] = ends(r, flat), [left, right] = ends(r, !flat), width = right - left, height = end - start
  if (2 * width > height || width <= 0) return false
  const along = path.flatMap(s => ends(s, flat)), across = path.flatMap(s => ends(s, !flat))
  const gap = Math.max(left - Math.max(...across), Math.min(...across) - right)
  return gap >= -width / 2 && gap <= height / 2 && Math.abs(start - Math.min(...along)) <= width && Math.abs(end - Math.max(...along)) <= width
}

const rgbOf = (rgb: number) => [rgb >> 16, (rgb >> 8) & 255, rgb & 255]

/** 보정 PNG에서 삽화와 PDF가 직접 칠한 도형을 구별할 때만 보관한다. */
export class PageArtwork {
  readonly figures: ImageRegion[] = []
  readonly captioned: ImageRegion[] = []
  private readonly charts: Fill[] = []
  private readonly fills: Fill[] = []
  private images: ImageRegion[] = []

  // 바로 앞의 짧은 윤곽 또는 기운 채움만 기억해 두 그리기 순서를 모두 처리한다.
  private previous?: Fill | ImageRegion[]
  private previousColor = 0

  constructor(readonly width: number, readonly height: number) {}

  /** 흰 종이에 채움색과 불투명도를 적용한 값. 배경 그림이나 다른 도형이 있으면 아래에서 실제 화소와 대조한다. */
  readonly fill = (shape: ImageRegion | ImageRegion[], rgb: number, alpha: number, axisAligned = true): void => {
    const last = alpha === 1 && this.previousColor === rgb ? this.previous : undefined
    this.previous = undefined
    this.previousColor = rgb
    if (!rgb || rgb === 0xffffff) return
    if (Array.isArray(shape) ? this.charts.length >= MAX_CHARTS : this.fills.length >= MAX_FILLS) return
    const channels = rgbOf(rgb), lo = Math.min(...channels)
    const tone = 255 - (255 - lo) * alpha, chroma = (Math.max(...channels) - lo) * alpha
    if (tone < 128 || tone >= 245) return
    if (Array.isArray(shape)) {
      const box = chartBounds(shape, alpha)
      if (box) this.charts.push({ ...box, tone, chroma })
      else if (alpha === 1 && shape.length > 4 && shape.length <= MAX_OUTLINE_SEGMENTS) {
        if (last && !Array.isArray(last) && besideOutline(last, shape)) last.rgb = undefined
        this.previous = shape
      }
      return
    }
    const r = { ...shape, tone, chroma, rgb: alpha === 1 ? rgb : undefined }
    if (!axisAligned && alpha === 1) {
      if (Array.isArray(last) && besideOutline(r, last)) r.rgb = undefined
      else this.previous = r
    }
    this.fills.push(r)
  }

  /** 전면·분할 스캔은 제외한다. 작은 장식을 더해 상한을 넘는 경우 기존 삽화만 보호한다. */
  prepare(regions: ImageRegion[]): boolean {
    this.previous = undefined
    const area = (r: ImageRegion) => (r.x2 - r.x1) * (r.y2 - r.y1)
    let remaining = this.width * this.height / 2
    if (regions.some(r => (remaining -= area(r)) < 0)) return false
    this.images = regions
    for (const list of [this.figures, this.captioned]) {
      const extra = list.reduce((sum, r) => sum + area(r), 0)
      if (extra > remaining) continue
      this.images = this.images.concat(list)
      remaining -= extra
    }
    // 검사할 격자가 모자라도 기존 사각형을 먼저 본다.
    this.fills.push(...this.charts.splice(0))
    return this.images.length > 0 || this.fills.length > 0
  }

  /** PDF 좌하단 기준 사각형을 cols×rows 격자로 옮긴다. lo·hi 를 바꾸지 않으면 걸친 칸까지 넣는다 */
  private cells(r: ImageRegion, sx: number, sy: number, cols: number, rows: number, lo = Math.floor, hi = Math.ceil) {
    const x0 = Math.max(0, lo(r.x1 * sx)), x1 = Math.min(cols, hi(r.x2 * sx))
    const y0 = Math.max(0, lo((this.height - r.y2) * sy)), y1 = Math.min(rows, hi((this.height - r.y1) * sy))
    return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 }
  }

  /** 불투명하게 칠한 칸의 안쪽을 밝혔다가 바탕색과 더 멀어졌으면 그 화소는 원본을 쓴다. */
  keepShading(data: Uint8Array, result: Uint8Array, width: number, height: number): void {
    let remaining = width * height
    for (const r of this.fills) {
      const { x0, y0, x1, y1, w, h } = this.cells(r, width / this.width, height / this.height, width, height, Math.ceil, Math.floor)
      if (r.rgb === undefined || w < 3 || h < 3 || w * h > Math.min(remaining, width * height / 2)) continue
      const [red, green, blue] = rgbOf(r.rgb)
      const distance = (a: Uint8Array, p: number) => Math.abs(a[p] - red) + Math.abs(a[p + 1] - green) + Math.abs(a[p + 2] - blue)
      // 표본 아홉 곳 중 절반 넘게 실제로 그 색이어야 한다. 나중에 가린 칸이나 잘린 도형은 건너뛴다.
      let same = 0
      for (const j of [1, 3, 5]) for (const i of [1, 3, 5]) if (distance(data, ((y0 + Math.floor(j * h / 6)) * width + x0 + Math.floor(i * w / 6)) * 4) <= 3) same++
      if (same < 5) continue
      remaining -= w * h
      for (let y = y0; y < y1; y++) for (let p = (y * width + x0) * 4; p < (y * width + x1) * 4; p += 4) {
        if (data[p] === result[p] && data[p + 1] === result[p + 1] && data[p + 2] === result[p + 2]) continue
        if (distance(data, p) >= distance(result, p)) continue
        result[p] = data[p]
        result[p + 1] = data[p + 1]
        result[p + 2] = data[p + 2]
      }
    }
  }

  /** 짙은 사선은 여러 획을 한꺼번에 보정하므로 삽화 안의 화소만 따로 보호한다. */
  keepFigures(data: Uint8Array, result: Uint8Array, width: number, height: number): void {
    for (const r of this.images) {
      const { x0, x1, y0, y1 } = this.cells(r, width / this.width, height / this.height, width, height)
      for (let y = y0; x0 < x1 && y < y1; y++) {
        const start = (y * width + x0) * 4
        result.set(data.subarray(start, (y * width + x1) * 4), start)
      }
    }
  }

  /** 성분(격자 상자와 칸 목록)이 삽화나 채움 안인지 답하는 함수를 낸다. 한 칸의 번짐만 허용해 삽화를 벗어나는 획은 계속 처리한다. */
  project(width: number, height: number, step: number, tones: Uint8Array, colors: Uint8Array, tolerance: number) {
    const cols = Math.floor(width / step), rows = Math.floor(height / step)
    const sx = width / (step * this.width), sy = height / (step * this.height)
    const images = this.images.map(r => this.cells(r, sx, sy, cols, rows))
    let mask: Uint8Array | undefined
    return (left: number, top: number, right: number, bottom: number, tiles: Int32Array, size: number): boolean => {
      if (images.some(r => left >= r.x0 - 1 && right <= r.x1 && top >= r.y0 - 1 && bottom <= r.y1)) return true
      if (!this.fills.length) return false
      mask ??= this.shades(tones, colors, cols, rows, sx, sy, tolerance)
      let covered = 0
      for (let k = 0; k < size; k++) covered += mask[tiles[k]]
      // 경계의 혼색을 감안해도 성분의 90%가 PDF에 기록된 채움과 일치해야 한다.
      return covered * 10 >= size * 9
    }
  }

  /** 서로 맞닿은 칸은 한 성분으로 이어질 수 있다. 도형 안에서 채움과 농도·채도가 맞는 격자만 센다. */
  private shades(tones: Uint8Array, colors: Uint8Array, cols: number, rows: number, sx: number, sy: number, tolerance: number): Uint8Array {
    const mask = new Uint8Array(tones.length)
    let remaining = tones.length
    for (const r of this.fills) {
      const { x0, y0, x1, y1, w, h } = this.cells(r, sx, sy, cols, rows)
      // 쪽 바탕은 제외한다. 겹친 채움이 많아도 쪽 하나만큼만 검사한다.
      if (w <= 0 || h <= 0 || w * h > Math.min(remaining, tones.length / 2)) continue
      remaining -= w * h
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = y * cols + x
        if (Math.abs(r.tone - tones[i]) <= tolerance && Math.abs(r.chroma - colors[i]) <= tolerance &&
            (!r.covers || r.covers((x + 0.5) / sx, this.height - (y + 0.5) / sy))) mask[i] = 1
      }
    }
    return mask
  }
}
