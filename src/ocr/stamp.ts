/**
 * 스캔한 쪽에 찍힌 붉은 도장(직인·간인). 도장 글씨는 인쇄체 모델이 읽지 못해 여백에 "B"·"래"·"에에널" 같은 조각이 끼고, 본문에 겹친 도장은 그 줄의
 * 글자를 망가뜨린다. 붉은 잉크 덩어리의 크기·테두리로 자리를 찾고(findStamps), 읽히는 붉은 글씨(제목·배지·접수 도장)를 뺀 뒤(readsAsText), 남은
 * 자리만 붉은 잉크를 뺀 래스터를 만든다(withoutStamps)
 */
import type { Box } from "./crop.js"
import type { OcrItem } from "./engine-params.js"

/** 빨강 채널 자리: PDF 쪽 래스터는 청·적 순서를 바꿔 읽는다(pdf-ocr) */
export type RedAt = 0 | 2
/** 붉은 잉크: 주황(로고·강조 띠)은 초록이 파랑보다 뚜렷이 높아 빠진다. least 는 빨강이 초록보다 높은 정도 */
const isRed = (px: Uint8Array, p: number, at: RedAt, least = 40): boolean => {
  const r = px[p + at], g = px[p + 1], b = px[p + 2 - at]
  return r - g >= least && r - b >= least / 2 && b >= g - 45
}
/** 흐리게 찍힌 잉크. 도장의 모양은 이것까지 보고, 꽉 찬 면인지는 진한 잉크로만 본다 */
const FAINT_RED = 24

/** 도장 한 변의 길이(mm). 간인은 쪽 가장자리에서 잘려 폭이 좁다 */
const MIN_SIDE = 6, MIN_LONG_SIDE = 9, MAX_SIDE = 45

/** 쪽 래스터에서 도장 자리들. scale 은 px/pt */
export function findStamps(rgba: Uint8Array, width: number, height: number, scale: number, at: RedAt = 0): Box[] {
  const mm = scale * 72 / 25.4, cell = Math.max(2, Math.round(mm / 2)), cw = Math.ceil(width / cell), ch = Math.ceil(height / cell)
  const red = new Uint16Array(cw * ch), deep = new Uint16Array(cw * ch)
  let total = 0
  for (let y = 0, p = 0; y < height; y++) {
    const row = Math.floor(y / cell) * cw
    for (let x = 0; x < width; x++, p += 4) if (isRed(rgba, p, at, FAINT_RED)) {
      const c = row + Math.floor(x / cell)
      red[c]++
      if (isRed(rgba, p, at)) { deep[c]++; total++ }
    }
  }
  if (total < (MIN_SIDE * mm) ** 2 / 10) return []
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < cw && y < ch && red[y * cw + x] >= cell * cell * 0.15
  // 획 사이(1.5mm 안쪽)를 건너 이은 덩어리
  const seen = new Uint8Array(cw * ch), out: Box[] = [], reach = 3
  for (let s = 0; s < red.length; s++) {
    if (seen[s] || !on(s % cw, Math.floor(s / cw))) continue
    const cells = [s]
    seen[s] = 1
    for (let i = 0; i < cells.length; i++) {
      const cx = cells[i] % cw, cy = Math.floor(cells[i] / cw)
      for (let y = cy - reach; y <= cy + reach; y++) for (let x = cx - reach; x <= cx + reach; x++) {
        if (on(x, y) && !seen[y * cw + x]) { seen[y * cw + x] = 1; cells.push(y * cw + x) }
      }
    }
    const xs = cells.map(c => c % cw), ys = cells.map(c => Math.floor(c / cw)), x0 = min(xs), y0 = min(ys), w = max(xs) + 1 - x0, h = max(ys) + 1 - y0
    const [sw, sh] = [w * cell / mm, h * cell / mm]
    if (Math.min(sw, sh) < MIN_SIDE || Math.max(sw, sh) < MIN_LONG_SIDE || Math.max(sw, sh) > MAX_SIDE) continue
    const ink = cells.reduce((n, c) => n + deep[c], 0) / (w * h * cell * cell), filled = cells.length / (w * h)
    // 로고·배지는 꽉 찬 면이라 칸이 통째로 붉다(실제 도장 369곳은 칸의 0.48 이하). 본문에 겹친 도장은 글자에 가려 0.174 까지 성기다
    if (ink > 0.62 || filled < 0.17 || cells.filter(c => deep[c] >= cell * cell * 0.9).length > cells.length * 0.52 || !framed(cells, cw, x0, y0, w, h, cell / mm, filled < 0.3)) continue
    if (!inkColor(rgba, width, { x: x0 * cell, y: y0 * cell, w: Math.min(width - x0 * cell, w * cell), h: Math.min(height - y0 * cell, h * cell) }, at)) continue
    // 한쪽이 흐리게 찍힌 도장은 진한 절반만 덩어리가 된다. 도장은 정사각에 가까우니 짧은 변을 긴 변만큼 넓혀 흐린 쪽까지 든다
    const dx = 1 + Math.max(0, h - w), dy = 1 + Math.max(0, w - h), x = Math.max(0, (x0 - dx) * cell), y = Math.max(0, (y0 - dy) * cell)
    out.push({ x, y, w: Math.min(width, (x0 + w + dx) * cell) - x, h: Math.min(height, (y0 + h + dy) * cell) - y })
  }
  return out
}

/** 인주 색인가. 사진·캐릭터 그림의 붉은 면은 어두운 화소가 섞여 빨강 값 아래 10% 가 낮고(실제 도장 369곳은 115 이상), 살색·자주색 로고는
 *  파랑과 초록의 차이가 크다(도장은 중앙값 -22~30) */
function inkColor(rgba: Uint8Array, width: number, { x, y, w, h }: Box, at: RedAt): boolean {
  const reds: number[] = [], tints: number[] = []
  for (let r = y; r < y + h; r++) for (let p = (r * width + x) * 4, end = p + w * 4; p < end; p += 4) {
    if (isRed(rgba, p, at)) { reds.push(rgba[p + at]); tints.push(rgba[p + 2 - at] - rgba[p + 1]) }
  }
  const part = (v: number[], k: number) => v.sort((a, b) => a - b)[Math.floor(v.length * k)] ?? 0, tint = part(tints, 0.5)
  return part(reds, 0.1) >= 105 && tint >= -25 && tint <= 32
}

/** 붉은 잉크만 남긴 조각과 그 안의 도장 자리 */
export interface StampInk { rgba: Uint8Array; width: number; height: number; at: Box }

/** 도장 자리와 양옆에서 붉은 잉크만 남긴 조각. 겹친 본문은 빠지고, 붉은 글씨의 일부가 걸린 것이면 그 줄이 통째로 든다 */
export function stampInk(rgba: Uint8Array, width: number, height: number, stamp: Box, scale: number, red: RedAt = 0): StampInk {
  const mm = scale * 72 / 25.4, side = Math.round(40 * mm), pad = Math.round(4 * mm), x = Math.max(0, stamp.x - side), y = Math.max(0, stamp.y - pad)
  const w = Math.min(width, stamp.x + stamp.w + side) - x, h = Math.min(height, stamp.y + stamp.h + pad) - y, out = new Uint8Array(w * h * 4).fill(255)
  for (let r = 0, q = 0; r < h; r++) for (let c = 0, p = ((y + r) * width + x) * 4; c < w; c++, p += 4, q += 4) {
    if (isRed(rgba, p, red)) out.set(rgba.subarray(p, p + 3), q)
  }
  return { rgba: out, width: w, height: h, at: { ...stamp, x: stamp.x - x, y: stamp.y - y } }
}

/** 이보다 큰 글자(mm)는 직인의 글자일 수 있다. 도장 자리에 걸린 붉은 글씨(배지·접수 도장·서식의 "인")는 3~7mm 였다 */
const SEAL_LETTER = 7
/** 도장 테두리로 보고 잉크를 셀 때 빼는 가장자리(mm) */
const SEAL_EDGE = 2

/**
 * 조각에서 읽은 줄 가운데 도장 자리에 걸친 확실한 글이 있으면 도장이 아니라 붉은 글씨다. 서식의 도장 표시 "인" 한 글자도 글이다.
 * 글자가 큰 줄뿐이면 테두리 안의 잉크를 읽은 줄이 거의 다 덮어야 글이다. "대외비"·"긴급" 도장은 다 덮고, 네모 직인은 획이 곧은 한 줄만 읽혀
 * ("노동조합위원장인" 의 "원장인") 0.29~0.73 만 덮는다. 종전엔 그런 직인을 글로 보고 붉은 잉크를 남겨 겹친 본문 줄이 빠졌다 (#499)
 */
export function readsAsText(items: OcrItem[], crop: StampInk, scale: number): boolean {
  const { at } = crop, mm = scale * 72 / 25.4, sure = items.filter(it => it.confidence >= 0.9)
  const texts = sure.filter(it => (it.text.trim() === "인" || (it.text.match(/[가-힣\d]/g) ?? []).length >= 2 || (it.text.match(/[A-Za-z]/g) ?? []).length >= 4)
    && Math.min(it.x + it.w, at.x + at.w) > Math.max(it.x, at.x) && Math.min(it.y + it.h, at.y + at.h) > Math.max(it.y, at.y))
  return texts.some(it => it.h < SEAL_LETTER * mm) || (texts.length > 0 && inkCovered(crop, sure, SEAL_EDGE * mm) >= 0.85)
}

/** 도장 자리의 붉은 잉크(가장자리 edge 를 뺀 안쪽)에서 읽은 줄이 덮는 비율 */
function inkCovered({ rgba, width, height, at }: StampInk, items: OcrItem[], edge: number): number {
  const xs: number[] = [], ys: number[] = []
  for (let y = Math.max(0, at.y); y < Math.min(height, at.y + at.h); y++) for (let x = Math.max(0, at.x); x < Math.min(width, at.x + at.w); x++) {
    if (rgba[(y * width + x) * 4 + 1] < 255) { xs.push(x); ys.push(y) }
  }
  const [x0, x1, y0, y1] = [min(xs) + edge, max(xs) - edge, min(ys) + edge, max(ys) - edge]
  let ink = 0, read = 0
  xs.forEach((x, i) => {
    const y = ys[i]
    if (x <= x0 || x >= x1 || y <= y0 || y >= y1) return
    ink++
    if (items.some(it => x >= it.x && x <= it.x + it.w && y >= it.y && y <= it.y + it.h)) read++
  })
  return ink ? read / ink : 0
}

const min = (v: number[]) => v.reduce((a, b) => Math.min(a, b)), max = (v: number[]) => v.reduce((a, b) => Math.max(a, b))

/** 덩어리가 네모나 둥근 테두리를 둘렀나. sparse: 속이 성기다 — 네 변이 다 이어졌으면 붉은 줄로 친 상자다 */
function framed(cells: number[], cw: number, x0: number, y0: number, w: number, h: number, mm: number, sparse: boolean): boolean {
  const left = new Array<number>(h).fill(Infinity), right = new Array<number>(h).fill(Infinity), top = new Array<number>(w).fill(Infinity), bottom = new Array<number>(w).fill(Infinity)
  const sectors = new Array<number>(24).fill(0), [cx, cy] = [(w - 1) / 2, (h - 1) / 2]
  for (const c of cells) {
    const x = c % cw - x0, y = Math.floor(c / cw) - y0
    left[y] = Math.min(left[y], x); right[y] = Math.min(right[y], w - 1 - x); top[x] = Math.min(top[x], y); bottom[x] = Math.min(bottom[x], h - 1 - y)
    const k = Math.floor((Math.atan2(y - cy, x - cx) / Math.PI + 1) * 12) % 24
    sectors[k] = Math.max(sectors[k], Math.hypot(x - cx, y - cy))
  }
  const near = 1.5 / mm, sides = [left, right, top, bottom].map(side => side.filter(d => d <= near).length / side.length), r = Math.max(w, h) / 2
  if (sparse && sides.every(v => v >= 0.8)) return false
  // 잉크가 고르지 않은 도장은 한두 변이 끊겨 있다
  return sides.filter(v => v >= 0.5).length >= 3 || sides.filter(v => v >= 0.7).length >= 2 || (Math.min(w, h) >= r * 1.7 && sectors.filter(d => d >= r * 0.82 && d <= r * 1.1).length >= 20)
}

/** 붉은 잉크에 덮인 검은 글자 획의 빨강 값 상한 */
const DARK = 110
/** 도장 자리의 회색 얼룩을 종이로 보는 밝기 */
const GHOST = 200

/** 도장 자리의 붉은 잉크를 종이 색으로 바꾼 래스터. 잉크 아래 비친 검은 글자는 빨강 성분이 낮아 그대로 남는다 */
export function withoutStamps(rgba: Uint8Array, width: number, stamps: Box[], at: RedAt = 0): Uint8Array {
  const out = rgba.slice()
  for (const { x, y, w, h } of stamps) {
    const each = (f: (p: number) => void) => { for (let r = y; r < y + h; r++) for (let p = (r * width + x) * 4, end = p + w * 4; p < end; p += 4) f(p) }
    const hist = new Uint32Array(256)
    let n = 0
    each(p => { if (isRed(rgba, p, at)) { hist[rgba[p + at]]++; n++ } })
    // 진하게 묻은 잉크의 빨강 값 — 이만큼은 종이로 본다. 더 어두운 화소는 글자에 겹친 자리다
    let level = 0
    for (let acc = 0; level < 255 && (acc += hist[level]) < n * 0.25;) level++
    level = Math.max(150, level)
    each(p => {
      // 글자 획(어두운 화소)은 그대로 두고 잉크 값까지를 종이 색까지로 편다 — 통째로 밝히면 겹친 글자가 가늘어져 "합원의" 가 깨졌다. 붉은 기가
      // 없는 옅은 회색은 압축으로 번진 잉크 얼룩이라("제정-") 함께 편다
      const v = rgba[p + at], red = v - rgba[p + 1] >= 6 && rgba[p + 2 - at] >= rgba[p + 1] - 45, top = red ? level : GHOST
      out[p] = out[p + 1] = out[p + 2] = v <= DARK ? v : Math.min(255, Math.round(DARK + (v - DARK) * (255 - DARK) / (top - DARK)))
    })
  }
  return out
}

/** 글의 폭을 글자 크기 단위로 어림한 값. 한글·한자는 한 자, 숫자·영문·부호·공백은 반 자 */
const emWidth = (text: string): number => [...text].reduce((n, c) => n + (/[ㄱ-ㆎ가-힣一-鿿]/.test(c) ? 1 : 0.5), 0)

/**
 * 잉크를 뺀 자리에 남은 점이 겹친 글줄의 상자를 위아래로 키운다(36px 줄이 44~55px). 글자 크기가 다른 줄로 보여 문단이 그 줄에서 끊기므로
 * ("…휴직, 해고 및 징계를" / "하지 못한다.", #499) 도장에 걸치지 않은 본문 줄의 높이로 맞춘다. 글자 폭까지 본문보다 크면 큰 글씨라 그대로 둔다
 */
export function levelStampLines(items: OcrItem[], stamps: Box[]): void {
  const touched = (it: OcrItem) => stamps.some(s => Math.min(it.x + it.w, s.x + s.w) > Math.max(it.x, s.x) && Math.min(it.y + it.h, s.y + s.h) > Math.max(it.y, s.y))
  const free = items.filter(it => it.w >= it.h * 15 && !touched(it)), mid = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1]
  if (free.length < 3) return
  const usual = mid(free.map(it => it.h)), pitch = mid(free.map(it => it.w / emWidth(it.text)))
  for (const it of items) {
    if (it.h <= usual * 1.12 || it.h >= usual * 1.8 || emWidth(it.text) < 4 || it.w / emWidth(it.text) > pitch * 1.2 || !touched(it)) continue
    it.y += (it.h - usual) / 2
    it.h = usual
  }
}
