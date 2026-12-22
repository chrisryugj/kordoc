/**
 * 쪽 래스터(librsvg)에 넘기는 그림. 래스터가 못 그리는 형식은 PNG 로 바꾸고, 화소가 많은 쪽은 큰 그림을 줄인다. 상한은 쪽마다 푸는 화소(시간),
 * 줄인 뒤 남는 화소(메모리), 쪽끼리 함께 쓰려고 드는 바이트에 건다. SVG·HTML 출력의 그림은 바꾸지 않는다(래스터 직전에만 부른다)
 */

import { createHash } from "node:crypto"
import { bmpRowsToPng } from "../image/bmp-png.js"
import { toPng } from "../image/format.js"
import { newPixelBudget, spendPixels, type PixelBudget } from "../image/transcode.js"
import { toBuffer } from "../image/webp.js"
import { imagePixelCount } from "../qr.js"
import type { ImageFile, RasterPage } from "./page-images.js"
import type { SharpLike } from "./rasterize.js"

/** SVG 그림 하나를 래스터하는 시간 상한(ms) */
const SVG_IMAGE_TIMEOUT_MS = 3000
/** 문서 하나(같은 cache)의 SVG 그림 래스터 시간 합 상한(ms) */
const SVG_IMAGES_BUDGET_MS = 20_000
const svgImageSpent = new WeakMap<SvgImageCache, number>()
/** 미리 래스터한 SVG 그림의 긴 변 목표(px) */
const SVG_IMAGE_SIDE = 1600

/** 쪽 하나를 그릴 때 푸는 그림 화소 합이 이보다 크면 큰 그림을 줄인다(RGBA 64MB). 코퍼스 1MB 넘는 문서 446건의 34,101쪽 가운데 66쪽 */
const RASTER_IMAGE_PIXELS = 16_000_000
/** 줄여도 남기는 한 장의 화소: 그림 하나로 채운 A4 쪽을 가장 큰 배율(2px/pt)로 그린 크기 */
const RASTER_IMAGE_MIN_PIXELS = 2_000_000
/** 줄인 뒤 한 쪽의 그림 화소 합 상한(RGBA 256MB): 큰 그림이 수십 장이거나 아주 작은 부분만 보이는 그림 */
const MAX_DRAWN_PIXELS = 64_000_000
/** 그림 한 장의 화소 상한(section-prep.ts 가 실제 사진에 허용하는 값) */
const MAX_INPUT_PIXELS = 300_000_000
/** 한 쪽을 그리며 푸는 그림 화소 합 상한(시간): 1비트 PNG 로 4초, 사진으로 14초 남짓. 코퍼스 쪽은 많아야 1.5억 */
const MAX_PAGE_PIXELS = 2_000_000_000
/** 쪽끼리 함께 쓰려고 들고 있는 바꾼 그림의 바이트 합 상한 */
const MAX_CACHE_BYTES = 32 * 1024 * 1024

/** 같은 문서의 쪽들이 함께 쓰는 그림 래스터 결과: 그림 바이트의 해시 → PNG(못 그린 SVG 그림은 null, 바꾸지 못해 그대로 둔 그림은 "keep") */
export type SvgImageCache = Map<string, ImageFile | null | "keep">

/** 쪽의 그림을 래스터에 넘길 것으로. 뺀 그림은 null 이고 까닭은 warnings 에 적는다 */
export async function rasterImages(sharp: SharpLike, page: RasterPage, cache: SvgImageCache, warnings: string[]): Promise<Array<ImageFile | null>> {
  const budget: PixelBudget = { ...newPixelBudget(), left: MAX_PAGE_PIXELS }
  const images = await rasterSvgImages(sharp, page.images, cache, warnings, budget)
  await shrinkImages(sharp, images, page.svg, budget)
  if (budget.skipped.size) warnings.push(`화소가 너무 많은 그림 ${budget.skipped.size}개를 빼고 그렸습니다(한 장 ${MAX_INPUT_PIXELS / 1e8}억, 한 쪽의 화소 합 ${MAX_PAGE_PIXELS / 1e8}억까지)`)
  return images
}

/** 그림이 XML(SVG) 인가: 앞 몇 바이트만 본다(BOM·공백 다음 "<") */
function looksXml(b: Uint8Array): boolean {
  const head = toBuffer(b.subarray(0, 48)).toString("utf8").replace(/^\ufeff/, "").trimStart()
  return head.startsWith("<")
}

/**
 * 쪽 래스터(librsvg)가 그리는 그림인가: PNG·JPEG 뿐이고 MIME 도 바이트와 맞아야 한다(2.63 실측: BMP·GIF·WebP·TIFF·JPEG 로 적힌 PNG 는
 * 빈 자리). 바이트로 PNG·JPEG·SVG·그 밖을 가른다
 */
function imageKind(h: Uint8Array): "png" | "jpeg" | "svg" | "other" {
  if (h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4e && h[3] === 0x47) return "png"
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return "jpeg"
  return looksXml(h) ? "svg" : "other"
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
 * 쪽의 그림들을 래스터가 그릴 수 있는 것으로 바꾼다. SVG 그림(MIME 과 상관없이 바이트가 XML 이면)은 미리 PNG 로 바꾼다. 쪽 래스터(rsvg)가
 * 쪽마다 그림 SVG 를 다시 그리면 use 를 백만 번 펼치는 2KB 그림 하나가 쪽 렌더 전체를 실패시키거나("SVG rendering failed") 장마다 0.5초를
 * 더했다. 그림마다 한 번(cache), SVG_IMAGE_TIMEOUT_MS 안에 그린 것만 PNG 로 넣고, 못 그린 그림은 빼고(null) warnings 에 적는다.
 * 래스터가 못 그리는 비트맵(BMP·GIF·WebP·TIFF·WMF 안 비트맵 등, 꼬리말 BMP 로고가 PNG 에서 빠지던 것)도 그림마다 한 번 PNG 로 바꾸고,
 * 바꾸지 못한 그림(EMF·상한을 넘은 WMF·손상)은 그대로 두고 warnings 에 적는다. 화소 예산에 걸린 그림은 빼고 budget.skipped 에 차례를 적는다.
 * MIME 만 틀린 PNG·JPEG 는 MIME 을 고쳐 적는다
 */
export async function rasterSvgImages(sharp: SharpLike, images: ImageFile[], cache: SvgImageCache, warnings: string[], budget: PixelBudget = newPixelBudget()): Promise<Array<ImageFile | null>> {
  const out: Array<ImageFile | null> = []
  for (const [i, img] of images.entries()) {
    const kind = imageKind(img.bytes)
    if (kind === "png" || kind === "jpeg") { out.push({ bytes: img.bytes, mime: `image/${kind}` }); continue }
    const key = createHash("sha1").update(img.bytes).digest("base64")
    let v = cache.get(key)
    if (v === undefined) {
      if (kind === "svg") {
        // 문서(cache) 하나의 SVG 그림 래스터 시간 합 상한: 넘은 뒤의 SVG 그림은 그리지 않고 뺀다
        const spent = svgImageSpent.get(cache) ?? 0
        const t0 = Date.now()
        const png = spent < SVG_IMAGES_BUDGET_MS ? await svgImagePng(sharp, toBuffer(img.bytes)) : null
        svgImageSpent.set(cache, spent + Date.now() - t0)
        v = png && { bytes: png, mime: "image/png" }
        if (!png) warnings.push(spent < SVG_IMAGES_BUDGET_MS
          ? `SVG 그림 하나를 그리지 못해(그리기 오류 또는 시간 상한 ${SVG_IMAGE_TIMEOUT_MS / 1000}초) 빼고 그렸습니다`
          : `SVG 그림 래스터 시간 합이 ${SVG_IMAGES_BUDGET_MS / 1000}초를 넘어 남은 SVG 그림 하나를 빼고 그렸습니다`)
      } else {
        budget.over = false
        // BMP 는 싣기 전에 바꾸는 큰 그림(drawableImage)과 같은 길로: 32비트의 넷째 바이트를 투명도로 보지 않는다
        const png = bmpRowsToPng(img.bytes) ?? await toPng(new Uint8Array(img.bytes.buffer, img.bytes.byteOffset, img.bytes.byteLength), budget)
        // 예산은 쪽마다 새로 준다: 다른 쪽에서는 바꿀 수 있으니 cache 에 적지 않는다
        if (!png && budget.over) { budget.skipped.add(String(i)); out.push(null); continue }
        v = png ? { bytes: png, mime: "image/png" } : "keep"
        if (!png) warnings.push(`그림 하나(${img.mime.replace("image/", "")})를 PNG 로 바꾸지 못해 래스터에서 빠질 수 있습니다`)
      }
      remember(cache, key, v)
    }
    out.push(v === "keep" ? img : v)
  }
  return out
}

/** 결과를 적고, 든 바이트가 상한을 넘으면 먼저 적은 것부터 놓는다 */
function remember(cache: SvgImageCache, key: string, v: ImageFile | null | "keep"): void {
  cache.set(key, v)
  const size = (x: ImageFile | null | "keep") => x && x !== "keep" ? x.bytes.length : 0
  let held = 0
  for (const x of cache.values()) held += size(x)
  for (const [k, x] of cache) {
    if (held <= MAX_CACHE_BYTES || k === key) break
    if (size(x)) { cache.delete(k); held -= size(x) }
  }
}

/** 그림 심볼(자리표 번호)과 잘라 놓은 그림(보이는 상자와 그림 전체 크기): svg-objects.ts 가 적는 꼴 */
const IMAGE_SYMBOL = /<symbol id="(\w+)"[^>]*><image\b[^>]*href="\x01(\d+)\x01"/g
const CROPPED_USE = /viewBox="\S+ \S+ (\S+) (\S+)" preserveAspectRatio="none"><use href="#(\w+)" x="0" y="0" width="(\S+)" height="(\S+)"/g

/**
 * 화소가 많은 쪽의 큰 그림을 줄인다(images 를 고친다). librsvg 는 쪽에 놓인 그림을 모두 원래 화소대로 풀어 들어(화소당 4바이트) 1,200만 화소
 * 사진 열두 장을 놓은 보도자료 쪽 하나가 600MB 였다. 화소 합이 RASTER_IMAGE_PIXELS 를 넘는 쪽만, 큰 그림부터 같은 화소 수로 맞춰 합을 그
 * 절반으로 줄인다. 잘라 놓은 그림은 보이는 부분의 화소로 재어, 일부만 크게 보이는 그림이 흐려지지 않게 한다. librsvg 처럼 색 프로필·EXIF
 * 방향은 보지 않는다. CMYK JPEG 는 색을 다르게 바꾸므로 MAX_DRAWN_PIXELS 안에서는 그대로 둔다
 */
async function shrinkImages(sharp: SharpLike, images: Array<ImageFile | null>, svg: string, budget: PixelBudget): Promise<void> {
  const sum = (list: number[]): number => list.reduce((a, b) => a + b, 0)
  const pixels = images.map(img => img && /^image\/(png|jpeg)$/.test(img.mime) ? imagePixelCount(img.bytes) : 0)
  if (sum(pixels) <= RASTER_IMAGE_PIXELS) return
  const drop = (i: number): void => { images[i] = null; pixels[i] = 0; budget.skipped.add(String(i)) }
  for (const [i, px] of pixels.entries()) if (px > MAX_INPUT_PIXELS || !spendPixels(budget, px)) drop(i)

  const slots = new Map(Array.from(svg.matchAll(IMAGE_SYMBOL), m => [m[1], Number(m[2])] as const))
  /** 그림 전체 넓이 / 보이는 넓이 */
  const zoom = images.map(() => 1)
  for (const [, w, h, id, fullW, fullH] of svg.matchAll(CROPPED_USE)) {
    const at = slots.get(id)
    if (at !== undefined) zoom[at] = Math.max(zoom[at], (Number(fullW) * Number(fullH)) / (Number(w) * Number(h)))
  }
  const seen = pixels.map((px, i) => px / zoom[i])
  let left = RASTER_IMAGE_PIXELS / 2, cap = 0
  for (const [i, px] of [...seen].sort((a, b) => a - b).entries()) {
    cap = Math.max(left / (seen.length - i), RASTER_IMAGE_MIN_PIXELS)
    if (px > cap) break
    left -= px
  }
  const want = pixels.map((px, i) => seen[i] > cap ? cap * zoom[i] : px)
  const over = Math.max(1, sum(want) / MAX_DRAWN_PIXELS)
  /** 원래 화소대로 두는 그림(CMYK·읽지 못한 그림)이 줄인 크기보다 더 쓸 수 있는 화소 */
  let spare = MAX_DRAWN_PIXELS - sum(want) / over
  for (const [i, px] of pixels.entries()) {
    const k = Math.sqrt(want[i] / over / px), extra = px - want[i] / over
    if (!(k < 1)) continue
    const image = sharp(toBuffer(images[i]!.bytes), { limitInputPixels: MAX_INPUT_PIXELS, ignoreIcc: true })
    try {
      const { width, height, space, hasAlpha } = await image.metadata()
      if (space === "cmyk" && extra <= spare) { spare -= extra; continue }
      const small = image.resize(Math.max(1, Math.round(width! * k)), Math.max(1, Math.round(height! * k)), { fit: "fill" })
      images[i] = hasAlpha ? { bytes: await small.png({ compressionLevel: 1 }).toBuffer(), mime: "image/png" }
        // 허프만 표를 그림마다 새로 짜면(optimizeCoding) 계수를 다 들고 두 번 돌아 1,600만 화소 한 장에 90MB 를 더 쥔다
        : { bytes: await small.jpeg({ quality: 95, chromaSubsampling: "4:4:4", optimizeCoding: false }).toBuffer(), mime: "image/jpeg" }
    } catch {
      if (extra <= spare) spare -= extra
      else drop(i)
    }
  }
}
