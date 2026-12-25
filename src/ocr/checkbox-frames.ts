/** 서식 체크 칸 찾기(line-split.ts 에서 나눔): 가는 테두리 □·꺾쇠 [ ] 와 그 안의 표시 */

import { type InkStats, grayAt, histogram } from "./ink.js"

/** 체크 칸 한 개 — 박스 로컬 외곽, 칸 꼴(□ 네모·[] 꺾쇠 괄호), 칸 안에 표시가 있는지 */
export interface CheckboxFrame { x0: number; x1: number; y0: number; y1: number; kind: "\u25a1" | "[]"; checked: boolean }

/** 픽셀 표지 — 세로 변 능선(양옆보다 어두움)·가로 변 능선(위아래보다 어두움)·표시 획(글자 대비 절반 넘게 어두움) */
const SIDE = 1, EDGE = 2, MARK = 4

/**
 * 서식 체크 칸 후보 — 줄 상자 안에서 한 변이 줄 높이 0.15~1.0배(손글씨 표시가 위아래로 삐져 줄 상자가 커진다)인 정사각 테두리(□)나 네 귀퉁이만
 * 꺾인 테두리([ ])를 찾고, 칸 안에 표시 획이 있는지 본다. 결과는 겹쳐도 모두, 점수 높은 순 — 글자 획이 우연히 칸 꼴을 이룬 후보가 진짜 칸보다
 * 높을 수 있어 고르는 쪽(glyph-restore)이 칸 자리 인식 글로 거른다.
 *
 * - 테두리는 가는 선이라 양옆(세로 변)·위아래(가로 변) k 픽셀 밖보다 뚜렷이 어두운 픽셀(능선)로 찾는다. 휴대폰 사진은 테두리가 글자보다
 *   한참 옅어(배경 195·테두리 120~170·글자 60) Otsu 문턱으로는 끊기고, 조명이 고르지 않아 한 문턱으로 못 잡는다. 굵은 글자 획 속은 양옆도 어두워 빠진다
 * - 변 덮임은 표시 획(글자 대비 절반 넘게 어두운 픽셀)에 가린 자리도 친다 — 체크 표시가 변을 덮고 지나간다. 점선 테두리(사진 서식의 ⬚)는 변을
 *   따라 줄 높이 4% 안의 끊김을 잇는다
 * - 세로 변 후보는 능선 열 무리이고, 짝이 되는 반대 변이 표시에 덮여 안 보이면 그 획 길이만큼 옆에 둔 정사각도 본다
 * - 표시는 칸 안(변 20% 또는 테두리 두께만큼 안쪽)에서 6% 넘게, 폭 35% 이상에 걸쳐야 한다 — 숫자 "[1]" 의 1 은 가는 세로 획 하나다. 속이 거의
 *   찬 칸(■)은 내지 않는다
 * - wanted 를 주면 외곽 [x0, x1] 이 거기 드는 칸만 낸다(글을 바꿀 수 없는 자리는 재지 않아 몇 배 빠르다)
 */
export function checkboxFrames(gray: Uint8Array, w: number, h: number, ink: InkStats, wanted: (x0: number, x1: number) => boolean = () => true): CheckboxFrame[] {
  if (!ink.darkInk || h < 12 || w < h) return []
  const bg = grayAt(gray, gray.length >> 1)
  let n = 0, sum = 0
  histogram(gray).forEach((c, v) => { if (v <= ink.threshold) { n += c; sum += c * v } })
  const depth = bg - (n ? sum / n : bg)
  if (depth < 40) return []
  const k = Math.max(2, Math.round(h * 0.05)), delta = Math.max(10, depth * 0.12), dark = bg - depth * 0.5
  const gap = Math.max(1, Math.round(h * 0.04)), sMin = Math.max(8, h * 0.15)
  // 표지판 — 상자 밖 3px 까지 넘겨 보므로 빈 테두리를 두른다
  const stride = w + 3, marks = new Uint8Array(stride * (h + 6)), spot = (x: number, y: number) => (y + 3) * stride + x
  // 열마다 이웃 열까지 본 세로 변 능선이 가장 길게 이어진 구간 [top, top + long) — 점선이라 gap 행까지의 끊김은 잇는다
  const start = new Int32Array(w), last = new Int32Array(w).fill(-h), top = new Int32Array(w), long = new Int32Array(w)
  for (let y = 0, i = 0; y < h; y++) {
    const up = Math.min(y, k) * w, down = Math.min(h - 1 - y, k) * w
    for (let x = 0; x < w; x++, i++) {
      const v = gray[i]
      if (v >= 255 - delta) continue
      const side = v < Math.min(gray[i - Math.min(x, k)], gray[i + Math.min(w - 1 - x, k)]) - delta
      marks[spot(x, y)] = (side ? SIDE : 0) | (v < Math.min(gray[i - up], gray[i + down]) - delta ? EDGE : 0) | (v < dark ? MARK : 0)
      for (let c = Math.max(0, x - 1); side && c <= Math.min(w - 1, x + 1); c++) {
        if (y - last[c] > gap + 1) start[c] = y
        last[c] = y
        if (y - start[c] >= long[c]) { long[c] = y - start[c] + 1; top[c] = start[c] }
      }
    }
  }
  /** 두 끝을 넣은 구간 [x0, x1]×[y0, y1] 에 그 표지가 있나 */
  const has = (what: number, x0: number, x1: number, y0: number, y1: number) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (marks[spot(x, y)] & what) return true
    return false
  }
  // 변 덮임 — 세로 변은 열 at, 가로 변은 행 at 의 [a, b] 에서 이웃 줄(±1)까지 본 표지가 gap 안에 있는 비율. 줄마다 누적합을 한 번 만들어 둔다
  const sums = new Map<number, Int32Array>()
  const cover = (what: number, at: number, a: number, b: number) => {
    const [size, step, base, side] = what & SIDE ? [h, stride, spot(at, 0), 1] : [w, 1, spot(0, at), stride]
    if (at < 0 || !(what & SIDE) && at >= h) return 0
    let p = sums.get(at * 8 + what)
    if (!p) {
      sums.set(at * 8 + what, p = new Int32Array(size + 1))
      for (let t = -gap, seen = -gap - 1; t < size; t++) {
        const q = base + (t + gap) * step
        if (t + gap < size && (marks[q - side] | marks[q] | marks[q + side]) & what) seen = t + gap
        if (t >= 0) p[t + 1] = p[t] + +(seen >= t - gap)
      }
    }
    return (p[b + 1] - p[a]) / (b - a + 1)
  }
  /** 가로 변은 변 자리 ±2 행 중 가장 잘 덮인 행 */
  const edge = (a: number, b: number, y: number, what = EDGE | MARK) => {
    let best = 0
    for (let d = -2; d <= 2; d++) best = Math.max(best, cover(what, y + d, a, b))
    return best
  }
  /** 변 바깥(out 쪽) 3px 에서 안쪽 3px 까지 들어가며 처음 걸리는 줄 — 없으면 NaN */
  const outermost = (at: number, out: number, hit: (t: number) => boolean) => {
    for (let t = 3; t >= -3; t--) if (hit(at + out * t)) return at + out * t
    return NaN
  }
  const found = new Map<string, CheckboxFrame & { score: number }>()
  // 칸 하나를 본다 — lx·rx 는 두 세로 변의 대표 열, size 는 칸의 한 변(broad 넓은 꺾쇠는 높이), lw·rw 는 변 두께. 외곽(x0·x1)은 변 두께까지
  // 넣는다(빠진 칸을 넣을 때 양옆 빈 자리를 재는 기준)
  const examine = (lx: number, rx: number, y0: number, y1: number, size: number, lw: number, rw: number, broad = false) => {
    // 넓은 꺾쇠는 표시 없이도 두 줄기가 이어지고 위아래 변 가운데가 비어야 한다
    const side = broad ? SIDE : SIDE | MARK, lc = cover(side, lx, y0, y1), rc = cover(side, rx, y0, y1), x0 = Math.max(0, lx - lw), x1 = Math.min(w - 1, rx + rw)
    if (lc < 0.75 || rc < 0.75 || !wanted(x0, x1)) return
    // 위아래 변이 다 차면 □, 다 비면 갈고리만 있는 꺾쇠. 한쪽만 찬 꼴은 칸이 아니다
    const hook = Math.max(2, Math.round(size * 0.25)), inset = broad ? hook + Math.max(1, Math.round(size * 0.08)) : 0
    // 좁은 꺾쇠는 갈고리를 빼면 볼 가운데가 없다 — 빈 것으로 본다
    const [tc, bc] = [y0, y1].map(y => rx - lx < inset * 2 ? 0 : edge(lx + inset, rx - inset, y)), closed = tc >= 0.75
    if (closed !== bc >= 0.75 || closed && broad) return
    /** 가로 변 양끝 갈고리(변 25%)의 덮임 — 덜 덮인 쪽 */
    const hooked = (y: number, what?: number) => Math.min(edge(lx, lx + hook, y, what), edge(rx - hook, rx, y, what)), hooks = Math.min(hooked(y0), hooked(y1))
    // 꺾쇠는 네 모서리가 각져야 — 둥근 괄호 ( ) 는 위아래 끝이 줄기 열에서 벗어나 모서리 자리가 빈다. 줄기는 곧아야 — 줄마다 줄기 능선의 바깥
    // 끝을 모아 10~90% 구간이 길이 6%(2px) 안이다. 둥근 괄호는 가운데가 바깥으로 불룩하다. 표시 획은 능선이 아니라 세지 않는다
    const angular = () => [[lx, -1], [rx, 1]].every(([x, out]) => {
      if (![y0, y1].every(y => has(SIDE | EDGE | MARK, x - 1, x + 1, y - 1, y + 1))) return false
      const ends: number[] = []
      for (let y = y0 + 1; y < y1; y++) ends.push(outermost(x, out, t => has(SIDE, t, t, y, y)))
      const seen = ends.filter(e => e === e).sort((p, q) => p - q)
      return seen.length < 3 || seen[Math.floor(seen.length * 0.9)] - seen[Math.floor(seen.length * 0.1)] <= Math.max(2, size * 0.06)
    })
    if (!closed && (hooks < 0.6 || !angular())) return
    // 칸 안 — 변 20% 또는 테두리 두께만큼 안쪽에서 표시 획의 양과 획이 걸친 폭. 안이 없거나 거의 찼으면 칸이 아니다. 넓은 칸 안의 체크는 폭을 다
    // 덮지 않아 폭 대신 높이로 본다
    const m = Math.max(2, Math.round(size * 0.2), lw + 2, rw + 2), iw = rx - lx - 2 * m + 1, ih = y1 - y0 - 2 * m + 1
    let n = 0, l = w, r = -1, t = h, b = -1
    for (let y = y0 + m; y <= y1 - m; y++) for (let x = lx + m; x <= rx - m; x++) if (marks[spot(x, y)] & MARK) { n++; l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = y }
    const fill = n / (iw * ih), checked = broad ? fill >= 0.03 && b - t + 1 >= ih * 0.35 : fill >= 0.06 && r - l + 1 >= iw * 0.35
    if (iw < 2 || ih < 2 || fill >= 0.6) return
    if (closed) {
      // □ 는 바깥 귀퉁이가 찬다 — 변 가운데 60% 구간의 가장 바깥 테두리 능선 행·열로 외곽을 잡고 그 네 귀퉁이(변 10% 크기)에 잉크가 있는지 본다
      // (점선은 하나쯤 빈다, 표시가 덮은 칸은 둘까지). 원 글머리 ○·ㅇ 은 외곽 귀퉁이가 반지름의 40% 만큼 비었다 — 변 덮임은 점선을 잇는 여유 탓에
      // 원호도 넘는다. 표시 획은 굵어 능선이 적으니 외곽을 칸 밖으로 끌지 않는다. 귀퉁이 픽셀은 두 변이 만나 어느 쪽으로도 능선이 아니라 잉크로 본다
      const mid = (a: number, b: number) => [Math.round(a + size * 0.2), Math.round(b - size * 0.2)] as const, xs = mid(lx, rx), ys = mid(y0, y1)
      const row = (y: number) => has(SIDE | EDGE, ...xs, y, y), col = (x: number) => has(SIDE | EDGE, x, x, ...ys)
      const top = outermost(y0, -1, row), bottom = outermost(y1, 1, row), left = outermost(lx, -1, col), right = outermost(rx, 1, col), c = Math.max(1, Math.round(size * 0.1)) - 1
      const corners = [[left, top], [right - c, top], [left, bottom - c], [right - c, bottom - c]].filter(([x, y]) => has(SIDE | EDGE | MARK, x, x + c, y, y + c)).length
      if (isNaN(top + bottom + left + right) || corners < (checked ? 2 : 3)) return
    }
    // 또렷함 — 능선만으로 변 덮임 0.5 넘는 변이 셋 이상(인쇄한 가는 테두리, 꺾쇠의 위아래는 갈고리로 본다). 표시에 가린 자리를 변으로 쳐 주면
    // 진한 글자 획이 모두 칸 꼴이 되는데, 굵은 획은 능선이 적다. 넓은 꺾쇠는 줄기를 이미 능선으로만 쟀다
    const ridges = [lx, rx].map(x => cover(SIDE, x, y0, y1)).concat([y0, y1].map(y => (closed ? edge(lx, rx, y, EDGE) : hooked(y, EDGE)))), key = [broad, lx - lw, rx + rw, y0].join()
    if (!found.has(key) && (broad || ridges.filter(v => v >= 0.5).length >= 3)) found.set(key, { x0, x1, y0, y1, kind: closed ? "\u25a1" : "[]", checked, score: broad ? 2 + hooks * 2 : lc + rc + Math.max(tc + bc, 2 * hooks) })
  }
  const tryBox = (lx: number, rx: number, ya: number, lw: number, rw: number) => {
    const d = rx - lx, y0 = Math.max(0, ya), y1 = Math.min(h - 1, ya + d)
    if (d >= sMin && d <= h && lx >= 0 && rx < w && y1 - y0 >= d * 0.8) examine(lx, rx, y0, y1, d, lw, rw)
  }
  // 세로 변 후보 — 능선이 길게 이어진 열, 이어진 열은 한 무리로(대표는 가장 긴 열)
  const strokes: Array<{ x0: number; x1: number; x: number; y0: number; y1: number }> = []
  for (let x = 0; x < w; x++) {
    if (long[x] < sMin * 0.8) continue
    const p = strokes[strokes.length - 1], own = { x, y0: top[x], y1: top[x] + long[x] }
    if (!p || x - p.x1 > 1) strokes.push({ x0: x, x1: x, ...own })
    else Object.assign(p, { x1: x }, long[x] > p.y1 - p.y0 && own)
  }
  strokes.forEach((L, i) => {
    const len = L.y1 - L.y0, lw = L.x1 - L.x0, near = strokes.slice(i + 1).filter(R => R.x - L.x <= Math.max(h, len * 2.5))
    // 짝 획 — 칸 높이를 두 획의 위끝·아래끝에 맞춰 본다(옅은 변은 끊겨 짧고, 표시가 걸친 변은 표시만큼 길다)
    for (const R of near) {
      const d = R.x - L.x, rw = R.x1 - R.x0
      if (Math.max(lw, rw) <= d * 0.3) for (const ya of new Set([L.y0, R.y0, L.y1 - d, R.y1 - d])) tryBox(L.x, R.x, ya, lw, rw)
    }
    // 반대 변이 표시에 덮인 칸 — 획 길이를 한 변으로 왼쪽·오른쪽에
    if (lw <= len * 0.3) for (const d of [len - 1, len, len + 1]) for (const x of [L.x - d, L.x]) tryBox(x, x + d, L.y0, lw, lw)
    // 넓은 꺾쇠 칸 "[    ]" — 길이가 비슷한(±25%) 두 획이 높이의 0.6~2.5배 떨어져 마주 본다(서식의 [ ] 는 글자 한두 자 너비로 벌린다)
    for (const R of near) {
      const d = R.x - L.x, y0 = Math.max(L.y0, R.y0), y1 = Math.min(L.y1, R.y1) - 1
      if (d <= len * 2.5 && d >= Math.max(len * 0.6, sMin) && Math.abs(R.y1 - R.y0 - len) <= len * 0.25 && y1 - y0 >= len * 0.8) examine(L.x, R.x, y0, y1, y1 - y0, lw, R.x1 - R.x0, true)
    }
  })
  return [...found.values()].sort((p, q) => q.score - p.score).map(({ score: _, ...f }) => f)
}
