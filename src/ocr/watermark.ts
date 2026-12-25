import type { PageArtwork } from "./page-artwork.js"
import { darkDiagonal, grid, Tally, type CopyPixels, type Grid } from "./watermark-gray.js"
import { paperDiagonal } from "./watermark-paper.js"
import { doubleRing } from "./watermark-rings.js"

const PALE_TONE = 225
const TONE_TOLERANCE = 14
const SOLID_SPREAD = 5
const MAX_SHADE = 237
const MIN_WHITE_CHANNEL = 245
const MIN_TINT_SHARE = 0.01
const MIN_TINT_CHROMA = 12

/**
 * 스캔에 합성된 워터마크를 OCR 입력이나 별도 출력용 사본에서 완화한다.
 * OCR 전에 쪽 전체를 이진화하면 가는 획과 소수점까지 손상된다. 작은 격자에서 비슷한
 * 밝기의 넓은 획을 찾고 그 주변만 보정한다. 원본은 수정하지 않는다.
 */
export class WatermarkFilter {
  // 문서마다 한 인스턴스. 앞쪽의 격자 밝기만 보관하며 다른 판형에서는 쓰지 않는다.
  private previous?: { width: number; height: number; tones: Uint8Array }

  apply(data: Uint8Array, width: number, height: number, target: "builtin" | "provider" | "export" = "builtin",
    copy: CopyPixels = source => new Uint8Array(source), art?: PageArtwork): Uint8Array {
    const builtin = target === "builtin", exporting = target === "export"
    const pixels = width * height, side = Math.min(width, height), prev = this.previous
    this.previous = undefined
    // OCR 보정본은 최대 48 MB. 내보내기는 PNG용 버퍼를 겸해 큰 쪽의 옅은 사선도 검사한다.
    const large = pixels > 12_000_000
    if (data.length === 0 || side < 256 || (large && !exporting) || pixels > 24_000_000) return data
    const step = Math.max(3, Math.round(side / 440)), g = grid(data, width, height, step)
    const { cols, rows, n, row, low, high, somePixel, someCell } = g, shorter = Math.min(cols, rows)
    // 큰 쪽은 옅은 사선만 보정하므로 격자 중심부터 확인한다.
    const sampled = large && !enoughTint(g, 0, 0) ? undefined : sampleTiles(g, pixels * 0.62, exporting)
    if (!sampled) return exporting && !large ? paperDiagonal(data, width, height, copy) : data
    const { shades, tones, colors, solid, cast, paleTiles, channel } = sampled, count = shades.length
    // 색지는 반복 사선만 검사하고 다음 쪽의 반복 근거로 쓰지 않는다.
    const paleOnly = large || cast
    // 짙은 회색 문구를 밝히면 내장 OCR이 맞게 읽은 글자도 달라져 그 경로는 원본을 유지한다.
    if (count < 24) return builtin || paleOnly ? data : darkDiagonal(g, copy, art)
    // 유색 막 때문에 음영 상한을 넘은 경우에도 나머지 음영은 14%를 넘을 수 없다.
    // 내장 OCR에서만 짧은 변 기준 6% 이내의 유색 격자를 검사하고 쪽 간 근거로 쓰지 않는다.
    // 밝은 여백이 충분한 색지는 옅은 그림자를 제외한다.
    const shadeLimit = n * 0.14, dense = (cast ? count - paleTiles : count) > shadeLimit
    if (dense) {
      if (!builtin || count > n * 0.2) return data
      let coloredCount = 0
      for (const i of shades) {
        if (colors[i] > 24 && 255 - tones[i] - colors[i] < 18) coloredCount++
        else tones[i] = 0
      }
      if (coloredCount > shorter ** 2 * 0.06 || count - coloredCount > shadeLimit) return data
    }

    // 차트 축·표 선이 대각선과 닿으면 하나의 큰 성분으로 합쳐진다. 묶기 전에 긴 직선을 분리한다.
    const prior = !dense && prev?.width === width && prev.height === height ? prev.tones : undefined
    const rules = straightRules(g, tones, shades)
    if (!dense && !paleOnly) this.previous = { width, height, tones }
    const reduced = exporting && channel >= 0 && paleDiagonals(g, tones, colors, shades, channel, copy, cast)
    if (reduced) return reduced
    if (paleOnly) return data

    const steady = (i: number) => prior && Math.abs(prior[i] - tones[i]) <= 10
    const inArtwork = art?.project(width, height, step, tones, colors, TONE_TOLERANCE)
    // 더 고치지 않을 화소
    const done = new Uint8Array(pixels), protect = (p: number) => { done[p / 4] = 1 }
    const strokes: { cells: number[]; colored: boolean; atEdge: boolean; tint?: number }[] = [], fills: (() => void)[] = []
    let keptShade = false
    for (const shape of findShapes(g, tones, shades)) {
      const { cells, tone, left, top, right, bottom, w, h } = shape, size = cells.length, span = Math.max(w, h) * step / side
      const total = (values: Uint8Array) => cells.reduce((sum, i) => sum + values[i], 0)
      const short = h * step <= side * 0.055
      if (span < 0.025 || short && isLabel(shape)) continue
      // 같은 위치와 농도로 반복된 획은 작은 것도 허용한다. 작은 세로 문구의 첫 쪽 보정은 내장 엔진에서만
      // 검증됐다. 외부 OCR은 반복 근거가 있어야 한다.
      const repeated = cells.filter(steady).length >= size * 0.6, small = (span < 0.045 || size < 60) && !repeated
      const column = small && builtin ? marginColumn(shape) : undefined
      if (small && !column) continue
      const isolated = !column && !repeated, cores = total(solid), colorSum = total(colors), colored = colorSum > 24 * size
      const margin = Math.min(left, top, cols - right - 1, rows - bottom - 1), nearEdge = margin < shorter * 0.1
      // 긴 영수증은 쪽 높이로 위아래 여백을 잰다. 끝에만 있는 회색 획은 균일한 격자가
      // 절반 이상일 때 내장 OCR에서만 보정한다. 여백 문구와 반복 획은 별도 근거가 있다.
      const atPageEnd = Math.min(bottom + 1, rows - top) <= rows * 0.1
      // 촬영한 종이 가장자리의 그림자는 약간의 색을 띠고 균일한 격자가 드물다.
      // 머리말·꼬리말에서 색 띠를 직선으로 분리하고 남은 로고 조각도 보호한다. 보정 범위처럼 한 칸 더 본다.
      if (!column && (nearEdge && colorSum > 0 && cores * 10 < size || colored && atPageEnd &&
          someCell(left - 1, top - 1, right + 2, bottom + 2, i => rules[i] && colors[i] > 24))) continue
      if (isolated && (!cores && (!colored || tone >= 210) || !colored && atPageEnd && (!builtin || cores * 2 < size) ||
          !builtin && nearEdge && edgeShadow(shape))) continue
      // 진한 유색 활자 테두리가 번지면 글줄 높이의 옅은 격자가 생길 수 있다.
      let shade = exporting && isolated && short && colored && tone >= PALE_TONE && cores * 10 < size && hasStrongerInk(shape)
      // 스캔지의 옅은 음영과 번진 가로선은 넓은 획처럼 이어져도 격자마다 농도가 다르다.
      // 종이와 대비가 작거나 가로로 긴 회색 성분은 같은 농도의 격자가 충분할 때만 쓴다.
      const weak = isolated && cores * 3 < size * 2 && (tone >= 210 || short && colorSum > 0)
      // 가로로 긴 유색 괘선이나 여백을 따라 이어진 세로 그림자에도 같은 농도 검사를 적용한다.
      const long = w > 6 * h
      const streak = exporting && isolated && cores * 3 <= size && (long && colored || nearEdge && !colored && h > 2 * w)
      if (!shade && (streak || !colored && (weak || tone >= 210 || long))) {
        const tally = new Tally()
        for (const i of cells) tally.add(tones[i])
        const pale = total(tones) >= PALE_TONE * size
        // 직선을 가르고 남은 용지 끝의 그림자는 격자 끝에서 떨어져 있을 수도 있다.
        // 긴 영수증은 옅은 음영의 넓이를 짧은 변 기준으로 잰다. 여백의 얼룩도 세로 문구처럼 모일 수 있다.
        if (pale && (isolated && count - size > shadeLimit / 2 || !repeated && paleTiles - size > shorter ** 2 * 0.07 ||
            !column && (atPageEnd || nearEdge))) continue
        shade = (streak || weak || pale || long) && tally.most * 3 < size * 2
        if (shade && !streak) continue
        // 격자 농도가 완전히 같은 획은 번진 가장자리가 바탕처럼 보여도 보정한다.
        shade ||= exporting && pale && weak && tally.most < size && paleTiles - size > size &&
          blendsIntoPaper(shape, Math.min(margin, Math.ceil(Math.min(w, h) / 2)))
      }
      // 이웃 격자에서 번진 보정만 막는다. 채움과 농도가 다른 문구는 표 안에서도 보정한다.
      const protectFill = (x: number, wide: number) => fills.push(() => somePixel(x * step, top * step, (x + wide) * step, (bottom + 1) * step,
        p => { if (Math.abs(low(p) - tone) <= SOLID_SPREAD) protect(p) }))
      // 성분 면적의 네 배 안에서만 바탕을 검사해 겹치는 사선의 탐색량을 제한한다.
      const compact = w * h <= size * 4
      // 밝은 유색 면과 긴 회색 띠는 내보낼 때만 획 사이에 바탕이 보이는지도 확인한다.
      if (!shade && compact && (exporting || colored) &&
          filledCell(shape, exporting, exporting && isolated && (colored ? colorSum >= (MAX_SHADE - tone) * size : long))) {
        shade = true
        if (exporting) protectFill(left, w)
      }
      // OCR 입력의 음영을 바꾸면 멀리 있는 표의 행 인식도 달라질 수 있어 내보낼 때만 검사한다.
      shade ||= exporting && !colored && compact && w >= 3 * h && shadedBand(shape, rules)
      if (!shade && isolated && !colored && compact) {
        const run = shadedLabelWidth(shape)
        // 대부분이 글상자 안이면 건너뛴다. 끝에 사선이 이어지면 상자 부분만 지킨다.
        shade = Math.abs(run) * 4 >= w * 3
        if (!shade) protectFill(run > 0 ? left : right + 1 + run, Math.abs(run))
      }
      // 겹원 전체를 다시 보더라도 성분 면적에 비례하는 범위 안에서만 검사한다.
      if (shade || inArtwork?.(left, top, right, bottom, Int32Array.from(cells), size) || exporting && isolated &&
          (!touchesPaper(shape) || w * h <= size * 32 && doubleRing(shape, TONE_TOLERANCE, protect))) {
        keptShade = true
        continue
      }
      const tint = dense ? overprint(g, cells) : undefined
      if (!dense || tint !== undefined) strokes.push({ cells: column ?? cells, colored, atEdge: exporting && nearEdge, tint })
    }
    // 옅은 성분을 보존한 경우에도 이전에 검사하지 않던 짙은 사선을 새로 지우지 않는다.
    if (!strokes.length) return builtin || keptShade ? data : darkDiagonal(g, copy, art)

    const result = copy(data)
    for (const fill of fills) fill()
    for (const i of shades) if (rules[i]) for (let y = 0; y < step; y++) {
      const q = (row(i) * step + y) * width + i % cols * step
      done.fill(1, q, q + step)
    }
    // 겹친 격자에서는 뒤에 온 획의 바탕이 값을 정한다. 뒤에서부터 훑어 한 번 정한 화소는 다시 보지 않는다.
    for (const { cells, colored, atEdge, tint } of strokes.reverse()) for (const i of cells.reverse()) {
      const x0 = i % cols * step, y0 = row(i) * step, bg = steady(i) ? Math.max(prior![i], tones[i]) : tones[i]
      for (let y = Math.max(0, y0 - step); y < Math.min(height, y0 + step * 2); y++) {
        for (let q = y * width + Math.max(0, x0 - step), end = y * width + Math.min(width, x0 + step * 2); q < end; q++) {
          if (done[q]) continue
          const p = q * 4, dark = low(p), light = high(p), spread = light - dark
          if (!(dark < 250)) {
            done[q] = 1
            continue
          }
          // 유색 막이 검은 획 위에 올라가도 채널 차는 남는다. 바탕의 농도와 채널 차가
          // 맞을 때만 어두운 픽셀까지 역보정한다. 무채색 잉크와 다른 색 글자는 보호한다.
          const tinted = colored && spread > 24 && Math.abs(255 - bg - spread) < 18
          // 유색 획 주변의 옅은 점은 채널 차보다 회색 성분이 크면 출력에 그대로 남긴다.
          if (exporting && colored && spread <= 24 && spread < 255 - light || tint !== undefined && (!tinted || !sameTint(data, p, tint)) ||
              dark < bg - 20 && (!tinted || atEdge && !matchesPaperTint(g, p, i))) continue
          result[p] = result[p + 1] = result[p + 2] = !tinted && spread > 24 ? light : Math.min(255, Math.round(dark * 255 / bg))
          done[q] = 1
        }
      }
    }
    art?.keepShading(data, result, width, height)
    return result
  }
}

/** 밝기가 비슷한 칸을 이어 성분으로 묶는다. 상자는 칸 단위다. 작은 글자·긴 직선·사각형 채움은 뺀다. */
function findShapes(g: Grid, tones: Uint8Array, shades: number[]) {
  const { cols, rows, n, row, someCell } = g, seen = new Uint8Array(n), shapes = []
  for (const start of shades) if (tones[start] && !seen[start]) {
    const cells = [start], tone = tones[start], top = row(start)
    const alike = (i: number) => Math.abs(tones[i] - tone) <= TONE_TOLERANCE
    let left = cols, right = 0, bottom = 0
    seen[start] = 1
    for (const i of cells) {
      const x = i % cols, y = row(i)
      left = Math.min(left, x)
      right = Math.max(right, x)
      bottom = Math.max(bottom, y)
      // 본문 획이 가로막은 한 격자 간격은 건너뛴다.
      for (let r = Math.max(0, y - 2); r <= Math.min(rows - 1, y + 2); r++) {
        const end = r * cols + Math.min(cols - 1, x + 2)
        for (let j = r * cols + Math.max(0, x - 2); j <= end; j++) if (!seen[j] && Math.abs(tones[j] - tone) <= TONE_TOLERANCE) {
          seen[j] = 1
          cells.push(j)
        }
      }
    }
    const w = right - left + 1, h = bottom - top + 1
    if (cells.length < 24 || Math.min(w, h) < 5 || cells.length > w * h * 0.8) continue
    /** 사각형 안에서 성분과 밝기가 비슷한 칸을 위에서부터 모은다. */
    const find = (x0: number, y0: number, x1: number, y1: number) => {
      const found: number[] = []
      someCell(x0, y0, x1, y1, i => { if (alike(i)) found.push(i) })
      return found
    }
    shapes.push({ ...g, tones, cells, tone, alike, find, left, top, right, bottom, w, h })
  }
  return shapes
}
export type Shape = ReturnType<typeof findShapes>[number]

/** 그림 속 음영의 경계에 밝은 종이가 닿는지 확인한다. */
function touchesPaper(shape: Shape) {
  const { cells, tones, cols, low, center, beside } = shape
  return cells.some(i => [1, -1, cols, -cols].some(d => {
    // 본문 획이나 번짐이 경계를 가린 한 칸은 성분을 묶을 때처럼 건너뛴다.
    for (let dist = 1; dist <= 2; dist++) {
      const j = i + dist * d, p = center(j)
      if (tones[j] === undefined || Math.abs(j % cols - i % cols) > dist || tones[j] && tones[j] <= tones[i] + TONE_TOLERANCE || !(low(p) >= 0)) return false
      // 흰 점 하나 때문에 그림 속 음영을 문구로 보지 않도록 바로 옆 픽셀도 본다.
      if (isPaper(shape, p, tones[i]) && beside(p, q => low(q) >= 192)) return true
    }
    return false
  }))
}

/** 둥근 글상자의 양 끝은 글자에 끊겨 별도 성분으로 잡힌다. 옆에 같은 바탕이 글 뒤까지 이어지는지
 * 글상자 높이만 한 정사각형에서 본다. 가는 가로선 하나는 글로 세지 않는다.
 * 왼쪽부터 채워진 격자 수는 양수, 오른쪽부터면 음수다. */
function shadedLabelWidth({ width, step, mid, low, high, left, top, w, h, tone }: Shape) {
  const limit = Math.min(MIN_WHITE_CHANNEL, tone + TONE_TOLERANCE), size = h * step, odd = [1, 3, 5, 7, 9, 11, 13, 15]
  /** 성분 높이의 part/16 자리에 있는 화소 */
  const at = (x: number, part: number) => ((top * step + Math.floor(part * size / 16)) * width + x) * 4
  const hasText = (x0: number) => {
    const lines = odd.map(j => odd.map(i => at(x0 + Math.floor(i * size / 16), j))), all = lines.flat(), ink = (p: number) => high(p) <= tone - 48
    return x0 >= 0 && x0 + size <= width && all.every(p => low(p) <= limit) && all.filter(p => low(p) >= tone - TONE_TOLERANCE).length >= 16 &&
      all.filter(ink).length >= 4 && lines.filter(line => line.some(ink)).length >= 2
  }
  const dir = hasText(left * step - size) ? 1 : hasText((left + w) * step) ? -1 : 0
  // 글상자에 사선이 바로 붙기도 한다. 글자가 있는 쪽부터 종이가 드러나는 지점까지만 센다.
  for (let i = 0; dir && i < w; i++) {
    const x = (dir > 0 ? left + i : left + w - 1 - i) * step + mid
    if (odd.filter(j => j > 1 && !(low(at(x, j - 1)) <= limit)).length >= 2) return i * 4 >= h ? dir * i : 0
  }
  return dir * w
}

function isPaper({ least, most }: Grid, p: number, tone: number) {
  return least(p) > MAX_SHADE || least(p) >= 192 && least(p) > tone + TONE_TOLERANCE && most(p) >= MIN_WHITE_CHANNEL
}

/** 글자로 끊긴 셀은 안쪽에 빈틈이 없다. 보정 PNG에서는 괘선 없는 긴 띠의 채움도 지킨다. */
function filledCell(shape: Shape, exporting: boolean, checkGaps: boolean) {
  const { width, height, step, mid, low, high, somePixel, left, top, w, h, tone } = shape
  const x0 = left * step + mid, x1 = (left + w) * step - mid, y0 = top * step + mid, y1 = (top + h) * step - mid
  // 사진이나 표의 채움에 섞인 밝은 점 하나를 글자 틈으로 보지 않도록 2×2를 확인한다.
  const paper = (p: number) => isPaper(shape, p, tone)
  if (checkGaps && !somePixel(x0, y0, x1 - 1, y1 - 1, p => paper(p) && paper(p + 4) && paper(p + width * 4) && paper(p + width * 4 + 4))) return true
  const ruled = (from: number, dir: number) => Array.from({ length: 2 * step }, (_, k) => from + k * dir).some(y =>
    y >= 0 && y < height && !somePixel(x0, y, x1, y + 1, p => !(high(p) <= tone - 24)))
  const borders = ruled(y0, -1) && ruled(y1 - 1, 1)
  if (!borders && (!exporting || Math.max(w, h) < 2 * Math.min(w, h))) return false
  // 괘선이 없으면 한 격자 분량의 진한 글자가 있어야 한다. 획 사이에 더 밝은 바탕이
  // 보이는 긴 글자까지 표의 채움으로 오인하지 않도록 성분 농도와도 대조한다.
  const limit = borders ? MAX_SHADE : Math.min(MAX_SHADE, tone + TONE_TOLERANCE)
  let ink = 0
  const open = somePixel(x0, y0, x1, y1, p => {
    if (high(p) <= tone - 24) ink++
    return !(low(p) <= limit)
  })
  return !open && (borders || ink >= step * step)
}

/** 중성 잉크 위에 같은 색을 덧씌운 경우 채널 차는 종이 위에서보다 크게 늘지 않는다.
 * 인접한 진한 획에서 그 범위를 벗어나는 픽셀이 한 격자 분량 이상인지 본다. */
function hasStrongerInk({ step, low, chroma, around, cells, tone }: Shape) {
  let needed = step * step
  return cells.some(i => around(i, 0, p => low(p) < 145 && chroma(p) > 255 - tone + 24 && --needed === 0))
}

/** 옅은 바탕의 일부만 격자 기준을 넘으면 불규칙한 획처럼 보인다. 경계 바깥의 과반이
 * 안쪽과 비슷하고 짧은 변의 절반만큼 더 나가도 흰 종이가 아닌지 확인한다. 쪽 가장자리는 이미 제외됐다. */
function blendsIntoPaper({ cols, low, center, cells, tones }: Shape, offset: number) {
  let balance = 0, paper = 0
  for (const i of cells) for (const d of [1, -1, cols, -cols]) if (!tones[i + d]) {
    const outside = low(center(i + offset * d))
    balance += Math.abs(low(center(i + d)) - tones[i]) <= 5 ? 1 : -1
    if (!tones[i + offset * d] && outside >= PALE_TONE) paper += outside < 245 ? 1 : -1
  }
  return balance > 0 && paper > 0
}

/** 가장자리에서 색 농도가 우연히 비슷한 잉크를 보호한다. 같은 색을 덧씌운 종이와 잉크는
 * 채널 차의 방향이 같다. JPEG 번짐을 고려해 격자 중심과 네 모서리 중 한 곳에서라도
 * 채널 차 벡터의 내적이 양수이면 보정을 허용한다. */
function matchesPaperTint({ data, width, step, mid, low, chroma, center }: Grid, p: number, i: number) {
  const corner = center(i) - mid * (width + 1) * 4, far = (step - 1) * 4, slope = (at: number, c: number) => data[at + c] - data[at + (c + 1) % 3]
  return [center(i), corner, corner + far, corner + width * far, corner + (width + 1) * far].some(q =>
    low(q) >= 145 && chroma(q) >= MIN_TINT_CHROMA && [0, 1, 2].reduce((sum, c) => sum + slope(p, c) * slope(q, c), 0) > 0)
}

/** 무채색 종이와 잉크에 같은 색을 덧씌우면 세 채널의 밝기 변화량이 같다. */
function sameTint(data: Uint8Array, p: number, q: number) {
  const shifts = [0, 1, 2].map(c => data[p + c] - data[q + c])
  return Math.max(...shifts) - Math.min(...shifts) <= 14
}

/** 잉크 양쪽의 종이까지 같은 색을 띠어야 한다. 두 색 면의 경계나 한 점의 잡음은 제외한다. */
function overprint({ data, width, height, step, cols, mid, row, low, chroma, center, around }: Grid, cells: number[]) {
  let first: number | undefined
  const found = cells.some(i => {
    const p = center(i)
    return low(p) >= 145 && chroma(p) > 24 && around(i, step, (q, x, y) => {
      if (!(low(q) < 145) || !sameTint(data, p, q)) return false
      const r = 2 * q - p, rx = 2 * x - i % cols * step - mid
      if (rx < 0 || rx >= width || 2 * y - row(i) * step - mid >= height || !(low(r) >= 145) || !sameTint(data, p, r)) return false
      first ??= q
      return first !== q && sameTint(data, first, q)
    })
  })
  return found ? first : undefined
}

/** from 칸부터 가운데 화소가 유색인 칸을 더해 한 채널의 유색 격자가 1% 이상일 수 있는지 본다. */
function enoughTint({ data, step, cols, rows, n, row, least, most, at }: Grid, from: number, seen: number) {
  for (let y = row(from); y < rows && seen < n * MIN_TINT_SHARE; y++) for (let x = 0, p = at(0, y); x < cols; x++, p += step * 4) {
    if (most(p) >= 245 && least(p) >= 210 && most(p) - least(p) >= MIN_TINT_CHROMA && data[p + 3] === 255) seen++
  }
  return seen >= n * MIN_TINT_SHARE
}

/** 격자마다 흰 여백과 본문 잉크를 제외한 중간 밝기의 면적·균일도·채널 차를 잰다. shades 는 농도가 있는 칸이다. 여백이 모자라면 undefined.
 * 흰 여백이 모자라도 내보낼 때는 옅은 종이색까지 더해 충분하고 유색 격자가 있으면 색지(cast)로 본다. */
function sampleTiles(g: Grid, minWhite: number, exporting: boolean) {
  const { data, width, height, step, cols, n, least, most, center } = g, area = step * step
  // 여백은 세 채널 모두 밝아야 한다. 첫 픽셀에서 가장 어두운 채널이 어두운 자리만으로 이미 모자라면 격자를 재지 않는다.
  // 띄엄띄엄 세어 그럴 만할 때만 모두 센다.
  const lacksPaper = (stride: number) => {
    const level = exporting ? MAX_SHADE + 1 : MIN_WHITE_CHANNEL, end = width * height * 4, limit = (end - minWhite * 4) / stride
    let shaded = 0
    for (let p = data.indexOf(least(0)); p < end && shaded <= limit; p += stride) shaded += (data[p] - level) >>> 31
    return shaded > limit
  }
  if (lacksPaper(4004) && lacksPaper(4)) return
  const tones = new Uint8Array(n), colors = new Uint8Array(n), solid = new Uint8Array(n), tints = [0, 0, 0]
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength), busy = new Uint8Array(cols + 1)
  const shades: number[] = []
  let white = 0, paper = 0, paleTiles = 0, checked = false
  for (let i = 0, top = 0; i < n; top += step) {
    const possible = white + (n - i) * area
    // 문구가 아래쪽에 몰려 있을 수도 있어 남은 격자 중심까지 한 번만 확인한다.
    if (possible < minWhite && (!exporting || possible + paper < minWhite || !(checked ||= enoughTint(g, i, Math.max(...tints))))) break
    // RGBA 네 개를 비트 AND 하면 각 채널의 최솟값 이하가 된다. 하위 7비트에 11을 더하면 245 이상에서만 최상위 비트가 켜지고
    // 이웃 바이트로 올림은 없다. 이렇게 흰색을 확정하지 못한 칸만 화소마다 잰다.
    busy.fill(0)
    for (let y = top; y < top + step; y++) for (let x = 0, p = y * width * 4; x < cols * step; x += 4, p += 16) {
      const all = p + 16 > data.length ? 0 :
        view.getInt32(p, true) & view.getInt32(p + 4, true) & view.getInt32(p + 8, true) & view.getInt32(p + 12, true)
      if (((all & ~0x808080) + 0x0b0b0b & all | 0x7f7f7f) !== -1) busy[Math.floor(x / step)] = busy[Math.floor((x + 3) / step)] = 1
    }
    for (let x = 0; x < cols; x++, i++) {
      if (!busy[x]) {
        white += area
        continue
      }
      let sum = 0, color = 0, hits = 0, darkest = 255, lightest = 0
      for (let y = top; y < top + step; y++) {
        for (let p = (y * width + x * step) * 4, end = Math.min(p + step * 4, data.length - 3); p < end; p += 4) {
          const rgba = view.getInt32(p, true)
          // 알파가 255이고 R·G·B가 모두 128 이상인 픽셀만 음영이나 흰색일 수 있다.
          if ((rgba | 0x7f7f7f) !== -1) continue
          const r = rgba & 255, g = (rgba >>> 8) & 255, b = (rgba >>> 16) & 255
          const v = Math.min(r, g, b)
          if (v >= MIN_WHITE_CHANNEL) white++
          // 음영보다 밝고 유색 사선의 최소 채널 차에 못 미치는 바탕만 흰색과 별도로 센다.
          else if (v > MAX_SHADE) paper += Math.max(r, g, b) - v < MIN_TINT_CHROMA ? 1 : 0
          else if (v >= 145) {
            sum += v
            color += Math.max(r, g, b) - v
            darkest = Math.min(darkest, v)
            lightest = Math.max(lightest, v)
            hits++
          }
        }
      }
      if (hits < area * 0.42 || lightest - darkest > 24) continue
      shades.push(i)
      tones[i] = Math.round(sum / hits)
      colors[i] = Math.round(color / hits)
      if (hits === area && lightest - darkest <= SOLID_SPREAD) solid[i] = 1
      if (tones[i] >= PALE_TONE) paleTiles++
      if (tones[i] < 210 || colors[i] < MIN_TINT_CHROMA) continue
      const p = center(i), peak = most(p)
      if (peak >= 245) tints[peak === data[p] ? 0 : peak === data[p + 1] ? 1 : 2]++
    }
  }
  const cast = white < minWhite, tinted = Math.max(...tints)
  if (cast && !(exporting && white + paper >= minWhite && tinted >= n * MIN_TINT_SHARE)) return
  return { shades, tones, colors, solid, cast, paleTiles, channel: tinted < n * MIN_TINT_SHARE ? -1 : tints.indexOf(tinted) }
}

/** 종이 끝의 완만한 그림자는 직선을 분리하면 균일한 획처럼 남는다. 잘린 사선과 구분하려고
 * 성분의 바깥 변 가운데에서 사진 끝까지, 거기서 변 길이의 절반만큼 성분 밖까지 음영을 확인한다. */
function edgeShadow({ cols, rows, someCell, low, center, tones, left, top, right, bottom, w, h }: Shape) {
  const shaded = (x: number, y: number) => someCell(x, y, x + 1, y + 1, i => low(center(i)) <= MAX_SHADE)
  const halfW = Math.floor(w / 2), halfH = Math.floor(h / 2), cx = left + halfW, cy = top + halfH
  // 왼쪽·오른쪽·위·아래 끝의 칸에서 성분까지 dx, dy
  return [[0, cy, left, 0], [cols - 1, cy, right + 1 - cols, 0], [cx, 0, 0, top], [cx, rows - 1, 0, bottom + 1 - rows]].some(([x, y, dx, dy], k) =>
    Math.abs(dx + dy) < Math.min(rows, cols) * 0.1 && (!(dx || dy) || tones[(y + dy) * cols + x + dx]) &&
    shaded(x, y) && shaded(x + Math.trunc(dx / 2), y + Math.trunc(dy / 2)) &&
    (k < 2 ? shaded(x, top - halfH) || shaded(x, bottom + halfH) : shaded(left - halfW, y) || shaded(right + halfW, y)))
}

/** 작은 빈 사각형과 같은 높이로 이어지는 가로 글줄은 반복되더라도 보호한다. */
function isLabel({ cols, someCell, alike, find, left, top, right, bottom, w, h }: Shape) {
  if (Math.abs(w - h) <= 2 && [top, bottom].every(y => alike(y * cols + left) && alike(y * cols + right)) &&
      !someCell(left + Math.floor(w / 3), top + Math.floor(h / 3), left + Math.ceil(2 * w / 3), top + Math.ceil(2 * h / 3), alike)) return true
  return [-1, 1].some(dir => {
    let filled = 0
    for (let i = 1; i <= 2 * h; i++) {
      const x = (dir < 0 ? left : right) + dir * i, column = find(x, top, x + 1, bottom + 1)
      if ((column[column.length - 1] - column[0]) / cols >= h * 0.6) filled++
    }
    return filled >= h * 0.55
  })
}

/** 여백에서 비슷한 크기와 농도의 글자가 세로로 세 개 이상 줄지으면 첫 쪽도 보정한다. */
function marginColumn({ cols, rows, find, left, top, right, w, h }: Shape) {
  if (Math.min(left, cols - left - w) + w > cols * 0.13 || h < w * 0.7 || h > w * 1.3) return
  // 글자 크기로 검색 범위를 한정한다. 위·아래 이웃이 모두 있거나 한쪽으로 두 글자가 이어져야 한다.
  const pitch = Math.round(Math.max(w, h) * 1.25), pad = Math.ceil(w / 4)
  const nearby = (offset: number) => {
    const y = top + offset * pitch, hits = find(left, y, right + 1, y + h).length
    return y >= 0 && y + h <= rows && hits >= w * h * 0.21 && hits <= w * h * 0.8
  }
  const first = [-1, -2, 0].find(k => [k, k + 1, k + 2].every(offset => !offset || nearby(offset)))
  if (first === undefined) return
  // 줄을 확인한 뒤에는 분리된 자모까지 한꺼번에 보정한다. 일부만 남기면 OCR이 숫자로 읽기도 한다.
  return find(left - pad, top + first * pitch - pad, right + 1 + pad, top + (first + 2) * pitch + h + pad)
}

/** 글자가 끊어 놓은 회색 띠는 위아래 한 칸 안에 같은 농도의 직선이 나란히 남는다.
 * 폭의 3/4 이상에서 두 변이 겹쳐야 비스듬한 글자의 일부를 띠로 보지 않는다. */
function shadedBand({ cols, left, top, bottom, w, tone }: Shape, rules: Uint8Array) {
  const matches = (x: number, y: number) => Math.abs(rules[y * cols + x] - tone) <= TONE_TOLERANCE
  let paired = 0
  for (let x = left; x < left + w; x++) if ((matches(x, top) || matches(x, top - 1)) && (matches(x, bottom) || matches(x, bottom + 1))) paired++
  return paired * 4 >= w * 3
}

const ruleLength = ({ cols, rows }: Grid) => Math.max(24, Math.ceil(Math.min(cols, rows) * 0.09))

/** 긴 직선을 tones 에서 떼어 낸다. 떼어 낸 농도를 돌려줘 글자 주변의 음영과 대조한다.
 * 양 방향을 원래 격자에서 검사해야 교차 지점에서 다른 방향의 선이 끊기지 않는다. */
function straightRules(g: Grid, tones: Uint8Array, shades: number[]) {
  const { cols, n } = g, minRun = ruleLength(g), mask = new Uint8Array(n)
  for (const i of shades) for (const stride of [1, cols]) {
    // 직선이 시작하는 칸에서만 끝까지 따라간다.
    const joined = (at: number) => tones[at] && (stride > 1 || at % cols)
    if (joined(i) && tones[i - stride]) continue
    let end = i + stride
    while (joined(end)) end += stride
    if (tones[i] && end - i >= minRun * stride) for (let at = i; at < end; at += stride) mask[at] = tones[at]
  }
  for (const i of shades) if (mask[i]) tones[i] = 0
  return mask
}

/** JPEG로 번진 옅은 색은 회색의 최빈 농도 대신 같은 쪽에서 반복된 사선을 확인한다. */
function paleDiagonals(g: Grid, tones: Uint8Array, colors: Uint8Array, shades: number[], channel: number, copy: CopyPixels, cast: boolean) {
  const { data, cols, rows, n, row, low, center, around } = g, side = Math.min(cols, rows), bin = Math.ceil(side * 0.045)
  const first = (channel + 1) % 3, second = (channel + 2) % 3
  const tinted = (p: number) => low(p) >= 210 && data[p + channel] >= 245 &&
    data[p + channel] - Math.max(data[p + first], data[p + second]) >= MIN_TINT_CHROMA && Math.abs(data[p + first] - data[p + second]) <= 8
  // 한쪽 채널만 밝은 격자를 두 대각선에 투영한다. 도장과 회색은 제외한다.
  const tiles = new Uint8Array(n), hits = shades.filter(i => tones[i] >= 210 && colors[i] >= MIN_TINT_CHROMA && tinted(center(i)))
  if (hits.length < n * MIN_TINT_SHARE || hits.length > n * 0.06) return
  for (const i of hits) tiles[i] = 1
  const [rising, falling] = [true, false].map(up => {
    const across = (i: number) => up ? i % cols : cols - 1 - i % cols, bandOf = (i: number) => Math.floor((across(i) + row(i)) / bin)
    const bands = new Uint32Array(Math.ceil((cols + rows) / bin))
    for (const i of hits) bands[bandOf(i)]++
    return { across, along: up ? cols - 1 : cols + 1, width: regularBands(bands, bin, cols, rows), onBand: (i: number) => bands[bandOf(i)] > 0 }
  })
  if (!rising.width === !falling.width) return
  // 띠를 가로질러 여러 획이 보여야 한다. 단색 빗금과 한곳의 도장을 제외한다.
  // 각 횡단선은 마지막 격자의 y+1을 기록한다. 같은 띠 안에서 끊기면 -1로 한 번만 센다.
  const { across, along, width, onBand } = rising.width ? rising : falling, used = hits.filter(onBand)
  const starts = new Int32Array(rows + cols), runs = new Int32Array(rows + cols)
  let covered = 0, split = 0, longest = 0, joined = 0
  for (const i of used) {
    const y = row(i), u = across(i), line = rows + u - y, gap = y + 1 - starts[line]
    // 띠와 같은 방향의 격자가 이어지는 길이와 한 칸 밀었을 때 겹치는 수.
    if (u < cols - 1 && tiles[i - along]) joined++
    else runs[u + y] = 0
    longest = Math.max(longest, ++runs[u + y])
    if (starts[line] < 0) continue
    if (!starts[line]) covered++
    const broken = starts[line] && gap >= 3 && gap * 2 <= width
    if (broken) split++
    starts[line] = broken ? -1 : y + 1
  }
  // 압축으로 끊겨 보이는 표 선·점선을 거르기 위해 잉크 위의 색까지 확인한다.
  if (covered < side / 2 || split * 3 < covered || overprint(grid(data, g.width, rows * g.step, g.step), used) === undefined) return

  // 이웃끼리는 끊겼는데 일정 간격으로 밀면 겹치는 도형은 짙은 회색 사선과 같은 기준으로 거른다.
  const share = 0.6, required = used.length * share
  // 두 칸 이하의 망점이나 끊기지 않은 긴 괘선은 일반 성분 보정에서도 다시 지우지 않는다.
  // 색지에서 대부분의 횡단선이 갈라진 무늬는 폭이 좁거나 획이 끊기면 평행 점선일 수 있다.
  if (longest < 3 || longest >= ruleLength(g) || cast && split >= covered * share && (covered < side || joined * 2 < used.length)) return data
  for (let d = Math.max(4, Math.round(side * 0.03)); joined < required && d < side * 0.23; d++) {
    const same = used.filter(i => across(i) >= d && tiles[i + d * along]).length
    // 압축으로 색이 빠진 색지는 이웃과 주기 이동의 겹침 중 주기가 우세할 때도 보호한다.
    if (same >= required || cast && same >= (same + joined) * share) return data
  }
  let out: Uint8Array | undefined
  for (let i = cols; i < n - cols; i++) {
    if (tiles[i] + tiles[i - 1] + tiles[i + 1] + tiles[i - cols] + tiles[i + cols] < 2 || !(i % cols) || !((i + 1) % cols) || !onBand(i)) continue
    around(i, 0, p => {
      if (!tinted(p)) return
      out ??= copy(data)
      out[p + first] = out[p + second] = data[p + channel]
    })
  }
  return out
}

/** 사선의 띠가 셋 이상 같은 간격으로 늘어서면 가장 넓은 띠의 폭을, 아니면 0 을 돌려준다. 드문 띠는 bands 에서 지운다. */
function regularBands(bands: Uint32Array, bin: number, cols: number, rows: number) {
  // 띠 폭보다 빈 간격이 넓고 띠 중심 사이의 거리가 한 칸 이내로 일치해야 한다.
  for (let i = 0; i < bands.length; i++) {
    const area = bin * Math.min(cols, rows, (i + 1) * bin, rows + cols - i * bin)
    if (bands[i] > area / 3) return 0
    if (bands[i] < area * 0.02) bands[i] = 0
  }
  const centers: number[] = []
  let widest = 0
  for (let i = 0; i < bands.length; i++) {
    const start = i
    while (bands[i]) i++
    if (i > start) centers.push((start + i) / 2)
    widest = Math.max(widest, i - start)
  }
  const pitch = centers[1] - centers[0]
  return centers.length >= 3 && pitch >= 2 * widest && centers.every((c, k) => !k || Math.abs(c - centers[k - 1] - pitch) <= 1) ? widest * bin : 0
}
