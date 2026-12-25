/**
 * 빈 칸 다시 읽기 — 쪽 검출은 긴 변 960px 로 줄여 보므로, 좁은 칸에 촘촘히 쌓인 작은 글(관보 토지조서 소재지 "서울시 / 노원구 / 월계동")이
 * 칸 테두리에 묻혀 상자가 아예 안 나온다(같은 칸을 잘라 읽으면 세 줄 다 잡힌다). 괘선으로 네 변이 닫힌 칸 가운데 안쪽에 잉크가 있는데
 * 읽힌 글과 겹치지 않는 칸만 잘라 제 해상도로 다시 검출·인식한다. 쪽 전체 해상도를 올리면 글·손글씨가 나빠졌다(긴 변 1280 일괄 반려)
 */
import type { Box } from "./crop.js"
import type { PageRecognizer, OcrItem, OcrPageStats, OcrTuning } from "./engine.js"
import { RETRY_SCORE } from "./engine-params.js"
import { shared } from "./page-read.js"
import type { RulingLines } from "./ruling-lines.js"

/** 쪽마다 다시 읽는 칸 상한 — 빈 서식 칸이 많은 쪽에서 시간이 늘지 않게 */
const MAX_CELLS = 60
const TOL = 3
/** 괘선 가운데에서 이만큼 안쪽을 본다 — 괘선이 더 굵거나 겹선이면 그 잉크 밖부터 */
const INSET = 4
const PAD = 16

/** 잉크 화소인가. 초록이 219 이상이면 그것만으로 휘도 128 을 넘어, 흰 화소는 한 번만 읽고 지나간다. 투명한 화소는 잉크가 아니다 */
const isInk = (rgba: Uint8Array, p: number) => rgba[p + 1] < 219 && rgba[p + 3] >= 128 && rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29 < 128 * 256

/** 네 변이 괘선으로 닫힌 칸의 안쪽 — 왼쪽 칸부터, 같은 열이면 위에서 아래로 */
function closedCells({ horizontals, verticals }: RulingLines, maxArea: number): Box[] {
  const hs = horizontals.map(h => ({ at: h.y1, lo: Math.min(h.x1, h.x2), hi: Math.max(h.x1, h.x2), half: h.thicknessPx / 2 }))
  const vs = verticals.map(v => ({ at: v.x1, lo: Math.min(v.y1, v.y2), hi: Math.max(v.y1, v.y2), half: v.thicknessPx / 2 }))
  /** 괘선이 선 자리 — TOL 안의 겹선은 앞의 것 하나로 */
  const cuts = (rules: typeof hs) => rules.map(r => r.at).sort((a, b) => a - b).reduce<number[]>((out, v) => v - out[out.length - 1] <= TOL ? out : [...out, v], [])
  const drawn = (rules: typeof hs, at: number, lo: number, hi: number) => rules.some(r => Math.abs(r.at - at) <= TOL && r.lo <= lo + TOL && r.hi >= hi - TOL)
  /** 자리 at 에서 dir 쪽 칸까지의 여백 — 그 칸 [lo, hi] 을 지나는 겹선·굵은 괘선의 잉크는 다 비킨다 */
  const inset = (rules: typeof hs, at: number, dir: number, lo: number, hi: number) =>
    rules.reduce((d, r) => Math.abs(r.at - at) <= TOL && r.lo < hi - INSET && r.hi > lo + INSET ? Math.max(d, (r.at - at) * dir + r.half + dir / 2) : d, INSET)
  // 표(가로선으로 이어진 세로선들)마다 열을 가른다 — 쪽 전체 세로선으로 가르면 다른 표의 세로선이 지나지도 않는 칸을 갈라 빠뜨렸다
  let tables = vs.map(v => [v])
  for (const h of hs) {
    const met = tables.filter(t => t.some(v => v.at >= h.lo - TOL * 2 && v.at <= h.hi + TOL * 2 && h.at >= v.lo - TOL * 2 && h.at <= v.hi + TOL * 2))
    if (met.length > 1) tables = [...tables.filter(t => !met.includes(t)), met.flat()]
  }
  const xs = cuts(vs), ys = cuts(hs), cells: Array<Box & { x1: number; y1: number }> = []
  for (const table of tables) {
    const own = xs.filter(x => table.some(v => Math.abs(v.at - x) <= TOL))
    for (let j = 0; j + 1 < own.length; j++) for (let i = 0, k = 1; k < ys.length; i = k++) {
      // 아래로 걸친 칸 — 이 열을 가로지르는 다음 가로선까지
      const x1 = own[j], x2 = own[j + 1]
      while (k + 1 < ys.length && !drawn(hs, ys[k], x1, x2)) k++
      const y1 = ys[i], y2 = ys[k]
      if (x2 - x1 < 20 || (x2 - x1) * (y2 - y1) > maxArea) continue
      if (![y1, y2].every(at => drawn(hs, at, x1, x2)) || ![x1, x2].every(at => drawn(table, at, y1, y2))) continue
      // 안을 지나는 세로선(칸에 든 표, 큰 글자 획)이 있으면 한 칸이 아니다
      if (vs.some(v => v.at > x1 + TOL && v.at < x2 && v.lo < y2 - TOL && v.hi > y1 + TOL)) continue
      const x = Math.ceil(x1 + inset(vs, x1, 1, y1, y2)), w = Math.floor(x2 - inset(vs, x2, -1, y1, y2)) - x
      const y = Math.ceil(y1 + inset(hs, y1, 1, x1, x2)), h = Math.floor(y2 - inset(hs, y2, -1, x1, x2)) - y
      if (w >= 8 && h >= 8) cells.push({ x1, y1, x, y, w, h })
    }
  }
  return cells.sort((a, b) => a.x1 - b.x1 || a.y1 - b.y1)
}

export async function rescueEmptyCells(
  engine: PageRecognizer, tuning: Readonly<OcrTuning>, rgba: Uint8Array, width: number, height: number,
  ruling: RulingLines, items: OcrItem[],
): Promise<OcrItem[]> {
  const out: OcrItem[] = []
  let left = MAX_CELLS
  for (const { x, y, w, h } of closedCells(ruling, width * height * 0.05)) {
    if (!left) break
    if (items.some(it => Math.min(it.x + it.w, x + w) > Math.max(it.x, x) && Math.min(it.y + it.h, y + h) > Math.max(it.y, y))) continue
    const need = Math.max(40, w * h * 0.01)
    let ink = 0
    for (let q = y; q < y + h && ink < need; q++) for (let p = (q * width + x) * 4, end = p + w * 4; p < end; p += 4) if (isInk(rgba, p)) ink++
    if (ink < need) continue
    // 흰 여백을 둘러 읽는다 — 칸에 딱 맞춘 그림은 가장자리 글자를 검출기가 조각냈다
    const cropW = w + PAD * 2, cropH = h + PAD * 2, crop = new Uint8Array(cropW * cropH * 4).fill(255)
    for (let r = 0; r < h; r++) crop.set(rgba.subarray(((y + r) * width + x) * 4, ((y + r) * width + x + w) * 4), ((r + PAD) * cropW + PAD) * 4)
    left--
    // 쪽 끝 칸에서는 두른 여백이 쪽 밖이다 — 여백까지 문 상자는 쪽 안으로 자른다
    const clip = (at: number, size: number, end: number) => {
      const from = Math.min(end, Math.max(0, at))
      return [from, Math.max(0, Math.min(size + Math.min(0, at), end - from))]
    }
    const toPage = <T extends Box>(box: T): T => {
      const [left, wide] = clip(box.x + x - PAD, box.w, width), [top, tall] = clip(box.y + y - PAD, box.h, height)
      return { ...box, x: left, y: top, w: wide, h: tall }
    }
    const read = await engine.recognizePage(crop, cropW, cropH, { droppedLowConf: 0 }, { ...tuning, orientPage: false })
    // 확신해 읽은 줄이 없고 읽은 줄이 칸 잉크의 절반도 덮지 못하면 글이 아니다. 칸에 든 로고·QR·지도·막대에서 "L"·"1" 이 나왔다
    if (!read.some(it => it.confidence >= RETRY_SCORE)) {
      let all = 0, covered = 0
      for (let q = 0; q < cropH; q++) for (let p = 0; p < cropW; p++) {
        if (!isInk(crop, (q * cropW + p) * 4)) continue
        all++
        if (read.some(it => p >= it.x && p < it.x + it.w && q >= it.y && q < it.y + it.h)) covered++
      }
      if (covered * 2 < all) continue
    }
    for (const it of read) {
      // 겹친 다른 글에 이미 든 조각은 두 번 읽은 것이다("담당" 위의 "당", "부서" 귀퉁이를 문 "서" → "담당당부서서")
      if (read.some(o => o.text.length > it.text.length && o.text.includes(it.text) && shared(o, it) >= Math.min(o.w * o.h, it.w * it.h) * 0.4)) continue
      out.push({ ...toPage(it), ...(it.chars && { chars: it.chars.map(ch => ({ ...ch, box: toPage(ch.box) })) }) })
    }
  }
  return out
}
