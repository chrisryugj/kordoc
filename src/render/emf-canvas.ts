/** EMF 변환이 SVG 글을 쌓는 쪽: 정의(자르기·무늬·그라데이션) 한 번씩 싣기, 자르기 묶음 여닫기, 비트맵·그라데이션 칠. 좌표는 모두 그림(viewBox) 좌표다 */

import { encodePng } from "../image/transcode.js"
import { mulAffine, type Affine } from "./shape-geometry.js"
import { PNG_LEVEL, type WmfBudget } from "./wmf-svg.js"

export type Box = [number, number, number, number]
export type Point = [number, number]
export interface Pixels { data: Uint8Array; width: number; height: number }
export interface ClipShape { d: string; evenOdd: boolean }
/** 자르기: 상자와 도형들이 모두 겹치는 곳만 남는다 */
export interface Clip { box: Box; shapes: readonly ClipShape[] }
/** 되풀이할 무늬 한 칸: 정의 url(#id) 와 폭·높이 */
export interface Unit { fill: string; w: number; h: number }

/** 좌표 글. 망가진 값(NaN·지수 표기가 될 큰 수)이 SVG 를 깨지 않게 한다 */
export const num = (n: number): string => (Number.isFinite(n) ? String(Math.round(Math.max(-1e8, Math.min(1e8, n)) * 100) / 100) : "0")
export const xy = (x: number, y: number): string => `${num(x)},${num(y)}`
export const boxPath = ([l, t, r, b]: Box): string => `M${xy(l, t)} ${xy(r, t)} ${xy(r, b)} ${xy(l, b)}Z`
export const meet = (a: Box, b: Box): Box => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]
/** path 자료의 점들을 둘러싼 상자 */
export function bounds(d: string): Box {
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity
  for (const m of d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)) { const x = Number(m[1]), y = Number(m[2]); l = Math.min(l, x); t = Math.min(t, y); r = Math.max(r, x); b = Math.max(b, y) }
  return [l, t, r, b]
}

/** 짧은 글 조각 모음. 조각이 쌓이면 한 글로 합친다: 조각마다 글 개체를 들면 점 수백만 개짜리 그림이 만든 글의 몇 배를 쓴다 */
export function pieces(): { add(s: string): void; size(): number; join(): string } {
  let text = "", tail: string[] = [], size = 0
  return {
    add(s) { tail.push(s); size += s.length; if (tail.length === 4096) { text += tail.join(""); tail = [] } },
    size: () => size,
    join: () => text + tail.join(""),
  }
}

export class EmfCanvas {
  readonly frame: Box
  /** 그린 것 수 */
  drawn = 0
  private readonly out = pieces()
  private readonly ids = new Map<string, string>()
  /** 자르기 도형마다 만든 정의. 점 100만 개짜리 도형 아래에서 그릴 때마다 그 글을 다시 만들면 사각형 20만 개가 60초를 넘긴다 */
  private readonly clips = new WeakMap<ClipShape, string>()
  private open: string[] = []

  constructor(readonly width: number, readonly height: number, private readonly budget: WmfBudget) { this.frame = [0, 0, width, height] }

  private emit(t: string): void { this.budget.chars -= t.length; this.out.add(t) }

  /** 같은 정의는 한 번만 싣고 url(#id) 를 돌려준다 */
  def(tag: string, attrs: string, body: string): string {
    const key = `${tag}${attrs}>${body}`
    let id = this.ids.get(key)
    if (!id) { id = `e${this.ids.size}`; this.ids.set(key, id); this.emit(`<${tag} id="${id}"${attrs}>${body}</${tag}>`) }
    return `url(#${id})`
  }

  unit(w: number, h: number, body: string): Unit {
    return { fill: this.def("pattern", ` width="${w}" height="${h}" patternUnits="userSpaceOnUse"`, body), w, h }
  }

  /**
   * 기준점 (x, y) 에 맞춘 무늬로 상자 안의 도형을 채우는 칠. 작은 무늬는 상자만 한 타일(128 안팎까지)에 여러 칸 깔아 그 타일을 되풀이한다. librsvg 는 화소마다 되풀이한 수에,
   * 칠할 때마다 타일 넓이에 비례해 시간을 쓴다: 8 × 8 무늬로 다 칠한 3780 × 2512 그림이 PNG 로 바꾸는 3초 상한을 넘어 빠졌고, 타일이 늘 128 이면 9 × 9 도형 1,000개가 5초를 넘었다
   */
  pattern(u: Unit, x: number, y: number, [l, t, r, b]: Box): string {
    const span = (n: number, room: number): number => n * (Math.max(1, Math.ceil(Math.min(128, room) / n)) || 1) // 망가진 변환으로 자른 상자는 NaN 이다
    const w = span(u.w, r - l), h = span(u.h, b - t), at = ` x="${num(x)}" y="${num(y)}"`
    if (w === u.w && h === u.h) return this.def("pattern", `${at} href="${u.fill.slice(4, -1)}"`, "")
    return this.def("pattern", `${at} width="${w}" height="${h}" patternUnits="userSpaceOnUse"`, `<path d="M0,0H${w}V${h}H0Z" fill="${u.fill}"/>`)
  }

  /** 자르고 남는 상자. 남는 곳이 없으면 null */
  room(clip: Clip): Box | null {
    const b = meet(clip.box, this.frame)
    return b[2] <= b[0] || b[3] <= b[1] ? null : b
  }

  /** 글 조각 t 를 자르기 안에 싣는다. 자르기가 앞 조각과 같으면 묶음을 이어 쓰고, 남는 곳이 없으면 싣지 않는다 */
  put(t: string, clip: Clip): void {
    const room = this.room(clip)
    if (!room) return
    const [l, top, r, b] = room, want: string[] = []
    if (l > 0 || top > 0 || r < this.width || b < this.height) want.push(this.def("clipPath", "", `<rect x="${num(l)}" y="${num(top)}" width="${num(r - l)}" height="${num(b - top)}"/>`))
    for (const s of clip.shapes) {
      let id = this.clips.get(s)
      if (!id) this.clips.set(s, id = this.def("clipPath", "", `<path d="${s.d}"${s.evenOdd ? ` clip-rule="evenodd"` : ""}/>`))
      want.push(id)
    }
    if (want.length !== this.open.length || want.some((id, k) => id !== this.open[k])) {
      this.emit("</g>".repeat(this.open.length) + want.map(id => `<g clip-path="${id}">`).join(""))
      this.open = want
    }
    this.emit(t)
    this.drawn++
  }

  /**
   * 비트맵의 원본 상자(왼쪽·위·폭·높이 화소, 음수 폭·높이는 뒤집기)를 단위 정사각형 → 그림 행렬 m 자리에 싣는다. 상자가 비트맵 밖으로 나가면 비트맵과 겹친 곳을
   * 대상 전체에 편다(rhwp 1351000 한컴 PDF 182·185~187쪽: 2~3화소 넓은 상자 4개). 늘이지 않는 레코드(exact)는 밖의 자리를 비운다
   */
  image(px: Pixels, src: Box, m: Affine, clip: Clip, exact: boolean, opacity = 1): void {
    let [x, y, w, h] = src
    if (w < 0) { x += w; w = -w; m = mulAffine(m, [-1, 0, 0, 1, 1, 0]) }
    if (h < 0) { y += h; h = -h; m = mulAffine(m, [1, 0, 0, -1, 0, 1]) }
    const [l, t, r, b] = meet([x, y, x + w, y + h], [0, 0, px.width, px.height]), cw = r - l, ch = b - t
    if (!(cw > 0) || !(ch > 0)) return
    let data = px.data
    if (cw !== px.width || ch !== px.height) {
      data = new Uint8Array(cw * ch * 4)
      for (let k = 0; k < ch; k++) data.set(px.data.subarray(((t + k) * px.width + l) * 4, ((t + k) * px.width + r) * 4), k * cw * 4)
    }
    if (exact) m = mulAffine(m, [cw / w, 0, 0, ch / h, (l - x) / w, (t - y) / h])
    const upright = Math.abs(m[1]) < 0.005 && Math.abs(m[2]) < 0.005 && m[0] > 0 && m[3] > 0
    const at = upright ? ` x="${num(m[4])}" y="${num(m[5])}" width="${num(m[0])}" height="${num(m[3])}"` : ` width="1" height="1" transform="matrix(${m.map(num).join(" ")})"`
    this.put(`<image${at}${opacity < 1 ? ` opacity="${num(opacity)}"` : ""} preserveAspectRatio="none" href="${pngUri({ data, width: cw, height: ch })}"/>`, clip)
  }

  /** SVG 조각 body 의 view 상자를 단위 정사각형 → 그림 행렬 m 자리에 싣는다 */
  picture(body: string, [l, t, r, b]: Box, m: Affine, clip: Clip): void {
    this.put(`<g transform="matrix(${m.map(num).join(" ")})"><svg width="1" height="1" viewBox="${num(l)} ${num(t)} ${num(r - l)} ${num(b - t)}" preserveAspectRatio="none">${body}</svg></g>`, clip)
  }

  /** 점 a 에서 b 로 색이 바뀌는 선형 그라데이션 칠 */
  gradient(a: Point, b: Point, from: number[], to: number[]): string {
    return this.def("linearGradient", ` x1="${num(a[0])}" y1="${num(a[1])}" x2="${num(b[0])}" y2="${num(b[1])}" gradientUnits="userSpaceOnUse"`,
      `<stop stop-color="${rgb(from)}"/><stop offset="1" stop-color="${rgb(to)}"/>`)
  }

  /** 꼭짓점마다 색이 다른 삼각형. 색이 한 방향으로만 바뀌면 선형 그라데이션 하나, 아니면 잘게 나눠 평균색으로 칠한다(SVG 에는 세 색 보간이 없다) */
  triangle(p: Point[], c: number[][], clip: Clip, depth = 0): void {
    if (!this.room(clip)) return // 싣지 않는 삼각형은 글자 상한에 안 잡힌다: 잘려 나간 10만 개가 6초였다
    const d = `M${p.map(q => xy(q[0], q[1])).join(" ")}Z`
    const ex = p[1][0] - p[0][0], ey = p[1][1] - p[0][1], fx = p[2][0] - p[0][0], fy = p[2][1] - p[0][1], det = ex * fy - ey * fx
    if (Math.abs(det) < 1e-6) return
    // 색 성분마다 바뀌는 방향·빠르기, 가장 빠른 성분의 방향이 축
    const slope = [0, 1, 2].map(k => { const u = c[1][k] - c[0][k], w = c[2][k] - c[0][k]; return [(u * fy - w * ey) / det, (w * ex - u * fx) / det] })
    const axis = slope.reduce((a, b) => (Math.hypot(b[0], b[1]) > Math.hypot(a[0], a[1]) ? b : a)), len = Math.hypot(axis[0], axis[1])
    if (len < 1e-9) { this.put(`<path d="${d}" fill="${rgb(c[0])}"/>`, clip); return }
    const ux = axis[0] / len, uy = axis[1] / len, size = Math.max(Math.hypot(ex, ey), Math.hypot(fx, fy))
    if (slope.every(s => Math.abs(s[0] * uy - s[1] * ux) * size <= 2)) {
      const along = p.map(q => (q[0] - p[0][0]) * ux + (q[1] - p[0][1]) * uy), lo = Math.min(...along), hi = Math.max(...along)
      const at = (t: number): Point => [p[0][0] + ux * t, p[0][1] + uy * t]
      this.put(`<path d="${d}" fill="${this.gradient(at(lo), at(hi), c[along.indexOf(lo)], c[along.indexOf(hi)])}"/>`, clip)
      return
    }
    if (depth === 3) {
      const mean = rgb([0, 1, 2].map(k => (c[0][k] + c[1][k] + c[2][k]) / 3))
      this.put(`<path d="${d}" fill="${mean}" stroke="${mean}" stroke-width="0.5"/>`, clip)
      return
    }
    const half = <T extends number[]>(a: T, b: T): T => a.map((v, k) => (v + b[k]) / 2) as T
    const q = [half(p[0], p[1]), half(p[1], p[2]), half(p[2], p[0])], e = [half(c[0], c[1]), half(c[1], c[2]), half(c[2], c[0])]
    this.triangle([p[0], q[0], q[2]], [c[0], e[0], e[2]], clip, depth + 1)
    this.triangle([q[0], p[1], q[1]], [e[0], c[1], e[1]], clip, depth + 1)
    this.triangle([q[2], q[1], p[2]], [e[2], e[1], c[2]], clip, depth + 1)
    this.triangle([q[0], q[1], q[2]], [e[0], e[1], e[2]], clip, depth + 1)
  }

  svg(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(this.width)} ${num(this.height)}" preserveAspectRatio="none" xml:space="preserve">${this.out.join()}${"</g>".repeat(this.open.length)}</svg>`
  }
}

const rgb = (c: number[]): string => `#${c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`

// ─── 비트맵 화소 ───

export const pngUri = (px: Pixels): string => `data:image/png;base64,${Buffer.from(encodePng(px.width, px.height, px.data, PNG_LEVEL)).toString("base64")}`

/** 한 색을 투명으로 */
export function clear(px: Pixels, [r, g, b]: number[]): void {
  for (let i = 0, d = px.data; i < d.length; i += 4) if (d[i] === r && d[i + 1] === g && d[i + 2] === b) d[i + 3] = 0
}

/** 바닥을 바꾸지 않는 화소를 투명으로(wmf-svg 의 dibPng 와 같은 규칙): SRCAND 의 흰색, SRCPAINT·SRCINVERT 의 검정. 그 밖 래스터 연산은 그대로 덮는다 */
export function clearByRop(px: Pixels, rop: number): void {
  if (rop === 0x008800c6) clear(px, [255, 255, 255])
  else if (rop === 0x00ee0086 || rop === 0x00660046) clear(px, [0, 0, 0])
}

/** 흑백뿐인 무늬의 검정 화소 비율, 다른 색이 있으면 null */
export function blackShare(px: Pixels): number | null {
  let black = 0
  for (let i = 0, d = px.data; i < d.length; i += 4) {
    if (d[i] !== d[i + 1] || d[i] !== d[i + 2] || (d[i] && d[i] !== 255)) return null
    if (!d[i]) black++
  }
  return black / (px.width * px.height)
}
