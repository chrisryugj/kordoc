/**
 * 그리기 도형(hp:rect·ellipse·line·connectLine·polygon·curve·arc)의 채움과 선. 자리와 회전은 shape-geometry.ts 의 틀이 맡는다.
 *
 * 한컴 PDF 를 재서 정한 모양:
 *  - 선 굵기는 lineShape 의 width 가 HWPUNIT 이다(33 → 0.36, 283 → 2.88, 850 → 8.52pt, 0 은 0.12pt). 묶음 배율을 받지 않는다
 *  - 점선은 굵기를 0.12pt(600dpi 한 점) 단위로 맞춘 w 로 잰다. 켬·끔의 단위가 1.5w 라 DASH 는 1.5w·2.25w, DOT 은 7.5w·4.5w 이고 CIRCLE 의 점은 2.25w 마다다
 *    (굵기 0.33~8.5pt 의 선·사각형 23문서와 타원 24문서. 표 테두리는 단위가 1.417w, 점 간격이 2w 다). 사각형은 왼쪽 아래, 둥근 사각형은 오른쪽 아래에서
 *    시계 방향으로 켠다(PDF 조각이 적힌 차례). 그림 테두리의 DASH 는 오른쪽 위에서 돌며 둥근 끝까지 3w 켜고 w 끈다(156775717 16쪽,
 *    rhwp mogef-family-announcement-2026 4쪽·evaluation_form_200dpi_scan)
 *  - 둥근 사각형의 반지름은 짧은 변 × ratio %(50 이면 양 끝이 반원, 보도자료 156793334 11쪽 제목 상자)
 *  - 여러 줄 선은 사각형·타원에서 첫 줄이 바깥이고 선에서는 첫 줄이 위·왼쪽이다
 *  - 다각형은 끝 점이 첫 점과 다르면 선을 닫지 않는다. 채움은 닫힌 모양이다(rhwp KTX 2쪽)
 *  - 화살촉은 선 굵기(2.88pt 보다 가늘면 2.88pt)의 2·4·6 배(SMALL·MEDIUM·LARGE)이고 크기 이름은 길이_폭 차례다. 몸통은 세모 촉의 가운데,
 *    뒤가 파인 촉의 앞 1/4 자리에서 멈춘다(rhwp KTX-003 1쪽, licbyl 17981305 2쪽). 상자 촉은 끝점이 가운데다(rhwp hwp3-sample11 140쪽)
 */
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { shapeFills, type PaintBox, type PaintHost } from "./fill-paint.js"
import { docColor, parseBrush } from "./head-styles.js"
import { dashAttrs, lineSvg, strandsOf } from "./line-style.js"
import { elements, ln, num, type ParaObj } from "./para-model.js"
import type { ShapeFrame } from "./shape-geometry.js"
import { nameTable } from "../shared/name-table.js"

type Point = [number, number]
const pt = (u: number): string => String(Math.round(u) / 100)
const xy = (p: Point): string => `${pt(p[0])} ${pt(p[1])}`
const pointList = (ps: Point[]): string => ps.map(p => `${pt(p[0])},${pt(p[1])}`).join(" ")
/** 사분 타원을 3차 베지에로 그릴 때의 제어점 비율 */
const KAPPA = 0.5522847498
const toward = (p: Point, q: Point, k: number): Point => [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k]

interface Pen { type: string; w: number; color: string; dashed: boolean; attrs: string }

/** 도형 선(picture 면 그림 테두리). 선이 없으면 null */
function penOf(el: Element, picture = false): Pen | null {
  const line = findChildByLocalName(el, "lineShape"), type = line?.getAttribute("style") ?? "SOLID"
  if (type === "NONE") return null
  const width = Math.max(0.12, num(line, "width", 33) / 100), color = docColor(line?.getAttribute("color"), "#000000")!
  const dot = Math.round(width / 0.12) * 0.12
  const dash = picture && type === "DASH" ? ` stroke-linecap="round" stroke-dasharray="${pt(dot * 200)},${pt(dot * 200)}" stroke-dashoffset="${pt(-dot * 100)}"` : dashAttrs(type, dot, dot * 1.5, dot * 2.25)
  const w = dash ? dot : width, round = type === "SOLID" && line?.getAttribute("endCap") === "ROUND" ? ` stroke-linecap="round" stroke-linejoin="round"` : ""
  return { type, w, color, dashed: !!dash, attrs: ` stroke="${color}" stroke-width="${w.toFixed(2)}"${dash}${round}` }
}

/** 채움을 겹치고 마지막 채움과 선은 한 요소로 낸다. open 은 그 모양의 여는 글(`<path d="…"`) */
function painted(open: string, fills: string[], pen: Pen | null): string {
  const last = pen ? `${open}${fills[fills.length - 1] ?? ` fill="none"`}${pen.attrs}/>` : ""
  return (pen ? fills.slice(0, -1) : fills).map(f => `${open}${f}/>`).join("") + last
}
/** 사각형·타원. shape(d) 는 가운데 선에서 안쪽으로 d(HWPUNIT) 들어간 모양의 여는 글 */
function ringed(shape: (d: number) => string, fills: string[], pen: Pen | null): string {
  const strands = pen && strandsOf(pen.type)
  if (!pen || !strands) return painted(shape(0), fills, pen)
  return painted(shape(0), fills, null) +
    strands.map(([off, k]) => `${shape(off * pen.w * 100)} fill="none" stroke="${pen.color}" stroke-width="${Math.max(k * pen.w, 0.12).toFixed(2)}"/>`).join("")
}

/** 사각형의 여는 글. 네 변에서 d 만큼 안쪽 */
const rectOpen = (b: PaintBox, d: number, r = 0): string =>
  `<rect x="${pt(b.x + d)}" y="${pt(b.y + d)}" width="${pt(Math.max(0, b.w - 2 * d))}" height="${pt(Math.max(0, b.h - 2 * d))}"${r > 0 ? ` rx="${pt(Math.max(0, r - d))}"` : ""}`
/** 점선 사각형의 여는 글. 켬은 path 의 첫 점부터라 from 번째 모서리(왼쪽 아래가 0, 시계 방향)에서 시작한다. 둥글면 그 모서리의 호를 지난 자리다 */
function dashedRect(b: PaintBox, d: number, r: number, from: number): string {
  const x = b.x + d, y = b.y + d, X = Math.max(x, b.x + b.w - d), Y = Math.max(y, b.y + b.h - d), ps: Point[] = [[x, Y], [x, y], [X, y], [X, Y]]
  /** 모서리 i 에서 모서리 j 쪽으로 반지름만큼 간 점 */
  const at = (i: number, j: number): string => { const p = ps[i % 4], q = ps[j % 4]; return xy(toward(p, q, r / Math.max(1, Math.hypot(q[0] - p[0], q[1] - p[1])))) }
  const turn = (k: number): string => `L${at(k, k + 3)}${r > 0 ? `A${pt(r)} ${pt(r)} 0 0 1 ${at(k, k + 1)}` : ""}`
  return `<path d="M${at(from, from + 1)}${[1, 2, 3, 4].map(k => turn(from + k)).join("")}Z"`
}
/** 점선 타원의 여는 글. 한컴은 사분원마다 2의 거듭제곱 조각으로 편 꺾은선을 오른쪽 끝 바로 앞 꼭짓점에서 시계 방향으로 켠다. 조각 수는 긴 반지름이 4배면
 *  두 배다(PDF 점선 조각의 꼭짓점: 10.6·14pt 16조각, 21~68pt 32조각, 77pt 64조각) */
function dashedEllipse(b: PaintBox): string {
  const rx = b.w / 2, ry = b.h / 2, cx = b.x + rx, cy = b.y + ry
  const t = 1 / Math.max(4, 16 * 2 ** Math.ceil(Math.log2(Math.max(rx, ry) / 1800) / 2)), s = 1 - t
  const from: Point = [cx + rx * (s * s * (s + 3 * t) + 3 * s * t * t * KAPPA), cy - ry * (3 * s * s * t * KAPPA + t * t * (3 * s + t))]
  const stops: Point[] = [[cx, cy + ry], [cx - rx, cy], [cx, cy - ry], from]
  return `<path d="M${xy(from)}${stops.map(p => `A${pt(rx)} ${pt(ry)} 0 0 1 ${xy(p)}`).join("")}Z"`
}
/** 그림 개체의 테두리. 도형과 달리 선의 바깥 끝이 그림 상자에 맞는다(보도자료 156782482 2쪽: 0.85pt 선이 상자 안쪽에 있다) */
export function pictureBorder(pic: Element, b: PaintBox): string {
  const pen = findChildByLocalName(pic, "lineShape") && penOf(pic, true)
  return pen ? ringed(d => pen.dashed ? dashedRect(b, d + pen.w * 50, 0, 2) : rectOpen(b, d + pen.w * 50), [], pen) : ""
}

const TIP_SIZE = nameTable<number>({ SMALL: 2, MEDIUM: 4, LARGE: 6 })
/** 끝점 p 에서 (ux, uy) 쪽을 보는 화살촉. cut 은 몸통이 끝점보다 먼저 멈추는 길이(HWPUNIT) */
function arrowTip(style: string, size: string, filled: boolean, p: Point, ux: number, uy: number, pen: Pen): { svg: string; cut: number } {
  const b = Math.max(pen.w, 2.88) * 100, [long, wide] = size.split("_"), len = (TIP_SIZE[long] ?? 4) * b, half = (TIP_SIZE[wide] ?? 4) * b / 2
  /** 끝점에서 뒤로 back, 옆으로 side 만큼 간 점 */
  const at = (back: number, side: number): Point => [p[0] - ux * back - uy * side, p[1] - uy * back + ux * side]
  const solid = (fill: string, ps: Point[]): string => `<polygon points="${pointList(ps)}" fill="${fill}" stroke="${pen.color}" stroke-width="0.12"/>`
  if (style === "ARROW") return { svg: solid(pen.color, [at(0, 0), at(len, half), at(len, -half)]), cut: len / 2 }
  if (style === "CONCAVE_ARROW") return { svg: solid(pen.color, [at(0, 0), at(len, half), at(len * 2 / 3, 0), at(len, -half)]), cut: len / 4 }
  if (style === "SPEAR") return { svg: `<polyline points="${pointList([at(len, half), at(0, 0), at(len, -half)])}" fill="none" stroke="${pen.color}" stroke-width="${pen.w.toFixed(2)}"/>`, cut: 0 }
  // 마름모·원은 상자와 같은 자리·크기로 그린다(PDF 로 잰 것은 상자뿐이다)
  const fill = filled || style.startsWith("FILLED") ? pen.color : "#FFFFFF", l2 = len / 2
  if (style.endsWith("BOX")) return { svg: solid(fill, [at(l2, half), at(-l2, half), at(-l2, -half), at(l2, -half)]), cut: 0 }
  if (style.endsWith("DIAMOND")) return { svg: solid(fill, [at(l2, 0), at(0, half), at(-l2, 0), at(0, -half)]), cut: 0 }
  if (style.endsWith("CIRCLE")) return { svg: solid(fill, Array.from({ length: 24 }, (_, k) => at(l2 * Math.cos(k * Math.PI / 12), half * Math.sin(k * Math.PI / 12)))), cut: 0 }
  return { svg: "", cut: 0 }
}
/** 열린 선의 양 끝 화살촉과, 촉 자리에서 줄인 점들 */
function withTips(ps: Point[], el: Element, pen: Pen): { body: Point[]; tips: string } {
  const line = findChildByLocalName(el, "lineShape"), body = [...ps], n = ps.length - 1
  let tips = ""
  for (const [side, k, from] of [["head", 0, 1], ["tail", n, n - 1]] as const) {
    const style = line?.getAttribute(`${side}Style`) ?? "NORMAL", dx = ps[k][0] - ps[from][0], dy = ps[k][1] - ps[from][1], len = Math.hypot(dx, dy)
    if (style === "NORMAL" || !(len > 0)) continue
    const tip = arrowTip(style, line!.getAttribute(`${side}Sz`) ?? "", line!.getAttribute(`${side}fill`) !== "0", ps[k], dx / len, dy / len, pen)
    tips += tip.svg
    body[k] = toward(ps[k], ps[from], Math.min(0.5, tip.cut / len))
  }
  return { body, tips }
}
/** 열린 꺾은선(점 둘이면 선 하나)과 화살촉 */
function openLine(ps: Point[], el: Element, pen: Pen): string {
  const { body, tips } = withTips(ps, el, pen)
  if (body.length > 2) return `<polyline points="${pointList(body)}" fill="none"${pen.attrs}/>${tips}`
  const [p, q] = strandsOf(pen.type) && body[0][0] > body[1][0] ? [body[1], body[0]] : body
  if (strandsOf(pen.type)) return lineSvg(p[0], p[1], q[0], q[1], { type: pen.type, widthPt: pen.w, color: pen.color }) + tips
  return `<line x1="${pt(p[0])}" y1="${pt(p[1])}" x2="${pt(q[0])}" y2="${pt(q[1])}"${pen.attrs}/>${tips}`
}

/**
 * 연결선: 곧은 선은 시작점에서 끝점, 꺾은선은 제어점을 차례로 잇는다. 곡선은 꺾임마다 사분 타원 하나이고 이웃한 꺾임의 가운데에서 만난다.
 * 꺾임이 없는 곡선 연결선은 한컴도 그리지 않는다(rhwp semanticist21-20261124-rework connector-arc·one-elbow·two-vertical·no-elbow)
 */
function connector(el: Element, ends: Point[], point: (el: Element | null) => Point, pen: Pen): string {
  const type = el.getAttribute("type") ?? "", box = findChildByLocalName(el, "controlPoints")
  const ps = type.startsWith("STRAIGHT") || !box ? [] : elements(box).filter(c => ln(c) === "point").map(point)
  if (!type.startsWith("ARC")) return openLine(ps.length > 2 ? ps : ends, el, pen)
  if (ps.length < 3) return ""
  const { body, tips } = withTips(ps, el, pen), n = body.length - 1
  let d = `M${xy(body[0])}`, from = body[0]
  for (let k = 1; k < n; k++) {
    const to = k === n - 1 ? body[n] : toward(body[k], body[k + 1], 0.5)
    d += `C${xy(toward(from, body[k], KAPPA))} ${xy(toward(to, body[k], KAPPA))} ${xy(to)}`
    from = to
  }
  return `<path d="${d}" fill="none"${pen.attrs}/>${tips}`
}

/** 도형 하나의 SVG(틀 좌표, 회전 앞). 칠도 선도 없으면 "" */
export function shapeSvg(o: ParaObj, f: ShapeFrame, host: PaintHost): string {
  const el = o.el, pen = penOf(el), point = (e: Element | null): Point => f.at(num(e, "x"), num(e, "y"))
  const child = (name: string): Element | null => findChildByLocalName(el, name)
  if (o.tag === "line" || o.tag === "connectLine") {
    if (!pen) return ""
    const ends = [point(child("startPt")), point(child("endPt"))]
    // 가로선·세로선은 방향이 늘 오른쪽·아래로 적히고 이 표시가 원래 방향을 알려 준다(rhwp KTX 의 뒤가 파인 화살 넷)
    if (el.getAttribute("isReverseHV") === "1") ends.reverse()
    return o.tag === "line" ? openLine(ends, el, pen) : connector(el, ends, point, pen)
  }
  const fills = shapeFills(parseBrush(child("fillBrush")), f, host)
  const ellipse = (d: number): string => `<ellipse cx="${pt(f.x + f.w / 2)}" cy="${pt(f.y + f.h / 2)}" rx="${pt(Math.max(0, f.w / 2 - d))}" ry="${pt(Math.max(0, f.h / 2 - d))}"`
  if (o.tag === "rect") {
    const r = Math.min(f.w, f.h) * Math.max(0, Math.min(50, num(el, "ratio"))) / 100
    return ringed(d => pen?.dashed ? dashedRect(f, d, r, r > 0 ? 3 : 0) : rectOpen(f, d, r), fills, pen)
  }
  if (o.tag === "ellipse") return ringed(d => pen?.dashed ? dashedEllipse(f) : ellipse(d), fills, pen)
  if (o.tag === "arc") {
    const c = child("center"), a = child("ax1"), b = child("ax2")
    if (!c || !a || !b) return ringed(ellipse, [], pen)
    // 중심과 두 축 끝으로 적힌 사분 타원. 부채꼴은 중심까지, 활꼴은 곧은 선으로 닫는다(rhwp hwpspec 104·107쪽)
    const [C, A, B] = [c, a, b].map(point), kind = el.getAttribute("type") ?? "NORMAL", ctl = (p: Point, q: Point): Point => [p[0] + (q[0] - C[0]) * KAPPA, p[1] + (q[1] - C[1]) * KAPPA]
    const d = `M${xy(A)}C${xy(ctl(A, B))} ${xy(ctl(B, A))} ${xy(B)}`
    return painted(`<path d="${d}${kind === "PIE" ? `L${xy(C)}Z` : kind === "CHORD" ? "Z" : ""}"`, kind === "NORMAL" ? [] : fills, pen)
  }
  if (o.tag === "polygon" || o.tag === "curv") {
    const ps = elements(el).filter(c => ln(c) === "pt").map(point), n = ps.length - 1
    if (n < 1) return ""
    if (n > 2 && pt(ps[0][0]) === pt(ps[n][0]) && pt(ps[0][1]) === pt(ps[n][1])) return painted(`<polygon points="${pointList(ps.slice(0, n))}"`, fills, pen)
    if (n === 1) return pen ? openLine(ps, el, pen) : ""
    const open = `<polyline points="${pointList(ps)}"`, tipped = pen && withTips(ps, el, pen).tips !== ""
    return tipped ? painted(open, fills, null) + openLine(ps, el, pen) : painted(open, fills, pen)
  }
  // 곡선: CURVE 조각도 점을 잇는다 — 한컴은 곡선을 촘촘한 점(약 200 HWPUNIT 간격)으로 펴서 조각마다 담는다(위례선 트램 보도자료 실측).
  // 종전엔 CURVE 조각이 하나라도 있으면 통째 생략해, 곡선 덮개가 가리던 자리가 드러났다(#116)
  let d = "", first = "", last = "", parts = 0
  for (const s of elements(el)) {
    if (ln(s) !== "seg") continue
    const p = xy(f.at(num(s, "x1"), num(s, "y1"))), q = xy(f.at(num(s, "x2"), num(s, "y2")))
    if (p !== last) { d += `M${p}`; first = p; parts++ }
    d += `L${q}`
    last = q
  }
  return d ? painted(`<path d="${d}${parts === 1 && first === last ? "Z" : ""}"`, fills, pen) : ""
}
