import { aroundStroke, grid, insideStroke, spread, Tally, type CopyPixels, type Grid } from "./watermark-gray.js"

const MIN_PAPER = 192
const MIN_PAPER_SHARE = 0.06

/** 색지에서 기울어진 회색·유색 문구를 바탕색으로 되돌린다. */
export function paperDiagonal(data: Uint8Array, width: number, height: number, copy: CopyPixels): Uint8Array {
  if (data.byteLength < width * height * 4) return data
  // 표본은 최대 12만 개다.
  const g = grid(data, width, height, Math.max(2, Math.round(Math.min(width, height) / 220), Math.ceil(Math.sqrt(width * height / 120_000))))
  // 기존 검사에서 바탕을 확인하지 못했을 때만 색이 밴 종이를 따로 검사한다.
  return reduceOnPaper(g, copy, false) ?? reduceOnPaper(g, copy, true) ?? data
}

/** 바탕이 불확실할 때만 undefined를 반환한다. 문구의 근거가 모자라면 원본을 유지한다. */
function reduceOnPaper(g: Grid, copy: CopyPixels, tinted: boolean): Uint8Array | undefined {
  const { data, width, step, cols, rows, n, row, at, center, beside } = g, side = Math.min(cols, rows)
  // 색이 밴 종이는 어두운 채널이 있어도 평균이 밝고 채널 차가 작으면 바탕 후보로 센다.
  const papers = new Tally()
  let dim = 0
  for (let y = 0; y < rows; y++) for (let x = 0, p = at(0, y); x < cols; x++, p += step * 4) {
    const r = data[p], v = data[p + 1], b = data[p + 2], dark = Math.min(r, v, b)
    if (data[p + 3] < 255 || (tinted ? r + v + b < 3 * MIN_PAPER || Math.max(r, v, b) - dark > 255 - MIN_PAPER : dark < MIN_PAPER)) continue
    papers.add(v, r, b)
    if (dark < MIN_PAPER) dim++
  }
  if (Math.min(papers.most, tinted ? dim : n) < n * MIN_PAPER_SHARE) return undefined
  const paper = papers.top, [r, b] = papers.tint.map(Math.round), tolerance = (tinted ? 8 : 4) * paper
  const neutral = (p: number) => data[p + 3] === 255 &&
    Math.abs(data[p] * paper - r * data[p + 1]) <= tolerance && Math.abs(data[p + 2] * paper - b * data[p + 1]) <= tolerance
  const tones = new Uint8Array(n), grays = new Tally(), colors = new Tally()
  const onPaper = (i: number) => Math.abs(tones[i] - paper) <= 6
  let background = 0
  for (let y = 0; y < rows; y++) for (let x = 0, p = at(0, y); x < cols; x++, p += step * 4) {
    const i = y * cols + x, v = data[p + 1]
    if (neutral(p)) {
      tones[i] = v
      if (onPaper(i)) background++
    }
    if (v < paper * 0.62 || v > paper * 0.88 || data[p + 3] < 255) continue
    if (tones[i]) grays.add(v)
    else if (data[p] <= r && data[p + 2] <= b) colors.add(v, data[p], data[p + 2])
  }
  if (background < n * 0.3) return undefined

  let peak = grays.top, matches = neutral
  const onStroke = (i: number) => Math.abs(tones[i] - peak) <= 5
  const hasGray = grays.most >= n * 0.001
  let strokes = hasGray ? insideStroke(g, tones, peak, 5) : []
  // 가는 회색 괘선·글자 가장자리는 같은 농도가 많아도 굵은 획이 되지 않는다.
  // 회색 획이 모자라고 유색 음영이 더 뚜렷할 때만 바탕과의 혼합 비율을 확인한다.
  if (strokes.length < n * 0.0015) {
    if (colors.most < n * 0.001 || colors.most <= grays.most) return data
    peak = colors.top
    const [dr, db] = colors.tint.map((mean, k) => ([r, b][k] - mean) / (paper - peak))
    matches = p => data[p + 3] === 255 && !neutral(p) && Math.abs(data[p] - r + dr * (paper - data[p + 1])) <= 4 &&
      Math.abs(data[p + 2] - b + db * (paper - data[p + 1])) <= 4
    for (let i = 0; i < n; i++) {
      const p = center(i), v = data[p + 1]
      if (Math.abs(v - peak) <= 5) tones[i] = matches(p) ? v : 0
    }
    strokes = insideStroke(g, tones, peak, 5)
  }
  if (strokes.length < n * 0.0015 || strokes.length > n * 0.05) return data
  const { mx, my, vx, vy, cov } = spread(strokes, g)
  if (Math.min(vx, vy) < (side * 0.07) ** 2 || cov * cov < 0.6 * vx * vy) return data
  const angle = Math.atan2(2 * cov, vx - vy) / 2, dx = Math.cos(angle), dy = Math.sin(angle)

  let alongGaps = 0, blank = 0, acrossGaps = 0, crossings = 0
  for (let u = -side; u <= side; u++) {
    let last = -Infinity, gap = -Infinity, ink = false
    for (let v = -Math.ceil(side * 0.1); v <= side * 0.1; v++) {
      const x = Math.round(mx + dx * u - dy * v), y = Math.round(my + dy * u + dx * v), i = y * cols + x
      if (x < 0 || x >= cols || tones[i] === undefined) continue
      if (onStroke(i)) {
        if (v === 0) {
          if (blank >= 2) alongGaps++
          blank = 0
        }
        if (gap >= 3) acrossGaps++
        if (ink && v - last <= 3 && gap === 0) crossings++
        ink = false
        last = v
        gap = 0
      } else if (onPaper(i)) {
        if (v === 0) blank++
        gap++
      } else if (data[at(x, y) + 1] < peak / 2) ink = true
    }
  }
  if (alongGaps < 5 || acrossGaps < side * 0.08 || crossings < 2) return data

  // 두 색이 경쟁한 경우 그림 가장자리의 비슷한 혼합색을 지우지 않도록 실제 획에 닿아야 한다.
  const mixed = hasGray && matches !== neutral, ink = (p: number) => data[p + 1] < peak - 12
  const known = new Uint8Array(data.length / 4)
  const core = (p: number) => (known[p / 4] ||= Math.abs(data[p + 1] - peak) <= 5 && matches(p) ? 1 : 2) === 1
  // 색 오차를 넓게 허용한 경우 가장자리·인쇄 망점을 건드리지 않도록 5×5 전체가 같은 획일 때만 바꾼다.
  const deep = (p: number) => {
    for (let k = 0; k < 25; k++) if (!core(p + ((Math.floor(k / 5) - 2) * width + k % 5 - 2) * 4)) return false
    return true
  }
  const band = strokes.filter(i => Math.abs(dx * (row(i) - my) - dy * (i % cols - mx)) <= side * 0.1)
  let out: Uint8Array | undefined
  aroundStroke(g, band, tinted ? 2 : 1, p => {
    const v = data[p + 1]
    if (tinted ? !core(p) || !deep(p) : v < peak - 7 || v >= paper - 12 || !matches(p) || beside(p, ink) || mixed && !beside(p, core)) return
    out ??= copy(data)
    out[p] = r
    out[p + 1] = paper
    out[p + 2] = b
  })
  return out ?? data
}
