import type { PageArtwork } from "./page-artwork.js"
import { doubleRing, restoreRings, type Ring } from "./watermark-rings.js"
import { darkDiagonal } from "./watermark-gray.js"
import { paperDiagonal } from "./watermark-paper.js"

const PALE_TONE = 225
const TONE_TOLERANCE = 14
const SOLID_SPREAD = 5
const MAX_SHADE = 237
const MIN_WHITE_CHANNEL = 245
const MIN_TINT_SHARE = 0.01
const MIN_TINT_CHROMA = 12

type CopyPixels = (source: Uint8Array) => Uint8Array
const copyPixels: CopyPixels = source => new Uint8Array(source)

/**
 * 스캔에 합성된 워터마크를 OCR 입력이나 별도 출력용 사본에서 완화한다.
 * OCR 전에 쪽 전체를 이진화하면 가는 획과 소수점까지 손상된다. 작은 격자에서 비슷한
 * 밝기의 넓은 획을 찾고 그 주변만 보정한다. 원본은 수정하지 않는다.
 */
export class WatermarkFilter {
  // 문서마다 한 인스턴스. 앞쪽의 격자 밝기만 보관하며 다른 판형에서는 쓰지 않는다.
  private previous?: { width: number; height: number; tones: Uint8Array }

  apply(data: Uint8Array, width: number, height: number, target: "builtin" | "provider" | "export" = "builtin",
    copy: CopyPixels = copyPixels, art?: PageArtwork): Uint8Array {
    const builtin = target === "builtin", exporting = target === "export"
    const pixels = width * height
    const side = Math.min(width, height)
    // OCR 보정본은 최대 48 MB. 내보내기는 PNG용 버퍼를 겸해 큰 쪽의 옅은 사선도 검사한다.
    const prev = this.previous
    this.previous = undefined
    const large = pixels > 12_000_000
    if (data.length === 0 || side < 256 || (large && !exporting) || pixels > 24_000_000) return data
    const step = Math.max(3, Math.round(side / 440))
    const cols = Math.floor(width / step), rows = Math.floor(height / step)
    const n = cols * rows
    // 큰 쪽은 옅은 사선만 보정하므로 격자 중심부터 확인한다.
    if (large && !enoughTint(data, width, step, cols, n)) return data
    const minWhite = pixels * 0.62
    if (exporting && !large && tooLittlePaper(data, pixels, minWhite)) {
      return paperDiagonal(data, width, height, copy)
    }
    const { tones, colors, solid, count, white, cast, paleTiles, tints } =
      sampleTiles(data, width, step, cols, n, minWhite, exporting, large)
    if (white < minWhite && !cast) return exporting && !large ? paperDiagonal(data, width, height, copy) : data
    // 색지는 반복 사선만 검사하고 다음 쪽의 반복 근거로 쓰지 않는다.
    const paleOnly = large || cast
    // 짙은 회색 문구를 밝히면 내장 OCR이 맞게 읽은 글자도 달라져 그 경로는 원본을 유지한다.
    if (count < 24) return builtin || paleOnly ? data : darkDiagonal(data, width, height, step, copy, art)
    // 유색 막 때문에 음영 상한을 넘은 경우에도 나머지 음영은 14%를 넘을 수 없다.
    // 내장 OCR에서만 짧은 변 기준 6% 이내의 유색 격자를 검사하고 쪽 간 근거로 쓰지 않는다.
    const shadeLimit = n * 0.14
    // 밝은 여백이 충분한 색지는 옅은 그림자를 제외한다.
    const dense = (cast ? count - paleTiles : count) > shadeLimit
    if (dense) {
      if (!builtin || count > n * 0.2) return data
      let coloredCount = 0
      for (let i = 0; i < n; i++) {
        if (colors[i] > 24 && 255 - tones[i] - colors[i] < 18) coloredCount++
        else tones[i] = 0
      }
      if (coloredCount > Math.min(cols, rows) ** 2 * 0.06 || count - coloredCount > shadeLimit) return data
    }

    // 차트 축·표 선이 대각선과 닿으면 하나의 큰 성분으로 합쳐진다. 묶기 전에 긴 직선을 분리한다.
    const prior = !dense && prev?.width === width && prev.height === height ? prev.tones : undefined
    const rules = straightRules(tones, cols, rows)
    if (!dense && !paleOnly) this.previous = { width, height, tones }
    const channel = tints.indexOf(Math.max(...tints))
    if (exporting && !dense && tints[channel] >= n * MIN_TINT_SHARE) {
      const reduced = paleDiagonals(data, width, step, cols, tones, colors, channel, copy, cast)
      if (reduced) return reduced
    }
    if (paleOnly) return data
    const seen = new Uint8Array(n), queue = new Int32Array(count)
    const histogram = new Uint32Array(256)
    let result: Uint8Array | undefined, keptShade = false
    let fills: [x0: number, y0: number, x1: number, y1: number, tone: number][] | undefined
    let rings: Ring[] | undefined
    const inArtwork = art?.project(width, height, step, tones, colors, TONE_TOLERANCE)
    for (let start = 0; start < n; start++) {
      const tone = tones[start]
      if (!tone || seen[start]) continue
      let left = cols, right = 0, top = rows, bottom = 0, priorMatches = 0, colorSum = 0
      queue[0] = start
      seen[start] = 1
      let size = 1, cores = 0
      for (let k = 0; k < size; k++) {
        const i = queue[k], x = i % cols, y = Math.floor(i / cols)
        colorSum += colors[i]
        cores += solid[i]
        left = Math.min(left, x)
        right = Math.max(right, x)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
        if (prior && Math.abs(prior[i] - tones[i]) <= 10) priorMatches++
        // 본문 획이 가로막은 한 격자 간격은 건너뛴다.
        for (let r = Math.max(0, y - 2); r <= Math.min(rows - 1, y + 2); r++) {
          for (let c = Math.max(0, x - 2); c <= Math.min(cols - 1, x + 2); c++) {
            const j = r * cols + c
            if (seen[j] || Math.abs(tones[j] - tone) > TONE_TOLERANCE) continue
            seen[j] = 1
            queue[size++] = j
          }
        }
      }
      // 작은 글자·긴 직선·사각형 채움 제외. 같은 위치와 농도로 반복된 획은 작은 것도 허용한다.
      const w = right - left + 1, h = bottom - top + 1
      if (size < 24 || Math.min(w, h) < 5 || size > w * h * 0.8) continue
      const span = Math.max(w, h) * step / side
      if (span < 0.025) continue
      const short = h * step <= side * 0.055
      if (short && isLabel(tones, cols, left, top, w, h, tone)) continue
      // 작은 세로 문구의 첫 쪽 보정은 내장 엔진에서만 검증됐다. 외부 OCR은 반복 근거가 있어야 한다.
      const repeated = priorMatches >= size * 0.6
      let column: number[] | undefined
      if ((span < 0.045 || size < 60) && !repeated) {
        if (!builtin) continue
        column = marginColumn(tones, cols, rows, left, top, w, h, tone)
        if (!column) continue
      }
      const colored = colorSum > 24 * size
      const margin = Math.min(left, top, cols - right - 1, rows - bottom - 1)
      const edge = Math.min(rows, cols) * 0.1
      const nearEdge = margin < edge
      // 촬영한 종이 가장자리의 그림자는 약간의 색을 띠고 균일한 격자가 드물다.
      if (!column && nearEdge && colorSum > 0 && cores * 10 < size) continue
      // 긴 영수증은 쪽 높이로 위아래 여백을 잰다. 끝에만 있는 회색 획은 균일한 격자가
      // 절반 이상일 때 내장 OCR에서만 보정한다. 여백 문구와 반복 획은 별도 근거가 있다.
      const atPageEnd = Math.min(bottom + 1, rows - top) <= rows * 0.1
      if (!column && colored && atPageEnd && rules && overlapsColorBand(rules, colors, cols, left, top, w, h)) continue
      const isolated = !column && !repeated
      if (isolated) {
        if (!cores && (!colored || tone >= 210)) continue
        if (!colored && atPageEnd && (!builtin || cores * 2 < size)) continue
        if (!builtin && nearEdge && edgeShadow(data, width, step, cols, tones, left, top, w, h, edge)) continue
        // 진한 유색 활자 테두리가 번지면 글줄 높이의 옅은 격자가 생길 수 있다.
        if (exporting && short && colored && tone >= PALE_TONE && cores * 10 < size &&
            hasStrongerInk(data, width, step, cols, queue.subarray(0, size), tone)) {
          keptShade = true
          continue
        }
      }
      // 스캔지의 옅은 음영과 번진 가로선은 넓은 획처럼 이어져도 격자마다 농도가 다르다.
      // 종이와 대비가 작거나 가로로 긴 회색 성분은 같은 농도의 격자가 충분할 때만 쓴다.
      const weak = isolated && cores * 3 < size * 2 && (tone >= 210 || (short && colorSum > 0))
      // 가로로 긴 유색 괘선이나 여백을 따라 이어진 세로 그림자에도 같은 농도 검사를 적용한다.
      const long = w > 6 * h
      const streak = exporting && isolated && cores * 3 <= size &&
        (long && colored || nearEdge && !colored && h > 2 * w)
      if (streak || !colored && (weak || tone >= 210 || long)) {
        histogram.fill(0)
        let sum = 0, peak = 0
        for (let k = 0; k < size; k++) {
          const v = tones[queue[k]]
          sum += v
          peak = Math.max(peak, ++histogram[v])
        }
        const pale = sum >= PALE_TONE * size
        // 직선을 가르고 남은 용지 끝의 그림자는 격자 끝에서 떨어져 있을 수도 있다.
        if (pale && isolated && count - size > shadeLimit / 2) continue
        // 긴 영수증은 옅은 음영의 넓이를 짧은 변 기준으로 잰다. 여백의 얼룩도 세로 문구처럼 모일 수 있다.
        if (pale && !repeated && paleTiles - size > Math.min(rows, cols) ** 2 * 0.07) continue
        if (pale && !column && (atPageEnd || nearEdge)) continue
        if ((streak || weak || pale || long) && peak * 3 < size * 2) {
          if (streak) keptShade = true
          continue
        }
        // 격자 농도가 완전히 같은 획은 번진 가장자리가 바탕처럼 보여도 보정한다.
        if (exporting && pale && weak && peak < size && paleTiles - size > size &&
            blendsIntoPaper(data, width, step, cols, tones, queue, size, Math.min(margin, Math.ceil(Math.min(w, h) / 2)))) {
          keptShade = true
          continue
        }
      }
      // 성분 면적의 네 배 안에서만 바탕을 검사해 겹치는 사선의 탐색량을 제한한다.
      const compact = w * h <= size * 4
      // 밝은 유색 면과 긴 회색 띠는 내보낼 때만 획 사이에 바탕이 보이는지도 확인한다.
      const checkGaps = exporting && isolated && (colored ? colorSum >= (MAX_SHADE - tone) * size : long)
      if (compact && (exporting || colored) && filledCell(data, width, step, left, top, w, h, tone, exporting, checkGaps)) {
        if (exporting) (fills ??= []).push([left * step, top * step, (right + 1) * step, (bottom + 1) * step, tone])
        keptShade = true
        continue
      }
      // OCR 입력의 음영을 바꾸면 멀리 있는 표의 행 인식도 달라질 수 있어 내보낼 때만 검사한다.
      if (exporting && rules && !colored && compact && w >= 3 * h && shadedBand(rules, cols, left, top, w, h, tone)) {
        keptShade = true
        continue
      }
      if (isolated && !colored && compact) {
        const run = shadedLabelWidth(data, width, step, left, top, w, h, tone)
        // 대부분이 글상자 안이면 건너뛴다. 끝에 사선이 이어지면 상자 부분만 아래에서 복원한다.
        if (Math.abs(run) * 4 >= w * 3) {
          keptShade = true
          continue
        }
        if (run) {
          const x = run > 0 ? left : right + 1 + run
          fills ??= []
          fills.push([x * step, top * step, (x + Math.abs(run)) * step, (bottom + 1) * step, tone])
        }
      }
      if (inArtwork?.(left, top, right, bottom, queue, size)) {
        keptShade = true
        continue
      }
      if (exporting && isolated && !touchesPaper(data, width, step, cols, tones, queue, size)) {
        keptShade = true
        continue
      }
      // 겹원 전체를 다시 보더라도 성분 면적에 비례하는 범위 안에서만 검사한다.
      if (exporting && isolated && w * h <= size * 32) {
        const ring = doubleRing(data, width, step, queue.subarray(0, size), w, h, tone, TONE_TOLERANCE)
        if (ring) {
          (rings ??= []).push(ring)
          keptShade = true
          continue
        }
      }
      const checkEdgeTint = exporting && nearEdge && colored
      const tint = dense ? overprint(data, width, height, step, cols, queue.subarray(0, size)) : undefined
      if (dense && tint === undefined) continue
      result ??= copy(data)
      for (const i of column ?? queue.subarray(0, size)) {
        const x = (i % cols) * step, y = Math.floor(i / cols) * step
        const bg = prior && Math.abs(prior[i] - tones[i]) <= 10 ? Math.max(prior[i], tones[i]) : tones[i]
        // 겹친 격자도 매번 원본에서 읽어 같은 픽셀을 거듭 밝히지 않는다.
        for (let dy = Math.max(0, y - step); dy < Math.min(height, y + step * 2); dy++) {
          for (let dx = Math.max(0, x - step); dx < Math.min(width, x + step * 2); dx++) {
            if (rules && dx < cols * step && rules[Math.floor(dy / step) * cols + Math.floor(dx / step)]) continue
            const p = (dy * width + dx) * 4
            const low = Math.min(data[p], data[p + 1], data[p + 2])
            if (low >= 250 || data[p + 3] !== 255) continue
            const high = Math.max(data[p], data[p + 1], data[p + 2])
            // 유색 막이 검은 획 위에 올라가도 채널 차는 남는다. 바탕의 농도와 채널 차가
            // 맞을 때만 어두운 픽셀까지 역보정한다. 무채색 잉크와 다른 색 글자는 보호한다.
            const chroma = high - low
            // 유색 획 주변의 옅은 점은 채널 차보다 회색 성분이 크면 출력에 그대로 남긴다.
            if (exporting && colored && chroma <= 24 && chroma < 255 - high) continue
            const tinted = colored && chroma > 24 && Math.abs(255 - bg - chroma) < 18
            if (tint !== undefined && (!tinted || !sameTint(data, p, tint))) continue
            if (low < bg - 20 && (!tinted || (checkEdgeTint && !matchesPaperTint(data, p, width, step, x, y)))) continue
            const v = !tinted && chroma > 24 ? high : Math.min(255, Math.round(low * 255 / bg))
            result[p] = result[p + 1] = result[p + 2] = v
          }
        }
      }
    }
    // 옅은 성분을 보존한 경우에도 이전에 검사하지 않던 짙은 사선을 새로 지우지 않는다.
    if (!result) return builtin || keptShade ? data : darkDiagonal(data, width, height, step, copy, art)
    // 이웃 격자에서 번진 보정만 되돌린다. 채움과 농도가 다른 문구는 표 안에서도 보정한다.
    if (fills) for (const [x0, y0, x1, y1, tone] of fills) {
      for (let y = y0; y < y1; y++) {
        let p = (y * width + x0) * 4
        for (let x = x0; x < x1; x++, p += 4) {
          if (Math.abs(Math.min(data[p], data[p + 1], data[p + 2]) - tone) > SOLID_SPREAD) continue
          result[p] = data[p]
          result[p + 1] = data[p + 1]
          result[p + 2] = data[p + 2]
        }
      }
    }
    art?.keepShading(data, result, width, height)
    if (rings) restoreRings(data, result, width, height, rings)
    return result
  }
}

/** 그림 속 음영의 경계에 밝은 종이가 닿는지 확인한다. */
function touchesPaper(data: Uint8Array, width: number, step: number, cols: number,
  tones: Uint8Array, queue: Int32Array, size: number) {
  const bright = (p: number) => data[p + 3] === 255 && Math.min(data[p], data[p + 1], data[p + 2]) >= 192
  const mid = Math.floor(step / 2)
  for (let k = 0; k < size; k++) {
    const i = queue[k]
    for (let d = 0; d < 4; d++) {
      const delta = (d % 2 ? -1 : 1) * (d < 2 ? 1 : cols)
      // 본문 획이나 번짐이 경계를 가린 한 칸은 성분을 묶을 때처럼 건너뛴다.
      for (let dist = 1; dist <= 2; dist++) {
        const j = i + dist * delta
        if (j < 0 || j >= tones.length || Math.abs(j % cols - i % cols) > dist) break
        if (tones[j] && tones[j] <= tones[i] + TONE_TOLERANCE) break
        const p = ((Math.floor(j / cols) * step + mid) * width + j % cols * step + mid) * 4
        if (data[p + 3] !== 255) break
        if (!paperPixel(data, p, tones[i])) continue
        // 흰 점 하나 때문에 그림 속 음영을 문구로 보지 않도록 바로 옆 픽셀도 본다.
        if (bright(p - 4) || bright(p + 4) || bright(p - width * 4) || bright(p + width * 4)) return true
      }
    }
  }
  return false
}

/** 둥근 글상자의 양 끝은 글자에 끊겨 별도 성분으로 잡힌다. 옆에 같은 바탕이 글 뒤까지 이어지는지
 * 글상자 높이만 한 정사각형에서 본다. 가는 가로선 하나는 글로 세지 않는다.
 * 왼쪽부터 채워진 격자 수는 양수, 오른쪽부터면 음수다. */
function shadedLabelWidth(data: Uint8Array, width: number, step: number, left: number, top: number, w: number, h: number, tone: number): number {
  const limit = Math.min(MIN_WHITE_CHANNEL, tone + TONE_TOLERANCE)
  const side = h * step
  const hasText = (x0: number) => {
    if (x0 < 0 || x0 + side > width) return false
    let ink = 0, inkRows = 0, shade = 0
    for (let j = 1; j < 16; j += 2) {
      const before = ink
      const y = top * step + Math.floor(j * side / 16)
      for (let i = 1; i < 16; i += 2) {
        const p = (y * width + x0 + Math.floor(i * side / 16)) * 4
        const low = Math.min(data[p], data[p + 1], data[p + 2])
        if (data[p + 3] !== 255 || low > limit) return false
        if (low >= tone - TONE_TOLERANCE) shade++
        else if (Math.max(data[p], data[p + 1], data[p + 2]) <= tone - 48) ink++
      }
      if (ink > before) inkRows++
    }
    return shade >= 16 && ink >= 4 && inkRows >= 2
  }
  const dir = hasText(left * step - side) ? 1 : hasText((left + w) * step) ? -1 : 0
  if (!dir) return 0
  // 글상자에 사선이 바로 붙기도 한다. 글자가 있는 쪽부터 종이가 드러나는 지점까지만 센다.
  for (let i = 0; i < w; i++) {
    const x = (dir > 0 ? left + i : left + w - 1 - i) * step + Math.floor(step / 2)
    let paper = 0
    for (let j = 1; j < 8; j++) {
      const y = top * step + Math.floor(j * side / 8), p = (y * width + x) * 4
      if (data[p + 3] === 255 && Math.min(data[p], data[p + 1], data[p + 2]) <= limit) continue
      if (++paper >= 2) return i * 4 >= h ? dir * i : 0
    }
  }
  return dir * w
}

function paperPixel(data: Uint8Array, p: number, tone: number) {
  const low = Math.min(data[p], data[p + 1], data[p + 2])
  return low > MAX_SHADE || low >= 192 && low > tone + TONE_TOLERANCE &&
    Math.max(data[p], data[p + 1], data[p + 2]) >= MIN_WHITE_CHANNEL
}

/** 사진이나 표의 채움에 섞인 밝은 점 하나를 글자 틈으로 보지 않도록 2×2를 확인한다. */
function paperGap(data: Uint8Array, width: number, x0: number, y0: number, x1: number, y1: number, tone: number) {
  const paper = (p: number) => paperPixel(data, p, tone)
  for (let y = y0; y + 1 < y1; y++) {
    let p = (y * width + x0) * 4
    for (let x = x0; x + 1 < x1; x++, p += 4) {
      if (paper(p) && paper(p + 4) && paper(p + width * 4) && paper(p + width * 4 + 4)) return true
    }
  }
  return false
}

/** 글자로 끊긴 셀은 안쪽에 빈틈이 없다. 보정 PNG에서는 괘선 없는 긴 띠의 채움도 지킨다. */
function filledCell(data: Uint8Array, width: number, step: number, left: number, top: number,
  w: number, h: number, tone: number, exporting: boolean, checkGaps: boolean) {
  const mid = Math.floor(step / 2)
  const x0 = left * step + mid, x1 = (left + w) * step - mid
  const y0 = top * step + mid, y1 = (top + h) * step - mid
  if (checkGaps && !paperGap(data, width, x0, y0, x1, y1, tone)) return true
  const ruleRow = (y: number) => {
    let p = (y * width + x0) * 4
    for (let x = x0; x < x1; x++, p += 4) {
      if (data[p + 3] !== 255 || Math.max(data[p], data[p + 1], data[p + 2]) > tone - 24) return false
    }
    return true
  }
  const ruled = (y: number, dir: number) => {
    for (let i = 0; i < 2 * step; i++, y += dir) {
      if (y < 0 || y * width * 4 >= data.length) break
      if (ruleRow(y)) return true
    }
    return false
  }
  const borders = ruled(y0, -1) && ruled(y1 - 1, 1)
  if (!borders && (!exporting || Math.max(w, h) < 2 * Math.min(w, h))) return false
  // 괘선이 없으면 한 격자 분량의 진한 글자가 있어야 한다. 획 사이에 더 밝은 바탕이
  // 보이는 긴 글자까지 표의 채움으로 오인하지 않도록 성분 농도와도 대조한다.
  const limit = borders ? MAX_SHADE : Math.min(MAX_SHADE, tone + TONE_TOLERANCE)
  let ink = 0
  for (let y = y0; y < y1; y++) {
    let p = (y * width + x0) * 4
    for (let x = x0; x < x1; x++, p += 4) {
      if (data[p + 3] !== 255 || Math.min(data[p], data[p + 1], data[p + 2]) > limit) return false
      if (!borders && Math.max(data[p], data[p + 1], data[p + 2]) <= tone - 24) ink++
    }
  }
  return borders || ink >= step * step
}

/** 중성 잉크 위에 같은 색을 덧씌운 경우 채널 차는 종이 위에서보다 크게 늘지 않는다.
 * 인접한 진한 획에서 그 범위를 벗어나는 픽셀이 한 격자 분량 이상인지 본다. */
function hasStrongerInk(data: Uint8Array, width: number, step: number, cols: number, tiles: Int32Array, tone: number) {
  let needed = step * step
  for (const i of tiles) {
    const x = i % cols * step, y = Math.floor(i / cols) * step
    for (let dy = 0; dy < step; dy++) {
      let p = ((y + dy) * width + x) * 4
      for (let dx = 0; dx < step; dx++, p += 4) {
        const low = Math.min(data[p], data[p + 1], data[p + 2])
        if (low >= 145 || data[p + 3] !== 255) continue
        const high = Math.max(data[p], data[p + 1], data[p + 2])
        if (high - low > 255 - tone + 24 && --needed === 0) return true
      }
    }
  }
  return false
}

/** 옅은 바탕의 일부만 격자 기준을 넘으면 불규칙한 획처럼 보인다. 경계 바깥의 과반이
 * 안쪽과 비슷하고 짧은 변의 절반만큼 더 나가도 흰 종이가 아닌지 확인한다. 쪽 가장자리는 이미 제외됐다. */
function blendsIntoPaper(data: Uint8Array, width: number, step: number, cols: number,
  tones: Uint8Array, queue: Int32Array, size: number, offset: number) {
  const mid = Math.floor(step / 2)
  let balance = 0, paper = 0
  for (let k = 0; k < size; k++) {
    const i = queue[k]
    for (let d = 0; d < 4; d++) {
      const sign = d % 2 ? -1 : 1
      const j = i + sign * (d < 2 ? 1 : cols)
      if (tones[j]) continue
      const p = ((Math.floor(j / cols) * step + mid) * width + j % cols * step + mid) * 4
      const v = Math.min(data[p], data[p + 1], data[p + 2])
      balance += data[p + 3] === 255 && Math.abs(v - tones[i]) <= 5 ? 1 : -1
      if (tones[i + offset * (j - i)]) continue
      const q = p + (offset - 1) * sign * (d < 2 ? 1 : width) * step * 4
      const outside = Math.min(data[q], data[q + 1], data[q + 2])
      if (data[q + 3] === 255 && outside >= PALE_TONE) paper += outside < 245 ? 1 : -1
    }
  }
  return balance > 0 && paper > 0
}

/** 가장자리에서 색 농도가 우연히 비슷한 잉크를 보호한다. 같은 색을 덧씌운 종이와 잉크는
 * 채널 차의 방향이 같다. JPEG 번짐을 고려해 격자 중심과 네 모서리 중 한 곳에서라도
 * 채널 차 벡터의 내적이 양수이면 보정을 허용한다. */
function matchesPaperTint(data: Uint8Array, p: number, width: number, step: number, x: number, y: number) {
  const first = (y * width + x) * 4, dx = (step - 1) * 4, dy = width * dx
  return alignedTint(data, p, first + Math.floor(step / 2) * (width + 1) * 4) ||
    alignedTint(data, p, first) || alignedTint(data, p, first + dx) ||
    alignedTint(data, p, first + dy) || alignedTint(data, p, first + dx + dy)
}

function alignedTint(data: Uint8Array, p: number, q: number) {
  const r = data[q], g = data[q + 1], b = data[q + 2], low = Math.min(r, g, b)
  if (data[q + 3] !== 255 || low < 145 || Math.max(r, g, b) - low < MIN_TINT_CHROMA) return false
  return (data[p] - data[p + 1]) * (r - g) + (data[p + 1] - data[p + 2]) * (g - b) +
    (data[p + 2] - data[p]) * (b - r) > 0
}

/** 무채색 종이와 잉크에 같은 색을 덧씌우면 세 채널의 밝기 변화량이 같다. */
function sameTint(data: Uint8Array, p: number, q: number): boolean {
  const r = data[p] - data[q], g = data[p + 1] - data[q + 1], b = data[p + 2] - data[q + 2]
  return Math.max(r, g, b) - Math.min(r, g, b) <= 14
}

/** 잉크 양쪽의 종이까지 같은 색을 띠어야 한다. 두 색 면의 경계나 한 점의 잡음은 제외한다. */
function overprint(data: Uint8Array, width: number, height: number, step: number, cols: number, tiles: Int32Array) {
  const mid = Math.floor(step / 2)
  let first: number | undefined
  for (const i of tiles) {
    const x = i % cols * step, y = Math.floor(i / cols) * step
    const p = ((y + mid) * width + x + mid) * 4
    const low = Math.min(data[p], data[p + 1], data[p + 2])
    if (low < 145 || Math.max(data[p], data[p + 1], data[p + 2]) - low <= 24 || data[p + 3] !== 255) continue
    for (let dy = Math.max(0, y - step); dy < Math.min(height, y + step * 2); dy++) {
      for (let dx = Math.max(0, x - step); dx < Math.min(width, x + step * 2); dx++) {
        const q = (dy * width + dx) * 4
        if (data[q + 3] !== 255 || Math.min(data[q], data[q + 1], data[q + 2]) >= 145 || !sameTint(data, p, q)) continue
        const rx = 2 * dx - x - mid, ry = 2 * dy - y - mid
        if (rx < 0 || rx >= width || ry < 0 || ry >= height) continue
        const r = (ry * width + rx) * 4
        if (data[r + 3] !== 255 || Math.min(data[r], data[r + 1], data[r + 2]) < 145 || !sameTint(data, p, r)) continue
        if (first === undefined) first = q
        else if (first !== q && sameTint(data, first, q)) return first
      }
    }
  }
}

/** 한 채널의 유색 격자가 1% 이상일 수 있는지 남은 중심으로 상한을 잰다. */
function enoughTint(data: Uint8Array, width: number, step: number, cols: number, n: number, start = 0, seen = 0) {
  const mid = Math.floor(step / 2), need = n * MIN_TINT_SHARE
  if (seen >= need) return true
  for (let i = start; i < n; i += cols) {
    if (seen + n - i < need) break
    let p = ((i / cols * step + mid) * width + mid) * 4
    const end = p + cols * step * 4
    for (; p < end; p += step * 4) {
      const r = data[p], g = data[p + 1], b = data[p + 2]
      const high = Math.max(r, g, b)
      if (high < 245) continue
      const low = Math.min(r, g, b)
      if (low >= 210 && high - low >= MIN_TINT_CHROMA && data[p + 3] === 255 && ++seen >= need) return true
    }
  }
  return false
}

/** 행마다 RGBA를 비트 AND 하면 각 채널의 최솟값 이하가 된다. 흰색을 확정할 때만 쓴다. */
function fourWhiteTiles(pixels: DataView, width: number, x: number, y: number, step: number) {
  const rowBytes = 4 * step * 4
  if (((y + step - 1) * width + x) * 4 + rowBytes > pixels.byteLength) return false
  for (let dy = 0; dy < step; dy++) {
    let p = ((y + dy) * width + x) * 4
    const end = p + rowBytes
    let all = -1
    for (; p < end; p += 16) {
      all &= pixels.getInt32(p, true) & pixels.getInt32(p + 4, true) &
        pixels.getInt32(p + 8, true) & pixels.getInt32(p + 12, true)
    }
    if ((all >>> 24) !== 255 || Math.min(all & 255, (all >>> 8) & 255, (all >>> 16) & 255) < MIN_WHITE_CHANNEL) return false
  }
  return true
}

/** 흰색·옅은 종이는 세 채널 모두 음영 상한을 넘어야 한다. 첫 픽셀로 검사할 채널만
 * 고르고 그 채널 하나에서 이미 여백이 모자란 경우에만 격자 집계를 생략한다. */
function tooLittlePaper(data: Uint8Array, pixels: number, minWhite: number): boolean {
  const low = Math.min(data[0], data[1], data[2])
  if (low > MAX_SHADE) return false
  const channel = data[0] === low ? 0 : data[1] === low ? 1 : 2
  const limit = pixels - minWhite, end = Math.min(data.length, pixels * 4)
  let shaded = 0
  // 채널 값이 상한 이하인 픽셀을 부호 비트로 센다. 네 픽셀마다 한 번만 한계와 비교한다.
  let p = channel
  for (; p + 12 < end; p += 16) {
    shaded += ((data[p] - MAX_SHADE - 1) >>> 31) + ((data[p + 4] - MAX_SHADE - 1) >>> 31) +
      ((data[p + 8] - MAX_SHADE - 1) >>> 31) + ((data[p + 12] - MAX_SHADE - 1) >>> 31)
    if (shaded > limit) return true
  }
  for (; p < end; p += 4) if (data[p] <= MAX_SHADE) shaded++
  return shaded > limit
}

/** 격자마다 흰 여백과 본문 잉크를 제외한 중간 밝기의 면적·균일도·채널 차를 잰다. */
function sampleTiles(data: Uint8Array, width: number, step: number, cols: number, n: number,
  minWhite: number, allowCast: boolean, tintChecked: boolean) {
  const tones = new Uint8Array(n), colors = new Uint8Array(n), solid = new Uint8Array(n)
  const tints = [0, 0, 0]
  const mid = Math.floor(step / 2)
  const pixels = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const rgbLowBits = 0x7f7f7f, rgbHighBits = 0x808080
  const whiteBias = (256 - MIN_WHITE_CHANNEL) * 0x010101
  // 단색 바탕은 마지막으로 확인한 불투명 색과 RGBA 전체가 같으면 바로 센다.
  let paperColor = -1
  let white = 0, count = 0, paleTiles = 0, paper = 0
  for (let i = 0, y = 0; i < n; y += step) {
    const possible = white + (n - i) * step * step
    if (possible < minWhite) {
      if (!allowCast || possible + paper < minWhite) break
      // 문구가 아래쪽에 몰려 있을 수도 있어 남은 격자 중심까지 한 번만 확인한다.
      if (!tintChecked && !enoughTint(data, width, step, cols, n, i, Math.max(...tints))) break
      tintChecked = true
    }
    // 사진이나 글줄을 거듭 훑지 않도록 직전 네 칸이 모두 흰색일 때만 다음 네 칸을 묶어 검사한다.
    let whiteGoal = -1
    for (let x = 0; x < cols * step; x += step, i++) {
      if (i % 4 === 0) {
        const previousWhite = white === whiteGoal
        whiteGoal = white + 4 * step * step
        if (previousWhite && x + 4 * step <= cols * step && fourWhiteTiles(pixels, width, x, y, step)) {
          white = whiteGoal
          x += 3 * step
          i += 3
          continue
        }
      }
      let sum = 0, color = 0, hits = 0, low = 255, high = 0
      for (let dy = 0; dy < step; dy++) {
        let p = ((y + dy) * width + x) * 4
        const end = Math.min(p + step * 4, data.byteLength - 3)
        for (; p < end; p += 4) {
          const rgba = pixels.getInt32(p, true)
          // 알파가 255이고 R·G·B가 모두 128 이상인 픽셀만 음영이나 흰색일 수 있다.
          if ((rgba | rgbLowBits) !== -1) continue
          // 각 채널의 하위 7비트에 11을 더하면 245 이상에서만 최상위 비트가 켜진다. 이웃 바이트로 올림은 없다.
          const biased = (rgba & rgbLowBits) + whiteBias
          if ((biased & rgbHighBits) === rgbHighBits) {
            white++
            continue
          }
          if (rgba === paperColor) {
            paper++
            continue
          }
          const r = rgba & 255, g = (rgba >>> 8) & 255, b = (rgba >>> 16) & 255
          const v = Math.min(r, g, b)
          if (v < 145) continue
          // 음영보다 밝고 유색 사선의 최소 채널 차에 못 미치는 바탕만 흰색과 별도로 센다.
          if (v > MAX_SHADE) {
            if (Math.max(r, g, b) - v < MIN_TINT_CHROMA) {
              paper++
              paperColor = rgba
            }
            continue
          }
          sum += v
          color += Math.max(r, g, b) - v
          low = Math.min(low, v)
          high = Math.max(high, v)
          hits++
        }
      }
      if (hits >= step * step * 0.42 && high - low <= 24) {
        tones[i] = Math.round(sum / hits)
        if (tones[i] >= PALE_TONE) paleTiles++
        colors[i] = Math.round(color / hits)
        if (tones[i] >= 210 && colors[i] >= MIN_TINT_CHROMA) {
          const p = ((y + mid) * width + x + mid) * 4
          const hi = Math.max(data[p], data[p + 1], data[p + 2])
          if (hi >= 245) tints[hi === data[p] ? 0 : hi === data[p + 1] ? 1 : 2]++
        }
        if (hits === step * step && high - low <= SOLID_SPREAD) solid[i] = 1
        count++
      }
    }
  }
  const cast = allowCast && white < minWhite && white + paper >= minWhite && Math.max(...tints) >= n * MIN_TINT_SHARE
  return { tones, colors, solid, count, white, cast, paleTiles, tints }
}

/** 종이 끝의 완만한 그림자는 직선을 분리하면 균일한 획처럼 남는다. 잘린 사선과 구분하려고
 * 성분의 바깥 변 가운데에서 사진 끝까지, 거기서 변 길이의 절반만큼 성분 밖까지 음영을 확인한다. */
function edgeShadow(data: Uint8Array, width: number, step: number, cols: number, tones: Uint8Array,
  left: number, top: number, w: number, h: number, edge: number) {
  const rows = tones.length / cols, mid = Math.floor(step / 2)
  const shaded = (x: number, y: number) => {
    if (x < 0 || x >= cols || y < 0 || y >= rows) return false
    const p = ((y * step + mid) * width + x * step + mid) * 4
    return data[p + 3] === 255 && Math.min(data[p], data[p + 1], data[p + 2]) <= MAX_SHADE
  }
  const reaches = (x: number, y: number, dx: number, dy: number) =>
    Math.abs(dx) + Math.abs(dy) < edge && ((!dx && !dy) || tones[(y + dy) * cols + x + dx]) &&
    shaded(x, y) && shaded(x + Math.trunc(dx / 2), y + Math.trunc(dy / 2))
  const halfW = Math.floor(w / 2), halfH = Math.floor(h / 2)
  const vertical = (x: number, dx: number) => reaches(x, top + halfH, dx, 0) &&
    (shaded(x, top - halfH) || shaded(x, top + h - 1 + halfH))
  const horizontal = (y: number, dy: number) => reaches(left + halfW, y, 0, dy) &&
    (shaded(left - halfW, y) || shaded(left + w - 1 + halfW, y))
  return vertical(0, left) || vertical(cols - 1, left + w - cols) ||
    horizontal(0, top) || horizontal(rows - 1, top + h - rows)
}

/** 머리말·꼬리말에서 색 띠를 직선으로 분리하고 남은 로고 조각을 보호한다. 보정 범위처럼 한 칸 더 본다. */
function overlapsColorBand(rules: Uint8Array, colors: Uint8Array, cols: number, left: number, top: number, w: number, h: number) {
  const right = Math.min(cols, left + w + 1), bottom = Math.min(rules.length / cols, top + h + 1)
  for (let y = Math.max(0, top - 1); y < bottom; y++) {
    for (let x = Math.max(0, left - 1); x < right; x++) {
      const i = y * cols + x
      if (rules[i] && colors[i] > 24) return true
    }
  }
  return false
}

/** 작은 빈 사각형과 같은 높이로 이어지는 가로 글줄은 반복되더라도 보호한다. */
function isLabel(tones: Uint8Array, cols: number, left: number, top: number, w: number, h: number, tone: number): boolean {
  const matches = (x: number, y: number) => Math.abs(tones[y * cols + x] - tone) <= 14
  if (Math.abs(w - h) <= 2 && matches(left, top) && matches(left + w - 1, top) &&
      matches(left, top + h - 1) && matches(left + w - 1, top + h - 1)) {
    let hollow = true
    for (let y = Math.floor(h / 3); y < Math.ceil(2 * h / 3); y++) {
      for (let x = Math.floor(w / 3); x < Math.ceil(2 * w / 3); x++) {
        if (matches(left + x, top + y)) hollow = false
      }
    }
    if (hollow) return true
  }
  for (const dir of [-1, 1]) {
    let filled = 0
    for (let i = 1; i <= 2 * h; i++) {
      const x = (dir < 0 ? left : left + w - 1) + dir * i
      if (x < 0 || x >= cols) break
      let first = h, last = -1
      for (let y = 0; y < h; y++) {
        if (!matches(x, top + y)) continue
        first = Math.min(first, y)
        last = y
      }
      if (last - first >= h * 0.6) filled++
    }
    if (filled >= h * 0.55) return true
  }
  return false
}

/** 여백에서 비슷한 크기와 농도의 글자가 세로로 세 개 이상 줄지으면 첫 쪽도 보정한다. */
function marginColumn(tones: Uint8Array, cols: number, rows: number, left: number, top: number,
  w: number, h: number, tone: number): number[] | undefined {
  if (Math.min(left, cols - left - w) + w > cols * 0.13 || h < w * 0.7 || h > w * 1.3) return
  // 글자 크기로 검색 범위를 한정한다. 위·아래 이웃이 모두 있거나 한쪽으로 두 글자가 이어져야 한다.
  const pitch = Math.round(Math.max(w, h) * 1.25)
  const nearby = (offset: number) => {
    const y0 = top + offset * pitch
    if (y0 < 0 || y0 + h > rows) return false
    let hits = 0
    for (let y = y0; y < y0 + h; y++) {
      for (let x = left; x < left + w; x++) if (Math.abs(tones[y * cols + x] - tone) <= 14) hits++
    }
    return hits >= w * h * 0.21 && hits <= w * h * 0.8
  }
  const above = nearby(-1), below = nearby(1)
  const first = above && below ? -1 : above && nearby(-2) ? -2 : below && nearby(2) ? 0 : undefined
  if (first === undefined) return
  // 줄을 확인한 뒤에는 분리된 자모까지 한꺼번에 보정한다. 일부만 남기면 OCR이 숫자로 읽기도 한다.
  const tiles: number[] = []
  const pad = Math.ceil(w / 4)
  for (let y = Math.max(0, top + first * pitch - pad); y < Math.min(rows, top + (first + 2) * pitch + h + pad); y++) {
    for (let x = Math.max(0, left - pad); x < Math.min(cols, left + w + pad); x++) {
      const i = y * cols + x
      if (Math.abs(tones[i] - tone) <= 14) tiles.push(i)
    }
  }
  return tiles
}

/** 글자가 끊어 놓은 회색 띠는 위아래 한 칸 안에 같은 농도의 직선이 나란히 남는다.
 * 폭의 3/4 이상에서 두 변이 겹쳐야 비스듬한 글자의 일부를 띠로 보지 않는다. */
function shadedBand(rules: Uint8Array, cols: number, left: number, top: number, w: number, h: number, tone: number) {
  const matches = (i: number) => Math.abs(rules[i] - tone) <= TONE_TOLERANCE
  const first = top * cols + left, last = (top + h - 1) * cols + left
  let paired = 0
  for (let x = 0; x < w; x++) {
    const above = matches(first + x) || top > 0 && matches(first + x - cols)
    const below = matches(last + x) || last + cols < rules.length && matches(last + x + cols)
    if (above && below) paired++
  }
  return paired * 4 >= w * 3
}

function ruleLength(cols: number, rows: number): number {
  return Math.max(24, Math.ceil(Math.min(cols, rows) * 0.09))
}

/** 양 방향을 원래 격자에서 검사해야 교차 지점에서 다른 방향의 선이 끊기지 않는다. */
function straightRules(tones: Uint8Array, cols: number, rows: number): Uint8Array | undefined {
  const minRun = ruleLength(cols, rows)
  let mask: Uint8Array | undefined
  function scan(start: number, stride: number, length: number) {
    let run = 0
    for (let k = 0; k <= length; k++) {
      const i = start + k * stride
      if (k < length && tones[i]) {
        run++
        continue
      }
      if (run >= minRun) {
        mask ??= new Uint8Array(tones.length)
        // 격자에서 떼어낸 직선의 농도를 남겨 글자 주변의 음영과 대조한다.
        for (let j = 1; j <= run; j++) mask[i - j * stride] = tones[i - j * stride]
      }
      run = 0
    }
  }
  for (let y = 0; y < rows; y++) scan(y * cols, 1, cols)
  for (let x = 0; x < cols; x++) scan(x, cols, rows)
  if (mask) for (let i = 0; i < tones.length; i++) if (mask[i]) tones[i] = 0
  return mask
}

/** JPEG로 번진 옅은 색은 회색의 최빈 농도 대신 같은 쪽에서 반복된 사선을 확인한다. */
function paleDiagonals(data: Uint8Array, width: number, step: number, cols: number,
  tones: Uint8Array, colors: Uint8Array, channel: number, copy: CopyPixels, cast: boolean) {
  const rows = tones.length / cols
  const bin = Math.ceil(Math.min(cols, rows) * 0.045)
  const rising = new Uint32Array(Math.ceil((cols + rows) / bin))
  const falling = new Uint32Array(rising.length)
  const first = (channel + 1) % 3, second = (channel + 2) % 3
  const tinted = (p: number) => {
    const top = data[p + channel], a = data[p + first], b = data[p + second]
    return data[p + 3] === 255 && top >= 245 && Math.min(a, b) >= 210 &&
      top - Math.max(a, b) >= MIN_TINT_CHROMA && Math.abs(a - b) <= 8
  }
  // 한쪽 채널만 밝은 격자를 두 대각선에 투영한다. 도장과 회색은 제외한다.
  const tiles = new Uint8Array(tones.length)
  const mid = Math.floor(step / 2)
  const hits = new Int32Array(Math.floor(tones.length * 0.06))
  let total = 0
  for (let i = 0; i < tones.length; i++) {
    if (tones[i] < 210 || colors[i] < MIN_TINT_CHROMA) continue
    const x = i % cols, y = Math.floor(i / cols)
    if (!tinted(((y * step + mid) * width + x * step + mid) * 4)) continue
    if (total === hits.length) return
    hits[total++] = i
    tiles[i] = 1
    rising[Math.floor((x + y) / bin)]++
    falling[Math.floor((cols - 1 - x + y) / bin)]++
  }
  if (total < tones.length * MIN_TINT_SHARE) return
  const up = regularBands(rising, bin, cols, rows)
  const down = regularBands(falling, bin, cols, rows)
  if ((up > 0) === (down > 0)) return
  const bands = up ? rising : falling
  // 띠를 가로질러 여러 획이 보여야 한다. 단색 빗금과 한곳의 도장을 제외한다.
  // 각 횡단선은 마지막 격자의 y+1을 기록한다. 같은 띠 안에서 끊기면 -1로 한 번만 센다.
  const starts = new Int32Array(rows + cols), runs = new Uint8Array(rows + cols)
  const along = up ? cols - 1 : cols + 1
  let covered = 0, split = 0, used = 0, longest = 0, joined = 0
  for (const i of hits.subarray(0, total)) {
    const x = i % cols, y = Math.floor(i / cols)
    const u = up ? x : cols - 1 - x
    const axis = u + y
    if (!bands[Math.floor(axis / bin)]) continue
    hits[used++] = i
    // 띠와 같은 방향의 격자가 이어지는 길이와 한 칸 밀었을 때 겹치는 수.
    if (!y || u === cols - 1 || !tiles[i - along]) runs[axis] = 0
    else joined++
    longest = Math.max(longest, ++runs[axis])
    const line = rows + u - y
    const last = starts[line]
    if (last < 0) continue
    if (!last) covered++
    const gap = y + 1 - last
    if (last && gap >= 3 && gap * 2 <= (up || down)) {
      starts[line] = -1
      split++
    } else starts[line] = y + 1
  }
  const side = Math.min(cols, rows)
  if (covered < side / 2 || split * 3 < covered) return
  // 압축으로 끊겨 보이는 표 선·점선을 거르기 위해 잉크 위의 색까지 확인한다.
  if (overprint(data, width, rows * step, step, cols, hits.subarray(0, used)) === undefined) return

  // 두 칸 이하의 망점이나 끊기지 않은 긴 괘선은 일반 성분 보정에서도 다시 지우지 않는다.
  if (longest < 3 || longest >= ruleLength(cols, rows)) return data
  // 이웃끼리는 끊겼는데 일정 간격으로 밀면 겹치는 도형은 짙은 회색 사선과 같은 기준으로 거른다.
  const share = 0.6, required = used * share
  // 색지에서 대부분의 횡단선이 갈라진 무늬는 폭이 좁거나 획이 끊기면 평행 점선일 수 있다.
  if (cast && split >= covered * share && (covered < side || joined * 2 < used)) return data
  if (joined < required) {
    for (let d = Math.max(4, Math.round(side * 0.03)); d < side * 0.23; d++) {
      const shift = d * along
      let same = 0
      for (let j = 0; j < used && hits[j] + shift < tiles.length; j++) {
        const i = hits[j], x = i % cols
        if ((up ? x : cols - 1 - x) >= d && tiles[i + shift]) same++
      }
      // 압축으로 색이 빠진 색지는 이웃과 주기 이동의 겹침 중 주기가 우세할 때도 보호한다.
      if (same >= required || (cast && same >= (same + joined) * share)) return data
    }
  }
  let out: Uint8Array | undefined
  for (let i = cols; i < tiles.length - cols; i++) {
    if (tiles[i] + tiles[i - 1] + tiles[i + 1] + tiles[i - cols] + tiles[i + cols] < 2) continue
    const x = i % cols, y = Math.floor(i / cols)
    if (!x || x === cols - 1 || !bands[Math.floor(((up ? x : cols - 1 - x) + y) / bin)]) continue
    for (let v = y * step; v < (y + 1) * step; v++) {
      for (let u = x * step; u < (x + 1) * step; u++) {
        const p = (v * width + u) * 4
        if (!tinted(p)) continue
        out ??= copy(data)
        out[p + first] = out[p + second] = data[p + channel]
      }
    }
  }
  return out
}

function regularBands(bands: Uint32Array, bin: number, cols: number, rows: number) {
  const side = Math.min(cols, rows)
  // 띠 폭보다 빈 간격이 넓고 띠 중심 사이의 거리가 한 칸 이내로 일치해야 한다.
  for (let i = 0; i < bands.length; i++) {
    const area = bin * Math.min(side, (i + 1) * bin, rows + cols - i * bin)
    if (bands[i] > area / 3) return 0
    if (bands[i] < area * 0.02) bands[i] = 0
  }
  let count = 0, last = 0, pitch = 0, widest = 0
  for (let i = 0; i < bands.length; i++) {
    if (!bands[i]) continue
    const start = i
    while (bands[i]) i++
    const center = (start + i) / 2
    widest = Math.max(widest, i - start)
    if (pitch && Math.abs(center - last - pitch) > 1) return 0
    if (count === 1) pitch = center - last
    last = center
    count++
  }
  return count >= 3 && pitch >= 2 * widest ? widest * bin : 0
}
