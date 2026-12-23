/**
 * 같은 글줄에서 글자 하나를 나눠 문 검출 상자 합치기 (engine.ts 인식 전 단계).
 *
 * 검출기가 이어진 글줄을 글자 중간에서 끊으면(무늬 바탕 위 굵은 글자) 두 상자가 끊긴 자리의 글자를 함께 물어, 그 글자가 양쪽에서 두 번
 * 읽히거나("[출연기" + "기관]") 반쪽 글자가 다른 글자로 읽혔다("부서를" + "별", "함평록" + "경축제관광재단" — 함평 계획 목차).
 * 되팽창(unclip)한 상자끼리는 낱말 사이가 벌어져 있어도 흔히 겹치므로(OCR 코퍼스 102쪽에서 글자 높이의 0.2~0.6배 겹침 60여 쌍, 대부분
 * 잉크는 떨어져 있다) 상자 안 잉크 외곽으로 견준다 — 잉크가 낮은 쪽 글자 높이의 절반 넘게 가로로 겹쳐야 글자를 나눠 문 것이다.
 */
import type { Box } from "./crop.js"
import { grayCrop, inkStats } from "./ink.js"
import { inkBounds } from "./line-split.js"

/** 잉크 외곽 기준 — 가로 겹침 하한·세로 중심 차 상한(낮은 쪽 높이 대비), 높이 비 하한, 겹침이 좁은 쪽 폭을 덮는 비율 상한(포개진 상자) */
const OVERLAP = 0.5
const CENTER = 0.2
const HEIGHT = 0.75
const NESTED = 0.8
/** 이보다 낮은 잉크는 글자가 아니라 선·붙임표 조각이다 */
const MIN_INK = 12
/** 세로로 긴 상자(공식 세로 판정 h/w ≥ 1.5)는 행 띠·회전 경로가 따로 다룬다 */
const TALL = 1.5
/** 상자 높이를 이만큼 채운 잉크 열은 칸 경계 괘선 (inkBounds 와 같은 기준) */
const RULE = 0.85

/**
 * 합친 검출 상자 목록 — 합친 자리는 두 상자를 감싼 상자 하나(먼저 나온 쪽 자리)로, 나머지는 그대로.
 * 두 잉크 외곽 사이 어디든 칸 경계 세로 괘선이 지나면 이웃 칸 글이다(좁은 조직도 칸 "정책관│정책관" 은 글자가 괘선에 닿아 잉크 외곽이
 * 서로 겹친다) — 합치지 않는다. 포개진 상자(좁은 쪽을 거의 덮음)·세로로 긴 상자·선 조각도 그대로 둔다
 */
export function mergeRowOverlaps(rgba: Uint8Array, width: number, boxes: Box[]): Box[] {
  const out = boxes.slice()
  const inks = new Map<Box, Box>()
  const ink = (b: Box): Box => {
    let t = inks.get(b)
    if (!t) {
      const g = grayCrop(rgba, width, b), e = inkBounds(g, b.w, b.h, inkStats(g))
      inks.set(b, t = { x: b.x + e.x0, y: b.y + e.y0, w: e.x1 - e.x0, h: e.y1 - e.y0 })
    }
    return t
  }
  const union = (a: Box, b: Box): Box => {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y)
    return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
  }
  /** 페이지 x 구간 [x0, x1) 에 상자 높이를 다 지나는 잉크 열이 있나 */
  const ruled = (u: Box, x0: number, x1: number): boolean => {
    const g = grayCrop(rgba, width, u), st = inkStats(g)
    for (let x = x0 - u.x; x < x1 - u.x; x++) {
      let n = 0
      for (let y = 0; y < u.h; y++) if (st.darkInk ? g[y * u.w + x] <= st.threshold : g[y * u.w + x] > st.threshold) n++
      if (n >= u.h * RULE) return true
    }
    return false
  }
  const joins = (a: Box, b: Box): boolean => {
    // 상자가 떨어져 있으면 잉크도 떨어져 있다 — 잉크 외곽은 겹친 쌍만 잰다
    if (Math.min(a.x + a.w, b.x + b.w) <= Math.max(a.x, b.x) || Math.min(a.y + a.h, b.y + b.h) <= Math.max(a.y, b.y)) return false
    if (a.h >= a.w * TALL || b.h >= b.w * TALL) return false
    const p = ink(a), q = ink(b), low = Math.min(p.h, q.h)
    if (low < MIN_INK || low < Math.max(p.h, q.h) * HEIGHT) return false
    if (Math.abs(p.y + p.h / 2 - (q.y + q.h / 2)) > low * CENTER) return false
    const shared = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x)
    if (shared < low * OVERLAP || shared >= Math.min(p.w, q.w) * NESTED) return false
    // 괘선은 겹친 구간 밖에도 있다 — 한 상자가 괘선을 넘어 이웃 칸 첫 글자까지 물면 겹친 구간은 괘선 오른쪽이다
    return !ruled(union(a, b), Math.min(p.x, q.x), Math.max(p.x + p.w, q.x + q.w))
  }
  for (let i = 0; i < out.length; i++) {
    for (let j = 0; j < out.length; j++) {
      if (j === i || !joins(out[i], out[j])) continue
      const first = Math.min(i, j)
      out[first] = union(out[i], out[j])
      out.splice(Math.max(i, j), 1)
      // 넓어진 상자로 처음부터 다시 견준다
      i = first
      j = -1
    }
  }
  return out
}

/**
 * 합친 상자마다 그 원 상자들(검출 순서) — 합친 목록에 새로 생긴 상자가 합친 것이고, 목록에서 빠진 원 상자 가운데 그 안에 든 것이 원 상자다.
 * 합친 상자를 읽어 보고 원 상자로 되돌릴 때 쓴다(engine.ts confirmRowMerges)
 */
export function mergedParts(boxes: Box[], merged: Box[]): Map<Box, Box[]> {
  let gone = boxes.filter(b => !merged.includes(b))
  const out = new Map<Box, Box[]>()
  for (const u of merged) {
    if (boxes.includes(u)) continue
    const own = gone.filter(b => b.x >= u.x && b.y >= u.y && b.x + b.w <= u.x + u.w && b.y + b.h <= u.y + u.h)
    out.set(u, own)
    // 원 상자 하나는 합친 상자 하나에만 — 다른 합친 상자 안에 포개져 있어도 두 번 세지 않는다
    gone = gone.filter(b => !own.includes(b))
  }
  return out
}
