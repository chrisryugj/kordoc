/**
 * HWP5 BinData 이미지 추출.
 *
 * - DocInfo BIN_DATA의 binDataId(1-based) → storage_id 매핑은 parser.ts(pictureToImageBlock)에서 수행
 * - 이 모듈은 BinData 스토리지 엔트리("BIN%04X.ext" — storage_id는 16진!)를 storageId 키로 수집하고
 *   블록 트리(셀 내부 blocks 포함)의 image 블록과 매칭해 ExtractedImage로 변환한다.
 */

import { createInflate, createInflateRaw, inflateRawSync, inflateSync, constants as zlibConstants } from "zlib"
import type { Transform } from "stream"
import { decompressStream, isOutputLimitError, MAX_DECOMPRESS_SIZE } from "./record.js"
import { CfbReadLimitError, type LenientCfbContainer } from "./cfb-lenient.js"
import type { ExtractedImage, IRBlock, ParseWarning } from "../types.js"
import { pushCapped } from "../shared/warning-cap.js"

/** CFB FileIndex 엔트리 (cfb 모듈 호환 최소 형태) */
export interface BinCfbEntry { name?: string; content?: Buffer | Uint8Array }

/** MIME 타입 매직바이트 판별 */
export function detectImageMime(data: Buffer | Uint8Array): string | null {
  if (data.length < 4) return null
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "image/png"
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg"
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) return "image/gif"
  if (data[0] === 0x42 && data[1] === 0x4d) return "image/bmp"
  if (data[0] === 0xd7 && data[1] === 0xcd && data[2] === 0xc6 && data[3] === 0x9a) return "image/wmf"
  // 배치 헤더 없는 표준 WMF — mtType 1(메모리)·2(디스크) + mtHeaderSize 9워드. 한컴 BinData 의 .wmf 는 대개 이 꼴
  // (법령 서식 BIN0001.wmf 실측 01 00 09 00 00 03). 종전엔 "알 수 없는 형식"이라 셀에 [이미지: …] 글이 박혔다
  if ((data[0] === 0x01 || data[0] === 0x02) && data[1] === 0x00 && data[2] === 0x09 && data[3] === 0x00) return "image/wmf"
  if (data[0] === 0x01 && data[1] === 0x00 && data[2] === 0x00 && data[3] === 0x00) return "image/emf"
  // TIFF — 리틀(II*\0)·빅(MM\0*) 엔디언 (행정업무편람 BIN016C.TIF 실측)
  if ((data[0] === 0x49 && data[1] === 0x49 && data[2] === 0x2a && data[3] === 0x00) || (data[0] === 0x4d && data[1] === 0x4d && data[2] === 0x00 && data[3] === 0x2a)) return "image/tiff"
  return null
}

/** MIME → 추출 파일 확장자 (HWPX images.ts mimeToExt 와 같은 표) */
function mimeExt(mime: string): string {
  if (mime.includes("jpeg")) return "jpg"
  if (mime.includes("png")) return "png"
  if (mime.includes("gif")) return "gif"
  if (mime.includes("bmp")) return "bmp"
  if (mime.includes("tiff")) return "tif"
  if (mime.includes("wmf")) return "wmf"
  if (mime.includes("emf")) return "emf"
  return "bin"
}

/** BinData 누적 압축 해제 상한: HWPX 그림 기본 상한(parser-shared MAX_DECOMPRESS_SIZE)과 같은 256MB. 항목 하나는 decompressStream 상한(100MB) */
const MAX_BIN_TOTAL = 256 * 1024 * 1024

/** 한 컨테이너의 BinData 해제 누적량: 상한을 넘은 항목은 풀지 않고 경고 한 번 */
export interface BinBudget { used: number; warned?: boolean; warnings?: ParseWarning[] }

/**
 * BinData 페이로드 정규화 — 항목별 압축 플래그가 문서 압축 플래그와 다를 수 있으므로
 * 매직바이트가 안 보이면 압축 해제를 시도하고, 실패하면 원본 유지. 누적 상한을 넘는 항목도 원본 그대로(그림으로 안 읽힌다)
 */
export function normalizeBinPayload(data: Buffer, budget: BinBudget, name: string): Buffer {
  if (detectImageMime(data)) return data
  const left = MAX_BIN_TOTAL - budget.used
  if (left > 0) {
    try {
      const inflated = decompressStream(data, Math.min(MAX_DECOMPRESS_SIZE, left))
      budget.used += inflated.length
      return inflated.length > 0 ? inflated : data
    } catch (err) {
      // 비압축 데이터·항목 하나 상한(100MB) 초과는 종전대로 원본
      if (!isOutputLimitError(err) || left >= MAX_DECOMPRESS_SIZE) return data
    }
  }
  if (!budget.warned) {
    budget.warned = true
    budget.warnings?.push({ message: `BinData 압축 해제 누적 상한(${Math.round(MAX_BIN_TOTAL / 1048576)}MB)을 넘어 ${name} 부터는 풀지 않았습니다`, code: "SKIPPED_IMAGE" })
  }
  return data
}

/** 압축된 BinData 앞부분만 풀어 그림 형식을 본다: 본문이 참조하지 않는 항목(스윕)을 다 풀지 않고 거른다 */
function sniffBinMime(raw: Buffer): string | null {
  const mime = detectImageMime(raw)
  if (mime) return mime
  const head = raw.subarray(0, 1024)
  const opts = { finishFlush: zlibConstants.Z_SYNC_FLUSH, maxOutputLength: 1 << 20 }
  for (const inflate of raw[0] === 0x78 ? [inflateSync, inflateRawSync] : [inflateRawSync]) {
    try { return detectImageMime(inflate(head, opts)) } catch (err) {
      // 앞 1KB 가 1MB 넘게 풀린다: 그림이 아니라 0 따위를 눌러 담은 것
      if (isOutputLimitError(err)) return null
    }
  }
  return null
}

const BIN_RAW = Symbol("hwp5BinRaw")

/**
 * 압축 해제를 data 를 처음 읽을 때로 미룬 BinData 항목: 본문이 참조하지 않는 항목은 풀지 않는다(12개 × 95MB 폭탄이 RSS 1.4GB).
 * release 를 주면 푼 뒤 원본 압축 바이트를 놓고 release 를 부른다(컨테이너가 쥔 스트림 바이트도 놓게)
 */
function lazyBin(raw: Buffer, name: string, budget: BinBudget, release?: () => void): { data: Buffer; name: string } {
  let data: Buffer | undefined
  let src: Buffer | undefined = raw
  /** BIN_UPTO 가 상한을 넘었다고 센 풀린 크기(누적 예산에 이미 더했다) */
  let over: number | undefined
  const keep = (d: Buffer): Buffer => {
    data = d
    if (release) {
      src = undefined
      delete (bin as { [BIN_RAW]?: Buffer })[BIN_RAW]
      release()
    }
    return d
  }
  const bin = {
    name,
    get data(): Buffer {
      if (data !== undefined) return data
      if (over !== undefined) { budget.used -= over; over = undefined }
      return keep(normalizeBinPayload(src!, budget, name))
    },
    /** data 와 같되 풀린 크기가 max 를 넘으면 바이트를 쥐지 않고 그 크기만 낸다(그림 한 장 상한에 걸릴 그림을 다 풀어 들지 않게) */
    async [BIN_UPTO](max: number): Promise<Buffer | number> {
      if (over !== undefined) return over
      if (data !== undefined || detectImageMime(src!)) return bin.data
      const left = MAX_BIN_TOTAL - budget.used
      const cap = Math.min(MAX_DECOMPRESS_SIZE, left)
      // 누적·항목 상한이 더 좁으면 종전 길(normalizeBinPayload)이 원본을 낸다. 풀 수 없거나 항목 상한을 넘어도 종전 길로
      if (left <= 0 || max >= cap) return bin.data
      const r = await inflateUpTo(src!, max, cap)
      if (r === undefined) return bin.data
      budget.used += typeof r === "number" ? r : r.length
      if (typeof r === "number") return (over = r)
      return keep(r.length > 0 ? r : src!)
    },
    [BIN_RAW]: raw,
  }
  return bin as { data: Buffer; name: string }
}

const BIN_UPTO = Symbol("hwp5BinUpTo")

/** 늦게 푸는 BinData 항목을 max 바이트까지만 쥐고 푼다: 넘으면 풀린 크기(number). 늦게 푸는 항목이 아니면 data */
export function binDataUpTo(bin: { data: Buffer; name: string }, max: number): Promise<Buffer | number> {
  const upTo = (bin as { [BIN_UPTO]?: (max: number) => Promise<Buffer | number> })[BIN_UPTO]
  return upTo ? upTo(max) : Promise.resolve(bin.data)
}

/**
 * decompressStream(data, cap) 과 같은 바이트를 풀되 max 바이트까지만 모은다: 넘으면 모은 조각을 버리고 풀린 크기만 센다(number).
 * cap 을 넘거나 풀 수 없으면 undefined
 */
async function inflateUpTo(data: Buffer, max: number, cap: number): Promise<Buffer | number | undefined> {
  const run = (z: Transform) => new Promise<Buffer | number | undefined | "error">(resolve => {
    let chunks: Buffer[] = []
    let n = 0
    z.on("data", (c: Buffer) => {
      n += c.length
      if (n > cap) { resolve(undefined); z.destroy(); return }
      if (n <= max) chunks.push(c)
      else chunks = []
    })
    z.on("error", () => resolve("error"))
    z.on("end", () => resolve(n > max ? n : Buffer.concat(chunks, n)))
    z.end(data)
  })
  // 조각은 크게(1MB): 기본 16KB 조각이면 72MB 그림 하나에 조각 4,600개
  const chunkSize = 1 << 20
  // decompressStream 과 같은 차례: zlib 머리면 zlib 으로, 상한 초과가 아닌 실패면 raw deflate 로
  if (data.length >= 2 && data[0] === 0x78) {
    const r = await run(createInflate({ chunkSize }))
    if (r !== "error") return r
  }
  const r = await run(createInflateRaw({ chunkSize }))
  return r === "error" ? undefined : r
}

/** 아직 풀지 않은 BinData 항목의 압축 바이트 수. 이미 풀었거나 늦게 푸는 항목이 아니면 undefined */
export function binPackedSize(bin: { data: Buffer; name: string }): number | undefined {
  return (bin as { [BIN_RAW]?: Buffer })[BIN_RAW]?.length
}

/** 그림 형식: 늦게 푸는 항목은 앞부분만 풀어 보고, 그림일 때만 다 푼다 */
function binMime(bin: { data: Buffer; name: string }): string | null {
  const raw = (bin as { [BIN_RAW]?: Buffer })[BIN_RAW]
  if (raw && !sniffBinMime(raw)) return null
  return detectImageMime(bin.data)
}

/** BinData 스토리지 엔트리명 — "BIN%04X.ext" (storage_id는 16진!) */
const BIN_ENTRY_RE = /(?:^|\/)BIN([0-9A-Fa-f]{4,8})(?:\.[^./\\]*)?$/

/** 블록 트리 재귀 깊이 상한 — hwpx collectImageBlocks(MAX_XML_DEPTH)와 동일 값.
 *  손상/악성 문서의 자기참조·초심층 트리 스택 오버플로 방지 */
const MAX_BLOCK_DEPTH = 200

/** 블록 트리(셀 내부 blocks 포함)에서 image 블록 수집.
 *  hwpx 쪽과 안전장치 합집합: depth 가드 + children 순회 (둘 다 수행) */
export function collectImageBlocks(blocks: IRBlock[], out: IRBlock[], depth = 0): void {
  if (depth > MAX_BLOCK_DEPTH) return
  for (const b of blocks) {
    if (b.type === "image") out.push(b)
    if (b.table) {
      for (const row of b.table.cells) {
        for (const cell of row) {
          if (cell.blocks) collectImageBlocks(cell.blocks, out, depth + 1)
        }
      }
    }
    if (b.children) collectImageBlocks(b.children, out, depth + 1)
  }
}

/**
 * 이미지 sentinel("![image](hwp5bin:ID)")을 추출된 파일명으로 치환 — 표 셀 텍스트, 그리고 머리말·각주·캡션처럼
 * 표를 평문으로 편 글(ir-assemble tableFlatText)에도 남으므로 블록 트리 전체(문단 글·각주·캡션·셀)를 훑는다.
 * 파일명이 없으면(BinData 없음·페이지 필터로 스윕 안 함) "[이미지]"
 */
const IMAGE_SENTINEL_RE = /!\[image\]\(hwp5bin:(\d+)\)/g
function resolveImageSentinels(blocks: IRBlock[], renamed: Map<number, string>, depth = 0): void {
  if (depth > MAX_BLOCK_DEPTH) return
  const fix = (s: string): string => s.includes("hwp5bin:")
    ? s.replace(IMAGE_SENTINEL_RE, (_m, idStr: string) => {
      const filename = renamed.get(Number(idStr))
      return filename ? `![image](${filename})` : "[이미지]"
    })
    : s
  for (const b of blocks) {
    if (b.text) b.text = fix(b.text)
    if (b.footnoteText) b.footnoteText = fix(b.footnoteText)
    if (b.table) {
      if (b.table.caption) b.table.caption = fix(b.table.caption)
      for (const row of b.table.cells) {
        for (const cell of row) {
          cell.text = fix(cell.text)
          if (cell.blocks) resolveImageSentinels(cell.blocks, renamed, depth + 1)
        }
      }
    }
    if (b.children) resolveImageSentinels(b.children, renamed, depth + 1)
    if (b.footnoteBlocks) resolveImageSentinels(b.footnoteBlocks, renamed, depth + 1)
  }
}

/** 본문 미참조 BinData 스윕 범위 — true 면 BinData 의 모든 이미지, 스토리지 ID 집합이면 그 ID 만
 *  (HWP5: DocInfo BIN_DATA 가 선언한 스토리지. 선언 없는 스트림은 편집 뒤 남은 찌꺼기라 문서에 속하지 않는다) */
export type BinDataSweep = boolean | ReadonlySet<number>

/** binDataMap 기반 이미지 블록 해결 — strict/lenient·HWP3 공용 */
export function resolveImageBlocks(
  binDataMap: Map<number, { data: Buffer; name: string }>,
  blocks: IRBlock[],
  warnings: ParseWarning[],
  sweepUnreferenced?: BinDataSweep,
): ExtractedImage[] {
  const imageBlocks: IRBlock[] = []
  collectImageBlocks(blocks, imageBlocks)

  const images: ExtractedImage[] = []
  const renamed = new Map<number, string>()
  // 같은 BinData를 참조하는 개체가 수천 개일 수 있다(도형 반복 등) — storageId당
  // 1회만 변환·추출하고 데이터 버퍼를 공유한다 (블록마다 복사하면 메모리 폭발)
  const resolved = new Map<number, { filename: string; data: Uint8Array; mime: string } | null>()
  let imageIndex = 0

  for (const block of imageBlocks) {
    if (!block.text) continue
    const storageId = parseInt(block.text, 10)
    if (isNaN(storageId)) continue

    let img = resolved.get(storageId)
    if (img === undefined) {
      const bin = binDataMap.get(storageId)
      if (!bin) {
        pushCapped(warnings, "HWP 그림", "BinData 없음", { page: block.pageNumber, message: `BinData ${storageId} 없음`, code: "SKIPPED_IMAGE" })
        resolved.set(storageId, null)
      } else {
        const mime = binMime(bin)
        if (!mime) {
          pushCapped(warnings, "HWP 그림", "알 수 없는 이미지 형식", { page: block.pageNumber, message: `BinData ${storageId}: 알 수 없는 이미지 형식`, code: "SKIPPED_IMAGE" })
          resolved.set(storageId, null)
        } else {
          imageIndex++
          const ext = mimeExt(mime)
          img = { filename: `image_${String(imageIndex).padStart(3, "0")}.${ext}`, data: new Uint8Array(bin.data), mime }
          resolved.set(storageId, img)
          images.push({ filename: img.filename, data: img.data, mimeType: img.mime, source: bin.name })
          renamed.set(storageId, img.filename)
        }
      }
      img = resolved.get(storageId)
    }

    if (!img) {
      const bin = binDataMap.get(storageId)
      block.type = "paragraph"
      block.text = bin ? `[이미지: ${bin.name}]` : `[이미지: BinData ${storageId}]`
      continue
    }
    block.text = img.filename
    block.imageData = { data: img.data, mimeType: img.mime, filename: binDataMap.get(storageId)!.name }
  }

  // 본문 미참조 BinData 이미지 스윕 — pic 컨트롤이 닿지 않는 이미지(셀 배경 등)를
  // 문서 끝에 image 블록으로 보강한다. 이미지가 아닌 스트림(OLE 등)은 건너뛴다.
  if (sweepUnreferenced) {
    const declared = sweepUnreferenced === true ? null : sweepUnreferenced
    for (const [storageId, bin] of [...binDataMap.entries()].sort((a, b) => a[0] - b[0])) {
      if (resolved.has(storageId)) continue
      if (declared && !declared.has(storageId)) continue
      const mime = binMime(bin)
      if (!mime) continue
      imageIndex++
      const ext = mimeExt(mime)
      const filename = `image_${String(imageIndex).padStart(3, "0")}.${ext}`
      const data = new Uint8Array(bin.data)
      images.push({ filename, data, mimeType: mime, source: bin.name })
      blocks.push({ type: "image", text: filename, imageData: { data, mimeType: mime, filename: bin.name } })
      // 머리말·각주 안 표를 편 글의 sentinel 도 이 파일을 가리킨다 (본문 image 블록이 없던 그림)
      renamed.set(storageId, filename)
    }
  }

  resolveImageSentinels(blocks, renamed)
  return images
}

/** BinData 스토리지의 모든 파일을 FileIndex 순회로 수집 — 엔트리명은 "BIN%04X.ext" 16진.
 *  파서(이미지 추출)와 렌더 어댑터(#75 HWP5)가 공유한다. 압축 해제는 항목의 data 를 처음 읽을 때(누적 상한 안에서) */
export function collectHwp5BinData(fileIndex: BinCfbEntry[] | undefined, readStream?: (path: string) => Buffer | null, warnings?: ParseWarning[], releaseRaw = false, budget: BinBudget = { used: 0, warnings }): Map<number, { data: Buffer; name: string }> {
  const binDataMap = new Map<number, { data: Buffer; name: string }>()
  if (fileIndex) {
    for (const entry of fileIndex) {
      if (!entry?.name || !entry.content) continue
      const match = entry.name.match(BIN_ENTRY_RE)
      if (!match) continue
      const idx = parseInt(match[1], 16)
      // 컨테이너 항목 바이트는 복사하지 않고 보기로 둔다(읽기만 한다. 96MB HWP 에서 한 벌 96MB)
      const c = entry.content
      const raw = readStream ? readStream(`/BinData/${entry.name}`) : Buffer.from(c.buffer, c.byteOffset, c.byteLength)
      if (!raw) continue
      // releaseRaw: 푼 항목의 컨테이너 스트림 바이트도 놓는다(그 컨테이너로 이 항목을 다시 읽지 않는 쪽만)
      binDataMap.set(idx, lazyBin(raw, entry.name, budget, releaseRaw ? () => { entry.content = undefined } : undefined))
    }
  }
  return binDataMap
}

/** Lenient CFB: BinData 엔트리 수집 — 엔트리명 "BIN%04X.ext" 16진 */
export function collectHwp5BinDataLenient(lcfb: LenientCfbContainer, readStream = lcfb.findStream, warnings?: ParseWarning[], releaseRaw = false, budget: BinBudget = { used: 0, warnings }): Map<number, { data: Buffer; name: string }> {
  const binDataMap = new Map<number, { data: Buffer; name: string }>()
  const binRe = /^BIN([0-9A-Fa-f]{4,8})(?:\.|$)/
  for (const e of lcfb.entries()) {
    const match = e.name.match(binRe)
    if (!match) continue
    const idx = parseInt(match[1], 16)
    // 경로로 찾는다 — 맨 이름은 같은 이름이 둘이면 고르지 않는다 (cfb-lenient findEntryByPath)
    let raw: Buffer | null
    try { raw = readStream(`/BinData/${e.name}`) ?? readStream(e.name) } catch (err) {
      // 같은 섹터를 여럿이 가리키는 컨테이너는 읽기 상한에서 멈추고 본문은 낸다. 항목 하나의 크기가 깨진 것은 그 그림만 뺀다
      const stop = err instanceof CfbReadLimitError, why = err instanceof Error ? err.message : "알 수 없는 오류"
      if (warnings) pushCapped(warnings, "HWP 그림", why, { message: stop ? `${e.name} 부터 BinData 를 읽지 않았습니다: ${why}` : `${e.name} 을(를) 읽지 못했습니다: ${why}`, code: "SKIPPED_IMAGE" })
      if (stop) break
      continue
    }
    if (!raw) continue
    binDataMap.set(idx, lazyBin(raw, e.name, budget, releaseRaw ? () => {} : undefined))
  }
  return binDataMap
}

/** OLE2 BinData 스토리지(FileIndex)에서 이미지 추출, blocks의 image 블록과 매핑 */
export function extractHwp5Images(
  fileIndex: BinCfbEntry[] | undefined,
  blocks: IRBlock[],
  warnings: ParseWarning[],
  sweepUnreferenced?: BinDataSweep,
  readStream?: (path: string) => Buffer | null,
): ExtractedImage[] {
  const binDataMap = collectHwp5BinData(fileIndex, readStream, warnings)

  if (binDataMap.size === 0) {
    // 이미지 블록이 있는데 BinData가 없으면 sentinel 정리만 수행
    resolveImageSentinels(blocks, new Map())
    return []
  }
  return resolveImageBlocks(binDataMap, blocks, warnings, sweepUnreferenced)
}

/** Lenient CFB: BinData 이미지 추출 */
export function extractHwp5ImagesLenient(
  lcfb: LenientCfbContainer,
  blocks: IRBlock[],
  warnings: ParseWarning[],
  sweepUnreferenced?: BinDataSweep,
  readStream?: (path: string) => Buffer | null,
): ExtractedImage[] {
  const binDataMap = collectHwp5BinDataLenient(lcfb, readStream, warnings)
  if (binDataMap.size === 0) {
    resolveImageSentinels(blocks, new Map())
    return []
  }
  return resolveImageBlocks(binDataMap, blocks, warnings, sweepUnreferenced)
}
