/**
 * PDF 이미지 XObject 바이트 추출 — 페이지 operatorList의 paint 이미지를
 * page.objs/commonObjs(hayro 가 디코딩한 화소)로 받아 PNG(imageFormat "webp" 면 WebP)로 인코딩한다.
 */

import { createHash } from "node:crypto"
import { OPS, ImageKind } from "./ops.js"
import { encodePng, encodePngAsync, pngScanlineBytes } from "../image/transcode.js"
import { isBlankRgba } from "../image/blank.js"
import type { ExtractedImage, IRBlock, IRCell, ParseWarning } from "../types.js"
import type { QrReader } from "../qr.js"
import type { WebpEncoder } from "../image/webp.js"
import { extractImageRegions, type ImageRegion } from "./image-regions.js"
import { IMAGE_CELL_BOXES } from "./table-meta.js"
import { pushAll } from "./large-arrays.js"

/** 디코딩된 이미지 픽셀 (pdfjs page.objs 반환 형태의 최소 부분) */
interface PdfImgData {
  width: number
  height: number
  kind?: number
  data?: Uint8Array | Uint8ClampedArray
}

type ImagePixels =
  | { data: Uint8Array; channels?: never }
  | { data: Uint8Array | Uint8ClampedArray; channels: 3 | 4 }

/** 페이지 프록시의 최소 형태 — objs/commonObjs 만 사용 */
interface PdfObjects {
  get(id: string, callback?: (data: unknown) => void): unknown
}
export interface PdfImageDigest {
  width: number
  height: number
  digest: string
}
interface PdfPageObjs {
  objs: PdfObjects
  commonObjs: PdfObjects
  imageDigest?: (id: string) => PdfImageDigest | null
}

/** 개별 이미지 디코딩 대기 상한 — 실패 시에도 null 로 resolve 되므로 안전망 성격 */
const IMAGE_RESOLVE_TIMEOUT_MS = 5_000

/**
 * 이미지 객체 대기 해제 — 디코딩은 getOperatorList() resolve 후에도 워커에서
 * 비동기로 진행되므로(pdfjs buildPaintImageXObject 는 await 하지 않음) 동기
 * has()/get() 은 이미 완료된 것만 잡힌다. 콜백형 get()으로 완료를 기다리며,
 * 디코딩 실패는 pdfjs 가 null 로 resolve 하므로 무한 대기는 없다.
 */
function resolveImgData(page: PdfPageObjs, objId: string): Promise<PdfImgData | null> {
  // canvas.js 규약과 동일 — "g_" 접두사는 문서 공용 객체
  const store = objId.startsWith("g_") ? page.commonObjs : page.objs
  return new Promise(resolve => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (data: unknown) => {
      if (done) return
      done = true
      if (timer !== undefined) clearTimeout(timer)
      resolve((data ?? null) as PdfImgData | null)
    }
    try {
      store.get(objId, finish)
    } catch {
      finish(null)
    }
    if (!done) timer = setTimeout(() => finish(null), IMAGE_RESOLVE_TIMEOUT_MS)
  })
}

/** 폭·높이 하한 — 괘선/불릿 등 장식 조각 제외 */
const MIN_DIM = 8
/** 총 픽셀 상한 — transcode.ts MAX_PIXELS와 동일 근거 (deflateSync 동기 블로킹 방지) */
const MAX_PIXELS = 36_000_000
/** 문서당 추출 이미지 수 상한 (기본값, ParseOptions.maxImages 로 바꾼다) */
const MAX_IMAGES_PER_DOC = 200
/** 문서당 PNG 누적 바이트 상한 (기본 128MB, ParseOptions.maxImageBytes 로 바꾼다) */
const MAX_TOTAL_IMAGE_BYTES = 128 * 1024 * 1024
const MAX_PENDING_RAW_BYTES = 64 * 1024 * 1024
const MAX_PENDING_PNG_IMAGES = 4
const MIN_ASYNC_PNG_BYTES = 64 * 1024

/** 문서 단위 추출 상태 — 페이지 간 중복(로고·워터마크) 억제 + 상한 추적 */
export interface PdfImageState {
  imageIndex: number
  totalBytes: number
  /** 내용 해시 → 파일명 (이전 페이지에서 이미 추출된 이미지) */
  seen: Map<string, string>
  /** 문서 공용 객체 id("g_…") → 내용 해시 키. 같은 id 는 늘 같은 디코딩 객체(commonObjs)라 다시 훑지 않는다 */
  globalKeys: Map<string, string>
  capWarned: boolean
  /** 문서당 개수·바이트 상한 (#294) */
  maxImages: number
  maxBytes: number
  /** 상한 뒤 그림을 생략한 첫·끝 쪽. 경고에 범위로 적는다 */
  capFirstPage: number
  capLastPage: number
  /** imageFormat "webp" (#188) — 없으면 PNG */
  webp?: WebpEncoder
  pending: { done: Promise<void>; raw: number }[]
  pendingRaw: number
  /** WebP 인코딩에 실패해 PNG 로 낸 그림의 이름 — `image_NNN.webp` → `image_NNN.png` */
  renamed: Map<string, string>
  /** WebP 한도(16,383px)를 넘어 PNG 로 낸 그림 수 */
  oversize: number
  failed: Set<string>
  /** imagePlacement "flow" — 그림 블록에 쪽 위 자리(bbox)를 붙인다 */
  placement: boolean
  /** dropBlankImages — 거의 한 색인 그림은 블록·바이트를 내지 않는다 */
  dropBlank: boolean
}

/** 상한 옵션: 1 이상의 유한수만 받아 내림하고, 아니면 기본값 */
const capOption = (v: number | undefined, fallback: number) => typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback

export function createPdfImageState(webp?: WebpEncoder, placement = false, dropBlank = false, caps?: { maxImages?: number; maxImageBytes?: number }): PdfImageState {
  return {
    imageIndex: 0, totalBytes: 0, seen: new Map(), globalKeys: new Map(), capWarned: false, webp, pending: [], pendingRaw: 0, renamed: new Map(), oversize: 0, failed: new Set(), placement, dropBlank,
    maxImages: capOption(caps?.maxImages, MAX_IMAGES_PER_DOC), maxBytes: capOption(caps?.maxImageBytes, MAX_TOTAL_IMAGE_BYTES), capFirstPage: 0, capLastPage: 0,
  }
}

/** 픽셀 버퍼 내용 해시 — 네이티브 SHA-1. 종전 FNV-1a JS 루프는 맥미니에서 0.93GB/s(SHA-1 2.97GB/s)라, 쪽마다 같은 그림을
 *  새로 그리는 행정업무운영 편람 384쪽(그림 968번·8.1GB)에서 파싱 시간의 78%를 먹었다. 키는 중복 판정에만 쓴다 */
function contentHash(data: Uint8Array | Uint8ClampedArray): string {
  return createHash("sha1").update(data).digest("hex")
}

/** 바이트를 안 뽑을 때(images:false) toRgba 가 변환 대신 돌려주는 표지 — 판정(null 여부)만 같게 */
const NO_BYTES = new Uint8Array(0)

/** kind별 픽셀 → 8bit RGBA. 미지원/불일치 형태는 null. convert=false 면 판정만 하고 NO_BYTES (w×h×4 할당·변환 생략) */
function toRgba(img: PdfImgData, convert = true): Uint8Array | null {
  const { width: w, height: h, kind, data } = img
  if (!data || !w || !h) return null

  if (kind === ImageKind.RGBA_32BPP) {
    if (data.length < w * h * 4) return null
    if (!convert) return NO_BYTES
    const rgba = new Uint8Array(w * h * 4)
    rgba.set(data.subarray(0, w * h * 4))
    return rgba
  }
  if (kind === ImageKind.RGB_24BPP) {
    if (data.length < w * h * 3) return null
    if (!convert) return NO_BYTES
    const rgba = new Uint8Array(w * h * 4)
    for (let i = 0, s = 0, d = 0; i < w * h; i++, s += 3, d += 4) {
      rgba[d] = data[s]; rgba[d + 1] = data[s + 1]; rgba[d + 2] = data[s + 2]; rgba[d + 3] = 255
    }
    return rgba
  }
  if (kind === ImageKind.GRAYSCALE_1BPP) {
    // 행 단위 비트 패킹 (stride = ceil(w/8)), 1=백 0=흑
    const stride = (w + 7) >> 3
    if (data.length < stride * h) return null
    if (!convert) return NO_BYTES
    const rgba = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const bit = (data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1
        const v = bit ? 255 : 0
        const d = (y * w + x) * 4
        rgba[d] = v; rgba[d + 1] = v; rgba[d + 2] = v; rgba[d + 3] = 255
      }
    }
    return rgba
  }
  return null
}

/**
 * 한 페이지의 operatorList에서 이미지를 추출해 image 블록·바이너리로 반환.
 * 같은 페이지 내 반복 paint(타일링)는 1회만, 이전 페이지와 동일 내용(로고·
 * 워터마크)은 블록·바이너리 모두 재방출하지 않는다.
 *
 * `withBytes` 가 false(images:false)면 PNG 인코딩을 건너뛰고 image 블록만 낸다.
 * 이때는 화소 대신 원본 바이트 지문(imageDigest)으로 중복을 가려 큰 그림을 디코딩하지 않는다. 자리 표시는 바이트를 뽑을 때와 같고,
 * 풀어 봐야 아는 둘만 다르다: 깨진 그림도 자리 표시를 내고, 화소가 같아도 압축이 다르면 다른 그림이다(코퍼스 PDF 2,070개에는 없었다).
 * 바이트 누적 상한은 메모리 보호용이라 이때는 걸리지 않는다. `readQr`(qrCodes, #187)가 있으면 디코딩한 픽셀로 QR 을 읽어 블록 `qr` 에 붙인다.
 */
export async function extractPageImages(
  page: PdfPageObjs,
  fnArray: Uint32Array | number[],
  argsArray: unknown[][],
  pageNumber: number,
  state: PdfImageState,
  warnings: ParseWarning[],
  withBytes = true,
  readQr?: QrReader,
): Promise<{ blocks: IRBlock[]; images: ExtractedImage[] }> {
  const blocks: IRBlock[] = []
  const images: ExtractedImage[] = []
  const pageSeenIds = new Set<string>()
  // 그림 op 의 쪽 위 자리 — 글 블록 bbox 와 같은 좌표(쪽 원점 이동 op 까지 따라간다)
  const regions = state.placement ? new Map<number, ImageRegion>() : undefined
  if (regions) extractImageRegions(fnArray, argsArray, false, regions)
  const placed = (block: IRBlock, i: number): IRBlock => {
    const r = regions?.get(i)
    if (r) block.bbox = { page: pageNumber, x: r.x1, y: r.y1, width: r.x2 - r.x1, height: r.y2 - r.y1 }
    return block
  }

  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i]
    let imgData: PdfImgData | null = null
    let dedupeId: string | null = null

    if (op === OPS.paintImageXObject || op === OPS.paintImageXObjectRepeat) {
      const objId = argsArray[i]?.[0]
      if (typeof objId !== "string") continue
      if (pageSeenIds.has(objId)) continue
      // 상한 뒤에는 디코딩하지 않는다
      if (await capReached(state, pageNumber, warnings)) continue
      pageSeenIds.add(objId)
      dedupeId = objId
    } else if (op !== OPS.paintInlineImageXObject) {
      continue
    }

    // 상한 도달 검사 — resolveImgData(이미지당 최대 5초 대기) 앞에서 중단해야
    // 상한 이후 이미지들이 페이지마다 디코딩 대기 시간만 소모하지 않는다
    if (await capReached(state, pageNumber, warnings)) continue

    // 이미 본 문서 공용 그림(로고·워터마크)은 디코딩 전에 거른다
    const globalId = dedupeId?.startsWith("g_") ? dedupeId : undefined
    if (globalId) {
      const knownHash = state.globalKeys.get(globalId)
      if (knownHash !== undefined && state.seen.has(knownHash)) continue
    }

    if (!withBytes && !readQr && dedupeId && page.imageDigest) {
      const meta = page.imageDigest(dedupeId)
      if (!meta || !meta.width || !meta.height) continue
      const { width: w, height: h, digest } = meta
      if (w < MIN_DIM || h < MIN_DIM) continue
      if (w * h > MAX_PIXELS) {
        warnings.push({ page: pageNumber, message: `이미지 크기 초과로 추출 생략 (${w}×${h})`, code: "SKIPPED_IMAGE" })
        continue
      }
      const hash = `${w}x${h}d${digest}`
      if (globalId) state.globalKeys.set(globalId, hash)
      if (state.seen.has(hash)) continue
      state.imageIndex++
      const filename = imageFilename(state, w, h)
      state.seen.set(hash, filename)
      blocks.push(placed({ type: "image", text: filename, pageNumber }, i))
      continue
    }

    if (dedupeId) {
      imgData = await resolveImgData(page, dedupeId)
    } else {
      imgData = argsArray[i]?.[0] as PdfImgData
    }

    if (!imgData?.data || !imgData.width || !imgData.height) continue
    const { width: w, height: h, kind, data } = imgData
    if (w < MIN_DIM || h < MIN_DIM) continue // 괘선/불릿 장식
    if (w * h > MAX_PIXELS) {
      warnings.push({ page: pageNumber, message: `이미지 크기 초과로 추출 생략 (${w}×${h})`, code: "SKIPPED_IMAGE" })
      continue
    }

    // 페이지 간 내용 중복 — 로고·워터마크 재추출 방지
    let hash = globalId ? state.globalKeys.get(globalId) : undefined
    if (hash === undefined) {
      hash = `${w}x${h}k${kind ?? "?"}h${contentHash(data)}${dedupeId ? "" : "inline"}`
      if (globalId) state.globalKeys.set(globalId, hash)
    }
    if (state.seen.has(hash)) continue

    const channels = kind === ImageKind.RGB_24BPP ? 3 : kind === ImageKind.RGBA_32BPP ? 4 : undefined
    let pixels: ImagePixels
    if (channels && withBytes && !state.webp && !readQr && !state.dropBlank && pngScanlineBytes(w, h) >= MIN_ASYNC_PNG_BYTES) {
      if (data.length < w * h * channels) continue
      pixels = { data, channels }
    } else {
      const rgba = toRgba(imgData, withBytes || !!readQr || state.dropBlank)
      if (!rgba) continue // 미지원 픽셀 형태 (bitmap 전용 등)
      // 빈 그림 — 같은 내용은 다시 판정하지 않는다(seen 에 이름 없이)
      if (state.dropBlank && isBlankRgba(rgba)) { state.seen.set(hash, ""); continue }
      pixels = { data: rgba }
    }

    state.imageIndex++
    const filename = imageFilename(state, w, h)
    state.seen.set(hash, filename)
    if (withBytes) await pushImage(state, filename, w, h, pixels, images)
    const qr = readQr && pixels.channels === undefined ? await readQr({ data: pixels.data, width: w, height: h }) : []
    blocks.push(placed({ type: "image", text: filename, pageNumber, ...(qr.length ? { qr } : {}) }, i))
  }

  return { blocks, images }
}

/** 문서당 상한(개수·바이트). 처음 닿을 때 한 번 경고하고, 생략한 쪽 범위는 flushPdfImages 가 경고에 채운다 */
async function capReached(state: PdfImageState, pageNumber: number, warnings: ParseWarning[]): Promise<boolean> {
  // 인코딩 중인 그림이 상한을 넘길 수 있으면(입력 ×1.1 + 1KB) 모두 기다린다 — 완료 시점에 따라 판정이 바뀌지 않게
  if (state.pending.length && state.totalBytes + state.pendingRaw * 1.1 + 1024 * state.pending.length >= state.maxBytes) await drain(state, 0)
  if (state.imageIndex < state.maxImages && state.totalBytes < state.maxBytes) return false
  if (!state.capWarned) {
    state.capWarned = true
    state.capFirstPage = pageNumber
    warnings.push({ page: pageNumber, message: capMessage(state), code: "SKIPPED_IMAGE" })
  }
  state.capLastPage = pageNumber
  return true
}

function capMessage(state: PdfImageState): string {
  const mb = Math.round(state.maxBytes / 1048576)
  const range = state.capLastPage > state.capFirstPage ? `${state.capFirstPage}~${state.capLastPage}쪽` : `${state.capFirstPage}쪽`
  return `이미지 추출 상한 도달 (${state.maxImages}개/${mb}MB): ${range} 그림 생략 (maxImages·maxImageBytes 옵션으로 올릴 수 있음)`
}

async function pushImage(state: PdfImageState, filename: string, w: number, h: number, pixels: ImagePixels, images: ExtractedImage[]): Promise<void> {
  const webp = webpable(state, w, h) ? state.webp : undefined
  const raw = webp ? pixels.data.length : pngScanlineBytes(w, h)
  const image: ExtractedImage = { filename, data: NO_BYTES, mimeType: webp ? "image/webp" : "image/png" }
  const save = (data: Uint8Array) => {
    image.data = data
    state.totalBytes += data.length
    if (!webp && state.webp) state.oversize++
  }
  const fail = () => { state.failed.add(filename) }

  if (pixels.channels === undefined && !webp && raw < MIN_ASYNC_PNG_BYTES) {
    try {
      save(encodePng(w, h, pixels.data))
      images.push(image)
    } catch { fail() }
    return
  }

  await drain(state, MAX_PENDING_RAW_BYTES - raw, webp ? undefined : MAX_PENDING_PNG_IMAGES - 1)
  images.push(image)
  const encoded = pixels.channels === undefined && webp
    ? encodeWebpImage(webp, state, image, w, h, pixels.data)
    : encodePngAsync(w, h, pixels.data, pixels.channels)
  const done = encoded.then(save, fail)
  if (!webp && raw > MAX_PENDING_RAW_BYTES) {
    await done
    return
  }
  state.pending.push({ done, raw })
  state.pendingRaw += raw
}

async function encodeWebpImage(webp: WebpEncoder, state: PdfImageState, image: ExtractedImage, w: number, h: number, rgba: Uint8Array): Promise<Uint8Array> {
  try {
    return await webp(rgba, w, h)
  } catch {
    const png = encodePng(w, h, rgba)
    const filename = image.filename.replace(/\.webp$/, ".png")
    state.renamed.set(image.filename, filename)
    image.filename = filename
    image.mimeType = "image/png"
    return png
  }
}

async function drain(state: PdfImageState, keepRaw: number, keepCount = Infinity): Promise<void> {
  while (state.pendingRaw > keepRaw || state.pending.length > keepCount) {
    const p = state.pending.shift()
    if (!p) break
    await p.done
    state.pendingRaw -= p.raw
  }
}

export async function flushPdfImages(state: PdfImageState, warnings: ParseWarning[], pageImages: Map<number, IRBlock[]>, images: ExtractedImage[]): Promise<void> {
  await drain(state, 0)
  // 상한 경고에 끝 쪽까지 채운다. 처음 닿은 쪽에서 낸 경고는 그 뒤 쪽을 몰랐다
  if (state.capWarned && state.capLastPage > state.capFirstPage) {
    const w = warnings.find(x => x.code === "SKIPPED_IMAGE" && x.page === state.capFirstPage && x.message.startsWith("이미지 추출 상한 도달"))
    if (w) w.message = capMessage(state)
  }
  if (state.oversize) warnings.push({ message: `WebP 한도(가로·세로 16,383px)를 넘는 그림 ${state.oversize}개를 PNG 로 냈습니다`, code: "SKIPPED_IMAGE" })
  if (state.renamed.size) {
    for (const list of pageImages.values()) for (const b of list) if (b.text) b.text = state.renamed.get(b.text) ?? b.text
    warnings.push({ message: `WebP 인코딩 실패로 그림 ${state.renamed.size}개를 PNG 로 냈습니다`, code: "SKIPPED_IMAGE" })
  }
  if (state.failed.size) {
    for (let i = images.length - 1; i >= 0; i--) if (state.failed.has(images[i].filename)) images.splice(i, 1)
    for (const [page, list] of pageImages) {
      const kept = list.filter(b => !b.text || !state.failed.has(b.text))
      if (kept.length) pageImages.set(page, kept)
      else pageImages.delete(page)
    }
    warnings.push({ message: `PNG 인코딩 실패로 그림 ${state.failed.size}개를 추출하지 못했습니다`, code: "SKIPPED_IMAGE" })
  }
}

/** WebP 는 가로·세로 16,383px 까지 — 넘는 그림은 처음부터 PNG 로 낸다 */
const WEBP_MAX_DIM = 16_383
const webpable = (state: PdfImageState, w: number, h: number) => !!state.webp && w <= WEBP_MAX_DIM && h <= WEBP_MAX_DIM
const imageFilename = (state: PdfImageState, w: number, h: number) => `image_${String(state.imageIndex).padStart(3, "0")}.${webpable(state, w, h) ? "webp" : "png"}`

/**
 * 페이지별 image 블록을 본문 블록 열에 주입 — 각 페이지의 마지막 블록 뒤.
 * 페이지 루프 중 바로 끼워 넣으면 페이지 경계에서 표 블록 인접성이 깨져
 * mergeCrossPageTables가 무산되므로, 병합이 끝난 뒤 호출해야 한다.
 * 읽기 순서 제자리(imagePlacement "flow")는 블록 판정이 끝난 뒤 moveImagesInFlow 가 옮긴다
 */
export function injectPageImageBlocks(blocks: IRBlock[], pageImages: Map<number, IRBlock[]>): void {
  if (pageImages.size === 0) return

  // 페이지별 마지막 블록 위치 → 위치별 페이지 역인덱스
  const lastIndexForPage = new Map<number, number>()
  for (let i = 0; i < blocks.length; i++) {
    const p = blocks[i].pageNumber
    if (p !== undefined) lastIndexForPage.set(p, i)
  }
  const pageAtIndex = new Map<number, number>()
  for (const [p, last] of lastIndexForPage) pageAtIndex.set(last, p)

  const result: IRBlock[] = []
  const injected = new Set<number>()
  for (let i = 0; i < blocks.length; i++) {
    result.push(blocks[i])
    const p = pageAtIndex.get(i)
    if (p !== undefined && pageImages.has(p)) {
      pushAll(result, pageImages.get(p)!)
      injected.add(p)
    }
  }
  // 텍스트 블록이 하나도 없는 페이지(전면 이미지 등) — 페이지 순서 위치에 삽입
  for (const p of [...pageImages.keys()].sort((a, b) => a - b)) {
    if (injected.has(p)) continue
    let at = result.length
    for (let i = 0; i < result.length; i++) {
      const bp = result[i].pageNumber
      if (bp !== undefined && bp > p) { at = i; break }
    }
    result.splice(at, 0, ...pageImages.get(p)!)
  }

  blocks.length = 0
  for (const b of result) blocks.push(b) // push(...result) 는 블록 약 13만 개부터 RangeError — 그림 1장 든 3,500쪽 문서가 통째 실패했다
}

/**
 * 쪽 끝에 넣어 둔 그림 블록(최상위, 자리 bbox 가 있는 것)을 읽기 순서 제자리로 옮긴다 (imagePlacement "flow").
 * 자리를 정할 블록이 없는 쪽의 그림은 쪽 끝에 그대로 둔다
 */
export function moveImagesInFlow(blocks: IRBlock[]): void {
  const pageImages = new Map<number, IRBlock[]>()
  const rest: IRBlock[] = []
  for (const b of blocks) {
    if (b.type === "image" && b.bbox && b.pageNumber !== undefined) (pageImages.get(b.pageNumber) ?? pageImages.set(b.pageNumber, []).get(b.pageNumber)!).push(b)
    else rest.push(b)
  }
  if (!pageImages.size) return
  blocks.length = 0
  for (const b of rest) blocks.push(b)
  placeImagesInFlow(blocks, pageImages)
  injectPageImageBlocks(blocks, pageImages)
}

/**
 * 자리(bbox)가 있는 그림 블록을 같은 쪽 글 블록 사이에 끼운다 — 같은 단(가로로 겹치는 블록, 없으면 쪽의 모든 블록)에서
 * 그림 위쪽 변 이상 높이에서 시작하는 마지막 블록 뒤, 그런 블록이 없으면 그 단의 첫 블록 앞. 쪽 안 그림은 위→아래·왼→오른 순서로
 * 같은 자리에 쌓는다. 끼운 그림은 `pageImages` 에서 뺀다 — 자리 있는 블록이 없는 쪽의 그림은 그대로 남아 쪽 끝으로 간다
 */
/**
 * 그림 칸(표 칸 상자 안에 그림이 놓인 칸, page-blocks 가 IMAGE_CELL_BOXES 로 표시) 안의 그림은 그 칸에 넣는다. HWPX 와 같은 꼴:
 * 칸 글에 "![image](이름)" 줄, 칸 블록에 그림 블록(감염병 보도자료 모기 그림 표: 그림 셋이 표 뒤로 따로 나왔다). 넣었으면 true
 */
function placeInImageCell(image: IRBlock, pageBlocks: IRBlock[]): boolean {
  const box = image.bbox!
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2
  const find = (bs: IRBlock[] | undefined): IRCell | undefined => {
    for (const b of bs ?? []) {
      if (b.type !== "table" || !b.table) continue
      for (const row of b.table.cells) for (const cell of row) {
        const inner = find(cell.blocks)
        if (inner) return inner
        const c = IMAGE_CELL_BOXES.get(cell)
        if (c && cx > c.x1 && cx < c.x2 && cy > c.y1 && cy < c.y2) return cell
      }
    }
    return undefined
  }
  const cell = find(pageBlocks)
  if (!cell) return false
  const own = cell.text.trim()
  cell.blocks = [...(cell.blocks ?? (own ? [{ type: "paragraph" as const, text: own, pageNumber: image.pageNumber }] : [])), image]
  cell.text = (own ? own + "\n" : "") + `![image](${image.text})`
  return true
}

function placeImagesInFlow(blocks: IRBlock[], pageImages: Map<number, IRBlock[]>): void {
  const byPage = new Map<number, number[]>()
  for (let i = 0; i < blocks.length; i++) {
    const p = blocks[i].pageNumber
    if (p !== undefined && blocks[i].bbox && pageImages.has(p)) (byPage.get(p) ?? byPage.set(p, []).get(p)!).push(i)
  }
  /** 블록 인덱스 → 그 앞에 끼울 그림들 */
  const before = new Map<number, IRBlock[]>()
  for (const [p, images] of pageImages) {
    const placed = byPage.get(p)
    if (!placed) continue
    const top = (b: IRBlock) => b.bbox!.y + b.bbox!.height
    const inCell = new Set(images.filter(b => b.bbox && placeInImageCell(b, placed.map(i => blocks[i]))))
    const flowing = images.filter(b => b.bbox && !inCell.has(b)).sort((a, b) => top(b) - top(a) || a.bbox!.x - b.bbox!.x)
    for (const image of flowing) {
      const box = image.bbox!
      const overlaps = placed.filter(i => { const b = blocks[i].bbox!; return b.x < box.x + box.width && box.x < b.x + b.width })
      const column = overlaps.length ? overlaps : placed
      const above = column.filter(i => top(blocks[i]) >= top(image))
      const at = above.length ? above[above.length - 1] + 1 : column[0]
      ;(before.get(at) ?? before.set(at, []).get(at)!).push(image)
    }
    const rest = images.filter(b => !flowing.includes(b) && !inCell.has(b))
    if (rest.length) pageImages.set(p, rest)
    else pageImages.delete(p)
  }
  if (!before.size) return
  const result: IRBlock[] = []
  for (let i = 0; i <= blocks.length; i++) {
    for (const image of before.get(i) ?? []) result.push(image)
    if (i < blocks.length) result.push(blocks[i])
  }
  blocks.length = 0
  for (const b of result) blocks.push(b)
}
