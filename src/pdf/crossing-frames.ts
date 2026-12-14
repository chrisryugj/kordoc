/**
 * 걸쳐 겹친 글상자 — 잡지식 쪽은 글상자 테두리를 서로 걸쳐 겹쳐 그린다(책 소개 쪽: 상자 다섯이 엇갈려 겹침). 선 격자 감지는 맞닿은 선을
 * 한 격자로 묶어 겹친 상자들을 9×4 표로 짰고, 줄 끝 낱말이 따로 열이 됐다(BookReview "정년은 | 짧아지고,"). 한 상자의 꼭짓점이 다른 상자
 * 안쪽에 들어가 있고 그 꼭짓점에서 두 변이 끝나면(선이 꼭짓점 밖으로 이어지지 않음) 걸친 상자다. 표 격자는 행 띠·열 띠가 겹쳐도 안쪽
 * 꼭짓점마다 선이 십자·T 로 지나가 끝나는 꼭짓점이 없다(ODL 078 행 띠 × 열 띠).
 * 선은 y·x 로 정렬해 이분 탐색한다: 선마다 모든 선을 훑으면 촘촘한 격자에서 시간이 선 수의 네제곱으로 늘었다
 */

import type { LineSegment, TableGrid } from "./line-types.js"

const TOL = 2
/** 가까운 사각형을 찾는 격자 칸 — 허용차(TOL)의 두 배라 이웃 칸까지 보면 빠지지 않는다 */
const BUCKET = 4

interface Rect { x1: number; x2: number; y1: number; y2: number }
interface NormH { x1: number; x2: number; y: number }
interface NormV { x: number; y1: number; y2: number }

const near = (a: number, b: number): boolean => Math.abs(a - b) <= TOL

function lowerBoundHByY(arr: NormH[], key: number): number {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid].y < key) lo = mid + 1
    else hi = mid
  }
  return lo
}

function lowerBoundVByX(arr: NormV[], key: number): number {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid].x < key) lo = mid + 1
    else hi = mid
  }
  return lo
}

function hasVerticalCover(vsByX: NormV[], x: number, y1: number, y2: number): boolean {
  const xHi = x + TOL
  for (let k = lowerBoundVByX(vsByX, x - TOL); k < vsByX.length && vsByX[k].x <= xHi; k++) {
    const v = vsByX[k]
    if (v.y1 <= y1 + TOL && v.y2 >= y2 - TOL) return true
  }
  return false
}

/** 위·아래 가로선이 같은 x 범위이고 그 양 끝을 세로선이 덮는 닫힌 사각형들 */
function closedRects(hsByX: NormH[], vsByX: NormV[]): Rect[] {
  const out: Rect[] = []
  const buckets = new Map<number, Map<number, Rect[]>>()
  const hasNear = (x1: number, x2: number, y1: number, y2: number): boolean => {
    const bx = Math.floor(x1 / BUCKET), by = Math.floor(y1 / BUCKET)
    for (let dx = -1; dx <= 1; dx++) {
      const col = buckets.get(bx + dx)
      if (!col) continue
      for (let dy = -1; dy <= 1; dy++) {
        const list = col.get(by + dy)
        if (!list) continue
        for (const o of list) {
          if (near(o.x1, x1) && near(o.x2, x2) && near(o.y1, y1) && near(o.y2, y2)) return true
        }
      }
    }
    return false
  }
  const addRect = (r: Rect): void => {
    out.push(r)
    const bx = Math.floor(r.x1 / BUCKET), by = Math.floor(r.y1 / BUCKET)
    let col = buckets.get(bx)
    if (!col) { col = new Map(); buckets.set(bx, col) }
    let list = col.get(by)
    if (!list) { list = []; col.set(by, list) }
    list.push(r)
  }

  for (let i = 0; i < hsByX.length; i++) {
    const a = hsByX[i]
    const ax1 = a.x1, ax2 = a.x2, xHi = ax1 + TOL
    for (let j = i + 1; j < hsByX.length; j++) {
      const b = hsByX[j]
      if (b.x1 > xHi) break
      if (!near(ax2, b.x2) || near(a.y, b.y)) continue
      const y1 = a.y < b.y ? a.y : b.y
      const y2 = a.y < b.y ? b.y : a.y
      if (!hasVerticalCover(vsByX, ax1, y1, y2) || !hasVerticalCover(vsByX, ax2, y1, y2)) continue
      if (!hasNear(ax1, ax2, y1, y2)) addRect({ x1: ax1, x2: ax2, y1, y2 })
    }
  }
  return out
}

/** 꼭짓점 (x, y) 에서 두 변이 끝나나 — 사각형 밖 쪽(dx, dy 방향)으로 그 꼭짓점을 지나 이어지는 가로·세로선이 없다 */
function freeCorner(x: number, y: number, dx: number, dy: number, hsByY: NormH[], vsByX: NormV[]): boolean {
  const beyondX = x + dx * 3 * TOL, beyondY = y + dy * 3 * TOL
  const yHi = y + TOL
  for (let k = lowerBoundHByY(hsByY, y - TOL); k < hsByY.length && hsByY[k].y <= yHi; k++) {
    const l = hsByY[k]
    if (l.x1 <= beyondX && l.x2 >= beyondX) return false
  }
  const xHi = x + TOL
  for (let k = lowerBoundVByX(vsByX, x - TOL); k < vsByX.length && vsByX[k].x <= xHi; k++) {
    const l = vsByX[k]
    if (l.y1 <= beyondY && l.y2 >= beyondY) return false
  }
  return true
}

const strictlyInside = (x: number, y: number, r: Rect): boolean => x > r.x1 + TOL && x < r.x2 - TOL && y > r.y1 + TOL && y < r.y2 - TOL
const contains = (a: Rect, b: Rect): boolean => a.x1 <= b.x1 + TOL && a.x2 >= b.x2 - TOL && a.y1 <= b.y1 + TOL && a.y2 >= b.y2 - TOL

/** 격자 선 가운데 서로 걸쳐 겹친 닫힌 사각형 쌍이 있나 */
export function hasCrossingFrames(grid: TableGrid, horizontals: LineSegment[], verticals: LineSegment[]): boolean {
  const b = grid.bbox
  const hs: NormH[] = []
  for (const l of horizontals) {
    const x1 = l.x1 <= l.x2 ? l.x1 : l.x2
    const x2 = l.x1 <= l.x2 ? l.x2 : l.x1
    const y1 = l.y1 <= l.y2 ? l.y1 : l.y2
    const y2 = l.y1 <= l.y2 ? l.y2 : l.y1
    if (x1 >= b.x1 - TOL && x2 <= b.x2 + TOL && y1 >= b.y1 - TOL && y2 <= b.y2 + TOL) {
      hs.push({ x1, x2, y: l.y1 })
    }
  }
  if (hs.length < 2) return false
  const vs: NormV[] = []
  for (const l of verticals) {
    const x1 = l.x1 <= l.x2 ? l.x1 : l.x2
    const x2 = l.x1 <= l.x2 ? l.x2 : l.x1
    const y1 = l.y1 <= l.y2 ? l.y1 : l.y2
    const y2 = l.y1 <= l.y2 ? l.y2 : l.y1
    if (x1 >= b.x1 - TOL && x2 <= b.x2 + TOL && y1 >= b.y1 - TOL && y2 <= b.y2 + TOL) {
      vs.push({ x: l.x1, y1, y2 })
    }
  }
  if (vs.length < 2) return false

  const hsByX = hs.slice().sort((a, c) => a.x1 - c.x1)
  const hsByY = hs.slice().sort((a, c) => a.y - c.y)
  const vsByX = vs.sort((a, c) => a.x - c.x)

  const rects = closedRects(hsByX, vsByX)
  if (rects.length < 2) return false

  const withFree: Array<{ r: Rect; free: Array<[number, number]>; minFx: number; maxFx: number; minFy: number; maxFy: number }> = []
  for (const r of rects) {
    const free: Array<[number, number]> = []
    if (freeCorner(r.x1, r.y1, -1, -1, hsByY, vsByX)) free.push([r.x1, r.y1])
    if (freeCorner(r.x1, r.y2, -1, 1, hsByY, vsByX)) free.push([r.x1, r.y2])
    if (freeCorner(r.x2, r.y1, 1, -1, hsByY, vsByX)) free.push([r.x2, r.y1])
    if (freeCorner(r.x2, r.y2, 1, 1, hsByY, vsByX)) free.push([r.x2, r.y2])
    if (free.length > 0) {
      let minFx = free[0][0], maxFx = minFx, minFy = free[0][1], maxFy = minFy
      for (let k = 1; k < free.length; k++) {
        const [fx, fy] = free[k]
        if (fx < minFx) minFx = fx
        if (fx > maxFx) maxFx = fx
        if (fy < minFy) minFy = fy
        if (fy > maxFy) maxFy = fy
      }
      withFree.push({ r, free, minFx, maxFx, minFy, maxFy })
    }
  }
  if (withFree.length === 0) return false

  rects.sort((a, c) => a.x1 - c.x1)
  for (const entry of withFree) {
    const a = entry.r
    const xStop = entry.maxFx - TOL
    for (let j = 0; j < rects.length; j++) {
      const c = rects[j]
      if (c.x1 >= xStop) break
      if (c === a || c.x2 <= entry.minFx + TOL || c.y1 >= entry.maxFy - TOL || c.y2 <= entry.minFy + TOL) continue
      // 한쪽이 다른 쪽을 통째로 품으면 중첩 상자다
      if (contains(a, c) || contains(c, a)) continue
      for (const [fx, fy] of entry.free) {
        if (strictlyInside(fx, fy, c)) return true
      }
    }
  }
  return false
}
