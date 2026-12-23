/**
 * 채움(hc:fillBrush: 면색·무늬·그러데이션·그림) → SVG. 칸·표 영역·표·쪽 배경 상자와 도형이 같이 쓴다.
 *
 * 한컴 PDF 를 재서 정한 모양(단위 HWPUNIT, 100 = 1pt):
 *  - 무늬: 100dpi 8×8 화소(간격 5.76pt·선 0.72pt) 그림을 상자 왼쪽 위보다 0.36pt 바깥부터 깐다(rhwp issue8978 fill-patterns-0-6)
 *  - 그러데이션: 중심(centerX·Y %)이 첫 색, 가장 먼 끝이 끝 색이고 step 개의 띠로 나뉜다. 번짐 중심(stepCenter %)은 띠 절반이 놓이는 자리다.
 *    LINEAR 는 (sin θ, −cos θ) 방향으로 양쪽에 같은 비율(rhwp issue6551 113424 7쪽: 각 110·단계 2·번짐 중심 8 의 첫 띠가 전체의 8%),
 *    RADIAL 은 원(반지름 = 가장 먼 꼭짓점), SQUARE 는 각도만큼 돌린 정사각형(반폭 = 가장 먼 변), CONICAL 은 각도 방향이 첫 색이고 양쪽으로
 *    반 바퀴 뒤가 끝 색(rhwp hwp3-sample11 50·140쪽)
 *  - 그림: 화소 하나가 0.75pt. 가운데·모서리에 놓는 그림은 상자보다 크면 그 방향으로만 줄고(rhwp issue8575 shape_image_fill),
 *    ZOOM 은 비율을 지켜 상자에 맞추되 배율을 1% 단위로 올린다(칸 158.8×41.3pt 의 1211×355 그림이 16%, rhwp aift 40쪽 61·62%, 156365417 19·20%).
 *    바둑판은 제 크기 그대로 위·왼쪽부터 되풀이한다(rhwp 2025 행정업무운영 편람 255쪽 TILE_VERT_RIGHT)
 */

import { imagePixels } from "./image-clip.js"
import type { ImageLook, RenderBorderFill, RenderBrush } from "./head-styles.js"
import type { RenderImage, SvgDef } from "./svg-content.js"

export interface PaintBox { x: number; y: number; w: number; h: number }

/** 채움이 defs(그러데이션·무늬·그림 심볼)를 더하는 자리. 전 구역 공유 */
export interface PaintHost {
  defs: SvgDef[]
  images: Map<string, RenderImage>
  /** 같은 채움을 되쓰는 표: 내용 → defs id */
  ids: Map<string, string>
  /** 지금까지 흐린 넓이(pt²) — 그림 그림자·부드러운 가장자리의 상한(pic-effects) */
  blurred?: number
  /** SVG 글자 상한에서 그만큼 쓴다(넘으면 던진다) */
  spend: (chars: number) => void
  warn: (key: string, text: string) => void
}

const pt = (u: number): string => String(Math.round(u) / 100)
const n4 = (v: number): string => String(Math.round(v * 1e4) / 1e4)

/**
 * 이미지 심볼 등록(바이너리당 1회): data URI 를 defs 에 한 번만 넣고 <use> 로 참조한다.
 * occurrence마다 dataURI를 재emit하면 반복 참조 문서에서 SVG 문자열이 기하급수로
 * 커져 RangeError/OOM (소형 입력 DoS). viewBox 100×100 + preserveAspectRatio none
 * 이라 <use width/height>가 기존 <image width/height> stretch와 동일하게 스케일된다.
 * 심볼은 그림 원본만 가리키고 data URI 는 쪽 조립 때 만든다(svgDefText): 장면이 그림을 base64 로 풀어 들면
 * 그림 많은 96MB HWP 하나를 짜 두기만 해도 그림 바이트의 1.33배를 쥐었다
 */
export function imageSymbol(loaded: RenderImage, defs: SvgDef[]): string {
  if (!loaded.symId) {
    loaded.symId = `bin${defs.length}`
    defs.push({
      symbol: loaded.symId, image: loaded,
      head: `<symbol id="${loaded.symId}" viewBox="0 0 100 100" preserveAspectRatio="none"><image width="100" height="100" preserveAspectRatio="none" href="`,
      tail: `"/></symbol>`,
    })
  }
  return loaded.symId
}

/** key 의 defs 항목을 한 번만 만든다 */
export function defOnce(host: PaintHost, key: string, make: (id: string) => string): string {
  let id = host.ids.get(key)
  if (id === undefined) {
    id = `paint${host.defs.length}`
    const text = make(id)
    host.spend(text.length)
    host.defs.push(text)
    host.ids.set(key, id)
  }
  return id
}

const DEF_REF = /(?:href="#|url\(#)([^")]+)/g
const defIndex = new WeakMap<SvgDef[], { n: number; at: Map<string, number> }>()
/** defs 가운데 쪽 본문이 쓰는 id 와 그 항목이 다시 가리키는 것만 원래 차례로. 모든 쪽에 문서의 그러데이션·칸 자르기를 다 싣지 않는다 */
export function pickDefs(defs: SvgDef[], ids: Iterable<string>): SvgDef[] {
  let index = defIndex.get(defs)
  if (index?.n !== defs.length) defIndex.set(defs, index = { n: defs.length, at: new Map(defs.map((d, k) => [/\bid="([^"]+)"/.exec(typeof d === "string" ? d : d.head)?.[1] ?? "", k])) })
  const hit = new Set<number>(), stack = [...ids]
  while (stack.length) {
    const k = index.at.get(stack.pop()!)
    if (k === undefined || hit.has(k)) continue
    hit.add(k)
    const d = defs[k]
    if (typeof d === "string") for (const m of d.matchAll(DEF_REF)) stack.push(m[1])
  }
  return [...hit].sort((a, b) => a - b).map(k => defs[k])
}
/** 쪽 본문이 쓰는 defs id 를 used 에 모은다 */
export function collectRefs(body: string, used: Set<string>): void {
  for (const m of body.matchAll(DEF_REF)) used.add(m[1])
}

// ─── 그러데이션 ───────────────────────────────────

type Grad = NonNullable<RenderBrush["grad"]>
/** 띠로 그리는 단계 수 상한. 이보다 촘촘한 단계는 이어진 그러데이션과 눈으로 갈리지 않는다 */
const MAX_BANDS = 40

/** 첫 색에서 u(0~1) 만큼 간 색 */
function rampColor(colors: string[], u: number): string {
  const at = Math.max(0, Math.min(1, u)) * (colors.length - 1), k = Math.min(colors.length - 2, Math.floor(at)), f = at - k
  if (colors.length < 2) return colors[0]
  const c = (s: string, i: number): number => parseInt(s.slice(1 + i * 2, 3 + i * 2), 16)
  return "#" + [0, 1, 2].map(i => Math.round(c(colors[k], i) + (c(colors[k + 1], i) - c(colors[k], i)) * f).toString(16).padStart(2, "0").toUpperCase()).join("")
}
/** 띠 비율 u 가 놓이는 자리(번짐 중심 앞뒤로 띠 절반씩) */
const bandAt = (g: Grad, u: number): number => {
  const m = Math.max(0, Math.min(100, g.mid)) / 100
  return u < 0.5 ? u * 2 * m : m + (u - 0.5) * 2 * (1 - m)
}
/** 띠마다 [시작, 끝, 색]. 단계가 많으면 bands 개로 줄인다 */
function bandsOf(g: Grad, max: number): Array<[number, number, string]> {
  const n = Math.max(1, Math.min(max, Math.round(g.step) || 1))
  return Array.from({ length: n }, (_, i) => [bandAt(g, i / n), bandAt(g, (i + 1) / n), rampColor(g.colors, n > 1 ? i / (n - 1) : 0)])
}
/** 자리(0 = 중심, 1 = 가장 먼 끝)마다의 색 */
function rampStops(g: Grad): Array<[number, string]> {
  if (g.colors.length < 2) return [[0, g.colors[0]]]
  if (g.step > 0 && g.step < MAX_BANDS) return bandsOf(g, MAX_BANDS).flatMap(([a, b, c]) => [[a, c], [b, c]] as Array<[number, string]>)
  const out: Array<[number, string]> = g.colors.map((c, i) => [bandAt(g, i / (g.colors.length - 1)), c])
  // 번짐 중심이 가운데가 아니면 중간색 자리를 하나 더 준다
  if (g.colors.length === 2 && g.mid !== 50) out.splice(1, 0, [bandAt(g, 0.5), rampColor(g.colors, 0.5)])
  return out
}
const stopsSvg = (stops: Array<[number, string]>): string => stops.map(([o, c]) => `<stop offset="${n4(o)}" stop-color="${c}"/>`).join("")

function gradientDef(g: Grad, b: PaintBox, id: string): string {
  const cx = b.x + b.w * g.cx / 100, cy = b.y + b.h * g.cy / 100
  const far = Math.max(cx - b.x, b.x + b.w - cx, cy - b.y, b.y + b.h - cy)
  const corners = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].map(([x, y]) => [x - cx, y - cy])
  const rad = g.angle * Math.PI / 180
  if (g.type === "RADIAL") {
    const r = Math.max(...corners.map(([x, y]) => Math.hypot(x, y)))
    return `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${pt(cx)}" cy="${pt(cy)}" r="${pt(r)}">${stopsSvg(rampStops(g))}</radialGradient>`
  }
  if (g.type === "SQUARE" || g.type === "CONICAL") {
    // 무늬 속 좌표는 무늬 칸의 왼쪽 위가 원점이다
    const ox = cx - b.x, oy = cy - b.y, bands = bandsOf(g, 64), turn = g.type === "SQUARE" ? ` transform="rotate(${g.angle} ${pt(ox)} ${pt(oy)})"` : ""
    let s = ""
    if (g.type === "SQUARE") for (const [, to, c] of [...bands].reverse()) s += `<rect x="${pt(ox - far * to)}" y="${pt(oy - far * to)}" width="${pt(far * to * 2)}" height="${pt(far * to * 2)}" fill="${c}"/>`
    else {
      const R = far * 3, at = (t: number, sign: number): string => `${pt(ox + R * Math.cos(rad + sign * t * Math.PI))} ${pt(oy - R * Math.sin(rad + sign * t * Math.PI))}`
      for (const [from, to, c] of bands) for (const sign of [1, -1]) s += `<path d="M${pt(ox)} ${pt(oy)}L${at(from, sign)}L${at((from + to) / 2, sign)}L${at(to, sign)}Z" fill="${c}"/>`
    }
    return `<pattern id="${id}" patternUnits="userSpaceOnUse" x="${pt(b.x)}" y="${pt(b.y)}" width="${pt(b.w)}" height="${pt(b.h)}"><rect width="${pt(b.w)}" height="${pt(b.h)}" fill="${g.colors[g.colors.length - 1]}"/><g${turn}>${s}</g></pattern>`
  }
  const dx = Math.sin(rad), dy = -Math.cos(rad), along = corners.map(([x, y]) => x * dx + y * dy)
  const fwd = Math.max(...along), back = -Math.min(...along), r = Math.max(fwd, back), stops = rampStops(g)
  // 중심이 상자 끝이면 한쪽만, 아니면 양쪽으로 같은 비율
  const eps = r * 1e-3, one = back <= eps ? 1 : fwd <= eps ? -1 : 0
  const [x1, y1, x2, y2] = one ? [cx, cy, cx + dx * r * one, cy + dy * r * one] : [cx - dx * r, cy - dy * r, cx + dx * r, cy + dy * r]
  const all: Array<[number, string]> = one ? stops : [...[...stops].reverse().map(([o, c]) => [0.5 - o / 2, c] as [number, string]), ...stops.map(([o, c]) => [0.5 + o / 2, c] as [number, string])]
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${pt(x1)}" y1="${pt(y1)}" x2="${pt(x2)}" y2="${pt(y2)}">${stopsSvg(all)}</linearGradient>`
}

// ─── 무늬 ─────────────────────────────────────────

/**
 * 8×8 화소 무늬의 선(화소 좌표). 빗금은 이웃 무늬와 이어지게 모서리 밖까지 긋는다.
 * 이름과 모양이 거꾸로다: SLASH 가 "\\", BACK_SLASH 가 "/"(rhwp issue8978 fill-patterns-0-6.hancom2024.hwpx 한컴 2024 PDF)
 */
const HATCH_LINES: Record<string, string> = {
  HORIZONTAL: "M0 3.5H8", VERTICAL: "M3.5 0V8", CROSS: "M0 3.5H8M3.5 0V8",
  SLASH: "M3-1L9 5M-1 3L5 9", BACK_SLASH: "M9-1L-1 9M-1 1L1-1M7 9L9 7",
  CROSS_DIAGONAL: "M-1-2L10 9M-1 6L2 9M7-2L10 1M-1 6L6-1M4 9L9 4",
}
function hatchDef(h: NonNullable<RenderBrush["hatch"]>, b: PaintBox, id: string): string {
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" x="${pt(b.x - 36)}" y="${pt(b.y - 36)}" width="5.76" height="5.76"><path transform="scale(0.72)" d="${HATCH_LINES[h.style]}" stroke="${h.color}" fill="none"/></pattern>`
}

// ─── 그림 ─────────────────────────────────────────

type ImageBrush = NonNullable<RenderBrush["image"]>
/** 그림이 상자 안에 놓이는 자리. tile 이면 그 자리부터 되풀이하는 방향 */
function placeImage(im: ImageBrush, img: RenderImage, b: PaintBox): PaintBox & { tile?: "x" | "y" | "xy" } {
  const size = im.mode === "TOTAL" || im.mode === "FIT" ? null : imagePixels(img)
  if (!size || !(size.w > 0) || !(size.h > 0)) return { ...b }
  const nw = size.w * 75, nh = size.h * 75
  /** 상자보다 큰 그림은 왼쪽·위에 붙고 넘친 데는 잘린다. at 0 = 앞, 0.5 = 가운데, 1 = 끝 */
  const put = (w: number, h: number, ax: number, ay: number): PaintBox => ({ x: b.x + Math.max(0, b.w - w) * ax, y: b.y + Math.max(0, b.h - h) * ay, w, h })
  if (im.mode === "ZOOM") {
    // 배율은 1% 단위로 올린 값이다
    const k = Math.ceil(Math.min(b.w / nw, b.h / nh) * 100 - 1e-6) / 100
    return put(nw * k, nh * k, 0.5, 0.5)
  }
  const right = im.mode.endsWith("RIGHT"), bottom = im.mode.endsWith("BOTTOM")
  if (im.mode.startsWith("TILE")) return { ...put(nw, nh, right ? 1 : 0, bottom ? 1 : 0), tile: im.mode === "TILE" ? "xy" : im.mode.startsWith("TILE_HORZ") ? "x" : "y" }
  return put(Math.min(nw, b.w), Math.min(nh, b.h), im.mode.startsWith("LEFT") ? 0 : im.mode.startsWith("RIGHT") ? 1 : 0.5, im.mode.endsWith("TOP") ? 0 : bottom ? 1 : 0.5)
}

const useSvg = (sym: string, p: PaintBox): string => `<use href="#${sym}" x="${pt(p.x)}" y="${pt(p.y)}" width="${pt(p.w)}" height="${pt(p.h)}"/>`

/**
 * 그림의 투명·밝기·명암·회색조·흑백 → 그림을 감싸는 <g> 의 속성(없으면 ""). 한컴 PDF 그림 화소와 원본을 견준 식(값 0~1):
 * v' = g·v + (1 − g)/2 + 밝기·(1 + g)/2, g = 명암이 양수면 1/(1 − 명암), 음수면 1 + 명암
 * (rhwp 143E433F503322BD33 밝기 70·명암 −50: 0→197·98→245, employment_service −25·40: 185→138·249→244, 편람 10·0: 203→228).
 * 회색조는 밝기값(0.299·0.587·0.114)이고 흑백은 그 값을 가운데서 가른다(rhwp pr-149: 127 까지 검정)
 */
export function imageLookAttrs(im: ImageLook, host: PaintHost): string {
  const c = im.contrast / 100, g = c > 0 ? 1 / (1 - Math.min(c, 0.99)) : 1 + c, off = (1 - g) / 2 + im.bright / 100 * (1 + g) / 2
  const gray = im.effect === "GRAY_SCALE" || im.effect === "BLACK_WHITE", dim = im.opacity < 1 ? ` opacity="${im.opacity}"` : ""
  if (!gray && g === 1 && off === 0) return dim
  const row = (k: number): string => [0, 1, 2].map(i => n4(g * (gray ? [0.299, 0.587, 0.114][i] : i === k ? 1 : 0))).join(" ") + ` 0 ${n4(off)}`
  const cut = im.effect === "BLACK_WHITE" ? `<feComponentTransfer>${["R", "G", "B"].map(f => `<feFunc${f} type="discrete" tableValues="0 1"/>`).join("")}</feComponentTransfer>` : ""
  const id = defOnce(host, `look|${row(0)}|${gray}|${cut !== ""}`, k => `<filter id="${k}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="${row(0)} ${row(1)} ${row(2)} 0 0 0 1 0"/>${cut}</filter>`)
  return `${dim} filter="url(#${id})"`
}
const withLook = (im: ImageLook, svg: string, host: PaintHost): string => { const a = imageLookAttrs(im, host); return a ? `<g${a}>${svg}</g>` : svg }

function loadedImage(im: ImageBrush, host: PaintHost): RenderImage | undefined {
  const img = host.images.get(im.ref)
  if (!img) host.warn(`brush-image:${im.ref}`, `그림 채움 이미지(${im.ref}) 없음: 채움 생략`)
  return img
}
/** 그림 무늬: 상자 하나가 무늬 한 칸이거나(되풀이하지 않는 그림) 그림 하나가 한 칸(바둑판) */
function imagePattern(im: ImageBrush, img: RenderImage, b: PaintBox, host: PaintHost): string {
  const sym = imageSymbol(img, host.defs), p = placeImage(im, img, b)
  const cell: PaintBox = { x: p.tile && p.tile !== "y" ? p.x : b.x, y: p.tile && p.tile !== "x" ? p.y : b.y, w: p.tile && p.tile !== "y" ? p.w : b.w, h: p.tile && p.tile !== "x" ? p.h : b.h }
  // 무늬 속 좌표는 무늬 칸의 왼쪽 위가 원점이다
  const box = `x="${pt(cell.x)}" y="${pt(cell.y)}" width="${pt(cell.w)}" height="${pt(cell.h)}"`, pic = withLook(im, useSvg(sym, { ...p, x: p.x - cell.x, y: p.y - cell.y }), host)
  return defOnce(host, `img|${box}|${pic}`, id => `<pattern id="${id}" patternUnits="userSpaceOnUse" ${box}>${pic}</pattern>`)
}

// ─── 상자·도형 ─────────────────────────────────────

/** 그러데이션·무늬 → fill 속성. b 는 그 도형의 좌표계 */
function brushFills(br: RenderBrush, b: PaintBox, host: PaintHost): string[] {
  const out: string[] = [], at = `${pt(b.x)},${pt(b.y)}`, size = `${pt(b.w)},${pt(b.h)}`
  if (br.hatch) out.push(` fill="url(#${defOnce(host, `hatch|${br.hatch.style}|${br.hatch.color}|${at}`, id => hatchDef(br.hatch!, b, id))})"`)
  if (br.grad && b.w > 0 && b.h > 0) out.push(` fill="url(#${defOnce(host, `grad|${JSON.stringify(br.grad)}|${at}|${size}`, id => gradientDef(br.grad!, b, id))})"${br.grad.opacity < 1 ? ` fill-opacity="${br.grad.opacity}"` : ""}`)
  return out
}

/** 이보다 작은 띠(1mm 색 띠)는 화소에 맞추지 않는다. 배율에 따라 같은 띠가 3화소로도 4화소로도 그려진다 */
const CRISP_MIN = 300

/** 상자(칸·표 영역·표·쪽) 배경: 면색 → 무늬 → 그러데이션 → 그림. 칠할 것이 없으면 "" */
export function boxFillSvg(bf: RenderBorderFill | undefined, b: PaintBox, host: PaintHost): string {
  if (!bf || !(b.w > 0) || !(b.h > 0)) return ""
  // 칸 경계가 화소 가운데를 지나면 맞닿은 두 칸이 그 화소를 반씩 칠해, 같은 색 칸 사이에 옅은 줄이 보였다(편람 249쪽 회색 줄: 187 이어야 할 화소가 203)
  const br = bf.brush, size = `width="${pt(b.w)}" height="${pt(b.h)}"`, edge = Math.min(b.w, b.h) >= CRISP_MIN ? ` shape-rendering="crispEdges"` : ""
  let s = bf.fill ? `<rect x="${pt(b.x)}" y="${pt(b.y)}" ${size} fill="${bf.fill}"${br?.opacity !== undefined ? ` fill-opacity="${br.opacity}"` : ""}${edge}/>` : ""
  if (!br) return s
  // 같은 크기 칸들이 그러데이션·무늬 하나를 함께 쓰게 상자를 원점에 두고 옮긴다
  for (const f of brushFills(br, { x: 0, y: 0, w: b.w, h: b.h }, host)) s += `<rect transform="translate(${pt(b.x)} ${pt(b.y)})" ${size}${f}${edge}/>`
  const img = br.image && loadedImage(br.image, host)
  if (br.image && img) {
    const p = placeImage(br.image, img, b)
    if (p.tile) return s + `<rect x="${pt(b.x)}" y="${pt(b.y)}" ${size} fill="url(#${imagePattern(br.image, img, b, host)})"${edge}/>`
    const pic = withLook(br.image, useSvg(imageSymbol(img, host.defs), p), host)
    s += p.w > b.w + 1 || p.h > b.h + 1 ? `<svg x="${pt(b.x)}" y="${pt(b.y)}" ${size} viewBox="${pt(b.x)} ${pt(b.y)} ${pt(b.w)} ${pt(b.h)}" preserveAspectRatio="none">${pic}</svg>` : pic
  }
  return s
}

/** 도형의 fill 속성들을 겹칠 차례로. 비면 칠하지 않는다 */
export function shapeFills(br: RenderBrush | undefined, b: PaintBox, host: PaintHost): string[] {
  if (!br) return []
  const out: string[] = []
  if (br.color) out.push(` fill="${br.color}"${br.opacity !== undefined ? ` fill-opacity="${br.opacity}"` : ""}`)
  out.push(...brushFills(br, b, host))
  const img = br.image && loadedImage(br.image, host)
  if (br.image && img) {
    // 상자에 맞춰 늘이는 그림은 도형 상자 비율 좌표라 자리가 다른 도형도 무늬 하나를 함께 쓴다
    const total = br.image.mode === "TOTAL" || br.image.mode === "FIT", pic = total ? withLook(br.image, `<use href="#${imageSymbol(img, host.defs)}" width="1" height="1"/>`, host) : ""
    out.push(` fill="url(#${total ? defOnce(host, `total|${pic}`, k => `<pattern id="${k}" width="1" height="1" patternContentUnits="objectBoundingBox">${pic}</pattern>`) : imagePattern(br.image, img, b, host)})"`)
  }
  return out
}

/** 서식(칸·쪽 배경)이 쓰는 그림 참조. 실제로 쓰는 서식만 */
export function brushImageRefs(fills: Map<string, RenderBorderFill>, usedIds: Set<string>): string[] {
  const out: string[] = []
  for (const id of usedIds) { const ref = fills.get(id)?.brush?.image?.ref; if (ref) out.push(ref) }
  return out
}
