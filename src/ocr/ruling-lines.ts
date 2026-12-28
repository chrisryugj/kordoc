/**
 * 래스터 괘선 감지 — 스캔/이미지 페이지의 픽셀에서 표 괘선(수평/수직 선)을
 * 찾아 선 기반 표 파이프라인(line-detector → table-grid)에 공급한다.
 *
 * PDF 그래픽 ops 가 없는 OCR 경로는 종전에 클러스터 감지기만 탔는데,
 * 병합 라벨 셀 + 다중줄 서술형 서식(정부 제출 서식류)은 라인 클러스터로
 * 행 경계를 잡을 수 없다. 괘선은 이미지에 실존하므로 이진화 + 런렝스로
 * 직접 감지한다 — ML 없음, 축 정렬 전제(스캔 스큐 보정은 스코프 밖).
 *
 * 오탐 방어 3겹 (실측: 우수사례 제출 서식 스캔 — 진짜 괘선은 길고 얇음):
 * - 최소 길이 20pt: 글리프 획(가로 ≤한 글자폭·세로 ≤글자높이)은 걸러짐
 * - 두께 상한 2.5pt: 굵은 제목 획(6~13px)·텍스트 줄 밴드·채운 색상바 탈락
 * - 양측 잉크 포위 제외: 색상바(붙임 박스 등) 안 흰 글자 틈새 슬리버 탈락
 *
 * 텍스트층 경로가 선으로 받는 것 중 잉크 런렝스로 안 보이는 두 가지도 선으로 낸다 — 점선 괘선(DOT_*),
 * 채움 사각형의 변(FILL_*). 둘 다 표 괘선에 맞물린 것만.
 */

import type { LineSegment } from "../pdf/line-types.js"
import { maxOf, minOf } from "../pdf/large-arrays.js"

/**
 * 잉크 판정 휘도 상한 — 셀 배경 음영(회색 ~220)은 통과, 실선(진회~검정·남색)만 잉크. 0.12mm 가는 괘선이 픽셀 경계에
 * 걸려 두 픽셀로 번지면 픽셀마다 192~207 이라 190 에선 놓쳤다(ice-geomjeong 시험일정표 "구분│일자" 세로선, ktdb 목록표)
 */
const INK_LUMA_MAX = 205
/**
 * 어두운 바탕 쪽(휴대폰으로 찍은 서식) — 종이가 휘도 200 안팎이고 그늘진 곳은 120 까지 내려가, 고정 문턱 205 로는 바탕 전체가 잉크가
 * 되어 괘선이 바탕에 묻혔다(손으로 쓴 신청서 사진: 쪽 픽셀 78% 가 잉크, 서식 긴 괘선을 하나도 못 찾음). 쪽 바탕(휘도 최빈값)이
 * DIM_PAPER_LUMA 보다 어두우면 칸(BG_BLOCK_PT)마다 바탕 밝기를 재고 그보다 INK_BG_DELTA 이상 어두운 픽셀만 잉크로 본다.
 * 흰 종이·렌더 쪽(바탕 240+)은 그대로다
 */
const DIM_PAPER_LUMA = 225
const INK_BG_DELTA = 35
const BG_BLOCK_PT = 12
/** 칸 바탕 밝기 — 칸 픽셀 휘도의 이 분위(글자·괘선이 칸의 절반 넘게 덮지 않는 한 종이 밝기) */
const BG_PERCENTILE = 0.8
/** 옅은 괘선까지 보는 휘도 상한 — 진한 표 틀 안에서만 쓴다 */
const FAINT_LUMA_MAX = 240
/** 이보다 밝은 잉크(옅은 회색)는 넓게 칠한 면이면 잉크에서 뺀다 — 20% 회색 머리 띠(휘도 204)가 잉크 덩어리가 됐다 */
const LIGHT_INK_MIN = 161
/** 옅은 회색 면 판정 창 반지름 (pt) — 창의 절반 넘게 옅은 회색이면 면(안쪽·가장자리), 가는 괘선(1~3px)은 절반에 못 미친다 */
const FLAT_RADIUS_PT = 1.1
/** 최소 선 길이 (pt) — 최소 셀 변(≈7mm)과 대형 글리프 획(≤1em) 사이 */
const MIN_LINE_LENGTH_PT = 20
/** 두 가로 괘선을 잇는 짧은 세로선의 최소 길이 (pt) — 조직도 상자 사이 연결선(16pt) */
const BRIDGE_MIN_LENGTH_PT = 6
/** 한 행만 긋는 칸 구분선의 최소 길이 (pt) — 서식 글 한 줄 행 높이(18pt). 머리 띠 안 짧은 구분선(15pt 안팎)은 아래 세로 괘선이 이어질 때만 받는다 */
const ROW_DIVIDER_MIN_PT = 17
/** 한 행 칸 구분선 양옆에 비어 있어야 하는 칸 여백 (pt) */
const ROW_DIVIDER_MARGIN_PT = 0.8
/** 연결선이 잇는 상자의 최소 폭 (pt) */
const BRIDGE_BOX_MIN_PT = 30
/** 선 두께 상한 (pt) — 진짜 괘선(0.12~0.7mm ≈ 0.3~2pt)과 굵은 글리프 획(2pt+) 분리 */
const MAX_LINE_WIDTH_PT = 2.5
/** 런 내 허용 끊김 (px) — 스캔 노이즈/JPEG 아티팩트 */
const GAP_TOL_PX = 2
/** 밴드 병합 시 요구하는 x(또는 y) 범위 겹침 비율 (짧은 쪽 기준) */
const BAND_OVERLAP_RATIO = 0.5
/** 띠 두께를 넓이 ÷ 길이로 잴 때 봐주는 기울기(높이 증가 ÷ 길이, 약 0.6°) */
const SLOPE_TOL = 0.01
/** 기운 선 판정: 가장 긴 스캔라인 런이 띠 길이의 이 비율 미만 */
const SLOPE_MAX_ROW = 0.8
/** 표 위·아랫변의 굵은 선·두 줄 선 두께 상한 (MAX_LINE_WIDTH_PT 배수) */
const BOLD_RATIO = 1.3
/** 밴드 양측(±2px)이 이 비율 이상 잉크면 채운 영역 내부 슬리버로 판정 */
const SURROUND_INK_RATIO = 0.35
/**
 * 점선·파선 괘선. 텍스트층 경로(line-extract.ts)는 대시 패턴을 보지 않고 경로 기하만 읽어 점선 괘선도
 * 실선으로 받는데, 래스터에선 점 사이 간격(216dpi 에서 2~4px)이 GAP_TOL_PX 를 넘어 선이 조각난다 —
 * 점선으로 행을 가른 표가 OCR 경로에서만 한 행으로 뭉쳤다(changwon-plan2026 p5 정원표 22행 → 2행,
 * ice-geomjeong-plan p3 세로 점선 표 → 열 없는 한 칸). 점 사이 간격 상한 1.3pt 안에서 짧은 점(대시 4pt 이하)이
 * 8개+ 이어지면 점선 후보. 목차 리더 점("······")도 같은 모양이라 주기로 가른다 — 코퍼스 실측 괘선 점선 주기
 * 0.8~2.0pt(점 ≈ 간격), 리더 2.5~3.3pt(간격 ≈ 점 × 2). 대시가 간격보다 확연히 긴(1.5배+) 파선은 주기 무관.
 * 마지막으로 수직 방향 괘선(실선·점선)과 닿는 것만 남긴다 — 리더는 글자 사이에 떠 있고 괘선은 표·상자 테두리에 물린다.
 */
const DOT_MAX_GAP_PT = 1.3
const DOT_MAX_DASH_PT = 4
const DOT_MAX_PERIOD_PT = 2.2
const DOT_MIN_COUNT = 8
/** 점선 후보가 수직 괘선에 닿았다고 보는 거리 (pt) */
const DOT_TOUCH_PT = 1.5
/** 세로선 하나에만 닿는 가로 점선을 받을 최소 길이 — 칸 오른쪽에 붙인 숫자 줄 획(관보 계속비 25~36pt)보다 길다 */
const DOT_ONE_SIDE_MIN_PT = 60
/**
 * 채움 경계. 텍스트층 경로는 순수 채움 경로(머리 행 음영·색 칸의 사각형)의 변도 선으로 받는다(line-extract.ts
 * flushPath → classifyAndAdd). 잉크 감지(휘도 ≤ 190)는 연한 채움과 흰 바탕의 경계를 못 봐, 머리 행에만 좌우 변이
 * 있는 개방 변 표 두 개를 가상 테두리가 한 격자로 용접했고(ice-election-cases p5 8×3·10×3 → 19×5, seoul-archives p3,
 * ice-geomjeong p3), 흰 틈으로 칸을 가른 색 머리 행이 한 칸으로 뭉쳤다(cbe-record-guide). 쪽 바탕(휘도 최빈값)보다
 * FILL_DELTA 이상 어두운 곳이 안쪽으로 FILL_MIN_DEPTH_PT 이상 이어지는 바깥 경계 픽셀 런을 선으로 낸다 — 괘선(≤ 2.5pt)과
 * 글자 획은 그보다 얇다. 바탕을 흰색으로 못박으면 크림색 바탕 쪽 전체가 채움이 되어 본문이 통째로 표가 됐다
 * (pen-cyberbridge p2 바탕 휘도 242). 경계 안쪽 휘도가 고르지 않은 것(사진·그림·배경 도안)은 채움이 아니다.
 */
const FILL_DELTA = 10
/** 채움 경계 최소 길이 (pt) — 색 머리 행 높이(15~18pt)의 칸 틈도 잡게 괘선(20pt)보다 짧게. 글자 획은 두께 조건이 막는다 */
const FILL_MIN_LENGTH_PT = 10
const FILL_MIN_DEPTH_PT = 4
const FILL_FLAT_TOL = 12
const FILL_FLAT_RATIO = 0.8
/**
 * 채움 띠 안 밝은 칸 구분선 — 색 머리 행을 0.25pt 흰 선으로 가른 표는 216dpi 에서 선이 1px 도 안 돼 띠보다 조금 밝은 줄(띠 179 →
 * 223)로만 남아 쪽 바탕 기준 채움 판정에 묻혔다(cbe-record-guide "페이지 | 주요 내용" 이 한 칸). 양옆 FILL_DIV_SIDE 블록이 채움이고
 * 그 둘보다 FILL_DIV_DELTA 이상 밝은 블록 세로 런을 구분선 후보로 낸다 — 쓰임은 본문 세로 괘선과 같은 x 일 때만(detectRulingLines)
 */
const FILL_DIV_DELTA = 20
/** 조각 난 채움 변을 이은 범위가 괘선 끝에서 떨어져도 되는 거리 (pt) — 칸 모서리 둥글림·첫 칸 글자 */
const FILL_CHAIN_END_PT = 8
const FILL_DIV_SIDE = 2
/** 칠한 칸 사이 흰 틈 — 본문 괘선 y 에서 칠한 칸 윗변·아랫변까지 거리 (pt) */
const FILL_GAP_PT = 1.5
/** 옅은 괘선을 찾아볼 표 틀 수 상한 */
const MAX_FRAMES = 32

/** 픽셀 공간(top-left origin) 선분 — 두께는 밴드 픽셀 수 */
export interface PxSegment {
  x1: number; y1: number
  x2: number; y2: number
  thicknessPx: number
  /** 칠한 열에 맞붙어 띠 합집합에서 빠졌다가 따로 더한 행 괘선 — 표 행 경계 보강용이라 그림 영역 OCR 은 쓰지 않는다 */
  isolated?: true
}

export interface RulingLines {
  /** Newly recovered faint column rules, used to split OCR boxes before recognition. */
  cellDividers?: PxSegment[]
  horizontals: PxSegment[]
  verticals: PxSegment[]
}

/**
 * 쪽을 한 번 훑어 휘도·잉크(0 없음 · 1 진함 · 2 옅은 회색)·옅은 마스크를 함께 구한다. spots 는 흰 화소가 아닌 자리(쪽의 1~2할)라 뒤의 고리는
 * 이 자리만 돌고, light 는 그 가운데 옅은 회색 잉크다
 */
function readInk(rgba: Uint8Array, width: number, height: number, scale: number) {
  const n = width * height, luma = new Uint8Array(n).fill(255), ink = new Uint8Array(n), faint = new Uint8Array(n), hist = new Uint32Array(256)
  // 흰 화소(대부분)는 네 바이트를 한 번에 보고 넘긴다. 투명한 화소도 흰 종이다(투명 바탕 PNG 는 RGB 가 0). 4 의 배수에서 시작하지 않는 부분 배열만 베낀다
  if (rgba.byteOffset % 4) rgba = new Uint8Array(rgba)
  const px = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.length >> 2), spots: number[] = []
  let light: number[] = []
  for (let p = 0; p < n; p++) {
    if (px[p] === 0xffffffff || !(rgba[p * 4 + 3] >= 128)) continue
    // ITU-R BT.601 휘도 근사 (정수 시프트)
    const i = p * 4, l = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8
    hist[luma[p] = l]++
    spots.push(p)
    if (l > FAINT_LUMA_MAX) continue
    faint[p] = 1
    if (l < LIGHT_INK_MIN) ink[p] = 1
    else if (l <= INK_LUMA_MAX) { ink[p] = 2; light.push(p) }
  }
  hist[255] += n - spots.length
  if (mode(hist) < DIM_PAPER_LUMA) {
    const block = Math.max(8, Math.round(BG_BLOCK_PT * scale))
    for (let y0 = 0; y0 < height; y0 += block) for (let x0 = 0; x0 < width; x0 += block) {
      const cell: number[] = [], h = new Uint32Array(256)
      for (let y = y0; y < Math.min(height, y0 + block); y++) for (let x = x0; x < Math.min(width, x0 + block); x++) cell.push(y * width + x)
      for (const p of cell) h[luma[p]]++
      let bg = 0
      for (let seen = h[0]; bg < 255 && seen < cell.length * BG_PERCENTILE;) seen += h[++bg]
      for (const p of cell) if (luma[p] > Math.max(0, bg - INK_BG_DELTA)) ink[p] = 0
    }
    light = light.filter(p => ink[p])
  }
  return { luma, ink, faint, spots, light }
}

/**
 * 옅은 회색으로 칠한 표 칸을 잉크에서 뺀다 — 20% 회색 머리 띠(휘도 204)를 잉크로 보면 띠 전체가 한 덩어리라 그 안의 진한 1px 세로선과
 * 띠에 붙은 표 테두리까지 "굵은 띠"로 버려져 표 머리 칸이 뭉개졌다(관보 배출 정보 서식 두 단 머리)
 */
function dropCellShading(ink: Uint8Array, light: number[], width: number, height: number, scale: number): void {
  // 후보는 창의 절반 넘게 옅은 회색인 픽셀(면의 안쪽·가장자리) — 두 픽셀로 번진 옅은 괘선(192~207)은 창의 절반을 못 채운다.
  // col[x] = 위아래 r 줄 안에서 그 열의 옅은 픽셀 수
  const r = Math.max(2, Math.round(FLAT_RADIUS_PT * scale)), col = new Int32Array(width)
  let next = 0, last = 0
  const flat = light.filter(p => {
    const x = p % width, y = (p - x) / width, x0 = Math.max(0, x - r), x1 = Math.min(width, x + r + 1)
    while (light[next] < (y + r + 1) * width) col[light[next++] % width]++
    while (light[last] < (y - r) * width) col[light[last++] % width]--
    let sum = 0
    for (let q = x0; q < x1; q++) sum += col[q]
    return sum * 2 > (Math.min(height, y + r + 1) - Math.max(0, y - r)) * (x1 - x0)
  })
  // 후보를 면(4-이웃)으로 묶어 표 칸 음영만 뺀다: 양옆이 진한 괘선이고 네모를 채우며, 괘선이 면 밖으로 이어지거나(표 격자) 괘선 하나
  // 너머 다른 칸 음영과 맞닿아야 한다. 아무 면이나 빼면 그림 입체 틀의 윤곽(수능 한국사), 사진 밝은 면 속 무늬(사진 칸 표), 옅은 음영
  // 칸 옆 진한 음영 칸 가장자리(통계 이출입 표)가 가짜 괘선이 됐다
  const dark = (x: number, y: number) => x >= 0 && x < width && ink[y * width + x] === 1
  /** (x, y) 에서 dir 쪽 r 안의 첫 진한 화소 x (없으면 -1) */
  const wall = (x: number, y: number, dir: number) => {
    for (let d = 1; d <= r; d++) if (dark(x + dir * d, y)) return x + dir * d
    return -1
  }
  for (const p of flat) ink[p] = 3 // 아직 묶지 않은 후보
  const shades = []
  for (const seed of flat) {
    if (ink[seed] < 3) continue
    const pix: number[] = [], lo: number[] = [], hi: number[] = [], y0 = (seed / width) | 0
    const visit = (p: number) => { if (ink[p] === 3) { ink[p] = 2; pix.push(p) } }
    visit(seed)
    for (const p of pix) {
      const x = p % width, i = (p - x) / width - y0
      lo[i] = Math.min(lo[i] ?? x, x)
      hi[i] = Math.max(hi[i] ?? x, x)
      if (x > 0) visit(p - 1)
      if (x < width - 1) visit(p + 1)
      visit(p - width)
      visit(p + width)
    }
    // 행마다 면의 왼끝·오른끝 바로 바깥(r 안)이 진한 잉크인지 — 칸 음영은 양옆이 칸 괘선이다
    const rows = lo.length, x = { lo: minOf(lo), hi: maxOf(hi) }, walls = lo.map((left, i) => [wall(left, y0 + i, -1), wall(hi[i], y0 + i, 1)])
    if (walls.filter(w => Math.min(...w) >= 0).length < rows * 0.8 || pix.length < rows * (len(x) + 1) * 0.7) continue
    // 칸 괘선이 면 위나 아래로 4r 넘게 이어지는지(표 격자) — 외톨이 상자의 윤곽선은 모서리에서 끝난다
    const through = walls[rows >> 1].some(q => q >= 0 && [[y0 - 1, -1], [y0 + rows, 1]].some(([from, dir]) =>
      Array.from({ length: 4 * r + 1 }, (_, i) => from + dir * i).every(y => dark(q, y) || dark(q - 1, y) || dark(q + 1, y))))
    shades.push({ pix, box: [x, { lo: y0, hi: y0 + rows - 1 }], through })
  }
  // 괘선이 면에서 끝나면 괘선 하나 너머로 맞닿은 다른 칸 음영이 있어야 한다 — 회색으로 채운 외톨이 상자(홀수형 표지)·입체 틀 옆면은 남긴다
  const beside = (a: Span[], b: Span[]) => [0, 1].some(m => {
    const gap = -overlap(a[m], b[m]), p = a[1 - m], q = b[1 - m]
    return gap > 0 && gap <= 3 * r && overlap(p, q) >= Math.min(len(p), len(q)) * 0.5
  })
  for (const s of shades) if (s.through || shades.some(o => beside(s.box, o.box))) for (const p of s.pix) ink[p] = 0
}

/**
 * RGBA 래스터에서 수평/수직 괘선 감지.
 * @param scale 렌더 스케일 (px/pt) — 길이·두께 임계를 pt 기준으로 환산
 * @param opts.slopeTolerant 원근을 펴서 세로 괘선까지 선 쪽. 쪽 폭에 몇 화소 기운 채 남은 가로·세로 괘선도 선으로 낸다.
 *   행만 밀어 편 쪽(세로 괘선이 아직 기욺)에서 켜면 새로 잡힌 가로선과 기운 세로선이 어긋난 격자를 만들어 표가 흐트러졌다
 */
export function detectRulingLines(rgba: Uint8Array, width: number, height: number, scale: number, opts: { slopeTolerant?: boolean } = {}): RulingLines {
  const px = (pt: number, min = 0) => Math.max(min, Math.round(pt * scale))
  const minLen = px(MIN_LINE_LENGTH_PT), maxThick = Math.max(1, Math.floor(MAX_LINE_WIDTH_PT * scale)), slope = opts.slopeTolerant ? SLOPE_TOL : 0
  const { luma, ink, faint, spots, light } = readInk(rgba, width, height, scale)
  dropCellShading(ink, light, width, height, scale)
  const [rows, cols] = pieces(ink, spots, width, height)
  const find = (lines: number[][], link: Link, alone?: boolean) => bands(lines, link, maxThick, slope, alone)

  // 판정 조각 — 가로·세로가 같은 식을 쓰고, t 는 봐주는 거리다
  const tol = px(DOT_TOUCH_PT, 2), wide = tol * 2
  const near = (a: number, b: number, t = tol) => Math.abs(a - b) <= t
  /** a 가 b 를 다 덮는다 */
  const covers = (a: Span, b: Span) => a.lo <= b.lo + tol && a.hi >= b.hi - tol
  /** 두 구간의 양 끝이 같다 */
  const same = (a: Span, b: Span) => near(a.lo, b.lo) && near(a.hi, b.hi)
  /** 구간이 자리 x 에 닿는다 */
  const reach = (s: Span, x: number, t = tol) => s.lo <= x + t && s.hi >= x - t
  /** 자리 x 가 구간 양 끝에서 t 넘게 안쪽이다 */
  const within = (s: Span, x: number, t = tol) => s.lo < x - t && s.hi > x + t
  /** 자리가 같은 선 */
  const along = (list: Rule[], at: number, t = tol) => list.filter(p => near(p.at, at, t))
  /** 목록에 같은 자리에서 a 를 다 긋는 선이 있다 */
  const has = (list: Rule[], a: Span & { at: number }) => list.some(p => near(p.at, a.at) && covers(p, a))
  const add = (list: Rule[], from: Rule[], ok = (_: Rule) => true) => { for (const a of from) if (!has(list, a) && ok(a)) list.push(a) }
  /** 목록에서 a 와 만나거나 끝이 닿는 직교 선 */
  const crossing = (a: Rule, list: Rule[], t = tol) => list.filter(p => reach(a, p.at, t) && reach(p, a.at, t))
  /** 서로 다른 자리(q 화소 단위) 둘 이상에 서는가. 거리로 재면 토막 난 한 선을 둘로 세지 않지만, 잡음 낀 표에서 행 경계가 1px 밀려 칸 글("Y")을 놓쳤다 */
  const several = (list: Rule[], q: number) => new Set(list.map(p => Math.round(p.at / q))).size >= 2
  const ENDS = ["lo", "hi"] as const

  // 끊김 허용은 216dpi 기준 2px. 150dpi 쪽에선 2px 가 1pt 라 위아래 줄 글자 세로 획이 가는 행 괘선을 건너 이어져 세로선이 됐다(미래전략포럼 개요 dpi150 판)
  const solid = { gap: Math.max(1, Math.round(GAP_TOL_PX * scale / 3)), min: minLen }
  const horizontals = find(rows, solid), verticals = find(cols, solid)
  // 칠한 열에 맞붙은 행 괘선 — 띠 합집합으로 이으면 칠한 칸 블록과 한 띠가 되어 버려진다(bands alone). 위아래가 빈 외톨이 선만 더한다
  // 양 끝의 칠한 칸 속(위아래 2줄 밖이 모두 잉크) 구간은 잘라낸다 — 여러 행에 걸친 채움 칸 옆 행 괘선은 그 줄에서 칸 화소와 한 런이 된다
  const lone = find(rows, solid, true).filter(h => {
    const above = Math.ceil(h.at - h.thick / 2) - 2, below = Math.floor(h.at + h.thick / 2) + 2
    const filled = (x: number) => [above, below].every(y => ink[y * width + x])
    while (h.lo < h.hi && filled(h.lo)) h.lo++
    while (h.hi > h.lo && filled(h.hi)) h.hi--
    h.isolated = true
    return len(h) + 1 >= minLen && !along(horizontals, h.at, maxThick).some(p => overlap(p, h) > len(h) * 0.5)
  })
  // 잡힌 세로 괘선이 같은 x 에서 옅은 선(휘도 230 이하·양옆 3px 보다 20 이상 어둡게)으로 이어지면 그만큼 늘인다 — 머리 띠 안에서는 진하고
  // 데이터 행에서는 옅은(208~217) 열 괘선이 머리 행에서 끊겨 데이터 칸이 옆 칸과 합쳐졌다(합격자 표 "4 8"). 잡힌 선의 이음만이라 흐린 판의 얼룩은 안 걸린다
  for (const v of verticals) for (const end of ["hi", "lo"] as const) {
    const dir = end === "hi" ? 1 : -1, x = Math.round(v.at)
    let to = v[end]
    for (let y = to + dir, gap = 0; y >= 0 && y < height && gap <= GAP_TOL_PX; y += dir) {
      // 옅은 선은 잉크 문턱보다 밝은 것만 — 진한 획은 이미 잉크 선으로 잡혔을 것이고, 사이 구간의 글자 획을 옅은 선으로 세면 다른 토막을 이었다(기운 서식).
      // 가로 괘선 교차점(x 와 양옆 3px 이 모두 진함)은 지나간다 — 옅은 열 괘선은 행 괘선을 건너 이어진다
      let faint = false, cross = false
      for (let q = Math.max(3, x - 1); q <= Math.min(width - 4, x + 1); q++) {
        const p = y * width + q, l = luma[p], a = luma[p - 3], b = luma[p + 3]
        if (l <= INK_LUMA_MAX) cross ||= Math.max(a, b) <= INK_LUMA_MAX
        else faint ||= l <= 230 && l + 20 <= Math.min(a, b)
      }
      if (faint) { to = y; gap = 0 } else if (!cross) gap++
    }
    // 늘인 끝이 가로 괘선에 닿아야 한다 — 칸 경계로 끝나지 않는 어중간한 늘임은 흐린 판의 번짐이었다(검정고시 계획 blur 판).
    // 그 가로 괘선은 표 위·아랫변이어야 한다 — 다른 세로 괘선도 거기서 끝난다. 표 가운데 행 괘선에서 멈추면 표 아래가 글로 풀렸다
    if (Math.abs(to - v[end]) >= minLen && along([...horizontals, ...lone], to, maxThick * 2).some(h => reach(h, v.at, maxThick))
      && verticals.some(o => o !== v && near(o[end], to, maxThick * 2))) v[end] = to
  }
  // 가로 외톨이 선은 세로 괘선 둘 이상과 만날 때만(표 안 행 경계) — 쪽 폭 회색 구역 나눔 띠는 표가 아니다(건축허가 서식 기운 판: 구역 사이 글이 표로 묶였다).
  // 두께 3px 까지 — 쪽 폭 굵은 회색 띠(표 위 구역 나눔)는 세로선과 만나도 행 경계가 아니다
  horizontals.push(...lone.filter(h => h.thick <= 3 && several(crossing(h, verticals, maxThick), 4)))

  // 표 위·아랫변과 머리글 아래의 굵은 선(두 줄 선)은 쪽이 0.2° 만 기울어도 띠 높이가 두께 상한을 넘어 빠지고, 머리글과 마지막 행이 표 밖으로
  // 나갔다(단체협약 휴가 일수 표: 두께 5px 가 10px 띠). 이미 찾은 행 괘선 둘 이상과 양 끝이 같고 세로 괘선과 만나는 것만 더한다.
  // 한쪽 조각만 찾은 선도 온 폭으로 채운다(머리글 아래 선의 왼쪽 38% 가 없어 "구분" 과 첫 행이 한 칸이 됐다)
  horizontals.push(...bands(rows, solid, Math.ceil(maxThick * BOLD_RATIO), SLOPE_TOL, false, true).filter(h => horizontals.filter(p => near(p.lo, h.lo, wide) && near(p.hi, h.hi, wide)).length >= 2
    && !along(horizontals, h.at, maxThick * 2).some(p => overlap(p, h) > len(h) * 0.9) && crossing(h, verticals, maxThick).length))

  const shortV = find(cols, { gap: Math.min(GAP_TOL_PX, solid.gap), min: px(BRIDGE_MIN_LENGTH_PT, 2) }).filter(v => len(v) + 1 < minLen)
  /** 세로선의 [위끝, 아래끝]에 닿는 가로선 */
  const tips = (v: Rule) => ENDS.map(e => horizontals.filter(h => near(h.at, v[e], tol + h.thick) && reach(h, v.at)))
  const long = [...verticals]
  add(verticals, shortV, v => {
    const [top, foot] = tips(v), column = along(long, v.at)
    // 칸 없는 구간 이름 행("총포괄손익"·"기타포괄손익")에 끊긴 열 괘선 — 그 사이 한 행 높이 값 행의 세로 조각은 최소 길이에 못 미쳐 빠졌고,
    // 행이 통째로 한 칸이 돼 값 9개가 한 줄 글로 뭉쳤다(감사보고서 연결자본변동표 "당기순손실"). 위아래 끝이 모두 가로 괘선 안쪽(양옆으로
    // 더 뻗은 행 괘선)에 닿고 같은 x 에 긴 세로 괘선(같은 열 선)이 위와 아래 모두 있는 조각만 — 조직도 작은 상자의 옆변은 위아래 가로변의
    // 끝이라 받지 않는다(여수·창원 계획 조직도가 칸으로 갈렸다). 칸 안 글자 획은 행 괘선 둘에 닿지 않는다
    if ([top, foot].every(hs => hs.some(h => within(h, v.at, tol * 3))) && column.some(p => p.hi <= v.lo + tol) && column.some(p => p.lo >= v.hi - tol)) return true
    // 같은 폭 두 가로 괘선을 잇는 짧은 세로선 — 최소 길이(20pt)에 못 미쳐 빠지던 조직도 연결선(과 상자 밑변 ↔ 팀 상자 윗변, 16pt)을 살린다.
    // 텍스트층 경로는 벡터 연결선으로 두 상자를 한 열 격자로 묶어 과 → 팀 순으로 읽는다(여수 업무계획 조직도) — 위아래 끝이 모두
    // 가로 괘선에 닿는 것만이라 칸 안 글자 획은 걸리지 않는다.
    // 같은 폭 상자끼리(위 가로선과 아래 가로선의 양끝이 같다) — 조직도 가로 막대에서 상자로 내린 선까지 살리면 조직도 전체가 한 표로 뭉친다.
    // 상자는 글 한 줄을 담을 폭(30pt) 이상이고 연결선은 상자 가로 가운데에 내린다(폭의 25% 안) — 겹친 네모 장식 그림 안 선은 가장자리에 붙는다
    // (학교 업무 매뉴얼 표지 그림)
    return top.some(p => foot.some(q => same(p, q) && len(p) >= BRIDGE_BOX_MIN_PT * scale && near(v.at, (p.lo + p.hi) / 2, len(p) * 0.25) && ENDS.every(e =>
      // 두 상자 사이 빈 틈이어야 한다 — 표 행은 양옆 세로 테두리가 그 사이를 지나가고, 행 높이에 꽉 찬 글자 획도 위아래 행 선에 닿는다
      // (미래전략포럼 개요 표 3열이 16열로 갈렸다)
      !has(verticals, { at: p[e], lo: p.at, hi: q.at })
      // 위 가로선은 닫힌 상자의 밑변(양끝 세로 테두리가 위에서 내려와 거기서 끝남), 아래 가로선은 닫힌 상자의 윗변(양끝 테두리가 거기서
      // 시작해 내려감)이어야 한다 — 테두리 없는 글 영역의 글자 획(가로로 긴 획)이 짧은 가로선으로 잡혀 그 사이를 이었다(web068 소속기관 줄)
      && along(verticals, p[e]).some(s => near(s.hi, p.at, wide) && s.lo < p.at - tol)
      && along(verticals, q[e]).some(s => near(s.lo, q.at, wide) && s.hi > q.at + tol))))
  })

  const dots = { gap: px(DOT_MAX_GAP_PT, 2), min: minLen, dash: px(DOT_MAX_DASH_PT, 2), period: DOT_MAX_PERIOD_PT * scale }
  const dotH = find(rows, dots), dotV = find(cols, dots), allH = [...horizontals, ...dotH], allV = [...verticals, ...dotV]
  // 가로 점선은 세로선 둘 이상과 만나야 한다 — 칸 오른쪽에 붙여 쓴 숫자 줄("333,500,000")의 둥근 획 위·아래가 점선 꼴로 잡혀 오른쪽
  // 세로선 하나에만 닿았다(관보 계속비 값 열마다 짧은 가로선 쌍 → 몇 열에만 행 경계가 생겨 값이 여러 행 걸친 칸에 쌓였다)
  // 기울어진 스캔에선 긴 점선이 조각나 세로선 하나에만 닿는다 — 숫자 줄 획(한 칸 폭)보다 긴 것(DOT_ONE_SIDE_MIN_PT)은 하나로도 받는다
  horizontals.push(...dotH.filter(a => { const met = crossing(a, allV); return several(met, tol) || met.length > 0 && len(a) >= DOT_ONE_SIDE_MIN_PT * scale }))
  verticals.push(...dotV.filter(a => crossing(a, allH).length))

  // 채움 경계는 표 괘선에 맞물린 것만 쓴다 — 머리 행 음영의 윗변·아랫변은 표 가로 괘선(세로 괘선과 만나는 것)과 폭(양 끝)이
  // 같고, 좌우 변은 그 가로선 끝점에, 칸 사이 흰 틈은 바로 위아래 본문 세로 괘선과 같은 x 에 선다. 칸 안에 놓인 단색
  // 로고·그림의 변은 어느 쪽도 아니다(kmcc-press 참여 기업 표: 로고 칸이 행·열을 쪼갰다 — 로고 밑줄은 잉크 선으로 잡히지만
  // 세로 괘선과 만나지 않는다)
  const inkV = [...verticals], ruleH = horizontals.filter(h => crossing(h, inkV).length)
  const [fillX, fillY] = fillEdges(luma, width, height, scale, slope), depth = px(FILL_MIN_DEPTH_PT)
  const fillH = fillX.filter(a => ruleH.some(p => same(p, a))), rest = fillX.filter(a => !fillH.includes(a))
  // 흰 틈으로 칸마다 가른 색 머리 띠는 윗변이 칸 조각으로 끊긴다(띠 위에 걸친 그림·흰 글자도 끊는다) — 같은 y 조각을 이은 범위가
  // 표 가로 괘선 폭 안에서 양 끝 FILL_CHAIN_END 안에 닿고 그 폭의 절반 이상을 덮으면 그 괘선 폭의 변 하나로 받는다
  // (pen-cyberbridge p3 주황 머리 "구분 | 일정 | 내용 | 비고" 윗변 4조각 — 받지 않아 머리 행이 표 밖 문단이 됐다)
  const chainEnd = px(FILL_CHAIN_END_PT)
  for (const at of new Set(rest.map(a => Math.round(a.at)))) {
    const row = rest.filter(a => Math.round(a.at) === at)
    for (const p of ruleH) {
      const on = row.filter(a => covers(p, a))
      if (on.length > 1 && on.some(a => a.lo <= p.lo + chainEnd) && on.some(a => a.hi >= p.hi - chainEnd)
        && on.reduce((n, a) => n + len(a), 0) >= len(p) * 0.5 && !has(fillH, { ...p, at })) fillH.push({ ...on[0], lo: p.lo, hi: p.hi })
    }
  }
  // 머리 띠 아랫변이 왼쪽 회색 열(색이 다른 칠)에서 끊겨 한쪽 끝만 표 괘선 끝에 닿는 것도 그 괘선 폭의 변이다 — 한 끝이 맞고
  // 폭의 70% 이상을 덮고, 안 맞는 끝이 칠한 열의 세로변(그 끝에서 아래로 내려가는 채움 세로변)에 닿을 때(비법인 지목별 토지 표: 진한 머리 띠
  // 아래 262–1498, 회색 첫 열 변 x=259 — 안 받아 머리 행과 첫 행이 한 칸이 됐다). 서식 칸 음영 변을 이어 칸을 쪼개지 않게 끝을 따진다
  for (const a of fillX) {
    const p = ruleH.find(p => ENDS.some(e => near(p[e], a[e])) && covers(p, a) && len(a) >= len(p) * 0.7)
    if (!p || has(fillH, a) || along(ruleH, a.at).length) continue
    const loose = near(p.lo, a.lo) ? a.hi : a.lo
    if (along(fillY, loose, wide).some(v => near(v.lo, a.at, wide) && len(v) >= depth * 4)) fillH.push({ ...a, lo: p.lo, hi: p.hi })
  }
  // 짙게 칠한 머리 열(감색 바탕 흰 글)의 행 경계는 흰 틈이라 잉크 괘선이 없다 — 칠한 칸 둘이 얇은 틈(FILL_GAP 2배 안)을 두고 위아래로 붙고, 두 변이
  // 같은 폭이며 양 끝이 세로선(잉크 괘선이나 칠한 열의 바깥 변)에 닿으면 틈 가운데를 행 경계로 본다(지역인재 합격자 표: 머리 열
  // "직군·직렬·직류·계·남자·여자" 가 한 칸에 몰렸다)
  const gap = px(FILL_GAP_PT, 2), sideV = [...inkV, ...fillY]
  const onV = (x: number, y: number) => along(sideV, x, wide).some(v => reach(v, y, wide))
  for (const a of fillX) {
    const b = fillX.find(b => b.at > a.at && b.at - a.at <= gap * 2 && same(a, b))
    if (!b || len(a) < tol * 4) continue
    const mid = { ...a, at: (a.at + b.at) / 2 }
    if (!onV(a.lo, mid.at) || !onV(a.hi, mid.at) || has(horizontals, mid)) continue
    // 본문 행 괘선 끝에 맞닿으면 괘선째 한 선으로 — 맞닿은 두 조각은 표 격자가 한 선으로 잇지 못한다
    const p = along(ruleH, mid.at, gap).find(p => near(p.lo, a.hi, tol * 3) || near(a.lo, p.hi, tol * 3)) ?? mid
    horizontals.push({ ...p, lo: Math.min(a.lo, p.lo), hi: Math.max(a.hi, p.hi) })
  }
  // 칠한 칸 변이 본문 행 괘선 끝에 맞닿고(흰 틈 위아래, 괘선 y ± FILL_GAP) 다른 끝이 세로선에 닿아도 그 괘선을 잇는다 — 칠한 칸 옆이 연한 칠이라
  // 위 짝 변의 끝이 세로선에 안 닿는 행(합격자 표 "남자" 위).
  // 틈 조각만 따로 넣으면 격자가 맞닿은 두 조각을 한 선으로 잇지 못해 칠한 열 칸이 행마다 갈리지 않았다 — 괘선째 늘인 한 선으로
  for (const p of ruleH) for (const [e, o] of [["lo", "hi"], ["hi", "lo"]] as const) {
    const a = along(fillX, p.at, gap).find(a => near(a[o], p[e], tol * 3) && len(a) >= tol * 4)
    if (a && onV(a[e], p.at) && !has(horizontals, { ...p, [e]: a[e], [o]: p[e] })) horizontals.push({ ...p, [e]: a[e] })
  }
  horizontals.push(...fillH)

  const edgeH = [...ruleH, ...fillH]
  for (const a of fillY) {
    // 머리 띠 바로 아래가 열 괘선 없는 통칸 행(절 제목 행)이면 본문 세로 괘선은 한 행 아래에서 시작한다 — 띠 아랫변과 폭이 같은 바로 다음
    // 가로 괘선에서 같은 x 의 세로 괘선이 시작하면 같은 열 경계다. 그 사이에 다른 가로선이 없고 띠 높이의 세 배 안일 때만(다른 표의 괘선과
    // 우연히 x 가 맞는 것을 막는다). cbe 2쪽 "구분 | 페이지 | 주요 내용" 아래 "제2절 …" 행: 띠 안 구분선이 버려져 머리 행과 통칸 행이 표 밖으로 나왔다
    const start = () => {
      const foot = along(edgeH, a.hi, wide).find(h => within(h, a.at))
      const below = foot && horizontals.filter(h => h.at > foot.at + wide && within(h, a.at)).sort((p, q) => p.at - q.at)[0]
      return below && ruleH.includes(below) && below.at - foot.at <= len(a) * 3 && same(below, foot) ? below.at : NaN
    }
    // 머리 띠와 본문 사이 굵은 괘선(1pt)만큼은 떨어져도 같은 열 경계다 (pen-cyberbridge p3 띠 아래끝 → 세로 괘선 위끝 7px).
    // 그런 띠 안 구분선은 띠 높이를 다 긋는다 — 띠 가장자리 블록에서 짧아진 위끝을 띠 윗변에 잇는다(안 이으면 머리 행이 한 칸).
    // 아래끝을 세로 괘선 위끝까지 늘이지는 않는다 — 3° 기울인 cbe 2쪽에서 위아래 두 표가 한 격자로 용접됐다
    if (along(inkV, a.at).some(p => overlap(p, a) >= -wide || near(p.lo, start(), wide))) {
      verticals.push({ ...a, lo: Math.min(a.lo, ...edgeH.filter(h => reach(h, a.at) && h.at >= a.lo - depth).map(h => h.at)) })
    // 칠한 열(회색 첫 열)의 오른쪽 변 — 위끝·아래끝이 둘 다 받은 표 가로선 안에 닿고, 그 사이 표 괘선을 하나 넘게 가로질러
    // 여러 행에 걸치면 열 경계다. 머리 띠 한 행 안의 밝은 줄(본문 세로 괘선과 x 가 안 맞는)은 아니다
    } else if (edgeH.some(p => ENDS.some(e => near(p[e], a.at)) && reach(a, p.at))
      || ENDS.every(e => along(edgeH, a[e], wide).some(p => within(p, a.at))) && ruleH.some(p => within(a, p.at, wide) && within(p, a.at))) verticals.push(a)
  }
  // 머리 띠 안의 짧은 칸 구분선 — 띠 아래 겹줄 틈에서 아래 세로 괘선과 끊겨 최소 길이에 못 미쳤다. 위끝·아래끝이 가로 괘선에 닿고 바로 아래에서
  // 같은 x 의 세로 괘선이 시작하면 그 열 경계다(검정고시 계획 과목 표: 노란 머리 행의 회색 구분선 15pt — 안 받으면 머리 글이 한 칸에 몰렸다)
  add(verticals, shortV, v => tips(v).every(hs => hs.length)
    && along(verticals, v.at).some(p => p.lo >= v.hi - tol && p.lo <= v.hi + tol * 3 && len(p) + 1 >= minLen))
  // 한 행 높이(20pt 미만)만 긋는 칸 구분선 — 서식 "성명 │ (빈칸) │ 주민등록번호 │ (빈칸)" 의 값 칸 세로선이 행 높이 18pt 라 빠져 한 칸에 몰렸다
  // (대리인선임허가신청서). 위끝·아래끝이 실선 가로 괘선 잉크에 이어 붙고 그 두 가로선이 양옆으로 이어지며, 같은 행을 양옆에서 다 긋는 세로 괘선
  // 사이에 있을 때만. 행 높이에 꽉 찬 글자 획(미래전략포럼 개요 표 — 점선 행)과 가르려고 선 양옆 칸 여백(ROW_DIVIDER_MARGIN_PT)에 잉크가 없어야 한다 —
  // 글자 획은 같은 글자의 가로 획이 붙는다
  const margin = px(ROW_DIVIDER_MARGIN_PT, 2)
  /** 자리의 열 — 두 열 가운데면 dir 쪽 열이라 좌우가 같은 거리를 본다 */
  const column = (at: number, dir: number) => dir * Math.round(dir * at)
  /** 선 v 의 높이에서 dir 쪽으로 from~to 화소 떨어진 열들의 잉크 수 */
  const inkBeside = (v: Rule, dir: number, from: number, to: number) => {
    let n = 0
    for (let y = v.lo + tol; y <= v.hi - tol; y++) for (let d = from; d <= to; d++) if (ink[y * width + column(v.at, dir) + dir * d]) n++
    return n
  }
  add(verticals, shortV, v => len(v) + 1 >= px(ROW_DIVIDER_MIN_PT)
    && tips(v).every(hs => hs.some(h => !dotH.includes(h) && within(h, v.at, wide) && reach(v, h.at, 1)))
    && [-1, 1].every(dir => {
      const side = verticals.filter(p => covers(p, v) && (p.at - v.at) * dir > tol).sort((p, q) => (p.at - q.at) * dir)[0]
      const half = Math.ceil(v.thick / 2) + 1
      // 양쪽 칸에 글이 있어야 한다 — 빈 칸을 가르는 선은 글 배치를 바꾸지 않고 열만 늘려, 서식 표가 성긴 산문 격자로 풀렸다(대리인선임허가신청서)
      // (그 칸은 여백의 네 배보다 넓어 여백 열이 쪽 밖으로 나가지 않는다)
      return side && inkBeside(v, dir, half, half + margin - 1) <= margin * (len(v) + 1 - wide) * 0.05
        && inkBeside(v, dir, margin * 2, (column(side.at, dir) - column(v.at, dir)) * dir - margin * 2) >= Math.max(4, Math.round(scale * scale * 2))
    }))

  // Faint internal rules are evidence only when enclosed by an existing dark
  // frame and repeated across both axes. Do not brighten the whole page's grid.
  const frames: Array<{ x: Span; y: Span; open: boolean }> = []
  const broad = horizontals.filter(a => len(a) >= minLen * 3)
  for (const a of broad) for (const b of horizontals.slice(horizontals.indexOf(a) + 1)) {
    if (frames.length >= MAX_FRAMES || !same(a, b)) continue
    const y = { lo: Math.min(a.at, b.at), hi: Math.max(a.at, b.at) }
    if (len(y) >= minLen * 2 && ENDS.every(e => has(verticals, { at: a[e], ...y }))) frames.push({ x: a, y, open: false })
  }
  // 옆 테두리 없는 표: 진한 안쪽 세로선의 위·아래 끝에 같은 폭 가로 괘선이 있고 그 사이 같은 폭 가로 괘선이 넷 이상이면 틀로 본다.
  // 스캔 판에서 0.12mm 괘선이 흐려져(휘도 ~223) 시험일정표 "구분│일자" 열이 합쳐졌다(검정고시 계획 2쪽)
  for (const a of broad) {
    if (frames.length >= MAX_FRAMES) break
    const twins = horizontals.filter(b => same(a, b))
    const y = inkV.filter(v => within(a, v.at) && near(v.lo, a.at)).map(v => ({ lo: a.at, hi: along(twins, v.hi)[0]?.at ?? NaN }))
      .find(y => len(y) >= minLen * 2 && twins.filter(h => reach(y, h.at)).length >= 4)
    if (y && !frames.some(f => same(f.y, y))) frames.push({ x: a, y, open: true })
  }
  const dark = verticals.length
  if (frames.length) {
    const [faintRows, faintCols] = pieces(faint, spots, width, height), hs = find(faintRows, solid), vs = find(faintCols, solid)
    let vsOpen: Rule[] = []
    if (frames.some(f => f.open)) {
      // 열린 틀은 좌우 3px 보다 12 이상 어두운 옅은 픽셀만 세로선 후보로. 연한 색 머리 띠가 통째로 옅은 잉크라 열 괘선이 띠에 묻혀 굵은 덩어리로 버려졌다
      for (const p of spots) if (p % width < 3 || p % width + 3 >= width || luma[p] + 12 > Math.min(luma[p - 3], luma[p + 3])) faint[p] = 0
      vsOpen = find(pieces(faint, spots, width, height)[1], solid)
    }
    for (const f of frames) {
      // 열린 틀의 행 괘선은 틀 끝이나 틀을 가로지르는 진한 열 괘선에서 시작·끝나도 된다. 병합된 첫 열 옆 칸만 가르는 옅은 행 괘선(미래전략포럼 개요 스캔 판)
      const innerH = hs.filter(h => within(f.y, h.at) && ENDS.every(e => near(h[e], f.x[e]) || f.open && has(inkV, { at: h[e], ...f.y })))
      const innerV = (f.open ? vsOpen : vs).filter(v => within(f.x, v.at) && same(v, f.y))
      // 진한 안쪽 세로선이 틀을 다 가로지르는 것도 열 근거다 — 쪽을 넘는 표는 바닥 괘선이 옅어 틀 아래끝이 안쪽 가로선이고 세로선은
      // 그 아래로 이어진다(약품 이상사례 표: 왼쪽 이름 칸 행 구분선이 밝기 211 로 옅어 이름 다섯이 한 칸에 몰렸다). 옅은 세로선은 틀에 맞는 것만 더한다 —
      // 음영 머리 띠의 옅은 자국이 걸친 머리 칸("제6(당)기")을 갈랐다(회계표)
      if (innerH.length < 3 || !innerV.length && !inkV.some(v => within(f.x, v.at) && covers(v, f.y))) continue
      add(horizontals, innerH)
      add(verticals, innerV)
    }
  }
  const toPx = (list: Rule[], vertical = false): PxSegment[] => list.map(({ at, lo, hi, thick, ...rest }) =>
    ({ ...(vertical ? { x1: at, y1: lo, x2: at, y2: hi } : { x1: lo, y1: at, x2: hi, y2: at }), thicknessPx: thick, ...rest }))
  const out = toPx(verticals, true)
  return { horizontals: toPx(horizontals), verticals: out, ...(out.length > dark && { cellDividers: out.slice(dark) }) }
}

const median = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1]

/** 히스토그램의 최빈 휘도 = 바탕 밝기 (같으면 흰색 255 가 먼저, 그다음은 어두운 쪽) */
const mode = (hist: Uint32Array) => hist.reduce((m, n, v) => n > hist[m] ? v : m, 255)

/**
 * 채움 영역의 바깥 경계 선 (FILL_* 주석) — [가로 변, 세로 변]. 채움 경계는 칸 크기 단위라 해상도가 필요 없어 k×k(≈1pt) 블록으로 줄여 본다 —
 * 블록 휘도는 가장 밝은 픽셀(칸 사이 1~3px 흰 틈이 채움에 묻히지 않게). 찾은 선은 원래 픽셀 좌표로 되돌린다
 */
function fillEdges(page: Uint8Array, width: number, height: number, scale: number, slope: number): Rule[][] {
  const k = Math.max(1, Math.round(scale)), w = Math.floor(width / k), h = Math.floor(height / k), n = w * h
  const luma = new Uint8Array(n), hist = new Uint32Array(256), tint = new Uint8Array(n), div = new Uint8Array(n), spots: number[] = []
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
    const from = (y * width + x) * k
    let max = page[from]
    for (let by = 0; by < k && max < 255; by++) for (let i = from + by * width; i < from + by * width + k; i++) if (page[i] > max) max = page[i]
    hist[luma[p] = max]++
    if (max < 255 || luma[p - FILL_DIV_SIDE] < 255) spots.push(p) // 채움이거나 채움 오른쪽의 밝은 줄일 수 있는 블록
  }
  const bg = mode(hist) - FILL_DELTA
  for (const p of spots) {
    const x = p % w, side = Math.max(luma[p - FILL_DIV_SIDE], luma[p + FILL_DIV_SIDE])
    if (luma[p] < bg) tint[p] = 1
    if (side < bg && side + FILL_DIV_DELTA <= luma[p] && x >= FILL_DIV_SIDE && x < w - FILL_DIV_SIDE) div[p] = 1
  }
  const depth = Math.max(2, Math.round(FILL_MIN_DEPTH_PT * scale / k)), link = { gap: GAP_TOL_PX, min: Math.round(FILL_MIN_LENGTH_PT * scale / k) }
  const c = (v: number) => v * k + (k - 1) / 2, toPage = (s: Rule): Rule => ({ at: c(s.at), lo: c(s.lo), hi: c(s.hi), thick: 1 })
  // 안쪽으로 depth 넘게 이어지는 채움 조각의 바깥 끝이 경계다 — 차례로 위 변·아래 변(세로 조각의 양 끝), 왼 변·오른 변(가로 조각의 양 끝)
  const inside = pieces(tint, spots, w, h), out: Rule[][] = [[], []]
  for (const axis of [0, 1]) for (const end of [0, 1]) {
    const edge = new Uint8Array(n), cell = (line: number, pos: number) => axis ? pos * w + line : line * w + pos
    inside[1 - axis].forEach((seg, pos) => {
      for (let i = 0; i < seg.length; i += 2) if (seg[i + 1] - seg[i] + 1 >= depth) edge[cell(seg[i + end], pos)] = 1
    })
    for (const s of bands(pieces(edge, spots, w, h)[axis], link, 1, slope)) {
      // 경계 안쪽 depth/2 지점의 휘도가 고른지 — 사진·도안 탈락
      const line = Math.round(s.at) + (end ? -1 : 1) * (depth >> 1)
      const vals = Array.from({ length: len(s) + 1 }, (_, i) => luma[cell(line, s.lo + i)]), med = median(vals)
      if (vals.filter(v => Math.abs(v - med) <= FILL_FLAT_TOL).length >= vals.length * FILL_FLAT_RATIO) out[axis].push(toPage(s))
    }
  }
  // 밝은 줄이 블록 경계에 걸치면 두 블록에 나뉘어 담긴다(cbe 2쪽 "페이지 | 주요 내용": 픽셀 653·654 가 208·222, 블록 217·218) — 두 블록 폭까지 받는다
  out[1].push(...bands(pieces(div, spots, w, h)[1], link, 2, slope).map(toPage))
  return out
}

/** 축 하나의 구간 (양 끝 포함) */
interface Span { lo: number; hi: number }
/** 선 하나 — 가로선이면 at 이 y 이고 lo~hi 가 x 범위, 세로선이면 그 반대 */
interface Rule extends Span { at: number; thick: number; isolated?: true }

const len = (s: Span) => s.hi - s.lo
/** 두 구간이 겹친 길이 (떨어져 있으면 음수) */
const overlap = (a: Span, b: Span) => Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo)

/** 마스크의 잉크 조각 — 줄마다 [시작, 끝, 시작, 끝, …]. 앞이 가로(행마다 x), 뒤가 세로(열마다 y). 잉크는 spots 에만 있다 */
function pieces(mask: Uint8Array, spots: number[], width: number, height: number) {
  const lines = (n: number) => Array.from({ length: n }, (): number[] => []), rows = lines(height), cols = lines(width), top = new Int32Array(width)
  for (const p of spots) {
    if (!mask[p]) continue
    const x = p % width, y = (p - x) / width
    if (!x || !mask[p - 1]) rows[y].push(x)
    if (x === width - 1 || !mask[p + 1]) rows[y].push(x)
    if (!mask[p - width]) top[x] = y
    if (!mask[p + width]) cols[x].push(top[x], y)
  }
  return [rows, cols]
}

/** 조각을 런으로 잇는 규칙 — 틈 gap 까지 잇고 min 이상만. dash·period 가 있으면 점선(DOT_* 주석) */
interface Link { gap: number; min: number; dash?: number; period?: number }

function linkRuns(seg: number[], { gap, min, dash = Infinity, period }: Link): Span[] {
  const out: Span[] = []
  for (let i = 0, s = 0; i <= seg.length; i += 2) {
    const long = seg[i + 1] - seg[i] >= dash
    if (!long && (i === s || seg[i] - seg[i - 1] - 1 <= gap)) continue
    if (seg[i - 1] - seg[s] + 1 >= min && (!period || isDotted(seg.slice(s, i), period))) out.push({ lo: seg[s], hi: seg[i - 1] })
    s = long ? i + 2 : i
  }
  return out
}

function isDotted(c: number[], maxPeriod: number): boolean {
  /** 조각 끝점 사이 거리의 가운데값 — i 번째 끝점부터 하나씩 건너 back 앞의 끝점까지 */
  const typical = (i: number, back: number) => {
    const gaps: number[] = []
    for (; i < c.length; i += 2) gaps.push(c[i] - c[i - back])
    return median(gaps)
  }
  return c.length >= DOT_MIN_COUNT * 2 && (typical(2, 2) <= maxPeriod || typical(1, 1) + 1 >= 1.5 * (typical(2, 1) - 1))
}

/** 열린 띠 — first 줄부터 줄마다 런 하나 */
interface Band extends Span { first: number; runs: Span[] }

/** 이웃한 줄의 런을 띠로 묶고 두께로 거른다. alone 은 직전 줄의 런과 견주고 위아래가 다 빈 띠만 낸다. bold 는 기운 굵은 선도
 *  넓이 ÷ 길이로 잰다(가운데 행이 길이를 다 채워도) */
function bands(lines: number[][], link: Link, maxThick: number, slope: number, alone?: boolean, bold?: boolean): Rule[] {
  const out: Rule[] = []
  let open: Band[] = []
  /** 그 줄에서 띠 자리(세 화소마다)가 잉크로 찼는가 */
  const inky = (b: Band, seg: number[] = []) => {
    let dark = 0, total = 0
    for (let pos = b.lo, i = 0; pos <= b.hi; pos += 3, total++) {
      while (seg[i + 1] < pos) i += 2
      if (seg[i] <= pos) dark++
    }
    return dark / total >= SURROUND_INK_RATIO
  }
  const close = (b: Band) => {
    // 두께는 띠 높이다. 기운 선만 넓이 ÷ 길이로 잰다 — 원근을 편 사진은 가는 괘선이 쪽 폭에 걸쳐 몇 화소 기울어 남아(괴산 예산서 원근 판 1,200px 에
    // 4~6px) 높이로 재면 행 괘선을 모두 버렸다. 굵은 띠(수능 지문 상자 변 5~6px)는 가운데 행들이 길이를 다 채워 SLOPE_MAX_ROW 에 걸린다
    const height = b.runs.length, span = len(b) + 1, last = b.first + height - 1
    const sloped = height > maxThick && height <= maxThick + span * slope && (bold || b.runs.every(r => len(r) + 1 < span * SLOPE_MAX_ROW))
    const thick = sloped ? Math.ceil(b.runs.reduce((n, r) => n + len(r) + 1, 0) / span) : height
    // 위아래가 다 찬 띠는 채운 영역 안 슬리버다. alone 은 한쪽만 차도(사진·그림·칠한 띠의 변) 버린다
    if (thick <= maxThick && [b.first - 2, last + 2].filter(line => inky(b, lines[line])).length < (alone ? 1 : 2)) {
      out.push({ at: (b.first + last) / 2, lo: b.lo, hi: b.hi, thick })
    }
  }
  ;[...lines, []].forEach((seg, line) => {
    const runs = linkRuns(seg, link)
    open = open.filter(b => {
      // alone 이 띠 합집합과 견주면 괘선에 맞붙은 칠한 열(감색 머리 칸)이 괘선 띠에 붙고, 그 띠가 아래 행 괘선까지 차례로 삼켜 두꺼운 띠로
      // 버려졌다(지역인재 합격자 표 행 괘선). 길이가 절반도 안 되는 런(칠한 칸·글자)은 다른 띠다
      const prev = alone ? b.runs[b.runs.length - 1] : b
      const run = runs.find(r => {
        const short = Math.min(len(prev), len(r)) + 1
        return overlap(prev, r) + 1 >= short * BAND_OVERLAP_RATIO && (!alone || short * 2 > Math.max(len(prev), len(r)))
      })
      if (!run) { close(b); return false }
      runs.splice(runs.indexOf(run), 1)
      b.runs.push(run)
      b.lo = Math.min(b.lo, run.lo)
      b.hi = Math.max(b.hi, run.hi)
      return true
    })
    open.push(...runs.map(r => ({ ...r, first: line, runs: [r] })))
  })
  return out
}

/**
 * 픽셀 선분 → PDF pt LineSegment (bottom-up, classifyAndAdd 규약:
 * 수평선 y1==y2·x1<x2, 수직선 x1==x2·y1<y2).
 */
export function rulingToPdfLines(ruling: RulingLines, scale: number, pdfHeight: number): { horizontals: LineSegment[]; verticals: LineSegment[] } {
  const toPt = (x1: number, y1: number, x2: number, y2: number, thick: number) =>
    ({ x1: x1 / scale, y1: pdfHeight - y1 / scale, x2: x2 / scale, y2: pdfHeight - y2 / scale, lineWidth: thick / scale })
  return {
    horizontals: ruling.horizontals.map(s => { const y = (s.y1 + s.y2) / 2; return toPt(Math.min(s.x1, s.x2), y, Math.max(s.x1, s.x2), y, s.thicknessPx) }),
    verticals: ruling.verticals.map(s => { const x = (s.x1 + s.x2) / 2; return toPt(x, Math.max(s.y1, s.y2), x, Math.min(s.y1, s.y2), s.thicknessPx) }),
  }
}
