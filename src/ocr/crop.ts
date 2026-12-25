/**
 * 인식 입력 준비 — 밴드 서브 박스 좌표, 라인 crop 리사이즈(회전 포함).
 * (engine.ts 에서 분리 — 엔진은 세션·배치·후처리 흐름만)
 */

export interface Box { x: number; y: number; w: number; h: number }

/** rec 입력 높이 (공식 RecResizeImg image_shape [3, 48, 320]) */
export const REC_HEIGHT = 48
const REC_MAX_WIDTH = 3200
const MIN_SIZE = 3

/**
 * 밴드 → 페이지 좌표 서브 박스. 위아래는 밴드 높이 20% 여유(이웃 밴드와의 간격 절반 이내),
 * 좌우는 괘선을 뺀 잉크 폭 + 밴드 높이 20% 여유(원 박스 안) — 칸 경계 세로선이 crop 에
 * 들어가 "|국" 으로 읽히지 않게
 */
export function bandBoxes(b: Box, bands: Array<{ y0: number; y1: number; x0: number; x1: number }>, pageH: number): Box[] {
  const out: Box[] = []
  for (let i = 0; i < bands.length; i++) {
    const { y0, y1, x0, x1 } = bands[i]
    const bh = y1 - y0
    const upGap = i > 0 ? (y0 - bands[i - 1].y1) / 2 : y0
    const downGap = i < bands.length - 1 ? (bands[i + 1].y0 - y1) / 2 : b.h - y1
    const top = Math.max(0, Math.round(b.y + y0 - Math.min(bh * 0.2, upGap)))
    const bot = Math.min(pageH, Math.round(b.y + y1 + Math.min(bh * 0.2, downGap)))
    const left = Math.max(b.x, Math.round(b.x + x0 - bh * 0.2))
    const right = Math.min(b.x + b.w, Math.round(b.x + x1 + bh * 0.2))
    if (bot - top >= MIN_SIZE && right - left >= MIN_SIZE) out.push({ x: left, y: top, w: right - left, h: bot - top })
  }
  return out
}

/** rec 입력 크기로 줄인 줄 그림 — RGB, 높이 REC_HEIGHT */
export interface LineCrop { rgb: Uint8Array; w: number }

/** 출력 화소마다 읽을 원본 자리 — bilinear 반픽셀 중심 (at: 원본 좌표, lo·hi: 두 이웃, t: hi 쪽 몫) */
function samples(src: number, n: number): { at: Float64Array; lo: Int32Array; hi: Int32Array; t: Float64Array } {
  const at = new Float64Array(n), lo = new Int32Array(n), hi = new Int32Array(n), t = new Float64Array(n), f = src / n
  for (let i = 0; i < n; i++) {
    at[i] = Math.max(0, (i + 0.5) * f - 0.5)
    lo[i] = Math.min(src - 1, Math.floor(at[i]))
    hi[i] = Math.min(src - 1, lo[i] + 1)
    t[i] = at[i] - lo[i]
  }
  return { at, lo, hi, t }
}

/**
 * 라인 crop → rec 입력 크기(높이 48, 비율 유지 폭) RGB. 회전은 crop 좌표계에서
 * (90 = 반시계 np.rot90, 270 = 시계, 180 = 거꾸로). 리사이즈는 bilinear(반픽셀 중심, cv2 INTER_LINEAR 등가)
 * — 공식 전처리(cv2.resize 기본)와 같은 보간.
 * keep: 박스 로컬 [x0, x1)×[y0, y1) 밖은 배경 휘도 bg 로 칠한다 (rot 0 만 — 박스 끝에 걸린 이웃 줄 조각·상자 테두리 지우기)
 */
export function lineCrop(rgba: Uint8Array, pageW: number, box: Box, rot: 0 | 90 | 180 | 270, keep?: { x0: number; x1: number; y0: number; y1: number; bg: number }, stretch = 1): LineCrop {
  const flat = rot === 0 || rot === 180
  const srcW = flat ? box.w : box.h, srcH = flat ? box.h : box.w
  // stretch: 가로로 늘려 읽기 — 자간 좁은 글꼴의 같은 숫자 연속("000")을 CTC 가 한 자로 합치지 않게 (engine 숫자 자릿수 재인식)
  const w = Math.min(REC_MAX_WIDTH, Math.max(16, Math.round((srcW * REC_HEIGHT * stretch) / srcH)))
  const rgb = new Uint8Array(w * REC_HEIGHT * 3)
  // 회전 좌표 (u, v) 의 페이지 바이트 자리 = base + u·du + v·dv
  const line = pageW * 4, left = box.x * 4, right = left + (box.w - 1) * 4, top = box.y * line, bottom = top + (box.h - 1) * line
  const [base, du, dv] = rot === 0 ? [top + left, 4, line] : rot === 90 ? [top + right, line, -4] : rot === 180 ? [bottom + right, -4, -line] : [bottom + left, -line, 4]
  const U = samples(srcW, w), V = samples(srcH, REC_HEIGHT)
  const across = (out: Float64Array, v: number): Float64Array => {
    const start = base + v * dv
    for (let x = 0, o = 0; x < w; x++) {
      const p = start + U.lo[x] * du, q = start + U.hi[x] * du, t = U.t[x], s = 1 - t
      out[o++] = rgba[p] * s + rgba[q] * t
      out[o++] = rgba[p + 1] * s + rgba[q + 1] * t
      out[o++] = rgba[p + 2] * s + rgba[q + 2] * t
    }
    return out
  }
  // 가로로 보간한 원본 두 행 — 아래로 내려가며 앞 행을 이어 쓴다
  let upper = new Float64Array(w * 3), lower = new Float64Array(w * 3), upperRow = -1, lowerRow = -1
  const inked = keep && rot === 0 ? Uint8Array.from(U.at, u => u >= keep.x0 && u < keep.x1 ? 1 : 0) : null
  for (let y = 0; y < REC_HEIGHT; y++) {
    const o = y * w * 3
    if (inked && (V.at[y] < keep!.y0 || V.at[y] >= keep!.y1)) { rgb.fill(keep!.bg, o, o + w * 3); continue }
    if (upperRow !== V.lo[y]) {
      if (lowerRow === V.lo[y]) { [upper, lower] = [lower, upper]; lowerRow = -1 } else across(upper, V.lo[y])
      upperRow = V.lo[y]
    }
    if (lowerRow !== V.hi[y]) { across(lower, V.hi[y]); lowerRow = V.hi[y] }
    const t = V.t[y], s = 1 - t
    for (let k = 0; k < w * 3; k++) rgb[o + k] = Math.round(upper[k] * s + lower[k] * t)
    if (inked) for (let x = 0; x < w; x++) if (!inked[x]) rgb.fill(keep!.bg, o + x * 3, o + x * 3 + 3)
  }
  return { rgb, w }
}

/**
 * 줄 그림 → rec 입력 텐서 (CHW, BGR, (x/255-0.5)/0.5) — width 까지 오른쪽은 out 의 0 그대로 둔다 (공식 zero-pad 와 동일).
 * 워커와 GPU 프로세스에 글로 넘겨 돌리므로(ort-pool) 이 함수 밖의 것을 쓰지 않는다
 */
export function fillRecInput(rgb: Uint8Array, w: number, width: number, out: Float32Array): void {
  const plane = out.length / 3
  for (let start = 0, i = 0; start < plane; start += width) {
    for (let d = start, end = start + w; d < end; d++, i += 3) {
      out[d] = rgb[i + 2] / 127.5 - 1
      out[d + plane] = rgb[i + 1] / 127.5 - 1
      out[d + plane * 2] = rgb[i] / 127.5 - 1
    }
  }
}

/**
 * 쪽 그림(RGB)을 det 모델 입력으로: 0~1 로 줄여 채널 평균을 빼고 표준편차로 나눈 뒤 B·G·R 면 차례로 늘어놓는다.
 * GPU 프로세스에 글로 넘겨 돌리므로(ort-pool) 이 함수 밖의 것을 쓰지 않는다
 */
export function detInput(rgb: Uint8Array, plane: number, mean: number[], std: number[]): Float32Array {
  const out = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) out[c * plane + i] = (rgb[i * 3 + 2 - c] / 255 - mean[c]) / std[c]
  return out
}

/** 칸 경계 세로선이 상자 끝에서 이만큼(상자 높이 배수) 안쪽이어야 가른다 — 이웃 칸 글자 하나("6,796몽")는 높이보다 좁다 */
const CELL_RULE_MARGIN = 0.7

/** Split a detected line at ruled cell boundaries before recognizing its text. */
export function splitBoxAtCellRules(b: Box, rules: Array<{ x1: number; y1: number; y2: number; thicknessPx: number }>): Box[] {
  const m = b.h * CELL_RULE_MARGIN
  const cuts = rules.filter(r => r.x1 > b.x + m && r.x1 < b.x + b.w - m
    && r.y1 <= b.y + b.h * 0.25 && r.y2 >= b.y + b.h * 0.75).sort((a, c) => a.x1 - c.x1)
  if (!cuts.length) return [b]
  const out: Box[] = []
  let left = b.x
  for (const r of cuts) {
    const edge = Math.floor(r.x1 - r.thicknessPx / 2 - 1)
    if (edge - left < m) continue
    out.push({ ...b, x: left, w: edge - left })
    left = Math.ceil(r.x1 + r.thicknessPx / 2 + 1)
  }
  if (left < b.x + b.w) out.push({ ...b, x: left, w: b.x + b.w - left })
  return out
}

/** Split a detected box stacked over two table rows at the ruled row boundary between them. */
export function splitBoxAtRowRules(b: Box, rules: Array<{ x1: number; x2: number; y1: number; thicknessPx: number }>): Box[] {
  const min = Math.max(8, b.h * 0.3)
  const cuts = rules.filter(r => r.y1 > b.y + min && r.y1 < b.y + b.h - min
    && r.x1 <= b.x + b.w * 0.25 && r.x2 >= b.x + b.w * 0.75).sort((a, c) => a.y1 - c.y1)
  if (!cuts.length) return [b]
  const out: Box[] = []
  let top = b.y
  for (const r of cuts) {
    const edge = Math.floor(r.y1 - r.thicknessPx / 2 - 1)
    if (edge - top < min) continue
    out.push({ ...b, y: top, h: edge - top })
    top = Math.ceil(r.y1 + r.thicknessPx / 2 + 1)
  }
  if (b.y + b.h - top >= min) out.push({ ...b, y: top, h: b.y + b.h - top })
  return out.length ? out : [b]
}
