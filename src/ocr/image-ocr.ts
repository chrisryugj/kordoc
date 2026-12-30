/**
 * 이미지 직접 입력 OCR — PNG·JPEG·WebP·TIFF·GIF·AVIF·HEIC·BMP·PCX·DCX 를 PDF 래핑 없이 바로 파싱한다. 멀티페이지 TIFF·DCX 는 페이지마다.
 *
 * 내장 엔진(PP-OCRv5 korean)을 기본 적용하고, OcrProvider 가 주어지면 위임한다.
 * 좌표는 이미지 해상도(imageScale — 메타데이터 DPI, 없으면 A4·Letter 판형 추정, 그것도
 * 아니면 216dpi)로 PDF pt 공간에 환산해 기존 블록 파이프라인
 * (괘선 감지 → 선 기반 표 → 클러스터 → xy-cut)을 그대로 태운다.
 *
 * 디코딩은 optional dependency `sharp` — 미설치면 MISSING_DEPENDENCY 안내. sharp 가 못 읽는 BMP·PCX·DCX 는 kordoc 디코더(image/transcode·image/pcx),
 * HEIC 는 optional dependency `libheif-js`(image/heic)로 RGBA 로 디코딩해 sharp 에 넘긴다.
 */

import { WatermarkFilter } from "./watermark.js"
import type { ExtractedImage, IRBlock, OcrPageLines, ParseOptions, ParseWarning } from "../types.js"
import { KordocError, OPTIONAL_DEP_INSTALL_HINT } from "../utils.js"
import { applyImageFormulas } from "./image-formula.js"
import { rulingToPdfLines } from "./ruling-lines.js"
import { ocrIrText, ocrItemsToBlocks } from "./ocr-blocks.js"
import { builtinOcrConfig, lossWarnings, MAX_OCR_PIXELS, openOcrEngine, pageLines, readUpright } from "./raster-ocr.js"
import { deskewPage, straightenPhoto } from "./deskew.js"
import type { ModelFetchGate } from "./fetch-gate.js"
import type { PageRaster } from "./page-images.js"
import { imageFormat, type ImageKind } from "../detect.js"
import { MAX_PIXELS, bmpToRgba, encodePng } from "../image/transcode.js"
import { heicToRgba } from "../image/heic.js"
import { dcxPages, pcxToRgba } from "../image/pcx.js"
import { flushHeifCache, type SharpCache } from "../image/webp.js"

/** 좌표 환산 기본 스케일 (px/pt) — PDF OCR 렌더(216dpi)와 동일 기준 */
const IMAGE_SCALE = 3

/**
 * 이미지 px/pt 스케일 추정. 블록 파이프라인의 문턱(줄 묶음 3pt·괘선 최소 길이 20pt·표 간격)은
 * pt 기준이라, 150dpi 스캔을 216dpi 로 가정하면 페이지가 0.69배로 쪼그라든 좌표가 된다.
 *  1) 메타데이터 DPI(JFIF·pHYs·EXIF) 100~1200 — 72/96 은 기본값·화면값이라 불신
 *  2) 판형: 긴 변/짧은 변이 √2(A판)·11/8.5(Letter)·257/188(4·6배판) ±2% 면 전면 스캔. A4 842pt·Letter 792pt·4·6배판 728.5pt 긴 변.
 *     4·6배판은 A판 구간과 겹치는 곳(1.386~1.394)을 A판에 내준다. 지침·안내서(190×260mm) 쪽을 216dpi 로 가정해 150dpi 스캔의 표를 놓쳤다.
 *     기울어진 쪽(skewed)은 4·6배판으로 보지 않는다. A4 를 2~3° 돌려 캔버스를 넓힌 이미지의 비도 1.366~1.381 이다
 *  3) 그 밖: 216dpi 가정 (종전 동작)
 */
export function imageScale(width: number, height: number, densityDpi?: number, skewed = false): number {
  if (densityDpi && densityDpi >= 100 && densityDpi <= 1200) return densityDpi / 72
  const long = Math.max(width, height), short = Math.min(width, height)
  if (short > 0) {
    const r = long / short
    if (Math.abs(r / Math.SQRT2 - 1) <= 0.02) return long / 842
    if (Math.abs(r / (11 / 8.5) - 1) <= 0.02) return long / 792
    if (!skewed && Math.abs(r / (257 / 188) - 1) <= 0.02) return long / 728.5
  }
  return IMAGE_SCALE
}

export interface ImageOcrResult {
  blocks: IRBlock[]
  warnings: ParseWarning[]
  /** ocrLines 옵션일 때 해당 페이지의 OCR 줄 */
  lines?: OcrPageLines
  /** pageImages 옵션일 때 내장 OCR 이 읽은 래스터(기울기·눕힌 페이지를 바로잡은 것) — `lines` 좌표의 기준 */
  raster?: PageRaster
}

/** 이미지 버퍼 → OCR → IRBlock[] (표 괘선 감지 포함). page 는 1부터, 멀티페이지 TIFF 만 2 이상.
 *  fetchGate 는 문서 하나(멀티페이지 이미지·삽입 그림 전체)의 손글씨 rec 받기를 한 번으로 묶는다 */
export async function parseImageDocument(
  buffer: ArrayBuffer,
  options?: ParseOptions,
  page = 1,
  fetchGate?: ModelFetchGate,
  filter = options?.ocrWatermark ? new WatermarkFilter() : undefined,
): Promise<ImageOcrResult> {
  const warnings: ParseWarning[] = []

  // 사용자 OcrProvider — PNG·JPEG·WebP 는 원본 바이트 그대로, 그 밖은 해당 페이지를 PNG 로 변환해 위임 (종전 PDF 경로와 같은 계약)
  if (typeof options?.ocr === "function") {
    const kind = imageFormat(buffer)
    let bytes: Uint8Array = new Uint8Array(buffer), mime = detectImageMime(buffer)
    const direct = kind === "png" || kind === "jpeg" || kind === "webp"
    if (!direct || filter) {
      const px = await decodeToRgba(buffer, page - 1)
      const input = filter?.apply(px.data, px.width, px.height, "provider") ?? px.data
      if (!direct || input !== px.data) {
        bytes = encodePng(px.width, px.height, input)
        mime = "image/png"
      }
    }
    const text = await options.ocr(bytes, page, mime, "page")
    if (!text.trim()) {
      warnings.push({ page, message: "OCR 결과 없음", code: "OCR_FAILED" })
      return { blocks: [], warnings }
    }
    return { blocks: [{ type: "paragraph", text: ocrIrText(text.trim()), pageNumber: page }], warnings }
  }

  const { data: decoded, width: decodedW, height: decodedH, density, shrink } = await decodeToRgba(buffer, page - 1)
  layOnWhite(decoded, decodedW)
  if (shrink < 1) warnings.push({ page, code: "PARTIAL_PARSE", message: "OCR 래스터 픽셀 상한으로 이미지 해상도를 축소했습니다 (작은 글자 인식 결손 가능)" })
  // 스캔·사진 기울기 보정 — 인식과 괘선 감지가 같은(바로 선) 래스터를 본다
  // 크게 기울거나 어두운 배경 위에서 찍은 사진(영수증)은 먼저 넓힌 캔버스로 돌린다 — 좌표는 돌린 래스터 기준(눕힌 쪽 세우기와 같다)
  // 돌린 사진은 쪽 기울기를 다시 재지 않는다 — 넓힌 캔버스의 흰 귀퉁이와 어두운 배경 경계를 전역 문턱이 글줄로 읽어 5° 를 더 돌렸다
  const photo = straightenPhoto(decoded, decodedW, decodedH), { width, height } = photo ?? { width: decodedW, height: decodedH }
  const straight = photo ? { rgba: photo.rgba, angle: 0 } : deskewPage(decoded, width, height)
  // 원근을 편 쪽도 이미지 비가 종이 판형 비가 아니다 — 기울어진 쪽처럼 4·6배판으로 보지 않는다.
  // 픽셀 상한으로 줄인 이미지는 같은 지면을 낮은 해상도로 본 것 — px/pt 도 같은 비율로
  const scale = imageScale(width / shrink, height / shrink, density, !!photo || straight.angle !== 0 || !!straight.dewarp) * shrink
  const config = { ...builtinOcrConfig(options), ...(fetchGate && { fetchGate }) }
  const read = await readUpright(await openOcrEngine(config), config, { ...straight, width, height, scale, turnedScale: scale }, filter, true)
  // 수식 OCR(선택) — 수식 자리 글상자를 $LaTeX$ 로 (image-formula)
  const formula: ParseWarning[] = [], items = options?.formulaOcr ? await applyImageFormulas(read.items, read.rgba, read.width, read.height, formula) : read.items
  // 수식 OCR 은 래스터 하나를 늘 1쪽으로 적는다 — 읽던 쪽으로 고친다
  warnings.push(...formula.map(w => ({ ...w, page, message: w.message.replace(/^페이지 1 /, `페이지 ${page} `) })), ...lossWarnings(read.stats, page))
  const out = {
    warnings, lines: config.lines && pageLines(page, read.width, read.height, scale, read.angle, items, read.stats.dropped, false, read.dewarp, read.filtered, read.stats.stamps),
    ...(options?.pageImages && { raster: { data: read.rgba, width: read.width, height: read.height } }),
  }
  if (items.length === 0) {
    warnings.push({ page, message: "이미지에서 텍스트를 인식하지 못했습니다", code: "OCR_FAILED" })
    return { blocks: [], ...out }
  }
  const pdfH = read.height / scale
  // 돌려 세운 쪽(기울기 보정·사진 바로 세우기)은 짧은 세로선이 덜 잡혀 열린 변 추정이 다른 표와 붙이거나 표를 갈랐다
  const extraLines = { ...rulingToPdfLines(read.ruling!, scale, pdfH), ...(read.angle === 0 && !photo && { unrotated: true as const }) }
  return { blocks: ocrItemsToBlocks(items, page, read.width / scale, pdfH, scale, extraLines, options?.tables !== false), ...out }
}

/** 글 가장자리에서 이만큼(px) 안에 밝은 화소가 있으면 그림자나 외곽선을 두른 밝은 글이다 */
const HALO_PX = 12

/**
 * 투명한 바탕에 어두운 글을 쓴 그림을 흰 종이에 얹는다(제자리). 투명한 화소는 보통 검정(0,0,0)으로 적혀 있어 바탕까지 잉크가 됐다(검은 글 네 줄을
 * 하나도 못 읽음). 밝은 글은 그 검정 바탕에서 읽히므로 그대로 둔다. 글의 밝기는 투명한 곳과 맞닿은 화소로 본다 — 모든 화소로 보면 짙은 엠블럼 옆
 * 흰 글이 흰 종이에 묻힌다. 맞닿은 화소가 없으면(모두 반투명) 모든 화소로 본다. 투명한 화소에 밝은 색이 적힌 그림과 불투명한 그림은 바뀌지 않는다
 */
export function layOnWhite(rgba: Uint8Array, width: number): void {
  const light = (p: number) => rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29 > 128 << 8, solid = (p: number) => rgba[p + 3] >= 128
  // 투명한 정도로 무게를 둔 바탕과, 불투명한 정도로 무게를 둔 글의 (모두, 밝은 것)
  const paper = [0, 0], ink = [0, 0], edge = [0, 0], add = (sum: number[], weight: number, bright: boolean) => { sum[0] += weight; if (bright) sum[1] += weight }
  for (let p = 0; p < rgba.length; p += 4) { add(paper, 255 - rgba[p + 3], light(p)); add(ink, rgba[p + 3], light(p)) }
  if (!paper[0] || paper[1] * 2 > paper[0]) return
  // 가로로 HALO_PX 안에 밝은 화소가 있는 자리를 적고, 가장자리마다 위아래로 HALO_PX 줄을 본다
  const lit = new Uint8Array(rgba.length / 4)
  for (let i = 0; i < lit.length; i++) if (solid(i * 4) && light(i * 4)) lit.fill(1, Math.max(i - i % width, i - HALO_PX), Math.min(i - i % width + width, i + HALO_PX + 1))
  const haloed = (i: number) => { for (let d = -HALO_PX; d <= HALO_PX; d++) if (lit[i + d * width]) return true; return false }
  for (let i = 0; i < lit.length; i++) for (const j of [i + 1, i + width]) if (j < lit.length && solid(i * 4) !== solid(j * 4)) add(edge, 1, haloed(solid(i * 4) ? i : j))
  const [n, bright] = edge[0] ? edge : ink
  if (bright * 2 > n) return
  for (let i = 0; i < rgba.length; i++) rgba[i] = i % 4 < 3 ? Math.round(255 + (rgba[i] - 255) * rgba[i | 3] / 255) : 255
}

type MetaInfo = { density?: number; width?: number; height?: number; orientation?: number; pages?: number }
type Chain = {
  rotate(): Chain
  png(): { toBuffer(): Promise<Buffer> }
  resize(w: number, h: number, opts: { fit: "fill" }): Chain
  ensureAlpha(): { raw(): { toBuffer(opts: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number } }> } }
  metadata(): Promise<MetaInfo>
}
type SharpFactory = ((input: Buffer, opts?: { page?: number; raw?: { width: number; height: number; channels: 4 }; failOn?: "error"; limitInputPixels?: number | false }) => Chain) & SharpCache

/** sharp — 미설치는 MISSING_DEPENDENCY 로 분류되도록 안내 메시지 throw */
async function loadSharp(): Promise<SharpFactory> {
  try {
    const mod = (await import("sharp")) as unknown as SharpFactory | { default?: SharpFactory }
    return typeof mod === "function" ? mod : (mod.default ?? (mod as unknown as SharpFactory))
  } catch (e) {
    // KordocError + "optional dependency" 문구 → sanitizeError 메시지 보존 + MISSING_DEPENDENCY 분류
    throw new KordocError(
      "이미지 파싱에는 optional dependency 'sharp' 가 필요합니다. " +
        `\`npm install sharp\` 후 다시 실행하세요.${OPTIONAL_DEP_INSTALL_HINT} 원인: ${(e as Error).message}`,
    )
  }
}

/** 이미지의 페이지 수 — 멀티페이지 TIFF·DCX 만 2 이상. 애니메이션 GIF 는 첫 프레임만 읽으므로 1 */
export async function imagePageCount(buffer: ArrayBuffer): Promise<number> {
  const kind = imageFormat(buffer)
  if (kind === "dcx") return Math.max(1, dcxPages(new Uint8Array(buffer)).length)
  if (kind !== "tiff") return 1
  // 헤더만 읽는다 — 픽셀 상한을 끄지 않으면 큰 크기가 적힌 TIFF 의 페이지 수를 1 로 잘못 읽는다
  const meta: MetaInfo = await (await loadSharp())(Buffer.from(buffer), { limitInputPixels: false }).metadata().catch(() => ({}))
  return Math.max(1, meta.pages ?? 1)
}

/** 멀티페이지 이미지(TIFF·DCX) page 번째(1부터) 페이지의 픽셀 수 — 헤더만 읽는다(디코딩 전 상한 확인용) */
export async function imagePagePixels(buffer: ArrayBuffer, page: number): Promise<number> {
  if (imageFormat(buffer) === "dcx") {
    const p = dcxPages(new Uint8Array(buffer))[page - 1]
    if (!p || p.length < 12) return 0
    const v = new DataView(p.buffer, p.byteOffset, p.byteLength)
    return Math.max(0, v.getUint16(8, true) - v.getUint16(4, true) + 1) * Math.max(0, v.getUint16(10, true) - v.getUint16(6, true) + 1)
  }
  const m: MetaInfo = await (await loadSharp())(Buffer.from(buffer), { page: page - 1, limitInputPixels: false }).metadata().catch(() => ({}))
  return (m.width ?? 0) * (m.height ?? 0)
}

const EXT: Record<ImageKind, string> = { png: "png", jpeg: "jpg", webp: "webp", tiff: "tif", gif: "gif", avif: "avif", heic: "heic", bmp: "bmp", pcx: "pcx", dcx: "dcx" }

/** 이미지 파일의 page 번째(1부터) 페이지 — 멀티페이지 TIFF·DCX 는 그 페이지를 PNG 로(문서 내 이미지와 같은 MAX_PIXELS 상한,
 *  넘거나 손상되면 null), 그 밖은 원본 바이트 그대로(정규화는 convertImages) */
export async function imagePage(buffer: ArrayBuffer, page: number, pageCount: number): Promise<ExtractedImage | null> {
  const name = `image_${String(page).padStart(3, "0")}`
  if (pageCount > 1 && imageFormat(buffer) === "dcx") {
    const px = pcxToRgba(dcxPages(new Uint8Array(buffer))[page - 1])
    return px && { filename: `${name}.png`, data: encodePng(px.width, px.height, px.data), mimeType: "image/png" }
  }
  if (pageCount > 1) {
    const png = await (await loadSharp())(Buffer.from(buffer), { page: page - 1, failOn: "error", limitInputPixels: MAX_PIXELS }).rotate().png().toBuffer().catch(() => null)
    return png && { filename: `${name}.png`, data: new Uint8Array(png.buffer, png.byteOffset, png.byteLength), mimeType: "image/png" }
  }
  const kind = imageFormat(buffer) ?? "png"
  return { filename: `${name}.${EXT[kind]}`, data: new Uint8Array(buffer), mimeType: `image/${kind}` }
}

/**
 * sharp 로 RGBA 디코딩 — page 는 0부터(멀티페이지 TIFF).
 * EXIF 방향대로 세운다(`rotate()`): 폰으로 세로 촬영한 JPEG 은 픽셀을 눕혀 저장하고 Orientation 6 으로 표시 방향만 적는다 —
 * 무시하면 누운 글을 읽어 한글 131자 쪽이 쓰레기 57자가 됐다. 픽셀이 MAX_OCR_PIXELS 를 넘으면 그 안으로 줄인다(shrink = 줄인 배율).
 * sharp 가 못 읽는 BMP·HEIC 는 먼저 RGBA 로 디코딩해 raw 입력으로 넘긴다 — 회전·축소는 다른 형식과 같다.
 * (테스트용 export)
 */
export async function decodeToRgba(
  buffer: ArrayBuffer,
  page = 0,
): Promise<{ data: Uint8Array; width: number; height: number; density?: number; shrink: number }> {
  const sharp = await loadSharp()
  const input = Buffer.from(buffer)
  const kind = imageFormat(buffer)
  const pcx = kind === "pcx" ? pcxToRgba(input) : kind === "dcx" ? pcxToRgba(dcxPages(input)[page] ?? new Uint8Array(0)) : null
  const px = kind === "bmp" ? bmpToRgba(input) : kind === "heic" ? await heicToRgba(input) : pcx
  if (kind === "bmp" && !px) throw new KordocError(`BMP 디코딩 실패: 손상된 파일, 지원하지 않는 압축 방식(BI_JPEG·BI_PNG 등), ${MAX_PIXELS / 10_000}만 픽셀 초과 또는 RLE 압축 바이트에 비해 화소가 지나치게 많음`)
  if ((kind === "pcx" || kind === "dcx") && !px) throw new KordocError(`${kind.toUpperCase()} 디코딩 실패: 손상된 파일, 지원하지 않는 변형 또는 ${MAX_PIXELS / 10_000}만 픽셀 초과`)
  const open = () => px ? sharp(Buffer.from(px.data.buffer, px.data.byteOffset, px.data.byteLength), { raw: { width: px.width, height: px.height, channels: 4 } })
    : kind === "tiff" ? sharp(input, { page }) : sharp(input)
  // BMP 해상도는 info header 의 가로 pixels per meter(오프셋 38)
  const bmpDpi = kind === "bmp" && input.readUInt32LE(14) >= 40 ? input.readInt32LE(38) * 0.0254 : 0
  const dpi = pcx ? pcx.dpi : bmpDpi
  const meta: MetaInfo = px ? { width: px.width, height: px.height, ...(dpi > 0 ? { density: dpi } : {}) } : await open().metadata().catch(() => ({}))
  // 5~8 은 90° 돌린 방향 — 세운 뒤 가로·세로가 바뀐다
  const [w0, h0] = (meta.orientation ?? 1) >= 5 ? [meta.height ?? 0, meta.width ?? 0] : [meta.width ?? 0, meta.height ?? 0]
  const shrink = w0 * h0 > MAX_OCR_PIXELS ? Math.sqrt(MAX_OCR_PIXELS / (w0 * h0)) : 1
  // 이미 RGBA 로 디코딩했고 축소할 필요가 없으면 그대로 반환 — sharp 를 거치면 같은 RGBA 를 한 번 더 복사한다
  if (px && shrink === 1) return { ...px, density: meta.density, shrink }
  let chain = open().rotate()
  // 한 변이 1px 아래로 줄어 1px 로 올린 그림은 다른 변을 상한에서 자른다
  const side = (v: number) => Math.min(MAX_OCR_PIXELS, Math.max(1, Math.floor(v * shrink)))
  if (shrink < 1) chain = chain.resize(side(w0), side(h0), { fit: "fill" })
  const { data, info } = await chain.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  if (kind === "avif") flushHeifCache(sharp)
  return {
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height, density: meta.density,
    shrink: w0 ? info.width / w0 : 1,
  }
}

/** OcrProvider 계약용 mime 판별 */
function detectImageMime(buffer: ArrayBuffer): "image/png" | "image/jpeg" | "image/webp" {
  const b = new Uint8Array(buffer, 0, Math.min(12, buffer.byteLength))
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg"
  if (b[0] === 0x52 && b[1] === 0x49) return "image/webp"
  return "image/png"
}
