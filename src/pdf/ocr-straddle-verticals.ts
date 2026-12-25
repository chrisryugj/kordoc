/**
 * OCR 머리 칸의 L자 영역 — 오른쪽 머리 묶음 아래 가로선이 세로선 하나에서 시작하고 그 세로선이 그 가로선 아래로만 내려가면
 * (통계표 "2023 | 전년대비 / 구성비 | 증감 | 증감률"), 왼쪽 칸("2023")과 묶음 위 빈 자리가 한 L자 영역이 된다. 격자는 이를 직사각형으로
 * 쪼개며 왼쪽 칸을 두 행으로 갈랐다(1행은 두 열 걸친 빈 칸, "2023" 은 2행). 칸 경계를 글이 가로지를 수는 없으니, 가로선의 왼쪽
 * 연장선에 왼쪽 칸 글이 위아래로 걸쳐 있으면 세로선을 위 가로선까지 늘려 왼쪽 칸을 두 행에 걸친 한 칸으로 둔다(OCR 전용)
 */
import type { Box } from "../ocr/crop.js"
import type { LineSegment } from "./line-types.js"
import { maxOf, minOf } from "./large-arrays.js"

const TOL = 2

/** 선을 놓인 자리(at)와 뻗은 구간으로 편다 — 가로선은 ("y", "x"), 세로선은 ("x", "y") */
export const extent = (across: "x" | "y", along: "x" | "y") => (l: Omit<LineSegment, "lineWidth">) =>
  ({ at: l[`${across}1`], from: Math.min(l[`${along}1`], l[`${along}2`]), to: Math.max(l[`${along}1`], l[`${along}2`]) })

export function extendStraddledVerticals(horizontals: LineSegment[], verticals: LineSegment[], items: Box[]): LineSegment[] {
  const hs = horizontals.map(extent("y", "x")), vs = verticals.map(extent("x", "y"))
  return verticals.map((line, i) => {
    const { at: x, from: bottom, to: top } = vs[i]
    // 세로선 위끝에서 오른쪽으로 뻗는 가로선
    const right = hs.find(h => Math.abs(h.at - top) <= TOL && Math.abs(h.from - x) <= TOL && h.to > x + 10)
    if (!right) return line
    const left = maxOf(vs.filter(v => v.at < x - TOL && v.from <= top - TOL && v.to >= top + TOL).map(v => v.at))
    const above = minOf(hs.filter(h => h.at > top + TOL && h.from <= left + TOL && h.to >= right.to - TOL).map(h => h.at))
    return above < Infinity &&
      // 표 열 경계는 아래로 행 괘선 여럿을 가로지른다 — 조직도 연결선(web068)은 아니다
      hs.filter(h => h.at < top - TOL && h.at > bottom - TOL && h.from < x - TOL && h.to > x + TOL).length > 1 &&
      !hs.some(h => Math.abs(h.at - top) <= TOL && h.from <= left + TOL && h.to >= x - TOL) &&
      // NormItem.y 는 아래 끝(쪽 아래가 0) — 글 키의 15% 넘게 위아래로 걸치고, 가로로는 왼쪽 칸 안에 다 들어야 한다
      // (세로선 위를 가로지르는 묶음 머리 "출생아 수" 는 두 열에 걸친 칸이다)
      items.some(it => it.x >= left - TOL && it.x + it.w <= x + TOL && it.y < top - it.h * 0.15 && it.y + it.h > top + it.h * 0.15) &&
      // 늘린 구간에 세로선 자리를 가로지르는 글(위 묶음 머리 "’23년 2/4분기")이 있으면 그 칸을 가르게 되니 늘리지 않는다
      !items.some(it => it.x < x - TOL && it.x + it.w > x + TOL && it.y + it.h > top + TOL && it.y < above - TOL)
      ? { ...line, y1: bottom, y2: above } : line
  })
}
