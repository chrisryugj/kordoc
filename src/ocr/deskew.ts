/**
 * 스캔 기울기 보정 — 투영 프로파일 방식.
 *
 * 스캔·사진 입력은 0.5~3° 기울기가 흔하다. det 은 축정렬 박스(connected-component bbox)
 * 라 기울어진 줄은 박스가 위아래 줄을 물고, 괘선 감지(ruling-lines.ts)는 축정렬 런렝스라
 * 기울면 표 괘선이 통째로 사라진다. 인식 전에 페이지를 바로 세운다.
 *
 * 추정: 페이지를 긴 변 ~1000px 로 줄여 잉크 픽셀을 모으고, 후보 각 θ 마다
 * y' = y·cosθ + x·sinθ 의 행 히스토그램 제곱합(줄이 수평일 때 가장 뾰족)을 비교 —
 * ±MAX 를 0.2° 간격으로 훑고 최댓값 주변을 0.02° 간격으로 다듬는다.
 * 적용 조건: |θ| ≥ MIN_APPLY_DEG 이고 0° 대비 뾰족함이 뚜렷할 때만 (클린 렌더는 무보정). 글줄이 MIN_LINES 보다 적으면 더 뚜렷해야 한다.
 *
 * 원근 펴기: 휴대폰으로 비스듬히 찍은 쪽은 글줄 기울기가 위아래로 다르다(사다리꼴). 쪽 전체의 투영은 위아래 각이 서로 상쇄돼
 * 봉우리가 무뎌지고 0° 근처로 나와 보정하지 않았다(실측 사진 4장: 위 띠 +2.6°·아래 띠 −0.7° 인 쪽이 전체 −0.76°·뾰족함 1.010).
 * 쪽을 겹치는 가로 띠로 나눠 띠마다 같은 방식으로 재고, 뚜렷한 띠 사이 각 차이가 DEWARP_SPREAD_DEG 이상이고 편 쪽이 한 각 회전보다
 * 투영이 뚜렷이 뾰족하면 회전 대신
 * 행마다 (x − cx)·tanθ(y) 만큼 세로로 밀어 글줄을 편다. θ(y) 는 뚜렷한 띠 각을 잇는 구간 직선, 바깥은 끝 띠 각 그대로.
 */

/** 추정 범위 (°) — 이보다 큰 회전은 기울기가 아니라 방향 문제 (범위 밖) */
const MAX_SKEW_DEG = 5
/** 이보다 작은 기울기는 보정하지 않음 — 리샘플 흐림이 이득보다 크다 */
const MIN_APPLY_DEG = 0.25
/** 0° 대비 투영 뾰족함 비율 하한 — 글자 적은 페이지·도형의 우연한 봉우리 거부 */
const MIN_GAIN = 1.03
/** 글줄이 이보다 적은 그림은 뾰족함 하한을 MIN_GAIN_FEW 로 올린다. 두 줄 그림은 글꼴 획 모양이 봉우리를 끌어 기울지 않은 렌더도
 *  0.6~0.9° 로 읽혔다(#233: "대한민국 정부 2026" / "문서 검증 테스트" 840×260, 고딕 글꼴 −0.62~−0.92°·뾰족함 1.031~1.034).
 *  같은 그림을 0.5° 이상 실제로 기울이면 1.05~1.17, 손글씨 한 줄 띠(3,700×190)의 기울기는 1.07 안팎이다 */
const MIN_LINES = 3
const MIN_GAIN_FEW = 1.05
/** 글줄 띠 — 투영 칸이 최댓값의 이 비율을 넘는 연속 구간. 글줄 안 빈 행(한글 초성·종성 사이)보다 낮고 표 세로 괘선만 지나는 행보다 높다 */
const LINE_BIN_FRAC = 0.05
const TARGET_LONG = 1000

/** 원근 펴기 — 띠 수(절반씩 겹침)·뚜렷한 띠의 뾰족함 하한·글줄 수 하한·적용하는 띠 사이 각 차이 */
const DEWARP_BANDS = 6
const DEWARP_MIN_GAIN = 1.05
const DEWARP_MIN_LINES = 3
const DEWARP_SPREAD_DEG = 0.8
/** 원근은 위에서 아래로 기울기가 한쪽으로만 변한다 — 뚜렷한 띠 각이 이보다 크게 되돌아가면(도장·큰 제목 띠 하나가 튄 쪽) 펴지 않는다 */
const DEWARP_MONO_TOL_DEG = 0.3
/** 편 뒤 투영 뾰족함이 쪽 전체 한 각 회전의 최고 점수보다 이 배수 넘게 높아야 편다 */
const DEWARP_WIN = 1.02
/** 원근 펴기 기준점이 직선에서 이만큼(°) 안이면 사다리꼴로 보고 직선을 쪽 끝까지 쓴다 */
const DEWARP_LINEAR_TOL_DEG = 0.8
/** 한 직선 펴기를 고르는 투영 뾰족함 비. 구간 직선 펴기보다 이 배수 넘게 뾰족해야 한다 */
const DEWARP_LINEAR_WIN = 1.12

/** 원근 펴기 — 행 y(래스터 px)의 글줄 기울기 θ(y)(°, deskewAngle 과 같은 뜻)를 잇는 기준점. 펴진 래스터 (x, y) 는 입력 (x, y + (x − cx)·tanθ(y)) */
export interface SkewField {
  cx: number
  knots: Array<[number, number]>
}

/** 기준점을 잇는 θ(y) — 바깥은 끝 기준점 각 */
export function fieldAngle(f: SkewField, y: number): number {
  const k = f.knots
  if (y <= k[0][0]) return k[0][1]
  for (let i = 1; i < k.length; i++) if (y <= k[i][0]) { const t = (y - k[i - 1][0]) / (k[i][0] - k[i - 1][0]); return k[i - 1][1] * (1 - t) + k[i][1] * t }
  return k[k.length - 1][1]
}

/** 띠별 기울기 — 뚜렷한 띠가 둘 이상이고 그 각 차이가 DEWARP_SPREAD_DEG 이상이며 위→아래로 한쪽으로만 변할 때만 기준점을 낸다 */
export function estimateSkewField(rgba: Uint8Array, width: number, height: number): SkewField | null {
  const bh = Math.floor(height / (DEWARP_BANDS / 2 + 0.5))
  if (bh < 50) return null
  const knots: Array<[number, number]> = []
  // 띠도 쪽 전체와 같은 축소 간격으로 — 띠마다 긴 변을 맞추면 띠가 덜 줄어 쪽 전체 추정의 4배 가까이 셌다
  const step = pageStep(width, height)
  for (let k = 0; k < DEWARP_BANDS; k++) {
    const y0 = Math.floor((k * (height - bh)) / (DEWARP_BANDS - 1))
    const e = estimateSkew(rgba.subarray(y0 * width * 4, (y0 + bh) * width * 4), width, bh, step)
    if (e.gain >= DEWARP_MIN_GAIN && e.lines >= DEWARP_MIN_LINES) knots.push([y0 + bh / 2, e.angle])
  }
  if (knots.length < 2) return null
  const as = knots.map(k => k[1])
  if (Math.max(...as) - Math.min(...as) < DEWARP_SPREAD_DEG) return null
  const up = as.some((a, i) => i > 0 && a - as[i - 1] > DEWARP_MONO_TOL_DEG), down = as.some((a, i) => i > 0 && as[i - 1] - a > DEWARP_MONO_TOL_DEG)
  if (up && down) return null
  return { cx: (width - 1) / 2, knots }
}

/**
 * 기준점에 맞춘 한 직선 θ(y) 를 쪽 위아래 끝까지 쓴 펴기(기준점이 직선에서 DEWARP_LINEAR_TOL_DEG 안일 때). 사다리꼴 원근은 높이에 따라
 * 기울기가 고르게 변하는데 띠 기준점은 띠 가운데라, 바깥을 끝 띠 각으로 두면 쪽 위아래 끝 줄이 덜 펴졌다(오른쪽 변 8% 줄인 예산서 표:
 * 실제 위끝 3.2° 를 2.1° 로, 괘선이 기울어 머리 행이 표 밖으로 빠짐). 구간 직선과 견줘 편 투영이 더 뾰족한 쪽을 고른다(deskewPage)
 */
export function linearSkewField(f: SkewField, height: number): SkewField | null {
  const k = f.knots
  if (k.length < 3) return null
  const n = k.length, my = k.reduce((s, p) => s + p[0], 0) / n, ma = k.reduce((s, p) => s + p[1], 0) / n
  const b = k.reduce((s, p) => s + (p[0] - my) * (p[1] - ma), 0) / k.reduce((s, p) => s + (p[0] - my) ** 2, 0)
  const at = (y: number) => ma + b * (y - my)
  if (k.some(p => Math.abs(p[1] - at(p[0])) > DEWARP_LINEAR_TOL_DEG)) return null
  // 기준점 각이 0 을 사이에 두고 위아래로 갈릴 때만(쪽 가운데가 바로 선 사다리꼴). 한쪽 각만 있는 쪽(원근에 회전이 겹침)은 직선이
  // 끝 줄을 넘치게 펴 표가 흐트러졌다(괴산 예산서·코바코 보도자료 원근+2° 판)
  if (Math.min(...k.map(p => p[1])) >= 0 || Math.max(...k.map(p => p[1])) <= 0) return null
  return { cx: f.cx, knots: [[0, at(0)], [height - 1, at(height - 1)]] }
}

/** 행마다 세로 밀기 — 펴진 (x, y) 는 입력 (x, y + (x − cx)·tanθ(y)) 에서 bilinear(세로), 바깥은 흰색 */
export function dewarpRows(rgba: Uint8Array, width: number, height: number, f: SkewField): Uint8Array {
  const out = new Uint8Array(rgba.length)
  for (let y = 0; y < height; y++) {
    const t = Math.tan((fieldAngle(f, y) * Math.PI) / 180)
    for (let x = 0; x < width; x++) {
      const sy = y + (x - f.cx) * t, y0 = Math.floor(sy), wy = sy - y0, o = (y * width + x) * 4
      if (y0 < 0 || y0 >= height - 1) { out[o] = 255; out[o + 1] = 255; out[o + 2] = 255; out[o + 3] = 255; continue }
      const i0 = (y0 * width + x) * 4, i1 = i0 + width * 4
      for (let c = 0; c < 4; c++) out[o + c] = Math.round(rgba[i0 + c] * (1 - wy) + rgba[i1 + c] * wy)
    }
  }
  return out
}

export interface SkewEstimate {
  /** 페이지 기울기 (°, 양수 = 시계 방향으로 기움 → 같은 각만큼 반시계로 돌리면 바로 섬) */
  angle: number
  /** 최적각 투영 점수 / 0° 점수 */
  gain: number
  /** 최적각 투영의 글줄 띠 수 */
  lines: number
  /** 최적각 투영 점수(행 히스토그램 제곱합) — 펴기와 견줄 때 */
  score: number
}

/** 축소 잉크 점 — 긴 변 ~TARGET_LONG 축소(또는 주어진 간격) 휘도의 전역 문턱(어두운 픽셀) */
function inkPoints(rgba: Uint8Array, width: number, height: number, step: number): { xs: number[]; ys: number[]; sw: number; sh: number } {
  const sw = Math.floor(width / step), sh = Math.floor(height / step)
  const xs: number[] = [], ys: number[] = []
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = ((y * step) * width + x * step) * 4
      const l = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8
      if (l < 128) { xs.push(x); ys.push(y) }
    }
  }
  return { xs, ys, sw, sh }
}

const pageStep = (width: number, height: number) => Math.max(1, Math.ceil(Math.max(width, height) / TARGET_LONG))

/** 기울기 추정 (적용 여부와 무관한 원값). step 은 축소 간격 — 주지 않으면 긴 변이 ~TARGET_LONG 이 되게 */
export function estimateSkew(rgba: Uint8Array, width: number, height: number, step = pageStep(width, height)): SkewEstimate {
  const { xs, ys, sw, sh } = inkPoints(rgba, width, height, step)
  if (xs.length < 200) return { angle: 0, gain: 1, lines: 0, score: 0 }
  const diag = Math.ceil(Math.hypot(sw, sh))
  const hist = new Float64Array(2 * diag + 2)
  const score = (deg: number): number => {
    const t = (deg * Math.PI) / 180
    const c = Math.cos(t), s = Math.sin(t)
    hist.fill(0)
    for (let k = 0; k < xs.length; k++) hist[Math.round(ys[k] * c + xs[k] * s) + diag]++
    let sum = 0
    for (let i = 0; i < hist.length; i++) sum += hist[i] * hist[i]
    return sum
  }
  const s0 = score(0)
  let best = 0, bestS = s0
  for (let d = -MAX_SKEW_DEG; d <= MAX_SKEW_DEG + 1e-9; d += 0.2) {
    const v = score(d)
    if (v > bestS) { bestS = v; best = d }
  }
  const coarse = best
  for (let d = coarse - 0.2; d <= coarse + 0.2 + 1e-9; d += 0.02) {
    const v = score(d)
    if (v > bestS) { bestS = v; best = d }
  }
  score(best)
  let max = 0
  for (let i = 0; i < hist.length; i++) if (hist[i] > max) max = hist[i]
  let lines = 0, on = false
  for (let i = 0; i < hist.length; i++) {
    const ink = hist[i] > max * LINE_BIN_FRAC
    if (ink && !on) lines++
    on = ink
  }
  // 투영 회전각 θ 에서 줄이 수평 → 페이지는 −θ 만큼 기운 것
  return { angle: +(-best).toFixed(2), gain: s0 > 0 ? bestS / s0 : 1, lines, score: bestS }
}

/** 편 뒤의 투영 뾰족함 — estimateSkew 와 같은 축소 잉크 점을 편 행(y − (x − cx)·tanθ(y))에 모은 행 히스토그램 제곱합 */
function dewarpScore(rgba: Uint8Array, width: number, height: number, f: SkewField, step: number): number {
  const { xs, ys, sh } = inkPoints(rgba, width, height, step)
  const pad = Math.ceil(sh / 2), hist = new Float64Array(sh + 2 * pad + 2)
  for (let k = 0; k < xs.length; k++) {
    const x = xs[k] * step, y = ys[k] * step
    const r = Math.round((y - (x - f.cx) * Math.tan((fieldAngle(f, y) * Math.PI) / 180)) / step) + pad
    if (r >= 0 && r < hist.length) hist[r]++
  }
  let sum = 0
  for (let i = 0; i < hist.length; i++) sum += hist[i] * hist[i]
  return sum
}

/**
 * 필요하면 페이지를 바로 세운 RGBA 를 돌려준다 (같은 크기, 중심 회전, 바깥은 흰색). 글줄 기울기가 위아래로 다르면(원근) 회전 대신
 * 행마다 펴고 dewarp 에 기준점을 싣는다(angle 0). 보정하지 않으면 입력 그대로 + angle 0.
 */
/** 원근 쪽을 먼저 돌린 뒤 펴는 쪽 각 하한(°) */
const ROTATE_DEWARP_MIN_DEG = 1.2

/** 편 쪽 세로 괘선이 섰다고 보는 펴기 평균각 상한(°). 돌린 뒤 편 쪽은 남은 원근이 0 을 사이에 두고 갈려 평균이 작다 */
const STRAIGHT_MEAN_DEG = 1

/** 펴기 기울기 θ(y) 의 쪽 높이 평균(°) */
export function meanFieldAngle(f: SkewField, height: number): number {
  let sum = 0, n = 0
  for (let y = 0; y < height; y += 8) { sum += fieldAngle(f, y); n++ }
  return n ? sum / n : 0
}

/** 원근을 펴서 세로 괘선까지 선 쪽인가. 행만 밀어 편 쪽은 평균각만큼 세로 괘선이 기운 채 남는다 */
export function verticalsStraightened(f: SkewField | undefined, height: number): boolean {
  return !!f && Math.abs(meanFieldAngle(f, height)) < STRAIGHT_MEAN_DEG
}

export function deskewPage(rgba: Uint8Array, width: number, height: number): { rgba: Uint8Array; angle: number; dewarp?: SkewField } {
  const est = estimateSkew(rgba, width, height)
  const step = pageStep(width, height)
  // 펴기가 쪽 전체 한 각 회전보다 글줄을 뚜렷이 더 곧게 만들 때만 — 고르게 기운 쪽에 그림·도장 띠 하나가 엉뚱한 각을 내거나
  // 클린 렌더의 띠 각이 글꼴 획 탓에 흔들리면 기준점은 나와도 한 각 회전(또는 그대로)이 더 뾰족하다
  const direct = pickField(rgba, width, height, step)
  const rotates = Math.abs(est.angle) >= MIN_APPLY_DEG && est.gain >= (est.lines < MIN_LINES ? MIN_GAIN_FEW : MIN_GAIN)
  // 원근에 회전이 겹친 쪽(휴대폰 사진)은 행마다 세로로 미는 펴기만으로는 세로 괘선 기울기가 남는다. 먼저 쪽 각만큼 돌리고 남은 원근을 편다
  // (좌표는 펴기를 먼저, 회전을 나중에 되돌린다)
  // 쪽 각이 작으면(ROTATE_DEWARP_MIN_DEG 미만) 행 밀기만으로 회전이 거의 보정되고, 먼저 돌리면 오히려 남은 원근 기준점이 흔들렸다(시험 계획 원근 판 CER .046 → .092)
  const rotated = rotates ? rotateRgba(rgba, width, height, est.angle) : null
  const after = rotated && Math.abs(est.angle) >= ROTATE_DEWARP_MIN_DEG ? pickField(rotated, width, height, step) : null
  const useDirect = direct && direct.score > est.score * DEWARP_WIN && (!after || direct.score >= after.score)
  if (useDirect) return { rgba: dewarpRows(rgba, width, height, direct.f), angle: 0, dewarp: direct.f }
  if (rotated && after && after.score > est.score * DEWARP_WIN) return { rgba: dewarpRows(rotated, width, height, after.f), angle: est.angle, dewarp: after.f }
  if (!rotated) return { rgba, angle: 0 }
  return { rgba: rotated, angle: est.angle }
}

/** 원근 펴기 고르기: 구간 직선과 한 직선 가운데 편 투영이 더 뾰족한 쪽(한 직선은 DEWARP_LINEAR_WIN 배 넘게 뾰족할 때만) */
function pickField(rgba: Uint8Array, width: number, height: number, step: number): { f: SkewField; score: number } | null {
  const piecewise = estimateSkewField(rgba, width, height)
  if (!piecewise) return null
  // 한 직선은 구간 직선보다 투영이 DEWARP_LINEAR_WIN 배 넘게 뾰족할 때만. 차이가 작으면 직선이 끝 줄을 넘치게 펴 표가 흐트러졌다
  // (토픽 계획 원근 판: 1.09 배인데 CER .046 → .116)
  const linear = linearSkewField(piecewise, height)
  const pwScore = dewarpScore(rgba, width, height, piecewise, step)
  const linScore = linear ? dewarpScore(rgba, width, height, linear, step) : 0
  return linear && linScore > pwScore * DEWARP_LINEAR_WIN ? { f: linear, score: linScore } : { f: piecewise, score: pwScore }
}

/**
 * 쪽을 4분의 1 바퀴 돌린 래스터 — 가로·세로가 바뀐다. 각은 인식 crop(lineCrop)과 같은 뜻(90 = 반시계, 270 = 시계)
 */
export function rotateQuarter(rgba: Uint8Array, width: number, height: number, rot: 90 | 180 | 270): { rgba: Uint8Array; width: number; height: number } {
  const out = new Uint8Array(rgba.length)
  if (rot === 180) {
    // 거꾸로: 픽셀 순서를 뒤집는다(가로·세로 그대로)
    for (let i = 0, j = rgba.length - 4; i < rgba.length; i += 4, j -= 4) { out[i] = rgba[j]; out[i + 1] = rgba[j + 1]; out[i + 2] = rgba[j + 2]; out[i + 3] = rgba[j + 3] }
    return { rgba: out, width, height }
  }
  // 새 래스터는 폭 height·높이 width. (u, v) 는 옛 래스터 (width-1-v, u)(90) 또는 (v, height-1-u)(270)
  for (let v = 0; v < width; v++) {
    for (let u = 0; u < height; u++) {
      const px = rot === 90 ? width - 1 - v : v, py = rot === 90 ? u : height - 1 - u
      const o = (v * height + u) * 4, i = (py * width + px) * 4
      out[o] = rgba[i]; out[o + 1] = rgba[i + 1]; out[o + 2] = rgba[i + 2]; out[o + 3] = rgba[i + 3]
    }
  }
  return { rgba: out, width: height, height: width }
}

/** 워터마크 보정이 없으면 원본과 인식 입력이 같은 버퍼다. 한 번만 돌리고 그 관계를 유지한다. */
export function rotateOcrPage(rgba: Uint8Array, input: Uint8Array, width: number, height: number, rot: 90 | 180 | 270) {
  const page = rotateQuarter(rgba, width, height, rot)
  return { ...page, input: input === rgba ? page.rgba : rotateQuarter(input, width, height, rot).rgba }
}

/**
 * 중심 기준 회전 (deg, 양수 = 화면상 반시계), 같은 캔버스 크기, bilinear, 바깥 흰색.
 * 출력 픽셀 (x,y) 는 입력의 역회전 위치에서 표본.
 */
export function rotateRgba(rgba: Uint8Array, width: number, height: number, deg: number): Uint8Array {
  const out = new Uint8Array(rgba.length)
  const t = (deg * Math.PI) / 180
  const c = Math.cos(t), s = Math.sin(t)
  const cx = (width - 1) / 2, cy = (height - 1) / 2
  for (let y = 0; y < height; y++) {
    const dy = y - cy
    for (let x = 0; x < width; x++) {
      const dx = x - cx
      // 화면 좌표(y 아래)에서 반시계 deg 회전의 역변환
      const sx = c * dx - s * dy + cx
      const sy = s * dx + c * dy + cy
      const o = (y * width + x) * 4
      const x0 = Math.floor(sx), y0 = Math.floor(sy)
      if (x0 < 0 || y0 < 0 || x0 >= width - 1 || y0 >= height - 1) {
        out[o] = 255; out[o + 1] = 255; out[o + 2] = 255; out[o + 3] = 255
        continue
      }
      const wx = sx - x0, wy = sy - y0
      const i00 = (y0 * width + x0) * 4, i01 = i00 + 4, i10 = i00 + width * 4, i11 = i10 + 4
      for (let ch = 0; ch < 4; ch++) {
        const top = rgba[i00 + ch] * (1 - wx) + rgba[i01 + ch] * wx
        const bot = rgba[i10 + ch] * (1 - wx) + rgba[i11 + ch] * wx
        out[o + ch] = Math.round(top * (1 - wy) + bot * wy)
      }
    }
  }
  return out
}

/**
 * 사진 기울기 — 영수증·서류를 손에 들고 찍은 사진은 5° 를 넘게 기울거나 옆으로 눕고, 어두운 책상·조명 얼룩 위에 있다.
 * 쪽 기울기(estimateSkew)는 ±5° 만 보고 전역 문턱(휘도 128)이라 어두운 배경을 통째로 잉크로 셌다(합성 영수증 사진: 5° 도 못 세움).
 *
 * 축소 회색조에서 주변 평균보다 뚜렷이 어두운 점만 잉크로 잡고(배경 밝기·조명에 따라 문턱이 바뀜), 글줄 방향을 −90°~90° 전부에서 찾는다.
 * 쪽 기울기가 이미 보는 범위(±5°, 90° 근처는 눕힌 쪽 판정)는 건드리지 않고, 그 밖의 각이거나 전역 문턱이 각을 못 세운 쪽만 돌린다.
 * 위아래(0°·180°)는 투영으로 못 가린다 — 인식기 신뢰도로 가린다(engine flipProbe).
 */
const WIDE_LONG = 640
/** 넓은 범위 각이 쪽 기울기 범위(±OLD_RANGE) 안 최고 점수보다 이 배수 넘게 뾰족해야 돌린다 */
const WIDE_GAIN = 1.05
/** 0° 대비 뾰족함 하한·글줄 수 하한 */
const WIDE_MIN_GAIN = 1.2
/** 글줄 띠가 8개 이상이면 뾰족함 하한을 낮춘다(옆으로 눕힌 영수증 사진 94°: 띠 19개·뾰족함 1.18) */
const WIDE_MIN_GAIN_MANY = 1.1
const WIDE_MIN_LINES = 4
/** 쪽 기울기 범위 — 이 안의 각은 전역 문턱이 못 세웠을 때만 */
const OLD_RANGE = MAX_SKEW_DEG
/** 눕힌 쪽(90°±이 안)은 눕힌 쪽 판정에 맡긴다 */
const QUARTER_TOL = 1.5

export interface WideSkew {
  /** 쪽 기울기 (°, estimateSkew 와 같은 뜻: 이만큼 rotateRgba 하면 글줄이 가로) */
  angle: number
  /** 0° 대비 뾰족함 */
  gain: number
  /** ±OLD_RANGE 안 최고 점수 대비 뾰족함 */
  gainNear: number
  lines: number
}

/** 축소 회색조의 국소 문턱 잉크 점 (적분 영상 평균, 창 반지름 긴 변의 1/50) */
function adaptiveInk(rgba: Uint8Array, width: number, height: number): { xs: Int32Array; ys: Int32Array; n: number; step: number } {
  const step = Math.max(1, Math.ceil(Math.max(width, height) / WIDE_LONG))
  const sw = Math.floor(width / step), sh = Math.floor(height / step)
  const g = new Float32Array(sw * sh)
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let sum = 0, cnt = 0
    for (let dy = 0; dy < step; dy++) for (let dx = 0; dx < step; dx++) {
      const i = ((y * step + dy) * width + x * step + dx) * 4
      sum += rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114; cnt++
    }
    g[y * sw + x] = sum / cnt
  }
  const W1 = sw + 1, I = new Float64Array(W1 * (sh + 1))
  for (let y = 0; y < sh; y++) { let row = 0; for (let x = 0; x < sw; x++) { row += g[y * sw + x]; I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row } }
  const r = Math.max(3, Math.round(Math.max(sw, sh) / 50))
  const mask = new Uint8Array(sw * sh)
  for (let y = 0; y < sh; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(sh, y + r + 1)
    for (let x = 0; x < sw; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(sw, x + r + 1)
      const mean = (I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0]) / ((y1 - y0) * (x1 - x0))
      const v = g[y * sw + x]
      if (v < mean - 14 && v < mean * 0.8) mask[y * sw + x] = 1
    }
  }
  // 긴 덩어리(종이 테두리와 어두운 배경의 경계, 긴 괘선, 배경 무늬)는 뺀다 — 글자는 작은 덩어리다. 영수증 사진에서 종이 세로 테두리가
  // 글줄보다 뾰족해 글줄과 직각인 각(86°)을 골랐다
  const maxDim = Math.max(sw, sh) / 4
  const xs = new Int32Array(sw * sh), ys = new Int32Array(sw * sh), stack = new Int32Array(sw * sh), comp = new Int32Array(sw * sh)
  let n = 0
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue
    let top = 0, len = 0, minX = sw, maxX = 0, minY = sh, maxY = 0
    stack[top++] = start; mask[start] = 2
    while (top) {
      const i = stack[--top], x = i % sw, y = (i - x) / sw
      comp[len++] = i
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y
      if (x > 0 && mask[i - 1] === 1) { mask[i - 1] = 2; stack[top++] = i - 1 }
      if (x < sw - 1 && mask[i + 1] === 1) { mask[i + 1] = 2; stack[top++] = i + 1 }
      if (y > 0 && mask[i - sw] === 1) { mask[i - sw] = 2; stack[top++] = i - sw }
      if (y < sh - 1 && mask[i + sw] === 1) { mask[i + sw] = 2; stack[top++] = i + sw }
    }
    if (maxX - minX > maxDim || maxY - minY > maxDim) continue
    for (let k = 0; k < len; k++) { const i = comp[k], x = i % sw; xs[n] = x; ys[n] = (i - x) / sw; n++ }
  }
  return { xs, ys, n, step }
}

export function estimateWideSkew(rgba: Uint8Array, width: number, height: number): WideSkew {
  const { xs, ys, n } = adaptiveInk(rgba, width, height)
  if (n < 300) return { angle: 0, gain: 1, gainNear: 1, lines: 0 }
  let mx = 0, my = 0
  for (let k = 0; k < n; k++) { mx = Math.max(mx, xs[k]); my = Math.max(my, ys[k]) }
  const diag = Math.ceil(Math.hypot(mx, my)) + 1
  const hist = new Float64Array(2 * diag + 2)
  const score = (deg: number): number => {
    const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t)
    hist.fill(0)
    for (let k = 0; k < n; k++) hist[Math.round(ys[k] * c + xs[k] * s) + diag]++
    let sum = 0
    for (let i = 0; i < hist.length; i++) sum += hist[i] * hist[i]
    return sum
  }
  const s0 = score(0)
  let best = 0, bestS = s0, near = s0
  for (let d = -90; d < 90; d += 1) {
    const v = score(d)
    if (v > bestS) { bestS = v; best = d }
    if (Math.abs(d) <= OLD_RANGE && v > near) near = v
  }
  const refine = (from: number, fromS: number): [number, number] => {
    let b = from, bs = fromS
    for (const [span, inc] of [[1, 0.1], [0.1, 0.02]] as const) {
      const c0 = b
      for (let d = c0 - span; d <= c0 + span + 1e-9; d += inc) {
        const v = score(d)
        if (v > bs) { bs = v; b = d }
      }
    }
    return [b, bs]
  }
  const lineCount = (deg: number): number => {
    score(deg)
    let max = 0
    for (let i = 0; i < hist.length; i++) if (hist[i] > max) max = hist[i]
    let cnt = 0, on = false
    for (let i = 0; i < hist.length; i++) { const ink = hist[i] > max * LINE_BIN_FRAC; if (ink && !on) cnt++; on = ink }
    return cnt
  }
  ;[best, bestS] = refine(best, bestS)
  let lines = lineCount(best)
  // 글줄과 직각인 방향(오른쪽 맞춘 금액 열·왼쪽 맞춘 줄머리)이 더 뾰족할 때가 있다 — 줄 띠가 몇 개뿐이면 직각 쪽(±10°)에서
  // 띠가 훨씬 많은 각을 찾는다(영수증 사진 15°: 열 방향 −74° 띠 3개, 글줄 방향 16° 띠 19개)
  let perp = best + 90 > 90 ? best - 90 : best + 90, perpS = 0
  for (let d = perp - 10; d <= perp + 10 + 1e-9; d += 1) { const v = score(d); if (v > perpS) { perpS = v; perp = d } }
  ;[perp, perpS] = refine(perp, perpS)
  const perpLines = lineCount(perp)
  // 직각 쪽으로 바꾼 각은 띠 수로 이미 글줄임을 확인했다 — 범위 안 점수(열 방향일 수 있다)와 견주지 않는다
  let switched = false
  if (perpLines >= Math.max(2 * lines, lines + 5) && perpS >= bestS * 0.4) { best = perp; bestS = perpS; lines = perpLines; switched = true }
  // 투영 회전 θ 에서 줄이 가로 → 쪽은 −θ 만큼 기움. −90 과 90 은 같은 방향
  let angle = -best
  if (angle > 90) angle -= 180
  if (angle <= -90) angle += 180
  return { angle: +angle.toFixed(2), gain: s0 > 0 ? bestS / s0 : 1, gainNear: switched ? Infinity : near > 0 ? bestS / near : 1, lines }
}

/** 중심 회전 + 캔버스 넓히기 (deg 는 rotateRgba 와 같은 뜻). 귀퉁이가 잘리지 않게 돌린 상자를 다 담고, 바깥은 흰색 */
export function rotateRgbaExpand(rgba: Uint8Array, width: number, height: number, deg: number): { rgba: Uint8Array; width: number; height: number } {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t)
  const W2 = Math.ceil(Math.abs(width * c) + Math.abs(height * s)), H2 = Math.ceil(Math.abs(width * s) + Math.abs(height * c))
  const out = new Uint8Array(W2 * H2 * 4)
  const cx = (width - 1) / 2, cy = (height - 1) / 2, ox = (W2 - 1) / 2, oy = (H2 - 1) / 2
  for (let y = 0; y < H2; y++) {
    const dy = y - oy
    for (let x = 0; x < W2; x++) {
      const dx = x - ox
      const sx = c * dx - s * dy + cx, sy = s * dx + c * dy + cy
      const o = (y * W2 + x) * 4
      const x0 = Math.floor(sx), y0 = Math.floor(sy)
      if (x0 < 0 || y0 < 0 || x0 >= width - 1 || y0 >= height - 1) { out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 255; continue }
      const wx = sx - x0, wy = sy - y0
      const i00 = (y0 * width + x0) * 4, i01 = i00 + 4, i10 = i00 + width * 4, i11 = i10 + 4
      for (let ch = 0; ch < 4; ch++) {
        const top = rgba[i00 + ch] * (1 - wx) + rgba[i01 + ch] * wx
        const bot = rgba[i10 + ch] * (1 - wx) + rgba[i11 + ch] * wx
        out[o + ch] = Math.round(top * (1 - wy) + bot * wy)
      }
    }
  }
  return { rgba: out, width: W2, height: H2 }
}

/** 테두리 띠(긴 변의 3%) 평균 휘도 — 종이가 화면을 다 채운 스캔은 밝고, 책상 위에서 찍은 사진은 어둡다 */
function borderLuma(rgba: Uint8Array, width: number, height: number): number {
  const b = Math.max(2, Math.round(Math.max(width, height) * 0.03)), step = Math.max(1, Math.floor(Math.max(width, height) / 400))
  let sum = 0, cnt = 0
  for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
    if (x >= b && x < width - b && y >= b && y < height - b) continue
    const i = (y * width + x) * 4
    sum += rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114; cnt++
  }
  return cnt ? sum / cnt : 255
}
/** 테두리가 이보다 어두우면 배경 위에서 찍은 사진으로 본다 */
const PHOTO_BORDER_LUMA = 150

/** 글자 잉크 외곽(양끝 0.2% 를 버린 분위) + 여백. 화면의 이 비율 넘게 차면 자르지 않는다 */
const CROP_MAX_AREA = 0.7
/** 글자 잉크 외곽(양끝 0.2% 를 버린 분위) + 여백 — 잉크는 돌리기 전 원본에서 잡아 돌린 캔버스 좌표로 옮긴다(돌린 캔버스의 흰 귀퉁이와
 *  배경 경계가 잉크로 잡혀 외곽이 캔버스 끝까지 늘었다). 화면의 CROP_MAX_AREA 넘게 차면 자르지 않는다 */
function inkCrop(rgba: Uint8Array, width: number, height: number, deg: number, outW: number, outH: number): { x: number; y: number; w: number; h: number } | null {
  const { xs, ys, n, step } = adaptiveInk(rgba, width, height)
  if (n < 300) return null
  const t = (deg * Math.PI) / 180, c = Math.cos(t), sn = Math.sin(t)
  const cx = (width - 1) / 2, cy = (height - 1) / 2, ox = (outW - 1) / 2, oy = (outH - 1) / 2
  const px = new Float64Array(n), py = new Float64Array(n)
  for (let k = 0; k < n; k++) {
    const sx = (xs[k] + 0.5) * step - cx, sy = (ys[k] + 0.5) * step - cy
    px[k] = c * sx + sn * sy + ox; py[k] = -sn * sx + c * sy + oy
  }
  const q = (a: Float64Array) => { const v = Array.from(a).sort((p, r) => p - r); return [v[Math.floor(n * 0.002)], v[Math.min(n - 1, Math.ceil(n * 0.998))]] }
  const [x0, x1] = q(px), [y0, y1] = q(py)
  const mx = Math.max(16, (x1 - x0) * 0.06), my = Math.max(16, (y1 - y0) * 0.04)
  const X0 = Math.max(0, Math.floor(x0 - mx - step)), Y0 = Math.max(0, Math.floor(y0 - my - step))
  const X1 = Math.min(outW, Math.ceil(x1 + mx + step)), Y1 = Math.min(outH, Math.ceil(y1 + my + step))
  if (X1 <= X0 || Y1 <= Y0 || (X1 - X0) * (Y1 - Y0) > outW * outH * CROP_MAX_AREA) return null
  return { x: X0, y: Y0, w: X1 - X0, h: Y1 - Y0 }
}

function cropRgba(rgba: Uint8Array, width: number, c: { x: number; y: number; w: number; h: number }): Uint8Array {
  const out = new Uint8Array(c.w * c.h * 4)
  for (let y = 0; y < c.h; y++) out.set(rgba.subarray(((c.y + y) * width + c.x) * 4, ((c.y + y) * width + c.x + c.w) * 4), y * c.w * 4)
  return out
}

/**
 * 사진 바로 세우기 — 돌리거나 잘라야 하면 새 래스터, 아니면 null. 좌표는 새 래스터 기준(눕힌 쪽 세우기와 같다).
 * 돌리는 경우: (가) 글줄 각이 쪽 기울기 범위(±5°) 밖이고 90° 근처(눕힌 쪽)가 아님, (나) 범위 안이지만 전역 문턱 추정이 각을 못 세움(어두운 배경).
 * 돌렸거나 배경 위에서 찍은 사진이면 글자 영역만 잘라 낸다 — 넓힌 캔버스에서 영수증이 작게 남아 검출이 글자를 놓쳤다(30° 사진: 품명 열 통째로)
 */
export function straightenPhoto(rgba: Uint8Array, width: number, height: number): { rgba: Uint8Array; width: number; height: number; angle: number } | null {
  const w = estimateWideSkew(rgba, width, height)
  let turn = w.gain >= (w.lines >= 8 ? WIDE_MIN_GAIN_MANY : WIDE_MIN_GAIN) && w.lines >= WIDE_MIN_LINES && Math.abs(w.angle) >= 1
  const a = Math.abs(w.angle)
  if (turn && Math.abs(a - 90) <= QUARTER_TOL) turn = false
  // 범위 밖으로 한참 먼 각은 범위 안 최고 각보다 뚜렷이 뾰족해야 — 범위 가장자리(5° 안팎)는 범위 안 점수가 거의 같다
  if (turn && a > OLD_RANGE + 1 && w.gainNear < WIDE_GAIN) turn = false
  const onDesk = borderLuma(rgba, width, height) < PHOTO_BORDER_LUMA
  // 범위 안 각은 배경 위 사진에서만 — 흰 바탕 스캔은 쪽 기울기가 맡는다(수능 국어 2단 쪽을 1.06° 로 돌렸다)
  if (turn && a <= OLD_RANGE && !onDesk) turn = false
  if (turn) {
    const old = estimateSkew(rgba, width, height)
    // 흰 바탕 스캔에서 쪽 기울기가 범위 안(가장자리 제외)에서 뚜렷한 글줄 각을 찾았고 넓은 범위 각이 그와 거의 직각이면 넓은 범위 각은
    // 열 방향이다 — 표가 많은 쪽은 열 방향(−87°)이 글줄 방향(3°)보다 띠가 많아 쪽을 옆으로 눕혔다(강건성 벤치 skew+3: 강원 정보화 계획
    // CER .02 → .95). 직각이 아니면 넓은 범위 각을 믿는다 — 8° 기운 영수증은 쪽 기울기가 범위 안 4.1~4.6° 에서 뾰족함 1.14~1.19 로 틀렸다
    const oldSure = old.gain >= (old.lines < MIN_LINES ? MIN_GAIN_FEW : MIN_GAIN) && Math.abs(old.angle) < OLD_RANGE - 0.3
    const diff = Math.abs(((w.angle - old.angle) % 180 + 180) % 180)
    const perpendicular = Math.abs(diff - 90) < 15
    if (!onDesk && oldSure && perpendicular) turn = false
    if (onDesk && a <= OLD_RANGE && Math.abs(old.angle - w.angle) < 0.5 && oldSure) turn = false
  }
  if (!turn && !onDesk) return null
  const cur = turn ? rotateRgbaExpand(rgba, width, height, w.angle) : { rgba, width, height }
  const c = inkCrop(rgba, width, height, turn ? w.angle : 0, cur.width, cur.height)
  if (!c) return turn ? { ...cur, angle: w.angle } : null
  return { rgba: cropRgba(cur.rgba, cur.width, c), width: c.w, height: c.h, angle: turn ? w.angle : 0 }
}
