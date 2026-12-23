/**
 * 순수 JS BMP → PNG 트랜스코더 + 마크다운 이미지 인라이너.
 *
 * HWP5 BinData 임베드 이미지는 비압축 BMP(수 MB)인 경우가 많다. AI 에이전트가
 * 자체 완결형 마크다운을 받도록, BMP 를 PNG(무손실 압축)로 변환한 뒤 base64
 * data URI 로 마크다운에 인라인한다.
 *
 * 의존성 최소화 원칙 — Node 내장(node:zlib, Buffer)만 사용한다.
 */

import { promisify } from "node:util"
import * as zlib from "node:zlib"
import { deflate, deflateSync } from "node:zlib"
import type { ParseWarning } from "../types.js"

const deflateAsync = promisify(deflate)
const nativeCrc32 = (zlib as unknown as { crc32?: (data: Uint8Array, value?: number) => number }).crc32

// ─── CRC32 (PNG 청크용) ──────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[n] = c >>> 0
  }
  return table
})()

/** 표준 PNG CRC32 (다항식 0xEDB88320). seed 는 앞 바이트들의 CRC(이어 계산). Node 22.2·20.15 부터 있는 zlib.crc32 를 쓰고 없으면 표로 센다 */
function crc32(bytes: Uint8Array, seed?: number): number {
  if (nativeCrc32) return nativeCrc32(bytes, seed) >>> 0
  let c = seed !== undefined ? (seed ^ 0xffffffff) : 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

// ─── BMP 디코드 ──────────────────────────────────────

const BI_RGB = 0
const BI_RLE8 = 1
const BI_RLE4 = 2
const BI_BITFIELDS = 3
const BI_ALPHABITFIELDS = 6
/** 폭·높이 상한 — 비정상 헤더에 의한 과대 할당 방지 */
const MAX_DIM = 0x7fff
/**
 * 총 픽셀(W×H) 상한 — MAX_DIM 은 각 변만 제한하므로 곱의 폭주(과대 할당 + 긴 deflateSync
 * 동기 블로킹)를 별도로 차단한다. raw 저장 BMP 는 상위 inflate 100MB 캡을 우회하므로 필요.
 * 36MP = A4 전면 600dpi 스캔(≈35MP)까지 허용 — 그 이상은 rgba+raw 로 300MB 를 넘겨
 * MCP 서버 이벤트루프를 수 초 세우므로 원본 바이트 폴백으로 돌린다.
 */
export const MAX_PIXELS = 36_000_000

/**
 * 문서 하나에서 그림을 화소로 푸는 양의 합계 상한(빈 그림 판정·형식 변환·인라인, 같은 그림은 한 번만 센다). 코퍼스 그림 문서 743건은
 * 많아야 6,040만 화소. 장마다 3,600만 화소로 풀리는 작은 그림 수십 장이 든 10KB 문서가 기본 parse 12.9초·767MB 를 썼다
 */
export const MAX_DOC_PIXELS = 200_000_000
/**
 * RLE BMP 압축 바이트 하나가 그릴 수 있는 화소 상한. run 으로만 적으면 바이트당 많아야 128화소인데, 줄 끝·건너뛰기·EOB escape 는
 * 2~4바이트로 화소를 얼마든 그린다(60바이트 헤더 + EOB 하나가 6000×6000). 100만 화소 아래 그림은 보지 않는다
 */
export const MAX_RLE_PIXELS_PER_BYTE = 1024
const RLE_FREE_PIXELS = 1_000_000

/**
 * 문서 하나의 그림 화소 예산. 디코더는 RGBA 를 잡기 전에 화소를 쓰고, 모자라거나 RLE 화소 상한에 걸리면 풀지 않고 over 를 켠다.
 * paid 는 이미 예산을 쓴 그림 이름, skipped 는 상한에 걸려 풀지 않은 그림 이름(경고는 parse 가 문서마다 한 번)
 */
export interface PixelBudget { left: number; over: boolean; paid: Set<string>; skipped: Set<string> }

export const newPixelBudget = (): PixelBudget => ({ left: MAX_DOC_PIXELS, over: false, paid: new Set(), skipped: new Set() })

/** 예산에서 화소를 쓴다. 예산이 없으면 늘 통과, 모자라면 쓰지 않고 over 를 켠다 */
export function spendPixels(budget: PixelBudget | undefined, px: number): boolean {
  if (!budget) return true
  if (px > budget.left) { budget.over = true; return false }
  budget.left -= px
  return true
}

/**
 * 그림 하나를 예산 안에서 푼다(decode 는 동기·비동기 모두). 이미 예산을 쓴 그림(이름)은 다시 세지 않고, 상한에 걸려 못 풀었으면
 * 이름을 skipped 에 적는다. 부르는 쪽은 한 번에 그림 하나씩(over 를 함께 쓴다)
 */
export function decodeInBudget<T>(budget: PixelBudget, name: string, decode: (b: PixelBudget | undefined) => T): T {
  const paid = budget.paid.has(name)
  budget.over = false
  const settle = (out: unknown) => {
    if (out && !paid) budget.paid.add(name)
    if (budget.over) budget.skipped.add(name)
    return out
  }
  const out = decode(paid ? undefined : budget)
  return (out instanceof Promise ? out.then(settle) : settle(out)) as T
}

/** 예산 상한에 걸려 풀지 않은 그림 경고(문서마다 하나) */
export function pixelBudgetWarning(budget: PixelBudget): ParseWarning | undefined {
  if (!budget.skipped.size) return undefined
  return {
    code: "SKIPPED_IMAGE",
    message: `그림 ${budget.skipped.size}개는 화소 상한(문서 그림 화소 합계 ${MAX_DOC_PIXELS / 10_000}만, RLE BMP 압축 바이트당 ${MAX_RLE_PIXELS_PER_BYTE}화소)을 넘어 풀지 않고 원본 그대로 냈습니다`,
  }
}

/**
 * BMP → PNG(8bit RGBA). 지원 범위는 bmpToRgba 와 같다. 읽지 못하면 null 을 반환하여
 * 호출부가 원본 바이트로 폴백하게 한다.
 */
export function bmpToPng(bmp: Uint8Array, budget?: PixelBudget): Uint8Array | null {
  const px = bmpToRgba(bmp, budget)
  return px && encodePng(px.width, px.height, px.data)
}

/**
 * BMP → 8bit RGBA 픽셀 (Microsoft BMP 공개 명세). 지원: OS/2 BITMAPCOREHEADER(12)·BITMAPINFOHEADER(40) 이상(V4·V5),
 * 1·4·8비트 팔레트, 16비트(555·BITFIELDS)·24·32비트(BI_RGB·BITFIELDS), BI_RLE8·BI_RLE4, bottom-up(양수 높이)/top-down(음수).
 * 그 밖(BI_JPEG·BI_PNG 등)·잘린 파일·상한을 넘는 크기는 null. budget 을 주면 RGBA 를 잡기 전에 화소를 쓴다
 */
export function bmpToRgba(bmp: Uint8Array, budget?: PixelBudget): { data: Uint8Array; width: number; height: number } | null {
  if (bmp.length < 26 || bmp[0] !== 0x42 || bmp[1] !== 0x4d) return null // "BM"
  const dv = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength)
  const dataOffset = dv.getUint32(10, true)
  const headerSize = dv.getUint32(14, true)
  const core = headerSize === 12
  if ((!core && headerSize < 40) || bmp.length < 14 + headerSize) return null

  const width = core ? dv.getUint16(18, true) : dv.getInt32(18, true)
  const rawHeight = core ? dv.getInt16(20, true) : dv.getInt32(22, true)
  const bitCount = dv.getUint16(core ? 24 : 28, true)
  const compression = core ? BI_RGB : dv.getUint32(30, true)
  if (width <= 0 || rawHeight === 0) return null
  if (width > MAX_DIM || Math.abs(rawHeight) > MAX_DIM) return null
  const topDown = rawHeight < 0
  const height = Math.abs(rawHeight)
  // 총 픽셀 상한 검사 — rgba/raw 할당·deflate 전에 조기 차단 (각 변은 MAX_DIM 이하여도 곱은 폭주 가능)
  if (width * height > MAX_PIXELS) return null

  const rle = compression === BI_RLE8 || compression === BI_RLE4
  if (rle && (topDown || bitCount !== (compression === BI_RLE8 ? 8 : 4))) return null
  // 16·32비트 채널 마스크 — 16비트 BI_RGB 는 555. 마스크는 40바이트 헤더 바로 뒤든 V2 이상 헤더 안이든 항상 파일 오프셋 54 에 있다
  const fields = compression === BI_BITFIELDS || compression === BI_ALPHABITFIELDS
  let masks: number[] | null = null
  if (fields) {
    if ((bitCount !== 16 && bitCount !== 32) || bmp.length < 70) return null
    const alpha = compression === BI_ALPHABITFIELDS || headerSize >= 56
    masks = [dv.getUint32(54, true), dv.getUint32(58, true), dv.getUint32(62, true), alpha ? dv.getUint32(66, true) : 0]
  } else if (compression === BI_RGB && bitCount === 16) masks = [0x7c00, 0x03e0, 0x001f, 0]
  else if (compression !== BI_RGB && !rle) return null
  if (![1, 4, 8, 16, 24, 32].includes(bitCount)) return null

  // 팔레트(1·4·8비트) — 헤더 뒤(40바이트 헤더의 BITFIELDS 마스크 뒤). 항목은 BGR(core) 또는 BGRx
  let palette: Uint8Array | null = null
  if (bitCount <= 8) {
    const start = 14 + headerSize + (headerSize === 40 && fields ? (compression === BI_ALPHABITFIELDS ? 16 : 12) : 0)
    const entry = core ? 3 : 4
    const want = (core ? 0 : dv.getUint32(46, true)) || 1 << bitCount
    const count = Math.min(want, 256, Math.floor((Math.min(dataOffset, bmp.length) - start) / entry))
    if (count <= 0) return null
    palette = new Uint8Array(256 * 3) // 범위 밖 인덱스는 검정
    for (let k = 0; k < count; k++) {
      const o = start + k * entry
      palette[k * 3] = bmp[o + 2]; palette[k * 3 + 1] = bmp[o + 1]; palette[k * 3 + 2] = bmp[o]
    }
  }

  // 행 스트라이드: 4바이트 경계 패딩
  const rowStride = ((width * bitCount + 31) >>> 5) * 4
  if (rle) {
    if (dataOffset >= bmp.length) return null
    // RLE 는 아래 행 크기 검사를 건너뛴다. 대신 남은 압축 바이트 대비 화소 상한
    if (width * height > Math.max(RLE_FREE_PIXELS, (bmp.length - dataOffset) * MAX_RLE_PIXELS_PER_BYTE)) {
      if (budget) budget.over = true
      return null
    }
  } else if (dataOffset + rowStride * height > bmp.length) return null // 잘린 파일
  if (!spendPixels(budget, width * height)) return null

  const rgba = new Uint8Array(width * height * 4)
  const putIndex = (dst: number, k: number) => {
    rgba[dst] = palette![k * 3]; rgba[dst + 1] = palette![k * 3 + 1]; rgba[dst + 2] = palette![k * 3 + 2]; rgba[dst + 3] = 255
  }
  if (rle) {
    decodeRle(bmp, dataOffset, compression === BI_RLE4, width, height, (x, y, k) => putIndex(((height - 1 - y) * width + x) * 4, k))
    return { data: rgba, width, height }
  }

  const channels = masks?.map(maskChannel)
  let anyAlpha = 0
  for (let y = 0; y < height; y++) {
    // bottom-up 은 첫 행이 이미지 맨 아래 → 뒤집어 읽는다
    const row = dataOffset + (topDown ? y : height - 1 - y) * rowStride
    let dst = y * width * 4
    for (let x = 0; x < width; x++, dst += 4) {
      if (palette) {
        const bit = x * bitCount
        putIndex(dst, (bmp[row + (bit >>> 3)] >> (8 - bitCount - (bit & 7))) & ((1 << bitCount) - 1))
      } else if (channels) {
        const v = bitCount === 16 ? dv.getUint16(row + x * 2, true) : dv.getUint32(row + x * 4, true)
        for (let c = 0; c < 4; c++) rgba[dst + c] = channels[c](v)
      } else {
        // BMP 픽셀은 BGR(A) 순
        const src = row + x * (bitCount >> 3)
        rgba[dst] = bmp[src + 2]     // R
        rgba[dst + 1] = bmp[src + 1] // G
        rgba[dst + 2] = bmp[src]     // B
        const a = bitCount === 32 ? bmp[src + 3] : 255
        rgba[dst + 3] = a
        anyAlpha |= a
      }
    }
  }

  // 32bpp BI_RGB 의 4번째 바이트는 "미정의" — 전부 0 이면 전면 투명으로 오해되므로
  // 불투명(255)으로 승격한다. 실제 알파가 있으면(anyAlpha!=0) 그대로 보존.
  if (bitCount === 32 && !channels && anyAlpha === 0) {
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255
  }

  return { data: rgba, width, height }
}

/** 마스크 하나 → 8비트 채널 값. 마스크가 0 이면(알파 없음) 255 */
function maskChannel(mask: number): (v: number) => number {
  if (!mask) return () => 255
  let shift = 0
  while (!((mask >>> shift) & 1)) shift++
  const max = mask >>> shift
  return v => Math.round((((v & mask) >>> shift) * 255) / max)
}

/**
 * BI_RLE8·BI_RLE4 — (반복 수, 값) 쌍. 반복 수 0 은 escape: 0 EOL(줄 끝) · 1 EOB(비트맵 끝) · 2 delta(dx, dy) · 3 이상은
 * absolute mode(그 수만큼 픽셀을 그대로 저장, 2바이트 경계까지 패딩). RLE4 는 한 바이트에 픽셀 둘(상위 4비트 먼저). 건너뛴 픽셀은 팔레트 0번.
 * y 는 아래에서 위로 센다
 */
function decodeRle(b: Uint8Array, start: number, four: boolean, width: number, height: number, put: (x: number, y: number, k: number) => void): void {
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) put(x, y, 0)
  const set = (x: number, y: number, k: number) => { if (x < width && y < height) put(x, y, k) }
  let x = 0, y = 0, i = start
  while (i + 1 < b.length && y < height) {
    const n = b[i], v = b[i + 1]
    i += 2
    // 너비를 넘는 run 은 픽셀 루프 없이 x 만 옮긴다 — 반복 횟수 255 로 입력 2바이트당 작업이 부풀지 않게
    if (n > 0) {
      for (let k = 0, m = Math.min(n, width - x); k < m; k++) set(x + k, y, four ? (k & 1 ? v & 15 : v >> 4) : v)
      x += n
    } else if (v === 0) {
      x = 0; y++
    } else if (v === 1) {
      return
    } else if (v === 2) {
      x += b[i] ?? 0; y += b[i + 1] ?? 0; i += 2
    } else {
      for (let k = 0, m = Math.min(v, width - x); k < m; k++) set(x + k, y, four ? ((b[i + (k >> 1)] ?? 0) >> (k & 1 ? 0 : 4)) & 15 : b[i + k] ?? 0)
      x += v
      const bytes = four ? (v + 1) >> 1 : v
      i += bytes + (bytes & 1)
    }
  }
}

// ─── PNG 인코드 (8bit RGBA, color type 6) ────────────

const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
const TYPE_IHDR = Uint8Array.of(0x49, 0x48, 0x44, 0x52)
const TYPE_PLTE = Uint8Array.of(0x50, 0x4c, 0x54, 0x45)
const TYPE_IDAT = Uint8Array.of(0x49, 0x44, 0x41, 0x54)
const TYPE_IEND = Uint8Array.of(0x49, 0x45, 0x4e, 0x44)
const EMPTY_BYTES = new Uint8Array(0)

/** [4B 길이][4B 타입][데이터][4B CRC] 청크를 출력 버퍼에 바로 쓰고 다음 자리를 돌려준다. CRC 는 (타입+데이터) 기준 */
function writeChunk(out: Uint8Array, dv: DataView, offset: number, type: Uint8Array, data: Uint8Array): number {
  dv.setUint32(offset, data.length, false)
  out.set(type, offset + 4)
  if (data.length > 0) out.set(data, offset + 8)
  const crc = crc32(data, crc32(type))
  dv.setUint32(offset + 8 + data.length, crc, false)
  return offset + 12 + data.length
}

/** 8bit RGBA 픽셀 버퍼 → PNG (PDF 이미지 XObject 추출에서도 사용). level 은 zlib 단계(안 주면 zlib 기본) */
export function encodePng(width: number, height: number, rgba: Uint8Array, level?: number): Uint8Array {
  return assemblePng(width, height, deflateSync(pngScanlines(width, height, rgba, 4), { level }))
}

const SCAN_DEFLATE = { level: 5 }

/** 보정본의 16곳에서 zlib 창 한 개(32 KiB)만큼 뽑아 세로 차분(Up)이 유리한지 본다. */
function preferUpFilter(pixels: Uint8Array, stride: number): boolean {
  const size = 32 * 1024, block = size / 16
  if (pixels.length - stride < size) return false
  const sample = new Uint8Array(size), delta = new Uint8Array(size)
  let changed = 0
  for (let i = 0; i < size; i += block) {
    const offset = stride + 4 * Math.floor((pixels.length - stride - block) * (i + block / 2) / (size * 4))
    sample.set(pixels.subarray(offset, offset + block), i)
    for (let j = 0; j < block; j++) {
      delta[i + j] = sample[i + j] - pixels[offset + j - stride]
      if (delta[i + j]) changed++
    }
  }
  // 단색 여백이 많으면 비교 압축도 생략한다. 표본 오차를 감안해 5% 이상 작아져야 바꾼다.
  return changed > size / 4 && deflateSync(delta, SCAN_DEFLATE).length <= deflateSync(sample).length * 0.95
}

/** 보정할 때만 PNG 스캔라인의 뒤쪽을 RGBA 사본으로 빌려 쓴다. */
export function encodeEditedPng(width: number, height: number,
  edit: (copy: (source: Uint8Array) => Uint8Array) => Uint8Array): Uint8Array {
  let raw: Uint8Array | undefined
  const pixels = edit(source => {
    raw = new Uint8Array(pngScanlineBytes(width, height))
    const copy = raw.subarray(height)
    copy.set(source.subarray(0, copy.length))
    return copy
  })
  if (!raw || pixels.buffer !== raw.buffer) return encodePng(width, height, pixels)
  const stride = width * 4
  const up = preferUpFilter(pixels, stride)
  // 참조할 윗행을 덮지 않도록 끝에서부터 차분한다. 첫 행은 그대로 둔다.
  if (up) for (let p = pixels.length - 1; p >= stride; p--) pixels[p] -= pixels[p - stride]
  // 앞에 남긴 height 바이트를 각 행의 필터 바이트로 나눈다. 위에서부터 옮기면 다음 행은 덮지 않는다.
  for (let y = 0; y < height; y++) {
    const src = height + y * stride, dst = y * (stride + 1)
    raw[dst] = up && y > 0 ? 2 : 0
    raw.copyWithin(dst + 1, src, src + stride)
  }
  return assemblePng(width, height, deflateSync(raw, up ? SCAN_DEFLATE : undefined))
}

/** PDF 전용 — 같은 스캔라인을 zlib 스레드 풀에서 압축하고, 실패하면 동기로 다시 시도한다 */
export async function encodePngAsync(width: number, height: number, pixels: Uint8Array | Uint8ClampedArray, channels: 3 | 4 = 4): Promise<Uint8Array> {
  const raw = pngScanlines(width, height, pixels, channels)
  const idat = await deflateAsync(raw).catch(() => deflateSync(raw))
  return assemblePng(width, height, idat)
}

export function pngScanlineBytes(width: number, height: number): number {
  return (width * 4 + 1) * height
}

function pngScanlines(width: number, height: number, pixels: Uint8Array | Uint8ClampedArray, channels: 3 | 4): Uint8Array {
  // IDAT: 각 스캔라인 앞에 필터 바이트 0(None) 을 붙인다
  const stride = width * 4
  const raw = new Uint8Array(pngScanlineBytes(width, height))
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1) + 1
    if (channels === 4) {
      const source = y * stride
      raw.set(pixels.subarray(source, source + stride), rowStart)
    } else {
      let source = y * width * 3
      for (let dst = rowStart; dst < rowStart + stride; dst += 4, source += 3) {
        raw[dst] = pixels[source]; raw[dst + 1] = pixels[source + 1]; raw[dst + 2] = pixels[source + 2]; raw[dst + 3] = 255
      }
    }
  }
  return raw
}

/** 눌린 스캔라인 → PNG 파일. 여러 조각이면 조각마다 IDAT 하나(zlib 스트림 하나를 잇는다). 색표(RGB)는 색 종류 3 */
export function assemblePng(width: number, height: number, idat: Uint8Array | Uint8Array[], bitDepth = 8, colorType = 6, palette?: Uint8Array): Uint8Array {
  // IHDR: width, height, bit depth 8, color type 6(RGBA), compression 0, filter 0, interlace 0
  const ihdr = new Uint8Array(13)
  const iv = new DataView(ihdr.buffer)
  iv.setUint32(0, width, false)
  iv.setUint32(4, height, false)
  ihdr[8] = bitDepth
  ihdr[9] = colorType

  const parts = Array.isArray(idat) ? idat : [idat]
  const out = new Uint8Array(PNG_SIGNATURE.length + (12 + 13) + (palette ? 12 + palette.length : 0) + parts.reduce((n, p) => n + 12 + p.length, 0) + 12)
  const dv = new DataView(out.buffer)
  let o = 0
  out.set(PNG_SIGNATURE, o); o += PNG_SIGNATURE.length
  o = writeChunk(out, dv, o, TYPE_IHDR, ihdr)
  if (palette) o = writeChunk(out, dv, o, TYPE_PLTE, palette)
  for (const p of parts) o = writeChunk(out, dv, o, TYPE_IDAT, p)
  writeChunk(out, dv, o, TYPE_IEND, EMPTY_BYTES)
  return out
}

// ─── 마크다운 이미지 인라이너 ────────────────────────

interface InlineImage {
  filename: string
  data: Uint8Array
  mimeType: string
}

/**
 * 마크다운의 이미지 참조를 base64 data URI 로 치환해 자체 완결형 마크다운을 만든다.
 * 두 방출 형태를 모두 커버한다:
 * - `![image](FILENAME)` / `![image](images/FILENAME)` — 일반 문단 (CLI 접두사 포함)
 * - `<img src="FILENAME">` — 병합/중첩 표 셀 (table/builder.ts HTML 표 경로).
 *   이걸 빼면 CLI `--inline-images` 가 이미지 저장을 생략하면서 표 셀 이미지만
 *   dangling 참조로 유실된다.
 *
 * @param opts.compress 기본 true. `image/bmp` 는 PNG 로 트랜스코딩 후 인라인하며,
 *                      트랜스코딩 실패 시 원본 바이트+원본 MIME 으로 폴백한다.
 * @param opts.budget 문서 그림 화소 예산(parse 가 문서마다 하나). 없으면 이 호출만의 예산
 */
export function inlineImagesIntoMarkdown(
  markdown: string,
  images: ReadonlyArray<InlineImage>,
  opts?: { compress?: boolean; budget?: PixelBudget },
): string {
  const budget = opts?.compress === false ? undefined : opts?.budget ?? newPixelBudget()
  return createImageInliner(images, budget)(markdown)
}

export function createImageInliner(images: ReadonlyArray<InlineImage>, budget?: PixelBudget): (markdown: string) => string {
  // 파일명 → data URI 사전 구축 후 단일 패스 치환 — 이미지 k개마다 전문 재스캔하던
  // O(k²) 제거. 맵에 없는 파일명 참조는 원문 그대로 둔다 (기존 계약 동일).
  const uris = new Map<string, string>()
  for (const img of images) {
    let bytes = img.data
    let mime = img.mimeType
    if (budget && mime === "image/bmp") {
      const png = decodeInBudget(budget, img.filename, b => bmpToPng(img.data, b))
      if (png) {
        bytes = png
        mime = "image/png"
      }
    }
    uris.set(img.filename, `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`)
  }
  if (uris.size === 0) return markdown => markdown
  return markdown => markdown.replace(/!\[image\]\((?:images\/)?([^()\s]+)\)/g, (m, name: string) => {
    const uri = uris.get(name)
    return uri !== undefined ? `![image](${uri})` : m
  }).replace(/(<img\b[^>]*\bsrc=")(?:images\/)?([^"]*)(")/g, (m, pre: string, name: string, post: string) => {
    const uri = uris.get(name)
    return uri !== undefined ? `${pre}${uri}${post}` : m
  })
}
