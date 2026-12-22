/** SVG → PNG/JPEG 래스터 — sharp optional 의존 (미설치 시 KordocError, SVG 경로는 sharp 불필요) */

import { KordocError, OPTIONAL_DEP_INSTALL_HINT } from "../utils.js"
import { faceClassForRaster, measureTextWidth } from "../hwpx/text-metrics.js"
import { prepareRasterFonts } from "./raster-fonts.js"
import { toPng } from "../image/format.js"

export interface RasterizeOptions {
  /** 출력 최대 폭 px (기본 1400) */
  maxWidthPx?: number
  /** 출력 최대 높이 px (기본 8000 — 멀티페이지 세로 스택 대비) */
  maxHeightPx?: number
  /** PNG 바이트 상한 (기본 4MB) — 초과 시 절반 스케일로 1회 재시도 */
  maxBytes?: number
}

export interface RasterizeResult {
  png: Buffer
  widthPx: number
  heightPx: number
  /** pt → px 배율 */
  scale: number
  /** 래스터하지 못해 뺀 SVG 그림 경고(있을 때만) */
  warnings?: string[]
}

/** sharp 최소 타입 — optional 의존이라 정적 import 없이 동적 로드 */
export type SharpLike = (input: Buffer, opts?: { density?: number; limitInputPixels?: number; unlimited?: boolean }) => {
  png(): { toBuffer(): Promise<Buffer> }
  jpeg(opts?: { quality?: number }): { toBuffer(): Promise<Buffer> }
  extract(region: { left: number; top: number; width: number; height: number }): ReturnType<SharpLike>
  toBuffer(): Promise<Buffer>
  metadata(): Promise<{ width?: number; height?: number }>
}

/**
 * pt 단위 SVG 의 density 배율 지수 — libvips/rsvg 조합에 따라 `density: 72×s` 가 s px/pt(선형)를 내기도,
 * s² px/pt 를 내기도 한다(sharp 0.35·vips 8.18·rsvg 2.62: pt 단위는 제곱, px 단위는 선형 — 실측 2026-09-06).
 * 배율을 가정하면 crop 픽셀 사각형이 실제 래스터와 어긋나 표 영역의 좌상단 1/4 만 잘려 나온다(v4.13.0 실사고).
 * 프로세스당 1회 프로브로 지수를 재고, 산출 픽셀 크기는 항상 실제 이미지에서 다시 읽는다.
 */
let densityExponent: number | null = null
const PROBE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100pt" height="100pt"><rect width="100" height="100" fill="#fff"/></svg>`

/** PNG IHDR 폭 (바이트 16~19, BE) — 프로브는 metadata 없이 읽는다 */
function pngWidth(buf: Buffer): number {
  return buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 ? buf.readUInt32BE(16) : 0
}

async function probeDensityExponent(sharp: SharpLike): Promise<number> {
  if (densityExponent !== null) return densityExponent
  try {
    const png = await sharp(Buffer.from(PROBE_SVG), { density: 144 }).png().toBuffer()
    const k = pngWidth(png) / 100
    const e = k > 0 ? Math.log(k) / Math.log(2) : 1
    densityExponent = Number.isFinite(e) && e > 0.5 ? Math.round(e * 4) / 4 : 1
  } catch {
    densityExponent = 1
  }
  return densityExponent
}

/**
 * 쪽 SVG 를 읽을 때 XML 기본 한도(속성 하나 10MB)를 끈다: 그림을 data URI 로 싣기 때문에 7.5MB 넘는 그림이 하나만 있어도 쪽
 * 전체가 실패했다(1.5MB 넘는 실문서 HWPX 133건 가운데 21건). DOCTYPE 이 있으면(우리가 만든 쪽 SVG 에는 없다) 엔티티 확장
 * 공격을 막는 한도라 그대로 둔다
 */
const isUnlimited = (svg: string): boolean => !svg.includes("<!DOCTYPE")

/** 요청 배율(px/pt) → sharp density */
function densityFor(scale: number, exponent: number): number {
  return 72 * Math.pow(scale, 1 / exponent)
}

/** 실제 픽셀 크기 — 보고값은 가정이 아니라 산출 이미지에서 읽는다 */
async function actualSize(sharp: SharpLike, data: Buffer, fallbackW: number, fallbackH: number): Promise<{ w: number; h: number }> {
  const w = pngWidth(data)
  if (w > 0 && data.length >= 24) return { w, h: data.readUInt32BE(20) }
  try {
    const m = await sharp(data).metadata()
    if (m.width && m.height) return { w: m.width, h: m.height }
  } catch { /* 폴백 */ }
  return { w: fallbackW, h: fallbackH }
}

export async function loadSharp(): Promise<SharpLike> {
  // 래스터 글꼴 환경(한컴 번들 글꼴 폴더)은 pango 가 첫 글을 그리기 전에 정해야 한다
  prepareRasterFonts()
  try {
    const mod: any = await import("sharp")
    return mod.default ?? mod
  } catch {
    throw new KordocError(
      'PNG 래스터에는 sharp가 필요합니다 (npm install sharp). sharp 없이 쓰려면 format: "svg" + output_path로 SVG 파일 저장을 사용하세요.' +
        OPTIONAL_DEP_INSTALL_HINT,
    )
  }
}

/** SVG 문자열을 PNG로 래스터. widthPt/heightPt는 SVG 캔버스 크기(pt). */
export async function rasterizeSvg(
  svg: string,
  widthPt: number,
  heightPt: number,
  options?: RasterizeOptions,
): Promise<RasterizeResult> {
  const sharp = await loadSharp()
  if (!(widthPt > 0) || !(heightPt > 0)) throw new KordocError(`잘못된 SVG 크기: ${widthPt}x${heightPt}pt`)
  const maxW = options?.maxWidthPx ?? 1400
  const maxH = options?.maxHeightPx ?? 8000
  const maxBytes = options?.maxBytes ?? 4 * 1024 * 1024

  const exponent = await probeDensityExponent(sharp)
  const warnings: string[] = []
  svg = fitTextLength(strokeSyntheticBold(await rasterSvgImages(svg, new Map(), warnings)))
  const render = async (scale: number): Promise<RasterizeResult> => {
    // sharp 의 SVG 기본 밀도 72DPI 기준. 배율 지수는 프로브 값, 픽셀 크기·실배율은 산출물에서 읽는다
    const png = await sharp(Buffer.from(thickenThinLines(svg, scale)), { density: densityFor(scale, exponent), limitInputPixels: 268402689, unlimited: isUnlimited(svg) })
      .png()
      .toBuffer()
    const { w, h } = await actualSize(sharp, png, Math.round(widthPt * scale), Math.round(heightPt * scale))
    return { png, widthPx: w, heightPx: h, scale: w / widthPt }
  }

  const scale = Math.min(maxW / widthPt, maxH / heightPt, 2)
  let result = await render(scale)
  if (result.png.length > maxBytes && scale > 0.25) {
    result = await render(scale / 2)
  }
  if (result.png.length > maxBytes) {
    throw new KordocError(
      `PNG가 상한(${(maxBytes / 1024 / 1024).toFixed(0)}MB)을 초과합니다 (${(result.png.length / 1024 / 1024).toFixed(1)}MB) — format: "svg" + output_path로 파일 저장을 사용하세요`,
    )
  }
  return warnings.length ? { ...result, warnings } : result
}

// ─── 쪽 안 SVG 그림 ────────────────────

/** SVG 그림 하나를 래스터하는 시간 상한(ms) */
const SVG_IMAGE_TIMEOUT_MS = 3000
/** 문서 하나(같은 cache)의 SVG 그림 래스터 시간 합 상한(ms) */
const SVG_IMAGES_BUDGET_MS = 20_000
const svgImageSpent = new WeakMap<SvgImageCache, number>()
/** 미리 래스터한 SVG 그림의 긴 변 목표(px) */
const SVG_IMAGE_SIDE = 1600
/** 쪽 SVG 의 그림 data URI(MIME 은 고정 낱말, base64 는 XML 에 그대로 쓰는 글자) */
const IMAGE_URI = /data:image\/([\w.+-]+);base64,([A-Za-z0-9+/=]+)/g

/** 같은 문서의 쪽들이 함께 쓰는 그림 래스터 결과: base64 → PNG data URI(못 그린 SVG 그림은 "", 바꾸지 못해 그대로 둔 그림은 KEEP) */
export type SvgImageCache = Map<string, string>
const KEEP = "keep"

/** base64 그림이 XML(SVG) 인가: 앞 몇 바이트만 푼다(BOM·공백 다음 "<") */
function looksXml(b64: string): boolean {
  const head = Buffer.from(b64.slice(0, 64), "base64").toString("utf8").replace(/^﻿/, "").trimStart()
  return head.startsWith("<")
}

/**
 * 쪽 래스터(librsvg)가 그리는 그림인가: PNG·JPEG 뿐이고 MIME 도 바이트와 맞아야 한다(2.63 실측: BMP·GIF·WebP·TIFF·JPEG 로 적힌 PNG 는
 * 빈 자리). 바이트로 PNG·JPEG·SVG·그 밖을 가른다
 */
function imageKind(b64: string): "png" | "jpeg" | "svg" | "other" {
  const h = Buffer.from(b64.slice(0, 16), "base64")
  if (h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4e && h[3] === 0x47) return "png"
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return "jpeg"
  return looksXml(b64) ? "svg" : "other"
}

/** SVG 그림 바이트 → PNG(긴 변 SVG_IMAGE_SIDE 안팎). 시간 상한을 넘거나 그리지 못하면 null */
async function svgImagePng(sharp: SharpLike, bytes: Buffer): Promise<Buffer | null> {
  const work = (async () => {
    const meta = await sharp(bytes, { limitInputPixels: 268402689 }).metadata()
    const side = Math.max(meta.width ?? 0, meta.height ?? 0)
    const k = side > 0 ? Math.min(2, Math.max(0.05, SVG_IMAGE_SIDE / side)) : 1
    return sharp(bytes, { density: 72 * k, limitInputPixels: 268402689 }).png().toBuffer()
  })()
  // 시간 상한에서 기다리기를 멈춘다(그리던 일은 뒤에서 끝난다: 그 결과·오류는 버린다)
  work.catch(() => undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), SVG_IMAGE_TIMEOUT_MS) })
  try {
    return await Promise.race([work, timeout])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 쪽 SVG 안 SVG 그림(data URI, MIME 과 상관없이 바이트가 XML 이면)을 미리 PNG 로 바꾼다. 쪽 래스터(rsvg)가 쪽마다 그림 SVG 를
 * 다시 그리면 use 를 백만 번 펼치는 2KB 그림 하나가 쪽 렌더 전체를 실패시키거나("SVG rendering failed") 장마다 0.5초를 더했다.
 * 그림마다 한 번(cache), SVG_IMAGE_TIMEOUT_MS 안에 그린 것만 PNG 로 넣고, 못 그린 그림은 빼고(href 비움) warnings 에 적는다.
 * 래스터가 못 그리는 비트맵(BMP·GIF·WebP·TIFF·WMF 안 비트맵 등, 꼬리말 BMP 로고가 PNG 에서 빠지던 것)도 그림마다 한 번 PNG 로 바꾸고,
 * 바꾸지 못한 그림(EMF·상한을 넘은 WMF·손상)은 그대로 두고 warnings 에 적는다. MIME 만 틀린 PNG·JPEG 는 MIME 을 고쳐 적는다.
 * SVG·HTML 출력은 바꾸지 않는다(래스터 직전에만 부른다)
 */
export async function rasterSvgImages(svg: string, cache: SvgImageCache, warnings?: string[]): Promise<string> {
  if (!svg.includes(";base64,")) return svg
  const todo = new Set<string>(), bitmaps = new Map<string, string>()
  let relabel = false
  for (const m of svg.matchAll(IMAGE_URI)) {
    const kind = imageKind(m[2])
    if (kind === "png" || kind === "jpeg") { if (m[1] !== kind) relabel = true; continue }
    if (cache.has(m[2])) continue
    if (kind === "svg") todo.add(m[2])
    else bitmaps.set(m[2], m[1])
  }
  for (const [b64, mime] of bitmaps) {
    const png = await toPng(new Uint8Array(Buffer.from(b64, "base64")))
    cache.set(b64, png ? `data:image/png;base64,${Buffer.from(png.buffer, png.byteOffset, png.byteLength).toString("base64")}` : KEEP)
    if (!png) warnings?.push(`그림 하나(${mime})를 PNG 로 바꾸지 못해 래스터에서 빠질 수 있습니다`)
  }
  if (todo.size) {
    const sharp = await loadSharp()
    for (const b64 of todo) {
      // 문서(cache) 하나의 SVG 그림 래스터 시간 합 상한: 넘은 뒤의 SVG 그림은 그리지 않고 뺀다
      const spent = svgImageSpent.get(cache) ?? 0
      const t0 = Date.now()
      const png = spent < SVG_IMAGES_BUDGET_MS ? await svgImagePng(sharp, Buffer.from(b64, "base64")) : null
      svgImageSpent.set(cache, spent + Date.now() - t0)
      cache.set(b64, png ? `data:image/png;base64,${png.toString("base64")}` : "")
      if (!png) warnings?.push(spent < SVG_IMAGES_BUDGET_MS
        ? `SVG 그림 하나를 그리지 못해(그리기 오류 또는 시간 상한 ${SVG_IMAGE_TIMEOUT_MS / 1000}초) 빼고 그렸습니다`
        : `SVG 그림 래스터 시간 합이 ${SVG_IMAGES_BUDGET_MS / 1000}초를 넘어 남은 SVG 그림 하나를 빼고 그렸습니다`)
    }
  }
  if (!cache.size && !relabel) return svg
  return svg.replace(IMAGE_URI, (m, mime: string, b64: string) => {
    const kind = imageKind(b64)
    if (kind === "png" || kind === "jpeg") return mime === kind ? m : `data:image/${kind};base64,${b64}`
    const v = cache.get(b64)
    return v === undefined || v === KEEP ? m : v
  })
}

// ─── 합성 진하게 ────────────────────

/** 굵은 글꼴 파일이 없는 한컴 글꼴(font-family 첫 이름): HY 계열·휴먼 계열·한컴돋움·한컴바탕 */
const NO_BOLD_FACE = /^(HY|휴먼|Haansoft (Dotum|Batang)$|한컴(돋움|바탕)$)/
const TEXT_OPEN = /<text\b([^>]*)>/g

/**
 * 굵은 글꼴 파일이 없는 글꼴의 진하게를 한컴처럼 그린다: 글을 채운 뒤 같은 색 테두리를 글자 크기 2.5% 두께로 긋는다
 * (한컴 PDF 의 진하게 글이 모두 채움+테두리(2 Tr), 선 두께 = 크기 × 0.025: HY헤드라인M 17·20·25pt, 한컴돋움 12·15pt, HY견고딕 17pt 같은 비율).
 * librsvg 의 font-weight 합성 진하게(fontconfig embolden)는 그 1.7배쯤 두꺼워 제목 글자가 뭉쳤다
 */
export function strokeSyntheticBold(svg: string): string {
  if (!svg.includes('font-weight="bold"')) return svg
  return svg.replace(TEXT_OPEN, (m, attrs: string) => {
    if (!attrs.includes('font-weight="bold"')) return m
    const face = attrOf(attrs, "font-family")?.split(",")[0].trim().replace(/^['"]|['"]$/g, "")
    const size = Number(attrOf(attrs, "font-size"))
    if (!face || !NO_BOLD_FACE.test(face) || !(size > 0) || attrOf(attrs, "stroke") !== undefined) return m
    const color = attrOf(attrs, "fill") ?? "#000000"
    return `<text${dropAttr(attrs, "font-weight")} stroke="${color}" stroke-width="${svgNum(size * 0.025)}">`
  })
}

// ─── 글 폭 맞춤(textLength) ────────────────────

/** 자식 요소 없는 글(쪽 SVG 의 글 조각·수식 글) */
const PLAIN_TEXT = /<text\b([^>]*)>([^<]*)<\/text>/g
const attrOf = (attrs: string, name: string): string | undefined => attrs.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
const dropAttr = (attrs: string, name: string): string => attrs.replace(new RegExp(`\\s${name}="[^"]*"`), "")
const XML_ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }
const unescapeXml = (s: string): string => s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) =>
  e[0] !== "#" ? XML_ENT[e] : String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))))
const escapeText = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const svgNum = (v: number): string => String(Math.round(v * 100) / 100)
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/**
 * 글 폭 맞춤(`textLength`·`lengthAdjust`)을 librsvg 가 그리는 꼴로 바꾼다(#388). 쪽 SVG 는 조판 캐시 폭대로 글 조각에 textLength 를 거는데,
 * sharp 의 librsvg(2.63 실측)는 textLength 도, x 목록·dx 목록도 무시하고 글꼴 원래 폭으로 그려 굵은 run 뒤 글·장평 줄인 칸 글이 옆 글을 덮었다.
 * 같은 librsvg 가 지키는 것은 tspan 마다의 x 와 transform 이라: 글자 묶음(grapheme)마다 tspan x 로 자리를 주고(spacing),
 * spacingAndGlyphs 는 글 자기 좌표에 가로 배율을 더 건다. 자리는 한컴 기본 폭표(함초롬 폭)의 글자 비율로 textLength 를 나눈다.
 * 글꼴 원래 폭은 래스터 글꼴(PC 마다 대체 글꼴)이라 알 수 없다. 배율은 그 폭표로 잰 폭에 대한 비율이다.
 * x 가 수 하나가 아니거나 자식 요소가 있는 글은 그대로 둔다
 */
export function fitTextLength(svg: string): string {
  if (!svg.includes("textLength=")) return svg
  return svg.replace(PLAIN_TEXT, (m, attrs: string, body: string) => {
    const lenAttr = attrOf(attrs, "textLength"), xAttr = attrOf(attrs, "x")
    if (lenAttr === undefined || xAttr === undefined) return m
    const len = Number(lenAttr), x0 = Number(xAttr), size = Number(attrOf(attrs, "font-size"))
    const glyphs = attrOf(attrs, "lengthAdjust") === "spacingAndGlyphs"
    // x 목록("10 20")은 Number 가 NaN
    if (!(len > 0) || !xAttr.trim() || !Number.isFinite(x0) || (glyphs && !(size > 0))) return m
    const parts = [...graphemes.segment(unescapeXml(body))].map(s => s.segment)
    // 묶음 폭 = 첫 글자의 그 글 글꼴(font-family 첫 이름) 폭표 폭(em×1000), 폭표가 없으면 한컴 기본 폭. 옛한글 자모 묶음·결합 부호는 글자 하나 몫.
    // 한컴 기본 폭으로만 나누면 전각 부호를 쓰는 글꼴(HY견고딕 가운뎃점 1em)의 부호 자리가 좁아 다음 글자가 부호를 덮었다
    const faceClass = faceClassForRaster(attrOf(attrs, "font-family")?.split(",")[0].trim().replace(/^['"]|['"]$/g, ""))
    const ems = parts.map(p => measureTextWidth(String.fromCodePoint(p.codePointAt(0)!), 1000, 100, { faceClass }))
    const total = ems.reduce((a, b) => a + b, 0)
    if (!(total > 0)) return m
    // letter-spacing·word-spacing(양쪽 정렬이 빈칸에 더한 몫)을 뺀 나머지가 글자 몫이다. letter-spacing 은 spacingAndGlyphs 면 자간이라 한컴처럼
    // 글자 폭에 비례해 나누고, spacing 이면 줄 맞춤이 글자마다 똑같이 더한 폭이다.
    // spacing: textLength 를 글자 비율로 나눈 자리. spacingAndGlyphs: 폭표 폭 자리에 가로 배율 k(배율 뒤 자리 = 같은 비율 자리)
    const ls = Number(attrOf(attrs, "letter-spacing")) || 0, ws = Number(attrOf(attrs, "word-spacing")) || 0
    const blanks = parts.filter(p => p === " ").length, wide = ls * parts.length + ws * blanks
    const nat = total * size / 1000, k = glyphs ? len / (nat + wide) : 1
    const unit = glyphs ? (nat + ls * parts.length) / total : (len - wide) / total
    if (!(k > 0) || !(unit > 0)) return m
    let a = ["x", "textLength", "lengthAdjust", "letter-spacing", "word-spacing"].reduce(dropAttr, attrs)
    if (glyphs) {
      const scale = `matrix(${Math.round(k * 10000) / 10000} 0 0 1 ${svgNum(x0 * (1 - k))} 0)`
      const t = attrOf(a, "transform")
      a = t === undefined ? `${a} transform="${scale}"` : a.replace(/\stransform="[^"]*"/, ` transform="${t} ${scale}"`)
    }
    let at = 0
    const spans = parts.map((p, i) => { const s = `<tspan x="${svgNum(x0 + at)}">${escapeText(p)}</tspan>`; at += ems[i] * unit + (glyphs ? 0 : ls) + (p === " " ? ws : 0); return s })
    // 밑줄: librsvg 는 자리를 준 tspan 에 부모 글의 밑줄을 긋지 않고, tspan 에 걸면 글자 원래 폭에서 끊긴다. 같은 글꼴의 빈칸(잉크 없음)
    // 줄을 x 에서 놓아 밑줄만 긋고 글 폭(textLength) 끝에서 자른다. 빈칸은 0.15em 이상으로 보고 넉넉히 놓는다
    const deco = attrOf(a, "text-decoration"), w = at
    if (!deco || !(size > 0)) return `<text${a}>${spans.join("")}</text>`
    a = dropAttr(a, "text-decoration")
    const id = `kordoc-fit-${++clipNo}`
    return `<clipPath id="${id}"><rect x="${svgNum(x0)}" y="-100000" width="${svgNum(w)}" height="200000"/></clipPath>` +
      `<text${a} x="${svgNum(x0)}" text-decoration="${deco}" clip-path="url(#${id})">${" ".repeat(Math.ceil(w / (0.15 * size)) + 1)}</text>` +
      `<text${a}>${spans.join("")}</text>`
  })
}
let clipNo = 0

// ─── 가는 선 ────────────────────

/** 도형 요소의 선 굵기(글자 테두리는 뺀다) */
const STROKE = /<(line|rect|path|ellipse|polyline|polygon)\b([^>]*?) stroke-width="([\d.]+)"/g

/**
 * 한 화소보다 가는 선은 한 화소 굵기로 긋는다. 한컴 PDF 의 0.1mm 칸 선(0.24pt)은 100dpi 에서 1/3 화소인데 PDF 뷰어는 한 화소 검은 선으로
 * 그린다(licbyl 15971359 1쪽). librsvg 는 덮은 넓이만큼 옅게 칠해 표 선이 회색으로 흐렸다. 가로·세로 선은 화소 줄에 맞춰 또렷하게(crispEdges).
 * 그림 심볼·무늬(defs)는 제 좌표계라 손대지 않는다
 */
export function thickenThinLines(svg: string, scale: number): string {
  const px = 1 / scale, at = svg.lastIndexOf("</defs>") + 1
  return svg.slice(0, at) + svg.slice(at).replace(STROKE, (m, tag: string, attrs: string, w: string) => {
    // 제 배율이 걸린 글자 조각(pua-display)은 em 좌표라 뺀다
    if (!(Number(w) < px) || attrs.includes(" transform=")) return m
    const flat = tag === "line" && (attrOf(attrs, "x1") === attrOf(attrs, "x2") || attrOf(attrs, "y1") === attrOf(attrs, "y2"))
    return `<${tag}${attrs} stroke-width="${px.toFixed(3)}"${flat ? ` shape-rendering="crispEdges"` : ""}`
  })
}

// ─── 페이지 단위 래스터 (#75 Task 5) ────────────────────

export type RasterFormat = "png" | "jpeg"

export interface PageRasterOptions {
  format?: RasterFormat
  /** 출력 최대 폭 px (기본 1400) */
  maxWidthPx?: number
  /** 출력 최대 높이 px (기본 4000 — 페이지 1장) */
  maxHeightPx?: number
  /** JPEG 품질 (기본 85) */
  quality?: number
  /** 쪽 안 SVG 그림 래스터 결과를 쪽끼리 함께 쓴다(rasterSvgImages). 없으면 쪽마다 새로 */
  svgImages?: SvgImageCache
}

export interface PageRasterResult {
  data: Buffer
  mimeType: "image/png" | "image/jpeg"
  widthPx: number
  heightPx: number
  /** pt → px 실배율 — crop 픽셀 좌표는 이 값으로만 환산한다 (DPI 재추정 금지) */
  scale: number
  /** 래스터하지 못해 뺀 SVG 그림 경고(있을 때만, 함께 쓰는 svgImages 면 그림마다 처음 한 번) */
  warnings?: string[]
}

/**
 * 페이지 standalone SVG 1장 → PNG/JPEG. 두 포맷은 같은 SVG·같은 배율을 쓴다.
 * 픽셀 크기·scale 은 산출 이미지에서 읽은 실제값(crop 은 이 scale 로만 환산).
 */
export async function rasterizePageSvg(svg: string, widthPt: number, heightPt: number, options: PageRasterOptions = {}): Promise<PageRasterResult> {
  const sharp = await loadSharp()
  if (!(widthPt > 0) || !(heightPt > 0)) throw new KordocError(`잘못된 페이지 크기: ${widthPt}x${heightPt}pt`)
  const maxW = options.maxWidthPx ?? 1400
  const maxH = options.maxHeightPx ?? 4000
  const scale = Math.min(maxW / widthPt, maxH / heightPt, 2)
  const format = options.format ?? "png"
  const exponent = await probeDensityExponent(sharp)
  const warnings: string[] = []
  svg = thickenThinLines(fitTextLength(strokeSyntheticBold(await rasterSvgImages(svg, options.svgImages ?? new Map(), warnings))), scale)
  const pipeline = sharp(Buffer.from(svg), { density: densityFor(scale, exponent), limitInputPixels: 268402689, unlimited: isUnlimited(svg) })
  const data = format === "jpeg" ? await pipeline.jpeg({ quality: options.quality ?? 85 }).toBuffer() : await pipeline.png().toBuffer()
  const { w, h } = await actualSize(sharp, data, Math.round(widthPt * scale), Math.round(heightPt * scale))
  return { data, mimeType: format === "jpeg" ? "image/jpeg" : "image/png", widthPx: w, heightPx: h, scale: w / widthPt, ...(warnings.length ? { warnings } : {}) }
}
