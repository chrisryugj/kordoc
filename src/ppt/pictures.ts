/**
 * PPT 그림: 도형 속성 pib → 문서 BStore 의 항목(FBSE) → BLIP 레코드(대개 "Pictures" 스트림, 드물게 FBSE 안).
 *
 * - 도형: OfficeArtSpContainer 의 OfficeArtFOPT 에서 pib(0x0104, fComplex 0) = BStore rgfb 의 1부터 센 번호 ([MS-ODRAW] 2.3.23.5)
 * - BStore: DocumentContainer → DrawingGroupContainer(RT_DrawingGroup) → OfficeArtDggContainer → OfficeArtBStoreContainer ([MS-ODRAW] 2.2.20~2.2.22)
 * - FBSE: foDelay 가 0xFFFFFFFF 가 아니면 Pictures 스트림(OfficeArtBStoreDelay, [MS-PPT] 2.1.3) 안 오프셋, 아니면 이름 뒤 embeddedBlip ([MS-ODRAW] 2.2.32)
 * - BLIP: UID 16바이트(recInstance 가 홀수면 32바이트) 뒤 메타파일(EMF·WMF·PICT)은 34바이트 OfficeArtMetafileHeader + DEFLATE 또는 무압축,
 *   비트맵(JPEG·PNG·DIB·TIFF)은 tag 1바이트 + 파일 데이터 ([MS-ODRAW] 2.2.23~2.2.31)
 * - DIB 는 파일 머리가 없는 BITMAPINFO + 화소라, 바로 열리는 .bmp 가 되도록 14바이트 BITMAPFILEHEADER 를 붙인다
 *
 * 출력 꼴은 PPTX 와 같다: 처음 쓰인 차례로 image_001.png …, 같은 그림을 여러 도형이 쓰면 이름 하나. images:false 면 블록만 내고 바이트는 풀지 않는다.
 */

import { inflateSync } from "zlib"
import type { ExtractedImage, IRBlock, ParseWarning } from "../types.js"
import { readRecord, children, childOf, type PptRecord, type RecordBudget } from "./record.js"

const RT_DRAWING_GROUP = 0x040b
const OFFICE_ART_DGG_CONTAINER = 0xf000
const OFFICE_ART_BSTORE_CONTAINER = 0xf001
const OFFICE_ART_FBSE = 0xf007
export const OFFICE_ART_FOPT = 0xf00b
const BLIP_FIRST = 0xf018, BLIP_LAST = 0xf117

/** 문서 하나의 그림 바이트 합계 상한:PDF 그림 추출·이미지 입력과 같은 128MB */
const MAX_TOTAL_IMAGE_BYTES = 128 * 1024 * 1024

/** BLIP 종류 ([MS-ODRAW] 2.2.23):0xF02A 는 0xF01D(JPEG)로 본다 */
const BLIP_KINDS: Record<number, { ext: string; mimeType: string; metafile?: true }> = {
  0xf01a: { ext: "emf", mimeType: "image/emf", metafile: true },
  0xf01b: { ext: "wmf", mimeType: "image/wmf", metafile: true },
  0xf01c: { ext: "pict", mimeType: "image/x-pict", metafile: true },
  0xf01d: { ext: "jpg", mimeType: "image/jpeg" },
  0xf02a: { ext: "jpg", mimeType: "image/jpeg" },
  0xf01e: { ext: "png", mimeType: "image/png" },
  0xf01f: { ext: "bmp", mimeType: "image/bmp" },
  0xf029: { ext: "tiff", mimeType: "image/tiff" },
}

/** BStore 항목 하나의 BLIP 레코드 머리 자리 */
interface BlipRef { stream: Buffer; offset: number }

/** 문서 하나의 그림 상태 */
export interface PictureStore {
  /** rgfb 차례(0부터)의 BLIP 자리:읽을 수 없는 항목은 undefined */
  blips: Array<BlipRef | undefined>
  /** pib → 낸 파일 이름(못 읽은 그림은 null, 다시 경고하지 않는다) */
  names: Map<number, string | null>
  images: ExtractedImage[]
  bytes: number
  /** 바이트를 풀지(images 가 false 가 아니거나 qrCodes) */
  keep: boolean
}

/** 문서 BStore 를 읽어 그림 상태를 만든다. Pictures 스트림이 없으면 foDelay 항목은 읽을 수 없다 */
export function pictureStore(stream: Buffer, doc: PptRecord, pictures: Buffer | null, budget: RecordBudget, keep: boolean): PictureStore {
  const blips: Array<BlipRef | undefined> = []
  const group = childOf(stream, doc, RT_DRAWING_GROUP, budget)
  const dgg = group ? childOf(stream, group, OFFICE_ART_DGG_CONTAINER, budget) : undefined
  const bstore = dgg ? childOf(stream, dgg, OFFICE_ART_BSTORE_CONTAINER, budget) : undefined
  for (const rec of bstore ? children(stream, bstore, budget) : []) {
    if (rec.type === OFFICE_ART_FBSE && rec.end - rec.start >= 36) {
      // btWin32·btMacOS·rgbUid(16)·tag(2)·size(4)·cRef(4)·foDelay(4)·unused1·cbName·unused2·unused3, 그 뒤 nameData·embeddedBlip
      const foDelay = stream.readUInt32LE(rec.start + 28)
      const embedded = rec.start + 36 + stream[rec.start + 33]
      if (foDelay !== 0xffffffff) blips.push(pictures ? { stream: pictures, offset: foDelay } : undefined)
      else blips.push(embedded + 8 <= rec.end ? { stream, offset: embedded } : undefined)
    } else if (rec.type >= BLIP_FIRST && rec.type <= BLIP_LAST) {
      blips.push({ stream, offset: rec.offset })
    } else {
      blips.push(undefined)
    }
  }
  return { blips, names: new Map(), images: [], bytes: 0, keep }
}

/** 도형의 pib:주 속성표(OfficeArtFOPT)의 0x0104, fComplex 가 0 일 때만 (0 은 무시) */
export function shapePib(stream: Buffer, fopt: PptRecord): number | undefined {
  const count = fopt.instance
  for (let i = 0; i < count; i++) {
    const at = fopt.start + i * 6
    if (at + 6 > fopt.end) break
    const opid = stream.readUInt16LE(at)
    if ((opid & 0x3fff) !== 0x0104) continue
    if (opid & 0x8000) return undefined
    const pib = stream.readUInt32LE(at + 2)
    return pib > 0 ? pib : undefined
  }
  return undefined
}

/** 그림 도형 → image 블록. 읽지 못하면 경고하고 null */
export function pictureBlock(store: PictureStore, pib: number, page: number, warnings: ParseWarning[]): IRBlock | null {
  let filename = store.names.get(pib)
  if (filename === undefined) {
    filename = readPicture(store, pib, page, warnings)
    store.names.set(pib, filename)
  }
  return filename ? { type: "image", text: filename, pageNumber: page } : null
}

function readPicture(store: PictureStore, pib: number, page: number, warnings: ParseWarning[]): string | null {
  const skip = (why: string) => { warnings.push({ page, code: "SKIPPED_IMAGE", message: `PPT ${page}쪽 그림 ${pib}번: ${why}` }); return null }
  const ref = store.blips[pib - 1]
  if (!ref) return skip("그림 저장소(BStore)에 읽을 수 있는 항목이 없음")
  const rec = readRecord(ref.stream, ref.offset)
  const kind = rec ? BLIP_KINDS[rec.type] : undefined
  if (!rec || !kind) return skip(rec ? `모르는 그림 종류(0x${rec.type.toString(16)})` : "그림 레코드가 잘림")
  const filename = `image_${String(store.names.size + 1).padStart(3, "0")}.${kind.ext}`
  if (!store.keep) return filename
  let data: Buffer
  try {
    data = blipData(rec, ref.stream, kind.metafile === true, MAX_TOTAL_IMAGE_BYTES - store.bytes)
    if (rec.type === 0xf01f) data = dibToBmp(data)
  } catch (err) {
    return skip(err instanceof Error ? err.message : String(err))
  }
  if (store.bytes + data.length > MAX_TOTAL_IMAGE_BYTES) return skip(`그림 바이트 합계가 ${MAX_TOTAL_IMAGE_BYTES / 1048576}MB 를 넘음`)
  store.bytes += data.length
  store.images.push({ filename, data: new Uint8Array(data.buffer, data.byteOffset, data.length), mimeType: kind.mimeType, source: `Pictures#${pib}` })
  return filename
}

/** BLIP 레코드 → 파일 데이터. 메타파일은 머리의 압축 방식대로 풀고, 풀린 크기는 cbSize·남은 예산을 넘지 못한다 */
function blipData(rec: PptRecord, stream: Buffer, metafile: boolean, left: number): Buffer {
  const at = rec.start + (rec.instance & 1 ? 32 : 16)
  if (!metafile) {
    if (at + 1 >= rec.end) throw new Error("그림 데이터가 비었음")
    return stream.subarray(at + 1, rec.end)
  }
  if (at + 34 > rec.end) throw new Error("메타파일 머리가 잘림")
  const cbSize = stream.readUInt32LE(at)
  const cbSave = stream.readUInt32LE(at + 28)
  const compression = stream[at + 32]
  const body = stream.subarray(at + 34, Math.min(rec.end, at + 34 + cbSave))
  if (compression === 0xfe) return body
  if (compression !== 0) throw new Error(`모르는 메타파일 압축(0x${compression.toString(16)})`)
  const max = Math.min(cbSize, left)
  if (max <= 0) throw new Error("메타파일 크기가 0 이거나 그림 바이트 합계 상한을 넘음")
  return inflateSync(body, { maxOutputLength: max })
}

/** 머리 없는 DIB(BITMAPINFO + 화소) 앞에 BITMAPFILEHEADER(14바이트):화소 시작 = 머리 + 색 마스크 + 색표 */
function dibToBmp(dib: Buffer): Buffer {
  if (dib.length < 12) throw new Error("DIB 머리가 잘림")
  const size = dib.readUInt32LE(0)
  let colors: number
  let masks = 0
  if (size === 12) {
    // BITMAPCOREHEADER:색표 칸은 3바이트
    const bits = dib.readUInt16LE(10)
    colors = (bits <= 8 ? 1 << bits : 0) * 3
  } else {
    if (size < 40 || dib.length < 40) throw new Error("DIB 머리가 잘림")
    const bits = dib.readUInt16LE(14)
    const compression = dib.readUInt32LE(16)
    const used = dib.readUInt32LE(32)
    colors = (used || (bits <= 8 ? 1 << bits : 0)) * 4
    // BI_BITFIELDS(3)·BI_ALPHABITFIELDS(6) 의 색 마스크는 40바이트 머리 뒤에 따로 온다
    if (size === 40) masks = compression === 3 ? 12 : compression === 6 ? 16 : 0
  }
  const offBits = 14 + size + masks + colors
  if (offBits - 14 > dib.length) throw new Error("DIB 색표가 잘림")
  const head = Buffer.alloc(14)
  head.write("BM", 0, "latin1")
  head.writeUInt32LE(14 + dib.length, 2)
  head.writeUInt32LE(offBits, 10)
  return Buffer.concat([head, dib])
}
