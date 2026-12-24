/**
 * 쪽 SVG 에 싣는 그림. 조판 장면의 그림은 압축된 채로 있고(RenderImage), 출력 하나(쪽 SVG 하나·고른 쪽 전부·함께 싣는 defs·래스터할 쪽 하나)를
 * 조립하는 동안 그 출력이 쓰는 그림만 푼다. 상한은 문서가 가진 그림이 아니라 한 번에 푸는 양과 내보내는 양에 건다: 종전엔 문서 그림을 미리 다
 * 풀어 들고 합 128MB 를 넘은 뒤 그림을 빼, BMP 스캔이 많은 문서는 쪽을 하나만 골라 그려도 그 쪽 그림이 회색 상자였다
 */

import { bmpRowsToPng } from "../image/bmp-png.js"
import { isEmf } from "../image/emf.js"
import { isOle, olePicture } from "../image/ole-picture.js"
import { readWithin } from "../image/packed.js"
import { wmfBitmap } from "../image/wmf.js"
import { metafileEmfSvg } from "./emf-svg.js"
import { pixelLimitWarning } from "./section-prep.js"
import type { RenderImage, SvgDef } from "./svg-content.js"
import { isWmf, wmfToSvg, type WmfBudget } from "./wmf-svg.js"

/** 출력에 싣는 그림 파일(MIME 은 고정 낱말) */
export interface ImageFile { bytes: Uint8Array; mime: string }

export interface ImageLimits {
  /** 그림 한 장을 푼 바이트 상한 */
  maxBytes: number
  /** 그림 머리에 적힌 화소 수 상한(없으면 보지 않는다) */
  maxPixels?: number
}

/** 그림 한 장을 푼 크기의 기본 상한. 코퍼스 문서의 가장 큰 그림은 175.7MB(10,075 × 6,096 BMP, 눌린 크기 7.4MB) */
export const MAX_IMAGE_BYTES = 200 * 1024 * 1024
/** 출력 하나에 싣는 그림 파일 바이트 합 상한 */
const MAX_OUTPUT_BYTES = 128 * 1024 * 1024
/** 출력 하나를 조립하며 푸는 그림 바이트 합 상한(시간): 0 으로 채운 90MB BMP 하나를 풀어 PNG 로 바꾸는 데 0.13초라 1.5초 안이다. 코퍼스 문서는 많아야 251MB */
const MAX_UNPACK_BYTES = 1024 * 1024 * 1024
/** 출력이 끝난 뒤에도 들고 있는 그림 파일 바이트 합 상한 */
const KEEP_BYTES = 4 * 1024 * 1024
/**
 * 이 크기부터 BMP 를 PNG 로 바꿔 싣는다. 코퍼스의 서로 다른 BMP 2,875장 실측: 256KB 넘는 2,020장은 원본의 12%로 줄고(base64 글 5,102M 자 →
 * 634M 자) 1MB 에 5ms 남짓 걸린다. 그 아래는 한 장에 줄어드는 글이 0.2M 자 안이다
 */
const BMP_TO_PNG_BYTES = 256 * 1024

/** 문서 그림 → 싣는 파일. EMF 는 SVG 로, WMF 는 BMP·SVG 로, 큰 BMP 는 PNG 로 바꾸고 나머지는 그대로다. maxBytes 를 넘는 PNG 는 만들지 않는다 */
export function drawableImage(img: ImageFile, wmf?: WmfBudget, maxBytes = Infinity): ImageFile {
  // WMF·EMF 는 브라우저·래스터가 못 그린다 — EMF(WMF 안에 든 원본도)는 SVG, 비트맵 하나만 든 WMF 는 그 BMP, 벡터 WMF 는 SVG 로 바꿔 싣는다(rhwp issue5866 memo_field 의 메모 그림 WMF 가 빈 자리였다)
  if (isWmf(img.bytes) || isEmf(img.bytes)) {
    const emf = metafileEmfSvg(img.bytes, wmf), bmp = emf ? null : wmfBitmap(img.bytes), svg = emf ?? (bmp ? null : wmfToSvg(img.bytes, wmf))
    if (bmp) img = { bytes: bmp, mime: "image/bmp" }
    else if (svg) return { bytes: Buffer.from(svg, "utf8"), mime: "image/svg+xml" }
  }
  const png = img.bytes.length >= BMP_TO_PNG_BYTES ? bmpRowsToPng(img.bytes, Math.min(img.bytes.length, maxBytes)) : null
  return png ? { bytes: png, mime: "image/png" } : img
}

/** 그림 파일 → data URI(base64 는 XML 에 그대로 쓸 수 있는 글자뿐) */
export function imageDataUri({ bytes, mime }: ImageFile): string {
  return `data:${mime};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")}`
}

/** 싣지 못한 그림 자리(그림 바이너리가 없는 그림과 같은 회색 상자) */
const MISSING_IMAGE = `<rect width="100" height="100" fill="#eee" stroke="#c00" stroke-width="0.5" vector-effect="non-scaling-stroke"/>`

/** defs 항목 → SVG 글. 그림 자리에는 text 가 준 글(data URI)을 넣는다. null(상한에 걸렸거나 깨진 그림)이면 심볼은 회색 상자, 그림 채움은 빈 무늬 */
export function svgDefText(d: SvgDef, text: (img: RenderImage) => string | null): string {
  if (typeof d === "string") return d
  const s = text(d.image)
  return s !== null ? d.head + s + d.tail : (d.head + d.tail).replace(/<image\b[^>]*\/>/, d.symbol ? MISSING_IMAGE : "")
}

/** 출력 하나를 조립하는 동안 남은 몫: 싣는 파일 바이트(room), 푸는 바이트(left). many 는 여러 쪽을 함께 조립하는지 */
interface OutputBudget { room: number; left: number; many: boolean }

/** 문서 하나의 그림을 출력마다 푼다 */
export class PageImages {
  /** 최근에 쓴 차례로 든 그림 파일: 쪽을 차례로 꺼낼 때 되풀이해 나오는 그림(머리말 로고·홀짝 쪽 그림)을 쪽마다 다시 풀고 바꾸지 않는다 */
  private kept = new Map<RenderImage, ImageFile>()
  private keptBytes = 0
  /** WMF 를 바꾼 SVG 는 문서가 끝날 때까지 든다: 다시 바꾸면 문서의 WMF 상한을 또 쓴다. 상한을 넘어 바꾸지 못한 그림은 null */
  private vectors = new Map<RenderImage, ImageFile | null>()
  /** 바꾸지 못하는 WMF(창 크기가 없는 것 등): 다시 바꿔 보지 않고 그대로 싣는다 */
  private rawWmfs = new Set<RenderImage>()
  /** 들고 있는 작은 파일의 data URI: 모든 쪽에 나오는 그림의 글도 쪽마다 다시 만들지 않는다 */
  private uris = new WeakMap<ImageFile, string>()
  private warned = new Set<string>()

  /** 싣지 못한 그림은 stats.images 에서 뺀다 */
  constructor(private limits: ImageLimits, private warnings: string[], private stats: { images: number }) {}

  /**
   * 출력 하나(문서 쪽 번호 pages)를 조립한다. build 가 받는 함수는 그림 자리에 적을 글을 낸다: 그림마다 처음 한 번 풀어 write 로 바꾸고, 다음부터는
   * 그 글을 되쓴다. 상한에 걸렸거나 풀지 못한 그림은 null 이고 까닭은 warnings 에 한 번 적는다
   */
  output<T>(pages: Set<number>, build: (text: (img: RenderImage) => string | null) => T, write = (file: ImageFile): string => this.uri(file)): T {
    const made = new Map<RenderImage, string | null>()
    const budget = { room: MAX_OUTPUT_BYTES, left: MAX_UNPACK_BYTES, many: pages.size > 1 }
    return build(img => {
      let s = made.get(img)
      if (s === undefined) {
        const file = this.file(img, budget)
        if (file) budget.room -= file.bytes.length
        else this.uncount(img, pages)
        made.set(img, s = file && write(file))
      }
      return s
    })
  }

  /** output 과 같은 SVG 를 래스터용으로: 그림 자리에 자리표만 적고 파일은 따로 낸다 */
  raster(pages: Set<number>, build: (slot: (img: RenderImage) => string | null) => string): RasterPage {
    const images: ImageFile[] = []
    return { svg: this.output(pages, build, f => `${SLOT}${images.push(f) - 1}${SLOT}`), images }
  }

  /** 싣지 못한 그림을 그림 수에서 뺀다: 조립한 쪽에 놓인 것만, 쪽마다 한 번 */
  private uncount({ placed }: RenderImage, pages: Set<number>): void {
    if (!placed) return
    for (const p of placed.size < pages.size ? [...placed.keys()] : pages) if (pages.has(p)) { this.stats.images -= placed.get(p) ?? 0; placed.delete(p) }
  }

  private uri(file: ImageFile): string {
    let s = this.uris.get(file)
    if (s === undefined) {
      s = imageDataUri(file)
      if (file.bytes.length <= KEEP_BYTES) this.uris.set(file, s)
    }
    return s
  }

  private file(img: RenderImage, budget: OutputBudget): ImageFile | null {
    const { room, many } = budget
    const file = this.vectors.has(img) ? this.vectors.get(img)! : this.kept.get(img) ?? this.unpack(img, budget)
    if (!file) return null
    if (file.bytes.length > room) return room < MAX_OUTPUT_BYTES ? this.skipRest("누적", MAX_OUTPUT_BYTES, many) : this.skipOne(img, file.bytes.length, MAX_OUTPUT_BYTES)
    if (!this.vectors.has(img) && file.bytes.length <= KEEP_BYTES) {
      if (this.kept.delete(img)) this.keptBytes -= file.bytes.length
      this.kept.set(img, file)
      this.keptBytes += file.bytes.length
      for (const [old, f] of this.kept) { if (this.keptBytes <= KEEP_BYTES) break; this.kept.delete(old); this.keptBytes -= f.bytes.length }
    }
    return file
  }

  private unpack(img: RenderImage, budget: OutputBudget): ImageFile | null {
    const { maxBytes, maxPixels } = this.limits, { room, many } = budget, h = img.head
    // BMP 는 PNG 로, WMF·EMF 는 SVG 로 줄여 싣는다. 그 밖의 그림은 그대로 실으므로 한 장도 싣는 양의 상한 안이어야 하고, 남은 몫(room)에 드는 데까지만 푼다
    // OLE 개체는 든 그림(WMF 등)만 꺼내 싣는다
    const ole = isOle(h), shrinks = (h[0] === 0x42 && h[1] === 0x4d) || isWmf(h) || isEmf(h) || ole
    const one = shrinks ? maxBytes : Math.min(maxBytes, MAX_OUTPUT_BYTES), left = budget.left, max = Math.min(one, left, shrinks ? Infinity : room)
    let bytes = readWithin(img, budget, max), mime = img.mime
    if (bytes === null) return this.skip(`이미지 ${img.name}: 압축을 풀지 못해 생략`)
    if (typeof bytes === "number") {
      if (max === one || (bytes > one && bytes < Infinity)) return this.skipOne(img, bytes, one)
      return max === left ? this.skipRest("푸는 양", MAX_UNPACK_BYTES, many) : this.skipRest("누적", MAX_OUTPUT_BYTES, many)
    }
    if (ole) {
      const picture = olePicture(bytes)
      if (!picture) return this.skip(`개체 ${img.name}: 미리보기 그림이 없어 생략`)
      ;({ bytes, mime } = picture)
    }
    const overPixels = maxPixels ? pixelLimitWarning(img.name, bytes, maxPixels) : undefined
    if (overPixels) return this.skip(overPixels)
    if (this.rawWmfs.has(img)) return { bytes, mime }
    const file = drawableImage({ bytes, mime }, img.wmf, room)
    if (!isWmf(bytes) && !isEmf(bytes)) return file
    if (file.mime === "image/svg+xml") this.vectors.set(img, file)
    if (file.bytes !== bytes) return file
    // 문서 상한을 넘어 바꾸지 못한 WMF·EMF 는 어디서도 그릴 수 없다: 그 경고 글대로 뺀다
    if (isEmf(bytes) ? img.wmf.emf?.over : img.wmf.over) { this.vectors.set(img, null); return null }
    this.rawWmfs.add(img)
    return file
  }

  /** 다른 그림이 없어도 싣지 못하는 그림 */
  private skipOne(img: RenderImage, size: number, max: number): null {
    return this.skip(`이미지 ${img.name}${size < Infinity ? ` ${(size / 1048576).toFixed(1)}MB` : ""}: 한 장 ${Math.round(max / 1048576)}MB 한도 초과로 생략`)
  }

  /** 앞 그림들이 이 출력의 상한을 다 써서 싣지 못한 그림. 다 풀어 보지 않아 혼자서는 실을 수 있는지 모르므로 나온다고 단정하지 않는다 */
  private skipRest(what: string, max: number, many: boolean): null {
    return this.skip(`이미지 ${what} ${max / 1048576}MB 한도 초과: 이후 생략${many ? "(쪽을 나눠 그리면 나올 수 있습니다)" : ""}`)
  }

  private skip(warning: string): null {
    if (!this.warned.has(warning)) { this.warned.add(warning); this.warnings.push(warning) }
    return null
  }
}

/** 그림을 떼어 낸 자리표: SLOT 번호 SLOT. XML 에 쓸 수 없는 글자라 본문 글과 겹치지 않는다 */
export const SLOT = String.fromCharCode(1)
/** 래스터할 쪽: 그림 자리에 자리표를 둔 SVG 글과 그 번호의 그림 파일들. 그림 글(base64)을 만들고 다시 푸는 일을 뺀다 */
export interface RasterPage { svg: string; images: ImageFile[] }
