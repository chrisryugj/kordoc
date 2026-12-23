import type { ImageRegion } from "../pdf/image-regions.js"

interface Fill extends ImageRegion { tone: number; chroma: number; rgb?: number; sections?: Sections }
interface Sections { alongX: boolean; values: Float32Array }

const MAX_FILLS = 512
const MAX_CHARTS = 32
const MAX_OUTLINE_SEGMENTS = 256
const SLICES = 128

/** 닫힌 다각형의 넓이를 외접 사각형과 비교한다. 표본을 일정 간격으로 이은 그래프는
 * 가늘어도 남기고, 그 밖에는 안을 거의 다 채운 불투명한 도형만 남긴다. */
function chartBounds(path: ImageRegion[], alpha: number) {
  if (path.length < 4) return
  let last = path[path.length - 1]
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  let twiceArea = 0, sameX = 0, sameY = 0, stepX = 0, stepY = 0, sx = 0, sy = 0
  for (const s of path) {
    if (last.x2 !== s.x1 || last.y2 !== s.y1) return
    const dx = s.x2 - s.x1, dy = s.y2 - s.y1
    // 작은 간격에서는 PDF 좌표의 반올림 오차(0.005pt)까지 허용한다.
    if (dx) {
      if (Math.abs(dx - stepX) <= Math.max(0.005, Math.abs(dx) * 0.001)) sameX++
      stepX = dx
      sx += Math.abs(dx)
    }
    if (dy) {
      if (Math.abs(dy - stepY) <= Math.max(0.005, Math.abs(dy) * 0.001)) sameY++
      stepY = dy
      sy += Math.abs(dy)
    }
    x1 = Math.min(x1, s.x1); x2 = Math.max(x2, s.x1)
    y1 = Math.min(y1, s.y1); y2 = Math.max(y2, s.y1)
    twiceArea += s.x1 * s.y2 - s.x2 * s.y1
    last = s
  }
  const w = x2 - x1, h = y2 - y1, area = Math.abs(twiceArea) / 2
  if (!(area > 0 && area <= w * h * 1.001 && Number.isFinite(w * h))) return
  const solid = alpha === 1 && area >= w * h * 0.75
  const sampled = (count: number) => count >= 8 && count * 3 >= path.length
  // 한 축을 한 번씩 왕복한 도형의 단면만 쓴다. 같은 색의 사선이 외접 사각형 안을 지날 수 있다.
  const x = sx <= 2.001 * w && (solid || sampled(sameX))
  const y = sy <= 2.001 * h && (solid || sampled(sameY))
  if (!x && !y) return
  const alongX = x && (!y || w >= h)
  // 단면마다 나가는 변과 돌아오는 변의 교점을 하나씩만 둔다. 도형 하나에 최대 1KiB.
  const values = new Float32Array(2 * SLICES).fill(NaN)
  for (const s of path) {
    const a = SLICES * (alongX ? (s.x1 - x1) / w : (s.y1 - y1) / h)
    const b = SLICES * (alongX ? (s.x2 - x1) / w : (s.y2 - y1) / h)
    const v = alongX ? s.y1 : s.x1, dv = (alongX ? s.y2 : s.x2) - v
    for (let i = Math.ceil(Math.min(a, b) - 0.5); i + 0.5 < Math.max(a, b); i++) {
      const at = 2 * i + (a < b ? 0 : 1)
      if (!Number.isNaN(values[at])) return
      values[at] = v + dv * ((i + 0.5 - a) / (b - a))
    }
  }
  // 좌표를 반올림해 잘게 나눈 곧은 띠도 양 끝을 빼면 두께가 거의 일정하다.
  if (!solid) {
    let min = Infinity, max = 0
    for (let i = SLICES / 4; i < 3 * SLICES / 4; i++) {
      const span = Math.abs(values[2 * i] - values[2 * i + 1])
      if (!Number.isFinite(span)) return
      min = Math.min(min, span)
      max = Math.max(max, span)
    }
    if (min > 0 && max <= 1.5 * min) return
  }
  return { x1, x2, y1, y2, sections: { alongX, values } }
}

function inside(r: Fill, sections: Sections, x: number, y: number) {
  const { alongX, values } = sections
  const u = alongX ? (x - r.x1) / (r.x2 - r.x1) : (y - r.y1) / (r.y2 - r.y1)
  if (u < 0 || u >= 1) return false
  const j = 2 * Math.floor(u * SLICES), v = alongX ? y : x
  return (v - values[j]) * (v - values[j + 1]) <= 0
}

/** 도형으로 그린 글자 사이의 가는 획은 살짝 기운 칸과 모양이 같다.
 * 이웃한 윤곽의 양 끝이 획 너비 안에서 나란하고, 간격이 글자 높이의 절반 이내인지 본다. */
function besideOutline(r: ImageRegion, path: ImageRegion[]): boolean {
  const vertical = r.y2 - r.y1 > r.x2 - r.x1
  const start = vertical ? r.y1 : r.x1, end = vertical ? r.y2 : r.x2
  const left = vertical ? r.x1 : r.y1, right = vertical ? r.x2 : r.y2
  const width = right - left, height = end - start
  if (2 * width > height || width <= 0) return false
  let lo = Infinity, hi = -Infinity, a = Infinity, b = -Infinity
  for (const s of path) {
    lo = Math.min(lo, vertical ? s.x1 : s.y1, vertical ? s.x2 : s.y2)
    hi = Math.max(hi, vertical ? s.x1 : s.y1, vertical ? s.x2 : s.y2)
    a = Math.min(a, vertical ? s.y1 : s.x1, vertical ? s.y2 : s.x2)
    b = Math.max(b, vertical ? s.y1 : s.x1, vertical ? s.y2 : s.x2)
  }
  const gap = Math.max(left - hi, lo - right)
  return gap >= -width / 2 && gap <= height / 2 && Math.abs(start - a) <= width && Math.abs(end - b) <= width
}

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
    const red = rgb >> 16, green = (rgb >> 8) & 255, blue = rgb & 255
    const lo = Math.min(red, green, blue)
    const tone = 255 - (255 - lo) * alpha
    if (tone < 128 || tone >= 245) return
    const chroma = (Math.max(red, green, blue) - lo) * alpha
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
    for (const r of regions) {
      remaining -= area(r)
      if (remaining < 0) return false
    }
    this.images = regions
    for (const list of [this.figures, this.captioned]) {
      if (!list.length) continue
      const extra = list.reduce((sum, r) => sum + area(r), 0)
      if (extra > remaining) continue
      this.images = this.images.concat(list)
      remaining -= extra
    }
    // 검사할 격자가 모자라도 기존 사각형을 먼저 본다.
    for (const shape of this.charts) this.fills.push(shape)
    this.charts.length = 0
    return this.images.length > 0 || this.fills.length > 0
  }

  /** 불투명하게 칠한 칸의 안쪽을 밝혔다가 바탕색과 더 멀어졌으면 그 화소는 원본을 쓴다. */
  keepShading(data: Uint8Array, result: Uint8Array, width: number, height: number): void {
    const sx = width / this.width, sy = height / this.height
    let remaining = width * height
    for (const r of this.fills) {
      if (r.rgb === undefined) continue
      const x0 = Math.max(0, Math.ceil(r.x1 * sx)), x1 = Math.min(width, Math.floor(r.x2 * sx))
      const y0 = Math.max(0, Math.ceil((this.height - r.y2) * sy)), y1 = Math.min(height, Math.floor((this.height - r.y1) * sy))
      if (x1 - x0 < 3 || y1 - y0 < 3) continue
      const n = (x1 - x0) * (y1 - y0)
      if (n > remaining || n > width * height / 2) continue
      const red = r.rgb >> 16, green = (r.rgb >> 8) & 255, blue = r.rgb & 255
      const distance = (a: Uint8Array, p: number) => Math.abs(a[p] - red) + Math.abs(a[p + 1] - green) + Math.abs(a[p + 2] - blue)
      // 표본 아홉 곳 중 절반 넘게 실제로 그 색이어야 한다. 나중에 가린 칸이나 잘린 도형은 건너뛴다.
      let same = 0
      for (let j = 1; j <= 5; j += 2) for (let i = 1; i <= 5; i += 2) {
        const x = x0 + Math.floor(i * (x1 - x0) / 6), y = y0 + Math.floor(j * (y1 - y0) / 6)
        if (distance(data, (y * width + x) * 4) <= 3) same++
      }
      if (same < 5) continue
      remaining -= n
      for (let y = y0; y < y1; y++) {
        let p = (y * width + x0) * 4
        for (let x = x0; x < x1; x++, p += 4) {
          if (data[p] === result[p] && data[p + 1] === result[p + 1] && data[p + 2] === result[p + 2]) continue
          if (distance(data, p) >= distance(result, p)) continue
          result[p] = data[p]
          result[p + 1] = data[p + 1]
          result[p + 2] = data[p + 2]
        }
      }
    }
  }

  /** 짙은 사선은 여러 획을 한꺼번에 보정하므로 삽화 안의 화소만 따로 보호한다. */
  keepFigures(data: Uint8Array, result: Uint8Array, width: number, height: number): void {
    const sx = width / this.width, sy = height / this.height
    for (const r of this.images) {
      const x0 = Math.max(0, Math.floor(r.x1 * sx)), x1 = Math.min(width, Math.ceil(r.x2 * sx))
      const y0 = Math.max(0, Math.floor((this.height - r.y2) * sy)), y1 = Math.min(height, Math.ceil((this.height - r.y1) * sy))
      if (x0 >= x1) continue
      for (let y = y0; y < y1; y++) {
        const start = (y * width + x0) * 4
        result.set(data.subarray(start, (y * width + x1) * 4), start)
      }
    }
  }

  /** PDF 좌하단 기준 좌표를 격자로 옮긴다. 한 칸의 번짐만 허용해 삽화를 벗어나는 획은 계속 처리한다. */
  project(width: number, height: number, step: number, tones: Uint8Array, colors: Uint8Array, tolerance: number) {
    const cols = Math.floor(width / step), rows = Math.floor(height / step)
    const sx = width / (step * this.width), sy = height / (step * this.height)
    let mask: Uint8Array | undefined
    return (left: number, top: number, right: number, bottom: number, tiles: Int32Array, size: number): boolean => {
      if (this.images.some(r => left >= Math.floor(r.x1 * sx) - 1 && right <= Math.ceil(r.x2 * sx) &&
          top >= Math.floor((this.height - r.y2) * sy) - 1 && bottom <= Math.ceil((this.height - r.y1) * sy))) return true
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
      const x0 = Math.max(0, Math.floor(r.x1 * sx)), x1 = Math.min(cols, Math.ceil(r.x2 * sx))
      const y0 = Math.max(0, Math.floor((this.height - r.y2) * sy)), y1 = Math.min(rows, Math.ceil((this.height - r.y1) * sy))
      if (x0 >= x1 || y0 >= y1) continue
      const n = (x1 - x0) * (y1 - y0)
      // 쪽 바탕은 제외한다. 겹친 채움이 많아도 쪽 하나만큼만 검사한다.
      if (n > tones.length / 2 || n > remaining) continue
      remaining -= n
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = y * cols + x
        if (Math.abs(r.tone - tones[i]) <= tolerance && Math.abs(r.chroma - colors[i]) <= tolerance &&
            (!r.sections || inside(r, r.sections, (x + 0.5) / sx, this.height - (y + 0.5) / sy))) mask[i] = 1
      }
    }
    return mask
  }
}
