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
import type { Box } from "./crop.js"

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
/** 축소 잉크 점이 이보다 적으면 재지 않는다 */
const MIN_INK = 200
/** 굵게 훑는 간격 */
const COARSE_DEG = 0.2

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
export function fieldAngle({ knots }: SkewField, y: number): number {
  const i = knots.findIndex(k => y <= k[0])
  if (i < 1) return knots.at(i)![1]
  const [y0, a0] = knots[i - 1], [y1, a1] = knots[i], t = (y - y0) / (y1 - y0)
  return a0 * (1 - t) + a1 * t
}

const radians = (deg: number) => (deg * Math.PI) / 180
const cosSin = (deg: number) => [Math.cos(radians(deg)), Math.sin(radians(deg))]
const slope = (f: SkewField, y: number) => Math.tan(radians(fieldAngle(f, y)))

const spread = (degs: number[]) => Math.max(...degs) - Math.min(...degs)

/** 띠별 기울기 — 뚜렷한 띠가 둘 이상이고 그 각 차이가 DEWARP_SPREAD_DEG 이상이며 위→아래로 한쪽으로만 변할 때만 기준점을 낸다.
 *  띠도 쪽 전체와 같은 축소 간격으로 읽는다 — 띠마다 긴 변을 맞추면 띠가 덜 줄어 쪽 전체 추정의 4배 가까이 셌다 */
export function estimateSkewField(rgba: Uint8Array, width: number, height: number, read = inkReader(rgba, width, height)): SkewField | null {
  const bh = Math.floor(height / (DEWARP_BANDS / 2 + 0.5))
  if (bh < 50) return null
  const tops = Array.from({ length: DEWARP_BANDS }, (_, k) => Math.floor((k * (height - bh)) / (DEWARP_BANDS - 1)))
  const bands = tops.map(top => coarseSkew(read(top, bh))), knots: SkewField["knots"] = []
  // 다듬기는 각을 COARSE_DEG 넘게 옮기지 않는다 — 굵은 각이 한 칸 안에 모이면 다듬어도 DEWARP_SPREAD_DEG 만큼 벌어지지 못한다
  if (spread(bands.map(b => b.peak.deg)) < COARSE_DEG * 1.5) return null
  bands.forEach((b, k) => {
    const e = fineSkew(b)
    if (e.gain >= DEWARP_MIN_GAIN && e.lines >= DEWARP_MIN_LINES) knots.push([tops[k] + bh / 2, e.angle])
  })
  const as = knots.map(k => k[1]), steps = as.slice(1).map((a, i) => a - as[i])
  const zigzag = steps.some(d => d > DEWARP_MONO_TOL_DEG) && steps.some(d => d < -DEWARP_MONO_TOL_DEG)
  return spread(as) < DEWARP_SPREAD_DEG || zigzag ? null : { cx: (width - 1) / 2, knots }
}

/**
 * 기준점에 맞춘 한 직선 θ(y) 를 쪽 위아래 끝까지 쓴 펴기(기준점이 직선에서 DEWARP_LINEAR_TOL_DEG 안일 때). 사다리꼴 원근은 높이에 따라
 * 기울기가 고르게 변하는데 띠 기준점은 띠 가운데라, 바깥을 끝 띠 각으로 두면 쪽 위아래 끝 줄이 덜 펴졌다(오른쪽 변 8% 줄인 예산서 표:
 * 실제 위끝 3.2° 를 2.1° 로, 괘선이 기울어 머리 행이 표 밖으로 빠짐). 구간 직선과 견줘 편 투영이 더 뾰족한 쪽을 고른다(pickField)
 */
export function linearSkewField({ cx, knots }: SkewField, height: number): SkewField | null {
  const as = knots.map(k => k[1]), sum = (f: (y: number, a: number) => number) => knots.reduce((s, [y, a]) => s + f(y, a), 0)
  const my = sum(y => y) / as.length, ma = sum((_, a) => a) / as.length
  const b = sum((y, a) => (y - my) * (a - ma)) / sum(y => (y - my) ** 2), at = (y: number) => ma + b * (y - my)
  if (as.length < 3 || knots.some(([y, a]) => Math.abs(a - at(y)) > DEWARP_LINEAR_TOL_DEG)) return null
  // 기준점 각이 0 을 사이에 두고 위아래로 갈릴 때만(쪽 가운데가 바로 선 사다리꼴). 한쪽 각만 있는 쪽(원근에 회전이 겹침)은 직선이
  // 끝 줄을 넘치게 펴 표가 흐트러졌다(괴산 예산서·코바코 보도자료 원근+2° 판)
  if (Math.min(...as) >= 0 || Math.max(...as) <= 0) return null
  return { cx, knots: [[0, at(0)], [height - 1, at(height - 1)]] }
}

/** 화소 하나를 정수 하나로 읽고 쓴다(아래 바이트부터 R·G·B·A — onnxruntime 이 도는 기기는 모두 리틀엔디언). 4바이트 자리에 맞지 않는 조각은 베낀다 */
function pixels(rgba: Uint8Array): Int32Array {
  const a = rgba.byteOffset % 4 ? new Uint8Array(rgba) : rgba
  return new Int32Array(a.buffer, a.byteOffset, a.length >> 2)
}

/** 0.5 바로 아래 수. v ≥ 0 이면 floor(v + BELOW_HALF) 가 Math.round(v) 와 늘 같고 더 빠르다 */
const BELOW_HALF = 0.5 - 2 ** -54

/** 이웃한 네 화소(i, 오른쪽 right, 아래 down)를 채널마다 섞는다. 넷이 같으면 섞어도 같은 값이라 부르는 쪽이 화소째 옮긴다 */
function blend(out: Uint8Array, o: number, rgba: Uint8Array, i: number, right: number, down: number, wx: number, wy: number): void {
  const ux = 1 - wx, uy = 1 - wy
  for (const end = i + 4; i < end; i++, o++) {
    const top = rgba[i] * ux + rgba[i + right] * wx, bot = rgba[i + down] * ux + rgba[i + down + right] * wx
    out[o] = top * uy + bot * wy + BELOW_HALF
  }
}

/** 행마다 세로 밀기 — 펴진 (x, y) 는 입력 (x, y + (x − cx)·tanθ(y)) 에서 bilinear(세로), 바깥은 흰색 */
export function dewarpRows(rgba: Uint8Array, width: number, height: number, f: SkewField): Uint8Array {
  const out = new Uint8Array(rgba.length).fill(255), from = pixels(rgba), to = pixels(out)
  for (let y = 0, o = 0; y < height; y++) {
    const t = slope(f, y)
    for (let x = 0; x < width; x++, o++) {
      const sy = y + (x - f.cx) * t
      if (!(sy >= 0 && sy < height - 1)) continue
      const y0 = sy | 0, i = y0 * width + x
      if (from[i] === from[i + width]) to[o] = from[i]
      else blend(out, o * 4, rgba, i * 4, 0, width * 4, 0, sy - y0)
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

/** 축소 잉크 점 n개 — 위에서 y번째 행은 원본 행 r = top + y·step 이고, 그 열은 xs[r·sw] 부터 len[r]개 */
interface Ink { xs: Uint16Array; len: Int32Array; top: number; step: number; sw: number; sh: number; n: number }
type InkReader = (top: number, height: number) => Ink
type Raster = { rgba: Uint8Array; width: number; height: number }

const pageStep = (width: number, height: number) => Math.max(1, Math.ceil(Math.max(width, height) / TARGET_LONG))

/** step 간격으로 줄인 잉크 점(휘도 128 미만)을 top 행부터 height 만큼 읽는다. 쪽 전체와 겹치는 띠가 같은 행을 다시 읽지 않게 기억한다 */
function inkReader(rgba: Uint8Array, width: number, height: number, step = pageStep(width, height)): InkReader {
  const sw = Math.floor(width / step), xs = new Uint16Array(sw * height), len = new Int32Array(height).fill(-1), px = pixels(rgba)
  return (top, h) => {
    const ink = { xs, len, top, step, sw, sh: Math.floor(h / step), n: 0 }
    for (let y = 0, r = top; y < ink.sh; y++, r += step) {
      if (len[r] < 0) {
        let k = r * sw
        for (let x = 0, i = r * width; x < sw;) {
          // 넷 다 녹색이 224 이상이면(150 을 곱해 휘도 128 을 넘는다) 한 번에 건너뛴다
          const pale = (px[i] & px[i + step] & px[i + 2 * step] & px[i + 3 * step] & 0xe000) === 0xe000
          for (const end = Math.min(x + 4, sw); x < end; x++, i += step) {
            const v = px[i]
            if (!pale && (v & 255) * 77 + ((v >> 8) & 255) * 150 + ((v >> 16) & 255) * 29 < 128 << 8) xs[k++] = x
          }
        }
        len[r] = k - r * sw
      }
      ink.n += len[r]
    }
    return ink
  }
}

/** 투영 봉우리 — 각(투영 회전, 쪽 기울기의 반대 부호)·행 히스토그램 제곱합·글줄 띠 수 */
interface Peak { deg: number; score: number; lines: number }

/** 각 넷의 행 히스토그램. 음수 행은 뒤쪽 끝에 놓는다. 가로·세로 합이 6만을 넘지 않으면 겹치지 않는다(줄이면 늘 한 변이 TARGET_LONG 안) */
const BINS = 1 << 16, LAST_BIN = BINS - 1
const HISTS = Array.from({ length: 4 }, () => new Int32Array(BINS))
const [H0, H1, H2, H3] = HISTS

/**
 * 점마다 행 round(y·cosθ + x·sinθ) 를 세고 행의 범위를 낸다. 점을 읽는 값이 세는 값만큼 들어 각 넷을 한 번에 센다.
 * 반올림은 floor(v + h) 로 한다(2할 빠르다). 0° ≤ θ ≤ 90° 이면 v ≥ 0 이라 BELOW_HALF 가 정확하다(30° 의 점 (1, 0) 은 v 가 딱 BELOW_HALF 라
 * 0.5 를 더하면 틀린다). 그 밖의 각에서 0.5 는 v 가 딱 BELOW_HALF 일 때만 틀리는데, 훑기가 닿는 각 3,600만 개를 세어 그런 점이 없었다
 */
function project({ xs, len, top, step, sw, sh }: Ink, degs: number[]): [lo: number, hi: number] {
  const rad = degs.map(radians), cos = rad.map(Math.cos), sin = rad.map(Math.sin)
  const [c0, c1, c2, c3] = cos, [s0, s1, s2, s3] = sin, [h0, h1, h2, h3] = sin.map((s, k) => (s < 0 || cos[k] < 0 ? 0.5 : BELOW_HALF))
  for (let y = 0, r = top; y < sh; y++, r += step) {
    const y0 = y * c0, y1 = y * c1, y2 = y * c2, y3 = y * c3
    for (let k = r * sw, end = k + len[r]; k < end; k++) {
      const x = xs[k]
      H0[Math.floor(y0 + x * s0 + h0) & LAST_BIN]++
      H1[Math.floor(y1 + x * s1 + h1) & LAST_BIN]++
      H2[Math.floor(y2 + x * s2 + h2) & LAST_BIN]++
      H3[Math.floor(y3 + x * s3 + h3) & LAST_BIN]++
    }
  }
  return [Math.floor(sh * Math.min(0, ...cos) + sw * Math.min(0, ...sin)) - 1, Math.ceil(sh * Math.max(0, ...cos) + sw * Math.max(0, ...sin)) + 1]
}

/** 히스토그램의 lo(음수)…hi 행을 읽고 비운다. best 보다 뾰족하면 띠까지 세어 새 봉우리로 낸다 */
function sharper(best: Peak, deg: number, hist: Int32Array, lo: number, hi: number): Peak {
  let score = 0, max = 0, lines = 0
  for (let i = lo; i <= hi; i++) { const v = hist[i & LAST_BIN]; score += v * v }
  if (score > best.score) {
    for (let i = lo; i <= hi; i++) max = Math.max(max, hist[i & LAST_BIN])
    const ink = (i: number) => hist[i & LAST_BIN] > max * LINE_BIN_FRAC
    for (let i = lo; i <= hi; i++) if (ink(i) && !ink(i - 1)) lines++
    best = { deg, score, lines }
  }
  hist.fill(0, 0, hi + 1).fill(0, lo)
  return best
}

const FLAT: Peak = { deg: 0, score: 0, lines: 0 }

/** 0° 봉우리 — 행이 그대로 히스토그램이다 */
function level(ink: Ink): Peak {
  for (let y = 0; y < ink.sh; y++) H0[y] = ink.len[ink.top + y * ink.step]
  return sharper(FLAT, 0, H0, -1, ink.sh)
}

/** best 각 ±span 을 inc 씩 훑어 더 뾰족한 각을 찾는다. 점수가 같으면 먼저 잰 각. slide 면 처음보다 큰 각을 찾을 때마다 거기서 span 까지 더 훑는다 */
function climb(ink: Ink, best: Peak, span: number, inc: number, slide = false): Peak {
  const start = best.deg, inside = (d: number) => d <= (slide ? Math.max(start, best.deg) : start) + span + 1e-9
  for (let next = start - span; inside(next);) {
    const degs = HISTS.map(() => { const d = next; next += inc; return d }), [lo, hi] = project(ink, degs)
    degs.forEach((d, k) => {
      const found = sharper(best, d, HISTS[k], lo, hi)
      if (inside(d)) best = found
    })
  }
  return best
}

/** 굵은 봉우리 — 0° 와 ±MAX_SKEW_DEG 를 COARSE_DEG 씩. 잉크가 적으면 행을 비워 점수 0 으로 둔다 */
function coarseSkew(page: Ink) {
  const ink = page.n < MIN_INK ? { ...page, sh: 0 } : page, flat = level(ink)
  return { ink, flat, peak: climb(ink, flat, MAX_SKEW_DEG, COARSE_DEG) }
}

/** 굵은 봉우리 ±COARSE_DEG 를 0.02° 간격으로 다듬는다. 투영 회전각 θ 에서 줄이 수평 → 페이지는 −θ 만큼 기운 것 */
function fineSkew({ ink, flat, peak }: ReturnType<typeof coarseSkew>): SkewEstimate {
  const { deg, score, lines } = climb(ink, peak, COARSE_DEG, 0.02)
  return { angle: +(-deg).toFixed(2), gain: flat.score > 0 ? score / flat.score : 1, lines, score }
}

/** 기울기 추정 (적용 여부와 무관한 원값). step 은 축소 간격 — 주지 않으면 긴 변이 ~TARGET_LONG 이 되게 */
export function estimateSkew(rgba: Uint8Array, width: number, height: number, step?: number): SkewEstimate {
  return fineSkew(coarseSkew(inkReader(rgba, width, height, step)(0, height)))
}

/** 0° 보다 뚜렷이 뾰족한 각인가 */
const sure = (e: SkewEstimate) => e.gain >= (e.lines < MIN_LINES ? MIN_GAIN_FEW : MIN_GAIN)

/** 편 뒤의 투영 뾰족함 — 축소 잉크 점을 편 행(y − (x − cx)·tanθ(y))에 모은 행 히스토그램 제곱합. 쪽 높이의 절반 넘게 밀려난 점은 버린다 */
function dewarpScore({ xs, len, step, sw, sh }: Ink, f: SkewField): number {
  const pad = Math.ceil(sh / 2), size = sh + 2 * pad + 2
  for (let y = 0; y < sh * step; y += step) {
    const t = slope(f, y)
    for (let k = y * sw, end = k + len[y]; k < end; k++) {
      const at = Math.round((y - (xs[k] * step - f.cx) * t) / step) + pad
      if (at >= 0 && at < size) H0[at]++
    }
  }
  return sharper(FLAT, 0, H0, -1, size).score
}

/** 원근 펴기 고르기: 구간 직선과 한 직선 가운데 편 투영이 더 뾰족한 쪽. 한 직선은 DEWARP_LINEAR_WIN 배 넘게 뾰족할 때만 — 차이가 작으면
 *  직선이 끝 줄을 넘치게 펴 표가 흐트러졌다(토픽 계획 원근 판: 1.09 배인데 CER .046 → .116) */
function pickField(rgba: Uint8Array, width: number, height: number, read = inkReader(rgba, width, height)): { f: SkewField; score: number } | null {
  const f = estimateSkewField(rgba, width, height, read)
  if (!f) return null
  const scored = (g: SkewField) => ({ f: g, score: dewarpScore(read(0, height), g) })
  const linear = linearSkewField(f, height), piecewise = scored(f), straight = linear && scored(linear)
  return straight && straight.score > piecewise.score * DEWARP_LINEAR_WIN ? straight : piecewise
}

/** 원근 쪽을 먼저 돌린 뒤 펴는 쪽 각 하한(°) */
const ROTATE_DEWARP_MIN_DEG = 1.2

/** 편 쪽 세로 괘선이 섰다고 보는 펴기 평균각 상한(°). 돌린 뒤 편 쪽은 남은 원근이 0 을 사이에 두고 갈려 평균이 작다 */
const STRAIGHT_MEAN_DEG = 1

/** 원근을 펴서 세로 괘선까지 선 쪽인가. 행만 밀어 편 쪽은 θ(y) 의 쪽 높이 평균만큼 세로 괘선이 기운 채 남는다 */
export function verticalsStraightened(f: SkewField | undefined, height: number): boolean {
  let sum = 0, n = 0
  if (f) for (let y = 0; y < height; y += 8, n++) sum += fieldAngle(f, y)
  return !!f && Math.abs(sum / Math.max(1, n)) < STRAIGHT_MEAN_DEG
}

/**
 * 필요하면 페이지를 바로 세운 RGBA 를 돌려준다 (같은 크기, 중심 회전, 바깥은 흰색). 글줄 기울기가 위아래로 다르면(원근) 회전 대신
 * 행마다 펴고 dewarp 에 기준점을 싣는다(angle 0). 보정하지 않으면 입력 그대로 + angle 0.
 */
export function deskewPage(rgba: Uint8Array, width: number, height: number): { rgba: Uint8Array; angle: number; dewarp?: SkewField } {
  const read = inkReader(rgba, width, height)
  const coarse = coarseSkew(read(0, height)), direct = pickField(rgba, width, height, read), as = { rgba, angle: 0 }
  // 굵은 봉우리가 0° 면 다듬어도 COARSE_DEG 를 넘지 못해 돌리지 않는다
  if (!direct && !coarse.peak.deg) return as
  const est = fineSkew(coarse)
  const rotated = Math.abs(est.angle) >= MIN_APPLY_DEG && sure(est) ? { rgba: rotateRgba(rgba, width, height, est.angle), angle: est.angle } : null
  // 원근에 회전이 겹친 쪽(휴대폰 사진)은 행마다 세로로 미는 펴기만으로는 세로 괘선 기울기가 남는다. 먼저 쪽 각만큼 돌리고 남은 원근을 편다
  // (좌표는 펴기를 먼저, 회전을 나중에 되돌린다)
  // 쪽 각이 작으면(ROTATE_DEWARP_MIN_DEG 미만) 행 밀기만으로 회전이 거의 보정되고, 먼저 돌리면 오히려 남은 원근 기준점이 흔들렸다(시험 계획 원근 판 CER .046 → .092)
  const after = rotated && Math.abs(est.angle) >= ROTATE_DEWARP_MIN_DEG ? pickField(rotated.rgba, width, height) : null
  const best = direct && !(after && after.score > direct.score) ? direct : after
  // 펴기가 쪽 전체 한 각 회전보다 글줄을 뚜렷이 더 곧게 만들 때만 — 고르게 기운 쪽에 그림·도장 띠 하나가 엉뚱한 각을 내거나
  // 클린 렌더의 띠 각이 글꼴 획 탓에 흔들리면 기준점은 나와도 한 각 회전(또는 그대로)이 더 뾰족하다
  if (!best || !(best.score > est.score * DEWARP_WIN)) return rotated ?? as
  const from = best === direct ? as : rotated!
  return { ...from, rgba: dewarpRows(from.rgba, width, height, best.f), dewarp: best.f }
}

/** deskewPage 가 한 쪽에 한 보정을 같은 크기의 다른 래스터(도장·워터마크를 뺀 입력, 원본)에 똑같이 한다 */
export function deskewLike({ angle, dewarp }: { angle: number; dewarp?: SkewField }, rgba: Uint8Array, width: number, height: number): Uint8Array {
  const turned = angle ? rotateRgba(rgba, width, height, angle) : rgba
  return dewarp ? dewarpRows(turned, width, height, dewarp) : turned
}

/**
 * 쪽을 4분의 1 바퀴 돌린 래스터 — 가로·세로가 바뀐다(180 은 그대로). 각은 인식 crop(lineCrop)과 같은 뜻(90 = 반시계, 270 = 시계)
 */
export function rotateQuarter(rgba: Uint8Array, width: number, height: number, rot: 90 | 180 | 270): Raster {
  const out = new Uint8Array(rgba.length), from = pixels(rgba), to = pixels(out)
  // 옛 화소 (x, y) 가 갈 자리는 start + x·dx + y·dy. 열 방향으로 건너뛰는 쪽이 캐시를 놓치지 않게 16행씩 옮긴다
  const [start, dx, dy] = { 90: [(width - 1) * height, -height, 1], 180: [width * height - 1, -1, -width], 270: [height - 1, height, -1] }[rot]
  for (let top = 0; top < height; top += 16) for (let x = 0; x < width; x++) {
    for (let y = top; y < height && y < top + 16; y++) to[start + x * dx + y * dy] = from[y * width + x]
  }
  return rot === 180 ? { rgba: out, width, height } : { rgba: out, width: height, height: width }
}

/** rotateQuarter 로 돌린 래스터에서 상자의 자리. width·height 는 돌리기 전 */
export function turnBox({ x, y, w, h }: Box, width: number, height: number, rot: 90 | 180 | 270): Box {
  if (rot === 180) return { x: width - x - w, y: height - y - h, w, h }
  return rot === 90 ? { x: y, y: width - x - w, w: h, h: w } : { x: height - y - h, y: x, w: h, h: w }
}

/** 워터마크 보정이 없으면 원본과 인식 입력이 같은 버퍼다. 한 번만 돌리고 그 관계를 유지한다. */
export function rotateOcrPage(rgba: Uint8Array, input: Uint8Array, width: number, height: number, rot: 90 | 180 | 270) {
  const page = rotateQuarter(rgba, width, height, rot)
  return { ...page, input: input === rgba ? page.rgba : rotateQuarter(input, width, height, rot).rgba }
}

/**
 * 중심 기준 회전 (deg, 양수 = 화면상 반시계), bilinear, 바깥 흰색. 캔버스 크기는 주지 않으면 그대로다.
 * 출력 픽셀 (x,y) 는 입력의 역회전 위치에서 표본.
 */
export function rotateRgba(rgba: Uint8Array, width: number, height: number, deg: number, outW = width, outH = height): Uint8Array {
  const out = new Uint8Array(outW * outH * 4).fill(255), from = pixels(rgba), to = pixels(out)
  const [c, s] = cosSin(deg), cx = (width - 1) / 2, cy = (height - 1) / 2, ox = (outW - 1) / 2, oy = (outH - 1) / 2
  for (let y = 0, o = 0; y < outH; y++) {
    const across = s * (y - oy), down = c * (y - oy)
    for (let x = 0; x < outW; x++, o++) {
      const dx = x - ox
      // 화면 좌표(y 아래)에서 반시계 deg 회전의 역변환
      const sx = c * dx - across + cx, sy = s * dx + down + cy
      if (!(sx >= 0 && sy >= 0 && sx < width - 1 && sy < height - 1)) continue
      const x0 = sx | 0, y0 = sy | 0, i = y0 * width + x0, v = from[i]
      if (v === from[i + 1] && v === from[i + width] && v === from[i + width + 1]) to[o] = v
      else blend(out, o * 4, rgba, i * 4, 4, width * 4, sx - x0, sy - y0)
    }
  }
  return out
}

/** 중심 회전 + 캔버스 넓히기 (deg 는 rotateRgba 와 같은 뜻). 귀퉁이가 잘리지 않게 돌린 상자를 다 담는다 */
export function rotateRgbaExpand(rgba: Uint8Array, width: number, height: number, deg: number): Raster {
  const [c, s] = cosSin(deg)
  const outW = Math.ceil(Math.abs(width * c) + Math.abs(height * s)), outH = Math.ceil(Math.abs(width * s) + Math.abs(height * c))
  return { rgba: rotateRgba(rgba, width, height, deg, outW, outH), width: outW, height: outH }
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
const WIDE_MIN_INK = 300
/** 넓은 범위 각이 쪽 기울기 범위(±MAX_SKEW_DEG) 안 최고 점수보다 이 배수 넘게 뾰족해야 돌린다 */
const WIDE_GAIN = 1.05
/** 0° 대비 뾰족함 하한·글줄 수 하한 */
const WIDE_MIN_GAIN = 1.2
/** 글줄 띠가 8개 이상이면 뾰족함 하한을 낮춘다(옆으로 눕힌 영수증 사진 94°: 띠 19개·뾰족함 1.18) */
const WIDE_MIN_GAIN_MANY = 1.1
const WIDE_MIN_LINES = 4
/** 눕힌 쪽(90°±이 안)은 눕힌 쪽 판정에 맡긴다 */
const QUARTER_TOL = 1.5

export interface WideSkew {
  /** 쪽 기울기 (°, estimateSkew 와 같은 뜻: 이만큼 rotateRgba 하면 글줄이 가로) */
  angle: number
  /** 0° 대비 뾰족함 */
  gain: number
  /** ±MAX_SKEW_DEG 안 최고 점수 대비 뾰족함 */
  gainNear: number
  lines: number
}

const luma = (v: number) => (v & 255) * 0.299 + ((v >> 8) & 255) * 0.587 + ((v >> 16) & 255) * 0.114

/** first 부터 scale×scale 화소의 평균 휘도. 실수 합이라 더하는 차례를 지키고, 모두 흰 칸은 더하지 않는다 */
function cellLuma(px: Int32Array, first: number, width: number, scale: number): number {
  const end = first + scale * width
  let blank = true, sum = 0
  for (let p = first; blank && p < end; p += width) for (let i = p; blank && i < p + scale; i += 4) blank = (px[i] & px[i + 1] & px[i + 2] & px[i + 3]) === -1
  if (blank) return 255
  for (let p = first; p < end; p += width) for (let i = p; i < p + scale; i++) sum += luma(px[i])
  return sum / (scale * scale)
}

/** 축소 회색조의 국소 문턱 잉크 점 (적분 영상 평균, 창 반지름 긴 변의 1/50). 점의 한 칸은 원본 scale 화소 */
function adaptiveInk(rgba: Uint8Array, width: number, height: number): Ink & { scale: number } {
  const scale = Math.max(1, Math.ceil(Math.max(width, height) / WIDE_LONG)), sw = Math.floor(width / scale), sh = Math.floor(height / scale)
  const px = pixels(rgba), gray = new Float32Array(sw * sh).fill(255), white = Buffer.alloc(scale * width * 4, 255)
  for (let y = 0; y < sh; y++) {
    if (white.equals(rgba.subarray(y * white.length, (y + 1) * white.length))) continue
    for (let x = 0; x < sw; x++) gray[y * sw + x] = cellLuma(px, (y * width + x) * scale, width, scale)
  }
  // 적분 영상과 잉크 표시는 왼쪽·위에 빈 줄을 하나씩 둔다. 칸 (x, y) 는 (y + 1)·w1 + x + 1
  const w1 = sw + 1, area = new Float64Array(w1 * (sh + 1)), mask = new Uint8Array(w1 * (sh + 1))
  for (let y = 0, k = 0; y < sh; y++) for (let x = 0, row = 0, i = (y + 1) * w1 + 1; x < sw; x++, i++) { row += gray[k++]; area[i] = area[i - w1] + row }
  const r = Math.max(3, Math.round(Math.max(sw, sh) / 50))
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const v = gray[y * sw + x]
    // 평균은 255 를 넘지 않아 그 8할보다 밝은 칸은 잉크가 아니다
    if (v > 205) continue
    const x0 = Math.max(0, x - r), x1 = Math.min(sw, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(sh, y + r + 1)
    const mean = (area[y1 * w1 + x1] - area[y0 * w1 + x1] - area[y1 * w1 + x0] + area[y0 * w1 + x0]) / ((y1 - y0) * (x1 - x0))
    if (v < mean - 14 && v < mean * 0.8) mask[(y + 1) * w1 + x + 1] = 1
  }
  // 긴 덩어리(종이 테두리와 어두운 배경의 경계, 긴 괘선, 배경 무늬)는 뺀다 — 글자는 작은 덩어리다. 영수증 사진에서 종이 세로 테두리가
  // 글줄보다 뾰족해 글줄과 직각인 각(86°)을 골랐다
  const longest = Math.max(sw, sh) / 4, queue = new Int32Array(sw * sh), xs = new Uint16Array(sw * sh), len = new Int32Array(sh)
  let n = 0
  for (let first = 0; first < mask.length; first++) {
    if (mask[first] !== 1) continue
    let size = 1, x0 = sw, x1 = 0, last = first
    queue[0] = first
    mask[first] = 2
    for (let k = 0; k < size; k++) {
      const i = queue[k], x = i % w1
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); last = Math.max(last, i)
      for (const near of [i - 1, i + 1, i - w1, i + w1]) if (mask[near] === 1) { mask[near] = 2; queue[size++] = near }
    }
    if (x1 - x0 > longest || Math.floor(last / w1) - Math.floor(first / w1) > longest) continue
    for (let k = 0; k < size; k++) { const x = queue[k] % w1, y = (queue[k] - x) / w1 - 1; xs[y * sw + len[y]++] = x - 1 }
    n += size
  }
  return { xs, len, top: 0, step: 1, sw, sh, n, scale }
}

export function estimateWideSkew(rgba: Uint8Array, width: number, height: number): WideSkew {
  return wideSkew(adaptiveInk(rgba, width, height))
}

function wideSkew(ink: Ink): WideSkew {
  if (ink.n < WIDE_MIN_INK) return { angle: 0, gain: 1, gainNear: 1, lines: 0 }
  const refine = (from: Peak) => climb(ink, climb(ink, from, 1, 0.1), 0.1, 0.02)
  const flat = level(ink), near = climb(ink, flat, MAX_SKEW_DEG, 1)
  let best = refine(climb(ink, flat, 90, 1)), gainNear = best.score / near.score
  // 글줄과 직각인 방향(오른쪽 맞춘 금액 열·왼쪽 맞춘 줄머리)이 더 뾰족할 때가 있다 — 줄 띠가 몇 개뿐이면 직각 쪽(±10°)에서
  // 띠가 훨씬 많은 각을 찾는다(영수증 사진 15°: 열 방향 −74° 띠 3개, 글줄 방향 16° 띠 19개)
  const perp = refine(climb(ink, { deg: best.deg > 0 ? best.deg - 90 : best.deg + 90, score: 0, lines: 0 }, 10, 1, true))
  if (perp.lines >= Math.max(2 * best.lines, best.lines + 5) && perp.score >= best.score * 0.4) {
    best = perp
    // 직각 쪽으로 바꾼 각은 띠 수로 이미 글줄임을 확인했다 — 범위 안 점수(열 방향일 수 있다)와 견주지 않는다
    gainNear = Infinity
  }
  // 투영 회전 θ 에서 줄이 가로 → 쪽은 −θ 만큼 기움. −90 과 90 은 같은 방향
  let angle = -best.deg
  if (angle > 90) angle -= 180
  if (angle <= -90) angle += 180
  return { angle: +angle.toFixed(2), gain: best.score / flat.score, gainNear, lines: best.lines }
}

/** 테두리 띠(긴 변의 3%) 평균 휘도 — 종이가 화면을 다 채운 스캔은 밝고, 책상 위에서 찍은 사진은 어둡다 */
function borderLuma(rgba: Uint8Array, width: number, height: number): number {
  const long = Math.max(width, height), b = Math.max(2, Math.round(long * 0.03)), step = Math.max(1, Math.floor(long / 400)), px = pixels(rgba)
  let sum = 0, cnt = 0
  for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
    // 안쪽은 오른쪽 띠 앞 표본까지 건너뛴다
    if (x >= b && x < width - b && y >= b && y < height - b) { x = Math.floor((width - b - 1) / step) * step; continue }
    sum += luma(px[y * width + x])
    cnt++
  }
  return cnt ? sum / cnt : 255
}
/** 테두리가 이보다 어두우면 배경 위에서 찍은 사진으로 본다 */
const PHOTO_BORDER_LUMA = 150

/** 글자 잉크 외곽이 화면의 이 비율 넘게 차면 자르지 않는다 */
const CROP_MAX_AREA = 0.7
/** 글자 잉크 외곽(양끝 0.2% 를 버린 분위) + 여백 — 잉크는 돌리기 전 원본에서 잡아 돌린 캔버스 좌표로 옮긴다(돌린 캔버스의 흰 귀퉁이와
 *  배경 경계가 잉크로 잡혀 외곽이 캔버스 끝까지 늘었다) */
function inkCrop({ xs, len, sw, sh, n, scale }: Ink & { scale: number }, width: number, height: number, deg: number, page: Raster): Raster | null {
  if (n < WIDE_MIN_INK) return null
  const [c, s] = cosSin(deg)
  /** 새 축 하나의 범위 — 원본 (x, y) 는 돌린 뒤 이 축에서 x·a + y·b 자리다 */
  const bounds = (a: number, b: number, size: number, margin: number) => {
    const at = new Float64Array(n)
    for (let y = 0, i = 0; y < sh; y++) for (let k = y * sw; k < y * sw + len[y]; k++) {
      at[i++] = a * ((xs[k] + 0.5) * scale - (width - 1) / 2) + b * ((y + 0.5) * scale - (height - 1) / 2) + (size - 1) / 2
    }
    at.sort()
    const lo = at[Math.floor(n * 0.002)], hi = at[Math.min(n - 1, Math.ceil(n * 0.998))], pad = Math.max(16, (hi - lo) * margin)
    return [Math.max(0, Math.floor(lo - pad - scale)), Math.min(size, Math.ceil(hi + pad + scale))]
  }
  const [x0, x1] = bounds(c, s, page.width, 0.06), [y0, y1] = bounds(-s, c, page.height, 0.04), w = x1 - x0, h = y1 - y0
  if (w <= 0 || h <= 0 || w * h > page.width * page.height * CROP_MAX_AREA) return null
  const rgba = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) { const start = ((y0 + y) * page.width + x0) * 4; rgba.set(page.rgba.subarray(start, start + w * 4), y * w * 4) }
  return { rgba, width: w, height: h }
}

/**
 * 사진 바로 세우기 — 돌리거나 잘라야 하면 새 래스터, 아니면 null. 좌표는 새 래스터 기준(눕힌 쪽 세우기와 같다).
 * 돌리는 경우: (가) 글줄 각이 쪽 기울기 범위(±5°) 밖이고 90° 근처(눕힌 쪽)가 아님, (나) 범위 안이지만 전역 문턱 추정이 각을 못 세움(어두운 배경).
 * 돌렸거나 배경 위에서 찍은 사진이면 글자 영역만 잘라 낸다 — 넓힌 캔버스에서 영수증이 작게 남아 검출이 글자를 놓쳤다(30° 사진: 품명 열 통째로)
 */
export function straightenPhoto(rgba: Uint8Array, width: number, height: number): Raster & { angle: number } | null {
  const ink = adaptiveInk(rgba, width, height), w = wideSkew(ink), a = Math.abs(w.angle), onDesk = borderLuma(rgba, width, height) < PHOTO_BORDER_LUMA
  // 범위 밖으로 한참 먼 각은 범위 안 최고 각보다 뚜렷이 뾰족해야 — 범위 가장자리(5° 안팎)는 범위 안 점수가 거의 같다.
  // 범위 안 각은 배경 위 사진에서만 — 흰 바탕 스캔은 쪽 기울기가 맡는다(수능 국어 2단 쪽을 1.06° 로 돌렸다)
  let turn = w.gain >= (w.lines >= 8 ? WIDE_MIN_GAIN_MANY : WIDE_MIN_GAIN) && w.lines >= WIDE_MIN_LINES && a >= 1 && Math.abs(a - 90) > QUARTER_TOL &&
    (a <= MAX_SKEW_DEG + 1 || w.gainNear >= WIDE_GAIN) && (a > MAX_SKEW_DEG || onDesk)
  if (turn) {
    const near = estimateSkew(rgba, width, height), apart = Math.abs(near.angle - w.angle)
    // 흰 바탕 스캔에서 쪽 기울기가 범위 안(가장자리 제외)에서 뚜렷한 글줄 각을 찾았고 넓은 범위 각이 그와 거의 직각이면 넓은 범위 각은
    // 열 방향이다 — 표가 많은 쪽은 열 방향(−87°)이 글줄 방향(3°)보다 띠가 많아 쪽을 옆으로 눕혔다(강건성 벤치 skew+3: 강원 정보화 계획
    // CER .02 → .95). 직각이 아니면 넓은 범위 각을 믿는다 — 8° 기운 영수증은 쪽 기울기가 범위 안 4.1~4.6° 에서 뾰족함 1.14~1.19 로 틀렸다
    if (sure(near) && Math.abs(near.angle) < MAX_SKEW_DEG - 0.3 && (onDesk ? a <= MAX_SKEW_DEG && apart < 0.5 : Math.abs(apart - 90) < 15)) turn = false
  }
  if (!turn && !onDesk) return null
  const angle = turn ? w.angle : 0, page = turn ? rotateRgbaExpand(rgba, width, height, angle) : { rgba, width, height }
  const cut = inkCrop(ink, width, height, angle, page)
  return cut || turn ? { ...(cut ?? page), angle } : null
}
