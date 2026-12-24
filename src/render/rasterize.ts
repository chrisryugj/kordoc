/** SVG → PNG/JPEG 래스터 — sharp optional 의존 (미설치 시 KordocError, SVG 경로는 sharp 불필요) */

import { KordocError, OPTIONAL_DEP_INSTALL_HINT } from "../utils.js"
import { faceClassForRaster, firstFamily, fontBlankEm, measureTextWidth } from "../hwpx/text-metrics.js"
import { prepareRasterFonts } from "./raster-fonts.js"
import { flushHeifCache, toBuffer, type SharpCache } from "../image/webp.js"
import { SLOT, type ImageFile, type RasterPage } from "./page-images.js"
import { rasterImages, type SvgImageCache } from "./raster-images.js"
import { HFT } from "./hft-symbols.js"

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
export type SharpLike = ((input: Buffer, opts?: { density?: number; limitInputPixels?: number; unlimited?: boolean; ignoreIcc?: boolean }) => {
  png(opts?: { compressionLevel?: number }): { toBuffer(): Promise<Buffer> }
  jpeg(opts?: { quality?: number; chromaSubsampling?: string; optimizeCoding?: boolean }): { toBuffer(): Promise<Buffer> }
  extract(region: { left: number; top: number; width: number; height: number }): ReturnType<SharpLike>
  resize(width: number, height: number, opts?: { fit?: "fill" }): ReturnType<SharpLike>
  toBuffer(): Promise<Buffer>
  metadata(): Promise<{ width?: number; height?: number; space?: string; hasAlpha?: boolean }>
}) & SharpCache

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
const isUnlimited = (svg: string | RasterPage): boolean => !(typeof svg === "string" ? svg : svg.svg).includes("<!DOCTYPE")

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

/** SVG 문자열(또는 그림을 떼어 낸 SVG)을 PNG로 래스터. widthPt/heightPt는 SVG 캔버스 크기(pt). */
export async function rasterizeSvg(
  svg: string | RasterPage,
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
  const source = await rasterSource(sharp, svg, new Map(), warnings)
  const render = async (scale: number): Promise<RasterizeResult> => {
    // sharp 의 SVG 기본 밀도 72DPI 기준. 배율 지수는 프로브 값, 픽셀 크기·실배율은 산출물에서 읽는다
    const png = await sharp(source(scale), { density: densityFor(scale, exponent), limitInputPixels: 268402689, unlimited: isUnlimited(svg) })
      .png()
      .toBuffer()
    flushHeifCache(sharp) // rasterizePageSvg 와 같다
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

// ─── 쪽 → librsvg 입력 ────────────────────

/**
 * 태그(속성 값 속 ">" 까지. 속성 수는 정규식 스택이 넘치지 않게 999개까지)와 그 안의 그림 data URI. 본문에 적힌 같은 꼴의 글은 태그 밖이라 그대로
 * 둔다. base64 가 값 끝까지 이어질 때만(줄을 바꿔 적은 것 포함) 떼어 낸다: 퍼센트로 적은 글자에서 끊긴 앞 조각만 풀면 그림이 깨진다. 그런 그림은
 * librsvg 가 그대로 읽는다
 */
const TAG = /<[^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*){0,999}>/g, IMAGE_URI = /data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)(?=["')])/g
/** base64 로 한 번에 바꾸는 바이트(3의 배수) */
const BASE64_PIECE = 3 * 256 * 1024

/** 쪽 → 배율마다 librsvg 에 넘길 바이트. 그림을 뗀 글만 고치고 그림은 끝에 한 번 담는다: 그림 글이 6,400만 자인 쪽은 글을 고칠 때마다 그만큼을 베꼈다 */
async function rasterSource(sharp: SharpLike, page: string | RasterPage, cache: SvgImageCache, warnings: string[]): Promise<(scale: number) => Buffer> {
  if (typeof page === "string") {
    const found: ImageFile[] = []
    const take = (_uri: string, mime: string, b64: string): string => `${SLOT}${found.push({ mime, bytes: Buffer.from(b64, "base64") }) - 1}${SLOT}`
    page = { svg: page.replace(TAG, tag => tag.replace(IMAGE_URI, take)), images: found }
  }
  const images = await rasterImages(sharp, page, cache, warnings)
  let text = fitTextLength(strokeSyntheticBold(page.svg))
  if (text.includes(HAN) && await (hollow ??= isHollow(sharp))) text = fillHollow(text)
  return scale => {
    // 자리표 사이의 글(짝수째)과 그림(홀수째)을 차례로 담는다. 그림은 base64 문자열을 따로 만들지 않고 조각마다 바로 쓴다
    const parts = thickenThinLines(text, scale).split(SLOT).map((s, i) => {
      const img = i % 2 ? images[Number(s)] : undefined
      return img ? { head: `data:${img.mime};base64,`, bytes: toBuffer(img.bytes) } : { head: i % 2 ? "" : s }
    })
    const out = Buffer.allocUnsafe(parts.reduce((n, p) => n + Buffer.byteLength(p.head) + (p.bytes ? Math.ceil(p.bytes.length / 3) * 4 : 0), 0))
    let at = 0
    for (const { head, bytes } of parts) {
      at += out.write(head, at)
      for (let o = 0; bytes && o < bytes.length; o += BASE64_PIECE) at += out.write(bytes.toString("base64", o, o + BASE64_PIECE), at, "latin1")
    }
    return out
  }
}

// ─── 비어 있는 옛한글 음절 ────────────────────

/**
 * 함초롬바탕 보통 굵기 파일은 옛한글 "ᄒᆞ"·"ᄒᆞᆫ" 두 음절을 빈 글자로 합친다(자모로 만든 5,456음절을 그려 봄. 진하게와 함초롬돋움은 괜찮다).
 * Chromium 은 text-run 이 적는 font-feature-settings 로 그 합침을 끄지만 librsvg 는 이 속성을 읽지 않는다. 같은 파일의 사용자 영역 글자는
 * 그려지므로, 한 번 그려 보아 비었으면 그것으로 바꿔 쓴다
 */
export const fillHollow = (svg: string): string => svg.replace(/\u1112\u119e(?:(\u11ab)|(?![\u11a8-\u11ff\ud7cb-\ud7fb]))/g, (_m, n?: string) => n ? "\uf53a" : "\uf537")
const HAN = "\u1112\u119e"
let hollow: Promise<boolean> | undefined
async function isHollow(sharp: SharpLike): Promise<boolean> {
  const draw = (t: string): Promise<Buffer> => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><text x="4" y="32" font-size="30" font-family="'HCR Batang'">${t}</text></svg>`)).png().toBuffer()
  return (await draw(HAN)).equals(await draw(" "))
}

// ─── 합성 진하게 ────────────────────

/** 굵은 글꼴 파일이 없는 글꼴(font-family 첫 이름): HY 계열·휴먼 계열·한컴돋움·한컴바탕, 바탕·돋움·굴림·궁서와 그 고정폭 */
const NO_BOLD_FACE = /^(HY|휴먼|Haansoft (Dotum|Batang)$|한컴(돋움|바탕)$|(Batang|Dotum|Gulim|Gungsuh)(Che)?$|New Gulim$)/
const TEXT_OPEN = /<text\b([^>]*)>/g

/**
 * 굵은 글꼴 파일이 없는 글꼴의 진하게를 한컴처럼 그린다: 글을 채운 뒤 같은 색 테두리를 글자 크기 2.5% 두께로 긋는다
 * (한컴 PDF 의 진하게 글이 모두 채움+테두리(2 Tr), 선 두께 = 크기 × 0.025: HY헤드라인M 17·20·25pt, 한컴돋움 12·15pt, HY견고딕 17pt 같은 비율.
 * 돋움체 22문서·바탕 8·돋움 7·굴림 2·바탕체 2문서도 같다). HFT 글꼴의 진하게는 가로획·세로획이 똑같이 크기 2% 만큼 두껍다(한양신명조·한양중고딕 7문서 16자).
 * librsvg 의 font-weight 합성 진하게(fontconfig embolden)는 그 1.7배쯤 두꺼워 제목 글자가 뭉쳤다
 */
export function strokeSyntheticBold(svg: string): string {
  if (!svg.includes('font-weight="bold"')) return svg
  return svg.replace(TEXT_OPEN, (m, attrs: string) => {
    if (!attrs.includes('font-weight="bold"')) return m
    const face = attrOf(attrs, "font-family")?.split(",")[0].trim().replace(/^['"]|['"]$/g, "")
    const size = Number(attrOf(attrs, "font-size")), grow = !face ? 0 : NO_BOLD_FACE.test(face) ? 0.025 : HFT.test(face) ? 0.02 : 0
    if (!grow || !(size > 0) || attrOf(attrs, "stroke") !== undefined) return m
    const color = attrOf(attrs, "fill") ?? "#000000"
    return `<text${dropAttr(attrs, "font-weight")} stroke="${color}" stroke-width="${svgNum(size * grow)}">`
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
 * 글자마다 자리를 적은 글(x 목록)도 자리마다 tspan 으로 옮긴다. 세로로 놓는 글(y 목록)이나 자식 요소가 있는 글은 그대로 둔다
 */
export function fitTextLength(svg: string): string {
  if (!/textLength=|<text x="[-\d.]+ /.test(svg)) return svg
  return svg.replace(PLAIN_TEXT, (m, attrs: string, body: string) => {
    const lenAttr = attrOf(attrs, "textLength"), xAttr = attrOf(attrs, "x"), spots = xAttr?.split(" ") ?? []
    if (spots.length > 1 && lenAttr === undefined) {
      const text = unescapeXml(body)
      if (text.length !== spots.length || attrOf(attrs, "y")?.includes(" ")) return m
      return `<text${dropAttr(attrs, "x")}>${spots.map((v, i) => `<tspan x="${v}">${escapeText(text[i])}</tspan>`).join("")}</text>`
    }
    if (lenAttr === undefined || xAttr === undefined) return m
    const len = Number(lenAttr), x0 = Number(xAttr), size = Number(attrOf(attrs, "font-size"))
    const glyphs = attrOf(attrs, "lengthAdjust") === "spacingAndGlyphs"
    // x 목록("10 20")은 Number 가 NaN
    if (!(len > 0) || !xAttr.trim() || !Number.isFinite(x0) || (glyphs && !(size > 0))) return m
    const parts = [...graphemes.segment(unescapeXml(body))].map(s => s.segment)
    // 묶음 폭 = 첫 글자의 그 글 글꼴(font-family 첫 이름) 폭표 폭(em×1000), 폭표가 없으면 한컴 기본 폭. 옛한글 자모 묶음·결합 부호는 글자 하나 몫.
    // 한컴 기본 폭으로만 나누면 전각 부호를 쓰는 글꼴(HY견고딕 가운뎃점 1em)의 부호 자리가 좁아 다음 글자가 부호를 덮었다
    const face = firstFamily(attrOf(attrs, "font-family")), faceClass = faceClassForRaster(attrOf(attrs, "data-face") ?? face), spaceEm = fontBlankEm(face)
    const ems = parts.map(p => measureTextWidth(String.fromCodePoint(p.codePointAt(0)!), 1000, 100, { faceClass, spaceEm }))
    const total = ems.reduce((a, b) => a + b, 0), n = parts.length, blanks = parts.filter(p => p === " ").length
    if (!(total > 0)) return m
    // 빈칸 폭은 브라우저와 같이 센다: 글꼴 빈칸 + letter-spacing + word-spacing + (spacing 이면) 남는 폭을 글자 사이(n − 1)로 나눈 몫(more).
    // 나머지가 글자 몫이고 글자 폭에 비례해 나눈다(한컴의 자간, 브라우저는 똑같이 나눈다). 줄 맞춤이 글자마다 똑같이 더한 폭(data-gap)은 뺀다.
    // spacingAndGlyphs 는 폭표 폭 자리에 가로 배율 k 를 건다
    const extra = (name: string): number => Number(attrOf(attrs, name)) || 0
    const ls = extra("letter-spacing"), ws = extra("word-spacing"), even = extra("data-gap"), wide = ls * n + ws * blanks
    const em = size > 0 ? size / 1000 : (len - wide) / total, nat = total * em + wide, k = glyphs ? len / nat : 1
    const more = glyphs || n < 2 ? 0 : (len - nat) / (n - 1), blank = spaceEm * em + ls + ws + more
    const inked = total - spaceEm * blanks, unit = inked > 0 ? ((glyphs ? nat : len + more) - blank * blanks - even * (n - blanks)) / inked : em
    if (!(k > 0) || !(unit > 0)) return m
    let a = ["x", "textLength", "lengthAdjust", "letter-spacing", "word-spacing", "data-gap", "data-face"].reduce(dropAttr, attrs)
    if (glyphs) {
      const scale = `matrix(${Math.round(k * 10000) / 10000} 0 0 1 ${svgNum(x0 * (1 - k))} 0)`
      const t = attrOf(a, "transform")
      a = t === undefined ? `${a} transform="${scale}"` : a.replace(/\stransform="[^"]*"/, ` transform="${t} ${scale}"`)
    }
    let at = 0
    const spans = parts.map((p, i) => { const s = `<tspan x="${svgNum(x0 + at)}">${escapeText(p)}</tspan>`; at += p === " " ? blank : ems[i] * unit + even; return s })
    // 밑줄: librsvg 는 자리를 준 tspan 에 부모 글의 밑줄을 긋지 않고, tspan 에 걸면 글자 원래 폭에서 끊긴다. 같은 글꼴의 빈칸(잉크 없음)
    // 줄을 x 에서 놓아 밑줄만 긋고 글 폭(textLength) 끝에서 자른다. 빈칸은 0.15em 이상으로 보고 넉넉히 놓는다
    const deco = attrOf(a, "text-decoration"), w = at - more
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

/** 도형 요소의 선 굵기(글자 테두리는 뺀다)와 뒤이은 점선 무늬(line-style.ts dashAttrs) */
const STROKE = /<(line|rect|path|ellipse|polyline|polygon)\b([^>]*?) stroke-width="([\d.]+)"((?: stroke-linecap="round")? stroke-dasharray="([\d.,]+)")?/g

/**
 * 한 화소보다 가는 선은 한 화소 굵기로 긋는다. 한컴 PDF 의 0.1mm 칸 선(0.24pt)은 100dpi 에서 1/3 화소인데 PDF 뷰어는 한 화소 검은 선으로
 * 그린다(licbyl 15971359 1쪽). librsvg 는 덮은 넓이만큼 옅게 칠해 표 선이 회색으로 흐렸다. 가로·세로 선은 화소 줄에 맞춰 또렷하게(crispEdges).
 * 그림 심볼·무늬(defs)는 제 좌표계라 손대지 않는다
 */
export function thickenThinLines(svg: string, scale: number): string {
  const px = 1 / scale, at = svg.lastIndexOf("</defs>") + 1
  return svg.slice(0, at) + svg.slice(at).replace(STROKE, (m, tag: string, attrs: string, w: string, tail = "", dash?: string) => {
    // 제 배율이 걸린 글자 조각(pua-display)은 em 좌표라 뺀다
    if (!(Number(w) < px) || attrs.includes(" transform=")) return m
    const flat = tag === "line" && (attrOf(attrs, "x1") === attrOf(attrs, "x2") || attrOf(attrs, "y1") === attrOf(attrs, "y2"))
    // 둥근 끝은 굵기를 올린 만큼 길어져 틈을 메운다. 끝까지 잰 길이로 켜고 끝은 평평하게 한다
    const rest = dash && tail.includes("linecap") ? ` stroke-dasharray="${dash.split(",").map((v, i) => Number((Number(v) + (i % 2 ? -1 : 1) * Number(w)).toFixed(3))).join(",")}"` : tail
    return `<${tag}${attrs} stroke-width="${px.toFixed(3)}"${flat ? ` shape-rendering="crispEdges"${dash ? ` stroke-dasharray="${crispDash(dash.split(",").map(Number), px)}"` : ""}` : rest}`
  })
}

/**
 * 화소 줄에 맞춰 긋는 점선의 켬·끔. 화소는 가운데가 덮여야 칠해져 한 화소보다 짧은 점은 자리에 따라 통째로 빠진다(폭 1000 PNG 의 0.12mm
 * 점선은 점이 서른 개쯤마다 뭉텅이로 비고, 0.2mm 원형 점선은 긴 파선이 됐다). PDF 뷰어처럼 점을 한 화소로 늘리고 그만큼 틈을 줄여 점 수를
 * 지킨다. 틈도 한 화소는 남긴다
 */
function crispDash(dash: number[], px: number): string {
  return dash.flatMap((v, i) => {
    if (i % 2) return []
    const on = Math.max(px, v)
    return [on.toFixed(5), Math.max(px, v + dash[i + 1] - on).toFixed(5)]
  }).join(",")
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
export async function rasterizePageSvg(svg: string | RasterPage, widthPt: number, heightPt: number, options: PageRasterOptions = {}): Promise<PageRasterResult> {
  const sharp = await loadSharp()
  if (!(widthPt > 0) || !(heightPt > 0)) throw new KordocError(`잘못된 페이지 크기: ${widthPt}x${heightPt}pt`)
  const maxW = options.maxWidthPx ?? 1400
  const maxH = options.maxHeightPx ?? 4000
  const scale = Math.min(maxW / widthPt, maxH / heightPt, 2)
  const format = options.format ?? "png"
  const exponent = await probeDensityExponent(sharp)
  const warnings: string[] = []
  const source = await rasterSource(sharp, svg, options.svgImages ?? new Map(), warnings)
  const pipeline = sharp(source(scale), { density: densityFor(scale, exponent), limitInputPixels: 268402689, unlimited: isUnlimited(svg) })
  const data = format === "jpeg" ? await pipeline.jpeg({ quality: options.quality ?? 85 }).toBuffer() : await pipeline.png().toBuffer()
  // libvips 연산 캐시는 읽은 SVG(그림 글과 푼 그림)를 쪽 열댓 장까지 붙잡고 그 메모리를 제 한도에 세지 않는다
  flushHeifCache(sharp)
  const { w, h } = await actualSize(sharp, data, Math.round(widthPt * scale), Math.round(heightPt * scale))
  return { data, mimeType: format === "jpeg" ? "image/jpeg" : "image/png", widthPx: w, heightPx: h, scale: w / widthPt, ...(warnings.length ? { warnings } : {}) }
}
